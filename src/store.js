// SQLite persistence (node:sqlite, no extra dependency): jobs, their documents,
// the crawl frontier (so crawls resume after a restart), errors, the scrape
// cache (maxAge) and page history (changeTracking).
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.js';

let db;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, status TEXT NOT NULL, params TEXT NOT NULL,
  created_at TEXT NOT NULL, completed_at TEXT, expires_at TEXT NOT NULL,
  total INTEGER NOT NULL DEFAULT 0, duplicates INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS documents (
  job_id TEXT NOT NULL, seq INTEGER NOT NULL, url TEXT NOT NULL, data TEXT NOT NULL,
  PRIMARY KEY (job_id, seq)
);
CREATE TABLE IF NOT EXISTS frontier (
  job_id TEXT NOT NULL, url_key TEXT NOT NULL, url TEXT NOT NULL, depth INTEGER NOT NULL,
  state TEXT NOT NULL, seq INTEGER PRIMARY KEY AUTOINCREMENT,
  UNIQUE (job_id, url_key)
);
CREATE INDEX IF NOT EXISTS frontier_queue ON frontier (job_id, state, depth, seq);
CREATE TABLE IF NOT EXISTS errors (
  job_id TEXT NOT NULL, id TEXT NOT NULL, ts TEXT NOT NULL, url TEXT NOT NULL, error TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'error'
);
CREATE INDEX IF NOT EXISTS errors_job ON errors (job_id);
CREATE TABLE IF NOT EXISTS page_cache (
  cache_key TEXT PRIMARY KEY, scraped_at INTEGER NOT NULL, document TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS page_history (
  url_key TEXT PRIMARY KEY, scraped_at TEXT NOT NULL, hash TEXT NOT NULL, markdown TEXT NOT NULL
);
`;

export function openStore(dir = config.dataDir) {
  if (db) return db;
  let file = ':memory:';
  if (dir !== ':memory:') {
    fs.mkdirSync(dir, { recursive: true });
    file = path.join(dir, 'customcrawl.db');
  }
  db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);
  return db;
}

export function store() {
  return db ?? openStore();
}

const statements = new Map();
function stmt(sql) {
  const database = store();
  let entry = statements.get(sql);
  if (!entry || entry.db !== database) {
    entry = { db: database, statement: database.prepare(sql) };
    statements.set(sql, entry);
  }
  return entry.statement;
}

// --- jobs -----------------------------------------------------------------
export const jobsTable = {
  insert(job) {
    stmt(
      'INSERT INTO jobs (id, kind, status, params, created_at, completed_at, expires_at, total) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(job.id, job.kind, job.status, JSON.stringify(job.params), job.createdAt, job.completedAt, job.expiresAt, job.total);
  },
  update(job) {
    stmt('UPDATE jobs SET status = ?, completed_at = ?, expires_at = ?, total = ?, duplicates = ? WHERE id = ?').run(
      job.status,
      job.completedAt,
      job.expiresAt,
      job.total,
      job.duplicates,
      job.id,
    );
  },
  get(id) {
    return stmt('SELECT * FROM jobs WHERE id = ?').get(id);
  },
  list(limit = 50) {
    return stmt('SELECT * FROM jobs ORDER BY created_at DESC LIMIT ?').all(limit);
  },
  unfinished() {
    return stmt("SELECT * FROM jobs WHERE status = 'scraping'").all();
  },
  deleteExpired(nowIso) {
    const expired = stmt("SELECT id FROM jobs WHERE status != 'scraping' AND expires_at < ?").all(nowIso);
    for (const { id } of expired) {
      for (const table of ['documents', 'frontier', 'errors']) stmt(`DELETE FROM ${table} WHERE job_id = ?`).run(id);
      stmt('DELETE FROM jobs WHERE id = ?').run(id);
    }
    return expired.length;
  },
};

// --- documents ------------------------------------------------------------
export const documentsTable = {
  add(jobId, seq, document) {
    stmt('INSERT INTO documents (job_id, seq, url, data) VALUES (?, ?, ?, ?)').run(
      jobId,
      seq,
      document.metadata?.sourceURL ?? '',
      JSON.stringify(document),
    );
  },
  count(jobId) {
    return stmt('SELECT COUNT(*) AS n FROM documents WHERE job_id = ?').get(jobId).n;
  },
  page(jobId, skip, limit) {
    return stmt('SELECT data FROM documents WHERE job_id = ? ORDER BY seq LIMIT ? OFFSET ?')
      .all(jobId, limit, skip)
      .map((row) => JSON.parse(row.data));
  },
  /** Iterates all documents in batches (for exports/streams). */
  *iterate(jobId, from = 0, batch = 200) {
    for (let offset = from; ; offset += batch) {
      const rows = this.page(jobId, offset, batch);
      yield* rows;
      if (rows.length < batch) return;
    }
  },
};

// --- frontier -------------------------------------------------------------
export const frontierTable = {
  /** @returns {boolean} true if the URL was new for this job */
  add(jobId, urlKey, url, depth, state = 'queued') {
    return (
      stmt('INSERT OR IGNORE INTO frontier (job_id, url_key, url, depth, state) VALUES (?, ?, ?, ?, ?)').run(
        jobId,
        urlKey,
        url,
        depth,
        state,
      ).changes > 0
    );
  },
  has(jobId, urlKey) {
    return Boolean(stmt('SELECT 1 FROM frontier WHERE job_id = ? AND url_key = ?').get(jobId, urlKey));
  },
  /** Atomically claims the next queued URL (shallowest first). */
  claim(jobId) {
    const row = stmt(
      "SELECT seq, url, depth FROM frontier WHERE job_id = ? AND state = 'queued' ORDER BY depth, seq LIMIT 1",
    ).get(jobId);
    if (!row) return null;
    stmt("UPDATE frontier SET state = 'inflight' WHERE seq = ?").run(row.seq);
    return row;
  },
  finish(seq, state) {
    stmt('UPDATE frontier SET state = ? WHERE seq = ?').run(state, seq);
  },
  counts(jobId) {
    const counts = { queued: 0, inflight: 0, done: 0, failed: 0, blocked: 0, skipped: 0 };
    for (const row of stmt('SELECT state, COUNT(*) AS n FROM frontier WHERE job_id = ? GROUP BY state').all(jobId)) {
      counts[row.state] = row.n;
    }
    return counts;
  },
  /** After a restart, in-flight URLs go back to the queue. */
  requeueInflight(jobId) {
    stmt("UPDATE frontier SET state = 'queued' WHERE job_id = ? AND state = 'inflight'").run(jobId);
  },
};

// --- errors ---------------------------------------------------------------
export const errorsTable = {
  add(jobId, entry, kind = 'error') {
    stmt('INSERT INTO errors (job_id, id, ts, url, error, kind) VALUES (?, ?, ?, ?, ?, ?)').run(
      jobId,
      entry.id,
      entry.timestamp,
      entry.url,
      entry.error,
      kind,
    );
  },
  list(jobId) {
    const rows = stmt('SELECT id, ts, url, error, kind FROM errors WHERE job_id = ? ORDER BY rowid').all(jobId);
    return {
      errors: rows.filter((r) => r.kind === 'error').map((r) => ({ id: r.id, timestamp: r.ts, url: r.url, error: r.error })),
      robotsBlocked: rows.filter((r) => r.kind === 'robots').map((r) => r.url),
    };
  },
};

// --- scrape cache (maxAge) and history (changeTracking) -------------------
export const cacheTable = {
  get(key, maxAgeMs) {
    const row = stmt('SELECT scraped_at, document FROM page_cache WHERE cache_key = ?').get(key);
    if (!row || Date.now() - row.scraped_at > maxAgeMs) return null;
    return { document: JSON.parse(row.document), scrapedAt: row.scraped_at };
  },
  put(key, document) {
    stmt('INSERT OR REPLACE INTO page_cache (cache_key, scraped_at, document) VALUES (?, ?, ?)').run(
      key,
      Date.now(),
      JSON.stringify(document),
    );
  },
};

export const historyTable = {
  get(urlKey) {
    return stmt('SELECT scraped_at, hash, markdown FROM page_history WHERE url_key = ?').get(urlKey) ?? null;
  },
  put(urlKey, hash, markdown) {
    stmt('INSERT OR REPLACE INTO page_history (url_key, scraped_at, hash, markdown) VALUES (?, ?, ?, ?)').run(
      urlKey,
      new Date().toISOString(),
      hash,
      markdown,
    );
  },
};
