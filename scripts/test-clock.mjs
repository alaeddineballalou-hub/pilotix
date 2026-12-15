// Run the core tests as if it were another hour (P3-02): every Date in the process, and the test database's now()
// (PGlite reads Date.now), start at TEST_CLOCK and run on from there. Local check only, nothing else uses it.
//   cd packages/core
//   TEST_CLOCK=2026-12-15T23:30:00Z NODE_OPTIONS="--import file:///<repo>/scripts/test-clock.mjs" node --test dist/test/*.test.js
// 23:30Z is 00:30 in Algiers; 22:59:50Z starts 10 s before midnight, so the tests cross it.
const at = Date.parse(process.env.TEST_CLOCK ?? '');
if (Number.isNaN(at)) throw new Error('TEST_CLOCK: an ISO time, e.g. 2026-12-15T23:30:00Z');
const Real = Date;
const off = at - Real.now();
class ShiftedDate extends Real {
  constructor(...a) {
    if (a.length === 0) super(Real.now() + off);
    else super(...a);
  }
  static now() {
    return Real.now() + off;
  }
}
globalThis.Date = ShiftedDate;
