// Side-by-side probe of Firecrawl and CustomCrawl with identical requests.
// Usage: node research/compare.mjs [firecrawlBase] [customcrawlBase]
const [FC = 'http://localhost:3002', CC = 'http://localhost:3010'] = process.argv.slice(2);
const HEADERS = { 'content-type': 'application/json', authorization: 'Bearer fc-local-test' };

async function call(base, method, path, body) {
  const started = Date.now();
  const res = await fetch(base + path, { method, headers: HEADERS, body: body && JSON.stringify(body) });
  const json = await res.json().catch(() => null);
  return { status: res.status, ms: Date.now() - started, json };
}

async function crawl(base, body) {
  const started = Date.now();
  const start = await call(base, 'POST', '/v2/crawl', body);
  if (!start.json?.id) return start;
  for (let i = 0; i < 120; i++) {
    const s = await call(base, 'GET', `/v2/crawl/${start.json.id}`);
    if (s.json?.status !== 'scraping') return { ...s, ms: Date.now() - started };
    await new Promise((r) => setTimeout(r, 1000));
  }
  return { status: 'timeout' };
}

const summarize = {
  scrape: (r) => ({
    http: r.status,
    ms: r.ms,
    success: r.json?.success,
    code: r.json?.code,
    title: r.json?.data?.metadata?.title?.trim(),
    statusCode: r.json?.data?.metadata?.statusCode,
    markdownChars: r.json?.data?.markdown?.length,
    links: r.json?.data?.links?.length,
    screenshot: r.json?.data?.screenshot ? `${r.json.data.screenshot.slice(0, 22)}...` : undefined,
    error: r.json?.data?.metadata?.error ?? r.json?.error?.slice(0, 90),
  }),
  map: (r) => ({ http: r.status, ms: r.ms, success: r.json?.success, links: r.json?.links?.length, sample: r.json?.links?.slice(0, 2) }),
  crawl: (r) => ({
    ms: r.ms,
    status: r.json?.status,
    completed: r.json?.completed,
    total: r.json?.total,
    pages: r.json?.data?.map((d) => new URL(d.metadata.sourceURL).pathname).sort(),
  }),
  raw: (r) => ({ http: r.status, code: r.json?.code, error: r.json?.error?.slice(0, 90) }),
};

const cases = [
  ['scrape books (md+links)', 'scrape', (b) => call(b, 'POST', '/v2/scrape', { url: 'https://books.toscrape.com/', formats: ['markdown', 'links'] })],
  ['scrape example.com default', 'scrape', (b) => call(b, 'POST', '/v2/scrape', { url: 'https://example.com' })],
  ['scrape JS-rendered quotes', 'scrape', (b) => call(b, 'POST', '/v2/scrape', { url: 'https://quotes.toscrape.com/js/' })],
  ['scrape screenshot', 'scrape', (b) => call(b, 'POST', '/v2/scrape', { url: 'https://example.com', formats: ['screenshot'] })],
  ['scrape private IP', 'scrape', (b) => call(b, 'POST', '/v2/scrape', { url: 'http://127.0.0.1:3002/' })],
  ['map books', 'map', (b) => call(b, 'POST', '/v2/map', { url: 'https://books.toscrape.com', limit: 30 })],
  ['crawl books depth1 limit6', 'crawl', (b) => crawl(b, { url: 'https://books.toscrape.com', limit: 6, maxDiscoveryDepth: 1 })],
  ['bad key', 'raw', (b) => call(b, 'POST', '/v2/scrape', { nope: 1 })],
  ['bad format', 'raw', (b) => call(b, 'POST', '/v2/scrape', { url: 'https://example.com', formats: ['bogus'] })],
  ['unknown job', 'raw', (b) => call(b, 'GET', '/v2/crawl/00000000-0000-0000-0000-000000000000')],
  ['v1 route', 'raw', (b) => call(b, 'POST', '/v1/scrape', {})],
];

for (const [name, kind, run] of cases) {
  const settle = (p) => p.catch((e) => ({ json: { error: e.message } }));
  const [fc, cc] = await Promise.all([settle(run(FC)), settle(run(CC))]);
  console.log(`\n## ${name}`);
  console.log('  firecrawl  :', JSON.stringify(summarize[kind](fc)));
  console.log('  customcrawl:', JSON.stringify(summarize[kind](cc)));
}
