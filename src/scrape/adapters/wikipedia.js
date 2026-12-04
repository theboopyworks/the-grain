// Wikipedia / MediaWiki adapter: reads articles through the public REST API
// (/api/rest_v1/page/html), which returns clean article HTML without the site
// chrome, navboxes or edit links. Handles the well-known Wikimedia wikis.
import { esc, htmlDoc, htmlResult, getText } from './util.js';

const WIKIMEDIA = /\.(wikipedia|wiktionary|wikibooks|wikinews|wikiquote|wikisource|wikiversity|wikivoyage)\.org$/i;

export const name = 'wikipedia-api';
export function available() {
  return true;
}
export function matches(url) {
  try {
    const u = new URL(url);
    return WIKIMEDIA.test(u.hostname) && /^\/wiki\/.+/.test(u.pathname);
  } catch {
    return false;
  }
}

export async function run(url, { signal } = {}) {
  const u = new URL(url);
  const title = u.pathname.replace(/^\/wiki\//, '');
  const api = `${u.origin}/api/rest_v1/page/html/${encodeURIComponent(decodeURIComponent(title))}`;
  const { status, text } = await getText(api, { signal, headers: { accept: 'text/html' } });
  if (status !== 200) {
    return htmlResult(name, url, status, htmlDoc({ title: 'Wikipedia', body: `<p>Wikipedia API returned HTTP ${status}.</p>` }));
  }
  const heading = decodeURIComponent(title).replace(/_/g, ' ');
  // The REST body is a full <html> document of article content; wrap its <body>
  // in a <main> with a canonical link so cleaning keeps the real article.
  const inner = /<body[^>]*>([\s\S]*)<\/body>/i.exec(text)?.[1] ?? text;
  const html = htmlDoc({ title: `${heading} - Wikipedia`, canonical: url, body: `<article><h1>${esc(heading)}</h1>${inner}</article>` });
  return htmlResult(name, url, 200, html);
}
