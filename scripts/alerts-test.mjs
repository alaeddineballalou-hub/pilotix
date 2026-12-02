// Staging test of the essential alerts' delivery (ledger P0-07, docs/alerts.md): the alert e-mail still leaves when the
// database is down. Run against a staging server only (scripts/staging-local.sh --keep), never the live one:
//   STOP_DB='<command that stops its PostgreSQL>' START_DB='<command that starts it again>' \
//   API=http://localhost:3100/api MAILS_DIR=$PWD/.staging/mails DATABASE_URL=<its database> node scripts/alerts-test.mjs
// Docker staging: STOP_DB='docker stop pilotix-staging-pg' START_DB='docker start pilotix-staging-pg'.
// 1. a control-room owner logs in; « Lancer les tests » once with the database up (the server learns who to tell)
// 2. the database is stopped; within the Doctor's next run (every 10 min) an e-mail « Base de données arrêtée » arrives
// 3. the database is started again
import { execSync } from 'node:child_process';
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
