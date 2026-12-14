// One rule for every picture (ledger P1-07d, docs/security-quickwins.md §3): the first bytes say what a picture is, never
// the type written in front of it. The shop's logo, a product's / colour's photo (served by landing.ts ›
// productPhotoFile) and the SAV / « Erreur de qui ? » photos refuse an HTML file sent as `data:image/png`; real pictures
// pass as before, and a photo saved before this check passes as it is when a form sends it back.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { call, Ctx, Db } from '../index';
import { dataUrlPictureKind, pictureKind, pictureOk, productPhotoOk } from '../picturebytes';
import { photoKind } from '../photo-prepare';
import { setShopLogo, shopLogo } from '../modules/boutiques';
import { setSetting } from '../settings';
import { EMAILS, setup } from './harness';

const b64 = (b: Buffer | string) => Buffer.from(b as any).toString('base64');
/** an HTML page dressed as a picture: what the check is for */
const HTML = '<html><body><script>alert(document.cookie)</script></body></html>';
const AS = (type: string, body: Buffer | string) => `data:image/${type};base64,${b64(body)}`;
/** a tiny real PNG (1 × 1) */
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const JPEG_BYTES = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('JFIF-test-'.padEnd(60, 'x'))]);
const WEBP_BYTES = Buffer.concat([Buffer.from('RIFF\x00\x00\x00\x00WEBPVP8 ', 'latin1'), Buffer.alloc(40, 1)]);
const GIF_BYTES = Buffer.concat([Buffer.from('GIF89a', 'latin1'), Buffer.alloc(40, 0)]);

test('the first bytes decide: JPEG, PNG, WebP, GIF; anything else is not a picture', () => {
  assert.equal(pictureKind(JPEG_BYTES), 'jpeg');
  assert.equal(pictureKind(Buffer.from(PNG.split(',')[1], 'base64')), 'png');
  assert.equal(pictureKind(WEBP_BYTES), 'webp');
  assert.equal(pictureKind(GIF_BYTES), 'gif');
  assert.equal(pictureKind(Buffer.from('GIF87a')), 'gif');
  for (const bad of [HTML, '<svg xmlns="http://www.w3.org/2000/svg"/>', 'RIFF\x00\x00\x00\x00WAVE', '', '\xff\xd8']) assert.equal(pictureKind(Buffer.from(bad, 'latin1')), null, JSON.stringify(bad));
  // the type written in front is never trusted
  assert.equal(dataUrlPictureKind(AS('png', HTML)), null);
  assert.equal(dataUrlPictureKind(AS('png', JPEG_BYTES)), 'jpeg');
  assert.equal(dataUrlPictureKind(PNG), 'png');
  assert.equal(dataUrlPictureKind('data:image/png,%89PNG'), null, 'not base64 data');
  assert.equal(dataUrlPictureKind('data:image/png;base64,'), null);
  assert.equal(dataUrlPictureKind('data:image/png;base64,!!!!'), null);
  assert.equal(pictureOk(AS('webp', GIF_BYTES), ['jpeg', 'webp']), false, 'a kind the door does not take');
  assert.equal(pictureOk(AS('webp', WEBP_BYTES), ['jpeg', 'webp']), true);
  // an AI assistant's photo (photo-prepare.ts › photoKind): the same rule, still never a GIF
  assert.equal(photoKind(JPEG_BYTES), 'jpeg');
  assert.equal(photoKind(WEBP_BYTES), 'webp');
  assert.equal(photoKind(GIF_BYTES), null);
  assert.equal(photoKind(Buffer.from(HTML)), null);
});

test('a product photo: links, drawings and the photo it already has pass; a new file must be a picture', () => {
  assert.equal(productPhotoOk(null, null), true);
  assert.equal(productPhotoOk('', 'x'), true);
  assert.equal(productPhotoOk('https://cdn.example.com/p.jpg', null), true, 'a link: unchanged');
  assert.equal(productPhotoOk('data:image/svg+xml,%3Csvg%3E%3C/svg%3E', null), true, 'the demo’s drawings: unchanged');
  assert.equal(productPhotoOk(PNG, null), true);
  assert.equal(productPhotoOk(AS('gif', GIF_BYTES), null), true, 'GIF is taken today');
  assert.equal(productPhotoOk(AS('png', HTML), null), false);
  assert.equal(productPhotoOk(AS('jpeg', HTML), 'something else'), false);
  assert.equal(productPhotoOk(AS('png', HTML), AS('png', HTML)), true, 'saved before the check: sent back as it is');
});

let db: Db;
let as: (email: string) => Promise<Ctx>;
before(async () => {
  ({ db, as } = (await setup(120)) as any);
});

test('the shop’s logo: an HTML file sent as PNG is refused; a real one is kept; an old one passes as it is', async () => {
  await assert.rejects(setShopLogo(db, AS('png', HTML)), /PNG, JPEG ou WebP/);
  await assert.rejects(setShopLogo(db, AS('webp', GIF_BYTES)), /PNG, JPEG ou WebP/, 'a GIF named WebP');
  await setShopLogo(db, PNG);
  assert.equal(await shopLogo(db), PNG);
  await setShopLogo(db, AS('jpeg', JPEG_BYTES));
  // a logo saved before this check is not refused when it is sent back unchanged
  const old = AS('png', HTML);
  await setSetting(db, 'logo', { url: old, updatedAt: new Date().toISOString() });
  await setShopLogo(db, old);
  assert.equal(await shopLogo(db), old);
  await setShopLogo(db, null);
  assert.equal(await shopLogo(db), null);
});

test('a product’s and a colour’s photo: an HTML file sent as PNG is refused, nothing saved; old photos sent back pass', async () => {
  const admin = await as(EMAILS.admin);
  const base = { price: 2500, cost: 1500, variants: [] as any[] };
  await assert.rejects(call('catalog.saveProduct', admin, { ...base, name: 'Doudou HTML', sku: 'PB-HTML', photo: AS('png', HTML) }), /n’est pas une image/);
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM products WHERE sku = 'PB-HTML'`))[0].n, 0, 'all or nothing');
  const p: any = await call('catalog.saveProduct', admin, { ...base, name: 'Doudou', sku: 'PB-1', photo: PNG, variants: [{ title: 'Rose', photo: AS('jpeg', JPEG_BYTES) }] });
  const rose = p.variants.find((v: any) => v.title === 'Rose');
  assert.equal(p.photo, PNG);
  assert.equal(rose.photo, AS('jpeg', JPEG_BYTES));
  const again = (o: any) => call('catalog.saveProduct', admin, { ...base, id: p.id, name: 'Doudou', sku: 'PB-1', photo: PNG, variants: [{ id: rose.id, title: 'Rose', photo: rose.photo }], ...o });
  // a new colour, an existing colour, the product itself: a file that is not a picture is refused
  await assert.rejects(again({ variants: [{ id: rose.id, title: 'Rose', photo: rose.photo }, { title: 'Bleu', photo: AS('webp', HTML) }] }), /n’est pas une image/);
  await assert.rejects(again({ variants: [{ id: rose.id, title: 'Rose', photo: AS('png', HTML) }] }), /n’est pas une image/);
  await assert.rejects(again({ photo: AS('gif', HTML) }), /n’est pas une image/);
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM product_variants WHERE product_id = $1 AND title = 'Bleu'`, [p.id]))[0].n, 0);
  // links and the GIFs taken today still pass
  await again({ photo: 'https://cdn.example.com/doudou.jpg', variants: [{ id: rose.id, title: 'Rose', photo: AS('gif', GIF_BYTES) }] });
  // photos saved before this check: the form sends them back unchanged, the product still saves
  await db.query(`UPDATE products SET photo = $2 WHERE id = $1`, [p.id, AS('png', HTML)]);
  await db.query(`UPDATE product_variants SET photo = $2 WHERE id = $1`, [rose.id, AS('jpeg', HTML)]);
  const kept: any = await again({ name: 'Doudou rose', photo: AS('png', HTML), variants: [{ id: rose.id, title: 'Rose', photo: AS('jpeg', HTML) }] });
  assert.equal(kept.name, 'Doudou rose');
});

test('the SAV / « Erreur de qui ? » photo: an HTML file sent as JPEG is refused, the ticket not made', async () => {
  const admin = await as(EMAILS.admin);
  const r = (
    await db.query(
      `SELECT o.id FROM orders o
         JOIN LATERAL (SELECT i.variant_id, i.variant_title FROM order_items i WHERE i.order_id = o.id ORDER BY i.id LIMIT 1) f ON true
        WHERE NOT o.is_exchange AND o.follow_status = 'delivered' AND f.variant_id IS NOT NULL AND f.variant_title <> ''
          AND NOT EXISTS (SELECT 1 FROM complaints k WHERE k.order_id = o.id) AND NOT EXISTS (SELECT 1 FROM order_faults f WHERE f.order_id = o.id)
        ORDER BY o.id LIMIT 1`,
    )
  )[0];
  assert.ok(r, 'the demo has a delivered order');
  const orderId = Number(r.id);
  const tickets = async () => Number((await db.query('SELECT count(*)::int AS n FROM complaints WHERE order_id = $1', [orderId]))[0].n);
  await assert.rejects(call('sav.create', admin, { orderId, type: 'defect', details: 'cassé', fault: 'broken_packed', faultPhoto: AS('jpeg', HTML) }), /n’est pas une photo/);
  assert.equal(await tickets(), 0, 'all or nothing');
  const t: any = await call('sav.create', admin, { orderId, type: 'defect', details: 'cassé', fault: 'broken_packed', faultPhoto: AS('jpeg', JPEG_BYTES) });
  await assert.rejects(call('sav.fault', admin, { id: t.id, choice: 'broken_transport', photo: AS('png', HTML) }), /n’est pas une photo/);
  assert.equal(((await call('sav.get', admin, { id: t.id })) as any).fault.photo, AS('jpeg', JPEG_BYTES), 'the photo it had stays');
  await call('sav.fault', admin, { id: t.id, choice: 'broken_transport', photo: PNG });
  assert.equal(((await call('sav.get', admin, { id: t.id })) as any).fault.photo, PNG);
});
