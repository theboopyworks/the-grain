// Tests for v0.2 features: documents, retries, challenge detection, sessions,
// content dedupe, canonical/feeds discovery, resume, SSE, exports, cache,
// change tracking and LLM formats (against a fake OpenAI-compatible server).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { config } from '../src/config.js';
import { createApp } from '../src/server.js';
import { createJob, getJob } from '../src/jobs.js';
import { frontierTable } from '../src/store.js';
import { startJob } from '../src/crawl/crawler.js';
import { htmlToMarkdown } from '../src/scrape/markdown.js';
import { detectChallenge } from '../src/scrape/challenge.js';
import { NearDuplicateIndex, simhash } from '../src/crawl/simhash.js';

let site;
let llm;
let api;
let apiBase;
const hits = new Map();
const llmRequests = [];

function makePdf(text) {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    null,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Title (Fixture PDF) >>',
  ];
  const stream = `BT /F1 18 Tf 72 700 Td (${text}) Tj ET`;
  objects[3] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  let out = '%PDF-1.4\n';
  const offsets = objects.map((body, i) => {
    const offset = out.length;
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return offset;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 6 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

const longText = (seed) =>
  `<p>${Array.from({ length: 60 }, (_, i) => `Sentence ${i} about ${seed} with enough words to be meaningful content.`).join(' ')}</p>`;
const page = (title, body, head = '') =>
  `<!DOCTYPE html><html lang="en"><head><title>${title}</title>${head}</head><body><main>${body}</main></body></html>`;

function startSite() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const origin = `http://${req.headers.host}`;
      const { pathname } = new URL(req.url, origin);
      const count = (hits.get(pathname) ?? 0) + 1;
      hits.set(pathname, count);
      const html = (status, body, headers = {}) => {
        res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', ...headers });
        res.end(body);
      };
      switch (pathname) {
        case '/':
          return html(
            200,
            page(
              'Feature home',
              `<h1>Home</h1>${longText('home')}<a href="/dupe-a">A</a><a href="/dupe-b">B</a><a href="/alias">Alias</a><a href="/doc.pdf">PDF</a>`,
              `<link rel="alternate" type="application/rss+xml" href="/feed.xml">`,
            ),
          );
        case '/dupe-a':
        case '/dupe-b':
          return html(200, page(pathname, `<h1>Same</h1>${longText('duplicate')}`));
        case '/alias':
          return html(200, page('Alias', `<h1>Alias</h1>${longText('alias')}`, `<link rel="canonical" href="${origin}/canonical-page">`));
        case '/canonical-page':
          return html(200, page('Canonical', `<h1>Canonical</h1>${longText('alias')}`));
        case '/feed.xml':
          res.writeHead(200, { 'content-type': 'application/rss+xml' });
          return res.end(`<?xml version="1.0"?><rss><channel><item><link>${origin}/from-feed</link></item></channel></rss>`);
        case '/from-feed':
          return html(200, page('From feed', `<h1>Feed item</h1>${longText('feed')}`));
        case '/doc.pdf':
          res.writeHead(200, { 'content-type': 'application/pdf' });
          return res.end(makePdf('Hello from a PDF document'));
        case '/flaky':
          return count === 1 ? html(503, 'busy') : html(200, page('Flaky', '<p>Recovered after retry</p>'));
        case '/ratelimited':
          return count === 1 ? html(429, 'slow down', { 'retry-after': '0' }) : html(200, page('Limited', '<p>Allowed now</p>'));
        case '/cf':
          return html(403, '<html><head><title>Just a moment...</title></head><body><script src="https://challenges.cloudflare.com/cdn-cgi/challenge-platform/x.js"></script></body></html>');
        case '/account': {
          const loggedIn = /session=abc123/.test(req.headers.cookie ?? '');
          return html(loggedIn ? 200 : 401, page('Account', loggedIn ? '<p>Welcome back, member</p>' : '<p>Please log in</p>'));
        }
        case '/counter':
          return html(200, page('Counter', `<p>Line one</p><p>Visit number ${count}</p>`));
        default:
          return html(404, page('404', 'Not found'));
      }
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, origin: `http://127.0.0.1:${server.address().port}` }));
  });
}

function startFakeLlm() {
  return new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      let body = '';
      for await (const chunk of req) body += chunk;
      const request = JSON.parse(body);
      llmRequests.push(request);
      const content = request.response_format ? JSON.stringify({ heading: 'Home', count: 3 }) : 'A short summary.';
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }));
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${server.address().port}/v1` }));
  });
}

before(async () => {
  config.allowLocalUrls = true;
  config.browserEnabled = false;
  config.dataDir = ':memory:';
  config.retryBaseMs = 10;
  config.respectRobotsTxt = false;
  config.llm.apiKey = null;
  site = await startSite();
  llm = await startFakeLlm();
  api = await new Promise((resolve) => {
    const server = createApp().listen(0, '127.0.0.1', () => resolve(server));
  });
  apiBase = `http://127.0.0.1:${api.address().port}`;
});

after(() => {
  site.server.close();
  llm.server.close();
  api.close();
});

async function call(method, path, body) {
  const res = await fetch(`${apiBase}${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* non-JSON */
  }
  return { status: res.status, json, text, headers: res.headers };
}

async function waitForJob(path) {
  for (let i = 0; i < 300; i++) {
    const { json } = await call('GET', path);
    if (json.status !== 'scraping') return json;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('job did not finish');
}

test('PDF documents are parsed to markdown with metadata', async () => {
  const { json } = await call('POST', '/v2/scrape', { url: `${site.origin}/doc.pdf` });
  assert.equal(json.success, true, JSON.stringify(json));
  assert.match(json.data.markdown, /Hello from a PDF document/);
  assert.equal(json.data.metadata.contentType, 'application/pdf');
  assert.equal(json.data.metadata.numPages, 1);
  assert.equal(json.data.metadata.title, 'Fixture PDF');
});

test('PDF parsing can be disabled with parsers: []', async () => {
  const { status, json } = await call('POST', '/v2/scrape', { url: `${site.origin}/doc.pdf`, parsers: [] });
  assert.equal(status, 400);
  assert.equal(json.code, 'UNSUPPORTED_DOCUMENT');
});

test('transient 503 and 429 are retried', async () => {
  const flaky = await call('POST', '/v2/scrape', { url: `${site.origin}/flaky` });
  assert.equal(flaky.json.data.metadata.statusCode, 200);
  assert.match(flaky.json.data.markdown, /Recovered after retry/);
  const limited = await call('POST', '/v2/scrape', { url: `${site.origin}/ratelimited` });
  assert.equal(limited.json.data.metadata.statusCode, 200);
});

test('bot challenges are detected and reported (no browser available)', async () => {
  const { json } = await call('POST', '/v2/scrape', { url: `${site.origin}/cf` });
  assert.equal(json.success, true);
  assert.equal(json.data.metadata.blocked, 'cloudflare');
  assert.match(json.data.metadata.error, /Blocked by cloudflare/);
  assert.equal(detectChallenge(200, '<html><title>Normal</title><p>hello</p></html>'), null);
  assert.equal(detectChallenge(403, '<div class="g-recaptcha"></div> verify you are human'), 'captcha');
});

test('login sessions from imported cookies unlock pages', async () => {
  const anonymous = await call('POST', '/v2/scrape', { url: `${site.origin}/account` });
  assert.equal(anonymous.json.data.metadata.statusCode, 401);

  const created = await call('POST', '/v2/sessions', {
    name: 'member',
    cookies: [{ name: 'session', value: 'abc123', domain: '127.0.0.1', path: '/' }],
  });
  assert.equal(created.json.success, true, JSON.stringify(created.json));
  assert.deepEqual(created.json.session, { name: 'member', cookies: 1, domains: ['127.0.0.1'] });

  const netscape = await call('POST', '/v2/sessions', { name: 'txt', cookies: '127.0.0.1\tFALSE\t/\tFALSE\t0\tsession\tabc123\n' });
  assert.equal(netscape.json.session.cookies, 1);

  const member = await call('POST', '/v2/scrape', { url: `${site.origin}/account`, session: 'member' });
  assert.equal(member.json.data.metadata.statusCode, 200);
  assert.match(member.json.data.markdown, /Welcome back, member/);

  const list = await call('GET', '/v2/sessions');
  assert.deepEqual(list.json.sessions.map((s) => s.name).sort(), ['member', 'txt']);
  assert.equal((await call('DELETE', '/v2/sessions/txt')).json.success, true);
  assert.equal((await call('POST', '/v2/scrape', { url: site.origin, session: 'nope' })).status, 404);
  assert.equal((await call('POST', '/v2/sessions', { name: '../evil', cookies: [] })).status, 400);
});

test('crawl: content dedupe, canonical aliases, RSS feeds, PDFs; SSE stream; exports', async () => {
  const start = await call('POST', '/v2/crawl', { url: `${site.origin}/`, sitemap: 'skip' });
  const status = await waitForJob(`/v2/crawl/${start.json.id}`);
  const paths = status.data.map((d) => new URL(d.metadata.sourceURL).pathname).sort();
  // dupe-a and dupe-b are identical (whichever is crawled second is skipped);
  // /canonical-page is never fetched because /alias declares it as canonical.
  const dupes = paths.filter((p) => p.startsWith('/dupe-'));
  assert.equal(dupes.length, 1);
  assert.deepEqual(paths.filter((p) => !p.startsWith('/dupe-')), ['/', '/alias', '/doc.pdf', '/from-feed']);
  assert.equal(status.duplicatesSkipped, 1);

  // SSE replays everything for a finished job, then "done".
  const stream = await call('GET', `/v2/crawl/${start.json.id}/stream`);
  assert.match(stream.headers.get('content-type'), /text\/event-stream/);
  assert.equal((stream.text.match(/^event: document$/gm) ?? []).length, 5);
  assert.match(stream.text, /event: done\ndata: \{"status":"completed"/);

  const jsonl = await call('GET', `/v2/crawl/${start.json.id}/export?format=jsonl`);
  assert.equal(jsonl.text.trim().split('\n').length, 5);
  const llmsTxt = await call('GET', `/v2/crawl/${start.json.id}/export?format=llms.txt`);
  assert.match(llmsTxt.text, /^# .+\n/);
  assert.match(llmsTxt.text, /## Pages\n\n- \[/);
  const zip = await fetch(`${apiBase}/v2/crawl/${start.json.id}/export?format=zip`);
  const bytes = Buffer.from(await zip.arrayBuffer());
  assert.equal(bytes.readUInt32LE(0), 0x04034b50, 'zip local header');
  assert.equal(bytes.readUInt16LE(bytes.length - 12), 5, 'five files in the zip');
  assert.equal((await call('GET', `/v2/crawl/${start.json.id}/export?format=nope`)).status, 400);

  const jobs = await call('GET', '/v2/jobs');
  assert.ok(jobs.json.jobs.some((j) => j.id === start.json.id && j.completed === 5));
});

test('an interrupted crawl resumes from its stored frontier', async () => {
  const job = createJob('crawl', {
    url: `${site.origin}/`,
    includePaths: [],
    excludePaths: [],
    limit: 10,
    maxDiscoveryDepth: 0,
    sitemap: 'skip',
    deduplicateSimilarURLs: true,
    scrapeOptions: { formats: ['markdown'] },
  });
  const port = new URL(site.origin).port;
  // Simulate a crash: the start page was in flight and one more URL queued.
  frontierTable.add(job.id, `//127.0.0.1:${port}/`, `${site.origin}/`, 0, 'inflight');
  frontierTable.add(job.id, `//127.0.0.1:${port}/counter`, `${site.origin}/counter`, 0);
  startJob(job, { resume: true });
  const status = await waitForJob(`/v2/crawl/${job.id}`);
  const paths = status.data.map((d) => new URL(d.metadata.sourceURL).pathname).sort();
  assert.deepEqual(paths, ['/', '/counter']);
  assert.equal(getJob(job.id).status, 'completed');
});

test('maxAge serves cached documents; changeTracking reports new/changed with a diff', async () => {
  const first = await call('POST', '/v2/scrape', { url: `${site.origin}/counter`, maxAge: 60_000 });
  assert.equal(first.json.data.metadata.cacheState, 'miss');
  const second = await call('POST', '/v2/scrape', { url: `${site.origin}/counter`, maxAge: 60_000 });
  assert.equal(second.json.data.metadata.cacheState, 'hit');
  assert.equal(second.json.data.markdown, first.json.data.markdown);

  const formats = ['markdown', { type: 'changeTracking', tag: 't1' }];
  const a = await call('POST', '/v2/scrape', { url: `${site.origin}/counter`, formats });
  assert.equal(a.json.data.changeTracking.changeStatus, 'new');
  const b = await call('POST', '/v2/scrape', { url: `${site.origin}/counter`, formats });
  assert.equal(b.json.data.changeTracking.changeStatus, 'changed');
  assert.match(b.json.data.changeTracking.diff.text, /^-Visit number \d+$/m);
  assert.match(b.json.data.changeTracking.diff.text, /^\+Visit number \d+$/m);
});

test('LLM formats: json extraction and summary via an OpenAI-compatible endpoint', async () => {
  const missing = await call('POST', '/v2/scrape', { url: site.origin, formats: [{ type: 'json', prompt: 'x' }] });
  assert.equal(missing.json.code, 'LLM_NOT_CONFIGURED');

  const saved = config.llm;
  config.llm = { ...saved, apiKey: 'test', baseUrl: llm.base, model: 'fake-model' };
  try {
    const schema = { type: 'object', properties: { heading: { type: 'string' }, count: { type: 'number' } } };
    const { json } = await call('POST', '/v2/scrape', {
      url: site.origin,
      formats: ['markdown', 'summary', { type: 'json', schema, prompt: 'Get the heading' }],
    });
    assert.deepEqual(json.data.json, { heading: 'Home', count: 3 });
    assert.equal(json.data.summary, 'A short summary.');
    const extraction = llmRequests.find((r) => r.response_format?.type === 'json_schema');
    assert.equal(extraction.model, 'fake-model');
    assert.deepEqual(extraction.response_format.json_schema.schema, schema);
    assert.match(extraction.messages[1].content, /Get the heading/);
  } finally {
    config.llm = saved;
  }
});

test('markdown survives malformed tables; layout vs data tables', () => {
  const md = htmlToMarkdown('<tr><td>orphan</td></tr><table><tr><td>a</td><td>b</td></tr><tr><td>c</td></tr></table>');
  assert.match(md, /orphan/);
  assert.match(md, /\| a \| b \|\n\| --- \| --- \|\n\| c \|  \|/);
  assert.equal(htmlToMarkdown('<table><tr><td><p>Just a layout cell</p></td></tr></table>'), 'Just a layout cell');
});

test('simhash flags near-duplicates, not different pages', () => {
  const index = new NearDuplicateIndex(3);
  const base = Array.from({ length: 200 }, (_, i) => `word${i}`).join(' ');
  assert.equal(index.checkAndAdd(simhash(base), 'a'), null);
  assert.equal(index.checkAndAdd(simhash(`${base} footer`), 'b'), 'a');
  assert.equal(index.checkAndAdd(simhash(Array.from({ length: 200 }, (_, i) => `other${i}`).join(' ')), 'c'), null);
});

test('dashboard is served at /', async () => {
  const res = await fetch(`${apiBase}/`);
  assert.equal(res.status, 200);
  assert.match(await res.text(), /<title>CustomCrawl<\/title>/);
});

test('Reddit adapter reads listings and threads through the OAuth API', async () => {
  const { resetRedditToken } = await import('../src/scrape/adapters/reddit.js');
  const seen = [];
  const fake = await new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, ua: req.headers['user-agent'] });
      res.writeHead(200, { 'content-type': 'application/json' });
      if (req.url === '/api/v1/access_token') return res.end(JSON.stringify({ access_token: 'tok', expires_in: 3600 }));
      const post = { title: 'Hello <world>', permalink: '/r/test/comments/abc/hello/', score: 42, num_comments: 1, author: 'alice', subreddit: 'test', is_self: true, selftext: 'Body text', selftext_html: '<div><p>Body text</p></div>', created_utc: 1700000000 };
      if (req.url.startsWith('/r/test/comments/abc/hello/.json')) {
        const comment = { kind: 't1', data: { author: 'bob', score: 5, body_html: '<div><p>Nice post</p></div>', replies: { data: { children: [{ kind: 't1', data: { author: 'carol', score: 2, body_html: '<p>Agreed</p>', replies: '' } }] } } } };
        return res.end(JSON.stringify([{ data: { children: [{ kind: 't3', data: post }] } }, { data: { children: [comment] } }]));
      }
      res.end(JSON.stringify({ kind: 'Listing', data: { after: 't3_next', children: [{ kind: 't3', data: post }] } }));
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
  const base = `http://127.0.0.1:${fake.address().port}`;
  const saved = config.reddit;
  config.reddit = { ...saved, clientId: 'id', clientSecret: 'secret', authUrl: `${base}/api/v1/access_token`, apiBase: base };
  resetRedditToken();
  try {
    const listing = await call('POST', '/v2/scrape', { url: 'https://www.reddit.com/r/test/', formats: ['markdown', 'links'] });
    assert.equal(listing.json.data.metadata.engine, 'reddit-api');
    assert.match(listing.json.data.markdown, /\[Hello <world>\]\(https:\/\/www\.reddit\.com\/r\/test\/comments\/abc\/hello\/\)/);
    assert.ok(listing.json.data.links.includes('https://www.reddit.com/r/test/?after=t3_next'));

    const thread = await call('POST', '/v2/scrape', { url: 'https://www.reddit.com/r/test/comments/abc/hello/' });
    assert.match(thread.json.data.markdown, /# Hello <world>/);
    assert.match(thread.json.data.markdown, /Nice post/);
    assert.match(thread.json.data.markdown, /Agreed/);

    assert.equal(seen.filter((r) => r.url === '/api/v1/access_token').length, 1, 'token is cached');
    assert.equal(seen[0].auth, `Basic ${Buffer.from('id:secret').toString('base64')}`);
    assert.ok(seen.slice(1).every((r) => r.auth === 'Bearer tok' && /CustomCrawl/.test(r.ua)));
  } finally {
    config.reddit = saved;
    fake.close();
  }
});

test('adapter registry routes URLs and respects login sessions', async () => {
  const { adapterFor } = await import('../src/scrape/adapters/index.js');
  assert.equal(adapterFor('https://news.ycombinator.com/')?.name, 'hackernews-api');
  assert.equal(adapterFor('https://en.wikipedia.org/wiki/Web_crawler')?.name, 'wikipedia-api');
  assert.equal(adapterFor('https://github.com/nodejs/node')?.name, 'github-api');
  assert.equal(adapterFor('https://stackoverflow.com/questions/11227809')?.name, 'stackexchange-api');
  assert.equal(adapterFor('https://youtu.be/dQw4w9WgXcQ')?.name, 'youtube-api');
  assert.equal(adapterFor('https://example.com/'), null);
  // Reddit needs credentials, so it is not available by default.
  assert.equal(adapterFor('https://www.reddit.com/r/x/'), null);
});

test('adapter helpers parse their URLs', async () => {
  const yt = await import('../src/scrape/adapters/youtube.js');
  assert.ok(yt.matches('https://www.youtube.com/watch?v=abc123DEF_-'));
  assert.ok(yt.matches('https://youtu.be/abc123DEF_-'));
  assert.ok(yt.matches('https://www.youtube.com/shorts/abc123DEF_-'));
  assert.ok(!yt.matches('https://www.youtube.com/'));
  const se = await import('../src/scrape/adapters/stackexchange.js');
  assert.ok(se.matches('https://stackoverflow.com/questions/11227809/title'));
  assert.ok(se.matches('https://math.stackexchange.com/questions/5/x'));
  assert.ok(!se.matches('https://stackoverflow.com/users/1'));
  const wiki = await import('../src/scrape/adapters/wikipedia.js');
  assert.ok(wiki.matches('https://en.wikipedia.org/wiki/Node.js'));
  assert.ok(!wiki.matches('https://en.wikipedia.org/w/index.php?title=x'));
});

test('Hacker News adapter renders front pages and threads via the Firebase API', async () => {
  const items = {
    1: { id: 1, type: 'story', title: 'Show HN: a thing', url: 'https://example.com/thing', score: 120, by: 'ada', descendants: 2, time: 1700000000, kids: [2] },
    2: { id: 2, type: 'comment', by: 'bob', text: '<p>Great work</p>', time: 1700000100, kids: [3] },
    3: { id: 3, type: 'comment', by: 'cleo', text: '<p>Agreed</p>', time: 1700000200 },
  };
  const fake = await new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      if (req.url === '/topstories.json') return res.end(JSON.stringify([1]));
      const m = /^\/item\/(\d+)\.json/.exec(req.url);
      return res.end(JSON.stringify(m ? (items[m[1]] ?? null) : null));
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
  const saved = config.hackerNewsApi;
  config.hackerNewsApi = `http://127.0.0.1:${fake.address().port}`;
  try {
    const front = await call('POST', '/v2/scrape', { url: 'https://news.ycombinator.com/', formats: ['markdown', 'links'] });
    assert.equal(front.json.data.metadata.engine, 'hackernews-api');
    assert.match(front.json.data.markdown, /Show HN: a thing/);
    assert.ok(front.json.data.links.includes('https://example.com/thing'));

    const thread = await call('POST', '/v2/scrape', { url: 'https://news.ycombinator.com/item?id=1' });
    assert.match(thread.json.data.markdown, /# Show HN: a thing/);
    assert.match(thread.json.data.markdown, /Great work/);
    assert.match(thread.json.data.markdown, /Agreed/);
  } finally {
    config.hackerNewsApi = saved;
    fake.close();
  }
});

test('/v2/parse turns a PDF URL into markdown (no LLM needed)', async () => {
  const { status, json } = await call('POST', '/v2/parse', { url: `${site.origin}/doc.pdf` });
  assert.equal(status, 200);
  assert.equal(json.success, true);
  assert.match(json.data.markdown, /Hello from a PDF document/);
  assert.equal(json.data.metadata.numPages, 1);
});

test('/v2/extract needs an LLM, then returns one structured object from many URLs', async () => {
  const notConfigured = await call('POST', '/v2/extract', { urls: [site.origin], prompt: 'x' });
  assert.equal(notConfigured.status, 400);
  assert.equal(notConfigured.json.code, 'LLM_NOT_CONFIGURED');

  const requires = await call('POST', '/v2/extract', { urls: [site.origin] });
  assert.equal(requires.status, 400); // neither prompt nor schema

  const saved = config.llm;
  config.llm = { ...saved, apiKey: 'test', baseUrl: llm.base, model: 'fake-model' };
  try {
    const schema = { type: 'object', properties: { heading: { type: 'string' }, count: { type: 'number' } } };
    const { status, json } = await call('POST', '/v2/extract', {
      urls: [site.origin, `${site.origin}/from-feed`],
      schema,
      prompt: 'Get the heading',
    });
    assert.equal(status, 200);
    assert.deepEqual(json.data, { heading: 'Home', count: 3 });
    assert.equal(json.sources.length, 2);
    assert.ok(json.sources.every((s) => s.status === 'ok'));
    // Both pages' markdown reached the model in one request.
    const req = llmRequests.at(-1);
    assert.match(req.messages[1].content, new RegExp(`Source: ${site.origin}/from-feed`));
  } finally {
    config.llm = saved;
  }
});

function startFakeSearxng(results) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      assert.match(req.url, /^\/search\?/);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ results }));
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

test('/v2/search returns 400 until SEARXNG_URL is set, then searches (and can scrape results)', async () => {
  const off = await call('POST', '/v2/search', { query: 'anything' });
  assert.equal(off.status, 400);
  assert.equal(off.json.code, 'SEARCH_NOT_CONFIGURED');

  const searxng = await startFakeSearxng([
    { url: site.origin, title: 'Home', content: 'the home page' },
    { url: `${site.origin}/from-feed`, title: 'Feed', content: 'a feed item' },
  ]);
  const saved = config.search;
  config.search = { searxngUrl: `http://127.0.0.1:${searxng.address().port}` };
  try {
    const links = await call('POST', '/v2/search', { query: 'home', limit: 2 });
    assert.equal(links.status, 200);
    assert.equal(links.json.data.length, 2);
    assert.deepEqual(links.json.data[0], { url: site.origin, title: 'Home', description: 'the home page' });

    const scraped = await call('POST', '/v2/search', { query: 'home', limit: 1, scrapeOptions: { formats: ['markdown'] } });
    assert.equal(scraped.status, 200);
    assert.match(scraped.json.data[0].markdown, /Home/);
    assert.equal(scraped.json.data[0].url, site.origin);
  } finally {
    config.search = saved;
    searxng.close();
  }
});
