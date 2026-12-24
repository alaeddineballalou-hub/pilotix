// Feature registry (ledger C-05, 1 Dec 2026). The features are defined once, in @pilotix/shared features.ts
// (`FEATURES`, the plan and per-shop on/off in `effectiveFeatures`, the actions in `PROC_FEATURES`, enforced by
// `rpc.ts › shopAllows`). The background jobs' feature map lived in apps/server/src/jobs.ts: it is now `JOB_FEATURES`
// of @pilotix/shared, with the same values. This file pins that map, checks that every feature key written in the
// code is one Pilotix knows (a typo would turn a feature off, or on, for every shop), and refuses a second job map.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { test } from 'node:test';
import { isFeatureKey, JOB_FEATURES, jobFeature, PROC_FEATURES } from '@pilotix/shared';

const root = join(__dirname, '..', '..', '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8').replace(/\r\n/g, '\n');

/** apps/server/src/jobs.ts `FEATURE`, as it was on origin/main 0b708a63 (before C-05). */
const OLD_JOB_FEATURES: Record<string, string | null> = {
  'courier-sync': null,
  'meta-sync': 'marketing/publicite',
  'landing-run': 'landing',
  'dellal-followups': 'pilotai/messages',
  'dellal-autoorders': 'pilotai/messages',
  'dellal-catchup': 'pilotai/messages',
  'cm-sweep': 'pilotai/cm',
  'cm-plan': 'pilotai/social',
  'notify-run': 'pilotai/notify',
  'auto-run': 'pilotai/notify',
  'depot-push': null,
  'conf-push': null,
  'pilot-run': null,
  'assign-run': null,
  'inbox-run': null,
  'coverage-refresh': null,
  'communes-guard': null,
  'desks-refresh': null,
  'spy-scan': 'marketing/spy',
  'spy-videos': 'marketing/spy',
  'leads-catchup': 'marketing/formulaires',
  'campaigns-run': 'marketing/campagnes',
  'catalog-run': 'marketing/catalogue',
  'ready-sync': null,
  'ads-pilot': 'marketing/publicite',
  'sheets-sync': 'management/canaux',
  'pay-plan-alert': null,
  'noanswer-sweep': null,
};

/** Jobs handled in jobs.ts before the per-shop gate (they return first): not listed in the map, except Pilot AI's night. */
const BEFORE_GATE = ['partitions', 'platform-reminders', 'fraud-reputation', 'courier-watch', 'reconcile', 'doctor-watch', 'turnstile-sync', 'offsite-backup', 'pilot-ai-night'];

test('JOB_FEATURES: the same map as jobs.ts had, plus the key Pilot AI night read inline, and the jobs added since', () => {
  // callrec-purge (11 Dec 2026): the call recordings older than 30 days deleted, in every shop (modules/callrec.ts)
  // atelier-settle (24 Dec 2026): Studio photo › Atelier's videos nobody checked, settled (modules/atelier.ts)
  assert.deepEqual({ ...JOB_FEATURES }, { ...OLD_JOB_FEATURES, 'pilot-ai-night': 'pilotai/messages', 'callrec-purge': null, 'atelier-settle': 'pilotai/social' });
});

test('jobFeature: the map, undefined for a job it does not list (it then runs for no shop)', () => {
  for (const [name, f] of Object.entries(OLD_JOB_FEATURES)) assert.equal(jobFeature(name), f, name);
  assert.equal(jobFeature('pilot-ai-night'), 'pilotai/messages');
  for (const name of ['nope', 'constructor', 'toString', '__proto__', 'partitions']) assert.equal(jobFeature(name), undefined, name);
});

test('every feature of the jobs and of the actions is a key Pilotix knows', () => {
  for (const [name, f] of Object.entries(JOB_FEATURES)) if (f !== null) assert.ok(isFeatureKey(f), `JOB_FEATURES ${name}: ${f}`);
  for (const [prefix, f] of PROC_FEATURES) assert.ok(isFeatureKey(f), `PROC_FEATURES ${prefix}: ${f}`);
});

test('jobs.ts: every queued job is in JOB_FEATURES or handled before the gate; the gate reads JOB_FEATURES', () => {
  const src = read('apps/server/src/jobs.ts');
  const queued = [...src.matchAll(/queue\.add\(\s*'([a-z0-9-]+)'/g)].map((m) => m[1]);
  assert.ok(queued.length > 20, 'queued jobs found');
  for (const name of queued) assert.ok(name in JOB_FEATURES || BEFORE_GATE.includes(name), `job « ${name} »: add it to JOB_FEATURES (@pilotix/shared)`);
  for (const name of BEFORE_GATE) assert.match(src, new RegExp(`job\\.name === '${name}'`), `« ${name} » is handled before the gate`);
  assert.match(src, /const f = jobFeature\(job\.name\);/);
  // no second job → feature map, no feature key written by hand in jobs.ts
  const literals = [...src.matchAll(/'([a-z]+(?:\/[a-z]+)?)'/g)].map((m) => m[1]).filter((k) => isFeatureKey(k) && k.includes('/'));
  assert.deepEqual(literals, [], 'feature keys in jobs.ts: read JOB_FEATURES instead');
  assert.doesNotMatch(src, /Record<string, string \| null> = \{/);
});

/** Every `featureOn(…, 'key')`, `featureIsOn('key')`, `soonHas(…, 'key')` in the code: keys Pilotix knows. */
test('feature keys written in the code are keys Pilotix knows', () => {
  const dirs = ['packages/shared/src', 'packages/core/src', 'apps/server/src', 'apps/web/src'];
  const files = (dir: string): string[] =>
    readdirSync(join(root, dir), { withFileTypes: true }).flatMap((e) => {
      const p = join(dir, e.name);
      if (e.isDirectory()) return e.name === 'node_modules' || e.name === 'test' ? [] : files(p);
      return /\.tsx?$/.test(e.name) ? [p] : [];
    });
  const found: string[] = [];
  for (const dir of dirs)
    for (const p of files(dir)) {
      const src = read(p);
      for (const m of src.matchAll(/\b(?:featureOn|soonHas)\([^()']*,\s*'([^']+)'\s*\)|\bfeatureIsOn\(\s*'([^']+)'\s*\)/g)) {
        const key = m[1] ?? m[2];
        found.push(key);
        assert.ok(isFeatureKey(key), `${relative(root, join(root, p)).split(sep).join('/')}: « ${key} » is not a feature key`);
      }
    }
  // the checks outside the RPC gate listed in docs/duplication.md §7 are seen by this test
  for (const k of ['marketing/influenceurs', 'marketing/publicite', 'marketing/campagnes', 'produits', 'landing', 'caisse/paie', 'dashboard/doctor', 'marketing/formulaires']) assert.ok(found.includes(k), `found ${k}`);
});
