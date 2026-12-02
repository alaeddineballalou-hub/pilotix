// Terminé › Annulé › À la confirmation: why each order was lost, in the owner's 4 types (1 Dec 2026) — « Client ne répond
// pas », « Fake », « Panier abandonné », « Client annule » with its reasons — and the duplicates on their own line. The
// same reason counts once whatever the language it was picked in (« Fake order » and « Fausse commande » were two lines).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { before, test } from 'node:test';
import { CANCEL_REASONS, LOST_CLIENT, LOST_FAKE, LOST_TYPES, whyOk, whyWords } from '@pilotix/shared';
import { call, Ctx, Db } from '../index';
import { cancelReason, lostKind, teamNote } from '../modules/leadkind';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string) => Promise<Ctx>;

before(async () => {
  const s = await setup(300);
  db = s.db;
  as = s.as;
});

test('lostKind: the owner’s 4 types, the same reason in French, English and Arabic', () => {
  // a real client who said no: the reason he gave, in any language
  for (const note of ['Prix trop cher', 'Price too high', 'السعر مرتفع']) assert.deepEqual(lostKind('cancelled', note, 'site'), { type: 'client', reason: 'price' });
  for (const note of ['Frais de livraison trop chers — il habite loin', 'Delivery fee too high', 'رسوم التوصيل مرتفعة']) assert.equal(lostKind('cancelled', note, null).reason, 'fee');
  for (const note of ['Autre — il rappellera', 'Other', 'أخرى']) assert.deepEqual(lostKind('cancelled', note, null), { type: 'client', reason: 'other' });
  assert.deepEqual(lostKind('cancelled', null, null), { type: 'client', reason: 'none' }, 'no reason written');
  assert.equal(lostKind('cancelled', 'Changé d’avis', null).reason, 'changed_mind');
  assert.equal(lostKind('cancelled', 'Délai trop long', null).reason, 'too_long');
  assert.equal(lostKind('cancelled', 'A commandé ailleurs', null).reason, 'elsewhere');
  // « Client non sérieux » (the owner, 2 Dec 2026): inside « Client annule », not « Fake »
  for (const note of ['Client non sérieux — il rigole au téléphone', 'Not a serious customer', 'زبون غير جاد']) assert.deepEqual(lostKind('cancelled', note, 'site'), { type: 'client', reason: 'not_serious' });
  // fakes: the status, a wrong number, « n'a pas commandé » and a competitor (its spy in every language)
  for (const note of ['Fausse commande', 'Fake order', null]) assert.deepEqual(lostKind('fake', note, null), { type: 'fake', reason: 'fake' });
  assert.deepEqual(lostKind('wrong_number', 'Faux numéro', null), { type: 'fake', reason: 'wrong_number' });
  for (const note of ["N'a pas commandé", "Didn't order", 'لم يطلب']) assert.deepEqual(lostKind('cancelled', note, null), { type: 'fake', reason: 'not_ordered' });
  assert.deepEqual(lostKind('fake', "N'a pas commandé — numéro d'un voisin", null), { type: 'fake', reason: 'not_ordered' });
  for (const note of ['🕵️ Concurrent', '🕵️ Competitor', '🕵️ منافس']) assert.deepEqual(lostKind('fake', note, null), { type: 'fake', reason: 'competitor' });
  // cancelled by Pilotix after the calls with no answer
  assert.deepEqual(lostKind('cancelled', 'Pas de réponse — Annulée automatiquement après 6 appels sans réponse — https://x/r/ab', 'site'), { type: 'noAnswer', reason: 'no_answer' });
  // an abandoned cart is always « Panier abandonné », whatever happened (owner's answer, 1 Dec 2026)
  for (const [s, note] of [['cancelled', 'Prix trop cher'], ['fake', 'Fausse commande'], ['wrong_number', null], ['cancelled', 'Pas de réponse — Annulée automatiquement après 3 appels sans réponse']] as const)
    assert.deepEqual(lostKind(s, note, 'abandoned'), { type: 'cart', reason: 'abandoned_cart' });
  assert.equal(lostKind('cancelled', 'Prix trop cher', 'recovered').type, 'cart');
  assert.equal(lostKind('cancelled', 'Panier abandonné — Retour du client', 'site').type, 'cart', 'picked as the reason');
  // a duplicate stays a duplicate (its client's other order goes on), a cart too
  assert.deepEqual(lostKind('duplicate', null, 'abandoned'), { type: 'duplicate', reason: 'duplicate' });
  // every type and reason is one the page knows
  for (const [s, note, came] of [['cancelled', 'Prix trop cher', null], ['cancelled', 'Client non sérieux', null], ['fake', null, null], ['wrong_number', null, null], ['cancelled', null, 'abandoned']] as const) {
    const k = lostKind(s, note, came);
    assert.ok((LOST_TYPES as readonly string[]).includes(k.type));
    if (k.type === 'fake') assert.ok((LOST_FAKE as readonly string[]).includes(k.reason));
    if (k.type === 'client') assert.ok((LOST_CLIENT as readonly string[]).includes(k.reason));
  }
});

test('every reason of « Annuler la commande », in French, English and Arabic, is read back as itself', () => {
  // the note keeps the label the agent picked, in his language: a new reason needs its words in pilotlearn's REASONS
  const LOCALES = join(__dirname, '../../../../apps/web/src/locales');
  for (const lang of ['fr', 'en', 'ar']) {
    const labels = JSON.parse(readFileSync(join(LOCALES, lang, 'status.json'), 'utf8')).cancelReason as Record<string, string>;
    for (const r of CANCEL_REASONS) {
      assert.ok(labels[r], `${lang}: status.cancelReason.${r} is missing`);
      assert.equal(cancelReason(`${labels[r]} — le client a dit non`), r, `${lang}: « ${labels[r]} »`);
      const k = lostKind('cancelled', labels[r], 'site');
      if (k.type === 'client') assert.ok((LOST_CLIENT as readonly string[]).includes(k.reason), `${lang}: ${r} is a line of « Client annule »`);
    }
  }
});

test('teamNote: what the team wrote after the reason; nothing of Pilotix’s own words', () => {
  assert.equal(teamNote('Autre — il a trouvé moins cher'), 'il a trouvé moins cher');
  assert.equal(teamNote('Prix trop cher — trop cher — il veut 3000 DA'), 'trop cher — il veut 3000 DA');
  assert.equal(teamNote('Prix trop cher'), null);
  assert.equal(teamNote(null), null);
  assert.equal(teamNote('Pas de réponse — Annulée automatiquement après 6 appels sans réponse — https://x/r/ab'), null);
});

test('orders.cancelReport: the 4 types add up to every order lost; each line’s list finds the same orders; lostWhy says why', async () => {
  const admin = await as(EMAILS.admin);
  const fresh = await db.query(`SELECT id FROM orders WHERE conf_status = 'new' AND agent_id IS NULL AND follow_status IS NULL AND NOT is_exchange ORDER BY id DESC LIMIT 4`);
  assert.equal(fresh.length, 4);
  const [a, b, c, d] = fresh.map((r: any) => Number(r.id));
  // « Autre » with what the client said; the same reason picked in English; an abandoned cart; a wrong number
  await call('orders.setConf', admin, { ids: [a], status: 'cancelled', reason: 'Autre', note: 'il a trouvé moins cher au marché' });
  await call('orders.setConf', admin, { ids: [b], status: 'cancelled', reason: 'Other', note: 'le client a dit non merci' });
  await db.query(`UPDATE orders SET came = 'abandoned' WHERE id = $1`, [c]);
  await call('orders.setConf', admin, { ids: [c], status: 'cancelled', reason: 'Prix trop cher', note: 'le client a dit non merci' });
  await call('orders.setConf', admin, { ids: [d], status: 'wrong_number', reason: 'Faux numéro' });

  const from = new Date(Date.now() - 120 * 86_400_000).toISOString();
  const to = new Date(Date.now() + 86_400_000).toISOString();
  const r: any = await call('orders.cancelReport', admin, { from, to });
  const K = r.conf.kinds as { type: string; n: number; reasons: { reason: string; n: number }[] }[];
  // the owner's order, every type there, adding up to every order lost
  assert.deepEqual(K.map((k) => k.type), [...LOST_TYPES, 'duplicate']);
  assert.equal(K.reduce((s, k) => s + k.n, 0), r.conf.n);
  const of = (t: string) => K.find((k) => k.type === t)!;
  for (const k of K) {
    if (k.type === 'fake' || k.type === 'client') assert.equal(k.reasons.reduce((s, x) => s + x.n, 0), k.n, `${k.type}: its reasons add up`);
    else assert.equal(k.reasons.length, 0);
  }
  // « Autre » and « Other » are one line
  const other = of('client').reasons.find((x) => x.reason === 'other');
  assert.ok(other && other.n >= 2);
  assert.ok(of('cart').n >= 1 && of('fake').reasons.some((x) => x.reason === 'wrong_number'));

  // each line of the card shows its own orders (the list of Annulé › À la confirmation)
  const list = (lost: any) => call('orders.list', admin, { conf: ['cancelled', 'duplicate', 'wrong_number', 'fake'], dateField: 'conf_at', from, to, pageSize: 50, lost }) as Promise<any>;
  for (const k of K) {
    assert.equal((await list({ type: k.type })).total, k.n, k.type);
    for (const x of k.reasons) assert.equal((await list({ type: k.type, reason: x.reason })).total, x.n, `${k.type} › ${x.reason}`);
  }
  const others = await list({ type: 'client', reason: 'other' });
  assert.ok(others.rows.some((o: any) => o.id === a) && others.rows.some((o: any) => o.id === b));
  assert.ok((await list({ type: 'cart' })).rows.some((o: any) => o.id === c));

  // why each one was lost, and what the team wrote
  // (`asked`: a person had to write why — not for a wrong number)
  const why: any = await call('orders.lostWhy', admin, { ids: [a, b, c, d] });
  assert.deepEqual(why[String(a)], { type: 'client', reason: 'other', note: 'il a trouvé moins cher au marché', asked: true });
  assert.deepEqual(why[String(b)], { type: 'client', reason: 'other', note: 'le client a dit non merci', asked: true });
  assert.equal(why[String(c)].type, 'cart');
  assert.deepEqual(why[String(d)], { type: 'fake', reason: 'wrong_number', note: null, asked: false });
  // an order not lost has no « why »; the people of Terminé only (like its report)
  const open = Number((await db.query(`SELECT id FROM orders WHERE conf_status = 'new' LIMIT 1`))[0].id);
  assert.deepEqual(await call('orders.lostWhy', admin, { ids: [open] }), {});
  await assert.rejects(call('orders.lostWhy', await as(EMAILS.livreur), { ids: [a, b] }), /Accès refusé/);
  // a store's confirmation agent: only his own orders (these were nobody's)
  await assert.rejects(call('orders.lostWhy', await as(EMAILS.conf), { ids: [a] }));
});

test('a person who cancels or marks a fake writes why, in 3 words at least (the owner, 1 Dec 2026)', async () => {
  // words in any language; signs alone are no words
  assert.equal(whyWords('Il a trouvé moins cher'), 5);
  assert.equal(whyWords('  ok  ... !! '), 1);
  assert.equal(whyWords('السعر غالي بزاف'), 3);
  assert.ok(whyOk('trop cher pour lui') && !whyOk('trop cher') && !whyOk(null));

  const admin = await as(EMAILS.admin);
  const fresh = await db.query(`SELECT id FROM orders WHERE conf_status = 'new' AND agent_id IS NULL AND follow_status IS NULL AND NOT is_exchange ORDER BY id DESC LIMIT 5`);
  const [a, b, c, d, e] = fresh.map((r: any) => Number(r.id));
  const st = async (id: number) => (await db.query('SELECT conf_status FROM orders WHERE id = $1', [id]))[0].conf_status;
  // « Client annule », « Panier abandonné », a fake: refused without it, or with too few words
  await assert.rejects(call('orders.setConf', admin, { ids: [a], status: 'cancelled', reason: 'Prix trop cher' }), /Écrivez pourquoi/);
  await assert.rejects(call('orders.setConf', admin, { ids: [a], status: 'cancelled', reason: 'Panier abandonné', note: 'trop cher' }), /Écrivez pourquoi/);
  await assert.rejects(call('orders.setConf', admin, { ids: [b], status: 'fake', reason: 'Fausse commande', note: '   ' }), /Écrivez pourquoi/);
  assert.equal(await st(a), 'new');
  assert.equal(await st(b), 'new');
  // the offline queue of the phones follows the same rule
  const r: any = await call('orders.sync', admin, { actions: [{ clientId: 'why-sync-a', kind: 'conf', id: a, status: 'cancelled', reason: 'Prix trop cher' }] });
  assert.equal(r.results[0].ok, false);
  assert.equal(await st(a), 'new');
  // with it: done
  await call('orders.setConf', admin, { ids: [a], status: 'cancelled', reason: 'Prix trop cher', note: 'il le veut à 3000 DA' });
  await call('orders.setConf', admin, { ids: [b], status: 'fake', reason: 'Fausse commande', note: 'le numéro est celui d’un voisin' });
  assert.equal(await st(a), 'cancelled');
  assert.equal(await st(b), 'fake');
  // a wrong number and a duplicate need none
  await call('orders.setConf', admin, { ids: [c], status: 'wrong_number', reason: 'Faux numéro' });
  await call('orders.setConf', admin, { ids: [d], status: 'duplicate' });
  assert.equal(await st(c), 'wrong_number');
  assert.equal(await st(d), 'duplicate');
  // « ↶ Annuler » of a cancel asks nothing
  await call('orders.setConf', admin, { ids: [e], status: 'cancelled', reason: 'Autre', note: 'il ne veut plus du tout' });
  const last: any = await call('orders.lastChange', admin, { id: e });
  assert.ok(last);
  await call('orders.undo', admin, { id: e });
  assert.notEqual(await st(e), 'cancelled');
});
