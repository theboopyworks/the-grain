// HTTP API + dashboard. Routes mirror the Firecrawl v2 surface for scrape,
// batch scrape, crawl and map (existing Firecrawl clients work), plus
// CustomCrawl extras: live SSE streams, exports, login sessions, job list.
import { randomUUID, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import express from 'express';
import { config, llmConfigured } from './config.js';
import { ApiError } from './errors.js';
import { openStore, documentsTable } from './store.js';
import { scrapeUrl } from './scrape/index.js';
import { adapterStatuses } from './scrape/adapters/index.js';
import * as browserEngine from './scrape/engines/browser.js';
import { startJob } from './crawl/crawler.js';
import { mapSite } from './map.js';
import { webSearch, searchConfigured } from './search.js';
import { extract } from './extract.js';
import { seedCrawl, isDistributedJob, distributedStatus, distributedConfigured } from './distributed.js';
import { subscribe } from './events.js';
import { EXPORTS } from './export.js';
import { deleteSession, listSessions, normalizeCookies, saveSession } from './sessions.js';
import { cancelJob, createJob, getJob, jobErrors, listJobs, statusPayload, unfinishedJobs } from './jobs.js';
import {
  batchScrapeRequestSchema,
  crawlRequestSchema,
  extractRequestSchema,
  mapRequestSchema,
  parseBody,
  parseRequestSchema,
  scrapeRequestSchema,
  searchRequestSchema,
  sessionRequestSchema,
} from './schemas.js';

const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');

function requireApiKey(req, _res, next) {
  if (!config.apiKey) return next();
  // EventSource/download links can't set headers, so ?api_key= is accepted too.
  const token = /^Bearer\s+(.+)$/i.exec(req.get('authorization') ?? '')?.[1] ?? String(req.query.api_key ?? '');
  const expected = Buffer.from(config.apiKey);
  const given = Buffer.from(token);
  if (given.length === expected.length && timingSafeEqual(given, expected)) return next();
  next(new ApiError(401, 'UNAUTHORIZED', 'Unauthorized: missing or invalid API key'));
}

function baseUrlOf(req) {
  return config.publicUrl?.replace(/\/+$/, '') ?? `${req.protocol}://${req.get('host')}`;
}

function jobOr404(req, kind) {
  const job = getJob(req.params.jobId, kind);
  if (!job) throw new ApiError(404, 'NOT_FOUND', 'Job not found');
  return job;
}

function scrapeOptionsFrom(body) {
  const { url: _url, ...options } = body;
  return options;
}

/** Server-sent events: replays stored documents from ?skip, then streams live ones. */
function streamJob(req, res, job) {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const status = () => ({ status: job.status, completed: job.stored, total: job.total, duplicates: job.duplicates });

  let sent = Number(req.query.skip) || 0;
  const pending = [];
  let replaying = true;
  const onEvent = (evt) => {
    if (replaying) return void pending.push(evt);
    handle(evt);
  };
  const handle = (evt) => {
    if (evt.event === 'page') {
      if (evt.index < sent) return;
      sent = evt.index + 1;
      send('document', evt.data[0]);
    }
    send('status', { status: evt.status, completed: evt.completed, total: evt.total, duplicates: evt.duplicates });
    if (evt.event === 'completed' || evt.event === 'failed') finish();
  };
  const unsubscribe = subscribe(job.id, onEvent);
  const heartbeat = setInterval(() => res.write(': keep-alive\n\n'), 15_000);
  const finish = () => {
    clearInterval(heartbeat);
    unsubscribe();
    send('done', status());
    res.end();
  };
  req.on('close', () => {
    clearInterval(heartbeat);
    unsubscribe();
  });

  for (const doc of documentsTable.iterate(job.id, sent)) {
    send('document', doc);
    sent++;
  }
  send('status', status());
  replaying = false;
  pending.forEach(handle);
  if (job.status !== 'scraping' && !res.writableEnded) finish();
}

function exportJob(req, res, job) {
  const format = String(req.query.format ?? 'jsonl');
  const exporter = EXPORTS[format];
  if (!exporter) throw new ApiError(400, 'BAD_REQUEST', `Unknown export format. Use one of: ${Object.keys(EXPORTS).join(', ')}`);
  res.setHeader('content-type', exporter.type);
  res.setHeader('content-disposition', `attachment; filename="${job.kind}-${job.id.slice(0, 8)}.${exporter.ext}"`);
  for (const chunk of exporter.make(job.id, job)) res.write(chunk);
  res.end();
}

/** Registers status/errors/cancel/stream/export routes for a job kind. */
function jobRoutes(router, prefix, kind) {
  router.get(`${prefix}/:jobId`, (req, res) => {
    const job = jobOr404(req, kind);
    res.json(statusPayload(job, { baseUrl: baseUrlOf(req), path: `/v2${prefix}/${job.id}`, skip: Number(req.query.skip) || 0 }));
  });
  router.get(`${prefix}/:jobId/errors`, (req, res) => res.json(jobErrors(jobOr404(req, kind))));
  router.get(`${prefix}/:jobId/stream`, (req, res) => streamJob(req, res, jobOr404(req, kind)));
  router.get(`${prefix}/:jobId/export`, (req, res) => exportJob(req, res, jobOr404(req, kind)));
  router.delete(`${prefix}/:jobId`, (req, res) => {
    cancelJob(jobOr404(req, kind));
    res.json({ success: true, status: 'cancelled' });
  });
}

export function createApp() {
  openStore();
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', true);
  app.use(express.json({ limit: '25mb' }));

  app.use(express.static(PUBLIC_DIR, { index: 'index.html', maxAge: '1h' }));
  app.get('/health', async (_req, res) =>
    res.json({
      status: 'ok',
      browserEngine: await browserEngine.isAvailable(),
      proxy: Boolean(config.proxy),
      llm: llmConfigured(),
      search: searchConfigured(),
      extract: llmConfigured(),
      distributed: distributedConfigured(),
      adapters: adapterStatuses(),
      respectRobotsTxt: config.respectRobotsTxt,
    }),
  );

  const v2 = express.Router();
  v2.use(requireApiKey);
  v2.get('/', (_req, res) => res.json({ message: 'CustomCrawl API', version: '0.2.0' }));

  // --- scrape -------------------------------------------------------------
  v2.post('/scrape', async (req, res) => {
    const body = parseBody(scrapeRequestSchema, req.body);
    const { document } = await scrapeUrl(body.url, scrapeOptionsFrom(body));
    res.json({ success: true, data: document });
  });

  // --- batch scrape -------------------------------------------------------
  v2.post('/batch/scrape', (req, res) => {
    const body = parseBody(batchScrapeRequestSchema, req.body);
    const valid = [];
    const invalidURLs = [];
    for (const raw of body.urls) {
      const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
      const ok = URL.canParse(candidate) && /^https?:$/.test(new URL(candidate).protocol) && !/\s/.test(raw.trim());
      if (ok) valid.push(candidate);
      else invalidURLs.push(raw);
    }
    if (invalidURLs.length && !body.ignoreInvalidURLs) {
      throw new ApiError(400, 'BAD_REQUEST', 'Invalid URLs in batch', { invalidURLs });
    }
    if (!valid.length) throw new ApiError(400, 'BAD_REQUEST', 'No valid URLs in batch', { invalidURLs });
    const job = createJob('batch', { ...body, urls: valid });
    startJob(job);
    res.json({ success: true, id: job.id, url: `${baseUrlOf(req)}/v2/batch/scrape/${job.id}`, invalidURLs });
  });
  jobRoutes(v2, '/batch/scrape', 'batch');

  // --- crawl --------------------------------------------------------------
  v2.post('/crawl', async (req, res) => {
    const body = parseBody(crawlRequestSchema, req.body);
    if (body.engine === 'distributed') {
      const id = randomUUID();
      await seedCrawl(id, body);
      return res.json({ success: true, id, engine: 'distributed', url: `${baseUrlOf(req)}/v2/crawl/${id}` });
    }
    const job = createJob('crawl', body);
    startJob(job);
    res.json({ success: true, id: job.id, url: `${baseUrlOf(req)}/v2/crawl/${job.id}` });
  });
  // Distributed-aware status: local job first, then the Redis-backed job.
  v2.get('/crawl/:jobId', async (req, res) => {
    const local = getJob(req.params.jobId, 'crawl');
    if (local) {
      return res.json(statusPayload(local, { baseUrl: baseUrlOf(req), path: `/v2/crawl/${local.id}`, skip: Number(req.query.skip) || 0 }));
    }
    if (distributedConfigured() && (await isDistributedJob(req.params.jobId))) {
      return res.json(
        await distributedStatus(req.params.jobId, { baseUrl: baseUrlOf(req), path: `/v2/crawl/${req.params.jobId}`, skip: Number(req.query.skip) || 0, pageSize: config.statusPageSize }),
      );
    }
    throw new ApiError(404, 'NOT_FOUND', 'Job not found');
  });
  jobRoutes(v2, '/crawl', 'crawl');

  v2.get('/jobs', (req, res) => res.json({ success: true, jobs: listJobs(Math.min(200, Number(req.query.limit) || 50)) }));

  // --- map ----------------------------------------------------------------
  v2.post('/map', async (req, res) => {
    const body = parseBody(mapRequestSchema, req.body);
    res.json({ success: true, links: await mapSite(body) });
  });

  // --- search -------------------------------------------------------------
  // Web search via SearXNG, optionally scraping each result's content.
  v2.post('/search', async (req, res) => {
    const body = parseBody(searchRequestSchema, req.body);
    const signal = AbortSignal.timeout(60_000);
    const results = await webSearch(body.query, { limit: body.limit, lang: body.lang, signal });
    if (!body.scrapeOptions) return res.json({ success: true, data: results });
    const data = await Promise.all(
      results.map(async (r) => {
        try {
          const { document } = await scrapeUrl(r.url, body.scrapeOptions);
          return { ...r, ...document };
        } catch (err) {
          return { ...r, error: err.message };
        }
      }),
    );
    res.json({ success: true, data });
  });

  // --- extract ------------------------------------------------------------
  // One structured JSON object from one or more URLs (needs an LLM).
  v2.post('/extract', async (req, res) => {
    const body = parseBody(extractRequestSchema, req.body);
    res.json({ success: true, ...(await extract(body)) });
  });

  // --- parse --------------------------------------------------------------
  // Fetch a URL (typically a PDF or DOCX) and return it as markdown.
  v2.post('/parse', async (req, res) => {
    const body = parseBody(parseRequestSchema, req.body);
    const parsers = body.maxPages ? [{ type: 'pdf', maxPages: body.maxPages }, 'docx'] : ['pdf', 'docx'];
    const { document } = await scrapeUrl(body.url, { formats: ['markdown'], parsers });
    res.json({ success: true, data: document });
  });

  // --- login sessions -----------------------------------------------------
  v2.get('/sessions', (_req, res) => res.json({ success: true, sessions: listSessions() }));
  v2.post('/sessions', async (req, res) => {
    const body = parseBody(sessionRequestSchema, req.body);
    let state;
    let login;
    if (body.cookies) {
      state = { cookies: normalizeCookies(body.cookies), origins: [] };
    } else {
      const captured = await browserEngine.captureSession(body.login.url, body.login.actions, { timeout: body.login.timeout });
      state = captured.state;
      login = { finalUrl: captured.finalUrl, title: captured.title };
    }
    res.json({ success: true, session: saveSession(body.name, state), login });
  });
  v2.delete('/sessions/:name', (req, res) => {
    if (!deleteSession(req.params.name)) throw new ApiError(404, 'NOT_FOUND', 'Session not found');
    res.json({ success: true });
  });

  app.use('/v2', v2);

  app.use((req, _res, next) => {
    next(new ApiError(404, 'NOT_FOUND', `${req.method} ${req.path} is not a CustomCrawl API endpoint.`));
  });

  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    if (res.headersSent) return res.end();
    if (err instanceof ApiError) return res.status(err.status).json(err.toJSON());
    if (err?.type === 'entity.parse.failed') {
      return res.status(400).json({ success: false, code: 'BAD_REQUEST', error: 'Request body is not valid JSON' });
    }
    const errorId = randomUUID();
    console.error(`[${errorId}]`, err);
    res.status(500).json({ success: false, code: 'UNKNOWN_ERROR', error: `An unexpected error occurred. Error ID: ${errorId}` });
  });

  return app;
}

/** Resumes crawls/batches interrupted by a previous shutdown. */
export function resumeUnfinishedJobs() {
  const jobs = unfinishedJobs();
  for (const job of jobs) startJob(job, { resume: true });
  return jobs.length;
}

// Start the server only when run directly (tests import createApp instead).
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const app = createApp();
  const resumed = resumeUnfinishedJobs();
  const server = app.listen(config.port, config.host, () => {
    console.log(`CustomCrawl listening on http://${config.host}:${config.port}${resumed ? ` (resumed ${resumed} job(s))` : ''}`);
  });
  const shutdown = async () => {
    server.close();
    await browserEngine.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
