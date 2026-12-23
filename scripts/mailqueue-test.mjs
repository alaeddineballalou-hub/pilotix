// R-02: every e-mail saved in Redis first, then sent with 5 tries over about an hour (apps/server/src/mailqueue.ts).
// Built server, a real Redis (its own database, 12), a made-up mail server in this script that can be down, refuse, or
// take an e-mail without saying so. No database. The pauses are shortened; the real ones are checked as numbers.
//   REDIS_URL=… node scripts/mailqueue-test.mjs
import { fork } from 'node:child_process';
import { createRequire } from 'node:module';
import { connect, createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ME = fileURLToPath(import.meta.url);
const ROOT = join(dirname(ME), '..');
const require = createRequire(join(ROOT, 'apps/server/package.json'));
if (!process.env.REDIS_URL) {
  console.error('REDIS_URL is needed');
  process.exit(1);
}
const at = new URL(process.env.REDIS_URL);
at.pathname = '/12';
const REDIS = at.toString();
Object.assign(process.env, { PUBLIC_URL: 'http://pilotix.test', SMTP_HOST: '127.0.0.1', SMTP_PORT: process.env.MQ_SMTP || '0', SMTP_USER: '', SMTP_PASS: '', MAIL_FROM: 'Pilotix <noreply@pilotix.test>', DATA_KEY: Buffer.alloc(32, 7).toString('base64') });
const dist = (f) => require(join(ROOT, `apps/server/dist/${f}.js`));
const { config } = dist('config');
const { startSecretBox } = dist('secretbox');
const { queueMail, startMails, stopMails, MAIL_QUEUE } = dist('mailqueue');
const { MAIL_PAUSES, readyAt } = dist('queuewait');
const doctor = dist('doctor');
startSecretBox(process.env.DATA_KEY);
const PAUSES = [300, 300, 300, 300];

// a second process that only works the queue, killed in the middle by the test
if (process.argv[2] === 'child') {
  startMails(process.env.MQ_REDIS || REDIS, { pauses: PAUSES });
  process.send('ready');
  await new Promise(() => {});
}

let failed = 0;
function check(cond, label, extra) {
  console.log(`${cond ? '✓' : '✗'} ${label}${!cond && extra !== undefined ? ` — ${JSON.stringify(extra)?.slice(0, 500)}` : ''}`);
  if (!cond) failed++;
  if (!cond && process.env.GITHUB_ACTIONS) console.log(`::error title=mailqueue-test::${label} — ${String(JSON.stringify(extra) ?? '').slice(0, 1500)}`);
}
const step = (s) => console.log(`→ ${s}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 15_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v || Date.now() > end) return v;
    await sleep(50);
  }
};

// ---------------------------------------------------------------- the made-up mail server
const box = []; // every text it received: { to, id, taken }
const tries = {}; // per address: how many times a sender got as far as RCPT
/** per address: what it does. rcpt / text(n): a refusal's line, 'mute' (takes the text, never answers), 'cut' */
const rules = {};
const socks = new Set();
const smtp = createServer((s) => {
  socks.add(s);
  s.on('close', () => socks.delete(s)).on('error', () => {});
  s.setEncoding('utf8');
  let buf = '';
  let text = false;
  let to = '';
  s.write('220 test\r\n');
  s.on('data', (d) => {
    buf += d;
    for (;;) {
      if (text) {
        const e = buf.indexOf('\r\n.\r\n');
        if (e < 0) return;
        const msg = buf.slice(0, e);
        buf = buf.slice(e + 5);
        text = false;
        const say = rules[to]?.text?.(tries[to]);
        const taken = !say || say === 'mute' || say === 'cut';
        box.push({ to, taken, id: (msg.match(/^Message-ID: (.*)$/im) || [])[1]?.trim() });
        if (say === 'cut') return s.destroy();
        if (say !== 'mute') s.write(`${say || '250 taken'}\r\n`);
        continue;
      }
      const i = buf.indexOf('\r\n');
      if (i < 0) return;
      const line = buf.slice(0, i);
      buf = buf.slice(i + 2);
      if (/^RCPT/i.test(line)) {
        to = line.match(/<(.*)>/)[1];
        tries[to] = (tries[to] ?? 0) + 1;
        const say = rules[to]?.rcpt?.(tries[to]);
        if (say !== 'mute') s.write(`${say || '250 ok'}\r\n`);
      } else if (/^DATA/i.test(line)) ((text = true), s.write('354 go\r\n'));
      else if (/^QUIT/i.test(line)) s.end('221 bye\r\n');
      else s.write('250 ok\r\n');
    }
  });
});
const listen = (port) => new Promise((ok, ko) => smtp.once('error', ko).listen(port, '127.0.0.1', () => ok(smtp.address().port)));
const down = () => new Promise((r) => (smtp.close(r), socks.forEach((s) => s.destroy())));
const PORT = (config.smtp.port = await listen(0));

const IORedis = require('ioredis');
const { Queue } = require('bullmq');
const redis = new IORedis(REDIS, { maxRetriesPerRequest: 1 });
await redis.flushdb();
const q = new Queue(MAIL_QUEUE, { connection: redis });
const left = async () => Object.values(await q.getJobCounts('waiting', 'delayed', 'active', 'failed', 'completed')).reduce((a, b) => a + b, 0);
const mail = (to) => ({ to, subject: 'Un sujet', text: `Votre lien : http://pilotix.test/reset/SECRET-${to}` });
const got = (to) => box.filter((x) => x.to === to);
const lines = (kind) => doctor.doctorState.failedList().filter((f) => f.name === `mail-${kind}`);

step('the real pauses');
const sums = MAIL_PAUSES.reduce((a, p) => [...a, a.at(-1) + p / 60_000], [0]);
check(sums.length === 5 && sums.at(-1) >= 55 && sums.at(-1) <= 65, '5 tries over about an hour', sums);
check(sums.some((m) => m > 10 && m < 30), 'a mail server down for 10 minutes: a try after it, while a reset link (30 min) still opens', sums);
const j = { timestamp: 0, processedOn: 1000, attemptsMade: 4, opts: { backoff: { type: 'mail' } } };
check(readyAt(j) === 1000 + MAIL_PAUSES[3], 'the pause before a try is not counted as a backlog', readyAt(j));

step('saved only: sealed, nobody waits');
startMails(REDIS, { pauses: PAUSES, works: false });
await queueMail('reset', mail('sealed@x.test'));
{
  const all = [];
  for (const k of await redis.keys('*')) if ((await redis.type(k)) === 'hash') all.push(JSON.stringify(await redis.hgetall(k)));
  check(all.some((x) => x.includes('enc:v1:')) && !all.join().includes('SECRET') && !all.join().includes('sealed@x.test'), 'neither the link nor the address can be read in Redis', all);
  const { hooks } = await doctor.readQueues();
  check(hooks.length === 1 && hooks[0].name === 'mails' && hooks[0].waiting === 1, 'the Doctor reads the queue', hooks);
}
await stopMails();
check((await doctor.readQueues()).hooks.length === 0, 'stopped: not read any more');

startMails(REDIS, { pauses: PAUSES });
await until(() => got('sealed@x.test').length);
check(got('sealed@x.test').length === 1, 'then sent by the next process');

step('the mail server is down, then back');
await down();
{
  const t0 = Date.now();
  await queueMail('invite', mail('down@x.test'));
  check(Date.now() - t0 < 1000, 'the caller does not wait for it', Date.now() - t0);
  await sleep(700);
  await listen(PORT);
  await until(async () => got('down@x.test').length && !(await left()));
  await sleep(500);
  check(got('down@x.test').length === 1 && !lines('invite').length, 'the e-mail arrives once, no line in the Doctor', { box: got('down@x.test'), doc: lines('invite') });
}

step('refusals');
rules['later@x.test'] = { text: (n) => (n < 3 ? '451 try later' : null) };
rules['nobody@x.test'] = { rcpt: () => '550 no such user nobody@x.test' };
rules['never@x.test'] = { rcpt: () => '421 closed' };
await Promise.all([queueMail('verify', mail('later@x.test')), queueMail('signup', mail('nobody@x.test')), queueMail('password', mail('never@x.test')), queueMail('added', mail('not an address'))]);
await until(async () => lines('password').length && got('later@x.test').length === 3 && !(await left()));
{
  const l = got('later@x.test');
  check(l.length === 3 && l.filter((x) => x.taken).length === 1 && new Set(l.map((x) => x.id)).size === 1, 'text refused twice for now: tried again, taken once, the same Message-ID', l);
  check(tries['nobody@x.test'] === 1 && lines('signup')[0]?.tries === 1, 'an address that does not exist: one try', { t: tries['nobody@x.test'], l: lines('signup') });
  check(tries['never@x.test'] === 5 && lines('password')[0]?.tries === 5 && lines('password')[0]?.count === 1, 'never taken: 5 tries, then one line in the Doctor', { t: tries['never@x.test'], l: lines('password') });
  check(lines('added')[0]?.tries === 1, 'not an address: one try', lines('added'));
  check(!/(nobody|never)@x\.test/.test(JSON.stringify(doctor.doctorState.failedList())), 'the addresses are masked in the Doctor’s lines', doctor.doctorState.failedList());
  check((await left()) === 0, 'nothing of them stays in Redis');
}

step('taken, but the answer never came: never twice');
rules['cut@x.test'] = { text: () => 'cut' };
await queueMail('receipt', mail('cut@x.test'));
await until(() => lines('receipt').length);
await sleep(800);
check(got('cut@x.test').length === 1 && /Peut-être/.test(lines('receipt')[0]?.why), 'not sent again; the Doctor says it may have arrived', { b: got('cut@x.test'), l: lines('receipt') });

step('a link that no longer opens is not sent');
rules['late@x.test'] = { rcpt: () => '421 closed' };
await queueMail('reset', mail('late@x.test'), { until: Date.now() + 500 });
await queueMail('reset', mail('old@x.test'), { until: Date.now() - 1 });
await until(() => lines('reset').length === 2);
check(tries['late@x.test'] <= 2 && !tries['old@x.test'] && lines('reset').length === 2, 'given up as soon as no try can be in time', { t: tries['late@x.test'], l: lines('reset') });

step('two processes on the same queue, each killed in the middle of an e-mail');
await stopMails();
rules['mute@x.test'] = { text: (n) => (n === 1 ? 'mute' : null) }; // took the text, the process dies before the answer
rules['early@x.test'] = { rcpt: (n) => (n === 1 ? 'mute' : null) }; // the process dies before the text
const kid = fork(ME, ['child'], { env: { ...process.env, MQ_SMTP: String(PORT) } });
await new Promise((r) => kid.once('message', r));
startMails(REDIS, { pauses: PAUSES, works: false });
await Promise.all([queueMail('reward', mail('mute@x.test')), queueMail('answer', mail('early@x.test'))]);
await until(() => got('mute@x.test').length && tries['early@x.test']);
kid.kill('SIGKILL');
await stopMails();
startMails(REDIS, { pauses: PAUSES });
const kid2 = fork(ME, ['child'], { env: { ...process.env, MQ_SMTP: String(PORT) } });
await new Promise((r) => kid2.once('message', r));
const many = Array.from({ length: 40 }, (_, i) => `n${i}@x.test`);
await Promise.all(many.map((to) => queueMail('reminder', mail(to))));
await until(() => many.every((to) => got(to).length));
check(many.every((to) => got(to).length === 1), '40 e-mails, two processes: each once', many.filter((to) => got(to).length !== 1));
await until(async () => got('early@x.test').length && !(await left()), 60_000);
await sleep(500);
check(got('early@x.test').length === 1, 'killed before the text: sent by another process, once', got('early@x.test'));
check(got('mute@x.test').length === 1, 'killed after the text: not sent again', got('mute@x.test'));
kid2.kill('SIGKILL');
await stopMails();

step('Redis away, or none: sent at once, one try');
await queueMail('coach', mail('none@x.test'));
check(got('none@x.test').length === 1, 'no Redis: sent');
rules['none2@x.test'] = { rcpt: () => '421 closed' };
await queueMail('coach', mail('none2@x.test'));
check(tries['none2@x.test'] === 1 && lines('coach')[0]?.tries === 1, 'no Redis, refused: a line in the Doctor', lines('coach'));
startMails('redis://127.0.0.1:1', {});
await queueMail('alert', mail('away@x.test'));
check(got('away@x.test').length === 1, 'Redis away: sent (the red alerts say so)');
await stopMails();
{
  // a Redis behind a door: shut at the start, then open; then silent in the middle of a saving, then answering again
  const pairs = new Set();
  let silent = false;
  const held = [];
  const door = createServer((a) => {
    const b = connect(Number(at.port || 6379), at.hostname);
    const pair = [a, b];
    pairs.add(pair);
    const pipe = (from, to) => from.on('data', (d) => (silent ? held.push(() => to.write(d)) : to.write(d))).on('error', () => {}).on('close', () => (pairs.delete(pair), to.destroy()));
    pipe(a, b);
    pipe(b, a);
  });
  const free = await new Promise((r) => door.listen(0, '127.0.0.1', () => { const p = door.address().port; door.close(() => r(p)); }));
  startMails(`redis://127.0.0.1:${free}/12`, { pauses: PAUSES });
  await Promise.all([1, 2, 3, 4, 5].map((i) => queueMail('alert', mail(`cold${i}@x.test`))));
  const cold = () => [1, 2, 3, 4, 5].map((i) => got(`cold${i}@x.test`).length).join();
  check(cold() === '1,1,1,1,1', 'Redis away at the start: sent without it', cold());
  await new Promise((r) => door.listen(free, '127.0.0.1', r));
  await until(async () => (await queueMail('alert', mail('back@x.test')), got('back@x.test').length));
  await sleep(1500);
  check(cold() === '1,1,1,1,1' && !(await left()), 'Redis back: they do not leave a second time', cold());
  silent = true;
  const slow = [1, 2, 3, 4, 5].map((i) => `slow${i}@x.test`);
  await Promise.all(slow.map((to) => queueMail('alert', mail(to))));
  const n = () => slow.map((to) => got(to).length).join();
  check(n() === '1,1,1,1,1', 'Redis silent in the middle of the saving: sent without it', n());
  silent = false;
  held.splice(0).forEach((f) => f());
  await until(async () => !(await left()), 5000);
  await sleep(1500);
  check(n() === '1,1,1,1,1' && !(await left()), 'Redis answers again, with its copies: dropped', { n: n(), left: await left() });
  await stopMails();
  door.close();
  pairs.forEach((p) => p.forEach((s) => s.destroy()));
}

step('two processes, the saving cut: the other one never sends it too (S-11f)');
{
  // each process has its own door to Redis: open, deaf (what Redis answers is held), or shut
  const makeDoor = async () => {
    const pairs = new Set();
    const d = { deaf: false, held: [] };
    const server = createServer((a) => {
      const b = connect(Number(at.port || 6379), at.hostname);
      const pair = [a, b];
      pairs.add(pair);
      const pipe = (from, to, back) => from.on('data', (x) => (back && d.deaf ? d.held.push(() => to.write(x)) : to.write(x))).on('error', () => {}).on('close', () => (pairs.delete(pair), to.destroy()));
      pipe(a, b, false);
      pipe(b, a, true);
    });
    d.open = (port = 0) => new Promise((ok) => server.listen(port, '127.0.0.1', () => ok((d.port = server.address().port))));
    d.shut = () => (server.close(), pairs.forEach((p) => p.forEach((s) => s.destroy())));
    d.hear = () => ((d.deaf = false), d.held.splice(0).forEach((f) => f()));
    await d.open();
    d.url = `redis://127.0.0.1:${d.port}/12`;
    return d;
  };
  const [mine, other] = [await makeDoor(), await makeDoor()];
  const kid3 = fork(ME, ['child'], { env: { ...process.env, MQ_SMTP: String(PORT), MQ_REDIS: other.url } });
  await new Promise((ok) => kid3.once('message', ok));
  startMails(mine.url, { pauses: PAUSES, works: false });
  await queueMail('alert', mail('warm@x.test'));
  await until(() => got('warm@x.test').length);
  await sleep(5000); // past the first wait of a process just connected
  // saved, but its answer never came: the other process sent it meanwhile
  mine.deaf = true;
  const saving = queueMail('alert', mail('taken@x.test'));
  await until(() => got('taken@x.test').length);
  await sleep(4000);
  const heard = sleep(1500).then(mine.hear);
  await saving;
  await heard;
  await sleep(500);
  check(got('taken@x.test').length === 1, 'the other process already sent it: not sent again', got('taken@x.test').length);
  // saved, then Redis cut for both before anyone took it: sent without it; the other process is back first
  mine.deaf = other.deaf = true;
  const cut = queueMail('alert', mail('cutboth@x.test'));
  await sleep(300);
  mine.shut();
  other.shut();
  mine.held = [];
  other.held = [];
  mine.deaf = other.deaf = false;
  await cut;
  check(got('cutboth@x.test').length === 1, 'Redis cut in the middle: sent without it', { sent: got('cutboth@x.test').length, left: await left().catch((e) => e.message) });
  const kept = await left();
  await other.open(other.port);
  await sleep(3000);
  await mine.open(mine.port);
  await until(async () => !(await left()), 40_000);
  await sleep(500);
  check(kept === 1 && got('cutboth@x.test').length === 1 && !(await left()), 'Redis back, the other process first: its copy is dropped', { kept, sent: got('cutboth@x.test').length, left: await left() });
  kid3.kill('SIGKILL');
  await stopMails();
  mine.shut();
  other.shut();
}

step('the website’s own given-up e-mails show in the Doctor of both processes');
{
  const own = new doctor.DoctorState('v');
  own.mailFailed('invite', 'smtp away', 5);
  own.job('courier-sync', false, 'old');
  const v = doctor.combinedDoctor(own, null, 'web');
  check(v.failedList().map((f) => f.name).join() === 'mail-invite', 'kept with PROCESS_ROLE=web', v.failedList());
}

await redis.flushdb();
await q.close();
redis.disconnect();
await down();
console.log(failed ? `\n${failed} check(s) FAILED` : '\nALL GOOD');
process.exit(failed ? 1 : 0);
