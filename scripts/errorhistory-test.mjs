// Check of the Doctor's 30-day error history (ledger S-15d; built server in apps/server/dist). No server, no Redis, no
// database: the Doctor's own state, with the version given.
//   1. one group per error for all shops: first / last seen, how many times, people and shops
//   2. the version live tags each group; « new since the update » only after another version ran
//   3. « Résolu », then seen again: « came back »; the alert errorsNew is red for new or come-back errors (P0-07)
//   4. kept across a restart (the Redis copy), 30 days then forgotten, old copies still read, malformed left out
//   5. no personal data: masked messages, people only as short fingerprints
//   node scripts/errorhistory-test.mjs
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(ROOT, 'apps/server/package.json'));
require('reflect-metadata');
let failed = 0;
function check(cond, label, extra) {
  console.log(`${cond ? '✓' : '✗'} ${label}${!cond && extra !== undefined ? ` — ${JSON.stringify(extra).slice(0, 400)}` : ''}`);
  if (!cond) failed++;
}
const step = (s) => console.log(`→ ${s}`);
const H = 3_600_000;
const D = 24 * H;

const doc = require(join(ROOT, 'apps/server/dist/doctor.js'));
const api = require(join(ROOT, 'apps/server/dist/apistats.js'));

// a request as Fastify runs it (apistats.ts › watchRequests): the sign-in check names who is behind it
const hooks = {};
api.watchRequests({ addHook: (n, f) => (hooks[n] = f) }, new api.ApiStats());
const inRequest = (shop, person, fn) =>
  new Promise((ok) => hooks.onRequest({ id: 'r1' }, { header: () => undefined }, () => {
    if (shop) api.noteRequestWho(shop, person);
    fn();
    ok();
  }));
const group = (s, part) => s.history30().find((g) => g.message.includes(part));
const item = (s) => s.newErrorsItem();

// ---------------------------------------------------------------- 1. one group, people and shops
step('one group per error for all shops');
{
  const s = new doc.DoctorState('v1aaaaaaaaaa');
  s.record('error', 'Jobs', '[shop-a] sync failed: timeout 30000');
  s.record('error', 'Jobs', '[shop-a] sync failed: timeout 31000');
  s.record('error', 'Jobs', '[shop-b] sync failed: timeout 29000');
  const g = group(s, 'sync failed');
  check(s.history30().length === 1 && g.count === 3 && g.shops === 2 && g.shopList.join() === 'shop-a,shop-b', 'three lines of two shops: one group, 3 times, 2 shops', s.history30());
  check(s.errors().length === 2, 'the 24-hour list still shows one line per shop (unchanged)', s.errors());
  check(g.firstAt <= g.lastAt && g.firstVersion === 'v1aaaaaaaaaa' && g.lastVersion === 'v1aaaaaaaaaa', 'first / last seen and the version live', g);
  await inRequest('shop-c', '3:41', () => s.record('error', 'ExceptionsHandler', new Error('Cannot read properties of undefined')));
  await inRequest('shop-c', '3:41', () => s.record('error', 'ExceptionsHandler', new Error('Cannot read properties of undefined')));
  await inRequest('shop-d', '5:7', () => s.record('error', 'ExceptionsHandler', new Error('Cannot read properties of undefined')));
  await inRequest(null, null, () => s.record('error', 'ExceptionsHandler', new Error('Cannot read properties of undefined')));
  const p = group(s, 'Cannot read');
  check(p.count === 4 && p.people === 2 && p.shops === 2, 'signed-in requests: 2 people, 2 shops (the same person twice counts once; a request with nobody signed in adds none)', p);
  const snap = JSON.stringify(s.snapshot());
  check(!snap.includes('3:41') && !snap.includes('5:7') && /"people":\["[0-9a-f]{12}","[0-9a-f]{12}"\]/.test(snap), 'people kept only as 12-character fingerprints, never their ids');
  s.record('error', 'Jobs', 'Customer 0555123456 rejected');
  check(!JSON.stringify(s.snapshot()).includes('0555123456'), 'a phone number in a message is masked before it is kept');
}

// ---------------------------------------------------------------- 2. the version and « new since the update »
step('the version live, « new since the update »');
{
  const only = new doc.DoctorState('v1aaaaaaaaaa');
  only.record('error', 'API', 'boom');
  check(!group(only, 'boom').isNew && item(only).level === 'ok', 'only one version ever run: nothing is « new since the update »', item(only));

  const before = new doc.DoctorState('v1aaaaaaaaaa');
  before.record('error', 'API', 'old bug in orders');
  const saved = before.snapshot();
  saved.versions = [['v1aaaaaaaaaa', Date.now() - 2 * D]];
  const after = new doc.DoctorState('v2bbbbbbbbbb'); // « the server after tonight's update »
  after.restore(JSON.parse(JSON.stringify(saved)));
  after.record('error', 'API', 'old bug in orders');
  after.record('error', 'API', 'new bug in suivi');
  after.record('warn', 'API', 'new warning only');
  const o = group(after, 'old bug');
  const n = group(after, 'new bug');
  check(o.count === 2 && o.firstVersion === 'v1aaaaaaaaaa' && o.lastVersion === 'v2bbbbbbbbbb' && !o.isNew, 'an error seen before the update: not new, first in v1, last in v2', o);
  check(n.isNew && n.firstVersion === 'v2bbbbbbbbbb', 'an error first seen after the update: new', n);
  const it = item(after);
  check(it.level === 'bad' && it.params.fresh === 1 && it.params.back === 0 && it.params.version === 'v2bbbbbbbbbb', 'errorsNew is red for 1 new error (a new warning does not count)', it);
  check(after.history30()[0].message.includes('new bug'), 'the new ones come first in the 30-day list');

  // ---------------------------------------------------------------- 3. « Résolu », then back
  step('« Résolu », then seen again');
  after.resolveHistory((h) => h.level === 'error');
  check(item(after).level === 'ok' && !group(after, 'new bug').isNew, '« Résolu »: no longer new, the alert is green', item(after));
  after.record('error', 'API', 'new bug in suivi');
  const b = group(after, 'new bug');
  const it2 = item(after);
  check(b.cameBack && !b.isNew && it2.level === 'bad' && it2.params.back === 1 && it2.list[0].label.startsWith('Revenue après Résolu'), 'seen again after « Résolu »: came back, red again', it2);
  after.clear();
  check(!group(after, 'new bug').cameBack && after.history30().length === 3 && after.errors().length === 0, '« Résolu » on « Erreurs dans le code »: the 24 h list empties, the 30-day groups stay, marked resolved', after.history30());
  after.record('error', 'API', 'old bug in orders');
  check(group(after, 'old bug').cameBack && group(after, 'old bug').count === 3, '…and an error seen again after it came back');
  check(doc.DISMISSABLE.errorsNew.join() === 'solve,ignore', 'errorsNew can be « Résolu » or « Ignorer »');
}

// ---------------------------------------------------------------- 4. kept across a restart, 30 days
step('kept across a restart, 30 days');
{
  const a = new doc.DoctorState('v1aaaaaaaaaa');
  a.record('error', 'Jobs', '[shop-a] kept bug');
  a.resolveHistory();
  const saved = JSON.parse(JSON.stringify(a.snapshot()));
  const b = new doc.DoctorState('v1aaaaaaaaaa');
  b.record('error', 'Jobs', '[shop-z] kept bug'); // seen since the start, before Redis answered
  b.restore(saved);
  const g = group(b, 'kept bug');
  check(g.count === 2 && g.shops === 2 && g.cameBack, 'a group saved as « Résolu » and seen since the start: one group, both counts, came back', g);
  const c = new doc.DoctorState('v1aaaaaaaaaa');
  c.restore(saved);
  check(group(c, 'kept bug').count === 1 && !group(c, 'kept bug').cameBack, 'read back alone: still resolved, not back', group(c, 'kept bug'));
  check(c.errors().length === 1, 'the 24 h list comes back too (S-15a)');
  const later = Date.now() + 29 * D;
  const d = new doc.DoctorState('v1aaaaaaaaaa');
  d.restore(saved, later);
  check(d.history30(later).length === 1 && d.errors(later).length === 0, '29 days later: the 30-day group is still there (the 24 h list is not)');
  check(d.history30(Date.now() + 31 * D).length === 0, '31 days later: forgotten');
  const e = new doc.DoctorState('v1aaaaaaaaaa');
  e.restore(saved, Date.now() + 31 * D);
  check(e.history30(Date.now() + 31 * D).length === 0, 'a saved group older than 30 days is not read back');
  const old = new doc.DoctorState('v1aaaaaaaaaa');
  old.restore({ v: 1, at: Date.now(), seen: [], jobs: [] });
  check(old.history30().length === 0 && item(old).level === 'ok', 'a copy written before S-15d is still read');
  const bad = new doc.DoctorState('v1aaaaaaaaaa');
  const now = Date.now();
  bad.restore({
    v: 1,
    at: now,
    seen: [],
    jobs: [],
    versions: [[5, now], ['x'.repeat(41), now], ['future', now + D]],
    history: [
      ['k', { level: 'fatal', source: 'x', message: 'y', firstAt: now, lastAt: now }],
      ['k', { level: 'error', source: 'x', message: 'y', firstAt: 'x', lastAt: now }],
      ['k', { level: 'error', source: 'x', message: 'future', firstAt: now, lastAt: now + D }],
      ['k', { level: 'error', source: 'x', message: 'ok one', firstAt: now, lastAt: now, count: 2, shops: ['shop-a', 'Bad Shop!', 7], people: ['3:41', 'abcdef012345'], firstVersion: 'v0', lastVersion: 'v0' }],
      7,
    ],
  });
  const h = bad.history30();
  check(h.length === 1 && h[0].shops === 1 && h[0].people === 1, 'malformed, future or made-up entries are left out (raw ids are never taken as people)', h);
  const snap = bad.snapshot();
  check(snap.versions.length === 1 && snap.versions[0][0] === 'v1aaaaaaaaaa', 'made-up versions are left out', snap.versions);
}

// ---------------------------------------------------------------- 5. caps
step('limits');
{
  const s = new doc.DoctorState('v1aaaaaaaaaa');
  for (let i = 0; i < 320; i++) s.record('error', `Src${String.fromCharCode(65 + (i % 26))}${Math.floor(i / 26)}x`, `bug ${'abcdefghijklmnopqrstuvwxyz'[i % 26]}${'abcdefghijklmnopqrstuvwxyz'[Math.floor(i / 26)]}`);
  check(s.history30().length <= 300, 'at most 300 groups', s.history30().length);
  const t = new doc.DoctorState('v1aaaaaaaaaa');
  for (let i = 0; i < 60; i++) t.record('error', 'Jobs', `[shop-${i}] same bug`);
  check(group(t, 'same bug').shops === 50 && group(t, 'same bug').count === 60, 'at most 50 shops counted per group (every time still counted)');
}

// ---------------------------------------------------------------- 6. the version live
step('the version live');
{
  process.env.APP_VERSION = 'abc123def456';
  check(doc.liveVersion() === 'abc123def456' && new doc.DoctorState().version === 'abc123def456', 'APP_VERSION (deploy/install.sh: the git sha) is the version live');
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall passed');
process.exit(failed ? 1 : 0);
