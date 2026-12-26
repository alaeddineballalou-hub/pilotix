// CI-02: the end-to-end tests' mailbox (scripts/smtp-sink.cjs) shows an e-mail whole or not at all. Written in place, a
// test reading the mailbox at that very moment could meet an empty file (« Unexpected end of JSON input ») and stop.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { connect, createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const ROOT = join(__dirname, '..', '..', '..', '..');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const freePort = () =>
  new Promise<number>((done) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as AddressInfo;
      s.close(() => done(port));
    });
  });

/** Sends one e-mail; resolves once the mailbox took it. */
const send = (port: number, subject: string) =>
  new Promise<void>((done, no) => {
    const sock = connect(port, '127.0.0.1');
    const lines = ['EHLO t', 'MAIL FROM:<a@t.test>', 'RCPT TO:<b@t.test>', 'DATA', `To: b@t.test\r\nSubject: ${subject}\r\nContent-Type: text/plain\r\n\r\nBonjour\r\n.`];
    sock.setEncoding('utf8');
    sock.on('error', no);
    sock.on('close', () => no(new Error('the mailbox closed before taking the e-mail'))); // nothing once taken
    sock.on('data', (d: string) => {
      if (d.includes('250 queued')) {
        sock.end();
        done();
      } else sock.write(`${lines.shift()}\r\n`);
    });
  });

test('mailsink: a test never reads a half-written e-mail', { timeout: 30_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mailsink-'));
  const mails = join(dir, 'mails');
  // a slow disk: every write leaves its file empty for 150 ms before its content
  const slow = join(dir, 'slow.cjs');
  writeFileSync(slow, `const fs = require('fs'); const w = fs.writeFileSync;
fs.writeFileSync = (f, ...a) => { w(f, ''); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150); w(f, ...a); };`);
  const port = await freePort();
  const sink = spawn(process.execPath, ['--require', slow, join(ROOT, 'scripts/smtp-sink.cjs'), String(port), mails], { stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    await new Promise<void>((up, no) => {
      sink.stdout.once('data', () => up());
      sink.once('exit', (c) => no(new Error(`the mailbox stopped (${c})`)));
    });
    let sent = false;
    let reads = 0;
    const all = (async () => {
      for (const s of ['un', 'deux', 'trois']) await send(port, s);
    })().finally(() => (sent = true));
    // the same reading as scripts/mailbox.mjs › allMails
    const box = () =>
      readdirSync(mails)
        .filter((f) => f.endsWith('.json'))
        .sort()
        .map((f) => JSON.parse(readFileSync(join(mails, f), 'utf8')) as { subject: string });
    while (!sent) {
      box();
      reads++;
      await sleep(5);
    }
    await all;
    assert.ok(reads > 5, `read while the e-mails were being written (${reads} times)`);
    assert.deepEqual(box().map((m) => m.subject), ['un', 'deux', 'trois']);
  } finally {
    sink.kill();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
