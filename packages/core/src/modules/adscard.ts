// Publicité › Résultats par produit: the card a number opens (the owner, 12 Dec 2026: « do the same for sponsor in better
// way when I click on en cours it shows me … I can read interesting things », then his design « 3 »): a few sentences
// that say what matters, a bar that splits the number (a press keeps one part), then the orders as Confirmation ›
// Statistiques shows them (its order cards). The orders are the number's own, by the table's rule: the caller gives the
// line's orders (ads.ts › productOrders: a product's, or one video's).
import { CONF_NEEDS_WHY, type ConfStatus, FOLLOW_DELIVERED, FOLLOW_TO_PREPARE } from '@pilotix/shared';
import { iso, isoOrNull, num, numOrNull } from '../db';
import type { Ctx } from '../rpc';
import { AUTO_NO_ANSWER, cancelReason, leadOf, lostKind, teamNote } from './leadkind';

/** The numbers of a line that open the card (its tabs): ads.ts › LIST_KINDS. */
export type CardKind = 'leads' | 'fake' | 'confirmed' | 'toCall' | 'cancelled' | 'delivered' | 'run' | 'returns' | 'dup';

/** A confirmed order with one of these delivery statuses is no longer « En cours » (ads.ts › RUN_DONE). */
const RUN_DONE = ['delivered', 'exchanged', 'returned', 'lost', 'cancelled', 'returning'];
const OK: readonly string[] = FOLLOW_DELIVERED;
/** « Retour »: back, lost, or on its way back (ads.ts › moneyOf's `r`, the owner 12 Dec 2026). */
const BACK = ['returned', 'lost', 'returning'];
const ALERT = ['failed', 'alert'];
const DEPOT: readonly string[] = FOLLOW_TO_PREPARE;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** Is this order in the number? The table's own rule (a row of ads.ts › MONEY_COLS; the duplicates come apart). */
export function inKind(kind: CardKind, o: { conf_status: unknown; conf_note?: string | null; follow_status?: unknown }): boolean {
  const lead = leadOf(String(o.conf_status), o.conf_note ?? null);
  const fs = String(o.follow_status ?? '');
  if (kind === 'fake') return lead === 'attack';
  if (kind === 'confirmed') return lead === 'confirmed';
  if (kind === 'toCall') return lead === 'pending';
  if (kind === 'cancelled') return lead === 'refused';
  if (kind === 'delivered') return OK.includes(fs);
  if (kind === 'run') return lead === 'confirmed' && !RUN_DONE.includes(fs);
  if (kind === 'returns') return BACK.includes(fs);
  return true;
}

/** The parts of a number, in the bar's order (« returns »: its wilayas, the most first, then « other »). */
const PARTS: Record<CardKind, readonly string[]> = {
  leads: ['confirmed', 'pending', 'cancelled', 'fake'],
  fake: ['fake', 'wrong_number', 'not_ordered', 'competitor', 'noAnswer'],
  confirmed: ['depot', 'road', 'delivered', 'back', 'cancelled'],
  toCall: ['h1', 'h6', 'h24', 'more'],
  cancelled: ['price', 'fee', 'changed_mind', 'elsewhere', 'too_long', 'not_serious', 'cart', 'other', 'none'],
  delivered: ['d2', 'd4', 'd7', 'more', 'unknown'],
  run: ['depot', 'road', 'alert'],
  returns: [],
  dup: ['dup'],
};
const REASONS = new Set(PARTS.cancelled);

/** One sentence of the card: its words are the page's (ads.card.f.<k>), the numbers are here. */
export interface CardFact {
  k: string;
  count?: number;
  of?: number;
  pct?: number;
  /** hours (the oldest never called) */
  h?: number;
  /** days */
  d?: number;
  /** dinars */
  money?: number;
  /** a part of the bar (its words on the page) */
  part?: string;
  /** a video's name */
  name?: string;
  /** a wilaya */
  w?: number;
  /** « 14:00, 17:30 » */
  times?: string;
}

interface Det {
  id: number;
  ref: string;
  customer: string;
  total: number;
  wilayaId: number;
  status: string;
  follow: string | null;
  attempts: number;
  nextCallAt: string | null;
  agentId: number | null;
  agencyId: number | null;
  came: string | null;
  created: number;
  confirmed: number | null;
  shipped: number | null;
  delivered: number | null;
  taken: boolean;
  upsell: boolean;
  ad: string | null;
  note: string | null;
}

/** Each order: the customer, its calls, its dates, its last confirmation change (its note), the ad it came from. */
async function details(ctx: Ctx, ids: number[]): Promise<Map<number, Det>> {
  const out = new Map<number, Det>();
  for (let k = 0; k < ids.length; k += 1000) {
    const part = ids.slice(k, k + 1000);
    const rows = await ctx.db.query(
      `SELECT o.id, o.ref, o.customer_name, o.total, o.wilaya_id, o.conf_status, o.follow_status, o.attempts, o.next_call_at,
              o.agent_id, o.conf_agency_id, o.came, o.created_at, o.confirmed_at, o.shipped_at, o.delivered_at, o.taken_at,
              o.has_upsell, o.utm->>'ad_id' AS ad, le.note
         FROM sales o
         LEFT JOIN LATERAL (SELECT e.note FROM order_events e WHERE e.order_id = o.id AND e.kind = 'conf_status' ORDER BY e.at DESC, e.id DESC LIMIT 1) le ON true
        WHERE o.id = ANY($1)`,
      [part],
    );
    const t = (v: unknown) => (v ? new Date(v as string).getTime() : null);
    for (const r of rows)
      out.set(num(r.id), {
        id: num(r.id),
        ref: String(r.ref ?? `#${r.id}`),
        customer: String(r.customer_name ?? ''),
        total: num(r.total),
        wilayaId: num(r.wilaya_id),
        status: String(r.conf_status),
        follow: (r.follow_status ?? null) as string | null,
        attempts: num(r.attempts),
        nextCallAt: isoOrNull(r.next_call_at),
        agentId: numOrNull(r.agent_id),
        agencyId: numOrNull(r.conf_agency_id),
        came: (r.came ?? null) as string | null,
        created: t(r.created_at) ?? 0,
        confirmed: t(r.confirmed_at),
        shipped: t(r.shipped_at),
        delivered: t(r.delivered_at),
        taken: !!r.taken_at,
        upsell: !!r.has_upsell,
        ad: (r.ad ?? null) as string | null,
        note: (r.note ?? null) as string | null,
      });
  }
  return out;
}

/** Where a confirmed order is now (« Au dépôt »: not taken by its company yet). */
function whereOf(o: Det): string {
  const f = o.follow;
  if (f === null || DEPOT.includes(f) || (f === 'shipped' && !o.taken)) return 'depot';
  if (OK.includes(f)) return 'delivered';
  if (BACK.includes(f)) return 'back';
  if (f === 'cancelled') return 'cancelled';
  return 'road';
}

/**
 * The card of a number: its sentences, its bar, and its orders (the part pressed only, `part`; « En cours » the oldest
 * first — the one waiting the longest —, the others the newest first). `line`: the line's orders (MONEY_COLS, the
 * duplicates apart), `dups`: its duplicates; `video`: the line is one video (no « where they come from »).
 */
export async function cardOf(ctx: Ctx, i: { kind: CardKind; part?: string | null; limit: number; video: boolean }, line: any[], dups: any[]) {
  const now = ctx.now();
  const pool = i.kind === 'dup' ? dups : line.filter((o) => inKind(i.kind, o));
  const D = pool.length ? await details(ctx, pool.map((o) => num(o.id))) : new Map<number, Det>();
  const xs = pool.map((o) => D.get(num(o.id))).filter((o): o is Det => !!o);
  // (MONEY_COLS: the return and swap fees, an abandoned cart)
  const money = new Map<number, any>(pool.map((o): [number, any] => [num(o.id), o]));
  // a return's fees (return and swap), as moneyOf counts them: once the parcel is back, never on its way back
  const feeOf = (o: any) => (o && o.follow_status !== 'returning' ? num(o.return_fee) + num(o.swap_fee) : 0);

  const partOf = (o: Det): string => {
    switch (i.kind) {
      case 'leads': {
        const l = leadOf(o.status, o.note);
        return l === 'confirmed' ? 'confirmed' : l === 'pending' ? 'pending' : l === 'attack' ? 'fake' : 'cancelled';
      }
      case 'fake': {
        const l = lostKind(o.status, o.note, o.came);
        return l.type === 'noAnswer' ? 'noAnswer' : PARTS.fake.includes(l.reason) ? l.reason : 'fake';
      }
      case 'confirmed':
        return whereOf(o);
      case 'toCall': {
        const h = (now - o.created) / HOUR;
        return h < 1 ? 'h1' : h < 6 ? 'h6' : h < 24 ? 'h24' : 'more';
      }
      case 'cancelled': {
        const l = lostKind(o.status, o.note, o.came);
        if (l.type === 'cart') return 'cart';
        const r = cancelReason(o.note);
        return REASONS.has(r) ? r : 'other';
      }
      case 'delivered': {
        if (!o.delivered) return 'unknown';
        const d = (o.delivered - (o.confirmed ?? o.created)) / DAY;
        return d <= 2 ? 'd2' : d <= 4 ? 'd4' : d <= 7 ? 'd7' : 'more';
      }
      case 'run':
        return o.follow !== null && ALERT.includes(o.follow) ? 'alert' : whereOf(o) === 'depot' ? 'depot' : 'road';
      case 'returns':
        return `w${o.wilayaId}`;
      default:
        return 'dup';
    }
  };
  const P = new Map<number, string>(xs.map((o): [number, string] => [o.id, partOf(o)]));
  const counts = new Map<string, number>();
  for (const p of P.values()) counts.set(p, (counts.get(p) ?? 0) + 1);
  let bar: { k: string; n: number }[];
  if (i.kind === 'returns') {
    // its 3 first wilayas, the rest together
    const ws = [...counts.entries()].sort((a, b) => b[1] - a[1]);
    bar = ws.slice(0, 3).map(([k, n]) => ({ k, n }));
    const rest = ws.slice(3).reduce((s, [, n]) => s + n, 0);
    if (rest) bar.push({ k: 'other', n: rest });
    for (const [k] of ws.slice(3)) for (const [id, p] of P) if (p === k) P.set(id, 'other');
  } else bar = PARTS[i.kind].map((k) => ({ k, n: counts.get(k) ?? 0 })).filter((b) => b.n > 0);

  // the sentences
  const n = xs.length;
  const facts: CardFact[] = [];
  const top = () => bar.filter((b) => b.k !== 'none' && b.k !== 'other' && b.k !== 'unknown').sort((a, b) => b.n - a.n)[0];
  // most of them from one video (a product's line: 2 orders at least, half of them or more)
  const fromVideo = async () => {
    if (i.video || n < 2) return;
    const by = new Map<string, number>();
    for (const o of xs) if (o.ad) by.set(o.ad, (by.get(o.ad) ?? 0) + 1);
    const best = [...by.entries()].sort((a, b) => b[1] - a[1])[0];
    if (!best) return;
    const [ad, k] = best;
    if (k < 2 || k * 2 < n) return;
    const name = (await ctx.db.query('SELECT name FROM ads WHERE id = $1', [ad]))[0]?.name;
    if (name) facts.push({ k: 'fromVideo', count: k, of: n, name: String(name) });
  };
  const leadsOfLine = line.length;
  const confRate = (() => {
    const c = line.filter((o) => inKind('confirmed', o)).length;
    const r = line.filter((o) => inKind('cancelled', o)).length;
    return c + r >= 5 ? c / (c + r) : null;
  })();
  if (i.kind === 'leads') {
    facts.push({ k: 'leads', count: n });
    const carts = pool.filter((o) => o.is_cart === true).length;
    if (carts) facts.push({ k: 'carts', count: carts });
    if (dups.length) facts.push({ k: 'dupApart', count: dups.length });
    await fromVideo();
  } else if (i.kind === 'fake') {
    facts.push({ k: 'fake', count: n, of: leadsOfLine, pct: leadsOfLine ? Math.round((n * 100) / leadsOfLine) : 0 });
    const t = top();
    if (t && bar.length > 1) facts.push({ k: 'top', part: t.k, count: t.n });
    await fromVideo();
  } else if (i.kind === 'confirmed') {
    facts.push({ k: 'confirmed', count: n });
    if (n) facts.push({ k: 'basket', money: Math.round(xs.reduce((s, o) => s + o.total, 0) / n) });
    const up = xs.filter((o) => o.upsell).length;
    if (up) facts.push({ k: 'upsell', count: up });
  } else if (i.kind === 'toCall') {
    facts.push({ k: 'toCall', count: n });
    const never = xs.filter((o) => o.attempts <= 0);
    if (never.length) facts.push({ k: 'never', count: never.length, h: Math.floor((now - Math.min(...never.map((o) => o.created))) / HOUR) });
    // the calls planned today (Algiers: UTC+1, no summer time)
    const day = new Date(now + HOUR).toISOString().slice(0, 10);
    const today = xs
      .filter((o) => o.nextCallAt && new Date(Date.parse(o.nextCallAt) + HOUR).toISOString().slice(0, 10) === day && Date.parse(o.nextCallAt) >= now - HOUR)
      .map((o) => new Date(Date.parse(o.nextCallAt!) + HOUR).toISOString().slice(11, 16))
      .sort();
    if (today.length) facts.push({ k: 'callbacks', count: today.length, times: today.slice(0, 3).join(', ') + (today.length > 3 ? '…' : '') });
    if (confRate !== null && n) facts.push({ k: 'expect', count: Math.round(n * confRate), pct: Math.round(confRate * 100) });
    await fromVideo();
  } else if (i.kind === 'cancelled') {
    facts.push({ k: 'cancelled', count: n });
    const t = top();
    if (t && n > 1) facts.push({ k: 'top', part: t.k, count: t.n });
    await fromVideo();
  } else if (i.kind === 'delivered') {
    facts.push({ k: 'delivered', count: n, money: xs.reduce((s, o) => s + o.total, 0) });
    const ds = xs.filter((o) => o.delivered).map((o) => (o.delivered! - (o.confirmed ?? o.created)) / DAY);
    if (ds.length) facts.push({ k: 'days', d: Math.round((ds.reduce((s, d) => s + d, 0) / ds.length) * 10) / 10 });
  } else if (i.kind === 'run') {
    facts.push({ k: 'run', count: n });
    const alert = counts.get('alert') ?? 0;
    if (alert) facts.push({ k: 'alert', count: alert });
    const out = xs.filter((o) => P.get(o.id) !== 'depot' && o.shipped).map((o) => (now - o.shipped!) / DAY);
    const oldest = out.length ? Math.floor(Math.max(...out)) : 0;
    if (oldest >= 1) facts.push({ k: 'oldest', d: oldest });
  } else if (i.kind === 'returns') {
    facts.push({ k: 'returns', count: n, money: pool.reduce((s, o) => s + feeOf(o), 0) });
    // on their way back: their fee counts once they are back
    const coming = pool.filter((o) => o.follow_status === 'returning').length;
    if (coming) facts.push({ k: 'coming', count: coming });
    const t = bar.find((b) => b.k !== 'other');
    if (t && n > 1) facts.push({ k: 'wilaya', w: Number(t.k.slice(1)), count: t.n });
  } else facts.push({ k: 'dup', count: n });

  // the orders: the part pressed, in Confirmation › Statistiques' own cards
  const pick = xs.filter((o) => !i.part || P.get(o.id) === i.part);
  pick.sort((a, b) => (i.kind === 'toCall' ? a.created - b.created : b.created - a.created) || b.id - a.id);
  const page = pick.slice(0, i.limit);
  const ids = page.map((o) => o.id);
  const items = new Map<number, string[]>();
  const who = new Map<number, string>();
  const ads = new Map<string, string>();
  if (ids.length) {
    for (const r of await ctx.db.query(`SELECT i.order_id, i.qty, p.name FROM order_items i JOIN products p ON p.id = i.product_id WHERE i.order_id = ANY($1) ORDER BY i.order_id, i.id`, [ids])) {
      const o = num(r.order_id);
      if (!items.has(o)) items.set(o, []);
      items.get(o)!.push(`${num(r.qty) > 1 ? `${num(r.qty)} × ` : ''}${String(r.name)}`);
    }
    const ag = [...new Set(page.map((o) => o.agentId).filter((x): x is number => x !== null))];
    if (ag.length) for (const r of await ctx.db.query('SELECT id, name FROM profiles WHERE id = ANY($1)', [ag])) who.set(num(r.id), String(r.name));
    const ad = [...new Set(page.map((o) => o.ad).filter((x): x is string => !!x))];
    if (ad.length && !i.video) for (const r of await ctx.db.query('SELECT id, name FROM ads WHERE id = ANY($1)', [ad])) ads.set(String(r.id), String(r.name));
  }
  return {
    hidden: false as const,
    /** the number (every order of it) */
    total: n,
    facts,
    bar,
    /** the orders of the part pressed (all of them without one) */
    count: pick.length,
    rows: page.map((o) => {
      const lead = leadOf(o.status, o.note);
      const lk = lead === 'refused' || lead === 'attack' || lead === 'duplicate' ? lostKind(o.status, o.note, o.came) : null;
      return {
        id: o.id,
        ref: o.ref,
        customer: o.customer,
        total: o.total,
        wilayaId: o.wilayaId,
        products: (items.get(o.id) ?? []).join(' + '),
        confStatus: o.status,
        followStatus: o.follow,
        attempts: o.attempts,
        nextCallAt: o.nextCallAt,
        // (an agency's order: its badge names the agency, never its agent)
        agentName: o.agentId === null || o.agencyId !== null ? null : (who.get(o.agentId) ?? null),
        confAgencyId: o.agencyId,
        at: iso(o.created),
        // the pill of a pending order says its try (Confirmation › Statistiques' own words)
        kind: lead === 'pending' ? (o.attempts <= 0 ? 'new' : o.attempts >= 3 ? 't3' : `t${o.attempts}`) : (P.get(o.id) ?? ''),
        lost: lk ? { ...lk, note: teamNote(o.note), asked: CONF_NEEDS_WHY.includes(o.status as ConfStatus) && !AUTO_NO_ANSWER.test(o.note ?? ''), fix: false } : null,
        /** the card's own line: the video it came from (a product's line), its part */
        video: o.ad ? (ads.get(o.ad) ?? null) : null,
        part: P.get(o.id) ?? '',
        /** hours since it came (« En cours »), days to deliver (« Livrées »), days on the road (« En livraison ») */
        hours: Math.floor((now - o.created) / HOUR),
        days:
          i.kind === 'delivered' && o.delivered
            ? Math.round(((o.delivered - (o.confirmed ?? o.created)) / DAY) * 10) / 10
            : i.kind === 'run' && o.shipped && P.get(o.id) !== 'depot'
              ? Math.floor((now - o.shipped) / DAY)
              : null,
        money: i.kind === 'returns' ? feeOf(money.get(o.id)) : null,
      };
    }),
  };
}
