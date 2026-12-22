// The graph of Publicité › Pro: its points and its scale, away from the drawing (AdsGraph.tsx) so they can be tested.

/** Over this many days, a point is a week (Saturday to Friday, as the shop counts them). */
export const WEEKS_OVER = 62;

export interface Bucket {
  /** its days in the period: from `a` to before `b` */
  a: number;
  b: number;
  from: string;
  to: string;
}
const addDays = (d: string, n: number) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86_400_000).toISOString().slice(0, 10);

/** The points of the graph: a day each, or a week each over a long period. Days still to come: none. */
export function bucketsOf(from: string, to: string, today: string): Bucket[] {
  const end = to > today ? today : to;
  const out: Bucket[] = [];
  const len = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
  for (let k = 0, d = from; d <= end && k < 400; k++, d = addDays(d, 1)) {
    const last = out[out.length - 1];
    if (len > WEEKS_OVER && last && new Date(d + 'T00:00:00Z').getUTCDay() !== 6) {
      last.b = k + 1;
      last.to = d;
    } else out.push({ a: k, b: k + 1, from: d, to: d });
  }
  return out;
}

export interface Point {
  v: number | null;
  /** orders are still open: it will change */
  open: boolean;
}

/**
 * The scale: round steps with 0 on it. A day whose orders are still on the road can show a cost ten times too high (one
 * delivered so far): it never flattens the others, nor does a day before; it is cut at the top and marked (its real number is in its words).
 */
export function scaleOf(now: Point[], before: (number | null)[], limit: number | null, counts = false): { min: number; max: number; ticks: number[] } {
  const nums = (l: (number | null)[]) => l.filter((x): x is number => x !== null && isFinite(x));
  const all = nums(now.map((p) => p.v));
  const sure = [...nums(now.filter((p) => !p.open).map((p) => p.v)), ...nums([limit])];
  const mid = [...all].sort((a, b) => a - b)[Math.floor(all.length / 2)] ?? 0;
  const cap = sure.length ? Math.max(...sure, mid) * 1.5 : mid * 3;
  const was = nums(before);
  const cut = cap > 0 ? cap : Infinity;
  const hi = Math.max(0, ...sure, ...[...all, ...was].map((x) => Math.min(x, cut)));
  const lo = Math.min(0, ...sure, ...all, ...was);
  const span = hi - lo || 1;
  const raw = span / 4;
  const p = 10 ** Math.floor(Math.log10(raw));
  let step = ([1, 2, 2.5, 5, 10].find((s) => s * p >= raw * 0.999) ?? 10) * p;
  // orders are counted whole: no half order on the scale
  if (counts) step = Math.max(1, Math.ceil(step));
  const a = Math.floor(lo / step + 1e-9);
  const b = Math.max(a + 1, Math.ceil(hi / step - 1e-9));
  const ticks = Array.from({ length: b - a + 1 }, (_, i) => (a + i) * step);
  return { min: a * step, max: b * step, ticks };
}

/** The first point of the last ones not final in a row (the grey part), or the number of points. */
export function openFrom(points: Point[]): number {
  let k = points.length;
  while (k > 0 && (points[k - 1].open || points[k - 1].v === null)) k--;
  return points.slice(k).some((p) => p.open) ? k : points.length;
}
