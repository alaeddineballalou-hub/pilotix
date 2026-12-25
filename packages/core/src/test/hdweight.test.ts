// The light copies the server makes of an HD product photo for the landing pages (ledger S-02e): an ordinary photo keeps
// the usual quality, byte for byte; a copy over the weight limit of its width is made again, lighter, never under the
// lowest quality; the JPEG for Meta's and TikTok's catalogs has no limit. Real pictures, made here.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LANDING_PHOTO_CAP, LANDING_PHOTO_MIN_QUALITY } from '@pilotix/shared';
import { runDellal } from '../dellal-server';
import { HD_WIDTHS } from '../modules/landing';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const sharp = require('sharp');

/** a JPEG of soft colours with `grain` (0 to 255) on blocks of `block` px: the same picture every time */
async function photo(grain: number, o: { w?: number; h?: number; block?: number; orientation?: number } = {}): Promise<Buffer> {
  const { w = 1200, h = 1500, block = 4 } = o;
  let s = 11;
  const rnd = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const cols = Math.ceil(w / block);
  const noise = Array.from({ length: cols * Math.ceil(h / block) }, () => (rnd() - 0.5) * grain);
  const px = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const n = noise[Math.floor(y / block) * cols + Math.floor(x / block)];
      const base = [120 + (80 * x) / w, 110 + (90 * y) / h, 170 - (60 * x) / w];
      for (let c = 0; c < 3; c++) px[(y * w + x) * 3 + c] = Math.max(0, Math.min(255, base[c] + n));
    }
  const img = sharp(px, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 92 });
  return (o.orientation ? img.withMetadata({ orientation: o.orientation }) : img).toBuffer();
}

const copy = async (jpeg: Buffer, width: number, more: object = {}): Promise<Buffer> => {
  const r = (await runDellal('landingHd', { key: null, data: jpeg.toString('base64'), width, ...more }, {} as any)) as { base64: string };
  return Buffer.from(r.base64, 'base64');
};
const plain = (jpeg: Buffer, width: number, quality: number): Promise<Buffer> =>
  sharp(jpeg).rotate().resize({ width, withoutEnlargement: true }).webp({ quality, effort: 4 }).toBuffer();
const usual = (width: number) => (width <= 160 ? 70 : 78);

test('every width the server makes has a weight limit; the lowest quality is 30', () => {
  assert.equal(LANDING_PHOTO_MIN_QUALITY, 30);
  for (const w of HD_WIDTHS) assert.ok((LANDING_PHOTO_CAP as Record<number, number>)[w] > 0, String(w));
});

test('an ordinary photo: the same copy as before, byte for byte', async () => {
  const jpeg = await photo(20);
  for (const w of HD_WIDTHS) {
    const before = await plain(jpeg, w, usual(w));
    assert.ok(before.length <= LANDING_PHOTO_CAP[w], `${w}: ${before.length}`);
    assert.ok((await copy(jpeg, w)).equals(before), String(w));
  }
});

test('a heavy photo: lighter until it fits, at the best quality that does, same size and the right way up', async () => {
  // orientation 6: the phone was held upright, the file lies on its side
  const jpeg = await photo(70, { w: 1500, h: 1200, orientation: 6 });
  assert.ok((await plain(jpeg, 720, 78)).length > LANDING_PHOTO_CAP[720], 'over the limit at the usual quality');
  const out = await copy(jpeg, 720);
  assert.ok(out.length <= LANDING_PHOTO_CAP[720], `${out.length}`);
  assert.ok(out.length > LANDING_PHOTO_CAP[720] * 0.9, `not lighter than needed: ${out.length}`);
  const m = await sharp(out).metadata();
  assert.deepEqual([m.format, m.width, m.height], ['webp', 720, 900]);
});

test('the worst photo: the lowest quality allowed, never lower, even still over the limit', async () => {
  const jpeg = await photo(255);
  const out = await copy(jpeg, 720);
  const lowest = await plain(jpeg, 720, LANDING_PHOTO_MIN_QUALITY);
  assert.ok(lowest.length > LANDING_PHOTO_CAP[720], `${lowest.length}`);
  assert.ok(Math.abs(out.length - lowest.length) < lowest.length * 0.01, `${out.length} / ${lowest.length}`);
  assert.ok(out.length < (await plain(jpeg, 720, 78)).length * 0.75);
});

test('a see-through picture made lighter stays see-through; the catalogs’ JPEG has no limit', async () => {
  const w = 900;
  let s = 5;
  const px = Buffer.alloc(w * w * 4);
  for (let i = 0; i < px.length; i++) px[i] = i % 4 === 3 ? (i < px.length / 5 ? 0 : 255) : (s = (s * 1103515245 + 12345) & 0x7fffffff) >> 23;
  const png: Buffer = await sharp(px, { raw: { width: w, height: w, channels: 4 } }).png().toBuffer();
  assert.ok((await plain(png, 480, 78)).length > LANDING_PHOTO_CAP[480], 'over the limit at the usual quality');
  const out = await copy(png, 480);
  assert.ok(out.length < (await plain(png, 480, 78)).length);
  assert.equal((await sharp(out).metadata()).hasAlpha, true);

  const jpeg = await photo(255);
  const cat = await copy(jpeg, 1200, { jpeg: true });
  const same = await sharp(jpeg).rotate().resize({ width: 1200, height: 1200, fit: 'inside', withoutEnlargement: true }).flatten({ background: '#ffffff' }).jpeg({ quality: 86 }).toBuffer();
  assert.ok(cat.equals(same));
});

test('a file that is not a picture: nothing, as before', async () => {
  assert.equal(await runDellal('landingHd', { key: null, data: Buffer.from('not a picture').toString('base64'), width: 720 }, {} as any), null);
});
