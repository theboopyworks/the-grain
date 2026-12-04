// Engine 1: plain HTTP fetch. Fast, no JavaScript execution.
import { guardedFetch, decodeBody, parseRetryAfter } from '../../net/http.js';
import { cookieHeaderFor } from '../../sessions.js';

export const name = 'fetch';

export async function run(url, options) {
  const headers = { ...options.headers };
  const cookie = options.sessionState && cookieHeaderFor(options.sessionState, url);
  if (cookie) headers.cookie = headers.cookie ? `${headers.cookie}; ${cookie}` : cookie;

  const res = await guardedFetch(url, {
    headers,
    signal: options.signal,
    useProxy: options.useProxy,
    insecureTls: options.skipTlsVerification,
  });
  const contentTypeHeader = res.headers.get('content-type') ?? '';
  const contentType = contentTypeHeader.split(';')[0].trim().toLowerCase() || 'text/html';
  const isText = /^text\/|html|xml|json|javascript/.test(contentType);
  return {
    engine: name,
    url: res.url,
    statusCode: res.status,
    contentType,
    retryAfterMs: parseRetryAfter(res.headers.get('retry-after')),
    rawBody: res.body,
    body: isText ? decodeBody(res.body, contentTypeHeader) : '',
  };
}
