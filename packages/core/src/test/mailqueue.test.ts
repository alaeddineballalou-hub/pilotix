// R-02: every e-mail goes through the queue (apps/server/src/mailqueue.ts, tried for real by scripts/mailqueue-test.mjs).
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const SRC = join(__dirname, '..', '..', '..', '..', 'apps', 'server', 'src');
const read = (f: string) => readFileSync(join(SRC, f), 'utf8').replace(/\r\n/g, '\n');

test('e-mails: nothing sends one around the queue, but the control room’s login code', () => {
  const direct = readdirSync(SRC)
    .filter((f) => f.endsWith('.ts'))
    .flatMap((f) => [...read(f).matchAll(/\bsendMail\((.*)/g)].map((m) => `${f}: ${m[1].slice(0, 13)}`))
    .sort();
  assert.deepEqual(direct, ['mail.ts: m: Mail, o: {', 'mailqueue.ts: m).catch((e) ', 'mailqueue.ts: m, {', 'platform.ts: staffCodeMail']);
});

test('e-mails: the queue runs in the website and in the worker, sealed, and the login code is waited for', () => {
  assert.match(read('jobs.ts'), /@Module\(\{ imports: \[HookModule, MailQueueModule\], providers: \[JobsService\] \}\)/);
  const q = read('mailqueue.ts');
  // no PROCESS_ROLE here: a stopped worker holds no e-mail (its own alert among them)
  assert.match(q, /onModuleInit\(\) \{\s+startMails\(config\.redisUrl\);/);
  assert.match(q, /mail: core\.sealString\(JSON\.stringify\(m\)\)/);
  assert.match(read('platform.ts'), /await sendMail\(staffCodeMail\(/);
});
