// Check of the security exam's score in the server's Doctor (ledger P1-03f; built shared, core and server): the reader
// of the two kept files (apps/server/src/securityexam.ts) asks GitHub at most once every 30 minutes, one read at a time,
// keeps the last files when GitHub does not answer, reads a missing file as « no report yet », cleans what it reads,
// can be turned off; the Doctor's line follows examVerdict (red only for 2 nights in a row or a real-site failure),
// and the report and the « Résolu / Ignorer » list carry it. No network: a made-up GitHub.
//   node scripts/security-score-test.mjs
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(ROOT, 'apps/server/package.json'));
require('reflect-metadata');
const S = require(join(ROOT, 'apps/server/dist/securityexam.js'));
const shared = require(join(ROOT, 'packages/shared/dist/index.js'));
let failed = 0;
function check(cond, label, extra) {
  console.log(`${cond ? '✓' : '✗'} ${label}${!cond && extra !== undefined ? ` — ${JSON.stringify(extra).slice(0, 400)}` : ''}`);
  if (!cond) failed++;
}
const H = 3600_000;
const NOW = Date.parse('2026-12-20T08:00:00Z');
const ALL = Object.keys(shared.EXAM_POINTS);
const nightOf = (hoursAgo, red = {}) => ({ at: new Date(NOW - hoursAgo * H).toISOString(), sha: 'abc1234', ran: true, scheduled: true, points: Object.fromEntries(ALL.map((p) => [p, red[p] || 'pass'])) });

/** A made-up GitHub: the files it holds, how many times it was asked, and whether it answers. */
function github(files) {
  const g = { files, asked: [], down: false };
  g.get = async (url) => {
    g.asked.push(url);
    if (g.down) throw new Error('no answer');
    const name = url.split('/').pop();
    if (!(name in g.files)) return { ok: false, status: 404, text: async () => '404: Not Found' };
    return { ok: true, status: 200, text: async () => g.files[name] };
  };
  return g;
}

check(S.EXAM_URL_DEFAULT === `https://raw.githubusercontent.com/alaeddineballalou-hub/pilotix/${shared.EXAM_KEEP.branch}`, 'reads the data-only branch of the public GitHub copy', S.EXAM_URL_DEFAULT);

{
  const g = github({});
  const item = await S.examItem(new S.ExamReader('https://x.test/b', g.get), NOW);
  check(item.id === 'securityExamNone' && item.level === 'info', 'no file yet (404): a grey « no report read yet », no alert', item);
  check(g.asked.length === 2 && g.asked.includes('https://x.test/b/night.json') && g.asked.includes('https://x.test/b/real.json'), 'asks the two files', g.asked);
}

{
  const g = github({ 'night.json': JSON.stringify([nightOf(5, { cors: 'fail' }), nightOf(29, { cors: 'fail' })]), 'real.json': '[]' });
  const r = new S.ExamReader('https://x.test/b/', (u) => g.get(u));
  const item = await S.examItem(r, NOW);
  check(item.id === 'securityExam' && item.level === 'bad' && item.params.red === 1 && item.params.passed === 26 && item.params.total === 27, 'a point red 2 nights in a row: red (the alert), « 26 of 27 »', item);
  await S.examItem(r, NOW + 10 * 60_000);
  await Promise.all([S.examItem(r, NOW + 20 * 60_000), S.examItem(r, NOW + 20 * 60_000)]);
  check(g.asked.length === 2, 'asked again at most once every 30 minutes', g.asked.length);
  g.files['night.json'] = JSON.stringify([nightOf(1, { cors: 'fail' }), nightOf(25)]);
  // GitHub slow: the Doctor never waits for it once something was read
  const waiting = [];
  const release = () => waiting.splice(0).forEach((go) => go());
  const slowGet = g.get;
  g.get = (u) => new Promise((ok) => waiting.push(() => ok(slowGet(u))));
  const t0 = Date.now();
  const during = await S.examItem(r, NOW + 31 * 60_000);
  check(Date.now() - t0 < 200 && during.level === 'bad', 'after 30 minutes: the last files answer at once, the new read runs in the background', { ms: Date.now() - t0, during });
  release();
  await new Promise((ok) => setTimeout(ok, 50));
  g.get = slowGet;
  const later = await S.examItem(r, NOW + 32 * 60_000);
  check(g.asked.length === 4 && later.level === 'warn', 'then the new files are used (one point red one night → yellow)', { asked: g.asked.length, later });
  g.down = true;
  await S.examItem(r, NOW + 62 * 60_000);
  await new Promise((ok) => setTimeout(ok, 20));
  const down = await S.examItem(r, NOW + 62 * 60_000 + 1);
  check(down.level === 'warn' && down.params.passed === 26, 'GitHub does not answer: the last files read stay', down);
  const asked = g.asked.length;
  await S.examItem(r, NOW + 63 * 60_000);
  check(g.asked.length === asked, 'and it is not asked again at every report', g.asked.length - asked);
}

{
  const g = github({ 'night.json': JSON.stringify([{ at: new Date(NOW - 5 * H).toISOString(), ran: true, points: { cors: 'fail', 'made-up': 'fail', csrf: { state: 'fail' } } }, 'junk', { at: 'never' }]), 'real.json': '{"not":"a list"}' });
  const item = await S.examItem(new S.ExamReader('https://x.test/b', g.get), NOW);
  check(item.level === 'warn' && item.params.red === 2 && item.list.every((l) => !/made-up/.test(l.label)), 'a strange file is cleaned: only known points count', item);
}

{
  const g = github({ 'night.json': '[' + ' '.repeat(1_100_000) + ']', 'real.json': '[]' });
  const item = await S.examItem(new S.ExamReader('https://x.test/b', g.get), NOW);
  check(item.id === 'securityExamNone', 'a file bigger than 1 MB is not read', item);
}

{
  const g = github({ 'night.json': '[]' });
  const r = new S.ExamReader('off', g.get);
  check((await r.read(NOW)) === null && g.asked.length === 0, 'SECURITY_EXAM_URL=off: nothing asked');
}

{
  const doctor = readFileSync(join(ROOT, 'apps/server/src/doctor.ts'), 'utf8');
  check(/items\.push\(await examItem\(/.test(doctor), "the server's Doctor report carries the line");
  const D = require(join(ROOT, 'apps/server/dist/doctor.js'));
  check(D.DISMISSABLE.securityExam?.includes('solve') && D.DISMISSABLE.securityExamStale?.includes('ignore'), '« Résolu » and « Ignorer » allowed on it', D.DISMISSABLE.securityExam);
  const W = require(join(ROOT, 'apps/server/dist/watchers.js'));
  check(/Examen de sécurité/.test(W.TITLE.securityExam || ''), 'the alert e-mail and WhatsApp name it in French (not « securityExam »)', W.TITLE.securityExam);
  const red = shared.examDoctorItem(shared.examVerdict([nightOf(5, { cors: 'fail' }), nightOf(29, { cors: 'fail' })], [], NOW));
  check(red.level === 'bad' && W.TITLE[red.id], 'every red line of the exam has its alert name', red.id);
}

{
  for (const l of ['fr', 'en', 'ar']) {
    const c = JSON.parse(readFileSync(join(ROOT, `apps/web/src/locales/${l}/doctor.json`), 'utf8')).c;
    const ok = ['securityExam', 'securityExamStale', 'securityExamNone'].every((id) => c[id]?.title && c[id]?.why && c[id]?.fix && c[id]?.okTitle) && c.securityExamNone.info;
    check(ok && c.securityExam.okTitle.includes('{{passed}}') && c.securityExam.okTitle.includes('{{total}}'), `${l}: the sentences, with the score`);
  }
  const fr = JSON.parse(readFileSync(join(ROOT, 'apps/web/src/locales/fr/doctor.json'), 'utf8')).c.securityExam.okTitle;
  check(/pas une garantie/.test(fr), '« pas une garantie » in the score line', fr);
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
