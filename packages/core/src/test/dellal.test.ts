// Dellal, the AI sales agent: inbox, takeover, test chat, order taking, stock guard, handoff, secrets, webhook parsing.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { call, Ctx, Db, ServerHooks } from '../index';
import { UNSENT_BODY } from '@pilotix/shared';
import { catchUpMeta, chunks, historyMeta, missedMessages, ownMessages, OWN_SETTLE_MS, parseMetaAdIssues, parseMetaEchoes, parseMetaEdits, parseMetaReactions, parseMetaUnsends, parseMetaWebhook, runDellal, uniAccounts } from '../dellal-server';
import { MIGRATIONS } from '../db';
import { getRaw, setRaw } from '../modules/admin';
import { findPlace, playbookFor, polishDarija, searchProducts } from '../modules/dellal';
import { lahjaAvoid, lahjaLines, lahjaUsable, LahjaWord } from '../modules/lahja';
import { checkDarija, fixDarija, parseAvoid } from '../modules/darija';
import { getSetting, setSetting } from '../settings';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string, server?: Ctx['server']) => Promise<Ctx>;
/** what went to the open screens (live updates) */
let events: unknown[];
/** the test database itself (several SQL statements at once: a database step) */
let pg: { exec: (sql: string) => Promise<unknown> };
before(async () => {
  ({ db, as, events, pg } = await setup(150));
});

/** A fake server: the AI answers with a scripted list of responses, and sent messages are recorded. */
function fakeServer(script: any[], sent: any[]): ServerHooks {
  return {
    courier: async () => ({}),
    meta: async () => ({}),
    hashPassword: async (p) => p,
    dellal: async (action, args) => {
      if (action === 'send') return sent.push(args), { ok: true };
      if (action === 'ping') return { ok: true };
      const next = script.shift();
      if (!next) return { content: [{ type: 'text', text: 'OK' }], stop_reason: 'end_turn' };
      return typeof next === 'function' ? next(args) : next;
    },
  };
}

test('settings: admin only, secrets never returned, verify token created', async () => {
  const conf = await as(EMAILS.conf);
  await assert.rejects(call('dellal.settings.get', conf, {}), /Accès refusé/);
  const admin = await as(EMAILS.admin);
  const g: any = await call('dellal.settings.get', admin, {});
  assert.match(g.settings.verifyToken, /^dellal-/);
  assert.equal(g.has.ai, false);
  const s: any = await call('dellal.settings.save', admin, { ...g.settings, enabled: true, secrets: { ai: 'sk-ant-test-1234567890', tiktokToken: 'tt-key-1' } });
  assert.equal(s.has.ai, true);
  assert.equal(s.has.tiktokToken, true);
  assert.ok(!JSON.stringify(s).includes('sk-ant-test'));
  assert.equal(s.settings.verifyToken, g.settings.verifyToken);
  const cleared: any = await call('dellal.settings.save', admin, { ...s.settings, secrets: { tiktokToken: null } });
  assert.equal(cleared.has.tiktokToken, false);
  assert.equal(cleared.has.ai, true);
  // nothing of Meta is typed here any more: WhatsApp, Instagram and the Meta app's secret come from Pilot AI › Comptes
  for (const k of ['waToken', 'igToken', 'appSecret'])
    await assert.rejects(call('dellal.settings.save', admin, { ...s.settings, secrets: { [k]: 'EAAB-typed-by-hand' } }), new RegExp(`secrets\\.${k}`));
  // a WhatsApp number's id sent by an old page changes nothing: what Comptes wrote stays
  await setRaw(db, 'dellal', { ...(await getRaw<any>(db, 'dellal', {})), whatsappPhoneId: '1098', whatsappPhone: '+213 550 00 11 22' });
  const kept: any = await call('dellal.settings.save', admin, { ...s.settings, whatsappPhoneId: '555', whatsappPhone: 'x', secrets: {} });
  assert.deepEqual([kept.settings.whatsappPhoneId, kept.settings.whatsappPhone], ['1098', '+213 550 00 11 22']);
  await setRaw(db, 'dellal', { ...(await getRaw<any>(db, 'dellal', {})), whatsappPhoneId: '', whatsappPhone: '' });
  // the Page token is no longer pasted by hand: it comes from a linked account (Pilot AI › Comptes)
  await assert.rejects(call('dellal.settings.save', admin, { ...s.settings, secrets: { pageToken: 'EAAB-page' } }), /secrets\.pageToken/);
  assert.equal(cleared.page, null, 'no Page linked: none shown');
});

test('test chat (no AI), whole order: answers price, delivery fee, recap, then simulates the order', async () => {
  const conf = await as(EMAILS.conf);
  const admin = await as(EMAILS.admin);
  const g: any = await call('dellal.settings.get', admin, {});
  assert.equal(g.settings.version, '001', 'Version 001 is the default');
  await call('dellal.settings.save', admin, { ...g.settings, version: 'full', secrets: {} });
  const before = Number((await db.query('SELECT count(*)::int AS n FROM orders'))[0].n);
  let r: any;
  for (const m of ['salam', 'ch7al la poussette ?', 'gris', 'livraison l Sétif ch7al', 'Karim Boudiaf 0661234518 El Eulma', 'oui']) r = await call('dellal.test', conf, { body: m });
  const bodies = r.messages.map((m: any) => `${m.role}: ${m.body}`).join('\n');
  assert.match(bodies, /Poussette.*\d+ DA/);
  assert.match(bodies, /Sétif : \d+ DA à domicile/);
  assert.match(bodies, /Récap/);
  assert.match(bodies, /create_order → TEST/);
  assert.equal(r.demo, true);
  assert.equal(Number((await db.query('SELECT count(*)::int AS n FROM orders'))[0].n), before, 'a test never creates a real order');
  // the test conversation stays out of the inbox
  const inbox: any = await call('dellal.inbox', conf, {});
  assert.ok(inbox.rows.every((c: any) => c.channel !== 'test'));
  const reset: any = await call('dellal.test', conf, { reset: true });
  assert.equal(reset.messages.length, 0);
  await call('dellal.settings.save', admin, { ...g.settings, version: '001', secrets: {} });
});

test('Version 001 (no AI): the number first — the order goes in at once, no recap; a new number changes that order', async () => {
  const conf = await as(EMAILS.conf);
  const before = Number((await db.query('SELECT count(*)::int AS n FROM orders'))[0].n);
  let r: any = await call('dellal.test', conf, { reset: true });
  for (const m of ['salam', 'ch7al la poussette ?', 'gris', 'Karim Boudiaf 0661234518 Sétif']) r = await call('dellal.test', conf, { body: m });
  let bodies = r.messages.map((m: any) => `${m.role}: ${m.body}`).join('\n');
  assert.doesNotMatch(bodies, /Récap|Je confirme/);
  assert.match(bodies, /create_order → TEST/);
  assert.match(bodies, /0661\s23\s45\s18/, 'the number is read back digit by digit');
  assert.match(bodies, /conseiller va t’appeler/);
  r = await call('dellal.test', conf, { body: 'smahli, numéro ta3i 0770112233' });
  bodies = r.messages.map((m: any) => `${m.role}: ${m.body}`).join('\n');
  assert.match(bodies, /update_order → TEST · numéro changé/);
  assert.match(bodies, /0770\s11\s22\s33/);
  assert.equal((bodies.match(/create_order → /g) ?? []).length, 1, 'a change never makes a second order');
  assert.equal(Number((await db.query('SELECT count(*)::int AS n FROM orders'))[0].n), before, 'a test never creates a real order');
  await call('dellal.test', conf, { reset: true });
});

test('Version 001: its sales method asks for the number, not for a recap', () => {
  const p = playbookFor({ version: '001', ordersTo: 'new' });
  assert.match(p, /VERSION 001 — le numéro d’abord/);
  assert.match(p, /update_order/);
  assert.doesNotMatch(p, /Avant create_order, fais le récapitulatif/);
  assert.doesNotMatch(p, /13\. Augmenter le panier/);
  assert.doesNotMatch(p, /je te le réserve \?|domicile wela bureau|nréservilek/);
  assert.match(p, /7\. Après la commande/, 'the rest of the method stays');
  const full = playbookFor({ version: 'full', ordersTo: 'new' });
  assert.match(full, /Avant create_order, fais le récapitulatif/);
  assert.doesNotMatch(full, /VERSION 001/);
});

test('Version 001 (AI): the order lands in Nouvelles with the note; a change in the chat changes the same order; once confirmed, Dellal hands over', async () => {
  const sent: any[] = [];
  const admin = await as(EMAILS.admin);
  const g: any = await call('dellal.settings.get', admin, {});
  await call('dellal.settings.save', admin, { ...g.settings, enabled: true, nightReplies: true, version: '001', ordersTo: 'confirmed', secrets: {} });
  const vs = await db.query(`SELECT v.id, v.product_id FROM product_variants v JOIN products p ON p.id = v.product_id WHERE p.active AND NOT p.is_service AND v.active ORDER BY v.id LIMIT 2`);
  for (const v of vs) await db.query(`INSERT INTO stock (variant_id, warehouse_id, qty) VALUES ($1, (SELECT id FROM warehouses ORDER BY is_default DESC, id LIMIT 1), 50) ON CONFLICT (variant_id, warehouse_id) DO UPDATE SET qty = stock.qty + 50`, [v.id]);
  const [a, b] = vs;
  const lastResult = (req: any) => JSON.parse(req.messages[req.messages.length - 1].content[0].content);
  let seen: any = null;
  let refused: any = null;
  let updated: any = null;
  let late: any = null;
  const first = { customer_name: 'Yasmine', phone: '0550 12 34 56', wilaya: 'Blida', items: [{ product_id: Number(a.product_id), variant_id: Number(a.id), qty: 1 }], note: 'Veut la livraison samedi matin' };
  const server = fakeServer(
    [
      (req: any) => ((seen = req), { content: [{ type: 'tool_use', id: 'u1', name: 'create_order', input: first }], stop_reason: 'tool_use' }),
      { content: [{ type: 'text', text: 'Sajjelt ✅ 0550 12 34 56, un conseiller va t’appeler.' }], stop_reason: 'end_turn' },
      { content: [{ type: 'tool_use', id: 'u2', name: 'create_order', input: first }], stop_reason: 'tool_use' },
      (req: any) => (
        (refused = lastResult(req)),
        { content: [{ type: 'tool_use', id: 'u3', name: 'update_order', input: { phone: '0661 98 76 54', wilaya: '19', items: [{ product_id: Number(b.product_id), variant_id: Number(b.id), qty: 2 }], note: 'Veut la livraison samedi matin, 2 pièces' } }], stop_reason: 'tool_use' }
      ),
      (req: any) => ((updated = lastResult(req)), { content: [{ type: 'text', text: 'C bon ✅' }], stop_reason: 'end_turn' }),
      { content: [{ type: 'tool_use', id: 'u4', name: 'update_order', input: { phone: '0770 00 11 22' } }], stop_reason: 'tool_use' },
      (req: any) => ((late = lastResult(req)), { content: [{ type: 'tool_use', id: 'u5', name: 'handoff', input: { reason: 'Nouveau numéro après la confirmation' } }], stop_reason: 'tool_use' }),
      { content: [{ type: 'text', text: 'Je transmets à l’équipe.' }], stop_reason: 'end_turn' },
    ],
    sent,
  );
  const sys = await as(EMAILS.admin, server);
  const r: any = await call('dellal.receive', sys, { channel: 'messenger', externalId: 'psid-v001', accountId: 'page-1', text: 'Salam, je veux ça. Yasmine 0550123456 Blida', messageId: 'v001_1' });
  await call('dellal.answer', sys, { id: r.conversationId });
  // Version 001's method and tools
  assert.match(seen.system, /VERSION 001/);
  assert.doesNotMatch(seen.system, /Avant create_order, fais le récapitulatif/);
  assert.ok(seen.tools.some((t: any) => t.name === 'update_order'));
  assert.deepEqual(seen.tools.find((t: any) => t.name === 'create_order').input_schema.required, ['customer_name', 'phone', 'wilaya', 'items']);
  let o = (await db.query('SELECT * FROM orders WHERE conversation_id = $1', [r.conversationId]))[0];
  assert.equal(o.conf_status, 'new', 'Version 001 always lets the team call, even when orders are set to go straight to the depot');
  assert.equal(o.phone, '0550123456');
  assert.equal(Number(o.wilaya_id), 9);
  assert.equal(o.customer_note, 'Veut la livraison samedi matin');
  assert.match(o.internal_note, /Version 001/);
  const oldFee = Number(o.delivery_fee);

  // the customer changes his number, his wilaya and his product
  await call('dellal.receive', sys, { channel: 'messenger', externalId: 'psid-v001', text: 'smahli, numéro 0661987654, ana f Sétif, w nheb 2', messageId: 'v001_2' });
  await call('dellal.answer', sys, { id: r.conversationId });
  assert.match(refused.error, /update_order/, 'a second create_order is refused');
  assert.equal(updated.ok, true);
  const orders = await db.query('SELECT * FROM orders WHERE conversation_id = $1', [r.conversationId]);
  assert.equal(orders.length, 1, 'a change never makes a second order');
  o = orders[0];
  assert.equal(o.phone, '0661987654');
  assert.equal(Number(o.wilaya_id), 19);
  assert.equal(o.customer_note, 'Veut la livraison samedi matin, 2 pièces');
  const items = await db.query('SELECT product_id, variant_id, qty, is_upsell FROM order_items WHERE order_id = $1', [o.id]);
  assert.deepEqual(items.map((i: any) => [Number(i.product_id), Number(i.variant_id), Number(i.qty), !!i.is_upsell]), [[Number(b.product_id), Number(b.id), 2, false]]);
  assert.equal(!!o.has_upsell, false, 'what the customer chose himself is not an upsell');
  const quote: any = await call('orders.quote', admin, { wilayaId: 19, isStopdesk: false, items: [{ productId: Number(b.product_id), qty: 2 }] });
  assert.equal(Number(o.delivery_fee), quote.fee ?? oldFee, 'the delivery price follows the new wilaya and products');
  const ev = await db.query(`SELECT note FROM order_events WHERE order_id = $1 AND kind = 'note'`, [o.id]);
  assert.ok(ev.some((e: any) => /numéro 0550123456 → 0661987654/.test(e.note) && /wilaya/.test(e.note) && /produits/.test(e.note)), 'the history says what the customer changed');
  const c: any = await call('dellal.conversation', admin, { id: r.conversationId });
  assert.equal(c.conversation.phone, '0661987654');

  // the team confirmed it: Dellal does not change it any more, it hands over
  await db.query(`UPDATE orders SET conf_status = 'confirmed' WHERE id = $1`, [o.id]);
  await call('dellal.receive', sys, { channel: 'messenger', externalId: 'psid-v001', text: 'bdelt numéro : 0770001122', messageId: 'v001_3' });
  await call('dellal.answer', sys, { id: r.conversationId });
  assert.match(late.error, /déjà confirmée/);
  assert.equal((await db.query('SELECT phone FROM orders WHERE id = $1', [o.id]))[0].phone, '0661987654');
  assert.equal(((await call('dellal.conversation', admin, { id: r.conversationId })) as any).conversation.mode, 'handoff');
  await call('dellal.setMode', admin, { id: r.conversationId, mode: 'ai' });
  await call('dellal.settings.save', admin, { ...g.settings, enabled: true, version: '001', ordersTo: g.settings.ordersTo, secrets: {} });
});

test('a question Dellal cannot answer (no AI): the number asked twice, then the service number; his number goes to the team', async () => {
  const conf = await as(EMAILS.conf);
  const admin = await as(EMAILS.admin);
  const g: any = await call('dellal.settings.get', admin, {});
  await call('dellal.settings.save', admin, { ...g.settings, servicePhone: '023 45 67 89', secrets: {} });
  let r: any = await call('dellal.test', conf, { reset: true });
  for (const m of ['salam', 'wach 3andkom magasin nrouh lih ?', 'w 3lach ?', 'la']) r = await call('dellal.test', conf, { body: m });
  let bodies = r.messages.map((m: any) => `${m.role}: ${m.body}`).join('\n');
  assert.match(bodies, /tool: callback → numéro demandé \(1\/2\)/);
  assert.match(bodies, /agent: Je n’ai pas cette information.*Envoie-moi ton numéro/);
  assert.match(bodies, /tool: callback → numéro demandé \(2\/2\)/);
  assert.match(bodies, /tool: callback → numéro du service client donné : 023 45 67 89/);
  assert.match(bodies, /agent: .*service client au 023\s45\s67\s89/, 'the number on one line');
  // he sends his number after all: a conseiller calls him back
  r = await call('dellal.test', conf, { body: 'ok voilà 0661 23 45 18' });
  bodies = r.messages.map((m: any) => `${m.role}: ${m.body}`).join('\n');
  assert.match(bodies, /tool: callback → à rappeler au 0661234518/);
  assert.match(bodies, /agent: .*va t’appeler très vite au 0661\s23\s45\s18/);
  // the colours, the price and a greeting are still answered by the demo itself
  r = await call('dellal.test', conf, { reset: true });
  for (const m of ['salam', 'ch7al la poussette ?', 'kayen gris ?']) r = await call('dellal.test', conf, { body: m });
  assert.doesNotMatch(r.messages.map((m: any) => m.body).join('\n'), /callback/);
  await call('dellal.test', conf, { reset: true });
  await call('dellal.settings.save', admin, { ...g.settings, servicePhone: '', secrets: {} });
});

test('a question Dellal cannot answer (AI, both versions): never a guess; the number goes to the team, the question goes with an order, else the service number', async () => {
  const admin = await as(EMAILS.admin);
  const g: any = await call('dellal.settings.get', admin, {});
  assert.equal(g.settings.servicePhone, '', 'no number of its own by default: the shop’s SAV number is used');
  assert.equal(g.savPhone, '0550 11 22 33');
  await call('dellal.settings.save', admin, { ...g.settings, enabled: true, nightReplies: true, version: '001', servicePhone: '', secrets: {} });
  const lastResult = (req: any) => JSON.parse(req.messages[req.messages.length - 1].content[0].content);
  const res: any[] = [];
  let n = 0;
  let seen: any = null;
  const use = (name: string, input: any) => ({ content: [{ type: 'tool_use', id: `cb${++n}`, name, input }], stop_reason: 'tool_use' });
  const reply = (text: string) => (req: any) => (res.push(lastResult(req)), { content: [{ type: 'text', text }], stop_reason: 'end_turn' });
  const conv = async (id: number) => ((await call('dellal.conversation', admin, { id })) as any).conversation;

  // Messenger, Version 001: asked twice, then the service number (the shop's SAV), then his number goes to the team
  const q = 'wach tetplia la poussette f la voiture ?';
  const sys = await as(
    EMAILS.admin,
    fakeServer(
      [
        (req: any) => ((seen = req), use('callback', { question: q })),
        reply('Je n’ai pas cette information : envoie-moi ton numéro, un conseiller t’appelle.'),
        use('callback', { question: q }),
        reply('Envoie-moi ton numéro, un conseiller t’appelle.'),
        use('callback', { question: q, refused: true }),
        reply('Appelle le service client au 0550 11 22 33.'),
        use('callback', { question: q, phone: '0661 23 45 18' }),
        reply('Merci, un conseiller t’appelle au 0661 23 45 18.'),
      ],
      [],
    ),
  );
  const r: any = await call('dellal.receive', sys, { channel: 'messenger', externalId: 'psid-callback', accountId: 'page-1', text: q, messageId: 'cb_1' });
  await call('dellal.answer', sys, { id: r.conversationId });
  assert.ok(seen.tools.some((t: any) => t.name === 'callback'));
  assert.match(seen.system, /Appelle callback avec sa question/);
  assert.doesNotMatch(seen.system, /tu ne sais pas répondre ou le client est fâché|question que tu ne sais pas : passe la main/);
  assert.doesNotMatch(seen.tools.find((t: any) => t.name === 'handoff').description, /pas sûr/);
  assert.deepEqual([res[0].asked, res[0].ask], [true, 1]);
  assert.equal((await conv(r.conversationId)).mode, 'ai', 'asking for the number keeps the chat with Dellal');
  for (const [i, text] of ['3lach ?', 'la'].entries()) {
    await call('dellal.receive', sys, { channel: 'messenger', externalId: 'psid-callback', text, messageId: `cb_${i + 2}` });
    await call('dellal.answer', sys, { id: r.conversationId });
  }
  assert.deepEqual([res[1].asked, res[1].ask], [true, 2]);
  assert.equal(res[2].service_phone, '0550 11 22 33', 'Dellal’s own number empty: the shop’s SAV number');
  assert.equal(res[2].asked, undefined);
  await call('dellal.receive', sys, { channel: 'messenger', externalId: 'psid-callback', text: 'ok 0661 23 45 18', messageId: 'cb_4' });
  await call('dellal.answer', sys, { id: r.conversationId });
  assert.deepEqual([res[3].callback, res[3].phone], [true, '0661234518']);
  let c = await conv(r.conversationId);
  assert.equal(c.mode, 'handoff', 'the team calls him back: the conversation waits in « À reprendre »');
  assert.match(c.handoffReason, /^À rappeler au 0661\s23\s45\s18 — sa question : « wach tetplia la poussette f la voiture \? »$/);
  assert.equal(c.phone, '0661234518');
  const lines = ((await call('dellal.conversation', admin, { id: r.conversationId })) as any).messages.filter((m: any) => m.role === 'tool').map((m: any) => m.body);
  assert.deepEqual(lines, ['callback → numéro demandé (1/2)', 'callback → numéro demandé (2/2)', 'callback → numéro du service client donné : 0550 11 22 33', 'callback → à rappeler au 0661234518']);

  // WhatsApp, the whole order: the number writing is known, nothing to ask; Dellal’s own service number beats the SAV
  await call('dellal.settings.save', admin, { ...g.settings, enabled: true, nightReplies: true, version: 'full', servicePhone: '023 45 67 89', secrets: {} });
  const sys2 = await as(EMAILS.admin, fakeServer([(req: any) => ((seen = req), use('callback', { question: 'kayen magasin f Oran ?' })), reply('Un conseiller t’appelle sur ce numéro.')], []));
  const w: any = await call('dellal.receive', sys2, { channel: 'whatsapp', externalId: '213661909097', accountId: '1098', text: 'kayen magasin f Oran ?', messageId: 'wamid.cb1' });
  await call('dellal.answer', sys2, { id: w.conversationId });
  assert.ok(seen.tools.some((t: any) => t.name === 'callback'), 'the whole order has it too');
  assert.match(seen.system, /Question dont tu n’as pas la réponse : ne devine jamais/);
  assert.deepEqual([res[4].callback, res[4].phone], [true, '0661909097']);
  assert.equal((await conv(w.conversationId)).mode, 'handoff');
  const sys3 = await as(EMAILS.admin, fakeServer([use('callback', { question: 'wach ta3tiwni facture ?', refused: true }), reply('Appelle le 023 45 67 89.')], []));
  const r3: any = await call('dellal.receive', sys3, { channel: 'instagram', externalId: 'ig-callback', accountId: 'ig-1', text: 'wach ta3tiwni facture ?', messageId: 'cb_ig1' });
  await call('dellal.answer', sys3, { id: r3.conversationId });
  assert.equal(res[5].service_phone, '023 45 67 89', 'he refuses: the service number at once');
  assert.equal((await conv(r3.conversationId)).mode, 'ai');

  // Version 001 with its order to call about: the question goes with the order, Dellal keeps answering
  await call('dellal.settings.save', admin, { ...g.settings, enabled: true, nightReplies: true, version: '001', servicePhone: '', secrets: {} });
  const v = (await db.query(`SELECT v.id, v.product_id FROM product_variants v JOIN products p ON p.id = v.product_id WHERE p.active AND NOT p.is_service AND v.active ORDER BY v.id LIMIT 1`))[0];
  await db.query(`INSERT INTO stock (variant_id, warehouse_id, qty) VALUES ($1, (SELECT id FROM warehouses ORDER BY is_default DESC, id LIMIT 1), 50) ON CONFLICT (variant_id, warehouse_id) DO UPDATE SET qty = stock.qty + 50`, [v.id]);
  const sys4 = await as(
    EMAILS.admin,
    fakeServer(
      [
        use('create_order', { customer_name: 'Nadia', phone: '0770 55 66 77', wilaya: 'Oran', items: [{ product_id: Number(v.product_id), variant_id: Number(v.id), qty: 1 }], note: 'Veut la livrer vite' }),
        reply('C’est noté, un conseiller t’appelle.'),
        use('callback', { question: 'wach fiha garantie 2 ans ?' }),
        reply('Le conseiller te répondra en t’appelant.'),
      ],
      [],
    ),
  );
  const r4: any = await call('dellal.receive', sys4, { channel: 'messenger', externalId: 'psid-callback-2', accountId: 'page-1', text: 'Nadia 0770556677 Oran, je la veux', messageId: 'cb_o1' });
  await call('dellal.answer', sys4, { id: r4.conversationId });
  await call('dellal.receive', sys4, { channel: 'messenger', externalId: 'psid-callback-2', text: 'wach fiha garantie 2 ans ?', messageId: 'cb_o2' });
  await call('dellal.answer', sys4, { id: r4.conversationId });
  const o = (await db.query('SELECT * FROM orders WHERE conversation_id = $1', [r4.conversationId]))[0];
  assert.deepEqual([res[7].with_order, res[7].ref], [true, o.ref]);
  assert.equal(o.customer_note, 'Veut la livrer vite · Question : wach fiha garantie 2 ans ?');
  const ev = await db.query(`SELECT note FROM order_events WHERE order_id = $1 AND kind = 'note'`, [o.id]);
  assert.ok(ev.some((e: any) => /question du client sans réponse dans le chat.*« wach fiha garantie 2 ans \? »/.test(e.note)));
  assert.equal((await conv(r4.conversationId)).mode, 'ai', 'the team calls about the order anyway: Dellal keeps answering');

  // no service number anywhere: a person of the team answers in the chat
  const shop = await getSetting(db, 'shop');
  await setSetting(db, 'shop', { ...shop, savPhone: '' });
  const sys5 = await as(EMAILS.admin, fakeServer([use('callback', { question: 'wach tbi3ou b la carte ?', refused: true }), reply('Quelqu’un de l’équipe te répond ici.')], []));
  const r5: any = await call('dellal.receive', sys5, { channel: 'messenger', externalId: 'psid-callback-3', accountId: 'page-1', text: 'wach tbi3ou b la carte ?', messageId: 'cb_n1' });
  await call('dellal.answer', sys5, { id: r5.conversationId });
  assert.equal(res[8].handoff, true);
  c = await conv(r5.conversationId);
  assert.equal(c.mode, 'handoff');
  assert.match(c.handoffReason, /^Question sans réponse, sans numéro du client : « wach tbi3ou b la carte \? »$/);
  await setSetting(db, 'shop', shop);
  await call('dellal.settings.save', admin, { ...g.settings, enabled: true, version: '001', servicePhone: '', secrets: {} });
});

test('the number is enough: a customer who gave it, then went quiet 20 min, gets his order with the product he asked about (both versions)', async () => {
  const admin = await as(EMAILS.admin);
  const g: any = await call('dellal.settings.get', admin, {});
  assert.equal(g.settings.autoOrderMinutes, 20, 'on by default, after 20 minutes');
  await call('dellal.settings.save', admin, { ...g.settings, enabled: true, nightReplies: true, version: '001', secrets: {} });
  const pv = await db.query(`SELECT p.id AS pid, v.id AS vid, v.title FROM products p JOIN product_variants v ON v.product_id = p.id WHERE p.name = 'Poussette canne pliable' AND v.active ORDER BY v.id`);
  for (const v of pv) await db.query(`INSERT INTO stock (variant_id, warehouse_id, qty) VALUES ($1, (SELECT id FROM warehouses ORDER BY is_default DESC, id LIMIT 1), 50) ON CONFLICT (variant_id, warehouse_id) DO UPDATE SET qty = stock.qty + 50`, [v.vid]);
  const pid = Number(pv[0].pid);
  const gris = pv.find((v: any) => v.title === 'Gris');
  assert.ok(pv.length > 1 && gris, 'the stroller has several colours, grey among them');
  const quiet = (id: number, min = 25) => db.query(`UPDATE conversations SET last_message_at = now() - make_interval(mins => $2), last_customer_at = now() - make_interval(mins => $2 + 1) WHERE id = $1`, [id, min]);
  const orderOf = async (id: number) => (await db.query('SELECT * FROM orders WHERE conversation_id = $1', [id]));
  const lastResult = (req: any) => JSON.parse(req.messages[req.messages.length - 1].content[0].content);
  const res: any[] = [];
  const text = (t: string) => ({ content: [{ type: 'text', text: t }], stop_reason: 'end_turn' });
  const use = (name: string, input: any) => ({ content: [{ type: 'tool_use', id: `ao_${name}_${res.length}`, name, input }], stop_reason: 'tool_use' });
  const reply = (t: string) => (req: any) => (res.push(lastResult(req)), text(t));

  // Messenger, Version 001: his number, the stroller, then nothing — no wilaya, no colour
  const sys = await as(
    EMAILS.admin,
    fakeServer(
      [
        text('La poussette est à 12 900 DA. Tu es de quelle wilaya ?'),
        text('Merci ! Tu es de quelle wilaya ?'),
        use('update_order', { wilaya: 'Sétif', items: [{ product_id: pid, variant_id: Number(gris.vid), qty: 1 }] }),
        reply('C’est noté, la grise pour Sétif.'),
      ],
      [],
    ),
  );
  const m: any = await call('dellal.receive', sys, { channel: 'messenger', externalId: 'psid-auto-1', accountId: 'page-1', name: 'Amine T.', text: 'ch7al la poussette ?', messageId: 'ao_1' });
  await call('dellal.answer', sys, { id: m.conversationId });
  await call('dellal.receive', sys, { channel: 'messenger', externalId: 'psid-auto-1', text: '0661 77 88 99', messageId: 'ao_2' });
  await call('dellal.answer', sys, { id: m.conversationId });
  await quiet(m.conversationId, 10);
  await call('dellal.autoOrders', admin, {});
  assert.equal((await orderOf(m.conversationId)).length, 0, 'quiet for 10 minutes only: nothing yet');
  await quiet(m.conversationId);
  const run: any = await call('dellal.autoOrders', admin, {});
  assert.ok(run.ordered >= 1);
  let os = await orderOf(m.conversationId);
  assert.equal(os.length, 1);
  let o = os[0];
  assert.equal(o.phone, '0661778899');
  assert.equal(o.customer_name, 'Amine T.');
  assert.ok(['new', 'to_check'].includes(o.conf_status), 'in Confirmation, for the team to call');
  assert.equal(Number(o.wilaya_id), (await getSetting(db, 'shop')).fromWilayaId, 'no wilaya: the shop’s own, for now');
  assert.match(o.customer_note, /^Veut : Poussette canne pliable .+ · Wilaya à demander · Variante à confirmer$/);
  assert.match(o.internal_note, /^⚠️ Wilaya inconnue : .+ mise en attendant, à corriger avant de confirmer\. Commande auto \(Dellal\) : le client a donné son numéro puis ne répond plus depuis 20 min/);
  const items = await db.query('SELECT product_id, variant_title FROM order_items WHERE order_id = $1', [o.id]);
  assert.deepEqual(items.map((i: any) => Number(i.product_id)), [pid]);
  const c: any = await call('dellal.conversation', admin, { id: m.conversationId });
  assert.equal(c.conversation.orderId, Number(o.id));
  assert.ok(c.messages.some((x: any) => x.role === 'tool' && x.body === `commande auto → ${o.ref} · 0661778899 · Poussette canne pliable ${items[0].variant_title} · wilaya à demander`));
  assert.equal(((await call('dellal.autoOrders', admin, {})) as any).ordered, 0, 'never twice');
  // the shop's wilaya is only there for now: nobody confirms the order before asking him
  assert.equal(Number(o.wilaya_guess), Number(o.wilaya_id));
  await assert.rejects(call('orders.setConf', admin, { ids: [Number(o.id)], status: 'confirmed' }), /le client n’a jamais donné sa wilaya/);
  const lines = (await db.query('SELECT product_id, variant_id, qty FROM order_items WHERE order_id = $1', [o.id])).map((l: any) => ({ productId: Number(l.product_id), variantId: Number(l.variant_id), qty: Number(l.qty) }));
  const here = { id: Number(o.id), items: lines, wilayaId: Number(o.wilaya_id), isStopdesk: false };
  assert.equal(((await call('orders.confirmCheck', admin, { ...here, commune: null })) as any).deliver.why, 'guess', 'the order card says why');
  assert.notEqual(((await call('orders.confirmCheck', admin, { ...here, commune: 'Kouba' })) as any).deliver.why, 'guess', 'a commune chosen with him: free');
  assert.notEqual(((await call('orders.confirmCheck', admin, { ...here, wilayaId: 19, commune: null })) as any).deliver.why, 'guess', 'another wilaya: free');
  // he comes back with his wilaya and his colour: the same order, and nothing is « à demander » any more
  await call('dellal.receive', sys, { channel: 'messenger', externalId: 'psid-auto-1', text: 'ana f Sétif, nheb la grise', messageId: 'ao_3' });
  await call('dellal.answer', sys, { id: m.conversationId });
  assert.equal(res[0].ok, true);
  os = await orderOf(m.conversationId);
  assert.equal(os.length, 1);
  o = os[0];
  assert.equal(Number(o.wilaya_id), 19);
  assert.equal(o.customer_note, 'Veut : Poussette canne pliable Gris', 'his own colour, and nothing left « à demander »');
  assert.match(o.internal_note, /^Commande auto/);
  assert.equal(o.wilaya_guess, null, 'he said his wilaya: the order can be confirmed once called');

  // WhatsApp, the whole order: the number writing, the grey one, Oran — then he comes back and gives the rest
  await call('dellal.settings.save', admin, { ...g.settings, enabled: true, nightReplies: true, version: 'full', secrets: {} });
  const sys2 = await as(
    EMAILS.admin,
    fakeServer(
      [
        text('12 900 DA, livraison à Oran 650 DA. Ton nom et ta commune ?'),
        use('create_order', { customer_name: 'Rania Bensalem', phone: '0661909098', wilaya: 'Oran', commune: 'Bir El Djir', stopdesk: false, items: [{ product_id: pid, variant_id: Number(gris.vid), qty: 1 }] }),
        reply('C’est noté ✅'),
      ],
      [],
    ),
  );
  const w: any = await call('dellal.receive', sys2, { channel: 'whatsapp', externalId: '213661909098', accountId: '1098', name: 'Rania', text: 'Salam, la poussette grise l Oran ch7al ?', messageId: 'wamid.ao1' });
  await call('dellal.answer', sys2, { id: w.conversationId });
  await quiet(w.conversationId);
  await call('dellal.autoOrders', admin, {});
  o = (await orderOf(w.conversationId))[0];
  assert.ok(o, 'WhatsApp: the number writing is enough');
  assert.deepEqual([o.phone, Number(o.wilaya_id), o.customer_name], ['0661909098', 31, 'Rania']);
  assert.equal(o.customer_note, 'Veut : Poussette canne pliable Gris', 'the wilaya and the colour he said');
  assert.doesNotMatch(o.internal_note, /Wilaya inconnue/);
  const autoRef = o.ref;
  await call('dellal.receive', sys2, { channel: 'whatsapp', externalId: '213661909098', text: 'Rania Bensalem, Bir El Djir, oui', messageId: 'wamid.ao2' });
  await call('dellal.answer', sys2, { id: w.conversationId });
  assert.deepEqual([res[1].ok, res[1].ref], [true, autoRef], 'the order Pilotix made is completed, not a second one');
  os = await orderOf(w.conversationId);
  assert.equal(os.length, 1);
  assert.deepEqual([os[0].customer_name, os[0].commune], ['Rania Bensalem', 'Bir El Djir']);

  // a call back that went quiet: its question goes with the order
  await call('dellal.settings.save', admin, { ...g.settings, enabled: true, nightReplies: true, version: '001', secrets: {} });
  const sys3 = await as(EMAILS.admin, fakeServer([use('callback', { question: 'la poussette tetplia f la voiture ?', phone: '0550 44 55 66' }), reply('Un conseiller t’appelle.')], []));
  const cb: any = await call('dellal.receive', sys3, { channel: 'messenger', externalId: 'psid-auto-2', accountId: 'page-1', text: 'la poussette tetplia f la voiture ? 0550445566', messageId: 'ao_cb' });
  await call('dellal.answer', sys3, { id: cb.conversationId });
  await quiet(cb.conversationId);
  await call('dellal.autoOrders', admin, {});
  o = (await orderOf(cb.conversationId))[0];
  assert.ok(o);
  assert.match(o.customer_note, /^Veut : Poussette canne pliable .+ · Question : la poussette tetplia f la voiture \? · Wilaya à demander · Variante à confirmer$/);

  // not when: he wrote last, no product, or the rule is off
  const sys4 = await as(EMAILS.admin, fakeServer([text('Salam ! Tu cherches quoi ?')], []));
  const np: any = await call('dellal.receive', sys4, { channel: 'messenger', externalId: 'psid-auto-3', accountId: 'page-1', text: 'salam 0770 12 12 12', messageId: 'ao_np' });
  await call('dellal.answer', sys4, { id: np.conversationId });
  const last: any = await call('dellal.receive', sys4, { channel: 'messenger', externalId: 'psid-auto-4', accountId: 'page-1', text: 'ch7al la poussette ? 0770 13 13 13', messageId: 'ao_last' });
  for (const id of [np.conversationId, last.conversationId]) await quiet(id);
  await call('dellal.autoOrders', admin, {});
  assert.equal((await orderOf(np.conversationId)).length, 0, 'no product asked about');
  assert.ok((await db.query('SELECT auto_checked_at FROM conversations WHERE id = $1', [np.conversationId]))[0].auto_checked_at, 'looked at once');
  assert.equal((await orderOf(last.conversationId)).length, 0, 'he wrote last: Dellal has not answered him');
  await call('dellal.settings.save', admin, { ...g.settings, enabled: true, version: '001', autoOrderMinutes: 0, secrets: {} });
  const sys5 = await as(EMAILS.admin, fakeServer([text('12 900 DA. Ta wilaya ?')], []));
  const off: any = await call('dellal.receive', sys5, { channel: 'messenger', externalId: 'psid-auto-5', accountId: 'page-1', text: 'ch7al la poussette ? 0770 14 14 14', messageId: 'ao_off' });
  await call('dellal.answer', sys5, { id: off.conversationId });
  await quiet(off.conversationId);
  assert.deepEqual(await call('dellal.autoOrders', admin, {}), { ordered: 0, skipped: 0 });
  assert.equal((await orderOf(off.conversationId)).length, 0, 'off');
  await call('dellal.settings.save', admin, { ...g.settings, enabled: true, version: '001', autoOrderMinutes: 20, secrets: {} });
});

test('a WhatsApp message: Dellal (AI) sells, the order lands in Confirmation › Nouvelles, linked to the conversation', async () => {
  const sent: any[] = [];
  const admin = await as(EMAILS.admin);
  const v = (await db.query(`SELECT v.id, v.product_id FROM product_variants v JOIN products p ON p.id = v.product_id WHERE p.active AND NOT p.is_service ORDER BY v.id LIMIT 1`))[0];
  await db.query(`INSERT INTO stock (variant_id, warehouse_id, qty) VALUES ($1, (SELECT id FROM warehouses ORDER BY is_default DESC, id LIMIT 1), 50) ON CONFLICT (variant_id, warehouse_id) DO UPDATE SET qty = stock.qty + 50`, [v.id]);
  const server = fakeServer(
    [
      { content: [{ type: 'text', text: 'Je vérifie…' }, { type: 'tool_use', id: 't1', name: 'create_order', input: { customer_name: 'Sara Kaci', phone: '0770 11 22 33', wilaya: 'Oran', commune: 'Bir El Djir', items: [{ product_id: Number(v.product_id), variant_id: Number(v.id), qty: 1 }] } }], stop_reason: 'tool_use' },
      (req: any) => {
        const res = JSON.parse(req.messages[req.messages.length - 1].content[0].content);
        return { content: [{ type: 'text', text: `C'est noté ✅ ${res.ref}` }], stop_reason: 'end_turn' };
      },
    ],
    sent,
  );
  const sys = await as(EMAILS.admin, server);
  const r: any = await call('dellal.receive', sys, { channel: 'whatsapp', externalId: '213770112233', accountId: '1098', name: 'Sara', text: 'Salam, je veux commander', messageId: 'wamid.1' });
  assert.ok(r.conversationId);
  assert.equal(await call('dellal.receive', sys, { channel: 'whatsapp', externalId: '213770112233', text: 'Salam, je veux commander', messageId: 'wamid.1' }), null, 'the same message twice is stored once');
  const out: any = await call('dellal.answer', sys, { id: r.conversationId });
  assert.match(out.reply, /^C'est noté ✅ PX\d+/);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].externalId, '213770112233');
  assert.equal(sent[0].accountId, '1098');
  const o = (await db.query('SELECT * FROM orders WHERE conversation_id = $1', [r.conversationId]))[0];
  assert.equal(o.conf_status, 'new');
  assert.equal(o.channel, 'whatsapp');
  assert.equal(o.phone, '0770112233');
  assert.equal(o.wilaya_id, 31);
  const c: any = await call('dellal.conversation', admin, { id: r.conversationId });
  assert.equal(c.conversation.orderRef, o.ref);
  assert.equal(c.conversation.phone, '0770112233');
  assert.ok(c.messages.some((m: any) => m.role === 'tool' && m.body.startsWith('create_order')));
  const inbox: any = await call('dellal.inbox', admin, { tab: 'orders' });
  assert.ok(inbox.rows.some((x: any) => x.id === r.conversationId));
  const stats: any = await call('dellal.stats', admin, {});
  assert.ok(stats.orders >= 1 && stats.conversations >= 1);
});

test('stock guard and handoff; a person takes over, then gives back to Dellal', async () => {
  const sent: any[] = [];
  const v = (await db.query(`SELECT v.id, v.product_id FROM product_variants v JOIN products p ON p.id = v.product_id WHERE p.active AND NOT p.is_service ORDER BY v.id DESC LIMIT 1`))[0];
  await db.query('UPDATE stock SET qty = 0 WHERE variant_id = $1', [v.id]);
  let toolResult: any = null;
  const server = fakeServer(
    [
      { content: [{ type: 'tool_use', id: 't1', name: 'create_order', input: { customer_name: 'Ali', phone: '0661000111', wilaya: '16', commune: 'Kouba', items: [{ product_id: Number(v.product_id), variant_id: Number(v.id), qty: 1 }] } }], stop_reason: 'tool_use' },
      (req: any) => {
        toolResult = JSON.parse(req.messages[req.messages.length - 1].content[0].content);
        return { content: [{ type: 'tool_use', id: 't2', name: 'handoff', input: { reason: 'Rupture, le client veut une autre couleur' } }], stop_reason: 'tool_use' };
      },
      { content: [{ type: 'text', text: 'Un conseiller te répond.' }], stop_reason: 'end_turn' },
    ],
    sent,
  );
  const sys = await as(EMAILS.admin, server);
  const r: any = await call('dellal.receive', sys, { channel: 'messenger', externalId: 'psid-77', accountId: 'page-1', text: 'Je prends', messageId: 'm_1' });
  await call('dellal.answer', sys, { id: r.conversationId });
  assert.match(toolResult.error, /stock/i);
  const conf = await as(EMAILS.conf, server);
  let c: any = await call('dellal.conversation', conf, { id: r.conversationId });
  assert.equal(c.conversation.mode, 'handoff');
  assert.equal(c.conversation.orderId, null);
  // Dellal no longer answers a conversation waiting for a person
  await call('dellal.receive', sys, { channel: 'messenger', externalId: 'psid-77', text: 'Allô ?', messageId: 'm_2' });
  assert.equal(((await call('dellal.answer', sys, { id: r.conversationId })) as any).reply, null);
  // a person answers: sent on the channel, mode human
  const before = sent.length;
  await call('dellal.reply', conf, { id: r.conversationId, body: 'Bonjour, je regarde pour le bleu.' });
  assert.equal(sent.length, before + 1);
  c = await call('dellal.conversation', conf, { id: r.conversationId });
  assert.equal(c.conversation.mode, 'human');
  assert.equal(c.messages[c.messages.length - 1].role, 'staff');
  await call('dellal.setMode', conf, { id: r.conversationId, mode: 'ai' });
  c = await call('dellal.conversation', conf, { id: r.conversationId });
  assert.equal(c.conversation.mode, 'ai');
  // livreurs and marketers do not see the inbox
  await assert.rejects(call('dellal.inbox', await as(EMAILS.livreur), {}), /Accès refusé/);
});

test('Dellal off or at night: no answer', async () => {
  const admin = await as(EMAILS.admin);
  const g: any = await call('dellal.settings.get', admin, {});
  await call('dellal.settings.save', admin, { ...g.settings, enabled: false, secrets: {} });
  const server = fakeServer([], []);
  const sys = await as(EMAILS.admin, server);
  const r: any = await call('dellal.receive', sys, { channel: 'instagram', externalId: 'ig-1', text: 'prix ?', messageId: 'ig_m1' });
  const out: any = await call('dellal.answer', sys, { id: r.conversationId });
  assert.equal(out.reply, null);
  assert.match(out.skipped, /désactivé/);
  await call('dellal.settings.save', admin, { ...g.settings, enabled: true, nightReplies: false, secrets: {} });
  const night = { ...sys, now: () => Date.parse('2026-10-22T01:30:00Z') }; // 02:30 in Algeria
  assert.match(((await call('dellal.answer', night, { id: r.conversationId })) as any).skipped, /nuit/);
});

test('places, Meta webhook parsing and message splitting', () => {
  assert.equal(findPlace('Sétif')?.wilayaId, 19);
  assert.equal(findPlace('16')?.wilayaId, 16);
  assert.equal(findPlace('livraison l bordj bou arreridj')?.wilayaId, 34);
  assert.equal(findPlace('El Eulma')?.wilaya, 'Sétif');
  assert.equal(findPlace('rien du tout'), null);

  const wa = parseMetaWebhook({
    object: 'whatsapp_business_account',
    entry: [{ changes: [{ value: { metadata: { phone_number_id: '1098' }, contacts: [{ wa_id: '213661', profile: { name: 'Karim' } }], messages: [{ from: '213661', id: 'wamid.X', type: 'text', text: { body: 'Salam' }, referral: { headline: 'Vélo enfant' } }, { from: '213661', id: 'wamid.Y', type: 'audio' }] } }] }],
  });
  assert.deepEqual(wa.map((m) => [m.channel, m.externalId, m.accountId, m.name, m.text]), [
    ['whatsapp', '213661', '1098', 'Karim', 'Salam'],
    ['whatsapp', '213661', '1098', 'Karim', '[message vocal envoyé]'],
  ]);
  assert.match(wa[0].source!, /Vélo enfant/);
  const fb = parseMetaWebhook({ object: 'page', entry: [{ messaging: [{ sender: { id: 'psid' }, recipient: { id: 'page' }, message: { mid: 'm1', text: 'prix?' } }, { sender: { id: 'page' }, message: { is_echo: true, text: 'echo' } }] }] });
  assert.equal(fb.length, 1);
  assert.equal(fb[0].channel, 'messenger');
  const ig = parseMetaWebhook({ object: 'instagram', entry: [{ messaging: [{ sender: { id: 'igsid' }, recipient: { id: 'ig' }, message: { mid: 'm2', attachments: [{ type: 'image' }] } }] }] });
  assert.equal(ig[0].channel, 'instagram');
  assert.equal(ig[0].text, '[photo envoyée]');

  const parts = chunks('a'.repeat(1500) + '.\n' + 'b'.repeat(1500), 1900);
  assert.equal(parts.length, 2);
  assert.ok(parts.every((p) => p.length <= 1900));
});

test('the sales playbook reaches the AI; a pack quantity gets the pack price, a linked product is marked upsell', async () => {
  const p = (await db.query(`SELECT p.id, v.id AS vid FROM products p JOIN product_variants v ON v.product_id = p.id WHERE p.active AND NOT p.is_service AND p.max_discount IS NOT NULL ORDER BY p.id LIMIT 1`))[0];
  const other = (await db.query(`SELECT p.id, v.id AS vid FROM products p JOIN product_variants v ON v.product_id = p.id WHERE p.active AND NOT p.is_service AND p.id <> $1 ORDER BY p.id LIMIT 1`, [p.id]))[0];
  await db.query(`UPDATE products SET packs = '[{"qty":2,"price":15000}]', linked = $2, fixed_price = false WHERE id = $1`, [p.id, [other.id]]);
  const wid = (await db.query('SELECT id FROM warehouses ORDER BY is_default DESC, id LIMIT 1'))[0].id;
  for (const v of [p.vid, other.vid]) await db.query(`INSERT INTO stock (variant_id, warehouse_id, qty) VALUES ($1,$2,50) ON CONFLICT (variant_id, warehouse_id) DO UPDATE SET qty = stock.qty + 50`, [v, wid]);
  const admin = await as(EMAILS.admin);
  const g: any = await call('dellal.settings.get', admin, {});
  // the whole-order method (Version 001 has no basket raise in the chat)
  await call('dellal.settings.save', admin, { ...g.settings, enabled: true, nightReplies: true, version: 'full', secrets: {} });
  let system = '';
  const server = fakeServer(
    [
      (req: any) => {
        system = req.system;
        return { content: [{ type: 'tool_use', id: 't1', name: 'create_order', input: { customer_name: 'Lina H', phone: '0555 12 34 56', wilaya: '9', commune: 'Boufarik', items: [{ product_id: Number(p.id), variant_id: Number(p.vid), qty: 2 }, { product_id: Number(other.id), variant_id: Number(other.vid), qty: 1, upsell: true }] } }], stop_reason: 'tool_use' };
      },
      { content: [{ type: 'text', text: 'Saha !' }], stop_reason: 'end_turn' },
    ],
    [],
  );
  const sys = await as(EMAILS.admin, server);
  const r: any = await call('dellal.receive', sys, { channel: 'whatsapp', externalId: '213555123456', text: 'nheb 2', messageId: 'wamid.pack' });
  await call('dellal.answer', sys, { id: r.conversationId });
  assert.match(system, /MÉTHODE DE VENTE/);
  assert.match(system, /Découverte : comprendre le client avant de vendre/);
  assert.match(system, /Augmenter le panier intelligemment/);
  assert.match(system, /Ne prétends jamais être une personne/);
  assert.match(system, /Ne demande jamais d’acompte/);
  assert.match(system, /9 = ق \(et non ص/);
  assert.match(system, /« nos mlyoun » = 5 000 DA/);
  assert.match(system, /le matin wela l’après-midi/);
  assert.match(system, /1 million/);
  assert.match(system, /packs : 2 pour 15000 DA/);
  assert.match(system, /un conseiller l’appellera aussi pour confirmer/);
  const o = (await db.query('SELECT id FROM orders WHERE conversation_id = $1', [r.conversationId]))[0];
  const items = await db.query('SELECT product_id, qty, unit_price, is_upsell FROM order_items WHERE order_id = $1 ORDER BY id', [o.id]);
  assert.equal(Number(items[0].unit_price), 7500);
  assert.equal(items[0].is_upsell, false);
  assert.equal(items[1].is_upsell, true);
});

test('darija checker: other dialects and wrong phrases are caught; clean Algerian, Arabic script and mirroring pass', () => {
  const ids = (t: string, o?: any) => checkDarija(t, o).map((i) => i.id);
  assert.deepEqual(ids('Saha khouya 🙏 La poussette b 12 900 DA, tkhalles ki testalem. Wach men couleur t7ab ? Rani nab3atlek la photo dorka.'), []);
  assert.deepEqual(ids('وعليكم السلام، الكرسي بـ 8900 دج، تخلص كي تستلم. واش من لون تحب؟ بزاف مليح'), []);
  assert.deepEqual(ids('Wakha, daba nsiftlek la photo'), ['daba', 'wakha']);
  assert.deepEqual(ids('Achmen couleur bghiti ?'), ['achmen']);
  // Moroccan « what » without its a- (a real reply, 20 Nov 2026); « bghiti » is western Algerian and stays
  assert.deepEqual(ids('Wa 3likoum salam 😊 Mar7ba bik ! Chno men produit bghiti ?'), ['achnou']);
  assert.equal(checkDarija('Chnou t7ab ?')[0].use, 'wach (واش)');
  assert.deepEqual(ids('wchnou t7ab ? wachnou had l produit ? وشنو تحب ؟'), [], 'Algerian « wachnou » in any spelling is never caught');
  assert.deepEqual(ids('wach men couleur ?'), [], '"ach men" inside "wach men" is Algerian');
  assert.ok(ids('Smahli, ma3andek 7a9 tghdab').includes('ma3andek-7a9'));
  assert.deepEqual(ids('دابا نبعثلك التصويرة'), ['daba']);
  assert.deepEqual(ids('ودابا نبعثلك'), ['daba'], 'Arabic word with و in front');
  assert.deepEqual(ids('3andna barcha couleurs', { customer: 'kayen barcha couleurs ?' }), [], 'the customer said it: mirroring is fine');
  assert.deepEqual(ids('Chine, chinois, machine, Michel'), [], 'no false match inside other words');
  // Algerian words that look like other dialects must never be flagged (research: dialect_markers.md)
  assert.deepEqual(ids('kifek kifi, bghit nchouf, fin rak, qaddach, ghadi, yezzi, wesh, bach, bessah'), []);
  // since 20 Nov 2026 Dellal's book follows DarijaDZ, which counts « y3aychek » (يعيشك) as Tunisian
  assert.deepEqual(ids('rebbi y3aychek'), ['3aychek']);
  assert.deepEqual(ids('واشنو تحب؟ هكدا مليح، إيه كاين'), [], 'واشنو contains شنو and هكدا contains كدا: whole words only');
  assert.deepEqual(ids('Achmen couleur ?').map((x) => x), ['achmen']);
  assert.equal(checkDarija('Achmen couleur ?')[0].dialect, 'regional', 'used in some Algerian regions: rewritten, but not called foreign');
  // the shop's own list
  const avoid = parseAvoid('khoya → khouya\n# comment\nchira');
  assert.deepEqual(avoid, [{ term: 'khoya', use: 'khouya' }, { term: 'chira', use: undefined }]);
  assert.deepEqual(ids('Saha khoya', { avoid }), ['boutique:khoya']);
  const t = 'Saha khoya, daba nab3atlek';
  assert.equal(fixDarija(t, checkDarija(t, { avoid }), avoid), 'Saha khouya, drok nab3atlek');
  assert.equal(fixDarija('Smahli, ma3andek 7a9 tghdab', checkDarija('Smahli, ma3andek 7a9 tghdab')), 'Smahli, 3andek l7a9 tghdab');
  // one spelling per message: q → 9 and 5 → kh, fixed without changing anything else
  const sp = 'Tqdri tchoufi le colis qoddam le livreur 9bel ma tkhallsi, yd5ol f budget.';
  assert.deepEqual(ids(sp), ['orthographe:tqdri', 'orthographe:qoddam', 'orthographe:yd5ol']);
  assert.equal(fixDarija(sp, checkDarija(sp)), 't9dri tchoufi le colis 9oddam le livreur 9bel ma tkhallsi, ydkhol f budget.');
  assert.deepEqual(ids('qbel ma tkhalles', { customer: 'qbel ma nkhalles ?' }), [], 'the customer wrote it that way: mirroring is fine');
  assert.deepEqual(ids('Question : la qualité, quand ?'), [], 'French words with q are not touched');
  assert.deepEqual(ids('le beige ma kaynch'), ['makaynch']);
});

test('darija checker follows the DarijaDZ book: فصحى and more neighbour words in Arabic letters are caught; Algerian words, places, names and mirroring pass', () => {
  const ids = (t: string, o?: any) => checkDarija(t, o).map((i) => i.id);
  // Modern Standard Arabic (the book's « Ne jamais écrire »)
  assert.deepEqual(ids('سوف نرسل لك الطلب الآن'), ['sawfa', 'alan']);
  assert.deepEqual(ids('وسوف نبعثولك'), ['sawfa'], 'with و in front');
  assert.deepEqual(ids('هل تريد اللون الأسود؟'), ['hal', 'urid']);
  assert.deepEqual(ids('لماذا لا يوجد التوصيل؟'), ['limadha', 'yujad']);
  assert.equal(checkDarija('غالية جداً')[0].dialect, 'fusha');
  assert.match(checkDarija('غالية جداً')[0].use, /بزاف/);
  // neighbour dialects in Arabic letters
  assert.deepEqual(ids('فين ساكن؟ هادي زوين بزاف'), ['fin', 'zwin']);
  assert.deepEqual(ids('هاد الكرسي بتاعك مش غالي أوي'), ['mech', 'bta3', 'awi']);
  assert.deepEqual(ids('ربي يعيشك'), ['3aychek']);
  assert.deepEqual(ids('دابا كنحب نشوف'), ['daba', 'kan-verbe']);
  // never caught: a place, first names, Algerian words that look alike, a product name
  assert.deepEqual(ids('التوصيل لوادي سوف 900 دج، ولواد سوف تاني'), [], '« سوف » in « وادي سوف » is El Oued');
  assert.deepEqual(ids('مرحبا حسنا، مرحبا باهية، مرحبا زوينة'), [], 'first names');
  assert.deepEqual(ids('واحد كيفك، ونعم بالله، كي يقول الليفرور، كيقول الليفرور، فما بقاش'), [], 'Algerian');
  assert.deepEqual(ids('سيارة كهربائية للأطفال'), [], 'a product name');
  assert.deepEqual(ids('Saha khouya 🙏 dorka nab3atlek la photo'), [], '« dorka » (Algiers) stays allowed');
  // the book's own example replies stay clean
  for (const t of [
    'وعليكم السلام، مرحبا بيكم 🌸 السومة 3900 دج، والخلاص كي توصلكم. واش من ولاية باش نقولكم شحال التوصيل؟',
    'نفهمك خويا، بصح السومة ثابتة والكواليتي تستاهل. ما تخلص والو قبل، الخلاص كي توصلك.',
    'سمحلنا بزاف خويا، عندك الحق. ابعثلي رقم الكوموند ولا النيميرو اللي كوموندا بيه، ونشوفو مع شركة التوصيل ونرجعولك.',
    'بلا مزية، وربي يحفظك حتى نتا 🙏 الكوموند تاعك تسجلت ✅',
    'Wa 3likoum salam, mar7ba bikom 🌸 La poussette b 12 900 DA, w el khlas ki twesslkom. Wach men wilaya bach n9olkom ch7al la livraison ?',
  ])
    assert.deepEqual(ids(t), [], t);
  // the customer wrote it: mirroring is fine
  assert.deepEqual(ids('إيه، فين ساكن بالضبط؟', { customer: 'فين تبعثوها؟' }), []);
  assert.deepEqual(ids('dorka nchouf, توّا نشوف', { customer: 'توّا تبعثوها؟' }), []);
  // the safe replacement keeps the reply's letters
  assert.equal(fixDarija('دابا نبعثلك', checkDarija('دابا نبعثلك')), 'دروك نبعثلك');
  assert.equal(fixDarija('ودابا نبعثلك', checkDarija('ودابا نبعثلك')), 'ودروك نبعثلك');
  assert.equal(fixDarija('daba nab3atlek', checkDarija('daba nab3atlek')), 'drok nab3atlek');
  assert.equal(fixDarija('غالية جداً، ولكن تستاهل', checkDarija('غالية جداً، ولكن تستاهل')), 'غالية بزاف، وبصح تستاهل');
  assert.equal(fixDarija('ماكاينش البيج', checkDarija('ماكاينش البيج')), 'ما كانش البيج');
  assert.equal(fixDarija('le beige ma kaynch', checkDarija('le beige ma kaynch')), 'le beige makanch');
});

test('a reply in another dialect is rewritten in Algerian Darija before it is sent; the shop list is in the instructions', async () => {
  const admin = await as(EMAILS.admin);
  const g: any = await call('dellal.settings.get', admin, {});
  await call('dellal.settings.save', admin, { ...g.settings, enabled: true, nightReplies: true, version: 'full', darijaPrefer: 'Mar7ba bik / biki', darijaAvoid: 'frero → khouya', secrets: { ai: 'sk-ant-test-1234567890' } });
  const sent: any[] = [];
  let system = '';
  let fixer: any = null;
  const sys = await as(
    EMAILS.admin,
    fakeServer(
      [
        (req: any) => ((system = req.system), { content: [{ type: 'text', text: 'Wakha frero, daba nab3atlek la photo ta3 la poussette.' }], stop_reason: 'end_turn' }),
        (req: any) => ((fixer = req), { content: [{ type: 'text', text: 'D’accord khouya, dorka nab3atlek la photo ta3 la poussette.' }], stop_reason: 'end_turn' }),
      ],
      sent,
    ),
  );
  const r: any = await call('dellal.receive', sys, { channel: 'whatsapp', externalId: '213661909090', text: 'sawerli la poussette', messageId: 'wamid.darija' });
  const out: any = await call('dellal.answer', sys, { id: r.conversationId });
  assert.match(system, /Mar7ba bik \/ biki/);
  assert.match(system, /frero → khouya/);
  assert.equal(fixer.tools.length, 0);
  assert.match(fixer.messages[0].content, /« daba » \(marocain\)/);
  assert.match(fixer.messages[0].content, /« frero » \(interdit par la boutique\) → khouya/);
  // (« khouya » goes: man or woman is not known from this chat, chatstyle.ts › dropAddress)
  assert.equal(out.reply, 'D’accord, dorka nab3atlek la photo ta3 la poussette.');
  assert.equal(sent[0].text, out.reply, 'the corrected text is what the customer receives');
  const c: any = await call('dellal.conversation', admin, { id: r.conversationId });
  const tool = c.messages.find((m: any) => m.role === 'tool' && m.body.startsWith('darija'));
  assert.ok(tool && tool.meta.rewritten === true);

  // if the rewrite still has a foreign word, the safe replacement fixes it
  const sys2 = await as(
    EMAILS.admin,
    fakeServer([{ content: [{ type: 'text', text: 'Smahli, ma3andek 7a9, daba nchouf.' }], stop_reason: 'end_turn' }, { content: [{ type: 'text', text: 'Smahli, ma3andek 7a9, daba nchouf.' }], stop_reason: 'end_turn' }], []),
  );
  const r2: any = await call('dellal.receive', sys2, { channel: 'whatsapp', externalId: '213661909091', text: 'wach sra ?', messageId: 'wamid.darija2' });
  const out2: any = await call('dellal.answer', sys2, { id: r2.conversationId });
  assert.equal(out2.reply, 'Smahli, 3andek l7a9, drok nchouf.');

  // in the Pilotix preview opened in Claude, the page's Claude answers: no key, it runs the same tools, the Darija check applies
  const reqs: any[] = [];
  const page = async (req: any) => {
    reqs.push(req);
    if (!req.tools.length) {
      const m = String(req.messages[0].content).match(/«\n([\s\S]*?)\n»/);
      return { content: [{ type: 'text' as const, text: (m ? m[1] : '').replace('Wakha', 'D’accord') }], stop_reason: 'end_turn' };
    }
    const found = await req.runTool('search_products', { query: 'poussette' });
    const fee = await req.runTool('delivery_fee', { wilaya: 'Oran' });
    assert.ok(found.products.length > 0 && fee.home_delivery > 0);
    return { content: [{ type: 'text' as const, text: `Wakha khouya, la poussette b 12 900 DA, w l Oran ${fee.home_delivery} DA la livraison. tqdar tchouf le colis qoddam le livreur.` }], stop_reason: 'end_turn' };
  };
  const inPage = { ...(await as(EMAILS.admin)), dellalAi: page };
  const first: any = await call('dellal.test', inPage, { reset: true });
  assert.equal(first.demo, false, 'no "demo answers" notice when the page can use Claude');
  const r4: any = await call('dellal.test', inPage, { body: 'ch7al la poussette l Oran ?' });
  assert.equal(r4.demo, false);
  assert.equal(reqs.length, 2, 'one answer, one Darija rewrite');
  assert.deepEqual(reqs[0].tools.map((x: any) => x.name), ['search_products', 'delivery_fee', 'create_order', 'product_guide', 'callback', 'handoff', 'stop_follow_ups', 'send_photos', 'product_photos']);
  assert.equal(typeof reqs[0].runTool, 'function');
  assert.match(reqs[0].system, /DARIJA ALGÉRIENNE/);
  assert.equal(reqs[1].tools.length, 0);
  const lastAgent = r4.messages.filter((m: any) => m.role === 'agent').pop();
  assert.equal(lastAgent.body, 'D’accord, la poussette b 12 900 DA, w l Oran 650 DA la livraison. t9der tchouf le colis 9oddam le livreur.');
  assert.equal(lastAgent.meta.model, 'claude (page)');
  const lines = r4.messages.filter((m: any) => m.role === 'tool').map((m: any) => m.body);
  assert.ok(lines.some((l: string) => l.startsWith('search_products "poussette"')));
  assert.ok(lines.some((l: string) => l.startsWith('delivery_fee Oran')));
  assert.ok(lines.some((l: string) => l.startsWith('darija →')));

  // a spelling slip alone is fixed directly: no second AI call
  let calls = 0;
  const sys3 = await as(EMAILS.admin, fakeServer([() => (calls++, { content: [{ type: 'text', text: 'Ma tkhafich khti, tqdri tchoufi le colis qoddam le livreur.' }], stop_reason: 'end_turn' }), () => (calls++, { content: [{ type: 'text', text: 'X' }], stop_reason: 'end_turn' })], []));
  const r3: any = await call('dellal.receive', sys3, { channel: 'whatsapp', externalId: '213661909092', text: 'nkhaf ma yjinich', messageId: 'wamid.darija3' });
  const out3: any = await call('dellal.answer', sys3, { id: r3.conversationId });
  assert.equal(out3.reply, 'Ma tkhafich, t9dri tchoufi le colis 9oddam le livreur.');
  assert.equal(calls, 1);
});

test('safety net: in one read of the chats, the customer’s messages after the shop’s last one, since a time', () => {
  const since = Date.parse('2026-11-04T10:00:00Z');
  const m = (id: string, at: string, from: any, message: string) => ({ id, created_time: `2026-11-04T${at}+0000`, from, message });
  const convs = [
    { updated_time: '2026-11-04T10:05:00+0000', messages: { data: [m('m3', '10:05:00', { id: 'u1', name: 'Amina' }, 'w kayen livraison ?'), m('m2', '10:04:00', { id: 'u1', name: 'Amina' }, 'ch7al ?'), m('m1', '10:03:00', { id: 'page-1' }, 'Salam !'), m('m0', '10:02:00', { id: 'u1' }, 'salam')] } },
    // the shop answered last: nothing waiting
    { updated_time: '2026-11-04T10:06:00+0000', messages: { data: [m('n2', '10:06:00', { id: 'page-1' }, 'Wakha'), m('n1', '10:05:30', { id: 'u2' }, 'nheb wahda')] } },
    // too old
    { updated_time: '2026-11-04T09:00:00+0000', messages: { data: [m('o1', '09:00:00', { id: 'u3' }, 'allo')] } },
    // a photo only (no words), then a line from before `since`
    { updated_time: '2026-11-04T10:01:00+0000', messages: { data: [m('p2', '10:01:00', { id: 'u4' }, ''), m('p1', '09:59:00', { id: 'u4' }, 'old')] } },
  ];
  const r = missedMessages(convs, { platform: 'messenger', own: ['page-1'], accountId: 'page-1', since });
  assert.deepEqual(r.map((x) => [x.externalId, x.text, x.messageId]), [['u1', 'ch7al ?', 'm2'], ['u1', 'w kayen livraison ?', 'm3']]);
  assert.deepEqual([r[0].name, r[0].channel, r[0].accountId], ['Amina', 'messenger', 'page-1']);
  // Instagram: the shop's own account is the shop too
  const ig = missedMessages([{ updated_time: '2026-11-04T10:05:00+0000', messages: { data: [m('aWdf1', '10:05:00', { id: 'igsid-9', username: 'karim' }, 'prix ?'), m('aWdf0', '10:04:00', { id: 'ig-1' }, 'Salam')] } }], {
    platform: 'instagram',
    own: ['page-1', 'ig-1'],
    accountId: 'ig-1',
    since,
  });
  assert.deepEqual(ig.map((x) => [x.channel, x.externalId, x.name, x.accountId]), [['instagram', 'igsid-9', 'karim', 'ig-1']]);
  // a message written to someone else than the shop (the account changed): Pilotix stops, it never takes the shop's words
  const lost = missedMessages([{ updated_time: '2026-11-04T10:05:00+0000', messages: { data: [{ ...m('x1', '10:05:00', { id: 'ig-new' }, 'Salam !'), to: { data: [{ id: 'igsid-9' }] } }] } }], {
    platform: 'instagram',
    own: ['page-1', 'ig-1'],
    accountId: 'ig-1',
    since,
  });
  assert.deepEqual(lost, []);
});

test('safety net: a message Meta never sent comes in and Dellal answers it; one already here is not taken twice', async () => {
  const sent: any[] = [];
  const caught: any[] = [];
  const server = fakeServer([{ content: [{ type: 'text', text: 'Salam ! 12 900 DA.' }], stop_reason: 'end_turn' }], sent);
  const base = server.dellal!;
  let refuse: false | 'ig' | 'down' = false;
  server.dellal = async (action, args, ctx) => {
    if (action !== 'catchUp') return base(action, args, ctx);
    if (refuse === 'down') throw new Error('Pilotix injoignable');
    return { messages: caught, errors: refuse ? ['Instagram : (#10) refusé'] : [] };
  };
  const admin = await as(EMAILS.admin);
  const g: any = await call('dellal.settings.get', admin, {});
  await call('dellal.settings.save', admin, { ...g.settings, enabled: true, nightReplies: true, secrets: {} });
  const sys = await as(EMAILS.admin, server);
  // no Page linked: nothing to read
  assert.equal(((await call('dellal.catchUp', sys, {})) as any).found, 0);
  await setRaw(db, 'dellal', { ...(await getRaw<any>(db, 'dellal', {})), messengerPageId: 'page-net', instagramId: 'ig-net' });
  await setRaw(db, 'secret_dellal_page_token', 'PAGE-NET');
  // the preview has no server: it does nothing
  assert.equal(((await call('dellal.catchUp', admin, {})) as any).skipped, 'preview');
  const at = new Date().toISOString();
  caught.push({ channel: 'instagram', externalId: 'igsid-net', accountId: 'ig-net', name: 'Karim', text: 'ch7al la poussette ?', messageId: 'aWdf-net-1', source: null, at });
  const r: any = await call('dellal.catchUp', sys, {});
  assert.deepEqual([r.found, r.error], [1, null]);
  const conv = (await db.query(`SELECT id FROM conversations WHERE channel = 'instagram' AND external_id = 'igsid-net'`))[0];
  assert.ok(conv, 'in the inbox like any other');
  assert.deepEqual(
    sent.filter((x) => x.externalId === 'igsid-net').map((x) => x.text),
    ['Salam ! 12 900 DA.'],
    'Dellal answered it',
  );
  // read again: the same message is not taken (nor answered) twice
  assert.equal(((await call('dellal.catchUp', sys, {})) as any).found, 0);
  // the webhook brought the same words under another id: not taken twice either
  caught.splice(0, 1, { ...caught[0], messageId: 'other-id-for-the-same' });
  assert.equal(((await call('dellal.catchUp', sys, {})) as any).found, 0);
  assert.equal(sent.filter((x) => x.externalId === 'igsid-net').length, 1);
  // each run is written down (« Tester » shows it); Meta refusing is kept as the reason, nothing breaks
  assert.deepEqual([((await getRaw<any>(db, 'dellal_catchup', null)) as any).found, ((await getRaw<any>(db, 'dellal_catchup', null)) as any).error], [0, null]);
  const okAt = ((await getRaw<any>(db, 'dellal_catchup', null)) as any).okAt;
  assert.ok(okAt, 'the last run that read everything');
  refuse = 'ig';
  const bad: any = await call('dellal.catchUp', sys, {});
  assert.match(bad.error, /refusé/);
  const kept: any = await getRaw<any>(db, 'dellal_catchup', null);
  assert.match(kept.error, /refusé/);
  assert.equal(kept.okAt, okAt, 'the next run reads again from the last good one');
  refuse = 'down';
  assert.match(((await call('dellal.catchUp', sys, {})) as any).error, /injoignable/);
  // the message keeps the time the customer wrote it
  const row = (await db.query(`SELECT m.created_at FROM conv_messages m JOIN conversations c ON c.id = m.conversation_id WHERE c.external_id = 'igsid-net' AND m.role = 'customer'`))[0];
  assert.equal(new Date(row.created_at).toISOString(), at);
});

test('« Équipe »: the chats a person handles have their own tab; « Rendre à Dellal » gives one back', async () => {
  const admin = await as(EMAILS.admin);
  const id = Number((await db.query(`INSERT INTO conversations (channel, external_id, customer_name, mode, last_message_at) VALUES ('messenger', 'team-tab-1', 'Sara', 'human', now()) RETURNING id`))[0].id);
  let inbox: any = await call('dellal.inbox', admin, { tab: 'team' });
  assert.ok(inbox.rows.some((r: any) => r.id === id));
  assert.ok(inbox.rows.every((r: any) => r.mode === 'human'));
  assert.equal(inbox.counts.team, inbox.rows.length);
  await call('dellal.setMode', admin, { id, mode: 'ai' });
  inbox = await call('dellal.inbox', admin, { tab: 'team' });
  assert.ok(!inbox.rows.some((r: any) => r.id === id));
  assert.ok(((await call('dellal.inbox', admin, { tab: 'ai' })) as any).rows.some((r: any) => r.id === id));
});

test('safety net: first which chats changed (dates only), then each of them alone; Instagram too slow for one chat does not stop the others', async () => {
  const now = Date.now();
  const iso = (ago: number) => new Date(now - ago).toISOString().replace('.000Z', '+0000');
  const asked: string[] = [];
  const real = globalThis.fetch;
  const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  globalThis.fetch = (async (input: any) => {
    const url = new URL(String(input));
    const path = url.pathname.replace(/^\/v[\d.]+\//, '');
    asked.push(`${path}?${url.searchParams.get('platform') ?? ''}|${url.searchParams.get('fields') ?? ''}`);
    if (path === 'page-9/conversations' && url.searchParams.get('platform') === 'messenger')
      return reply({ data: [{ id: 'c1', updated_time: iso(60_000) }, { id: 'c2', updated_time: iso(90_000) }, { id: 'c3', updated_time: iso(5 * 3_600_000) }] });
    if (path === 'page-9/conversations') return reply({ data: [{ id: 'i1', updated_time: iso(30_000) }, { id: 'i2', updated_time: iso(40_000) }] });
    if (path === 'c1') return reply({ id: 'c1', messages: { data: [{ id: 'm2', created_time: iso(60_000), from: { id: 'u1', name: 'Amina' }, to: { data: [{ id: 'page-9' }] }, message: 'ch7al ?' }, { id: 'm1', created_time: iso(120_000), from: { id: 'page-9' }, message: 'Salam' }] } });
    if (path === 'c2') return reply({ id: 'c2', messages: { data: [{ id: 'n1', created_time: iso(90_000), from: { id: 'page-9' }, message: 'Wakha' }] } });
    if (path === 'i1') throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
    if (path === 'i2') return reply({ id: 'i2', messages: { data: [{ id: 'aWdf2', created_time: iso(40_000), from: { id: 'igsid-2', username: 'karim' }, to: { data: [{ id: 'ig-9' }] }, message: 'prix ?' }] } });
    return reply({ error: { message: `unexpected ${path}` } });
  }) as typeof fetch;
  try {
    const r = await catchUpMeta({ token: 'T', pageId: 'page-9', igId: 'ig-9', since: now - 30 * 60_000 }, { pauseMs: 0 });
    assert.deepEqual(r.messages.map((m) => [m.channel, m.externalId, m.text]), [['messenger', 'u1', 'ch7al ?'], ['instagram', 'igsid-2', 'prix ?']]);
    // the list asks only for the dates; the old chat is never opened
    assert.deepEqual(asked.filter((x) => x.includes('/conversations')), ['page-9/conversations?messenger|updated_time', 'page-9/conversations?instagram|updated_time']);
    assert.ok(!asked.some((x) => x.startsWith('c3')));
    assert.equal(r.errors.length, 1);
    assert.match(r.errors[0], /^Instagram ne répond pas à temps \(plus de 25 s\)/);
    assert.match(r.errors[0], /1 discussion sur 2 pas lue/);
    // no time left: nothing is opened, it is said, and it is read next time
    asked.length = 0;
    const late = await catchUpMeta({ token: 'T', pageId: 'page-9', igId: null, since: now - 30 * 60_000 }, { pauseMs: 0, budgetMs: 1_000 });
    assert.deepEqual(late.messages, []);
    assert.match(late.errors[0], /pas eu le temps de tout lire.*2 discussions sur 2 pas lues/);
    assert.deepEqual(asked, ['page-9/conversations?messenger|updated_time']);
  } finally {
    globalThis.fetch = real;
  }
});

test('safety net: when Meta says « reduce the amount of data », the same question for fewer; the chats come page by page until older ones', async () => {
  const now = Date.now();
  const iso = (ago: number) => new Date(now - ago).toISOString().replace('.000Z', '+0000');
  const asked: string[] = [];
  const real = globalThis.fetch;
  const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const tooBig = () => reply({ error: { message: 'Please reduce the amount of data you’re asking for, then retry your request', code: 1 } }, 500);
  globalThis.fetch = (async (input: any) => {
    const url = new URL(String(input));
    const path = url.pathname.replace(/^\/v[\d.]+\//, '');
    const q = url.searchParams;
    asked.push(path.endsWith('/conversations') ? `${q.get('platform')} limit=${q.get('limit')}${q.get('after') ? ` after=${q.get('after')}` : ''}` : `${path} ${q.get('fields')?.match(/limit\(\d+\)/)?.[0]}`);
    if (path === 'page-8/conversations' && q.get('platform') === 'messenger') return reply({ data: [] });
    if (path === 'page-8/conversations') {
      if (Number(q.get('limit')) > 5) return tooBig();
      if (!q.get('after')) return reply({ data: [{ id: 'j1', updated_time: iso(10_000) }, { id: 'j2', updated_time: iso(20_000) }], paging: { cursors: { after: 'CUR1' }, next: 'https://graph.facebook.com/next' } });
      return reply({ data: [{ id: 'j3', updated_time: iso(30_000) }, { id: 'j4', updated_time: iso(2 * 3_600_000) }], paging: { cursors: { after: 'CUR2' }, next: 'https://graph.facebook.com/next' } });
    }
    if (path === 'j1') return q.get('fields')!.includes('limit(6)') ? tooBig() : reply({ messages: { data: [{ id: 'k1', created_time: iso(10_000), from: { id: 'igsid-7', username: 'sara' }, message: 'kayen rose ?' }] } });
    if (path === 'j2') return reply({ messages: { data: [{ id: 'k2', created_time: iso(20_000), from: { id: 'ig-8' }, message: 'Ey kayen' }] } });
    if (path === 'j3') return reply({ messages: { data: [{ id: 'k3', created_time: iso(30_000), from: { id: 'igsid-6', username: 'nadia' }, message: 'livraison Oran ?' }] } });
    return reply({ error: { message: `unexpected ${path}` } }, 400);
  }) as typeof fetch;
  try {
    const r = await catchUpMeta({ token: 'T', pageId: 'page-8', igId: 'ig-8', since: now - 30 * 60_000 }, { pauseMs: 0 });
    assert.deepEqual(r.errors, []);
    assert.deepEqual(r.messages.map((m) => [m.externalId, m.text]), [['igsid-7', 'kayen rose ?'], ['igsid-6', 'livraison Oran ?']]);
    // 10 was too much, 5 was fine (and stays 5 for the next page); the page with an older chat is the last one
    assert.deepEqual(asked.filter((x) => x.startsWith('instagram')), ['instagram limit=10', 'instagram limit=5', 'instagram limit=5 after=CUR1']);
    // a chat with 6 messages was too much: 3; the older chat is never opened
    assert.deepEqual(asked.filter((x) => x.startsWith('j1')), ['j1 limit(6)', 'j1 limit(3)']);
    assert.ok(!asked.some((x) => x.startsWith('j4')));
  } finally {
    globalThis.fetch = real;
  }
});

test('the Instagram key is not typed in Pilot Message any more; one connected before stays, with its account, when the settings are saved', async () => {
  const admin = await as(EMAILS.admin);
  await setRaw(db, 'secret_dellal_ig_token', 'IGAA-SECRET-1');
  await setRaw(db, 'dellal', { ...(await getRaw<any>(db, 'dellal', {})), instagramLoginId: '178555', instagramLoginUser: 'babyjoy_dz', igTokenAt: '2026-11-01T00:00:00.000Z', igLoginKind: 'ig' });
  const g: any = await call('dellal.settings.get', admin, {});
  assert.deepEqual([g.has.igToken, g.settings.instagramLoginUser], [true, 'babyjoy_dz']);
  assert.ok(!JSON.stringify(g).includes('IGAA-SECRET-1'), 'the key never comes back');
  const r: any = await call('dellal.settings.save', admin, { ...g.settings, tone: 'Court', secrets: {} });
  assert.deepEqual([r.has.igToken, r.settings.instagramLoginId, r.settings.instagramLoginUser, r.settings.igLoginKind], [true, '178555', 'babyjoy_dz', 'ig']);
  assert.equal('igTest' in r, false);
  await assert.rejects(call('dellal.settings.save', admin, { ...g.settings, secrets: { igToken: 'IGAA-NEW' } }), /secrets\.igToken/);
  assert.equal(await getRaw<string>(db, 'secret_dellal_ig_token', ''), 'IGAA-SECRET-1');
  await db.query(`DELETE FROM settings WHERE key = 'secret_dellal_ig_token'`);
  await setRaw(db, 'dellal', { ...(await getRaw<any>(db, 'dellal', {})), instagramLoginId: '', instagramLoginUser: '', igTokenAt: '', igLoginKind: '' });
});

test('Instagram’s own login: Dellal answers with it (graph.instagram.com); refused there, the Page tries; Messenger stays on the Page', async () => {
  const ctx = await as(EMAILS.admin);
  await setRaw(db, 'secret_dellal_ig_token', 'IGAA-SEND');
  await setRaw(db, 'secret_dellal_page_token', 'PAGE-SEND');
  const asked: { host: string; path: string; auth: string | null; body: any }[] = [];
  let igDown = false;
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: any, init?: any) => {
    const u = new URL(String(input));
    asked.push({ host: u.host, path: u.pathname.replace(/^\/v[\d.]+\//, ''), auth: init?.headers?.Authorization ?? null, body: init?.body ? JSON.parse(init.body) : null });
    if (u.host === 'graph.instagram.com' && igDown)
      return new Response(JSON.stringify({ error: { message: '(#10) Cette personne n’est pas joignable', code: 10 } }), { status: 400, headers: { 'Content-Type': 'application/json' } });
    return new Response(JSON.stringify({ recipient_id: 'x', message_id: 'm' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  try {
    const r: any = await runDellal('send', { channel: 'instagram', externalId: 'igsid-1', text: 'Salam ! 12 900 DA.' }, ctx);
    assert.equal(r.via, 'instagram');
    assert.deepEqual(asked.map((x) => [x.host, x.path, x.auth]), [['graph.instagram.com', 'me/messages', 'Bearer IGAA-SEND']]);
    assert.deepEqual(asked[0].body, { recipient: { id: 'igsid-1' }, message: { text: 'Salam ! 12 900 DA.' } });
    // Instagram's login refuses: the Page answers (someone with a role on the app)
    asked.length = 0;
    igDown = true;
    await runDellal('send', { channel: 'instagram', externalId: 'igsid-1', text: 'Wakha' }, ctx);
    assert.deepEqual(asked.map((x) => [x.host, x.path]), [['graph.instagram.com', 'me/messages'], ['graph.facebook.com', 'me/messages']]);
    // Messenger: the Page only
    asked.length = 0;
    await runDellal('send', { channel: 'messenger', externalId: 'psid-1', text: 'Salam' }, ctx);
    assert.deepEqual(asked.map((x) => x.host), ['graph.facebook.com']);
    // no Page and the login refuses: the login's reason is said
    await db.query(`DELETE FROM settings WHERE key = 'secret_dellal_page_token'`);
    await assert.rejects(runDellal('send', { channel: 'instagram', externalId: 'igsid-1', text: 'Wakha' }, ctx), /joignable/);
    // a Unified login key (newer Meta apps): Facebook's address, as the Instagram account itself
    igDown = false;
    asked.length = 0;
    await setRaw(db, 'dellal', { ...(await getRaw<any>(db, 'dellal', {})), igLoginKind: 'unified', instagramLoginId: '178555' });
    const u: any = await runDellal('send', { channel: 'instagram', externalId: 'igsid-2', text: 'Salam' }, ctx);
    assert.equal(u.via, 'unified');
    assert.deepEqual(asked.map((x) => [x.host, x.path, x.auth]), [['graph.facebook.com', '178555/messages', 'Bearer IGAA-SEND']]);
  } finally {
    globalThis.fetch = real;
    await db.query(`DELETE FROM settings WHERE key IN ('secret_dellal_ig_token', 'secret_dellal_page_token')`);
    await setRaw(db, 'dellal', { ...(await getRaw<any>(db, 'dellal', {})), igLoginKind: '', instagramLoginId: '' });
  }
});

test('a graph.facebook.com key’s Instagram accounts: the ones a business key was given, else each Page’s; refused: Meta’s own reason', async () => {
  const real = globalThis.fetch;
  const asked: string[] = [];
  const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  globalThis.fetch = (async (input: any) => {
    const u = new URL(String(input));
    const path = u.pathname.replace(/^\/v[\d.]+\//, '');
    const key = u.searchParams.get('access_token');
    asked.push(`${u.host} ${path}`);
    if (path === 'me/assigned_instagram_accounts')
      return key === 'EAA-SUAT' ? reply({ data: [{ id: '178001', username: 'other' }, { id: '178555', username: 'babyjoy_dz' }] }) : key === 'EAA-PERSON' ? reply({ data: [] }) : reply({ error: { message: 'Invalid OAuth access token', code: 190 } }, 400);
    if (path === 'me/accounts') return key === 'EAA-PERSON' ? reply({ data: [{ id: '9002', access_token: 'PAGE', instagram_business_account: { id: '178002', username: 'bebe.dz' } }, { id: '9003', access_token: 'P3' }] }) : reply({ error: { message: 'Invalid OAuth access token', code: 190 } }, 400);
    return reply({ success: true });
  }) as typeof fetch;
  try {
    assert.deepEqual((await uniAccounts('EAA-SUAT')).map((x) => x.id), ['178001', '178555']);
    assert.equal(asked[0], 'graph.facebook.com me/assigned_instagram_accounts');
    const person = await uniAccounts('EAA-PERSON');
    assert.deepEqual(person.map((x) => [x.id, x.username, x.page.id]), [['178002', 'bebe.dz', '9002']]);
    await assert.rejects(uniAccounts('EAA-NOTHING'), /Invalid OAuth|refusé/);
  } finally {
    globalThis.fetch = real;
  }
});

test('safety net with Instagram’s own login: Instagram’s chats are read at its own address, with its key', async () => {
  const now = Date.now();
  const iso = (ago: number) => new Date(now - ago).toISOString().replace('.000Z', '+0000');
  const asked: string[] = [];
  const real = globalThis.fetch;
  const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  globalThis.fetch = (async (input: any) => {
    const u = new URL(String(input));
    const path = u.pathname.replace(/^\/v[\d.]+\//, '');
    asked.push(`${u.host} ${path} ${u.searchParams.get('access_token')}`);
    if (path === 'page-7/conversations') return reply({ data: [] });
    if (path === 'me/conversations' || path === '178555/conversations') return reply({ data: [{ id: 'q1', updated_time: iso(20_000) }] });
    if (path === 'q1') return reply({ messages: { data: [{ id: 'aWdf-q', created_time: iso(20_000), from: { id: 'igsid-q', username: 'meriem' }, to: { data: [{ id: '178555' }] }, message: 'ch7al ?' }] } });
    return reply({ error: { message: `unexpected ${path}` } });
  }) as typeof fetch;
  try {
    const r = await catchUpMeta({ token: 'PAGE', pageId: 'page-7', igId: '178000', igToken: 'IGAA-NET', igKind: 'ig', igLoginId: '178555', since: now - 30 * 60_000 }, { pauseMs: 0 });
    assert.deepEqual(r.errors, []);
    assert.deepEqual(r.messages.map((m) => [m.channel, m.externalId, m.text]), [['instagram', 'igsid-q', 'ch7al ?']]);
    assert.deepEqual(asked, ['graph.facebook.com page-7/conversations PAGE', 'graph.instagram.com me/conversations IGAA-NET', 'graph.instagram.com q1 IGAA-NET']);
    // a Unified login key: Facebook's address, the Instagram account's own inbox
    asked.length = 0;
    const u = await catchUpMeta({ token: 'PAGE', pageId: 'page-7', igId: '178000', igToken: 'EAA-NET', igKind: 'unified', igLoginId: '178555', since: now - 30 * 60_000 }, { pauseMs: 0 });
    assert.deepEqual(u.errors, []);
    assert.deepEqual(asked, ['graph.facebook.com page-7/conversations PAGE', 'graph.facebook.com 178555/conversations EAA-NET', 'graph.facebook.com q1 EAA-NET']);
  } finally {
    globalThis.fetch = real;
  }
});

test('Meta’s window: within 24 hours of the customer’s last message the shop answers; after 24 hours nobody, not even a person; Dellal waits', async () => {
  const sent: any[] = [];
  const admin = await as(EMAILS.admin, fakeServer([], sent));
  await call('dellal.receive', admin, { channel: 'messenger', externalId: 'psid-window', name: 'Samir', text: 'Salam, ch7al?' });
  const id = Number((await db.query(`SELECT id FROM conversations WHERE external_id = 'psid-window'`))[0].id);
  const ago = (when: string) => db.query(`UPDATE conversations SET last_customer_at = now() - $2::interval WHERE id = $1`, [id, when]);

  // within 24 hours: a normal answer, without any message tag
  sent.length = 0;
  await ago('1 hour');
  await call('dellal.reply', admin, { id, body: 'Salam Samir, 2 900 DA.' });
  assert.equal(sent.length, 1);
  assert.equal(sent.at(-1).tag, undefined);
  // after 24 hours: nothing goes, and the person is told why
  await ago('2 days');
  const before = sent.length;
  await assert.rejects(call('dellal.reply', admin, { id, body: 'Mazal disponible, nb3tholek?' }), /24 heures/);
  assert.equal(sent.length, before);
  // given back to Dellal 2 days after the customer's last message: it waits for the customer instead of answering
  await db.query(`INSERT INTO conv_messages (conversation_id, role, body) VALUES ($1, 'customer', 'mazal?')`, [id]);
  await ago('2 days');
  const r: any = await call('dellal.setMode', admin, { id, mode: 'ai' });
  assert.equal(r.answered, false);
  assert.equal(sent.length, before);
});

test('an answer reaches Meta as a plain answer (Messenger and Instagram): no message tag ever goes out', async () => {
  const ctx = await as(EMAILS.admin);
  await setRaw(db, 'secret_dellal_page_token', 'PAGE-SEND');
  const asked: any[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: any, init?: any) => {
    asked.push({ host: new URL(String(input)).host, body: init?.body ? JSON.parse(init.body) : null });
    return new Response(JSON.stringify({ recipient_id: 'x', message_id: 'm' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  try {
    await runDellal('send', { channel: 'messenger', externalId: 'psid-1', text: 'Salam' }, ctx);
    assert.deepEqual(asked.at(-1).body, { recipient: { id: 'psid-1' }, messaging_type: 'RESPONSE', message: { text: 'Salam' } });
    await setRaw(db, 'secret_dellal_ig_token', 'IGAA-SEND');
    await runDellal('send', { channel: 'instagram', externalId: 'igsid-1', text: 'Wakha' }, ctx);
    assert.deepEqual([asked.at(-1).host, asked.at(-1).body], ['graph.instagram.com', { recipient: { id: 'igsid-1' }, message: { text: 'Wakha' } }]);
  } finally {
    globalThis.fetch = real;
    await db.query(`DELETE FROM settings WHERE key IN ('secret_dellal_ig_token', 'secret_dellal_page_token')`);
  }
});

test('Messenger: an edited message takes its new text (the first one kept), a reaction lands on the message it was sent to', async () => {
  const sent: any[] = [];
  const server = fakeServer([], sent);
  server.dellal = async (action, args) => (action === 'send' ? (sent.push(args), { ok: true, messageId: 'm_out_1' }) : { content: [{ type: 'text', text: 'OK' }], stop_reason: 'end_turn' });
  const sys = await as(EMAILS.admin, server);
  const r: any = await call('dellal.receive', sys, { channel: 'messenger', externalId: 'psid-edit', text: 'vous livrez à Ouargla ?', messageId: 'm_in_1' });
  // the webhook shapes
  const edits = parseMetaEdits({ object: 'page', entry: [{ id: 'p1', messaging: [{ sender: { id: 'psid-edit' }, recipient: { id: 'p1' }, message_edit: { mid: 'm_in_1', text: 'vous livrez à Tamanrasset ?', num_edit: 1 } }] }] });
  assert.deepEqual(edits, [{ channel: 'messenger', externalId: 'psid-edit', messageId: 'm_in_1', text: 'vous livrez à Tamanrasset ?' }]);
  const e: any = await call('dellal.edited', sys, edits[0]);
  assert.equal(e.conversationId, r.conversationId);
  assert.equal(e.unanswered, true);
  const row = (await db.query(`SELECT body, meta FROM conv_messages WHERE external_id = 'm_in_1'`))[0];
  assert.equal(row.body, 'vous livrez à Tamanrasset ?');
  assert.equal(row.meta.edited.before, 'vous livrez à Ouargla ?');
  // the team answers: the message id Meta gives back is kept, and the customer's ❤️ finds it
  await call('dellal.reply', sys, { id: r.conversationId, body: 'Oui, 1400 DA' });
  const reacts = parseMetaReactions({ object: 'page', entry: [{ id: 'p1', messaging: [{ sender: { id: 'psid-edit' }, reaction: { mid: 'm_out_1', action: 'react', reaction: 'love', emoji: '❤️' } }] }] });
  assert.equal(reacts[0].emoji, '❤️');
  await call('dellal.reacted', sys, reacts[0]);
  assert.equal((await db.query(`SELECT meta FROM conv_messages WHERE external_id = 'm_out_1'`))[0].meta.reaction.emoji, '❤️');
  const off = parseMetaReactions({ object: 'page', entry: [{ messaging: [{ sender: { id: 'psid-edit' }, reaction: { mid: 'm_out_1', action: 'unreact' } }] }] });
  assert.equal(off[0].emoji, null);
  await call('dellal.reacted', sys, off[0]);
  assert.equal((await db.query(`SELECT meta FROM conv_messages WHERE external_id = 'm_out_1'`))[0].meta?.reaction, undefined);
  // an edit of a message nobody knows: nothing
  assert.equal(await call('dellal.edited', sys, { ...edits[0], messageId: 'nope' }), null);
});

test('a reply written outside Pilotix (Meta Business Suite) shows in the chat at once and Dellal stops; Pilotix’s own copies and the Page’s automatic reply never stop it', async () => {
  const admin = await as(EMAILS.admin);
  const g: any = await call('dellal.settings.get', admin, {});
  await call('dellal.settings.save', admin, { ...g.settings, enabled: true, nightReplies: true, secrets: { ai: 'sk-ant-test-1234567890' } });
  const asked: any[] = [];
  const sent: any[] = [];
  const server = fakeServer([], sent);
  server.dellal = async (action, args) =>
    action === 'send' ? (sent.push(args), { ok: true, messageId: `m_out_${sent.length}` }) : action === 'complete' ? (asked.push(args), { content: [{ type: 'text', text: 'Mrahba 😊' }], stop_reason: 'end_turn' }) : { ok: true };
  const sys = await as(EMAILS.admin, server);
  // the webhook's shapes: Messenger's « message_echoes », Instagram's echo inside « messages » (the customer is the one the Page wrote to)
  const echo = (o: { mid: string; text?: string; app?: string | number; ts?: number; att?: any; obj?: string; self?: boolean }) => ({
    object: o.obj ?? 'page',
    entry: [
      {
        id: 'p1',
        messaging: [
          {
            sender: { id: 'p1' },
            recipient: { id: 'psid-out' },
            timestamp: o.ts ?? Date.now(),
            message: { is_echo: true, mid: o.mid, ...(o.app !== undefined ? { app_id: o.app } : {}), ...(o.text ? { text: o.text } : {}), ...(o.att ? { attachments: [o.att] } : {}), ...(o.self ? { is_self: true } : {}) },
          },
        ],
      },
    ],
  });
  const fb = parseMetaEchoes(echo({ mid: 'e1', text: 'Ih khti, kayna ✅', app: 263902037430900, ts: 1765440000000 }), ['999']);
  assert.deepEqual(fb, [{ channel: 'messenger', externalId: 'psid-out', accountId: 'p1', messageId: 'e1', appId: '263902037430900', text: 'Ih khti, kayna ✅', media: false, at: new Date(1765440000000).toISOString() }]);
  assert.deepEqual(parseMetaEchoes(echo({ mid: 'e2', text: 'x', app: '999' }), ['999']), [], 'Pilotix’s own app: its own copy');
  assert.deepEqual(parseMetaWebhook(echo({ mid: 'e3', text: 'x', app: 1 })), [], 'never taken as the customer’s message');
  assert.deepEqual(parseMetaEchoes(echo({ mid: 'e4', text: 'note', obj: 'instagram', self: true })), [], 'an Instagram account writing to itself');
  assert.deepEqual(parseMetaEchoes({ object: 'page', entry: [{ messaging: [{ sender: { id: 'psid-out' }, recipient: { id: 'p1' }, message: { mid: 'c1', text: 'salam' } }] }] }), [], 'a customer’s message is no echo');
  const ig = parseMetaEchoes(echo({ mid: 'e5', obj: 'instagram', att: { type: 'image', payload: { url: 'https://scontent.cdninstagram.com/x.jpg' } } }));
  assert.deepEqual([ig[0].channel, ig[0].appId, ig[0].text, ig[0].media], ['instagram', null, '[photo envoyée]', true]);

  // a chat Pilotix does not have: nothing (only the chats it already has are kept in step)
  assert.deepEqual(await call('dellal.outside', sys, { ...fb[0], externalId: 'psid-nobody' }), { skipped: 'Conversation inconnue de Pilotix' });
  const who = { channel: 'messenger' as const, externalId: 'psid-out' };
  const r: any = await call('dellal.receive', sys, { ...who, text: 'Salam, la poussette kayna f l bleu ?', messageId: 'c_in_1' });
  const conv = async () => (await db.query('SELECT mode, unread, last_preview FROM conversations WHERE id = $1', [r.conversationId]))[0];
  // a message Pilotix sent (Dellal, the team): Meta's copy of it is no reply from outside — by its id, or by its words
  // (Instagram's copies name no app; a long answer goes in pieces: one piece is part of it)
  const long = `${'Ih kayna f l bleu w f l gris. '.repeat(40)}Mnin nti ?`;
  await db.query(`INSERT INTO conv_messages (conversation_id, role, body, external_id) VALUES ($1,'agent',$2,'m_dellal_1'), ($1,'agent',$3,NULL)`, [r.conversationId, 'Wa alikoum salam 😊 Ih kayna ✅ Mnin nti ?', long]);
  assert.deepEqual(await call('dellal.outside', sys, { ...who, messageId: 'm_dellal_1', text: 'Wa alikoum salam 😊 Ih kayna ✅ Mnin nti ?' }), { skipped: 'Déjà dans la conversation' });
  assert.deepEqual(await call('dellal.outside', sys, { ...who, messageId: 'other-id', text: 'Wa alikoum salam 😊  Ih kayna ✅\nMnin nti ?' }), { skipped: 'Envoyé par Pilotix' });
  assert.deepEqual(await call('dellal.outside', sys, { ...who, messageId: 'piece-2', text: long.slice(1000) }), { skipped: 'Envoyé par Pilotix' });
  // a photo whose app Meta does not name: it could be Dellal's own photos, left out
  assert.deepEqual(await call('dellal.outside', sys, { ...who, messageId: 'ph1', text: '[photo envoyée]', media: true }), { skipped: 'Photo sans application connue' });
  assert.equal((await conv()).mode, 'ai');

  // the Page's automatic reply (Meta Business Suite's instant reply) 2 seconds after the customer's message: shown, Dellal goes on
  const auto: any = await call('dellal.outside', sys, { ...who, messageId: 'auto1', appId: '263902037430900', text: 'Merci pour votre message, on vous répond vite !', at: new Date(Date.now() + 2000).toISOString() });
  assert.equal(auto.paused, false);
  assert.equal((await conv()).mode, 'ai');
  assert.deepEqual((await db.query(`SELECT meta FROM conv_messages WHERE external_id = 'auto1'`))[0].meta.outside, { from: 'facebook', auto: true, app: '263902037430900' });
  // Dellal still answers; the automatic reply is a note on the customer's words, never Dellal's own answer to repeat
  await db.query(`DELETE FROM conv_messages WHERE conversation_id = $1 AND external_id IS NULL AND role = 'agent'`, [r.conversationId]);
  await db.query(`DELETE FROM conv_messages WHERE external_id = 'm_dellal_1'`);
  const ans: any = await call('dellal.answer', sys, { id: r.conversationId });
  assert.ok(ans.reply, 'Dellal answered');
  const read = JSON.stringify(asked[asked.length - 1]?.messages ?? '');
  assert.match(read, /la page a envoyé au client ce message automatique : « Merci pour votre message, on vous répond vite ! »/);

  // a person of the shop answers from Meta Business Suite a minute later: shown at once on the open screens, Dellal stops
  events.length = 0;
  const human: any = await call('dellal.outside', sys, { ...who, messageId: 'h1', appId: '263902037430900', text: 'Ih khti, tkhalssi ghir ki testalmi 😊', at: new Date(Date.now() + 60_000).toISOString() });
  assert.equal(human.paused, true);
  assert.deepEqual(Object.values(await conv()), ['human', 0, 'Ih khti, tkhalssi ghir ki testalmi 😊']);
  const row = (await db.query(`SELECT role, user_id, meta FROM conv_messages WHERE external_id = 'h1'`))[0];
  assert.deepEqual([row.role, row.user_id, row.meta.outside], ['staff', null, { from: 'facebook', app: '263902037430900' }]);
  assert.ok(events.some((e: any) => e?.type === 'chat' && e?.data?.dellal === r.conversationId), 'the open screens refresh at once');
  // the screen gets it with its line « Envoyé depuis Facebook »
  const shown: any = await call('dellal.conversation', admin, { id: r.conversationId });
  assert.deepEqual(shown.messages.filter((m: any) => m.meta?.outside).map((m: any) => [m.role, m.userName, !!m.meta.outside.auto]), [
    ['staff', null, true],
    ['staff', null, false],
  ]);
  // Meta sends the same copy again: never twice
  assert.deepEqual(await call('dellal.outside', sys, { ...who, messageId: 'h1', appId: '263902037430900', text: 'Ih khti, tkhalssi ghir ki testalmi 😊' }), { skipped: 'Déjà dans la conversation' });
  // the customer writes again: Dellal stays quiet, the person who answered goes on (« Rendre à Dellal » gives it back)
  const before = asked.length;
  await call('dellal.receive', sys, { ...who, text: 'Ok merci, men Oran', messageId: 'c_in_2' });
  const quiet: any = await call('dellal.answer', sys, { id: r.conversationId });
  assert.deepEqual([quiet.reply, quiet.skipped, asked.length], [null, 'Une personne a repris la conversation', before]);
  await call('dellal.settings.save', admin, { ...g.settings, secrets: {} });
});

test('Instagram: a message the customer unsends loses its words, photos and preview; Dellal answers none of it', async () => {
  const admin = await as(EMAILS.admin);
  const g: any = await call('dellal.settings.get', admin, {});
  await call('dellal.settings.save', admin, { ...g.settings, enabled: true, nightReplies: true, secrets: { ai: 'sk-ant-test-1234567890' } });
  const asked: any[] = [];
  const sent: any[] = [];
  const server = fakeServer([], sent);
  server.dellal = async (action, args) =>
    action === 'send' ? (sent.push(args), { ok: true, messageId: `ig_out_${sent.length}` }) : action === 'complete' ? (asked.push(args), { content: [{ type: 'text', text: 'Mrahba bik 👋' }], stop_reason: 'end_turn' }) : { ok: false, error: 'media' };
  const sys = await as(EMAILS.admin, server);
  const who = { channel: 'instagram' as const, externalId: 'igsid-unsend', accountId: 'ig-acc' };
  const r: any = await call('dellal.receive', sys, { ...who, text: 'Karim, Blida, la poussette rouge', messageId: 'ig_in_1' });
  // two photos sent together: one message for Meta (ids mid, mid#2 here)
  for (const [id, url] of [['ig_in_2', 'https://scontent.cdninstagram.com/a.jpg'], ['ig_in_2#2', 'https://scontent.cdninstagram.com/b.jpg']])
    await call('dellal.receive', sys, { ...who, text: '[photo envoyée]', messageId: id, media: { kind: 'image', url } });
  // the webhook's shape: an unsend is never taken as a new message
  const hook = (mid: string) => ({ object: 'instagram', entry: [{ id: 'ig-acc', time: 1, messaging: [{ sender: { id: 'igsid-unsend' }, recipient: { id: 'ig-acc' }, timestamp: 1, message: { mid, is_deleted: true } }] }] });
  assert.deepEqual(parseMetaWebhook(hook('ig_in_1')), []);
  assert.deepEqual(parseMetaUnsends(hook('ig_in_1')), [{ channel: 'instagram', externalId: 'igsid-unsend', messageId: 'ig_in_1' }]);
  assert.deepEqual(parseMetaUnsends({ object: 'instagram', entry: [{ messaging: [{ sender: { id: 'x' }, message: { mid: 'm', text: 'salam' } }] }] }), [], 'a plain message is no unsend');
  // the photos go together; the list stops showing them
  const u: any = await call('dellal.unsent', sys, parseMetaUnsends(hook('ig_in_2'))[0]);
  assert.equal(u.conversationId, r.conversationId);
  assert.equal(u.messageIds.length, 2);
  assert.equal((await db.query('SELECT last_preview FROM conversations WHERE id = $1', [r.conversationId]))[0].last_preview, UNSENT_BODY);
  await call('dellal.unsent', sys, parseMetaUnsends(hook('ig_in_1'))[0]);
  const rows = await db.query(`SELECT body, meta FROM conv_messages WHERE conversation_id = $1 AND role = 'customer' ORDER BY id`, [r.conversationId]);
  assert.equal(rows.length, 3, 'the rows stay: a late copy of the same message is not taken again');
  for (const x of rows) {
    assert.equal(x.body, UNSENT_BODY);
    assert.deepEqual(Object.keys(x.meta), ['unsent'], 'no photo, voice note, first text or reaction left');
  }
  const all = JSON.stringify(await db.query('SELECT * FROM conv_messages WHERE conversation_id = $1', [r.conversationId]));
  assert.ok(!all.includes('poussette rouge') && !all.includes('cdninstagram'), 'their words and photos are gone');
  assert.equal(await call('dellal.receive', sys, { ...who, text: 'Karim, Blida, la poussette rouge', messageId: 'ig_in_1' }), null, 'Meta sends it again: not taken again');
  // nothing left to answer: Dellal stays quiet
  const out: any = await call('dellal.answer', sys, { id: r.conversationId });
  assert.deepEqual([out.reply, out.skipped, asked.length, sent.length], [null, 'Le client a retiré son message', 0, 0]);
  // twice, or a message nobody knows: nothing
  assert.equal(await call('dellal.unsent', sys, parseMetaUnsends(hook('ig_in_1'))[0]), null);
  assert.equal(await call('dellal.unsent', sys, { ...parseMetaUnsends(hook('ig_in_1'))[0], messageId: 'nope' }), null);
  // the customer writes again: Dellal answers, and reads that messages were taken back, never their words
  await call('dellal.receive', sys, { ...who, text: 'salam', messageId: 'ig_in_3' });
  await call('dellal.answer', sys, { id: r.conversationId });
  const read = asked.map((a) => JSON.stringify(a.messages ?? '')).find((s) => s.includes('salam')) ?? '';
  assert.match(read, /le client a retiré ce message/);
  assert.doesNotMatch(read, /poussette rouge|cdninstagram/);
  await call('dellal.settings.save', admin, { ...g.settings, secrets: {} });
});

test('ad account webhooks: a rejected ad warns in Co-Pilot until Meta says it runs again', async () => {
  const admin = await as(EMAILS.admin);
  await db.query('DELETE FROM ad_issues'); // the demo's own
  const hook = (field: string, value: object) => parseMetaAdIssues({ object: 'ad_account', entry: [{ id: 'act_777', time: 1, changes: [{ field, value }] }] });
  const bad = hook('in_process_ad_objects', { id: '9990001', level: 'AD', status_name: 'DISAPPROVED' });
  assert.deepEqual(bad, [{ accountId: '777', objectId: '9990001', level: 'AD', kind: 'rejected', code: null, summary: null, message: null }]);
  await call('ads.issue', admin, bad[0]);
  await call('ads.issue', admin, hook('with_issues_ad_objects', { id: '9990002', level: 'ADSET', error_code: '1815', error_summary: 'Payment issue' })[0]);
  let d: any = await call('stats.doctor', admin, {});
  let it = d.items.find((x: any) => x.id === 'adIssues');
  assert.equal(it.level, 'bad');
  assert.deepEqual(it.params, { count: 2, rejected: 1 });
  assert.ok(it.list.some((l: any) => /Payment issue/.test(l.label)));
  await call('ads.issue', admin, hook('in_process_ad_objects', { id: '9990001', level: 'AD', status_name: 'ACTIVE' })[0]);
  await call('ads.issue', admin, hook('in_process_ad_objects', { id: '9990002', level: 'ADSET', status_name: 'ACTIVE' })[0]);
  d = await call('stats.doctor', admin, {});
  it = d.items.find((x: any) => x.id === 'adIssues');
  assert.equal(it.level, 'ok');
});

test('a chat that came from a « send message » ad stays open 7 days (Meta); a click without words opens it at the next message; Meta’s refusal ends it', async () => {
  const sent: any[] = [];
  const server = fakeServer([], sent);
  const admin = await as(EMAILS.admin, server);
  const row = async (ext: string) => (await db.query(`SELECT id, ad_window_until, ad_click_at FROM conversations WHERE external_id = $1`, [ext]))[0];
  // the first message carries the ad
  await call('dellal.receive', admin, { channel: 'messenger', externalId: 'psid-ad', name: 'Lina', text: 'Salam, ch7al?', source: 'pub 120210000090' });
  const ad = await row('psid-ad');
  const days = (Date.parse(new Date(ad.ad_window_until).toISOString()) - Date.now()) / 86_400_000;
  assert.ok(days > 6.9 && days < 7.1, `7 days, got ${days}`);
  // 2 days later: a normal answer still goes, with no label
  await db.query(`UPDATE conversations SET last_customer_at = now() - interval '2 days' WHERE id = $1`, [ad.id]);
  sent.length = 0;
  await call('dellal.reply', admin, { id: Number(ad.id), body: 'Mazal disponible 👍' });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].humanAgent, undefined);
  const view: any = await call('dellal.conversation', admin, { id: Number(ad.id) });
  assert.ok(view.conversation.adWindowUntil);
  assert.equal(view.humanAgent, false);
  // a chat that did not come from an ad: 24 hours, as before
  await call('dellal.receive', admin, { channel: 'messenger', externalId: 'psid-plain', text: 'Salam' });
  const plain = await row('psid-plain');
  assert.equal(plain.ad_window_until, null);
  // someone already in a conversation clicks an ad, no words yet: the 7 days start with their next message
  await call('dellal.referral', admin, { channel: 'messenger', externalId: 'psid-plain', source: 'pub 120210000091' });
  assert.ok((await row('psid-plain')).ad_click_at);
  assert.equal((await row('psid-plain')).ad_window_until, null);
  await call('dellal.receive', admin, { channel: 'messenger', externalId: 'psid-plain', text: 'Hadi ch7al?' });
  const clicked = await row('psid-plain');
  assert.ok(clicked.ad_window_until);
  assert.equal(clicked.ad_click_at, null);
  // WhatsApp has its own rule: an ad there opens nothing here
  await call('dellal.receive', admin, { channel: 'whatsapp', externalId: '213550998877', text: 'Salam', source: 'pub 120210000092' });
  assert.equal((await row('213550998877')).ad_window_until, null);
  // Meta gives « up to » 7 days: when it refuses the message, Pilotix stops counting on the ad's window
  server.dellal = async (action) => {
    if (action === 'send') throw new Error('Messenger : (#10) This message is sent outside of allowed window. Learn more about the new policy here');
    return { ok: true };
  };
  const refusing = await as(EMAILS.admin, server);
  const r: any = await call('dellal.reply', refusing, { id: Number(ad.id), body: 'Salam ?' });
  assert.equal(r.ok, false);
  assert.equal((await row('psid-ad')).ad_window_until, null);
  await assert.rejects(call('dellal.reply', refusing, { id: Number(ad.id), body: 'Salam ?' }), /24 heures/);
});

test('« human agent »: a person of the team answers for 7 days once Meta gave the permission (the control room’s switch); Dellal never', async () => {
  const sent: any[] = [];
  const admin = await as(EMAILS.admin, fakeServer([], sent));
  await call('dellal.receive', admin, { channel: 'instagram', externalId: 'igsid-human', text: 'Salam' });
  const id = Number((await db.query(`SELECT id FROM conversations WHERE external_id = 'igsid-human'`))[0].id);
  const ago = (when: string) => db.query(`UPDATE conversations SET last_customer_at = now() - $2::interval WHERE id = $1`, [id, when]);
  // the control room says Meta approved it
  const on: Ctx = { ...admin, t: { platform: { query: async (_sql: string, p?: unknown[]) => (p?.[0] === 'social_apps' ? [{ value: { meta: { humanAgent: true } } }] : []) } } as any };
  await ago('2 days');
  // off: 24 hours for everyone
  await assert.rejects(call('dellal.reply', admin, { id, body: 'Salam' }), /24 heures/);
  // on: the person's message goes with the label
  sent.length = 0;
  const tagged: any = await call('dellal.reply', on, { id, body: 'Salam, mazal t7ebi ?' });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].humanAgent, true);
  assert.equal(((await call('dellal.conversation', on, { id })) as any).humanAgent, true);
  // Pilot Message says under the message that it went with the tag (Meta App Review, owner's yes 12 Dec 2026)
  assert.equal(tagged.tag, 'HUMAN_AGENT');
  const lastStaff = async () => ((await call('dellal.conversation', on, { id })) as any).messages.filter((m: any) => m.role === 'staff').at(-1);
  assert.deepEqual((await lastStaff()).meta, { tag: 'HUMAN_AGENT' });
  // inside 24 hours a person's answer is a plain one, permission or not
  await ago('1 hour');
  const plain: any = await call('dellal.reply', on, { id, body: 'Wakha' });
  assert.equal(sent.at(-1).humanAgent, undefined);
  assert.equal(plain.tag, null);
  assert.equal((await lastStaff()).meta, null);
  // Dellal never uses it: given back 2 days after the customer's last message, it waits
  await db.query(`INSERT INTO conv_messages (conversation_id, role, body) VALUES ($1, 'customer', 'mazal?')`, [id]);
  await ago('2 days');
  const before = sent.length;
  const back: any = await call('dellal.setMode', on, { id, mode: 'ai' });
  assert.equal(back.answered, false);
  assert.equal(sent.length, before);
  // after 7 days: nobody
  await ago('8 days');
  await assert.rejects(call('dellal.reply', on, { id, body: 'Salam' }), /24 heures/);

  // what reaches Meta: its « human agent » label, on Messenger and on Instagram
  const ctx = await as(EMAILS.admin);
  await setRaw(db, 'secret_dellal_page_token', 'PAGE-SEND');
  const asked: any[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: any, init?: any) => {
    asked.push({ host: new URL(String(input)).host, body: init?.body ? JSON.parse(init.body) : null });
    return new Response(JSON.stringify({ recipient_id: 'x', message_id: 'm' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  try {
    await runDellal('send', { channel: 'messenger', externalId: 'psid-1', text: 'Salam', humanAgent: true }, ctx);
    assert.deepEqual(asked.at(-1).body, { recipient: { id: 'psid-1' }, messaging_type: 'MESSAGE_TAG', tag: 'HUMAN_AGENT', message: { text: 'Salam' } });
    await setRaw(db, 'secret_dellal_ig_token', 'IGAA-SEND');
    await runDellal('send', { channel: 'instagram', externalId: 'igsid-1', text: 'Wakha', humanAgent: true }, ctx);
    assert.deepEqual(asked.at(-1).body, { recipient: { id: 'igsid-1' }, messaging_type: 'MESSAGE_TAG', tag: 'HUMAN_AGENT', message: { text: 'Wakha' } });
  } finally {
    globalThis.fetch = real;
    await db.query(`DELETE FROM settings WHERE key IN ('secret_dellal_ig_token', 'secret_dellal_page_token')`);
  }
});

test('follow-ups: 2 at most (an ad gives no more), never at night, never after the window, none once the customer answers', async () => {
  const sent: any[] = [];
  // each answer of the AI says something new (the same follow-up twice is not sent: next test)
  let n = 0;
  const server = fakeServer([], sent);
  const base = server.dellal!;
  server.dellal = async (action, args, ctx) =>
    action === 'send' || action === 'ping' ? base(action, args, ctx) : { content: [{ type: 'text', text: `Mazal t7ab la poussette ? (${++n})` }], stop_reason: 'end_turn' };
  const admin = await as(EMAILS.admin, server);
  // the follow-ups' clock: today at noon in Algeria (they wait from 22:00 to 9:00)
  const noon = new Date();
  noon.setUTCHours(11, 0, 0, 0);
  const at12 = { ...admin, now: () => noon.getTime() };
  const g: any = await call('dellal.settings.get', admin, {});
  assert.equal(g.settings.followUps, 2, '2 follow-ups by default');
  // a shop that kept 3 from before: 2 all the same
  await call('dellal.settings.save', admin, { ...g.settings, enabled: true, followUpHours: 3, followUps: 3, secrets: { ai: 'sk-ant-test-followups' } });
  try {
    const r: any = await call('dellal.receive', admin, { channel: 'messenger', externalId: 'psid-fu', text: 'Salam, ch7al la poussette ?' });
    const id = Number(r.conversationId);
    await call('dellal.answer', admin, { id });
    const at = (customer: string, last: string) =>
      db.query(`UPDATE conversations SET last_customer_at = now() - $2::interval, last_message_at = now() - $3::interval WHERE id = $1`, [id, customer, last]);
    const count = async () => Number((await db.query(`SELECT follow_ups FROM conversations WHERE id = $1`, [id]))[0].follow_ups);
    const run = async (c: Ctx = at12) => (await call('dellal.followUps', c, {}), count());
    // 1 hour of silence: too early
    await at('1 hour', '1 hour');
    assert.equal(await run(), 0);
    // after the shop's 3 hours, but at night: it waits for 9:00
    await at('4 hours', '4 hours');
    const night: any = await call('dellal.followUps', { ...admin, now: () => noon.getTime() + 11.5 * 3_600_000 }, {}); // 23:30
    assert.deepEqual(night, { sent: 0, quiet: true });
    assert.equal(await run({ ...admin, now: () => noon.getTime() - 3.5 * 3_600_000 }), 0, '8:30: not yet'); // 08:30
    assert.equal(await run({ ...admin, now: () => noon.getTime() - 2 * 3_600_000 }), 1, '10:00: it goes'); // 10:00
    // not again right away
    assert.equal(await run(), 1);
    // the 2nd about 9 hours after the customer's last message
    await at('10 hours', '6 hours');
    assert.equal(await run(), 2);
    // no 3rd, even before the 24 hours end
    await at('22 hours', '12 hours');
    assert.equal(await run(), 2);
    // nothing once the 24 hours are over
    await db.query(`UPDATE conversations SET follow_ups = 0 WHERE id = $1`, [id]);
    await at('25 hours', '25 hours');
    assert.equal(await run(), 0);
    // a chat that came from an ad: its 2 inside the ad's days, then no more (no 3rd on day 3, no 4th on day 6)
    await db.query(`UPDATE conversations SET ad_window_until = now() + interval '6 days' WHERE id = $1`, [id]);
    assert.equal(await run(), 1);
    await at('34 hours', '3 hours');
    assert.equal(await run(), 2);
    await at('73 hours', '50 hours');
    assert.equal(await run(), 2);
    await at('145 hours', '70 hours');
    assert.equal(await run(), 2);
    // the shop chose 1 follow-up: one only
    await call('dellal.settings.save', admin, { ...g.settings, enabled: true, followUpHours: 3, followUps: 1, secrets: {} });
    await db.query(`UPDATE conversations SET follow_ups = 1, ad_window_until = NULL WHERE id = $1`, [id]);
    await at('10 hours', '6 hours');
    assert.equal(await run(), 1);
    // the customer answers: the count starts again
    await call('dellal.receive', admin, { channel: 'messenger', externalId: 'psid-fu', text: 'wah mazal' });
    assert.equal(await count(), 0);
  } finally {
    await db.query(`UPDATE settings SET value = value || '{"enabled":false,"followUps":2}'::jsonb WHERE key = 'dellal'`);
    await db.query(`DELETE FROM settings WHERE key = 'secret_dellal_ai_key'`);
  }
});

test('hard moments only (price fight, anger…): Claude thinks before it answers, with room; a calm message is answered without thinking first', async () => {
  const admin = await as(EMAILS.admin);
  const g: any = await call('dellal.settings.get', admin, {});
  await call('dellal.settings.save', admin, { ...g.settings, enabled: true, secrets: { ai: 'sk-ant-test-1234567890' } });
  const asked: any[] = [];
  const sent: any[] = [];
  const server: ServerHooks = {
    ...fakeServer([], sent),
    dellal: async (action, args: any) => {
      if (action === 'send') return sent.push(args), { ok: true };
      if (action === 'complete') asked.push(args);
      return { content: [{ type: 'text', text: 'مرحبا بيك' }], stop_reason: 'end_turn' };
    },
  };
  const sys = await as(EMAILS.admin, server);
  const r: any = await call('dellal.receive', sys, { channel: 'messenger', externalId: 'psid-think-1', accountId: 'page-1', text: 'Salam, 3andkoum poussette?', messageId: 'think_1' });
  await call('dellal.answer', sys, { id: r.conversationId });
  await call('dellal.receive', sys, { channel: 'messenger', externalId: 'psid-think-1', text: 'ghali bezzaf, dirli remise', messageId: 'think_2' });
  await call('dellal.answer', sys, { id: r.conversationId });
  // Dellal's answers (with its tools; the Darija check and the photo reading go without)
  const [calm, fight] = asked.filter((a) => a.tools?.length);
  assert.equal(calm.thinking, undefined, 'a calm message: the server sends it with no thinking first (noThinkingFirst)');
  assert.equal(calm.max_tokens, 1024);
  assert.deepEqual(fight.thinking, { type: 'adaptive' });
  assert.equal(fight.max_tokens, 8000);
  const metas = (await db.query(`SELECT meta FROM conv_messages WHERE conversation_id = $1 AND role = 'agent' ORDER BY id`, [r.conversationId])).map((m: any) => (typeof m.meta === 'string' ? JSON.parse(m.meta) : m.meta));
  assert.deepEqual(metas.map((m: any) => !!m.thinking), [false, true], 'each answer says whether Claude thought first');
});

test('Pilot Content on Facebook: a photo Pilotix keeps goes to the Page as a file (Facebook downloads nothing); another address goes as before', async () => {
  // 20 Nov 2026: Facebook's downloader, stopped by the site's challenge outside Algeria, could not take the photo (« 324 »)
  const ctx = await as(EMAILS.admin);
  await setRaw(db, 'secret_dellal_page_token', 'PAGE-POST');
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('the-stroller-photo')]);
  const key = 'a'.repeat(24);
  const id = Number((await db.query(`INSERT INTO cm_media (key, w, h, jpeg) VALUES ($1, 1080, 1080, $2) RETURNING id`, [key, jpeg.toString('base64')]))[0].id);
  const own = `https://pilotix.online/api/s/meta-review/lp/pic/${id}/${key}.jpg`;
  const asked: { path: string; form: FormData | null; json: any; type: string | null }[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: any, init?: any) => {
    const path = new URL(String(input)).pathname.replace(/^\/v[\d.]+\//, '');
    const form = init?.body instanceof FormData ? (init.body as FormData) : null;
    asked.push({ path, form, json: !form && init?.body ? JSON.parse(init.body) : null, type: init?.headers?.['Content-Type'] ?? null });
    const body = path.endsWith('/photos')
      ? { id: `ph-${asked.length}`, post_id: 'page-1_post-1' }
      : path.endsWith('/feed')
        ? { id: 'page-1_post-2' }
        : path.endsWith('/photo_stories')
          ? { post_id: 'page-1_story-1' }
          : { permalink_url: 'https://www.facebook.com/p/1' };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  try {
    // one photo: the file itself, with the words, published; no address for Facebook to download
    const r: any = await runDellal('planPublish', { channel: 'facebook', pageId: 'page-1', images: [own], caption: 'Salam' }, ctx);
    assert.equal(r.id, 'page-1_post-1');
    assert.equal(asked[0].path, 'page-1/photos');
    const form = asked[0].form;
    assert.ok(form, 'sent as a form');
    const file = form.get('source') as File;
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), jpeg);
    assert.equal(file.type, 'image/jpeg');
    assert.deepEqual([form.get('message'), form.get('published'), form.get('url')], ['Salam', 'true', null]);
    assert.equal(asked[0].type, null, 'fetch writes the form’s own Content-Type (with its boundary)');
    // several: each photo a file, unpublished, then one post that holds them
    asked.length = 0;
    await runDellal('planPublish', { channel: 'facebook', pageId: 'page-1', images: [own, own], caption: 'Deux' }, ctx);
    assert.deepEqual(asked.map((x) => [x.path, !!x.form]), [['page-1/photos', true], ['page-1/photos', true], ['page-1/feed', false], ['page-1_post-2', false]]);
    assert.deepEqual(asked.slice(0, 2).map((x) => [x.form!.get('published'), x.form!.get('message')]), [['false', null], ['false', null]]);
    assert.deepEqual(asked[2].json, { message: 'Deux', attached_media: [{ media_fbid: 'ph-1' }, { media_fbid: 'ph-2' }] });
    // a story's photo too
    asked.length = 0;
    const s: any = await runDellal('planPublish', { channel: 'facebook', pageId: 'page-1', images: [own], caption: '', story: true }, ctx);
    assert.equal(s.id, 'page-1_story-1');
    assert.deepEqual(asked.map((x) => [x.path, !!x.form]), [['page-1/photos', true], ['page-1/photo_stories', false]]);
    // not Pilotix's photo (another key, another address): Facebook downloads it from its address, as before
    asked.length = 0;
    const other = `https://pilotix.online/api/lp/pic/${id}/${'b'.repeat(24)}.jpg`;
    await runDellal('planPublish', { channel: 'facebook', pageId: 'page-1', images: [other], caption: 'X' }, ctx);
    assert.equal(asked[0].form, null);
    assert.deepEqual(asked[0].json, { url: other, message: 'X', published: true });
    assert.equal(asked[0].type, 'application/json');
    asked.length = 0;
    await runDellal('planPublish', { channel: 'facebook', pageId: 'page-1', images: ['https://cdn.example.com/p.jpg'], caption: 'Y' }, ctx);
    assert.deepEqual(asked[0].json, { url: 'https://cdn.example.com/p.jpg', message: 'Y', published: true });
  } finally {
    globalThis.fetch = real;
    await db.query(`DELETE FROM settings WHERE key = 'secret_dellal_page_token'`);
    await db.query(`DELETE FROM cm_media WHERE id = $1`, [id]);
  }
});

test('a Messenger or Instagram chat gets the customer’s name and photo from Meta: at once, then once a day at most (owner, 14 Dec 2026)', async () => {
  const asked: any[] = [];
  let answer: any = { name: 'Amina Benali', photo: 'https://lookaside.fbsbx.com/p/amina.jpg' };
  const server = fakeServer([], []);
  const ai = server.dellal;
  server.dellal = async (action, args, c) => (action === 'profile' ? (asked.push(args), answer) : ai!(action, args, c));
  const sys = await as(EMAILS.admin, server);
  const t0 = Date.parse('2026-12-14T10:00:00Z');
  const at = (h: number) => ({ ...sys, now: () => t0 + h * 3_600_000 });
  const row = async (id: number) => (await db.query(`SELECT customer_name, customer_photo FROM conversations WHERE id = $1`, [id]))[0];
  const r: any = await call('dellal.receive', sys, { channel: 'messenger', externalId: 'psid-name', accountId: 'page-1', text: 'Salam', messageId: 'nm_1' });
  assert.equal((await row(r.conversationId)).customer_name, null, 'Messenger brings no name');
  assert.deepEqual(await call('dellal.metaName', at(0), { id: r.conversationId }), { name: 'Amina Benali', photo: 'https://lookaside.fbsbx.com/p/amina.jpg' });
  assert.deepEqual(await row(r.conversationId), { customer_name: 'Amina Benali', customer_photo: 'https://lookaside.fbsbx.com/p/amina.jpg' });
  assert.deepEqual(asked, [{ channel: 'messenger', externalId: 'psid-name' }]);
  // it has its name and photo: not asked again the same day
  assert.deepEqual(await call('dellal.metaName', at(5), { id: r.conversationId }), { name: null, photo: null });
  assert.equal(asked.length, 1);
  // the next day: asked again, the photo is a new link (Meta's links expire); the name already there stays
  answer = { name: 'Amina B.', photo: 'https://lookaside.fbsbx.com/p/amina2.jpg' };
  assert.deepEqual(await call('dellal.metaName', at(25), { id: r.conversationId }), { name: null, photo: 'https://lookaside.fbsbx.com/p/amina2.jpg' });
  assert.deepEqual(await row(r.conversationId), { customer_name: 'Amina Benali', customer_photo: 'https://lookaside.fbsbx.com/p/amina2.jpg' });
  assert.equal(asked.length, 2);
  // Meta gives none: why comes back (the server writes it in its log); a new chat asks again at each of its first 3 messages
  answer = { name: null, photo: null, error: 'Instagram : no permission' };
  const s: any = await call('dellal.receive', sys, { channel: 'instagram', externalId: 'igsid-name', accountId: 'ig-1', text: 'ch7al ?', messageId: 'nm_2' });
  asked.length = 0;
  assert.deepEqual(await call('dellal.metaName', at(0), { id: s.conversationId }), { name: null, photo: null, error: 'Instagram : no permission' });
  assert.deepEqual(await call('dellal.metaName', at(1), { id: s.conversationId }), { name: null, photo: null, error: 'Instagram : no permission' });
  assert.equal(asked.length, 2, 'its first messages: asked each time');
  // an old chat with no name (4 customer messages): asked once a day, and it gets its name
  for (const n of [3, 4, 5]) await call('dellal.receive', sys, { channel: 'instagram', externalId: 'igsid-name', text: `w ${n}`, messageId: `nm_${n}` });
  asked.length = 0;
  answer = { name: 'Late', photo: null };
  assert.deepEqual(await call('dellal.metaName', at(2), { id: s.conversationId }), { name: null, photo: null });
  assert.equal(asked.length, 0, 'asked 1 hour ago: not again the same day');
  assert.deepEqual(await call('dellal.metaName', at(26), { id: s.conversationId }), { name: 'Late', photo: null });
  assert.equal(asked.length, 1, 'the next day: asked again');
  assert.equal((await row(s.conversationId)).customer_name, 'Late');
  // only an https link is kept as the photo
  answer = { name: null, photo: 'javascript:alert(1)' };
  assert.deepEqual(await call('dellal.metaName', at(60), { id: s.conversationId }), { name: null, photo: null });
  assert.equal((await row(s.conversationId)).customer_photo, null);
  // WhatsApp has the number and its own name: never asked
  asked.length = 0;
  const w: any = await call('dellal.receive', sys, { channel: 'whatsapp', externalId: '213550123456', text: 'Salam', messageId: 'nm_w' });
  assert.deepEqual(await call('dellal.metaName', sys, { id: w.conversationId }), { name: null, photo: null });
  assert.equal(asked.length, 0);
});

test('Meta’s user profile: Messenger’s first and last name and photo with the Page’s key; Instagram’s name, else its @username, and photo', async () => {
  const ctx = await as(EMAILS.admin);
  await setRaw(db, 'secret_dellal_page_token', 'PAGE-NAME');
  const asked: { url: string; auth: string | null }[] = [];
  let ig: any = { name: '', username: 'amina.dz' };
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: any, init?: any) => {
    const u = String(input);
    asked.push({ url: u.replace(/access_token=[^&]+/, 'access_token=K'), auth: init?.headers?.Authorization ?? null });
    const body = u.includes('psid-9') ? { first_name: 'Amina', last_name: 'Benali', id: 'psid-9', profile_pic: 'https://platform-lookaside.fbsbx.com/platform/profilepic/?psid=9' } : u.includes('igsid-9') ? ig : { error: { message: 'no such user', code: 100 } };
    return new Response(JSON.stringify(body), { status: body.error ? 400 : 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  try {
    assert.deepEqual(await runDellal('profile', { channel: 'messenger', externalId: 'psid-9' }, ctx), { name: 'Amina Benali', photo: 'https://platform-lookaside.fbsbx.com/platform/profilepic/?psid=9' });
    assert.deepEqual(asked.map((x) => x.url), ['https://graph.facebook.com/v21.0/psid-9?fields=first_name,last_name,profile_pic&access_token=K']);
    asked.length = 0;
    assert.deepEqual(await runDellal('profile', { channel: 'instagram', externalId: 'igsid-9' }, ctx), { name: '@amina.dz', photo: null });
    assert.match(asked[0].url, /igsid-9\?fields=name,username,profile_pic&/);
    ig = { name: 'Amina B', username: 'amina.dz', profile_pic: 'https://scontent.cdninstagram.com/v/amina.jpg' };
    assert.deepEqual(await runDellal('profile', { channel: 'instagram', externalId: 'igsid-9' }, ctx), { name: 'Amina B', photo: 'https://scontent.cdninstagram.com/v/amina.jpg' });
    // a photo that is not an https link is never given
    ig = { name: 'Amina B', profile_pic: 'javascript:alert(1)' };
    assert.deepEqual(await runDellal('profile', { channel: 'instagram', externalId: 'igsid-9' }, ctx), { name: 'Amina B', photo: null });
    // Meta refuses: no name, and why (the chat goes on)
    const no: any = await runDellal('profile', { channel: 'messenger', externalId: 'psid-0' }, ctx);
    assert.equal(no.name, null);
    assert.match(no.error, /no such user/);
    // WhatsApp, TikTok: nothing asked
    asked.length = 0;
    assert.deepEqual(await runDellal('profile', { channel: 'whatsapp', externalId: '213550123456' }, ctx), { name: null, photo: null });
    assert.equal(asked.length, 0);
  } finally {
    globalThis.fetch = real;
    await db.query(`DELETE FROM settings WHERE key = 'secret_dellal_page_token'`);
  }
});

test('Pilot Content’s numbers: the ones Meta shows on the post (Facebook: every comment, replies too; Instagram: its own like and comment counts)', async () => {
  const ctx = await as(EMAILS.admin);
  await setRaw(db, 'secret_dellal_page_token', 'PAGE-STATS');
  const asked: string[] = [];
  let igFields: any = { like_count: 9, comments_count: 4 };
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: any) => {
    const u = String(input).replace(/access_token=[^&]+/, 'access_token=K');
    asked.push(u);
    const ok = (body: any) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    if (u.includes('/fb-post-1/comments?filter=stream')) return ok({ data: [], summary: { total_count: 3 } });
    if (u.includes('/fb-post-1?fields=')) return ok({ shares: { count: 2 }, reactions: { data: [], summary: { total_count: 1 } }, comments: { data: [], summary: { total_count: 2 } } });
    if (u.includes('/fb-post-1/insights')) return ok({ data: [{ name: 'post_media_view', values: [{ value: 41 }] }, { name: 'post_total_media_view_unique', values: [{ value: 30 }] }] });
    if (u.includes('/ig-post-1/insights')) return ok({ data: ['views', 'reach', 'likes', 'comments', 'shares', 'saved'].map((name, k) => ({ name, values: [{ value: k + 1 }] })) });
    if (u.includes('/ig-post-1?fields=like_count,comments_count')) return ok(igFields);
    return new Response(JSON.stringify({ error: { message: 'unknown', code: 100 } }), { status: 400, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  try {
    const r: any = await runDellal('planStats', { items: [{ channel: 'facebook', id: 'fb-post-1', kind: 'post' }, { channel: 'instagram', id: 'ig-post-1', kind: 'post' }] }, ctx);
    const [fb, ig] = r.items;
    // Facebook: 1 reaction, 3 comments (the number under the post: replies and the Page's own too), views and reach
    assert.deepEqual([fb.likes, fb.comments, fb.shares, fb.views, fb.reach, fb.insights], [1, 3, 2, 41, 30, true]);
    assert.ok(asked.some((u) => u === 'https://graph.facebook.com/v25.0/fb-post-1/comments?filter=stream&summary=total_count&limit=0&access_token=K'));
    // Instagram: likes and comments as the app shows them now (insights' come later), the rest from insights
    assert.deepEqual([ig.likes, ig.comments, ig.views, ig.reach, ig.shares, ig.saves, ig.insights], [9, 4, 1, 2, 5, 6, true]);
    // a like count the owner hides: the insights' number stays
    igFields = { comments_count: 4 };
    const h: any = await runDellal('planStats', { items: [{ channel: 'instagram', id: 'ig-post-1', kind: 'post' }] }, ctx);
    assert.equal(h.items[0].likes, 3);
  } finally {
    globalThis.fetch = real;
    await db.query(`DELETE FROM settings WHERE key = 'secret_dellal_page_token'`);
  }
});

test('safety net: the Page’s own messages of the chats it reads, older than 2 minutes, each to its one customer', () => {
  const now = Date.now();
  const ago = (min: number) => new Date(now - min * 60_000).toISOString().replace('.000Z', '+0000');
  const to = (id: string) => ({ data: [{ id }] });
  const own = ownMessages(
    [
      {
        messages: {
          data: [
            { id: 'a4', created_time: ago(1), from: { id: 'page-1' }, to: to('u1'), message: 'Trop récent' },
            { id: 'a3', created_time: ago(5), from: { id: 'page-1' }, to: to('u1'), message: 'Rani hna khouya' },
            { id: 'a2', created_time: ago(6), from: { id: 'u1' }, to: to('page-1'), message: 'salam' },
            { id: 'a1', created_time: ago(7), from: { id: 'page-1' }, to: to('u1'), attachments: { data: [{ mime_type: 'image/jpeg' }] } },
            { id: 'a0', created_time: ago(90), from: { id: 'page-1' }, to: to('u1'), message: 'Trop vieux' },
          ],
        },
      },
    ],
    { platform: 'messenger', own: ['page-1'], since: now - 30 * 60_000, before: now - OWN_SETTLE_MS },
  );
  // just sent (maybe Pilotix's own, not saved yet): next run; no words; before `since`; the customer's own: left out
  assert.deepEqual(
    own.map((x) => [x.channel, x.externalId, x.messageId, x.text]),
    [['messenger', 'u1', 'a3', 'Rani hna khouya']],
  );
});

test('safety net: a reply written outside Pilotix that the webhook did not bring comes in and Dellal stops; Pilotix’s own words are not taken', async () => {
  const server = fakeServer([], []);
  const base = server.dellal!;
  let mine: any[] = [];
  server.dellal = async (action, args, ctx) => (action === 'catchUp' ? { messages: [], errors: [], mine } : base(action, args, ctx));
  const sys = await as(EMAILS.admin, server);
  const keep = await getRaw<any>(db, 'dellal', {});
  const keepToken = await getRaw<any>(db, 'secret_dellal_page_token', null);
  await setRaw(db, 'dellal', { ...keep, messengerPageId: 'page-out', instagramId: '' });
  await setRaw(db, 'secret_dellal_page_token', 'PAGE-OUT');
  const r: any = await call('dellal.receive', sys, { channel: 'messenger', externalId: 'psid-net-out', text: 'Salam, kayen l berceau ?', messageId: 'c_net_1' });
  const min = (n: number) => new Date(Date.now() - n * 60_000).toISOString();
  await db.query(`UPDATE conv_messages SET created_at = $2 WHERE conversation_id = $1`, [r.conversationId, min(10)]);
  await db.query(`UPDATE conversations SET last_customer_at = $2 WHERE id = $1`, [r.conversationId, min(10)]);
  await db.query(`INSERT INTO conv_messages (conversation_id, role, body, created_at) VALUES ($1, 'agent', 'Ih kayen 😊 Mnin nti ?', $2)`, [r.conversationId, min(9)]);
  mine = [
    // Dellal's own answer, read back from Meta: the same words Pilotix sent then
    { channel: 'messenger', externalId: 'psid-net-out', messageId: 'm_net_d', text: 'Ih kayen 😊 Mnin nti ?', at: min(9) },
    // the team, from Meta Business Suite
    { channel: 'messenger', externalId: 'psid-net-out', messageId: 'm_net_s', text: 'Rani nchouf m3ak khti', at: min(4) },
  ];
  const run: any = await call('dellal.catchUp', sys, {});
  assert.equal(run.outside, 1);
  const c = (await db.query(`SELECT mode, unread FROM conversations WHERE id = $1`, [r.conversationId]))[0];
  assert.deepEqual([c.mode, c.unread], ['human', 0], 'a person answered: Dellal stops');
  const rows = await db.query(`SELECT role, body, meta FROM conv_messages WHERE conversation_id = $1 AND meta ? 'outside'`, [r.conversationId]);
  assert.deepEqual(rows.map((x: any) => [x.role, x.body, x.meta.outside]), [['staff', 'Rani nchouf m3ak khti', { from: 'facebook' }]]);
  // read again: never twice
  assert.equal(((await call('dellal.catchUp', sys, {})) as any).outside, 0);
  await setRaw(db, 'dellal', keep);
  await setRaw(db, 'secret_dellal_page_token', keepToken);
});

test('old chats from Meta: each chat found by its customer, its last 20 messages read (oldest first); a refusal says which chat', async () => {
  const now = Date.now();
  const ago = (min: number) => new Date(now - min * 60_000).toISOString().replace('.000Z', '+0000');
  const asked: string[] = [];
  const real = globalThis.fetch;
  const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  let refuse = false;
  globalThis.fetch = (async (input: any) => {
    const url = new URL(String(input));
    const path = url.pathname.replace(/^\/v[\d.]+\//, '');
    const q = url.searchParams;
    asked.push(path.endsWith('/conversations') ? `${path}?${q.get('platform')}&user_id=${q.get('user_id')}` : `${path} ${q.get('fields')?.match(/limit\(\d+\)/)?.[0]}`);
    if (refuse) return reply({ error: { message: '(#10) refusé', code: 10 } }, 400);
    if (path === 'page-h/conversations') {
      const u = q.get('user_id');
      const chat = (id: string, who: string) => ({ id, participants: { data: [{ id: who }, { id: 'page-h' }] } });
      // Meta can answer the inbox's newest chats before (or instead of) this customer's own (Instagram, 11 Dec 2026)
      if (u === 'psid-h') return reply({ data: [chat('t_9', 'psid-other'), chat('t_1', 'psid-h')] });
      if (u === 'psid-wrong') return reply({ data: [chat('t_9', 'psid-other')] });
      if (u === 'psid-mixed') return reply({ data: [chat('t_m', 'psid-mixed')] });
      return reply({ data: [] });
    }
    // a chat whose messages are not all his or the shop's
    if (path === 't_m')
      return reply({
        messages: {
          data: [
            { id: 'x2', created_time: ago(50), from: { id: 'psid-other' }, message: 'machi howa' },
            { id: 'x1', created_time: ago(51), from: { id: 'psid-mixed' }, message: 'salam' },
          ],
        },
      });
    if (path === 't_1')
      return reply({
        messages: {
          data: [
            { id: 'm3', created_time: ago(60), from: { id: 'page-h' }, message: 'Rani hna khouya' },
            { id: 'm2', created_time: ago(61), from: { id: 'psid-h' }, attachments: { data: [{ mime_type: 'image/jpeg' }] } },
            { id: 'm1', created_time: ago(62), from: { id: 'psid-h' }, message: 'salam' },
          ],
        },
      });
    return reply({ error: { message: `unexpected ${path}` } }, 400);
  }) as typeof fetch;
  try {
    const chats = [
      { id: 1, channel: 'messenger' as const, externalId: 'psid-h' },
      { id: 2, channel: 'messenger' as const, externalId: 'psid-none' },
      { id: 3, channel: 'instagram' as const, externalId: 'igsid-x' },
      { id: 4, channel: 'messenger' as const, externalId: 'psid-wrong' },
      { id: 5, channel: 'messenger' as const, externalId: 'psid-mixed' },
    ];
    const r = await historyMeta({ token: 'T', pageId: 'page-h', igId: null, chats }, { pauseMs: 0 });
    assert.deepEqual([r.error, r.failedId], [null, null]);
    assert.deepEqual(
      r.chats.map((c) => [c.id, c.messages.map((m) => [m.messageId, m.mine, m.text, m.media])]),
      [
        [
          1,
          [
            ['m1', false, 'salam', false],
            ['m2', false, '[photo envoyée]', true],
            ['m3', true, 'Rani hna khouya', false],
          ],
        ],
        [2, []],
        // no Instagram account linked: nothing asked
        [3, []],
        // Meta answered someone else's chat only: nothing taken from it
        [4, []],
        // a message of someone else in it: not his chat, nothing taken
        [5, []],
      ],
    );
    // Meta gives a chat's last 20 messages only: 20 are asked; a chat he is not in is never read
    assert.deepEqual(asked, [
      'page-h/conversations?messenger&user_id=psid-h',
      't_1 limit(20)',
      'page-h/conversations?messenger&user_id=psid-none',
      'page-h/conversations?messenger&user_id=psid-wrong',
      'page-h/conversations?messenger&user_id=psid-mixed',
      't_m limit(20)',
    ]);
    refuse = true;
    const no = await historyMeta({ token: 'T', pageId: 'page-h', igId: null, chats }, { pauseMs: 0 });
    assert.deepEqual([no.chats.length, no.failedId], [0, 1]);
    assert.match(String(no.error), /^Messenger : .*refusé/);
  } finally {
    globalThis.fetch = real;
  }
});

test('old chats: what Meta keeps and Pilotix lacks goes in its place in time (the replies written outside Pilotix, a lost customer message), once; nothing else moves', async () => {
  const admin = await as(EMAILS.admin);
  const asked: any[] = [];
  let answer: (chats: any[]) => any = (chats) => ({ chats: chats.map((c: any) => ({ id: c.id, messages: [] })), error: null, failedId: null });
  const server = fakeServer([], []);
  const base = server.dellal!;
  server.dellal = async (action, args, ctx) => (action === 'history' ? (asked.push(args), answer((args as any).chats)) : base(action, args, ctx));
  const sys = await as(EMAILS.admin, server);
  const keep = await getRaw<any>(db, 'dellal', {});
  const keepToken = await getRaw<any>(db, 'secret_dellal_page_token', null);
  await setRaw(db, 'dellal', { ...keep, messengerPageId: 'page-old', instagramId: '' });
  await setRaw(db, 'secret_dellal_page_token', 'PAGE-OLD');
  await db.query(`DELETE FROM settings WHERE key = 'dellal_history'`);
  // a few chats per run (every 3 minutes on the server): run until done
  const all = async () => {
    for (let i = 0; i < 100; i++) {
      const run: any = await call('dellal.history', sys, {});
      if (run.done) return run;
    }
    throw new Error('never done');
  };
  // a chat of two days ago: the customer, Dellal's answer (its id kept)
  const r: any = await call('dellal.receive', sys, { channel: 'messenger', externalId: 'psid-old', text: 'Salam, ch7al la poussette ?', messageId: 'm_c1' });
  const cid = r.conversationId;
  const t = (min: number) => new Date(Date.now() - 2 * 86_400_000 + min * 60_000).toISOString();
  await db.query(`UPDATE conv_messages SET created_at = $2 WHERE conversation_id = $1`, [cid, t(0)]);
  await db.query(`INSERT INTO conv_messages (conversation_id, role, body, external_id, created_at) VALUES ($1, 'agent', 'Salam 😊 12 900 DA. Mnin nti ?', 'm_d1', $2)`, [cid, t(1)]);
  await db.query(`UPDATE conversations SET mode = 'ai', unread = 0, last_customer_at = $2, last_message_at = $3, last_preview = 'Salam 😊 12 900 DA. Mnin nti ?' WHERE id = $1`, [cid, t(0), t(1)]);
  answer = (chats) => ({
    chats: chats.map((c: any) => ({
      id: c.id,
      messages:
        c.externalId === 'psid-old'
          ? [
              // already here: the customer's (its id), Dellal's (its id)
              { messageId: 'm_c1', at: t(0), mine: false, text: 'Salam, ch7al la poussette ?', media: false },
              { messageId: 'm_d1', at: t(1), mine: true, text: 'Salam 😊 12 900 DA. Mnin nti ?', media: false },
              // Meta never sent it to the webhook
              { messageId: 'm_c2', at: t(2), mine: false, text: 'Men Oran', media: false },
              // the team, from Meta Business Suite: a text and a photo
              { messageId: 'm_s1', at: t(3), mine: true, text: 'Livraison l Oran 600 DA l dar 😊', media: false },
              { messageId: 'm_s2', at: t(4), mine: true, text: '[photo envoyée]', media: true },
              // the last 30 minutes are the webhook's and the safety net's
              { messageId: 'm_new', at: new Date().toISOString(), mine: true, text: 'Nsajjel ?', media: false },
            ]
          : [],
    })),
    error: null,
    failedId: null,
  });
  events.length = 0;
  const done: any = await all();
  assert.ok(done.chats >= 1);
  const shown: any = await call('dellal.conversation', admin, { id: cid });
  assert.deepEqual(
    shown.messages.map((m: any) => [m.role, m.body, m.meta?.outside ?? null]),
    [
      ['customer', 'Salam, ch7al la poussette ?', null],
      ['agent', 'Salam 😊 12 900 DA. Mnin nti ?', null],
      ['customer', 'Men Oran', null],
      ['staff', 'Livraison l Oran 600 DA l dar 😊', { from: 'facebook', history: true }],
      ['staff', '[photo envoyée]', { from: 'facebook', history: true }],
    ],
    'in their place in time, each once',
  );
  // nothing else moved: Dellal not stopped, nothing unread; the list shows the chat's newest message
  const c = (await db.query(`SELECT mode, unread, last_preview FROM conversations WHERE id = $1`, [cid]))[0];
  assert.deepEqual([c.mode, c.unread, c.last_preview], ['ai', 0, '[photo envoyée]']);
  assert.ok(events.some((e: any) => e?.type === 'chat' && e?.data?.dellal === cid), 'the open screens show them');
  // once done: nothing more is asked of Meta
  asked.length = 0;
  assert.equal(((await call('dellal.history', sys, {})) as any).skipped, 'Déjà fait');
  assert.equal(asked.length, 0);
  // read again from the start: never twice
  await db.query(`DELETE FROM settings WHERE key = 'dellal_history'`);
  await all();
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM conv_messages WHERE conversation_id = $1`, [cid]))[0].n, 5);
  // Meta refuses a chat twice in a row: it is passed, never stuck there
  await db.query(`DELETE FROM settings WHERE key = 'dellal_history'`);
  answer = (chats) => ({ chats: [], error: 'Messenger : (#10) refusé', failedId: chats[0].id });
  const r1: any = await call('dellal.history', sys, {});
  const r2: any = await call('dellal.history', sys, {});
  assert.deepEqual([r1.after, r1.error], [0, 'Messenger : (#10) refusé']);
  assert.equal(r2.after, r1.failedId);
  await db.query(`DELETE FROM settings WHERE key = 'dellal_history'`);
  await setRaw(db, 'dellal', keep);
  await setRaw(db, 'secret_dellal_page_token', keepToken);
});

test('database step 158: the old messages brought into Instagram chats leave (Meta gave other chats), each chat gets its own last message back, Instagram alone is read again; Messenger keeps them', async () => {
  const step = MIGRATIONS.find(([name]) => name === '158_instagram_history_cleanup')?.[1];
  assert.ok(step, 'the step is in the list');
  const chat = async (channel: string, ext: string, last: string, preview: string) =>
    Number((await db.query(`INSERT INTO conversations (channel, external_id, customer_name, mode, last_message_at, last_preview) VALUES ($1, $2, 'Client', 'ai', $3::timestamptz, $4) RETURNING id`, [channel, ext, last, preview]))[0].id);
  const add = (conv: number, role: string, body: string, at: string, meta: object = {}) =>
    db.query(`INSERT INTO conv_messages (conversation_id, role, body, meta, created_at) VALUES ($1, $2, $3, $4::jsonb, $5::timestamptz)`, [conv, role, body, JSON.stringify(meta), at]);
  const old = { from: 'instagram', history: true };
  // its last message came from another customer's chat (the list showed it)
  const a = await chat('instagram', 'ig-158-a', '2026-12-11T15:45:07Z', 'Salam, tu es toujours là ?');
  await add(a, 'customer', 'Chhal had l7aja ?', '2026-12-10T09:00:00Z');
  await add(a, 'agent', 'Rahi b 2 300 DA', '2026-12-10T09:00:05Z');
  await add(a, 'customer', 'Svp chhal livraison tlemcen', '2026-12-11T12:31:45Z', { history: true });
  await add(a, 'staff', 'Pour Tlemcen, la livraison coûte 950 DA', '2026-12-11T12:31:58Z', { outside: old });
  await add(a, 'staff', 'Salam, tu es toujours là ?', '2026-12-11T15:45:07Z', { outside: old });
  // its own newest message stays its last; a reply written on Instagram that came live stays
  const b = await chat('instagram', 'ig-158-b', '2026-12-11T20:30:00Z', 'Rani hna');
  await add(b, 'customer', 'Wach kayen ?', '2026-12-11T20:00:00Z');
  await add(b, 'staff', 'Pour Tlemcen, la livraison coûte 950 DA', '2026-12-11T12:31:58Z', { outside: old });
  await add(b, 'staff', 'Rani hna', '2026-12-11T20:30:00Z', { outside: { from: 'instagram' } });
  // Messenger's old messages were right: they stay
  const c = await chat('messenger', 'psid-158-c', '2026-12-11T12:00:00Z', 'Merci khouya');
  await add(c, 'customer', 'salam', '2026-12-11T11:00:00Z');
  await add(c, 'staff', 'Merci khouya', '2026-12-11T12:00:00Z', { outside: { from: 'facebook', history: true } });
  await setRaw(db, 'dellal_history', { after: 99999, done: true, chats: 3, added: 5, at: '2026-12-11T20:00:00Z', error: null, failedId: null });

  await pg.exec(step!);

  const words = async (conv: number) => (await db.query(`SELECT role, body FROM conv_messages WHERE conversation_id = $1 ORDER BY created_at, id`, [conv])).map((r: any) => `${r.role}: ${r.body}`);
  assert.deepEqual(await words(a), ['customer: Chhal had l7aja ?', 'agent: Rahi b 2 300 DA']);
  assert.deepEqual(await words(b), ['customer: Wach kayen ?', 'staff: Rani hna']);
  assert.deepEqual(await words(c), ['customer: salam', 'staff: Merci khouya']);
  const last = async (id: number) => {
    const r = (await db.query(`SELECT last_message_at, last_preview FROM conversations WHERE id = $1`, [id]))[0];
    return [new Date(r.last_message_at).toISOString(), r.last_preview];
  };
  assert.deepEqual(await last(a), ['2026-12-10T09:00:05.000Z', 'Rahi b 2 300 DA'], 'its own last message back in the list');
  assert.deepEqual(await last(b), ['2026-12-11T20:30:00.000Z', 'Rani hna']);
  assert.deepEqual(await last(c), ['2026-12-11T12:00:00.000Z', 'Merci khouya']);
  assert.deepEqual(await getRaw(db, 'dellal_history', null), { after: 0, done: false, chats: 0, added: 0, at: null, error: null, failedId: null, channels: ['instagram'] });

  // read again: Instagram's chats only, now checked by their customer (dellal-server › chatOf)
  const asked: any[] = [];
  const server = fakeServer([], []);
  const base = server.dellal!;
  server.dellal = async (action, args, ctx) => (action === 'history' ? (asked.push(...(args as any).chats), { chats: (args as any).chats.map((x: any) => ({ id: x.id, messages: [] })), error: null, failedId: null }) : base(action, args, ctx));
  const sys = await as(EMAILS.admin, server);
  const keep = await getRaw<any>(db, 'dellal', {});
  const keepToken = await getRaw<any>(db, 'secret_dellal_page_token', null);
  try {
    await setRaw(db, 'dellal', { ...keep, messengerPageId: 'page-158' });
    await setRaw(db, 'secret_dellal_page_token', 'PAGE-158');
    let run: any = null;
    for (let i = 0; i < 100 && !run?.done; i++) run = await call('dellal.history', sys, {});
    assert.equal(run.done, true);
    assert.ok(asked.length >= 2);
    assert.deepEqual([...new Set(asked.map((x) => x.channel))], ['instagram'], 'Messenger is not read again');
    assert.ok(asked.some((x) => x.id === a) && asked.some((x) => x.id === b));
    assert.deepEqual((await getRaw<any>(db, 'dellal_history', null)).channels, ['instagram']);
  } finally {
    await setRaw(db, 'dellal', keep);
    if (keepToken === null) await db.query(`DELETE FROM settings WHERE key = 'secret_dellal_page_token'`);
    else await setRaw(db, 'secret_dellal_page_token', keepToken);
  }
});

test('darija fix: one alphabet per message (a shop’s word only in the other alphabet is kept, the rule’s own form is used), never the same word twice', () => {
  // owner's report « Dellal: how she talks », 12 Dec 2026: « Pour le توصيل à Tébessa », « كاين كاين »
  const avoid = parseAvoid('livraison → التوصيل');
  const lat = 'Pour la livraison à Tébessa c’est 800 DA';
  assert.deepEqual(checkDarija(lat, { avoid }).map((i) => i.id), ['boutique:livraison']);
  assert.equal(fixDarija(lat, checkDarija(lat, { avoid }), avoid), lat, 'no Arabic word inside a Latin message');
  const ar = 'الكرسي بـ 8900 دج، و livraison لولاية تبسة بـ 800 دج، نبعثولك اليوم';
  assert.equal(fixDarija(ar, checkDarija(ar, { avoid }), avoid), 'الكرسي بـ 8900 دج، و التوصيل لولاية تبسة بـ 800 دج، نبعثولك اليوم', 'in an Arabic message the shop’s word goes in');
  // a rule with both forms: the message's own
  const mixed = 'Rani nab3atlek la photo دابا, tchoufha w goulili';
  assert.equal(fixDarija(mixed, checkDarija(mixed)), 'Rani nab3atlek la photo drok, tchoufha w goulili');
  // the word the rule gives is already just before: not written twice
  assert.equal(fixDarija('kayen famma le gris', checkDarija('kayen famma le gris')), 'kayen le gris');
  assert.equal(fixDarija('كاين فمّا الرمادي', checkDarija('كاين فمّا الرمادي')), 'كاين الرمادي');
});

test('darija corrector: a shop’s word only in the other alphabet is not sent to the AI; a rewrite that mixes the alphabets is not taken', async () => {
  const avoid = parseAvoid('livraison → التوصيل');
  const asked: string[] = [];
  const ai =
    (text: string): any =>
    async (req: any) => (asked.push(String(req.messages[0].content)), { content: [{ type: 'text', text }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } });
  const lat = 'Pour la livraison à Tébessa c’est 800 DA';
  const kept = await polishDarija(ai('Pour le التوصيل à Tébessa c’est 800 DA'), 'm', lat, { customer: '', avoid });
  assert.equal(asked.length, 0, 'the AI is not asked');
  assert.deepEqual([kept.text, kept.darija], [lat, null], 'nothing changed, nothing to report');
  // the AI wrote « دروك » in a Latin message: its rewrite is left, the safe fix in Latin letters goes
  const safe = await polishDarija(ai('D’accord, دروك nab3atlek la photo'), 'm', 'Wakha, daba nab3atlek la photo', { customer: '', avoid: [] });
  assert.equal(asked.length, 1);
  assert.match(asked[0], /N’ajoute jamais un mot en lettres arabes dans une phrase en lettres latines/);
  assert.equal(safe.text, 'd’accord, drok nab3atlek la photo');
  assert.equal(safe.darija?.rewritten, false);
  // a rewrite in the message's own letters is taken
  const good = await polishDarija(ai('Saha, drok nab3atlek la photo'), 'm', 'Wakha, daba nab3atlek la photo', { customer: '', avoid: [] });
  assert.deepEqual([good.text, good.darija?.rewritten], ['Saha, drok nab3atlek la photo', true]);
});

test('two messages seconds apart: the second run finds her answer after them and asks the AI nothing (no « prefill » refusal, 4 times on 11 Dec 2026)', async () => {
  const admin = await as(EMAILS.admin);
  const g: any = await call('dellal.settings.get', admin, {});
  await call('dellal.settings.save', admin, { ...g.settings, enabled: true, secrets: { ai: 'sk-ant-test-1234567890' } });
  const sent: any[] = [];
  const actions: string[] = [];
  const server = fakeServer([], sent);
  const base = server.dellal!;
  server.dellal = async (action, args, ctx) => (
    actions.push(action),
    action === 'send' || action === 'ping' ? base(action, args, ctx) : { content: [{ type: 'text', text: 'Mar7ba bikom, la poussette b 12 900 DA. Wach men couleur t7abou ?' }], stop_reason: 'end_turn' }
  );
  const sys = await as(EMAILS.admin, server);
  try {
    const who = { channel: 'messenger' as const, externalId: 'psid-twice' };
    const r: any = await call('dellal.receive', sys, { ...who, text: 'Salam', messageId: 'tw_1' });
    await call('dellal.receive', sys, { ...who, text: 'ch7al la poussette ?', messageId: 'tw_2' });
    const first: any = await call('dellal.answer', sys, { id: r.conversationId });
    assert.ok(first.reply);
    const before = actions.filter((a) => a !== 'send').length;
    const second: any = await call('dellal.answer', sys, { id: r.conversationId });
    assert.deepEqual([second.reply, second.skipped], [null, 'Déjà répondu']);
    assert.equal(actions.filter((a) => a !== 'send').length, before, 'the AI is not asked again');
    assert.equal(sent.length, 1, 'one answer for the customer');
    // the customer writes again: she answers
    await call('dellal.receive', sys, { ...who, text: 'gris', messageId: 'tw_3' });
    assert.ok(((await call('dellal.answer', sys, { id: r.conversationId })) as any).reply);
    assert.equal(sent.length, 2);
  } finally {
    await db.query(`UPDATE settings SET value = value || '{"enabled":false}'::jsonb WHERE key = 'dellal'`);
  }
});

test('her answer: plain text, no « khouya/khti », a greeting once, few emojis, and the customer’s alphabet (written again when the AI used the other one)', async () => {
  const admin = await as(EMAILS.admin);
  const g: any = await call('dellal.settings.get', admin, {});
  await call('dellal.settings.save', admin, { ...g.settings, enabled: true, secrets: { ai: 'sk-ant-test-1234567890' } });
  const sent: any[] = [];
  const seen: any[] = [];
  const server = fakeServer(
    [
      (req: any) => (seen.push(req), { content: [{ type: 'text', text: 'Wa 3likoum salam khouya/khti 😊 **La poussette** b 12 900 DA ✅\n- Livraison 48 wilayas' }], stop_reason: 'end_turn' }),
      (req: any) => (seen.push(req), { content: [{ type: 'text', text: 'Salam 😊 Ih kayna f l gris, b 12 900 DA. Mnin ntouma ?' }], stop_reason: 'end_turn' }),
      // the alphabet rewrite: same numbers, Arabic letters
      (req: any) => (seen.push(req), { content: [{ type: 'text', text: 'إيه كاينة في الرمادي، بـ 12 900 DA. منين نتوما؟' }], stop_reason: 'end_turn' }),
      // back in Latin letters: Arabic words inside a Latin answer, written again without them
      (req: any) => (seen.push(req), { content: [{ type: 'text', text: 'Ma tfakerch fiha ? كاين نكملوا ؟ 9olli ida t7ab domicile wela bureau.' }], stop_reason: 'end_turn' }),
      (req: any) => (seen.push(req), { content: [{ type: 'text', text: 'Ma tfakerch fiha ? Kayen nkemlou ? 9olli ida t7ab domicile wela bureau.' }], stop_reason: 'end_turn' }),
    ],
    sent,
  );
  const sys = await as(EMAILS.admin, server);
  try {
    const who = { channel: 'messenger' as const, externalId: 'psid-style' };
    const r: any = await call('dellal.receive', sys, { ...who, text: 'Salam, ch7al la poussette ?', messageId: 'st_1' });
    await call('dellal.answer', sys, { id: r.conversationId });
    assert.match(String(seen[0].messages.at(-1).content), /Note système : Le client écrit en lettres latines/);
    assert.equal(sent.at(-1).text, 'Wa 3likoum salam 😊 La poussette b 12 900 DA\nLivraison 48 wilayas', 'her first message: the greeting stays, one emoji');
    // he now writes in Arabic letters, without a greeting: no « Salam » again, no emoji (she just used one), his letters
    await call('dellal.receive', sys, { ...who, text: 'كاين الرمادي؟', messageId: 'st_2' });
    await call('dellal.receive', sys, { ...who, text: 'واش كاين في الرمادي؟', messageId: 'st_3' });
    await call('dellal.receive', sys, { ...who, text: 'نحب الرمادي', messageId: 'st_4' });
    await call('dellal.answer', sys, { id: r.conversationId });
    assert.match(String(seen[1].messages.at(-1).content), /lettres arabes/);
    assert.match(String(seen[1].messages.at(-1).content), /déjà salué/);
    assert.match(String(seen[2].messages[0].content), /Réécris ce message en lettres arabes/);
    assert.equal(sent.at(-1).text, 'إيه كاينة في الرمادي، بـ 12 900 DA. منين نتوما؟');
    for (const [i, text] of ['ok', 'mazal nkhamem', 'w livraison l Tébessa ch7al ?'].entries()) await call('dellal.receive', sys, { ...who, text, messageId: `st_l${i}` });
    await call('dellal.answer', sys, { id: r.conversationId });
    assert.match(String(seen[4].messages[0].content), /Réécris ce message en lettres latines/);
    assert.equal(sent.at(-1).text, 'Ma tfakerch fiha ? Kayen nkemlou ? 9olli ida t7ab domicile wela bureau.');
    const tools = await db.query(`SELECT body FROM conv_messages WHERE conversation_id = $1 AND role = 'tool' AND meta->>'tool' = 'alphabet' ORDER BY id`, [r.conversationId]);
    assert.deepEqual(tools.map((t: any) => t.body), ['écriture → lettres arabes', 'écriture → lettres latines']);
  } finally {
    await db.query(`UPDATE settings SET value = value || '{"enabled":false}'::jsonb WHERE key = 'dellal'`);
  }
});

test('Meta’s own line on a chat opened from a comment (« You are responding to a user comment… ») is no reply of the team; database steps 161 and 162 take the old ones out', async () => {
  const sys = await as(EMAILS.admin, fakeServer([], []));
  const note = 'You are responding to a user comment to a post on your Page. View comment. (https://www.facebook.com/61566_1234?comment_id=5678)';
  const who = { channel: 'messenger' as const, externalId: 'psid-cmnote' };
  const r: any = await call('dellal.receive', sys, { ...who, text: 'Salam, ch7al ?', messageId: 'cn_1' });
  assert.deepEqual(await call('dellal.outside', sys, { ...who, messageId: 'note1', appId: '263902037430900', text: note }), { skipped: 'Note de Meta (commentaire)' });
  assert.equal((await db.query('SELECT mode FROM conversations WHERE id = $1', [r.conversationId]))[0].mode, 'ai', 'Dellal is not stopped');
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM conv_messages WHERE conversation_id = $1 AND role = 'staff'`, [r.conversationId]))[0].n, 0);

  const step = MIGRATIONS.find(([name]) => name === '161_meta_comment_notes')?.[1];
  assert.ok(step, 'the step is in the list');
  const chat = async (ext: string, last: string, preview: string) =>
    Number((await db.query(`INSERT INTO conversations (channel, external_id, customer_name, mode, last_message_at, last_preview) VALUES ('messenger', $1, 'Client', 'ai', $2::timestamptz, $3) RETURNING id`, [ext, last, preview]))[0].id);
  const add = (conv: number, role: string, body: string, at: string, meta: object = {}) =>
    db.query(`INSERT INTO conv_messages (conversation_id, role, body, meta, created_at) VALUES ($1, $2, $3, $4::jsonb, $5::timestamptz)`, [conv, role, body, JSON.stringify(meta), at]);
  // the note was the chat's last message: the customer's comes back in the list
  const a = await chat('psid-159-a', '2026-12-11T10:00:05Z', note.slice(0, 140));
  await add(a, 'customer', 'Salam, ch7al ?', '2026-12-11T10:00:00Z');
  await add(a, 'staff', note, '2026-12-11T10:00:05Z', { outside: { from: 'facebook', auto: true } });
  // an old one (read again from Meta) in a chat that went on; a real reply that speaks of a comment stays
  const b = await chat('psid-159-b', '2026-12-11T12:00:00Z', 'Rahi b 2 300 DA');
  await add(b, 'customer', 'Salam', '2026-12-11T10:00:00Z');
  await add(b, 'staff', note, '2026-12-11T10:00:01Z', { outside: { from: 'facebook', history: true } });
  await add(b, 'staff', 'Merci pour votre commentaire, on vous appelle', '2026-12-11T11:00:00Z', { outside: { from: 'facebook' } });
  await add(b, 'agent', 'Rahi b 2 300 DA', '2026-12-11T12:00:00Z');
  // the chat's time a little later than the line's own (seen live on 12 Dec 2026): step 162 puts its last message back
  const c = await chat('psid-159-c', '2026-12-11T10:00:05.400Z', note.slice(0, 140));
  await add(c, 'customer', 'Salam', '2026-12-11T09:59:00Z');
  await add(c, 'agent', 'Mar7ba bik, ch7al t7ab ?', '2026-12-11T09:59:01Z', { cm: true });
  await add(c, 'staff', note, '2026-12-11T10:00:05Z', { outside: { from: 'facebook', auto: true } });

  await pg.exec(step!);
  await pg.exec(step!);
  const step162 = MIGRATIONS.find(([name]) => name === '162_meta_comment_previews')?.[1];
  assert.ok(step162, 'step 162 is in the list');
  await pg.exec(step162!);
  await pg.exec(step162!);

  const words = async (conv: number) => (await db.query(`SELECT role, body FROM conv_messages WHERE conversation_id = $1 ORDER BY created_at, id`, [conv])).map((x: any) => `${x.role}: ${x.body}`);
  assert.deepEqual(await words(a), ['customer: Salam, ch7al ?']);
  assert.deepEqual(await words(b), ['customer: Salam', 'staff: Merci pour votre commentaire, on vous appelle', 'agent: Rahi b 2 300 DA']);
  const last = async (id: number) => {
    const x = (await db.query(`SELECT last_message_at, last_preview, mode FROM conversations WHERE id = $1`, [id]))[0];
    return [new Date(x.last_message_at).toISOString(), x.last_preview, x.mode];
  };
  assert.deepEqual(await last(a), ['2026-12-11T10:00:00.000Z', 'Salam, ch7al ?', 'ai']);
  assert.deepEqual(await last(b), ['2026-12-11T12:00:00.000Z', 'Rahi b 2 300 DA', 'ai']);
  assert.deepEqual(await words(c), ['customer: Salam', 'agent: Mar7ba bik, ch7al t7ab ?']);
  assert.deepEqual(await last(c), ['2026-12-11T09:59:01.000Z', 'Mar7ba bik, ch7al t7ab ?', 'ai']);
});

test('product search: by its name; else by the words of its sales guide (the Darija names the team writes there), else by a price of the query; such a find is marked', async () => {
  // owner's report, 12 Dec 2026: the ad « مقعد تعليم الجلوس للصغار » at 2 300 DA sells the « Pouf bébé ourson »
  const pid = Number((await db.query(`INSERT INTO products (name, sku, price) VALUES ('Pouf bébé ourson', 'PBO-T1', 2317) RETURNING id`))[0].id);
  await db.query(`INSERT INTO product_variants (product_id, title, sku) VALUES ($1, 'Rose', 'PBO-T1-R')`, [pid]);
  try {
    const byName = await searchProducts(db, 'pouf ourson');
    assert.equal(byName[0].product_id, pid);
    assert.equal(byName[0].found_by, undefined, 'found by its name: nothing more to say');
    assert.deepEqual(await searchProducts(db, 'مقعد تعليم الجلوس للصغار'), [], 'the ad’s name alone: nothing');
    const byPrice = await searchProducts(db, 'مقعد تعليم الجلوس 2 317 DA');
    assert.deepEqual(byPrice.map((p) => [p.product_id, p.found_by]), [[pid, 'prix']]);
    await db.query(`INSERT INTO product_guides (product_id, guide) VALUES ($1, $2::jsonb)`, [pid, JSON.stringify({ brief: 'مقعد تعليم الجلوس للصغار, en peluche.' })]);
    const byGuide = await searchProducts(db, 'مقعد تعليم الجلوس للصغار');
    assert.deepEqual(byGuide.map((p) => [p.product_id, p.found_by]), [[pid, 'guide']]);
  } finally {
    await db.query(`DELETE FROM products WHERE id = $1`, [pid]);
  }
});

test('Dellal off: a chat whose customer wrote last (in 24 hours) is « À reprendre », marked waiting; on, it stays Dellal’s', async () => {
  // owner's review, 12 Dec 2026: 8 customers waited for hours, their chats saying « Dellal répond à ce client »
  const admin = await as(EMAILS.admin);
  const g: any = await call('dellal.settings.get', admin, {});
  await call('dellal.settings.save', admin, { ...g.settings, enabled: false, secrets: {} });
  try {
    const r: any = await call('dellal.receive', admin, { channel: 'messenger', externalId: 'psid-waiting', text: 'ghalia, ila tnaqssou ndi wa7da', messageId: 'wt_1' });
    const id = Number(r.conversationId);
    const handoffTab = async () => ((await call('dellal.inbox', admin, { tab: 'handoff', limit: 200 })) as any).rows.find((x: any) => x.id === id);
    assert.equal((await handoffTab())?.waiting, true, 'in « À reprendre », marked waiting');
    const all: any = await call('dellal.inbox', admin, { limit: 200 });
    assert.equal(all.rows.find((x: any) => x.id === id)?.waiting, true);
    assert.ok(all.counts.handoff >= 1, 'counted in « À reprendre »');
    // two days old: Meta no longer lets anyone answer, nothing to do
    await db.query(`UPDATE conversations SET last_customer_at = now() - interval '2 days', last_message_at = now() - interval '2 days' WHERE id = $1`, [id]);
    assert.equal(await handoffTab(), undefined);
    await db.query(`UPDATE conversations SET last_customer_at = now(), last_message_at = now() WHERE id = $1`, [id]);
    assert.equal((await handoffTab())?.waiting, true);
    // the team answered (from Pilotix or from Facebook): not waiting any more, whatever the chat's dates say
    await db.query(`INSERT INTO conv_messages (conversation_id, role, body, created_at) VALUES ($1, 'staff', 'Salam, ndirolek 5% ?', now() + interval '1 minute')`, [id]);
    assert.equal(await handoffTab(), undefined);
    // he wrote again, then took it back: it asks nothing
    await db.query(`INSERT INTO conv_messages (conversation_id, role, body, created_at) VALUES ($1, 'customer', $2, now() + interval '2 minutes')`, [id, UNSENT_BODY]);
    assert.equal(await handoffTab(), undefined);
    await db.query(`INSERT INTO conv_messages (conversation_id, role, body, created_at) VALUES ($1, 'customer', 'mazal ?', now() + interval '3 minutes')`, [id]);
    assert.equal((await handoffTab())?.waiting, true);
    // Dellal on: she answers her chats herself
    await call('dellal.settings.save', admin, { ...g.settings, enabled: true, secrets: { ai: 'sk-ant-test-1234567890' } });
    assert.equal(await handoffTab(), undefined);
  } finally {
    await db.query(`UPDATE settings SET value = value || '{"enabled":false}'::jsonb WHERE key = 'dellal'`);
  }
});

test('no follow-up after a clear no (stop_follow_ups), nor after Meta refused her message, nor one that repeats her last message', async () => {
  const sent: any[] = [];
  let script: any[] = [];
  let say = 'Wakha, ki t7ab ktebli.';
  const server = fakeServer([], sent);
  const base = server.dellal!;
  server.dellal = async (action, args, ctx) => {
    if (action === 'send' || action === 'ping') return base(action, args, ctx);
    return script.shift() ?? { content: [{ type: 'text', text: say }], stop_reason: 'end_turn' };
  };
  const admin = await as(EMAILS.admin, server);
  const noon = new Date();
  noon.setUTCHours(11, 0, 0, 0);
  const at12 = { ...admin, now: () => noon.getTime() };
  const g: any = await call('dellal.settings.get', admin, {});
  await call('dellal.settings.save', admin, { ...g.settings, enabled: true, followUpHours: 3, followUps: 2, secrets: { ai: 'sk-ant-test-stops' } });
  const count = async (id: number) => Number((await db.query(`SELECT follow_ups FROM conversations WHERE id = $1`, [id]))[0].follow_ups);
  const silent = (id: number) => db.query(`UPDATE conversations SET last_customer_at = now() - interval '4 hours', last_message_at = now() - interval '4 hours' WHERE id = $1`, [id]);
  try {
    // 1) « la merci, ma n7tajch »: she answers once, then calls stop_follow_ups
    script = [{ content: [{ type: 'tool_use', id: 'st1', name: 'stop_follow_ups', input: { reason: 'pas intéressé' } }], stop_reason: 'tool_use' }];
    const r: any = await call('dellal.receive', admin, { channel: 'messenger', externalId: 'psid-said-no', text: 'la merci ma n7tajch', messageId: 'sn_1' });
    const id = Number(r.conversationId);
    await call('dellal.answer', admin, { id });
    assert.equal(await count(id), 100);
    const tools = await db.query(`SELECT body FROM conv_messages WHERE conversation_id = $1 AND role = 'tool'`, [id]);
    assert.ok(tools.some((t: any) => t.body === 'relances arrêtées → pas intéressé'));
    await silent(id);
    let before = sent.length;
    await call('dellal.followUps', at12, {});
    assert.equal(sent.length, before, 'no follow-up after a no');
    // he writes again: the count starts again
    await call('dellal.receive', admin, { channel: 'messenger', externalId: 'psid-said-no', text: 'ch7al la poussette ?', messageId: 'sn_2' });
    assert.equal(await count(id), 0);

    // 2) Meta refused her answer (« Cannot message users who are not available »): no follow-up after it
    const r2: any = await call('dellal.receive', admin, { channel: 'messenger', externalId: 'psid-refused', text: 'ch7al ?', messageId: 'rf_1' });
    const id2 = Number(r2.conversationId);
    await call('dellal.answer', admin, { id: id2 });
    await db.query(`UPDATE conv_messages SET send_error = 'Messenger : Cannot message users who are not available' WHERE conversation_id = $1 AND role = 'agent'`, [id2]);
    await silent(id2);
    before = sent.length;
    await call('dellal.followUps', at12, {});
    assert.equal(await count(id2), 0, 'no follow-up after Meta refused');

    // 3) the AI writes the same follow-up as her last message: not sent
    say = 'Mazal t7ab la poussette ?';
    const r3: any = await call('dellal.receive', admin, { channel: 'messenger', externalId: 'psid-repeat', text: 'ch7al la poussette ?', messageId: 'rp_1' });
    const id3 = Number(r3.conversationId);
    await call('dellal.answer', admin, { id: id3 });
    await silent(id3);
    before = sent.length;
    await call('dellal.followUps', at12, {});
    assert.equal(sent.length, before, 'the same words again: not sent');
    const rows = await db.query(`SELECT body FROM conv_messages WHERE conversation_id = $1 AND role = 'tool'`, [id3]);
    assert.ok(rows.some((t: any) => t.body === 'relance pas envoyée : la même que la précédente'));
    // it counts as that follow-up: the next run does not ask the AI again for the same one
    assert.equal(await count(id3), 1);
    await call('dellal.followUps', at12, {});
    const again = await db.query(`SELECT count(*)::int AS n FROM conv_messages WHERE conversation_id = $1 AND role = 'tool' AND meta->>'tool' = 'repeat'`, [id3]);
    assert.equal(again[0].n, 1);
  } finally {
    await db.query(`UPDATE settings SET value = value || '{"enabled":false,"followUps":2}'::jsonb WHERE key = 'dellal'`);
    await db.query(`DELETE FROM settings WHERE key = 'secret_dellal_ai_key'`);
  }
});

test('a customer to call back (callback) who gave his number, then wrote « وي », gets his order after 20 minutes', async () => {
  // owner's review, 12 Dec 2026: chat 2581 gave name, number, colour and Zeralda; Dellal passed it to the team, no order
  const admin = await as(EMAILS.admin);
  const g: any = await call('dellal.settings.get', admin, {});
  await call('dellal.settings.save', admin, { ...g.settings, enabled: true, nightReplies: true, version: '001', secrets: { ai: 'sk-ant-test-1234567890' } });
  try {
    const pv = (await db.query(`SELECT p.id AS pid FROM products p WHERE p.name = 'Poussette canne pliable'`))[0];
    const text = (t: string) => ({ content: [{ type: 'text', text: t }], stop_reason: 'end_turn' });
    const sys = await as(
      EMAILS.admin,
      fakeServer(
        [
          text('La poussette canne pliable est à 12 900 DA. Tu es de quelle wilaya ?'),
          { content: [{ type: 'tool_use', id: 'cb1', name: 'callback', input: { question: 'wach kayen bureau f Zeralda ?', phone: '0661 22 33 44' } }], stop_reason: 'tool_use' },
          text('Un conseiller va t’appeler au 0661 22 33 44.'),
        ],
        [],
      ),
    );
    const m: any = await call('dellal.receive', sys, { channel: 'messenger', externalId: 'psid-callback-order', name: 'Dikra B.', text: 'ch7al la poussette canne pliable ?', messageId: 'cbo_1' });
    const id = Number(m.conversationId);
    await call('dellal.answer', sys, { id });
    await call('dellal.receive', sys, { channel: 'messenger', externalId: 'psid-callback-order', text: '0661 22 33 44, wach kayen bureau f Zeralda ?', messageId: 'cbo_2' });
    await call('dellal.answer', sys, { id });
    assert.equal((await db.query(`SELECT mode FROM conversations WHERE id = $1`, [id]))[0].mode, 'handoff');
    await call('dellal.receive', sys, { channel: 'messenger', externalId: 'psid-callback-order', text: 'وي', messageId: 'cbo_3' });
    await db.query(`UPDATE conversations SET last_message_at = now() - interval '25 minutes', last_customer_at = now() - interval '25 minutes' WHERE id = $1`, [id]);
    await call('dellal.autoOrders', admin, {});
    const os = await db.query('SELECT phone FROM orders WHERE conversation_id = $1', [id]);
    assert.equal(os.length, 1, 'his order is made');
    assert.equal(os[0].phone, '0661223344');
    assert.ok(pv);
  } finally {
    await db.query(`UPDATE settings SET value = value || '{"enabled":false}'::jsonb WHERE key = 'dellal'`);
  }
});

test('darija lessons that only change the alphabet or man/woman are not used (« Wach » → « كاين », « rak » → « raki »); the others are', () => {
  // owner's review, 12 Dec 2026: « Wach men produit t7ab ? » became « كاين men produit t7ab ? » in about 40 messages
  const bad: LahjaWord[] = [
    { not: 'Wach', use: 'كاين' },
    { not: 'Wach', use: 'شحال' },
    { not: 'Kayen', use: 'كاين' },
    { not: 'livraison', use: 'توصيل' },
    { not: 'rak', use: 'raki' },
    { not: 'khouya', use: 'khti' },
    { not: 'بيك', use: 'بيكي' },
  ];
  const good: LahjaWord[] = [
    { not: 'chnou', use: 'wach' },
    { not: 'khoya', use: 'khouya' },
    { not: 'عندنا', use: 'كاين' },
    { not: 'frero', use: '' },
    { use: 'mar7ba bik' },
  ];
  for (const w of bad) assert.equal(lahjaUsable(w), false, `${w.not} → ${w.use}`);
  for (const w of good) assert.equal(lahjaUsable(w), true, `${w.not} → ${w.use}`);
  assert.deepEqual(lahjaAvoid([...bad, ...good]).map((a) => a.term), ['chnou', 'khoya', 'عندنا', 'frero']);
  const lines = lahjaLines([...bad, ...good]);
  assert.doesNotMatch(lines, /كاين » au lieu de « Wach|raki/);
  assert.match(lines, /« wach » au lieu de « chnou »/);
});
