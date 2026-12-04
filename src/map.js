// /v2/map: fast URL discovery for a site (sitemaps + links on the start page),
// optionally ranked by a search term. Synchronous; no full scraping.
import * as cheerio from 'cheerio';
import { loadRobots } from './crawl/robots.js';
import { discoverSitemapUrls } from './crawl/sitemap.js';
import { dedupeKey, isLikelyPage, isSameSite, parseHttpUrl } from './crawl/url-utils.js';
import { baseUrlOf } from './scrape/clean.js';
import { guardedFetch, decodeBody } from './net/http.js';

async function startPageLinks(url, signal) {
  try {
    const res = await guardedFetch(url, { signal });
    const contentType = res.headers.get('content-type') ?? '';
    if (!/html/.test(contentType)) return [];
    const html = decodeBody(res.body, contentType);
    const $ = cheerio.load(html);
    const base = baseUrlOf($, res.url);
    const title = $('title').first().text().replace(/\s+/g, ' ').trim();
    const links = [{ url: res.url, title: title || undefined }];
    $('a[href]').each((_, el) => {
      const parsed = parseHttpUrl($(el).attr('href'), base);
      if (!parsed) return;
      const text = ($(el).attr('title') ?? $(el).text()).replace(/\s+/g, ' ').trim();
      links.push({ url: parsed.href, title: text || undefined });
    });
    return links;
  } catch {
    return [];
  }
}

function searchScore(entry, terms) {
  const haystack = `${decodeURIComponent(entry.url)} ${entry.title ?? ''}`.toLowerCase();
  return terms.reduce((score, term) => score + (haystack.includes(term) ? 1 : 0), 0);
}

export async function mapSite(params) {
  const signal = AbortSignal.timeout(params.timeout ?? 60_000);
  const start = parseHttpUrl(params.url).href;
  const robots = await loadRobots(start, { signal });

  const candidates = [{ url: start }];
  if (params.sitemap !== 'only') candidates.push(...(await startPageLinks(start, signal)));
  if (params.sitemap !== 'skip') {
    const fromSitemap = await discoverSitemapUrls(start, { robotsSitemaps: robots.sitemaps, signal });
    candidates.push(...fromSitemap.map((url) => ({ url })));
  }

  const byKey = new Map();
  for (const entry of candidates) {
    const parsed = parseHttpUrl(entry.url);
    if (!parsed || !isLikelyPage(parsed.href)) continue;
    if (!isSameSite(parsed.href, start, { allowSubdomains: params.includeSubdomains })) continue;
    if (params.ignoreQueryParameters) parsed.search = '';
    const key = dedupeKey(parsed.href, { ignoreQueryParameters: params.ignoreQueryParameters });
    const existing = byKey.get(key);
    if (!existing) byKey.set(key, { url: parsed.href, title: entry.title });
    else if (!existing.title && entry.title) existing.title = entry.title;
  }

  let links = [...byKey.values()];
  if (params.search) {
    const terms = params.search.toLowerCase().split(/\s+/).filter(Boolean);
    links = links
      .map((entry) => ({ entry, score: searchScore(entry, terms) }))
      .filter(({ score }) => score > 0)
      .sort((a, b) => b.score - a.score)
      .map(({ entry }) => entry);
  }
  return links.slice(0, params.limit).map(({ url, title }) => (title ? { url, title } : { url }));
}
