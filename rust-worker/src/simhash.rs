//! 64-bit SimHash over word tokens, plus the banding used to find near-duplicates
//! in O(1) Redis lookups. With 4 bands of 16 bits and a Hamming threshold of 3,
//! any two documents within distance 3 are guaranteed to share an identical band
//! (3 differing bits can touch at most 3 of the 4 bands), so none are missed.

pub const BANDS: usize = 4;
pub const HAMMING_THRESHOLD: u32 = 3;

fn fnv1a64(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf29ce484222325;
    for &b in bytes {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

/// Whitespace-tokenized SimHash of normalized text.
pub fn simhash(text: &str) -> u64 {
    let mut counts = [0i32; 64];
    let mut any = false;
    for token in text.split_whitespace() {
        any = true;
        let h = fnv1a64(token.as_bytes());
        for (i, c) in counts.iter_mut().enumerate() {
            if (h >> i) & 1 == 1 {
                *c += 1;
            } else {
                *c -= 1;
            }
        }
    }
    if !any {
        return 0;
    }
    let mut out = 0u64;
    for (i, &c) in counts.iter().enumerate() {
        if c > 0 {
            out |= 1 << i;
        }
    }
    out
}

pub fn hamming(a: u64, b: u64) -> u32 {
    (a ^ b).count_ones()
}

/// The 4 16-bit band values of a hash, as `(band_index, value)`.
pub fn bands(hash: u64) -> [(usize, u16); BANDS] {
    let mut out = [(0usize, 0u16); BANDS];
    for i in 0..BANDS {
        out[i] = (i, ((hash >> (i * 16)) & 0xffff) as u16);
    }
    out
}
