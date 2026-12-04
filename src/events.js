// Job events: in-process subscribers (SSE streams) and outbound webhooks.
// Webhook payloads follow Firecrawl's shape: {success, type, id, data, metadata, error?}.
import { EventEmitter } from 'node:events';
import { guardedFetch } from './net/http.js';

const bus = new EventEmitter();
bus.setMaxListeners(0);

export function subscribe(jobId, listener) {
  bus.on(jobId, listener);
  return () => bus.off(jobId, listener);
}

const queues = new Map(); // jobId -> Promise chain (webhooks delivered in order)

async function deliver(webhook, payload) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await guardedFetch(webhook.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...webhook.headers },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(10_000),
        maxBytes: 1024 * 1024,
      });
      if (res.status < 500) return;
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
  }
}

/**
 * @param {object} job
 * @param {'started'|'page'|'completed'|'failed'} event
 */
export function emit(job, event, { data = [], error, index } = {}) {
  bus.emit(job.id, { event, data, index, status: job.status, completed: job.stored, total: job.total, duplicates: job.duplicates, error });
  const webhook = job.params.webhook;
  if (!webhook) return;
  const config = typeof webhook === 'string' ? { url: webhook } : webhook;
  const events = config.events ?? ['started', 'page', 'completed', 'failed'];
  if (!events.includes(event)) return;
  const prefix = job.kind === 'batch' ? 'batch_scrape' : 'crawl';
  const payload = { success: event !== 'failed', type: `${prefix}.${event}`, id: job.id, data, metadata: config.metadata ?? {} };
  if (error) payload.error = error;
  const chain = (queues.get(job.id) ?? Promise.resolve()).then(() => deliver(config, payload));
  queues.set(job.id, chain);
  if (event === 'completed' || event === 'failed') chain.finally(() => queues.delete(job.id));
}
