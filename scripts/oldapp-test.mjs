// Check of the minimum build of the phone app (ledger R-07d; built server in apps/server/dist). No network, no database.
//   node scripts/oldapp-test.mjs
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(ROOT, 'apps/server/package.json'));
require('reflect-metadata');
const { CARD_FRESH_MS, OLD_APP, OldAppGate, refuseOldApp } = require(join(ROOT, 'apps/server/dist/oldapp.js'));
let failed = 0;
function check(cond, label, extra) {
  console.log(`${cond ? '✓' : '✗'} ${label}${!cond && extra !== undefined ? ` — ${JSON.stringify(extra).slice(0, 400)}` : ''}`);
  if (!cond) failed++;
}
const app = (build, fixedKey = true) => ({ build, sha: 'abc', date: '', size: 1, fixedKey, url: 'x' });
/** A gate that already knows the newest app. */
const knowing = async (v) => {
  const g = new OldAppGate(async () => v);
  await g.look();
  return g;
};
/** The answer to one call: 0 = goes through, else the status. */
const ask = async (g, header, min, action = 'orders.list') => {
  try {
    await refuseOldApp(header === undefined ? {} : { 'x-pilotix-app': header }, action, async () => min, g);
    return 0;
  } catch (e) {
    return e.getResponse?.().message === OLD_APP ? e.getStatus() : `other: ${e}`;
  }
};

console.log('→ who is refused');
{
  const g = await knowing(app(90));
  check((await ask(g, '86', 90)) === 426, 'older than the required build: 426, with the sentence that says to update');
  check((await ask(g, '0', 90)) === 426, 'an app made before the updater (0): 426 too, its page shows how to install the new one');
  check((await ask(g, '90', 90)) === 0 && (await ask(g, '95', 90)) === 0, 'the required build, or a newer one: goes through');
  check((await ask(g, '86', 80)) === 0, 'older than the newest but not than the required one: goes through (only offered)');
  check((await ask(g, '86', 0)) === 0 && (await ask(g, '0', 0)) === 0, 'nothing required: nobody is refused');
}

console.log('→ who is never refused');
{
  const g = await knowing(app(90));
  check((await ask(g, undefined, 90)) === 0, 'no header: a browser');
  for (const h of ['', 'abc', '-1', '86, 57', '1234567', ['86']]) check((await ask(g, h, 90)) === 0, `a header that is not a build: ${JSON.stringify(h)}`);
  check((await ask(g, '86', 90, 'me.get')) === 0, 'me.get: the login of a page opened again');
  check((await ask(g, '86', 90, 'me.password')) === 426, 'only me.get, not the other me. actions');
  let asked = 0;
  await refuseOldApp({}, 'orders.list', async () => (asked++, 90), g);
  check(asked === 0, 'a browser’s call does not even read the setting');
  check((await ask(await knowing(app(85)), '80', 90)) === 0, 'required but not made yet (the newest is older): nobody locked out');
  check((await ask(await knowing(app(90, false)), '86', 90)) === 0, 'the newest app has no fixed key: it could not replace theirs');
  check((await ask(await knowing(null), '86', 90)) === 0, 'the download page does not answer');
}

console.log('→ no wait, no doubt');
{
  let reads = 0;
  let answer;
  const g = new OldAppGate(() => (reads++, new Promise((r) => (answer = r))));
  const all = await Promise.all(Array.from({ length: 20 }, () => ask(g, '86', 90)));
  check(all.every((x) => x === 0) && reads === 1, 'GitHub still silent: 20 calls go through at once, one reading', { all, reads });
  answer(app(90));
  await g.look();
  check((await ask(g, '86', 90)) === 426, 'once it has answered: 426');
  check(g.refuses(86, 90, Date.now() + CARD_FRESH_MS + 1000) === false, 'known too long ago: goes through');
  const later = [app(90), null];
  const h = new OldAppGate(async () => later.shift() ?? null);
  await h.look();
  const first = await ask(h, '86', 90); // this call starts the next reading, which finds nothing
  await new Promise((r) => setTimeout(r, 20));
  check(first === 426 && (await ask(h, '86', 90)) === 0, 'the download page stops answering: the next call goes through');
  const bad = new OldAppGate(async () => {
    throw new Error('offline');
  });
  await bad.look();
  check((await ask(bad, '86', 90)) === 0, 'a reading that fails: goes through, nothing thrown');
}

console.log(failed ? `\n${failed} FAILED` : '\nAll OK');
process.exit(failed ? 1 : 0);
