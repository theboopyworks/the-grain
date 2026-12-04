// Scrape-coverage benchmark across hard/varied sites, both servers.
// Usage: node research/bench.mjs [firecrawlBase] [customcrawlBase]
const [FC = 'http://localhost:3002', CC = 'http://localhost:3010'] = process.argv.slice(2);
const H = { 'content-type': 'application/json', authorization: 'Bearer fc-local-test' };
const targets = [
  ['wikipedia', 'https://en.wikipedia.org/wiki/Web_crawler'],
  ['hackernews', 'https://news.ycombinator.com/'],
  ['react docs (SPA)', 'https://react.dev/learn'],
  ['github repo', 'https://github.com/firecrawl/firecrawl'],
  ['npm package', 'https://www.npmjs.com/package/express'],
  ['infinite scroll', 'https://quotes.toscrape.com/scroll'],
  ['pdf', 'https://arxiv.org/pdf/1706.03762'],
  ['stackoverflow', 'https://stackoverflow.com/questions/11227809'],
  ['medium article', 'https://medium.com/@nodejs/introducing-node-js-12-76c41a1b3f3d'],
  ['reddit', 'https://www.reddit.com/r/programming/'],
  ['bbc news', 'https://www.bbc.com/news'],
  ['amazon product', 'https://www.amazon.com/dp/B0BSHF7WHW'],
];
async function scrape(base, url) {
  const t = Date.now();
  try {
    const r = await fetch(base + '/v2/scrape', { method: 'POST', headers: H, body: JSON.stringify({ url, timeout: 45000 }), signal: AbortSignal.timeout(90000) });
    const j = await r.json();
    const md = j.data?.markdown ?? '';
    return { http: r.status, sc: j.data?.metadata?.statusCode, chars: md.length, eng: j.data?.metadata?.engine, ms: Date.now() - t, err: (j.error ?? j.data?.metadata?.error)?.slice(0, 60) };
  } catch (e) { return { err: e.message.slice(0, 60), ms: Date.now() - t }; }
}
const fmt = (r) => r.err && !r.chars ? `FAIL ${r.err}` : `${r.sc ?? r.http} ${String(r.chars).padStart(6)}ch ${(r.ms / 1000).toFixed(1)}s${r.eng ? ' ' + r.eng : ''}`;
console.log('target'.padEnd(18), 'firecrawl'.padEnd(34), 'customcrawl');
for (const [name, url] of targets) {
  const [a, b] = await Promise.all([scrape(FC, url), scrape(CC, url)]);
  console.log(name.padEnd(18), fmt(a).padEnd(34), fmt(b));
}
