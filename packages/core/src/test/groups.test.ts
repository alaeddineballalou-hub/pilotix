// R-04a: labels, sending and « Exporter » over the limit of one request — groups one after the other, a refused group
// hides nothing, no parcel is sent twice, and a cut list says it is cut. R-04b: the ticked lists (« Envoyer » in
// Commandes, « Société… » in Dépôt) the same. R-04c: company, delivery status with its « Annuler », bags the same.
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
  // `stop`: after a group that fails the next ones are not asked, and are counted with it
  const seen: number[] = [];
  const cut = await askInGroups(upTo(1700), 500, async (g) => (seen.push(g[0]), g[0] === 501 ? Promise.reject(new Error('Serveur injoignable')) : g.length), { stop: true });
  assert.deepEqual(cut, { answers: [500], refused: [{ count: 1200, error: 'Serveur injoignable' }] });
  assert.deepEqual(seen, [1, 501]);
});

test('the server takes exactly these limits, and the pages ask within them', async () => {
  const depot = await as(EMAILS.depot);
  assert.ok(LABELS_GROUP <= REQUEST_LIMITS.labels);
  for (const [name, max] of [['delivery.labels', REQUEST_LIMITS.labels], ['delivery.send', REQUEST_LIMITS.send], ['depot.dispatch', REQUEST_LIMITS.dispatch]] as const) {
    await call(name, depot, { ids: upTo(max, 9_000_001) });
    await assert.rejects(call(name, depot, { ids: upTo(max + 1, 9_000_001) }), `${name} over ${max}`);
  }
  for (const [name, max, more] of [
    ['orders.assignCompany', REQUEST_LIMITS.company, { companyId: null }],
    ['orders.setFollow', REQUEST_LIMITS.follow, { status: 'prepared' }],
    ['orders.undoMany', REQUEST_LIMITS.undo, {}],
    ['pickup.createMany', REQUEST_LIMITS.bags, {}],
  ] as const) {
    await call(name, depot, { ids: upTo(max, 9_000_001), ...more });
    await assert.rejects(call(name, depot, { ids: upTo(max + 1, 9_000_001), ...more }), `${name} over ${max}`);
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
  assert.deepEqual(uses('pages/orders/index.tsx', 'orders.assignCompany'), ['{ ids: group, companyId }']);
  assert.deepEqual(uses('pages/orders/index.tsx', 'orders.setFollow'), ['{ ids: group, status: s }']);
  assert.match(web('pages/orders/index.tsx'), /askInGroups\(ids, size,/);
  assert.match(web('pages/orders/index.tsx'), /REQUEST_LIMITS\.company,\s+\(group\) => rpc\('orders\.assignCompany'/);
  assert.match(web('pages/orders/index.tsx'), /REQUEST_LIMITS\.follow,\s+\(group\) => rpc\('orders\.setFollow'/);
  assert.match(web('lib/undo.ts'), /askInGroups\(ids, REQUEST_LIMITS\.undo, \(group\) => rpc\('orders\.undoMany', \{ ids: group \}\)\)/);
  // a bag: the next groups name the bags already made, and nothing more is asked after a group with no answer
  assert.deepEqual(uses('pages/depot/Bags.tsx', 'pickup.createMany'), ['bags.size ? { ids: group, bags: [...bags.keys(']);
  assert.match(web('pages/depot/Bags.tsx'), /askInGroups\(\s+ids,\s+REQUEST_LIMITS\.bags,/);
  assert.match(web('pages/depot/Bags.tsx'), /\{ stop: true \}/);
});

const web = (p: string) => readFileSync(join(__dirname, '../../../../apps/web/src', p), 'utf8');

test('the ticked lists: a group with no answer is said and stays ticked, the others are unticked', () => {
  for (const p of ['pages/orders/index.tsx', 'pages/depot/Depot.tsx']) {
    const page = web(p);
    assert.match(page, /if \(refused\.length\)[^;]*refusedText\(t, refused, answers\.length\)/, p);
    assert.match(page, /done\.push\(\.\.\.group\)/, p);
    assert.match(page, /(clear|onDone\?\.)\(done\)/, p);
  }
  // (company and delivery status: the same helper; the bags: the groups that answered)
  assert.match(web('pages/orders/index.tsx'), /ok\(answers, done\);\s+clear\(done\);/);
  assert.match(web('pages/depot/Bags.tsx'), /asked\.push\(\.\.\.group\)/);
  assert.match(web('pages/depot/Bags.tsx'), /done\(asked\)/);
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

/** `n` made-up confirmed orders waiting at the depot, each with its own customer's phone. */
const waitingOrders = async (tag: string, n: number) =>
  (await db.query(
    `INSERT INTO orders (ref, customer_id, customer_name, phone, wilaya_id, commune, channel, conf_status, follow_status, created_at, confirmed_at, subtotal, total)
     SELECT $1 || n, o.customer_id, o.customer_name, $2 || lpad(n::text, 6, '0'), o.wilaya_id, o.commune, o.channel, 'confirmed', 'to_prepare', now(), now(), o.subtotal, o.total
     FROM (SELECT * FROM orders WHERE conf_status = 'confirmed' ORDER BY id LIMIT 1) o, generate_series(1, $3::int) n RETURNING id`,
    [`${tag}-`, tag === 'R04C' ? '0666' : '0777', n],
  )).map((r: any) => Number(r.id));

test('company, delivery status and its « Annuler »: over 500 ticked, a refused group stops only itself', async () => {
  const admin = await as(EMAILS.admin);
  const yal = Number((await db.query(`SELECT id FROM delivery_companies WHERE kind = 'yalidine' LIMIT 1`))[0].id);
  const ids = await waitingOrders('R04C', 1010);
  const at = async (col: string) => Object.fromEntries((await db.query(`SELECT ${col} AS v, count(*)::int AS n FROM orders WHERE id = ANY($1) GROUP BY 1`, [ids])).map((r: any) => [String(r.v), Number(r.n)]));
  await assert.rejects(call('orders.assignCompany', admin, { ids, companyId: yal }), 'one request is refused');
  await assert.rejects(call('orders.setFollow', admin, { ids, status: 'prepared' }), 'one request is refused');
  // one order of the second group is finished: its company never changes, its status asks for a reason
  await db.query(`UPDATE orders SET follow_status = 'delivered' WHERE id = $1`, [ids[700]]);
  const company = await askInGroups([...ids, ids[0]], REQUEST_LIMITS.company, (g) => call('orders.assignCompany', admin, { ids: g, companyId: yal }));
  assert.equal(company.answers.length, 2);
  assert.deepEqual(company.refused.map((x) => x.count), [500]);
  assert.match(company.refused[0].error, /terminée ou encaissée/);
  assert.deepEqual(await at('company_id'), { [yal]: 510, null: 500 });
  const events = async (kind: string) => Number((await db.query('SELECT count(*)::int AS n FROM order_events WHERE order_id = ANY($1) AND kind = $2', [ids, kind]))[0].n);
  assert.equal(await events('company'), 510, 'each order once, the one named twice too');
  const follow = await askInGroups([...ids, ids[0]], REQUEST_LIMITS.follow, (g) => call('orders.setFollow', admin, { ids: g, status: 'prepared' }) as Promise<any>);
  assert.deepEqual(follow.refused.map((x) => x.count), [500]);
  const changed = follow.answers.flatMap((r) => r.changed);
  assert.deepEqual(changed, [...ids.slice(0, 500), ...ids.slice(1000)]);
  assert.deepEqual(await at('follow_status'), { prepared: 510, to_prepare: 499, delivered: 1 });
  // « Annuler » of the one message: every changed order goes back, over the 300 of one request
  await assert.rejects(call('orders.undoMany', admin, { ids: changed }), 'one request is refused');
  const undone = await askInGroups(changed, REQUEST_LIMITS.undo, (g) => call('orders.undoMany', admin, { ids: g }) as Promise<any>);
  assert.deepEqual(undone.refused, []);
  assert.deepEqual(undone.answers.flatMap((r) => r.refused), []);
  assert.deepEqual(undone.answers.flatMap((r) => r.done), changed);
  assert.deepEqual(await at('follow_status'), { to_prepare: 1009, delivered: 1 });
});

test('bags: over 500 ticked, one bag per company, never one per group', async () => {
  const zr = Number((await db.query(`SELECT id FROM delivery_companies WHERE kind = 'zr' ORDER BY id LIMIT 1`))[0].id);
  const ids = await waitingOrders('R04CB', 1200);
  await db.query(`UPDATE orders SET company_id = $2, tracking = 'ZR-' || ref, follow_status = 'shipped', shipped_at = now(), taken_at = NULL WHERE id = ANY($1)`, [ids, zr]);
  const calls: [string, string | undefined, number][] = [];
  // ZR takes everything but the whole last group (refused parcel by parcel); `down`: no answer
  let down = false;
  const server = {
    courier: async (action: string, args: any) => {
      calls.push([action, args.bag, args.items.length]);
      if (down) throw new Error('ZR injoignable');
      const all = args.items.map((x: any) => x.tracking);
      const res = args.items.length === 200 ? { added: [], failed: all.map((tracking: string) => ({ tracking, error: 'Colis déjà ramassé' })) } : { added: all, failed: [] };
      return action === 'bagCreate' ? { extId: 'bag-r04c', tracking: 'PB-R04C', ...res } : res;
    },
    meta: async () => null,
    hashPassword: async (s: string) => s,
  };
  const depot = await as(EMAILS.depot, server as any);
  await assert.rejects(call('pickup.createMany', depot, { ids }), 'one request is refused');
  // as the page asks (Bags.tsx › BagBulk)
  const press = async (list: number[]) => {
    const bags = new Set<number>();
    const r = await askInGroups(list, REQUEST_LIMITS.bags, async (g) => {
      const x = (await call('pickup.createMany', depot, bags.size ? { ids: g, bags: [...bags] } : { ids: g })) as any;
      for (const m of x.made) bags.add(m.bag.id);
      return x;
    }, { stop: true });
    return { ...r, bags: [...bags] };
  };
  const r = await press([...ids, ids[0]]);
  assert.deepEqual(r.refused, []);
  assert.equal(r.bags.length, 1, 'one bag');
  assert.deepEqual(calls, [['bagCreate', undefined, 500], ['bagAdd', 'bag-r04c', 500], ['bagAdd', 'bag-r04c', 200]]);
  assert.deepEqual(r.answers.map((x) => [x.made[0].added, x.made[0].failed.length, x.skipped]), [[500, 0, 0], [500, 0, 0], [0, 200, 0]]);
  const inBag = await db.query('SELECT bag_id, count(*)::int AS n FROM pickup_bag_parcels WHERE order_id = ANY($1) GROUP BY 1', [ids]);
  assert.deepEqual(inBag.map((x: any) => [Number(x.bag_id), Number(x.n)]), [[r.bags[0], 1000]]);
  assert.equal(r.answers.at(-1).made[0].bag.parcels, 1000);
  // no answer for the first group: the next ones are not asked, no bag is made
  await db.query('DELETE FROM pickup_bag_parcels WHERE bag_id = $1', [r.bags[0]]);
  calls.length = 0;
  down = true;
  const lost = await press(ids);
  assert.deepEqual(lost.refused, [{ count: 1200, error: 'ZR injoignable' }]);
  assert.equal(calls.length, 1);
  // a bag that is gone is refused, never replaced by a new one
  await db.query('UPDATE pickup_bags SET deleted_at = now() WHERE id = $1', [r.bags[0]]);
  await assert.rejects(call('pickup.createMany', depot, { ids: ids.slice(0, 5), bags: r.bags }), /Sac introuvable/);
  assert.equal(calls.length, 1);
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
