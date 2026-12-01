// Pilotix extension — the face of the bubble on ZR's « Swaps » page (zr.js). The bubble is Pilotix's app icon (navy
// tile, orange wave, winking face); it laughs when Pilotix finds orders for the parcel and gets angry when Pilotix
// refuses the swap: the owner's choice « 3 · Rouge » (1 Dec 2026). Laughing, the eyes close, the mouth opens on each
// « ha » and the orange wave dances with it; angry, eyebrows come down, the mouth turns over, the wave turns red and
// boils, steam comes out on both sides. Each plays once (1.4 s), never in a loop, and ends on the exact app icon.
// One clock: frame(kind, seconds) gives the same picture for the same moment, so the tests check it without a browser
// (test/zrface.test.mjs). With « reduce motion » on, only the face changes (and the red): nothing moves around.
(() => {
  const NAVY = '#1B2A47';
  const ORANGE = '#F7A823';
  const ORANGE2 = '#F28B1E';
  const RED = '#C2372F';
  const PLUM = '#4A1E28';
  /** how long each mood lasts, in seconds */
  const DUR = { laugh: 1.4, angry: 1.4 };
  /** one « ha » */
  const HOP = 0.28;

  const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
  const seg = (u, a, b) => clamp((u - a) / (b - a));
  const eOutCubic = (k) => 1 - Math.pow(1 - k, 3);
  const eInOutCubic = (k) => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);
  const eOutBack = (k) => 1 + 2.70158 * Math.pow(k - 1, 3) + 1.70158 * Math.pow(k - 1, 2);
  const f2 = (v) => Math.round(v * 100) / 100;
  const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  /** a colour between a and b (k from 0 to 1), as #RRGGBB */
  const mix = (a, b, k) => {
    k = clamp(k);
    const A = hex(a);
    const B = hex(b);
    return '#' + A.map((v, i) => Math.round(v + (B[i] - v) * k).toString(16).padStart(2, '0')).join('').toUpperCase();
  };

  // ---------------------------------------------------------------- the face, in the icon's own units (512)
  // Each eye is one stroked curve with round ends: the icon's round eye is a dot of width 80 (radius 40), its wink a line
  // of width 30. le/re: [x0,y0, cx,cy, x1,y1, width]. m (the mouth, filled): [A, c1, c2, B, c3, c4] — A→B the lower lip,
  // B→A the upper. bl/br (eyebrows, only when angry): [x0,y0, x1,y1, width, opacity].
  const HIDDEN = { bl: [140, 104, 226, 134, 26, 0], br: [287, 134, 373, 104, 26, 0] };
  const P = {
    // the app icon
    N: { le: [186, 186, 186, 186, 186.01, 186, 80], re: [290, 186, 327, 186, 364, 186, 30], m: [146, 296, 217.4, 372, 324.5, 364.4, 384, 272, 324.5, 329.82, 217.4, 337.42], ...HIDDEN },
    // « HA »: eyes closed (^ ^), mouth wide open
    L: { le: [150, 206, 186, 150, 222, 206, 30], re: [291, 206, 327, 150, 363, 206, 30], m: [134, 288, 190, 440, 344, 432, 392, 262, 330, 312, 206, 326], ...HIDDEN },
    // between two « ha »
    L2: { le: [152, 204, 186, 158, 220, 204, 30], re: [293, 204, 327, 158, 361, 204, 30], m: [138, 290, 196, 396, 338, 390, 388, 266, 330, 314, 206, 328], ...HIDDEN },
    // angry: eyebrows down, small eyes, the mouth turned over
    A: { le: [196, 214, 196, 214, 196.01, 214, 44], re: [317, 214, 317, 214, 317.01, 214, 44], m: [158, 372, 206, 326, 307, 326, 355, 372, 307, 288, 206, 288], bl: [140, 150, 226, 180, 26, 1], br: [287, 180, 373, 150, 26, 1] },
    // angrier (a huff)
    A2: { le: [196, 216, 196, 216, 196.01, 216, 40], re: [317, 216, 317, 216, 317.01, 216, 40], m: [160, 380, 206, 330, 307, 330, 353, 380, 307, 291, 206, 291], bl: [140, 158, 226, 190, 26, 1], br: [287, 190, 373, 158, 26, 1] },
  };
  const mixPose = (A, B, k) => {
    const o = {};
    for (const key in A) o[key] = A[key].map((v, i) => v + (B[key][i] - v) * k);
    return o;
  };

  function laughFace(u) {
    const kin = eOutBack(seg(u, 0, 0.2));
    const kout = eInOutCubic(seg(u, 1.04, 1.4));
    // three « ha »: wide open on each, half open between
    const c = u > 0.2 && u < 1.04 ? (1 + Math.cos((2 * Math.PI * (u - 0.2)) / HOP)) / 2 : 1;
    const f = mixPose(P.N, mixPose(P.L2, P.L, 1 - c), kin);
    return kout > 0 ? mixPose(f, P.N, kout) : f;
  }
  function angryFace(u) {
    const kin = eOutBack(seg(u, 0, 0.16));
    const kout = eInOutCubic(seg(u, 1.0, 1.4));
    let f = mixPose(P.N, P.A, kin);
    // two huffs
    const h = u > 0.36 && u < 0.96 ? Math.pow(Math.sin((Math.PI * (u - 0.36)) / 0.3), 2) : 0;
    if (h > 0) f = mixPose(f, P.A2, h * 0.7);
    return kout > 0 ? mixPose(f, P.N, kout) : f;
  }
  /** « reduce motion »: the face changes and comes back, no bounce */
  const calmFace = (to, u, dur) => mixPose(P.N, to, eInOutCubic(seg(u, 0, 0.2)) * (1 - eInOutCubic(seg(u, dur - 0.35, dur))));

  // ---------------------------------------------------------------- the steam (angry): four puffs, left and right
  const STEAM = [
    { s: -1, u0: 0.14 },
    { s: 1, u0: 0.26 },
    { s: -1, u0: 0.44 },
    { s: 1, u0: 0.56 },
  ];
  /** one puff's circles [x, y, r] around its centre (drawn with a darker rim) */
  const PUFF = [
    [0, 0, 44],
    [-40, 16, 31],
    [37, 13, 34],
  ];
  function puff(p, u) {
    const tau = u - p.u0;
    if (tau < 0 || tau > 0.6) return null;
    const k = eOutCubic(tau / 0.6);
    return { x: f2((p.s < 0 ? 70 : 442) + p.s * 70 * k), y: f2(-10 - 210 * k), s: f2(0.35 + 0.85 * k), op: f2(Math.min(tau / 0.08, 1) * (1 - seg(tau, 0.3, 0.6))) };
  }

  /**
   * The face at `u` seconds into a mood ('laugh' or 'angry'); anything else, or a time outside the mood: the app icon.
   * wave: dy lifts the orange wave, j makes it ripple, red turns it red (and the tile darker), warm makes it a deeper orange.
   */
  function frame(kind, u, reduced = false) {
    const st = { face: P.N, wave: { dy: 0, j: 0, red: 0, warm: 0 }, steam: STEAM.map(() => null) };
    if ((kind !== 'laugh' && kind !== 'angry') || !(u > 0) || u >= DUR[kind]) return st;
    if (kind === 'laugh') {
      if (reduced) {
        st.face = calmFace(P.L, u, DUR.laugh);
        return st;
      }
      st.face = laughFace(u);
      // the wave goes up on each « ha », ripples and warms
      const env = Math.sin(Math.PI * seg(u, 0.12, 1.24));
      const ph = (u - 0.2) / HOP;
      const b = Math.abs(Math.sin(Math.PI * ph)) * env;
      st.wave = { dy: -14 * b, j: 1.6 * Math.sin(2 * Math.PI * ph) * env, red: 0, warm: b };
      return st;
    }
    // angry: red at once, back to orange at the end
    const red = eOutCubic(seg(u, 0, 0.18)) * (1 - eInOutCubic(seg(u, 1.0, 1.4)));
    if (reduced) {
      st.face = calmFace(P.A, u, DUR.angry);
      st.wave.red = red;
      return st;
    }
    st.face = angryFace(u);
    st.wave = { dy: -12 * red, j: 0.45 * Math.sin(2 * Math.PI * 7 * u) * red, red, warm: 0 };
    st.steam = STEAM.map((p) => puff(p, u));
    return st;
  }

  const eyeD = (a) => `M${f2(a[0])} ${f2(a[1])}Q${f2(a[2])} ${f2(a[3])} ${f2(a[4])} ${f2(a[5])}`;
  const browD = (a) => `M${f2(a[0])} ${f2(a[1])}L${f2(a[2])} ${f2(a[3])}`;
  const mouthD = (m) => `M${f2(m[0])} ${f2(m[1])}C${f2(m[2])} ${f2(m[3])} ${f2(m[4])} ${f2(m[5])} ${f2(m[6])} ${f2(m[7])}C${f2(m[8])} ${f2(m[9])} ${f2(m[10])} ${f2(m[11])} ${f2(m[0])} ${f2(m[1])}Z`;
  const waveD = (dy, j) => {
    const y = (v) => f2(v + dy);
    return `M0,${y(250 - 4 * j)} C120,${y(200 + 16 * j)} 200,${y(320 - 16 * j)} 300,${y(280 + 6 * j)} C380,${y(248 - 12 * j)} 440,${y(230 + 12 * j)} 512,${y(250 - 4 * j)} V512 H0 Z`;
  };

  /** What to draw for a frame: the tile's colour, the wave, the mouth, the eyes, the eyebrows and the steam puffs. */
  function paths(st) {
    const f = st.face;
    const w = st.wave;
    const bg = mix(NAVY, PLUM, w.red * 0.6);
    const line = (a) => ({ d: eyeD(a), w: f2(a[6]) });
    const brow = (a) => ({ d: browD(a), w: f2(a[4]), op: f2(clamp(a[5])) });
    return {
      bg,
      wave: { d: waveD(w.dy, w.j), fill: w.red > 0 ? mix(ORANGE, RED, w.red) : mix(ORANGE, ORANGE2, 0.8 * w.warm) },
      mouth: { d: mouthD(f.m), fill: bg },
      le: line(f.le),
      re: line(f.re),
      bl: brow(f.bl),
      br: brow(f.br),
      steam: st.steam.map((p) => (p ? { transform: `translate(${p.x} ${p.y}) scale(${p.s})`, op: p.op } : null)),
    };
  }

  globalThis.__pilotixZrFace = { DUR, STEAM, PUFF, ORANGE, frame, paths };
})();
