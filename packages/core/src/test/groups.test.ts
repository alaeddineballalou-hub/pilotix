// R-04a: labels, sending and « Exporter » over the limit of one request — groups one after the other, a refused group
// hides nothing, no parcel is sent twice, and a cut list says it is cut. R-04b: the ticked lists (« Envoyer » in
// Commandes, « Société… » in Dépôt) the same.
import { askInGroups, inGroups, LABELS_GROUP, REQUEST_LIMITS } from '@pilotix/shared';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { before, test } from 'node:test';
import { call, Ctx, Db } from '../index';
import { FANOUT } from '../modules/fanout';
import { EMAILS, setup } from './harness';

let db: Db;
let as: (email: string, server?: Ctx['server']) => Promise<Ctx>;
before(async () => {
  ({ db, as } = await setup(400));
});

const upTo = (n: number, from = 1) => Array.from({ length: n }, (_, k) => k + from);
const wait = () => new Promise((r) => setTimeout(r, 2));

test('inGroups: in order, never over the size, each parcel once', () => {
  assert.deepEqual(inGroups([], 3), []);
  assert.deepEqual(inGroups([1, 2, 3], 3), [[1, 2, 3]]);
  assert.deepEqual(inGroups([1, 2, 3, 4], 3), [[1, 2, 3], [4]]);
  assert.deepEqual(inGroups([1, 2, 1, 3, 2, 4], 2), [[1, 2], [3, 4]]);
  assert.throws(() => inGroups([1], 0));
});

test('askInGroups: one at a time; a refused group is counted and the others still answer, none asked twice', async () => {
  const asked: number[][] = [];
  let open = 0;
  const r = await askInGroups(upTo(1100), 500, async (g) => {
    assert.equal(++open, 1, 'never two requests at once');
    await wait();
    open--;
    asked.push(g);
    if (g[0] === 501) throw new Error('Serveur injoignable');
    return g.length;
  });
  assert.deepEqual(r, { answers: [500, 100], refused: [{ count: 500, error: 'Serveur injoignable' }] });
  assert.deepEqual(asked.flat(), upTo(1100), 'each parcel asked once');
  const all = await askInGroups(upTo(700), 300, async () => Promise.reject(new Error('Accès refusé')));
  assert.deepEqual(all, { answers: [], refused: [{ count: 700, error: 'Accès refusé' }] }, 'the same reason told once');
});

test('the server takes exactly these limits, and the pages ask within them', async () => {
  const depot = await as(EMAILS.depot);
  assert.ok(LABELS_GROUP <= REQUEST_LIMITS.labels);
  for (const [name, max] of [['delivery.labels', REQUEST_LIMITS.labels], ['delivery.send', REQUEST_LIMITS.send], ['depot.dispatch', REQUEST_LIMITS.dispatch]] as const) {
    await call(name, depot, { ids: upTo(max, 9_000_001) });
    await assert.rejects(call(name, depot, { ids: upTo(max + 1, 9_000_001) }), `${name} over ${max}`);
  }
  // the pages use the groups (packages/core/dist/test → the repository)
  const page = readFileSync(join(__dirname, '../../../../apps/web/src/pages/depot/Labels.tsx'), 'utf8');
  for (const name of ['delivery.send', 'delivery.labels']) {
    const uses = [...page.matchAll(new RegExp(`rpc\\('${name}', ([^)]*)\\)`, 'g'))].map((m) => m[1]);
    assert.deepEqual(uses, ['{ ids: group }'], `${name} is asked in groups`);
  }
  const uses = (p: string, name: string) => [...web(p).matchAll(new RegExp(`'${name}', ([^)]*)\\)`, 'g'))].map((m) => m[1]);
  assert.deepEqual(uses('pages/orders/index.tsx', 'delivery.send'), ['{ ids: group }']);
  assert.deepEqual(uses('pages/depot/Depot.tsx', 'depot.dispatch'), ['companyId ? { ids: group, companyId } : { ids: group }']);
  assert.match(web('pages/orders/index.tsx'), /askInGroups\(ids, REQUEST_LIMITS\.send,/);
  assert.match(web('pages/depot/Depot.tsx'), /askInGroups\(ids, REQUEST_LIMITS\.dispatch,/);
});

const web = (p: string) => readFileSync(join(__dirname, '../../../../apps/web/src', p), 'utf8');

test('the ticked lists: a group with no answer is said and stays ticked, the others are unticked', () => {
  for (const p of ['pages/orders/index.tsx', 'pages/depot/Depot.tsx']) {
    const page = web(p);
    assert.match(page, /if \(refused\.length\)[^;]*refusedText\(t, refused, answers\.length\)/, p);
    assert.match(page, /done\.push\(\.\.\.group\)/, p);
    assert.match(page, /(clear|onDone\?\.)\(done\)/, p);
  }
  // the two lists untick only what they are told to
  assert.match(web('pages/orders/OrderTable.tsx'), /const clear = \(ids\?: number\[\]\) => .*!ids\.includes\(id\)/);
  assert.match(web('pages/depot/OrderList.tsx'), /const clear = \(ids\?: number\[\]\) => .*!ids\.includes\(x\)/);
});

test('the screens say it: groups with no answer, the bar cut, the file cut — in the three languages', () => {
  const labels = web('pages/depot/Labels.tsx');
  assert.equal([...labels.matchAll(/if \(refused\.length\) toast\(refusedText\(/g)].length, 2, 'sending and printing');
  assert.match(labels, /all\.data\.total > rows\.length && .*depot\.labels\.barCut/);
  assert.match(web('pages/confirmation/index.tsx'), /if \(all\.cut \|\| all\.total > all\.rows\.length\) toast\(t\('confirmation\.exportCut'/);
  for (const l of ['fr', 'en', 'ar']) {
    const d = JSON.parse(web(`locales/${l}/depot.json`)).labels;
    assert.match(d.groupFail, /\{\{n\}\}.*\{\{msg\}\}/);
    assert.match(d.barCut, /\{\{n\}\}.*\{\{total\}\}/);
    assert.match(JSON.parse(web(`locales/${l}/confirmation.json`)).exportCut, /\{\{n\}\}/);
  }
});

test('« Tous les vendeurs »: one shop cut = the list says it is cut', () => {
  const part = (id: number, cut: boolean) => ({ seller: { id, name: `S${id}` }, out: { rows: [], total: 0, cut } }) as any;
  const merged = (...cuts: boolean[]) => (FANOUT['confirmation.list'].merge(cuts.map((c, k) => part(k + 1, c)), { sub: 'nouvelles' }) as any).cut;
  assert.equal(merged(false, true), true);
  assert.equal(merged(false, false), false);
});

test('labels: 600 parcels, all of them answered', async () => {
  const depot = await as(EMAILS.depot);
  const real = (await db.query(`SELECT id FROM orders WHERE company_id IS NOT NULL AND tracking IS NOT NULL ORDER BY id LIMIT 40`)).map((r: any) => Number(r.id));
  assert.equal(real.length, 40);
  const ids = [...real.slice(0, 20), ...upTo(560, 9_000_001), ...real.slice(20)];
  await assert.rejects(call('delivery.labels', depot, { ids }), 'one request is refused');
  const { answers, refused } = await askInGroups(ids, LABELS_GROUP, (g) => call('delivery.labels', depot, { ids: g }) as Promise<any[]>);
  assert.deepEqual(refused, []);
  assert.equal(answers.length, 3);
  const got = answers.flat().flatMap((f) => f.ids);
  assert.deepEqual([...got].sort((a, b) => a - b), [...ids].sort((a, b) => a - b));
});

test('send: over 500, each parcel goes once to the company, even named twice', async () => {
  const yal = Number((await db.query(`SELECT id FROM delivery_companies WHERE kind = 'yalidine' LIMIT 1`))[0].id);
  // four parcels of four different customers, waiting for the company's number
  const ids = (await db.query(`SELECT min(id) AS id FROM orders WHERE conf_status = 'confirmed' AND follow_status = 'to_prepare' AND tracking IS NULL AND NOT is_exchange GROUP BY phone ORDER BY 1 LIMIT 4`)).map((r: any) => Number(r.id));
  assert.equal(ids.length, 4);
  await db.query(`UPDATE orders SET company_id = $2, follow_status = 'prepared' WHERE id = ANY($1)`, [ids, yal]);
  const sent: number[] = [];
  const server = {
    courier: async (action: string, args: any) => {
      assert.equal(action, 'send');
      sent.push(...args.ids);
      return args.ids.map((id: number) => ({ id, ok: true, tracking: `yal-R04A${id}`, extId: null, labelUrl: null }));
    },
    meta: async () => null,
    hashPassword: async (s: string) => s,
  };
  const depot = await as(EMAILS.depot, server as any);
  const list = [ids[0], ids[1], ...upTo(598, 9_000_001), ids[2], ids[3], ids[0]];
  const { answers, refused } = await askInGroups(list, REQUEST_LIMITS.send, (g) => call('delivery.send', depot, { ids: g }) as Promise<any>);
  assert.deepEqual(refused, []);
  assert.equal(answers.length, 2);
  assert.deepEqual(answers.flatMap((r) => r.results.filter((x: any) => !x.ok)), []);
  assert.deepEqual([...sent].sort((a, b) => a - b), [...ids].sort((a, b) => a - b));
  // the same press again: the company is not asked a second time
  await askInGroups(ids, REQUEST_LIMITS.send, (g) => call('delivery.send', depot, { ids: g }));
  assert.equal(sent.length, 4);
});

test('dispatch: over 500 ticked, each parcel goes once to its new company; a refused group stops only itself', async () => {
  const company = async (kind: string) => Number((await db.query('SELECT id FROM delivery_companies WHERE kind = $1 AND active LIMIT 1', [kind]))[0].id);
  const [yal, own] = [await company('yalidine'), await company('own')];
  const ids = (await db.query(`SELECT min(id) AS id FROM orders WHERE conf_status = 'confirmed' AND follow_status = 'to_prepare' AND tracking IS NULL AND NOT is_exchange GROUP BY phone ORDER BY 1 LIMIT 5`)).map((r: any) => Number(r.id));
  assert.equal(ids.length, 5);
  await db.query('UPDATE order_items SET picked_qty = qty WHERE order_id = ANY($1)', [ids]);
  // the last one cannot leave: our own delivery, no livreur
  await db.query(`UPDATE orders SET company_id = $2, follow_status = 'prepared' WHERE id = ANY($1)`, [ids, yal]);
  await db.query('UPDATE orders SET company_id = $2, livreur_id = NULL WHERE id = $1', [ids[4], own]);
  const sent: number[] = [];
  const server = {
    courier: async (action: string, args: any) => {
      assert.equal(action, 'send');
      sent.push(...args.ids);
      return args.ids.map((id: number) => ({ id, ok: true, tracking: `yal-R04B${id}`, extId: null, labelUrl: null }));
    },
    meta: async () => null,
    hashPassword: async (s: string) => s,
  };
  const depot = await as(EMAILS.depot, server as any);
  const go = (list: number[], companyId?: number) => askInGroups(list, REQUEST_LIMITS.dispatch, (g) => call('depot.dispatch', depot, { ids: g, ...(companyId ? { companyId } : {}) }) as Promise<any>);
  const none = upTo(1200, 9_000_001);
  // three groups: two parcels, the one refused, two parcels
  const list = [ids[0], ids[1], ...none.slice(0, 498), ids[4], ...none.slice(498, 997), ids[2], ids[3]];
  await assert.rejects(call('depot.dispatch', depot, { ids: list }), 'one request is refused');
  const first = await go(list);
  assert.equal(first.answers.length, 2);
  assert.deepEqual(first.refused.map((x) => x.count), [500]);
  assert.match(first.refused[0].error, /sans livreur/);
  assert.deepEqual(first.answers.flatMap((r) => r.failed), []);
  assert.deepEqual([...sent].sort((a, b) => a - b), ids.slice(0, 4));
  // the same press again, and to the same company by name: nothing is sent a second time
  await go(list);
  await go(ids.slice(0, 4), yal);
  assert.equal(sent.length, 4);
  const [o] = await db.query('SELECT tracking FROM orders WHERE id = $1', [ids[4]]);
  assert.equal(o.tracking, null);
});

test('« Exporter »: a list over 3 000 orders says it is cut, filtered by the customer’s level too', async () => {
  const admin = await as(EMAILS.admin);
  const ask = (more = {}) => call('confirmation.list', admin, { sub: 'nouvelles', page: 1, pageSize: REQUEST_LIMITS.rows, ...more }) as Promise<any>;
  const small = await ask();
  assert.equal(small.total, small.rows.length);
  assert.equal(small.cut, false);
  await db.query(
    `INSERT INTO orders (ref, customer_id, customer_name, phone, wilaya_id, commune, channel, conf_status, created_at, subtotal, total)
     SELECT 'R04A-' || n, o.customer_id, o.customer_name, '0555' || lpad(n::text, 6, '0'), o.wilaya_id, o.commune, o.channel, 'new', o.created_at, o.subtotal, o.total
     FROM (SELECT * FROM orders WHERE conf_status = 'new' ORDER BY id LIMIT 1) o, generate_series(1, 3001) n`,
  );
  const big = await ask();
  assert.equal(big.rows.length, REQUEST_LIMITS.rows);
  assert.ok(big.total > big.rows.length);
  assert.equal(big.cut, true);
  const level = await ask({ level: 'new' });
  assert.equal(level.total, level.rows.length, 'the filtered total alone would hide the cut');
  assert.equal(level.cut, true);
});
