import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../src/config.js';
import { createApp } from '../src/server.js';
import { startFixtureSite } from './fixture-site.js';

let site;
let api;
let apiBase;

before(async () => {
  config.allowLocalUrls = true;
  config.browserEnabled = false;
  config.dataDir = ':memory:';
  config.retryBaseMs = 10; // tests exercise the fetch engine deterministically
  site = await startFixtureSite();
  api = await new Promise((resolve) => {
    const server = createApp().listen(0, '127.0.0.1', () => resolve(server));
  });
  apiBase = `http://127.0.0.1:${api.address().port}`;
});

after(() => {
  site.server.close();
  api.close();
});

async function call(method, path, body) {
  const res = await fetch(`${apiBase}${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
}

async function waitForJob(path) {
  for (let i = 0; i < 200; i++) {
    const { json } = await call('GET', path);
    if (json.status !== 'scraping') return json;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('job did not finish');
}

test('scrape returns clean main-content markdown and metadata', async () => {
  const { status, json } = await call('POST', '/v2/scrape', { url: `${site.origin}/` });
  assert.equal(status, 200);
  assert.equal(json.success, true);
  const { markdown, metadata } = json.data;
  assert.match(markdown, /^# Welcome/m);
  assert.match(markdown, /Hello \*\*world\*\*/);
  assert.match(markdown, /\| Name \| Qty \|/, 'GFM table');
  assert.match(markdown, /```js\nconst x = 1;\n```/, 'fenced code with language');
  assert.doesNotMatch(markdown, /Copyright Fixture/, 'footer removed');
  assert.doesNotMatch(markdown, /analytics|color:red/, 'script/style removed');
  assert.match(markdown, new RegExp(`\\[About us\\]\\(${site.origin}/about\\)`), 'links absolutized');
  assert.equal(metadata.title, 'Home');
  assert.equal(metadata.description, 'Description of Home');
  assert.equal(metadata['og:title'], 'OG Home');
  assert.equal(metadata.ogTitle, 'OG Home');
  assert.equal(metadata.language, 'en');
  assert.equal(metadata.favicon, `${site.origin}/static/icon.png`);
  assert.equal(metadata.statusCode, 200);
  assert.equal(metadata.contentType, 'text/html');
  assert.equal(metadata.sourceURL, `${site.origin}/`);
  assert.ok(metadata.scrapeId);
  assert.deepEqual(Object.keys(json.data), ['markdown', 'metadata'], 'default format is markdown only');
});

test('scrape formats html, rawHtml, links, images', async () => {
  const { json } = await call('POST', '/v2/scrape', {
    url: `${site.origin}/`,
    formats: ['html', 'rawHtml', { type: 'links' }, 'images'],
    onlyMainContent: false,
  });
  const { html, rawHtml, links, images } = json.data;
  assert.match(rawHtml, /<script>window.analytics/);
  assert.doesNotMatch(html, /<script/);
  assert.match(html, /Copyright Fixture/, 'footer kept when onlyMainContent=false');
  assert.ok(links.includes(`${site.origin}/about`));
  assert.ok(links.includes(`${site.origin}/blog/post-1`), 'relative link resolved');
  assert.ok(links.includes('https://external.example.org/x'));
  assert.ok(!links.some((l) => l.startsWith('mailto:')));
  assert.equal(new Set(links).size, links.length, 'deduplicated');
  assert.deepEqual(images, [`${site.origin}/img/logo.png`]);
});

test('includeTags / excludeTags', async () => {
  const { json } = await call('POST', '/v2/scrape', { url: `${site.origin}/`, includeTags: ['h1', 'table'] });
  assert.match(json.data.markdown, /# Welcome/);
  assert.doesNotMatch(json.data.markdown, /Hello/);
  const ex = await call('POST', '/v2/scrape', { url: `${site.origin}/`, excludeTags: ['table', 'pre'] });
  assert.doesNotMatch(ex.json.data.markdown, /Apple|const x/);
});

test('redirects: url is final, sourceURL is requested', async () => {
  const { json } = await call('POST', '/v2/scrape', { url: `${site.origin}/old` });
  assert.equal(json.data.metadata.sourceURL, `${site.origin}/old`);
  assert.equal(json.data.metadata.url, `${site.origin}/about`);
  assert.match(json.data.markdown, /# About/);
});

test('charset decoding, JSON passthrough, upstream errors', async () => {
  const latin = await call('POST', '/v2/scrape', { url: `${site.origin}/latin1` });
  assert.match(latin.json.data.markdown, /Café crème/);
  const api2 = await call('POST', '/v2/scrape', { url: `${site.origin}/api.json` });
  assert.equal(api2.json.data.markdown, '```json\n{"ok":true}\n```');
  const missing = await call('POST', '/v2/scrape', { url: `${site.origin}/nope` });
  assert.equal(missing.status, 200);
  assert.equal(missing.json.data.metadata.statusCode, 404);
  const broken = await call('POST', '/v2/scrape', { url: `${site.origin}/broken` });
  assert.equal(broken.json.data.metadata.statusCode, 500);
});

test('validation errors use the BAD_REQUEST shape', async () => {
  const unknownKey = await call('POST', '/v2/scrape', { nope: 1 });
  assert.equal(unknownKey.status, 400);
  assert.equal(unknownKey.json.code, 'BAD_REQUEST');
  assert.match(unknownKey.json.error, /Unrecognized key/);
  assert.ok(Array.isArray(unknownKey.json.details));

  const badFormat = await call('POST', '/v2/scrape', { url: site.origin, formats: ['bogus'] });
  assert.equal(badFormat.status, 400);
  const llm = await call('POST', '/v2/scrape', { url: site.origin, formats: ['summary'] });
  assert.equal(llm.status, 400);
  assert.equal(llm.json.code, 'LLM_NOT_CONFIGURED');

  const badJson = await fetch(`${apiBase}/v2/scrape`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{' });
  assert.equal(badJson.status, 400);

  const shot = await call('POST', '/v2/scrape', { url: site.origin, formats: ['screenshot'] });
  assert.equal(shot.status, 400);
  assert.equal(shot.json.code, 'BROWSER_UNAVAILABLE');
});

test('SSRF: private addresses are blocked unless allowed', async () => {
  config.allowLocalUrls = false;
  try {
    const { status, json } = await call('POST', '/v2/scrape', { url: `${site.origin}/` });
    assert.equal(status, 200);
    assert.equal(json.data.metadata.statusCode, 403);
    assert.match(json.data.metadata.error, /private\/internal address/);
    assert.equal(json.data.markdown, '');
  } finally {
    config.allowLocalUrls = true;
  }
});

test('unknown routes and unknown jobs return 404', async () => {
  const route = await call('POST', '/v1/scrape', {});
  assert.equal(route.status, 404);
  assert.equal(route.json.code, 'NOT_FOUND');
  const job = await call('GET', '/v2/crawl/00000000-0000-0000-0000-000000000000');
  assert.equal(job.status, 404);
  assert.equal(job.json.error, 'Job not found');
});

test('API key enforcement when configured', async () => {
  config.apiKey = 'secret-test-key';
  try {
    const denied = await call('POST', '/v2/map', { url: site.origin });
    assert.equal(denied.status, 401);
    const ok = await fetch(`${apiBase}/v2/map`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer secret-test-key' },
      body: JSON.stringify({ url: site.origin }),
    });
    assert.equal(ok.status, 200);
  } finally {
    config.apiKey = null;
  }
});

test('crawl: follows links in scope, respects robots, sitemap, limit and status shape', async () => {
  const start = await call('POST', '/v2/crawl', { url: `${site.origin}/`, limit: 50, ignoreRobotsTxt: false, scrapeOptions: { formats: ['markdown'] } });
  assert.equal(start.json.success, true);
  assert.equal(start.json.url, `${apiBase}/v2/crawl/${start.json.id}`);

  const status = await waitForJob(`/v2/crawl/${start.json.id}`);
  assert.equal(status.status, 'completed');
  const urls = status.data.map((d) => new URL(d.metadata.sourceURL).pathname).sort();
  assert.deepEqual(urls, [
    '/',
    '/about',
    '/about/team',
    '/about/team/deep',
    '/blog/',
    '/blog/post-1',
    '/blog/post-2',
    '/files/report.pdf',
    '/legal',
    '/sitemap-only',
  ]);
  assert.equal(status.completed, 10);
  assert.equal(status.total, 10);
  assert.ok(status.completedAt && status.expiresAt && typeof status.duration === 'number');

  const errors = await call('GET', `/v2/crawl/${start.json.id}/errors`);
  assert.deepEqual(errors.json.robotsBlocked, [`${site.origin}/private/secret`]);
});

test('crawl: maxDiscoveryDepth, limit, include/exclude paths, path scope, sitemap skip', async () => {
  const depth = await call('POST', '/v2/crawl', { url: `${site.origin}/`, maxDiscoveryDepth: 1, sitemap: 'skip' });
  const depthStatus = await waitForJob(`/v2/crawl/${depth.json.id}`);
  const depthPaths = depthStatus.data.map((d) => new URL(d.metadata.sourceURL).pathname).sort();
  // robots.txt is ignored by default, and document links are followed.
  assert.deepEqual(depthPaths, ['/', '/about', '/blog/', '/blog/post-1', '/files/report.pdf', '/legal', '/private/secret']);

  const limited = await call('POST', '/v2/crawl', { url: `${site.origin}/`, limit: 3 });
  const limitedStatus = await waitForJob(`/v2/crawl/${limited.json.id}`);
  assert.equal(limitedStatus.data.length, 3);

  const filtered = await call('POST', '/v2/crawl', {
    url: `${site.origin}/`,
    includePaths: ['^/blog'],
    excludePaths: ['post-2'],
  });
  const filteredStatus = await waitForJob(`/v2/crawl/${filtered.json.id}`);
  const filteredPaths = filteredStatus.data.map((d) => new URL(d.metadata.sourceURL).pathname).sort();
  assert.deepEqual(filteredPaths, ['/', '/blog/', '/blog/post-1']);

  const scoped = await call('POST', '/v2/crawl', { url: `${site.origin}/about`, sitemap: 'skip' });
  const scopedStatus = await waitForJob(`/v2/crawl/${scoped.json.id}`);
  const scopedPaths = scopedStatus.data.map((d) => new URL(d.metadata.sourceURL).pathname).sort();
  assert.deepEqual(scopedPaths, ['/about', '/about/team', '/about/team/deep']);
});

test('crawl: cancel', async () => {
  const start = await call('POST', '/v2/crawl', { url: `${site.origin}/`, delay: 1 });
  const cancel = await call('DELETE', `/v2/crawl/${start.json.id}`);
  assert.equal(cancel.json.status, 'cancelled');
  const status = await call('GET', `/v2/crawl/${start.json.id}`);
  assert.equal(status.json.status, 'cancelled');
});

test('batch scrape', async () => {
  const start = await call('POST', '/v2/batch/scrape', {
    urls: [`${site.origin}/about`, `${site.origin}/blog/post-1`, 'not a url'],
    formats: ['markdown', 'links'],
  });
  assert.equal(start.json.success, true);
  assert.deepEqual(start.json.invalidURLs, ['not a url']);
  const status = await waitForJob(`/v2/batch/scrape/${start.json.id}`);
  assert.equal(status.status, 'completed');
  assert.equal(status.data.length, 2);
  assert.ok(status.data.every((d) => d.markdown && Array.isArray(d.links)));
});

test('map: start page links + sitemap, same-site, search ranking', async () => {
  const { json } = await call('POST', '/v2/map', { url: `${site.origin}/` });
  assert.equal(json.success, true);
  const urls = json.links.map((l) => l.url);
  assert.ok(urls.includes(`${site.origin}/sitemap-only`), 'from sitemap');
  assert.ok(urls.includes(`${site.origin}/about`), 'from page links');
  assert.ok(!urls.some((u) => u.includes('external.example.org')), 'external excluded');
  assert.ok(urls.some((u) => u.endsWith('.pdf')), 'documents included');
  assert.equal(json.links.find((l) => l.url === `${site.origin}/about`).title, 'About');

  const search = await call('POST', '/v2/map', { url: `${site.origin}/`, search: 'post', limit: 1 });
  assert.equal(search.json.links.length, 1);
  assert.match(search.json.links[0].url, /post/);
});
