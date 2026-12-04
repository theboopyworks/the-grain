// HTML cleaning: strip non-content, apply include/exclude tags and the
// "only main content" heuristic, and make every URL absolute.
import * as cheerio from 'cheerio';

const ALWAYS_REMOVE = 'head, script, style, noscript, template, iframe, object, embed, link, meta, svg, canvas';

// Boilerplate removed when onlyMainContent is true. An element is kept if it
// wraps the page's main content (contains <main>, <article> or [role=main]).
const NON_MAIN_SELECTORS = [
  'header',
  'footer',
  'nav',
  'aside',
  '[role="banner"]',
  '[role="navigation"]',
  '[role="contentinfo"]',
  '[role="complementary"]',
  '[role="dialog"]',
  '[aria-modal="true"]',
  '.header',
  '#header',
  '.site-header',
  '.footer',
  '#footer',
  '.site-footer',
  '.nav',
  '.navbar',
  '.navigation',
  '#nav',
  '.menu',
  '#menu',
  '.sidebar',
  '#sidebar',
  '.widget',
  '.ad',
  '.ads',
  '.advert',
  '.advertisement',
  '[id^="ad-"]',
  '[class*="cookie"]',
  '[id*="cookie"]',
  '.newsletter',
  '.popup',
  '.modal',
  '.share',
  '.social',
  '.social-links',
  '.skip-link',
  '.lang-selector',
];

const MAIN_MARKERS = 'main, article, [role="main"]';

function absolutize($, baseUrl) {
  const resolve = (value) => {
    if (!value || /^(data:|javascript:|mailto:|tel:|#)/i.test(value.trim())) return value;
    try {
      return new URL(value.trim(), baseUrl).href;
    } catch {
      return value;
    }
  };
  for (const [selector, attr] of [
    ['a[href]', 'href'],
    ['img[src]', 'src'],
    ['source[src]', 'src'],
    ['video[src]', 'src'],
    ['audio[src]', 'src'],
    ['video[poster]', 'poster'],
    ['form[action]', 'action'],
  ]) {
    $(selector).each((_, el) => {
      $(el).attr(attr, resolve($(el).attr(attr)));
    });
  }
  $('img[srcset], source[srcset]').each((_, el) => {
    const srcset = $(el)
      .attr('srcset')
      .split(',')
      .map((part) => {
        const [src, size] = part.trim().split(/\s+/, 2);
        return [resolve(src), size].filter(Boolean).join(' ');
      })
      .join(', ');
    $(el).attr('srcset', srcset);
  });
}

/** Base URL for relative links: <base href> if present, else the final page URL. */
export function baseUrlOf($, pageUrl) {
  const base = $('base[href]').attr('href');
  if (!base) return pageUrl;
  try {
    return new URL(base, pageUrl).href;
  } catch {
    return pageUrl;
  }
}

/**
 * @param {string} html raw page HTML
 * @param {string} pageUrl final URL after redirects
 * @param {{onlyMainContent?: boolean, includeTags?: string[], excludeTags?: string[], removeBase64Images?: boolean}} options
 * @returns {import('cheerio').CheerioAPI} cleaned document
 */
export function cleanHtml(html, pageUrl, options = {}) {
  const $ = cheerio.load(html);
  const baseUrl = baseUrlOf($, pageUrl);
  $(ALWAYS_REMOVE).remove();
  $('*')
    .contents()
    .filter((_, node) => node.type === 'comment')
    .remove();

  if (options.excludeTags?.length) $(options.excludeTags.join(', ')).remove();

  if (options.includeTags?.length) {
    const kept = $(options.includeTags.join(', '))
      .toArray()
      // Drop matches nested inside another match to avoid duplicated content.
      .filter((el, _, all) => !all.some((other) => other !== el && $(other).find(el).length > 0))
      .map((el) => $.html(el))
      .join('\n');
    const $kept = cheerio.load(`<html><body>${kept}</body></html>`);
    absolutize($kept, baseUrl);
    return $kept;
  }

  if (options.onlyMainContent) {
    for (const selector of NON_MAIN_SELECTORS) {
      $(selector).each((_, el) => {
        const node = $(el);
        if (node.is('body, html') || node.is(MAIN_MARKERS) || node.find(MAIN_MARKERS).length > 0) return;
        node.remove();
      });
    }
  }

  if (options.removeBase64Images !== false) {
    $('img[src^="data:"]').each((_, el) => {
      $(el).attr('src', '<Base64-Image-Removed>');
    });
  }

  absolutize($, baseUrl);
  return $;
}
