// Named login sessions (Playwright storageState JSON under DATA_DIR/sessions).
// Created from imported browser cookies or a scripted login; then any scrape or
// crawl can pass `session: "<name>"` to fetch pages as that logged-in user.
// Session files contain authentication cookies: treat DATA_DIR as secret.
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { ApiError } from './errors.js';

const NAME = /^[A-Za-z0-9_-]{1,64}$/;
const memory = new Map(); // used when DATA_DIR is ":memory:"

function dir() {
  const d = path.join(config.dataDir, 'sessions');
  fs.mkdirSync(d, { recursive: true, mode: 0o700 });
  return d;
}

function validName(name) {
  if (!NAME.test(name)) throw new ApiError(400, 'BAD_REQUEST', 'Session names may only contain letters, digits, "_" and "-" (max 64).');
  return name;
}

function fileFor(name) {
  return path.join(dir(), `${validName(name)}.json`);
}

const persistent = () => config.dataDir !== ':memory:';

export function saveSession(name, storageState) {
  const state = { cookies: storageState.cookies ?? [], origins: storageState.origins ?? [] };
  if (persistent()) fs.writeFileSync(fileFor(name), JSON.stringify(state), { mode: 0o600 });
  else memory.set(validName(name), state);
  return summarize(name, state);
}

/** @returns {{cookies: object[], origins: object[]}} */
export function loadSession(name) {
  if (!persistent()) {
    const state = memory.get(validName(name));
    if (!state) throw new ApiError(404, 'NOT_FOUND', `Session "${name}" not found`);
    return state;
  }
  const file = fileFor(name);
  if (!fs.existsSync(file)) throw new ApiError(404, 'NOT_FOUND', `Session "${name}" not found`);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function deleteSession(name) {
  if (!persistent()) return memory.delete(name);
  const file = fileFor(name);
  if (!fs.existsSync(file)) return false;
  fs.rmSync(file);
  return true;
}

function summarize(name, state) {
  const domains = [...new Set(state.cookies.map((c) => c.domain.replace(/^\./, '')))].sort();
  return { name, cookies: state.cookies.length, domains };
}

export function listSessions() {
  if (!persistent()) return [...memory].map(([name, state]) => summarize(name, state));
  return fs
    .readdirSync(dir())
    .filter((f) => f.endsWith('.json'))
    .map((f) => {
      const name = f.slice(0, -5);
      return summarize(name, JSON.parse(fs.readFileSync(path.join(dir(), f), 'utf8')));
    });
}

const SAME_SITE = { strict: 'Strict', lax: 'Lax', none: 'None', no_restriction: 'None', unspecified: 'Lax' };

/**
 * Normalises cookies from common exports into Playwright cookie objects:
 * - JSON arrays from browser extensions (EditThisCookie / Cookie-Editor) or Playwright
 * - Netscape cookies.txt text
 */
export function normalizeCookies(input) {
  if (typeof input === 'string') {
    return input
      .split(/\r?\n/)
      .map((line) => line.replace(/^#HttpOnly_/, 'HTTPONLY\t'))
      .filter((line) => line.trim() && !line.startsWith('#'))
      .map((line) => {
        const httpOnly = line.startsWith('HTTPONLY\t');
        const parts = (httpOnly ? line.slice(9) : line).split('\t');
        if (parts.length < 7) return null;
        const [domain, , cookiePath, secure, expires, name, value] = parts;
        return { name, value, domain, path: cookiePath || '/', expires: Number(expires) || -1, httpOnly, secure: secure === 'TRUE', sameSite: 'Lax' };
      })
      .filter(Boolean);
  }
  if (!Array.isArray(input)) throw new ApiError(400, 'BAD_REQUEST', 'cookies must be an array or a Netscape cookies.txt string');
  return input.map((c) => {
    if (!c?.name || c.value === undefined || !c.domain) {
      throw new ApiError(400, 'BAD_REQUEST', 'Each cookie needs name, value and domain');
    }
    return {
      name: String(c.name),
      value: String(c.value),
      domain: String(c.domain),
      path: c.path ?? '/',
      expires: Number(c.expires ?? c.expirationDate ?? -1) || -1,
      httpOnly: Boolean(c.httpOnly),
      secure: Boolean(c.secure),
      sameSite: SAME_SITE[String(c.sameSite ?? 'lax').toLowerCase()] ?? 'Lax',
    };
  });
}

/** Cookie header for a plain-HTTP request to `url` using a session's cookies. */
export function cookieHeaderFor(state, url) {
  const u = new URL(url);
  const now = Date.now() / 1000;
  const pairs = state.cookies
    .filter((c) => {
      const domain = c.domain.replace(/^\./, '').toLowerCase();
      const host = u.hostname.toLowerCase();
      if (host !== domain && !host.endsWith(`.${domain}`)) return false;
      if (!u.pathname.startsWith(c.path ?? '/')) return false;
      if (c.secure && u.protocol !== 'https:') return false;
      return !(c.expires > 0 && c.expires < now);
    })
    .map((c) => `${c.name}=${c.value}`);
  return pairs.length ? pairs.join('; ') : null;
}
