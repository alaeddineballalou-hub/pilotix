// Loaded before the copies of scripts/two-copies-test.mjs (NODE_OPTIONS=--require), never by the live server: stands in for
// the delivery company's API. The server refuses an address of this computer (couriers/util.ts › publicFetch), on
// purpose, so the answer is put where the server asks for it (couriers › runCourier), in memory only.
// TWO_COPIES_COURIER = a folder: `says.json` = {"want": n, "words": {"<order id>": ["livre", "Livré"]}}; each reading adds
// a line to `calls` and waits until `want` readings are there (5 s at most): the copies then all work from the same old
// statuses, « at the same moment » for real.
const { appendFileSync, existsSync, readFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const Module = require('node:module');

const dir = process.env.TWO_COPIES_COURIER;
const target = resolve(__dirname, '../packages/core/dist/couriers/index.js');
const load = Module._extensions['.js'];
const lines = () => readFileSync(join(dir, 'calls'), 'utf8').split('\n').filter(Boolean).length;

async function runCourier(action, args) {
  if (action !== 'track') throw new Error(`two-copies-courier: « ${action} » is not played`);
  if (!existsSync(join(dir, 'says.json'))) return [];
  const { want, words } = JSON.parse(readFileSync(join(dir, 'says.json'), 'utf8'));
  const mine = (args.items ?? []).filter((x) => words[x.id]);
  if (!mine.length) return [];
  appendFileSync(join(dir, 'calls'), `${process.pid} ${mine.map((x) => x.id).join(',')}\n`);
  for (const end = Date.now() + 5000; lines() < want && Date.now() < end; ) await new Promise((r) => setTimeout(r, 20));
  return mine.map((x) => ({ id: x.id, key: words[x.id][0], status: words[x.id][1], at: null }));
}

Module._extensions['.js'] = function (m, filename) {
  load(m, filename);
  if (resolve(filename) === target) Object.defineProperty(m.exports, 'runCourier', { value: runCourier, configurable: true, enumerable: true, writable: true });
};
