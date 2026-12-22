// Landing pages › Meta, the events beside Purchase: « Lead » (the form of a clean order; a borderline or blocked one once
// a person accepted it), « FakeOrder » and « Competitor » (the browser behind an order an agent marked fake, or behind a
// blocked order nobody restored in a day): when each is queued, what Meta receives, and what never leaves.
import { sha256Hex, zeroBits } from '@pilotix/shared';
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { call, Ctx, Db } from '../index';
import { LANDING_POW_BITS, makeChallenge, sendMetaEvents, VISIT_SEND_DELAY_MS } from '../modules/landing';
import { BLOCKED_FAKE_AFTER_MS, FAKE_EVENT_DELAY_MS } from '../modules/landingquery';
import { ServiceDown } from '../outside';
import { EMAILS, setup } from './harness';

let db: Db;
let admin: Ctx;
let conf: Ctx;
let as: (email: string, server?: Ctx['server']) => Promise<Ctx>;
let productId: number;
let variantId: number;
const SLUG = 'events-test';
const PIXEL = '555566667777888';
const UA = 'Mozilla/5.0 (Linux; Android 13; SM-A145F) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0 Mobile Safari/537.36';
const FBP = 'fb.1.1731000000000.1234567890';
const MIN = 60_000;
const at = (ctx: Ctx, ms: number): Ctx => ({ ...ctx, now: () => ms });

/** what Meta received, as the server's hook saw it */
const sent: { action: string; args: any }[] = [];
const server: Ctx['server'] = { courier: async () => ({}), hashPassword: async (p) => p, meta: async (action: string, args: any) => (sent.push({ action, args }), { received: args.events.length, trace: 'test-trace' }) };
const received = () => sent.flatMap((x) => x.args.events as any[]);

before(async () => {
  const s = await setup(120);
  db = s.db;
  as = s.as;
  admin = await s.as(EMAILS.admin);
  conf = await s.as(EMAILS.conf);
  const p = (await db.query(`SELECT p.id, v.id AS vid FROM products p JOIN product_variants v ON v.product_id = p.id WHERE p.sku = 'PX-POU' AND v.title <> '' ORDER BY v.id LIMIT 1`))[0];
  productId = Number(p.id);
  variantId = Number(p.vid);
  await call('landing.save', await s.as(EMAILS.marketer), { productId, slug: SLUG, title: 'Events', price: 9950, pixelId: PIXEL });
  await call('landing.settings.save', admin, { pixelId: '', testEventCode: '', purchaseAt: 'confirmed', abandonAfterMin: 20, autoCreate: false, capiToken: 'EAAtest' });
  // the demo's own events are not this file's
  await db.query(`UPDATE meta_events SET status = 'sent' WHERE status = 'queued'`);
  await db.query(`UPDATE landing_blocked SET meta_at = now() WHERE meta_at IS NULL`);
});

const SURNAMES = ['Benali', 'Haddad', 'Mansouri', 'Belkacem', 'Saidi', 'Bouzid', 'Cherif', 'Djebbar', 'Ferhat', 'Hamidi', 'Kaci', 'Larbi', 'Meziane', 'Nouri', 'Ouali', 'Rahmani', 'Slimani', 'Taleb', 'Yahiaoui', 'Zerrouki', 'Amrani', 'Benaissa', 'Brahimi', 'Chaoui', 'Derradji', 'Guerfi', 'Hadjadj', 'Khelifi', 'Lounes', 'Mebarki'];
/** a different family name each time: the same full name sent with many numbers is a signal of its own */
let nameSeq = 0;
const custName = () => `Amina ${SURNAMES[nameSeq++ % SURNAMES.length]}`;
const solve = (ch: string) => {
  for (let n = 0; ; n++) if (zeroBits(sha256Hex(`${ch}:${n}`)) >= LANDING_POW_BITS) return String(n);
};
let phoneSeq = 0;
const testPhone = () => {
  const suffix = String(++phoneSeq).padStart(3, '0');
  return `0667${suffix}${suffix}`;
};
let browserSeq = 0;
/** a person's form, from a browser Meta knows (its cookie); `t0`: when it is sent */
async function human(over: Record<string, unknown> = {}, phone = testPhone(), t0 = Date.now()) {
  const ch = await makeChallenge(db, SLUG, t0 - 25_000);
  const browser = String(++browserSeq).padStart(12, '0');
  return { slug: SLUG, name: custName(), phone, wilaya: 16, commune: 'Hydra', variant: variantId, qty: 1, hp: '', ch, pw: solve(ch), t: 25_000, ki: 40, wd: false, fp: `fp${browser}`, did: `d${browser}`, vid: `v${browser}`, fbp: FBP, meta: { ip: `10.2.0.${browserSeq}`, ua: UA }, ...over };
}
const orderOf = async (phone: string) => (await db.query(`SELECT * FROM orders WHERE phone = $1 ORDER BY id DESC`, [phone]))[0];
const events = async (where: string, params: unknown[]) => db.query(`SELECT * FROM meta_events WHERE ${where} ORDER BY id`, params);
const mine = async (id: unknown) => db.query('UPDATE orders SET agent_id = $2 WHERE id = $1', [id, conf.session.profile.id]);
const run = async (ms: number) => call('landing.run', at(await as(EMAILS.admin, server), ms), {});
/** a form sent from a real browser less than 3 seconds after its page was served: blocked (too fast for a person) */
async function hasty(t0: number, over: Record<string, unknown> = {}) {
  const f = await human(over, testPhone(), t0);
  const ch = await makeChallenge(db, SLUG, t0 - 500);
  return { ...f, ch, pw: solve(ch), t: 400 };
}

test('Lead: the form of a clean order, at once and once; never an abandoned order, a blocked one or a second send', async () => {
  const f = await human();
  await call('landing.submit', admin, f);
  const o = await orderOf(f.phone);
  let ev = await events(`order_id = $1`, [o.id]);
  assert.deepEqual(ev.map((e: any) => [e.event_name, e.event_id, e.pixel_id, Number(e.value), e.platform]), [['Lead', `lead-${o.ref}`, PIXEL, Number(o.total), 'meta']]);
  // sent again the same day (one order): no second Lead; confirmed: its Purchase, the Lead stays one
  await call('landing.submit', admin, await human({}, f.phone));
  await mine(o.id);
  await call('orders.setConf', conf, { ids: [Number(o.id)], status: 'confirmed' });
  ev = await events(`order_id = $1`, [o.id]);
  assert.deepEqual(ev.map((e: any) => e.event_name).sort(), ['Lead', 'Purchase']);

  // a robot: blocked, nothing for Meta
  const bot = { ...(await human()), hp: 'spam', pw: '', meta: { ip: '1.2.3.4', ua: 'curl/8.0' } };
  await call('landing.submit', admin, bot);
  assert.equal(await orderOf(bot.phone), undefined);
  assert.equal((await events(`event_name = 'Lead' AND at > now() - interval '1 minute' AND order_id IS NULL`, [])).length, 0);

  // a number typed, the form never sent: Pilotix adds the order, an agent confirms it: a Purchase, never a Lead
  const t0 = Date.now();
  const a = await human({}, testPhone(), t0);
  await call('landing.capture', at(admin, t0), a);
  await call('landing.run', at(admin, t0 + 30 * MIN), {});
  const ab = await orderOf(a.phone);
  assert.match(ab.source, /abandonnée/);
  await mine(ab.id);
  await call('orders.setConf', conf, { ids: [Number(ab.id)], status: 'confirmed' });
  assert.deepEqual((await events(`order_id = $1`, [ab.id])).map((e: any) => e.event_name), ['Purchase']);
});

test('Lead: a borderline order waits for the agent who confirms it; a blocked one for the person who restores it', async () => {
  // a number on the blacklist: « À vérifier »
  const refuser = '0662003355';
  await db.query(`INSERT INTO customers (phone, name, blacklisted, blacklist_reason) VALUES ($1, 'R', true, 'test') ON CONFLICT (phone) DO UPDATE SET blacklisted = true`, [refuser]);
  await call('landing.submit', admin, await human({}, refuser));
  const o = await orderOf(refuser);
  assert.ok(o, 'a blacklisted customer creates an order for manual review');
  assert.match(o.internal_note, /score anti-fraude/);
  assert.equal((await events(`order_id = $1`, [o.id])).length, 0, 'nothing while nobody accepted it');
  await mine(o.id);
  await call('orders.setConf', conf, { ids: [Number(o.id)], status: 'confirmed' });
  assert.deepEqual((await events(`order_id = $1`, [o.id])).map((e: any) => e.event_name).sort(), ['Lead', 'Purchase']);

  // « à la livraison » is gone (1 Dec 2026): a page of the app from before that still sends it saves « à la
  // confirmation », so the Purchase leaves with the Lead when the agent confirms
  await call('landing.settings.save', admin, { pixelId: '', testEventCode: '', purchaseAt: 'delivered', abandonAfterMin: 20, autoCreate: false, capiToken: '' });
  assert.equal((await call('landing.settings.get', admin, {})).settings.purchaseAt, 'confirmed');
  const refuser2 = '0662003366';
  await db.query(`INSERT INTO customers (phone, name, blacklisted, blacklist_reason) VALUES ($1, 'R', true, 'test') ON CONFLICT (phone) DO UPDATE SET blacklisted = true`, [refuser2]);
  await call('landing.submit', admin, await human({}, refuser2));
  const o2 = await orderOf(refuser2);
  await mine(o2.id);
  await call('orders.setConf', conf, { ids: [Number(o2.id)], status: 'confirmed' });
  assert.deepEqual((await events(`order_id = $1`, [o2.id])).map((e: any) => e.event_name).sort(), ['Lead', 'Purchase']);
  await call('landing.settings.save', admin, { pixelId: '', testEventCode: '', purchaseAt: 'confirmed', abandonAfterMin: 20, autoCreate: false, capiToken: '' });

  // blocked (sent too fast), then a person says it is real: its Lead, and no fake event later
  const t0 = Date.now();
  const odd = await hasty(t0);
  await call('landing.submit', at(admin, t0), odd);
  const b = (await db.query(`SELECT id, status FROM landing_blocked WHERE phone = $1`, [odd.phone]))[0];
  assert.equal(b?.status, 'blocked');
  const r: any = await call('landing.restore', at(admin, t0 + MIN), { id: Number(b.id) });
  assert.deepEqual((await events(`order_id = $1`, [r.orderId])).map((e: any) => e.event_name), ['Lead']);
  await call('landing.run', at(admin, t0 + BLOCKED_FAKE_AFTER_MS + 5 * MIN), {});
  assert.equal((await events(`blocked_id = $1`, [b.id])).length, 0, 'restored: never fake for Meta');
});

test('Lead of a borderline order: it leaves once the agent confirms it, dated when its form came in (the day Meta counts it)', async () => {
  // a number on the blacklist (« À vérifier »), not near the other tests' numbers (that alone blocks the form)
  const refuser = testPhone();
  await db.query(`INSERT INTO customers (phone, name, blacklisted, blacklist_reason) VALUES ($1, 'R', true, 'test') ON CONFLICT (phone) DO UPDATE SET blacklisted = true`, [refuser]);
  await call('landing.submit', admin, await human({}, refuser));
  const o = await orderOf(refuser);
  assert.equal((await events(`order_id = $1`, [o.id])).length, 0, 'nothing while nobody accepted it');
  await mine(o.id);
  const tc = Date.now() + 10 * 3600_000;
  await call('orders.setConf', at(conf, tc), { ids: [Number(o.id)], status: 'confirmed' });
  const [lead] = await events(`order_id = $1 AND event_name = 'Lead' AND platform = 'meta'`, [o.id]);
  assert.equal(new Date(lead.at).getTime(), new Date(o.created_at).getTime(), 'when the form came in');
  assert.equal(new Date(lead.send_after).getTime(), tc, 'it leaves once confirmed');
});

test('Lead: Meta gets the customer hashed, like a Purchase; fake before it left, it is skipped; cancelled, it stays a Lead', async () => {
  sent.length = 0;
  // on the server (in the preview an event is only marked « simulé », at once)
  const sys = await as(EMAILS.admin, server);
  const [a, b, c] = [await human(), await human(), await human()];
  for (const f of [a, b, c]) await call('landing.submit', sys, f);
  const [oa, ob, oc] = [await orderOf(a.phone), await orderOf(b.phone), await orderOf(c.phone)];
  await db.query(`UPDATE orders SET conf_status = 'fake' WHERE id = $1`, [ob.id]);
  await db.query(`UPDATE orders SET conf_status = 'cancelled' WHERE id = $1`, [oc.id]);
  await run(Date.now() + MIN);
  const lead = received().find((e) => e.event_id === `lead-${oa.ref}`);
  assert.ok(lead, 'the clean one left');
  assert.equal(sent[0].action, 'capi');
  assert.equal(sent[0].args.pixelId, PIXEL);
  assert.equal(lead.event_name, 'Lead');
  assert.equal(lead.action_source, 'website');
  assert.deepEqual(lead.user_data.ph, [sha256Hex(`213${a.phone.slice(1)}`)]);
  assert.equal(lead.user_data.fbp, FBP);
  assert.equal(lead.user_data.client_user_agent, UA);
  assert.deepEqual([lead.custom_data.currency, lead.custom_data.value, lead.custom_data.order_id], ['DZD', Number(oa.total), oa.ref]);
  assert.ok(received().some((e) => e.event_id === `lead-${oc.ref}`), 'a cancelled order was still a real person’s form');
  assert.ok(!received().some((e) => e.event_id === `lead-${ob.ref}`));
  const skipped = (await events(`order_id = $1 AND event_name = 'Lead'`, [ob.id]))[0];
  assert.equal(skipped.status, 'skipped');
  assert.match(skipped.error, /pas de Lead/);
});

test('FakeOrder: an agent marks the order fake; Meta is told the browser, never the number typed, a few minutes later', async () => {
  sent.length = 0;
  const t0 = Date.now() + 2 * MIN;
  const f = await human({ fbc: 'fb.1.1731000000000.IwAR-click' }, testPhone(), t0);
  await call('landing.submit', at(admin, t0), f);
  const o = await orderOf(f.phone);
  await mine(o.id);
  await db.query(`UPDATE meta_events SET status = 'sent' WHERE order_id = $1`, [o.id]); // its Lead left already
  await call('orders.setConf', at(conf, t0 + MIN), { ids: [Number(o.id)], status: 'fake', reason: 'N’a pas commandé', note: 'le client a dit non merci' });
  let ev = await events(`order_id = $1 AND event_name = 'FakeOrder'`, [o.id]);
  assert.equal(ev.length, 1);
  assert.equal(ev[0].event_id, `fake-${o.ref}`);
  assert.equal(new Date(ev[0].send_after).getTime(), t0 + MIN + FAKE_EVENT_DELAY_MS);
  assert.equal((await events(`order_id = $1 AND event_name = 'Competitor'`, [o.id])).length, 0);
  // not yet
  await run(t0 + 5 * MIN);
  assert.ok(!received().some((e) => e.event_id === `fake-${o.ref}`));
  // then it leaves: the browser only
  await run(t0 + MIN + FAKE_EVENT_DELAY_MS + MIN);
  const fake = received().find((e) => e.event_id === `fake-${o.ref}`);
  assert.ok(fake);
  assert.equal(fake.event_name, 'FakeOrder');
  assert.equal(fake.action_source, 'website');
  assert.deepEqual(Object.keys(fake.user_data).sort(), ['client_ip_address', 'client_user_agent', 'fbc', 'fbp']);
  assert.deepEqual([fake.user_data.fbp, fake.user_data.fbc, fake.user_data.client_user_agent, fake.user_data.client_ip_address], [FBP, 'fb.1.1731000000000.IwAR-click', UA, f.meta.ip]);
  assert.deepEqual(fake.custom_data, { content_type: 'product_group', content_ids: [String(productId)] });
  assert.ok(!JSON.stringify(fake).includes(sha256Hex(`213${f.phone.slice(1)}`)), 'the number typed may be a stranger’s');
});

test('FakeOrder: a wrong click put right in time never reaches Meta; marked again, it is queued again', async () => {
  sent.length = 0;
  const t0 = Date.now() + 40 * MIN;
  const f = await human({}, testPhone(), t0);
  await call('landing.submit', at(admin, t0), f);
  const o = await orderOf(f.phone);
  await mine(o.id);
  await call('orders.setConf', at(conf, t0), { ids: [Number(o.id)], status: 'fake', reason: 'Autre', note: 'le client a dit non merci' });
  await call('orders.setConf', at(conf, t0 + 2 * MIN), { ids: [Number(o.id)], status: 'callback', nextCallAt: new Date(t0 + 3600_000).toISOString() });
  let ev = (await events(`order_id = $1 AND event_name = 'FakeOrder'`, [o.id]))[0];
  assert.deepEqual([ev.status, ev.error], ['skipped', 'Plus marquée fausse']);
  await run(t0 + FAKE_EVENT_DELAY_MS + 5 * MIN);
  assert.ok(!received().some((e) => e.event_id === `fake-${o.ref}`));
  // fake after all
  await call('orders.setConf', at(conf, t0 + 30 * MIN), { ids: [Number(o.id)], status: 'fake', reason: 'Autre', note: 'le client a dit non merci' });
  ev = (await events(`order_id = $1 AND event_name = 'FakeOrder'`, [o.id]))[0];
  assert.equal(ev.status, 'queued');
  assert.equal(new Date(ev.send_after).getTime(), t0 + 30 * MIN + FAKE_EVENT_DELAY_MS);
  await run(t0 + 30 * MIN + FAKE_EVENT_DELAY_MS + MIN);
  assert.equal(received().filter((e) => e.event_id === `fake-${o.ref}`).length, 1);
});

test('Competitor: the reason « concurrent » names it; a browser Meta cannot recognise is not sent', async () => {
  sent.length = 0;
  const t0 = Date.now() + 3 * 3600_000;
  const f = await human({}, testPhone(), t0);
  // no Meta cookie and no ad click: a pixel that never ran
  const blind = await human({ fbp: '' }, testPhone(), t0);
  for (const x of [f, blind]) await call('landing.submit', at(admin, t0), x);
  const [o, ob] = [await orderOf(f.phone), await orderOf(blind.phone)];
  await mine(o.id);
  await mine(ob.id);
  await call('orders.setConf', at(conf, t0), { ids: [Number(o.id)], status: 'fake', reason: '🕵️ Concurrent', note: 'le client a dit non merci' });
  await call('orders.setConf', at(conf, t0), { ids: [Number(ob.id)], status: 'fake', reason: 'Autre', note: 'le client a dit non merci' });
  assert.deepEqual((await events(`order_id = $1 AND event_name IN ('FakeOrder','Competitor')`, [o.id])).map((e: any) => [e.event_name, e.event_id]), [['Competitor', `competitor-${o.ref}`]]);
  await run(t0 + FAKE_EVENT_DELAY_MS + MIN);
  const comp = received().find((e) => e.event_id === `competitor-${o.ref}`);
  assert.equal(comp?.event_name, 'Competitor');
  assert.ok(!received().some((e) => e.event_id === `fake-${ob.ref}`));
  const skipped = (await events(`order_id = $1 AND event_name = 'FakeOrder'`, [ob.id]))[0];
  assert.equal(skipped.status, 'skipped');
  assert.match(skipped.error, /ne reconnaît pas/);
});

test('a blocked order nobody restored in a day: FakeOrder for its browser, once; a script gets no event; a marked device is a Competitor', async () => {
  sent.length = 0;
  const t0 = Date.now() + 6 * 3600_000;
  // a person's browser, sent too fast (blocked); and a script
  const odd = await hasty(t0 + MIN);
  const bot = { ...(await human({ fbp: '' }, testPhone(), t0)), hp: 'spam', pw: '', meta: { ip: '1.2.3.4', ua: 'curl/8.0' } };
  // the device an agent marked « concurrent »: its next order is blocked as such
  const did = `cmp${Math.random()}`;
  const first = await human({ did }, testPhone(), t0);
  await call('landing.submit', at(admin, t0), first);
  const fo = await orderOf(first.phone);
  await mine(fo.id);
  await call('orders.setConf', at(conf, t0), { ids: [Number(fo.id)], status: 'fake', reason: '🕵️ Concurrent', note: 'le client a dit non merci' });
  const again = await human({ did }, testPhone(), t0);
  for (const x of [odd, bot, again]) await call('landing.submit', at(admin, t0 + MIN), x);
  const blocked = async (phone: string) => (await db.query(`SELECT * FROM landing_blocked WHERE phone = $1`, [phone]))[0];
  const [bo, bb, ba] = [await blocked(odd.phone), await blocked(bot.phone), await blocked(again.phone)];
  assert.ok(bo && bb && ba);
  assert.ok(ba.reasons.some((r: any) => r.code === 'device_competitor'));

  // within the day: nothing
  await run(t0 + 23 * 3600_000);
  assert.equal((await events(`blocked_id = ANY($1)`, [[bo.id, bb.id, ba.id]])).length, 0);
  // a day later
  const r: any = await run(t0 + MIN + BLOCKED_FAKE_AFTER_MS + MIN);
  assert.ok(r.fakes >= 2);
  const ev = await events(`blocked_id = ANY($1)`, [[bo.id, bb.id, ba.id]]);
  assert.deepEqual(ev.map((e: any) => [Number(e.blocked_id), e.event_name, e.event_id]).sort(), [[Number(bo.id), 'FakeOrder', `fake-blocked-${bo.id}`], [Number(ba.id), 'Competitor', `competitor-blocked-${ba.id}`]].sort());
  const fake = received().find((e) => e.event_id === `fake-blocked-${bo.id}`);
  assert.ok(fake, 'sent in the same run');
  assert.deepEqual(Object.keys(fake.user_data).sort(), ['client_ip_address', 'client_user_agent', 'fbp']);
  assert.equal(fake.event_time, Math.floor((t0 + MIN) / 1000), 'at the time it was blocked');
  assert.equal(received().find((e) => e.event_id === `competitor-blocked-${ba.id}`)?.event_name, 'Competitor');
  // each one looked at once (the script too)
  assert.ok((await blocked(bot.phone)).meta_at && (await blocked(odd.phone)).meta_at);
  const again2: any = await run(t0 + 2 * BLOCKED_FAKE_AFTER_MS);
  assert.equal(again2.fakes, 0);
  assert.equal((await events(`blocked_id = ANY($1)`, [[bo.id, bb.id, ba.id]])).length, 2);

  // the list names them
  const log: any = await call('landing.events', await as(EMAILS.marketer), { limit: 200 });
  for (const name of ['Lead', 'FakeOrder', 'Competitor', 'Purchase']) assert.ok(log.rows.some((x: any) => x.name === name), name);
  const full: any = await call('landing.events', admin, { limit: 200 });
  assert.ok(full.rows.some((x: any) => x.name === 'FakeOrder' && x.customer === odd.name), 'a blocked order’s event shows who it was');
});

test('Delivered: the parcel reached its customer — an event of its own beside Purchase, once, with the customer hashed; never a Purchase at the delivery', async () => {
  const f = await human();
  await call('landing.submit', admin, f);
  const o = await orderOf(f.phone);
  await mine(o.id);
  await call('orders.setConf', conf, { ids: [Number(o.id)], status: 'confirmed' });
  assert.ok(!(await events(`order_id = $1`, [o.id])).some((e: any) => e.event_name === 'Delivered'), 'confirmed is not delivered');
  // the follow-up says delivered (the couriers' sync and the agents go through the same hook)
  const { onLandingFollow, landingSettings } = await import('../modules/landingquery');
  const s = await landingSettings(db);
  await onLandingFollow(db, s, { id: Number(o.id), landing_id: o.landing_id }, 'out_for_delivery', 'delivered', Date.now());
  await onLandingFollow(db, s, { id: Number(o.id), landing_id: o.landing_id }, 'out_for_delivery', 'delivered', Date.now());
  const ev = (await events(`order_id = $1`, [o.id])).filter((e: any) => e.event_name === 'Delivered');
  assert.deepEqual(ev.map((e: any) => [e.event_id, e.pixel_id, Number(e.value), e.platform]), [[`delivered-${o.ref}`, PIXEL, Number(o.total), 'meta']]);
  sent.length = 0;
  await run(Date.now() + MIN);
  const got = received().find((e: any) => e.event_name === 'Delivered');
  assert.ok(got, 'Meta received it');
  assert.equal(got.event_id, `delivered-${o.ref}`);
  assert.ok(got.user_data?.ph, 'the phone, hashed');
  assert.ok(!JSON.stringify(got).includes(f.phone), 'never the number in clear');
  // an exchange parcel, or a return: nothing
  await onLandingFollow(db, s, { id: Number(o.id), landing_id: o.landing_id, is_exchange: true }, 'shipped', 'delivered', Date.now());
  await onLandingFollow(db, s, { id: Number(o.id), landing_id: o.landing_id }, 'shipped', 'returned', Date.now());
  assert.equal((await events(`order_id = $1 AND event_name = 'Delivered'`, [o.id])).length, 1);
  // « à la livraison » is gone (1 Dec 2026): a shop saved with it reads « à la confirmation », and a delivery is never a
  // Purchase, only its « Delivered »
  const { getSetting, setSetting } = await import('../settings');
  await setSetting(db, 'landing', { ...(await getSetting(db, 'landing')), purchaseAt: 'delivered' as 'confirmed' });
  assert.equal((await landingSettings(db)).purchaseAt, 'confirmed');
  const g = await human();
  await call('landing.submit', admin, g);
  const o2 = await orderOf(g.phone);
  await onLandingFollow(db, await landingSettings(db), { id: Number(o2.id), landing_id: o2.landing_id }, 'shipped', 'delivered', Date.now());
  const names = (await events(`order_id = $1`, [o2.id])).map((e: any) => e.event_name);
  assert.ok(names.includes('Delivered') && !names.includes('Purchase'), names.join(', '));
  await setSetting(db, 'landing', { ...(await getSetting(db, 'landing')), purchaseAt: 'confirmed' });
});

test('TikTok too: the form (SubmitForm) and the delivered parcel (a custom « Delivered ») go to the page’s TikTok pixel, hashed; a fake order tells TikTok the browser it can recognise', async () => {
  await call('landing.pixelSave', admin, { platform: 'tiktok', name: 'TikTok test', pixelId: 'CTESTPIXEL0000000001', isDefault: true, token: 'tt-token' } as any);
  const f = await human();
  await call('landing.submit', admin, f);
  const o = await orderOf(f.phone);
  await mine(o.id);
  await call('orders.setConf', conf, { ids: [Number(o.id)], status: 'confirmed' });
  const { onLandingFollow, landingSettings } = await import('../modules/landingquery');
  await onLandingFollow(db, await landingSettings(db), { id: Number(o.id), landing_id: o.landing_id }, 'out_for_delivery', 'delivered', Date.now());
  const tt = (await events(`order_id = $1 AND platform = 'tiktok'`, [o.id])).map((e: any) => e.event_name).sort();
  assert.deepEqual(tt, ['Delivered', 'Lead', 'Purchase']);
  assert.deepEqual((await events(`order_id = $1 AND platform = 'meta'`, [o.id])).map((e: any) => e.event_name).sort(), ['Delivered', 'Lead', 'Purchase']);
  sent.length = 0;
  await run(Date.now() + MIN);
  const names = sent.filter((x) => x.action === 'tiktok').flatMap((x) => x.args.events.map((e: any) => e.event)).sort();
  assert.deepEqual(names, ['CompletePayment', 'Delivered', 'SubmitForm']);
  const lead = sent.filter((x) => x.action === 'tiktok').flatMap((x) => x.args.events).find((e: any) => e.event === 'SubmitForm');
  assert.equal(lead.event_id, `lead-${o.ref}`);
  const [ttLead] = await events(`order_id = $1 AND platform = 'tiktok' AND event_name = 'Lead'`, [o.id]);
  assert.equal(lead.event_time, Math.floor(new Date(ttLead.at).getTime() / 1000), 'dated when the form arrived, not when it left');
  assert.ok(lead.user?.phone && !JSON.stringify(lead).includes(f.phone), 'the phone hashed, never in clear');
  // marked fake: TikTok is told the browser too (its own cookie), never the number typed; a browser it cannot recognise is not sent
  const TTP = 'ttp-cookie-0123456789';
  const g = await human({ ttp: TTP });
  await call('landing.submit', admin, g);
  const o2 = await orderOf(g.phone);
  await mine(o2.id);
  const t0 = Date.now();
  await call('orders.setConf', at(conf, t0), { ids: [Number(o2.id)], status: 'fake', reason: 'faux numéro', note: 'le client a dit non merci' } as any);
  assert.deepEqual((await events(`order_id = $1 AND event_name = 'FakeOrder'`, [o2.id])).map((e: any) => e.platform).sort(), ['meta', 'tiktok']);
  const h = await human(); // no TikTok cookie
  await call('landing.submit', admin, h);
  const o3 = await orderOf(h.phone);
  await mine(o3.id);
  await call('orders.setConf', at(conf, t0), { ids: [Number(o3.id)], status: 'fake', reason: 'faux numéro', note: 'le client a dit non merci' } as any);
  sent.length = 0;
  await run(t0 + FAKE_EVENT_DELAY_MS + MIN);
  const fakes = sent.filter((x) => x.action === 'tiktok').flatMap((x) => x.args.events).filter((e: any) => e.event === 'FakeOrder');
  assert.equal(fakes.length, 1, 'only the browser TikTok can recognise');
  assert.equal(fakes[0].user.ttp, TTP);
  assert.equal(fakes[0].user.user_agent, UA);
  assert.ok(!fakes[0].user.phone && !JSON.stringify(fakes[0]).includes(g.phone), 'never the number typed');
  const skipped = (await events(`order_id = $1 AND platform = 'tiktok' AND event_name = 'FakeOrder'`, [o3.id]))[0];
  assert.equal(skipped.status, 'skipped');
  assert.match(skipped.error, /TikTok ne reconnaît pas/);
  // Meta still gets both (its own cookie is there)
  assert.equal(received().filter((e: any) => e.event_name === 'FakeOrder').length, 2);
  // put right in time: the TikTok event is dropped with Meta's
  const k = await human({ ttp: TTP });
  await call('landing.submit', admin, k);
  const o4 = await orderOf(k.phone);
  await mine(o4.id);
  await call('orders.setConf', conf, { ids: [Number(o4.id)], status: 'fake', reason: 'faux numéro', note: 'le client a dit non merci' } as any);
  await call('orders.setConf', conf, { ids: [Number(o4.id)], status: 'new' } as any);
  assert.ok((await events(`order_id = $1 AND event_name = 'FakeOrder'`, [o4.id])).every((e: any) => e.status === 'skipped'));
  // a blocked order nobody restored in a day: TikTok is told when the browser carries its cookie; Meta's rule is unchanged
  const tb = Date.now() + 40 * 3600_000;
  const withTt = await hasty(tb + MIN, { ttp: TTP });
  const metaOnly = await hasty(tb + MIN);
  for (const x of [withTt, metaOnly]) await call('landing.submit', at(admin, tb + MIN), x);
  const bl = async (phone: string) => (await db.query(`SELECT * FROM landing_blocked WHERE phone = $1`, [phone]))[0];
  const [b1, b2] = [await bl(withTt.phone), await bl(metaOnly.phone)];
  assert.ok(b1 && b2, 'both were blocked');
  sent.length = 0;
  await run(tb + MIN + BLOCKED_FAKE_AFTER_MS + MIN);
  assert.deepEqual((await events(`blocked_id = $1`, [b1.id])).map((e: any) => e.platform).sort(), ['meta', 'tiktok']);
  assert.deepEqual((await events(`blocked_id = $1`, [b2.id])).map((e: any) => e.platform), ['meta']);
  const bt = sent.filter((x) => x.action === 'tiktok').flatMap((x) => x.args.events).filter((e: any) => e.event_id === `fake-blocked-${b1.id}`);
  assert.equal(bt.length, 1);
  assert.equal(bt[0].user.ttp, TTP);
  assert.ok(!JSON.stringify(bt[0]).includes(withTt.phone));
  await db.query(`DELETE FROM tracking_pixels WHERE pixel_id = 'CTESTPIXEL0000000001'`);
});

// ---------------------------------------------------------------- the visit, sent by the server too (21 Nov 2026)
/** the page in front of a person: what its script tells the server (a fresh view id each time unless given) */
async function seenOf(over: Record<string, unknown> = {}, ms = Date.now()) {
  const vid = (over.vid as string) ?? `v${Math.random().toString(36).slice(2, 13)}`;
  const r: any = await call('landing.seen', at(admin, ms), { slug: SLUG, vid, ch: await makeChallenge(db, SLUG, ms - 2_000), url: `https://babyjoy.test/${SLUG}?fbclid=IwAR0click${vid}`, visitor: 'visitorcode000001', meta: { ip: '10.9.0.7', ua: UA }, ...over });
  return { vid, ...r };
}

test('visit: a page in front of a person Meta can recognise is sent by the server too — PageView and ViewContent with the pixel’s own ids, once; its data wiped once sent', async () => {
  // the page's pixel and the server use the same ids: pv-/vc-<view>
  const page: any = await call('landing.html', admin, { slug: SLUG, mode: 'live', post: '/o', geo: '/g/', seen: `/api/lp/${SLUG}/seen` });
  assert.ok(page.html.includes(`fbq('track','PageView',{},{eventID:'pv-'+C.vid})`));
  assert.ok(page.html.includes(`{eventID:'vc-'+C.vid}`));
  const t0 = Date.now();
  const v = await seenOf({}, t0);
  assert.deepEqual([v.counted, v.events], [true, 1]);
  // the same view said twice (the page shown again from the phone's memory): one event
  assert.equal((await seenOf({ vid: v.vid }, t0 + 1000)).events, 0);
  const [row] = await events(`event_id = $1`, [`pv-${v.vid}`]);
  assert.deepEqual([row.event_name, row.pixel_id, row.platform, row.status, Number(row.value)], ['PageView', PIXEL, 'meta', 'queued', 12900]);
  const kept = typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload;
  assert.equal(kept.fbc, `fb.1.${t0}.IwAR0click${v.vid}`, 'the ad click, as the pixel writes it');
  assert.deepEqual([kept.ip, kept.ua, kept.pid], ['10.9.0.7', UA, productId]);
  // it leaves 10 minutes after the visit: the pixel's own copy, if it fires, reaches Meta first and is the one kept
  assert.equal(new Date(row.send_after).getTime() - new Date(row.at).getTime(), VISIT_SEND_DELAY_MS);
  assert.equal(new Date(row.at).getTime(), t0, 'its time stays the visit’s');
  sent.length = 0;
  await run(t0 + MIN);
  assert.equal((await events(`event_id = $1`, [`pv-${v.vid}`]))[0].status, 'queued', 'not before 10 minutes');
  assert.ok(!received().some((e: any) => e.event_id === `pv-${v.vid}`));
  await run(t0 + VISIT_SEND_DELAY_MS + MIN);
  const got = received().filter((e: any) => [`pv-${v.vid}`, `vc-${v.vid}`].includes(e.event_id));
  assert.deepEqual(got.map((e: any) => e.event_name), ['PageView', 'ViewContent']);
  for (const e of got) {
    assert.equal(e.action_source, 'website');
    assert.equal(e.event_source_url, `https://babyjoy.test/${SLUG}?fbclid=IwAR0click${v.vid}`);
    assert.equal(e.event_time, Math.floor(t0 / 1000));
    assert.deepEqual(e.user_data, { client_user_agent: UA, client_ip_address: '10.9.0.7', fbc: kept.fbc });
  }
  assert.deepEqual(got[1].custom_data, { content_ids: [String(productId)], content_type: 'product_group', value: 12900, currency: 'DZD' });
  assert.equal(sent.filter((x) => x.args.events.some((e: any) => e.event_id === `pv-${v.vid}`))[0].args.pixelId, PIXEL);
  const [after] = await events(`event_id = $1`, [`pv-${v.vid}`]);
  assert.deepEqual([after.status, after.payload], ['sent', null], 'the browser’s data is not kept once sent');
});

test('visit: never for a browser Meta cannot recognise, a team browser, a robot, a page without token; its cookie alone is enough', async () => {
  const t0 = Date.now();
  // no Meta cookie and no ad click: the visit counts, nothing for Meta (an IP alone is a whole neighbourhood)
  const none = await seenOf({ url: `https://babyjoy.test/${SLUG}` }, t0);
  assert.deepEqual([none.counted, none.events], [true, 0]);
  // its Meta cookie alone (the pixel ran on an earlier visit)
  assert.equal((await seenOf({ url: '', meta: { ip: '10.9.0.8', ua: UA, fbp: FBP } }, t0)).events, 1);
  assert.equal((await seenOf({ url: '', fbp: FBP }, t0)).events, 1, 'or as the page read it');
  for (const over of [{ team: true }, { meta: { ip: '10.9.0.9', ua: 'Mozilla/5.0 (compatible; bingbot/2.0)' } }, { ch: 'nope' }])
    assert.deepEqual(await seenOf(over, t0).then((r) => [r.counted, r.events]), [false, 0]);
  // no token for the pixel nor the shop: nothing queued that could never leave
  const keys = await db.query(`SELECT key, value FROM settings WHERE key IN ('secret_landing_capi_token', 'secret_meta_token')`);
  await db.query(`DELETE FROM settings WHERE key IN ('secret_landing_capi_token', 'secret_meta_token')`);
  try {
    assert.deepEqual(await seenOf({}, t0).then((r) => [r.counted, r.events]), [true, 0]);
  } finally {
    for (const k of keys) await db.query(`INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [k.key, JSON.stringify(k.value)]);
  }
  assert.equal((await seenOf({}, t0)).events, 1, 'the token back: sent again');
});

test('visit: the sales go first, the visits after every other event; counted apart in Événements and not listed; old ones forgotten', async () => {
  const t0 = Date.now() + 2 * 3600_000;
  await run(t0); // nothing else waiting
  // a visit queued first, then a form: one event at a time, the form leaves first
  const v = await seenOf({}, t0 + 1000);
  const f = await human({}, testPhone(), t0 + 1000);
  // (as on the server: without it, the preview sends everything at once after a change)
  await call('landing.submit', at(await as(EMAILS.admin, server), t0 + 1000), f);
  const o = await orderOf(f.phone);
  // both due (the visit after its 10 minutes): one event at a time, the form first though the visit came first
  const r1 = await sendMetaEvents(at(await as(EMAILS.admin, server), t0 + VISIT_SEND_DELAY_MS + 2000), 1);
  assert.equal(r1.sent, 1);
  assert.equal((await events(`order_id = $1 AND event_name = 'Lead'`, [o.id]))[0].status, 'sent');
  assert.equal((await events(`event_id = $1`, [`pv-${v.vid}`]))[0].status, 'queued');
  await run(t0 + VISIT_SEND_DELAY_MS + MIN);
  assert.equal((await events(`event_id = $1`, [`pv-${v.vid}`]))[0].status, 'sent');
  // Événements: the visits sent are counted on the page's card, apart from « % sent » and the list of events
  const pid = Number((await db.query(`SELECT id FROM landing_pages WHERE slug = $1`, [SLUG]))[0].id);
  const card = ((await call('landing.eventStats', admin, { days: 1, platform: 'all' })) as any).cards.find((c: any) => c.id === pid);
  // the day as Événements counts it (Algiers): from its midnight
  const today = new Date(Date.parse(new Date(Date.now() + 3600_000).toISOString().slice(0, 10) + 'T00:00:00Z') - 3600_000);
  const pv = Number((await db.query(`SELECT count(*)::int AS n FROM meta_events WHERE landing_id = $1 AND event_name = 'PageView' AND status IN ('sent','simulated') AND at >= $2`, [pid, today]))[0].n);
  assert.ok(card.visitsSent >= 1);
  assert.equal(card.visitsSent, pv);
  const others = Number((await db.query(`SELECT count(*)::int AS n FROM meta_events WHERE landing_id = $1 AND event_name <> 'PageView' AND status IN ('sent','simulated') AND at >= $2`, [pid, today]))[0].n);
  assert.equal(card.sent, others, '« % sent » is about the orders’ events');
  const list: any = await call('landing.events', admin, { limit: 100, landingId: pid, days: 1, platform: 'all' });
  assert.ok(list.rows.every((e: any) => e.name !== 'PageView'));
  // one that could not leave keeps the browser's data 8 days, the row goes after 35 (Événements shows 30)
  const old = await seenOf({}, t0);
  await db.query(`UPDATE meta_events SET status = 'failed', at = now() - interval '9 days' WHERE event_id = $1`, [`pv-${old.vid}`]);
  const older = await seenOf({}, t0);
  await db.query(`UPDATE meta_events SET at = now() - interval '36 days' WHERE event_id = $1`, [`pv-${older.vid}`]);
  await call('landing.run', await as(EMAILS.admin, server), {});
  const [o9] = await events(`event_id = $1`, [`pv-${old.vid}`]);
  assert.deepEqual([o9.status, o9.payload], ['failed', null]);
  assert.equal((await events(`event_id = $1`, [`pv-${older.vid}`])).length, 0);
});

// ---------------------------------------------------------------- the day Meta counts a sale (21 and 22 Nov 2026)
test('Purchase: dated when the order came in, not when the agent confirmed it nor when it left — confirmed 10 hours later and sent a day after that, it counts on the day of the order; more than 6 days old, on the day of the confirmation; stuck more than 7 days, it is not sent (Meta refuses it)', async () => {
  const f = await human();
  await call('landing.submit', admin, f);
  const o = await orderOf(f.phone);
  await mine(o.id);
  const tc = Date.now() + 10 * 3600_000;
  await call('orders.setConf', at(conf, tc), { ids: [Number(o.id)], status: 'confirmed' });
  const [lead] = await events(`order_id = $1 AND event_name = 'Lead' AND platform = 'meta'`, [o.id]);
  const [queued] = await events(`order_id = $1 AND event_name = 'Purchase' AND platform = 'meta'`, [o.id]);
  assert.equal(new Date(queued.send_after).getTime(), tc, 'it leaves once confirmed, not before');
  // the job only runs a day later (the server or Meta down, a key missing): each event keeps its own day
  sent.length = 0;
  await run(tc + 26 * 3600_000);
  const purchase = received().find((e: any) => e.event_id === `purchase-${o.ref}`);
  assert.ok(purchase, 'it left');
  assert.equal(purchase.event_time, Math.floor(new Date(o.created_at).getTime() / 1000), 'the moment the order came in');
  assert.ok(purchase.event_time < Math.floor(tc / 1000) - 9 * 3600, 'not the moment the agent confirmed it');
  assert.equal(received().find((e: any) => e.event_id === `lead-${o.ref}`)?.event_time, Math.floor(new Date(lead.at).getTime() / 1000), 'the Lead: the moment the form arrived');
  // confirmed more than 6 days after it came in: Meta would soon refuse that day, so it counts on the day of the confirmation
  const h = await human();
  await call('landing.submit', admin, h);
  const o3 = await orderOf(h.phone);
  await mine(o3.id);
  const tl = Date.now() + 6 * 24 * 3600_000 + 3600_000;
  await call('orders.setConf', at(conf, tl), { ids: [Number(o3.id)], status: 'confirmed' });
  sent.length = 0;
  await run(tl + MIN);
  assert.equal(received().find((e: any) => e.event_id === `purchase-${o3.ref}`)?.event_time, Math.floor(tl / 1000), 'the moment the agent confirmed it');
  // confirmed, then stuck more than 7 days: Meta would refuse the whole batch, so it is not sent
  const g = await human();
  await call('landing.submit', admin, g);
  const o2 = await orderOf(g.phone);
  await mine(o2.id);
  const tb = tc + 27 * 3600_000;
  await call('orders.setConf', at(conf, tb), { ids: [Number(o2.id)], status: 'confirmed' });
  sent.length = 0;
  await run(tb + 7 * 24 * 3600_000);
  assert.ok(!received().some((e: any) => e.event_id === `purchase-${o2.ref}`));
  const [late] = await events(`order_id = $1 AND event_name = 'Purchase' AND platform = 'meta'`, [o2.id]);
  assert.equal(late.status, 'skipped');
  assert.match(late.error, /7 jours/);
});
test('Meta order mode reports converted abandonment once, including after form replacement and confirmation', async () => {
  const settings = { pixelId: '', testEventCode: 'TEST12345', purchaseAt: 'order', abandonAfterMin: 20, autoCreate: false, capiToken: '' };
  const t0 = Date.now();
  const capture = await human({ name: 'Baya Bensalem' }, testPhone(), t0);
  try {
    await call('landing.settings.save', admin, settings);
    await call('landing.capture', at(admin, t0), capture);
    assert.equal(await orderOf(capture.phone), undefined);
    await run(t0 + 30 * MIN);
    const abandoned = await orderOf(capture.phone);
    assert.match(abandoned.source, /abandonnée/);
    const [purchase] = await events(`order_id = $1 AND event_name = 'Purchase'`, [abandoned.id]);
    assert.equal(purchase.status, 'sent');
    const submitAt = t0 + 31 * MIN;
    await call('landing.submit', at(await as(EMAILS.admin, server), submitAt), await human({}, capture.phone, submitAt));
    const replacement = await orderOf(capture.phone);
    assert.notEqual(replacement.id, abandoned.id);
    await mine(replacement.id);
    await call('orders.setConf', conf, { ids: [Number(replacement.id)], status: 'confirmed' });
    await run(t0 + 32 * MIN);
    const rows = await events(`order_id = $1 AND event_name = 'Purchase'`, [replacement.id]);
    assert.deepEqual(rows.map((row) => [row.event_id, row.pixel_id, row.status]), [[purchase.event_id, PIXEL, 'sent']]);
    const requests = sent.filter(({ args }) => args.events.some((event: any) => event.event_id === purchase.event_id));
    assert.equal(requests.length, 1);
    assert.equal(requests[0].args.testEventCode, undefined);
    assert.ok((await events(`order_id = $1 AND event_name = 'Confirmed'`, [replacement.id])).length);

    const later = t0 + 40 * MIN;
    const second = await human({ name: 'Nesrine Bouziane' }, testPhone(), later);
    await call('landing.capture', at(admin, later), second);
    await run(later + 30 * MIN);
    const alreadyConfirmed = await orderOf(second.phone);
    await mine(alreadyConfirmed.id);
    await call('orders.setConf', at(conf, later + 31 * MIN), { ids: [Number(alreadyConfirmed.id)], status: 'confirmed' });
    await call('landing.submit', at(await as(EMAILS.admin, server), later + 32 * MIN),
      await human({ name: second.name }, second.phone, later + 32 * MIN));
    assert.equal((await orderOf(second.phone)).id, alreadyConfirmed.id);
    assert.equal((await events(`order_id = $1 AND event_name = 'Purchase'`, [alreadyConfirmed.id])).length, 1);
  } finally {
    await call('landing.settings.save', admin, { ...settings, testEventCode: '', purchaseAt: 'confirmed' });
  }
});

test('Meta receipt must account for each event and include a trace before rows are acknowledged', async () => {
  const settings = { pixelId: '', testEventCode: '', purchaseAt: 'order', abandonAfterMin: 20, autoCreate: false, capiToken: '' };
  const t0 = Date.now();
  const requests: any[] = [];
  const mock: Ctx['server'] = {
    ...server,
    meta: async (action, raw) => {
      const args = raw as { events: Record<string, unknown>[] };
      if (action !== 'capi') return {};
      requests.push(args);
      if (requests.length === 1) return { received: 1, trace: 'partial-trace' };
      if (requests.length === 2) return { received: args.events.length };
      return { received: args.events.length, trace: 'complete-trace' };
    },
  };
  const ctx = at(await as(EMAILS.admin, mock), t0);
  const form = await human({ name: 'Sabrina Belaid' }, testPhone(), t0);
  try {
    await call('landing.settings.save', admin, settings);
    const failPurchase = (base: Db): Db => ({
      query: (sql, params) => {
        if (sql.includes('INSERT INTO meta_events') && sql.includes("'Purchase'")) throw new Error('test enqueue failure');
        return base.query(sql, params);
      },
      tx: (fn) => base.tx((tx) => fn(failPurchase(tx))),
    });
    await assert.rejects(call('landing.submit', { ...ctx, db: failPurchase(ctx.db) }, { ...form }), /test enqueue failure/);
    assert.equal(await orderOf(form.phone), undefined, 'the order and its Purchase must commit together');
    await call('landing.submit', ctx, form);
    const order = await orderOf(form.phone);
    const otherForm = await human({ name: 'Soraya Bensaid' }, testPhone(), t0);
    await call('landing.submit', ctx, otherForm);
    const other = await orderOf(otherForm.phone);
    const orderIds = [order.id, other.id];
    // Only the two Purchase rows belong to this receipt experiment.
    await db.query(`UPDATE meta_events SET status = 'sent' WHERE status = 'queued' AND NOT (event_name = 'Purchase' AND order_id = ANY($1) IS TRUE)`, [orderIds]);
    const rows = () => events(`order_id = ANY($1) AND event_name = 'Purchase'`, [orderIds]);
    await sendMetaEvents(at(ctx, t0 + MIN));
    assert.deepEqual((await rows()).map((row) => row.status), ['queued', 'queued']);
    assert.ok((await rows()).every((row) => row.error.includes('partial-trace')));
    await sendMetaEvents(at(ctx, t0 + 12 * MIN));
    assert.deepEqual((await rows()).map((row) => row.status).sort(), ['queued', 'sent']);
    await sendMetaEvents(at(ctx, t0 + 23 * MIN));
    assert.ok((await rows()).every((row) => row.status === 'sent'));
    assert.deepEqual(requests.map(({ events }) => events.length), [2, 1, 1, 1]);
    assert.deepEqual([...new Set(requests.flatMap(({ events }) => events.map((event: any) => event.event_id)))].sort(),
      [`purchase-${order.ref}`, `purchase-${other.ref}`].sort());
  } finally {
    await call('landing.settings.save', admin, { ...settings, purchaseAt: 'confirmed' });
  }
});

test('Meta known to be down (S-14c): the event waits without losing a try, and an uncertain receipt stays uncertain', async () => {
  const t0 = Date.now();
  await call('landing.settings.save', admin, { pixelId: '', testEventCode: '', purchaseAt: 'confirmed', abandonAfterMin: 20, autoCreate: false, capiToken: 'EAAtest' });
  await db.query(`UPDATE meta_events SET status = 'sent' WHERE status = 'queued'`);
  const f = await human({}, testPhone(), t0);
  await call('landing.submit', admin, f);
  const o = await orderOf(f.phone);
  await mine(o.id);
  await call('orders.setConf', conf, { ids: [Number(o.id)], status: 'confirmed' });
  const row = async () => (await events(`order_id = $1 AND event_name = 'Purchase'`, [o.id]))[0];
  await db.query(`UPDATE meta_events SET status = 'sent' WHERE status = 'queued' AND NOT (event_name = 'Purchase' AND order_id = $1 IS TRUE)`, [o.id]);
  let fail: Error | null = new ServiceDown('Meta injoignable, nouvel essai à 14:32.');
  const ctx = await as(EMAILS.admin, { ...server, meta: async (a: string, args: any) => { if (fail) throw fail; return server!.meta(a, args, admin); } } as Ctx['server']);
  for (let i = 0; i < 8; i++) await sendMetaEvents(at(ctx, t0 + (1 + i * 6) * MIN));
  let e = await row();
  assert.deepEqual([e.status, Number(e.attempts)], ['queued', 0]);
  assert.match(e.error, /^Meta injoignable/);
  // a cut: Meta may have it. Then a stop: still uncertain (sent alone, 24 hours at most), no try lost
  fail = new Error('Reçu CAPI incertain : Meta injoignable');
  await sendMetaEvents(at(ctx, t0 + 60 * MIN));
  fail = new ServiceDown('Meta injoignable, nouvel essai à 14:32.');
  await sendMetaEvents(at(ctx, t0 + 71 * MIN));
  e = await row();
  assert.deepEqual([e.status, Number(e.attempts)], ['queued', 1]);
  assert.ok(e.error.startsWith(`Reçu CAPI incertain [${t0 + 60 * MIN}]`), e.error);
  fail = null;
  await sendMetaEvents(at(ctx, t0 + 80 * MIN));
  assert.equal((await row()).status, 'sent');
});
