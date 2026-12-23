import type { Db } from '../db';
import { num } from '../db';
import { makeSession } from '../rpc';
import { setRaw } from '../modules/admin';
import { pilotRun } from '../modules/adsmgr';
import { toProfile } from '../modules/users';
import { SQL_FOLLOW_DELIVERED } from '@pilotix/shared';

/**
 * Demo data for Pilot Ads (Marketing › Publicité): the campaigns of the demo ad sets with their daily budgets (one
 * campaign holds its budget itself: Advantage+), a messages campaign whose orders came from the chats, the log of the
 * last changes (one raise of the marketer waiting for the owner's yes), launches (two live, one waiting, one draft),
 * the audiences built from the shop's own customers, and Pilote auto's suggestions, worked out by its own rules.
 */
export async function seed(db: Db, users: Record<string, number>, now: number): Promise<void> {
  const iso = (msAgo: number) => new Date(now - msAgo).toISOString();
  const H = 3_600_000;
  const D = 24 * H;
  const acct = '120211887';
  const ens = num((await db.query("SELECT product_ids[1] AS p FROM adsets WHERE id = '120200002'"))[0]?.p);
  const pous = num((await db.query("SELECT product_ids[1] AS p FROM adsets WHERE id = '120200001'"))[0]?.p);

  // the campaigns: three with their ad sets' own budgets, « Puériculture » with the campaign's (Advantage+)
  await db.query(
    `INSERT INTO ad_campaigns (id, account_id, name, objective, status, daily_budget_cents, bid_strategy, changed_at) VALUES
      ('120330001',$1,'Bébé confort','OUTCOME_SALES','ACTIVE',NULL,NULL,NULL),
      ('120330002',$1,'Vêtements','OUTCOME_SALES','ACTIVE',NULL,NULL,NULL),
      ('120330003',$1,'Puériculture','OUTCOME_SALES','ACTIVE',1800,'LOWEST_COST_WITHOUT_CAP',$2),
      ('120330004',$1,'Nouveautés','OUTCOME_SALES','ACTIVE',NULL,NULL,NULL),
      ('120330005',$1,'Ensemble bébé — messages','OUTCOME_ENGAGEMENT','ACTIVE',NULL,NULL,$3)
     ON CONFLICT (id) DO NOTHING`,
    [acct, iso(9 * D), iso(11 * D)],
  );
  // the life ad circle's two campaigns, made empty from « Lancer une pub » (nothing in them yet: they spend nothing)
  await db.query(
    `INSERT INTO ad_campaigns (id, account_id, name, objective, status, daily_budget_cents, bid_strategy, kind, changed_at) VALUES
      ('120330016',$1,'TEST','OUTCOME_SALES','ACTIVE',NULL,NULL,'test',$2),
      ('120330017',$1,'SCALE','OUTCOME_SALES','ACTIVE',NULL,NULL,'scale',$2)
     ON CONFLICT (id) DO NOTHING`,
    [acct, iso(2 * D)],
  );
  const sets: [string, string, number | null, string, string | null][] = [
    ['120200001', '120330001', 2200, 'sales', iso(30 * H)],
    ['120200003', '120330001', 1500, 'sales', iso(52 * H)],
    ['120200006', '120330001', 900, 'sales', iso(4 * D)],
    ['120200007', '120330001', 2600, 'sales', null],
    ['120200002', '120330002', 1200, 'sales', iso(6 * D)],
    ['120200004', '120330003', null, 'sales', null],
    ['120200008', '120330003', null, 'sales', null],
    ['120200005', '120330004', 600, 'sales', iso(20 * D)],
  ];
  for (const [id, camp, cents, goal, changed] of sets)
    await db.query(`UPDATE adsets SET campaign_id = $2, account_id = $3, daily_budget_cents = $4, goal = $5, currency = 'USD', changed_at = $6 WHERE id = $1`, [id, camp, acct, cents, goal, changed]);

  // a messages campaign (Messenger + WhatsApp): its orders came from Dellal's chats, each knowing its ad
  await db.query(
    `INSERT INTO adsets (id, name, campaign, campaign_id, account_id, daily_budget_cents, goal, product_ids, marketer_id, status, currency, changed_at)
     VALUES ('120200009','Ensemble bébé — Messenger + WhatsApp','Ensemble bébé — messages','120330005',$1,1000,'messages',$2,$3,'ACTIVE','USD',$4) ON CONFLICT (id) DO NOTHING`,
    [acct, ens ? [ens] : [], users.marketer, iso(11 * D)],
  );
  await db.query(`INSERT INTO ads (id, adset_id, name, status, is_video) VALUES ('120210000090','120200009','Vidéo ensemble — écrivez-nous','ACTIVE',true) ON CONFLICT (id) DO NOTHING`);
  let s = 4242;
  const rnd = () => (s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296;
  const day0 = new Date(now).toISOString().slice(0, 10);
  for (let k = 10; k >= 0; k--) {
    const day = new Date(Date.parse(day0 + 'T00:00:00Z') - k * D).toISOString().slice(0, 10);
    const cents = Math.round((8 + rnd() * 4) * 100);
    const imp = Math.round((cents / 100 / 1.7) * 1000);
    const reach = Math.round(imp / 1.4);
    const clicks = Math.round(imp * 0.018);
    const v3 = Math.round(imp * 0.3);
    await db.query(
      `INSERT INTO ad_insights (day, adset_id, spend_cents, impressions, reach, clicks, lpv, purchases, video_3s, thruplays) VALUES ($1,'120200009',$2,$3,$4,$5,0,0,$6,$7) ON CONFLICT (day, adset_id) DO NOTHING`,
      [day, cents, imp, reach, clicks, v3, Math.round(v3 * 0.25)],
    );
    await db.query(
      `INSERT INTO ad_daily (day, ad_id, adset_id, spend_cents, impressions, reach, clicks, lpv, purchases, video_3s, thruplays) VALUES ($1,'120210000090','120200009',$2,$3,$4,$5,0,0,$6,$7) ON CONFLICT (day, ad_id) DO NOTHING`,
      [day, cents, imp, reach, clicks, v3, Math.round(v3 * 0.25)],
    );
  }
  if (ens)
    await db.query(
      `UPDATE orders o SET utm = COALESCE(o.utm, '{}'::jsonb) || '{"utm_source":"facebook","utm_medium":"chat","ad_id":"120210000090","adset_id":"120200009"}'::jsonb, adset_id = '120200009'
       WHERE o.id IN (SELECT o2.id FROM orders o2 JOIN order_items i ON i.order_id = o2.id AND i.product_id = $1
                      WHERE o2.created_at >= $2 AND o2.channel <> 'landing' AND NOT o2.is_exchange ORDER BY o2.created_at DESC LIMIT 24)`,
      [ens, iso(10 * D)],
    );

  // the log of the last changes: a raise of the owner, a trim of Pilote auto, a pause of the marketer, and a raise the
  // marketer asked for that waits for the owner (66 %: above the 30 % the owner allows without a yes)
  const log: [string, string, string, string, object, object, string, string | null, string, string | null, number | null, number][] = [
    ['adset', '120200001', 'Poussette — Algérie 25-45', 'budget', { status: 'ACTIVE', budgetCents: 1800 }, { status: 'ACTIVE', budgetCents: 2200 }, 'person', null, 'done', null, users.vendeur, 30 * H],
    ['adset', '120200003', 'Lit parapluie — retargeting 30 j', 'budget', { status: 'ACTIVE', budgetCents: 1900 }, { status: 'ACTIVE', budgetCents: 1500 }, 'rule', 'trim', 'done', 'trim', null, 52 * H],
    ['adset', '120200006', 'Poussette — avis mamans', 'pause', { status: 'ACTIVE', budgetCents: 900 }, { status: 'PAUSED', budgetCents: 900 }, 'person', null, 'done', null, users.marketer, 4 * D],
    ['adset', '120200002', 'Ensemble bébé — mamans', 'budget', { status: 'ACTIVE', budgetCents: 1200 }, { budgetCents: 2000 }, 'person', null, 'waiting_yes', 'Hausse de 67 % : au-dessus de 30 %, le propriétaire dit oui.', users.marketer, 5 * H],
  ];
  for (const [level, id, name, op, before, after, source, rule, status, why, by, ago] of log)
    await db.query(
      `INSERT INTO ad_actions (level, object_id, object_name, op, before, after, source, rule_key, status, why, by_user, created_at, done_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [level, id, name, op, JSON.stringify(before), JSON.stringify(after), source, rule, status, why, by, iso(ago), status === 'done' ? iso(ago) : null],
    );

  // the launches: three live (made with « Lancer une pub »; the marketer's « avis mamans » paused since, so « En pause »),
  // a marketer's waiting for the owner, a draft
  const spec = (goal: string, name: string, productId: number | null, usd: number, extra: object = {}) =>
    JSON.stringify({ goal, productId, name, mediaIds: [], text: { primary: '', headline: '' }, channels: ['messenger'], welcome: null, phone: null, formId: null, newForm: null, postId: null, budgetUsd: usd, budgetLevel: 'adset', split: 'one', excludeWilayas: [], ageMin: 18, ageMax: 65, genders: [], advantageAudience: true, useAudiences: true, bid: null, start: null, pixelId: null, ...extra });
  const L = await db.query(
    `INSERT INTO ad_launches (mode, goal, product_id, name, spec, budget_cents, status, step, campaign_id, adset_ids, by_user, approved_by, created_at, updated_at, live_at) VALUES
      ('simple','sales',$1,'Poussette — Algérie 25-45',$3,2200,'live','done','120330001','{120200001}',$5,NULL,$7,$7,$7),
      ('pro','messages',$2,'Ensemble bébé — messages',$4,1000,'live','done','120330005','{120200009}',$5,$6,$8,$8,$8),
      ('simple','sales',$1,'Poussette — avis mamans',$9,900,'live','done','120330001','{120200006}',$5,NULL,$10,$10,$10)
     RETURNING id`,
    [
      pous || null,
      ens || null,
      spec('sales', 'Poussette — Algérie 25-45', pous || null, 22),
      spec('messages', 'Ensemble bébé — messages', ens || null, 10, { channels: ['messenger', 'whatsapp'] }),
      users.marketer,
      users.vendeur,
      iso(28 * D),
      iso(11 * D),
      spec('sales', 'Poussette — avis mamans', pous || null, 9),
      iso(6 * D),
    ],
  );
  await db.query(`UPDATE adsets SET launch_id = $1 WHERE id = '120200001'`, [num(L[0].id)]);
  await db.query(`UPDATE adsets SET launch_id = $1 WHERE id = '120200009'`, [num(L[1].id)]);
  await db.query(`UPDATE adsets SET launch_id = $1 WHERE id = '120200006'`, [num(L[2].id)]);
  await db.query(`UPDATE ad_campaigns SET launch_id = $1 WHERE id = '120330001'`, [num(L[0].id)]);
  await db.query(`UPDATE ad_campaigns SET launch_id = $1 WHERE id = '120330005'`, [num(L[1].id)]);
  await db.query(
    `INSERT INTO ad_launches (mode, goal, product_id, name, spec, budget_cents, status, by_user, created_at, updated_at) VALUES
      ('simple','calls',$1,'Poussette — appels',$2,1500,'waiting_yes',$4,$5,$5),
      ('simple','form',$1,'Poussette — formulaire',$3,800,'draft',$4,$6,$6)`,
    [pous || null, spec('calls', 'Poussette — appels', pous || null, 15, { phone: '+213661223344' }), spec('form', 'Poussette — formulaire', pous || null, 8), users.marketer, iso(3 * H), iso(26 * H)],
  );

  // a group of Landing pages › Groupes sold by one ad (Lancer une pub › a group, 20 Nov 2026): its ad set sells the
  // group's products, and the last landing orders of those products came through the group's page (utm « g »), so
  // « Mes pubs » shows the group's own card with what sold
  const grp = (await db.query(`SELECT id, slug, title, items FROM landing_groups ORDER BY id LIMIT 1`))[0];
  const grpPages = grp ? ((typeof grp.items === 'string' ? JSON.parse(grp.items) : grp.items) as { pageId: number }[]).map((x) => Number(x.pageId)) : [];
  const grpProducts = grpPages.length
    ? (await db.query(`SELECT DISTINCT product_id FROM landing_pages WHERE id = ANY($1) AND product_id IS NOT NULL`, [grpPages])).map((r: any) => num(r.product_id))
    : [];
  if (grp && grpProducts.length) {
    // in « Puériculture », whose budget is the campaign's (Advantage+): the shop's day stays what it was
    await db.query(
      `INSERT INTO adsets (id, name, campaign, campaign_id, account_id, daily_budget_cents, goal, product_ids, group_id, marketer_id, status, currency, changed_at)
       VALUES ('120200010','Groupe bébé — Algérie','Puériculture','120330003',$1,NULL,'sales',$2,$3,$4,'ACTIVE','USD',$5) ON CONFLICT (id) DO NOTHING`,
      [acct, grpProducts, num(grp.id), users.marketer, iso(9 * D)],
    );
    await db.query(`INSERT INTO ads (id, adset_id, name, status, is_video) VALUES ('120210000100','120200010','Vidéo — tous les produits','ACTIVE',true) ON CONFLICT (id) DO NOTHING`);
    for (let k = 9; k >= 0; k--) {
      const day = new Date(Date.parse(day0 + 'T00:00:00Z') - k * D).toISOString().slice(0, 10);
      const cents = Math.round((10 + rnd() * 4) * 100);
      const imp = Math.round((cents / 100 / 1.9) * 1000);
      const reach = Math.round(imp / 1.35);
      const clicks = Math.round(imp * 0.021);
      const lpv = Math.round(clicks * 0.78);
      const pur = Math.round(lpv * 0.03);
      const v3 = Math.round(imp * 0.27);
      const vals = [day, cents, imp, reach, clicks, lpv, pur, v3, Math.round(v3 * 0.22)];
      await db.query(
        `INSERT INTO ad_insights (day, adset_id, spend_cents, impressions, reach, clicks, lpv, purchases, video_3s, thruplays) VALUES ($1,'120200010',$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (day, adset_id) DO NOTHING`,
        vals,
      );
      await db.query(
        `INSERT INTO ad_daily (day, ad_id, adset_id, spend_cents, impressions, reach, clicks, lpv, purchases, video_3s, thruplays) VALUES ($1,'120210000100','120200010',$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (day, ad_id) DO NOTHING`,
        vals,
      );
    }
    // a group page's order is one of its products (the page the customer picked), its upsells after: its first line
    await db.query(
      `UPDATE orders o SET utm = COALESCE(o.utm, '{}'::jsonb) || jsonb_build_object('g', $1::text, 'adset_id', '120200010', 'ad_id', '120210000100', 'utm_campaign', 'Puériculture')
       WHERE o.id IN (SELECT f.order_id FROM (SELECT DISTINCT ON (i.order_id) i.order_id, i.product_id FROM order_items i ORDER BY i.order_id, i.is_upsell, i.id) f
                        JOIN orders o2 ON o2.id = f.order_id
                      WHERE f.product_id = ANY($2) AND o2.created_at >= $3 AND o2.created_at < $4 AND o2.channel = 'landing' AND NOT o2.is_exchange
                      ORDER BY o2.created_at DESC LIMIT 24)`,
      [String(grp.slug), grpProducts, iso(9 * D), iso(2 * D)],
    );
    const gl = await db.query(
      `INSERT INTO ad_launches (mode, goal, product_id, name, spec, budget_cents, status, step, campaign_id, adset_ids, by_user, created_at, updated_at, live_at)
       VALUES ('pro','sales',NULL,'Groupe bébé — Algérie',$1,1800,'live','done','120330003','{120200010}',$2,$3,$3,$3) RETURNING id`,
      [spec('sales', 'Groupe bébé — Algérie', null, 18, { groupId: num(grp.id), budgetLevel: 'campaign' }), users.marketer, iso(9 * D)],
    );
    await db.query(`UPDATE adsets SET launch_id = $1 WHERE id = '120200010'`, [num(gl[0].id)]);
  }

  // the audiences from the shop's own customers: returners and fake orders left out of the ads (owner's choice), and
  // the two lists Meta fills by itself from the pages' events (the browsers behind fake orders and competitors)
  const count = async (where: string) => num((await db.query(`SELECT count(DISTINCT phone) AS n FROM sales WHERE ${where}`))[0]?.n);
  await db.query(
    `INSERT INTO ad_audiences (kind, is_on, meta_id, size, status, synced_at) VALUES
      ('returners', true, '23851000000000001', $1, 'ready', $4),
      ('fake', true, '23851000000000002', $2, 'ready', $4),
      ('fakeorder', true, '23851000000000003', 0, 'ready', $4),
      ('competitor', true, '23851000000000004', 0, 'ready', $4),
      ('buyers', false, NULL, $3, 'off', NULL)
     ON CONFLICT (kind) DO NOTHING`,
    [await count(`follow_status IN ('returned','lost')`), await count(`conf_status IN ('fake','wrong_number')`), await count(`follow_status IN (${SQL_FOLLOW_DELIVERED})`), iso(5 * H)],
  );

  // « Acheteurs par produit »: the two most delivered products, their buyers left out of their own ads; the first one's
  // lookalike too (the demo has too few buyers: it says how many are missing)
  const top = await db.query(
    `SELECT i.product_id AS id, count(DISTINCT s.phone) AS n FROM sales s JOIN order_items i ON i.order_id = s.id JOIN products p ON p.id = i.product_id AND NOT p.is_service
      WHERE s.follow_status IN (${SQL_FOLLOW_DELIVERED}) GROUP BY i.product_id ORDER BY n DESC, i.product_id LIMIT 2`,
  );
  for (const [k, r] of top.entries())
    await db.query(
      `INSERT INTO ad_product_audiences (product_id, kind, is_on, meta_id, size, status, synced_at) VALUES ($1,'buyers',true,$2,$3,'ready',$4) ON CONFLICT (product_id, kind) DO NOTHING`,
      [num(r.id), `2385100000000010${k}`, num(r.n), iso(5 * H)],
    );
  if (top[0]) await db.query(`INSERT INTO ad_product_audiences (product_id, kind, is_on, size, status) VALUES ($1,'lookalike',true,$2,'small') ON CONFLICT (product_id, kind) DO NOTHING`, [num(top[0].id), num(top[0].n)]);

  // « Pubs faites à la main »: two new ad sets made in Meta's Ads Manager that Pilotix gave the lists to, and two
  // older ones without them, only listed (a list added to an ad set that runs restarts its learning)
  const M = 60_000;
  await setRaw(db, 'pilot_ads_hand', {
    on: true,
    checkedAt: iso(4 * M),
    error: null,
    lists: 4,
    fixed: [
      { id: '120200011', name: 'Bureau pliable — test vidéo', campaign: 'TEST', added: 4, at: iso(12 * M) },
      { id: '120200012', name: 'Vélo 16 pouces — test vidéo', campaign: 'TEST', added: 4, at: iso(3 * H) },
    ],
    missing: [
      { id: '120200005', name: 'Test vidéo tapis d’éveil', campaign: 'Nouveautés', status: 'ACTIVE', created: iso(20 * D), lacks: 2, error: null },
      { id: '120200006', name: 'Poussette — avis mamans', campaign: 'Bébé confort', status: 'PAUSED', created: iso(4 * D), lacks: 4, error: null },
    ],
    tries: {},
  });

  // « Paramètres d’URL »: three new ads made in Meta that Pilotix gave the parameters to (a Flexible one too), and three
  // still without them: an older one that runs, a new one Meta had already shown (never touched: its learning would
  // start again; nothing in its URL parameters, so Meta's own numbers find its orders), a catalogue ad
  await setRaw(db, 'pilot_ads_tags', {
    on: true,
    checkedAt: iso(4 * M),
    error: null,
    fixed: [
      { id: '120200021', name: 'Poussette pliable — vidéo POV', campaign: 'TEST', adsetId: '120200011', at: iso(25 * M) },
      { id: '120200016', name: 'Tapis d’éveil — Flexible, 3 accroches', campaign: 'TEST', adsetId: '120200006', at: iso(2 * H) },
      { id: '120200022', name: 'Vélo 16 pouces — avis client', campaign: 'TEST', adsetId: '120200012', at: iso(4 * H) },
    ],
    missing: [
      { id: '120200015', name: 'Chaise haute — la publication gagnante', campaign: 'SCALE', adsetId: '120200005', status: 'ACTIVE', created: iso(6 * D), why: 'old', error: null, empty: false },
      { id: '120200018', name: 'Bavoirs — vidéo POV', campaign: 'TEST', adsetId: '120200006', status: 'ACTIVE', created: iso(5 * H), why: 'running', error: null, empty: true },
      { id: '120200017', name: 'Catalogue — tous les produits', campaign: 'Catalogue', adsetId: '120200006', status: 'PAUSED', created: iso(9 * D), why: 'old', error: null, empty: false },
    ],
    tries: {},
  });

  // the bid limit typed for each product in « Lancer une pub » (dinars): the Pilotix extension judges each ad's cost per
  // confirmed order by it in Ads Manager
  const limits: Record<string, number> = {};
  for (const r of await db.query(`SELECT DISTINCT product_ids[1] AS p FROM adsets WHERE product_ids[1] IS NOT NULL`)) limits[String(num(r.p))] = 2200;
  await setRaw(db, 'pilot_ads_bid_limits', limits);

  // Pilote auto's suggestions: its own rules on these numbers, as the job does every 15 minutes
  const admin = (await db.query('SELECT * FROM profiles WHERE id = $1', [users.admin]))[0];
  if (admin) await pilotRun({ db, session: makeSession(toProfile(admin)), now: () => now, emit: () => undefined });
}
