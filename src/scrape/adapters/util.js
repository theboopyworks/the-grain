// Shared helpers for site adapters.
import { guardedFetch } from '../../net/http.js';

export function esc(s) {
  return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
}

/** Wraps rendered body HTML in a minimal document the clean/markdown pipeline understands. */
export function htmlDoc({ title, description, canonical, head = '', body }) {
  return `<!DOCTYPE html><html lang="en"><head><title>${esc(title)}</title>${
    description ? `<meta name="description" content="${esc(description.slice(0, 300))}">` : ''
  }${canonical ? `<link rel="canonical" href="${esc(canonical)}">` : ''}${head}</head><body><main>${body}</main></body></html>`;
}

/** Builds an engine result (fetch-engine shape) from already-rendered HTML. */
export function htmlResult(engine, url, statusCode, html) {
  return { engine, url, statusCode, contentType: 'text/html', retryAfterMs: null, rawBody: Buffer.from(html), body: html };
}

/** GET JSON through the SSRF-guarded fetch; returns { status, json }. */
export async function getJson(url, { signal, headers = {} } = {}) {
  const res = await guardedFetch(url, { signal, headers: { accept: 'application/json', ...headers } });
  let json = null;
  try {
    json = JSON.parse(res.body.toString('utf8'));
  } catch {
    /* non-JSON or empty */
  }
  return { status: res.status, json };
}

/** GET text (e.g. HTML) through the SSRF-guarded fetch; returns { status, text }. */
export async function getText(url, { signal, headers = {} } = {}) {
  const res = await guardedFetch(url, { signal, headers });
  return { status: res.status, text: res.body.toString('utf8') };
}

export const isoDate = (seconds) => (seconds ? new Date(seconds * 1000).toISOString().slice(0, 10) : '');
