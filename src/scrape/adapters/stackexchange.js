// Stack Exchange adapter: reads questions (with answers) through the official
// Stack Exchange API 2.3, which returns rendered HTML bodies (filter
// withbody). Public without a key; set STACKEXCHANGE_KEY for a higher quota.
// Handles stackoverflow.com and other Stack Exchange sites.
import { config } from '../../config.js';
import { esc, htmlDoc, htmlResult, getJson, isoDate } from './util.js';

const API = 'https://api.stackexchange.com/2.3';
// Site API parameter per host (default: the subdomain, e.g. math.stackexchange.com -> math).
const SITES = { 'stackoverflow.com': 'stackoverflow', 'superuser.com': 'superuser', 'serverfault.com': 'serverfault', 'askubuntu.com': 'askubuntu', 'mathoverflow.net': 'mathoverflow' };
// Body + rendered comments.
const FILTER = 'withbody';

export const name = 'stackexchange-api';
export function available() {
  return true;
}
export function status() {
  const on = Boolean(config.stackExchangeKey);
  return { id: 'stackexchange', label: on ? 'Stack Exchange API keyed' : 'Stack Exchange API (low quota)', on };
}

function siteParam(hostname) {
  const host = hostname.toLowerCase().replace(/^www\./, '');
  if (SITES[host]) return SITES[host];
  if (host.endsWith('.stackexchange.com')) return host.replace('.stackexchange.com', '');
  return null;
}

export function matches(url) {
  try {
    const u = new URL(url);
    return Boolean(siteParam(u.hostname)) && /^\/questions\/\d+/.test(u.pathname);
  } catch {
    return false;
  }
}

function params(site) {
  const p = new URLSearchParams({ site, filter: FILTER });
  if (config.stackExchangeKey) p.set('key', config.stackExchangeKey);
  return p;
}

export async function run(url, { signal } = {}) {
  const u = new URL(url);
  const site = siteParam(u.hostname);
  const id = /^\/questions\/(\d+)/.exec(u.pathname)[1];
  const base = params(site);
  const { json: q, status } = await getJson(`${API}/questions/${id}?${base}`, { signal });
  const question = q?.items?.[0];
  if (status !== 200 || !question) {
    return htmlResult(name, url, status === 200 ? 404 : status, htmlDoc({ title: 'Stack Exchange', body: `<p>Stack Exchange API returned HTTP ${status}.</p>` }));
  }
  const answers = await getJson(`${API}/questions/${id}/answers?${base}&sort=votes&order=desc`, { signal });
  const items = (answers.json?.items ?? [])
    .map(
      (a) => `<li><h3>Answer${a.is_accepted ? ' (accepted)' : ''} — ${a.score} votes, by ${esc(a.owner?.display_name)}</h3>${a.body ?? ''}</li>`,
    )
    .join('');
  const tags = (question.tags ?? []).map(esc).join(', ');
  const body = `<article>
    <h1>${esc(question.title)}</h1>
    <p>${question.score} votes, ${question.answer_count} answers, asked by ${esc(question.owner?.display_name)} on ${isoDate(question.creation_date)}${tags ? `; tags: ${tags}` : ''}</p>
    ${question.body ?? ''}
    <h2>Answers</h2><ul>${items}</ul>
  </article>`;
  return htmlResult(name, url, 200, htmlDoc({ title: question.title, canonical: question.link ?? url, body }));
}
