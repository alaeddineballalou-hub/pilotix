// R-08a: the customers' database connections (docs/load.md): a bigger pool, a waiting limit, « réessayez » at once,
// and both pools of every server copy under PostgreSQL's max_connections.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { busyPageHtml, connectionsOf, copiesThatFit, CUSTOMERS_BUSY, DB_POOLS, isPoolWaitTimeout, POOL_WAIT_TIMEOUT, poolsFor, secondCopy, TWO_COPIES } from '../dbpools';

const ROOT = join(__dirname, '..', '..', '..', '..');
const read = (f: string) => readFileSync(join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');

test('dbpools: the numbers measured by R-08 / R-08a', () => {
  assert.equal(DB_POOLS.team, 20);
  assert.equal(DB_POOLS.customers, 20);
  // off: at 1 000 at once a limit of 5 s or 20 s refused about half the orders, no limit 0 errors (docs/load.md, R-08a)
  assert.equal(DB_POOLS.customersWaitMs, 0);
  assert.ok(DB_POOLS.retryAfterSeconds >= 1 && DB_POOLS.retryAfterSeconds <= 30);
});

test('dbpools: both pools fit in PostgreSQL’s connections on 2 server copies (S-05), not on 3', () => {
  assert.equal(copiesThatFit(), 2);
  // 2 copies × (20 + 20) + the superuser's 3 + the others' 4 = 87 ≤ 100
  assert.ok(2 * (DB_POOLS.team + DB_POOLS.customers) + DB_POOLS.reserved + DB_POOLS.others <= DB_POOLS.maxConnections);
  // before R-08a (20 + 6): 3 copies
  assert.equal(copiesThatFit(20, 6), 3);
  assert.equal(copiesThatFit(0, 0), Infinity);
});

test('dbpools: 2 websites + the worker (S-05d) — too many with today’s pools, they fit with TWO_COPIES', () => {
  const today = { team: DB_POOLS.team, customers: DB_POOLS.customers };
  assert.equal(connectionsOf([today, today]), 87); // the live server: one website, one worker
  assert.equal(connectionsOf([today, today, today]), 127);
  assert.ok(connectionsOf([today, today, today]) > DB_POOLS.maxConnections);
  const { website, worker } = TWO_COPIES;
  assert.equal(connectionsOf([website, website, worker]), 91);
  assert.ok(connectionsOf([website, website, worker]) <= DB_POOLS.maxConnections);
  // the customers and the team never get fewer connections than the one website of today
  assert.ok(2 * website.customers >= DB_POOLS.customers && 2 * website.team >= DB_POOLS.team);
});

test('dbpools: SECOND_COPY (S-01) — unset or 0: today’s pools; 1: the sizes that fit; anything else stops the start', () => {
  const today = { team: DB_POOLS.team, customers: DB_POOLS.customers };
  for (const off of [undefined, '', ' ', '0']) assert.equal(secondCopy(off), false);
  assert.equal(secondCopy('1'), true);
  for (const bad of ['2', 'yes', 'true', '01']) assert.throws(() => secondCopy(bad), /SECOND_COPY/);
  for (const role of ['web', 'worker', 'all'] as const) assert.deepEqual(poolsFor(role, false), today);
  assert.deepEqual(poolsFor('web', true), TWO_COPIES.website);
  assert.deepEqual(poolsFor('all', true), TWO_COPIES.website);
  assert.deepEqual(poolsFor('worker', true), TWO_COPIES.worker);
});

test('dbpools: the live database keeps PostgreSQL’s default max_connections (the number copiesThatFit counts on)', () => {
  const compose = read('deploy/docker-compose.yml');
  const set = /max_connections\s*=\s*(\d+)/.exec(compose);
  assert.equal(set ? Number(set[1]) : 100, DB_POOLS.maxConnections);
});

test('dbpools: pg-pool’s waiting-limit error is recognised (word for word, checked against the installed pg-pool)', () => {
  assert.equal(isPoolWaitTimeout(new Error(POOL_WAIT_TIMEOUT)), true);
  assert.equal(isPoolWaitTimeout(new Error('connection terminated unexpectedly')), false);
  assert.equal(isPoolWaitTimeout({ message: POOL_WAIT_TIMEOUT }), false);
  assert.equal(isPoolWaitTimeout(undefined), false);
  // a pg upgrade that changes the text would turn the busy answer into « Erreur du serveur »: this fails first
  assert.ok(read('node_modules/pg-pool/index.js').includes(`new Error('${POOL_WAIT_TIMEOUT}')`));
});

test('dbpools: the busy page reloads by itself after Retry-After, in French and Arabic, without the shop’s data', () => {
  const h = busyPageHtml(5);
  assert.match(h, /<meta http-equiv="refresh" content="5">/);
  assert.match(h, /noindex/);
  assert.match(h, /réessayez|se recharge/);
  assert.match(h, /dir="rtl"/);
  assert.match(busyPageHtml(0), /content="1"/);
  assert.ok(!/<script/i.test(h));
  assert.match(CUSTOMERS_BUSY, /réessayez/);
});

test('dbpools: the server uses these numbers — the waiting limit on the customers’ pool only, the busy answer from the filter', () => {
  const config = read('apps/server/src/config.ts');
  assert.match(config, /pools = poolsFor\(processRole\(process\.env\.PROCESS_ROLE\), secondCopy\(process\.env\.SECOND_COPY\)\)/);
  assert.match(config, /DB_POOL_MAX \|\| pools\.team/);
  assert.match(config, /DB_PUBLIC_POOL_MAX \?\? pools\.customers/);
  assert.match(config, /DB_PUBLIC_WAIT_MS \?\? DB_POOLS\.customersWaitMs/);
  const svc = read('apps/server/src/core.service.ts');
  assert.match(svc, /readonly pool = openPool\(\);/); // the team's pool: no waiting limit
  assert.match(svc, /openPool\(config\.dbPublicPoolMax, config\.dbPublicWaitMs\)/);
  assert.match(svc, /connectionTimeoutMillis: waitMs/);
  // every connection taken by the tenancy goes through take(): none left on a bare pool.connect()
  assert.equal((svc.match(/await pool\.connect\(\)/g) ?? []).length, 0);
  assert.match(svc, /isPoolWaitTimeout\(e\) \? new ServiceUnavailableException\(\{ message: core\.CUSTOMERS_BUSY, retryAfter: core\.DB_POOLS\.retryAfterSeconds \}\)/);
  const api = read('apps/server/src/api.ts');
  assert.match(api, /message === core\.CUSTOMERS_BUSY && isBrowserPage\(/);
  assert.match(api, /core\.busyPageHtml\(/);
});
