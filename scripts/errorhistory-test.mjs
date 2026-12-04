// Check of the Doctor's 30-day error history (ledger S-15d; built server in apps/server/dist). No server, no Redis, no
// database: the Doctor's own state, with the version given.
//   1. one group per error for all shops: first / last seen, how many times, people and shops
//   2. the version live tags each group; « new since the update » only after another version ran
//   3. « Résolu », then seen again: « came back »; the alert errorsNew is red for new or come-back errors (P0-07)
//   4. kept across a restart (the Redis copy), 30 days then forgotten, old copies still read, malformed left out
//   5. no personal data: masked messages, people only as short fingerprints
//   6-9. the version live; a browser error's place and steps (S-15e); the Chrome extension's errors (S-15e3); the
//        phone app's own errors (S-15e4)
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
  const s = new doc.DoctorState('aaaa1111aaaa');
  s.record('error', 'Jobs', '[shop-a] sync failed: timeout 30000');
  s.record('error', 'Jobs', '[shop-a] sync failed: timeout 31000');
  s.record('error', 'Jobs', '[shop-b] sync failed: timeout 29000');
  const g = group(s, 'sync failed');
  check(s.history30().length === 1 && g.count === 3 && g.shops === 2 && g.shopList.join() === 'shop-a,shop-b', 'three lines of two shops: one group, 3 times, 2 shops', s.history30());
  check(s.errors().length === 2, 'the 24-hour list still shows one line per shop (unchanged)', s.errors());
  check(g.firstAt <= g.lastAt && g.firstVersion === 'aaaa1111aaaa' && g.lastVersion === 'aaaa1111aaaa', 'first / last seen and the version live', g);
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
  const only = new doc.DoctorState('aaaa1111aaaa');
  only.record('error', 'API', 'boom');
  check(!group(only, 'boom').isNew && item(only).level === 'ok', 'only one version ever run: nothing is « new since the update »', item(only));

  const before = new doc.DoctorState('aaaa1111aaaa');
  before.record('error', 'API', 'old bug in orders');
  const saved = before.snapshot();
  saved.versions = [['aaaa1111aaaa', Date.now() - 2 * D]];
  const after = new doc.DoctorState('bbbb2222bbbb'); // « the server after tonight's update »
  after.restore(JSON.parse(JSON.stringify(saved)));
  after.record('error', 'API', 'old bug in orders');
  after.record('error', 'API', 'new bug in suivi');
  after.record('warn', 'API', 'new warning only');
  const o = group(after, 'old bug');
  const n = group(after, 'new bug');
  check(o.count === 2 && o.firstVersion === 'aaaa1111aaaa' && o.lastVersion === 'bbbb2222bbbb' && !o.isNew, 'an error seen before the update: not new, first in v1, last in v2', o);
  check(n.isNew && n.firstVersion === 'bbbb2222bbbb', 'an error first seen after the update: new', n);
  const it = item(after);
  check(it.level === 'bad' && it.params.fresh === 1 && it.params.back === 0 && it.params.version === 'bbbb2222bbbb', 'errorsNew is red for 1 new error (a new warning does not count)', it);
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

// ---------------------------------------------------------------- review round 1: no false or repeated alert
step('no false alert, no alert for days');
{
  const saved = (() => {
    const a = new doc.DoctorState('aaaa1111aaaa');
    a.record('error', 'API', 'known bug');
    const s = a.snapshot();
    s.versions = [['aaaa1111aaaa', Date.now() - 2 * D]];
    return JSON.parse(JSON.stringify(s));
  })();
  // a restart without the sha (« 3.0.0 »: a container started by another script without a build, a test copy)
  const flip = new doc.DoctorState('3.0.0');
  flip.restore(saved);
  flip.record('error', 'API', 'transient');
  check(!group(flip, 'transient').isNew && item(flip).level === 'ok', 'a server without a git sha never makes an error « new » (no false alert)', item(flip));
  const next = new doc.DoctorState('bbbb2222bbbb');
  next.restore(JSON.parse(JSON.stringify({ ...flip.snapshot(), versions: [['aaaa1111aaaa', Date.now() - 2 * D], ['3.0.0', Date.now() - D]] })));
  next.record('error', 'API', 'fresh after the real update');
  check(group(next, 'fresh after the real update').isNew && item(next).params.fresh === 1, '…and the next real version still sees its new errors (« 3.0.0 » is not a version)');

  // red for 24 h, then amber (P0-07 sends a red alert again every 6 h: not for days)
  const s = new doc.DoctorState('bbbb2222bbbb');
  s.restore(saved);
  s.record('error', 'API', 'brand new');
  check(item(s).level === 'bad', 'a new error: red (e-mail + WhatsApp)');
  check(s.newErrorsItem(Date.now() + D + 1000).level === 'warn' && s.newErrorsItem(Date.now() + D + 1000).params.fresh === 1, '24 h after it appeared: amber, still listed, no more messages');
  // « Résolu » on errorsNew touches only the new and come-back groups
  s.resolveHistory((h) => h.message === 'known bug'); // « known bug » resolved earlier…
  s.record('error', 'API', 'known bug'); // …and back
  s.record('warn', 'API', 'other old one'); // a warning: not part of the alert
  const otherBefore = group(s, 'other old one');
  s.resolveNewErrors();
  check(item(s).level === 'ok' && !group(s, 'brand new').isNew && !group(s, 'known bug').cameBack, '« Résolu » on the alert: the new and come-back errors are resolved, green again', item(s));
  s.record('error', 'API', 'brand new');
  check(group(s, 'brand new').cameBack && item(s).level === 'bad', '…seen again: came back, red again');
  check(otherBefore.isNew === group(s, 'other old one').isNew, 'a warning group is left as it was');
}

// ---------------------------------------------------------------- 4. kept across a restart, 30 days
step('kept across a restart, 30 days');
{
  const a = new doc.DoctorState('aaaa1111aaaa');
  a.record('error', 'Jobs', '[shop-a] kept bug');
  a.resolveHistory();
  const saved = JSON.parse(JSON.stringify(a.snapshot()));
  const b = new doc.DoctorState('aaaa1111aaaa');
  b.record('error', 'Jobs', '[shop-z] kept bug'); // seen since the start, before Redis answered
  b.restore(saved);
  const g = group(b, 'kept bug');
  check(g.count === 2 && g.shops === 2 && g.cameBack, 'a group saved as « Résolu » and seen since the start: one group, both counts, came back', g);
  const c = new doc.DoctorState('aaaa1111aaaa');
  c.restore(saved);
  check(group(c, 'kept bug').count === 1 && !group(c, 'kept bug').cameBack, 'read back alone: still resolved, not back', group(c, 'kept bug'));
  check(c.errors().length === 1, 'the 24 h list comes back too (S-15a)');
  const later = Date.now() + 29 * D;
  const d = new doc.DoctorState('aaaa1111aaaa');
  d.restore(saved, later);
  check(d.history30(later).length === 1 && d.errors(later).length === 0, '29 days later: the 30-day group is still there (the 24 h list is not)');
  check(d.history30(Date.now() + 31 * D).length === 0, '31 days later: forgotten');
  const e = new doc.DoctorState('aaaa1111aaaa');
  e.restore(saved, Date.now() + 31 * D);
  check(e.history30(Date.now() + 31 * D).length === 0, 'a saved group older than 30 days is not read back');
  const old = new doc.DoctorState('aaaa1111aaaa');
  old.restore({ v: 1, at: Date.now(), seen: [], jobs: [] });
  check(old.history30().length === 0 && item(old).level === 'ok', 'a copy written before S-15d is still read');
  const bad = new doc.DoctorState('aaaa1111aaaa');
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
  check(snap.versions.length === 1 && snap.versions[0][0] === 'aaaa1111aaaa', 'made-up versions are left out', snap.versions);
}

// ---------------------------------------------------------------- 5. caps
step('limits');
{
  const s = new doc.DoctorState('aaaa1111aaaa');
  for (let i = 0; i < 320; i++) s.record('error', `Src${String.fromCharCode(65 + (i % 26))}${Math.floor(i / 26)}x`, `bug ${'abcdefghijklmnopqrstuvwxyz'[i % 26]}${'abcdefghijklmnopqrstuvwxyz'[Math.floor(i / 26)]}`);
  check(s.history30().length <= 300, 'at most 300 groups', s.history30().length);
  const t = new doc.DoctorState('aaaa1111aaaa');
  for (let i = 0; i < 60; i++) t.record('error', 'Jobs', `[shop-${i}] same bug`);
  check(group(t, 'same bug').shops === 50 && group(t, 'same bug').count === 60, 'at most 50 shops counted per group (every time still counted)');
}

// ---------------------------------------------------------------- 6. the version live
step('the version live');
{
  process.env.APP_VERSION = 'abc123def456';
  check(doc.liveVersion() === 'abc123def456' && new doc.DoctorState().version === 'abc123def456', 'APP_VERSION (deploy/install.sh: the git sha) is the version live');
}

// ---------------------------------------------------------------- 7. S-15e: a browser error's place and last steps
step('S-15e: the steps before a browser error (no personal data), « Copier pour Claude »');
{
  const sh = require(join(ROOT, 'packages/shared/dist/index.js'));
  const bs = sh.browserStep;
  check(bs({ kind: 'page', page: 'confirmation' }) === 'Page confirmation', 'a page by its name');
  check(bs({ kind: 'page', page: '0555123456' }) === null && bs({ kind: 'page', page: '' }) === null, 'a page that is not a plain name is not told');
  check(bs({ kind: 'link', href: '#/suivi/123?q=0555123456' }) === 'Lien → suivi', 'a link only by the page it opens (no id, no search)');
  check(bs({ kind: 'link', href: '/boutique-amine/suivi/123' }) === 'Lien → suivi' && bs({ kind: 'link', href: 'https://pilotix.online/boutique-amine/confirmation' }) === 'Lien → confirmation', 'on the site (« /<boutique>/<page> »): the page, not the shop', [bs({ kind: 'link', href: '/boutique-amine/suivi/123' })]);
  check(bs({ kind: 'link', href: 'tel:0555123456' }) === 'Lien' && bs({ kind: 'link', href: 'mailto:a@b.dz' }) === 'Lien', 'a phone or e-mail link: « Lien » only');
  check(bs({ kind: 'button', text: '  Enregistrer\n ' }) === 'Bouton « Enregistrer »', 'a button by its own words');
  check(bs({ kind: 'button', text: 'Mohamed Benali 0555123456', inRow: true }) === 'Bouton dans une ligne', 'a button in a list line: never its words (a name, a phone)');
  check(bs({ kind: 'button', text: 'Appeler 0555123456' }) === 'Bouton « Appeler # »', 'digits blurred');
  check(bs({ kind: 'button', text: 'ali@mail.dz' }) === 'Bouton' && bs({ kind: 'button', text: '12 500' }) === 'Bouton', 'an e-mail or only numbers: « Bouton »');
  check(bs({ kind: 'button', text: 'x'.repeat(200) }) === 'Bouton', 'a long text (a card, a sentence with data) is not told');
  check(bs({ kind: 'button', text: 'Mohamed Benali · CMD-1234 · Oran ⏱ 3 j en dépôt' }) === 'Bouton', 'a card with a customer name outside a list: « Bouton »');
  const src = (await import('node:fs')).readFileSync(join(ROOT, 'apps/web/src/lib/watch.ts'), 'utf8');
  check(/tagName !== 'BUTTON'/.test(src) && !/getAttribute\('title'\)/.test(src), 'the watcher never reads a card’s words nor a button’s title (a phone hides there)');
  for (const [f, cls] of [['apps/web/src/pages/pos/Sell.tsx', 'pos-who-b'], ['apps/web/src/layout/AccountMenu.tsx', 'px-me-btn'], ['apps/web/src/pages/admin/Notifications.tsx', 'px-nt-person'], ['apps/web/src/pages/agency/Notifications.tsx', 'px-nt-person']])
    check(new RegExp(`className="[^"]*${cls}"\\s+data-private`).test((await import('node:fs')).readFileSync(join(ROOT, f), 'utf8')), `a button that shows a person’s name is data-private (${f})`);

  const s = new doc.DoctorState('aaaa1111aaaa');
  const sample = { page: 'confirmation', device: 'phone', copy: 'app', role: 'agent', steps: ['Page accueil', 'Bouton « Appeler 0555123456 »', 'Lien → confirmation'] };
  s.record('error', 'Navigateur · confirmation', '[shop-a] Erreur : x is null (agent, téléphone)', sample);
  s.record('error', 'API', 'boom 1');
  let g = group(s, 'x is null');
  check(g.sample && g.sample.page === 'confirmation' && g.sample.device === 'phone' && g.sample.copy === 'app' && g.sample.role === 'agent' && g.sample.steps.length === 3 && typeof g.sample.at === 'string', 'a browser error keeps its page, device, copy, role and steps', g);
  check(!JSON.stringify(g.sample).includes('0555123456'), 'a phone in a step is masked', g.sample);
  check(group(s, 'boom').sample === undefined, 'a server error has no sample');
  s.record('error', 'Navigateur · confirmation', '[shop-b] Erreur : x is null (agent, téléphone)', { ...sample, page: 'suivi', steps: ['Page suivi'] });
  g = group(s, 'x is null');
  check(g.count === 2 && g.sample.page === 'suivi' && g.sample.steps.join() === 'Page suivi', 'the last time wins');
  s.record('error', 'Navigateur · confirmation', '[shop-b] Erreur : x is null (agent, téléphone)', { page: 'x', device: 'tablet', copy: 'site', role: 'a', steps: [] });
  check(group(s, 'x is null').count === 3 && group(s, 'x is null').sample.page === 'suivi', 'a malformed sample is not kept (the error still counted)');
  s.record('error', 'Navigateur · confirmation', '[shop-b] Erreur : x is null (agent, téléphone)', { ...sample, steps: Array.from({ length: 11 }, () => 'Page a') });
  check(group(s, 'x is null').sample.page === 'suivi', 'more than 10 steps: not kept');

  // kept across a restart; a malformed copy left out, its group kept
  const snap = JSON.parse(JSON.stringify(s.snapshot()));
  const t = new doc.DoctorState('aaaa1111aaaa');
  t.restore(snap);
  check(group(t, 'x is null').sample?.steps.join() === 'Page suivi', 'the sample is kept across a restart');
  for (const e of snap.history) if (e[1].sample) e[1].sample.steps = 'Page a';
  const u = new doc.DoctorState('aaaa1111aaaa');
  u.restore(snap);
  check(group(u, 'x is null') && group(u, 'x is null').sample === undefined, 'a malformed saved sample is left out, the group kept');
  const old = JSON.parse(JSON.stringify(s.snapshot()));
  for (const e of old.history) delete e[1].sample;
  const v = new doc.DoctorState('aaaa1111aaaa');
  v.restore(old);
  check(group(v, 'x is null') && group(v, 'x is null').sample === undefined, 'a copy written before S-15e is still read');

  const text = sh.errorForClaude(group(s, 'x is null'));
  check(/x is null/.test(text) && /page suivi/.test(text) && /aaaa1111aaaa/.test(text) && /1\. Page suivi/.test(text) && /rôle agent/.test(text), '« Copier pour Claude »: message, where, version, steps', text);
  check(!/Derniers pas/.test(sh.errorForClaude(group(s, 'boom'))), 'a server error: no steps in the text');
}

// ---------------------------------------------------------------- 8. S-15e3: the Chrome extension's own errors
step('S-15e3: the Chrome extension’s errors reach the Doctor with copy « extension »');
{
  const sh = require(join(ROOT, 'packages/shared/dist/index.js'));
  const fs = await import('node:fs');
  check(sh.DOCTOR_COPIES.includes('extension') && sh.EXT_PIECES.every((p) => sh.browserStep({ kind: 'page', page: sh.extPage(p) }) === `Page ext-${p}`), 'each piece of the extension is a page the Doctor can name');
  check(sh.EXT_VERSION_RE.test('2.6.0') && !sh.EXT_VERSION_RE.test('2.6.0; x') && !sh.EXT_VERSION_RE.test(''), 'the extension’s version: numbers and dots only');
  const s = new doc.DoctorState('bbbb2222bbbb');
  const sample = { page: 'ext-popup', device: 'computer', copy: 'extension', role: 'admin', steps: ['Page ext-popup', 'Bouton « Lire la page »'] };
  s.record('error', 'Extension · popup', '[shop-a] Erreur : y is undefined — popup.js:12:3 · extension 2.6.0 (admin, ordinateur)', sample);
  const g = group(s, 'y is undefined');
  check(g && g.sample?.copy === 'extension' && g.sample.page === 'ext-popup' && g.source === 'Extension · popup', 'an extension error keeps its copy, piece and steps', g);
  const text = sh.errorForClaude(g);
  check(/l'extension Chrome/.test(text) && /popup\.js:12:3/.test(text) && /extension 2\.6\.0/.test(text), '« Copier pour Claude » says the extension, its file and line, its version', text);
  s.record('error', 'Extension · ext-x', '[shop-a] Erreur : z (admin, ordinateur)', { ...sample, copy: 'chrome' });
  check(group(s, 'z')?.sample === undefined, 'another copy name: the sample is left out');
  // the page's check of what the extension's bridge hands it (shared extErrorItems, web lib/extBridge)
  const ex = sh.extErrorItems;
  const one = (it, version = '2.6.0') => ex({ version, items: [it] });
  check(ex(null).length === 0 && ex({ items: 'x' }).length === 0 && one({ piece: 'nope', message: 'x' }).length === 0 && one({ piece: 'zr', message: '  ' }).length === 0, 'nothing malformed, no unknown piece, no empty message');
  check(ex({ items: Array.from({ length: 15 }, (_, i) => ({ piece: 'zr', message: `e${i}` })) }).length === 10, 'at most 10 errors a time');
  const w = one({ piece: 'popup', message: 'y is undefined — popup.js:12:3', steps: [{ text: 'Lire la page', inRow: false }, { text: 'Mohamed Benali 0555123456' }, { text: 'Appeler 0555123456', inRow: false }, { text: 'ali@mail.dz', inRow: false }, 'x', null] })[0];
  check(w && w.piece === 'popup' && w.message === 'y is undefined — popup.js:12:3 · extension 2.6.0', 'the message with the extension’s version', w);
  check(w && w.steps.join(' | ') === 'Page ext-popup | Bouton « Lire la page » | Bouton dans une ligne | Bouton « Appeler # » | Bouton', 'the steps through browserStep: « in a line » unless told otherwise, digits blurred, no e-mail', w?.steps);
  check(one({ piece: 'zr', message: 'x' }, '2.6.0; rm -rf')[0]?.message === 'x' && one({ piece: 'zr', message: 'm'.repeat(500) })[0].message.length <= 300, 'a version that is not numbers and dots is left out; the message cut short');
  check(one({ piece: 'card', message: 'x', steps: Array.from({ length: 30 }, (_, i) => ({ text: `B${'a'.repeat(i % 3)}`, inRow: false })) })[0].steps.length <= sh.STEPS_MAX, 'at most 10 steps');
  check(/copy: z\.enum\(DOCTOR_COPIES\)/.test(fs.readFileSync(join(ROOT, 'apps/server/src/api.ts'), 'utf8')), 'the server takes the shared list of copies');
  // the extension's own checks (no build step: plain node)
  const { spawnSync } = await import('node:child_process');
  const r = spawnSync(process.execPath, [join(ROOT, 'apps/extension/test/errors.test.mjs')], { encoding: 'utf8' });
  check(r.status === 0, 'apps/extension/test/errors.test.mjs passes', (r.stdout + r.stderr).split('\n').filter((l) => /✖|not ok|Error/.test(l)).slice(0, 5));
}

// ---------------------------------------------------------------- 9. S-15e4: the phone app's own errors
step('S-15e4: the phone app’s own errors reach the Doctor with copy « app », page « app-<piece> »');
{
  const sh = require(join(ROOT, 'packages/shared/dist/index.js'));
  const fs = await import('node:fs');
  check(sh.APP_PIECES.every((p) => sh.appPieceOf(sh.appPiecePage(p)) === p && sh.browserStep({ kind: 'page', page: sh.appPiecePage(p) }) === `Page app-${p}`), 'each piece of the app is a page the Doctor can name');
  check(sh.appPieceOf('commandes') === null && sh.appPieceOf('app-nope') === null && sh.appPieceOf('app-start-x') === null, 'a site page is not an app piece');
  const ai = sh.appErrorItems;
  const one = (it, build = 57) => ai({ build, items: [it] });
  check(ai(null).length === 0 && ai({ items: 'x' }).length === 0 && one({ piece: 'nope', message: 'x' }).length === 0 && one({ piece: 'native', message: ' ' }).length === 0, 'nothing malformed, no unknown piece, no empty message');
  const w = one({ piece: 'native', message: 'IllegalStateException: no view — AppUpdatePlugin.install:123' })[0];
  check(w && w.message === 'IllegalStateException: no view — AppUpdatePlugin.install:123 · app 57' && w.steps.join('|') === 'Page app-native', 'the message with the app’s build; the step is the piece', w);
  check(one({ piece: 'start', message: 'x' }, '57; rm')[0]?.message === 'x' && one({ piece: 'start', message: 'x' }, 0)[0]?.message === 'x' && one({ piece: 'start', message: 'm'.repeat(500) })[0].message.length <= 300, 'a build that is not digits is left out; the message cut short');
  check(ai({ build: 1, items: Array.from({ length: 15 }, (_, i) => ({ piece: 'offline', message: `e${i}` })) }).length === 10, 'at most 10 errors a time');
  // the relay (web lib/appErrors): forgotten in the app only once sent
  const fake = (list, sendOk = true) => {
    const calls = [];
    const sent = [];
    const ask = async (m, o) => {
      calls.push([m, o]);
      if (m === 'list') return list;
    };
    const send = async (items) => {
      if (!sendOk) throw new Error('401');
      sent.push(...items);
    };
    return { calls, sent, ask, send };
  };
  let f = fake({ build: 57, upTo: 4, items: [{ piece: 'native', message: 'boom' }, { piece: 'bad', message: 'x' }] });
  check((await sh.relayAppErrors(f.ask, f.send)) === 1 && f.sent.length === 1 && JSON.stringify(f.calls[1]) === JSON.stringify(['clear', { upTo: 4 }]), 'sent, then forgotten up to the last id', f.calls);
  f = fake({ build: 57, upTo: 4, items: [{ piece: 'native', message: 'boom' }] }, false);
  check((await sh.relayAppErrors(f.ask, f.send)) === 0 && !f.calls.some((c) => c[0] === 'clear'), 'not taken (signed out, no network): nothing forgotten', f.calls);
  f = fake({ upTo: 0, items: [] });
  check((await sh.relayAppErrors(f.ask, f.send)) === 0 && f.calls.length === 1, 'nothing kept: nothing sent, nothing cleared', f.calls);
  check((await sh.relayAppErrors(async () => { throw new Error('no plugin'); }, async () => {})) === 0, 'an app that cannot answer: no throw');
  // the Doctor's group and « Copier pour Claude »
  const s = new doc.DoctorState('cccc3333cccc');
  const sample = { page: 'app-native', device: 'phone', copy: 'app', role: 'admin', steps: ['Page app-native'] };
  s.record('error', 'App · native', '[shop-a] Erreur : IllegalStateException: no view — AppUpdatePlugin.install:123 · app 57 (admin, téléphone)', sample);
  const g = group(s, 'IllegalStateException');
  check(g && g.sample?.copy === 'app' && g.sample.page === 'app-native' && g.source === 'App · native', 'an app error keeps its copy, piece and step', g);
  const text = sh.errorForClaude(g);
  check(/l'app téléphone/.test(text) && /AppUpdatePlugin\.install:123/.test(text) && /app 57/.test(text), '« Copier pour Claude » says the app, its place, its build', text);
  check(fs.readFileSync(join(ROOT, 'apps/server/src/api.ts'), 'utf8').includes("r.copy === 'app' && appPieceOf(r.page) ? `App · ${appPieceOf(r.page)}`"), 'the server names the app’s pieces « App · <piece> »');
  // the app's own checks (no build step: plain node)
  const { spawnSync } = await import('node:child_process');
  const r = spawnSync(process.execPath, [join(ROOT, 'mobile/test/errors.test.mjs')], { encoding: 'utf8' });
  check(r.status === 0, 'mobile/test/errors.test.mjs passes', (r.stdout + r.stderr).split('\n').filter((l) => /✖|not ok|Error/.test(l)).slice(0, 5));
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall passed');
process.exit(failed ? 1 : 0);
