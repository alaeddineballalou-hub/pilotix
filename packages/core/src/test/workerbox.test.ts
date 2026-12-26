// S-11e2: the live server's two boxes (deploy/docker-compose.yml › server, worker) and the scripts that start, update and
// roll them back. The same with real containers: scripts/workerbox-test.sh (.github/workflows/workerbox.yml).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { copiesThatFit } from '../dbpools';

const ROOT = join(__dirname, '..', '..', '..', '..');
const read = (f: string) => readFileSync(join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');
const yml = read('deploy/docker-compose.yml');
const block = (name: string) => new RegExp(`^  ${name}:\\n((?:(?:    .*)?\\n)+)`, 'm').exec(yml)?.[1] ?? '';

test('workerbox: the server runs the website only, the worker the jobs only, with one switch for both', () => {
  assert.match(block('server'), /^      PROCESS_ROLE: \$\{SERVER_ROLE:-web\}$/m);
  const w = block('worker');
  assert.match(w, /^      PROCESS_ROLE: worker$/m);
  // SERVER_ROLE=all (back to one box): the worker reads it too, and rests
  assert.match(w, /^      SERVER_ROLE: \$\{SERVER_ROLE:-web\}$/m);
  const main = read('apps/server/src/main.ts');
  const start = main.slice(main.indexOf('async function bootstrapWorker'), main.indexOf('async function bootstrap()'));
  assert.ok(start.indexOf("config.serverRole === 'all'") > 0 && start.indexOf("config.serverRole === 'all'") < start.indexOf('createApplicationContext'), 'at rest before any job');
});

test('workerbox: the same image and settings as the server, no door, never the database steps', () => {
  assert.match(block('server'), /^    build: &server-build$/m);
  assert.match(block('server'), /^    environment: &server-env$/m);
  const w = block('worker');
  assert.match(w, /^    build: \*server-build$/m);
  assert.match(w, /^      <<: \*server-env$/m);
  assert.doesNotMatch(w, /ports:/);
  const volumes = (s: string) => /^    volumes: (\[.*\])$/m.exec(s)?.[1];
  assert.ok(volumes(w));
  assert.equal(volumes(w), volumes(block('server')));
  // the steps (migrate.js) are the server's: the worker starts main.js alone, once the site answers
  assert.match(w, /^    command: \["node", "apps\/server\/dist\/main\.js"\]$/m);
  assert.match(w, /^      WORKER_WAITS_FOR: http:\/\/server:3000\/api\/health$/m);
  const main = read('apps/server/src/main.ts');
  const start = main.slice(main.indexOf('async function bootstrapWorker'));
  assert.ok(start.indexOf('await waitForSite(config.workerWaitsFor') > 0 && start.indexOf('await waitForSite(config.workerWaitsFor') < start.indexOf('createApplicationContext'));
});

test('workerbox: both boxes’ database connections fit in PostgreSQL’s', () => {
  const boxes = ['server', 'worker'].filter((s) => block(s)).length;
  assert.equal(boxes, 2);
  assert.ok(boxes <= copiesThatFit());
});

test('workerbox: an update stops the jobs before the switch; a restart takes both; an older version takes the box away', () => {
  const install = read('deploy/install.sh');
  const stop = install.indexOf('$C stop worker');
  assert.ok(install.lastIndexOf('$C build', stop) > 0 && install.indexOf('if ! $C up -d; then\n    $C start worker', stop) > stop, 'built, the jobs stopped, then the switch');
  // a long migration under way: the running server is kept, and the new worker is not started beside it
  assert.match(install, /\$C up -d --no-recreate postgres redis server web\n/);
  assert.match(install, /echo "Worker: OK /);
  assert.match(install, /echo "Worker: NOT STARTED/);
  const update = read('deploy/update.sh');
  assert.match(update, /up -d --no-build server worker\n/);
  assert.match(read('deploy/set-email.sh'), /up -d server worker >/);
  const code = update.indexOf('git reset -q --hard "$WANT"');
  const gone = update.indexOf("if ! grep -q '^  worker:' deploy/docker-compose.yml");
  assert.ok(code > 0 && gone > code && update.indexOf('exec bash deploy/install.sh') > gone, 'after the version is taken, before its install.sh');
  // going back: built, then the jobs stopped, then that version's server, and only then the box taken away
  const back = update.slice(gone, update.indexOf('exec bash deploy/install.sh'));
  const order = ['$C build', 'docker stop -t 30 $OLD', '$C up -d server', 'docker rm -f $OLD'].map((x) => back.indexOf(x));
  assert.ok(order.every((x, i) => x > 0 && (!i || x > order[i - 1])), String(order));
  // stopped half-way: the folder goes back to the version that runs
  assert.ok(update.indexOf('PREV=$(git rev-parse HEAD)') < code && back.indexOf('git reset -q --hard "$PREV"') < back.indexOf('$C build'));
  // a box that keeps crashing after « Worker ready » is not OK
  assert.match(install, /and \.State\.Running \(not \.State\.Restarting\)/);
  // the worker's own check comes after the site's, which it never skips
  const deploy = read('.github/workflows/deploy.yml');
  assert.ok(deploy.indexOf("grep -q '^Worker: NOT STARTED'") > deploy.indexOf('The server took the version that was checked'));
});

// S-01: the second copy of the website. At work, with the real boxes and Caddy: scripts/balance-test.sh
test('second copy: off by default, the server’s image and settings, no jobs, no database step, one switch for all', () => {
  const s = block('server2');
  assert.match(s, /^    build: \*server-build$/m);
  assert.match(s, /^      <<: \*server-env$/m);
  assert.match(s, /^      PROCESS_ROLE: web$/m);
  assert.match(s, /^      replicas: \$\{SECOND_COPY:-0\}$/m);
  assert.match(s, /^    command: \["node", "apps\/server\/dist\/main\.js"\]$/m);
  assert.match(s, /^      WAITS_FOR_SITE: http:\/\/server:3000\/api\/health$/m);
  assert.doesNotMatch(s, /ports:/);
  const volumes = (x: string) => /^    volumes: (\[.*\])$/m.exec(x)?.[1];
  assert.equal(volumes(s), volumes(block('server')));
  // the pools (server-env: the server, the second copy, the worker) and Caddy read the same switch
  for (const b of ['server', 'web']) assert.match(block(b), /^      SECOND_COPY: \$\{SECOND_COPY:-0\}$/m, b);
  const caddy = read('deploy/Caddyfile');
  assert.match(caddy, /^\timport server-\{\$SECOND_COPY:0\}$/m);
  // « polling » screens: always the same copy
  assert.match(caddy, /@live path \/live\*\n\treverse_proxy @live server:3000 server2:3000 \{\n\t\tlb_policy client_ip_hash\n/);
  // only the copy's own check takes it out (a visitor's broken upload must not), and a cut request is never sent again
  const copies = caddy.slice(caddy.indexOf('\n(wellness) {'), caddy.indexOf('\n# The platform\'s site'));
  assert.match(copies, /health_uri \/api\/health\?up=1\n/);
  assert.match(copies, /lb_retry_match \{\n\t\texpression `false`\n\t\}/);
  assert.doesNotMatch(copies, /fail_duration|max_fails|unhealthy_/);
  // a refused word never reaches Caddy, and the secrets / e-mail restarts take the second copy too
  assert.match(read('deploy/install.sh'), /case "\$SECOND" in "" \| 0 \| 1\) ;;/);
  assert.match(read('deploy/update.sh'), /up -d --no-build server2/);
  assert.match(read('deploy/set-email.sh'), /up -d server2 >/);
});
