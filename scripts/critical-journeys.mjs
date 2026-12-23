#!/usr/bin/env node
// The critical journeys (ledger P3-01, ROADMAP Phase 3 item 1): the few roads a merchant lives on. CI's job « Critical
// journeys » runs them by name; one that fails, is skipped, renamed or gone turns the build red, and a red build never
// goes live (deploy.yml needs « Pilotix CI » green). Each one is a test of packages/core/src/test, listed here once.
//
//   npm run test:journeys                              builds shared + core, then runs them all
//   node scripts/critical-journeys.mjs [--only <id>] [--tests <n>]   (already built; --tests: its first n tests only)
//
// `broken` is one line of the built code to spoil, and `says` what the journey must then answer: critical-journeys-test.mjs
// plants it (in memory, no file changed) and checks the journey goes red for that reason. The line moved or was
// rewritten → that test says so: point `find` at the new line, never remove the breakage.
import { run } from 'node:test';
import { availableParallelism } from 'node:os';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TESTS = join(ROOT, 'packages', 'core', 'dist', 'test');
const CORE = 'packages/core/dist/modules/';

export const JOURNEYS = [
  {
    id: 'confirm',
    title: 'Create an order, confirm it, it goes to the depot',
    file: 'orderjourney',
    tests: ['order journey: create by hand → confirm, saved state checked in the database'],
    broken: { file: `${CORE}orders.js`, find: "(follow_status = 'cancelled' AND shipped_at IS NULL)) THEN 'to_prepare'", put: "(follow_status = 'cancelled' AND shipped_at IS NULL)) THEN NULL" },
    says: 'a confirmed order goes to the depot',
  },
  {
    id: 'whole-road',
    title: 'Confirm → stock reserved → ship → deliver → money received → statistics',
    file: 'fulljourney',
    tests: ['the whole road: create → confirm → prepare → ship → deliver → cash in → statistics'],
    broken: { file: `${CORE}cash.js`, find: 'const collected = list.reduce((s, o) => s + o.total, 0)', put: 'const collected = list.reduce((s, o) => s + o.total, 1)' },
    says: "collected = the order's total",
  },
  {
    id: 'cancelled',
    title: 'Cancelled before the depot: its pieces are free again',
    file: 'fulljourney',
    tests: ['cancelled before the depot: nothing reserved any more, no stock moved'],
    broken: { file: `${CORE}stockquery.js`, find: 'o.conf_status IN (${shared_1.SQL_CONF_CONFIRMED}) AND (o.follow_status IS NULL OR', put: "o.conf_status IN (${shared_1.SQL_CONF_CONFIRMED}, 'cancelled') AND (o.follow_status IS NULL OR o.follow_status = 'cancelled' OR" },
    says: 'cancelled: its pieces free again',
  },
  {
    id: 'returned',
    title: 'Returned: the stock comes back, once',
    file: 'fulljourney',
    tests: ['returned: the stock comes back once, the parcel is final'],
    broken: { file: `${CORE}orders.js`, find: "const back = to === 'returned'", put: "const back = false && to === 'returned'" },
    says: 'back in stock',
  },
  {
    id: 'exchange',
    title: 'Exchange: the new piece out, the old one back to sell, once',
    file: 'fulljourney',
    tests: ['exchange, wrong colour: ticket → new piece out → ticket resolved → old piece back to sell, once → first order « Échangée »'],
    broken: { file: `${CORE}catalog.js`, find: "delta: i.qty, reason: 'exchange_in'", put: "delta: i.qty + 1, reason: 'exchange_in'" },
    says: '1 of the 2 pieces is back',
  },
  {
    id: 'courier',
    title: 'The courier says « Livré » twice: out of the stock once, delivered once',
    file: 'replay-courier',
    tests: ['the webhook called twice, then twice at the same moment: the parcel leaves the stock once and is delivered once'],
    broken: { file: `${CORE}orders.js`, find: 'const leaves = LEFT_DEPOT.includes(to)', put: "const leaves = to === 'shipped'" },
    says: 'its pieces left the stock once',
  },
  {
    id: 'denied',
    title: 'Shop A never reads or changes shop B',
    file: 'shopisolation',
    tests: [
      "A's owner asking for B as « another of my boutiques »: nothing of B comes back, nothing of B changes",
      "shop A's owner with B's ids: nothing of B comes back, nothing of B changes",
      'an agency that works for A only, told to work on B: nothing of B comes back, nothing of B changes',
      'the test sees a leak: B through its own door shows the mark, and a write in B is written down',
      'the generated list covers every action that takes an id (more than half of all actions today)',
    ],
    broken: {
      file: `${CORE}boutiquework.js`,
      find: 'mine.find((x) => x.id === scope)',
      // opens any shop asked for, as somebody who works there
      put: "(mine.find((x) => x.id === scope) ?? { id: scope, name: '?', profileId: Number((await ctx.t.shop(`shop_${scope}`).query('SELECT min(id) AS id FROM profiles WHERE active'))[0].id) })",
    },
    says: "B's data came back",
    brokenTests: 1, // the first one is enough to see it (the whole file takes minutes)
  },
  {
    id: 'scan-off',
    title: 'Scan switched off for one shop: its page closed, the other shops unchanged',
    file: 'platform',
    tests: ['Scan switch (P1-08): Scanner off for one synthetic shop, then on again'],
    broken: { file: 'packages/shared/dist/features.js', find: 'tops.delete(k)', put: 'void k' },
    says: "featureOn)(offA.ctx.features, 'scanner')",
  },
];

/** Runs these journeys; for each: null when every one of its tests ran and passed, else why not. */
export async function runJourneys(list) {
  const seen = new Map(); // « file › test name » → 'pass', or why it did not
  const broke = new Map(); // a file that broke outside its tests (a hook, a crash after the answer…): all its journeys are red
  const files = [...new Set(list.map((j) => join(TESTS, `${j.file}.test.js`)))];
  for (const f of files) if (!existsSync(f)) throw new Error(`${f} does not exist: build @pilotix/shared and @pilotix/core first, or the journey's file is gone`);
  const names = list.flatMap((j) => j.tests).map((t) => new RegExp(`^${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`));
  const stream = run({ files, testNamePatterns: names, concurrency: Math.min(4, availableParallelism()) });
  const at = (d) => `${resolve(d.file ?? '')} › ${d.name}`;
  const ours = new Set(list.flatMap((j) => j.tests.map((t) => `${resolve(TESTS, `${j.file}.test.js`)} › ${t}`)));
  const note = (d, result) => {
    const key = at(d);
    // a test's worst result counts (two tests of one name); anything else that goes wrong in the file breaks the file
    if (d.nesting === 0 && ours.has(key)) seen.set(key, seen.has(key) && seen.get(key) !== 'pass' ? seen.get(key) : result);
    else if (result !== 'pass' && !(d.nesting === 0 && d.skip !== undefined)) broke.set(resolve(d.file ?? ''), `${d.name}: ${result}`);
  };
  stream.on('test:pass', (d) => note(d, d.skip !== undefined ? 'skipped' : d.todo !== undefined ? 'marked « todo »' : 'pass'));
  stream.on('test:fail', (d) => {
    const e = d.details?.error;
    note(d, String(e?.cause?.stack ?? e?.cause ?? e?.stack ?? e ?? 'failed'));
  });
  // node says what crashed outside a test in a diagnostic line, not in the failure itself
  const said = [];
  stream.on('test:diagnostic', (d) => /error/i.test(d.message) && said.push(d.message));
  stream.resume();
  await new Promise((ok, ko) => stream.on('end', ok).on('error', ko));
  return list.map((j) => {
    const f = resolve(TESTS, `${j.file}.test.js`);
    const bad = j.tests.flatMap((t) => {
      const r = seen.get(`${f} › ${t}`);
      return r === 'pass' ? [] : [`« ${t} »: ${r ?? 'did not run (renamed, removed, or its file broke)'}`];
    });
    if (broke.has(f)) bad.push([`its file broke outside this test: ${broke.get(f)}`, ...said].join('\n'));
    if (broke.has('') || broke.has(resolve(''))) bad.push(`something broke outside every file: ${broke.get('') ?? broke.get(resolve(''))}`);
    return { id: j.id, title: j.title, why: bad.length ? bad.join('\n') : null };
  });
}

async function main(argv) {
  const opt = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
  const only = opt('--only');
  const first = opt('--tests');
  let list = JOURNEYS;
  if (argv.includes('--only')) list = list.filter((j) => j.id === only);
  if (!list.length) throw new Error(`no journey « ${only} »: ${JOURNEYS.map((j) => j.id).join(', ')}`);
  if (first !== undefined) {
    if (!only || !(Number(first) >= 1)) throw new Error('--tests <n> goes with --only <id>');
    list = list.map((j) => ({ ...j, tests: j.tests.slice(0, Number(first)) }));
  }
  const done = await runJourneys(list);
  for (const r of done) {
    console.log(`${r.why ? '✗' : '✓'} ${r.id} — ${r.title}`);
    if (r.why) console.log(r.why.split('\n').slice(0, 30).map((l) => `    ${l}`).join('\n'));
    if (r.why && process.env.GITHUB_ACTIONS) console.log(`::error title=Critical journey broken: ${r.id}::${`${r.title}\n${r.why}`.slice(0, 1500).replace(/%/g, '%25').replace(/\r/g, '').replace(/\n/g, '%0A')}`);
  }
  const bad = done.filter((r) => r.why).length;
  console.log(bad ? `\ncritical journeys: ${bad} of ${done.length} broken` : `\ncritical journeys: all ${done.length} pass`);
  process.exitCode = bad ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
}
