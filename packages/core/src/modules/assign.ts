// Affectation automatique: who gets a new order (Confirmation) or a new alert (Suivi), without anyone choosing.
//  - Modes: « Manuel » (nobody is given anything: the agents take with « Commande / Alerte suivante »), « Tour de rôle »
//    (one each in turn, kept per sales channel / product / for all; an agent ×2 gets two in a row), « Moins chargé »
//    (the agent with the fewest open items; the statuses chosen do not count) and « Smart » (the most likely to succeed).
//  - Only agents who are on line now (seen in the last 3 minutes), in their hours, not taken out of the split by the
//    manager, under their maximum, allowed on that channel / product, and — for a confirmation agency's agents — on
//    their agency's orders and products. A fresh item goes first to someone not already on a call.
//  - A known customer goes back to the agent who has his other open order.
//  - An agent not seen for « offlineMin » minutes gives back what he got automatically and never touched.
import { addWorkMinutes, ADMIN_LIMITS, algiersHour, CONF_STATUSES, CONF_TODO, isWomanName, FOLLOW_ON_ROAD, payIsOn } from '@pilotix/shared';
import { z } from 'zod';
import { Db, num, numOrNull } from '../db';
import { bad, Ctx, forbidden, proc } from '../rpc';
import { can } from './rights';
import { AssignAgent, AssignArea, AssignRotation, DEFAULT_SETTINGS, getSetting, setSetting, SettingsMap } from '../settings';
import { addEvent } from './orders';
import { tellGiven, tellTaken } from './inbox';
import { tellAgencyAssignments } from './agencybell';
import { loadShop } from '../platform/shops';
import { bossOf } from './teamtree';
import { fillOldBoxes, managerTeam } from './ordermanagers';
import { personMailSql } from './ownerplace';
import { canManagePay } from './paymanagers';

export type Area = 'conf' | 'follow';
type Assign = SettingsMap['autoAssign'];

export const ROLE: Record<Area, string> = { conf: 'confirmation', follow: 'suivi' };
const COL: Record<Area, string> = { conf: 'agent_id', follow: 'follow_agent_id' };
const AGENCY_COL: Record<Area, string> = { conf: 'conf_agency_id', follow: 'follow_agency_id' };
export const ONLINE_MS = 3 * 60_000;
export const MODE_FR: Record<AssignArea['mode'], string> = { manual: 'manuel', turn: 'tour de rôle', load: 'moins chargé', smart: 'smart' };

/**
 * The admin's level gives new items by itself: his agents' split — or, with « D'abord aux chefs d'équipe », the agents
 * managers' (the owner, 10 Dec 2026: Manuel there = the admin gives them by hand, « Assigner un manager »).
 */
export const adminAuto = (a: AssignArea) => (a.chefs ? (a.chefsMode ?? 'turn') !== 'manual' : a.mode !== 'manual');
/** « D'abord aux chefs d'équipe » giving by itself (Tour de rôle or Moins chargé between the managers). */
const chefsAuto = (a: AssignArea) => !!a.chefs && (a.chefsMode ?? 'turn') !== 'manual';

export const AGENT_DEFAULT: AssignAgent = { out: false, weight: 1, channels: [], products: [], from: null, to: null, langs: [], senior: false, shops: [], woman: false };

/** The shop's choices, every missing one filled with the default (a choice added later starts there). */
export async function getAssign(db: Db): Promise<Assign> {
  const s = await getSetting(db, 'autoAssign');
  const d = DEFAULT_SETTINGS.autoAssign;
  const agents: Record<string, AssignAgent> = {};
  for (const [k, v] of Object.entries(s.agents ?? {})) agents[k] = { ...AGENT_DEFAULT, ...v };
  // the rotation is merged on its own (settings saved before it existed, or with some of its fields)
  const area = (k: 'conf' | 'follow') => ({ ...d[k], ...(s[k] ?? {}), rotation: { ...d[k].rotation, ...((s[k] as Partial<AssignArea> | undefined)?.rotation ?? {}) } });
  return { conf: area('conf'), follow: area('follow'), agents, order: s.order ?? [], womenProducts: s.womenProducts ?? [] };
}

export interface Agent {
  id: number;
  name: string;
  agencyId: number | null;
  agencyProducts: number[] | null;
  presence: string;
  online: boolean;
  /** on line and not on a call */
  free: boolean;
  cfg: AssignAgent;
  email: string;
  load: number;
  /** of `load`: his open items in the owner's other boutiques (one maximum for all) */
  elsewhere: number;
  /** he gets nothing from this boutique (his « boutiques » leave it out) */
  notHere: boolean;
  /** when he was last given something (ms), to break ties */
  lastAt: number;
  /** when he was last seen where his presence is read (ms; 0: never): the store's space for its own agents, his agency's
   *  space for an agency's — the same place `online` comes from, so giveBack never takes an agency's agent at work in
   *  his agency's space for absent (that loop gave PX1272 back and again 143 times, 30 Nov – 2 Dec 2026) */
  seenAt?: number;
}

/** An agent's open items (p: his profile, $2: the statuses that do not count). */
export const loadOf = (area: Area) =>
  area === 'conf'
    ? `(SELECT count(*)::int FROM orders o WHERE o.agent_id = p.id AND NOT (o.conf_status = ANY($2)) AND o.shipped_at IS NULL)`
    : `(SELECT count(*)::int FROM orders o WHERE o.follow_agent_id = p.id AND o.follow_status = 'alert' AND NOT (o.follow_status = ANY($2)))`;

/** The agents of an area with their state now: on line, free, open items, last item given. */
export async function agentsOf(db: Db, area: Area, cfg: Assign, now: number): Promise<Agent[]> {
  const a = cfg[area];
  const rows = await db.query(
    `SELECT p.id, p.name, p.email, p.agency_id, p.agency_products, p.presence, p.last_seen_at, ${loadOf(area)} AS load,
            (SELECT max(e.at) FROM order_events e WHERE e.kind IN ('assign', 'rotate') AND e.user_id IS NULL AND e.to_value = p.id::text AND e.at > now() - interval '2 days') AS last_at
       FROM profiles p WHERE p.active AND $1 = ANY(p.roles) ORDER BY p.id`,
    [ROLE[area], a.excluded],
  );
  return rows.map((r: any) => {
    const seen = r.last_seen_at ? Date.parse(new Date(r.last_seen_at).toISOString()) : 0;
    const online = now - seen < ONLINE_MS && r.presence !== 'idle';
    return {
      id: num(r.id),
      name: String(r.name),
      agencyId: numOrNull(r.agency_id),
      agencyProducts: Array.isArray(r.agency_products) ? r.agency_products.map(num) : null,
      presence: String(r.presence ?? ''),
      online,
      free: online && r.presence !== 'call',
      cfg: { ...AGENT_DEFAULT, ...(cfg.agents[String(r.id)] ?? {}) },
      email: String(r.email ?? '').toLowerCase(),
      load: num(r.load),
      elsewhere: 0,
      notHere: false,
      lastAt: r.last_at ? Date.parse(new Date(r.last_at).toISOString()) : 0,
      seenAt: seen,
    };
  });
}

/** In his hours now (Algiers time); « 22 → 6 » goes over midnight. */
export function inHours(c: AssignAgent, now: number): boolean {
  if (c.from === null || c.to === null) return true;
  const h = algiersHour(now);
  return c.from <= c.to ? h >= c.from && h < c.to : h >= c.from || h < c.to;
}

export interface Item {
  id: number;
  /** a woman customer (her first name, or a product for women) */
  woman?: boolean;
  name?: string;
  phone: string;
  channel: string;
  agencyId: number | null;
  productIds: number[];
  routeProduct: number | null;
  total: number;
  wilayaId: number | null;
  /** Suivi: the parcel is in alert now */
  alert?: boolean;
  /** waiting « à donner » in this agent manager's box (the owner, 10 Dec 2026): only his own split gives it */
  box?: number;
}

/** Why an agent cannot get this item now (null: he can). */
export function cannot(a: Agent, item: Item, area: AssignArea, now: number): string | null {
  if (a.cfg.out) return 'hors répartition';
  if (a.notHere) return 'pas cette boutique';
  if (!a.online) return 'pas en ligne';
  if (!inHours(a.cfg, now)) return 'hors de ses heures';
  if (item.agencyId === null ? a.agencyId !== null : a.agencyId !== item.agencyId) return 'pas son agence';
  if (a.agencyProducts && item.routeProduct !== null && !a.agencyProducts.includes(item.routeProduct)) return 'produit de l’agence non donné';
  if (area.respectAccess) {
    if (a.cfg.channels.length && !a.cfg.channels.includes(item.channel)) return 'canal non autorisé';
    if (a.cfg.products.length && !item.productIds.some((p) => a.cfg.products.includes(p))) return 'produit non autorisé';
  }
  if (area.max > 0 && a.load >= area.max) return 'au maximum';
  return null;
}

const scopeOf = (area: Area, by: AssignArea['by'], item: Item) => `${area}:${by === 'channel' ? `c:${item.channel}` : by === 'product' ? `p:${item.routeProduct ?? item.productIds[0] ?? 0}` : 'all'}`;

/**
 * The agent for this item (null: nobody can take it now — it waits). `turns` is read and updated (Tour de rôle).
 * `prev`: the agent of the customer's other open order, `skip`: agents it must not go to (rotation).
 */
export function pickAgent(
  list: Agent[],
  item: Item,
  area: Area,
  cfg: Assign,
  turns: SettingsMap['autoAssignTurn'],
  now: number,
  o: { prev?: number | null; skip?: number[]; score?: (a: Agent) => number } = {},
): { agent: Agent; why: string } | null {
  const a = cfg[area];
  let ok = list.filter((x) => !o.skip?.includes(x.id) && cannot(x, item, a, now) === null);
  if (!ok.length) return null;
  if (o.prev) {
    const same = ok.find((x) => x.id === o.prev);
    if (same) return { agent: same, why: area === 'follow' && a.toConfirmer ? 'a confirmé la commande' : 'même client' };
  }
  let why = MODE_FR[a.mode];
  // « femmes avec femmes »: a woman customer to a woman agent, when one can take her (else as usual)
  if (a.womenToWomen && item.woman && ok.some((x) => x.cfg.woman)) {
    ok = ok.filter((x) => x.cfg.woman);
    why += ' · cliente → agente';
  }
  if (a.speedFirst && ok.some((x) => x.free)) {
    if (ok.some((x) => !x.free)) why += ' · libre';
    ok = ok.filter((x) => x.free);
  }
  if (a.mode === 'turn') {
    const key = scopeOf(area, a.by, item);
    const st = turns[key] ?? { last: null, n: 0 };
    const order = [...list].sort((x, y) => {
      const ix = cfg.order.indexOf(x.id);
      const iy = cfg.order.indexOf(y.id);
      return (ix < 0 ? 1e6 + x.id : ix) - (iy < 0 ? 1e6 + y.id : iy);
    });
    // an agent ×2 gets two in a row
    const last = ok.find((x) => x.id === st.last);
    if (last && st.n < Math.max(1, last.cfg.weight)) {
      turns[key] = { last: last.id, n: st.n + 1 };
      return { agent: last, why };
    }
    const start = Math.max(-1, order.findIndex((x) => x.id === st.last));
    for (let k = 1; k <= order.length; k++) {
      const c = order[(start + k + order.length) % order.length];
      const hit = ok.find((x) => x.id === c.id);
      if (hit) {
        turns[key] = { last: hit.id, n: 1 };
        return { agent: hit, why };
      }
    }
    return null;
  }
  if (a.mode === 'smart' && o.score) {
    const best = [...ok].sort((x, y) => o.score!(y) - o.score!(x) || x.load - y.load || x.lastAt - y.lastAt)[0];
    return { agent: best, why };
  }
  // moins chargé: the fewest open items, then the one given something the longest ago
  const best = [...ok].sort((x, y) => x.load - y.load || x.lastAt - y.lastAt || x.id - y.id)[0];
  return { agent: best, why };
}

/** The items waiting for an agent, oldest first. */
async function waiting(db: Db, area: Area, ids?: number[]): Promise<Item[]> {
  const where =
    area === 'conf'
      ? `o.agent_id IS NULL AND o.conf_status = ANY($1) AND NOT o.is_exchange AND o.created_at > now() - interval '30 days'`
      : // every parcel on the road with no agent, alerts first (« Dès l'expédition » takes them all, « Sur alerte » the alerts)
        `o.follow_agent_id IS NULL AND o.follow_status = ANY('{shipped,out_for_delivery,failed,alert,in_exchange}'::text[]) AND $1::text[] IS NOT NULL`;
  // (an order an agent has open right now — « Commande suivante », « Alerte suivante » — is his: never given to another)
  const free = `(o.locked_until IS NULL OR o.locked_until < now())`;
  const rows = await db.query(
    `SELECT o.id, o.phone, o.customer_name, o.channel, o.${AGENCY_COL[area]} AS agency, o.route_product_id, o.total, o.wilaya_id, o.follow_status,
            o.${area === 'conf' ? 'conf_manager_id' : 'follow_manager_id'} AS box,
            ARRAY(SELECT DISTINCT i.product_id FROM order_items i WHERE i.order_id = o.id AND i.product_id IS NOT NULL) AS products
       FROM orders o WHERE ${where} AND ${free} ${ids ? 'AND o.id = ANY($2)' : ''} ORDER BY ${area === 'follow' ? "(o.follow_status = 'alert') DESC, " : ''}o.created_at LIMIT 300`,
    ids ? [CONF_TODO, ids] : [CONF_TODO],
  );
  return rows.map((r: any) => ({
    id: num(r.id),
    phone: String(r.phone ?? ''),
    name: String(r.customer_name ?? ''),
    channel: String(r.channel ?? ''),
    agencyId: numOrNull(r.agency),
    productIds: (r.products ?? []).map(num),
    routeProduct: numOrNull(r.route_product_id),
    total: num(r.total),
    wilayaId: numOrNull(r.wilaya_id),
    alert: r.follow_status === 'alert',
    ...(r.box != null ? { box: num(r.box) } : {}),
  }));
}

/**
 * The agent the item should go back to, if he can take it: Confirmation, the agent of the customer's other open order;
 * Suivi, the agent who confirmed it (« à celui qui a confirmé »), else the Suivi agent of the customer's other parcel.
 */
async function prevAgent(db: Db, area: Area, item: Item, a: AssignArea): Promise<number | null> {
  if (area === 'conf') {
    if (!a.sameClient) return null;
    const r = await db.query(`SELECT agent_id FROM orders WHERE phone = $1 AND id <> $2 AND agent_id IS NOT NULL AND conf_status = ANY($3) ORDER BY created_at DESC LIMIT 1`, [item.phone, item.id, CONF_TODO]);
    return numOrNull(r[0]?.agent_id);
  }
  if (a.toConfirmer) {
    const r = await db.query(`SELECT agent_id FROM orders WHERE id = $1`, [item.id]);
    if (r[0]?.agent_id) return numOrNull(r[0].agent_id);
  }
  if (!a.sameClient) return null;
  const r = await db.query(
    `SELECT follow_agent_id FROM orders WHERE phone = $1 AND id <> $2 AND follow_agent_id IS NOT NULL AND follow_status = ANY('{shipped,out_for_delivery,failed,alert,in_exchange}'::text[]) ORDER BY created_at DESC LIMIT 1`,
    [item.phone, item.id],
  );
  return numOrNull(r[0]?.follow_agent_id);
}

/** Gives the item to the agent (only if it still has none) and writes it in the history. */
export async function giveTo(db: Db, area: Area, itemId: number, agentId: number, why: string, manager?: number | null): Promise<boolean> {
  // `manager`: the agent manager whose split gave it (his box) — undefined: the box is left as it is
  const box = area === 'conf' ? 'conf_manager_id' : 'follow_manager_id';
  const setBox = manager === undefined ? '' : `, ${box} = $3`;
  const r = await db.query(
    area === 'conf'
      ? `UPDATE orders SET agent_id = $2${setBox}, assigned_at = now(), updated_at = now() WHERE id = $1 AND agent_id IS NULL AND (locked_until IS NULL OR locked_until < now() OR locked_by = $2) RETURNING id`
      : `UPDATE orders SET follow_agent_id = $2${setBox}, updated_at = now() WHERE id = $1 AND follow_agent_id IS NULL AND (locked_until IS NULL OR locked_until < now() OR locked_by = $2) RETURNING id`,
    manager === undefined ? [itemId, agentId] : [itemId, agentId, manager],
  );
  if (!r[0]) return false;
  await addEvent(db, itemId, null, 'assign', null, String(agentId), `Affectation automatique (${area === 'conf' ? 'confirmation' : 'suivi'}) · ${why}`);
  return true;
}

/**
 * Into an agent manager's box, no agent (the owner, 10 Dec 2026: « when we assign to the agent manager we do not
 * assign him as agent confirmation »): a chef on Manuel keeps it there and gives it himself.
 */
async function giveToManager(db: Db, area: Area, itemId: number, managerId: number, why: string): Promise<boolean> {
  const r = await db.query(
    area === 'conf'
      ? `UPDATE orders SET conf_manager_id = $2, updated_at = now() WHERE id = $1 AND agent_id IS NULL RETURNING id`
      : `UPDATE orders SET follow_manager_id = $2, updated_at = now() WHERE id = $1 AND follow_agent_id IS NULL RETURNING id`,
    [itemId, managerId],
  );
  if (!r[0]) return false;
  await addEvent(db, itemId, null, 'note', null, String(managerId), `Affectation automatique (${area === 'conf' ? 'confirmation' : 'suivi'}) · agent manager · ${why}`);
  return true;
}

/**
 * What an agent not seen for « offlineMin » minutes got automatically and never touched goes back to the queue. « Not
 * seen » is read where his presence is (Agent.seenAt): an agency's agent works in his agency's space, never in the store's
 * — reading the store's account made him « absent » 3 minutes after his last click, the alert went back to the queue and
 * came back to him at once, in a loop (PX1272: 143 times, 30 Nov – 2 Dec 2026). Only an agent with no `seenAt` (none
 * today) is still checked on the store's account.
 */
export async function giveBack(db: Db, area: Area, a: AssignArea, list: Agent[], now: number): Promise<number> {
  const cutoffMs = now - a.offlineMin * 60_000;
  const away = list.filter((x) => !x.online && x.lastAt > 0 && (x.seenAt === undefined || x.seenAt < cutoffMs));
  const gone = away.filter((x) => x.seenAt !== undefined).map((x) => x.id);
  // (no `seenAt`: his account here says whether he is away)
  const unknown = away.filter((x) => x.seenAt === undefined).map((x) => x.id);
  if (!gone.length && !unknown.length) return 0;
  const cutoff = new Date(cutoffMs).toISOString();
  const rows =
    area === 'conf'
      ? await db.query(
          `UPDATE orders o SET agent_id = NULL, assigned_at = NULL, updated_at = now()
            WHERE (o.agent_id = ANY($1)
                   OR (o.agent_id = ANY($3) AND EXISTS (SELECT 1 FROM profiles p WHERE p.id = o.agent_id AND (p.last_seen_at IS NULL OR p.last_seen_at < $2::timestamptz))))
              AND o.conf_status IN ('new', 'to_check') AND o.attempts = 0 AND o.last_call_at IS NULL
              AND EXISTS (SELECT 1 FROM order_events e WHERE e.order_id = o.id AND e.kind = 'assign' AND e.user_id IS NULL AND e.to_value = o.agent_id::text)
              AND NOT EXISTS (SELECT 1 FROM order_events e WHERE e.order_id = o.id AND e.user_id = o.agent_id AND e.at >= o.assigned_at)
            RETURNING o.id`,
          [gone, cutoff, unknown],
        )
      : await db.query(
          `UPDATE orders o SET follow_agent_id = NULL, updated_at = now()
            WHERE (o.follow_agent_id = ANY($1)
                   OR (o.follow_agent_id = ANY($3) AND EXISTS (SELECT 1 FROM profiles p WHERE p.id = o.follow_agent_id AND (p.last_seen_at IS NULL OR p.last_seen_at < $2::timestamptz))))
              AND o.follow_status = 'alert'
              AND EXISTS (SELECT 1 FROM order_events e WHERE e.order_id = o.id AND e.kind = 'assign' AND e.user_id IS NULL AND e.to_value = o.follow_agent_id::text)
              AND NOT EXISTS (SELECT 1 FROM order_events e WHERE e.order_id = o.id AND e.user_id = o.follow_agent_id
                                AND e.at >= (SELECT max(x.at) FROM order_events x WHERE x.order_id = o.id AND x.kind = 'assign'))
            RETURNING o.id`,
          [gone, cutoff, unknown],
        );
  for (const r of rows) await addEvent(db, num(r.id), null, 'note', null, 'event', `Rendue à la file : agent absent depuis plus de ${a.offlineMin} min`);
  return rows.length;
}

// ---------------------------------------------------------------- the owner's other boutiques
/** A boutique of the same owner (each has its own data; a person may have an account in several). */
export interface Sister {
  id: number;
  name: string;
  schema: string;
  current: boolean;
}

/** The boutiques of this store's owner, this one included ([] alone, in the browser preview, or for an agency). */
export async function sisterShops(ctx: Ctx): Promise<Sister[]> {
  const t = ctx.t;
  if (!t || !ctx.shop) return [];
  const rows = await t.platform.query(
    `SELECT s.id, s.name, s.schema_name FROM platform.shops s
      WHERE s.kind = 'store' AND s.status NOT IN ('archived', 'deleted') AND s.owner_account_id IS NOT NULL
        AND s.owner_account_id = (SELECT owner_account_id FROM platform.shops WHERE id = $1) ORDER BY s.id`,
    [ctx.shop.id],
  );
  if (rows.length < 2) return [];
  return rows.map((r: any) => ({ id: num(r.id), name: String(r.name), schema: String(r.schema_name), current: num(r.id) === ctx.shop!.id }));
}

/** Each person's accounts in the other boutiques: e-mail → [shop id, his profile id there, his open items there]. */
async function sisterAccounts(ctx: Ctx, area: Area, sisters: Sister[], emails: string[], excluded: string[]) {
  const out = new Map<string, { shop: number; profile: number; load: number }[]>();
  if (!emails.length) return out;
  for (const sh of sisters) {
    if (sh.current) continue;
    const rows = await ctx
      .t!.shop(sh.schema)
      .query(`SELECT p.id, lower(p.email) AS email, ${loadOf(area)} AS load FROM profiles p WHERE p.active AND lower(p.email) = ANY($1)`, [emails, excluded])
      .catch(() => []);
    for (const r of rows as any[]) out.set(r.email, [...(out.get(r.email) ?? []), { shop: sh.id, profile: num(r.id), load: num(r.load) }]);
  }
  return out;
}

/**
 * Agents who also work in the owner's other boutiques: one maximum for all (their open items there count here), and
 * nothing from this boutique when their « boutiques » leave it out.
 */
export async function withSisters(ctx: Ctx, area: Area, list: Agent[], a: AssignArea, sisters?: Sister[]) {
  const sis = sisters ?? (await sisterShops(ctx));
  const here = sis.find((x) => x.current)?.id;
  const acc = sis.length ? await sisterAccounts(ctx, area, sis, list.map((x) => x.email).filter(Boolean), a.excluded) : new Map();
  for (const x of list) {
    const want = x.cfg.shops;
    x.notHere = !!here && want.length > 0 && !want.includes(here);
    x.elsewhere = (acc.get(x.email) ?? []).filter((o: { shop: number }) => !want.length || want.includes(o.shop)).reduce((n: number, o: { load: number }) => n + o.load, 0);
    x.load += x.elsewhere;
  }
  return { sisters: sis, accounts: acc };
}

/** Gives the items to the agents of `list` under `cfg` (one run); the agents' loads are kept up to date. */
// ---------------------------------------------------------------- chefs d'équipe first (the owner, 9 Dec 2026)
// « The order should be assigned auto to chef d'équipe … then chef d'équipe assign order to his team … auto as well »,
// then « 1 » (Tour de rôle between chefs), and his picture of The Closer: each level gives only to the level right
// under it (directeur → managers → superviseur → agents). Confirmation only. A new order goes to a top chef (no boss)
// in turn — a chef ×2 gets two in a row. Then each chef, by his own split: on Manuel he keeps it and gives it by hand;
// on Tour de rôle / Moins chargé it goes to one of the people right under him — an agent takes it (same rules as the
// shop's split: on line, hours, maximum, channels…), a chef passes it on with his own split. A chef who can take
// nothing now is skipped (on Manuel: not on line; else nobody under him can take it). Levels themselves (who is under
// whom) are the `teams` tree; this only follows it.
export interface ChefGroup {
  chef: { id: number; name: string; online: boolean; weight: number };
  mode: 'manual' | 'turn' | 'load';
  /** his own maximum per agent (« Affectation de mon équipe »; 0: none of his, the area's stays) */
  max?: number;
  /** what waits « à donner » in his box now (« Moins chargé » between managers counts it with his team's) */
  waiting?: number;
  /** his agents right under him */
  agents: Agent[];
  /** the chefs right under him */
  kids: ChefGroup[];
}

/** Every agent in this chef's levels. */
const agentsUnder = (g: ChefGroup): Agent[] => [...g.agents, ...g.kids.flatMap(agentsUnder)];

/**
 * The top chefs of a space, each with his levels, as `list`'s accounts. `teams` and `modes` are the space's (a store's
 * or an agency's); `toHere` turns one of the space's ids into its account in `list` (an agency's people have other ids
 * in a store), `chefs` gives each chef's state there.
 */
export function chefGroupsOf(
  teams: SettingsMap['teams'],
  modes: SettingsMap['chefAssign'],
  list: Agent[],
  chefs: { id: number; name: string; online: boolean }[],
  weights: Record<string, AssignAgent>,
  toHere: (id: number) => number | null = (x) => x,
  maxes: SettingsMap['chefMax'] = {},
): ChefGroup[] {
  const byId = new Map(chefs.map((c) => [c.id, c]));
  const build = (c: { id: number; name: string; online: boolean }, seen: Set<number>): ChefGroup | null => {
    const here = toHere(c.id);
    const mode = modes[String(c.id)] ?? 'manual';
    // a chef with no account here can only pass orders on, never keep them
    if (here === null && mode === 'manual') return null;
    seen.add(c.id);
    const direct = (teams.find((t) => Number(t.managerId) === c.id)?.agentIds ?? []).map(Number);
    const kids: ChefGroup[] = [];
    const agents: Agent[] = [];
    for (const d of direct) {
      if (seen.has(d)) continue;
      const k = byId.get(d);
      if (k) {
        const g = build(k, seen);
        if (g) kids.push(g);
        continue;
      }
      const h = toHere(d);
      const a = h === null ? undefined : list.find((x) => x.id === h);
      if (a) agents.push(a);
    }
    return { chef: { id: here ?? c.id, name: c.name, online: c.online, weight: Math.max(1, weights[String(c.id)]?.weight ?? 1) }, mode, max: Math.max(0, Math.floor(Number(maxes[String(c.id)] ?? 0)) || 0), agents, kids };
  };
  return chefs.filter((c) => bossOf(teams, c.id) === null).map((c) => build(c, new Set())).filter((g): g is ChefGroup => !!g);
}

/** In turn between candidates (×weight: that many in a row), or null. */
function inTurn<T extends { id: number; weight: number }>(all: T[], ok: T[], key: string, turns: SettingsMap['autoAssignTurn'], commit: boolean): T | null {
  if (!ok.length) return null;
  const st = turns[key] ?? { last: null, n: 0 };
  let g = ok.find((x) => x.id === st.last && st.n < x.weight);
  let next = { last: g?.id ?? null, n: st.n + 1 };
  if (!g) {
    const start = all.findIndex((x) => x.id === st.last);
    for (let k = 1; k <= all.length && !g; k++) {
      const c = all[(start + k + all.length) % all.length];
      g = ok.find((x) => x.id === c.id);
    }
    if (!g) return null;
    next = { last: g.id, n: 1 };
  }
  if (commit) turns[key] = next;
  return g;
}

/**
 * Where this chef's split sends the item: an agent under him, or null (he keeps it: Manuel), with the chefs it went
 * through — or undefined: he can take nothing now.
 */
function pickIn(g: ChefGroup, item: Item, cfg: Assign, turns: SettingsMap['autoAssignTurn'], now: number, commit: boolean, area: Area = 'conf'): { agent: Agent | null; holder: number; chef: number; path: string[] } | undefined {
  // (`chef`: the agent manager whose box it goes in — the one who gives to the agent, or keeps it on Manuel)
  if (g.mode === 'manual') return g.chef.online ? { agent: null, holder: g.chef.id, chef: g.chef.id, path: [g.chef.name] } : undefined;
  type C = { id: number; weight: number; load: number; lastAt: number; agent?: Agent; kid?: ChefGroup };
  const all: C[] = [
    ...g.agents.map((a) => ({ id: a.id, weight: Math.max(1, a.cfg.weight ?? 1), load: a.load, lastAt: a.lastAt, agent: a })),
    ...g.kids.map((k) => ({ id: k.chef.id, weight: k.chef.weight, load: agentsUnder(k).reduce((n, a) => n + a.load, 0), lastAt: 0, kid: k })),
  ];
  // his own maximum per agent (the owner, 10 Dec 2026), on top of the area's: one of his people holding that many gets
  // nothing more by his split
  const full = (a: Agent) => !!g.max && a.load >= g.max;
  const ok = all.filter((c) => (c.agent ? !full(c.agent) && cannot(c.agent, item, cfg[area], now) === null : pickIn(c.kid!, item, cfg, turns, now, false, area) !== undefined));
  let pick: C | null = null;
  // (each area keeps its own turns: Confirmation's keys stay as they were)
  if (g.mode === 'turn') pick = inTurn(all, ok, `${area}:chef:${g.chef.id}`, turns, commit);
  // « Moins chargé »: the fewest open items per his part (×2 holds twice as many), as between the managers
  else pick = [...ok].sort((x, y) => x.load / x.weight - y.load / y.weight || x.lastAt - y.lastAt || x.id - y.id)[0] ?? null;
  if (!pick) return undefined;
  if (pick.agent) return { agent: pick.agent, holder: pick.agent.id, chef: g.chef.id, path: [g.chef.name] };
  const r = pickIn(pick.kid!, item, cfg, turns, now, commit, area);
  return r && { ...r, path: [g.chef.name, ...r.path] };
}

/** The top chef for this item in turn, then down his levels: who gets it (an agent, or a chef on Manuel), or null. */
export function pickChef(
  groups: ChefGroup[],
  item: Item,
  cfg: Assign,
  turns: SettingsMap['autoAssignTurn'],
  now: number,
  /** Suivi too (the owner, 9 Dec 2026: « the same for alerts », then « 4 »): an alert goes to a chef first */
  area: Area = 'conf',
): { holder: number; agent: Agent | null; chef: number; why: string } | null {
  const all = groups.map((g) => ({ id: g.chef.id, weight: g.chef.weight, g }));
  const ok = all.filter((x) => pickIn(x.g, item, cfg, turns, now, false, area) !== undefined);
  // « Moins chargé » (the owner, 10 Dec 2026): the manager whose whole team holds the fewest open orders, his box's
  // waiting ones counted — per his weight (×2 takes twice as many); else each in turn
  const load = cfg[area].chefsMode === 'load';
  const top = load ? ([...ok].sort((x, y) => teamLoad(x.g) / x.weight - teamLoad(y.g) / y.weight || x.id - y.id)[0] ?? null) : inTurn(all, ok, `${area}:chefs`, turns, true);
  if (!top) return null;
  const r = pickIn(top.g, item, cfg, turns, now, true, area);
  if (!r) return null;
  return { holder: r.holder, agent: r.agent, chef: r.chef, why: `${load ? 'moins chargé' : 'tour de rôle'} · ${r.path.join(' → ')}` };
}

/** A manager's whole team's open orders, and what waits in his and his chefs' boxes. */
function teamLoad(g: ChefGroup): number {
  return agentsUnder(g).reduce((s, a) => s + a.load, 0) + flatGroups([g]).reduce((s, x) => s + (x.waiting ?? 0), 0);
}

/** Each manager's box: what waits « à donner » there now (« Moins chargé » between managers). */
async function withWaiting(db: Db, area: Area, groups: ChefGroup[]): Promise<ChefGroup[]> {
  const all = flatGroups(groups);
  if (!all.length) return groups;
  const rows = await db.query(
    area === 'conf'
      ? `SELECT conf_manager_id AS m, count(*) AS n FROM orders WHERE conf_manager_id = ANY($1::bigint[]) AND agent_id IS NULL AND conf_status = ANY($2) AND NOT is_exchange AND shipped_at IS NULL GROUP BY 1`
      : `SELECT follow_manager_id AS m, count(*) AS n FROM orders WHERE follow_manager_id = ANY($1::bigint[]) AND follow_agent_id IS NULL AND follow_status = ANY('{shipped,out_for_delivery,failed,alert,in_exchange}'::text[]) GROUP BY 1`,
    area === 'conf' ? [all.map((g) => g.chef.id), CONF_TODO] : [all.map((g) => g.chef.id)],
  );
  const n = new Map<number, number>(rows.map((r: any) => [num(r.m), num(r.n)]));
  for (const g of all) g.waiting = n.get(g.chef.id) ?? 0;
  return groups;
}

/** Every chef's group, at every level (an agent manager's box is split by his own group). */
function flatGroups(gs: ChefGroup[]): ChefGroup[] {
  return gs.flatMap((g) => [g, ...flatGroups(g.kids)]);
}

/** The top chefs of the store's own space and their people (its own orders). */
async function ownChefGroups(db: Db, list: Agent[], cfg: Assign, now: number): Promise<ChefGroup[]> {
  const [teams, modes, maxes] = await Promise.all([getSetting(db, 'teams'), getSetting(db, 'chefAssign'), getSetting(db, 'chefMax')]);
  const rows = await db.query(`SELECT id, name, presence, last_seen_at FROM profiles WHERE active AND 'agent_manager' = ANY(roles) ORDER BY id`);
  const chefs = rows.map((r: any) => ({ id: num(r.id), name: String(r.name), online: isOnline(r, now) }));
  return chefGroupsOf(teams, modes, list, chefs, cfg.agents, undefined, maxes);
}

const isOnline = (r: { last_seen_at?: unknown; presence?: unknown }, now: number) => {
  const seen = r.last_seen_at ? Date.parse(new Date(r.last_seen_at as string).toISOString()) : 0;
  return now - seen < ONLINE_MS && r.presence !== 'idle';
};

async function giveItems(
  ctx: Ctx,
  area: Area,
  items: Item[],
  list: Agent[],
  cfg: Assign,
  turns: SettingsMap['autoAssignTurn'],
  now: number,
  groups?: ChefGroup[],
  /** the agent managers' groups (every level) for what waits in their box; `normal`: the area gives the others too */
  box: { groups?: ChefGroup[]; normal: boolean } = { normal: true },
) {
  const a = cfg[area];
  // what waits in each box, kept true during the run (« Moins chargé » between managers reads it)
  const every = flatGroups([...(groups ?? []), ...(box.groups ?? [])]);
  const moveWaiting = (from: ChefGroup | null, to: number | null) => {
    if (from) from.waiting = Math.max(0, (from.waiting ?? 0) - 1);
    if (to !== null) for (const x of every) if (x.chef.id === to) x.waiting = (x.waiting ?? 0) + 1;
  };
  const score = a.mode === 'smart' ? await smartScorer(ctx.db, area) : undefined;
  const forWomen = new Set(cfg.womenProducts);
  let assigned = 0;
  // the bell: each agent is told of what they got (Suivi: of the parcels on alert only)
  const given = new Map<number, number[]>();
  const parcels = new Map<number, number[]>();
  for (const it of items) {
    // « Sur alerte »: a parcel with no alert waits for one
    if (area === 'follow' && a.when !== 'shipped' && !it.alert) continue;
    it.woman = isWomanName(it.name) || it.productIds.some((p) => forWomen.has(p));
    let pick: { agent: Agent; why: string; chef?: number | null } | null = null;
    // (a box whose manager leads nobody here any more: the item goes the usual way, its box emptied)
    const g = it.box !== undefined ? flatGroups(box.groups ?? []).find((x) => x.chef.id === it.box) : undefined;
    const stale = it.box !== undefined && !g;
    if (g) {
      // waiting « à donner » in an agent manager's box: his own split only (Manuel: he gives it himself)
      if (g.mode === 'manual') continue;
      const r = pickIn(g, it, cfg, turns, now, true, area);
      if (!r) continue;
      if (!r.agent) {
        // a chef under him on Manuel: into that chef's box
        if (r.chef !== it.box && (await giveToManager(ctx.db, area, it.id, r.chef, r.path.join(' → ')))) {
          assigned++;
          moveWaiting(g, r.chef);
        }
        continue;
      }
      pick = { agent: r.agent, why: `agent manager · ${r.path.join(' → ')}`, chef: r.chef };
    } else if (!box.normal) continue;
    const prev = pick ? null : await prevAgent(ctx.db, area, it, a);
    if (pick) {
      // (given from its box above)
    } else if (groups) {
      // chefs first: the customer's other order still goes back to its agent, if he can take it
      const same = prev ? list.find((x) => x.id === prev && cannot(x, it, a, now) === null) : undefined;
      if (same) pick = { agent: same, why: 'même client' };
      else {
        const c = pickChef(groups, it, cfg, turns, now, area);
        if (!c) continue;
        if (!c.agent) {
          // on Manuel, the chef keeps it in his box — never as its agent (the owner, 10 Dec 2026) — and gives it by hand
          if (await giveToManager(ctx.db, area, it.id, c.chef, c.why)) {
            assigned++;
            moveWaiting(null, c.chef);
          }
          continue;
        }
        pick = { agent: c.agent, why: c.why, chef: c.chef };
      }
    } else pick = pickAgent(list, it, area, cfg, turns, now, { prev, score: score ? (x) => score(x, it) : undefined });
    if (!pick) continue;
    // (given by a chef's split: his box holds him; the shop's own way leaves the box as it is — empty: the « Agent
    // manager » column reads the agent's chef from the tree, and an absent agent's order goes back to everyone)
    const chef = pick.chef !== undefined ? pick.chef : stale ? null : undefined;
    if (await giveTo(ctx.db, area, it.id, pick.agent.id, pick.why, chef)) {
      if (g) moveWaiting(g, null);
      pick.agent.load++;
      pick.agent.lastAt = now;
      assigned++;
      if (area === 'conf' || it.alert) given.set(pick.agent.id, [...(given.get(pick.agent.id) ?? []), it.id]);
      else if (it.agencyId !== null) parcels.set(pick.agent.id, [...(parcels.get(pick.agent.id) ?? []), it.id]);
    }
  }
  if (given.size) await tellGiven(ctx, area, given).catch(() => {});
  if (parcels.size) await tellAgencyAssignments(ctx, area, parcels).catch(() => {});
  return assigned;
}

/**
 * A confirmation agency's own « Affectation » for its orders in this store (null: it has none, or it is on Manuel):
 * its settings and its people as the agency sees them (on line in the agency's space), as their accounts in this store.
 */
async function agencyPlan(ctx: Ctx, area: Area, agencyId: number, now: number, boxes = false): Promise<{ cfg: Assign; list: Agent[]; adb: Db; groups?: ChefGroup[]; normal: boolean } | null> {
  const t = ctx.t;
  if (!t) return null;
  const s = await loadShop(t, { id: agencyId }).catch(() => null);
  if (!s || s.kind !== 'agency') return null;
  const adb = t.shop(s.schema);
  const cfg = await getAssign(adb);
  // (on Manuel — or the managers on Manuel — only what waits in an agent manager's box, split by his own way)
  const normal = adminAuto(cfg[area]);
  if (!normal && !boxes) return null;
  const team = await adb.query(`SELECT id, lower(email) AS email, presence, last_seen_at FROM profiles WHERE active AND $1 = ANY(roles)`, [ROLE[area]]);
  const byEmail = new Map<string, any>(team.map((r: any) => [String(r.email), r]));
  const rows = await ctx.db.query(
    `SELECT p.id, p.name, ${personMailSql('p.email')} AS email, p.agency_products, ${loadOf(area)} AS load,
            (SELECT max(e.at) FROM order_events e WHERE e.kind IN ('assign', 'rotate') AND e.user_id IS NULL AND e.to_value = p.id::text AND e.at > now() - interval '2 days') AS last_at
       FROM profiles p WHERE p.active AND p.agency_id = $1 ORDER BY p.id`,
    [agencyId, cfg[area].excluded],
  );
  const list: Agent[] = [];
  for (const r of rows as any[]) {
    const me = byEmail.get(String(r.email));
    if (!me) continue;
    const seen = me.last_seen_at ? Date.parse(new Date(me.last_seen_at).toISOString()) : 0;
    const online = now - seen < ONLINE_MS && me.presence !== 'idle';
    const c = { ...AGENT_DEFAULT, ...(cfg.agents[String(me.id)] ?? {}) };
    list.push({
      id: num(r.id),
      name: String(r.name),
      agencyId,
      agencyProducts: Array.isArray(r.agency_products) ? r.agency_products.map(num) : null,
      presence: String(me.presence ?? ''),
      online,
      free: online && me.presence !== 'call',
      cfg: c,
      email: String(r.email),
      load: num(r.load),
      elsewhere: 0,
      notHere: !!ctx.shop && c.shops.length > 0 && !c.shops.includes(ctx.shop.id),
      lastAt: r.last_at ? Date.parse(new Date(r.last_at).toISOString()) : 0,
      seenAt: seen,
    });
  }
  // the order of the turns: the agency's people, as their accounts here
  const ids = new Map(list.map((x) => [x.email, x.id]));
  const here = (aid: number | null) => (aid ? (ids.get(String(team.find((m: any) => num(m.id) === aid)?.email ?? '')) ?? null) : null);
  const order = cfg.order.map(here).filter((x): x is number => !!x);
  const a = cfg[area];
  // chefs first (the agency's own tree, its own ids; each chef's account here by e-mail)
  let groups: ChefGroup[] | undefined;
  if (a.chefs || boxes) {
    const [teams, modes, maxes] = await Promise.all([getSetting(adb, 'teams'), getSetting(adb, 'chefAssign'), getSetting(adb, 'chefMax')]);
    const ppl = await adb.query(`SELECT id, name, lower(email) AS email, roles, presence, last_seen_at FROM profiles WHERE active`);
    const emailOf = new Map<number, string>(ppl.map((r: any) => [num(r.id), String(r.email)]));
    const acct = new Map<string, number>((rows as any[]).map((r) => [String(r.email), num(r.id)]));
    const toHere = (aid: number) => acct.get(emailOf.get(aid) ?? '') ?? null;
    const chefs = (ppl as any[]).filter((r) => (r.roles as string[]).includes('agent_manager')).map((r) => ({ id: num(r.id), name: String(r.name), online: isOnline(r, now) }));
    groups = chefGroupsOf(teams, modes, list, chefs, cfg.agents, toHere, maxes);
    if (a.chefsMode === 'load') groups = await withWaiting(ctx.db, area, groups);
  }
  return { cfg: { ...cfg, order, [area]: { ...a, rotation: { ...a.rotation, target: here(a.rotation.target) } } }, list, adb, groups, normal };
}

/**
 * Rule 3 of the agent manager's box (the owner, 10 Dec 2026: « when we assign to the agent manager we do not assign
 * him as agent confirmation »), done once per area: the orders still to confirm (the alerts on the road) that an agent
 * manager held as their agent (9–10 Dec 2026, « Assigner un manager » and chefs first on Manuel) move into his box,
 * their agent empty. The store's chefs by their role; an agency's by the agency's roles (its people matched by e-mail).
 */
async function moveHeldByManagers(ctx: Ctx, area: Area): Promise<void> {
  const done = await getSetting(ctx.db, 'managerBoxMoved');
  if (done[area]) return;
  const chefs: number[] = (await ctx.db.query(`SELECT id FROM profiles WHERE agency_id IS NULL AND 'agent_manager' = ANY(roles)`)).map((r: any) => num(r.id));
  const agencies = (await ctx.db.query(`SELECT DISTINCT agency_id FROM profiles WHERE agency_id IS NOT NULL`)).map((r: any) => num(r.agency_id));
  for (const ag of agencies) {
    if (!ctx.t) break;
    const s = await loadShop(ctx.t, { id: ag }).catch(() => null);
    if (!s || s.kind !== 'agency') continue;
    const mails = (await ctx.t.shop(s.schema).query(`SELECT lower(email) AS email FROM profiles WHERE 'agent_manager' = ANY(roles)`)).map((r: any) => String(r.email));
    if (!mails.length) continue;
    const here = await ctx.db.query(`SELECT id FROM profiles WHERE agency_id = $1 AND ${personMailSql()} = ANY($2::text[])`, [ag, mails]);
    chefs.push(...here.map((r: any) => num(r.id)));
  }
  if (chefs.length) {
    if (area === 'conf')
      await ctx.db.query(
        `UPDATE orders SET conf_manager_id = agent_id, agent_id = NULL, assigned_at = NULL, updated_at = now()
          WHERE conf_manager_id IS NULL AND agent_id = ANY($1::bigint[]) AND conf_status = ANY($2) AND NOT is_exchange AND shipped_at IS NULL`,
        [chefs, CONF_TODO],
      );
    else
      await ctx.db.query(
        `UPDATE orders SET follow_manager_id = follow_agent_id, follow_agent_id = NULL, updated_at = now()
          WHERE follow_manager_id IS NULL AND follow_agent_id = ANY($1::bigint[])
            AND follow_status = ANY('{shipped,out_for_delivery,failed,alert,in_exchange}'::text[])`,
        [chefs],
      );
  }
  await setSetting(ctx.db, 'managerBoxMoved', { ...done, [area]: true });
}

/**
 * One run for an area: the store's own orders under the store's settings, an agency's orders under the agency's own
 * (Facturation › Affectation in its space); gives back what absent agents never touched, then gives the waiting items.
 */
export async function runArea(ctx: Ctx, area: Area, ids?: number[], cfgIn?: Assign, only?: { agency: number }) {
  const cfg = cfgIn ?? (await getAssign(ctx.db));
  const a = cfg[area];
  const now = ctx.now();
  // rule 3 (the owner, 10 Dec 2026), once: what a manager held as its agent moves into his box
  if (!ids && !only) await moveHeldByManagers(ctx, area).catch(() => {});
  // then, once: the December orders' empty boxes get the chef they show (the owner, 11 Dec 2026, « From 1 Dec »: the
  // Superviseur is paid by the box); a failure is kept in its setting, tried again at the next run, and never stops
  // the Affectation
  if (!ids && !only) await fillOldBoxes(ctx, area).catch((e) => console.error(`[agent manager] December boxes (${area}) not filled: ${(e as Error)?.message ?? e}`));
  const items = (await waiting(ctx.db, area, ids)).filter((x) => !only || x.agencyId === only.agency);
  let assigned = 0;
  let back = 0;
  let moved = 0;
  // the store's own orders
  const own = items.filter((x) => x.agencyId === null);
  // « chefs first » gives on its own, whatever the shop's way (its turns are between chefs) — Confirmation and, since the
  // owner's « 4 » (9 Dec 2026), Suivi's alerts
  const chefsOn = chefsAuto(a);
  const normal = adminAuto(a);
  // what waits « à donner » in an agent manager's box: his own split gives it, even on Manuel (the owner, 10 Dec 2026)
  const ownBox = own.some((x) => x.box !== undefined);
  if ((normal || ownBox) && !only) {
    const list = (await agentsOf(ctx.db, area, cfg, now)).filter((x) => x.agencyId === null);
    await withSisters(ctx, area, list, a);
    if (normal && !ids) back += await giveBack(ctx.db, area, a, list, now);
    const turns = { ...(await getSetting(ctx.db, 'autoAssignTurn')) };
    if (normal && !ids) moved += await rotate(ctx, area, list, cfg, turns, now, null);
    const groups = chefsOn ? await ownChefGroups(ctx.db, list, cfg, now).then((g) => (a.chefsMode === 'load' ? withWaiting(ctx.db, area, g) : g)) : undefined;
    const boxGroups = ownBox ? (groups ?? (await ownChefGroups(ctx.db, list, cfg, now))) : undefined;
    assigned += await giveItems(ctx, area, own, list, cfg, turns, now, groups, { groups: boxGroups, normal });
    if (a.mode === 'turn' || groups || boxGroups) await setSetting(ctx.db, 'autoAssignTurn', turns);
  }
  // each agency's orders, under the agency's own settings
  const agencies = [...new Set(items.map((x) => x.agencyId).filter((x): x is number => x !== null))];
  if (only && !agencies.includes(only.agency)) agencies.push(only.agency);
  if (!ids && ctx.t && !only) {
    // an agency with nothing waiting may still have to take back what an absent agent never touched
    const more = await ctx.db.query(`SELECT DISTINCT agency_id FROM profiles WHERE active AND agency_id IS NOT NULL`).catch(() => []);
    for (const r of more as any[]) if (!agencies.includes(num(r.agency_id))) agencies.push(num(r.agency_id));
  }
  for (const ag of agencies) {
    const mine = items.filter((x) => x.agencyId === ag);
    const plan = await agencyPlan(ctx, area, ag, now, mine.some((x) => x.box !== undefined)).catch(() => null);
    if (!plan) continue;
    if (plan.normal && !ids) back += await giveBack(ctx.db, area, plan.cfg[area], plan.list, now);
    const turns = { ...(await getSetting(plan.adb, 'autoAssignTurn')) };
    if (plan.normal && !ids) moved += await rotate(ctx, area, plan.list, plan.cfg, turns, now, ag);
    const chefsFirst = chefsAuto(plan.cfg[area]) ? plan.groups : undefined;
    if (mine.length) assigned += await giveItems(ctx, area, mine, plan.list, plan.cfg, turns, now, chefsFirst, { groups: plan.groups, normal: plan.normal });
    if (plan.cfg[area].mode === 'turn' || plan.groups) await setSetting(plan.adb, 'autoAssignTurn', turns);
  }
  if (assigned || back || moved) ctx.emit({ type: 'orders' });
  return { assigned, back, moved, waiting: items.length - assigned };
}

// ---------------------------------------------------------------- rotation (piece B)
/** What its agent did not act on in time, ready to move: the item, who has it and since when. */
interface Overdue extends Item {
  cur: number;
  got: number;
  status: string;
}
const ON_ROAD_ALERT = `o.follow_status = 'alert' AND COALESCE(o.sub_status, '') <> 'alert_traitee'`;
/** what counts as acting on an item: a call, a status, a note, a Suivi outcome */
const ACTED = `('call','conf_status','follow_status','note','sub_status','suivi_motif','edit')`;

/** When an item given at `got` is due to move: `minutes` of the shop's call hours later (the night does not count). */
async function dueAt(db: Db, got: number, minutes: number): Promise<number> {
  return addWorkMinutes(got, minutes, await getSetting(db, 'calls'));
}

/** The items of a scope (the store's own, or one agency's) that waited too long with the same agent. */
async function overdue(db: Db, area: Area, rot: AssignRotation, now: number, agencyId: number | null): Promise<Overdue[]> {
  const cutoff = new Date(now - rot.minutes * 60_000).toISOString();
  // built into SQL: only a whole positive number goes there
  if (agencyId !== null && (!Number.isSafeInteger(agencyId) || agencyId <= 0)) return [];
  const scope = agencyId === null ? `o.${AGENCY_COL[area]} IS NULL` : `o.${AGENCY_COL[area]} = ${agencyId}`;
  const cols = `o.id, o.phone, o.customer_name, o.channel, o.${AGENCY_COL[area]} AS agency, o.route_product_id, o.total, o.wilaya_id, o.conf_status AS status,
    o.${area === 'conf' ? 'conf_manager_id' : 'follow_manager_id'} AS box,
    ARRAY(SELECT DISTINCT i.product_id FROM order_items i WHERE i.order_id = o.id AND i.product_id IS NOT NULL) AS products`;
  const rows =
    area === 'conf'
      ? await db.query(
          `SELECT ${cols}, o.agent_id AS cur, o.assigned_at AS got FROM orders o
            WHERE o.agent_id IS NOT NULL AND NOT o.is_exchange AND o.conf_status = ANY($1) AND o.assigned_at IS NOT NULL AND o.assigned_at < $2
              AND o.created_at > now() - interval '30 days' AND (o.locked_until IS NULL OR o.locked_until < now()) AND ${scope}
              AND ($3::boolean IS NOT TRUE OR NOT EXISTS (SELECT 1 FROM order_events x WHERE x.order_id = o.id AND x.user_id = o.agent_id AND x.at >= o.assigned_at AND x.kind IN ${ACTED}))
            ORDER BY o.assigned_at LIMIT 200`,
          [rot.statuses, cutoff, rot.noCall],
        )
      : await db.query(
          `SELECT ${cols}, o.follow_agent_id AS cur, g.at AS got FROM orders o
            CROSS JOIN LATERAL (SELECT GREATEST(
              (SELECT max(e.at) FROM order_events e WHERE e.order_id = o.id AND e.kind IN ('assign', 'rotate') AND e.to_value = o.follow_agent_id::text),
              (SELECT max(e.at) FROM order_events e WHERE e.order_id = o.id AND e.kind = 'follow_status' AND e.to_value = 'alert')) AS at) g
            WHERE o.follow_agent_id IS NOT NULL AND ${ON_ROAD_ALERT} AND g.at IS NOT NULL AND g.at < $1
              AND (o.locked_until IS NULL OR o.locked_until < now()) AND ${scope}
              AND ($2::boolean IS NOT TRUE OR NOT EXISTS (SELECT 1 FROM order_events x WHERE x.order_id = o.id AND x.user_id = o.follow_agent_id AND x.at > g.at AND x.kind IN ${ACTED}))
            ORDER BY g.at LIMIT 200`,
          [cutoff, rot.noCall],
        );
  const calls = await getSetting(db, 'calls');
  return rows
    .map((r: any) => ({
      id: num(r.id),
      phone: String(r.phone ?? ''),
      name: String(r.customer_name ?? ''),
      channel: String(r.channel ?? ''),
      agencyId: numOrNull(r.agency),
      productIds: (r.products ?? []).map(num),
      routeProduct: numOrNull(r.route_product_id),
      total: num(r.total),
      wilayaId: numOrNull(r.wilaya_id),
      cur: num(r.cur),
      got: Date.parse(new Date(r.got).toISOString()),
      status: String(r.status ?? ''),
      ...(r.box != null ? { box: num(r.box) } : {}),
    }))
    // (the clock time above is the first sieve; what counts is the time inside the call hours)
    .filter((x: Overdue) => addWorkMinutes(x.got, rot.minutes, calls) <= now);
}

/**
 * The supervisors on line who may get an item after its moves: the agent's own team manager first, then the agent
 * managers of the scope (an agency's: its people with the role, as their accounts in this store).
 */
async function leadsFor(ctx: Ctx, cur: number, agencyId: number | null, now: number): Promise<number[]> {
  const since = new Date(now - ONLINE_MS).toISOString();
  const seen = `p.last_seen_at > $1::timestamptz AND COALESCE(p.presence, '') <> 'idle'`;
  if (agencyId === null) {
    const rows = await ctx.db.query(`SELECT p.id FROM profiles p WHERE p.active AND p.agency_id IS NULL AND 'agent_manager' = ANY(p.roles) AND ${seen} ORDER BY p.id`, [since]);
    const ids = rows.map((r: any) => num(r.id));
    const team = (await getSetting(ctx.db, 'teams')).find((t) => t.agentIds.includes(cur));
    const mgr = team?.managerId ?? null;
    return mgr && ids.includes(mgr) ? [mgr, ...ids.filter((x) => x !== mgr)] : ids;
  }
  if (!ctx.t) return [];
  const s = await loadShop(ctx.t, { id: agencyId }).catch(() => null);
  if (!s) return [];
  const leads = await ctx.t.shop(s.schema).query(`SELECT p.id, lower(p.email) AS email FROM profiles p WHERE p.active AND 'agent_manager' = ANY(p.roles) AND ${seen}`, [since]);
  if (!leads.length) return [];
  const rows = await ctx.db.query(`SELECT id FROM profiles WHERE active AND agency_id = $1 AND (agency_profile_id = ANY($2) OR lower(email) = ANY($3)) ORDER BY id`, [
    agencyId,
    leads.map((l: any) => num(l.id)),
    leads.map((l: any) => String(l.email)),
  ]);
  return rows.map((r: any) => num(r.id));
}

/**
 * Rotation of a scope: each item its agent did not act on in time goes to another one — never back to someone who had
 * it, to a supervisor after `toLeadAfter` moves (then it stays with him), to the chosen agent or by the split; an item
 * open on someone's screen (locked) waits; with nobody to take it, it stays where it is.
 */
async function rotate(ctx: Ctx, area: Area, list: Agent[], cfg: Assign, turns: SettingsMap['autoAssignTurn'], now: number, agencyId: number | null): Promise<number> {
  const rot = cfg[area].rotation;
  if (!rot?.on) return 0;
  let moved = 0;
  const late = await overdue(ctx.db, area, rot, now, agencyId);
  if (!late.length) return 0;
  const score = cfg[area].mode === 'smart' ? await smartScorer(ctx.db, area) : undefined;
  const forWomen = new Set(cfg.womenProducts);
  const setStatus = area === 'conf' && rot.setStatus && (CONF_TODO as string[]).includes(rot.setStatus) ? rot.setStatus : '';
  const given = new Map<number, number[]>();
  const taken = new Map<number, { id: number; to: number | null }[]>();
  // an order in an agent manager's box turns inside his team only (the owner, 10 Dec 2026: he gives to his own agents)
  const teams = new Map<number, Set<number>>();
  for (const it of late) {
    it.woman = isWomanName(it.name) || it.productIds.some((p) => forWomen.has(p));
    let pool = list;
    if (it.box !== undefined) {
      if (!teams.has(it.box)) teams.set(it.box, new Set(await managerTeam(ctx, it.box).catch(() => [it.box!])));
      const team = teams.get(it.box)!;
      pool = list.filter((x) => team.has(x.id));
    }
    const hist = await ctx.db.query(`SELECT from_value, to_value, data FROM order_events WHERE order_id = $1 AND kind = 'rotate' AND data->>'area' = $2`, [it.id, area]);
    // with a supervisor already, or moved many times: it stays
    if (hist.some((h: any) => h.data?.lead) || hist.length >= 10) continue;
    const tried = new Set<number>([it.cur, ...hist.flatMap((h: any) => [num(h.from_value), num(h.to_value)])]);
    let to: number | null = null;
    let why = '';
    let lead = false;
    if (rot.toLeadAfter > 0 && hist.length >= rot.toLeadAfter) {
      const l = (await leadsFor(ctx, it.cur, agencyId, now)).find((x) => x !== it.cur);
      if (l) {
        to = l;
        lead = true;
        why = 'superviseur';
      }
    }
    if (to === null && rot.target && !tried.has(rot.target)) {
      const a = pool.find((x) => x.id === rot.target);
      if (a && cannot(a, it, cfg[area], now) === null) {
        to = a.id;
        why = 'agent choisi';
      }
    }
    if (to === null) {
      const pick = pickAgent(pool, it, area, cfg, turns, now, { skip: [...tried], score: score ? (x) => score(x, it) : undefined });
      if (pick) {
        to = pick.agent.id;
        why = pick.why;
      }
    }
    if (to === null) continue;
    const r =
      area === 'conf'
        ? await ctx.db.query(
            `UPDATE orders SET agent_id = $3, assigned_at = now(), conf_status = CASE WHEN $4 <> '' THEN $4 ELSE conf_status END, updated_at = now(), version = version + 1
              WHERE id = $1 AND agent_id = $2 AND (locked_until IS NULL OR locked_until < now()) RETURNING id`,
            [it.id, it.cur, to, setStatus],
          )
        : await ctx.db.query(
            `UPDATE orders SET follow_agent_id = $3, updated_at = now(), version = version + 1
              WHERE id = $1 AND follow_agent_id = $2 AND (locked_until IS NULL OR locked_until < now()) RETURNING id`,
            [it.id, it.cur, to],
          );
    if (!r[0]) continue;
    const how = rot.noCall ? 'sans action' : 'sans avancer';
    await addEvent(ctx.db, it.id, null, 'rotate', String(it.cur), String(to), `Rotation (${area === 'conf' ? 'confirmation' : 'suivi'}) · ${rot.minutes} min ${how} · ${why}`, { area, lead });
    if (setStatus && setStatus !== it.status) await addEvent(ctx.db, it.id, null, 'conf_status', it.status, setStatus, 'Rotation');
    const from = list.find((x) => x.id === it.cur);
    if (from) from.load = Math.max(0, from.load - 1);
    const dest = list.find((x) => x.id === to);
    if (dest) {
      dest.load++;
      dest.lastAt = now;
    }
    moved++;
    given.set(to, [...(given.get(to) ?? []), it.id]);
    taken.set(it.cur, [...(taken.get(it.cur) ?? []), { id: it.id, to }]);
  }
  // the bell: the new agent has it, the old one is told it went to someone else
  if (given.size) await tellGiven(ctx, area, given, { rotation: true }).catch(() => {});
  if (taken.size) await tellTaken(ctx, taken, { rotation: true, area }).catch(() => {});
  return moved;
}

/**
 * When each item will move if nobody acts (the countdown on the order): the store's own rotation, or its agency's.
 * Items that will not move (rotation off, the status not in it, the agent already acted, with a supervisor) are absent.
 */
export async function rotateTimes(ctx: Ctx, area: Area, ids: number[]): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  if (!ids.length) return out;
  const rows =
    area === 'conf'
      ? await ctx.db.query(
          `SELECT o.id, o.agent_id AS cur, o.assigned_at AS got, o.conf_status AS status, o.conf_agency_id AS agency,
                  EXISTS (SELECT 1 FROM order_events x WHERE x.order_id = o.id AND x.user_id = o.agent_id AND x.at >= o.assigned_at AND x.kind IN ${ACTED}) AS acted,
                  EXISTS (SELECT 1 FROM order_events x WHERE x.order_id = o.id AND x.kind = 'rotate' AND x.data->>'area' = 'conf' AND (x.data->>'lead')::boolean) AS with_lead
             FROM orders o WHERE o.id = ANY($1) AND o.agent_id IS NOT NULL AND o.assigned_at IS NOT NULL`,
          [ids],
        )
      : await ctx.db.query(
          `SELECT o.id, o.follow_agent_id AS cur, g.at AS got, 'alert' AS status, o.follow_agency_id AS agency,
                  EXISTS (SELECT 1 FROM order_events x WHERE x.order_id = o.id AND x.user_id = o.follow_agent_id AND x.at > g.at AND x.kind IN ${ACTED}) AS acted,
                  EXISTS (SELECT 1 FROM order_events x WHERE x.order_id = o.id AND x.kind = 'rotate' AND x.data->>'area' = 'follow' AND (x.data->>'lead')::boolean) AS with_lead
             FROM orders o CROSS JOIN LATERAL (SELECT GREATEST(
              (SELECT max(e.at) FROM order_events e WHERE e.order_id = o.id AND e.kind IN ('assign', 'rotate') AND e.to_value = o.follow_agent_id::text),
              (SELECT max(e.at) FROM order_events e WHERE e.order_id = o.id AND e.kind = 'follow_status' AND e.to_value = 'alert')) AS at) g
            WHERE o.id = ANY($1) AND o.follow_agent_id IS NOT NULL AND ${ON_ROAD_ALERT} AND g.at IS NOT NULL`,
          [ids],
        );
  const cfgs = new Map<string, Assign | null>();
  const cfgOf = async (agency: number | null) => {
    const k = String(agency);
    if (!cfgs.has(k)) {
      if (agency === null) cfgs.set(k, await getAssign(ctx.db));
      else {
        const s = ctx.t ? await loadShop(ctx.t, { id: agency }).catch(() => null) : null;
        cfgs.set(k, s ? await getAssign(ctx.t!.shop(s.schema)) : null);
      }
    }
    return cfgs.get(k)!;
  };
  for (const r of rows as any[]) {
    const cfg = await cfgOf(numOrNull(r.agency));
    const rot = cfg?.[area].rotation;
    if (!cfg || !rot?.on || cfg[area].mode === 'manual' || r.with_lead) continue;
    if (area === 'conf' && !(rot.statuses as string[]).includes(String(r.status))) continue;
    if (rot.noCall && r.acted) continue;
    out.set(num(r.id), await dueAt(ctx.db, Date.parse(new Date(r.got).toISOString()), rot.minutes));
  }
  return out;
}

/** « Smart »: filled in by assignsmart.ts (piece C); until then the least busy. */
export let smartScorer = async (_db: Db, _area: Area): Promise<(a: Agent, item: Item) => number> => (a) => -a.load;
export function setSmartScorer(f: typeof smartScorer) {
  smartScorer = f;
}

/** Right after an order is created: its agent at once (the job every minute does the rest). */
export async function assignNow(ctx: Ctx, area: Area, id: number) {
  try {
    return await runArea(ctx, area, [id]);
  } catch {
    return null;
  }
}

/** An agent's « boutiques » are the same everywhere: written in his account of each of the owner's boutiques. */
async function shareShops(ctx: Ctx, agents: Record<string, AssignAgent>) {
  const sis = (await sisterShops(ctx)).filter((x) => !x.current);
  const ids = Object.keys(agents).map(Number);
  if (!sis.length || !ids.length) return;
  const rows = await ctx.db.query('SELECT id, lower(email) AS email FROM profiles WHERE id = ANY($1)', [ids]);
  const byEmail = new Map<string, number[]>(rows.map((r: any) => [String(r.email), agents[String(r.id)].shops]));
  for (const sh of sis) {
    const db = ctx.t!.shop(sh.schema);
    const there = await db.query('SELECT id, lower(email) AS email FROM profiles WHERE lower(email) = ANY($1)', [[...byEmail.keys()]]).catch(() => []);
    if (!there.length) continue;
    const cur = await getSetting(db, 'autoAssign');
    const next = { ...cur, agents: { ...(cur.agents ?? {}) } };
    for (const r of there as any[]) next.agents[String(r.id)] = { ...AGENT_DEFAULT, ...(next.agents[String(r.id)] ?? {}), shops: byEmail.get(String(r.email)) ?? [] };
    await setSetting(db, 'autoAssign', next);
  }
}

/** Settings to save: a screen that did not send the rotation keeps the one already saved. */
export async function withRotation<T extends { conf: { rotation?: unknown }; follow: { rotation?: unknown } }>(db: Db, i: T): Promise<Assign> {
  const cur = await getAssign(db);
  return { ...i, conf: { ...i.conf, rotation: i.conf.rotation ?? cur.conf.rotation }, follow: { ...i.follow, rotation: i.follow.rotation ?? cur.follow.rotation } } as unknown as Assign;
}

export const AreaIn = z.object({
  mode: z.enum(['manual', 'turn', 'load', 'smart']),
  by: z.enum(['all', 'channel', 'product']),
  excluded: z.array(z.string().max(40)).max(40),
  max: z.number().int().min(0).max(ADMIN_LIMITS.assign.maxPerAgent),
  offlineMin: z.number().int().min(ADMIN_LIMITS.assign.offlineMin).max(ADMIN_LIMITS.assign.offlineMax),
  sameClient: z.boolean(),
  respectAccess: z.boolean(),
  hideHistory: z.boolean(),
  speedFirst: z.boolean(),
  womenToWomen: z.boolean().default(false),
  when: z.enum(['alert', 'shipped']).default('alert'),
  toConfirmer: z.boolean().default(false),
  chefs: z.boolean().default(false),
  chefsMode: z.enum(['manual', 'turn', 'load']).default('turn'),
  rotation: z
    .object({
      on: z.boolean(),
      // only « à traiter » statuses: a confirmed or cancelled order never moves, and a move never confirms or cancels
      statuses: z
        .array(z.enum(CONF_STATUSES))
        .max(20)
        .transform((a) => a.filter((x) => CONF_TODO.includes(x))),
      minutes: z.number().int().min(ADMIN_LIMITS.assign.rotationMinutesMin).max(ADMIN_LIMITS.assign.rotationMinutesMax),
      noCall: z.boolean(),
      toLeadAfter: z.number().int().min(0).max(ADMIN_LIMITS.assign.toLeadAfterMax),
      setStatus: z.union([z.literal(''), z.enum(CONF_STATUSES)]).transform((x) => (x && CONF_TODO.includes(x) ? x : '')),
      target: z.number().int().positive().nullable(),
    })
    .optional(),
});
export const AgentIn = z.object({
  out: z.boolean(),
  weight: z.number().int().min(1).max(3),
  channels: z.array(z.string().max(30)).max(20),
  products: z.array(z.number().int().positive()).max(200),
  from: z.number().min(0).max(24).nullable(),
  to: z.number().min(0).max(24).nullable(),
  langs: z.array(z.string().max(10)).max(5),
  senior: z.boolean(),
  shops: z.array(z.number().int().positive()).max(50).default([]),
  woman: z.boolean().default(false),
});

/** Administrators, and the roles or people given it « en plus » (Utilisateurs › Rôles: « Affectation »). */
/** Whose split: the chef himself (a chef d'équipe), or — for the Affectation's people — the chef named. */
/**
 * In an agency's space: each of its people's open items in every store it works for, by e-mail (its own space holds no
 * orders). Null in a store.
 */
async function agencyLoads(ctx: Ctx, area: Area, excluded: string[]): Promise<Map<string, number> | null> {
  if (ctx.shop?.kind !== 'agency' || !ctx.t) return null;
  const out = new Map<string, number>();
  const stores = await ctx.t.platform.query(
    `SELECT s.schema_name AS schema FROM platform.agency_links l JOIN platform.shops s ON s.id = l.store_id
      WHERE l.agency_id = $1 AND l.status = 'active' AND s.status NOT IN ('archived', 'deleted')`,
    [ctx.shop.id],
  );
  for (const st of stores as any[]) {
    try {
      const rows = await ctx.t.shop(String(st.schema)).query(`SELECT ${personMailSql('p.email')} AS email, ${loadOf(area)} AS load FROM profiles p WHERE p.active AND p.agency_id = $1`, [ctx.shop.id, excluded]);
      for (const r of rows as any[]) out.set(String(r.email), (out.get(String(r.email)) ?? 0) + num(r.load));
    } catch {
      // a store being moved or repaired: counted next time
    }
  }
  return out;
}

async function chefFor(ctx: Ctx, asked: number | null): Promise<number> {
  const me = Number(ctx.session.profile.id);
  if (asked !== null && asked !== me) {
    await needAffect(ctx);
    return asked;
  }
  if (!(ctx.session.roles as string[]).includes('agent_manager')) throw forbidden('Réservé aux chefs d’équipe');
  return me;
}

async function needAffect(ctx: Ctx) {
  if (!(await can(ctx, 'x:affect'))) throw forbidden('Seul l’administrateur (ou une personne qu’il a choisie) règle l’affectation');
}

export const assignProcs = {
  /** The settings and every agent of both areas with their state now (on line, open items, his own settings). */
  'assign.get': proc(null, z.object({}), async (ctx) => {
    await needAffect(ctx);
    const cfg = await getAssign(ctx.db);
    const now = ctx.now();
    const [conf, follow] = await Promise.all([agentsOf(ctx.db, 'conf', cfg, now), agentsOf(ctx.db, 'follow', cfg, now)]);
    const sisters = await sisterShops(ctx);
    const sc = await withSisters(ctx, 'conf', conf, cfg.conf, sisters);
    const sf = await withSisters(ctx, 'follow', follow, cfg.follow, sisters);
    const here = sisters.find((x) => x.current)?.id;
    const shopsOf = (x: Agent) => (here ? [here, ...[...(sc.accounts.get(x.email) ?? []), ...(sf.accounts.get(x.email) ?? [])].map((o) => o.shop)] : []);
    const waitingNow = {
      conf: num((await ctx.db.query(`SELECT count(*)::int AS n FROM orders WHERE agent_id IS NULL AND conf_status = ANY($1) AND NOT is_exchange AND created_at > now() - interval '30 days'`, [CONF_TODO]))[0]?.n),
      follow: num((await ctx.db.query(`SELECT count(*)::int AS n FROM orders WHERE follow_agent_id IS NULL AND follow_status = ANY($1)`, [cfg.follow.when === 'shipped' ? [...FOLLOW_ON_ROAD] : ['alert']]))[0]?.n),
    };
    const pub = (x: Agent) => ({ id: x.id, name: x.name, online: x.online, free: x.free, presence: x.presence, load: x.load, agency: x.agencyId !== null, inHours: inHours(x.cfg, now), elsewhere: x.elsewhere, shops: [...new Set(shopsOf(x))] });
    return { cfg, conf: conf.map(pub), follow: follow.map(pub), waiting: waitingNow, shops: sisters.map((x) => ({ id: x.id, name: x.name, current: x.current })) };
  }),

  'assign.set': proc(
    null,
    z.object({ conf: AreaIn, follow: AreaIn, agents: z.record(z.string(), AgentIn), order: z.array(z.number().int().positive()).max(500), womenProducts: z.array(z.number().int().positive()).max(500).default([]) }),
    async (ctx, i) => {
      await needAffect(ctx);
      for (const [k, v] of Object.entries(i.agents)) if (v.from !== null && v.to !== null && v.from === v.to) throw bad(`Agent ${k} : l’heure de début et de fin sont pareilles`);
      await setSetting(ctx.db, 'autoAssign', await withRotation(ctx.db, i), ctx.session.profile.id);
      await shareShops(ctx, i.agents);
      return { ok: true };
    },
  ),

  /**
   * A chef d'équipe's own split (Confirmation › Réglages › « Affectation de mon équipe »; the owner, 9 Dec 2026): how the
   * orders he gets go to his people, and who of them is in or out of the split. The chef for himself; the administrator
   * (or whom he chose for the Affectation) for any chef. Works in a store and in an agency's space alike.
   */
  'assign.chef.get': proc(null, z.object({ chefId: z.number().int().positive().nullable().default(null) }), async (ctx, i) => {
    const chefId = await chefFor(ctx, i.chefId);
    const [cfg, teams, modes, maxes] = await Promise.all([getAssign(ctx.db), getSetting(ctx.db, 'teams'), getSetting(ctx.db, 'chefAssign'), getSetting(ctx.db, 'chefMax')]);
    const now = ctx.now();
    // the people right under him: his split gives only to them (a chef there passes it on with his own split)
    const tree = (teams.find((t) => Number(t.managerId) === chefId)?.agentIds ?? []).map(Number);
    const rows = tree.length
      ? await ctx.db.query(
          `SELECT p.id, p.name, lower(p.email) AS email, p.presence, p.last_seen_at, 'confirmation' = ANY(p.roles) AS conf, 'suivi' = ANY(p.roles) AS follow, 'agent_manager' = ANY(p.roles) AS chef, ${loadOf('conf')} AS load FROM profiles p WHERE p.active AND p.id = ANY($1) ORDER BY p.name`,
          [tree, cfg.conf.excluded],
        )
      : [];
    // (an agency's people: their orders are in the stores it works for)
    const loads = tree.length ? await agencyLoads(ctx, 'conf', cfg.conf.excluded) : null;
    return {
      chefId,
      on: !!cfg.conf.chefs || !!cfg.follow.chefs,
      top: bossOf(teams, chefId) === null,
      mode: modes[String(chefId)] ?? 'manual',
      // his own maximum per agent (0: none of his) and the area's, which stays (the smaller one counts)
      max: Math.max(0, Number(maxes[String(chefId)] ?? 0) || 0),
      areaMax: cfg.conf.max,
      // the pay plans: only with the pay access the admin gives (Paie et tarifs › Accès; the owner, 7 Dec 2026) — his
      // screen then reads and changes them with the pay's own actions (pay.board / pay.assign check it again)
      canPay: payIsOn(ctx.shop) && (await canManagePay(ctx)),
      people: rows
        .filter((r: any) => r.conf || r.follow || r.chef)
        .map((r: any) => {
          const c = { ...AGENT_DEFAULT, ...(cfg.agents[String(r.id)] ?? {}) };
          return {
            id: num(r.id),
            name: String(r.name),
            chef: !!r.chef,
            conf: !!r.conf,
            follow: !!r.follow,
            online: isOnline(r, now),
            load: loads ? (loads.get(String(r.email)) ?? 0) : num(r.load),
            out: !!c.out,
            // his hours and his part, the same ones as the admin's Affectation › Agents (one place)
            from: c.from,
            to: c.to,
            weight: Math.max(1, c.weight ?? 1),
            inHours: inHours(c, now),
          };
        }),
    };
  }),

  'assign.chef.set': proc(
    null,
    z.object({
      chefId: z.number().int().positive().nullable().default(null),
      mode: z.enum(['manual', 'turn', 'load']),
      out: z.array(z.number().int().positive()).max(500),
      // his own maximum per agent (0: none of his); not sent: unchanged
      max: z.number().int().min(0).max(ADMIN_LIMITS.assign.maxPerAgent).optional(),
      // his people's hours and part (the owner, 10 Dec 2026: « hours work for each of his team »); not sent: unchanged
      people: z
        .record(z.string(), z.object({ from: z.number().int().min(0).max(24).nullable(), to: z.number().int().min(0).max(24).nullable(), weight: z.number().int().min(1).max(3) }))
        .optional(),
    }),
    async (ctx, i) => {
      const chefId = await chefFor(ctx, i.chefId);
      const teams = await getSetting(ctx.db, 'teams');
      const tree = new Set((teams.find((t) => Number(t.managerId) === chefId)?.agentIds ?? []).map(Number));
      // hours and parts: his own people only, and hours that make sense
      for (const [k, v] of Object.entries(i.people ?? {})) {
        if (!tree.has(Number(k))) throw forbidden('Seulement les personnes juste sous vous');
        if ((v.from === null) !== (v.to === null)) throw bad('Choisissez le début et la fin des heures');
        if (v.from !== null && v.from === v.to) throw bad('L’heure de début et de fin sont pareilles');
      }
      const modes = { ...(await getSetting(ctx.db, 'chefAssign')), [String(chefId)]: i.mode };
      await setSetting(ctx.db, 'chefAssign', modes, ctx.session.profile.id);
      if (i.max !== undefined) await setSetting(ctx.db, 'chefMax', { ...(await getSetting(ctx.db, 'chefMax')), [String(chefId)]: i.max }, ctx.session.profile.id);
      // in or out of the split, hours, part: only his own people
      const cfg = await getSetting(ctx.db, 'autoAssign');
      const agents = { ...(cfg.agents ?? {}) };
      for (const id of tree) {
        const k = String(id);
        const out = i.out.includes(id);
        if (!!agents[k]?.out !== out) agents[k] = { ...AGENT_DEFAULT, ...(agents[k] ?? {}), out };
        const p = i.people?.[k];
        if (p) agents[k] = { ...AGENT_DEFAULT, ...(agents[k] ?? {}), from: p.from, to: p.to, weight: p.weight };
      }
      await setSetting(ctx.db, 'autoAssign', { ...cfg, agents }, ctx.session.profile.id);
      return { ok: true };
    },
  ),

  /** « Répartir maintenant », and the job every minute: both areas. */
  'assign.run': proc(null, z.object({}), async (ctx) => {
    await needAffect(ctx);
    const cfg = await getAssign(ctx.db);
    return { conf: await runArea(ctx, 'conf', undefined, cfg), follow: await runArea(ctx, 'follow', undefined, cfg) };
  }),
};
