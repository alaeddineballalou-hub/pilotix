// « Toutes les boutiques »: someone who works in several of a seller's boutiques (the owner, or an agent of two of them)
// sees the orders and the numbers of all of them together, from the boutique open now. Each boutique answers as the
// person's own account there (their roles there), and the answers are put together as for a partner's « Tous les
// vendeurs » (fanout.ts). The « Boutique » filter keeps some of them (`shops`), and what is not the same thing in every
// boutique (a person, a product, a company: each boutique has its own ids) is given boutique by boutique (`byShop`; null:
// that boutique has none, it is left out). From the same screens, an order of another boutique opens and its work runs
// inside that boutique.
import { payIsOn, type PayTask } from '@pilotix/shared';
import { z } from 'zod';
import { num } from '../db';
import { AppError, bad, Ctx, forbidden, makeSession, notFound, proc } from '../rpc';
import { can } from './rights';
import { attachProfile, ownerProfileId, randomToken } from '../platform/accounts';
import { loadShop, platformSettings, shopCtx, shopStatus } from '../platform/shops';
import { FANOUT, Fan, FanScope, fanOut, nextAcross, ORDERS_FAN, Part, Runner, Source, sum, sumDeep, Target } from './fanout';
import type { catalogProcs } from './catalog';
import type { pickingProcs } from './picking';
import type { FilterOptions } from './filters';
import { needCanEdit, PlanPicks, profileById } from './users';

/** One of the person's boutiques (a store where they have their own account), and their account there. */
export interface MyBoutique {
  id: number;
  name: string;
  profileId: number;
}

/** The stores the person works in (their own account there, the store open), the open one included. */
export async function boutiqueWork(ctx: Ctx): Promise<MyBoutique[]> {
  const t = ctx.t;
  if (!t || !ctx.shop || (ctx.shop.kind ?? 'store') !== 'store') return [];
  const { storeChoices } = await import('../platform/signup');
  const { accountByEmail, passwordOpens } = await import('../platform/accounts');
  const list = await storeChoices(t, ctx.session.profile.email, ctx.now());
  // a password a store's admin chose opens that seller's stores only (platform/accounts.ts)
  const acc = await accountByEmail(t, ctx.session.profile.email);
  const out: MyBoutique[] = [];
  for (const s of list)
    if ((s.kind ?? 'store') === 'store' && (!s.locked || s.id === ctx.shop!.id) && (!acc || s.id === ctx.shop!.id || (await passwordOpens(t, acc, s.id))))
      out.push({ id: s.id, name: s.name, profileId: s.profileId });
  return out;
}

/** The person's ctx in one of their boutiques (the server's own, else made here). A locked boutique waits. */
async function boutiqueCtx(ctx: Ctx, b: MyBoutique): Promise<Ctx> {
  if (b.id === ctx.shop?.id) return { ...ctx, boutique: undefined };
  const locked = () => bad(`« ${b.name} » est bloquée pour le moment (abonnement)`);
  if (ctx.otherShop) {
    const c = await ctx.otherShop(b.id, b.profileId);
    if (c.shop?.locked) throw locked();
    return c;
  }
  const t = ctx.t!;
  const s = await loadShop(t, { id: b.id });
  if (!s) throw notFound('Boutique introuvable');
  const set = await platformSettings(t);
  const st = shopStatus(s, ctx.now(), set.trial.graceDays);
  if (st.locked) throw locked();
  const db = t.shop(s.schema);
  const p = await profileById(db, b.profileId);
  if (!p?.active) throw forbidden(`Votre compte n’est plus actif dans « ${b.name} »`);
  return { db, session: makeSession(p), shop: shopCtx(s, st, set.soon.features), now: ctx.now, emit: () => {}, t };
}

/**
 * What runs inside another of the person's boutiques from the open one: the work on an order of that boutique (the
 * depot's too: « J'ai pris » for its orders, received back, taken off its company, sent again… — never its stock, its
 * settings or its caisse). Each action by its name (a new action is never allowed here by itself): what reads, and
 * what works on orders, parcels, calls, SAV tickets and customers.
 */
export const OTHER_BOUTIQUE = new Set(
  [
    'catalog: assigned guide guideFacts guides search',
    // an order of another boutique opened from « Toutes les boutiques »: its calls' recordings, heard there (callrec.ts)
    'callrec: forOrder listen',
    'confirmation: addColPreset banner block catalog colActive colPresets confirmed counts deleteColPreset delivery deskOptions enCours firstCall gridFee hold list meta mine old overview period release riskStats setColActive setTry',
    'customers: history list ping setBlacklist shareInfo',
    'delivery: cancel companies fees feesInfo kinds label labels live livreurs overweight preview routeSheet send stopdesks sync syncOne tournee',
    'depot: cancelDone companies find pick receiveReturn resend unassign',
    'filters: options',
    'partners: orderRouting routeOrder',
    'orders: assignAgent assignCompany cancelReport companyFees confirmCheck counts create delete deliveredReport duplicate events formData get lastChange list logCall lookups lostWhy next note origin quote reasons setConf setFollow setSub setTracking sync uiMeta undo undoMany update',
    'parcel: action change changeCancel changeSync info',
    'pilot: get',
    'prefs: get',
    'sav: catalog create exchange findOrder get kpis list rate settle stats update',
    'stats: agents board dashDepot dashLivreurs dashMeta dashSav dashSuivi doctor livreurs me myLivreur now overview overview2 presence teams',
    'suivi: act claimCategories claimCreate claimPush claimRemind claimSync claimUpdate claims claimsLate contacts counts findOrders list motifStats motifs next release resolve stats statsOn stuckDone swap swapCandidates swapTarget treat unassign zrSwapCard zrSwapRows',
    'users: list',
  ].flatMap((line) => {
    const [ns, names] = line.split(': ');
    return names.split(' ').map((n) => `${ns}.${n}`);
  }),
);

const ratio = (a: number, b: number) => (b > 0 ? a / b : null);

/** What one action answers in one boutique. */
type Answer<P> = P extends { run: (...a: any[]) => Promise<infer R> } ? R : never;
/** A row of several boutiques' lists: with the boutique it comes from. */
type WithShop<T> = T & { seller: Source };
type DepotCounts = Answer<(typeof catalogProcs)['depot.counts']>;
type FoundOrder = Answer<(typeof catalogProcs)['depot.find']>[number];
type PickRow = Answer<(typeof pickingProcs)['depot.pickList']>[number];

/**
 * What « Toutes les boutiques » answers (boutiqueCall, scope 'all') when it is not one boutique's shape: the web reads
 * these through `AllOut<N>` / `useRpcAll` instead of its own copies (C-06b, 1 Dec 2026). Types only.
 */
export interface BoutiqueAllOut {
  'filters.options': Awaited<ReturnType<typeof optionsAcross>>;
  /** `byBoutique` is missing when the filters leave no boutique (`nothing`: this boutique's answer, zeroed) */
  'depot.counts': DepotCounts & { byBoutique?: (DepotCounts & Source)[] };
  'depot.find': WithShop<FoundOrder>[];
  'depot.pickList': WithShop<PickRow>[];
  /**
   * caisseOverviewAcross: the totals of caisseAcross, but `livreurs` is each livreur once (its list), not the livreurs'
   * total (a number, kept boutique by boutique in `byBoutique`). `livreurs` and `byBoutique` are missing when the
   * filters leave no boutique (`nothing`: this boutique's answer, zeroed)
   */
  'caisse.overview': Omit<ReturnType<typeof caisseAcross>, 'livreurs' | 'byBoutique'> & {
    byBoutique?: ReturnType<typeof caisseAcross>['byBoutique'];
    livreurs?: LivreurAcross[];
  };
}
/** each boutique's own answer next to the total (the « Par boutique » table) */
const byBoutique = (parts: Part[]) => parts.map((p) => ({ id: p.seller.id, name: p.seller.name, ...p.out }));

/** What « Toutes les boutiques » puts together. */
export const BOUTIQUE_FANOUT: Record<string, Fan> = {
  'orders.list': ORDERS_FAN,
  'orders.counts': FANOUT['orders.counts'],
  // the delivery companies' badges (their own icons) on « Toutes les boutiques »
  'delivery.icons': FANOUT['delivery.icons'],
  'confirmation.counts': FANOUT['confirmation.counts'],
  'confirmation.mine': FANOUT['confirmation.mine'],
  'confirmation.list': FANOUT['confirmation.list'],
  'confirmation.callHours': FANOUT['confirmation.callHours'],
  // Terminé › Annulé: « Raisons des annulations » of every boutique together
  'orders.cancelReport': FANOUT['orders.cancelReport'],
  'suivi.counts': FANOUT['suivi.counts'],
  'suivi.statsOn': FANOUT['suivi.statsOn'],
  'suivi.stats': FANOUT['suivi.stats'],
  'suivi.tabStats': FANOUT['suivi.tabStats'],
  'suivi.list': FANOUT['suivi.list'],
  // Suivi › Réclamation of every boutique together (the owner, 30 Nov 2026: the agency's row for everyone)
  'suivi.claims': FANOUT['suivi.claims'],
  'suivi.contacts': FANOUT['suivi.contacts'],
  // Suivi › Swap › « Continuer dans ZR »: the bubble finds the parcel in the boutique that has it
  'suivi.zrSwapCard': FANOUT['suivi.zrSwapCard'],
  'suivi.zrSwapRows': FANOUT['suivi.zrSwapRows'],
  'catalog.guides': FANOUT['catalog.guides'],
  'catalog.assigned': FANOUT['catalog.assigned'],
  // Accueil › Maintenant: added up, and boutique by boutique
  'stats.now': { merge: (parts, i) => ({ ...sum.merge(parts, i), byBoutique: byBoutique(parts) }) },
  // Accueil › Période: added up (the rates from the totals), and boutique by boutique
  'stats.overview': {
    merge: (parts) => {
      const s = sumDeep(parts.map((p) => p.out)) ?? {};
      return {
        ...s,
        confRate: ratio(s.confirmed ?? 0, (s.confirmed ?? 0) + (s.cancelled ?? 0)),
        deliveryRate: ratio(s.delivered ?? 0, (s.delivered ?? 0) + (s.returned ?? 0)),
        byBoutique: byBoutique(parts),
      };
    },
  },
  // the lists of the filter bars, boutique by boutique
  'filters.options': { merge: (parts) => ({ boutiques: parts.map((p) => ({ id: p.seller.id, name: p.seller.name, options: p.out })) }) },
  // Dépôt: what waits at each stage, added up, and boutique by boutique
  'depot.counts': { merge: (parts, i): BoutiqueAllOut['depot.counts'] => ({ ...sum.merge(parts, i), byBoutique: byBoutique(parts) }) },
  // Dépôt › a code scanned or typed: the orders of every boutique that have it, each with its boutique
  'depot.find': { merge: (parts): BoutiqueAllOut['depot.find'] => withSeller<FoundOrder>(parts) },
  // Dépôt › À prendre: the products every boutique's orders still need, each with its boutique (the screen puts the
  // same product of several boutiques together: the depot takes them all at once)
  'depot.pickList': { merge: (parts): BoutiqueAllOut['depot.pickList'] => withSeller<PickRow>(parts) },
  // Caisse › Vue d'ensemble: the money of every boutique, added up, and boutique by boutique
  'caisse.overview': { merge: (parts) => caisseAcross(parts) },
};

/** Each boutique's list in one, every row with its boutique. */
function withSeller<T>(parts: Part[]): WithShop<T>[] {
  return parts.flatMap((p) => ((p.out ?? []) as T[]).map((o) => ({ ...o, seller: { id: p.seller.id, name: p.seller.name } })));
}

/** The caisses of several boutiques: each one's money in short (its caisses, what is outside), and the totals. */
function caisseAcross(parts: Part[]) {
  const total = (xs: any[] | undefined, k: string) => (xs ?? []).reduce((a, x) => a + (Number(x?.[k]) || 0), 0);
  const rows = parts.map((p) => {
    const o: any = p.out ?? {};
    return {
      id: p.seller.id,
      name: p.seller.name,
      main: Number(o.main?.balance) || 0,
      today: Number(o.main?.today) || 0,
      bank: o.bank ? Number(o.bank.balance) || 0 : null,
      own: total(o.caisses, 'balance'),
      companies: total(o.companies, 'net'),
      livreurs: total(o.livreurs, 'net'),
      employees: total(o.employees, 'balance'),
      outside: Number(o.outside) || 0,
      tickets: Number(o.tickets?.total) || 0,
    };
  });
  const add = (k: keyof (typeof rows)[number]) => rows.reduce((a, r) => a + (Number(r[k]) || 0), 0);
  return {
    main: add('main'),
    today: add('today'),
    bank: rows.some((r) => r.bank !== null) ? add('bank') : null,
    own: add('own'),
    companies: add('companies'),
    livreurs: add('livreurs'),
    employees: add('employees'),
    outside: add('outside'),
    tickets: add('tickets'),
    byBoutique: rows,
  };
}
export const BOUTIQUE_FANOUT_PROCS = new Set([...Object.keys(BOUTIQUE_FANOUT), 'orders.next']);

/** the « Boutique » filter (shops) and each boutique's own values (byShop): fanout.ts, shared with « Tous les vendeurs » */
const Scope = FanScope;

/** Numbers to zero, lists emptied: the answer when the filters leave no boutique. */
function nothing(out: any): any {
  if (Array.isArray(out)) return [];
  if (out && typeof out === 'object') {
    if (Array.isArray(out.rows)) return { ...out, rows: [], total: 0, ...(out.extra ? { extra: {} } : {}) };
    return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, nothing(v)]));
  }
  return typeof out === 'number' ? 0 : out;
}

/**
 * The filter lists of every boutique, boutique by boutique. A person working in several of them gets one key (their
 * e-mail stays here): the « Agent » filter shows them once.
 */
async function optionsAcross(targets: Target[], base: unknown, run: Runner) {
  const done = await Promise.allSettled(
    targets.map(async (tg) => {
      const sc = await tg.ctx();
      const out = (await run(sc, 'filters.options', tg.input ?? base)) as FilterOptions;
      const ids = [...out.agents.map((a) => a.id), ...(out.agentFilter?.agents ?? []).map((a) => a.id), ...out.livreurs.map((l) => l.id)];
      const mails = ids.length ? await sc.db.query('SELECT id, lower(email) AS e FROM profiles WHERE id = ANY($1)', [ids]) : [];
      return { tg, out, mail: new Map(mails.map((r: any) => [num(r.id), String(r.e ?? '')])) };
    }),
  );
  const keys = new Map<string, string>();
  const keyOf = (shop: number, id: number, mail: string | undefined) => {
    const k = mail || `#${shop}:${id}`;
    if (!keys.has(k)) keys.set(k, `p${keys.size + 1}`);
    return keys.get(k)!;
  };
  const parts = done.flatMap((d) => (d.status === 'fulfilled' ? [d.value] : []));
  return {
    boutiques: parts.map(({ tg, out, mail }) => ({
      id: tg.source.id,
      name: tg.source.name,
      options: {
        ...out,
        agents: out.agents.map((a) => ({ ...a, key: keyOf(tg.source.id, a.id, mail.get(a.id)) })),
        // the « Agent » filters' people too: one person in several boutiques is one line
        agentFilter: out.agentFilter && { ...out.agentFilter, agents: out.agentFilter.agents.map((a) => ({ ...a, key: keyOf(tg.source.id, a.id, mail.get(a.id)) })) },
        livreurs: out.livreurs.map((l) => ({ ...l, key: keyOf(tg.source.id, l.id, mail.get(l.id)) })),
      },
    })),
  };
}

/** One livreur over the boutiques: the money they must hand over in each, and in all of them. */
interface LivreurAcross {
  key: string;
  name: string;
  phone: string | null;
  /** to hand over: what they collected minus their share */
  net: number;
  /** delivered parcels whose money is not handed over yet */
  notCashed: number;
  /** parcels on the road with them */
  inHand: number;
  /** their last handover, any boutique */
  last: string | null;
  boutiques: { id: number; name: string; livreurId: number; net: number; notCashed: number; inHand: number; last: string | null }[];
}

/**
 * Caisse › Vue d'ensemble over the boutiques: the money of each and the totals (caisseAcross), and each livreur once —
 * the same person in several boutiques (their e-mail, which stays here) with what they must hand over in each.
 */
async function caisseOverviewAcross(targets: Target[], base: unknown, run: Runner): Promise<BoutiqueAllOut['caisse.overview']> {
  const done = await Promise.allSettled(
    targets.map(async (tg) => {
      const sc = await tg.ctx();
      const out = (await run(sc, 'caisse.overview', tg.input ?? base)) as any;
      const ids = ((out?.livreurs ?? []) as any[]).map((l) => l.id);
      const mails = ids.length ? await sc.db.query('SELECT id, lower(email) AS e FROM profiles WHERE id = ANY($1)', [ids]) : [];
      return { seller: tg.source, out, mail: new Map(mails.map((r: any) => [num(r.id), String(r.e ?? '')])) };
    }),
  );
  const parts = done.flatMap((d) => (d.status === 'fulfilled' ? [d.value] : []));
  if (!parts.length && done.length) throw (done[0] as PromiseRejectedResult).reason;
  const by = new Map<string, LivreurAcross>();
  for (const p of parts) {
    for (const l of (p.out?.livreurs ?? []) as any[]) {
      const k = p.mail.get(l.id) || `#${p.seller.id}:${l.id}`;
      const net = Number(l.net) || 0;
      const notCashed = Number(l.notCashed) || 0;
      const inHand = Number(l.inHand) || 0;
      const last = (l.last as string | null) ?? null;
      let x = by.get(k);
      if (!x) by.set(k, (x = { key: `l${by.size + 1}`, name: String(l.name ?? ''), phone: l.phone ?? null, net: 0, notCashed: 0, inHand: 0, last: null, boutiques: [] }));
      x.net += net;
      x.notCashed += notCashed;
      x.inHand += inHand;
      if (last && (!x.last || last > x.last)) x.last = last;
      if (!x.phone && l.phone) x.phone = l.phone;
      x.boutiques.push({ id: p.seller.id, name: p.seller.name, livreurId: num(l.id), net, notCashed, inHand, last });
    }
  }
  const livreurs = [...by.values()].filter((x) => x.net !== 0 || x.notCashed > 0 || x.inHand > 0 || x.boutiques.length > 1);
  livreurs.sort((a, b) => b.net - a.net || a.name.localeCompare(b.name));
  return { ...caisseAcross(parts.map((p) => ({ seller: p.seller, out: p.out }))), livreurs };
}

/** An action with the boutique scope of the screen (index.ts). */
export async function boutiqueCall(name: string, ctx: Ctx, input: unknown, run: Runner): Promise<unknown> {
  const scope = ctx.boutique!;
  const here = ctx.shop?.id;
  const mine = await boutiqueWork(ctx);
  if (!mine.some((b) => b.id === here)) throw forbidden('« Toutes les boutiques » : réservé aux boutiques où vous avez votre compte');
  if (scope !== 'all') {
    const b = mine.find((x) => x.id === scope);
    if (!b) throw forbidden('Vous n’avez pas de compte dans cette boutique');
    if (b.id === here) return run({ ...ctx, boutique: undefined }, name, input);
    if (!OTHER_BOUTIQUE.has(name)) throw bad(`Ouvrez « ${b.name} » pour cette action`);
    return run(await boutiqueCtx(ctx, b), name, input);
  }
  const raw = (input ?? {}) as Record<string, unknown>;
  const sc = Scope.safeParse({ shops: raw.shops, byShop: raw.byShop });
  if (!sc.success) throw bad('Filtre « Boutique » invalide');
  const { shops: _s, byShop: _b, ...base } = raw;
  const { shops, byShop } = sc.data;
  const chosen = shops ? mine.filter((b) => shops.includes(b.id)) : mine;
  const targets: Target[] = chosen
    .filter((b) => !(byShop && String(b.id) in byShop && byShop[String(b.id)] === null))
    .map((b) => ({ source: { id: b.id, name: b.name }, ctx: () => boutiqueCtx(ctx, b), input: { ...base, ...(byShop?.[String(b.id)] ?? {}) } }));
  if (name === 'orders.next') return nextAcross(targets, base, run);
  if (name === 'filters.options') return optionsAcross(targets, base, run);
  if (name === 'caisse.overview' && targets.length) return caisseOverviewAcross(targets, base, run);
  const fan = BOUTIQUE_FANOUT[name];
  if (!fan) throw bad('Choisissez une boutique pour cette action');
  // the filters leave no boutique: this one's answer, empty
  if (!targets.length) return nothing(await run({ ...ctx, boutique: undefined }, name, base));
  return fanOut(name, fan, base, targets, run);
}

// ---------------------------------------------------------------- the team, boutique by boutique
const Id = z.number().int().positive();

/** One of my other boutiques, for someone of this one (the « Boutiques » ticks of their form). */
export interface PersonBoutique {
  id: number;
  name: string;
  /** they work there: their account there is open */
  in: boolean;
  /** I handle the accounts there */
  may: boolean;
  /** they own it: their account there is never closed */
  owner: boolean;
  /** the jobs they have a pay plan for there */
  has: PayTask[];
  /** that boutique's own pay plans (a job with one there needs it: pay.ts › payPlansOnSave) */
  plans: { id: number; name: string; task: PayTask }[];
}

/** Someone's account in one of my boutiques, open or closed: the same e-mail everywhere. */
async function accountIn(c: Ctx, email: string): Promise<{ id: number; active: boolean; owner: boolean } | null> {
  const r = (await c.db.query('SELECT id, active FROM profiles WHERE lower(email) = $1', [email]))[0];
  if (!r) return null;
  const s = c.t && c.shop ? await loadShop(c.t, { id: c.shop.id }) : null;
  return { id: num(r.id), active: !!r.active, owner: !!s && (await ownerProfileId(c.t!, s)) === num(r.id) };
}

/** The pay plans of one of my boutiques, and the jobs this person has one for there. */
async function plansIn(c: Ctx, personId: number | null): Promise<Pick<PersonBoutique, 'has' | 'plans'>> {
  if (!payIsOn(c.shop)) return { has: [], plans: [] };
  const { call } = await import('../index');
  const r = (await call('pay.planChoices', c, { personId })) as { plans: PersonBoutique['plans']; current: { task: PayTask }[] };
  return { has: r.current.map((x) => x.task), plans: r.plans };
}

export const boutiqueWorkProcs = {
  /** Utilisateurs › « + Nouveau » (id null) and « Modifier », « Boutiques »: each of my other boutiques, for this person. */
  'users.inBoutiques': proc(null, z.object({ id: Id.nullable() }), async (ctx, i) => {
    const out: PersonBoutique[] = [];
    if (!(await can(ctx, 'x:users'))) return out;
    const who = i.id ? (await ctx.db.query('SELECT lower(email) AS email FROM profiles WHERE id = $1', [i.id]))[0] : null;
    if (i.id && !who) throw notFound();
    for (const b of await boutiqueWork(ctx)) {
      if (b.id === ctx.shop?.id) continue;
      const c = await boutiqueCtx(ctx, b).catch(() => null);
      if (!c) continue;
      const may = await can(c, 'x:users');
      const there = who ? await accountIn(c, String(who.email)) : null;
      out.push({ id: b.id, name: b.name, in: !!there?.active, may, owner: !!there?.owner, ...(may ? await plansIn(c, there?.id ?? null) : { has: [], plans: [] }) });
    }
    return out;
  }),

  /**
   * « Boutiques » saved with the person's form (the owner, 19 Dec 2026: « I should be able to add it in edit […] they
   * belong to super admin, we can share employees »). `add`: they work there too — the same name, phone and roles, and the
   * password they have (closed there before: the same account opens again). `remove`: their account there is closed, as
   * « Désactiver » in that boutique (its history stays). Each boutique checks its own rules (who handles its accounts, its
   * seats, its pay plans) and answers for itself: one that refuses never stops the others.
   */
  'users.setBoutiques': proc(null, z.object({ id: Id, add: z.array(z.object({ shop: Id, plans: PlanPicks.optional() })).max(50).default([]), remove: z.array(Id).max(50).default([]) }), async (ctx, i) => {
    await needCanEdit(ctx, i.id);
    const who = (await ctx.db.query('SELECT name, lower(email) AS email, phone, roles, language, active, agency_id, password_hash FROM profiles WHERE id = $1', [i.id]))[0];
    if (!who) throw notFound();
    if (who.agency_id) throw forbidden('Ce compte appartient à une agence de confirmation (ou à un marketer) : seule elle le gère');
    if (!who.active) throw bad('Ce compte est désactivé ici : activez-le d’abord');
    const { call } = await import('../index');
    const mine = await boutiqueWork(ctx);
    const out: { id: number; name: string; did: 'add' | 'remove'; ok: boolean; error?: string }[] = [];
    const inEach = async (did: 'add' | 'remove', shops: number[], work: (c: Ctx, shop: number) => Promise<unknown>) => {
      for (const shop of new Set(shops)) {
        if (shop === ctx.shop?.id) continue;
        const b = mine.find((x) => x.id === shop);
        try {
          if (!b) throw forbidden('Vous n’avez pas de compte dans cette boutique');
          await work(await boutiqueCtx(ctx, b), shop);
          out.push({ id: shop, name: b.name, did, ok: true });
        } catch (e) {
          // a refusal is said next to the boutique's name; anything else is a fault of ours, never hidden
          if (!(e instanceof AppError)) throw e;
          out.push({ id: shop, name: b?.name ?? '', did, ok: false, error: e.message });
        }
      }
    };
    await inEach('add', i.add.map((a) => a.shop), async (c, shop) => {
      const there = await accountIn(c, String(who.email));
      if (there?.active) return;
      const same = { name: who.name, phone: who.phone, roles: who.roles, language: who.language, plans: i.add.find((a) => a.shop === shop)?.plans };
      const made = (
        there
          ? await call('users.update', c, { ...same, id: there.id, active: true })
          : // (a password nobody knows: theirs takes its place right below)
            await call('users.create', c, { ...same, email: who.email, password: randomToken() })
      ) as { id: number };
      // one person, one password: the one they have here, then their Pilotix account's
      await c.db.query('UPDATE profiles SET password_hash = $2 WHERE id = $1', [made.id, who.password_hash]);
      const s = ctx.t ? await loadShop(ctx.t, { id: shop }) : null;
      if (ctx.t && s) await attachProfile(ctx.t, s.schema, made.id);
    });
    await inEach('remove', i.remove, async (c) => {
      const there = await accountIn(c, String(who.email));
      if (!there) throw notFound('Cette personne n’a pas de compte dans cette boutique');
      if (!there.active) return;
      if (there.owner) throw forbidden('Cette personne est propriétaire de la boutique : son compte y reste');
      // its pay plans stop on a day the owner picks, in that boutique (his choice 1, 11 Dec 2026): never by a tick here
      if ((await plansIn(c, there.id)).has.length) throw bad('Un plan de paie y est en cours : ouvrez cette boutique, Utilisateurs, « Désactiver », et choisissez le jour où il s’arrête');
      await call('users.update', c, { id: there.id, active: false });
    });
    return out;
  }),

  /** Utilisateurs › « Boutiques »: for each person of this boutique, the person's boutiques where they also work. */
  'users.boutiques': proc(null, z.object({}), async (ctx) => {
    if (!(await can(ctx, 'x:users'))) return {} as Record<string, number[]>;
    const mine = await boutiqueWork(ctx);
    if (mine.length < 2) return {} as Record<string, number[]>;
    const where = new Map<string, number[]>();
    for (const b of mine) {
      const c = await boutiqueCtx(ctx, b).catch(() => null);
      if (!c) continue;
      for (const r of (await c.db.query('SELECT lower(email) AS e FROM profiles WHERE active')) as any[]) where.set(String(r.e), [...(where.get(String(r.e)) ?? []), b.id]);
    }
    const here = await ctx.db.query('SELECT id, lower(email) AS e FROM profiles');
    return Object.fromEntries(here.map((r: any) => [String(num(r.id)), where.get(String(r.e)) ?? []])) as Record<string, number[]>;
  }),
};
