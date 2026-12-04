// Times the distributed crawl engine against the synthetic bench-site. Seeds a
// job through the same seedCrawl() the API uses, then polls Redis counters until
// the workers drain the frontier. Run after bringing the bench stack up at a
// given worker scale; compare runs at different --scale crawl-worker=N.
//
//   node research/bench-distributed.mjs [limit=500]
import { createClient } from 'redis';

process.env.REDIS_URL = process.env.REDIS_URL ?? 'redis://127.0.0.1:6379';
const { seedCrawl } = await import('../src/distributed.js');

const limit = Number(process.argv[2] ?? 500);
const url = process.env.BENCH_URL ?? 'http://bench-site:8080/';
const id = `bench-${Date.now()}`;

const client = createClient({ url: process.env.REDIS_URL });
await client.connect();

await seedCrawl(id, {
  url,
  limit,
  scrapeOptions: { onlyMainContent: true },
  deduplicateContent: true,
  allowSubdomains: false,
  allowExternalLinks: false,
  includePaths: [],
  excludePaths: [],
  regexOnFullURL: false,
  ignoreQueryParameters: false,
});

const t0 = Date.now();
let done = 0;
let status = 'running';
while (true) {
  const m = await client.hGetAll(`cc:job:${id}:meta`);
  done = Number(m.done ?? 0);
  status = m.status;
  if (status === 'done' || done >= limit) break;
  if (Date.now() - t0 > 180_000) {
    status = 'timeout';
    break;
  }
  await new Promise((r) => setTimeout(r, 100));
}
const seconds = (Date.now() - t0) / 1000;
console.log(JSON.stringify({ id, status, pages: done, seconds: +seconds.toFixed(2), pagesPerSec: +(done / seconds).toFixed(1) }));
await client.quit();
process.exit(0);
