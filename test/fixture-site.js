// A small synthetic website served on 127.0.0.1 for end-to-end tests.
import http from 'node:http';

const layout = (title, body, extraHead = '') => `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>${title}</title>
<meta name="description" content="Description of ${title}">
<meta property="og:title" content="OG ${title}">
<link rel="icon" href="/static/icon.png">${extraHead}
<script>window.analytics = true;</script><style>body{color:red}</style></head>
<body>
<header><nav><a href="/">Home</a> <a href="/about">About</a> <a href="/blog/">Blog</a></nav></header>
<main>${body}</main>
<footer>Copyright Fixture Inc. <a href="/legal">Legal</a></footer>
</body></html>`;

const pages = {
  '/': layout(
    'Home',
    `<h1>Welcome</h1><p>Hello <strong>world</strong>.</p>
     <a href="/about">About us</a> <a href="blog/post-1">First post</a> <a href="https://external.example.org/x">External</a>
     <a href="/private/secret">Secret</a> <a href="/files/report.pdf">PDF</a> <a href="#top">Top</a> <a href="mailto:a@b.c">Mail</a>
     <img src="/img/logo.png" alt="Logo">
     <table><tr><th>Name</th><th>Qty</th></tr><tr><td>Apple</td><td>3</td></tr></table>
     <pre><code class="language-js">const x = 1;</code></pre>`,
  ),
  '/about': layout('About', '<h1>About</h1><p>We test crawlers.</p><a href="/about/team">Team</a>'),
  '/about/team': layout('Team', '<h1>Team</h1><p>Alice and Bob.</p><a href="/about/team/deep">Deeper</a>'),
  '/about/team/deep': layout('Deep', '<h1>Deep</h1><p>Very deep page.</p>'),
  '/blog/': layout('Blog', '<h1>Blog</h1><a href="/blog/post-1">Post 1</a><a href="/blog/post-2">Post 2</a>'),
  '/blog/post-1': layout('Post 1', '<article><h1>Post 1</h1><p>First.</p></article>'),
  '/blog/post-2': layout('Post 2', '<article><h1>Post 2</h1><p>Second.</p></article>'),
  '/sitemap-only': layout('Sitemap only', '<h1>Only in sitemap</h1>'),
  '/private/secret': layout('Secret', '<h1>Secret</h1>'),
  '/legal': layout('Legal', '<h1>Legal</h1>'),
};

const robots = 'User-agent: *\nDisallow: /private/\nSitemap: {origin}/sitemap.xml\n';

export function startFixtureSite() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const origin = `http://${req.headers.host}`;
      const path = new URL(req.url, origin).pathname;
      if (path === '/robots.txt') {
        res.writeHead(200, { 'content-type': 'text/plain' });
        return res.end(robots.replace('{origin}', origin));
      }
      if (path === '/sitemap.xml') {
        res.writeHead(200, { 'content-type': 'application/xml' });
        return res.end(`<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
          <url><loc>${origin}/sitemap-only</loc></url><url><loc>${origin}/blog/post-2</loc></url></urlset>`);
      }
      if (path === '/old') {
        res.writeHead(301, { location: '/about' });
        return res.end();
      }
      if (path === '/api.json') {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end('{"ok":true}');
      }
      if (path === '/latin1') {
        res.writeHead(200, { 'content-type': 'text/html; charset=iso-8859-1' });
        return res.end(Buffer.from('<html><body><main><p>Caf\xe9 cr\xe8me</p></main></body></html>', 'latin1'));
      }
      if (path === '/broken') {
        res.writeHead(500, { 'content-type': 'text/html' });
        return res.end('<html><body><main><p>Server error page</p></main></body></html>');
      }
      const page = pages[path];
      res.writeHead(page ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
      res.end(page ?? layout('Not found', '<h1>404</h1>'));
    });
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, origin: `http://127.0.0.1:${server.address().port}` });
    });
  });
}
