// The owner's « 0 faute » plan for communes (30 Nov 2026): the official list with numbers (lock 1, communes-official),
// each order keeps its commune's number (lock 2), each delivery company's own commune linked once to each official one
// (lock 3: alone when two proofs agree, the others by a person), no link no « Confirmer » and no sending but to the linked
// commune (lock 4), and a guard every night (lock 5: the lists read again, what changed told, « Commune erronée » twice
// sends the link back to a person).
import assert from 'node:assert/strict';
import { afterEach, before, test } from 'node:test';
import { COMMUNE_LIST, findCommune } from '@pilotix/shared';
import { call, Ctx, Db } from '../index';
import { helpers } from '../couriers/load';
import { zr } from '../couriers/zr';
import { listClock } from '../couriers/util';
import type { CourierCompany, Parcel } from '../couriers/types';
import { communeErrors, ensureLinks, fillCommuneCodes, flagLink, linkFor, linkOne, sameArabic, WHY, withLinks } from '../modules/communelinks';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string, server?: Ctx['server']) => Promise<Ctx>;
before(async () => {
  ({ db, as } = await setup(120));
});
const real = globalThis.fetch;
const clock = listClock.now;
afterEach(() => {
  globalThis.fetch = real;
  listClock.now = clock;
});
const later = (ms: number) => {
  const t = listClock.now() + ms;
  listClock.now = () => t;
};
const commune = (fr: string, w: number) => COMMUNE_LIST.find((c) => c.fr === fr && c.wilaya === w)!;
const companyId = async (kind: string) => Number((await db.query(`SELECT id FROM delivery_companies WHERE kind = $1 ORDER BY id LIMIT 1`, [kind]))[0].id);

/** a company's list of wilaya 15 (its ids, names, Arabic names) */
const ZR_15 = [
  { id: 'z1501', name: 'Tizi-Ouzou', ar: 'تيزي وزو' },
  { id: 'z1537', name: 'Azzefoun', ar: 'أزفون' },
  { id: 'z1538', name: 'Tigzirt', ar: 'تقزيرت' },
  { id: 'z1516', name: 'Ait Zmenzer', ar: 'أيت زمنزر' },
  { id: 'z1556', name: 'Ait Yahia Moussa', ar: 'آيت يحيى موسى' },
];
/** a fake server whose courier answers `communes` with `list` (by wilaya), and records the calls */
function server(list: Record<number, { id: string; name: string; ar?: string | null }[]> | 'fail') {
  const calls: { action: string; args: any }[] = [];
  return {
    calls,
    server: {
      courier: async (action: string, args: any) => {
        calls.push({ action, args });
        if (action !== 'communes') throw new Error(`unexpected ${action}`);
        if (list === 'fail') throw new Error('la société ne répond pas');
        return list[args.wilayaId] ?? [];
      },
    } as unknown as Ctx['server'],
  };
}

// ---------------------------------------------------------------- lock 3: two proofs
test('two proofs link alone; one proof waits for a person; never another commune', () => {
  const w15 = (fr: string) => commune(fr, 15);
  assert.deepEqual(linkOne(w15('Tigzirt'), ZR_15, 15).state, 'ok', 'the same name and an Arabic name it was known by');
  assert.deepEqual(linkOne(w15('Azeffoun'), ZR_15, 15).state, 'ok', '« Azzefoun »: a name it was known by, and the same Arabic name');
  assert.equal(linkOne(w15('Ait Yahia Moussa'), ZR_15, 15).state, 'ok', 'آيت يحيى موسى ≈ أيت يحي موسى: the same Arabic name, written loosely');
  const z = linkOne(w15('Beni Zmenzer'), ZR_15, 15);
  assert.deepEqual([z.state, z.ext?.id, z.why], ['check', 'z1516', WHY.arOnly], 'the Arabic name alone: a person links it');
  const noAr = linkOne(w15('Tigzirt'), ZR_15.map(({ ar, ...x }) => x), 15);
  assert.equal(noAr.state, 'ok', 'a company without Arabic names: the same name is enough');
  const sound = linkOne(w15('Azeffoun'), [{ id: 'a', name: 'Azefoune' }], 15);
  assert.deepEqual([sound.state, sound.why], ['check', WHY.sound], 'the same sound and no Arabic name: one proof');
  const soundAr = linkOne(w15('Azeffoun'), [{ id: 'a', name: 'Azefoune', ar: 'أزفون' }], 15);
  assert.equal(soundAr.state, 'ok', 'the same sound and the same Arabic name: two proofs');
  const otherAr = linkOne(w15('Tigzirt'), [{ id: 't', name: 'Tigzirt', ar: 'مدينة أخرى' }], 15);
  assert.deepEqual([otherAr.state, otherAr.why], ['check', WHY.arabic], 'the same name but another Arabic name: a person looks');
  // the same name, but the Arabic name of another commune of ours (Tizi Rached): never linked to it
  assert.equal(linkOne(w15('Tigzirt'), [{ id: 't', name: 'Tigzirt', ar: 'تيزي راشد' }], 15).state, 'none');
  assert.equal(linkOne(w15('Ait-Chafaa'), ZR_15, 15).state, 'none', 'not at the company');
  // « Ait Yahia » is another commune than « Ait Yahia Moussa »: never linked to it
  assert.equal(linkOne(w15('Ait-Yahia'), ZR_15, 15).state, 'none');
  // Mahelma's official name is Maalma: ZR's « Maalma » is it
  assert.equal(linkOne(commune('Maalma', 16), [{ id: 'm', name: 'Maalma', ar: 'المعالمة' }], 16).state, 'ok');
  assert.ok(sameArabic('عين الملح', 'عين المالح'));
  assert.ok(sameArabic('وادي الشولي', 'واد شولى'));
  assert.ok(!sameArabic('بني زمنزار', 'أيت زمنزر'));
});

test('a company that counts 58 wilayas: a new wilaya’s communes are found in its old one', () => {
  const bs = commune('Bou Saada', 68);
  assert.equal(bs.wilaya58, 28);
  const list = [
    { id: 'y1', name: "M'Sila" },
    { id: 'y2', name: 'Bou Saada' },
  ];
  assert.equal(linkOne(bs, list, 28).ext?.id, 'y2');
});

// ---------------------------------------------------------------- lock 3: the links kept
test('the links of a wilaya: made once for every commune, kept; an empty or missing answer never wipes them', async () => {
  const zrId = await companyId('zr');
  const f = server({ 15: ZR_15 });
  const admin = await as(EMAILS.admin, f.server);
  const rows = (await ensureLinks(admin, { id: zrId, kind: 'zr' }, 15))!;
  const ours = COMMUNE_LIST.filter((c) => c.wilaya === 15);
  assert.equal(rows.size, ours.length, 'one line per official commune of the wilaya');
  assert.equal(rows.get(1538)?.state, 'ok');
  assert.equal(rows.get(1516)?.state, 'check');
  assert.equal(rows.get(1513)?.state, 'none');
  assert.equal(f.calls.length, 1);
  await ensureLinks(admin, { id: zrId, kind: 'zr' }, 15);
  assert.equal(f.calls.length, 1, 'kept: not asked again');
  // read again with an empty answer, or no answer: nothing changes
  await ensureLinks(await as(EMAILS.admin, server({}).server), { id: zrId, kind: 'zr' }, 15, { fresh: true });
  await ensureLinks(await as(EMAILS.admin, server('fail').server), { id: zrId, kind: 'zr' }, 15, { fresh: true });
  const n = await db.query(`SELECT state, count(*)::int AS n FROM courier_communes WHERE company_id = $1 AND wilaya_id = 15 GROUP BY state ORDER BY state`, [zrId]);
  assert.deepEqual(
    n.map((r: any) => r.state),
    ['check', 'none', 'ok'],
  );
  assert.equal((await db.query(`SELECT state FROM courier_communes WHERE company_id = $1 AND commune_code = 1538`, [zrId]))[0].state, 'ok');
});

test('a person’s link stays; the company drops a commune: « gone », back when it returns; one company commune never linked alone to two', async () => {
  const zrId = await companyId('zr');
  const admin = await as(EMAILS.admin, server({ 15: ZR_15 }).server);
  // by hand: Beni Zmenzer → ZR's Ait Zmenzer
  const r = await call('communes.link', admin, { companyId: zrId, code: 1516, extId: 'z1516' });
  assert.equal(r.state, 'ok');
  assert.equal(r.how, 'hand');
  // the same ZR commune for a second of ours: refused
  await assert.rejects(call('communes.link', admin, { companyId: zrId, code: 1538, extId: 'z1516' }), /déjà reliée à Beni Zmenzer/);
  await assert.rejects(call('communes.link', admin, { companyId: zrId, code: 1538, extId: 'nope' }), /n’a pas cette commune/);
  // ZR no longer has Ait Zmenzer nor Tigzirt
  const without = ZR_15.filter((x) => x.id !== 'z1516' && x.id !== 'z1538');
  const changes: any[] = [];
  const rows = (await ensureLinks(await as(EMAILS.admin, server({ 15: without }).server), { id: zrId, kind: 'zr' }, 15, { fresh: true, changes }))!;
  assert.equal(rows.get(1516)?.state, 'gone', 'a person’s link: gone');
  assert.equal(rows.get(1516)?.how, 'hand');
  assert.equal(rows.get(1538)?.state, 'gone', 'linked alone before: gone, not just « not there »');
  assert.deepEqual(changes.map((x) => [x.code, x.to]).sort(), [
    [1516, 'gone'],
    [1538, 'gone'],
  ]);
  // they come back: the person's link is ok again, Tigzirt is linked alone again
  const back = (await ensureLinks(await as(EMAILS.admin, server({ 15: ZR_15 }).server), { id: zrId, kind: 'zr' }, 15, { fresh: true }))!;
  assert.equal(back.get(1516)?.state, 'ok');
  assert.equal(back.get(1516)?.extId, 'z1516');
  assert.equal(back.get(1538)?.state, 'ok');
  // one id with two names is two company communes (Ecotrack's postal codes): each of ours keeps its own
  const sameId = (await ensureLinks(await as(EMAILS.admin, server({ 15: [...ZR_15.filter((x) => x.id !== 'z1538'), { id: 'z1501', name: 'Tigzirt', ar: 'تقزيرت' }] }).server), { id: zrId, kind: 'zr' }, 15, { fresh: true }))!;
  assert.deepEqual([sameId.get(1538)?.state, sameId.get(1538)?.extName, sameId.get(1501)?.extName], ['ok', 'Tigzirt', 'Tizi-Ouzou']);
  await ensureLinks(await as(EMAILS.admin, server({ 15: ZR_15 }).server), { id: zrId, kind: 'zr' }, 15, { fresh: true });
  // a company commune two of ours would take alone (here M'Sila 28 already holds the one Bou Saâda 68 finds): neither is sure
  const msila = COMMUNE_LIST.find((c) => c.wilaya === 28)!;
  await db.query(
    `INSERT INTO courier_communes (company_id, commune_code, wilaya_id, how, state, ext_id, ext_name) VALUES ($1, $2, 28, 'auto', 'ok', 'b-1', 'Bou Saada')`,
    [zrId, msila.code],
  );
  const twice = (await ensureLinks(await as(EMAILS.admin, server({ 68: [{ id: 'b-1', name: 'Bou Saada', ar: 'بوسعادة' }] }).server), { id: zrId, kind: 'zr' }, 68, { fresh: true }))!;
  assert.deepEqual([twice.get(2820)?.state, twice.get(2820)?.why], ['check', WHY.twice]);
  await db.query(`DELETE FROM courier_communes WHERE company_id = $1 AND wilaya_id IN (28, 68)`, [zrId]);
});

test('« Pas chez eux » by a person stays; « Lier les N au même nom » links the ones whose name is the same', async () => {
  const zrId = await companyId('zr');
  const admin = await as(EMAILS.admin, server({ 15: ZR_15 }).server);
  const r = await call('communes.link', admin, { companyId: zrId, code: 1513, extId: null });
  assert.equal(r.state, 'none');
  const rows = (await ensureLinks(await as(EMAILS.admin, server({ 15: [...ZR_15, { id: 'zx', name: 'Ait Chaffaa', ar: 'آيت شفعة' }] }).server), { id: zrId, kind: 'zr' }, 15, { fresh: true }))!;
  assert.equal(rows.get(1513)?.state, 'none', 'a person said it is not there: kept, even when a likely one appears');
  // the same name, another Arabic name: one click for all of them
  await db.query(`UPDATE courier_communes SET state = 'check', how = 'auto', why = $2 WHERE company_id = $1 AND commune_code = 1538`, [zrId, WHY.arabic]);
  const done = await call('communes.linkSameName', admin, { companyId: zrId });
  assert.equal(done.linked, 1);
  const t = (await db.query(`SELECT state, how, by_id FROM courier_communes WHERE company_id = $1 AND commune_code = 1538`, [zrId]))[0];
  assert.deepEqual([t.state, t.how, Number(t.by_id)], ['ok', 'hand', admin.session.profile.id]);
});

test('the screen: counts, the lines to check, the company’s communes to link; only managers', async () => {
  const zrId = await companyId('zr');
  const f = server({ 15: ZR_15, 16: [{ id: 'h', name: 'Hydra', ar: 'حيدرة' }] });
  const admin = await as(EMAILS.admin, f.server);
  const r = await call('communes.links', admin, { companyId: zrId, show: 'todo', wilayaId: 15 });
  assert.equal(r.list, true);
  assert.ok(r.counts.ok >= 4, 'linked');
  assert.ok(r.rows.every((x: any) => x.wilayaId === 15 && x.state !== 'ok'), 'only what is to check');
  assert.ok(r.rows.some((x: any) => x.code === 1513));
  // the company answered for 15 and 16 only: their communes have a line each, the other wilayas are said to have failed
  const n1516 = COMMUNE_LIST.filter((c) => c.wilaya === 15 || c.wilaya === 16).length;
  assert.equal(r.counts.ok + r.counts.check + r.counts.none + r.counts.gone, n1516, 'every commune of the wilayas it answered for');
  assert.equal(r.failed.length, 67);
  assert.ok(!r.failed.includes(15) && !r.failed.includes(16));
  const all = await call('communes.links', admin, { companyId: zrId, show: 'all', wilayaId: 16 });
  const hydra = all.rows.find((x: any) => x.fr === 'Hydra');
  assert.deepEqual([hydra?.state, hydra?.extName], ['ok', 'Hydra']);
  const maalma = all.rows.find((x: any) => x.code === 1647);
  assert.equal(maalma?.before, 'Mahelma', 'its old name, small');
  const opts = await call('communes.options', admin, { companyId: zrId, wilayaId: 15 });
  assert.equal(opts.find((o: any) => o.id === 'z1516')?.takenBy, 'Beni Zmenzer');
  await assert.rejects(call('communes.links', await as(EMAILS.conf, f.server), { companyId: zrId }), 'an agent does not see the links');
  const own = await call('communes.links', admin, { companyId: await companyId('own') });
  assert.equal(own.list, false, 'own livreurs: no list');
});

test('a company that gives a commune’s name as its id (Ecom, Elogistia): the same name in two wilayas is two communes, both linked', async () => {
  // the audit of 30 Nov 2026: « Ain Beida » (04 and 30), « Larbaa » (05, 09, 38)… stayed « à vérifier » for ever, and a
  // person could not link them (« déjà reliée à Ain Beida »)
  await db.query(`INSERT INTO delivery_companies (name, kind) VALUES ('Elogistia test', 'elogistia')`);
  const id = Number((await db.query(`SELECT id FROM delivery_companies WHERE kind = 'elogistia' ORDER BY id DESC LIMIT 1`))[0].id);
  const co = { id, kind: 'elogistia' };
  const byName = (w: number) => COMMUNE_LIST.filter((c) => c.wilaya === w).map((c) => ({ id: c.fr, name: c.fr }));
  const ctx = await as(EMAILS.admin, { courier: async (_a: string, args: any) => byName(args.wilayaId) } as unknown as Ctx['server']);
  for (let w = 1; w <= 69; w++) await ensureLinks(ctx, co, w);
  const states = await db.query(`SELECT state, count(*)::int AS n FROM courier_communes WHERE company_id = $1 GROUP BY state`, [id]);
  assert.deepEqual(states.map((r: any) => [r.state, r.n]), [['ok', COMMUNE_LIST.length]], 'every commune linked alone');
  const ab = COMMUNE_LIST.filter((c) => c.fr === 'Ain Beida');
  assert.ok(ab.length >= 2, 'the same official name in two wilayas');
  for (const c of ab) assert.equal((await linkFor(ctx, co, c.wilaya, c.fr))?.state, 'ok', `Ain Beida (${c.wilaya})`);
  // by hand too: the same id in another wilaya family is another commune
  const r = await call('communes.link', ctx, { companyId: id, code: ab[1].code, extId: 'Ain Beida' });
  assert.equal(r.state, 'ok');
  // read again (the nightly guard): still linked
  for (const c of ab) await ensureLinks(ctx, co, c.wilaya, { fresh: true });
  assert.deepEqual((await db.query(`SELECT DISTINCT state FROM courier_communes WHERE company_id = $1`, [id])).map((x: any) => x.state), ['ok']);
  await db.query(`DELETE FROM delivery_companies WHERE id = $1`, [id]);
});

test('a company whose id is a postal code (Ecotrack): two communes sharing one, or none, are still two communes', async () => {
  // the audit's open point: Ecotrack gives code_postal as the id; an empty one, or one two communes share, must never send
  // a parcel to the other commune
  await db.query(`INSERT INTO delivery_companies (name, kind) VALUES ('Ecotrack test', 'ecotrack')`);
  const id = Number((await db.query(`SELECT id FROM delivery_companies WHERE kind = 'ecotrack' ORDER BY id DESC LIMIT 1`))[0].id);
  const co = { id, kind: 'ecotrack' };
  const ours = COMMUNE_LIST.filter((c) => c.wilaya === 15);
  // the first two share a postal code, the next two have none
  const list = ours.map((c, k) => ({ id: k < 2 ? '15000' : k < 4 ? '' : String(15100 + k), name: c.fr }));
  const ctx = await as(EMAILS.admin, { courier: async () => list } as unknown as Ctx['server']);
  const rows = (await ensureLinks(ctx, co, 15))!;
  assert.ok([...rows.values()].every((r) => r.state === 'ok'), 'every commune linked alone');
  assert.equal(rows.get(ours[0].code)?.extId, '15000');
  assert.equal(rows.get(ours[1].code)?.extId, '15000');
  assert.equal(rows.get(ours[2].code)?.extId, ours[2].fr, 'no id: its name');
  // sending: the commune with that id AND that name, never the other one
  const p = (c: (typeof ours)[number]) => ({ wilaya_id: 15, commune: c.fr, is_stopdesk: false, stopdesk_commune: null, link: { state: 'ok', extId: rows.get(c.code)!.extId, extName: rows.get(c.code)!.extName, code: c.code, fr: c.fr } }) as unknown as Parcel;
  const load = async () => list.map((x) => ({ ...x }));
  assert.equal((await helpers.communeName(p(ours[1]), load))?.name, ours[1].fr);
  assert.equal((await helpers.communeName(p(ours[0]), load))?.name, ours[0].fr);
  assert.equal((await helpers.communeName(p(ours[3]), load))?.name, ours[3].fr, 'an empty id: found by its name');
  // the audit's case: the linked commune leaves that id (dropped, or given its own code): the other commune keeping
  // the id is never taken for it
  const tizi = { ...p(ours[0]) } as Parcel;
  assert.equal(await helpers.communeName(tizi, async () => list.filter((x) => x.name !== ours[0].fr)), null, 'dropped: refused');
  assert.equal(
    (await helpers.communeName(tizi, async () => list.map((x) => (x.name === ours[0].fr ? { ...x, id: '15010' } : x))))?.id,
    '15010',
    'its own code now: found by its name',
  );
  const dropped = (await ensureLinks(await as(EMAILS.admin, { courier: async () => list.filter((x) => x.name !== ours[0].fr) } as unknown as Ctx['server']), co, 15, { fresh: true }))!;
  assert.equal(dropped.get(ours[0].code)?.state, 'gone', 'the night guard says it is gone');
  await ensureLinks(ctx, co, 15, { fresh: true });
  // by hand: the one with that id and that name; an id two communes share needs the name
  await assert.rejects(call('communes.link', ctx, { companyId: id, code: ours[1].code, extId: '15000', extName: null }), /2 communes avec cet identifiant/);
  const r = await call('communes.link', ctx, { companyId: id, code: ours[1].code, extId: '15000', extName: ours[1].fr });
  assert.deepEqual([r.state, r.extName], ['ok', ours[1].fr]);
  const opts = await call('communes.options', ctx, { companyId: id, wilayaId: 15 });
  assert.deepEqual(
    opts.filter((o: any) => o.id === '15000').map((o: any) => o.takenBy).sort(),
    [ours[0].fr, ours[1].fr].sort(),
    'each with its own commune',
  );
  await db.query(`DELETE FROM delivery_companies WHERE id = $1`, [id]);
});

// ---------------------------------------------------------------- lock 4: no link, no sending elsewhere
test('sending: the linked commune and nothing else; not linked: refused with the reason; a change to another commune is its own', async () => {
  const p = (commune: string, link: Parcel['link']) => ({ wilaya_id: 15, commune, is_stopdesk: false, stopdesk_commune: null, link }) as unknown as Parcel;
  const load = async () => ZR_15;
  const ok = { state: 'ok' as const, extId: 'z1516', extName: 'Ait Zmenzer', code: 1516, fr: 'Beni Zmenzer' };
  assert.equal((await helpers.communeName(p('Beni Zmenzer', ok), load))?.id, 'z1516');
  // written another way by the company (accents, a dash): still found
  assert.equal((await helpers.communeName(p('Beni Zmenzer', ok), async () => ZR_15.map((x) => (x.id === 'z1516' ? { ...x, name: 'Aït-Zmenzer' } : x))))?.id, 'z1516');
  // renamed by the company: not found, so refused until a person links it again — never sent by its id alone
  assert.equal(await helpers.communeName(p('Beni Zmenzer', ok), async () => ZR_15.map((x) => (x.id === 'z1516' ? { ...x, name: 'Iboudrarene' } : x))), null);
  await assert.rejects(helpers.communeName(p('Beni Zmenzer', { ...ok, state: 'check' }), load), /pas encore reliée/);
  await assert.rejects(helpers.communeName(p('Ait Chaffaa', { state: 'none', extId: null, extName: null, code: 1513, fr: 'Ait-Chafaa' }), load), /ne l’a pas/);
  await assert.rejects(helpers.communeName(p('Somewhere', { state: 'unknown', extId: null, extName: null, code: null, fr: null }), load), /hors de la liste officielle/);
  // the order's link is for its own commune: a change of address to Tigzirt finds Tigzirt, never Ait Zmenzer
  assert.equal((await helpers.communeName(p('Tigzirt', ok), load))?.id, 'z1538');
  // linked, but not in this list: the next list is looked at (ZR: a new wilaya's commune kept in its old one)
  assert.equal(await helpers.communeName(p('Beni Zmenzer', ok), async () => ZR_15.filter((x) => x.id !== 'z1516')), null);
});

test('ZR: a new wilaya’s commune it still keeps in the old wilaya leaves with the linked one there', async () => {
  const bodies: any[] = [];
  globalThis.fetch = (async (u: string, o: any) => {
    const path = String(u).replace(/^.*\/api\/v1/, '');
    const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });
    if (path === '/territories/search') {
      const level = JSON.parse(o.body)?.advancedFilter?.filters?.[0]?.value;
      return json({
        items:
          level === 'wilaya'
            ? [{ id: 'w28', code: '28', name: "M'Sila", level: 'wilaya' }, { id: 'w68', code: '68', name: 'Bou Saâda', level: 'wilaya' }]
            : [{ id: 'd-bs', name: 'Bou Saada', nameArabic: 'بوسعادة', level: 'commune', parentId: 'w68' }, { id: 'd-es', name: 'Ain El Melh', nameArabic: 'عين الملح', level: 'commune', parentId: 'w28' }],
        hasNext: false,
      });
    }
    if (path === '/customers/individual') return json({ id: 'cu-1' });
    if (path === '/parcels') {
      bodies.push(JSON.parse(o.body));
      return json({ id: 'p-1', trackingNumber: '68-AAA-ZR' });
    }
    return json({});
  }) as typeof fetch;
  const c = { id: 9168, name: 'ZR', kind: 'zr', secret: { api_key: 'k68', tenant: 't68' }, settings: {}, statusMap: {}, shop: { name: 'S', fromWilayaId: 16, fromWilaya: 'Alger' } } as unknown as CourierCompany;
  const parcel = { id: 9, ref: 'PX9', customer_name: 'Ali', phone: '0555123456', phone2: null, wilaya_id: 68, wilaya: 'Bou Saâda', wilaya_ar: '', commune: 'Aïn El Meleh', address: 'x', is_stopdesk: false, stopdesk_ext_id: null, stopdesk_name: null, stopdesk_commune: null, stopdesk_wilaya_id: null, total: 3000, subtotal: 2600, delivery_fee: 400, products: '1 × X', items: [{ name: 'X', sku: null, price: 2600, qty: 1 }], pieces: 1, weight: 1, delivery_note: '', is_exchange: false, tracking: null, ext_id: null } as any;
  // its link (made from ZR's list of the new wilaya, which holds both)
  const list = (await zr.communes!(c, 68)).map((x) => ({ id: String(x.id), name: x.name, ar: x.ar ?? null }));
  const l = linkOne(commune('Aïn El Meleh', 68), list, 68);
  assert.deepEqual([l.state, l.ext?.id], ['ok', 'd-es']);
  await zr.create!(c, { ...parcel, link: { state: 'ok', extId: 'd-es', extName: 'Ain El Melh', code: 2841, fr: 'Aïn El Meleh' } }, helpers);
  assert.deepEqual(bodies[0].deliveryAddress.cityTerritoryId, 'w28');
  assert.deepEqual(bodies[0].deliveryAddress.districtTerritoryId, 'd-es');
  // not linked: never sent
  await assert.rejects(zr.create!(c, { ...parcel, link: { state: 'check', extId: 'd-es', extName: 'Ain El Melh', code: 2841, fr: 'Aïn El Meleh' } }, helpers), /pas encore reliée/);
  assert.equal(bodies.length, 1);
});

test('withLinks: each home parcel gets its link; a bureau parcel goes to its bureau', async () => {
  const zrId = await companyId('zr');
  const ctx = await as(EMAILS.admin);
  const lister = async (w: number) => (w === 15 ? ZR_15 : []);
  const ps = [
    { id: 1, wilaya_id: 15, commune: 'Tigzirt', is_stopdesk: false },
    { id: 2, wilaya_id: 15, commune: 'Tigzirt', is_stopdesk: true },
    { id: 3, wilaya_id: 15, commune: 'Nulle part', is_stopdesk: false },
  ] as any[];
  await withLinks(ctx, { id: zrId, kind: 'zr' }, ps, lister);
  assert.equal(ps[0].link.state, 'ok');
  assert.equal(ps[0].link.extId, 'z1538');
  assert.equal(ps[1].link, undefined);
  assert.equal(ps[2].link.state, 'unknown');
  assert.equal(await linkFor(ctx, { id: await companyId('own'), kind: 'own' }, 15, 'Tigzirt'), null, 'own livreurs: no list, no link');
});

// ---------------------------------------------------------------- lock 2: the commune's number on each order
test('each order keeps its commune’s number beside its name (saved, changed, and filled for the old ones)', async () => {
  const admin = await as(EMAILS.admin);
  const v = (await db.query(`SELECT v.id, v.product_id FROM product_variants v JOIN products p ON p.id = v.product_id WHERE p.active AND v.active ORDER BY v.id LIMIT 1`))[0];
  const o: any = await call('orders.create', admin, {
    customerName: 'Test Commune',
    phone: '0555987123',
    wilayaId: 16,
    commune: 'Mahelma',
    address: 'x',
    isStopdesk: false,
    items: [{ productId: Number(v.product_id), variantId: Number(v.id), qty: 1 }],
  });
  const code = async () => (await db.query('SELECT commune_code FROM orders WHERE id = $1', [o.id]))[0].commune_code;
  assert.equal(Number(await code()), 1647, 'Mahelma is Maalma, number 1647');
  const cur = (await db.query('SELECT version FROM orders WHERE id = $1', [o.id]))[0];
  await call('orders.update', admin, { id: o.id, version: Number(cur.version), commune: 'Hydra' });
  assert.equal(Number(await code()), findCommune(16, 'Hydra')!.code);
  await db.query('UPDATE orders SET commune_code = NULL');
  const n = await fillCommuneCodes(db);
  assert.ok(n > 50, `old orders filled (${n})`);
  assert.equal(Number(await code()), findCommune(16, 'Hydra')!.code);
  assert.equal(await fillCommuneCodes(db), 0, 'nothing more to fill');
});

// ---------------------------------------------------------------- lock 5: the guard
test('« Commune erronée » twice in 14 days for one commune: its link goes back to a person, the owners told', async () => {
  const zrId = await companyId('zr');
  const ctx = await as(EMAILS.admin, server({ 15: ZR_15 }).server);
  await ensureLinks(ctx, { id: zrId, kind: 'zr' }, 15, { fresh: true });
  const os = await db.query(`SELECT id FROM orders WHERE NOT is_stopdesk ORDER BY id LIMIT 2`);
  for (const o of os)
    await db.query(`UPDATE orders SET wilaya_id = 15, commune = 'Tigzirt', company_id = $2, ext_status = 'En livraison · Commune erronée', ext_status_at = now() WHERE id = $1`, [o.id, zrId]);
  const company = { id: zrId, name: 'ZR Express', kind: 'zr' };
  await db.query(`UPDATE orders SET ext_status = NULL WHERE id = $1`, [os[1].id]);
  assert.equal(await communeErrors(ctx, company, [Number(os[0].id)]), 0, 'once: the customer’s mistake most of the time');
  await db.query(`UPDATE orders SET ext_status = 'En livraison · Commune erronée' WHERE id = $1`, [os[1].id]);
  const bell = (await db.query(`SELECT count(*)::int AS n FROM inbox`).catch(() => [{ n: 0 }]))[0].n;
  assert.equal(await communeErrors(ctx, company, [Number(os[1].id)]), 1);
  const t = (await db.query(`SELECT state, why FROM courier_communes WHERE company_id = $1 AND commune_code = 1538`, [zrId]))[0];
  assert.equal(t.state, 'check');
  assert.match(t.why, /Commune erronée » 2 fois/);
  assert.ok((await db.query(`SELECT count(*)::int AS n FROM inbox`).catch(() => [{ n: bell + 1 }]))[0].n > bell, 'the owners are told');
  assert.equal(await flagLink(ctx, zrId, 15, 'Tigzirt', 'again'), false, 'already to check');
  // the next reading of ZR's list does not link it alone again: a person does
  const again = (await ensureLinks(await as(EMAILS.admin, server({ 15: ZR_15 }).server), { id: zrId, kind: 'zr' }, 15, { fresh: true }))!;
  assert.deepEqual([again.get(1538)?.state, again.get(1538)?.how], ['check', 'flag']);
  await call('communes.link', ctx, { companyId: zrId, code: 1538, extId: 'z1538' });
  const after = (await ensureLinks(await as(EMAILS.admin, server({ 15: ZR_15 }).server), { id: zrId, kind: 'zr' }, 15, { fresh: true }))!;
  assert.deepEqual([after.get(1538)?.state, after.get(1538)?.how], ['ok', 'hand'], 'linked again by a person');
});

test('the nightly guard: every list read again, the owners told of what changed, the last run kept for the screen', async () => {
  const zrId = await companyId('zr');
  // ZR drops Azzefoun tonight
  const f = server({ 15: ZR_15.filter((x) => x.id !== 'z1537') });
  const admin = await as(EMAILS.admin, f.server);
  const was = await db.query('SELECT id, active FROM delivery_companies');
  await db.query(`UPDATE delivery_companies SET active = (kind = 'zr')`);
  try {
    const r = await call('communes.guard', admin, {});
    const z = r.companies.find((x: any) => x.companyId === zrId);
    assert.ok(z, 'ZR checked');
    assert.equal(z.error, null);
    assert.ok(z.changes >= 1, 'Azeffoun no longer at ZR');
    assert.equal((await db.query(`SELECT state FROM courier_communes WHERE company_id = $1 AND commune_code = 1537`, [zrId]))[0].state, 'gone');
    assert.ok(f.calls.every((x) => x.args.fresh === true), 'read again, every wilaya');
    assert.equal(new Set(f.calls.map((x) => x.args.wilayaId)).size, 69);
    const s = await call('communes.links', admin, { companyId: zrId, wilayaId: 15 });
    assert.ok(s.guardAt, 'the screen says when it was checked');
  } finally {
    for (const x of was) await db.query('UPDATE delivery_companies SET active = $2 WHERE id = $1', [x.id, x.active]);
  }
});
