// The app's small clocks (lib/calm.ts). 18 Dec 2026: Publicité reloaded its heavy reports at every live update of the
// shop, and « La route vers pilotix.online est coupée » stayed on the screen after the road was back.
import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { atMost, whenReady } from '../src/lib/calm.ts';

const clock = () => mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000 });
/** lets the promises of the tick finish */
const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

test('asked many times a minute, it runs at once then once a minute, and the last ask is never lost', () => {
  clock();
  let n = 0;
  const heavy = atMost(() => n++, 250, 60_000);
  for (let s = 0; s < 120; s++) {
    heavy.ask();
    mock.timers.tick(1000);
  }
  assert.equal(n, 2);
  mock.timers.tick(60_000);
  assert.equal(n, 3);
  mock.timers.tick(600_000);
  assert.equal(n, 3);
  mock.timers.reset();
});

test('stopped (the person logs out): what was asked does not run', () => {
  clock();
  let n = 0;
  const heavy = atMost(() => n++, 250, 60_000);
  heavy.ask();
  heavy.stop();
  mock.timers.tick(600_000);
  assert.equal(n, 0);
  mock.timers.reset();
});

test('the road answers again: the banner goes by itself, once', async () => {
  clock();
  let up = false;
  let offer = 'ask';
  let done = 0;
  whenReady({ every: 10_000, still: () => !!offer, ready: async () => up, done: () => ((offer = null), done++) });
  mock.timers.tick(10_000);
  await settle();
  assert.equal(offer, 'ask');
  up = true;
  mock.timers.tick(10_000);
  await settle();
  assert.deepEqual([offer, done], [null, 1]);
  mock.timers.tick(60_000);
  await settle();
  assert.equal(done, 1);
  mock.timers.reset();
});

test('« Rester ici » pressed, or the page is leaving: nothing is touched', async () => {
  clock();
  let offer = 'ask';
  let asked = 0;
  let done = 0;
  whenReady({ every: 10_000, still: () => !!offer, ready: async () => (asked++, true), done: () => done++ });
  offer = null;
  mock.timers.tick(30_000);
  await settle();
  assert.deepEqual([asked, done], [0, 0]);
  mock.timers.reset();
});
