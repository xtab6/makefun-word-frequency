import { readdirSync, readFileSync, writeFileSync } from "node:fs";

// Fastest top-10 word frequency, benchmarked against latin1+Map, regex
// split/match, Object.create(null), packed-key Map and a plain byte hash
// table on prose / many-distinct / short-word / long-word inputs. Winner:
// one byte scan; words of <=3 letters count in a direct base-26 array (no
// hashing, no strings); longer words count in an open-addressing table over
// typed arrays keyed by an FNV-1a hash computed during the scan, with an
// exact byte compare on a hash hit (so engineered hash collisions and
// "constructor" count correctly) and no per-occurrence string allocation.
// Counts are Uint32, so they pass 65535. If a sample shows very long words
// on average, native split+Map wins instead (V8 hashes the slices in C++),
// so that path is taken then. Selection is a bounded 10-slot list over
// distinct words only -- never a full sort; a candidate below the current
// 10th count is rejected by one integer compare, and its word string is
// materialized only when it can enter. Ties: count desc, word asc.
const inDir = process.env.MAKEFUN_INPUT_DIR || "/input";
const outDir = process.env.MAKEFUN_OUTPUT_DIR || "/output";
const name = readdirSync(inDir).find((f) => f.endsWith(".in"));
const buf = readFileSync(inDir + "/" + name);
const n = buf.length;

const topW = [];
const topC = [];
function consider(w, c) {
  if (topW.length === 10) {
    const wc = topC[9];
    if (c < wc || (c === wc && w > topW[9])) return;
  }
  let j = topW.length < 10 ? topW.length : 9;
  while (j > 0 && (topC[j - 1] < c || (topC[j - 1] === c && topW[j - 1] > w))) {
    topW[j] = topW[j - 1];
    topC[j] = topC[j - 1];
    j--;
  }
  topW[j] = w;
  topC[j] = c;
}

// Sample the head: average word length decides the counting path.
let letters = 0;
let words = 0;
let inWord = false;
const sampleEnd = n < 16384 ? n : 16384;
for (let i = 0; i < sampleEnd; i++) {
  const c = buf[i];
  if (c >= 97 && c <= 122) {
    letters++;
    if (!inWord) {
      words++;
      inWord = true;
    }
  } else inWord = false;
}

if (words > 0 && letters > words * 24) {
  // Long-word regime: native split + Map with exact string keys.
  const counts = new Map();
  const parts = buf.toString("latin1").split(/[^a-z]+/);
  for (let i = 0; i < parts.length; i++) {
    const w = parts[i];
    if (w) counts.set(w, (counts.get(w) || 0) + 1);
  }
  for (const [w, c] of counts) consider(w, c);
} else {
  const OFF = [0, 0, 26, 702];
  const direct = new Uint32Array(18278);
  const distinct = [];
  let cap = 32768;
  while (cap < n / 16) cap *= 2;
  let offs = new Int32Array(cap).fill(-1);
  let cnts = new Uint32Array(cap);
  let hashes = new Uint32Array(cap);
  const slots = [];

  let i = 0;
  while (i < n) {
    let c = buf[i];
    if (c < 97 || c > 122) {
      i++;
      continue;
    }
    const s = i;
    let code = 0;
    let len = 0;
    let h = 2166136261;
    while (i < n) {
      c = buf[i];
      if (c < 97 || c > 122) break;
      len++;
      if (len <= 3) code = code * 26 + (c - 97);
      else if (len === 4) {
        h = 2166136261;
        for (let j = s; j <= i; j++) h = Math.imul(h ^ buf[j], 16777619);
      } else h = Math.imul(h ^ c, 16777619);
      i++;
    }
    if (len <= 3) {
      const idx = OFF[len] + code;
      if (direct[idx] === 0) distinct.push(idx);
      direct[idx]++;
    } else {
      if (slots.length * 10 > cap * 7) {
        const ncap = cap * 2;
        const no = new Int32Array(ncap).fill(-1);
        const nc = new Uint32Array(ncap);
        const nh = new Uint32Array(ncap);
        const nm = ncap - 1;
        for (let k = 0; k < slots.length; k++) {
          const old = slots[k];
          let j = (hashes[old] ^ (hashes[old] >>> 16)) & nm;
          while (no[j] >= 0) j = (j + 1) & nm;
          no[j] = offs[old];
          nc[j] = cnts[old];
          nh[j] = hashes[old];
        }
        slots.length = 0;
        for (let j = 0; j < ncap; j++) if (no[j] >= 0) slots.push(j);
        cap = ncap;
        offs = no;
        cnts = nc;
        hashes = nh;
      }
      const mask = cap - 1;
      const hu = h >>> 0;
      let idx = (hu ^ (hu >>> 16)) & mask;
      for (;;) {
        const o = offs[idx];
        if (o < 0) {
          offs[idx] = s;
          cnts[idx] = 1;
          hashes[idx] = hu;
          slots.push(idx);
          break;
        }
        if (hashes[idx] === hu) {
          let eq = true;
          for (let j = 0; j < len; j++) {
            if (buf[o + j] !== buf[s + j]) {
              eq = false;
              break;
            }
          }
          // Byte-equal for len plus a non-letter after the candidate word
          // means the candidate is exactly this word (same length too).
          if (eq && (o + len >= n || buf[o + len] < 97 || buf[o + len] > 122)) {
            cnts[idx]++;
            break;
          }
        }
        idx = (idx + 1) & mask;
      }
    }
  }

  for (let k = 0; k < distinct.length; k++) {
    const idx = distinct[k];
    const c = direct[idx];
    if (topW.length === 10 && c < topC[9]) continue;
    const len = idx < 26 ? 1 : idx < 702 ? 2 : 3;
    let cd = idx - OFF[len];
    let w = "";
    for (let j = 0; j < len; j++) {
      w = String.fromCharCode(97 + (cd % 26)) + w;
      cd = (cd / 26) | 0;
    }
    consider(w, c);
  }
  for (let k = 0; k < slots.length; k++) {
    const idx = slots[k];
    const c = cnts[idx];
    if (topW.length === 10 && c < topC[9]) continue;
    const o = offs[idx];
    let e = o;
    while (e < n && buf[e] >= 97 && buf[e] <= 122) e++;
    consider(buf.toString("latin1", o, e), c);
  }
}

let out = "";
for (let i = 0; i < topW.length; i++) out += topW[i] + " " + topC[i] + "\n";
writeFileSync(outDir + "/" + name.slice(0, -3) + ".out", out);
