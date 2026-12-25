// docs/late-numbers.md (ledger S-10a) is written from latenumbers.ts and says what the code does: its delays are read
// back from the jobs' timers, CACHE_MS and the files that set them. A new cache or a new background job fails here until
// it is said whether a number waits for it. To write the page again: UPDATE_LATE_NUMBERS=1 npm test.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { CACHE_MS } from '../cachemeter';
import { JOBS_WITHOUT_NUMBER, LATE_CACHES, LATE_NUMBERS, lateNumbersMarkdown, lateText } from '../latenumbers';

const ROOT = join(__dirname, '..', '..', '..', '..'); // dist/test → repo root
const read = (f: string) => readFileSync(join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');
const FILE = 'docs/late-numbers.md';

/** Seconds between two runs of a cron line, for the shapes jobs.ts uses: every hour, every day, every month. */
function cronSeconds(p: string): number {
  const [min, hour, day, month, week] = p.split(' ');
  assert.ok(/^\d+$/.test(min) && month === '*' && week === '*', `timer not understood: ${p}`);
  if (hour === '*' && day === '*') return 3600;
  assert.ok(/^\d+$/.test(hour), `timer not understood: ${p}`);
  if (day === '*') return 86_400;
  assert.ok(/^\d+$/.test(day), `timer not understood: ${p}`);
  return 31 * 86_400;
}

/** Each background job of jobs.ts → seconds between two runs. */
function timers(): Map<string, number> {
  const src = read('apps/server/src/jobs.ts');
  const out = new Map<string, number>();
  for (const m of src.matchAll(/queue\.add\('([\w-]+)', \{\}, \{ repeat: \{ (every|pattern): ([^,}]+?)(?:, tz: '[^']+')? \}/g)) {
    let v = m[3].trim();
    if (m[2] === 'pattern') {
      out.set(m[1], cronSeconds(v.replace(/'/g, '')));
      continue;
    }
    if (/^[A-Z_]+$/.test(v)) v = new RegExp(`const ${v} = ([^;]+);`).exec(src)?.[1] ?? v;
    assert.match(v, /^[\d_]+( \* [\d_]+)*$/, `${m[1]}: timer not understood: ${v}`);
    out.set(m[1], v.split(' * ').reduce((a, x) => a * Number(x.replace(/_/g, '')), 1) / 1000);
  }
  // none missed because it is written another way
  assert.equal(out.size, [...src.matchAll(/queue\.add\(/g)].length, 'a job of jobs.ts is written in a way this test does not read');
  return out;
}

test('docs/late-numbers.md is what the code says', () => {
  const now = lateNumbersMarkdown(CACHE_MS);
  if (process.env.UPDATE_LATE_NUMBERS) writeFileSync(join(ROOT, FILE), now);
  assert.ok(existsSync(join(ROOT, FILE)), `${FILE} is missing: UPDATE_LATE_NUMBERS=1 npm test`);
  assert.ok(read(FILE) === now, `${FILE} differs from latenumbers.ts: UPDATE_LATE_NUMBERS=1 npm test, then check the diff`);
});

test('each delay is the one the code sets', () => {
  const jobs = timers();
  for (const n of LATE_NUMBERS) {
    n.source.forEach((s, i) => {
      if ('code' in s) return assert.ok(read(s.code[0]).includes(s.code[1]), `${n.what}: ${s.code[0]} no longer has « ${s.code[1]} »: say the new delay`);
      const secs = 'job' in s ? jobs.get(s.job) : CACHE_MS[s.cache] / 1000;
      assert.ok(secs, `${n.what}: ${JSON.stringify(s)} does not exist`);
      // every timer written, not only the first: the notes speak of the others
      if ('job' in s) assert.equal(s.every, secs, `${n.what}: ${s.job} now runs every ${lateText(secs)}: say it, and read the note again`);
      if (i === 0) assert.equal(n.seconds, secs, `${n.what}: ${JSON.stringify(s)} is now ${lateText(secs)}`);
    });
    if (n.shown) assert.ok(read(n.shown[0]).includes(n.shown[1]), `${n.what}: ${n.shown[0]} no longer says when it was read`);
  }
});

test('every background job and every cache is said: a number waits for it, or none does', () => {
  const said = new Set(LATE_NUMBERS.flatMap((n) => n.source.flatMap((s) => ('job' in s ? [s.job] : []))));
  const jobs = [...timers().keys()].sort();
  assert.deepEqual([...said].filter((j) => JOBS_WITHOUT_NUMBER.includes(j)), [], 'in both lists');
  assert.deepEqual([...said, ...JOBS_WITHOUT_NUMBER].sort(), jobs, 'a new job: a line in LATE_NUMBERS when a screen’s number waits for it, else in JOBS_WITHOUT_NUMBER');
  const caches = LATE_NUMBERS.flatMap((n) => n.source.flatMap((s) => ('cache' in s ? [s.cache] : [])));
  assert.deepEqual([...caches, ...Object.keys(LATE_CACHES)].sort(), Object.keys(CACHE_MS).sort(), 'a new cache: a line in LATE_NUMBERS or LATE_CACHES');
});
