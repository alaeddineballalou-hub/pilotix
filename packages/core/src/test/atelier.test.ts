// Studio photo › Atelier: the product's age read from its sales guide (French, Arabic or English words; per size when
// the variants are its sizes), written in Arabic for the ad, the ages its pictures may show, and its strengths in Arabic.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { call, Ctx, Db, login, migrate, migrateAll, PCtx, pgliteTenancy, platformCall, seedBase, ServerHooks, shopCtx, shopStatus, staffLogin } from '../index';
import { ageAr, ageChoices, ageWords, arStrengths, atelierPrompt, atelierVideoPrompt, ideaAges, productAge, readAge, sizeOf } from '../modules/atelier';
import { higgsBody, higgsfieldImage, higgsfieldVideoCheck, higgsfieldVideoStart, higgsVideoBody } from '../higgsfield';
import { loadShop, passwordFromLink } from '../platform';
import type { Tenancy } from '../platform/tenancy';

const OWNER = { email: 'owner@boutique.dz', password: 'Owner-Password-1' };
const JPEG = (tag: string) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(`JFIF-${tag}-`.padEnd(160, 'x'))]).toString('base64');
let t: Tenancy;
let db: Db;
let preview: Ctx;
const asked: { action: string; args: any }[] = [];
let fails = false;
const MP4 = Buffer.from('....ftypisom-4-seconds').toString('base64');
/** what the fake Higgsfield says of a video: still making, its connection cut, refused, made; or it cannot start one */
let videoState: 'making' | 'lost' | 'refused' | 'done' | 'nostart' = 'making';
const hooks: ServerHooks = {
  courier: async () => ({}),
  meta: async () => ({}),
  hashPassword: async (x) => x,
  dellal: async (action, args: any) => {
    asked.push({ action, args });
    if (action === 'atelierImage') return fails ? { ok: false, error: 'Higgsfield a refusé l’image (contenu).' } : { ok: true, image: JPEG(`made-${asked.length}`), w: 1080, h: 1350, model: args.model };
    if (action === 'atelierVideoStart') return videoState === 'nostart' ? { ok: false, error: 'Pas de clé Higgsfield (salle de contrôle).' } : { ok: true, requestId: `vid-${asked.length}` };
    if (action === 'atelierVideoCheck') {
      if (videoState === 'making') return { ok: true, status: 'making' };
      if (videoState === 'lost') return { ok: false, error: 'Higgsfield injoignable. Réessayez plus tard.', final: false };
      if (videoState === 'refused') return { ok: false, error: 'Higgsfield a refusé la vidéo (contenu).', final: true };
      return { ok: true, status: 'done', video: MP4, mime: 'video/mp4', bytes: 22 };
    }
    return { ok: true };
  },
};

before(async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  t = pgliteTenancy(new PGlite() as any);
  await migrate(t.shop('public'), (sql) => t.exec('public', sql));
  await seedBase(t.shop('public'), { ...OWNER, name: 'Amine' });
  await migrateAll(t);
  await staffLogin(t, OWNER.email, OWNER.password);
  db = t.shop('public');
  const session = await login(db, OWNER.email, OWNER.password);
  preview = { db, session, now: () => Date.now(), emit: () => undefined, server: undefined, t: undefined, shop: undefined } as any;
});

test('the age in the guide’s words, in months, and how the ad writes it in Arabic', () => {
  const cases: [string, ReturnType<typeof readAge>, string | null][] = [
    ['1 à 5 ans', { kind: 'range', min: 12, max: 60 }, 'من 1 إلى 5 سنوات'],
    ['من 1 إلى 5 سنوات', { kind: 'range', min: 12, max: 60 }, 'من 1 إلى 5 سنوات'],
    ['١ - ٥ سنوات', { kind: 'range', min: 12, max: 60 }, 'من 1 إلى 5 سنوات'],
    ['6 mois à 3 ans', { kind: 'range', min: 6, max: 36 }, 'من 6 أشهر إلى 3 سنوات'],
    ['6 mois à 3 ans (puis petite chaise jusqu’à 6 ans)', { kind: 'range', min: 6, max: 72 }, 'من 6 أشهر إلى 6 سنوات'],
    ['de la naissance à 3 ans', { kind: 'range', min: 0, max: 36 }, 'من الولادة إلى 3 سنوات'],
    ['0-6 months', { kind: 'range', min: 0, max: 6 }, 'من الولادة إلى 6 أشهر'],
    ['6-12 mois', { kind: 'range', min: 6, max: 12 }, 'من 6 أشهر إلى سنة'],
    ['3 à 6 mois', { kind: 'range', min: 3, max: 6 }, 'من 3 إلى 6 أشهر'],
    ['من سنة إلى سنتين', { kind: 'range', min: 12, max: 24 }, 'من سنة إلى سنتين'],
    ['18 mois - 4 ans', { kind: 'range', min: 18, max: 48 }, 'من 18 شهرًا إلى 4 سنوات'],
    ['dès la naissance', { kind: 'from', min: 0, max: null }, 'منذ الولادة'],
    ['à partir de 3 ans', { kind: 'from', min: 36, max: null }, 'ابتداءً من 3 سنوات'],
    ['3+ ans', { kind: 'from', min: 36, max: null }, 'ابتداءً من 3 سنوات'],
    ['jusqu’à 5 ans', { kind: 'upto', min: 0, max: 60 }, 'حتى 5 سنوات'],
    ['حتى 5 سنوات', { kind: 'upto', min: 0, max: 60 }, 'حتى 5 سنوات'],
    ['3 ans', { kind: 'one', min: 36, max: 36 }, '3 سنوات'],
    ['', null, null],
    ['taille unique', null, null],
    ['jusqu’à 15 kg', null, null],
  ];
  for (const [text, range, ar] of cases) {
    assert.deepEqual(readAge(text), range, text);
    if (range) assert.equal(ageAr(range), ar, text);
  }
});

test('the children’s ages stay inside the product’s range, spread from its middle', () => {
  const r = readAge('1 à 5 ans')!;
  assert.deepEqual(ageChoices(r), [12, 18, 24, 36, 48, 60]);
  assert.deepEqual(ideaAges(r), [36, 24, 48, 24, 48]);
  const baby = readAge('dès la naissance')!;
  assert.ok(ageChoices(baby).every((m) => m >= 0 && m <= 12), 'no upper end: a baby (up to a year)');
  for (const text of ['6 mois à 3 ans', 'de la naissance à 3 ans', 'jusqu’à 5 ans', '3 à 6 mois', '3 ans', 'à partir de 3 ans']) {
    const x = readAge(text)!;
    const top = x.max ?? x.min + 36;
    for (const m of [...ageChoices(x), ...ideaAges(x)]) assert.ok(m >= x.min && m <= top, `${text}: ${m}`);
  }
});

test('a variant that is a size takes that size’s age; strengths come in Arabic letters or from the translation', () => {
  const sizes = [
    { size: 'Naissance', age: '0 à 1 mois', weight: '' },
    { size: '6 mois', age: '3 à 6 mois', weight: '' },
    { size: '12 mois', age: '6 à 12 mois', weight: '' },
  ];
  assert.equal(sizeOf({ sizes }, 'Rose / 6 mois')?.age, '3 à 6 mois');
  assert.equal(sizeOf({ sizes }, '12 mois')?.age, '6 à 12 mois');
  assert.equal(sizeOf({ sizes }, '16 mois'), null, 'a size is a whole word, not a piece of one');
  assert.equal(sizeOf({ sizes }, 'Bleu'), null);
  assert.deepEqual(productAge({ sizes, fit: { age: '', weight: '', measures: '' } })?.range, { kind: 'range', min: 0, max: 12 });
  assert.deepEqual(productAge({ sizes: [], fit: { age: '1 à 5 ans', weight: '', measures: '' } })?.range, { kind: 'range', min: 12, max: 60 });
  assert.equal(productAge({ sizes: [], fit: { age: '', weight: '', measures: '' } }), null);

  const tr = { ar: { 'Musique et lumières': 'موسيقى وأضواء' } };
  assert.deepEqual(arStrengths({ strengths: ['صوت عالي وواضح', 'Musique et lumières', 'Roues solides'] }, tr), { lines: ['صوت عالي وواضح', 'موسيقى وأضواء'], missing: 1 });
});

test('the Atelier reads a product: its variants, its age from the guide, its strengths in Arabic', async () => {
  const pid = Number((await db.query(`INSERT INTO products (name, sku, price) VALUES ('Voiture musicale canard', 'VC-1', 2950) RETURNING id`))[0].id);
  for (const [title, ar] of [['Vert menthe', ''], ['Rose', 'وردي'], ['Bleu', '']])
    await db.query(`INSERT INTO product_variants (product_id, title, title_ar, sku) VALUES ($1, $2, $3, $4)`, [pid, title, ar, `VC-1-${title}`]);
  let r: any = await call('createur.atelier', preview, { productId: pid });
  assert.equal(r.guide, false);
  assert.equal(r.age, null, 'no guide: no age (the page asks the team to write it first)');
  assert.deepEqual(r.variants.map((v: any) => [v.title, v.titleAr]), [['Vert menthe', ''], ['Rose', 'وردي'], ['Bleu', '']]);

  const guide = { brief: 'Voiture pour enfants avec musique.', strengths: ['Musique et lumières', 'صوت عالي وواضح', 'Roues solides'], fit: { age: '1 à 5 ans', weight: '', measures: '' } };
  await db.query(`INSERT INTO product_guides (product_id, guide, tr) VALUES ($1, $2, $3)`, [pid, JSON.stringify(guide), JSON.stringify({ ar: { 'Musique et lumières': 'موسيقى وأضواء' } })]);
  await db.query(`INSERT INTO landing_pages (product_id, slug, title) VALUES ($1, 'vc-1', 'سيارة الأطفال الموسيقية - توصيل 69 ولاية')`, [pid]);
  r = await call('createur.atelier', preview, { productId: pid });
  assert.equal(r.guide, true);
  assert.equal(r.age.ar, 'من 1 إلى 5 سنوات');
  assert.deepEqual([r.age.min, r.age.max], [12, 60]);
  assert.deepEqual(r.age.picks, [36, 24, 48, 24, 48]);
  assert.deepEqual(r.strengths, ['موسيقى وأضواء', 'صوت عالي وواضح']);
  assert.equal(r.strengthsMissing, 1);
  assert.equal(r.title, 'سيارة الأطفال الموسيقية');
  assert.equal(r.product.price, 2950);
  await assert.rejects(call('createur.atelier', preview, { productId: 999999 }), /introuvable/);
});

test('the words for Higgsfield carry the three rules, the age in words, one photo per colour and no text', () => {
  assert.equal(ageWords(36), '3 years old');
  assert.equal(ageWords(18), '18 months old');
  assert.equal(ageWords(12), '1 year old');
  assert.match(ageWords(0), /newborn/);
  const one = atelierPrompt({ product: 'Voiture POUCE-POUCE', variants: ['Rose'], kind: 'ad', place: 'garden', kid: 'girl', age: 36, rules: 'Bright colours.' });
  assert.match(one, /Exactly ONE child: a girl\./);
  assert.match(one, /Algerian children: a North African \(Maghrebi\) look/);
  assert.match(one, /Not blond, not blue or green eyes/);
  assert.match(one, /Age: exactly 3 years old/);
  assert.match(one, /colour « Rose »\. Show only this colour/);
  assert.match(one, /garden of an Algerian family house/);
  assert.match(one, /right third calm/, 'an ad keeps room for the words');
  assert.match(one, /NO text, NO letters, NO numbers, NO logo/);
  assert.match(one, /never add a second one/, 'the same number of every part (a second paw sign in the owner’s test)');
  assert.match(one, /\n\nTHE CHILDREN/, 'each part of the words stands apart');
  assert.match(one, /THE SHOP ADDS:\nBright colours\./);
  const all = atelierPrompt({ product: 'Voiture', variants: ['Rose', 'Bleu', 'Vert'], kind: 'ad', place: 'school', kid: 'group', age: 24 });
  assert.match(all, /Exactly 3 children/);
  assert.match(all, /photo 1 = « Rose », photo 2 = « Bleu », photo 3 = « Vert »/);
  const site = atelierPrompt({ product: 'Voiture', variants: ['Bleu'], kind: 'site', place: 'living', kid: 'boy', age: 6 });
  assert.match(site, /product in the middle/);
  assert.match(site, /a baby who can sit but cannot walk yet/);
  assert.ok(!/THE SHOP ADDS/.test(site));
});

test('Higgsfield: a photo is put on its storage first, the request followed to its end, the picture taken home, the request deleted', async () => {
  const seen: { url: string; method: string; headers: any; body: any }[] = [];
  let polls = 0;
  const fake = (async (url: any, init: any = {}) => {
    const u = String(url);
    seen.push({ url: u, method: init.method ?? 'GET', headers: init.headers ?? {}, body: init.body });
    const ok = (d: unknown) => new Response(JSON.stringify(d), { status: 200, headers: { 'content-type': 'application/json' } });
    if (u.endsWith('/files/generate-upload-url')) return ok({ upload_url: 'https://store.example/up/1', public_url: 'https://cdn.example/p1.jpg', upload_headers: { 'x-amz-tagging': 'retention=temporary' } });
    if (u === 'https://store.example/up/1') return new Response('', { status: 200 });
    if (u.endsWith('/xai/grok-imagine-image-2.0')) return ok({ status: 'queued', request_id: 'r-1', status_url: 'https://api.higgsfield.ai/requests/r-1/status' });
    if (u.endsWith('/requests/r-1/status')) return ok(++polls < 2 ? { status: 'in_progress', request_id: 'r-1' } : { status: 'completed', request_id: 'r-1', images: [{ url: 'https://cdn.example/out.png' }] });
    if (u === 'https://cdn.example/out.png') return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'image/png' } });
    if (u.endsWith('/requests/r-1') && init.method === 'DELETE') return new Response('', { status: 204 });
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
  const key = { id: 'key-id-123', secret: 'key-secret-456' };
  const r = await higgsfieldImage(key, { model: 'xai/grok-imagine-image-2.0', prompt: 'P', refs: [{ mime: 'image/jpeg', data: JPEG('ref') }, { url: 'https://bucket.example/v2.jpg' }], aspect: '3:4' }, { fetch: fake, pollMs: 1 });
  assert.equal(r.ok, true);
  if (r.ok) assert.deepEqual([...r.bytes], [1, 2, 3]);
  const put = seen.find((x) => x.url === 'https://store.example/up/1')!;
  assert.equal(put.method, 'PUT');
  assert.equal(put.headers['x-amz-tagging'], 'retention=temporary');
  assert.ok(!('Authorization' in put.headers), 'the key never goes to the storage');
  const sent = seen.find((x) => x.url.endsWith('/xai/grok-imagine-image-2.0'))!;
  assert.equal(sent.headers.Authorization, 'Key key-id-123:key-secret-456');
  assert.deepEqual(JSON.parse(sent.body), higgsBody('P', ['https://cdn.example/p1.jpg', 'https://bucket.example/v2.jpg'], '3:4', '1k'));
  assert.ok(seen.some((x) => x.url.endsWith('/requests/r-1') && x.method === 'DELETE'), 'the request is deleted on Higgsfield');

  const nsfw = (async (url: any) => {
    const u = String(url);
    if (u.endsWith('/xai/grok-imagine-image-2.0')) return new Response(JSON.stringify({ status: 'queued', request_id: 'r-2' }), { status: 200 });
    return new Response(JSON.stringify({ status: 'nsfw', request_id: 'r-2' }), { status: 200 });
  }) as typeof fetch;
  const no = await higgsfieldImage(key, { model: 'xai/grok-imagine-image-2.0', prompt: 'P', refs: [{ url: 'https://bucket.example/v.jpg' }], aspect: '3:4' }, { fetch: nsfw, pollMs: 1 });
  assert.deepEqual(no.ok ? null : no.code, 'refused');
  assert.deepEqual(((await higgsfieldImage(null, { model: 'xai/grok-imagine-image-2.0', prompt: 'P', refs: [], aspect: '3:4' })) as any).code, 'off');
});

test('Higgsfield video: asked once (the picture put on its storage first), then checked until it is home, then deleted there', async () => {
  const seen: { url: string; method: string; body: any }[] = [];
  let state = 'queued';
  const fake = (async (url: any, init: any = {}) => {
    const u = String(url);
    seen.push({ url: u, method: init.method ?? 'GET', body: init.body });
    const ok = (d: unknown) => new Response(JSON.stringify(d), { status: 200, headers: { 'content-type': 'application/json' } });
    if (u.endsWith('/files/generate-upload-url')) return ok({ upload_url: 'https://store.example/up/9', public_url: 'https://cdn.example/start.jpg' });
    if (u === 'https://store.example/up/9') return new Response('', { status: 200 });
    if (u.endsWith('/bytedance/seedance-2.5/image-to-video')) return ok({ status: 'queued', request_id: 'vid-1' });
    if (u.endsWith('/requests/vid-1/status')) return ok(state === 'done' ? { status: 'completed', video: { url: 'https://cdn.example/out.mp4' } } : { status: state });
    if (u === 'https://cdn.example/out.mp4') return new Response(Buffer.from('MP4DATA'), { status: 200, headers: { 'content-type': 'video/mp4' } });
    if (u.endsWith('/requests/vid-1') && init.method === 'DELETE') return new Response('', { status: 204 });
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
  const key = { id: 'key-id-123', secret: 'key-secret-456' };
  const start = await higgsfieldVideoStart(key, { model: 'bytedance/seedance-2.5/image-to-video', prompt: 'P', image: { mime: 'image/jpeg', data: JPEG('start') }, seconds: 4, audio: true }, { fetch: fake });
  assert.deepEqual(start, { ok: true, requestId: 'vid-1' });
  const sent = seen.find((x) => x.url.endsWith('/bytedance/seedance-2.5/image-to-video'))!;
  assert.deepEqual(JSON.parse(sent.body), { image_url: 'https://cdn.example/start.jpg', prompt: 'P', duration: 4, resolution: '720p', bitrate_mode: 'standard', generate_audio: true }, 'Seedance 2.5: 4 s, with its sound');
  assert.ok(!seen.some((x) => x.url.includes('/status')), 'asking does not wait for the video');
  state = 'in_progress';
  assert.deepEqual(await higgsfieldVideoCheck(key, 'vid-1', { fetch: fake }), { ok: true, status: 'making' });
  assert.ok(!seen.some((x) => x.method === 'DELETE'));
  state = 'done';
  const done = await higgsfieldVideoCheck(key, 'vid-1', { fetch: fake });
  assert.ok(done.ok && done.status === 'done');
  if (done.ok && done.status === 'done') {
    assert.equal(Buffer.from(done.bytes).toString(), 'MP4DATA');
    assert.equal(done.mime, 'video/mp4');
  }
  assert.ok(seen.some((x) => x.url.endsWith('/requests/vid-1') && x.method === 'DELETE'), 'deleted on Higgsfield once home');
  state = 'nsfw';
  assert.equal(((await higgsfieldVideoCheck(key, 'vid-1', { fetch: fake })) as any).code, 'refused');
  state = 'failed';
  assert.equal(((await higgsfieldVideoCheck(key, 'vid-1', { fetch: fake })) as any).code, 'failed');
  assert.equal(((await higgsfieldVideoCheck(key, '../../etc', { fetch: fake })) as any).ok, false, 'a request id is never a path');
  assert.equal(((await higgsfieldVideoCheck(null, 'vid-1', { fetch: fake })) as any).code, 'off');
  assert.deepEqual(higgsVideoBody('kling-video/v3.0/std/image-to-video', 'P', 'https://x.example/y.jpg', 4, false), { image_url: 'https://x.example/y.jpg', prompt: 'P', duration: 4, sound: 'off' });
  const words = atelierVideoPrompt({ product: 'Voiture POUCE-POUCE', audio: true });
  assert.match(words, /starts exactly on the given picture/);
  assert.match(words, /same Algerian look, the same age/);
  assert.match(words, /never add or remove one/);
  assert.match(words, /No speech, no words, no singing/);
  assert.match(words, /NO text, NO letters, NO numbers, NO logo/);
  assert.match(atelierVideoPrompt({ product: 'V', audio: false }), /NO sound/);
});

test('making a picture: the guide’s age only, one photo per colour; the preview draws an example; credits taken, and given back when Higgsfield fails', async () => {
  // the preview: no Higgsfield, the page draws an example
  const pid = Number((await db.query(`INSERT INTO products (name, sku, price) VALUES ('Voiture POUCE-POUCE', 'VPP', 2950) RETURNING id`))[0].id);
  const rose = Number((await db.query(`INSERT INTO product_variants (product_id, title, sku, photo) VALUES ($1, 'Rose', 'VPP-R', $2) RETURNING id`, [pid, `data:image/jpeg;base64,${JPEG('rose')}`]))[0].id);
  const bleu = Number((await db.query(`INSERT INTO product_variants (product_id, title, sku) VALUES ($1, 'Bleu', 'VPP-B') RETURNING id`, [pid]))[0].id);
  const ask = { productId: pid, variantIds: [rose], kind: 'ad', place: 'garden', kid: 'girl', age: 36 };
  await assert.rejects(call('createur.atelierMake', preview, ask), /âge du produit dans son guide de vente/);
  await db.query(`INSERT INTO product_guides (product_id, guide) VALUES ($1, $2)`, [pid, JSON.stringify({ brief: 'Voiture pour enfants.', fit: { age: '1 à 5 ans', weight: '', measures: '' } })]);
  assert.deepEqual(await call('createur.atelierMake', preview, ask), { demo: true });
  await assert.rejects(call('createur.atelierMake', preview, { ...ask, age: 6 }), /Âge hors du produit : 1 à 5 ans/);
  await assert.rejects(call('createur.atelierMake', preview, { ...ask, variantIds: [bleu] }), /Pas de photo pour « Bleu »/);
  assert.deepEqual(await call('createur.atelierMake', preview, { ...ask, variantIds: [bleu], photos: [{ variantId: bleu, mime: 'image/jpeg', data: JPEG('bleu') }] }), { demo: true });
  await assert.rejects(call('createur.atelierMake', preview, { ...ask, kid: 'group' }), /au moins 2 couleurs/);
  await assert.rejects(call('createur.atelierMake', preview, { ...ask, variantIds: [rose, bleu] }), /Une seule couleur/);

  // on the server: a shop with 100 credits a month
  const { staff } = await staffLogin(t, OWNER.email, OWNER.password);
  const pctx: PCtx = { t, staff, now: () => Date.now() };
  const p = (name: string, input: unknown = {}) => platformCall(name, pctx, input) as Promise<any>;
  const { id: planId } = await p('p.plans.save', { name: 'Mensuel', priceMonth: 3000, features: ['*'], maxUsers: 5, maxDrivers: 2, maxOrdersMonth: 1000, maxStores: 1, public: true, active: true });
  const made = await p('p.shops.create', { name: 'Baby Joy', ownerName: 'Ala', ownerEmail: 'ala@shops.dz', planId, trialDays: 14 });
  if (made.mail?.token) await passwordFromLink(t, made.mail.token, 'Boutique-Password-1');
  await t.platform.query('UPDATE platform.accounts SET email_verified_at = now() WHERE email = $1', ['ala@shops.dz']);
  const got = await p('p.credits.get');
  assert.ok(got.config.tools.some((x: any) => x.key === 'atelierimage' && x.model === 'xai/grok-imagine-image-2.0'), 'the control room lists the Atelier’s picture');
  await p('p.credits.save', { config: { ...got.config, planCredits: { [planId]: 100 } } });
  const s = (await loadShop(t, { id: made.id }))!;
  const sdb = t.shop(s.schema);
  const server: Ctx = { db: sdb, session: await login(sdb, 'ala@shops.dz', 'Boutique-Password-1'), now: () => Date.now(), emit: () => {}, shop: shopCtx(s, shopStatus(s, Date.now(), 3)), t, server: hooks };
  const sp = Number((await sdb.query(`INSERT INTO products (name, sku, price) VALUES ('Voiture POUCE-POUCE', 'VPP', 2950) RETURNING id`))[0].id);
  const vert = Number((await sdb.query(`INSERT INTO product_variants (product_id, title, sku, photo) VALUES ($1, 'Vert', 'VPP-V', $2) RETURNING id`, [sp, `data:image/jpeg;base64,${JPEG('vert')}`]))[0].id);
  await sdb.query(`INSERT INTO product_guides (product_id, guide) VALUES ($1, $2)`, [sp, JSON.stringify({ brief: 'Voiture.', fit: { age: '1 à 5 ans', weight: '', measures: '' } })]);
  const st: any = await call('createur.atelier', server, { productId: sp });
  assert.deepEqual(st.tool, { on: true, credits: 6 });
  assert.equal(st.server, true);
  const wallet = async () => ((await call('createur.state', server, {})) as any).wallet.left;
  const before = await wallet();
  asked.length = 0;
  const r: any = await call('createur.atelierMake', server, { productId: sp, variantIds: [vert], kind: 'site', place: 'living', kid: 'boy', age: 24 });
  assert.equal(r.demo, false);
  assert.equal(r.w, 1080);
  assert.equal(before - (await wallet()), 6, 'one picture: 6 credits');
  const a = asked.find((x) => x.action === 'atelierImage')!.args;
  assert.equal(a.model, 'xai/grok-imagine-image-2.0');
  assert.deepEqual(a.refs, [{ mime: 'image/jpeg', data: JPEG('vert') }], 'the variant’s own photo, kept in Pilotix');
  assert.match(a.prompt, /Age: exactly 2 years old/);
  assert.match(a.prompt, /Algerian children/);
  assert.equal(r.free, false);
  assert.equal(r.freeRemake, true, 'a picture made with credits can be made again once for free');
  fails = true;
  const left = await wallet();
  await assert.rejects(call('createur.atelierMake', server, { productId: sp, variantIds: [vert], kind: 'site', place: 'living', kid: 'boy', age: 24 }), /refusé l’image/);
  assert.equal(await wallet(), left, 'the credits came back');

  // the free remake (the owner, 22 Dec 2026: « pilotix pays »): once per picture made with credits
  const again = { productId: sp, variantIds: [vert], kind: 'site', place: 'living', kid: 'boy', age: 24, remakeOf: r.shot };
  await assert.rejects(call('createur.atelierMake', server, again), /refusé l’image/);
  fails = false;
  const one: any = await call('createur.atelierMake', server, again);
  assert.equal(one.free, true, 'a Higgsfield failure does not use up the free remake');
  assert.equal(one.freeRemake, false, 'a remake never gives a free one');
  assert.equal(await wallet(), left, 'free: no credits');
  const two: any = await call('createur.atelierMake', server, again);
  assert.equal(two.free, false, 'the second remake of the same picture costs credits');
  assert.equal(left - (await wallet()), 6);
  const three: any = await call('createur.atelierMake', server, { ...again, remakeOf: one.shot });
  assert.equal(three.free, false, 'a remade picture is never remade for free');
  const other = Number((await sdb.query(`INSERT INTO products (name, sku, price) VALUES ('Autre', 'AU', 100) RETURNING id`))[0].id);
  const fresh: any = await call('createur.atelierMake', server, { productId: sp, variantIds: [vert], kind: 'ad', place: 'garden', kid: 'girl', age: 36 });
  await sdb.query(`UPDATE atelier_shots SET product_id = $2 WHERE id = $1`, [fresh.shot, other]);
  assert.equal(((await call('createur.atelierMake', server, { ...again, remakeOf: fresh.shot })) as any).free, false, 'only a picture of the same product');

  // step 3 (the owner, 22 Dec 2026): a 4-second video of a made picture, Seedance 2.5 with its sound, 45 credits
  assert.deepEqual(st.videoTool, { on: true, credits: 45, seconds: 4 });
  await t.platform.query('UPDATE platform.ai_wallets SET bonus = bonus + 500 WHERE shop_id = $1', [s.id]);
  const pic: any = await call('createur.atelierMake', server, { productId: sp, variantIds: [vert], kind: 'ad', place: 'garden', kid: 'girl', age: 36 });
  await assert.rejects(call('createur.atelierVideo', server, { productId: sp, shot: pic.shot, image: JPEG('not-the-made-one') }), /pas celle que Higgsfield a faite/);
  await assert.rejects(call('createur.atelierVideo', server, { productId: other, shot: pic.shot, image: pic.image }), /Faites d’abord l’image/);
  await sdb.query(`UPDATE atelier_shots SET made_at = now() - interval '8 days' WHERE id = $1`, [fresh.shot]);
  await assert.rejects(call('createur.atelierVideo', server, { productId: other, shot: fresh.shot, image: JPEG('x') }), /Faites d’abord l’image/, 'a picture of more than 7 days');
  const vLeft = await wallet();
  asked.length = 0;
  videoState = 'making';
  const v: any = await call('createur.atelierVideo', server, { productId: sp, shot: pic.shot, image: pic.image });
  assert.equal(v.demo, false);
  assert.equal(v.seconds, 4);
  assert.equal(vLeft - (await wallet()), 45, 'one video: 45 credits');
  const go = asked.find((x) => x.action === 'atelierVideoStart')!.args;
  assert.equal(go.model, 'bytedance/seedance-2.5/image-to-video');
  assert.equal(go.seconds, 4);
  assert.equal(go.audio, true, 'his « AI sound »');
  assert.deepEqual(go.image, { mime: 'image/jpeg', data: pic.image }, 'it starts from the very picture Higgsfield made');
  assert.match(go.prompt, /No speech/);
  assert.deepEqual(await call('createur.atelierVideoCheck', server, { video: v.video }), { status: 'making' });
  videoState = 'lost';
  assert.equal(((await call('createur.atelierVideoCheck', server, { video: v.video })) as any).status, 'making', 'a cut connection is no failure: asked again');
  assert.equal(vLeft - (await wallet()), 45);
  videoState = 'done';
  const home: any = await call('createur.atelierVideoCheck', server, { video: v.video });
  assert.deepEqual(home, { status: 'done', video: MP4, mime: 'video/mp4' });
  assert.equal(((await call('createur.atelierVideoCheck', server, { video: v.video })) as any).status, 'failed', 'once home, Higgsfield’s copy is gone');
  // Higgsfield says no: the credits come back, once
  videoState = 'refused';
  const w2 = await wallet();
  const v2: any = await call('createur.atelierVideo', server, { productId: sp, shot: pic.shot, image: pic.image });
  assert.equal(w2 - (await wallet()), 45);
  const no: any = await call('createur.atelierVideoCheck', server, { video: v2.video });
  assert.equal(no.status, 'failed');
  assert.match(no.error, /refusé la vidéo/);
  assert.equal(await wallet(), w2, 'the credits came back');
  assert.equal(((await call('createur.atelierVideoCheck', server, { video: v2.video })) as any).status, 'failed');
  assert.equal(await wallet(), w2, 'only once');
  // Higgsfield cannot even start: nothing is taken
  videoState = 'nostart';
  await assert.rejects(call('createur.atelierVideo', server, { productId: sp, shot: pic.shot, image: pic.image }), /Pas de clé Higgsfield/);
  assert.equal(await wallet(), w2);
  videoState = 'making';
});
