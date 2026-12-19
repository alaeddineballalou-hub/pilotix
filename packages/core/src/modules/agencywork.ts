// A partner's space works for its sellers: one seller at a time (the picker at the top of the page), or all of them
// together. Each action runs inside the store, as the person's own account there (agencies.ts opens those accounts),
// with the limits of agencyscope.ts: an agency's orders only (the person's products only, when the chief chose some),
// the confirmation and suivi work only; a marketer's ad sets only, the ads work only. « Tous les vendeurs » asks every
// store and puts the answers together (counts added up, lists merged in their order, the next order to call taken
// from the store whose customer waits the most, every ad set of every seller).
import { isShopOwner } from '@pilotix/shared';
import type { AgencySeller } from '@pilotix/shared';
import { z } from 'zod';
import { num } from '../db';
import { bad, Ctx, forbidden, hasRole, makeSession, proc } from '../rpc';
import { loadShop, platformSettings, shopCtx, shopStatus } from '../platform/shops';
import { LINK_SQL, Link, toLink } from './agencies';
import { FANOUT, FanScope, fanOut, nextAcross, Runner } from './fanout';
import { personMailSql } from './ownerplace';
import { profileById } from './users';
import { getSetting } from '../settings';
import { deepTeams, teamsUnder, treeOf } from './teamtree';

export type { Runner } from './fanout';

/** One seller the person works for now, and their account in that store. */
interface Work {
  L: Link;
  profileId: number;
}

const sellerOf = (L: Link): AgencySeller => ({ id: L.info.store.id, name: L.info.store.name, code: L.info.store.code, linkId: L.info.id, tasks: L.info.tasks, owner: L.info.store.owner ?? null });

/**
 * The sellers this person of the agency works for now: contracts in force (the agency checked by Pilotix, not
 * suspended; the store open) where they have an open account — `only`: that one store.
 */
export async function sellerWork(ctx: Ctx, only?: number): Promise<Work[]> {
  const t = ctx.t;
  if (!t || (ctx.shop?.kind !== 'agency' && ctx.shop?.kind !== 'marketer')) throw forbidden('Réservé aux agences de confirmation et aux marketers');
  const agencyId = ctx.shop.id;
  const email = ctx.session.profile.email.toLowerCase();
  const rows = await t.platform.query(`${LINK_SQL} WHERE l.agency_id = $1 AND l.status = 'active'${only ? ' AND l.store_id = $2' : ''} ORDER BY s.name, l.id`, only ? [agencyId, only] : [agencyId]);
  const out: Work[] = [];
  for (const L of rows.map(toLink)) {
    if (!L.agencyOk || !L.storeOk) continue;
    const p = (await t.shop(L.storeSchema).query(`SELECT id FROM profiles WHERE ${personMailSql()} = $1 AND agency_id = $2 AND active`, [email, agencyId]))[0];
    if (p) out.push({ L, profileId: num(p.id) });
  }
  return out;
}

/** The sellers of the picker at the top of the agency's space. */
export async function sellersOf(ctx: Ctx): Promise<AgencySeller[]> {
  return (await sellerWork(ctx)).map((w) => sellerOf(w.L));
}

/**
 * A marketing agency's chef in a seller's store (its Directeur, Client managers and Superviseurs: Chef d'équipe in its
 * space, never its administrator): the ad sets of his own tree — himself and everyone under him in the pyramid — never
 * the rest of the team's (the owner's choice 1, 17 Dec 2026: the pyramid « like The Closer »). Read from the pyramid as
 * it is now, each time he acts. Its administrator sees every ad set of the team (agency_lead, agencies.ts ›
 * syncMarketer); an Agent sponsor, his own (ads.ts › visibleAdsets).
 */
async function marketerChefCtx(ctx: Ctx, c: Ctx): Promise<Ctx> {
  if (isShopOwner(ctx.session) || !hasRole(ctx.session, 'agent_manager') || !ctx.shop) return c;
  const tree = treeOf(await getSetting(ctx.db, 'teams'), Number(ctx.session.profile.id));
  // the store accounts of those people (by their id in the marketer's space; by e-mail for accounts opened before it was kept)
  const emails = (await ctx.db.query('SELECT lower(email) AS e FROM profiles WHERE id = ANY($1::bigint[])', [tree])).map((r: any) => String(r.e));
  const team = (
    await c.db.query('SELECT id FROM profiles WHERE agency_id = $1 AND (agency_profile_id = ANY($2::bigint[]) OR lower(email) = ANY($3::text[]))', [ctx.shop.id, tree, emails])
  ).map((r: any) => num(r.id));
  return { ...c, session: { ...c.session, profile: { ...c.session.profile, agencyLead: true, agencyTeam: team } } };
}

/**
 * The person's ctx inside one of their stores (the server's own, else made here). A store Pilotix locked waits. A
 * confirmation agency's chief and its chefs d'équipe lead its people there (agencyscope.ts: agencyLead): read from
 * their roles in the agency, as they are now.
 */
async function storeCtx(ctx: Ctx, w: Work, action?: string): Promise<Ctx> {
  const c = await storeCtxOf(ctx, w);
  if (ctx.shop?.kind === 'marketer') return marketerChefCtx(ctx, c);
  if (ctx.shop?.kind !== 'agency') return c;
  const lead = hasRole(ctx.session, 'agent_manager');
  // a chef d'équipe (not the chief): his tree only, in this store's ids (the owner, 8 Dec 2026)
  let agencyTeam: number[] | undefined;
  if (lead && !isShopOwner(ctx.session)) {
    const tree = treeOf(await getSetting(ctx.db, 'teams'), Number(ctx.session.profile.id));
    agencyTeam = (await c.db.query('SELECT id FROM profiles WHERE agency_id = $1 AND agency_profile_id = ANY($2::bigint[])', [ctx.shop.id, tree])).map((r: any) => num(r.id));
  }
  const next = { ...c, session: { ...c.session, profile: { ...c.session.profile, agencyLead: lead, ...(agencyTeam ? { agencyTeam } : {}) } } };
  if (action === 'suivi.stats' || action === 'suivi.statsOn' || action === 'suivi.tabStats') {
    const teams = await getSetting(ctx.db,'teams');
    const admin = isShopOwner(ctx.session);
    // a chef: his teams, each stretched down the tree (team levels, 8 Dec 2026)
    const own = admin ? teams : deepTeams(teams).filter(t=>t.managerId===ctx.session.profile.id);
    const members = await c.db.query('SELECT id,agency_profile_id FROM profiles WHERE agency_id=$1 AND active',[ctx.shop.id]);
    const mapped = own.map(t=>({id:t.id,name:t.name,agentIds:members.filter(m=>t.agentIds.includes(Number(m.agency_profile_id))||t.managerId===Number(m.agency_profile_id)).map(m=>num(m.id))}));
    // Agency admins may see all of their agency's assigned orders; team managers only their own team.
    return {...next,deliveryStatsTeams: mapped, ...(admin ? {} : {deliveryStatsRestricted:true})};
  }
  // the agency's teams one by one (the owner, 19 Dec 2026: « PER TEAM »): its chief every one, a chef d'équipe his own and
  // those of the chefs under him
  if (TEAM_STATS.has(action ?? '')) {
    const teams = await getSetting(ctx.db, 'teams');
    return { ...next, agencyTeams: isShopOwner(ctx.session) ? teams : teamsUnder(teams, Number(ctx.session.profile.id)) };
  }
  return next;
}
/** The statistics that group an agency's people by team: En cours'. */
const TEAM_STATS = new Set(['confirmation.enCours', 'confirmation.enCoursDays', 'confirmation.enCoursOrders']);

async function storeCtxOf(ctx: Ctx, w: Work): Promise<Ctx> {
  const locked = () => bad(`${w.L.info.store.name} est bloquée par Pilotix pour le moment`);
  if (ctx.otherShop) {
    const c = await ctx.otherShop(w.L.info.store.id, w.profileId);
    if (c.shop?.locked) throw locked();
    return c;
  }
  const t = ctx.t!;
  const s = await loadShop(t, { id: w.L.info.store.id });
  if (!s) throw bad('Vendeur introuvable');
  const set = await platformSettings(t);
  const st = shopStatus(s, ctx.now(), set.trial.graceDays);
  if (st.locked) throw locked();
  const db = t.shop(s.schema);
  const p = await profileById(db, w.profileId);
  if (!p?.active) throw forbidden('Vous ne travaillez plus pour ce vendeur');
  return { db, session: makeSession(p), shop: shopCtx(s, st, set.soon.features), now: ctx.now, emit: () => {}, t };
}

/** The procedures of the seller picker's « Tous les vendeurs » (the others need one seller). */
export const FANOUT_PROCS = new Set([...Object.keys(FANOUT), 'orders.next']);

/**
 * An action of a seller's work from the agency's space: in the chosen store, as the person's account there; with
 * « Tous les vendeurs », in each store and put together.
 */
export async function sellerCall(name: string, ctx: Ctx, input: unknown, run: Runner): Promise<unknown> {
  const seller = ctx.seller;
  if (seller === undefined) throw bad('Choisissez un vendeur en haut de la page');
  if (seller !== 'all') {
    const w = (await sellerWork(ctx, seller))[0];
    if (!w) throw forbidden('Vous ne travaillez pas pour ce vendeur');
    return run(await storeCtx(ctx, w, name), name, input);
  }
  // what is each seller's own (a product, a company, a livreur: each store has its own ids) comes seller by seller
  // (`byShop`; null: that seller has none, it is left out), as in a seller's « Toutes les boutiques » (boutiquework.ts)
  const raw = (input ?? {}) as Record<string, unknown>;
  const sc = FanScope.safeParse({ shops: raw.shops, byShop: raw.byShop });
  if (!sc.success) throw bad('Filtre « Vendeur » invalide');
  const { shops: _s, byShop: _b, ...base } = raw;
  const { shops, byShop } = sc.data;
  // a person of the agency comes by their id in the agency, once for every seller (localPeople below): never a store's id
  const people = PERSON_FIELDS[name] ?? [];
  if (byShop && Object.values(byShop).some((x) => !!x && people.some((k) => k in x))) throw bad('« Agent » : un seul choix pour tous les vendeurs');
  const left = (id: number) => !!byShop && String(id) in byShop && byShop[String(id)] === null;
  const targets = (await sellerWork(ctx))
    .filter((w) => (!shops || shops.includes(w.L.info.store.id)) && !left(w.L.info.store.id))
    .map((w) => ({ source: { id: w.L.info.store.id, name: w.L.info.store.name }, ctx: () => storeCtx(ctx, w, name), input: { ...base, ...(byShop?.[String(w.L.info.store.id)] ?? {}) } }));
  if (name === 'orders.next') return nextAcross(targets, base, run);
  const fan = FANOUT[name];
  if (!fan) throw bad('Choisissez un vendeur en haut de la page pour cette action');
  return fanOut(name, fan, base, targets, async (c, n, i) => run(c, n, await localPeople(c, n, i)));
}

/** The lists whose « Agent » filters name a person (« Tous les vendeurs »: the agency's person, filters.options' key). */
const PERSON_FIELDS: Record<string, readonly string[]> = {
  'orders.list': ['agentId', 'followAgentId'],
  'confirmation.list': ['agentId', 'managerId'],
  'suivi.list': ['followAgentId', 'followManagerId'],
  'sav.list': ['agentId'],
};

/**
 * « Tous les vendeurs »: a person picked in a list's « Agent » filter comes by their id in the agency (fanout.ts ›
 * filters.options); each seller's store has its own account for them. A seller they do not work for has none of their
 * orders: it is left out of that list (fanOut leaves out a store that cannot answer).
 */
async function localPeople(c: Ctx, name: string, input: unknown): Promise<unknown> {
  const fields = PERSON_FIELDS[name];
  const i = (input ?? {}) as Record<string, unknown>;
  if (!fields || !fields.some((k) => typeof i[k] === 'number')) return input;
  const agency = Number(c.session.profile.agencyId);
  const out: Record<string, unknown> = { ...i };
  for (const k of fields) {
    if (typeof i[k] !== 'number') continue;
    const r = (await c.db.query('SELECT id FROM profiles WHERE agency_id = $1 AND agency_profile_id = $2 ORDER BY active DESC, id LIMIT 1', [agency, i[k]]))[0];
    if (!r) throw forbidden('Cette personne ne travaille pas pour ce vendeur');
    out[k] = num(r.id);
  }
  return out;
}

/** One of the agency's confirmation (or suivi) agents, and their account in each seller's store (« Attribuer », every seller). */
export interface GivePerson {
  /** the person in the agency (their id there; the e-mail when the store does not know it yet) */
  key: string;
  name: string;
  /** seller (store) id → their account there */
  at: Record<number, number>;
  /** a chef d'équipe of the agency: « Assigner un manager » (the owner, 9 Dec 2026, design 1) */
  chef?: boolean;
}

export const agencyWorkProcs = {
  /** The sellers this person works for now (the picker at the top of the agency's space). */
  'agency.sellers': proc(null, z.object({}), (ctx) => sellersOf(ctx)),

  /**
   * « Attribuer » in « Tous les vendeurs » (the agency's chief and its chefs d'équipe): the agency's confirmation
   * agents (Confirmation) or its suivi agents (Suivi's alerts, the owner, 1 Dec 2026: « same as admin »), each with
   * their account in every seller's store the chief works for that job — an order goes to that store's one.
   */
  'agency.givePeople': proc(['agent_manager'], z.object({ task: z.enum(['confirmation', 'suivi']).default('confirmation') }), async (ctx, { task }) => {
    if (ctx.shop?.kind !== 'agency') throw forbidden('Réservé aux agences de confirmation');
    // one person, one e-mail: the agency keeps it the same in every store (agencies.ts: syncLink)
    const people = new Map<string, GivePerson>();
    // a chef d'équipe (not the chief) gives Confirmation orders only to his tree (the owner, 8 Dec 2026)
    const tree = task === 'confirmation' && !isShopOwner(ctx.session) ? treeOf(await getSetting(ctx.db, 'teams'), Number(ctx.session.profile.id)) : null;
    // the agency's chefs d'équipe (its own roles decide)
    const chefs = new Set<string>((await ctx.db.query(`SELECT lower(email) AS email FROM profiles WHERE active AND 'agent_manager' = ANY(roles)`)).map((r: any) => String(r.email)));
    for (const w of await sellerWork(ctx)) {
      if (!w.L.info.tasks.includes(task)) continue;
      // the people agencyscope.ts › giveTo lets that store give it to: the agency's own, with that role there
      const rows = await ctx.t!.shop(w.L.storeSchema).query(
        `SELECT id, name, agency_profile_id, ${personMailSql()} AS email FROM profiles WHERE active AND agency_id = $1 AND $2 = ANY(roles) ORDER BY name, id`,
        [ctx.shop.id, task],
      );
      for (const r of rows as any[]) {
        if (tree && !tree.includes(num(r.agency_profile_id))) continue;
        const email = String(r.email);
        const p = people.get(email) ?? { key: r.agency_profile_id ? String(num(r.agency_profile_id)) : email, name: String(r.name), at: {}, chef: chefs.has(email) };
        p.at[w.L.info.store.id] = num(r.id);
        people.set(email, p);
      }
    }
    return [...people.values()].sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  }),
};
