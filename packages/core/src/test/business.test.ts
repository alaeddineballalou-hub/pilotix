// A store's kind of business (shared business.ts, the owner 21 Dec 2026): « produits » for every store opened before it
// (« do not change anything for kids joy and baby joy »), a service chosen once at the seller's sign-up (« when we create
// shop we choose the type of business »), and the same for all the seller's boutiques (« we do not mix the seller with
// different type of business »). A partner's space never has one.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { migrate, migrateAll, pgliteTenancy, seedBase, Tenancy } from '../index';
import { accountByEmail, addStore, confirmSignup, loadShop, nextBusiness, platformSettings, shopInfo, shopStatus, startSignup } from '../platform';

const PW = 'Seller-Password-1';
let phoneN = 0;
const tph = () => `066${String(++phoneN).padStart(7, '0')}`;

async function server() {
  const { PGlite } = await import('@electric-sql/pglite');
  const t = pgliteTenancy(new PGlite() as any);
  await migrate(t.shop('public'), (sql) => t.exec('public', sql));
  await seedBase(t.shop('public'), { email: 'owner@babyjoy.dz', password: 'Owner-Password-1', name: 'Amine' });
  await migrateAll(t);
  return t;
}

/** A sign-up confirmed from its e-mail: its store (or null: the account alone, its first store made inside). */
async function signUp(t: Tenancy, email: string, storeName: string, extra: Record<string, unknown> = {}) {
  const mail: any = await startSignup(t, { name: 'Seller', email, phone: tph(), password: PW, storeName, language: 'fr', terms: true, ...extra }, null);
  const made: any = await confirmSignup(t, mail.token);
  return { shop: made.shop as { id: number; business: string; kind: string } | null, account: (await accountByEmail(t, email))! };
}

test('the stores opened before keep selling products: nothing changes for them', async () => {
  const t = await server();
  const store = (await loadShop(t, { primary: true }))!;
  assert.equal(store.business, 'produits');
  const set = await platformSettings(t);
  assert.equal(shopInfo(store, shopStatus(store, Date.now(), set.trial.graceDays), set, Date.now()).business, 'produits');
  // a sign-up that says nothing: products, as before
  const plain = await signUp(t, 'plain@shop.dz', 'Plain Shop');
  assert.equal(plain.shop!.business, 'produits');
});

test('the kind chosen at the sign-up is the store’s, and every other boutique of the seller has it (never mixed)', async () => {
  const t = await server();
  const nour = await signUp(t, 'nour@centre.dz', 'Centre Nour', { business: 'formation' });
  assert.equal(nour.shop!.business, 'formation');
  assert.deepEqual(await nextBusiness(t, nour.account), { business: 'formation', fixed: true });
  // another boutique: the first one's, whatever is sent
  const second = await addStore(t, nour.account, { name: 'Centre Nour Oran', business: 'salon' });
  assert.equal(second.business, 'formation');
  // even if its own row said otherwise, a seller's boutique reads its first boutique's
  await t.platform.query(`UPDATE platform.shops SET business = 'produits' WHERE id = $1`, [second.id]);
  assert.equal((await loadShop(t, { id: second.id }))!.business, 'formation');
});

test('an account opened without a store: its first store takes the sign-up’s choice, or the one picked at the picker', async () => {
  const t = await server();
  const a = await signUp(t, 'cabinet@sante.dz', '', { business: 'cabinet' });
  assert.equal(a.shop, null);
  assert.deepEqual(await nextBusiness(t, a.account), { business: 'cabinet', fixed: false });
  assert.equal((await addStore(t, a.account, { name: 'Cabinet Amel' })).business, 'cabinet');

  const b = await signUp(t, 'ecole@savoir.dz', '', { business: 'formation' });
  assert.equal((await addStore(t, b.account, { name: 'École Savoir', business: 'ecole' })).business, 'ecole');
  assert.deepEqual(await nextBusiness(t, b.account), { business: 'ecole', fixed: true });
});

test('a partner’s space never has a kind of business, and a wrong one is refused', async () => {
  const t = await server();
  const ag = await signUp(t, 'chef@agence.dz', 'Agence Rapide', { kind: 'agency', business: 'formation' });
  assert.equal(ag.shop!.kind, 'agency');
  assert.equal(ag.shop!.business, 'produits');
  const set = await platformSettings(t);
  const s = (await loadShop(t, { id: ag.shop!.id }))!;
  assert.equal(shopInfo(s, shopStatus(s, Date.now(), set.trial.graceDays), set, Date.now()).business, undefined);
  await assert.rejects(startSignup(t, { name: 'X', email: 'x@shop.dz', phone: tph(), password: PW, storeName: 'X Shop', language: 'fr', terms: true, business: 'casino' }, null));
  // the database refuses an unknown one too
  await assert.rejects(t.platform.query(`UPDATE platform.shops SET business = 'casino' WHERE id = $1`, [s.id]));
});
