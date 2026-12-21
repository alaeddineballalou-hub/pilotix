// S-12c — twice in = one effect: Meta's and TikTok's doors (hooks/meta, hooks/meta-app, hooks/tiktok).
// Meta sends a webhook again when its first call was slow or got no 200, sometimes twice at the same moment; a TikTok
// bridge may do the same. Whatever the repeat: one message in the chat (counted unread once, answered once), one
// comment, one lead and at most one order from it, and a campaign's « Stop » done and said back to the customer once.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { call, Ctx, Db, ServerHooks } from '../index';
import { parseMetaWebhook } from '../dellal-server';
import { MetaLead } from '../modules/leads';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string, server?: Ctx['server']) => Promise<Ctx>;
before(async () => {
  ({ db, as } = await setup(120));
});

type Sent = { action: string; args: any };
/** A fake server: what Pilotix asks Meta is written down; the leads Meta gives back are these. */
function fakeServer(log: Sent[], leads: Record<string, MetaLead> = {}): ServerHooks {
  return {
    courier: async () => ({}),
    meta: async () => ({}),
    hashPassword: async (p) => p,
    dellal: async (action, args: any) => {
      log.push({ action, args });
      // a slow Meta: the other copy of the call runs meanwhile
      await new Promise((r) => setTimeout(r, 5));
      if (action === 'lead') {
        const l = leads[args.leadgenId];
        if (!l) throw new Error('Facebook : lead introuvable');
        return l;
      }
      if (action === 'leadForm') return { id: args.formId, name: 'Replay – formulaire', status: 'ACTIVE', questions: [{ key: 'votre_wilaya', label: 'Votre wilaya', type: 'CUSTOM' }] };
      if (action === 'send') return { ok: true, messageId: `sent-${log.length}` };
      return {};
    },
  };
}

const conv = async (channel: string, ext: string) => (await db.query(`SELECT id, unread FROM conversations WHERE channel = $1 AND external_id = $2`, [channel, ext]))[0];
const rows = async (convId: number, mid: string) => Number((await db.query(`SELECT count(*)::int AS n FROM conv_messages WHERE conversation_id = $1 AND external_id = $2`, [convId, mid]))[0].n);

for (const channel of ['messenger', 'instagram', 'whatsapp', 'tiktok'] as const) {
  test(`${channel}: the same message twice, then twice at the same moment → one message, counted unread once`, async () => {
    const sys = await as(EMAILS.admin, fakeServer([]));
    const ext = channel === 'whatsapp' ? '213661234567' : `replay-${channel}-1`;
    const msg = (mid: string, text: string) => ({ channel, externalId: ext, accountId: 'acc-1', text, messageId: mid });
    const first: any = await call('dellal.receive', sys, msg(`${channel}-m1`, 'Salam, le prix ?'));
    assert.ok(first?.messageId, 'the first copy is taken');
    const c0 = await conv(channel, ext);
    assert.equal(await call('dellal.receive', sys, msg(`${channel}-m1`, 'Salam, le prix ?')), null, 'the second copy: nothing (so no answer, no bell, no promo)');
    const c1 = await conv(channel, ext);
    assert.equal(await rows(c1.id, `${channel}-m1`), 1);
    assert.equal(Number(c1.unread), Number(c0.unread), 'not counted unread twice');
    // two copies of a new message at the very same moment
    const both: any[] = await Promise.all([call('dellal.receive', sys, msg(`${channel}-m2`, 'Livraison Blida ?')), call('dellal.receive', sys, msg(`${channel}-m2`, 'Livraison Blida ?'))]);
    assert.equal(both.filter(Boolean).length, 1, 'one copy taken, the other nothing');
    const c2 = await conv(channel, ext);
    assert.equal(await rows(c2.id, `${channel}-m2`), 1);
    assert.equal(Number(c2.unread), Number(c1.unread) + 1, 'counted unread once');
  });
}

test('Meta’s WhatsApp body read twice gives the same message id (what makes the repeat one message)', () => {
  const body = {
    object: 'whatsapp_business_account',
    entry: [{ changes: [{ value: { metadata: { phone_number_id: '1100' }, contacts: [{ wa_id: '213661234568', profile: { name: 'Amina' } }], messages: [{ from: '213661234568', id: 'wamid.RP1', type: 'button', button: { text: 'Stop', payload: 'pxc:stop:1' } }] } }] }],
  };
  const a: any[] = parseMetaWebhook(body);
  const b: any[] = parseMetaWebhook(JSON.parse(JSON.stringify(body)));
  assert.equal(a.length, 1);
  assert.equal(a[0].messageId, 'wamid.RP1');
  assert.equal(a[0].payload, 'pxc:stop:1');
  assert.deepEqual(a, b);
});

test('a comment twice, then twice at the same moment → one comment for the CM AI agent', async () => {
  const sys = await as(EMAILS.admin, fakeServer([]));
  const cm = (id: string) => ({ channel: 'facebook', externalId: id, postId: 'post-replay-1', accountId: 'page-1', authorId: 'author-replay-1', authorName: 'Amina', text: 'Combien le prix ?' });
  const first: any = await call('cm.receive', sys, cm('cmt-replay-1'));
  assert.ok(first?.commentId, 'the first copy is taken');
  assert.equal(await call('cm.receive', sys, cm('cmt-replay-1')), null, 'the second copy: nothing (so not handled twice)');
  const both: any[] = await Promise.all([call('cm.receive', sys, cm('cmt-replay-2')), call('cm.receive', sys, cm('cmt-replay-2'))]);
  assert.equal(both.filter(Boolean).length, 1, 'one copy taken, the other nothing');
  const n = (await db.query(`SELECT count(*)::int AS n FROM cm_comments WHERE external_id IN ('cmt-replay-1', 'cmt-replay-2')`))[0].n;
  assert.equal(Number(n), 2);
});

const lead = (id: string, formId: string, phone: string): MetaLead => ({
  id,
  createdTime: new Date(Date.now() - 3_600_000).toISOString().replace(/\.\d{3}Z$/, '+0000'),
  formId,
  adId: '238400109',
  adName: 'Replay – vidéo',
  adsetId: '238400110',
  campaignId: '238400111',
  platform: 'fb',
  fieldData: [
    { name: 'full_name', values: ['Lamia Kaci'] },
    { name: 'phone_number', values: [phone] },
    { name: 'votre_wilaya', values: ['Constantine'] },
  ],
});

test('a lead twice at the same moment, then again → one lead, one order', async () => {
  const form = '771204503310001';
  const leads = { '9801': lead('9801', form, '0662 30 40 50'), '9802': lead('9802', form, '0662 30 40 51') };
  const log: Sent[] = [];
  const sys = await as(EMAILS.admin, fakeServer(log, leads));
  const hook = (id: string) => ({ leadgenId: id, formId: form, pageId: '1029384756', createdTime: 1762333920 });
  // a form Pilotix does not know yet: the lead waits for its product
  const both: any[] = await Promise.all([call('leads.receive', sys, hook('9801')), call('leads.receive', sys, hook('9801'))]);
  assert.equal(both.filter(Boolean).length, 1, 'one copy taken, the other nothing');
  assert.equal(Number((await db.query(`SELECT count(*)::int AS n FROM leads WHERE leadgen_id = '9801'`))[0].n), 1);
  // the form gets its product: the next lead is an order
  const f = (await db.query(`SELECT id FROM lead_forms WHERE form_id = $1`, [form]))[0];
  assert.ok(f, 'the form, read from Meta once or twice, is one form');
  assert.equal(Number((await db.query(`SELECT count(*)::int AS n FROM lead_forms WHERE form_id = $1`, [form]))[0].n), 1);
  const ech = (await db.query(`SELECT id FROM products WHERE sku = 'PX-ECH'`))[0].id;
  await call('leads.formSave', await as(EMAILS.marketer, fakeServer(log, leads)), { id: Number(f.id), productId: Number(ech), variantId: null, active: true, mode: 'order', dupDays: 7 });
  const before = Number((await db.query(`SELECT count(*)::int AS n FROM orders`))[0].n);
  const two: any[] = await Promise.all([call('leads.receive', sys, hook('9802')), call('leads.receive', sys, hook('9802'))]);
  assert.equal(two.filter(Boolean).length, 1, 'one copy taken, the other nothing');
  assert.equal(two.find(Boolean).status, 'created');
  assert.equal(await call('leads.receive', sys, hook('9802')), null, 'later again: nothing');
  assert.equal(Number((await db.query(`SELECT count(*)::int AS n FROM orders`))[0].n), before + 1, 'one order');
  assert.equal(Number((await db.query(`SELECT count(*)::int AS n FROM leads WHERE leadgen_id = '9802' AND order_id IS NOT NULL`))[0].n), 1);
});

test('a campaign’s « Stop » twice, then twice at the same moment → done and said back to the customer once', async () => {
  const sends = (await db.query(
    `SELECT s.phone, s.campaign_id FROM wa_campaign_sends s JOIN customers c ON c.phone = s.phone
      WHERE s.sent_at IS NOT NULL AND s.tapped IS NULL AND c.wa_optout_at IS NULL ORDER BY s.id LIMIT 2`,
  )) as any[];
  assert.equal(sends.length, 2, 'the demo has campaign messages sent');
  const log: Sent[] = [];
  const sys = await as(EMAILS.admin, fakeServer(log));
  // (the words are in the campaign's language: any WhatsApp message sent counts)
  const said = () => log.filter((l) => l.action === 'send' && l.args?.channel === 'whatsapp').length;
  const stop = (s: any, mid: string) => call('campaigns.reply', sys, { phone: `213${String(s.phone).slice(1)}`, payload: `pxc:stop:${s.campaign_id}`, text: 'Stop', accountId: '1100', messageId: mid });
  const a: any = await stop(sends[0], 'wamid.STOP-1');
  assert.equal(a.stop, true);
  assert.equal(said(), 1, 'said back');
  const out = (await db.query(`SELECT wa_optout_at FROM customers WHERE phone = $1`, [sends[0].phone]))[0].wa_optout_at;
  assert.ok(out, 'no more offers');
  const again: any = await stop(sends[0], 'wamid.STOP-1');
  assert.equal(again.stop, true, 'still a « Stop » (nothing for Dellal)');
  assert.equal(said(), 1, 'not said back twice');
  assert.equal(new Date((await db.query(`SELECT wa_optout_at FROM customers WHERE phone = $1`, [sends[0].phone]))[0].wa_optout_at).getTime(), new Date(out).getTime(), 'its time unchanged');
  // two copies at the very same moment
  const both: any[] = await Promise.all([stop(sends[1], 'wamid.STOP-2'), stop(sends[1], 'wamid.STOP-2')]);
  assert.ok(both.every((r) => r.stop === true));
  assert.equal(said(), 2, 'the second customer told once');
  // a new « Stop » message (another id) is a new message: said back as before
  await stop(sends[0], 'wamid.STOP-3');
  assert.equal(said(), 3);
  // without an id (an older bridge): as before, each one said back
  await call('campaigns.reply', sys, { phone: `213${String(sends[0].phone).slice(1)}`, payload: `pxc:stop:${sends[0].campaign_id}`, text: 'Stop' });
  assert.equal(said(), 4);
});
