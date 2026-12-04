// A deterministic synthetic site for crawl benchmarks: PAGES interlinked pages,
// each with unique body text (so content-dedupe doesn't collapse them) and links
// to several other pages. Internal to the benchmark network — no real sites hit.
import http from 'node:http';

const PAGES = Number(process.env.BENCH_PAGES ?? 500);
const FANOUT = Number(process.env.BENCH_FANOUT ?? 6);
const PORT = Number(process.env.PORT ?? 8080);

const filler = (seed) =>
  Array.from({ length: 80 }, (_, i) => `Paragraph word ${i} unique-${seed} describing content of page ${seed} in detail.`).join(' ');

function render(n) {
  const links = Array.from({ length: FANOUT }, (_, i) => (n * 7 + i * 101 + 1) % PAGES)
    .map((t) => `<a href="/page/${t}">Page ${t}</a>`)
    .join(' ');
  return `<!DOCTYPE html><html lang="en"><head><title>Page ${n}</title>
<meta name="description" content="Benchmark page ${n}"></head>
<body><main><h1>Page ${n}</h1><p>${filler(n)}</p><nav>${links}</nav></main></body></html>`;
}

http
  .createServer((req, res) => {
    const m = /^\/page\/(\d+)/.exec(req.url);
    const n = req.url === '/' ? 0 : m ? Number(m[1]) % PAGES : null;
    if (n === null) {
      res.writeHead(404, { 'content-type': 'text/html' });
      return res.end('<h1>404</h1>');
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(render(n));
  })
  .listen(PORT, () => console.log(`bench-site: ${PAGES} pages, fanout ${FANOUT}, on :${PORT}`));
