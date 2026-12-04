// Crawl and batch-scrape jobs. State lives in SQLite (survives restarts); the
// in-memory object only carries runtime handles (abort controller, counters).
import { randomUUID } from 'node:crypto';
import { config } from './config.js';
import { documentsTable, errorsTable, jobsTable } from './store.js';
import { emit } from './events.js';

const live = new Map(); // jobId -> running job

const sweeper = setInterval(() => {
  try {
    jobsTable.deleteExpired(new Date().toISOString());
  } catch {
    /* store closed during shutdown */
  }
}, 10 * 60_000);
sweeper.unref();

function hydrate(row) {
  return {
    id: row.id,
    kind: row.kind,
    params: JSON.parse(row.params),
    status: row.status,
    createdAt: row.created_at,
    completedAt: row.completed_at,
    expiresAt: row.expires_at,
    total: row.total,
    duplicates: row.duplicates ?? 0,
    stored: documentsTable.count(row.id),
    controller: new AbortController(),
  };
}

export function createJob(kind, params) {
  const now = new Date();
  const job = {
    id: randomUUID(),
    kind,
    params,
    status: 'scraping',
    createdAt: now.toISOString(),
    completedAt: null,
    expiresAt: new Date(now.getTime() + config.jobTtlMs).toISOString(),
    total: 0,
    duplicates: 0,
    stored: 0,
    controller: new AbortController(),
  };
  jobsTable.insert(job);
  live.set(job.id, job);
  emit(job, 'started');
  return job;
}

/** Running jobs come from memory; finished ones from the store. */
export function getJob(id, kind) {
  const job = live.get(id) ?? (() => {
    const row = jobsTable.get(id);
    return row ? hydrate(row) : null;
  })();
  return job && (!kind || job.kind === kind) ? job : null;
}

export function listJobs(limit = 50) {
  return jobsTable.list(limit).map((row) => {
    const job = live.get(row.id) ?? hydrate(row);
    return {
      id: job.id,
      kind: job.kind,
      status: job.status,
      url: job.params.url ?? `${job.params.urls?.length ?? 0} URLs`,
      createdAt: job.createdAt,
      completedAt: job.completedAt,
      completed: job.stored,
      total: job.total,
    };
  });
}

/** Unfinished jobs from a previous process, to be resumed at startup. */
export function unfinishedJobs() {
  return jobsTable.unfinished().map((row) => {
    const job = hydrate(row);
    live.set(job.id, job);
    return job;
  });
}

export function addDocument(job, document) {
  documentsTable.add(job.id, job.stored, document);
  job.stored++;
  emit(job, 'page', { data: [document], index: job.stored - 1 });
}

export function saveProgress(job) {
  jobsTable.update(job);
}

export function finishJob(job, status = 'completed', error) {
  if (job.status !== 'scraping') return;
  job.status = status;
  job.completedAt = new Date().toISOString();
  job.expiresAt = new Date(Date.now() + config.jobTtlMs).toISOString();
  jobsTable.update(job);
  live.delete(job.id);
  emit(job, status === 'failed' ? 'failed' : 'completed', { error });
}

export function cancelJob(job) {
  job.controller.abort();
  finishJob(job, 'cancelled');
}

export function recordError(job, url, err, kind = 'error') {
  errorsTable.add(job.id, { id: randomUUID(), timestamp: new Date().toISOString(), url, error: err?.message ?? String(err) }, kind);
}

export function jobErrors(job) {
  return errorsTable.list(job.id);
}

/** Runs `worker` on `concurrency` lanes until it returns false (nothing left). */
export async function runLanes(concurrency, worker) {
  await Promise.all(
    Array.from({ length: Math.max(1, concurrency) }, async () => {
      while (await worker());
    }),
  );
}

/** Status payload shared by crawl and batch-scrape, paginated via ?skip=. */
export function statusPayload(job, { baseUrl, path, skip = 0 }) {
  const pageSize = config.statusPageSize;
  const payload = {
    success: true,
    status: job.status,
    completed: job.stored,
    total: Math.max(job.total, job.stored),
    creditsUsed: job.stored,
    duplicatesSkipped: job.duplicates,
    expiresAt: job.expiresAt,
    createdAt: job.createdAt,
  };
  if (job.completedAt) {
    payload.completedAt = job.completedAt;
    payload.duration = (Date.parse(job.completedAt) - Date.parse(job.createdAt)) / 1000;
  }
  if (skip + pageSize < job.stored) payload.next = `${baseUrl}${path}?skip=${skip + pageSize}`;
  payload.data = documentsTable.page(job.id, skip, pageSize);
  return payload;
}
