// Loaded before a test process by critical-journeys-test.mjs (NODE_OPTIONS=--require): spoils one line of one built file
// as it is read, in memory only. JOURNEY_BREAK = {"file", "find", "put"}. The line must be there exactly once.
const { readFileSync, realpathSync } = require('node:fs');
const Module = require('node:module');

const b = JSON.parse(process.env.JOURNEY_BREAK);
const target = realpathSync(b.file);
const load = Module._extensions['.js'];
Module._extensions['.js'] = function (m, filename) {
  if (realpathSync(filename) !== target) return load(m, filename);
  const parts = readFileSync(filename, 'utf8').split(b.find);
  if (parts.length !== 2) throw new Error(`BREAKAGE NOT PLANTED: « ${b.find} » is ${parts.length - 1} times in ${b.file}`);
  m._compile(parts.join(b.put), filename);
};
