// ZR keeps one réclamation open per parcel. PX1403 (the owner, 1 Dec 2026): REC-0412 was deleted in Pilotix only, ZR
// kept it open, and every « Relivrer » after came back « Relance refusée — ZR : The parcel … has already an open claim »
// (« the delete button does not delete réclamation in ZR, that's the problem »). Now « Supprimer la réclamation »
// deletes it at ZR too (or nothing, when ZR says no), and a new réclamation — « Relivrer » too — on a parcel ZR already
// has one open on goes into that one as a message, never a refusal. And the double check (« Pilotix should always double
// check, nothing should stuck »): a parcel already back in Nouvelles alertes for that answer goes back on the road.
import assert from 'node:assert/strict';
import { afterEach, before, test } from 'node:test';
import { call, Ctx, Db } from '../index';
import type { ClaimFound, CourierCompany } from '../couriers/types';
import { CourierError } from '../couriers/util';
import { zr } from '../couriers/zr';
import { relivreSql } from '../modules/alerttouch';
import { CLAIM_API_MAX, claimApiText, healOpenClaims } from '../modules/suivi';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string, server?: Ctx['server']) => Promise<Ctx>;
let suiviId: number;

before(async () => {
  ({ db, as } = await setup(400));
  suiviId = (await as(EMAILS.suivi)).session.profile.id;
});

const real = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = real;
});

const company = { id: 1, name: 'ZR', kind: 'zr', secret: { api_key: 'k', tenant: 't' }, settings: {}, statusMap: {}, shop: { name: 'Test', fromWilayaId: 16, fromWilaya: 'Alger' }, cacheKey: 'claims-open-test' } as CourierCompany;
const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'Content-Type': 'application/json' } });
/** ZR's own words (PX1403, 1 Dec 2026) */
const openErr = (parcel: string) => `ZR : The parcel with the identifier ${parcel} has already an open claim.`;

test('ZR’s API: a réclamation is deleted there; one ZR does not know any more counts as deleted, a wrong address never does; ZR’s no is passed on', async () => {
  const seen: string[] = [];
  let mode: 'ok' | 'gone' | 'route' | 'no' = 'ok';
  globalThis.fetch = (async (u: string, o: any = {}) => {
    const path = String(u).replace(/^.*\/api\/v1/, '');
    seen.push(`${o.method ?? 'GET'} ${path}`);
    if (o.method === 'DELETE' && path === '/claims/c1') {
      if (mode === 'ok') return new Response(null, { status: 204 });
      if (mode === 'no') return json({ title: 'Bad Request', detail: 'The claim is being processed and cannot be deleted.' }, 400);
      return new Response('', { status: 404 });
    }
    if (o.method === 'POST' && path === '/claims/c1') return mode === 'gone' ? json({ title: 'Not Found', detail: 'Claim not found' }, 404) : json({ id: 'c1', state: { name: 'en_cours', isLocked: false } });
    return json({}, 404);
  }) as typeof fetch;
  await zr.claimDelete!(company, 'c1');
  assert.deepEqual(seen, ['DELETE /claims/c1']);
  // deleted in ZR's app already: ZR does not know it any more
  mode = 'gone';
  seen.length = 0;
  await zr.claimDelete!(company, 'c1');
  assert.deepEqual(seen, ['DELETE /claims/c1', 'POST /claims/c1']);
  // a 404 while ZR still has the claim (a wrong address): never taken for deleted, it would stay open at ZR
  mode = 'route';
  await assert.rejects(zr.claimDelete!(company, 'c1'), /ZR : erreur 404/);
  // ZR says no: its own words
  mode = 'no';
  await assert.rejects(zr.claimDelete!(company, 'c1'), /cannot be deleted/);
});

test('ZR’s API: the réclamation still open on a parcel — by its number, else among ZR’s newest; closed ones and other parcels left out', async () => {
  const seen: any[] = [];
  let byNumber = true;
  const items = [
    { id: 'other', parcel: { id: 'p-other', trackingNumber: '16-OTHER-ZR' }, state: { name: 'nouvelle', description: 'Nouvelle', isLocked: false }, category: { name: 'Autre' } },
    { id: 'done', parcel: { id: 'p1', trackingNumber: '34-SCA578QCLW-ZR' }, state: { name: 'traitee', description: 'Traitée', isLocked: true }, category: { name: 'Autre' } },
    // ZR's « Traitée » is not always locked: never written into (its next reading would close it again)
    { id: 'treated', parcel: { id: 'p1', trackingNumber: '34-SCA578QCLW-ZR' }, state: { name: 'traitee', description: 'Traitée', isLocked: false }, category: { name: 'Autre' } },
    { id: 'open-1', parcel: { id: 'p1', trackingNumber: '34-SCA578QCLW-ZR' }, state: { name: 'en_attente_de_traitement', description: 'En attente de traitement', isLocked: false }, category: { name: 'Autre ' }, createdAt: '2026-12-01T11:15:00Z' },
  ];
  globalThis.fetch = (async (u: string, o: any = {}) => {
    const path = String(u).replace(/^.*\/api\/v1/, '');
    const body = o.body ? JSON.parse(o.body) : null;
    if (path !== '/claims/search') return json({}, 404);
    seen.push(body);
    if (body.keyword) return json({ items: byNumber ? items : [], hasNext: false });
    return json({ items: body.pageNumber === 1 ? items : [], hasNext: false });
  }) as typeof fetch;
  const parcel = { id: 1403, tracking: '34-SCA578QCLW-ZR', extId: 'p1' };
  const f = await zr.claimOpen!(company, parcel);
  assert.deepEqual({ id: f?.extId, ref: f?.extRef, cat: f?.category, closed: f?.closed }, { id: 'open-1', ref: '34-SCA578QCLW-ZR', cat: 'Autre', closed: false });
  assert.deepEqual(seen.map((b) => b.keyword), ['34-SCA578QCLW-ZR']);
  // ZR's search does not find it by the number: its newest réclamations are read
  byNumber = false;
  seen.length = 0;
  assert.equal((await zr.claimOpen!(company, parcel))?.extId, 'open-1');
  assert.deepEqual(seen.map((b) => b.keyword), ['34-SCA578QCLW-ZR', '']);
  // found by ZR's id for the parcel too (no number)
  assert.equal((await zr.claimOpen!(company, { id: 1403, tracking: '', extId: 'p1' }))?.extId, 'open-1');
  // nothing open on that parcel
  assert.equal(await zr.claimOpen!(company, { id: 1, tracking: '16-NONE-ZR', extId: 'p-none' }), null);
  // only « Traitée » ones there: nothing open
  items.splice(items.findIndex((x) => x.id === 'open-1'), 1);
  byNumber = true;
  assert.equal(await zr.claimOpen!(company, parcel), null);
});

/** A fake ZR: one réclamation open per parcel, as ZR keeps them (its ids never repeat, from one fake to the next too). */
let n = 0;
function fakeZr(o: { refuseDelete?: string; findOpen?: boolean; openClosed?: boolean; refuseClaim?: string } = {}) {
  const open = new Map<string, ClaimFound>();
  const calls: { action: string; args: any }[] = [];
  const server = {
    courier: async (action: string, args: any) => {
      calls.push({ action, args });
      if (action === 'claim') {
        const item = args.claim.item;
        if (o.refuseClaim) throw new CourierError(`ZR : ${o.refuseClaim}`);
        if (open.has(item.tracking)) throw new CourierError(openErr(item.extId));
        const extId = `zr-open-${++n}`;
        open.set(item.tracking, { extId, extRef: item.tracking, category: 'Autre', title: null, description: null, tracking: item.tracking, parcelExtId: item.extId, createdAt: new Date().toISOString(), status: 'En attente de traitement', closed: false, resolved: false, refused: false });
        return { extId, extRef: item.tracking, status: 'En attente de traitement', category: 'Autre' };
      }
      if (action === 'claimOpen') {
        const f = o.findOpen === false ? null : open.get(args.item.tracking) ?? null;
        return f && o.openClosed ? { ...f, status: 'Traitée', closed: true, resolved: true } : f;
      }
      if (action === 'claimComment') return { ok: true, extId: `zr-msg-${++n}` };
      if (action === 'claimDelete') {
        if (o.refuseDelete) throw new CourierError(`ZR : ${o.refuseDelete}`);
        for (const [t, f] of open) if (f.extId === args.extId) open.delete(t);
        return { ok: true };
      }
      if (action === 'claimList' || action === 'claimStates') return [];
      return null;
    },
    meta: async () => null,
    hashPassword: async (s: string) => s,
    publicUrl: 'https://pilotix.example',
  } as unknown as Ctx['server'];
  return { server, open, calls };
}

const zrCompany = async () => Number((await db.query(`SELECT id FROM delivery_companies WHERE kind = 'zr' ORDER BY id LIMIT 1`))[0].id);
const used: number[] = [];
/** A ZR parcel that just became an alert, followed by the suivi agent, with no réclamation yet. */
async function zrAlert(): Promise<number> {
  const o = (
    await db.query(
      `SELECT id FROM sales o WHERE follow_status IN ('shipped','out_for_delivery','failed') AND shipped_at IS NOT NULL AND locked_by IS NULL AND NOT (id = ANY($1))
         AND NOT EXISTS (SELECT 1 FROM claims c WHERE c.order_id = o.id) ORDER BY id LIMIT 1`,
      [used],
    )
  )[0];
  const id = Number(o.id);
  used.push(id);
  await db.query(`UPDATE orders SET follow_status = 'alert', sub_status = NULL, follow_agent_id = $2, company_id = $3, tracking = $4, ext_id = $5 WHERE id = $1`, [id, suiviId, await zrCompany(), `34-OPEN${id}-ZR`, `zr-parcel-${id}`]);
  await db.query(`INSERT INTO order_events (order_id, user_id, kind, from_value, to_value, note, at) VALUES ($1, NULL, 'follow_status', 'shipped', 'alert', 'Commande annulée', now() - interval '1 second')`, [id]);
  return id;
}
/** « Relivrer » with a motif, as the agent does it. */
async function relivrer(ctx: Ctx, id: number) {
  const motifs: any = await call('suivi.motifs', ctx, {});
  const m = motifs.resolved.find((x: any) => x.on && !x.date) ?? motifs.resolved.find((x: any) => x.on);
  const date = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  return (await call('suivi.resolve', ctx, { id, outcome: 'resolved', motif: m.key, date: m.date ? date : null, note: 'livreur impoli : changer de livreur', relance: true })) as any;
}
const claimsOf = async (id: number) => db.query('SELECT id, ext_id, reason, status FROM claims WHERE order_id = $1 ORDER BY id', [id]);
const followOf = async (id: number) => String((await db.query('SELECT follow_status FROM orders WHERE id = $1', [id]))[0].follow_status);
const gone = async (): Promise<string[]> => {
  const v = (await db.query(`SELECT value FROM settings WHERE key = 'claims_ext_gone'`))[0]?.value;
  return (typeof v === 'string' ? JSON.parse(v) : v) ?? [];
};

test('PX1403: a réclamation deleted in Pilotix only while ZR kept it open no longer blocks « Relivrer »: the message goes into ZR’s open one', async () => {
  const zrFake = fakeZr();
  const suivi = await as(EMAILS.suivi, zrFake.server);
  const id = await zrAlert();
  const first: any = await call('suivi.claimCreate', suivi, { orderId: id, reason: 'other', details: 'livreur impoli : changer de livreur sinon annuler', message: 'Bonjour…' });
  assert.ok(first.extId, 'open at ZR');
  // the old « Supprimer » (before 1 Dec 2026): gone from Pilotix, still open at ZR, never brought back in
  const co = await zrCompany();
  await db.query('DELETE FROM claims WHERE id = $1', [first.id]);
  await db.query(`INSERT INTO settings (key, value) VALUES ('claims_ext_gone', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [JSON.stringify([`${co}:${first.extId}`])]);
  const r = await relivrer(suivi, id);
  assert.equal(r.back, false, 'not an alert again');
  assert.equal(r.claimError, null);
  assert.equal(await followOf(id), 'out_for_delivery');
  assert.deepEqual({ ext: r.claim.extId, error: r.claim.extError, reason: r.claim.reason }, { ext: first.extId, error: null, reason: 'relivrer' }, 'Pilotix follows ZR’s open réclamation again');
  const sent = zrFake.calls.find((c) => c.action === 'claimComment');
  assert.equal(sent?.args.extId, first.extId);
  assert.match(sent?.args.text, /^Relivrer le colis : .*livreur impoli/);
  assert.match(sent?.args.text, /suivi 34-OPEN/);
  assert.ok(r.claim.notes.some((n: any) => /ZR Express a déjà une réclamation ouverte sur ce colis/.test(n.text)));
  assert.ok(r.claim.notes.some((n: any) => n.ext?.mine && n.ext.id && /^Relance envoyée à ZR Express \(API\) : Relivrer le colis/.test(n.text)), 'our message, known as ours when ZR’s conversation is read back');
  assert.deepEqual(await gone(), [], 'followed again');
  assert.equal((await claimsOf(id)).length, 1);
});

test('« Relivrer » on a parcel whose open ZR réclamation Pilotix follows: the message goes into it, both réclamations kept with their own reason', async () => {
  const zrFake = fakeZr();
  const suivi = await as(EMAILS.suivi, zrFake.server);
  const id = await zrAlert();
  const first: any = await call('suivi.claimCreate', suivi, { orderId: id, reason: 'late', details: 'Bloqué au hub', message: 'Bonjour…' });
  const r = await relivrer(suivi, id);
  assert.equal(r.back, false);
  assert.equal(r.claimError, null);
  assert.equal(await followOf(id), 'out_for_delivery');
  assert.notEqual(r.claim.id, first.id, 'the « Relivrer » one is kept, never merged away');
  assert.deepEqual({ reason: r.claim.reason, ext: r.claim.extId, error: r.claim.extError, shared: r.claim.sharedRef, relivrer: r.claim.byRelivrer }, { reason: 'relivrer', ext: first.extId, error: null, shared: first.ref, relivrer: true });
  const last = r.claim.notes[r.claim.notes.length - 1];
  assert.match(last.text, /^Relance envoyée à ZR Express \(API\) : Relivrer le colis : /);
  assert.ok(last.ext?.mine && last.ext.id);
  assert.ok(r.claim.notes.some((n: any) => n.text.includes(`ZR Express a déjà une réclamation ouverte sur ce colis (${first.ref})`)));
  assert.equal(zrFake.calls.filter((c) => c.action === 'claimComment')[0]?.args.extId, first.extId);
  // the first one is left as it was
  const rows = await claimsOf(id);
  assert.deepEqual(rows.map((c: any) => [Number(c.id), c.ext_id, c.reason, c.status]), [[first.id, first.extId, 'late', 'waiting'], [r.claim.id, first.extId, 'relivrer', 'waiting']]);
  const ev = await db.query(`SELECT note FROM order_events WHERE order_id = $1 AND note LIKE '%a déjà une réclamation ouverte%'`, [id]);
  assert.match(String(ev[0]?.note), new RegExp(`${r.claim.ref} : ZR Express a déjà une réclamation ouverte sur ce colis \\(${first.ref}\\), le message y est ajouté`));
});

test('a driver’s fault made while ZR has a réclamation open keeps its own reason (the customer’s trust counts it)', async () => {
  const zrFake = fakeZr();
  const suivi = await as(EMAILS.suivi, zrFake.server);
  const id = await zrAlert();
  await relivrer(suivi, id);
  const c: any = await call('suivi.claimCreate', suivi, { orderId: id, reason: 'fakeret', details: 'Le client n’a jamais été appelé', message: 'Bonjour…' });
  assert.deepEqual({ reason: c.reason, ext: !!c.extId, error: c.extError }, { reason: 'fakeret', ext: true, error: null });
  assert.deepEqual((await claimsOf(id)).map((x: any) => x.reason).sort(), ['fakeret', 'relivrer']);
});

test('ZR’s open réclamation is not found (or only a finished one): still no refusal — the parcel stays on the road, the réclamation keeps ZR’s words', async () => {
  for (const o of [{ findOpen: false }, { openClosed: true }]) {
    const zrFake = fakeZr(o);
    const suivi = await as(EMAILS.suivi, zrFake.server);
    const id = await zrAlert();
    await call('suivi.claimCreate', suivi, { orderId: id, reason: 'late', message: 'Bonjour…' });
    const r = await relivrer(suivi, id);
    assert.equal(r.back, false, JSON.stringify(o));
    assert.equal(r.claimError, null, 'not « the relance did not go »');
    assert.equal(await followOf(id), 'out_for_delivery');
    assert.deepEqual({ ext: r.claim.extId, reason: r.claim.reason }, { ext: null, reason: 'relivrer' });
    assert.match(r.claim.extError, /already an open claim/, 'kept, to send it again or by WhatsApp');
    assert.ok(r.claim.notes.some((n: any) => /ZR Express a déjà une réclamation ouverte sur ce colis \(pas retrouvée/.test(n.text)));
    assert.equal(zrFake.calls.filter((c) => c.action === 'claimComment').length, 0, 'nothing written into a finished one');
  }
});

/** The state the old version left on PX1403 (1 Dec 2026, 12:20): « Relivrer » pressed by `by`, its réclamation refused
 *  with `words`, the parcel an alert again. */
async function oldRefusal(id: number, by: number, words: string) {
  const co = await zrCompany();
  await db.query(`UPDATE order_events SET at = now() - interval '20 minutes' WHERE order_id = $1 AND kind = 'follow_status' AND to_value = 'alert'`, [id]);
  await db.query(`INSERT INTO order_events (order_id, user_id, kind, from_value, to_value, note, at) VALUES ($1, $2, 'suivi_motif', 'resolved', 'autre', 'Autre', now() - interval '10 minutes')`, [id, by]);
  await db.query(`INSERT INTO order_events (order_id, user_id, kind, from_value, to_value, note, at) VALUES ($1, $2, 'follow_status', 'alert', 'out_for_delivery', 'Traité · Résolu · Autre', now() - interval '10 minutes' + interval '1 second')`, [id, by]);
  await db.query(
    `INSERT INTO claims (order_id, company_id, livreur_id, reason, details, message, channel, status, created_by, notes, created_at, updated_at, ext_error)
     VALUES ($1, $2, NULL, 'relivrer', 'Autre — livreur impoli', 'Bonjour, merci de relivrer le colis', 'copy', 'waiting', $3, '[]', now() - interval '10 minutes', now() - interval '10 minutes', $4)`,
    [id, co, by, words],
  );
  await db.query(
    `INSERT INTO order_events (order_id, user_id, kind, from_value, to_value, note, data, at) VALUES ($1, NULL, 'follow_status', 'out_for_delivery', 'alert', $2, '{"courier":"true"}', now() - interval '9 minutes')`,
    [id, `ZR Express : Relance refusée — ${words}`],
  );
  await db.query(`UPDATE orders SET follow_status = 'alert', sub_status = NULL WHERE id = $1`, [id]);
}

test('the double check: a parcel already back in Nouvelles alertes for « already an open claim » goes back on the road by itself — still its agent’s save', async () => {
  const zrFake = fakeZr();
  const suivi = await as(EMAILS.suivi, zrFake.server);
  const admin = await as(EMAILS.admin, zrFake.server);
  const id = await zrAlert();
  // ZR's open réclamation, deleted in Pilotix only before 1 Dec 2026 (REC-0412)
  const first: any = await call('suivi.claimCreate', suivi, { orderId: id, reason: 'other', details: 'livreur impoli', message: 'Bonjour…' });
  const co = await zrCompany();
  await db.query('DELETE FROM claims WHERE id = $1', [first.id]);
  await db.query(`INSERT INTO settings (key, value) VALUES ('claims_ext_gone', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [JSON.stringify([`${co}:${first.extId}`])]);
  await oldRefusal(id, suiviId, openErr(`zr-parcel-${id}`));
  const ref = String((await db.query('SELECT ref FROM orders WHERE id = $1', [id]))[0].ref);
  const r = await healOpenClaims(admin);
  assert.ok(r.healed.includes(ref), JSON.stringify(r));
  assert.equal(await followOf(id), 'out_for_delivery');
  assert.equal((await db.query('SELECT sub_status FROM orders WHERE id = $1', [id]))[0].sub_status, 'alert_traitee');
  const back = (await db.query(`SELECT user_id, from_value, note, data FROM order_events WHERE order_id = $1 AND kind = 'follow_status' ORDER BY at DESC, id DESC LIMIT 1`, [id]))[0];
  assert.deepEqual({ by: Number(back.user_id), from: back.from_value }, { by: suiviId, from: 'alert' }, 'in the name of who pressed « Relivrer »');
  assert.equal((typeof back.data === 'string' ? JSON.parse(back.data) : back.data)?.healed, true, 'told apart from a real press');
  assert.match(String(back.note), /Pilotix a revérifié : ZR Express a déjà une réclamation ouverte sur ce colis/);
  assert.equal((await db.query(`SELECT ${relivreSql('o')} AS ok FROM orders o WHERE o.id = $1`, [id]))[0].ok, true, 'it counts as his « Relivrer » once delivered');
  // its réclamation follows ZR's open one again, the message in it
  const rows = await claimsOf(id);
  assert.deepEqual(rows.map((c: any) => [c.reason, c.ext_id]), [['relivrer', first.extId]]);
  assert.equal(zrFake.calls.filter((c) => c.action === 'claimComment').at(-1)?.args.extId, first.extId);
  assert.deepEqual(await gone(), []);
  // once is enough
  assert.ok(!(await healOpenClaims(admin)).healed.includes(ref));
});

test('the double check leaves real alerts alone: a real refusal, an alert worked on since, and ZR saying no again', async () => {
  const zrFake = fakeZr();
  const admin = await as(EMAILS.admin, zrFake.server);
  // a real refusal
  const real = await zrAlert();
  await oldRefusal(real, suiviId, 'ZR : Colis déjà clôturé');
  // « already an open claim », but the agent called the customer since: his alert to work
  const worked = await zrAlert();
  await oldRefusal(worked, suiviId, openErr(`zr-parcel-${worked}`));
  await db.query(`INSERT INTO order_events (order_id, user_id, kind, from_value, to_value, note, at) VALUES ($1, $2, 'call', NULL, 'no_answer', NULL, now() - interval '1 minute')`, [worked, suiviId]);
  const r = await healOpenClaims(admin);
  assert.deepEqual([await followOf(real), await followOf(worked)], ['alert', 'alert']);
  assert.equal(r.healed.length, 0);
  // nothing open at ZR any more, and ZR says no to the new one: a real refusal, the alert stays
  const refusing = fakeZr({ refuseClaim: 'Colis déjà clôturé' });
  const admin2 = await as(EMAILS.admin, refusing.server);
  const again = await zrAlert();
  await oldRefusal(again, suiviId, openErr(`zr-parcel-${again}`));
  const ref = String((await db.query('SELECT ref FROM orders WHERE id = $1', [again]))[0].ref);
  const r2 = await healOpenClaims(admin2);
  assert.ok(r2.refused.includes(ref));
  assert.equal(await followOf(again), 'alert');
  // a real refusal is never sent again: no loop every 30 minutes
  const asked = () => refusing.calls.filter((c) => c.action === 'claim').length;
  const n0 = asked();
  const r3 = await healOpenClaims(admin2);
  assert.ok(!r3.refused.includes(ref) && !r3.healed.includes(ref));
  assert.equal(asked(), n0);
  // no « Relivrer » réclamation (deleted): nothing was asked, nobody to name — left alone
  const none = await zrAlert();
  await oldRefusal(none, suiviId, openErr(`zr-parcel-${none}`));
  await db.query('DELETE FROM claims WHERE order_id = $1', [none]);
  const r4 = await healOpenClaims(admin);
  assert.equal(await followOf(none), 'alert');
  assert.equal(r4.healed.length, 0);
});

test('the double check, ZR’s open réclamation not found: back on the road all the same, saying its message is not in it (to send again), never « Sauvé »', async () => {
  const zrFake = fakeZr({ findOpen: false });
  const suivi = await as(EMAILS.suivi, zrFake.server);
  const admin = await as(EMAILS.admin, zrFake.server);
  const id = await zrAlert();
  await call('suivi.claimCreate', suivi, { orderId: id, reason: 'other', message: 'Bonjour…' });
  // (made before the « Relivrer », as REC-0412 was)
  await db.query(`UPDATE claims SET created_at = now() - interval '30 minutes' WHERE order_id = $1`, [id]);
  await oldRefusal(id, suiviId, openErr(`zr-parcel-${id}`));
  const c = (await db.query(`SELECT id FROM claims WHERE order_id = $1 AND reason = 'relivrer'`, [id]))[0];
  const r = await healOpenClaims(admin);
  assert.equal(r.healed.length, 1);
  assert.equal(await followOf(id), 'out_for_delivery');
  const back = (await db.query(`SELECT note, data FROM order_events WHERE order_id = $1 AND kind = 'follow_status' ORDER BY at DESC, id DESC LIMIT 1`, [id]))[0];
  assert.match(String(back.note), new RegExp(`mais le message n’y est pas \\(à renvoyer depuis REC-${String(c.id).padStart(4, '0')}\\)`));
  // the relance did not reach ZR: Pilotix's line, never « Sauvé » (the owner, 1 Dec 2026)
  const data = typeof back.data === 'string' ? JSON.parse(back.data) : back.data;
  assert.deepEqual({ courier: data?.courier, by: data?.by }, { courier: true, by: 'Pilotix' });
  assert.equal((await db.query(`SELECT ${relivreSql('o')} AS ok FROM orders o WHERE o.id = $1`, [id]))[0].ok, false);
  const left = (await db.query('SELECT ext_id, ext_error FROM claims WHERE id = $1', [c.id]))[0];
  assert.equal(left.ext_id, null);
  assert.match(String(left.ext_error), /already an open claim/, 'still « à renvoyer » in the réclamation list');
});

test('« Supprimer la réclamation »: deleted at ZR too, then « Relivrer » works; ZR says no: nothing deleted; never sent to ZR: Pilotix only', async () => {
  const zrFake = fakeZr();
  const admin = await as(EMAILS.admin, zrFake.server);
  const suivi = await as(EMAILS.suivi, zrFake.server);
  const id = await zrAlert();
  const c: any = await call('suivi.claimCreate', admin, { orderId: id, reason: 'other', details: 'livreur impoli', message: 'Bonjour…' });
  await call('suivi.claimDelete', admin, { id: c.id });
  assert.deepEqual(zrFake.calls.filter((x) => x.action === 'claimDelete').map((x) => x.args.extId), [c.extId]);
  assert.equal(zrFake.open.size, 0, 'gone at ZR');
  assert.equal((await claimsOf(id)).length, 0);
  const ev = await db.query(`SELECT note FROM order_events WHERE order_id = $1 AND note LIKE '%supprimée%'`, [id]);
  assert.match(String(ev[0]?.note), /supprimée \(dans Pilotix et chez ZR Express\)/);
  // nothing open at ZR any more: « Relivrer » makes its own réclamation there
  const r = await relivrer(suivi, id);
  assert.equal(r.back, false);
  assert.ok(r.claim.extId && r.claim.extId !== c.extId);
  assert.equal(r.claim.extError, null);

  // ZR says no: nothing is deleted, and its words are shown
  const refusing = fakeZr({ refuseDelete: 'The claim is being processed and cannot be deleted.' });
  const admin2 = await as(EMAILS.admin, refusing.server);
  const id2 = await zrAlert();
  const c2: any = await call('suivi.claimCreate', admin2, { orderId: id2, reason: 'other', message: 'Bonjour…' });
  await assert.rejects(call('suivi.claimDelete', admin2, { id: c2.id }), /rien n’est supprimé\. ZR : The claim is being processed/);
  assert.equal((await claimsOf(id2)).length, 1);
  assert.equal(refusing.open.size, 1);

  // two réclamations here follow the same one at ZR: deleting one leaves it open at ZR for the other; the last one goes
  const id4 = await zrAlert();
  const a: any = await call('suivi.claimCreate', admin, { orderId: id4, reason: 'late', message: 'Bonjour…' });
  const b = (await relivrer(suivi, id4)).claim;
  assert.equal(b.extId, a.extId);
  const deletes = () => zrFake.calls.filter((x) => x.action === 'claimDelete').length;
  const n0 = deletes();
  await call('suivi.claimDelete', admin, { id: b.id });
  assert.equal(deletes(), n0, 'ZR keeps it for the other one');
  const ev4 = await db.query(`SELECT note FROM order_events WHERE order_id = $1 AND note LIKE '%supprimée%'`, [id4]);
  assert.match(String(ev4[0]?.note), new RegExp(`dans Pilotix seulement : ZR Express la garde pour ${a.ref}`));
  const left: any = (await call('suivi.claims', admin, { orderId: id4 })).rows[0];
  assert.deepEqual({ id: left.id, shared: left.sharedRef }, { id: a.id, shared: null });
  await call('suivi.claimDelete', admin, { id: a.id });
  assert.equal(deletes(), n0 + 1, 'the last one: deleted at ZR');

  // never sent to ZR (written by WhatsApp): in Pilotix only, ZR is not asked
  const id3 = await zrAlert();
  const c3: any = await call('suivi.claimCreate', admin, { orderId: id3, reason: 'late', message: 'Bonjour…', viaApi: false });
  assert.equal(c3.extId, null);
  const before = zrFake.calls.filter((x) => x.action === 'claimDelete').length;
  await call('suivi.claimDelete', admin, { id: c3.id });
  assert.equal(zrFake.calls.filter((x) => x.action === 'claimDelete').length, before);
  const ev3 = await db.query(`SELECT note FROM order_events WHERE order_id = $1 AND note LIKE '%supprimée%'`, [id3]);
  assert.match(String(ev3[0]?.note), /dans Pilotix seulement/);
});

test('a réclamation’s text fits what ZR takes (500 characters): what is asked is cut, never the order and the client', () => {
  const order = 'Commande PX1403 · suivi 34-SCA578QCLW-ZR';
  const client = 'Client : ساحلي إلياس 0550759950';
  assert.equal(claimApiText('Relivrer le colis', order, client), `Relivrer le colis\n${order}\n${client}`);
  const long = 'Le client est là demain matin, merci de le rappeler avant de passer. '.repeat(20);
  const t = claimApiText(long, order, client);
  assert.ok(t.length <= CLAIM_API_MAX, `${t.length} characters`);
  assert.ok(t.endsWith(`…\n${order}\n${client}`), t);
  assert.ok(long.startsWith(t.split('\n')[0].slice(0, -1)), 'the start of what is asked');
  // written on several lines: the order and the client once, at the end
  const lines = claimApiText(`${long}\n${long}`, order, client);
  assert.ok(lines.length <= CLAIM_API_MAX && lines.endsWith(`…\n${order}\n${client}`));
  assert.equal(lines.split(order).length, 2);
  // never half of an emoji
  const emoji = claimApiText('🙂'.repeat(400), order, client);
  assert.ok(emoji.length <= CLAIM_API_MAX);
  assert.doesNotMatch(emoji, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
});

test('ZR’s API: a réclamation’s text is never over 500 characters; ZR’s answer to a message (the réclamation’s own id) is never taken for the message’s', async () => {
  const bodies: any[] = [];
  globalThis.fetch = (async (u: string, o: any = {}) => {
    const path = String(u).replace(/^.*\/api\/v1/, '');
    const body = o.body ? JSON.parse(o.body) : null;
    if (path === '/claim-categories/search') return json({ items: [{ id: 'cat-autre', name: 'Autre' }], hasNext: false });
    if (path === '/claims' && o.method === 'POST') return bodies.push(body), json({ id: 'c-77' });
    if (path === '/claims/c-77') return json({ id: 'c-77', state: { name: 'en_attente_de_traitement', description: 'En attente de traitement', isLocked: false } });
    // ZR's answer to a new comment (1 Dec 2026): the réclamation's own id
    if (path === '/claim-comments/c-77' && o.method === 'PATCH') return json({ id: 'C-77' });
    if (path === '/claim-comments/c-78' && o.method === 'PATCH') return json({ id: 'msg-5' });
    return json({}, 404);
  }) as typeof fetch;
  const c = { ...company, cacheKey: 'claims-text-test' } as CourierCompany;
  await zr.claim!(c, { ref: 'REC-1', item: { id: 1, tracking: '16-ABC-ZR', extId: 'parcel-1' }, reason: 'other', reasonText: 'Autre', categoryId: null, description: 'x'.repeat(2000) });
  assert.equal(bodies[0].description.length, 500);
  assert.equal(await zr.claimComment!(c, 'c-77', 'Merci'), null);
  assert.equal(await zr.claimComment!(c, 'c-78', 'Merci'), 'msg-5', 'a real id of its own is kept');
});

test('a long réclamation goes to ZR cut to fit, its order and client lines whole; written into ZR’s open one, its lines come once', async () => {
  const zrFake = fakeZr();
  const suivi = await as(EMAILS.suivi, zrFake.server);
  const id = await zrAlert();
  const ref = String((await db.query('SELECT ref FROM orders WHERE id = $1', [id]))[0].ref);
  const long = 'Le client est disponible demain matin après 10 h, merci de le rappeler avant de passer. '.repeat(10).trim();
  const c: any = await call('suivi.claimCreate', suivi, { orderId: id, reason: 'late', details: long, message: 'Bonjour…' });
  assert.ok(c.extId, 'sent, not refused for its length');
  const sent = String(zrFake.calls.find((x) => x.action === 'claim')?.args.claim.description);
  assert.ok(sent.length <= CLAIM_API_MAX, `${sent.length} characters`);
  assert.ok(sent.includes(`…\nCommande ${ref} · suivi 34-OPEN${id}-ZR\nClient : `), sent);
  // ZR has that one open: « Relivrer » written on two lines goes into it as a message, each line once
  const r: any = await call('suivi.claimCreate', suivi, { orderId: id, reason: 'relivrer', details: 'livreur impoli\nchanger de livreur sinon annuler', message: 'Bonjour…' });
  assert.equal(r.extId, c.extId);
  const text = String(zrFake.calls.filter((x) => x.action === 'claimComment').at(-1)?.args.text);
  assert.ok(text.length <= CLAIM_API_MAX);
  assert.equal(text, `Relivrer le colis : livreur impoli\nchanger de livreur sinon annuler\nCommande ${ref} · suivi 34-OPEN${id}-ZR\n${text.split('\n').at(-1)}`);
  assert.equal(text.split('changer de livreur').length, 2, text);
  assert.match(text.split('\n').at(-1)!, /^Client : /);
});
