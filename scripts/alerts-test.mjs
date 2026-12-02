// Staging test of the essential alerts' delivery (ledger P0-07, docs/alerts.md): the alert e-mail still leaves when the
// database is down. Run against a staging server only (scripts/staging-local.sh --keep), never the live one:
//   STOP_DB='<command that stops its PostgreSQL>' START_DB='<command that starts it again>' \
//   API=http://localhost:3100/api MAILS_DIR=$PWD/.staging/mails DATABASE_URL=<its database> node scripts/alerts-test.mjs
// Docker staging: STOP_DB='docker stop pilotix-staging-pg' START_DB='docker start pilotix-staging-pg'.
// 1. a control-room owner logs in; « Lancer les tests » once with the database up (the server learns who to tell)
// 2. the database is stopped; within the Doctor's next run (every 10 min) an e-mail « Base de données arrêtée » arrives
// 3. the database is started again
// With WA_FAKE_PORT=<port> (and the server started with WHATSAPP_GRAPH_URL=http://127.0.0.1:<port>, not in production),
// a fake Meta listens there: the test also sets a WhatsApp sender and a number, and checks the red alert reaches it
// with the « alerte_pilotix » template (P0-07b, D18).
import { execSync } from 'node:child_process';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { allMails, mailCount, staffLogin } from './mailbox.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(ROOT, 'apps/server/package.json'));
const API = process.env.API || 'http://localhost:3100/api';
const { STOP_DB, START_DB, DATABASE_URL } = process.env;
if (!STOP_DB || !START_DB || !DATABASE_URL) throw new Error('STOP_DB, START_DB and DATABASE_URL are needed (see the top of this file)');
if (/pilotix\.online/.test(API)) throw new Error('staging only');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const OWNER = { email: 'alerts-owner@pilotix.test', password: 'alerts-test-password-1' };

const { Pool } = require('pg');
const bcrypt = require('bcryptjs');
const pool = new Pool({ connectionString: DATABASE_URL });
await pool.query(`DELETE FROM platform.staff WHERE email = $1`, [OWNER.email]);
await pool.query(`INSERT INTO platform.staff (name, email, password_hash, role) VALUES ('Alerts Owner', $1, $2, 'owner')`, [OWNER.email, await bcrypt.hash(OWNER.password, 10)]);
await pool.end();

console.log('→ owner logs in, « Lancer les tests » with the database up');
const login = await staffLogin(API, OWNER.email, OWNER.password);
if (!login.data?.token) throw new Error(`login: ${JSON.stringify(login).slice(0, 300)}`);
const r = await fetch(`${API}/platform/doctor/watch`, { method: 'POST', headers: { Authorization: `Bearer ${login.data.token}`, 'Content-Type': 'application/json' }, body: '{}' });
if (!r.ok) throw new Error(`doctor/watch: ${r.status} ${(await r.text()).slice(0, 300)}`);

const WA_PORT = Number(process.env.WA_FAKE_PORT || 0);
const waGot = [];
if (WA_PORT) {
  createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d)).on('end', () => {
      waGot.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(body || '{}') });
      res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"messages":[{"id":"wamid.test"}]}');
    });
  }).listen(WA_PORT, '127.0.0.1');
  const auth = { Authorization: `Bearer ${login.data.token}`, 'Content-Type': 'application/json' };
  const post = async (path, body) => {
    const x = await fetch(`${API}${path}`, { method: 'POST', headers: auth, body: JSON.stringify(body) });
    if (!x.ok) throw new Error(`${path}: ${x.status} ${(await x.text()).slice(0, 200)}`);
    return x.json();
  };
  await post('/platform/otp/save', { phoneId: '1234567890', token: 'fake-meta-token', template: 'code_test', on: false });
  const set = await post('/platform/rpc/p.settings.get', {});
  await post('/platform/rpc/p.settings.save', { payment: { ...set.payment, alert: { ...set.payment.alert, numbers: ['0661223344'] } } });
  console.log('→ WhatsApp sender and number set (fake Meta on port ' + WA_PORT + '), Doctor run again with the database up');
  const again = await fetch(`${API}/platform/doctor/watch`, { method: 'POST', headers: auth, body: '{}' });
  if (!again.ok) throw new Error(`doctor/watch: ${again.status}`);
}

const n0 = mailCount();
const t0 = Date.now();
console.log('→ database stopped');
execSync(STOP_DB, { stdio: 'inherit' });
let mail;
try {
  for (let i = 0; i < 12 * 60 && !mail; i += 5) {
    await sleep(5000);
    mail = allMails()
      .slice(n0)
      .find((m) => String(m.to).includes(OWNER.email) && /Base de données arrêtée/.test(`${m.subject} ${m.text}`));
  }
} finally {
  console.log('→ database started again');
  execSync(START_DB, { stdio: 'inherit' });
}
if (!mail) {
  console.log('✗ no « Base de données arrêtée » e-mail within 12 minutes');
  process.exit(1);
}
console.log(`✓ « Base de données arrêtée » e-mailed to the owner ${Math.round((Date.now() - t0) / 1000)} s after the stop (subject: ${mail.subject})`);
if (WA_PORT) {
  const m = waGot.find((x) => x.body?.template?.name === 'alerte_pilotix' && /Base de données arrêtée/.test(JSON.stringify(x.body)));
  if (!m) {
    console.log(`✗ no WhatsApp « alerte_pilotix » with « Base de données arrêtée » (fake Meta got ${waGot.length})`);
    process.exit(1);
  }
  console.log(`✓ WhatsApp « alerte_pilotix » to ${m.body.to} (${m.url}, ${m.auth === 'Bearer fake-meta-token' ? 'sender key' : 'WRONG KEY'}): ${m.body.template.components[0].parameters.map((p) => p.text).join(' | ')}`);
  if (m.auth !== 'Bearer fake-meta-token' || m.body.to !== '213661223344') process.exit(1);
}
process.exit(0);
