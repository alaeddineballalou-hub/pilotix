// « Agent manager » of an order (the owner, 9 Dec 2026, design 1: « we affect the order to the agent manager and he
// affects it to his agent de confirmation, and the same for alerts »). The tables show two columns: « Agent manager »
// and « Agent confirmation » (Suivi: « Agent manager » and « Agent suivi »).
//
// Two boxes, two assignments (the owner, 10 Dec 2026: « when we assign to the agent manager we do not assign him as
// agent confirmation »): the manager is stored in his own box (orders.conf_manager_id, follow_manager_id), the agent in
// his (agent_id, follow_agent_id). His three rules:
//  1. a new manager keeps the order's agent when he is in the manager's team, else the order waits « à donner »;
//  2. an agent given an order straight away brings his chef into the manager box (chefOf);
//  3. orders a manager held as their agent before (9–10 Dec 2026) move into his box, their agent empty (assign.ts).
// An order with nothing in its manager box (before 10 Dec 2026) still shows one, read from the team tree: held by a
// chef himself = he is its manager and it waits « à donner »; held by an agent = his chef.
// An agency's orders read the agency's own tree and roles: its people have other ids in a store (one e-mail each).
// On the store's side an agency's order shows the agency only, never its people (owner's rule, 26 Nov 2026).
import { type Db, num } from '../db';
import type { Ctx } from '../rpc';
import { getSetting } from '../settings';
import { loadShop } from '../platform/shops';
import { agencyOf, chefTree } from './agencyscope';
import { bossOf, treeOf } from './teamtree';

export interface ManagerOf {
  /** the manager's account in this store (null: none here) */
  id: number | null;
  name: string;
  /** the person is the manager himself: the order waits for him to give it to an agent */
  self: boolean;
}

const rolesOf = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : String(v ?? '').replace(/[{}]/g, '').split(',').filter(Boolean));

/** A confirmation agency's own database, from a store (null: not reachable here). */
async function agencyDb(ctx: Ctx, agencyId: number): Promise<Db | null> {
  const t = ctx.t;
  if (!t) return null;
  const s = await loadShop(t, { id: agencyId }).catch(() => null);
  return s && s.kind === 'agency' ? t.shop(s.schema) : null;
}

/** The agent manager of each of these people (this store's ids): themselves when they are a chef d'équipe, else their chef. */
export async function managersOf(ctx: Ctx, ids: readonly (number | null | undefined)[]): Promise<Map<number, ManagerOf>> {
  const out = new Map<number, ManagerOf>();
  const want = [...new Set(ids.filter((x): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x > 0))];
  if (!want.length) return out;
  const people = await ctx.db.query(`SELECT id, name, roles, agency_id, lower(email) AS email FROM profiles WHERE id = ANY($1::bigint[])`, [want]);
  // the store's own team: its tree and its chefs
  const own = people.filter((p: any) => p.agency_id == null);
  if (own.length) {
    const teams = await getSetting(ctx.db, 'teams');
    const bosses = new Map<number, number>();
    for (const p of own as any[]) {
      const id = num(p.id);
      if (rolesOf(p.roles).includes('agent_manager')) out.set(id, { id, name: String(p.name), self: true });
      else {
        const b = bossOf(teams, id);
        if (b) bosses.set(id, Number(b));
      }
    }
    if (bosses.size) {
      const rows = await ctx.db.query('SELECT id, name FROM profiles WHERE id = ANY($1::bigint[])', [[...new Set(bosses.values())]]);
      const names = new Map<number, string>(rows.map((r: any) => [num(r.id), String(r.name)]));
      for (const [id, b] of bosses) if (names.has(b)) out.set(id, { id: b, name: names.get(b)!, self: false });
    }
  }
  // an agency's people: the agency's tree and roles, matched by e-mail
  const byAgency = new Map<number, any[]>();
  for (const p of people as any[]) if (p.agency_id != null) byAgency.set(num(p.agency_id), [...(byAgency.get(num(p.agency_id)) ?? []), p]);
  for (const [agencyId, list] of byAgency) {
    const adb = await agencyDb(ctx, agencyId);
    if (!adb) continue;
    const [teams, crew] = await Promise.all([getSetting(adb, 'teams'), adb.query('SELECT id, name, roles, lower(email) AS email FROM profiles')]);
    const byEmail = new Map<string, any>(crew.map((r: any) => [String(r.email), r]));
    const byId = new Map<number, any>(crew.map((r: any) => [num(r.id), r]));
    const found = new Map<number, any>();
    for (const p of list) {
      const a = byEmail.get(String(p.email));
      if (!a) continue;
      const id = num(p.id);
      if (rolesOf(a.roles).includes('agent_manager')) {
        out.set(id, { id, name: String(p.name), self: true });
        continue;
      }
      const b = bossOf(teams, num(a.id));
      const boss = b ? byId.get(Number(b)) : undefined;
      if (boss) found.set(id, boss);
    }
    if (!found.size) continue;
    // the chefs' own accounts in this store
    const mails = [...new Set([...found.values()].map((b) => String(b.email)))];
    const acc = await ctx.db.query('SELECT id, lower(email) AS email FROM profiles WHERE agency_id = $1 AND lower(email) = ANY($2::text[])', [agencyId, mails]);
    const accOf = new Map<string, number>(acc.map((r: any) => [String(r.email), num(r.id)]));
    for (const [id, boss] of found) out.set(id, { id: accOf.get(String(boss.email)) ?? null, name: String(boss.name), self: false });
  }
  return out;
}

/**
 * Confirmation's rows with their « Agent manager »: `managerName` (its box, or read from the tree for an order with an
 * empty box) and `agentIsManager` (an older order whose agent is a manager: it waits « à donner »).
 */
export async function withConfManagers<T extends { agentId: number | null; confAgencyId?: number | null; confManagerId?: number | null; confManagerName?: string | null }>(ctx: Ctx, rows: T[]): Promise<(T & { managerName: string | null; agentIsManager: boolean })[]> {
  const storeSide = agencyOf(ctx) === null;
  // the store's side never reads an agency's people
  const hidden = (r: T) => storeSide && r.confAgencyId != null;
  const old = (r: T) => !hidden(r) && r.confManagerId == null && r.agentId !== null;
  const m = await managersOf(ctx, rows.filter(old).map((r) => r.agentId));
  return rows.map((r) => {
    if (hidden(r)) return { ...r, managerName: null, agentIsManager: false };
    if (r.confManagerId != null) return { ...r, managerName: r.confManagerName ?? null, agentIsManager: false };
    const x = old(r) ? m.get(r.agentId!) : undefined;
    return { ...r, managerName: x?.name ?? null, agentIsManager: !!x?.self };
  });
}

/** Suivi's rows with their « Agent manager » (`followManagerName`; `followAgentIsManager`: an older alert held by its manager). */
export async function withFollowManagers<T extends { followAgentId: number | null; followAgencyId?: number | null; followManagerId?: number | null; followManagerName?: string | null }>(ctx: Ctx, rows: T[]): Promise<(T & { followManagerName: string | null; followAgentIsManager: boolean })[]> {
  const storeSide = agencyOf(ctx) === null;
  const hidden = (r: T) => storeSide && r.followAgencyId != null;
  const old = (r: T) => !hidden(r) && r.followManagerId == null && r.followAgentId !== null;
  const m = await managersOf(ctx, rows.filter(old).map((r) => r.followAgentId));
  return rows.map((r) => {
    if (hidden(r)) return { ...r, followManagerName: null, followAgentIsManager: false };
    if (r.followManagerId != null) return { ...r, followManagerName: r.followManagerName ?? null, followAgentIsManager: false };
    const x = old(r) ? m.get(r.followAgentId!) : undefined;
    return { ...r, followManagerName: x?.name ?? null, followAgentIsManager: !!x?.self };
  });
}

/**
 * Rule 2 (the owner, 10 Dec 2026): the chef an agent brings into the manager box when he is given an order straight
 * away — his chef d'équipe in the tree, as his account in this store (an agency's person: the agency's tree), or null.
 */
export async function chefOf(ctx: Ctx, agentId: number): Promise<number | null> {
  const m = await managersOf(ctx, [agentId]);
  const x = m.get(agentId);
  if (!x || x.self) return null;
  return x.id;
}

/**
 * Rule 2, read before the change (a transaction never waits on another read): for these orders' boxes, whether the
 * agent is in that manager's team (keep the box), and the agent's own chef (else). Returns the box each order gets.
 */
export async function boxesFor(ctx: Ctx, ids: number[], agentId: number, col: 'conf_manager_id' | 'follow_manager_id'): Promise<(box: number | null) => number | null> {
  const boxes = [...new Set((await ctx.db.query(`SELECT DISTINCT ${col} AS m FROM orders WHERE id = ANY($1::bigint[]) AND ${col} IS NOT NULL`, [ids])).map((r: any) => num(r.m)))];
  const keep = new Set<number>();
  for (const b of boxes) if ((await managerTeam(ctx, b)).includes(agentId)) keep.add(b);
  const chef = await chefOf(ctx, agentId);
  return (box) => (box !== null && keep.has(box) ? box : chef);
}

/**
 * The « Agent manager » filter (the owner, 9 Dec 2026): this manager and everyone under him, down the whole tree, as
 * their accounts in this store — the orders (or alerts) any of them holds. An agency's manager: the agency's tree.
 */
export async function managerTeam(ctx: Ctx, managerId: number): Promise<number[]> {
  const me = (await ctx.db.query('SELECT id, agency_id, lower(email) AS email FROM profiles WHERE id = $1', [managerId]))[0];
  if (!me) return [managerId];
  if (me.agency_id == null) return treeOf(await getSetting(ctx.db, 'teams'), managerId);
  const agencyId = num(me.agency_id);
  const adb = await agencyDb(ctx, agencyId);
  if (!adb) return [managerId];
  const crew = await adb.query('SELECT id, lower(email) AS email FROM profiles');
  const mine = crew.find((r: any) => String(r.email) === String(me.email));
  if (!mine) return [managerId];
  const tree = new Set(treeOf(await getSetting(adb, 'teams'), num(mine.id)));
  const mails = crew.filter((r: any) => tree.has(num(r.id))).map((r: any) => String(r.email));
  const here = await ctx.db.query('SELECT id FROM profiles WHERE agency_id = $1 AND lower(email) = ANY($2::text[])', [agencyId, mails]);
  return [...new Set([managerId, ...here.map((r: any) => num(r.id))])];
}

/**
 * « Assigner un manager »: the chefs d'équipe an order (or an alert) can be given to, as their accounts in this store —
 * the store's own, or in an agency's space the agency's (its roles decide, its people matched by e-mail). A chef sees
 * the chefs under him only (never himself: his orders are his already). `task`: the store role they need there.
 */
export async function managerPicks(ctx: Ctx, task: 'confirmation' | 'suivi'): Promise<{ id: number; name: string }[]> {
  const agency = agencyOf(ctx);
  let list: { id: number; name: string }[];
  if (agency === null) {
    const rows = await ctx.db.query(`SELECT id, name FROM profiles WHERE active AND agency_id IS NULL AND 'agent_manager' = ANY(roles) ORDER BY name`);
    list = rows.map((r: any) => ({ id: num(r.id), name: String(r.name) }));
  } else {
    const adb = await agencyDb(ctx, agency);
    if (!adb) return [];
    const chefs = await adb.query(`SELECT lower(email) AS email FROM profiles WHERE active AND 'agent_manager' = ANY(roles)`);
    const mails = chefs.map((r: any) => String(r.email));
    if (!mails.length) return [];
    const rows = await ctx.db.query(`SELECT id, name FROM profiles WHERE active AND agency_id = $1 AND $2 = ANY(roles) AND lower(email) = ANY($3::text[]) ORDER BY name`, [agency, task, mails]);
    list = rows.map((r: any) => ({ id: num(r.id), name: String(r.name) }));
  }
  const tree = await chefTree(ctx);
  const me = Number(ctx.session.profile.id);
  return list.filter((p) => p.id !== me && (!tree || tree.includes(p.id)));
}
