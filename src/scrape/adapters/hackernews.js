// Hacker News adapter: reads front pages and item threads through the official
// Firebase API (https://github.com/HackerNews/API), which is public and needs
// no key. Handles news.ycombinator.com URLs.
import { config } from '../../config.js';
import { esc, htmlDoc, htmlResult, getJson, isoDate } from './util.js';

const api = () => config.hackerNewsApi;
const LISTS = {
  '/': 'topstories',
  '/news': 'topstories',
  '/newest': 'newstories',
  '/ask': 'askstories',
  '/show': 'showstories',
  '/jobs': 'jobstories',
  '/best': 'beststories',
};
const MAX_LIST = 30;
const MAX_COMMENT_DEPTH = 6;

export const name = 'hackernews-api';
export function available() {
  return true;
}
export function matches(url) {
  try {
    const u = new URL(url);
    return /(^|\.)news\.ycombinator\.com$/i.test(u.hostname);
  } catch {
    return false;
  }
}

const hnItem = (id) => `https://news.ycombinator.com/item?id=${id}`;

async function fetchItem(id, signal) {
  const { json } = await getJson(`${api()}/item/${id}.json`, { signal });
  return json;
}

async function renderComments(ids, depth, signal, budget) {
  if (!ids?.length || depth > MAX_COMMENT_DEPTH || budget.n <= 0) return '';
  const parts = [];
  for (const id of ids) {
    if (budget.n <= 0) break;
    budget.n--;
    const c = await fetchItem(id, signal);
    if (!c || c.deleted || c.dead) continue;
    const kids = await renderComments(c.kids, depth + 1, signal, budget);
    parts.push(`<li><p><strong>${esc(c.by)}</strong> on ${isoDate(c.time)}</p>${c.text ?? ''}${kids}</li>`);
  }
  return parts.length ? `<ul>${parts.join('')}</ul>` : '';
}

async function renderList(listKey, signal) {
  const { json: ids } = await getJson(`${api()}/${listKey}.json`, { signal });
  const top = (ids ?? []).slice(0, MAX_LIST);
  const items = await Promise.all(top.map((id) => fetchItem(id, signal)));
  const body = items
    .filter(Boolean)
    .map((it) => {
      const target = it.url ?? hnItem(it.id);
      const host = it.url ? ` <span>(${esc(new URL(it.url).hostname.replace(/^www\./, ''))})</span>` : '';
      return `<article><h2><a href="${esc(target)}">${esc(it.title)}</a></h2>
        <p>${it.score ?? 0} points by ${esc(it.by)} on ${isoDate(it.time)}, <a href="${esc(hnItem(it.id))}">${it.descendants ?? 0} comments</a>${host}</p></article>`;
    })
    .join('\n');
  return htmlDoc({ title: `Hacker News: ${listKey}`, body });
}

async function renderItem(id, signal) {
  const it = await fetchItem(id, signal);
  if (!it) return null;
  if (it.type === 'comment') {
    // A permalinked comment: render it and its subtree.
    const kids = await renderComments(it.kids, 1, signal, { n: 200 });
    return htmlDoc({ title: `Comment by ${it.by} | Hacker News`, canonical: hnItem(it.id), body: `<article><p><strong>${esc(it.by)}</strong></p>${it.text ?? ''}${kids}</article>` });
  }
  const link = it.url ? `<p>Link: <a href="${esc(it.url)}">${esc(it.url)}</a></p>` : '';
  const comments = await renderComments(it.kids, 1, signal, { n: 200 });
  return htmlDoc({
    title: `${it.title ?? 'Item'} | Hacker News`,
    description: it.text ? it.text.replace(/<[^>]+>/g, '') : it.title,
    canonical: hnItem(it.id),
    body: `<article><h1>${esc(it.title ?? '')}</h1>
      <p>${it.score ?? 0} points by ${esc(it.by)} on ${isoDate(it.time)}, ${it.descendants ?? 0} comments</p>
      ${link}${it.text ?? ''}<h2>Comments</h2>${comments}</article>`,
  });
}

export async function run(url, { signal } = {}) {
  const u = new URL(url);
  let html;
  if (u.pathname === '/item') {
    html = await renderItem(u.searchParams.get('id'), signal);
  } else {
    const listKey = LISTS[u.pathname.replace(/\/+$/, '') || '/'] ?? 'topstories';
    html = await renderList(listKey, signal);
  }
  if (!html) return htmlResult(name, url, 404, htmlDoc({ title: 'Not found', body: '<p>Hacker News item not found.</p>' }));
  return htmlResult(name, url, 200, html);
}
