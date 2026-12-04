// Guarded HTTP fetching: SSRF checks on every hop, manual redirects, body size cap,
// gzip sniffing (for .xml.gz sitemaps) and charset-aware decoding.
import dns from 'node:dns/promises';
import net from 'node:net';
import zlib from 'node:zlib';
import { Agent, ProxyAgent, fetch as undiciFetch } from 'undici';
import { config } from '../config.js';
import { BlockedUrlError } from '../errors.js';

const dispatchers = new Map();

/** undici dispatcher for a proxy/TLS combination (cached). */
function dispatcherFor({ useProxy = false, insecureTls = false }) {
  const proxy = useProxy ? config.proxy : null;
  const key = `${proxy?.server ?? ''}|${insecureTls}`;
  if (!dispatchers.has(key)) {
    const connect = insecureTls ? { rejectUnauthorized: false } : undefined;
    let dispatcher;
    if (proxy) {
      const token = proxy.username
        ? `Basic ${Buffer.from(`${proxy.username}:${proxy.password ?? ''}`).toString('base64')}`
        : undefined;
      dispatcher = new ProxyAgent({ uri: proxy.server, token, requestTls: connect, proxyTls: connect });
    } else {
      dispatcher = new Agent({ connect });
    }
    dispatchers.set(key, dispatcher);
  }
  return dispatchers.get(key);
}

/** Seconds/date Retry-After header -> milliseconds (capped at 2 minutes). */
export function parseRetryAfter(value) {
  if (!value) return undefined;
  const seconds = Number(value);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - Date.now();
  return Number.isFinite(ms) && ms > 0 ? Math.min(ms, 120_000) : undefined;
}

const REDIRECT_CODES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 10;

function ipv4ToInt(ip) {
  return ip.split('.').reduce((acc, part) => (acc << 8) + Number(part), 0) >>> 0;
}

const PRIVATE_V4 = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
].map(([base, bits]) => [ipv4ToInt(base), bits]);

export function isPrivateAddress(ip) {
  if (net.isIPv4(ip)) {
    const value = ipv4ToInt(ip);
    return PRIVATE_V4.some(([base, bits]) => {
      const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
      return (value & mask) === (base & mask);
    });
  }
  const lower = ip.toLowerCase();
  const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateAddress(mapped[1]);
  return (
    lower === '::' ||
    lower === '::1' ||
    lower.startsWith('fc') ||
    lower.startsWith('fd') ||
    /^fe[89ab]/.test(lower) ||
    lower.startsWith('ff')
  );
}

/** Throws BlockedUrlError if the URL's host resolves to a non-public address. */
export async function assertPublicUrl(url) {
  const parsed = new URL(url);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new BlockedUrlError(url);
  }
  if (config.allowLocalUrls) return;
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  let addresses;
  if (net.isIP(host)) {
    addresses = [host];
  } else {
    // DNS failures surface as normal fetch errors later; only block what we can resolve.
    try {
      addresses = (await dns.lookup(host, { all: true })).map((a) => a.address);
    } catch {
      return;
    }
  }
  if (addresses.some(isPrivateAddress)) throw new BlockedUrlError(url);
}

async function readLimited(response, maxBytes) {
  if (!response.body) return Buffer.alloc(0);
  const chunks = [];
  let total = 0;
  for await (const chunk of response.body) {
    total += chunk.length;
    if (total > maxBytes) {
      throw new Error(`Response body exceeds ${maxBytes} bytes`);
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/**
 * Fetches a URL following redirects manually so each hop is SSRF-checked.
 * @returns {Promise<{url: string, status: number, headers: Headers, body: Buffer}>}
 */
export async function guardedFetch(
  url,
  { method = 'GET', body: requestBody, headers = {}, signal, maxBytes = config.maxBodyBytes, useProxy = false, insecureTls = false } = {},
) {
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await assertPublicUrl(current);
    const response = await undiciFetch(current, {
      method,
      body: requestBody,
      redirect: 'manual',
      signal,
      dispatcher: dispatcherFor({ useProxy, insecureTls }),
      headers: {
        'user-agent': config.userAgent,
        accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
        'accept-language': 'en-US,en;q=0.9',
        'upgrade-insecure-requests': '1',
        ...headers,
      },
    });
    const location = response.headers.get('location');
    if (REDIRECT_CODES.has(response.status) && location) {
      await response.body?.cancel();
      current = new URL(location, current).href;
      continue;
    }
    let body = await readLimited(response, maxBytes);
    // Some servers send .gz sitemaps without Content-Encoding; fetch already
    // decoded real Content-Encoding, so a gzip magic number here means a gzip file.
    if (body.length > 2 && body[0] === 0x1f && body[1] === 0x8b && /\.gz$|xml|octet|gzip/i.test(`${current} ${response.headers.get('content-type')}`)) {
      body = zlib.gunzipSync(body, { maxOutputLength: maxBytes });
    }
    return { url: current, status: response.status, headers: response.headers, body };
  }
  throw new Error(`Too many redirects (>${MAX_REDIRECTS}) starting from ${url}`);
}

/** Decodes a body using the Content-Type charset, then a <meta charset>, then UTF-8. */
export function decodeBody(body, contentType = '') {
  let charset = /charset=["']?([\w-]+)/i.exec(contentType)?.[1];
  if (!charset) {
    const head = body.subarray(0, 2048).toString('latin1');
    charset = /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1];
  }
  try {
    return new TextDecoder(charset || 'utf-8').decode(body);
  } catch {
    return new TextDecoder('utf-8').decode(body);
  }
}

/** Convenience: fetch and decode as text. Returns null on network error or non-2xx. */
export async function fetchText(url, options) {
  try {
    const res = await guardedFetch(url, options);
    if (res.status < 200 || res.status >= 300) return null;
    return { url: res.url, text: decodeBody(res.body, res.headers.get('content-type') ?? '') };
  } catch {
    return null;
  }
}
