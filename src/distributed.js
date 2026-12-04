// Distributed crawl engine: seeds a job into Redis and reads results back. The
// actual crawling is done by the Rust `crawl-worker` containers (see rust-worker/),
// which are competing consumers on the shared `cc:frontier` list. This module only
// writes the job's scope + seed and reads the documents/counters the workers produce.
//
// The Redis key contract matches rust-worker/src/store.rs exactly.
import { createClient } from 'redis';
import { config } from './config.js';
import { ApiError } from './errors.js';

let clientPromise = null;
async function redis() {
  if (!config.redisUrl) throw new ApiError(400, 'DISTRIBUTED_NOT_CONFIGURED', 'The distributed crawl engine needs REDIS_URL set and crawl-worker containers running.');
  if (!clientPromise) {
    const client = createClient({ url: config.redisUrl });
    client.on('error', () => {}); // errors surface on the awaited command
    clientPromise = client.connect().then(() => client);
  }
  return clientPromise;
}

export function distributedConfigured() {
  return Boolean(config.redisUrl);
}

/** Stable URL dedupe key — must match Scope::dedupe_key in rust-worker/src/scope.rs. */
export function dedupeKey(rawUrl, ignoreQuery) {
  const u = new URL(rawUrl);
  const host = u.hostname.toLowerCase();
  let path = u.pathname.replace(/\/+$/, '');
  if (path === '') path = '/';
  if (ignoreQuery || !u.search) return `${host}${path}`;
  const pairs = [...u.searchParams.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  if (!pairs.length) return `${host}${path}`;
  return `${host}${path}?${pairs.map(([k, v]) => `${k}=${v}`).join('&')}`;
}

/** Writes the job scope + seed URL into Redis for the workers to pick up. */
export async function seedCrawl(id, body) {
  const client = await redis();
  const start = new URL(body.url);
  const so = body.scrapeOptions ?? {};
  const meta = {
    status: 'running',
    host: start.hostname.toLowerCase(),
    allow_subdomains: body.allowSubdomains ? '1' : '0',
    allow_external: body.allowExternalLinks ? '1' : '0',
    include: JSON.stringify(body.includePaths ?? []),
    exclude: JSON.stringify(body.excludePaths ?? []),
    regex_full: body.regexOnFullURL ? '1' : '0',
    ignore_query: body.ignoreQueryParameters ? '1' : '0',
    limit: String(body.limit ?? 10000),
    only_main: so.onlyMainContent === false ? '0' : '1',
    dedupe_content: body.deduplicateContent === false ? '0' : '1',
    enq: '1',
    proc: '0',
    done: '0',
    startUrl: start.href,
    createdAt: new Date().toISOString(),
  };
  if (body.maxDiscoveryDepth !== undefined) meta.max_depth = String(body.maxDiscoveryDepth);

  const key = `cc:job:${id}`;
  const tx = client.multi();
  tx.hSet(`${key}:meta`, meta);
  tx.sAdd(`${key}:seen`, dedupeKey(start.href, body.ignoreQueryParameters));
  tx.rPush('cc:frontier', JSON.stringify({ job: id, url: start.href, depth: 0 }));
  await tx.exec();
  return id;
}

export async function isDistributedJob(id) {
  const client = await redis();
  return (await client.exists(`cc:job:${id}:meta`)) === 1;
}

/** Firecrawl-shaped status payload read from Redis. */
export async function distributedStatus(id, { baseUrl, path, skip = 0, pageSize = 100 } = {}) {
  const client = await redis();
  const key = `cc:job:${id}`;
  const meta = await client.hGetAll(`${key}:meta`);
  const done = Number(meta.done ?? 0);
  const raw = await client.lRange(`${key}:docs`, skip, skip + pageSize - 1);
  const data = raw.map((s) => {
    const d = JSON.parse(s);
    return {
      markdown: d.markdown,
      metadata: {
        sourceURL: d.url,
        url: d.finalUrl,
        statusCode: d.statusCode,
        title: d.title ?? undefined,
        description: d.description ?? undefined,
        engine: d.engine,
        depth: d.depth,
      },
    };
  });
  const payload = {
    success: true,
    status: meta.status === 'done' ? 'completed' : 'scraping',
    engine: 'distributed',
    total: done,
    completed: done,
    creditsUsed: done,
    data,
  };
  const nextSkip = skip + data.length;
  if (nextSkip < done && baseUrl && path) payload.next = `${baseUrl}${path}?skip=${nextSkip}`;
  return payload;
}
