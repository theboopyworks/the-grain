// scrapeUrl(url, options) -> document.
//
// Per attempt (with per-host politeness and retries on 429/5xx/network errors):
//   fetch ──▶ PDF/DOCX? parse it
//         ──▶ challenge page / 403 / 429 / 5xx / thin JS shell? ──▶ Chromium
//                                     still blocked + proxy configured? ──▶ Chromium via proxy
import { createHash, randomUUID } from 'node:crypto';
import * as cheerio from 'cheerio';
import { config } from '../config.js';
import { ApiError, BlockedUrlError } from '../errors.js';
import { penalize, reward, withHostSlot } from '../net/limiter.js';
import { loadSession } from '../sessions.js';
import { cacheTable } from '../store.js';
import { dedupeKey } from '../crawl/url-utils.js';
import * as fetchEngine from './engines/fetch.js';
import * as browserEngine from './engines/browser.js';
import { cleanHtml, baseUrlOf } from './clean.js';
import { extractMetadata } from './metadata.js';
import { htmlToMarkdown } from './markdown.js';
import { detectChallenge } from './challenge.js';
import { documentKind, docxToHtml, parsePdf } from './documents.js';
import { adapterFor } from './adapters/index.js';
import { assertLlmConfigured, extractJson, summarize } from './llm.js';
import { trackChanges } from './change-tracking.js';

export const DEFAULT_TIMEOUT_MS = 45_000;
const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524]);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Formats are strings or {type, ...opts}; returns Map<type, opts>. */
export function normalizeFormats(formats = ['markdown']) {
  const map = new Map();
  for (const format of formats) {
    if (typeof format === 'string') map.set(format, {});
    else map.set(format.type, format);
  }
  return map;
}

function parserOptions(parsers = ['pdf', 'docx']) {
  const out = {};
  for (const p of parsers) {
    if (typeof p === 'string') out[p] = {};
    else out[p.type] = p;
  }
  return out;
}

/** Thin main content + scripts, or an empty SPA mount point. */
function looksJsRendered(html, pageUrl) {
  const $raw = cheerio.load(html);
  if ($raw('#root:empty, #app:empty, #__next:empty, #__nuxt:empty, [data-reactroot]:empty').length > 0) return true;
  if ($raw('script').length === 0) return false;
  const mainText = cleanHtml(html, pageUrl, { onlyMainContent: true })('body').text().replace(/\s+/g, ' ').trim();
  return mainText.length < 300;
}

function uniqueAbsoluteUrls($, selector, attr, baseUrl) {
  const out = new Set();
  $(selector).each((_, el) => {
    const value = $(el).attr(attr)?.trim();
    if (!value || /^(javascript:|mailto:|tel:|data:|#)/i.test(value)) return;
    try {
      const url = new URL(value, baseUrl);
      if (url.protocol === 'http:' || url.protocol === 'https:') {
        url.hash = '';
        out.add(url.href);
      }
    } catch {
      /* ignore malformed */
    }
  });
  return [...out];
}

/**
 * Everything the crawler can follow from a page: anchors, pagination
 * (rel=next/prev), RSS/Atom feeds and the canonical URL.
 */
export function discoverLinks(rawHtml, pageUrl) {
  const $ = cheerio.load(rawHtml);
  const base = baseUrlOf($, pageUrl);
  const links = uniqueAbsoluteUrls($, 'a[href], area[href], link[rel~="next"][href], link[rel~="prev"][href]', 'href', base);
  links.push(...uniqueAbsoluteUrls($, 'iframe[src], frame[src]', 'src', base));
  const feeds = uniqueAbsoluteUrls(
    $,
    'link[rel~="alternate"][type*="rss"], link[rel~="alternate"][type*="atom"]',
    'href',
    base,
  );
  const canonical = uniqueAbsoluteUrls($, 'link[rel="canonical"]', 'href', base)[0] ?? null;
  return { links: [...new Set(links)], feeds, canonical };
}

export function contentHash(markdown) {
  return createHash('sha256').update(markdown.replace(/\s+/g, ' ').trim()).digest('hex');
}

/** One pass through the engine ladder. */
async function runEngines(url, options, formats, sessionState) {
  const wantsActions = options.actions?.length > 0;
  const needsBrowser = formats.has('screenshot') || options.waitFor > 0 || wantsActions;
  const browserReady = await browserEngine.isAvailable();
  if (needsBrowser && !browserReady) {
    throw new ApiError(
      400,
      'BROWSER_UNAVAILABLE',
      'screenshot, waitFor and actions need the browser engine (install Playwright + Chromium, or use the Docker image).',
    );
  }

  const timeout = options.timeout ?? DEFAULT_TIMEOUT_MS;
  const deadline = Date.now() + timeout;
  const proxyMode = options.proxy ?? 'auto';
  const engineOptions = {
    ...options,
    deadline,
    signal: AbortSignal.timeout(timeout),
    screenshot: formats.get('screenshot'),
    sessionState,
    useProxy: proxyMode === 'stealth' && Boolean(config.proxy),
  };

  const failures = [];

  // 0) Site adapters: read a site through its official API when one is
  //    configured for the URL. Skipped when a login session is given (that
  //    means "act as this real user", which goes through the browser), or when
  //    the request forces the browser (screenshot/actions/waitFor).
  const adapter = !needsBrowser && !sessionState ? adapterFor(url) : null;
  if (adapter) {
    try {
      return await adapter.run(url, engineOptions);
    } catch (err) {
      if (err instanceof BlockedUrlError) throw err;
      failures.push({ engine: adapter.name, error: err.message });
    }
  }

  let best = null;
  const consider = (result) => {
    // Prefer an unblocked result, then a successful status, then more content.
    const score = (r) => (r.blocked ? 0 : 4) + (r.statusCode < 400 ? 2 : 0) + Math.min(1, (r.body?.length ?? 0) / 1e6);
    if (!best || score(result) > score(best)) best = result;
  };

  // 1) Plain fetch (skipped when the browser is mandatory).
  if (!needsBrowser) {
    try {
      const result = await fetchEngine.run(url, engineOptions);
      const kind = documentKind(result.contentType, result.url);
      if (kind || !/html|xml/.test(result.contentType)) return result;
      result.blocked = detectChallenge(result.statusCode, result.body);
      const escalate =
        browserReady &&
        !options.fastMode &&
        (result.blocked || [401, 403, 429].includes(result.statusCode) || result.statusCode >= 500 || looksJsRendered(result.body, result.url));
      if (!escalate) return result;
      consider(result);
    } catch (err) {
      if (err instanceof BlockedUrlError || err instanceof ApiError) throw err;
      failures.push({ engine: 'fetch', error: err.cause?.message ?? err.message });
      if (!browserReady || options.fastMode) throw Object.assign(new Error(failures[0].error), { transient: true });
    }
  }

  // 2) Browser, then 3) browser through the configured proxy if still blocked.
  const browserPlan = [engineOptions.useProxy];
  if (!engineOptions.useProxy && proxyMode === 'auto' && config.proxy) browserPlan.push(true);
  for (const useProxy of browserPlan) {
    if (Date.now() > deadline - 2000) break;
    try {
      const result = await browserEngine.run(url, { ...engineOptions, useProxy });
      result.proxied = useProxy;
      consider(result);
      if (!result.blocked && ![403, 429].includes(result.statusCode)) break;
    } catch (err) {
      if (err instanceof BlockedUrlError || err instanceof ApiError) throw err;
      failures.push({ engine: useProxy ? 'browser+proxy' : 'browser', error: err.message.split('\n')[0] });
    }
  }
  if (best) return best;
  throw Object.assign(
    new ApiError(
      500,
      'SCRAPE_ALL_ENGINES_FAILED',
      `All scraping engines failed to retrieve ${url}. Engines tried: ${failures.map((f) => `${f.engine} (${f.error})`).join('; ')}`,
    ),
    { transient: true },
  );
}

/** Retries transient failures with exponential backoff, honoring Retry-After. */
async function runWithRetries(url, options, formats, sessionState) {
  const attempts = 1 + (options.maxRetries ?? config.maxRetries);
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const page = await withHostSlot(url, () => runEngines(url, options, formats, sessionState));
      const retryable = RETRYABLE_STATUS.has(page.statusCode) && !page.blocked;
      if (page.statusCode === 429 || page.statusCode === 503) penalize(url, page.retryAfterMs);
      else reward(url);
      if (!retryable || attempt === attempts) return { page, attempts: attempt };
      await sleep(page.retryAfterMs ?? config.retryBaseMs * 2 ** (attempt - 1));
    } catch (err) {
      const permanent = /ENOTFOUND|ERR_NAME_NOT_RESOLVED|CERT_|certificate/i.test(err.message);
      if (!err.transient || permanent || attempt === attempts) throw err;
      lastError = err;
      await sleep(config.retryBaseMs * 2 ** (attempt - 1));
    }
  }
  throw lastError;
}

async function buildDocument(page, url, options, formats, scrapeId) {
  const doc = {};
  const meta = {};
  let html = null;
  let markdown = '';

  const kind = documentKind(page.contentType, page.url);
  const parsers = parserOptions(options.parsers);
  if (kind === 'pdf' && parsers.pdf) {
    const pdf = await parsePdf(page.rawBody, { maxPages: parsers.pdf.maxPages });
    markdown = pdf.markdown;
    Object.assign(meta, pdf.metadata);
  } else if (kind === 'docx' && parsers.docx) {
    html = await docxToHtml(page.rawBody);
  } else if (kind) {
    throw new ApiError(400, 'UNSUPPORTED_DOCUMENT', `Parsing ${kind} documents is disabled by the "parsers" option`);
  } else if (/html|xml/.test(page.contentType)) {
    html = page.body;
  } else if (/json/.test(page.contentType)) {
    markdown = `\`\`\`json\n${page.body.trim()}\n\`\`\``;
  } else if (page.body) {
    markdown = page.body;
  } else {
    throw new ApiError(415, 'UNSUPPORTED_CONTENT', `Cannot convert content of type ${page.contentType} to text`);
  }

  if (html !== null) {
    Object.assign(meta, extractMetadata(cheerio.load(html), page.url));
    const $ = cleanHtml(html, page.url, options);
    const cleaned = $.html();
    markdown = htmlToMarkdown(cleaned);
    if (formats.has('html')) doc.html = cleaned;
    if (formats.has('links')) doc.links = uniqueAbsoluteUrls($, 'a[href]', 'href', page.url);
    if (formats.has('images')) doc.images = uniqueAbsoluteUrls($, 'img[src]', 'src', page.url);
  } else {
    if (formats.has('html')) doc.html = '';
    if (formats.has('links')) doc.links = [];
    if (formats.has('images')) doc.images = [];
  }
  if (formats.has('markdown')) doc.markdown = markdown;
  if (formats.has('rawHtml')) doc.rawHtml = page.body;
  if (formats.has('screenshot')) doc.screenshot = page.screenshot ?? null;
  if (page.actions) doc.actions = page.actions;
  if (formats.has('summary')) doc.summary = await summarize(markdown);
  if (formats.has('json')) doc.json = await extractJson(markdown, formats.get('json'));
  if (formats.has('changeTracking')) doc.changeTracking = trackChanges(page.url, markdown, formats.get('changeTracking'));

  doc.metadata = {
    ...meta,
    scrapeId,
    sourceURL: url,
    url: page.url,
    statusCode: page.statusCode,
    contentType: page.contentType,
    engine: page.engine,
    proxyUsed: page.proxied ? 'proxy' : 'basic',
  };
  if (page.blocked) {
    doc.metadata.blocked = page.blocked;
    doc.metadata.error = `Blocked by ${page.blocked} bot protection${config.proxy ? ' (also via proxy)' : '; configure PROXY_SERVER or a login session to get through'}`;
  } else if (page.statusCode >= 400) {
    doc.metadata.error = `Target returned HTTP ${page.statusCode}`;
  }
  return { doc, markdown, html };
}

function cacheKey(url, options) {
  const signature = JSON.stringify([options.formats ?? ['markdown'], options.onlyMainContent, options.includeTags, options.excludeTags, options.mobile, options.session ?? null]);
  return `${dedupeKey(url, { similar: false })}|${createHash('sha1').update(signature).digest('hex')}`;
}

/**
 * Scrape one URL.
 * @returns {Promise<{document: object, rawHtml: string|null, finalUrl: string, markdown: string, attempts: number}>}
 *   rawHtml/finalUrl/markdown are for internal callers (link discovery, dedupe).
 */
export async function scrapeUrl(url, options = {}) {
  const formats = normalizeFormats(options.formats);
  assertLlmConfigured(formats);
  const scrapeId = randomUUID();
  const sessionState = options.session ? loadSession(options.session) : undefined;

  const cacheable = options.maxAge > 0 && !formats.has('changeTracking') && !options.actions?.length;
  if (cacheable) {
    const cached = cacheTable.get(cacheKey(url, options), options.maxAge);
    if (cached) {
      const document = { ...cached.document, metadata: { ...cached.document.metadata, cacheState: 'hit', cachedAt: new Date(cached.scrapedAt).toISOString() } };
      return { document, rawHtml: null, finalUrl: document.metadata.url, markdown: document.markdown ?? '', attempts: 0, cached: true };
    }
  }

  try {
    const { page, attempts } = await runWithRetries(url, options, formats, sessionState);
    const { doc, markdown, html } = await buildDocument(page, url, options, formats, scrapeId);
    if (cacheable && !page.blocked && page.statusCode < 400) cacheTable.put(cacheKey(url, options), doc);
    if (options.maxAge > 0) doc.metadata.cacheState = 'miss';
    return { document: doc, rawHtml: html, finalUrl: page.url, markdown, attempts, blocked: page.blocked };
  } catch (err) {
    if (!(err instanceof BlockedUrlError)) throw err;
    // Same shape Firecrawl returns: a "successful" response whose metadata
    // carries a 403 and the reason, so batch/crawl consumers see it per-page.
    const document = { metadata: { scrapeId, sourceURL: url, url, statusCode: 403, error: err.message, proxyUsed: 'basic' } };
    if (formats.has('markdown')) document.markdown = '';
    return { document, rawHtml: null, finalUrl: url, markdown: '', attempts: 1 };
  }
}
