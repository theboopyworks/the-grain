// GitHub adapter: reads repositories, READMEs, issues and pull requests through
// the official REST API. Works unauthenticated (60 req/h); set GITHUB_TOKEN to
// raise the limit to 5000 req/h. GitHub renders README and issue markdown to
// HTML for us (Accept: *.html), so the result flows cleanly through the
// HTML -> markdown pipeline instead of being double-converted.
import { config } from '../../config.js';
import { esc, htmlDoc, htmlResult, getJson, getText, isoDate } from './util.js';

const API = 'https://api.github.com';

export const name = 'github-api';
export function available() {
  return true;
}
export function status() {
  const on = Boolean(config.github.token);
  return { id: 'github', label: on ? 'GitHub API authenticated' : 'GitHub API (rate-limited)', on };
}
export function matches(url) {
  try {
    const u = new URL(url);
    if (!/(^|\.)github\.com$/i.test(u.hostname)) return false;
    return u.pathname.split('/').filter(Boolean).length >= 2; // owner/repo and deeper
  } catch {
    return false;
  }
}

function headers(accept = 'application/vnd.github+json') {
  const h = { accept, 'user-agent': 'CustomCrawl', 'x-github-api-version': '2022-11-28' };
  if (config.github.token) h.authorization = `Bearer ${config.github.token}`;
  return h;
}

async function renderRepo(owner, repo, signal) {
  const { json: info, status } = await getJson(`${API}/repos/${owner}/${repo}`, { signal, headers: headers() });
  if (status !== 200 || !info) return { status, html: null };
  const readme = await getText(`${API}/repos/${owner}/${repo}/readme`, { signal, headers: headers('application/vnd.github.html') });
  const topics = (info.topics ?? []).map(esc).join(', ');
  const body = `<article>
    <h1>${esc(info.full_name)}</h1>
    <p>${esc(info.description ?? '')}</p>
    <ul>
      <li>${info.stargazers_count} stars, ${info.forks_count} forks, ${info.open_issues_count} open issues</li>
      <li>Language: ${esc(info.language ?? 'n/a')}${topics ? `; topics: ${topics}` : ''}</li>
      <li>Updated ${isoDate(Date.parse(info.pushed_at) / 1000)}; <a href="${esc(info.html_url)}/issues">issues</a>, <a href="${esc(info.html_url)}/pulls">pull requests</a></li>
    </ul>
    ${readme.status === 200 ? `<section>${readme.text}</section>` : ''}
  </article>`;
  return { status: 200, html: htmlDoc({ title: info.full_name, description: info.description, canonical: info.html_url, body }) };
}

async function renderIssue(owner, repo, number, signal) {
  const { json: issue, status } = await getJson(`${API}/repos/${owner}/${repo}/issues/${number}`, { signal, headers: headers('application/vnd.github.full+json') });
  if (status !== 200 || !issue) return { status, html: null };
  const { json: comments } = await getJson(`${API}/repos/${owner}/${repo}/issues/${number}/comments?per_page=100`, { signal, headers: headers('application/vnd.github.full+json') });
  const thread = (comments ?? [])
    .map((c) => `<li><p><strong>${esc(c.user?.login)}</strong> on ${isoDate(Date.parse(c.created_at) / 1000)}</p>${c.body_html ?? `<p>${esc(c.body ?? '')}</p>`}</li>`)
    .join('');
  const body = `<article>
    <h1>${esc(issue.title)} #${issue.number}</h1>
    <p>${esc(issue.state)} — opened by ${esc(issue.user?.login)} on ${isoDate(Date.parse(issue.created_at) / 1000)}, ${issue.comments} comments</p>
    ${issue.body_html ?? `<p>${esc(issue.body ?? '')}</p>`}
    ${thread ? `<h2>Comments</h2><ul>${thread}</ul>` : ''}
  </article>`;
  return { status: 200, html: htmlDoc({ title: `${issue.title} · ${owner}/${repo}#${number}`, canonical: issue.html_url, body }) };
}

export async function run(url, { signal } = {}) {
  const u = new URL(url);
  const [owner, repo, section, number] = u.pathname.split('/').filter(Boolean);
  const result =
    (section === 'issues' || section === 'pull') && number
      ? await renderIssue(owner, repo, number, signal)
      : await renderRepo(owner, repo, signal);
  if (!result.html) {
    return htmlResult(name, url, result.status || 404, htmlDoc({ title: 'GitHub', body: `<p>GitHub API returned HTTP ${result.status}.</p>` }));
  }
  return htmlResult(name, url, 200, result.html);
}
