// changeTracking format: compares this scrape's markdown with the previous
// one stored for the same URL and returns new / same / changed (+ a line diff).
import { createHash } from 'node:crypto';
import { historyTable } from '../store.js';
import { dedupeKey } from '../crawl/url-utils.js';

const MAX_DIFF_LINES = 4000;

/** Unified-style line diff via LCS. Returns null when inputs are too large. */
export function lineDiff(before, after) {
  const a = before.split('\n');
  const b = after.split('\n');
  if (a.length > MAX_DIFF_LINES || b.length > MAX_DIFF_LINES) return null;
  const n = a.length;
  const m = b.length;
  const lcs = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const lines = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      i++;
      j++;
    } else if (j < m && (i === n || lcs[i][j + 1] >= lcs[i + 1][j])) {
      lines.push(`+${b[j++]}`);
    } else {
      lines.push(`-${a[i++]}`);
    }
  }
  return lines.join('\n');
}

/** @param {{modes?: string[], tag?: string}} options format options */
export function trackChanges(url, markdown, options = {}) {
  const key = `${options.tag ?? ''}|${dedupeKey(url, { similar: false })}`;
  const hash = createHash('sha256').update(markdown).digest('hex');
  const previous = historyTable.get(key);
  historyTable.put(key, hash, markdown);
  if (!previous) return { previousScrapeAt: null, changeStatus: 'new', visibility: 'visible' };
  const result = {
    previousScrapeAt: previous.scraped_at,
    changeStatus: previous.hash === hash ? 'same' : 'changed',
    visibility: 'visible',
  };
  if (result.changeStatus === 'changed' && (options.modes ?? ['git-diff']).includes('git-diff')) {
    const text = lineDiff(previous.markdown, markdown);
    if (text !== null) result.diff = { text };
  }
  return result;
}
