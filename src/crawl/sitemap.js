// Sitemap discovery: robots.txt Sitemap: lines + /sitemap.xml, following
// <sitemapindex> recursively (bounded). Handles gzip and plain-text sitemaps.
import * as cheerio from 'cheerio';
import { fetchText } from '../net/http.js';

const MAX_SITEMAPS = 50;
const MAX_URLS = 100_000;

function parseSitemap(text) {
  const trimmed = text.trim();
  if (!trimmed.startsWith('<')) {
    // Plain-text sitemap: one URL per line.
    return { urls: trimmed.split(/\s+/).filter((l) => /^https?:\/\//.test(l)), children: [] };
  }
  const $ = cheerio.load(trimmed, { xml: true });
  const locs = (selector) =>
    $(selector)
      .toArray()
      .map((el) => $(el).text().trim())
      .filter(Boolean);
  return { urls: locs('url > loc'), children: locs('sitemap > loc') };
}

/** @returns {Promise<string[]>} page URLs listed in the site's sitemaps */
export async function discoverSitemapUrls(siteUrl, { robotsSitemaps = [], signal } = {}) {
  const wellKnown = ['/sitemap.xml', '/sitemap_index.xml', '/sitemap-index.xml', '/wp-sitemap.xml', '/sitemap/sitemap.xml'];
  const defaults = robotsSitemaps.length ? [new URL('/sitemap.xml', siteUrl).href] : wellKnown.map((p) => new URL(p, siteUrl).href);
  const queue = [...new Set([...robotsSitemaps, ...defaults])];
  const visited = new Set();
  const urls = new Set();
  while (queue.length && visited.size < MAX_SITEMAPS && urls.size < MAX_URLS) {
    const sitemapUrl = queue.shift();
    if (visited.has(sitemapUrl)) continue;
    visited.add(sitemapUrl);
    const res = await fetchText(sitemapUrl, { signal });
    if (!res) continue;
    const { urls: pageUrls, children } = parseSitemap(res.text);
    for (const u of pageUrls) urls.add(u);
    for (const child of children) if (!visited.has(child)) queue.push(child);
  }
  return [...urls].slice(0, MAX_URLS);
}
