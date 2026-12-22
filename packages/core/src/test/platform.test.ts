// Several shops on one server: each in its own schema (nothing shared), the login index, trials and payments, menus
// by plan, the control room's rules, the demo shop.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanSoon, effectiveFeatures, featureOn, JOB_FEATURES, PROC_FEATURES, procFeature, routeAllowed, soonHas } from '@pilotix/shared';
import {
  call,
  Ctx,
  FEATURE_OFF,
  FEATURE_SOON,
  loadShop,
  login,
  migrate,
  migrateAll,
  MIGRATIONS,
  PCtx,
  pgliteTenancy,
  platformCall,
  seedBase,
  shopAllows,
  shopCtx,
  shopIdOfEmail,
  shopInfo,
  shopStatus,
  staffLogin,
  Tenancy,
} from '../index';
import { landingStore } from '../modules/landingquery';
import { groupLimits, productLimits } from '../modules/adslaunch';
import { campaignsProcs } from '../modules/campaigns';
import { landingProcs } from '../modules/landing';
import { pageLinksProcs } from '../modules/pagelinks';
import { PLATFORM_MIGRATIONS } from '../platform/schema';
import {
  accountByEmail,
  accountResetRequest,
  addStore,
  adminMaySetPassword,
  attachProfile,
  checkAccountPassword,
  checkPhoneCode,
  confirmSignup,
  deleteStoreByOwner,
  dropPhoneCode,
  membershipsOf,
  newPhoneCode,
  newSignupCode,
  passwordFromLink,
  PHONE_CODE,
  PHONE_CODES_FULL,
  phoneCodesLastHour,
  phoneProblem,
  phoneStep,
  propagateProfilePassword,
  setAccountPhone,
  shopThread,
  shopThreads,
  socialAccount,
  shopWrite,
  startSignup,
  storeChoices,
  storeReferrals,
  takeDueReminders,
} from '../platform';
import { bootstrapPlatform, platformSettings, provisionShop, removeDemoShops, setPlatformSetting, syncPrimaryStore } from '../platform/shops';
import { getSetting, setSetting } from '../settings';

/** a new team member's phone (required, one per person) */
let phoneN = 0;
const tph = () => `076${String(++phoneN).padStart(7, '0')}`;

const OWNER = { email: 'owner@boutique.dz', password: 'Owner-Password-1' };
const DAY = 86_400_000;

async function server() {
  const { PGlite } = await import('@electric-sql/pglite');
  const pg = new PGlite();
  const t = pgliteTenancy(pg as any);
  // the server as it was before: one shop in "public", its admin, a product
  await migrate(t.shop('public'), (sql) => t.exec('public', sql));
  await seedBase(t.shop('public'), { ...OWNER, name: 'Amine' });
  await t.shop('public').query(`INSERT INTO products (name, sku, price) VALUES ('Vélo', 'VELO', 9000)`);
  // the update: the platform and its first start
  const applied = await migrateAll(t);
  const { staff } = await staffLogin(t, OWNER.email, OWNER.password);
  const pctx: PCtx = { t, staff, now: () => Date.now() };
  const p = <T = any>(name: string, input: unknown = {}, as: PCtx = pctx) => platformCall(name, as, input) as Promise<T>;
  return { t, pg, applied, staff, pctx, p };
}

/** A store made from the control room; its owner chooses a password from the invitation e-mail. */
async function invite(t: Tenancy, p: (name: string, input?: unknown) => Promise<any>, input: Record<string, unknown>, password: string) {
  const made = await p('p.shops.create', input);
  if (made.mail.kind === 'invite') await passwordFromLink(t, made.mail.token, password);
  return { ...made, password };
}

async function shopUserCtx(t: Tenancy, schema: string, email: string, password: string, shop?: Ctx['shop']): Promise<Ctx> {
  const db = t.shop(schema);
  return { db, session: await login(db, email, password), now: () => Date.now(), emit: () => {}, shop };
}

test('first start: the existing shop becomes shop #1, its admin the platform owner', async () => {
  const { t, applied, staff } = await server();
  assert.deepEqual(applied.platform, ['p001_platform', 'p002_accounts_signup_domains', 'p003_accounts_privacy', 'p004_turnstile', 'p005_agencies', 'p006_marketers', 'p007_account_phone', 'p008_pro_marketers', 'p009_fraud_reputation', 'p010_protection_history', 'p011_buyer_quality', 'p012_pilot_ai', 'p013_ai_usage', 'p014_lahja', 'p015_darija_book', 'p016_vocab', 'p017_old_slugs', 'p018_social', 'p019_seller_plan', 'p020_social_ig', 'p021_social_hooks', 'p022_social_comments', 'p023_password_by', 'p024_revoked_tokens', 'p025_social_deletions', 'p026_social_confirm', 'p027_staff_totp', 'p028_pilot_release', 'p029_social_manager', 'p030_pilot_exams', 'p031_pilotix_lessons', 'p032_exam_plan', 'p033_spy_searches', 'p034_case_tests', 'p035_shared_login_sync', 'p036_shops_owner_index', 'p037_payment_claims', 'p038_ai_credits', 'p039_referral_period', 'p040_mcp', 'p041_mcp_log', 'p042_mcp_uploads', 'p043_social_part', 'p044_social_ads_picked', 'p045_notification_devices', 'p046_agency_alerts', 'p047_shields', 'p048_bill', 'p049_business', 'p050_account_two_step', 'p051_mcp_client_secret']);
  assert.deepEqual(applied.public, []);
  const s1 = (await loadShop(t, { primary: true }))!;
  assert.equal(s1.schema, 'public');
  assert.equal(s1.neverExpires, true);
  assert.equal(s1.plan?.code, 'interne');
  assert.equal(await shopIdOfEmail(t, ' OWNER@boutique.dz '), s1.id);
  assert.equal(staff.role, 'owner');
  assert.equal(staff.email, OWNER.email);
  // the person already in the store got an account (same password), and owns shop #1
  const acc = (await accountByEmail(t, OWNER.email))!;
  assert.equal(acc.verified, true);
  assert.ok(await checkAccountPassword(t, OWNER.email, OWNER.password));
  assert.equal(s1.ownerAccountId, acc.id);
  assert.match(s1.referralCode ?? '', /^[A-Z2-9]{6}$/);

  // the plans offered at the start
  const plans = await t.platform.query('SELECT code FROM platform.plans ORDER BY sort');
  assert.deepEqual(plans.map((r: any) => r.code), ['interne', 'essentiel', 'pro', 'business']);
  // a second start changes nothing
  const again = await migrateAll(t);
  assert.deepEqual(again.platform, []);
  assert.equal((await t.platform.query('SELECT count(*)::int AS n FROM platform.shops'))[0].n, 1);
  assert.equal((await t.platform.query('SELECT count(*)::int AS n FROM platform.staff'))[0].n, 1);
});

test('a new shop: its own schema, its own admin, nothing shared', async () => {
  const { t, p } = await server();
  const pro = (await p<any[]>('p.plans.list')).find((x) => x.code === 'pro');
  const made = await invite(t, p, { name: 'Bébé Confort Oran', ownerName: 'Karim', ownerEmail: 'Karim@Oran.dz', ownerPhone: '0550 00 00 00', planId: pro.id, trialDays: 14 }, 'Karim-Password-1');
  assert.equal(made.slug, 'bebe-confort-oran');
  // Pilotix never sees a password: an invitation by e-mail (the link only goes in the e-mail)
  assert.equal(made.invited, true);
  assert.equal(made.mail.kind, 'invite');
  assert.equal('password' in (await p('p.shops.get', { id: made.id })), false);
  const s2 = (await loadShop(t, { id: made.id }))!;
  assert.equal(s2.schema, `shop_${made.id}`);
  assert.equal((await t.shop(s2.schema).query('SELECT count(*)::int AS n FROM schema_migrations'))[0].n, MIGRATIONS.length);
  assert.equal(await shopIdOfEmail(t, 'karim@oran.dz'), s2.id);
  // its admin logs in to its own shop only
  const k = await shopUserCtx(t, s2.schema, 'karim@oran.dz', made.password);
  assert.equal(k.session.isAdmin, true);
  await assert.rejects(login(t.shop('public'), 'karim@oran.dz', made.password));
  // nothing of shop #1 is visible in shop 2, and the reverse
  assert.equal((await t.shop(s2.schema).query('SELECT count(*)::int AS n FROM products'))[0].n, 0);
  await t.shop(s2.schema).query(`INSERT INTO products (name, sku, price) VALUES ('Poussette', 'VELO', 12000)`); // same SKU: another shop
  assert.equal((await t.shop('public').query(`SELECT name FROM products WHERE sku = 'VELO'`))[0].name, 'Vélo');
  assert.equal((await t.shop(s2.schema).query(`SELECT name FROM products WHERE sku = 'VELO'`))[0].name, 'Poussette');
  // an order made in shop 2: its own numbers, its own history
  const pid = Number((await t.shop(s2.schema).query(`SELECT id FROM products WHERE sku = 'VELO'`))[0].id);
  const o: any = await call('orders.create', k, { customerName: 'Client Oran', phone: '0661223344', wilayaId: 31, commune: 'Oran', items: [{ productId: pid, variantId: null, qty: 1 }] });
  assert.ok(o.ref);
  assert.equal((await t.shop(s2.schema).query('SELECT count(*)::int AS n FROM orders'))[0].n, 1);
  assert.equal((await t.shop('public').query('SELECT count(*)::int AS n FROM orders'))[0].n, 0);
  assert.ok((await t.shop(s2.schema).query('SELECT count(*)::int AS n FROM order_events'))[0].n >= 1);
  // the shop's name in its own settings
  assert.equal((await t.shop(s2.schema).query(`SELECT value->>'name' AS n FROM settings WHERE key = 'shop'`))[0].n, 'Bébé Confort Oran');
});

test('store names: one per shop, unique, the first part of its links (site/<store>/<page>)', async () => {
  const { t, p } = await server();
  // shop #1: its name on the platform is the one of its « Lien des pages » (here made from the shop's name)
  const s1 = (await loadShop(t, { primary: true }))!;
  assert.equal(s1.slug, await landingStore(t.shop('public')));
  const biz = (await p<any[]>('p.plans.list')).find((x) => x.code === 'business');
  const shop = (name: string, slug?: string, email = `${Math.random().toString(36).slice(2, 8)}@x.dz`) =>
    p('p.shops.create', { name, slug, ownerName: 'Karim', ownerEmail: email, planId: biz.id, trialDays: 14 });
  // the app's own words, a bad format, a name already taken: refused
  await assert.rejects(shop('API', 'api'), /réservé/);
  await assert.rejects(shop('X', 'a'), /invalide/);
  await assert.rejects(shop('Copie', s1.slug), /déjà pris/);
  // a name made from « Admin »: never the app's word
  assert.equal((await shop('Admin')).slug, 'admin-boutique');
  const made = await shop('Bébé Oran', undefined, 'karim@oran.dz');
  assert.equal(made.slug, 'bebe-oran');
  await passwordFromLink(t, made.mail.token, 'Karim-Password-1');
  made.password = 'Karim-Password-1';
  // shop 2: its name is in its own settings (its pages, its llms.txt) and it cannot change it itself
  const s2 = (await loadShop(t, { id: made.id }))!;
  const db2 = t.shop(s2.schema);
  assert.equal(await landingStore(db2), 'bebe-oran');
  const k = await shopUserCtx(t, s2.schema, 'karim@oran.dz', made.password, shopCtx(s2, shopStatus(s2, Date.now(), 3)));
  const g2: any = await call('landing.settings.get', k, {});
  assert.equal(g2.store, 'bebe-oran');
  assert.equal(g2.storeFixed, true);
  await call('landing.settings.save', k, { ...g2.settings, storeSlug: 'autre-nom', capiToken: '' });
  assert.equal(await landingStore(db2), 'bebe-oran');
  // shop #1 too: its link was chosen once and never changes (Landing pages › Réglages shows it fixed, the platform keeps it)
  const a1 = await shopUserCtx(t, 'public', OWNER.email, OWNER.password, shopCtx(s1, shopStatus(s1, Date.now(), 3)));
  const g1: any = await call('landing.settings.get', a1, {});
  assert.equal(g1.storeFixed, true);
  await call('landing.settings.save', a1, { ...g1.settings, storeSlug: 'ma-boutique', capiToken: '' });
  assert.equal(await landingStore(t.shop('public')), s1.slug);
  await syncPrimaryStore(t);
  assert.equal((await loadShop(t, { primary: true }))!.slug, s1.slug);
  // nor the control room: another link is refused, the same one is fine with the other changes
  await assert.rejects(p('p.shops.update', { id: s2.id, slug: 'bebe-confort' }), /ne change jamais/);
  await assert.rejects(p('p.shops.update', { id: s1.id, slug: 'boutique-amine' }), /ne change jamais/);
  await p('p.shops.update', { id: s2.id, slug: 'bebe-oran', name: 'Bébé Oran 2' });
  assert.equal((await loadShop(t, { id: s2.id }))!.name, 'Bébé Oran 2');
  assert.equal(await landingStore(db2), 'bebe-oran');
  // shop #1's new shop name does not move its links
  await setSetting(t.shop('public'), 'shop', { ...(await getSetting(t.shop('public'), 'shop')), name: 'Bébé Confort' });
  await syncPrimaryStore(t);
  assert.equal((await loadShop(t, { primary: true }))!.slug, s1.slug);
  assert.equal(await landingStore(t.shop('public')), s1.slug);
  // a later start puts every other shop's name back in its settings
  await db2.query(`UPDATE settings SET value = jsonb_set(value, '{storeSlug}', '"x-y"') WHERE key = 'landing'`);
  await migrateAll(t);
  assert.equal(await landingStore(db2), 'bebe-oran');
});

test('one e-mail, several stores: one account, one password, chosen by the person only', async () => {
  const { t, p } = await server();
  const plan = (await p<any[]>('p.plans.list')).find((x) => x.code === 'business');
  // a store for an e-mail that already has an account: added to it, its password unchanged
  const two = await p('p.shops.create', { name: 'Deuxième', ownerName: 'Amine', ownerEmail: OWNER.email, planId: plan.id, trialDays: 7 });
  assert.equal(two.mail.kind, 'added');
  assert.equal(two.invited, false);
  assert.deepEqual((await membershipsOf(t, OWNER.email)).map((m) => m.schema), ['public', `shop_${two.id}`]);
  await shopUserCtx(t, `shop_${two.id}`, OWNER.email, OWNER.password);
  const choices = await storeChoices(t, OWNER.email);
  assert.equal(choices.length, 2);
  assert.ok(choices.every((c) => c.owner));
  // Lina's store; Lina adds Amine to her team: Amine keeps his own password (the one Lina typed does nothing)
  const lina = await invite(t, p, { name: 'Shop Lina', ownerName: 'Lina', ownerEmail: 'lina@deux.dz', planId: plan.id, trialDays: 7 }, 'Lina-Password-1');
  const ls = `shop_${lina.id}`;
  const lc = await shopUserCtx(t, ls, 'lina@deux.dz', 'Lina-Password-1');
  const user = { name: 'Amine', password: 'mot-de-passe-de-lina', roles: ['confirmation'], language: 'fr' };
  const added: any = await call('users.create', lc, { phone: tph(), ...user, email: OWNER.email });
  const at = await attachProfile(t, ls, added.id);
  assert.equal(at?.existing, true);
  await assert.rejects(login(t.shop(ls), OWNER.email, 'mot-de-passe-de-lina'));
  await shopUserCtx(t, ls, OWNER.email, OWNER.password);
  // Lina may not set Amine's password (he works in other stores, he owns some); she may for her own agent
  assert.equal(await adminMaySetPassword(t, lina.id, OWNER.email), false);
  const agent: any = await call('users.create', lc, { phone: tph(), ...user, name: 'Agent', email: 'agent@deux.dz', password: 'agent-pass-1' });
  await attachProfile(t, ls, agent.id);
  assert.equal(await adminMaySetPassword(t, lina.id, 'agent@deux.dz'), true);
  assert.equal(await adminMaySetPassword(t, lina.id, 'lina@deux.dz'), false); // the owner
  // Amine changes his password in one store: every store follows, old sessions end
  const a2 = await shopUserCtx(t, ls, OWNER.email, OWNER.password);
  await call('me.password', a2, { current: OWNER.password, next: 'Nouveau-Pass-9' });
  await propagateProfilePassword(t, ls, added.id);
  await shopUserCtx(t, 'public', OWNER.email, 'Nouveau-Pass-9');
  await shopUserCtx(t, `shop_${two.id}`, OWNER.email, 'Nouveau-Pass-9');
  assert.ok(await checkAccountPassword(t, OWNER.email, 'Nouveau-Pass-9'));
  // « Mot de passe oublié »: one link, every store; an agent (nobody's admin): 2 a month
  const r = (await accountResetRequest(t, 'agent@deux.dz'))!;
  assert.equal(r.kind, 'link');
  await passwordFromLink(t, (r as any).token, 'Agent-Pass-2');
  await shopUserCtx(t, ls, 'agent@deux.dz', 'Agent-Pass-2');
  await assert.rejects(passwordFromLink(t, (r as any).token, 'Agent-Pass-3'), /plus valable/);
  const r2 = (await accountResetRequest(t, 'agent@deux.dz'))!;
  await passwordFromLink(t, (r2 as any).token, 'Agent-Pass-3');
  assert.equal((await accountResetRequest(t, 'agent@deux.dz'))!.kind, 'limit');
  assert.equal((await accountResetRequest(t, OWNER.email))!.kind, 'link');
  assert.equal(await accountResetRequest(t, 'nobody@nowhere.dz'), null);
  // a closed account leaves the index
  const ag = await shopUserCtx(t, ls, 'agent@deux.dz', 'Agent-Pass-3');
  await call('me.delete', ag, { password: 'Agent-Pass-3' });
  assert.deepEqual(await membershipsOf(t, 'agent@deux.dz'), []);
});

test('sign-up: confirmed by e-mail, the store on the trial plan, referral reward at the first payment', async () => {
  const { t, p } = await server();
  const s1 = (await loadShop(t, { primary: true }))!;
  const form = { name: 'Yasmine', email: 'Yasmine@Shop.dz', phone: '0661 00 00 01', password: 'yasmine-pass', storeName: 'Yasmine Shop', language: 'fr', referral: s1.referralCode, terms: true };
  await assert.rejects(startSignup(t, { ...form, terms: false }, '1.2.3.4'), /conditions/);
  await assert.rejects(startSignup(t, { ...form, slug: 'api' }, '1.2.3.4'), /réservé/);
  await assert.rejects(startSignup(t, { ...form, referral: 'ZZZZZZ' }, '1.2.3.4'), /parrainage/);
  await assert.rejects(startSignup(t, { ...form, phone: '' }, '1.2.3.4'), /obligatoire/);
  await assert.rejects(startSignup(t, { ...form, phone: '021 00 00 00' }, '1.2.3.4'), /Numéro invalide/);
  const m = (await startSignup(t, form, '1.2.3.4'))!;
  assert.equal(m.kind, 'confirm');
  // nothing made before the e-mail is confirmed
  assert.equal(await accountByEmail(t, 'yasmine@shop.dz'), null);
  const done: any = await confirmSignup(t, (m as any).token);
  assert.equal(done.shop.slug, 'yasmine-shop');
  assert.equal(done.shop.selfSignup, true);
  assert.equal(done.shop.plan.code, 'pro');
  assert.equal(done.account.verified, true);
  // the number given at sign-up is the account's, not proven yet (the WhatsApp code does that)
  assert.equal(done.account.phone, '0661000001');
  assert.equal(done.account.phoneVerified, false);
  await shopUserCtx(t, done.shop.schema, 'yasmine@shop.dz', 'yasmine-pass');
  await assert.rejects(confirmSignup(t, (m as any).token), /plus valable/);
  // the same e-mail again: « you already have an account » (nothing made)
  assert.equal((await startSignup(t, form, '1.2.3.4'))!.kind, 'exists');
  // a second store from the account menu, up to the limit
  await p('p.settings.save', { signup: { open: true, maxStores: 2 } });
  // (a plan without its own number of boutiques: the platform's general number)
  await t.platform.query('UPDATE platform.plans SET max_stores = NULL');
  const acc = (await accountByEmail(t, 'yasmine@shop.dz'))!;
  const b = await addStore(t, acc, { name: 'Yasmine Bébé' });
  assert.equal(b.ownerAccountId, acc.id);
  await assert.rejects(addStore(t, acc, { name: 'Trois' }), /maximum/);
  // the dashboard counts it; the referrer gets its month at the first payment
  const d = await p('p.dashboard');
  // one plan per seller: Yasmine's second boutique follows her first one (a seller signs up once)
  assert.equal(d.signups.week, 1);
  assert.equal(d.counts.linked, 1);
  const shopUntil = (await loadShop(t, { id: s1.id }))!.paidUntil;
  const pay = await p('p.payments.add', { shopId: done.shop.id, amount: 7900, method: 'baridimob', months: 1 });
  assert.match(pay.receiptNo, /^PX-\d{4}-0001$/);
  // shop #1 never expires: its referral is recorded, no months added
  assert.equal(pay.rewarded, null);
  assert.equal((await loadShop(t, { id: s1.id }))!.paidUntil, shopUntil);
  const refs = await storeReferrals(t, s1.id);
  assert.equal(refs.list.length, 1);
  // a store brought by Yasmine's store: Yasmine gets a free month when it pays
  // one number = one account, said to nobody who has not proven the number: the sign-up answers as usual, and the
  // other account does not get Yasmine's number (asked at its first login)
  const other = (await startSignup(t, { ...form, email: 'other@x.dz', storeName: 'Other Shop', referral: undefined }, '1.2.3.5'))!;
  assert.equal(other.kind, 'confirm');
  assert.equal(((await confirmSignup(t, (other as any).token)) as any).account.phone, null);
  assert.equal((await accountByEmail(t, 'yasmine@shop.dz'))!.phone, '0661000001');
  const m2 = (await startSignup(t, { ...form, email: 'nadia@x.dz', phone: '0661000002', name: 'Nadia', storeName: 'Nadia Beauty', referral: done.shop.referralCode }, '1.2.3.5'))!;
  const n: any = await confirmSignup(t, (m2 as any).token);
  const before = Date.parse((await loadShop(t, { id: done.shop.id }))!.paidUntil!);
  const pay2 = await p('p.payments.add', { shopId: n.shop.id, amount: 7900, method: 'cash', months: 1 });
  assert.deepEqual(pay2.rewarded, { shop: 'Yasmine Shop', months: 1 });
  assert.equal(pay2.mails[0].kind, 'reward');
  assert.ok(Date.parse((await loadShop(t, { id: done.shop.id }))!.paidUntil!) - before > 27 * DAY);
  // only the first payment counts
  assert.equal((await p('p.payments.add', { shopId: n.shop.id, amount: 7900, method: 'cash', months: 1 })).rewarded, null);
  // sign-ups closed: refused
  await p('p.settings.save', { signup: { open: false, maxStores: 2 } });
  await assert.rejects(startSignup(t, { ...form, email: 'z@z.dz' }, '1.2.3.6'), /fermées/);
});

test('only the owner deletes a store; Pilotix cannot open it, only suspend it', async () => {
  const { t, p } = await server();
  const plan = (await p<any[]>('p.plans.list')).find((x) => x.code === 'pro');
  const made = await invite(t, p, { name: 'A Supprimer', ownerName: 'Omar', ownerEmail: 'omar@x.dz', planId: plan.id, trialDays: 7 }, 'Omar-Password-1');
  const s = (await loadShop(t, { id: made.id }))!;
  const omar = (await accountByEmail(t, 'omar@x.dz'))!;
  const other = (await accountByEmail(t, OWNER.email))!;
  await assert.rejects(deleteStoreByOwner(t, other, s.id, OWNER.password, s.name), /propriétaire/);
  await assert.rejects(deleteStoreByOwner(t, omar, s.id, 'wrong', s.name), /Mot de passe incorrect/);
  await assert.rejects(deleteStoreByOwner(t, omar, s.id, 'Omar-Password-1', 'autre nom'), /nom de la boutique/);
  await deleteStoreByOwner(t, omar, s.id, 'Omar-Password-1', 'a supprimer');
  const gone = (await loadShop(t, { id: s.id }))!;
  assert.equal(gone.status, 'deleted');
  assert.equal(gone.slug, `deleted-${s.id}`);
  assert.equal((await t.platform.query(`SELECT 1 FROM pg_namespace WHERE nspname = $1`, [s.schema])).length, 0);
  assert.deepEqual(await membershipsOf(t, 'omar@x.dz'), []);
  await assert.rejects(p('p.shops.setStatus', { id: s.id, status: 'active' }), /supprimée/);
  // the control room has no « open as » nor « new admin password » any more
  await assert.rejects(p('p.shops.resetAdminPassword', { id: s.id, profileId: 1 }), /inconnue/);
  // shop #1 can never be deleted
  const s1 = (await loadShop(t, { primary: true }))!;
  await assert.rejects(deleteStoreByOwner(t, other, s1.id, OWNER.password, s1.name), /ne peut pas/);
});

test('numbers only, and the plan limits: accounts, livreurs, orders per month, stores per owner', async () => {
  const { t, p } = await server();
  const plan = (await p<any[]>('p.plans.list')).find((x) => x.code === 'essentiel');
  await p('p.plans.save', { id: plan.id, name: plan.name, priceMonth: plan.priceMonth, priceYear: 39000, features: plan.features, maxUsers: 10, maxDrivers: 1, maxOrdersMonth: 1, public: true, active: true });
  const made = await invite(t, p, { name: 'Compteurs', ownerName: 'Rania', ownerEmail: 'rania@x.dz', planId: plan.id, trialDays: 14 }, 'Rania-Password-1');
  const s = (await loadShop(t, { id: made.id }))!;
  const c = await shopUserCtx(t, s.schema, 'rania@x.dz', 'Rania-Password-1', shopCtx(s, shopStatus(s, Date.now(), 3)));
  const user = { name: 'Livreur', password: 'livreur-pass-1', roles: ['livreur'], language: 'fr' };
  await call('users.create', c, { phone: tph(), ...user, email: 'l1@x.dz' });
  await assert.rejects(call('users.create', c, { phone: tph(), ...user, email: 'l2@x.dz' }), /1 livreur actif/);
  const agent: any = await call('users.create', c, { phone: tph(), ...user, roles: ['confirmation'], email: 'a1@x.dz' });
  await assert.rejects(call('users.update', c, { id: agent.id, roles: ['confirmation', 'livreur'] }), /1 livreur actif/);
  // the control room: numbers only (no names, no e-mails of the team)
  const g = await p('p.shops.get', { id: made.id });
  assert.deepEqual(g.usage, { users: 3, drivers: 1, ordersMonth: 0, ordersLastMonth: 0, ordersTotal: 0, ownerStores: 1 });
  assert.equal(g.admins, undefined);
  assert.equal(g.limits.maxDrivers, 1);
  assert.equal(g.ownerAccount.email, 'rania@x.dz');
  // 2 orders with a plan of 1 a month: still taken (no customer lost), the store is « over »
  await t.shop(s.schema).query(`INSERT INTO products (name, sku, price) VALUES ('P', 'P1', 1000)`);
  const pid = Number((await t.shop(s.schema).query(`SELECT id FROM products WHERE sku = 'P1'`))[0].id);
  for (const ph of ['0661000001', '0661000002']) await call('orders.create', c, { customerName: 'Client', phone: ph, wilayaId: 16, commune: 'Alger', items: [{ productId: pid, variantId: null, qty: 1 }] });
  assert.equal((await p('p.shops.get', { id: made.id })).usage.ordersMonth, 2);
  const over = await p<any[]>('p.shops.list', { state: 'over' });
  assert.deepEqual(over.map((x) => x.id), [made.id]);
  assert.equal(over[0].limits.over.orders, true);
  // the owner's stores: their own limit
  await p('p.shops.update', { id: made.id, ownerMaxStores: 1 });
  await assert.rejects(addStore(t, (await accountByEmail(t, 'rania@x.dz'))!, { name: 'Encore' }), /maximum/);
});

test('messages between a store and Pilotix; reminders once per end date', async () => {
  const { t, p } = await server();
  const plan = (await p<any[]>('p.plans.list')).find((x) => x.code === 'pro');
  const made = await invite(t, p, { name: 'Aide', ownerName: 'Sami', ownerEmail: 'sami@x.dz', planId: plan.id, trialDays: 2 }, 'Sami-Password-1');
  const w = await shopWrite(t, made.id, { name: 'Sami', email: 'sami@x.dz' }, { subject: 'Question', body: 'Comment ajouter un livreur ?' });
  assert.equal((await p('p.dashboard')).messages, 1);
  const list = await p<any[]>('p.support.list', {});
  assert.equal(list[0].unreadStaff, true);
  const r = await p('p.support.reply', { id: w.id, body: 'Dans Utilisateurs › Nouveau.' });
  assert.equal(r.mail.kind, 'answer');
  assert.equal((await shopThreads(t, made.id))[0].unreadShop, true);
  const th = await shopThread(t, made.id, w.id);
  assert.equal(th.messages.length, 2);
  await assert.rejects(shopThread(t, 999, w.id), /introuvable/);
  // the trial ends in 2 days: one reminder, once
  const due = await takeDueReminders(t);
  assert.deepEqual(due.map((d) => [d.shop, d.kind, d.to]), [['Aide', 'trial_end', 'sami@x.dz']]);
  assert.deepEqual(await takeDueReminders(t), []);
});

test('trial, grace, lock, payment', async () => {
  const t0 = Date.UTC(2026, 9, 1, 10);
  const base = { status: 'active' as const, neverExpires: false, paidUntil: null as string | null, trialEndsAt: new Date(t0 + 14 * DAY).toISOString() };
  assert.deepEqual(shopStatus(base, t0, 3), { state: 'trial', daysLeft: 14, locked: false });
  assert.deepEqual(shopStatus(base, t0 + 15 * DAY, 3), { state: 'grace', daysLeft: 2, locked: false });
  assert.deepEqual(shopStatus(base, t0 + 18 * DAY, 3), { state: 'expired', daysLeft: 0, locked: true });
  assert.deepEqual(shopStatus({ ...base, paidUntil: new Date(t0 + 40 * DAY).toISOString() }, t0 + 18 * DAY, 3), { state: 'active', daysLeft: 22, locked: false });
  assert.equal(shopStatus({ ...base, status: 'suspended' }, t0, 3).locked, true);
  assert.equal(shopStatus({ ...base, neverExpires: true, trialEndsAt: null }, t0 + 999 * DAY, 3).state, 'active');
  assert.equal(shopStatus({ ...base, trialEndsAt: null }, t0, 3).state, 'expired');

  const { t, p } = await server();
  const plan = (await p<any[]>('p.plans.list')).find((x) => x.code === 'essentiel');
  const made = await p('p.shops.create', { name: 'Payeur', ownerName: 'Paul', ownerEmail: 'p@pay.dz', planId: plan.id, trialDays: 10 });
  const trialEnd = Date.parse((await loadShop(t, { id: made.id }))!.trialEndsAt!);
  // paid during the trial: the month starts at the end of the trial (no day lost)
  const r1 = await p('p.payments.add', { shopId: made.id, amount: 3900, method: 'baridimob', months: 1, reference: 'BM-1' });
  assert.match(r1.receiptNo, /^PX-\d{4}-0001$/);
  const rc = await p('p.payments.receipt', { id: r1.id });
  assert.equal(rc.shop.name, 'Payeur');
  assert.equal(rc.amount, 3900);
  const end1 = Date.parse(r1.paidUntil);
  assert.ok(end1 - trialEnd > 27 * DAY && end1 - trialEnd < 32 * DAY);
  const r2 = await p('p.payments.add', { shopId: made.id, amount: 7800, method: 'ccp', months: 2 });
  assert.ok(Date.parse(r2.paidUntil) - end1 > 58 * DAY);
  // a payment typed by mistake: cancelled, the period goes back
  await assert.rejects(p('p.payments.void', { id: r2.id, reason: 'x' }), /Champ invalide/);
  const v = await p('p.payments.void', { id: r2.id, reason: 'erreur de saisie' });
  assert.equal(v.periodBack, true);
  assert.equal((await loadShop(t, { id: made.id }))!.paidUntil, r1.paidUntil);
  const list = await p('p.payments.list', { shopId: made.id });
  assert.equal(list.total, 3900);
  assert.equal(list.rows.length, 1);
  // suspended, then a payment reactivates it
  await p('p.shops.setStatus', { id: made.id, status: 'suspended', reason: 'impayé' });
  assert.equal((await loadShop(t, { id: made.id }))!.status, 'suspended');
  const r3 = await p('p.payments.add', { shopId: made.id, amount: 3900, method: 'cash', months: 1 });
  assert.equal(r3.reactivated, true);
  assert.equal((await loadShop(t, { id: made.id }))!.status, 'active');
  // never the owner's shop
  const s1 = (await loadShop(t, { primary: true }))!;
  await assert.rejects(p('p.shops.setStatus', { id: s1.id, status: 'suspended' }), /ne peut pas/);
  await assert.rejects(p('p.payments.add', { shopId: s1.id, amount: 1, method: 'cash', months: 1 }), /Pas de paiement/);
  // payments recorded before receipts existed get a number at the next start, after the year's last one
  await t.platform.query('UPDATE platform.payments SET receipt_no = NULL WHERE id = ANY($1)', [[r1.id, r3.id]]);
  await bootstrapPlatform(t);
  const nums = await t.platform.query('SELECT id, receipt_no FROM platform.payments WHERE shop_id = $1 ORDER BY id', [made.id]);
  const year = new Date().getUTCFullYear();
  assert.deepEqual(nums.map((x: any) => x.receipt_no), [`PX-${year}-0003`, `PX-${year}-0002`, `PX-${year}-0004`]);
  const r4 = await p('p.payments.add', { shopId: made.id, amount: 3900, method: 'cash', months: 1 });
  assert.equal(r4.receiptNo, `PX-${year}-0005`);
  // the journal
  const log = await p<any[]>('p.audit.list', { shopId: made.id });
  assert.deepEqual(
    log.map((l) => l.action).reverse(),
    ['shop.create', 'payment.add', 'payment.add', 'payment.void', 'shop.suspend', 'payment.add', 'payment.add'],
  );
});

test('AI social media manager: its own switch, the same as CM AI agent had (p029)', async () => {
  const { t, p } = await server();
  const plan = (await p<any[]>('p.plans.list')).find((x) => x.code === 'business');
  const off = await invite(t, p, { name: 'Sans CM', ownerName: 'Sami', ownerEmail: 's@sanscm.dz', planId: plan.id, trialDays: 14 }, 'Sans-Cm-Password-1');
  const on = await invite(t, p, { name: 'Avec CM', ownerName: 'Lina', ownerEmail: 'l@aveccm.dz', planId: plan.id, trialDays: 14 }, 'Avec-Cm-Password-1');
  // as before the AI social media manager had its own switch: a plan and a boutique without CM AI agent, one with it on top
  await t.platform.query(`UPDATE platform.plans SET features = '["dashboard", "pilotai", "-pilotai/cm"]'::jsonb WHERE code = 'pro'`);
  await t.platform.query(`UPDATE platform.shops SET features_off = '["pilotai/cm"]'::jsonb WHERE id = $1`, [off.id]);
  await t.platform.query(`UPDATE platform.shops SET features_on = '["pilotai/cm"]'::jsonb WHERE id = $1`, [on.id]);
  const sql = PLATFORM_MIGRATIONS.find(([n]) => n === 'p029_social_manager')![1];
  for (let i = 0; i < 2; i++) await t.exec('public', sql); // twice: nothing more the second time
  const pro = (await t.platform.query<{ features: string[] }>(`SELECT features FROM platform.plans WHERE code = 'pro'`))[0].features;
  assert.deepEqual(pro, ['dashboard', 'pilotai', '-pilotai/cm', '-pilotai/social']);
  assert.ok(featureOn(effectiveFeatures(pro), 'pilotai/notify') && !featureOn(effectiveFeatures(pro), 'pilotai/social'));
  const a = (await loadShop(t, { id: off.id }))!;
  const b = (await loadShop(t, { id: on.id }))!;
  assert.deepEqual(a.featuresOff, ['pilotai/cm', 'pilotai/social']);
  assert.deepEqual(b.featuresOn, ['pilotai/cm', 'pilotai/social']);
  assert.ok(!featureOn(effectiveFeatures(['*'], a.featuresOn, a.featuresOff), 'pilotai/social'));
  assert.ok(featureOn(effectiveFeatures(pro, b.featuresOn, b.featuresOff), 'pilotai/social'));
  // the page and its actions follow the switch (the calendar's actions are not CM AI agent's any more)
  assert.ok(routeAllowed(effectiveFeatures(['pilotai', '-pilotai/cm']), 'social') && !routeAllowed(pro, 'social') && !routeAllowed(pro, 'cm'));
  assert.deepEqual(['cm.plan.save', 'cm.plan.run', 'cm.feed'].map(procFeature), ['pilotai/social', 'pilotai/social', 'pilotai/cm']);
});

test('menus by plan, own changes per shop, enforced by the server', async () => {
  // the list rules
  assert.equal(effectiveFeatures(['*']), null);
  const ess = effectiveFeatures(['dashboard', 'commandes', 'produits', '-produits/achats']);
  assert.ok(featureOn(ess, 'produits') && featureOn(ess, 'produits/stock') && !featureOn(ess, 'produits/achats'));
  assert.ok(!featureOn(ess, 'pilotai') && !featureOn(ess, 'pilotai/messages') && featureOn(ess, 'accueil') && featureOn(ess, 'reglages'));
  const plus = effectiveFeatures(['dashboard', 'produits', '-produits/achats'], ['produits/achats', 'landing'], ['dashboard/sav']);
  assert.ok(featureOn(plus, 'produits/achats') && featureOn(plus, 'landing') && !featureOn(plus, 'dashboard/sav') && featureOn(plus, 'dashboard/overview'));
  assert.ok(!routeAllowed(ess, 'messages') && routeAllowed(ess, 'confirmation') && !routeAllowed(ess, 'produits', 'achats') && routeAllowed(ess, 'profil'));
  // AI Spy: its own page in AI Pilot's menu, still switched on and off with Marketing's AI Spy (marketing/spy)
  assert.ok(routeAllowed(effectiveFeatures(['marketing']), 'spy') && !routeAllowed(effectiveFeatures(['marketing', '-marketing/spy']), 'spy') && !routeAllowed(ess, 'spy'));
  // Espace créateur: its own page under Pilot Content in AI Pilot's menu, switched with Pilot Content (pilotai/social)
  assert.ok(routeAllowed(effectiveFeatures(['pilotai']), 'createur') && !routeAllowed(effectiveFeatures(['pilotai', '-pilotai/social']), 'createur') && !routeAllowed(effectiveFeatures(['dashboard']), 'createur'));
  // Influenceurs: its own page in Partenaires' menu, still switched on and off with Marketing's Influenceurs
  assert.ok(routeAllowed(effectiveFeatures(['marketing']), 'influenceurs') && !routeAllowed(effectiveFeatures(['marketing', '-marketing/influenceurs']), 'influenceurs') && !routeAllowed(ess, 'influenceurs'));

  const { t, p } = await server();
  const plan = (await p<any[]>('p.plans.list')).find((x) => x.code === 'essentiel');
  const made = await invite(t, p, { name: 'Menus', ownerName: 'Mehdi', ownerEmail: 'm@menus.dz', planId: plan.id, trialDays: 14 }, 'Menus-Password-1');
  const schema = `shop_${made.id}`;
  const ctxOf = async () => {
    const s = (await loadShop(t, { id: made.id }))!;
    return shopUserCtx(t, schema, 'm@menus.dz', 'Menus-Password-1', shopCtx(s, shopStatus(s, Date.now(), 3)));
  };
  let c = await ctxOf();
  await assert.rejects(call('dellal.inbox', c, {}), (e: any) => e.code === 'forbidden' && e.message === FEATURE_OFF);
  await assert.rejects(call('landing.list', c, {}), (e: any) => e.message === FEATURE_OFF);
  await call('orders.list', c, {});
  // turned on for this shop only
  await p('p.shops.features', { id: made.id, on: ['landing', 'pilotai'], off: ['pilotai/cm', 'nope', 'commandes/xyz'] });
  const s = (await loadShop(t, { id: made.id }))!;
  assert.deepEqual(s.featuresOn, ['landing', 'pilotai']);
  assert.deepEqual(s.featuresOff, ['pilotai/cm']);
  c = await ctxOf();
  await call('landing.list', c, {});
  await call('dellal.inbox', c, {});
  await assert.rejects(call('cm.feed', c, {}), (e: any) => e.message === FEATURE_OFF);
  // locked (expired): only the user's own account answers
  await p('p.shops.update', { id: made.id, trialEndsAt: new Date(Date.now() - 10 * DAY).toISOString() });
  c = await ctxOf();
  assert.equal(c.shop!.locked, true);
  await assert.rejects(call('orders.list', c, {}), (e: any) => e.code === 'payment_required');
  await call('me.get', c, {});
});

test('« Bientôt »: closed in every boutique, its actions refused, the agencies’ and marketers’ still open', async () => {
  // the list: known keys only, never one a shop cannot work without
  assert.deepEqual(cleanSoon(['marketing/influenceurs', 'nope', 'reglages', 'accueil/x', 'marketing/influenceurs', 'landing', 7]), ['marketing/influenceurs', 'landing']);
  assert.deepEqual(cleanSoon('marketing'), []);
  assert.ok(soonHas(['marketing'], 'marketing/influenceurs') && soonHas(['marketing/influenceurs'], 'marketing/influenceurs') && !soonHas(['marketing/influenceurs'], 'marketing'));
  // Influenceurs' own actions: the Agences', the Marketers', their bonuses and « Trouver un marketer Pro » are not its
  assert.deepEqual(
    ['partners.board', 'partners.refresh', 'partners.add', 'partners.lookup', 'partners.note', 'partners.ask', 'partners.revoke'].map(procFeature),
    Array(7).fill('marketing/influenceurs'),
  );
  assert.deepEqual(['partners.home', 'partners.find', 'partners.request', 'partners.link', 'partners.requestBonus', 'partners.pro.search', 'partners.askAgain'].map(procFeature), Array(7).fill(null));

  const { t, p } = await server();
  // Influenceurs is « Bientôt » until the control room opens it
  assert.deepEqual((await platformSettings(t)).soon.features, ['marketing/influenceurs']);
  const plan = (await p<any[]>('p.plans.list')).find((x) => x.code === 'pro');
  const made = await invite(t, p, { name: 'Bientot', ownerName: 'Lina', ownerEmail: 'l@bientot.dz', planId: plan.id, trialDays: 14 }, 'Bientot-Password-1');
  // even turned on for this shop on its own
  await p('p.shops.features', { id: made.id, on: ['marketing/influenceurs'], off: [] });
  const look = async () => {
    const s = (await loadShop(t, { id: made.id }))!;
    const set = await platformSettings(t);
    const st = shopStatus(s, Date.now(), set.trial.graceDays);
    return { ctx: shopCtx(s, st, set.soon.features), info: shopInfo(s, st, set, Date.now()) };
  };
  let { ctx, info } = await look();
  assert.deepEqual(ctx.soon, ['marketing/influenceurs']);
  assert.ok(!featureOn(ctx.features, 'marketing/influenceurs') && featureOn(ctx.features, 'marketing/publicite') && featureOn(ctx.features, 'landing'));
  assert.deepEqual(info.soon, ['marketing/influenceurs']);
  assert.ok(!routeAllowed(info.features, 'influenceurs') && routeAllowed(info.features, 'marketing', 'publicite'));
  const c = await shopUserCtx(t, `shop_${made.id}`, 'l@bientot.dz', 'Bientot-Password-1', ctx);
  await assert.rejects(call('partners.board', c, { days: 30 }), (e: any) => e.code === 'forbidden' && e.message === FEATURE_SOON);
  await assert.rejects(call('partners.add', c, { ig: '@nour.kids' }), (e: any) => e.message === FEATURE_SOON);
  assert.ok(shopAllows(ctx, 'partners.home').ok && shopAllows(ctx, 'partners.request').ok && shopAllows(ctx, 'partners.pro.search').ok);
  // a plan without Marketing: nothing to show « Bientôt » (its menu has no Influenceurs anyway)
  const ess = (await p<any[]>('p.plans.list')).find((x) => x.code === 'essentiel');
  const small = await invite(t, p, { name: 'Petite', ownerName: 'Omar', ownerEmail: 'o@petite.dz', planId: ess.id, trialDays: 14 }, 'Petite-Password-1');
  const s2 = (await loadShop(t, { id: small.id }))!;
  assert.equal(shopCtx(s2, shopStatus(s2, Date.now(), 3), ['marketing/influenceurs']).soon, undefined);
  assert.deepEqual(shopInfo(s2, shopStatus(s2, Date.now(), 3), await platformSettings(t), Date.now()).soon, []);
  // the owner's own shop too
  const own = (await loadShop(t, { primary: true }))!;
  const ownCtx = shopCtx(own, shopStatus(own, Date.now(), 3), ['marketing/influenceurs']);
  assert.ok(!featureOn(ownCtx.features, 'marketing/influenceurs') && featureOn(ownCtx.features, 'pilotai/messages'));
  assert.equal(shopCtx(own, shopStatus(own, Date.now(), 3)).features, null);

  // the control room: unknown keys and the always-on ones are dropped; an empty list opens everything again
  const saved = await p('p.settings.save', { soon: { features: ['marketing/influenceurs', 'accueil', 'nope', 'landing', 'landing'] } });
  assert.deepEqual(saved.soon.features, ['marketing/influenceurs', 'landing']);
  ({ ctx } = await look());
  assert.deepEqual(ctx.soon, ['marketing/influenceurs', 'landing']);
  assert.ok(!shopAllows(ctx, 'landing.list').ok);
  await p('p.settings.save', { soon: { features: [] } });
  ({ ctx, info } = await look());
  assert.equal(ctx.soon, undefined);
  assert.deepEqual(info.soon, []);
  assert.ok(featureOn(ctx.features, 'marketing/influenceurs') && shopAllows(ctx, 'partners.board').ok);
  // a save without « soon » keeps the list as it is
  await p('p.settings.save', { pro: { on: true, price: 2000 } });
  assert.deepEqual((await platformSettings(t)).soon.features, []);
  await assert.rejects(p('p.settings.save', { soon: { features: ['x'.repeat(61)] } }));
});

test('ads link to the shop’s own domain once it is ready, not to PILOTIX.ONLINE', async () => {
  const { t, p } = await server();
  const plan = (await p<any[]>('p.plans.list')).find((x) => x.code === 'pro');
  const made = await invite(t, p, { name: 'Domaine', ownerName: 'Sami', ownerEmail: 's@domaine.dz', planId: plan.id, trialDays: 14 }, 'Domaine-Password-1');
  const schema = `shop_${made.id}`;
  const db = t.shop(schema);
  const prod = (await db.query(`INSERT INTO products (name, sku, price, active) VALUES ('Poussette', 'POU', 8900, true) RETURNING id`))[0].id;
  await db.query(`INSERT INTO landing_pages (product_id, slug, title) VALUES ($1, 'poussette', 'Poussette')`, [prod]);
  const linkNow = async () => {
    const s = (await loadShop(t, { id: made.id }))!;
    const c = await shopUserCtx(t, schema, 's@domaine.dz', 'Domaine-Password-1', shopCtx(s, shopStatus(s, Date.now(), 3)));
    const list = await productLimits({ ...c, t, server: { publicUrl: 'https://pilotix.online', pagesUrl: () => '' } as any });
    return list.find((x) => x.id === Number(prod))!.landing!;
  };
  const store = (await loadShop(t, { id: made.id }))!.slug;
  let l = await linkNow();
  assert.equal(l.url, `https://pilotix.online/${store}/poussette`);
  assert.equal(l.own, false);
  // typed, not ready yet (its DNS, its proof): still the platform's address
  await t.platform.query(`UPDATE platform.shops SET domain = 'www.domaine.dz', domain_status = 'pending' WHERE id = $1`, [made.id]);
  assert.equal((await linkNow()).own, false);
  await t.platform.query(`UPDATE platform.shops SET domain_status = 'ok' WHERE id = $1`, [made.id]);
  l = await linkNow();
  assert.equal(l.url, 'https://www.domaine.dz/poussette');
  assert.equal(l.own, true);
});

test('page links: the own domain by default, Pilotix’s address when chosen or while the domain does not reach the server', async () => {
  const { t, p } = await server();
  const plan = (await p<any[]>('p.plans.list')).find((x) => x.code === 'pro');
  const made = await invite(t, p, { name: 'Liens', ownerName: 'Lina', ownerEmail: 'l@liens.dz', planId: plan.id, trialDays: 14 }, 'Liens-Password-1');
  const schema = `shop_${made.id}`;
  const db = t.shop(schema);
  const prod = (await db.query(`INSERT INTO products (name, sku, price, active) VALUES ('Tricycle', 'TRI', 11200, true) RETURNING id`))[0].id;
  await db.query(`INSERT INTO landing_pages (product_id, slug, title) VALUES ($1, 'tricycle', 'Tricycle')`, [prod]);
  // the server's check of the domain (CoreService.shopDomainLive)
  let live = true;
  const ctxNow = async (): Promise<Ctx> => {
    const s = (await loadShop(t, { id: made.id }))!;
    const c = await shopUserCtx(t, schema, 'l@liens.dz', 'Liens-Password-1', shopCtx(s, shopStatus(s, Date.now(), 3)));
    return { ...c, t, server: { publicUrl: 'https://pilotix.online', pagesUrl: () => 'https://go.pilotix.online', shopDomainLive: () => live } as any };
  };
  const store = (await loadShop(t, { id: made.id }))!.slug;
  const pilotix = `https://go.pilotix.online/${store}/`;
  const links = async (): Promise<any> => landingProcs['landing.store'].run(await ctxNow(), {});
  const adLink = async () => (await productLimits(await ctxNow())).find((x) => x.id === Number(prod))!.landing!;
  const campaignLink = async () => ((await campaignsProcs['campaigns.options'].run(await ctxNow(), {})) as any).pages.find((x: any) => x.slug === 'tricycle').url;
  const choose = async (use: 'own' | 'pilotix'): Promise<any> => pageLinksProcs['landing.links.set'].run(await ctxNow(), { use });

  // no domain: Pilotix's address
  let l = await links();
  assert.equal(l.prefix, pilotix);
  assert.equal(l.choice, 'own');
  assert.equal(l.usesOwn, false);
  assert.equal(l.own, null);
  assert.equal(l.sample, 'tricycle');
  // typed, not ready yet (its DNS, its proof): still Pilotix's address
  await t.platform.query(`UPDATE platform.shops SET domain = 'boutique-liens.dz', domain_status = 'pending' WHERE id = $1`, [made.id]);
  l = await links();
  assert.deepEqual(l.own, { domain: 'boutique-liens.dz', status: 'pending', live: true });
  assert.equal(l.prefix, pilotix);
  // ready: every link uses it by default (the pages' list, the ads, the WhatsApp campaigns)
  await t.platform.query(`UPDATE platform.shops SET domain_status = 'ok' WHERE id = $1`, [made.id]);
  l = await links();
  assert.equal(l.prefix, 'https://boutique-liens.dz/');
  assert.equal(l.usesOwn, true);
  const ad = await adLink();
  assert.equal(ad.url, 'https://boutique-liens.dz/tricycle');
  assert.equal(ad.own, true);
  assert.equal(await campaignLink(), 'https://boutique-liens.dz/tricycle');
  // it stops reaching the server: back to Pilotix's address by itself, and to the domain once it answers again
  live = false;
  assert.equal((await links()).prefix, pilotix);
  assert.equal((await adLink()).url, `${pilotix}tricycle`);
  live = true;
  assert.equal((await adLink()).url, 'https://boutique-liens.dz/tricycle');
  // the shop chooses Pilotix's address: every link follows, whatever its domain
  assert.equal((await choose('pilotix')).usesOwn, false);
  l = await links();
  assert.equal(l.choice, 'pilotix');
  assert.equal(l.prefix, pilotix);
  assert.equal(await campaignLink(), `${pilotix}tricycle`);
  assert.equal((await adLink()).own, false);
  // and back
  assert.equal((await choose('own')).prefix, 'https://boutique-liens.dz/');
  // only the administrator chooses
  const agent: any = await call('users.create', await ctxNow(), { phone: tph(), name: 'Agent', password: 'agent-pass-1', roles: ['confirmation'], language: 'fr', email: 'm@liens.dz' });
  assert.ok(agent.id);
  const s = (await loadShop(t, { id: made.id }))!;
  const m = await shopUserCtx(t, schema, 'm@liens.dz', 'agent-pass-1', shopCtx(s, shopStatus(s, Date.now(), 3)));
  await assert.rejects(pageLinksProcs['landing.links.set'].run({ ...m, t, server: { pagesUrl: () => 'https://go.pilotix.online' } as any }, { use: 'pilotix' }), /administrateur/);
});

test('page links: one page or group chooses its own address, « default » follows the shop’s choice', async () => {
  const { t, p } = await server();
  const plan = (await p<any[]>('p.plans.list')).find((x) => x.code === 'pro');
  const made = await invite(t, p, { name: 'Adresses', ownerName: 'Amel', ownerEmail: 'a@adresses.dz', planId: plan.id, trialDays: 14 }, 'Adresses-Password-1');
  const schema = `shop_${made.id}`;
  const db = t.shop(schema);
  const prod = Number((await db.query(`INSERT INTO products (name, sku, price, active) VALUES ('Trottinette', 'TRO', 8900, true) RETURNING id`))[0].id);
  const prod2 = Number((await db.query(`INSERT INTO products (name, sku, price, active) VALUES ('Casque', 'CAS', 2500, true) RETURNING id`))[0].id);
  let live = true;
  const ctxNow = async (): Promise<Ctx> => {
    const s = (await loadShop(t, { id: made.id }))!;
    const c = await shopUserCtx(t, schema, 'a@adresses.dz', 'Adresses-Password-1', shopCtx(s, shopStatus(s, Date.now(), 3)));
    return { ...c, t, server: { publicUrl: 'https://pilotix.online', pagesUrl: () => 'https://go.pilotix.online', shopDomainLive: () => live } as any };
  };
  const store = (await loadShop(t, { id: made.id }))!.slug;
  const pilotix = `https://go.pilotix.online/${store}/`;
  const own = 'https://boutique-adresses.dz/';
  await t.platform.query(`UPDATE platform.shops SET domain = 'boutique-adresses.dz', domain_status = 'ok' WHERE id = $1`, [made.id]);
  // two pages: one follows the shop (« default »: NULL), one chose Pilotix's address; a group that chose it too
  const a = Number((await db.query(`INSERT INTO landing_pages (product_id, slug, title) VALUES ($1, 'trottinette', 'Trottinette') RETURNING id`, [prod]))[0].id);
  const b = Number((await db.query(`INSERT INTO landing_pages (product_id, slug, title, link_use) VALUES ($1, 'casque', 'Casque', 'pilotix') RETURNING id`, [prod2]))[0].id);
  const g = Number((await db.query(`INSERT INTO landing_groups (slug, title, items, link_use) VALUES ('sport', 'Sport', $1, 'pilotix') RETURNING id`, [JSON.stringify([{ pageId: a }, { pageId: b }])]))[0].id);
  const use = (id: number, u: string | null) => db.query(`UPDATE landing_pages SET link_use = $2 WHERE id = $1`, [id, u]);
  const ad = async (id: number) => (await productLimits(await ctxNow())).find((x) => x.id === id)!.landing!;
  const groupAd = async () => (await groupLimits(await ctxNow())).find((x) => x.id === g)!.landing!;
  const campaign = async (slug: string) => ((await campaignsProcs['campaigns.options'].run(await ctxNow(), {})) as any).pages.find((x: any) => x.slug === slug).url;
  const links = async (): Promise<any> => landingProcs['landing.store'].run(await ctxNow(), {});
  // each address's start, for the screens that build a page's link themselves
  let l = await links();
  assert.equal(l.ownPrefix, own);
  assert.equal(l.pilotixPrefix, pilotix);
  // the ads, the WhatsApp campaigns: each page's own address
  assert.equal((await ad(prod)).url, `${own}trottinette`);
  assert.equal((await ad(prod)).own, true);
  assert.equal((await ad(prod2)).url, `${pilotix}casque`);
  assert.equal((await ad(prod2)).own, false);
  assert.equal(await campaign('trottinette'), `${own}trottinette`);
  assert.equal(await campaign('casque'), `${pilotix}casque`);
  assert.equal((await groupAd()).url, `${pilotix}sport`);
  // the shop chooses Pilotix's address: « default » follows, a page that chose its own domain keeps it
  await use(b, 'own');
  await pageLinksProcs['landing.links.set'].run(await ctxNow(), { use: 'pilotix' });
  assert.equal((await ad(prod)).url, `${pilotix}trottinette`);
  assert.equal((await ad(prod2)).url, `${own}casque`);
  assert.equal(await campaign('casque'), `${own}casque`);
  // its domain stops reaching the server: Pilotix's address for it too, until it answers again
  live = false;
  l = await links();
  assert.equal(l.ownPrefix, '');
  assert.equal((await ad(prod2)).url, `${pilotix}casque`);
  assert.equal((await ad(prod2)).own, false);
  live = true;
  assert.equal((await ad(prod2)).url, `${own}casque`);
  // what the editors save, list and copy (a save checks the product again: Produits › « Prêt », not the links)
  const saved: any = await call('landing.save', await ctxNow(), { id: b, productId: prod2, slug: 'casque', title: 'Casque', linkUse: 'default' });
  assert.equal(saved.linkUse, 'default');
  assert.equal((await db.query(`SELECT link_use FROM landing_pages WHERE id = $1`, [b]))[0].link_use, null);
  assert.equal(((await call('landing.save', await ctxNow(), { id: a, productId: prod, slug: 'trottinette', title: 'Trottinette', linkUse: 'own' })) as any).linkUse, 'own');
  assert.equal(((await call('landing.list', await ctxNow(), {})) as any[]).find((x) => x.id === a).linkUse, 'own');
  assert.equal(((await call('landing.duplicate', await ctxNow(), { id: a })) as any).linkUse, 'own');
  assert.equal(((await call('landing.duplicate', await ctxNow(), { id: b })) as any).linkUse, 'default');
  const gs: any = await call('landing.groupSave', await ctxNow(), { id: g, slug: 'sport', title: 'Sport', items: [{ pageId: a }, { pageId: b }], linkUse: 'own' });
  assert.equal(gs.linkUse, 'own');
  assert.equal(((await call('landing.groupDuplicate', await ctxNow(), { id: g })) as any).linkUse, 'own');
  await assert.rejects(call('landing.save', await ctxNow(), { productId: prod2, slug: 'casque-2', title: 'Casque', linkUse: 'ailleurs' }));
});

test('the plan limits active accounts', async () => {
  const { t, p } = await server();
  const plan = (await p<any[]>('p.plans.list')).find((x) => x.code === 'essentiel');
  const made = await invite(t, p, { name: 'Petite', ownerName: 'Selma', ownerEmail: 's@petite.dz', planId: plan.id, trialDays: 14 }, 'Petite-Password-1');
  await p('p.shops.update', { id: made.id, maxUsers: 2 });
  const s = (await loadShop(t, { id: made.id }))!;
  const c = await shopUserCtx(t, `shop_${made.id}`, 's@petite.dz', 'Petite-Password-1', shopCtx(s, shopStatus(s, Date.now(), 3)));
  const user = { name: 'Agent', password: 'agent-pass-1', roles: ['confirmation'], language: 'fr' };
  const a: any = await call('users.create', c, { phone: tph(), ...user, email: 'a@petite.dz' });
  await assert.rejects(call('users.create', c, { phone: tph(), ...user, email: 'b@petite.dz' }), /permet 2 comptes/);
  await call('users.update', c, { id: a.id, active: false });
  await call('users.create', c, { phone: tph(), ...user, email: 'b@petite.dz' });
  await assert.rejects(call('users.update', c, { id: a.id, active: true }), /permet 2 comptes/);
});

test('staff roles, plans, settings', async () => {
  const { t, p, pctx } = await server();
  await p('p.staff.save', { name: 'Sara', email: 'sara@pilotix.dz', role: 'support', active: true, password: 'Sara-Password-1' });
  await p('p.staff.save', { name: 'Yanis', email: 'yanis@pilotix.dz', role: 'manager', active: true, password: 'Yanis-Password-1' });
  const sara: PCtx = { ...pctx, staff: (await staffLogin(t, 'sara@pilotix.dz', 'Sara-Password-1')).staff };
  const yanis: PCtx = { ...pctx, staff: (await staffLogin(t, 'yanis@pilotix.dz', 'Yanis-Password-1')).staff };
  const plan = (await p<any[]>('p.plans.list')).find((x) => x.code === 'pro');
  await assert.rejects(p('p.shops.create', { name: 'Non', ownerName: 'Nadir', ownerEmail: 'n@n.dz', planId: plan.id, trialDays: 7 }, sara), /Réservé/);
  await p('p.shops.list', {}, sara);
  const made = await p('p.shops.create', { name: 'Oui', ownerName: 'Omar', ownerEmail: 'o@o.dz', planId: plan.id, trialDays: 7 }, yanis);
  await assert.rejects(p('p.plans.save', { name: 'Gratuit', priceMonth: 0, features: [], public: true, active: true }, yanis), /Réservé/);
  await assert.rejects(p('p.staff.list', {}, yanis), /Réservé/);
  await p('p.shops.notes', { id: made.id, notes: 'Appeler lundi' }, sara);
  // the last owner cannot leave
  const me = (await p<any[]>('p.staff.list')).find((s) => s.role === 'owner');
  await assert.rejects(p('p.staff.save', { id: me.id, name: me.name, email: me.email, role: 'manager', active: true }), /au moins un propriétaire/);
  // a plan: unknown menu keys are dropped; the internal plan always keeps everything
  const np = await p('p.plans.save', { name: 'Starter', priceMonth: 1900, features: ['commandes', 'confirmation', '-produits/achats', 'produits', '*x'], public: true, active: true });
  const starter = (await p<any[]>('p.plans.list')).find((x) => x.id === np.id);
  assert.deepEqual(starter.features, ['commandes', '-produits/achats', 'produits']);
  const sys = (await p<any[]>('p.plans.list')).find((x) => x.code === 'interne');
  await p('p.plans.save', { id: sys.id, name: 'Interne', priceMonth: 0, features: ['commandes'], public: true, active: true });
  assert.deepEqual((await p<any[]>('p.plans.list')).find((x) => x.code === 'interne').features, ['*']);
  // settings: payment details shown to shops
  await p('p.settings.save', { payment: { text: 'BaridiMob RIP 00799999…', phone: '0550 11 22 33', whatsapp: '213550112233' }, trial: { days: 7, graceDays: 2, planCode: 'pro' } });
  const set = await p('p.settings.get');
  assert.equal(set.trial.days, 7);
  assert.equal(set.payment.whatsapp, '213550112233');
  await assert.rejects(p('p.settings.save', { trial: { days: 7, graceDays: 2, planCode: 'pro' } }, yanis), /Réservé/);
  // the company that publishes Pilotix (receipts, the login page's footer, the terms page): its name in Arabic too
  assert.equal(set.company.nameAr, '');
  const co = { name: 'WESH VISION', nameAr: ' واش فيزيون ', address: '435 City Ben Zerga 02 El Dom, Bordj El Kifan', phone: '+213770650701', email: '', taxId: '002616105465954' };
  await p('p.settings.save', { company: co });
  assert.deepEqual((await p('p.settings.get')).company, { ...co, nameAr: 'واش فيزيون' });
  // saved without it (an older page): no Arabic name, the name is used
  const { nameAr: _ar, ...old } = co;
  await p('p.settings.save', { company: old });
  assert.equal((await p('p.settings.get')).company.nameAr, '');
  // the dashboard
  const d = await p('p.dashboard');
  assert.equal(d.counts.total, 1);
  assert.equal(d.counts.trial, 1);
});

test('the old demo shop goes away for good: its data, its logins, its button setting; the other stores keep theirs', async () => {
  const { t, p } = await server();
  // a « Boutique démo » made from the control room before 25 Nov 2026 (the demo lives only in the Pilotix artifact now)
  const s = await provisionShop(t, { name: 'Boutique démo', slug: 'demo', planId: null, trialDays: 0, owner: { name: 'Démo', email: 'owner@demo-shop.dz' }, password: 'Demo-Owner-1' });
  await t.platform.query('UPDATE platform.shops SET is_demo = true, never_expires = true WHERE id = $1', [s.id]);
  const demo = t.shop(s.schema);
  await demo.query(`INSERT INTO products (name, sku, price) VALUES ('Produit démo', 'DEMO1', 1000), ('Autre démo', 'DEMO2', 2000)`);
  await setPlatformSetting(t, 'demo' as any, { public: true } as any);
  const count = async (db: typeof demo, table: string) => (await db.query(`SELECT count(*)::int AS n FROM ${table}`))[0].n as number;
  assert.equal(await count(demo, 'products'), 2);
  assert.ok((await count(demo, 'profiles')) >= 1);
  assert.equal(await shopIdOfEmail(t, 'owner@demo-shop.dz'), s.id);
  const mainBefore = await count(t.shop('public'), 'products');

  assert.equal(await removeDemoShops(t), 1);
  const gone = (await loadShop(t, { id: s.id }))!;
  assert.equal(gone.status, 'deleted');
  assert.equal(gone.slug, `deleted-${s.id}`);
  assert.equal(await count(t.shop(s.schema), 'products'), 0);
  assert.equal(await count(t.shop(s.schema), 'profiles'), 0);
  assert.equal(await shopIdOfEmail(t, 'owner@demo-shop.dz'), null);
  assert.equal(await count(t.shop('public'), 'products'), mainBefore);
  assert.ok((await t.platform.query(`SELECT 1 FROM platform.audit WHERE action = 'demo.removed' AND shop_id = $1`, [s.id])).length);
  // at the next start there is nothing left to do
  assert.equal(await removeDemoShops(t), 0);
  // no demo setting, no demo page in the control room any more
  assert.equal('demo' in (await platformSettings(t)), false);
  for (const name of ['p.demo.get', 'p.demo.create', 'p.demo.reset']) await assert.rejects(p(name), /Action inconnue/);
});

test('sign-up without a store: only the account; the first store, added inside, keeps the phone and the referral', async () => {
  const { t } = await server();
  const s1 = (await loadShop(t, { primary: true }))!;
  const form = { name: 'Karim Ouali', email: 'karim@nouveau.dz', password: 'karim-pass-1', phone: '0550 11 22 33', language: 'fr', referral: s1.referralCode, terms: true };
  const m = (await startSignup(t, form, '1.2.3.9'))!;
  assert.equal(m.kind, 'confirm');
  assert.equal((m as any).store, '');
  const done: any = await confirmSignup(t, (m as any).token);
  assert.equal(done.shop, null);
  assert.equal(done.account.verified, true);
  assert.equal(done.account.email, 'karim@nouveau.dz');
  const acc = (await accountByEmail(t, 'karim@nouveau.dz'))!;
  const shop = await addStore(t, acc, { name: 'Karim Bébé' });
  assert.equal(shop.ownerAccountId, acc.id);
  const row = (await t.platform.query('SELECT owner_phone, referred_by FROM platform.shops WHERE id = $1', [shop.id]))[0];
  assert.equal(row.owner_phone, '0550112233');
  assert.equal(Number(row.referred_by), s1.id);
  // an agency or a marketer still gives its name
  await assert.rejects(startSignup(t, { ...form, email: 'ag@nouveau.dz', kind: 'agency' }, '1.2.3.9'), /au moins 2/);
});

test('the sign-in page designs: all on by default; the control room keeps the ones turned on', async () => {
  const { t } = await server();
  assert.equal((await platformSettings(t)).login.designs.length, 20);
  await setPlatformSetting(t, 'login', { designs: [3, 7, 18] });
  assert.deepEqual((await platformSettings(t)).login.designs, [3, 7, 18]);
});

test('Google / Facebook: a new person gets a proven account without a password; the same e-mail finds it again', async () => {
  const { t } = await server();
  const a = await socialAccount(t, { email: 'Lina@Gmail.com', name: 'Lina Haddad', language: 'ar' });
  assert.equal(a.created, true);
  assert.equal(a.account.email, 'lina@gmail.com');
  assert.equal(a.account.verified, true);
  const b = await socialAccount(t, { email: 'lina@gmail.com', name: 'Autre nom' });
  assert.equal(b.created, false);
  assert.equal(b.account.id, a.account.id);
  // the first store is added inside, like an e-mail sign-up
  const shop = await addStore(t, b.account, { name: 'Lina Store' });
  assert.equal(shop.ownerAccountId, a.account.id);
  // the settings: empty by default, kept when saved
  assert.deepEqual((await platformSettings(t)).social, { googleClientId: '', facebookAppId: '' });
  await setPlatformSetting(t, 'social', { googleClientId: '123-abc.apps.googleusercontent.com', facebookAppId: '1234567890' });
  assert.equal((await platformSettings(t)).social.facebookAppId, '1234567890');
  // sign-ups closed: no new account (an existing one still enters)
  await setPlatformSetting(t, 'signup', { ...(await platformSettings(t)).signup, open: false });
  await assert.rejects(socialAccount(t, { email: 'nouveau@gmail.com', name: 'X' }), /fermées/);
  assert.equal((await socialAccount(t, { email: 'lina@gmail.com', name: '' })).account.id, a.account.id);
});

test('phone of every account: required, one number = one account, proven once by a WhatsApp code when the account opens', async () => {
  const { t, p } = await server();
  const plan = (await p<any[]>('p.plans.list')).find((x) => x.code === 'pro');
  const made = await invite(t, p, { name: 'Tel Shop', ownerName: 'Rym', ownerEmail: 'rym@x.dz', planId: plan.id, trialDays: 7 }, 'Rym-Password-1');
  let rym = (await accountByEmail(t, 'rym@x.dz'))!;
  // no number anywhere: asked at the first login (code off: the number only; code on: with its code)
  assert.deepEqual(await phoneStep(t, rym, false), { current: null, otp: false });
  assert.deepEqual(await phoneStep(t, rym, true), { current: null, otp: true });
  await assert.rejects(setAccountPhone(t, rym.id, '0211234567', false), /Numéro invalide/);
  // a code: one a minute, wrong code counted, the right one proves the number
  const now = Date.now();
  const c = await newPhoneCode(t, rym, '0770 12 34 56', now);
  assert.equal(c.phone, '0770123456');
  assert.match(c.code, /^\d{6}$/);
  await assert.rejects(newPhoneCode(t, rym, '0770123456', now + 5_000), /Attendez/);
  const wrong = c.code === '000000' ? '111111' : '000000';
  await assert.rejects(checkPhoneCode(t, rym, '0770123456', wrong, now + 10_000), /encore 4 essais/);
  await assert.rejects(checkPhoneCode(t, rym, '0770123456', c.code, now + PHONE_CODE.ttlMs + 1), /expiré/);
  rym = await checkPhoneCode(t, rym, '0770123456', c.code, now + 20_000);
  assert.equal(rym.phone, '0770123456');
  assert.equal(rym.phoneVerified, true);
  // proven once: never asked again, code on or off
  assert.equal(await phoneStep(t, rym, true), null);
  assert.equal(await phoneStep(t, rym, false), null);
  await assert.rejects(checkPhoneCode(t, rym, '0770123456', c.code, now + 30_000), /expiré/);
  // another account cannot take it
  const owner = (await accountByEmail(t, OWNER.email))!;
  await assert.rejects(setAccountPhone(t, owner.id, '0770123456', false), /déjà utilisé/);
  await assert.rejects(newPhoneCode(t, owner, '0770 12 34 56'), /déjà utilisé/);
  // the sign-up form answers alike for a number that has an account (a code is sent to it, as to any number): only
  // the person who gets the code learns it, when the sign-up goes on
  const sc = await newSignupCode(t, '0770123456', now + 60_000);
  assert.match(sc.code, /^\d{6}$/);
  const form = { name: 'Intrus', email: 'intrus@x.dz', phone: '0770123456', password: 'Intrus-Pass-9', storeName: 'Intrus Shop', language: 'fr', terms: true };
  await assert.rejects(startSignup(t, { ...form, phoneCode: sc.code }, '1.2.3.4', now + 61_000, { otp: true }), /déjà un compte Pilotix/);
  // code off: the sign-up goes on as any other, and the new account does not get the number (asked at its first login)
  const m: any = await startSignup(t, form, '1.2.3.4', now + 62_000);
  assert.equal(m.kind, 'confirm');
  const intrus: any = await confirmSignup(t, m.token);
  assert.equal(intrus.account.phone, null);
  assert.equal((await accountByEmail(t, 'rym@x.dz'))!.phone, '0770123456');
  // a number from abroad, with its +
  const o2 = await setAccountPhone(t, owner.id, '+33 6 12 34 56 78', false);
  assert.equal(o2.phone, '+33612345678');
  // the stores of the person got the number
  for (const m of await membershipsOf(t, 'rym@x.dz')) {
    const s = (await loadShop(t, { id: m.shopId }))!;
    assert.equal((await t.shop(s.schema).query('SELECT phone FROM profiles WHERE id = $1', [m.profileId]))[0].phone, '0770123456');
  }
  // a team member: phone required and nobody else's; code off, it becomes the account's without asking
  const ls = (await loadShop(t, { id: made.id }))!;
  const admin = await shopUserCtx(t, ls.schema, 'rym@x.dz', 'Rym-Password-1');
  const made2: any = await call('users.create', admin, { phone: '0550 99 88 77', name: 'Agent Tel', email: 'agent-tel@x.dz', password: 'agent-tel-1', roles: ['confirmation'] });
  await assert.rejects(call('users.create', admin, { phone: '0770123456', name: 'Agent Deux', email: 'agent-deux@x.dz', password: 'agent-deux-1', roles: ['confirmation'] }), /déjà utilisé/);
  await assert.rejects(call('users.create', admin, { phone: '', name: 'Agent Trois', email: 'agent-trois@x.dz', password: 'agent-trois-1', roles: ['confirmation'] }), /obligatoire/);
  // checked while it is typed
  assert.equal(((await call('users.phoneCheck', admin, { phone: '0770123456' })) as any).problem, 'team');
  assert.equal(((await call('users.phoneCheck', admin, { phone: '0212' })) as any).problem, 'invalid');
  assert.equal(((await call('users.phoneCheck', admin, { phone: '0551 22 33 44' })) as any).problem, null);
  assert.deepEqual(await phoneProblem(t, '0770123456', null), { phone: '0770123456', problem: 'taken' });
  assert.deepEqual(await phoneProblem(t, '0770123456', rym.id), { phone: '0770123456', problem: null });
  assert.deepEqual(await phoneProblem(t, '12', null), { phone: null, problem: 'invalid' });
  const agent = (await attachProfile(t, ls.schema, made2.id))!.account;
  // code on: the first login asks the code for the number the admin typed
  assert.deepEqual(await phoneStep(t, agent, true), { current: '0550998877', otp: true });
  assert.equal(await phoneStep(t, agent, false), null);
  assert.equal((await accountByEmail(t, 'agent-tel@x.dz'))!.phone, '0550998877');
});

test('P1-04d: WhatsApp codes capped for the whole platform per hour (sign-up form and « Votre numéro » together)', async () => {
  const { t } = await server();
  const cap = PHONE_CODE.platformPerHour;
  // far above real sign-ups (a few a day, a few codes each), and a real cap
  assert.ok(cap >= 30 && cap <= 500, `cap ${cap}`);
  const now = Date.now();
  const num = (i: number) => `0550${String(100000 + i).slice(-6)}`;
  // a code that could not be sent is deleted: it does not count
  const failed = await newSignupCode(t, num(999), now);
  await dropPhoneCode(t, failed.id);
  assert.equal(await phoneCodesLastHour(t, now), 0);
  // codes for many numbers (each under its own number's limits), the last ones from an account's « Votre numéro »
  for (let i = 0; i < cap - 1; i++) await newSignupCode(t, num(i), now + i);
  const owner = (await accountByEmail(t, OWNER.email))!;
  await newPhoneCode(t, owner, '0770 99 88 77', now + cap);
  assert.equal(await phoneCodesLastHour(t, now + cap), cap);
  // full: neither door makes a code, for a new number or an account, and nothing is saved
  await assert.rejects(newSignupCode(t, num(cap + 5), now + cap + 1), (e: any) => e.message === PHONE_CODES_FULL);
  await assert.rejects(newPhoneCode(t, owner, '0770 99 88 66', now + 120_000), (e: any) => e.message === PHONE_CODES_FULL);
  assert.equal(await phoneCodesLastHour(t, now + cap + 2), cap);
  // the per-number limits still answer first (a person learns why, as before)
  await assert.rejects(newSignupCode(t, num(0), now + 30_000), /Attendez/);
  // an hour after the first codes, room again
  const later = now + 3_600_000 + cap + 1;
  const ok = await newSignupCode(t, num(cap + 5), later);
  assert.match(ok.code, /^\d{6}$/);
});

test('sign-up with the WhatsApp code on: the number is proven in the form, before the account exists', async () => {
  const { t } = await server();
  const form = { name: 'Sami', email: 'sami@x.dz', phone: '0661 55 44 33', password: 'sami-pass-1', storeName: 'Sami Shop', language: 'fr', terms: true };
  await assert.rejects(startSignup(t, form, '1.2.3.4', Date.now(), { otp: true }), /Recevez le code/);
  const now = Date.now();
  const c = await newSignupCode(t, '0661554433', now);
  await assert.rejects(newSignupCode(t, '0661554433', now + 1_000), /Attendez/);
  await assert.rejects(startSignup(t, { ...form, phoneCode: c.code === '000000' ? '111111' : '000000' }, '1.2.3.4', now + 2_000, { otp: true }), /incorrect/);
  const m = (await startSignup(t, { ...form, phoneCode: c.code }, '1.2.3.4', now + 3_000, { otp: true }))!;
  assert.equal(m.kind, 'confirm');
  const done: any = await confirmSignup(t, (m as any).token);
  assert.equal(done.account.phone, '0661554433');
  assert.equal(done.account.phoneVerified, true);
  assert.equal(await phoneStep(t, done.account, true), null);
});

test('Scan switch (P1-08): Scanner off for one synthetic shop, then on again', async () => {
  // Scan has no action and no job of its own: the Scanner page calls Dépôt's actions (depot.scan, orders.undo,
  // stock.markBroken), which Dépôt's own scan card uses too. Switching Scan off closes its page, never Dépôt's work.
  assert.ok(!PROC_FEATURES.some(([, f]) => f.split('/')[0] === 'scanner'));
  assert.ok(!Object.values(JOB_FEATURES).some((f) => f?.split('/')[0] === 'scanner'));
  assert.equal(procFeature('depot.scan'), null);

  const { t, p } = await server();
  const plan = (await p<any[]>('p.plans.list')).find((x) => x.code === 'essentiel');
  assert.ok(plan.features.includes('scanner'));
  const a = await invite(t, p, { name: 'Scan A', ownerName: 'Amel', ownerEmail: 'a@scan-a.dz', planId: plan.id, trialDays: 14 }, 'ScanA-Password-1');
  const b = await invite(t, p, { name: 'Scan B', ownerName: 'Badr', ownerEmail: 'b@scan-b.dz', planId: plan.id, trialDays: 14 }, 'ScanB-Password-1');
  const look = async (id: number) => {
    const s = (await loadShop(t, { id }))!;
    const set = await platformSettings(t);
    const st = shopStatus(s, Date.now(), set.trial.graceDays);
    return { ctx: shopCtx(s, st, set.soon.features), info: shopInfo(s, st, set, Date.now()) };
  };
  const userOf = async (made: any, email: string) => shopUserCtx(t, `shop_${made.id}`, email, made.password, (await look(made.id)).ctx);
  const own = (await loadShop(t, { primary: true }))!;

  // before: both shops have Scanner
  const beforeA = await look(a.id);
  const beforeB = await look(b.id);
  for (const { info } of [beforeA, beforeB]) assert.ok(routeAllowed(info.features, 'scanner') && routeAllowed(info.features, 'depot'));

  // history made while Scan is on: an order and its events in shop A
  await t.shop(`shop_${a.id}`).query(`INSERT INTO products (name, sku, price) VALUES ('Poussette', 'POUS', 12000)`);
  const pid = Number((await t.shop(`shop_${a.id}`).query(`SELECT id FROM products WHERE sku = 'POUS'`))[0].id);
  let ca = await userOf(a, 'a@scan-a.dz');
  const o: any = await call('orders.create', ca, { customerName: 'Client Scan', phone: '0661998877', wilayaId: 16, commune: 'Alger', items: [{ productId: pid, variantId: null, qty: 1 }] });
  const eventsBefore = ((await call('orders.events', ca, { id: o.id })) as any[]).length;
  assert.ok(eventsBefore >= 1);
  const rightsA = await call('rights.get', ca, {});

  // off for shop A only (control room › the shop's own menus), written in the journal
  await p('p.shops.features', { id: a.id, on: [], off: ['scanner'] });
  assert.ok((await t.platform.query(`SELECT 1 FROM platform.audit WHERE action = 'shop.features' AND shop_id = $1`, [a.id])).length);
  const offA = await look(a.id);
  // the page is closed: not in the menu, a direct link (#/scanner) opens nothing
  assert.ok(!featureOn(offA.ctx.features, 'scanner') && !routeAllowed(offA.info.features, 'scanner'));
  // nothing else of shop A changes: every other feature is the same as before
  assert.deepEqual(offA.info.features, beforeA.info.features!.filter((k) => k !== 'scanner'));
  assert.ok(routeAllowed(offA.info.features, 'depot') && routeAllowed(offA.info.features, 'tournee'));
  // the other shop and the owner's own shop are unchanged
  assert.deepEqual((await look(b.id)).info.features, beforeB.info.features);
  assert.equal(shopCtx(own, shopStatus(own, Date.now(), 3)).features, null);
  // Dépôt's scan (the same action the Scanner page used) still runs in shop A: a scan in progress is not cut
  ca = await userOf(a, 'a@scan-a.dz');
  assert.ok(shopAllows(ca.shop, 'depot.scan').ok);
  await call('depot.scan', ca, { orderId: o.id, mode: 'dispatch' }).catch((e: any) => assert.notEqual(e.message, FEATURE_OFF));
  // history written while Scan was on is still readable
  assert.equal(((await call('orders.get', ca, { id: o.id })) as any).ref, o.ref);
  assert.ok(((await call('orders.events', ca, { id: o.id })) as any[]).length >= eventsBefore);
  // the roles' rights (Utilisateurs › Rôles) are kept as they were: they count again once Scan is back
  assert.deepEqual(await call('rights.get', ca, {}), rightsA);

  // on again: back exactly as before, in shop A only
  await p('p.shops.features', { id: a.id, on: [], off: [] });
  const onA = await look(a.id);
  assert.deepEqual(onA.info.features, beforeA.info.features);
  assert.ok(routeAllowed(onA.info.features, 'scanner'));
  assert.deepEqual((await look(b.id)).info.features, beforeB.info.features);
  ca = await userOf(a, 'a@scan-a.dz');
  assert.deepEqual(await call('rights.get', ca, {}), rightsA);
});
