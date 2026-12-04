// 64-bit SimHash over word 3-shingles, with a 4x16-bit band index so
// near-duplicate lookups stay fast on large crawls.
import { createHash } from 'node:crypto';

const MASK64 = (1n << 64n) - 1n;

function hash64(text) {
  return BigInt(`0x${createHash('md5').update(text).digest('hex').slice(0, 16)}`);
}

export function simhash(text) {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  if (words.length === 0) return 0n;
  const weights = new Int32Array(64);
  const width = words.length < 3 ? 1 : 3;
  for (let i = 0; i + width <= words.length; i++) {
    const h = hash64(words.slice(i, i + width).join(' '));
    for (let bit = 0; bit < 64; bit++) weights[bit] += (h >> BigInt(bit)) & 1n ? 1 : -1;
  }
  let out = 0n;
  for (let bit = 0; bit < 64; bit++) if (weights[bit] > 0) out |= 1n << BigInt(bit);
  return out & MASK64;
}

export function hamming(a, b) {
  let x = a ^ b;
  let count = 0;
  while (x) {
    x &= x - 1n;
    count++;
  }
  return count;
}

/** Finds near-duplicates (Hamming distance <= threshold; threshold < 4 by pigeonhole). */
export class NearDuplicateIndex {
  constructor(threshold = 3) {
    this.threshold = threshold;
    this.bands = [new Map(), new Map(), new Map(), new Map()];
  }

  /** Returns the id of a near-duplicate already indexed, or adds this one and returns null. */
  checkAndAdd(hash, id) {
    const keys = [0, 1, 2, 3].map((b) => Number((hash >> BigInt(b * 16)) & 0xffffn));
    for (let b = 0; b < 4; b++) {
      for (const entry of this.bands[b].get(keys[b]) ?? []) {
        if (hamming(entry.hash, hash) <= this.threshold) return entry.id;
      }
    }
    const entry = { hash, id };
    keys.forEach((key, b) => {
      const bucket = this.bands[b].get(key);
      if (bucket) bucket.push(entry);
      else this.bands[b].set(key, [entry]);
    });
    return null;
  }
}
