// Per-host politeness shared by every job: caps simultaneous requests to a host
// and backs off adaptively when the host answers 429/503 (honoring Retry-After).
import { config } from '../config.js';

const hosts = new Map();

function stateFor(host) {
  let state = hosts.get(host);
  if (!state) {
    state = { active: 0, waiters: [], notBefore: 0, penaltyMs: 0, lastUsed: Date.now() };
    hosts.set(host, state);
  }
  return state;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function limitFor(state) {
  // While a host is penalised, drop to one request at a time.
  return state.penaltyMs > 0 ? 1 : config.hostConcurrency;
}

/** Runs fn with a host slot held. */
export async function withHostSlot(url, fn) {
  const host = new URL(url).host;
  const state = stateFor(host);
  while (state.active >= limitFor(state)) {
    await new Promise((resolve) => state.waiters.push(resolve));
  }
  state.active++;
  try {
    const wait = state.notBefore - Date.now();
    if (wait > 0) await sleep(wait);
    return await fn();
  } finally {
    state.active--;
    state.lastUsed = Date.now();
    state.waiters.shift()?.();
  }
}

/** Host pushed back: space out the next requests (exponential, bounded). */
export function penalize(url, retryAfterMs) {
  const state = stateFor(new URL(url).host);
  state.penaltyMs = Math.min(60_000, Math.max(retryAfterMs ?? 0, state.penaltyMs ? state.penaltyMs * 2 : 2000));
  state.notBefore = Date.now() + state.penaltyMs;
}

/** Host answered normally: decay the penalty. */
export function reward(url) {
  const state = hosts.get(new URL(url).host);
  if (!state || !state.penaltyMs) return;
  state.penaltyMs = state.penaltyMs < 1000 ? 0 : Math.floor(state.penaltyMs / 2);
}

const sweep = setInterval(() => {
  const cutoff = Date.now() - 10 * 60_000;
  for (const [host, state] of hosts) {
    if (state.active === 0 && state.lastUsed < cutoff) hosts.delete(host);
  }
}, 60_000);
sweep.unref();
