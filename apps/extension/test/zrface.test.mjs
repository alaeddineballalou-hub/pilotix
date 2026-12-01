// Pilotix extension: the face of the bubble on ZR's « Swaps » (zrface.js), without Chrome. Run: node apps/extension/test/zrface.test.mjs
// The bubble is Pilotix's app icon: every laugh and every anger must end on the exact icon, the face must stay where it
// belongs (the eyes above the orange wave, the mouth inside it), only anger turns it red, and « reduce motion » keeps
// the bubble still (the face and the colour change, nothing moves around).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

// zrface.js is a content script (no module): it puts its functions on globalThis
const box = {};
vm.runInNewContext(readFileSync(new URL('../zrface.js', import.meta.url), 'utf8'), { globalThis: box });
const F = box.__pilotixZrFace;

/** the app icon (apps/extension/zr.js › MARK, apps/web's icon) */
const ICON = {
  bg: '#1B2A47',
  wave: 'M0,250 C120,200 200,320 300,280 C380,248 440,230 512,250 V512 H0 Z',
  waveFill: '#F7A823',
  mouth: [146, 296, 217.4, 372, 324.5, 364.4, 384, 272, 324.5, 329.82, 217.4, 337.42, 146, 296],
};
const nums = (d) => d.match(/-?\d+(\.\d+)?/g).map(Number);
/** a frame's drawing, as plain values (zrface.js runs in its own context: its arrays are not this file's arrays) */
const at = (kind, u, reduced = false) => JSON.parse(JSON.stringify(F.paths(F.frame(kind, u, reduced))));
/** every 10 ms of a mood, both ends included */
const times = (kind) => Array.from({ length: Math.round(F.DUR[kind] * 100) + 1 }, (_, i) => i / 100);
const MOODS = [
  ['laugh', false],
  ['laugh', true],
  ['angry', false],
  ['angry', true],
];

test('at rest the bubble is the exact app icon', () => {
  const p = at('', 0);
  assert.equal(p.bg, ICON.bg);
  assert.equal(p.wave.d, ICON.wave);
  assert.equal(p.wave.fill, ICON.waveFill);
  assert.deepEqual(nums(p.mouth.d), ICON.mouth);
  assert.equal(p.mouth.fill, ICON.bg);
  // the round eye: a dot of width 80 at (186, 186), the icon's circle of radius 40
  assert.deepEqual(nums(p.le.d), [186, 186, 186, 186, 186.01, 186]);
  assert.equal(p.le.w, 80);
  // the wink: a line from 290 to 364, width 30
  assert.deepEqual(nums(p.re.d), [290, 186, 327, 186, 364, 186]);
  assert.equal(p.re.w, 30);
  assert.equal(p.bl.op, 0);
  assert.equal(p.br.op, 0);
  assert.deepEqual(p.steam, [null, null, null, null]);
  // an unknown mood, or no time at all: the icon
  assert.deepEqual(at('sad', 0.5), p);
  assert.deepEqual(at('laugh', -1), p);
  assert.deepEqual(at('laugh', Number.NaN), p);
});

test('every laugh and every anger starts and ends on the icon, with no jump', () => {
  const rest = at('', 0);
  for (const [kind, reduced] of MOODS) {
    assert.deepEqual(at(kind, 0, reduced), rest, `${kind} starts on the icon`);
    assert.deepEqual(at(kind, F.DUR[kind], reduced), rest, `${kind} ends on the icon`);
    assert.deepEqual(at(kind, F.DUR[kind] + 5, reduced), rest);
    // a frame just after the start and just before the end is already (still) almost the icon: nothing snaps
    for (const u of [0.001, F.DUR[kind] - 0.001]) {
      const p = at(kind, u, reduced);
      for (const k of ['mouth', 'le', 're']) nums(p[k].d).forEach((v, i) => assert.ok(Math.abs(v - nums(rest[k].d)[i]) < 3, `${kind} ${k} at ${u}s`));
      assert.ok(p.bl.op < 0.1 && p.br.op < 0.1);
    }
  }
});

test('laughing: the eyes close and the mouth opens wide; angry: eyebrows, small eyes, the mouth turned over', () => {
  const laugh = at('laugh', 0.34);
  assert.equal(laugh.le.w, 30, 'the round eye closes into a ^');
  assert.ok(nums(laugh.le.d)[3] < 170, 'the ^ goes up in the middle');
  const lip = nums(laugh.mouth.d);
  assert.ok(lip[3] > 420 && lip[5] > 420, 'the lower lip drops: the mouth is open');
  const angry = at('angry', 0.3);
  assert.equal(angry.bl.op, 1);
  assert.equal(angry.br.op, 1);
  assert.ok(angry.le.w < 50 && angry.re.w > 30, 'two small round eyes');
  const m = nums(angry.mouth.d);
  assert.ok(m[1] > m[9] && m[7] > m[11], 'the mouth’s corners are below its middle: turned over');
});

test('only anger turns the bubble red; laughing keeps Pilotix’s navy and orange', () => {
  for (const reduced of [false, true]) {
    for (const u of times('laugh')) {
      const p = at('laugh', u, reduced);
      assert.equal(p.bg, ICON.bg);
      assert.ok(parseInt(p.wave.fill.slice(1, 3), 16) >= 0xf2, `orange, not red, at ${u}s (${p.wave.fill})`);
      assert.deepEqual(p.steam, [null, null, null, null]);
    }
    const a = at('angry', 0.6, reduced);
    assert.equal(a.wave.fill, '#C2372F', 'Pilotix’s red');
    assert.notEqual(a.bg, ICON.bg, 'the tile darkens');
    assert.equal(a.mouth.fill, a.bg, 'the mouth stays the tile’s colour');
  }
});

test('steam only when angry, four puffs at most; « reduce motion » keeps everything in place', () => {
  let seen = 0;
  for (const u of times('angry')) {
    const p = at('angry', u);
    assert.equal(p.steam.length, 4);
    for (const s of p.steam) {
      if (!s) continue;
      seen++;
      assert.ok(s.op >= 0 && s.op <= 1);
      assert.match(s.transform, /^translate\(-?[\d.]+ -?[\d.]+\) scale\([\d.]+\)$/);
    }
  }
  assert.ok(seen > 40, 'the puffs show for a good part of the anger');
  for (const [kind] of MOODS)
    for (const u of times(kind)) {
      const p = at(kind, u, true);
      assert.equal(p.wave.d, ICON.wave, `${kind} with reduce motion: the wave stays still at ${u}s`);
      assert.deepEqual(p.steam, [null, null, null, null]);
    }
});

// ---------------------------------------------------------------- the face stays on the tile
const cubic = (a, b, c, d, t) => (1 - t) ** 3 * a + 3 * (1 - t) ** 2 * t * b + 3 * (1 - t) * t * t * c + t ** 3 * d;
const quad = (a, b, c, t) => (1 - t) ** 2 * a + 2 * (1 - t) * t * b + t * t * c;
/** the top of the orange wave, as y for any x */
function waveTop(d) {
  const n = nums(d);
  const pts = [];
  for (const s of [0, 6]) for (let i = 0; i <= 300; i++) pts.push([cubic(n[s], n[s + 2], n[s + 4], n[s + 6], i / 300), cubic(n[s + 1], n[s + 3], n[s + 5], n[s + 7], i / 300)]);
  pts.sort((a, b) => a[0] - b[0]);
  return (x) => {
    const i = pts.findIndex((p) => p[0] >= x);
    if (i <= 0) return pts[Math.max(i, 0)][1];
    const [x0, y0] = pts[i - 1];
    const [x1, y1] = pts[i];
    return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0 || 1);
  };
}

test('the face stays on the tile: the eyes above the wave, the mouth inside it, at every frame', () => {
  const GAP = 8; // the icon's units (512): about a pixel on the 56 px bubble
  for (const [kind, reduced] of [['', false], ...MOODS])
    for (const u of times(kind || 'laugh')) {
      const p = at(kind, u, reduced);
      const top = waveTop(p.wave.d);
      // the upper lip (from B back to A) runs below the wave's top
      const m = nums(p.mouth.d);
      for (let i = 0; i <= 40; i++) {
        const t = i / 40;
        const x = cubic(m[6], m[8], m[10], m[0], t);
        const y = cubic(m[7], m[9], m[11], m[1], t);
        assert.ok(y - top(x) >= GAP, `${kind || 'rest'}${reduced ? ' (reduce motion)' : ''} at ${u}s: the mouth touches the wave at x ${x.toFixed(0)}`);
      }
      // each eye's lowest edge stays above the wave's top
      for (const e of ['le', 're']) {
        const a = nums(p[e].d);
        const half = p[e].w / 2;
        for (let i = 0; i <= 20; i++) {
          const t = i / 20;
          const x = quad(a[0], a[2], a[4], t);
          const y = quad(a[1], a[3], a[5], t);
          for (const dx of [-half, 0, half]) assert.ok(top(x + dx) - (y + half) >= GAP, `${kind || 'rest'} at ${u}s: an eye touches the wave`);
        }
      }
    }
});
