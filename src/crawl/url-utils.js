// URL normalization and crawl-scope rules shared by crawl and map.

const NON_PAGE_EXTENSIONS =
  /\.(png|jpe?g|gif|webp|avif|svg|ico|bmp|tiff?|css|js|mjs|map|json|xml|rss|atom|csv|zip|gz|tgz|tar|rar|7z|bz2|mp3|wav|ogg|mp4|m4v|avi|mov|webm|mkv|woff2?|ttf|otf|eot|exe|msi|dmg|apk|iso|bin|doc|xlsx?|pptx?)$/i;
const DOCUMENT_EXTENSIONS = /\.(pdf|docx)$/i;

export function stripWww(hostname) {
  return hostname.replace(/^www\./i, '').toLowerCase();
}

/** Parses an absolute http(s) URL, dropping the fragment; null if invalid. */
export function parseHttpUrl(value, base) {
  try {
    const url = new URL(value, base);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    url.hash = '';
    return url;
  } catch {
    return null;
  }
}

/**
 * Key used to decide "already seen". With `similar`, http/https, www/non-www,
 * trailing slashes and index pages collapse to one key.
 */
export function dedupeKey(url, { ignoreQueryParameters = false, similar = true } = {}) {
  const u = new URL(url);
  let path = u.pathname;
  let host = u.host.toLowerCase();
  if (similar) {
    host = stripWww(host);
    path = path.replace(/\/index\.(html?|php|aspx?)$/i, '/').replace(/\/+$/, '') || '/';
  }
  const search = ignoreQueryParameters
    ? ''
    : [...u.searchParams]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => `${k}=${v}`)
        .join('&');
  return `${similar ? '' : u.protocol}//${host}${path}${search ? `?${search}` : ''}`;
}

/** Pages and (when `documents`) parseable PDF/DOCX files are crawlable; media/assets are not. */
export function isLikelyPage(url, { documents = true } = {}) {
  const path = new URL(url).pathname;
  if (DOCUMENT_EXTENSIONS.test(path)) return documents;
  return !NON_PAGE_EXTENSIONS.test(path);
}

/** Same site per the crawl's domain rules. */
export function isSameSite(url, startUrl, { allowSubdomains = false } = {}) {
  const host = stripWww(new URL(url).hostname);
  const base = stripWww(new URL(startUrl).hostname);
  return host === base || (allowSubdomains && host.endsWith(`.${base}`));
}

/** Path prefix the crawl is confined to unless crawlEntireDomain is set. */
export function scopePrefix(startUrl) {
  const path = new URL(startUrl).pathname;
  // "/docs/intro.html" -> "/docs/", "/blog" -> "/blog", "/" -> "/"
  if (/\.[a-z0-9]+$/i.test(path)) return path.slice(0, path.lastIndexOf('/') + 1);
  return path.replace(/\/+$/, '') || '/';
}

export function compilePatterns(patterns = []) {
  return patterns.map((p) => new RegExp(p));
}
