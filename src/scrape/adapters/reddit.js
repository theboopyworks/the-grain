// Reddit adapter: reads subreddits, posts and comment threads through Reddit's
// official OAuth API (app-only, client credentials) instead of scraping pages.
// Enabled when REDDIT_CLIENT_ID and REDDIT_CLIENT_SECRET are set (create a
// "script" app at https://www.reddit.com/prefs/apps). The API result is
// rendered as HTML so the normal markdown, links and crawl pipeline applies.
import { config } from '../../config.js';
import { guardedFetch } from '../../net/http.js';

const HOSTS = /^(www\.|old\.|new\.|np\.|m\.)?reddit\.com$/i;
const SKIP = /^\/(api|login|register|settings|prefs|message|submit|media|gallery)\b/i;
const MAX_COMMENT_DEPTH = 8;

let token = null; // { value, expiresAt }

export const name = 'reddit-api';

export function available() {
  return Boolean(config.reddit.clientId && config.reddit.clientSecret);
}

export function status() {
  return { id: 'reddit', label: available() ? 'Reddit API connected' : 'Reddit API not set up', on: available() };
}

export function matches(url) {
  try {
    const u = new URL(url);
    return HOSTS.test(u.hostname) && !SKIP.test(u.pathname);
  } catch {
    return false;
  }
}

async function accessToken(signal) {
  if (token && token.expiresAt > Date.now() + 60_000) return token.value;
  const { clientId, clientSecret, authUrl, userAgent } = config.reddit;
  const res = await guardedFetch(authUrl, {
    method: 'POST',
    signal,
    headers: {
      authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`,
      'content-type': 'application/x-www-form-urlencoded',
      'user-agent': userAgent,
    },
    body: 'grant_type=client_credentials',
  });
  let json = {};
  try {
    json = JSON.parse(res.body.toString('utf8'));
  } catch {
    /* handled below */
  }
  if (res.status !== 200 || !json.access_token) {
    throw new Error(`Reddit OAuth failed (HTTP ${res.status}): check REDDIT_CLIENT_ID / REDDIT_CLIENT_SECRET`);
  }
  token = { value: json.access_token, expiresAt: Date.now() + (json.expires_in ?? 3600) * 1000 };
  return token.value;
}

/** Clears the cached OAuth token (tests). */
export function resetRedditToken() {
  token = null;
}

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const site = (path) => `https://www.reddit.com${path}`;
const when = (utc) => (utc ? new Date(utc * 1000).toISOString().slice(0, 10) : '');

function postBody(p) {
  if (p.selftext_html) return p.selftext_html;
  if (p.selftext) return `<p>${esc(p.selftext)}</p>`;
  return '';
}

function renderListing(listing, pageUrl) {
  const posts = listing.data.children.filter((c) => c.kind === 't3').map((c) => c.data);
  const name = new URL(pageUrl).pathname.replace(/\/+$/, '') || '/';
  const items = posts.map((p) => {
    const external = p.is_self ? '' : ` <a href="${esc(p.url)}">(${esc(p.domain)})</a>`;
    return `<article>
      <h2><a href="${esc(site(p.permalink))}">${esc(p.title)}</a></h2>
      <p>${p.score} points, ${p.num_comments} comments, by u/${esc(p.author)} in r/${esc(p.subreddit)} on ${when(p.created_utc)}${external}</p>
      ${postBody(p)}
    </article>`;
  });
  const after = listing.data.after;
  let next = null;
  if (after) {
    const u = new URL(pageUrl);
    u.searchParams.set('after', after);
    next = u.href;
  }
  return `<!DOCTYPE html><html lang="en"><head><title>${esc(name)} - Reddit</title>
    ${next ? `<link rel="next" href="${esc(next)}">` : ''}</head>
    <body><main><h1>${esc(name)}</h1>${items.join('\n')}
    ${next ? `<p><a href="${esc(next)}">Next page</a></p>` : ''}</main></body></html>`;
}

function renderComments(children, depth) {
  if (depth > MAX_COMMENT_DEPTH) return '';
  const items = children
    .filter((c) => c.kind === 't1')
    .map((c) => {
      const d = c.data;
      const replies = d.replies?.data?.children ? renderComments(d.replies.data.children, depth + 1) : '';
      return `<li><p><strong>u/${esc(d.author)}</strong> (${d.score} points)</p>${d.body_html ?? `<p>${esc(d.body)}</p>`}${replies}</li>`;
    });
  return items.length ? `<ul>${items.join('')}</ul>` : '';
}

function renderThread([postListing, commentListing]) {
  const p = postListing.data.children[0].data;
  const link = p.is_self ? '' : `<p>Link: <a href="${esc(p.url)}">${esc(p.url)}</a></p>`;
  return `<!DOCTYPE html><html lang="en"><head><title>${esc(p.title)} : r/${esc(p.subreddit)}</title>
    <meta name="description" content="${esc((p.selftext ?? '').slice(0, 300))}">
    <link rel="canonical" href="${esc(site(p.permalink))}"></head>
    <body><main><article>
      <h1>${esc(p.title)}</h1>
      <p>${p.score} points, ${p.num_comments} comments, posted by u/${esc(p.author)} in <a href="${esc(site(`/r/${p.subreddit}/`))}">r/${esc(p.subreddit)}</a> on ${when(p.created_utc)}</p>
      ${link}${postBody(p)}
      <h2>Comments</h2>${renderComments(commentListing.data.children, 0)}
    </article></main></body></html>`;
}

/**
 * Fetches a Reddit URL through the OAuth API and returns an engine result
 * shaped like the fetch engine's, with Reddit's data rendered as HTML.
 */
export async function run(url, { signal } = {}) {
  const u = new URL(url);
  const apiUrl = new URL(`${u.pathname.replace(/\/+$/, '')}/.json`, config.reddit.apiBase);
  for (const [k, v] of u.searchParams) apiUrl.searchParams.set(k, v);
  apiUrl.searchParams.set('raw_json', '1');
  if (!apiUrl.searchParams.has('limit')) apiUrl.searchParams.set('limit', '100');

  const res = await guardedFetch(apiUrl.href, {
    signal,
    headers: { authorization: `Bearer ${await accessToken(signal)}`, 'user-agent': config.reddit.userAgent },
  });
  if (res.status === 401) token = null;
  let html = null;
  if (res.status === 200) {
    const json = JSON.parse(res.body.toString('utf8'));
    if (Array.isArray(json)) html = renderThread(json);
    else if (json.kind === 'Listing') html = renderListing(json, url);
  }
  html ??= `<!DOCTYPE html><html><head><title>Reddit API error</title></head><body><main><p>Reddit API returned HTTP ${res.status} for ${esc(url)}</p></main></body></html>`;
  return {
    engine: name,
    url,
    statusCode: res.status,
    contentType: 'text/html',
    retryAfterMs: null,
    rawBody: Buffer.from(html),
    body: html,
  };
}
