// Static host for design/ so the grain UI can be opened in a browser.
//
// Dependency-free on purpose: the design folder is plain HTML/CSS, and the prototype pulls
// duckdb-wasm from jsDelivr at runtime, so all this needs to do is serve bytes same-origin
// with honest content types. No COOP/COEP here — the prototype uses the non-coi duckdb
// bundle, which does not need SharedArrayBuffer.
//
//   npm run design            -> http://localhost:8099
//   PORT=9000 npm run design  -> http://localhost:9000
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const ROOT = path.resolve(here, '..', 'design');
const PORT = Number(process.env.PORT ?? 8099);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
};

const INDEX = `<!doctype html><meta charset="utf-8"><title>grain — design</title>
<style>body{font:16px/1.6 system-ui,sans-serif;max-width:46rem;margin:4rem auto;padding:0 1.5rem;color:#05070D}
a{color:#0562EF}h1{font-size:1.4rem}li{margin:.6rem 0}code{background:#EEF4FE;padding:.1rem .3rem;border-radius:4px}</style>
<h1>grain — design</h1>
<ul>
<li><a href="/prototype/">Live prototype</a> — real duckdb-wasm runs the SQL in your browser (needs internet for the CDN).</li>
<li><a href="/design-board.html">Design board</a> — all screens as frames.</li>
<li><a href="/DESIGN-SYSTEM.md">DESIGN-SYSTEM.md</a> · <a href="/SCREENS.md">SCREENS.md</a> · <a href="/tokens.css">tokens.css</a></li>
</ul>
<p>Served from <code>design/</code>. This is the designed UI, not the shipped product app.</p>`;

const server = createServer(async (req, res) => {
  let rel = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  if (rel === '/') {
    res.writeHead(200, { 'content-type': MIME['.html'], 'cache-control': 'no-store' });
    return res.end(INDEX);
  }
  if (rel.endsWith('/')) rel += 'index.html';

  const abs = path.join(ROOT, path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
  if (!abs.startsWith(ROOT)) return res.writeHead(403).end('forbidden');

  try {
    const info = await stat(abs);
    const file = info.isDirectory() ? path.join(abs, 'index.html') : abs;
    const body = await readFile(file);
    res.writeHead(200, {
      'content-type': MIME[path.extname(file)] || 'application/octet-stream',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    res.end(body);
  } catch {
    res.writeHead(404, { 'content-type': MIME['.html'] }).end('<h1>404</h1><p><a href="/">index</a></p>');
  }
});

server.listen(PORT, () => {
  console.log(`grain design served at http://localhost:${PORT}`);
  console.log(`  prototype    http://localhost:${PORT}/prototype/`);
  console.log(`  design board http://localhost:${PORT}/design-board.html`);
});
