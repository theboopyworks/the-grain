// /v2/search: web search through a self-hosted SearXNG instance (SEARXNG_URL).
// SearXNG is open-source metasearch you run yourself, so no third-party key or
// per-query cost. The SEARXNG_URL is operator-configured and trusted, so it is
// fetched directly; the result URLs are untrusted and go through the SSRF-guarded
// scrape pipeline if the caller asks for their content.
import { config } from './config.js';
import { ApiError } from './errors.js';

export function searchConfigured() {
  return Boolean(config.search.searxngUrl);
}

/** @returns {Promise<Array<{url, title, description}>>} */
export async function webSearch(query, { limit = 5, lang, signal } = {}) {
  if (!searchConfigured()) {
    throw new ApiError(
      400,
      'SEARCH_NOT_CONFIGURED',
      'The search endpoint needs a SearXNG instance: set SEARXNG_URL (e.g. http://searxng:8080). SearXNG is open-source; run your own.',
    );
  }
  const u = new URL(`${config.search.searxngUrl.replace(/\/+$/, '')}/search`);
  u.searchParams.set('q', query);
  u.searchParams.set('format', 'json');
  if (lang) u.searchParams.set('language', lang);

  let res;
  try {
    res = await fetch(u.href, { headers: { accept: 'application/json', 'user-agent': config.userAgent }, signal });
  } catch (err) {
    throw new ApiError(502, 'SEARCH_FAILED', `Could not reach the search backend: ${err.message}`);
  }
  if (!res.ok) throw new ApiError(502, 'SEARCH_FAILED', `Search backend returned HTTP ${res.status}`);
  const json = await res.json().catch(() => null);
  if (!json || !Array.isArray(json.results)) throw new ApiError(502, 'SEARCH_FAILED', 'Search backend returned an unexpected response');

  const seen = new Set();
  const out = [];
  for (const r of json.results) {
    if (!r?.url || seen.has(r.url)) continue;
    seen.add(r.url);
    out.push({ url: r.url, title: (r.title ?? '').trim(), description: (r.content ?? '').trim() });
    if (out.length >= limit) break;
  }
  return out;
}
