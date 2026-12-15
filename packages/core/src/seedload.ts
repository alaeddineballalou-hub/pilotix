// Big synthetic data for local staging (ledger P4-01, ROADMAP Phase 4 item 1): several made-up shops, each with tens
// of thousands of orders over a year, for measuring speed (P4-02) and slow queries (S-06). Synthetic only: every
// person, phone and order is invented. It only ADDS new shops (never touches shop #1 or any shop that exists), and the
// server refuses it in production (apps/server/src/migrate.ts › « load »). Plain bulk inserts, no AI, no randomness
// of its own: the same sizes, seed and `now` always give the same data (dates are counted back from `now`).
import { type ConfStatus, type FollowStatus, DEMO_PASSWORD, FOLLOW_BACK } from '@pilotix/shared';
import { Db, num } from './db';
import type { Tenancy } from './platform/tenancy';
import { provisionShop } from './platform/shops';
import { attachProfile } from './platform/accounts';
import { hashPassword } from './modules/users';
import { setSetting, DEFAULT_SETTINGS } from './settings';
import { FIRST, LAST, PLACES, PRODUCTS } from './seed';

export interface LoadSizes {
  /** new shops to add */
  shops: number;
  /** orders per shop */
  orders: number;
  /** confirmation agents per shop (plus 1 manager, 1 dépôt, 1 suivi, 2 livreurs) */
  agents: number;
  /** couriers per shop (Yalidine, ZR Express, then the shop's own livreurs) */
  couriers: number;
  /** how far back the orders go */
  months: number;
}

/** The sizes P4-01 asks for: 5 shops × 50,000 orders, 40 agents, 3 couriers, 12 months. */
export const LOAD_DEFAULT: LoadSizes = { shops: 5, orders: 50_000, agents: 40, couriers: 3, months: 12 };

export interface LoadResult {
  shops: { id: number; schema: string; slug: string; owner: string; orders: number; customers: number; items: number; events: number }[];
}

const DAY = 86_400_000;
const iso = (t: number) => new Date(t).toISOString();

/** PostgreSQL takes at most 65,535 parameters per query: chunks sized by the number of columns. */
async function bulk(db: Db, table: string, cols: string[], rows: unknown[][], returning = ''): Promise<any[]> {
  const out: any[] = [];
  const size = Math.max(1, Math.floor(60_000 / cols.length));
  for (let i = 0; i < rows.length; i += size) {
    const chunk = rows.slice(i, i + size);
    const params: unknown[] = [];
    const values = chunk.map((r) => `(${r.map((v) => (params.push(v), `$${params.length}`)).join(',')})`).join(',');
    out.push(...(await db.query(`INSERT INTO ${table} (${cols.join(',')}) VALUES ${values} ${returning}`, params)));
  }
  return out;
}

function checkSizes(s: LoadSizes) {
  const ok = (n: number, min: number, max: number) => Number.isInteger(n) && n >= min && n <= max;
  if (!ok(s.shops, 1, 20) || !ok(s.orders, 1, 500_000) || !ok(s.agents, 1, 500) || !ok(s.couriers, 1, 3) || !ok(s.months, 1, 36)) throw new Error('Bad load sizes');
}

/**
 * Adds `sizes.shops` new made-up shops (slugs load-1, load-2, … after the ones already there), each filled with its
 * team, catalog, couriers, customers and orders (with their lines and status events) spread over `sizes.months`.
 * Every person's password is the demo's public one: staging only.
 */
export async function seedLoad(t: Tenancy, sizes: LoadSizes = LOAD_DEFAULT, opts: { now?: number; seed?: number } = {}): Promise<LoadResult> {
  checkSizes(sizes);
  const now = opts.now ?? Date.now();
  let s = (opts.seed ?? 20261215) >>> 0;
  const rnd = () => (s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296;
  const pick = <T>(a: readonly T[]): T => a[Math.floor(rnd() * a.length)];
  const chance = (p: number) => rnd() < p;
  const hash = await hashPassword(DEMO_PASSWORD);
  const taken = new Set((await t.platform.query(`SELECT slug FROM platform.shops WHERE slug LIKE 'load-%'`)).map((r: any) => String(r.slug)));
  const result: LoadResult = { shops: [] };

  for (let k = 0, n = 1; k < sizes.shops; n++) {
    const slug = `load-${n}`;
    if (taken.has(slug)) continue;
    k++;
    const owner = `owner@${slug}.pilotix.test`;
    const shop = await provisionShop(t, { name: `Boutique charge ${n}`, slug, planId: null, trialDays: 365, owner: { name: `Propriétaire ${n}`, email: owner }, passwordHash: hash, verified: true, now });
    const db = t.shop(shop.schema);
    const wh = num((await db.query('SELECT id FROM warehouses WHERE is_default LIMIT 1'))[0].id);

    // team: the confirmation agents, a manager, the dépôt, the suivi and two livreurs (all invented)
    const team: unknown[][] = [];
    const person = (key: string, name: string, roles: string[]) => team.push([name, `${key}@${slug}.pilotix.test`, `07${String(Math.floor(rnd() * 1e8)).padStart(8, '0')}`, hash, roles]);
    for (let a = 1; a <= sizes.agents; a++) person(`agent${a}`, `${pick(FIRST)} ${pick(LAST)}`, ['confirmation']);
    person('manager', `${pick(FIRST)} ${pick(LAST)}`, ['agent_manager']);
    person('depot', `${pick(FIRST)} ${pick(LAST)}`, ['depot']);
    person('suivi', `${pick(FIRST)} ${pick(LAST)}`, ['suivi']);
    person('livreur1', `${pick(FIRST)} ${pick(LAST)}`, ['livreur']);
    person('livreur2', `${pick(FIRST)} ${pick(LAST)}`, ['livreur']);
    const ids = (await bulk(db, 'profiles', ['name', 'email', 'phone', 'password_hash', 'roles'], team, 'RETURNING id')).map((r) => num(r.id));
    // each one logs in like a team member added in Réglages (an account with this password): the load test (R-08)
    for (const id of ids) await attachProfile(t, shop.schema, id, { verified: true });
    const agents = ids.slice(0, sizes.agents);
    const [, depot, suivi, liv1, liv2] = ids.slice(sizes.agents);

    // couriers and their prices; the shop's own prices (« Standard »)
    const grid: Record<number, { home: number; desk: number }> = {};
    for (let w = 1; w <= 69; w++) {
      const base = w === 16 ? 400 : [9, 35, 42].includes(w) ? 500 : w > 40 ? 900 : 650;
      grid[w] = { home: base, desk: Math.max(300, base - 250) };
    }
    await setSetting(db, 'clientFees', { Standard: Object.fromEntries(Object.entries(grid).map(([w, g]) => [w, g])) });
    const kinds = ([['Yalidine', 'yalidine'], ['ZR Express', 'zr'], ['Nos livreurs', 'own']] as const).slice(0, sizes.couriers);
    const companies: { id: number; own: boolean }[] = [];
    for (const [name, kind] of kinds) {
      companies.push({ id: num((await db.query('INSERT INTO delivery_companies (name, kind, credentials) VALUES ($1,$2,$3) RETURNING id', [name, kind, '{}']))[0].id), own: kind === 'own' });
    }
    const fees: unknown[][] = [];
    for (const c of companies.filter((c) => !c.own)) for (let w = 1; w <= 69; w++) fees.push([c.id, w, Math.round(grid[w].home * 0.85), Math.round(grid[w].desk * 0.85), 200]);
    if (fees.length) await bulk(db, 'delivery_fees', ['company_id', 'wilaya_id', 'home', 'desk', 'return_fee'], fees);
    const own = companies.find((c) => c.own);
    if (own) await db.query('UPDATE profiles SET livreur_company_id = $1 WHERE id = ANY($2)', [own.id, [liv1, liv2]]);
    await setSetting(db, 'shop', { ...DEFAULT_SETTINGS.shop, name: `Boutique charge ${n}`, defaultCompanyId: companies[0].id });

    // catalog and stock
    const catalog: { id: number; name: string; price: number; cost: number; variants: { id: number; title: string }[] }[] = [];
    for (const p of PRODUCTS) {
      const pid = num((await db.query('INSERT INTO products (name, sku, price, cost, weight_kg) VALUES ($1,$2,$3,$4,$5) RETURNING id', [p.name, p.sku, p.price, p.cost, p.w]))[0].id);
      const vs: { id: number; title: string }[] = [];
      for (const [i, title] of (p.variants.length ? p.variants : ['']).entries()) {
        const vid = num((await db.query('INSERT INTO product_variants (product_id, title, sku) VALUES ($1,$2,$3) RETURNING id', [pid, title, `${p.sku}-${i + 1}`]))[0].id);
        await db.query('INSERT INTO stock (variant_id, warehouse_id, qty, alert_qty) VALUES ($1,$2,$3,5)', [vid, wh, 200 + Math.floor(rnd() * 800)]);
        vs.push({ id: vid, title });
      }
      catalog.push({ id: pid, name: p.name, price: p.price, cost: p.cost, variants: vs });
    }

    // customers: about one in ten orders comes back from a phone already known
    const N = sizes.orders;
    const span = sizes.months * 30 * DAY;
    const stamps = Array.from({ length: N }, () => now - Math.pow(rnd(), 1.3) * span).sort((a, b) => a - b);
    const phones: string[] = [];
    const custOf: number[] = [];
    const custRows: unknown[][] = [];
    const custIdx = new Map<string, number>();
    const places: [number, string][] = [];
    const names: string[] = [];
    for (let i = 0; i < N; i++) {
      const reuse = phones.length > 50 && chance(0.1);
      const phone = reuse ? pick(phones) : `0${pick(['5', '6', '7'])}${String(Math.floor(rnd() * 1e8)).padStart(8, '0')}`;
      const [w, communes] = pick(PLACES);
      const name = `${pick(FIRST)} ${pick(LAST)}`;
      let c = custIdx.get(phone);
      if (c === undefined) {
        c = custRows.length;
        custIdx.set(phone, c);
        phones.push(phone);
        custRows.push([phone, name, w]);
      }
      custOf.push(c);
      places.push([w, pick(communes)]);
      names.push(name);
    }
    const custIds = (await bulk(db, 'customers', ['phone', 'name', 'wilaya_id'], custRows, 'RETURNING id')).map((r) => num(r.id));
    const stats = custRows.map(() => ({ orders: 0, delivered: 0, returned: 0, last: 0 }));

    // orders, their lines and their events
    const orderRows: unknown[][] = [];
    const lines: unknown[][][] = [];
    const events: unknown[][][] = [];
    const ref0 = 100_001;
    for (let i = 0; i < N; i++) {
      const created = stamps[i];
      const age = (now - created) / DAY;
      const [wilaya, commune] = places[i];
      const items = Array.from({ length: chance(0.82) ? 1 : 2 }, (_, j) => {
        const p = pick(catalog);
        return { p, v: pick(p.variants), qty: chance(0.86) ? 1 : 2, upsell: j === 1 && chance(0.5) };
      });
      const isDesk = chance(0.22);
      const fee = isDesk ? grid[wilaya].desk : grid[wilaya].home;
      const subtotal = items.reduce((sum, it) => sum + it.p.price * it.qty, 0);
      const discount = chance(0.12) ? 200 : 0;
      const r = rnd();
      let conf: ConfStatus;
      if (age < 0.4) conf = r < 0.6 ? 'new' : r < 0.8 ? 'no_answer' : r < 0.9 ? 'postponed' : 'confirmed';
      else if (age < 2) conf = r < 0.1 ? 'new' : r < 0.2 ? 'no_answer' : r < 0.25 ? 'postponed' : r < 0.82 ? 'confirmed' : r < 0.84 ? 'no_stock' : r < 0.94 ? 'cancelled' : r < 0.97 ? 'duplicate' : 'wrong_number';
      else conf = r < 0.78 ? 'confirmed' : r < 0.9 ? 'cancelled' : r < 0.95 ? 'duplicate' : r < 0.98 ? 'fake' : 'wrong_number';
      let follow: FollowStatus | null = null;
      if (conf === 'confirmed') {
        const f = rnd();
        if (age < 0.5) follow = 'to_prepare';
        else if (age < 1.5) follow = f < 0.4 ? 'to_prepare' : f < 0.7 ? 'prepared' : 'shipped';
        else if (age < 4) follow = f < 0.08 ? 'prepared' : f < 0.35 ? 'shipped' : f < 0.6 ? 'out_for_delivery' : f < 0.68 ? 'failed' : f < 0.73 ? 'alert' : f < 0.92 ? 'delivered' : 'returning';
        else if (age < 9) follow = f < 0.05 ? 'out_for_delivery' : f < 0.1 ? 'returning' : f < 0.82 ? 'delivered' : 'returned';
        else follow = f < 0.8 ? 'delivered' : f < 0.97 ? 'returned' : 'lost';
      }
      const agent = conf === 'new' && chance(0.5) ? null : pick(agents);
      const company = follow ? (follow === 'to_prepare' ? companies[0] : pick(companies)) : null;
      const livreur = company?.own ? pick([liv1, liv2]) : null;
      const attempts = conf === 'no_answer' ? 1 + Math.floor(rnd() * 3) : conf === 'confirmed' && chance(0.3) ? 1 : 0;
      const cap = (x: number) => Math.min(x, now - 60_000);
      const tConfirm = cap(created + (0.2 + rnd() * 6) * 3_600_000);
      const tPrep = cap(tConfirm + (2 + rnd() * 16) * 3_600_000);
      const tShip = cap(tPrep + (1 + rnd() * 12) * 3_600_000);
      const tDone = cap(tShip + (24 + rnd() * 72) * 3_600_000);
      const shippedLike = !!follow && follow !== 'to_prepare' && follow !== 'prepared';
      const delivered = follow === 'delivered';
      const returned = follow === 'returned';
      const st = stats[custOf[i]];
      st.orders++;
      st.last = created;
      if (delivered) st.delivered++;
      if (returned) st.returned++;
      const ref = `LD${ref0 + i}`;
      orderRows.push([
        ref, iso(created), iso(delivered || returned ? tDone : shippedLike ? tShip : conf === 'confirmed' ? tConfirm : cap(created + 3_600_000)), agent ?? agents[0],
        custIds[custOf[i]], names[i], phones[custOf[i]], wilaya, commune, chance(0.7) ? `Cité ${1 + Math.floor(rnd() * 500)} logements` : '', isDesk,
        pick(['site', 'site', 'facebook', 'instagram', 'tiktok', 'whatsapp']), conf, agent, attempts, attempts ? iso(cap(created + 1_800_000)) : null,
        conf === 'postponed' ? iso(now + rnd() * 3 * DAY) : null, agent ? iso(cap(created + 600_000)) : null, conf === 'confirmed' || conf === 'no_stock' ? iso(tConfirm) : null,
        follow, company?.id ?? null, follow ? wh : null, livreur, shippedLike && !company?.own ? `LD${String(ref0 + i).padStart(10, '0')}` : null,
        follow === 'failed' ? 1 : 0, subtotal, fee, discount, subtotal - discount + fee, shippedLike ? (company?.own ? 250 : Math.round(fee * 0.85)) : 0,
        delivered && age > 6, delivered && age > 6 ? iso(cap(tDone + 3 * DAY)) : null, items.some((it) => it.upsell),
        follow && follow !== 'to_prepare' ? iso(tPrep) : null, shippedLike ? iso(tShip) : null, delivered ? iso(tDone) : null, returned ? iso(cap(tDone + DAY)) : null,
      ]);
      lines.push(items.map((it) => [it.p.id, it.v.id, it.p.name, it.v.title, it.qty, it.p.price, it.p.cost, it.upsell]));
      const ev: unknown[][] = [[iso(created), null, 'created', null, 'new']];
      if (attempts) ev.push([iso(cap(created + 1_800_000)), agent, 'conf_status', 'new', 'no_answer']);
      if (conf !== 'new' && conf !== 'no_answer') ev.push([iso(conf === 'confirmed' ? tConfirm : cap(created + 3_600_000)), agent, 'conf_status', attempts ? 'no_answer' : 'new', conf]);
      if (follow) {
        const seq: FollowStatus[] = ['to_prepare', 'prepared', 'shipped', 'out_for_delivery'];
        const end = seq.indexOf(follow);
        const path: FollowStatus[] = end >= 0 ? seq.slice(0, end + 1) : [...seq, ...(follow === 'returned' ? FOLLOW_BACK : [follow])];
        const at = [tConfirm, tPrep, tShip, cap(tShip + DAY), tDone, cap(tDone + DAY)];
        path.forEach((x, j) => ev.push([iso(at[Math.min(j, 5)]), j === 0 ? agent : j <= 2 ? depot : (livreur ?? suivi), 'follow_status', j ? path[j - 1] : null, x]));
      }
      events.push(ev);
    }
    const inserted = await bulk(
      db,
      'orders',
      ['ref', 'created_at', 'updated_at', 'created_by', 'customer_id', 'customer_name', 'phone', 'wilaya_id', 'commune', 'address', 'is_stopdesk', 'channel',
        'conf_status', 'agent_id', 'attempts', 'last_call_at', 'next_call_at', 'assigned_at', 'confirmed_at', 'follow_status', 'company_id', 'warehouse_id', 'livreur_id',
        'tracking', 'delivery_attempts', 'subtotal', 'delivery_fee', 'discount', 'total', 'delivery_cost', 'cashed', 'cashed_at', 'has_upsell',
        'prepared_at', 'shipped_at', 'delivered_at', 'returned_at'],
      orderRows,
      'RETURNING id',
    );
    const itemRows: unknown[][] = [];
    const eventRows: unknown[][] = [];
    inserted.forEach((o, i) => {
      for (const it of lines[i]) itemRows.push([num(o.id), ...it]);
      for (const e of events[i]) eventRows.push([num(o.id), ...e]);
    });
    await bulk(db, 'order_items', ['order_id', 'product_id', 'variant_id', 'name', 'variant_title', 'qty', 'unit_price', 'purchase_price', 'is_upsell'], itemRows);
    await bulk(db, 'order_events', ['order_id', 'at', 'user_id', 'kind', 'from_value', 'to_value'], eventRows);
    await db.query(`SELECT setval('order_ref_seq', $1)`, [ref0 + N]);
    const custUpd = custIds.map((id, i) => [id, stats[i].orders, stats[i].delivered, stats[i].returned, iso(stats[i].last)]);
    for (let i = 0; i < custUpd.length; i += 5000) {
      const part = custUpd.slice(i, i + 5000);
      await db.query(
        `UPDATE customers c SET orders = v.o, delivered = v.d, returned = v.r, last_order_at = v.l
           FROM unnest($1::bigint[], $2::int[], $3::int[], $4::int[], $5::timestamptz[]) AS v(id, o, d, r, l) WHERE c.id = v.id`,
        [part.map((x) => x[0]), part.map((x) => x[1]), part.map((x) => x[2]), part.map((x) => x[3]), part.map((x) => x[4])],
      );
    }
    result.shops.push({ id: shop.id, schema: shop.schema, slug, owner, orders: N, customers: custIds.length, items: itemRows.length, events: eventRows.length });
  }
  return result;
}
