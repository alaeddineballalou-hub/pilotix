// Base data (every install) and demo data (preview only). All demo people, phones and orders are invented.
import { CONF_TODO, ConfStatus, FollowStatus, type Language, SQL_FOLLOW_BACK, SQL_FOLLOW_TO_PREPARE, FOLLOW_TO_PREPARE } from '@pilotix/shared';
import { fakeTracking } from './couriers/demo';
import { Db, num } from './db';
import { UPSELL_BACKFILL } from './migrations/020_upsell';
import { hashPassword } from './modules/users';
import { DEFAULT_SETTINGS, setSetting } from './settings';
import { setRaw } from './modules/admin';
import { montageProductId } from './modules/montage';
import { seed as seed_orders } from './seeds/orders';
import { seed as seed_confirmation, seedEnCours } from './seeds/confirmation';
import { seed as seed_stats } from './seeds/stats';
import { seed as seed_catalog } from './seeds/catalog';
import { seed as seed_stock } from './seeds/stock';
import { seed as seed_customers } from './seeds/customers';
import { seed as seed_suivi, seedSuiviResolved, seedSuiviWork, seedSwaps } from './seeds/suivi';
import { seed as seed_sav } from './seeds/sav';
import { seed as seed_delivery, seedZrFees } from './seeds/delivery';
import { seed as seed_zr } from './seeds/zr';
import { seed as seed_cash } from './seeds/cash';
import { seed as seed_pay, seedPayTakeback } from './seeds/pay';
import { seed as seed_faults } from './seeds/faults';
import { seed as seed_admin } from './seeds/admin';
import { seed as seed_ads, seedAdLinks } from './seeds/ads';
import { seed as seed_dellal, seedPhotoChat, seedSizeChart } from './seeds/dellal';
import { seed as seed_cm } from './seeds/cm';
import { seed as seed_leads } from './seeds/leads';
import { seed as seed_campaigns } from './seeds/campaigns';
import { seed as seed_metacatalog } from './seeds/metacatalog';
import { seed as seed_cmplan } from './seeds/cmplan';
import { seed as seed_notify } from './seeds/notify';
import { seed as seed_landing, seedTeamLists, seedVisits } from './seeds/landing';
import { seed as seed_spy } from './seeds/spy';
import { seed as seed_pilotads } from './seeds/pilotads';
import { seed as seed_partners } from './seeds/partners';
import { seed as seed_automations } from './seeds/automations';
import { seed as seed_inbox } from './seeds/inbox';
import { seed as seed_promo } from './seeds/promo';

/** First admin + one warehouse. Used by the real server on first start. */
export async function seedBase(db: Db, admin: { email: string; password: string; name?: string }) {
  if (admin.password.length < 10) throw new Error('Admin password must be at least 10 characters');
  await db.query(
    `INSERT INTO profiles (name, email, password_hash, roles) VALUES ($1,$2,$3,'{admin}') ON CONFLICT (email) DO NOTHING`,
    [admin.name ?? 'Administrateur', admin.email.toLowerCase(), await hashPassword(admin.password)],
  );
  const wh = await db.query('SELECT id FROM warehouses LIMIT 1');
  if (!wh.length) await db.query(`INSERT INTO warehouses (name, wilaya_id, commune, is_default) VALUES ('Dépôt principal', 16, 'Alger', true)`);
}

// ---------------------------------------------------------------- demo
let seed = 20261021;
const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
const pick = <T>(a: readonly T[]): T => a[Math.floor(rnd() * a.length)];
const chance = (p: number) => rnd() < p;

export { DEMO_ACCOUNTS, DEMO_PASSWORD } from '@pilotix/shared';
import { DEMO_ACCOUNTS, DEMO_PASSWORD } from '@pilotix/shared';

export const FIRST = ['Amine', 'Yacine', 'Sofiane', 'Karim', 'Walid', 'Nassim', 'Riad', 'Mehdi', 'Bilal', 'Hichem', 'Lyes', 'Anis', 'Amel', 'Samira', 'Nadia', 'Lina', 'Sarah', 'Imane', 'Meriem', 'Yasmine', 'Rania', 'Khadidja', 'Asma', 'Selma', 'Fatima', 'Mohamed', 'Abdelkader', 'Houda'];
export const LAST = ['Benali', 'Bouzid', 'Haddad', 'Mansouri', 'Belkacem', 'Cherif', 'Saidi', 'Boudiaf', 'Ait Ahmed', 'Kaci', 'Meziane', 'Hamidi', 'Rahmani', 'Zerrouki', 'Brahimi', 'Lounis', 'Touati', 'Benyahia', 'Djebbar', 'Ouali', 'Bensalem', 'Khelifi'];
export const PLACES: [number, string[]][] = [
  [16, ['Bab Ezzouar', 'Hydra', 'Kouba', 'Bir Mourad Raïs', 'Chéraga', 'El Harrach', 'Dely Ibrahim', 'Bordj El Kiffan', 'Rouiba']],
  [16, ['Baraki', 'Draria', 'Saoula']],
  [31, ['Oran', 'Bir El Djir', 'Es Senia', 'Arzew']],
  [25, ['Constantine', 'El Khroub', 'Ali Mendjeli']],
  [9, ['Blida', 'Boufarik', 'Ouled Yaïch']],
  [19, ['Sétif', 'El Eulma']],
  [23, ['Annaba', 'El Bouni']],
  [6, ['Béjaïa', 'Akbou']],
  [15, ['Tizi Ouzou', 'Azazga']],
  [35, ['Boumerdès', 'Thénia']],
  [42, ['Tipaza', 'Koléa']],
  [5, ['Batna']],
  [60, ['Barika']],
  [13, ['Tlemcen', 'Maghnia']],
  [30, ['Ouargla', 'Hassi Messaoud']],
  [47, ['Ghardaïa']],
  [7, ['Biskra']],
  [10, ['Bouira']],
  [68, ['Bou Saâda']],
];
export const PRODUCTS = [
  { name: 'Poussette canne pliable', sku: 'PX-POU', price: 12900, cost: 7200, w: 6, variants: ['Gris', 'Bleu marine', 'Rose'], packs: [], maxD: 1000 },
  { name: 'Ensemble bébé 3 pièces', sku: 'PX-ENS', price: 2900, cost: 1100, w: 0.4, variants: ['0-3 mois', '3-6 mois', '6-12 mois'], packs: [{ qty: 2, price: 5200 }, { qty: 3, price: 7500 }], maxD: 300 },
  { name: 'Biberon anti-colique 260 ml', sku: 'PX-BIB', price: 1500, cost: 600, w: 0.2, variants: [], packs: [{ qty: 3, price: 3900 }], maxD: 200 },
  { name: 'Lit parapluie', sku: 'PX-LIT', price: 15900, cost: 9100, w: 9, variants: ['Gris', 'Beige'], packs: [], maxD: 1500 },
  { name: 'Chaise haute évolutive', sku: 'PX-CHA', price: 8900, cost: 4800, w: 7, variants: [], packs: [], maxD: 800 },
  { name: 'Sac à langer à dos', sku: 'PX-SAC', price: 4500, cost: 2000, w: 0.8, variants: ['Noir', 'Camel'], packs: [], maxD: 400 },
  { name: 'Tapis d’éveil musical', sku: 'PX-TAP', price: 5900, cost: 2900, w: 1.5, variants: [], packs: [], maxD: 500 },
  { name: 'Thermomètre frontal', sku: 'PX-THE', price: 2400, cost: 900, w: 0.2, variants: [], packs: [], maxD: 200 },
  { name: 'Lot de 6 bodies coton', sku: 'PX-BOD', price: 3200, cost: 1300, w: 0.5, variants: ['Naissance', '3 mois', '6 mois', '12 mois'], packs: [], maxD: 300 },
  { name: 'Écharpe de portage', sku: 'PX-ECH', price: 3900, cost: 1600, w: 0.6, variants: ['Gris chiné', 'Vert sauge'], packs: [], maxD: 300 },
];
const EXTRA_PRODUCTS = [
  { name: 'Veilleuse rechargeable silicone', sku: 'PX-VEI', price: 2700, cost: 1050, w: 0.3, variants: ['Ourson', 'Lapin'], packs: [], maxD: 200 },
  { name: 'Couverture bébé coton', sku: 'PX-COU', price: 3400, cost: 1400, w: 0.7, variants: ['Écru', 'Rose', 'Bleu'], packs: [], maxD: 300 },
  { name: 'Stérilisateur vapeur 6 biberons', sku: 'PX-STE', price: 7900, cost: 4200, w: 2.2, variants: [], packs: [], maxD: 500 },
  { name: 'Barrière de sécurité escalier', sku: 'PX-BAR', price: 6900, cost: 3500, w: 4, variants: ['Blanc', 'Noir'], packs: [], maxD: 500 },
  { name: 'Gourde enfant inox 350 ml', sku: 'PX-GOU', price: 2200, cost: 850, w: 0.3, variants: ['Vert', 'Violet'], packs: [{ qty: 2, price: 3900 }], maxD: 200 },
  { name: 'Organisateur de poussette', sku: 'PX-ORG', price: 1900, cost: 650, w: 0.4, variants: [], packs: [], maxD: 200 },
];

async function bulkInsert(db: Db, table: string, cols: string[], rows: unknown[][], returning = '') {
  const out: any[] = [];
  for (let i = 0; i < rows.length; i += 200) {
    const chunk = rows.slice(i, i + 200);
    const params: unknown[] = [];
    const values = chunk.map((r) => `(${r.map((v) => (params.push(v), `$${params.length}`)).join(',')})`).join(',');
    out.push(...(await db.query(`INSERT INTO ${table} (${cols.join(',')}) VALUES ${values} ${returning}`, params)));
  }
  return out;
}

const iso = (t: number) => new Date(t).toISOString();

/**
 * The Community manager's orders in the demo: typed orders of a chat or a call of these last weeks become hers — some
 * delivered, some cancelled or back, some at the dépôt (one handed over, not taken yet), some on the road with their
 * company, some still to call — so each of her lists shows some (Confirmées and En livraison too).
 */
async function seedCmOrders(db: Db, cm: number, now: number) {
  const base = `channel IN ('facebook', 'instagram', 'whatsapp', 'appel') AND conversation_id IS NULL AND landing_id IS NULL AND NOT is_exchange
    AND source IS NULL AND created_at > $1::timestamptz - interval '24 days'`;
  const ids = (
    await db.query(
      `(SELECT id FROM orders WHERE ${base} AND follow_status = 'delivered' ORDER BY created_at DESC, id DESC LIMIT 6)
       UNION ALL (SELECT id FROM orders WHERE ${base} AND (conf_status = 'cancelled' OR follow_status IN (${SQL_FOLLOW_BACK})) ORDER BY created_at DESC, id DESC LIMIT 3)
       UNION ALL (SELECT id FROM orders WHERE ${base} AND follow_status IN (${SQL_FOLLOW_TO_PREPARE}) ORDER BY created_at DESC, id DESC LIMIT 2)
       UNION ALL (SELECT id FROM orders WHERE ${base} AND follow_status = 'shipped' AND taken_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 1)
       UNION ALL (SELECT id FROM orders WHERE ${base} AND follow_status IN ('shipped', 'out_for_delivery') AND taken_at IS NOT NULL ORDER BY created_at DESC, id DESC LIMIT 2)
       UNION ALL (SELECT id FROM orders WHERE ${base} AND follow_status IS NULL AND conf_status IN ('new', 'no_answer', 'busy', 'callback') ORDER BY created_at DESC, id DESC LIMIT 3)`,
      [iso(now)],
    )
  ).map((r: any) => num(r.id));
  if (!ids.length) return;
  await db.query(`UPDATE orders SET created_by = $2, came = 'hand' WHERE id = ANY($1)`, [ids, cm]);
  await db.query(`UPDATE order_events SET user_id = $2 WHERE kind = 'created' AND order_id = ANY($1)`, [ids, cm]);
  // the ones still to call stay hers: she confirms her own orders (owner's choice, 26 Nov 2026)
  await db.query(`UPDATE orders SET agent_id = $2, assigned_at = created_at WHERE id = ANY($1) AND follow_status IS NULL AND conf_status = ANY($3)`, [ids, cm, ['new', 'no_answer', 'busy', 'callback']]);
}

/** Fills an empty database with a realistic shop: team, catalog, couriers, ~1,500 orders over 60 days. */
/** What the demo's team wrote when it cancelled, after the reason picked (one cancel in three): Annulé shows it. */
const DEMO_TEAM_NOTE: Record<string, string> = {
  'Prix trop cher': 'il a vu moins cher sur une autre page',
  'Frais de livraison trop chers': 'il habite loin, la livraison est trop chère pour lui',
  'A commandé ailleurs': 'sa sœur l’a déjà acheté au magasin',
  'Changé d’avis': 'le bébé est déjà trop grand pour ce produit',
};
/** no random draw of its own: the demo's other orders stay the same */
const demoCancelNote = (reason: string, i: number) => (i % 3 === 0 && DEMO_TEAM_NOTE[reason] ? `${reason} — ${DEMO_TEAM_NOTE[reason]}` : reason);

export async function seedDemo(db: Db, opts: { orders?: number; now?: number; expanded?: boolean; lang?: Language } = {}) {
  const now = opts.now ?? Date.now();
  const N = opts.orders ?? 1500;
  const expanded = opts.expanded === true;
  seed = 20261021;
  const hash = await hashPassword(DEMO_PASSWORD);
  if (expanded) await db.query(`INSERT INTO settings (key, value) VALUES ('demoExpanded', 'true') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);

  // team
  const users: Record<string, number> = {};
  const extraKeys = ['manager3', 'conf4', 'conf5', 'suivi2', 'suivi3', 'depot2', 'livreur3', 'admin2', 'vendeur2', 'conf6', 'depot3', 'marketer2', 'polyvalent', 'cm'];
  for (const a of (expanded ? DEMO_ACCOUNTS : DEMO_ACCOUNTS.filter(a => !extraKeys.includes(a.key)))) {
    // (the Community manager, added on 25 Nov 2026: a fixed number and time, so the demo's other random data stays the same)
    const fixed = a.key === 'cm';
    const r = await db.query(
      `INSERT INTO profiles (name, email, phone, password_hash, roles, last_seen_at, presence) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [a.name, a.email, fixed ? '0661020304' : `06${String(Math.floor(rnd() * 1e8)).padStart(8, '0')}`, hash, a.roles, iso(fixed ? now - 600_000 : now - rnd() * 3_600_000),
        a.key.startsWith('conf') || a.key === 'suivi' ? pick(['online', 'online', 'call', 'idle']) : 'offline'],
    );
    users[a.key] = num(r[0].id);
  }
  const agents = [users.conf1, users.conf2, users.conf3, users.manager1, users.manager2, ...(expanded ? [users.conf4, users.conf5, users.manager3] : [])];

  // settings
  const grid: Record<string, { home: number; desk: number }> = {};
  for (let w = 1; w <= 69; w++) {
    const far = [1, 11, 33, 37, 49, 50, 52, 53, 54, 56].includes(w);
    const south = [3, 7, 8, 17, 30, 32, 39, 45, 47, 51, 55, 57, 58, 59, 61, 63, 66, 68, 69].includes(w);
    const base = w === 16 ? 400 : [9, 35, 42].includes(w) ? 500 : far ? 1300 : south ? 900 : 650;
    grid[String(w)] = { home: base, desk: Math.max(300, base - 250) };
  }
  await setSetting(db, 'clientFees', { Standard: grid });
  await setSetting(db, 'shop', { ...DEFAULT_SETTINGS.shop, name: 'Pilotix Démo' });
  await setSetting(db, 'teams', [
    { id: 't1', name: 'Équipe Yacine', managerId: users.manager1, agentIds: [users.conf1, users.conf2, ...(expanded && users.cm ? [users.cm] : [])] },
    { id: 't2', name: 'Équipe Amel', managerId: users.manager2, agentIds: [users.conf3] },
    ...(expanded ? [{ id: 't3', name: 'Équipe Mouna', managerId: users.manager3, agentIds: [users.conf4, users.conf5] }] : []),
  ]);
  await setSetting(db, 'webhook', { key: 'demo-webhook-key' });

  // depots
  // the default depot, unless the shop already has one (one default depot only)
  const wh1 = num(
    (await db.query(`INSERT INTO warehouses (name, wilaya_id, commune, address, is_default) VALUES ('Dépôt Alger', 16, 'Bab Ezzouar', 'Zone d’activité, lot 12', NOT EXISTS (SELECT 1 FROM warehouses WHERE is_default)) RETURNING id`))[0].id,
  );
  await db.query(`INSERT INTO warehouses (name, wilaya_id, commune, address) VALUES ('Dépôt Oran', 31, 'Es Senia', 'Route de l’aéroport')`);

  // couriers
  const comp = async (name: string, kind: string, keys: boolean) =>
    num((await db.query('INSERT INTO delivery_companies (name, kind, credentials) VALUES ($1,$2,$3) RETURNING id', [name, kind, JSON.stringify(keys ? { demo: true } : {})]))[0].id);
  const yal = await comp('Yalidine', 'yalidine', true);
  const zr = await comp('ZR Express', 'zr', true);
  const own = await comp('Nos livreurs', 'own', false);
  await db.query('UPDATE profiles SET livreur_company_id=$1 WHERE id = ANY($2)', [own, expanded ? [users.livreur, users.livreur2, users.livreur3] : [users.livreur, users.livreur2]]);
  await setSetting(db, 'shop', { ...DEFAULT_SETTINGS.shop, name: 'Pilotix Démo', defaultCompanyId: yal, savPhone: '0550 11 22 33' });
  const feeRows: unknown[][] = [];
  for (let w = 1; w <= 69; w++) {
    feeRows.push([yal, w, Math.round(grid[w].home * 0.85), Math.round(grid[w].desk * 0.85), 200]);
    feeRows.push([zr, w, Math.round(grid[w].home * 0.8), Math.round(grid[w].desk * 0.8), 250]);
  }
  await bulkInsert(db, 'delivery_fees', ['company_id', 'wilaya_id', 'home', 'desk', 'return_fee'], feeRows);
  for (const [w, communes] of PLACES.slice(0, 10)) {
    await db.query('INSERT INTO stopdesks (company_id, wilaya_id, commune, name, address) VALUES ($1,$2,$3,$4,$5)', [yal, w, communes[0], `Yalidine ${communes[0]}`, 'Centre-ville']);
  }

  // catalog + stock
  const catalog: { id: number; name: string; price: number; cost: number; variants: { id: number; title: string }[] }[] = [];
  for (const p of (expanded ? [...PRODUCTS, ...EXTRA_PRODUCTS] : PRODUCTS)) {
    const pid = num(
      (await db.query('INSERT INTO products (name, sku, price, cost, weight_kg, packs, max_discount) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id', [p.name, p.sku, p.price, p.cost, p.w, JSON.stringify(p.packs), p.maxD]))[0].id,
    );
    const vs: { id: number; title: string }[] = [];
    for (const [k, t] of (p.variants.length ? p.variants : ['']).entries()) {
      const vid = num((await db.query('INSERT INTO product_variants (product_id, title, sku) VALUES ($1,$2,$3) RETURNING id', [pid, t, `${p.sku}-${k + 1}`]))[0].id);
      vs.push({ id: vid, title: t });
      const qty = chance(0.12) ? Math.floor(rnd() * 4) : 20 + Math.floor(rnd() * 120);
      await db.query('INSERT INTO stock (variant_id, warehouse_id, qty, alert_qty) VALUES ($1,$2,$3,$4)', [vid, wh1, qty, 5]);
      await db.query(`INSERT INTO stock_movements (variant_id, warehouse_id, delta, reason, user_id, created_at) VALUES ($1,$2,$3,'entry',$4,$5)`, [vid, wh1, qty + 60, users.depot, iso(now - 65 * 86_400_000)]);
    }
    catalog.push({ id: pid, name: p.name, price: p.price, cost: p.cost, variants: vs });
  }
  await db.query('UPDATE products SET linked = $2 WHERE id = $1', [catalog[0].id, [catalog[5].id, catalog[9].id]]);
  await db.query('UPDATE products SET linked = $2 WHERE id = $1', [catalog[1].id, [catalog[8].id, catalog[2].id]]);

  // orders
  const phones: string[] = [];
  const customers = new Map<string, { id: number; delivered: number; returned: number; orders: number; last: number }>();
  const orderRows: unknown[][] = [];
  const itemsByOrder: unknown[][][] = [];
  const eventsByOrder: unknown[][][] = [];
  const stamps: number[] = [];
  for (let i = 0; i < N; i++) stamps.push(now - Math.pow(rnd(), 1.7) * 60 * 86_400_000);
  stamps.sort((a, b) => a - b);

  for (let i = 0; i < N; i++) {
    const created = stamps[i];
    const age = (now - created) / 86_400_000;
    const [wilaya, communes] = pick(PLACES);
    const reuse = phones.length > 60 && chance(0.1);
    const phone = reuse ? pick(phones) : `0${pick(['5', '6', '7'])}${String(Math.floor(rnd() * 1e8)).padStart(8, '0')}`;
    if (!reuse) phones.push(phone);
    const name = `${pick(FIRST)} ${pick(LAST)}`;
    let c = customers.get(phone);
    if (!c) {
      c = { id: num((await db.query('INSERT INTO customers (phone, name, wilaya_id) VALUES ($1,$2,$3) RETURNING id', [phone, name, wilaya]))[0].id), delivered: 0, returned: 0, orders: 0, last: 0 };
      customers.set(phone, c);
    }
    c.orders++;
    c.last = created;

    const lines = chance(0.82) ? 1 : 2;
    const items = Array.from({ length: lines }, (_, k) => {
      const p = pick(catalog);
      const v = pick(p.variants);
      const qty = chance(0.86) ? 1 : 2;
      return { p, v, qty, upsell: k === 1 && chance(0.5) };
    });
    const isDesk = chance(0.22);
    const fee = isDesk ? grid[wilaya].desk : grid[wilaya].home;
    const subtotal = items.reduce((s, it) => s + it.p.price * it.qty, 0);
    const discount = chance(0.12) ? 200 : 0;

    // where the order ended up, by age
    const r = rnd();
    let conf: ConfStatus;
    let follow: FollowStatus | null = null;
    if (age < 0.4) conf = r < 0.6 ? 'new' : r < 0.75 ? 'no_answer' : r < 0.82 ? 'busy' : r < 0.9 ? 'callback' : 'confirmed';
    else if (age < 2) conf = r < 0.1 ? 'new' : r < 0.2 ? 'no_answer' : r < 0.26 ? 'callback' : r < 0.3 ? 'postponed' : r < 0.33 ? 'to_check' : r < 0.82 ? 'confirmed' : r < 0.84 ? 'no_stock' : r < 0.94 ? 'cancelled' : r < 0.97 ? 'duplicate' : 'wrong_number';
    else conf = r < 0.78 ? 'confirmed' : r < 0.9 ? 'cancelled' : r < 0.95 ? 'duplicate' : r < 0.98 ? 'fake' : 'wrong_number';
    if (conf === 'confirmed') {
      const f = rnd();
      if (age < 0.5) follow = 'to_prepare';
      else if (age < 1.5) follow = f < 0.4 ? 'to_prepare' : f < 0.7 ? 'prepared' : 'shipped';
      else if (age < 4) follow = f < 0.08 ? 'prepared' : f < 0.35 ? 'shipped' : f < 0.6 ? 'out_for_delivery' : f < 0.68 ? 'failed' : f < 0.73 ? 'alert' : f < 0.92 ? 'delivered' : 'returning';
      else if (age < 9) follow = f < 0.05 ? 'out_for_delivery' : f < 0.08 ? 'alert' : f < 0.12 ? 'returning' : f < 0.82 ? 'delivered' : f < 0.95 ? 'returned' : 'in_exchange';
      else follow = f < 0.8 ? 'delivered' : f < 0.95 ? 'returned' : f < 0.98 ? 'exchanged' : 'lost';
    }
    // « Occupé » and « Rappel » are actions since 25 Nov 2026 (orders.ts › setConf): such an order is a « Tentative »
    // whose last call was « Occupé », or that waits for its call back at its time (the same random draws as before)
    const action = conf === 'busy' || conf === 'callback' ? conf : null;
    const agent = conf === 'new' && chance(0.5) ? null : pick(agents);
    const company = follow && follow !== 'to_prepare' ? (chance(0.12) ? own : chance(0.6) ? yal : zr) : follow ? yal : null;
    const livreur = company === own ? pick(expanded ? [users.livreur, users.livreur2, users.livreur3] : [users.livreur, users.livreur2]) : null;
    const attempts0 = ['no_answer', 'busy'].includes(conf) ? 1 + Math.floor(rnd() * 2) : conf === 'confirmed' && chance(0.3) ? 1 : 0;
    /** a call back on an order never tried: « Tentative 01 », like in the app */
    const attempts = action === 'callback' ? Math.max(1, attempts0) : attempts0;
    const tConfirm = created + (0.2 + rnd() * 6) * 3_600_000;
    const tPrep = tConfirm + (2 + rnd() * 16) * 3_600_000;
    const tShip = tPrep + (1 + rnd() * 12) * 3_600_000;
    const tDone = tShip + (24 + rnd() * 72) * 3_600_000;
    const cap = (t: number) => Math.min(t, now - 60_000);
    const shippedLike = follow && !(FOLLOW_TO_PREPARE as readonly string[]).includes(follow);
    const delivered = follow === 'delivered' || follow === 'exchanged';
    const returned = follow === 'returned';
    if (delivered) c.delivered++;
    if (returned) c.returned++;
    const cost = company === own ? 250 : Math.round(fee * 0.85);
    const nextCall = conf === 'callback' || conf === 'postponed' ? iso(now + (rnd() * 30 - 6) * 3_600_000) : null;

    orderRows.push([
      `PX${1001 + i}`, iso(created), iso(cap(delivered || returned ? tDone : shippedLike ? tShip : conf === 'confirmed' ? tConfirm : created + 3_600_000)), agent ?? users.conf1, c.id, name, phone,
      chance(0.1) ? `0${pick(['5', '6', '7'])}${String(Math.floor(rnd() * 1e8)).padStart(8, '0')}` : null,
      wilaya, pick(communes), chance(0.7) ? `Cité ${pick(['des Oliviers', '1er Novembre', 'El Amel', 'Les Pins', '500 Logements'])}, bât. ${1 + Math.floor(rnd() * 30)}` : '',
      isDesk, pick(['site', 'site', 'facebook', 'facebook', 'instagram', 'tiktok', 'whatsapp', 'appel']),
      action ? 'no_answer' : conf, agent, attempts, attempts0 ? iso(cap(created + rnd() * 5 * 3_600_000)) : action === 'callback' ? iso(cap(created + 3_600_000)) : null, nextCall, agent ? iso(created + 600_000) : null,
      conf === 'confirmed' || conf === 'no_stock' ? iso(cap(tConfirm)) : null,
      follow, follow === 'alert' ? null : null, company, follow ? wh1 : null, livreur,
      shippedLike && company !== own ? fakeTracking(company === yal ? 'yalidine' : 'zr', `PX${1001 + i}`, 0) : null, // the courier's own number
      follow === 'failed' ? 1 : 0, subtotal, fee, discount, subtotal - discount + fee, shippedLike ? cost : 0,
      delivered && age > 6 && chance(0.85), delivered && age > 6 ? iso(cap(tDone + 3 * 86_400_000)) : null,
      chance(0.06) ? 'Appeler après 17h' : null, chance(0.05) ? 'Sonner deux fois' : null, null,
      items.some((it) => it.upsell),
      follow && follow !== 'to_prepare' ? iso(cap(tPrep)) : null, shippedLike ? iso(cap(tShip)) : null, delivered ? iso(cap(tDone)) : null, returned ? iso(cap(tDone + 86_400_000)) : null,
    ]);
    itemsByOrder.push(items.map((it) => [it.p.id, it.v.id, it.p.name, it.v.title, it.qty, it.p.price, it.p.cost, it.upsell]));
    const ev: unknown[][] = [[iso(created), null, 'created', null, 'new', null]];
    if (attempts0) ev.push([iso(cap(created + 1_800_000)), agent, 'conf_status', 'new', 'no_answer', null]);
    if (action === 'busy') ev.push([iso(cap(created + 3_600_000)), agent, 'call', null, 'busy', null]);
    else if (action === 'callback')
      ev.push([iso(cap(created + 3_600_000)), agent, 'conf_status', attempts0 ? 'no_answer' : 'new', 'no_answer', null, JSON.stringify({ att: attempts0, nca: null, callback: nextCall, tries: attempts })]);
    else if (conf !== 'new') ev.push([iso(cap(conf === 'confirmed' ? tConfirm : created + 3_600_000)), agent, 'conf_status', attempts ? 'no_answer' : 'new', conf, conf === 'cancelled' ? demoCancelNote(pick(['Prix trop cher', 'Frais de livraison trop chers', 'A commandé ailleurs', 'Changé d’avis']), i) : null]);
    const path: FollowStatus[] = [];
    if (follow) {
      const seq: FollowStatus[] = ['to_prepare', 'prepared', 'shipped', 'out_for_delivery'];
      const end = seq.indexOf(follow);
      if (end >= 0) path.push(...seq.slice(0, end + 1));
      else {
        path.push(...seq);
        if (follow === 'returned') path.push('returning', 'returned');
        else if (follow === 'exchanged') path.push('in_exchange', 'exchanged');
        else path.push(follow);
      }
    }
    const tFor = (k: number) => cap([tConfirm, tPrep, tShip, tShip + 86_400_000, tDone, tDone + 86_400_000][Math.min(k, 5)]);
    path.forEach((s, k) => ev.push([iso(tFor(k)), k === 0 ? agent : k <= 2 ? users.depot : livreur ?? users.suivi, 'follow_status', k ? path[k - 1] : null, s, s === 'failed' ? 'Client absent' : null]));
    eventsByOrder.push(ev);
  }

  const inserted = await bulkInsert(
    db,
    'orders',
    ['ref', 'created_at', 'updated_at', 'created_by', 'customer_id', 'customer_name', 'phone', 'phone2', 'wilaya_id', 'commune', 'address', 'is_stopdesk', 'channel',
      'conf_status', 'agent_id', 'attempts', 'last_call_at', 'next_call_at', 'assigned_at', 'confirmed_at', 'follow_status', 'sub_status', 'company_id', 'warehouse_id', 'livreur_id',
      'tracking', 'delivery_attempts', 'subtotal', 'delivery_fee', 'discount', 'total', 'delivery_cost', 'cashed', 'cashed_at', 'customer_note', 'delivery_note', 'internal_note',
      'has_upsell', 'prepared_at', 'shipped_at', 'delivered_at', 'returned_at'],
    orderRows,
    'RETURNING id',
  );
  const itemRows: unknown[][] = [];
  const eventRows: unknown[][] = [];
  inserted.forEach((o, k) => {
    for (const it of itemsByOrder[k]) itemRows.push([num(o.id), ...it]);
    for (const e of eventsByOrder[k]) eventRows.push([num(o.id), ...e.slice(0, 6), e[6] ?? null]);
  });
  await bulkInsert(db, 'order_items', ['order_id', 'product_id', 'variant_id', 'name', 'variant_title', 'qty', 'unit_price', 'purchase_price', 'is_upsell'], itemRows);
  await bulkInsert(db, 'order_events', ['order_id', 'at', 'user_id', 'kind', 'from_value', 'to_value', 'note', 'data'], eventRows);
  await db.query(`SELECT setval('order_ref_seq', $1)`, [1001 + N]);
  for (const c of customers.values()) {
    await db.query('UPDATE customers SET orders=$2, delivered=$3, returned=$4, last_order_at=$5 WHERE id=$1', [c.id, c.orders, c.delivered, c.returned, iso(c.last)]);
  }
  const bad = [...customers.values()].filter((c) => c.returned >= 2);
  if (bad.length) await db.query(`UPDATE customers SET blacklisted = true, blacklist_reason = 'Refuse les colis' WHERE id = ANY($1)`, [bad.map((c) => c.id)]);
  // « Confirmer quand même »: agents who confirmed customers the score called « Risqué » (Dashboard › Confirmation)
  const risky = await db.query(
    `(SELECT o.id, o.agent_id, o.confirmed_at, c.returned FROM orders o JOIN customers c ON c.id = o.customer_id
       WHERE NOT o.is_exchange AND o.confirmed_at IS NOT NULL AND o.agent_id IS NOT NULL AND c.returned >= 1 ORDER BY o.confirmed_at DESC LIMIT 30)
     UNION
     (SELECT o.id, o.agent_id, o.confirmed_at, c.returned FROM orders o JOIN customers c ON c.id = o.customer_id
       WHERE NOT o.is_exchange AND o.confirmed_at IS NOT NULL AND o.agent_id IS NOT NULL AND c.orders >= 1
         AND o.follow_status = 'delivered' AND o.confirmed_at > $1::timestamptz ORDER BY o.confirmed_at DESC LIMIT 9)`,
    [iso(now - 5 * 86_400_000)],
  );
  await bulkInsert(
    db,
    'risk_confirms',
    ['order_id', 'user_id', 'score', 'reasons', 'at'],
    risky.map((o: any) => [num(o.id), num(o.agent_id), 8 + (num(o.id) % 26), JSON.stringify(num(o.returned) ? [{ code: 'returned', points: -18 * num(o.returned), n: num(o.returned) }] : [{ code: 'network', points: -25, n: 3 }]), new Date(o.confirmed_at).toISOString()]),
  );

  // a few SAV tickets, alerts handled, a chat with a livreur, a cash handover
  const someDelivered = await db.query(`SELECT id, customer_name, phone FROM orders WHERE follow_status='delivered' ORDER BY delivered_at DESC LIMIT 12`);
  const types = ['defect', 'missing', 'wrong', 'late', 'exchange', 'help'];
  for (const [k, o] of someDelivered.entries()) {
    const status = k < 4 ? 'open' : k < 8 ? 'progress' : k < 10 ? 'resolved' : 'closed';
    await db.query(
      `INSERT INTO complaints (ref, order_id, customer_name, phone, type, wish, details, status, assigned_to, created_by, created_at) VALUES ('SAV-' || lpad(nextval('complaint_ref_seq')::text, 4, '0'),$1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [o.id, o.customer_name, o.phone, types[k % types.length], pick(['exchange', 'refund', 'part', 'info']), pick(['Taille trop petite', 'Roue cassée à la livraison', 'Il manque un body dans le lot', 'Couleur différente de la photo']), status, users.manager1, users.suivi, iso(now - (k + 1) * 0.7 * 86_400_000)],
    );
  }
  await db.query(`INSERT INTO chat_messages (livreur_id, user_id, body, created_at) VALUES ($1,$2,'Bonjour, le client de Kouba demande à être livré après 16h.',$3), ($1,$1,'D’accord, je passe vers 16h30.',$4)`, [users.livreur, users.suivi, iso(now - 5_400_000), iso(now - 4_800_000)]);
  const cashed = await db.query(`SELECT id, total, delivery_cost FROM orders WHERE cashed AND company_id = $1 LIMIT 40`, [yal]);
  if (cashed.length) {
    const collected = cashed.reduce((s: number, o: any) => s + num(o.total), 0);
    const fees = cashed.reduce((s: number, o: any) => s + num(o.delivery_cost), 0);
    const h = await db.query('INSERT INTO cash_handovers (company_id, orders, collected, fees, net, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id', [yal, cashed.map((o: any) => num(o.id)), collected, fees, collected - fees, users.admin, iso(now - 3 * 86_400_000)]);
    await db.query('UPDATE orders SET handover_id=$1 WHERE id = ANY($2)', [h[0].id, cashed.map((o: any) => num(o.id))]);
  }
  await db.query(`SELECT setval('complaint_ref_seq', (SELECT count(*) FROM complaints) + 1)`);

  // ads: two ad sets with 30 days of results
  await db.query(`INSERT INTO adsets (id, name, campaign, product_ids, marketer_id, status) VALUES ('120200001','Poussette — Algérie 25-45','Bébé confort',$1,$3,'ACTIVE'), ('120200002','Ensemble bébé — mamans','Vêtements',$2,$3,'ACTIVE')`, [[catalog[0].id], [catalog[1].id], users.marketer]);
  const insights: unknown[][] = [];
  for (let d = 30; d >= 1; d--) {
    const day = new Date(now - d * 86_400_000).toISOString().slice(0, 10);
    insights.push([day, '120200001', 1800 + Math.floor(rnd() * 900), 9000 + Math.floor(rnd() * 4000), 180 + Math.floor(rnd() * 90), 6 + Math.floor(rnd() * 6), 2500 + Math.floor(rnd() * 800)]);
    insights.push([day, '120200002', 900 + Math.floor(rnd() * 500), 6000 + Math.floor(rnd() * 3000), 120 + Math.floor(rnd() * 60), 5 + Math.floor(rnd() * 5), 1700 + Math.floor(rnd() * 500)]);
  }
  await bulkInsert(db, 'ad_insights', ['day', 'adset_id', 'spend_cents', 'impressions', 'clicks', 'purchases', 'video_3s'], insights);
  const ym = new Date(now).toISOString().slice(0, 7);
  await db.query('INSERT INTO fx_rates (ym, rate) VALUES ($1, 250)', [ym]);

  // feature seeds
  await seed_orders(db, users, now);
  await seed_confirmation(db, users, now);
  await seed_stats(db, users, now);
  await seed_catalog(db, users, now);
  await seed_stock(db, users, now);
  await seed_customers(db, users, now);
  await seed_suivi(db, users, now);
  await seed_sav(db, users, now);
  await seed_delivery(db, users, now);
  await seed_zr(db, users, now);
  // Suivi › Résolu (alerts relivrées, then delivered): before the cash, the day reports and the pay read the deliveries
  await seedSuiviResolved(db, users, now);
  await seed_cash(db, users, now);
  await seedZrFees(db, now);
  await seed_admin(db, users, now);
  await seed_ads(db, users, now);
  await seed_dellal(db, users, now);
  await seed_cm(db, users, now);
  await seed_leads(db, users, now);
  await seed_campaigns(db, users, now);
  await seed_cmplan(db, now);
  // every demo order (written straight into the database) keeps what the customer first ordered: the upsell is counted against it
  for (const q of UPSELL_BACKFILL) await db.query(q);
  await seed_notify(db, users, now);
  await seed_landing(db, users, now);
  // Landing pages › Réglages › « Team et fournisseurs »: on, with the team's last tests (the full demo only)
  if (expanded) await seedTeamLists(db, users, now);
  // after the landing pages (the catalog sends products that have one)
  await seed_metacatalog(db, users, now);
  await seedVisits(db, now);
  // Dellal and photos: shows the stroller's drawn pictures (made by the landing pages above)
  await seedPhotoChat(db, now);
  await seedSizeChart(db);
  await seed_spy(db, users, now);
  // Pilot Ads last: it reads the orders (and the ads each one came from) that the other seeds made
  await seed_pilotads(db, users, now);
  // Influenceurs and Demander: their own campaign, after Pilot Ads (Pilote auto's suggestions are the shop's usual ads)
  await seed_partners(db, users, now);
  // Pilot Automations: what it did these last days (it reads the demo's orders, ads and customers)
  await seed_automations(db, users, now);
  if (expanded) await seedSwaps(db, now);
  // Suivi › En cours (alerts being called): last, on the couriers' and the swaps' final data
  await seedSuiviWork(db, users, now);
  // Referral › Code promo: the welcome codes (reads the posts, ads and orders above)
  await seed_promo(db, users, now);
  // agent pay last: it reads the delivered and prepared orders the seeds above wrote (and their first quantities)
  await seed_pay(db, users, now);
  // who is responsible for the returns (reads the returns, their events and the agents above)
  await seed_faults(db, users, now);
  // Montage: the travel cot can be mounted (the shop's list: Alger, Blida, Boumerdès, Tipaza); the stroller in Alger only
  await db.query(`UPDATE products SET montage = $2 WHERE sku = $1`, ['PX-LIT', JSON.stringify({ price: 1500, cost: 600, wilayas: null })]);
  await db.query(`UPDATE products SET montage = $2 WHERE sku = $1`, ['PX-POU', JSON.stringify({ price: 800, cost: 300, wilayas: [16] })]);
  await setRaw(db, 'montage', { wilayas: [9, 16, 35, 42] });
  await montageProductId(db);
  // Produits › « Prêt » last: every demo product has its five (it keeps selling), and the full demo shows « À faire »
  await seedReady(db, now, expanded);
  // Ad sets › Produit, linked by Pilotix from the pages their ads send people to (every product has its page now)
  await seedAdLinks(db);
  // the bell (top of every page): what the team was told this morning and yesterday (the full demo; the viewer's language)
  if (expanded) await seed_inbox(db, users, now, opts.lang ?? 'fr');
  // the Community manager (the full demo): the orders she typed from her chats and calls, last (nothing above reads them)
  if (expanded && users.cm) await seedCmOrders(db, users.cm, now);
  // agent pay (the full demo): a delivery already paid that its company corrected, taken back from Samira's next pay
  if (expanded) await seedPayTakeback(db, users, now);
  // call recording, step 1 (11 Dec 2026): the phones the team already checked in the app (Confirmation › Réglages ›
  // « Enregistrement des appels »); Nadia has not done it yet (« En attente »). Fixed values: nothing random is used.
  await seedPhoneChecks(db, users, now);
  // call recording, step 2: the app's demo has it on, with a few recorded calls to listen to (not the tests' small demo)
  if (expanded) await seedCallRecordings(db, users, now);
  // En cours, last (18 Dec 2026): a few orders nobody called back for days, and the ones lost after several calls (the full demo)
  if (expanded) await seedEnCours(db, users, now, opts.lang ?? 'fr');

  return { users, orders: N, todo: CONF_TODO.length };
}

/** A short sound for the demo's recorded calls (1.5 s, a soft tone, WAV): the preview plays it like a real call. */
function demoCallWav(): string {
  const rate = 8000;
  const n = 12_000;
  const b = new Uint8Array(44 + n);
  const dv = new DataView(b.buffer);
  const str = (o: number, s: string) => [...s].forEach((c, k) => (b[o + k] = c.charCodeAt(0)));
  str(0, 'RIFF');
  dv.setUint32(4, 36 + n, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true);
  dv.setUint16(22, 1, true);
  dv.setUint32(24, rate, true);
  dv.setUint32(28, rate, true);
  dv.setUint16(32, 1, true);
  dv.setUint16(34, 8, true);
  str(36, 'data');
  dv.setUint32(40, n, true);
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    const env = Math.min(1, t * 8, (n / rate - t) * 8);
    b[44 + i] = 128 + Math.round(40 * env * Math.sin(2 * Math.PI * (t < 0.75 ? 440 : 523) * t));
  }
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

/**
 * The demo's call recordings (modules/callrec.ts): on since 6 days, a few calls of Samira and Yacine on their latest
 * orders (one with a call back), and the administrator's listen in « Qui a écouté ». Fixed values: nothing random.
 */
/** A tiny AMR file of the demo (its header and a few silent frames): base64, and its size. */
const DEMO_AMR = btoa('#!AMR\n' + '\u003c'.padEnd(32, '\u0000').repeat(8));
const DEMO_AMR_BYTES = 6 + 32 * 8;

async function seedCallRecordings(db: Db, users: Record<string, number>, now: number) {
  if (!users.conf1 || !users.manager1) return;
  await setSetting(db, 'callrec', { on: true, since: new Date(now - 6 * 86_400_000).toISOString() });
  const wav = demoCallWav();
  const bytes = 44 + 12_000;
  // their latest orders that came at least an hour ago: the calls come after the order
  const picks = await db.query(
    `SELECT id, ref, agent_id, created_at FROM orders WHERE agent_id = ANY($1::bigint[]) AND conf_status IN ('confirmed', 'no_answer', 'callback', 'new')
        AND created_at <= $2::timestamptz
      ORDER BY created_at DESC, id DESC LIMIT 4`,
    [[users.conf1, users.manager1], new Date(now - 3_600_000).toISOString()],
  );
  for (const [k, o] of picks.entries()) {
    const came = new Date(o.created_at).getTime();
    // minutes after the order came: a first call, and for the first order a call back; the second one also has a call from
    // a phone whose recorder makes AMR files (no browser plays them: the order says so, never offers to download them)
    const calls: ['out' | 'in', number, number, 'wav' | 'amr'][] =
      k === 0 ? [['out', 102, 6, 'wav'], ['in', 38, 41, 'wav']] : k === 1 ? [['out', 75, 13, 'wav'], ['in', 29, 30, 'amr']] : [['out', 64 + k * 11, 9 + k * 4, 'wav']];
    for (const [dir, seconds, minsAfter, ext] of calls) {
      const at = new Date(Math.min(came + minsAfter * 60_000, now - 60_000)).toISOString();
      const data = ext === 'amr' ? DEMO_AMR : wav;
      const r = (await db.query(
        `INSERT INTO call_recordings (profile_id, order_id, order_ref, direction, started_at, seconds, bytes, ext, source, status, store, data)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $9, 'android', 'ready', 'local', $8) ON CONFLICT DO NOTHING RETURNING id`,
        [o.agent_id, o.id, o.ref, dir, at, seconds, ext === 'amr' ? DEMO_AMR_BYTES : bytes, data, ext],
      ))[0];
      if (r && k === 0 && dir === 'out' && users.admin)
        await db.query(`INSERT INTO call_listens (recording_id, profile_id, agent_id, order_id, order_ref, call_at, at) VALUES ($1, $2, $3, $4, $5, $6, $7)`, [
          num(r.id),
          users.admin,
          o.agent_id,
          o.id,
          o.ref,
          at,
          new Date(now - 12 * 60_000).toISOString(),
        ]);
    }
  }
}

/** The demo team's phone checks (modules/callrec.ts): ready, Google's app, an iPhone, no recording found. */
async function seedPhoneChecks(db: Db, users: Record<string, number>, now: number) {
  const rows: [string, string, string | null, string, string, string, string | null, string | null, string | null, string | null, number][] = [
    ['conf1', 'ok', null, 'samsung', 'Galaxy A15', 'Android 14', 'com.samsung.android.dialer', 'Téléphone', 'Recordings/Call/', 'm4a', 3],
    ['manager1', 'ok', null, 'samsung', 'Galaxy A35', 'Android 15', 'com.samsung.android.dialer', 'Téléphone', 'Recordings/Call/', 'm4a', 5],
    ['conf2', 'blocked', 'google_dialer', 'Xiaomi', 'Redmi Note 13', 'Android 14', 'com.google.android.dialer', 'Téléphone', null, null, 4],
    ['conf3', 'iphone', null, 'Apple', 'iPhone', 'iOS 17.5', null, null, null, null, 6],
    ['manager2', 'blocked', 'no_recording', 'OPPO', 'A78', 'Android 13', 'com.android.contacts', 'Téléphone', null, null, 26],
  ];
  for (const [key, status, reason, brand, model, os, dialer, dialerName, folder, ext, hoursAgo] of rows) {
    if (!users[key]) continue;
    await db.query(
      `INSERT INTO phone_checks (profile_id, status, reason, brand, model, os, dialer, dialer_name, folder, ext, checked_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (profile_id) DO NOTHING`,
      [users[key], status, reason, brand, model, os, dialer, dialerName, folder, ext, new Date(now - hoursAgo * 3_600_000).toISOString()],
    );
  }
}

/** A 4 × 5 px JPEG: the demo's HD photos stand for real ones (only their size counts for « Prêt »). */
const DEMO_HD_JPEG =
  '/9j/2wBDAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZGNywtQFdBRkxOUlNSMj5aYVpQYEpRUk//2wBDAQ4ODhMREyYVFSZPNS01T09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT0//wAARCAAFAAQDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAgP/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwC+ATN//9k=';

/**
 * Produits › « Prêt » (modules/readiness.ts): the demo's products get what they lack (an HD main photo, a live landing
 * page, a sales guide — the guide is the product's description; the old description text still fills the demo's pages),
 * so they stay on sale. The full demo (the app's demo, the demo shop) adds two
 * products that are not Ready yet, in « À faire », to show the tab.
 */
export async function seedReady(db: Db, now: number, withTodo: boolean) {
  const at = new Date(now).toISOString();
  await db.query(
    `UPDATE products SET description = name || ' : produit de qualité, livré dans les 69 wilayas, paiement à la livraison.'
      WHERE NOT is_service AND length(btrim(COALESCE(description, ''))) = 0`,
  );
  await db.query(
    `INSERT INTO product_photos (product_id, kind, store, data, w, h, bytes, thumb, position, created_at)
     SELECT p.id, 'photo', 'local', $1, 1080, 1350, 269, 'data:image/jpeg;base64,' || $1, 0, $2
       FROM products p WHERE NOT p.is_service AND NOT EXISTS (SELECT 1 FROM product_photos ph WHERE ph.product_id = p.id AND ph.kind = 'photo')`,
    [DEMO_HD_JPEG, at],
  );
  await db.query(
    `INSERT INTO landing_pages (product_id, slug, title, price, description, created_at, updated_at)
     SELECT p.id, 'demo-' || trim(both '-' from lower(regexp_replace(p.sku, '[^A-Za-z0-9]+', '-', 'g'))), p.name, p.price, COALESCE(p.description, ''), $1, $1
       FROM products p WHERE NOT p.is_service AND NOT EXISTS (SELECT 1 FROM landing_pages l WHERE l.product_id = p.id AND l.active)
     ON CONFLICT (slug) DO NOTHING`,
    [at],
  );
  // Marketing › Catalogue: the sent lists' products have their photo and their page now, so the catalogs hold them too
  for (const [table, key] of [['meta_catalog_items', 'retailer_id'], ['tiktok_catalog_items', 'sku_id']])
    await db.query(
      `INSERT INTO ${table} (${key}, product_id, variant_id, status, sent_at, checked_at)
       SELECT v.product_id || '-' || v.id, v.product_id, v.id, 'ok', $1, $1 FROM product_variants v
        WHERE v.active AND v.product_id IN (SELECT lp.product_id FROM meta_catalog_list_products lp JOIN meta_catalog_lists l ON l.id = lp.list_id AND l.sent_at IS NOT NULL)
       ON CONFLICT DO NOTHING`,
      [at],
    );
  // a short sales guide for each product without one (the demo's own guides stay as they are)
  await db.query(
    `INSERT INTO product_guides (product_id, guide, updated_at)
     SELECT p.id, jsonb_build_object(
         'brief', p.name || ' : livré dans les 69 wilayas, paiement à la livraison.',
         'strengths', jsonb_build_array('Paiement à la livraison : le client paie quand il reçoit', 'Livré dans les 69 wilayas'),
         'faq', jsonb_build_array(jsonb_build_object('q', 'La livraison prend combien de temps ?', 'a', '24 à 72 heures selon la wilaya.'))),
       $1
       FROM products p WHERE NOT p.is_service ON CONFLICT (product_id) DO NOTHING`,
    [at],
  );
  if (!withTodo) return;
  // two products still to finish: not sold until they have all four (the bath mat only lacks its HD photo and its page)
  const todo = [
    { name: 'Trottinette 3 roues', sku: 'PX-TRO', price: 6900, cost: 4200, kg: 2.5, qty: 40, description: null as string | null },
    { name: 'Tapis de bain antidérapant', sku: 'PX-TAB', price: 1900, cost: 900, kg: 0.6, qty: 75, description: 'Tapis de bain antidérapant pour bébé, ventouses sous le tapis.' },
  ];
  for (const p of todo) {
    const pid = num(
      (await db.query(`INSERT INTO products (name, sku, price, cost, weight_kg, packs, description, active, ready_off) VALUES ($1,$2,$3,$4,$5,'[]',$6,false,true) RETURNING id`, [p.name, p.sku, p.price, p.cost, p.kg, p.description]))[0].id,
    );
    const vid = num((await db.query('INSERT INTO product_variants (product_id, title, sku) VALUES ($1, $2, $3) RETURNING id', [pid, '', `${p.sku}-1`]))[0].id);
    await db.query(`INSERT INTO stock (variant_id, warehouse_id, qty, alert_qty) SELECT $1, w.id, $2, 5 FROM warehouses w ORDER BY w.is_default DESC, w.id LIMIT 1`, [vid, p.qty]);
    if (p.description) await db.query(`INSERT INTO product_guides (product_id, guide) VALUES ($1, $2) ON CONFLICT (product_id) DO NOTHING`, [pid, JSON.stringify({ brief: `${p.name} : ventouses sous le tapis, il ne glisse pas dans la baignoire.` })]);
  }
}
