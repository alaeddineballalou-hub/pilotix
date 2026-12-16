#!/usr/bin/env node
// The core tests split into fixed shares, one per CI runner (ledger P4-04c): « Core rules » ran every file on one runner
// (35 min); each share now runs on its own runner at the same time, and every file runs in exactly one share.
//
//   node scripts/core-shares.mjs <share> <count>   the files of share <share> (1…count), one per line
//   node scripts/core-shares.mjs --check <count>   every file in exactly one share, the shares' measured seconds
//
// The split reads `packages/core/dist/test/*.test.js` (built) and the seconds each file took (`core-shares.json`,
// measured): the longest file goes first to the share with the least seconds so far, so the shares end close together.
// A file not measured yet counts the median and still lands in exactly one share; a file gone is simply not listed.
// Every runner computes the same split from the same files: nothing is shared between runners.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const TEST_DIR = join(here, '..', 'packages', 'core', 'dist', 'test');
export const WEIGHTS_FILE = join(here, 'core-shares.json');

/** The test files, sorted by name (the same order on every machine). */
export function testFiles(dir = TEST_DIR) {
  return readdirSync(dir).filter((f) => f.endsWith('.test.js')).sort();
}

/** Seconds per file name, as measured; a missing or broken file → none (every file then counts the same). */
export function readWeights(file = WEIGHTS_FILE) {
  try {
    const w = JSON.parse(readFileSync(file, 'utf8')).seconds;
    return w && typeof w === 'object' ? w : {};
  } catch {
    return {};
  }
}

/**
 * Splits `files` into `count` shares: the longest first, each to the share with the fewest seconds so far (ties: the
 * lower share). Returns `count` lists of file names (each sorted) and their seconds.
 */
export function split(files, weights, count) {
  if (!Number.isInteger(count) || count < 1) throw new Error(`share count must be a whole number ≥ 1, got ${count}`);
  const known = files.map((f) => weights[f]).filter((s) => typeof s === 'number' && Number.isFinite(s) && s >= 0).sort((a, b) => a - b);
  const median = known.length ? known[Math.floor(known.length / 2)] : 1;
  const sec = (f) => (typeof weights[f] === 'number' && Number.isFinite(weights[f]) && weights[f] >= 0 ? weights[f] : median);
  const order = [...new Set(files)].sort((a, b) => sec(b) - sec(a) || (a < b ? -1 : a > b ? 1 : 0));
  const shares = Array.from({ length: count }, () => ({ files: [], seconds: 0 }));
  for (const f of order) {
    let best = 0;
    for (let i = 1; i < count; i++) if (shares[i].seconds < shares[best].seconds) best = i;
    shares[best].files.push(f);
    shares[best].seconds += sec(f);
  }
  for (const s of shares) {
    s.files.sort();
    s.seconds = Math.round(s.seconds * 10) / 10;
  }
  return shares;
}

/** Throws unless every file is in exactly one share and no share holds a file that is not a test file. */
export function checkCover(files, shares) {
  const seen = new Map();
  for (const [i, s] of shares.entries()) for (const f of s.files) seen.set(f, [...(seen.get(f) ?? []), i + 1]);
  const missing = files.filter((f) => !seen.has(f));
  const twice = [...seen].filter(([, at]) => at.length > 1).map(([f, at]) => `${f} (shares ${at.join(', ')})`);
  const extra = [...seen.keys()].filter((f) => !files.includes(f));
  if (missing.length || twice.length || extra.length) {
    throw new Error(`core test shares do not cover every file exactly once: missing ${missing.join(', ') || 'none'}; twice ${twice.join(', ') || 'none'}; not a test file ${extra.join(', ') || 'none'}`);
  }
}

function main(argv) {
  const usage = 'usage: node scripts/core-shares.mjs <share> <count> | --check <count>';
  const files = testFiles();
  if (!files.length) throw new Error(`no test files in ${TEST_DIR}: build @pilotix/core first`);
  if (argv[0] === '--check') {
    const count = Number(argv[1]);
    const shares = split(files, readWeights(), count);
    checkCover(files, shares);
    for (const [i, s] of shares.entries()) console.log(`share ${i + 1}/${count}: ${s.files.length} files, ~${s.seconds} s measured`);
    console.log(`all ${files.length} test files, each in exactly one share`);
    return;
  }
  const share = Number(argv[0]);
  const count = Number(argv[1]);
  if (argv.length !== 2 || !Number.isInteger(share) || share < 1 || share > count) throw new Error(usage);
  const shares = split(files, readWeights(), count);
  checkCover(files, shares);
  for (const f of shares[share - 1].files) console.log(join(TEST_DIR, f));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
