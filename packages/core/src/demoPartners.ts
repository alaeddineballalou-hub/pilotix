// The in-browser demo's partners: a confirmation agency (« Rapide Call Center ») and a marketer (« Nassim Ads »)
// working for the demo store, with their teams, prices, contracts, orders, ad sets and bills — so the store's
// « Agences » and « Marketers » pages and the two partners' own spaces can be tried with fake data. Built the first
// time one of them is opened: it adds the platform's tables (shop #1 = the demo store) and two small shops.
import { DEMO_AGENCY_TEAM, DEMO_MARKETER_TEAM, DEMO_PARTNER_ACCOUNTS } from '@pilotix/shared';
import { num } from './db';
import { DEMO_BOUTIQUES, seedDemoBoutiques } from './demoBoutiques';
import { getSetting, setSetting } from './settings';
import type { Ctx } from './rpc';
import { dispatch, makeSession, Procedure } from './rpc';
import { REGISTRY } from './registry';
import { agencyGate } from './modules/agencyscope';
import { profileById } from './modules/users';
import { DEMO_AGENCY_SKUS } from './seeds/confirmation';
import { loadShop, migrateAll, platformSettings, provisionShop, Shop, shopCtx, shopStatus } from './platform/shops';
import type { Tenancy } from './platform/tenancy';

const DAY = 86_400_000;
const run = (ctx: Ctx, name: string, input: unknown) => dispatch(REGISTRY as unknown as Record<string, Procedure>, name, ctx, input, agencyGate) as Promise<any>;

/** A person of a shop, as the server would make their request (their shop's rules, the whole platform). */
async function as(t: Tenancy, shop: Shop, email: string, now: number): Promise<Ctx> {
  const db = t.shop(shop.schema);
  const id = (await db.query('SELECT id FROM profiles WHERE lower(email) = $1', [email.toLowerCase()]))[0]?.id;
  const p = id === undefined ? null : await profileById(db, num(id));
  if (!p) throw new Error(`demo: no ${email} in ${shop.name}`);
  const set = await platformSettings(t);
  const st = shopStatus(shop, now, set.trial.graceDays);
  return { db, session: makeSession(p), now: () => now, emit: () => {}, t, shop: shopCtx(shop, st, set.soon.features) };
}

const NO_BONUS = { bonusRate: { min: 0, amount: 0 }, bonusVolume: { above: 0, amount: 0 } };
const AGENCY_PRICES = { perConfirmed: 0, perDelivered: 180, perUpsell: 60, monthly: 0, bonusRate: { min: 70, amount: 20 }, bonusVolume: { above: 300, amount: 15 }, perSuccess: 0, profitRate: 0 };
const MARKETER_PRICES = { perConfirmed: 0, perDelivered: 150, perUpsell: 0, monthly: 0, ...NO_BONUS, perSuccess: 15000, profitRate: 10 };

const ym = (ms: number) => new Date(ms + 3_600_000).toISOString().slice(0, 7);

/** Builds the demo's partners once (returns the two partner shops' ids). Safe to call again: it finds them. */
export async function seedDemoPartners(t: Tenancy, opts: { now?: number } = {}): Promise<{ agencyId: number; marketerId: number }> {
  const now = opts.now ?? Date.now();
  await migrateAll(t);
  const store = (await loadShop(t, { primary: true }))!;
  const known = await t.platform.query(`SELECT id, kind FROM platform.shops WHERE kind IN ('agency', 'marketer') ORDER BY id`);
  if (known.length >= 2) return { agencyId: num(known.find((r: any) => r.kind === 'agency').id), marketerId: num(known.find((r: any) => r.kind === 'marketer').id) };

  const sdb = t.shop('public');
  // every demo person has the demo password (the store's own hash, made once)
  const hash = (await sdb.query(`SELECT password_hash FROM profiles WHERE email = 'admin@demo.pilotix.dz'`))[0]?.password_hash as string;
  if (!hash) throw new Error('demo: seed the store first');
  const [AG, MK] = DEMO_PARTNER_ACCOUNTS;
  const mk = async (who: (typeof DEMO_PARTNER_ACCOUNTS)[number], team: readonly { name: string; email: string; roles: string[] }[]) => {
    const s = await provisionShop(t, { name: who.shop, kind: who.kind, planId: null, trialDays: 0, owner: { name: who.name, email: who.email, language: 'fr' }, passwordHash: hash, verified: true, now });
    // Pilotix checked it a while ago
    await t.platform.query('UPDATE platform.shops SET agency_verified_at = $2, created_at = $2 WHERE id = $1', [s.id, new Date(now - 60 * DAY).toISOString()]);
    // demo addresses are not listed by themselves: with its line, its chief is its owner in « boutiques.list » (its logo)
    await t.platform.query('INSERT INTO platform.logins (email, shop_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [who.email, s.id]);
    const db = t.shop(s.schema);
    for (const p of team) await db.query('INSERT INTO profiles (name, email, password_hash, roles, language) VALUES ($1, $2, $3, $4, $5)', [p.name, p.email, hash, p.roles, 'fr']);
    return (await loadShop(t, { id: s.id }))!;
  };
  const agency = await mk(AG, DEMO_AGENCY_TEAM);
  const marketer = await mk(MK, DEMO_MARKETER_TEAM);

  const owner = await as(t, store, 'admin@demo.pilotix.dz', now);
  const chiefA = await as(t, agency, AG.email, now);
  const chiefM = await as(t, marketer, MK.email, now);
  await run(chiefA, 'agency.prices', { prices: AGENCY_PRICES });
  await run(chiefM, 'agency.prices', { prices: MARKETER_PRICES });

  // the products: the marketer runs the ads of the big ones; the agency's past orders are the small items' (its new ones
  // come by channel: every landing page's order, routing.ts — the products it is given are no longer read)
  const pid = async (sku: string) => num((await sdb.query('SELECT id FROM products WHERE sku = $1', [sku]))[0].id);
  const forAgency: number[] = [];
  for (const sku of DEMO_AGENCY_SKUS) forAgency.push(await pid(sku));
  const forMarketer = [await pid('PX-LIT'), await pid('PX-CHA'), await pid('PX-TAP')];

  // the store asks both; they accept and put their team on it
  const linkOf = async (partner: Shop, chief: Ctx, tasks: string[], products: number[], from: Ctx = owner, days = 46) => {
    const { id } = await run(from, 'partners.request', { agencyId: partner.id, tasks, products });
    await run(chief, 'agency.answer', { id, accept: true });
    const team = await run(chief, 'agency.team', {});
    await run(chief, 'agency.setAgents', { id, people: team.map((p: any) => p.id) });
    // a contract of some weeks already (its numbers and last month's bill)
    await t.platform.query('UPDATE platform.agency_links SET created_at = $2, answered_at = $3, started_at = $3 WHERE id = $1', [id, new Date(now - (days + 1) * DAY).toISOString(), new Date(now - days * DAY).toISOString()]);
    return num(id);
  };
  const agencyLink = await linkOf(agency, chiefA, ['confirmation', 'suivi', 'sav'], forAgency);
  const marketerLink = await linkOf(marketer, chiefM, ['marketing'], forMarketer);

  // the marketer's pyramid (a marketing agency, the owner's choice 1 of 17 Dec 2026): Nassim is the Directeur, Kamel the
  // Client manager of the demo store, Nadir the Superviseur of the ads team over Selma
  const mdb = t.shop(marketer.schema);
  const mid = async (email: string) => num((await mdb.query('SELECT id FROM profiles WHERE email = $1', [email]))[0].id);
  const [nassimM, kamelM, nadirM, selmaM] = [await mid(MK.email), await mid('kamel.mk@demo.pilotix.dz'), await mid('nadir.mk@demo.pilotix.dz'), await mid('selma.mk@demo.pilotix.dz')];
  await mdb.query('UPDATE profiles SET agency_sellers = $2 WHERE id = $1', [kamelM, JSON.stringify([{ store: store.id, products: null }])]);
  await setSetting(mdb, 'agencyJobs', { off: [], people: { [nassimM]: 'directeur', [kamelM]: 'client_manager', [nadirM]: 'superviseur', [selmaM]: 'sponsor' } });
  await setSetting(mdb, 'teams', [
    { id: 'demo-kamel', name: 'Équipe Kamel', managerId: kamelM, agentIds: [nadirM] },
    { id: 'demo-nadir', name: 'Équipe Nadir', managerId: nadirM, agentIds: [selmaM] },
  ]);

  // the agency's orders so far: the small items' since the contract (made before the channel rule, they keep their side),
  // confirmed by its agents, followed by its suivi
  const people = async (partnerId: number) =>
    (await sdb.query('SELECT id, roles FROM profiles WHERE agency_id = $1 AND active ORDER BY id', [partnerId])).map((r: any) => ({ id: num(r.id), roles: r.roles as string[] }));
  const agents = await people(agency.id);
  const conf = agents.filter((p) => p.roles.includes('confirmation')).map((p) => p.id);
  const suivi = agents.filter((p) => p.roles.includes('suivi') && !p.roles.includes('confirmation')).map((p) => p.id);
  const since = new Date(now - 46 * DAY).toISOString();
  await sdb.query(
    `UPDATE orders o SET conf_agency_id = $1, follow_agency_id = $1, route_product_id = f.product_id
       FROM (SELECT DISTINCT ON (order_id) order_id, product_id FROM order_items ORDER BY order_id, id) f
      WHERE f.order_id = o.id AND f.product_id = ANY($2) AND o.created_at >= $3`,
    [agency.id, forAgency, since],
  );
  if (conf.length)
    await sdb.query(`UPDATE orders SET agent_id = ($2::bigint[])[1 + (id % $3)] WHERE conf_agency_id = $1 AND agent_id IS NOT NULL`, [agency.id, conf, conf.length]);
  if (suivi.length) await sdb.query(`UPDATE orders SET follow_agent_id = $2 WHERE follow_agency_id = $1 AND follow_agent_id IS NOT NULL`, [agency.id, suivi[0]]);

  // its second seller (the owner, 27 Nov 2026: « Tous les vendeurs » as with a real agency, two sellers or more): the demo
  // owner's boutique « Maison Fatima » gives it its bedding (its other products stay with its own team) and calls 6 times
  // before a cancel where the demo store keeps 3 — so each seller's own rules show side by side in the agency's lists
  await seedDemoBoutiques(t, { now });
  const fatima = await loadShop(t, { slug: DEMO_BOUTIQUES[0].slug });
  if (fatima) {
    const boss = await as(t, fatima, 'admin@demo.pilotix.dz', now);
    const fdb = t.shop(fatima.schema);
    const bedding = (await fdb.query('SELECT id FROM products WHERE sku = ANY($1) ORDER BY id', [['PARURE', 'RIDEAU', 'TAPIS']])).map((r: any) => num(r.id));
    await linkOf(agency, chiefA, ['confirmation', 'suivi', 'sav'], bedding, boss, 24);
    const there = (await fdb.query('SELECT id, roles FROM profiles WHERE agency_id = $1 AND active ORDER BY id', [agency.id])).map((r: any) => ({ id: num(r.id), roles: r.roles as string[] }));
    const fConf = there.filter((p) => p.roles.includes('confirmation')).map((p) => p.id);
    const fSuivi = there.filter((p) => p.roles.includes('suivi') && !p.roles.includes('confirmation')).map((p) => p.id);
    await fdb.query(
      `UPDATE orders o SET conf_agency_id = $1, follow_agency_id = $1, route_product_id = f.product_id
         FROM (SELECT DISTINCT ON (order_id) order_id, product_id FROM order_items ORDER BY order_id, id) f
        WHERE f.order_id = o.id AND f.product_id = ANY($2)`,
      [agency.id, bedding],
    );
    if (fConf.length)
      await fdb.query(`UPDATE orders SET agent_id = ($2::bigint[])[1 + (id % $3)] WHERE conf_agency_id = $1 AND agent_id IS NOT NULL`, [agency.id, fConf, fConf.length]);
    if (fSuivi.length) await fdb.query(`UPDATE orders SET follow_agent_id = $2 WHERE follow_agency_id = $1 AND follow_agent_id IS NOT NULL`, [agency.id, fSuivi[0]]);
    const calls = await getSetting(fdb, 'calls');
    await run(boss, 'admin.calls.save', { slots: calls.slots, tries: 6, firstMinutes: calls.firstMinutes, paceMinutes: calls.paceMinutes, cancelAfterNoAnswer: calls.cancelAfterNoAnswer });
  }

  // the agency's agent pay (Facturation › Paie, « Mes gains »): a confirmation plan and a suivi plan, given 40 days
  // ago (so last month's pay is ready); Yasmine has none yet (the chief's red alert)
  const base = { method: 'fixed', trigger: 'delivered', rate: 0, tiers: [0, 0, 0], thresholds: [10000, 20000], monthly: 0, bonus: { enabled: false, threshold: 100, amount: 0 }, upsell: { enabled: false, method: 'qty', rate: 0, trigger: 'delivered', ruleVersion: 2 } };
  const confPlan = await run(chiefA, 'management.planSave', { kind: 'agent', name: 'Confirmation · 120 DA par livrée', configuration: { ...base, agentTask: 'confirmation', rate: 120, upsell: { ...base.upsell, enabled: true } } });
  const suiviPlan = await run(chiefA, 'management.planSave', { kind: 'agent', name: 'Suivi · 60 DA par colis livré', configuration: { ...base, agentTask: 'suivi', rate: 60 } });
  const aid = async (email: string) => num((await t.shop(agency.schema).query('SELECT id FROM profiles WHERE email = $1', [email]))[0].id);
  for (const [email, task, planId] of [
    ['nora.agence@demo.pilotix.dz', 'confirmation', confPlan.id],
    ['ali.agence@demo.pilotix.dz', 'suivi', suiviPlan.id],
  ] as const)
    await run(chiefA, 'pay.assign', { personId: await aid(email), task, planId });
  // its chef d'équipe (the Caisse, 12 Dec 2026: « how much he made from each person »): Riad Bouzid leads Nora and
  // Yasmine, is paid 30 DA on each delivered order of theirs (Superviseur) and 120 DA on his own (Confirmation)
  const riad = await aid('riad.agence@demo.pilotix.dz');
  await setSetting(t.shop(agency.schema), 'teams', [
    { id: 'demo-riad', name: 'Équipe Riad', managerId: riad, agentIds: [await aid('nora.agence@demo.pilotix.dz'), await aid('yasmine.agence@demo.pilotix.dz')] },
  ]);
  const supPlan = await run(chiefA, 'management.planSave', { kind: 'agent', name: 'Superviseur · 30 DA par livrée de son équipe', configuration: { ...base, agentTask: 'superviseur', rate: 30 } });
  await run(chiefA, 'pay.assign', { personId: riad, task: 'superviseur', planId: supPlan.id });
  await run(chiefA, 'pay.assign', { personId: riad, task: 'confirmation', planId: confPlan.id });
  await t.shop(agency.schema).query('UPDATE pay_plan_terms SET effective_at = $1', [new Date(now - 40 * DAY).toISOString()]);
  await t.shop(agency.schema).query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', ['payAcompte', JSON.stringify({ max: 5000, fromDay: 1 })]);
  // the demo store pays it by price steps, since the contract began (made-up amounts; Paie et tarifs › Prix vendeurs shows
  // what each step leaves, 18 Dec 2026); Maison Fatima keeps the contract's one price, under what the team costs: in red
  const pricePlan = await run(chiefA, 'management.planSave', {
    kind: 'billing',
    name: 'Prix par palier',
    configuration: {
      ...base,
      method: 'tier',
      ranges: [
        { from: 0, to: 2000, amount: 230 },
        { from: 2001, to: 5000, amount: 270 },
        { from: 5001, to: 10000, amount: 330 },
        { from: 10001, to: null, amount: 420 },
      ],
      upsell: { ...base.upsell, enabled: true },
    },
  });
  await run(chiefA, 'management.billingPropose', { linkId: agencyLink, productId: 0, planId: pricePlan.id });
  const priceTerm = (await t.shop(agency.schema).query("SELECT id FROM management_billing_terms WHERE link_id = $1 AND status = 'pending'", [agencyLink]))[0];
  await run(owner, 'partners.decidePlan', { id: agencyLink, termId: num(priceTerm.id), accept: true });
  await t.shop(agency.schema).query('UPDATE management_billing_terms SET proposed_at = $2, effective_at = $2 WHERE id = $1', [num(priceTerm.id), new Date(now - 46 * DAY).toISOString()]);
  // a plan left on a job she does not do (Paie step 1, 11 Dec 2026: an agent's suivi salary that nobody could see,
  // written before Pilotix stopped such plans): Leïla does the SAV only — the board shows it in red, to stop
  const salary = { ...base, agentTask: 'suivi', method: 'none', monthly: 5000 };
  const oldSalary = await run(chiefA, 'management.planSave', { kind: 'agent', name: 'Suivi · salaire 5 000 DA', configuration: salary });
  const leila = await aid('leila.agence@demo.pilotix.dz');
  await t.shop(agency.schema).query("INSERT INTO pay_plan_terms (profile_id, task, plan_id, name, configuration, effective_at, reason) VALUES ($1, 'suivi', $2, $3, $4, $5, 'first')", [
    leila,
    oldSalary.id,
    'Suivi · salaire 5 000 DA',
    JSON.stringify(salary),
    new Date(now - 40 * DAY).toISOString(),
  ]);
  await t.shop(agency.schema).query("INSERT INTO pay_plan_slots (profile_id, task, plan_id) VALUES ($1, 'suivi', $2) ON CONFLICT DO NOTHING", [leila, oldSalary.id]);

  // the marketer's ad sets: its people's, on its products, with Meta's results of the last weeks
  const byEmail = async (email: string) => num((await sdb.query('SELECT id FROM profiles WHERE email = $1', [email]))[0].id);
  const [nadirId, selmaId] = [await byEmail('nadir.mk@demo.pilotix.dz'), await byEmail('selma.mk@demo.pilotix.dz')];
  const sets = [
    { id: '120300001', name: 'Lit parapluie — mamans 25-40', campaign: 'Bébé confort', product: forMarketer[0], who: nadirId, status: 'ACTIVE', days: 44, usd: 26, pur: 9 },
    { id: '120300002', name: 'Chaise haute — retargeting 30 j', campaign: 'Repas bébé', product: forMarketer[1], who: selmaId, status: 'ACTIVE', days: 30, usd: 15, pur: 6 },
    { id: '120300003', name: 'Tapis d’éveil — vidéo unboxing', campaign: 'Éveil', product: forMarketer[2], who: nadirId, status: 'PAUSED', days: 40, usd: 12, pur: 5, stopAfter: 22 },
  ];
  let seed = 7;
  const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
  for (const s of sets) {
    await sdb.query('INSERT INTO adsets (id, name, campaign, product_ids, marketer_id, status) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (id) DO NOTHING', [s.id, s.name, s.campaign, [s.product], s.who, s.status]);
// Include today so the partner dashboard also has data on the first day of a month.
    for (let d = s.days; d >= 0; d--) {
      if (s.stopAfter && s.days - d >= s.stopAfter) break;
      const day = new Date(now - d * DAY + 3_600_000).toISOString().slice(0, 10);
      const spend = Math.round(s.usd * (0.8 + rnd() * 0.4) * 100);
      const imp = Math.round((spend / 100 / 1.9) * 1000);
      await sdb.query(
        `INSERT INTO ad_insights (day, adset_id, spend_cents, impressions, reach, clicks, purchases, video_3s) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (day, adset_id) DO NOTHING`,
        [day, s.id, spend, imp, Math.round(imp / 1.6), Math.round(imp * 0.018), Math.max(0, Math.round(s.pur * (0.6 + rnd() * 0.8))), Math.round(imp * 0.28)],
      );
    }
  }
  // the dollar rate of the months with spend (the marketers' pay is counted with it)
  for (const m of [ym(now - 60 * DAY), ym(now - 30 * DAY), ym(now)]) await sdb.query('INSERT INTO fx_rates (ym, rate) VALUES ($1, 250) ON CONFLICT (ym) DO NOTHING', [m]);
  // the stopped one was judged « réussi » by the store
  await run(owner, 'mk.force', { ids: ['120300003'], st: 'ok' });

  // the marketing agency's pay (Paie et tarifs, « Mes gains »; the owner's choices of 17 Dec 2026): one plan per job,
  // given 40 days ago (so last month's pay is ready) — Nassim the Directeur (salary + 20 % of the agency's net profit),
  // Kamel the Client manager (salary + 2 000 DA per réussi at his seller), Nadir the Superviseur (3 000 DA per réussi
  // of his team, 5 % of its profit) and, with Selma, the Agent sponsor plan on his own ad sets
  const mkBase = { ...base, method: 'none', rate: 0, perSuccess: 0, profitRate: 0, successBonus: null };
  const mkPlan = (name: string, task: string, more: object) => run(chiefM, 'management.planSave', { kind: 'agent', name, configuration: { ...mkBase, agentTask: task, ...more } });
  const dirPlan = await mkPlan('Directeur · 80 000 DA + 20 % du bénéfice', 'directeur', { monthly: 80000, profitRate: 20 });
  const cmPlan = await mkPlan('Client manager · 40 000 DA + 2 000 DA par réussi', 'client_manager', { monthly: 40000, perSuccess: 2000 });
  const teamPlan = await mkPlan('Superviseur · 3 000 DA par réussi de son équipe + 5 %', 'superviseur', { perSuccess: 3000, profitRate: 5 });
  const sponsorPlan = await mkPlan('Agent sponsor · 30 000 DA + 10 000 DA par réussi + 10 %', 'sponsor', { monthly: 30000, perSuccess: 10000, profitRate: 10, successBonus: { after: 2, amount: 5000 } });
  for (const [personId, task, planId] of [
    [nassimM, 'directeur', dirPlan.id],
    [kamelM, 'client_manager', cmPlan.id],
    [nadirM, 'superviseur', teamPlan.id],
    [nadirM, 'sponsor', sponsorPlan.id],
    [selmaM, 'sponsor', sponsorPlan.id],
  ] as const)
    await run(chiefM, 'pay.assign', { personId, task, planId });
  await mdb.query('UPDATE pay_plan_terms SET effective_at = $1', [new Date(now - 40 * DAY).toISOString()]);
  // its acompte rule (as the agency's), and its charges of last month (the Directeur's share is counted after them)
  await mdb.query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', ['payAcompte', JSON.stringify({ max: 10000, fromDay: 1 })]);
  await mdb.query('INSERT INTO agency_charges (month, label, amount, created_by) VALUES ($1, $2, $3, $4), ($1, $5, $6, $4)', [ym(now - 30 * DAY), 'Loyer du bureau', 35000, nassimM, 'Internet et téléphone', 6000]);

  // bills: last month's asked by both; the store paid the agency's (the agency still has to say « reçu »)
  const last = ym(now - 30 * DAY);
  const ask = async (chief: Ctx, id: number) => {
    try {
      await run(chief, 'agency.billRequest', { id, month: last });
    } catch {
      // nothing to ask for that month: no bill
    }
  };
  await ask(chiefA, agencyLink);
  await ask(chiefM, marketerLink);
  const bill = (await t.platform.query('SELECT id FROM platform.agency_bills WHERE link_id = $1 AND month = $2', [agencyLink, last]))[0];
  if (bill) await run(owner, 'partners.billPaid', { billId: num(bill.id) });
  // asked at the start of this month, paid a few days later (never in the future)
  const monthStart = Date.parse(`${ym(now)}-01T00:00:00Z`) - 3_600_000;
  const asked = Math.min(now - 3_600_000, monthStart + 1.4 * DAY);
  const paid = Math.min(now - 1_800_000, asked + 3 * DAY);
  await t.platform.query(
    `UPDATE platform.agency_bills SET requested_at = $3, paid_at = CASE WHEN paid_at IS NULL THEN NULL ELSE $4::timestamptz END WHERE link_id = ANY($1) AND month = $2`,
    [[agencyLink, marketerLink], last, new Date(asked).toISOString(), new Date(paid).toISOString()],
  );
  return { agencyId: agency.id, marketerId: marketer.id };
}
