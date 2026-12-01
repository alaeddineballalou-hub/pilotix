// Landing pages linked to the rest of Pilotix: orders go straight to « Nouvelle » (channel Landing, UTM, ad set),
// abandoned orders become orders by themselves, products without a page are flagged and made in one click, and Meta
// hears about real sales only (Conversions API outbox): never a blocked or fake order.
import { sha256Hex, zeroBits } from '@pilotix/shared';
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { call, Ctx, Db } from '../index';
import { LANDING_POW_BITS, landingHtml, makeChallenge } from '../modules/landing';
import { EMAILS, setup } from './harness';

let db: Db;
let admin: Ctx;
let as: (email: string, server?: Ctx['server']) => Promise<Ctx>;
let productId: number;
let variants: { id: number }[];
const SLUG = 'auto-test';
const PIXEL = '998877665544332';
const UA = 'Mozilla/5.0 (Linux; Android 13; SM-A145F) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0 Mobile Safari/537.36';
const at = (ctx: Ctx, ms: number): Ctx => ({ ...ctx, now: () => ms });

before(async () => {
  const s = await setup(200);
  db = s.db;
  as = s.as;
  admin = await s.as(EMAILS.admin);
  const p = (await db.query(`SELECT id FROM products WHERE sku = 'PX-POU'`))[0];
  productId = Number(p.id);
  variants = (await db.query(`SELECT id FROM product_variants WHERE product_id = $1 AND title <> '' ORDER BY id`, [productId])).map((r: any) => ({ id: Number(r.id) }));
  await call('landing.save', await s.as(EMAILS.marketer), { productId, slug: SLUG, title: 'Test', price: 9950, pixelId: PIXEL });
  await call('landing.settings.save', admin, { pixelId: '', testEventCode: '', purchaseAt: 'confirmed', abandonAfterMin: 20, autoCreate: false, capiToken: 'EAAtest' });
});

const SURNAMES = ['Benali', 'Haddad', 'Mansouri', 'Belkacem', 'Saidi', 'Bouzid', 'Cherif', 'Djebbar', 'Ferhat', 'Hamidi', 'Kaci', 'Larbi', 'Meziane', 'Nouri', 'Ouali', 'Rahmani', 'Slimani', 'Taleb', 'Yahiaoui', 'Zerrouki', 'Amrani', 'Benaissa', 'Brahimi', 'Chaoui', 'Derradji', 'Guerfi', 'Hadjadj', 'Khelifi', 'Lounes', 'Mebarki'];
/** a different family name each time: the same full name sent with many numbers is a signal of its own */
let nameSeq = 0;
const custName = () => `Amina ${SURNAMES[nameSeq++ % SURNAMES.length]}`;
const solve = (ch: string) => {
  for (let n = 0; ; n++) if (zeroBits(sha256Hex(`${ch}:${n}`)) >= LANDING_POW_BITS) return String(n);
};
const rndPhone = () => `066${String(Math.floor(Math.random() * 1e7)).padStart(7, '0')}`;
async function human(over: Record<string, unknown> = {}, phone = rndPhone()) {
  const ch = await makeChallenge(db, SLUG, Date.now() - 25_000);
  return { slug: SLUG, name: custName(), phone, wilaya: 16, commune: 'Hydra', variant: variants[0].id, qty: 1, hp: '', ch, pw: solve(ch), t: 25_000, ki: 40, wd: false, fp: `fp${Math.random().toString(36).slice(2, 14)}`, did: `d${Math.random()}`, vid: `v${Math.random().toString(36).slice(2, 8)}`, meta: { ip: `10.1.0.${Math.floor(Math.random() * 250)}`, ua: UA }, ...over };
}
const orderOf = async (phone: string) => (await db.query(`SELECT * FROM orders WHERE phone = $1 ORDER BY id DESC`, [phone]))[0];
const events = async (where: string, params: unknown[]) => db.query(`SELECT * FROM meta_events WHERE ${where} ORDER BY id`, params);

test('an order goes straight to « Nouvelle » as a Landing order, with its ad link (UTM, ad set) and the variant’s own price', async () => {
  const v = variants[1].id;
  await db.query(`UPDATE product_variants SET price = 10500 WHERE id = $1`, [v]);
  await call('landing.save', admin, { id: Number((await db.query(`SELECT id FROM landing_pages WHERE slug = $1`, [SLUG]))[0].id), productId, slug: SLUG, title: 'Test', price: null, pixelId: PIXEL });
  const input = await human({ variant: v, utm: { utm_source: 'facebook', adset_id: '120210000000777', fbclid: 'abc', junk: 'x' } });
  await call('landing.submit', admin, input);
  const o = await orderOf(input.phone as string);
  assert.equal(o.conf_status, 'new');
  assert.equal(o.channel, 'landing');
  assert.ok(o.landing_id);
  assert.equal(o.adset_id, '120210000000777');
  assert.deepEqual(o.utm, { utm_source: 'facebook', adset_id: '120210000000777', fbclid: 'abc' });
  const item = (await db.query(`SELECT unit_price FROM order_items WHERE order_id = $1`, [o.id]))[0];
  assert.equal(Number(item.unit_price), 10500);
  await db.query(`UPDATE product_variants SET price = NULL WHERE id = $1`, [v]);
});

test('one variant per piece: 3 pieces, 2 different, make 2 order lines; a piece without a variant is not an order', async () => {
  const [a, b] = [variants[0].id, variants[1].id];
  await db.query(`UPDATE product_variants SET price = 10500 WHERE id = $1`, [b]);
  await call('landing.save', admin, { id: Number((await db.query(`SELECT id FROM landing_pages WHERE slug = $1`, [SLUG]))[0].id), productId, slug: SLUG, title: 'Test', price: null, pixelId: PIXEL });
  const input = await human({ variant: a, qty: 3, items: [{ variant: a, qty: 1 }, { variant: b, qty: 1 }, { variant: a, qty: 1 }] });
  await call('landing.submit', admin, input);
  const o = await orderOf(input.phone as string);
  const items = (await db.query(`SELECT variant_id, qty, unit_price FROM order_items WHERE order_id = $1 ORDER BY id`, [o.id])).map((r: any) => [Number(r.variant_id), Number(r.qty), Number(r.unit_price)]);
  const base = Number((await db.query(`SELECT price FROM products WHERE id = $1`, [productId]))[0].price);
  assert.deepEqual(items, [[a, 2, base], [b, 1, 10500]]);
  // a piece left without its variant: the page never sends that, so it is not taken as an order
  const bad = await human({ qty: 2, items: [{ variant: a, qty: 1 }, { variant: null, qty: 1 }] });
  await call('landing.submit', admin, bad);
  assert.equal(await orderOf(bad.phone as string), undefined);
  await db.query(`UPDATE product_variants SET price = NULL WHERE id = $1`, [b]);
});

test('Meta: a Purchase only when an agent confirms a landing order (never at submit, never twice)', async () => {
  const input = await human();
  await call('landing.submit', admin, input);
  const o = await orderOf(input.phone as string);
  // no sale at submit with « at confirmation » (its form is a « Lead » at once: landing-events.test.ts)
  assert.deepEqual((await events(`order_id = $1`, [o.id])).map((e: any) => e.event_name), ['Lead']);
  const conf = await as(EMAILS.conf);
  // given to the agent (she works on her own orders)
  await db.query('UPDATE orders SET agent_id = $2 WHERE id = $1', [o.id, conf.session.profile.id]);
  await call('orders.setConf', conf, { ids: [Number(o.id)], status: 'confirmed' });
  let ev = await events(`order_id = $1 AND event_name = 'Purchase'`, [o.id]);
  assert.equal(ev.length, 1);
  assert.equal(ev[0].event_name, 'Purchase');
  assert.equal(ev[0].pixel_id, PIXEL);
  assert.equal(ev[0].event_id, `purchase-${o.ref}`);
  await call('orders.setConf', conf, { ids: [Number(o.id)], status: 'callback', nextCallAt: new Date(Date.now() + 3600_000).toISOString() });
  await call('orders.setConf', conf, { ids: [Number(o.id)], status: 'confirmed' });
  ev = await events(`order_id = $1 AND event_name = 'Purchase'`, [o.id]);
  assert.equal(ev.length, 1, 'once per order');
});

test('Meta: a blocked order is never a Purchase, even in « at order » mode; an admitted review order queues Purchase', async () => {
  await call('landing.settings.save', admin, { pixelId: '', testEventCode: '', purchaseAt: 'order', abandonAfterMin: 20, autoCreate: false, capiToken: '' });
  const bot = { ...(await human()), hp: 'spam', pw: '', meta: { ip: '1.2.3.4', ua: 'curl/8.0' } };
  await call('landing.submit', admin, bot);
  assert.equal((await events(`event_name = 'Purchase' AND order_id IN (SELECT id FROM orders WHERE phone = $1)`, [bot.phone])).length, 0);
  assert.equal(await orderOf(bot.phone as string), undefined);
  const clear = await human();
  await call('landing.submit', admin, clear);
  const o = await orderOf(clear.phone as string);
  assert.equal((await events(`order_id = $1 AND event_name = 'Purchase'`, [o.id])).length, 1, 'a clear order counts at once in « at order » mode');
  // the same number sends it again the same day: merged into the first order → no second Purchase
  await call('landing.submit', admin, await human({}, clear.phone as string));
  const o2 = await orderOf(clear.phone as string);
  assert.equal(o2.id, o.id);
  assert.match(o2.internal_note, /renvoyé la commande/);
  assert.equal((await events(`order_id = $1 AND event_name = 'Purchase'`, [o.id])).length, 1);
  // a manually blacklisted number can be admitted for review; its Lead still waits for confirmation
  const refuser = '0662003344';
  await db.query(`INSERT INTO customers (phone, name, blacklisted, blacklist_reason) VALUES ($1, 'R', true, 'test') ON CONFLICT (phone) DO UPDATE SET blacklisted = true`, [refuser]);
  await call('landing.submit', admin, await human({}, refuser));
  const o3 = await orderOf(refuser);
  assert.match(o3.internal_note, /score anti-fraude/);
  assert.deepEqual((await events(`order_id = $1`, [o3.id])).map((row: any) => row.event_name), ['Purchase']);
  await call('landing.settings.save', admin, { pixelId: '', testEventCode: '', purchaseAt: 'confirmed', abandonAfterMin: 20, autoCreate: false, capiToken: '' });
});

test('Meta: the outbox sends hashed customer data through the Conversions API, and skips an order marked fake meanwhile', async () => {
  const sent: any[] = [];
  const server: Ctx['server'] = { courier: async () => ({}), hashPassword: async (p) => p, meta: async (action: string, args: any) => (sent.push({ action, args }), { received: args.events.length, trace: 'test-trace' }) };
  const real = await human();
  await call('landing.submit', admin, real);
  const fake = await human();
  await call('landing.submit', admin, fake);
  const conf = await as(EMAILS.conf);
  const [a, b] = [await orderOf(real.phone as string), await orderOf(fake.phone as string)];
  await db.query('UPDATE orders SET agent_id = $2 WHERE id = ANY($1)', [[a.id, b.id], conf.session.profile.id]);
  await call('orders.setConf', conf, { ids: [Number(a.id), Number(b.id)], status: 'confirmed' });
  // the agent finds out the second one is fake before the job runs
  await db.query(`UPDATE orders SET conf_status = 'fake' WHERE id = $1`, [b.id]);
  await db.query(`UPDATE meta_events SET status = 'sent' WHERE status = 'queued' AND order_id NOT IN ($1, $2)`, [a.id, b.id]);
  const sys = await as(EMAILS.admin, server);
  const r: any = await call('landing.run', sys, {});
  assert.ok(r.meta.sent >= 1);
  const purchase = sent.flatMap((x) => x.args.events).find((e: any) => e.event_id === `purchase-${a.ref}`);
  assert.ok(purchase, 'the real one was sent');
  assert.equal(sent[0].action, 'capi');
  assert.equal(sent[0].args.pixelId, PIXEL);
  assert.equal(sent[0].args.token, 'EAAtest');
  assert.deepEqual(purchase.user_data.ph, [sha256Hex(`213${String(real.phone).slice(1)}`)]);
  assert.equal(purchase.user_data.client_user_agent, UA);
  assert.equal(purchase.custom_data.currency, 'DZD');
  assert.ok(!sent.flatMap((x) => x.args.events).some((e: any) => e.event_id === `purchase-${b.ref}`), 'the fake one was not');
  const skipped = (await events(`order_id = $1 AND event_name = 'Purchase'`, [b.id]))[0];
  assert.equal(skipped.status, 'skipped');
  // the log shows both
  const log: any = await call('landing.events', await as(EMAILS.marketer), {});
  assert.ok(log.rows.some((x: any) => x.ref === a.ref && x.status === 'sent'));
  assert.ok(log.rows.some((x: any) => x.ref === b.ref && x.status === 'skipped'));
});

test('abandoned: a number typed without ordering becomes a « Nouvelle » order after the delay, with no message to the customer', async () => {
  const t0 = Date.now();
  const phone = rndPhone();
  const lead = { ...(await human({}, phone)), name: 'Sara Haddad' };
  await call('landing.capture', at(admin, t0), lead);
  await call('landing.capture', at(admin, t0 + 1000), { ...lead, qty: 2 });
  const rows = await db.query(`SELECT * FROM landing_leads WHERE phone = $1`, [phone]);
  assert.equal(rows.length, 1, 'one lead per number and page');
  assert.equal(rows[0].qty, 2);
  // InitiateCheckout queued for Meta, with the browser's event id
  const ic = await events(`lead_id = $1`, [rows[0].id]);
  assert.equal(ic[0].event_name, 'InitiateCheckout');
  assert.equal(ic[0].event_id, `ic-${lead.vid}`);
  // 10 minutes later: still open
  await call('landing.run', at(admin, t0 + 10 * 60_000), {});
  assert.equal(await orderOf(phone), undefined);
  // 25 minutes later: an order in « Nouvelle »
  await call('landing.run', at(admin, t0 + 25 * 60_000), {});
  const o = await orderOf(phone);
  assert.ok(o, 'order created');
  assert.equal(o.conf_status, 'new');
  assert.equal(o.channel, 'landing');
  assert.match(o.source, /abandonnée/);
  assert.match(o.internal_note, /Commande abandonnée/);
  assert.equal(Number((await db.query(`SELECT qty FROM order_items WHERE order_id = $1`, [o.id]))[0].qty), 2);
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM notifications WHERE order_id = $1`, [o.id]))[0].n, 0, 'no message sent');
  const l = (await db.query(`SELECT status, auto_order, order_id FROM landing_leads WHERE phone = $1`, [phone]))[0];
  assert.deepEqual([l.status, l.auto_order, Number(l.order_id)], ['converted', true, Number(o.id)]);
  // run again: no second order
  await call('landing.run', at(admin, t0 + 40 * 60_000), {});
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM orders WHERE phone = $1`, [phone]))[0].n, 1);
});

test('abandoned: a customer who orders is not added twice; one without wilaya becomes a new order; a bot is never kept', async () => {
  const t0 = Date.now();
  const phone = rndPhone();
  const lead = await human({}, phone);
  await call('landing.capture', at(admin, t0), lead);
  await call('landing.submit', admin, lead);
  await call('landing.run', at(admin, t0 + 60 * 60_000), {});
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM orders WHERE phone = $1`, [phone]))[0].n, 1);
  assert.equal((await db.query(`SELECT status FROM landing_leads WHERE phone = $1`, [phone]))[0].status, 'converted');

  const noWilaya = rndPhone();
  await call('landing.capture', at(admin, t0), { ...(await human({}, noWilaya)), wilaya: 0, commune: '' });
  await call('landing.run', at(admin, t0 + 60 * 60_000), {});
  const draft = await orderOf(noWilaya);
  assert.equal(draft.conf_status, 'new');
  assert.equal(draft.wilaya_id, null);

  const bot = rndPhone();
  await call('landing.capture', admin, { ...(await human({}, bot)), meta: { ip: '9.9.9.9', ua: 'python-requests/2.31' } });
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM landing_leads WHERE phone = $1`, [bot]))[0].n, 0);

  // a lead whose submit turns out fake: blocked, its InitiateCheckout dropped
  const fake = rndPhone();
  const f = await human({}, fake);
  await call('landing.capture', admin, f);
  await call('landing.submit', admin, { ...f, hp: 'x' });
  assert.equal((await db.query(`SELECT status FROM landing_leads WHERE phone = $1`, [fake]))[0].status, 'blocked');
  const ic = (await db.query(`SELECT e.status FROM meta_events e JOIN landing_leads a ON a.id = e.lead_id WHERE a.phone = $1`, [fake]))[0];
  assert.equal(ic.status, 'skipped');
});

test('products without a page: counted for marketers, one-click page, set aside, and made automatically when asked', async () => {
  const mk = await as(EMAILS.marketer);
  // the demo's products have their page: two new ones have none (« À faire » until they have one, among the rest)
  for (const name of ['Bavoir silicone', 'Hochet en bois']) await call('catalog.saveProduct', await as(EMAILS.depot), { name, price: 1200, variants: [{ title: 'Rose' }, { title: 'Bleu' }] });
  const before = (await call('orders.counts', mk, {})) as any;
  assert.ok(before.landing.noPage >= 1);
  assert.equal(((await call('orders.counts', await as(EMAILS.depot), {})) as any).landing, undefined, 'not for the depot');
  const missing: any[] = (await call('landing.missing', mk, {})) as any;
  const target = missing[0];
  // its main photo, and two variants with their own photo (one the same as the main): main first, each once
  await db.query(`UPDATE products SET photo = 'https://img.test/main.jpg' WHERE id = $1`, [target.id]);
  const vids = (await db.query(`SELECT id FROM product_variants WHERE product_id = $1 ORDER BY id LIMIT 2`, [target.id])).map((x: any) => Number(x.id));
  if (vids.length === 0) for (const t of ['Rouge', 'Bleu']) vids.push(Number((await db.query(`INSERT INTO product_variants (product_id, title) VALUES ($1, $2) RETURNING id`, [target.id, t]))[0].id));
  await db.query(`UPDATE product_variants SET photo = 'https://img.test/v1.jpg' WHERE id = $1`, [vids[0]]);
  if (vids[1]) await db.query(`UPDATE product_variants SET photo = 'https://img.test/main.jpg' WHERE id = $1`, [vids[1]]);
  const r: any = await call('landing.quickCreate', mk, { productId: target.id });
  assert.ok(r.created);
  const imgs = (await db.query(`SELECT images FROM landing_pages WHERE id = $1`, [r.id]))[0].images;
  assert.deepEqual((typeof imgs === 'string' ? JSON.parse(imgs) : imgs).map((x: any) => x.url), ['https://img.test/main.jpg', 'https://img.test/v1.jpg']);
  // each variant photo knows its variant: picking that colour on the page shows it (« vi » in the page)
  const list = typeof imgs === 'string' ? JSON.parse(imgs) : imgs;
  assert.equal(list[1].v, vids[0]);
  const html: string = await landingHtml(admin, r.page.slug, { mode: 'preview', post: '', geo: '', imgBase: null });
  assert.match(html, new RegExp(`"vi":\\{[^}]*"${vids[0]}":1`));
  assert.match(r.page.slug, /^[a-z0-9-]+$/);
  const again: any = await call('landing.quickCreate', mk, { productId: target.id });
  assert.equal(again.id, r.id);
  assert.equal(again.created, false);
  assert.ok(!((await call('landing.missing', mk, {})) as any[]).some((p) => p.id === target.id));
  // an accessory: no alert for it
  const other = ((await call('landing.missing', mk, {})) as any[])[0];
  await call('landing.ignore', mk, { productId: other.id, on: true });
  assert.ok(!((await call('landing.missing', mk, {})) as any[]).some((p) => p.id === other.id));
  // automatic: a new product gets its page at once
  await call('landing.settings.save', admin, { pixelId: '', testEventCode: '', purchaseAt: 'confirmed', abandonAfterMin: 20, autoCreate: true, capiToken: '' });
  const prod: any = await call('catalog.saveProduct', await as(EMAILS.depot), { name: 'Veilleuse étoile', price: 2500, variants: [] });
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM landing_pages WHERE product_id = $1`, [prod.id]))[0].n, 1);
  const cov: any = await call('landing.coverage', await as(EMAILS.depot), {});
  assert.ok(cov.pages.some((x: any) => x.productId === prod.id));
});

test('stock: a sold-out variant is marked on the page (when asked), and still ordered if the page was open before', async () => {
  const pid = Number((await db.query(`SELECT id FROM landing_pages WHERE slug = $1`, [SLUG]))[0].id);
  await call('landing.save', admin, { id: pid, productId, slug: SLUG, title: 'Test', price: 9950, pixelId: PIXEL, stockMode: 'hide' });
  const v = variants[2].id;
  await db.query(`UPDATE stock SET qty = 0 WHERE variant_id = $1`, [v]);
  const html: any = await call('landing.html', admin, { slug: SLUG, mode: 'live', post: '/o', geo: '/g/', lead: '/l', imgBase: '/i/' });
  assert.match(html.html, new RegExp(`<option value="${v}" disabled>[^<]*نفذت الكمية`));
  assert.match(html.html, /"px":"998877665544332"/, 'the page carries its pixel');
  assert.match(html.html, /connect\.facebook\.net\/en_US\/fbevents\.js/);
  // only the events Pilotix names leave: the pixel's own click reports (« SubscribedButtonClick ») are off, set before init
  assert.match(html.html, /fbq\('set','autoConfig',false,i\);fbq\('init',i\)/);
  const preview: any = await call('landing.preview', admin, { slug: SLUG });
  assert.doesNotMatch(preview.html, /"px":"\d/, 'never a pixel inside Pilotix');
  const input = await human({ variant: v });
  await call('landing.submit', admin, input);
  assert.ok(await orderOf(input.phone as string), 'a customer who opened the page before is not treated as a bot');
});

test('old pages: the update adds the product photos missing (main first, then each variant) and links each to its colour', async () => {
  const { default: sql } = await import('../migrations/074_landing_variant_photos');
  const pg = (await db.query(`SELECT id, product_id FROM landing_pages ORDER BY id LIMIT 1`))[0];
  const pid = Number(pg.product_id);
  await db.query(`UPDATE products SET photo = 'https://img.test/old-main.jpg' WHERE id = $1`, [pid]);
  let vids = (await db.query(`SELECT id FROM product_variants WHERE product_id = $1 AND active AND title <> '' ORDER BY id LIMIT 2`, [pid])).map((x: any) => Number(x.id));
  if (vids.length < 2) for (const t of ['A1', 'A2'].slice(vids.length)) vids.push(Number((await db.query(`INSERT INTO product_variants (product_id, title) VALUES ($1, $2) RETURNING id`, [pid, t]))[0].id));
  vids = vids.slice(0, 2);
  await db.query(`UPDATE product_variants SET photo = 'https://img.test/old-v' || id || '.jpg' WHERE id = ANY($1)`, [vids]);
  // the page had one of its own pictures and the first variant's photo (not linked yet)
  await db.query(`UPDATE landing_pages SET images = $2 WHERE id = $1`, [pg.id, JSON.stringify([{ url: 'https://img.test/own.jpg', w: 800, h: 1000 }, { url: `https://img.test/old-v${vids[0]}.jpg`, w: 800, h: 1000 }])]);
  const run = async () => { for (const q of sql.split(/;\s*\n/).map((x: string) => x.trim()).filter(Boolean)) await db.query(q); };
  await run();
  const imgs = (await db.query(`SELECT images FROM landing_pages WHERE id = $1`, [pg.id]))[0].images;
  const list = typeof imgs === 'string' ? JSON.parse(imgs) : imgs;
  assert.deepEqual(list.map((x: any) => [x.url, x.v ?? null]), [
    ['https://img.test/old-main.jpg', null],
    ['https://img.test/own.jpg', null],
    [`https://img.test/old-v${vids[0]}.jpg`, vids[0]],
    [`https://img.test/old-v${vids[1]}.jpg`, vids[1]],
  ]);
  // run again: nothing changes
  await run();
  const again = (await db.query(`SELECT images FROM landing_pages WHERE id = $1`, [pg.id]))[0].images;
  assert.equal(JSON.stringify(typeof again === 'string' ? JSON.parse(again) : again), JSON.stringify(list));
});

test('Meta: each page sends Purchase at its moment (its own, else the shop’s); an abandoned order counts unless the shop (or its page) says no', async () => {
  const conf = await as(EMAILS.conf);
  const marketer = await as(EMAILS.marketer);
  const pageId = Number((await db.query(`SELECT id FROM landing_pages WHERE slug = $1`, [SLUG]))[0].id);
  const shop = (o: Record<string, unknown>) => call('landing.settings.save', admin, { pixelId: '', testEventCode: '', purchaseAt: 'confirmed', abandonAfterMin: 20, autoCreate: false, capiToken: '', ...o });
  /** the editor sends every field: what is not given is « par défaut » */
  const page = (o: { purchaseAt?: string; abandonedPurchase?: string }) => call('landing.save', marketer, { id: pageId, productId, slug: SLUG, title: 'Test', price: 9950, pixelId: PIXEL, ...o });
  /** a number typed without ordering: an order made by Pilotix 25 minutes later */
  const abandon = async () => {
    const t0 = Date.now();
    const phone = rndPhone();
    await call('landing.capture', at(admin, t0), await human({}, phone));
    await call('landing.run', at(admin, t0 + 25 * 60_000), {});
    const o = await orderOf(phone);
    assert.match(o.source, /abandonnée/);
    return o;
  };
  /** a customer who sends the form himself */
  const sent = async () => {
    const f = await human();
    await call('landing.submit', admin, f);
    return orderOf(f.phone as string);
  };
  const confirm = async (o: any) => {
    await db.query('UPDATE orders SET agent_id = $2 WHERE id = $1', [o.id, conf.session.profile.id]);
    await call('orders.setConf', conf, { ids: [Number(o.id)], status: 'confirmed' });
    assert.equal((await orderOf(o.phone)).conf_status, 'confirmed');
  };
  const named = async (o: any, name: string) => (await events(`order_id = $1 AND event_name = $2`, [o.id, name])).length;
  const purchases = (o: any) => named(o, 'Purchase');

  // as before 1 Dec 2026, on by default: « at order », an abandoned order counts when Pilotix adds it
  await shop({ purchaseAt: 'order' });
  assert.equal((await call('landing.settings.get', admin, {})).settings.abandonedPurchase, true);
  assert.equal(await purchases(await abandon()), 1);

  // the shop's switch off, « at order »: never — not when Pilotix adds it, nor when an agent confirms it
  await shop({ purchaseAt: 'order', abandonedPurchase: false });
  const a = await abandon();
  assert.equal(await purchases(a), 0);
  await confirm(a);
  assert.equal(await purchases(a), 0);
  // a customer who sent the form himself still counts at once
  assert.equal(await purchases(await sent()), 1);

  // « at confirmation », off: not when confirmed either
  await shop({ purchaseAt: 'confirmed', abandonedPurchase: false });
  const b = await abandon();
  await confirm(b);
  assert.equal(await purchases(b), 0);
  // a save from a page of the app without the switch keeps the shop's choice
  await call('landing.settings.save', admin, { pixelId: '', testEventCode: '', purchaseAt: 'confirmed', abandonAfterMin: 20, autoCreate: false, capiToken: '' });
  assert.equal((await call('landing.settings.get', admin, {})).settings.abandonedPurchase, false);

  // the page's own choice for its abandoned orders wins: « count » while the shop says no…
  await page({ abandonedPurchase: 'count' });
  assert.equal((await call('landing.get', marketer, { id: pageId })).abandonedPurchase, 'count');
  const c = await abandon();
  await confirm(c);
  assert.equal(await purchases(c), 1);
  // …and « skip » while the shop counts them
  await shop({ purchaseAt: 'confirmed', abandonedPurchase: true });
  await page({ abandonedPurchase: 'skip' });
  const d = await abandon();
  await confirm(d);
  assert.equal(await purchases(d), 0);

  // the page's own moment wins too: « à la commande » on the page while the shop says « à la confirmation »…
  await page({ purchaseAt: 'order' });
  assert.equal((await call('landing.get', marketer, { id: pageId })).purchaseAt, 'order');
  const e = await sent();
  assert.equal(await purchases(e), 1, 'at once');
  assert.equal(await purchases(await abandon()), 1, 'and its abandoned order when Pilotix adds it (the shop counts them)');
  await confirm(e);
  assert.equal(await named(e, 'Confirmed'), 1, '« Confirmed » goes with « à la commande »');
  // …and « à la confirmation » on the page while the shop says « à la commande »
  await shop({ purchaseAt: 'order', abandonedPurchase: true });
  await page({ purchaseAt: 'confirmed' });
  const f = await sent();
  assert.equal(await purchases(f), 0, 'not at the order');
  await confirm(f);
  assert.equal(await purchases(f), 1);
  assert.equal(await named(f, 'Confirmed'), 0);

  // a copy of the page keeps both choices
  await page({ purchaseAt: 'order', abandonedPurchase: 'skip' });
  const copy = await call('landing.duplicate', marketer, { id: pageId });
  assert.deepEqual([copy.purchaseAt, copy.abandonedPurchase], ['order', 'skip']);
  await call('landing.remove', marketer, { id: copy.id });

  // back as the other tests expect
  await page({});
  const back = await call('landing.get', marketer, { id: pageId });
  assert.deepEqual([back.purchaseAt, back.abandonedPurchase], ['default', 'default']);
  await shop({ purchaseAt: 'confirmed', abandonedPurchase: true });
});
