// Shop A never reaches shop B (ledger P1-05, ROADMAP Phase 1 item 3). Generated from the actions themselves
// (`REGISTRY`, read directly: the same list `accessmatrix.ts` writes the access matrix from): every action that takes an id is called by shop A's people with the ids
// of shop B — B's order, product, person… numbers, and B's own shop number wherever an action takes a shop (seller,
// store, agency, boutique). Whatever each answers, two things must hold after every call:
//   1. nothing of B comes back (every text of B carries a mark A's data never has), and
//   2. nothing of B changed (a test-only trigger on every shared table writes down each insert, update and delete of a
//      row of B).
// The doors tried: the store owner of A; a confirmation agency that works for A only (on A, told to work on B, and on
// « all its stores »); A's owner asking for B as « another of my boutiques » (not theirs) and for « Toutes les boutiques ».
// A plain `id` names a row of a table only the action knows: the owner and the agency on A try it with the first and
// last id of every table where B has rows.
// A new action that takes an id is in this test the day it is written: nothing to add here.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import type { ZodTypeAny } from 'zod';
import { DEMO_PARTNER_ACCOUNTS, DEMO_PASSWORD } from '@pilotix/shared';
import { call, Ctx, loadShop, login, migrate, migrateAll, pgliteTenancy, platformSettings, seedDemo, seedDemoPartners, shopCtx, shopStatus, Tenancy } from '../index';
import { provisionShop } from '../platform/shops';
import { REGISTRY } from '../registry';
import { DATETIME_3, DATETIME_OFFSET_3 } from '../zodkit';

/** The mark every text of shop B carries (shop A's data never has it). */
const MARK = 'QQSHOPBQQ';
const B_OWNER = { email: 'owner@shop-b.test', password: 'Shop-B-Password-1' };

/** A key that names one row by its number (`id`, `orderId`, `ids`, `productIds`…). */
const ID_KEY = /^(id|ids)$|Id$|Ids$/;
/** A key that names a shop: a seller, a store, an agency, a boutique, a partner. */
const SHOP_KEY = /^(shops?|stores?|storeId|sellerId|sellers|agencyId|confAgencyId|followAgencyId|partnerId|marketerId|boutiqueId|shopId)$/;

interface World {
  t: Tenancy;
  aId: number;
  bId: number;
  bSchema: string;
  agencyId: number;
  /** the ids that exist in B, one per id key name (`orderId` → one of B's orders), `id` → B's last order */
  bIds: Map<string, number>;
  /** every first and last id of B's tables: an action that takes a plain `id` is tried with each */
  plainIds: number[];
  tablesWithRows: string[];
  /**
   * A's owner and the agency's owner, logged in once before any action runs (an action may change their own password:
   * that is their own shop's business, not B's)
   */
  ownerA: Ctx;
  agency: Ctx;
}
/** the value a plain `id` gets in the current try */
let plainId = 0;
let w: World;

/**
 * How many rows of B were written so far: a trigger on every shared table writes down each insert, update and delete
 * of a row of B (test only, made here, not a database step). It has no shop: nothing filters it.
 */
const bWriteCount = async () => Number((await w.t.platform.query(`SELECT count(*)::int AS n FROM px_test_b_writes`))[0].n);
/** What was written in B (for the failure message). */
const bWrites = async () => (await w.t.platform.query(`SELECT tbl, op FROM px_test_b_writes ORDER BY n DESC LIMIT 5`)).map((r: any) => `${r.op} ${r.tbl}`);

async function ctxOf(shopId: number, email: string, password: string, extra: Partial<Ctx> = {}): Promise<Ctx> {
  const s = (await loadShop(w.t, { id: shopId }))!;
  const db = w.t.shop(s.schema);
  const st = shopStatus(s, Date.now(), (await platformSettings(w.t)).trial.graceDays);
  return { db, session: await login(db, email, password), now: () => Date.now(), emit: () => {}, t: w.t, shop: shopCtx(s, st), ...extra };
}

before(async () => {
  // nothing leaves the test: an action that tries the network gets an error, never a real answer
  globalThis.fetch = (async () => {
    throw new Error('no network in this test');
  }) as typeof fetch;
  const { PGlite } = await import('@electric-sql/pglite');
  const t = pgliteTenancy(new PGlite() as any);
  await migrate(t.shop('public'), (sql) => t.exec('public', sql));
  await seedDemo(t.shop('public'), { orders: 40 });
  await migrateAll(t);
  const a = (await loadShop(t, { primary: true }))!;
  // the agency works for A only (its contract with the demo store)
  const { agencyId } = await seedDemoPartners(t);
  const b = await provisionShop(t, { name: `Boutique ${MARK}`, kind: 'store', planId: null, trialDays: 30, owner: { name: `Owner ${MARK}`, email: B_OWNER.email }, password: B_OWNER.password, verified: true });
  await seedDemo(t.shop(b.schema), { orders: 40 });
  const bdb = t.shop(b.schema);
  // every text of B gets the mark (names, phones, notes, settings…): one that comes back to A is a leak
  const shared = await t.platform.query(
    `SELECT c.table_name AS t, array_agg(c.column_name::text ORDER BY c.ordinal_position) AS cols,
            bool_or(c.column_name = 'id') AS has_id
       FROM information_schema.columns c JOIN information_schema.tables tb ON tb.table_schema = c.table_schema AND tb.table_name = c.table_name
      WHERE c.table_schema = 'public' AND tb.table_type = 'BASE TABLE'
        AND NOT EXISTS (SELECT 1 FROM pg_class pc WHERE pc.relname = c.table_name AND pc.relispartition)
        AND EXISTS (SELECT 1 FROM information_schema.columns s WHERE s.table_schema = 'public' AND s.table_name = c.table_name AND s.column_name = 'shop_id')
      GROUP BY c.table_name ORDER BY c.table_name`,
  );
  const textCols = await t.platform.query(
    `SELECT table_name AS t, column_name AS c FROM information_schema.columns
      WHERE table_schema = 'public' AND data_type IN ('text', 'character varying') AND column_name NOT IN ('status', 'kind', 'role', 'type', 'source', 'lang', 'key')
        AND column_name !~ '(email|pass|hash|token|secret|salt)'`,
  );
  const sharedNames = new Set(shared.map((r: any) => String(r.t)));
  /** the tables where B has a non-empty text that took the mark */
  const marked = new Set<string>();
  /** the tables where B has a non-empty free text, not one of a fixed list (they must all end up carrying the mark) */
  const hasText = new Set<string>();
  for (const r of textCols as any[]) {
    if (!sharedNames.has(r.t)) continue;
    const filled = `"${r.c}" IS NOT NULL AND "${r.c}" <> ''`;
    if ((await bdb.query(`SELECT count(*)::int AS n FROM "${r.t}" WHERE ${filled}`))[0].n === 0) continue;
    try {
      await bdb.query(`UPDATE "${r.t}" SET "${r.c}" = "${r.c}" || ' ${MARK}' WHERE ${filled}`);
      marked.add(r.t);
      hasText.add(r.t);
    } catch (e) {
      // only a text with a fixed list of values (a check), a number kept as text (22P02: no free text to leak either) or
      // a unique text may refuse the mark
      const code = (e as { code?: string }).code ?? '';
      assert.ok(['23514', '23505', '22P02'].includes(code), `${r.t}.${r.c} refused the mark: ${(e as Error).message}`);
      if (code === '23505') hasText.add(r.t);
    }
  }
  // every table where B wrote a text carries the mark in at least one of them: a leak from it would show
  assert.deepEqual([...hasText].filter((x) => !marked.has(x)), [], 'tables of B without the mark');
  // B's ids: one per table that has an id, by the key names that point at it; and for a plain `id` (which table it names
  // depends on the action) the first and last id of every table where B has rows
  const bIds = new Map<string, number>();
  const plainIds = new Set<number>();
  const tablesWithRows: string[] = [];
  for (const r of shared as any[]) {
    if (!r.has_id) continue;
    // a table whose id is a text (an outside id) is not one a number reaches
    const row = (await bdb.query(`SELECT min(id)::bigint AS lo, max(id)::bigint AS id FROM "${r.t}"`).catch(() => [{ id: null }]))[0];
    if (row?.id == null) continue;
    tablesWithRows.push(r.t);
    plainIds.add(Number(row.lo)).add(Number(row.id));
    const singular = String(r.t).replace(/ies$/, 'y').replace(/s$/, '');
    const camel = singular.replace(/_(\w)/g, (_, c: string) => c.toUpperCase());
    bIds.set(`${camel}Id`, Number(row.id));
    bIds.set(`${camel.split(/(?=[A-Z])/).pop()!.toLowerCase()}Id`, bIds.get(`${camel.split(/(?=[A-Z])/).pop()!.toLowerCase()}Id`) ?? Number(row.id));
  }
  bIds.set('id', bIds.get('orderId') ?? 1);
  // every write to a row of B is written down (the triggers run as the database owner: px_app needs no right)
  await t.exec(
    'public',
    `CREATE TABLE px_test_b_writes (n bigserial PRIMARY KEY, tbl text, op text);
     GRANT SELECT ON px_test_b_writes TO px_app;
     CREATE FUNCTION px_test_b_write() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $f$
     BEGIN
       IF (TG_OP <> 'INSERT' AND OLD.shop_id = ${b.id}) OR (TG_OP <> 'DELETE' AND NEW.shop_id = ${b.id}) THEN
         INSERT INTO public.px_test_b_writes (tbl, op) VALUES (TG_TABLE_NAME, TG_OP);
       END IF;
       RETURN NULL;
     END $f$;
     ${(shared as any[]).map((r) => `CREATE TRIGGER px_test_b_write AFTER INSERT OR UPDATE OR DELETE ON "${r.t}" FOR EACH ROW EXECUTE FUNCTION px_test_b_write();`).join('\n')}`,
  );
  w = { t, aId: a.id, bId: b.id, bSchema: b.schema, agencyId, bIds, plainIds: [...plainIds].sort((x, y) => x - y), tablesWithRows } as World;
  w.ownerA = await ctxOf(a.id, 'admin@demo.pilotix.dz', DEMO_PASSWORD);
  w.agency = await ctxOf(agencyId, DEMO_PARTNER_ACCOUNTS.find((x) => x.kind === 'agency')!.email, DEMO_PASSWORD);
  assert.ok(tablesWithRows.length > 40, `B has rows in ${tablesWithRows.length} tables`);
  // the mark is really in B, and B's data is really seen through B's own door
  assert.ok((await bdb.query(`SELECT count(*)::int AS n FROM orders`))[0].n > 0, 'B has orders');
  assert.ok(JSON.stringify(await bdb.query(`SELECT * FROM products LIMIT 1`)).includes(MARK), 'B carries the mark');
  assert.ok(!JSON.stringify(await t.shop('public').query(`SELECT * FROM products`)).includes(MARK), 'A does not');
});

// ---------------------------------------------------------------- an input for each action, with B's ids in it
// P1-06b2: Zod 4 keeps a schema's parts in `_zod.def` under other names; `defOf` gives them under Zod 3's names
// (`typeName`, `innerType`, `checks` with `kind`…), so the input generator below reads every schema as before.
const TYPE_NAME: Record<string, string> = {
  optional: 'ZodOptional', nullable: 'ZodNullable', default: 'ZodDefault', prefault: 'ZodDefault', readonly: 'ZodReadonly', catch: 'ZodCatch',
  pipe: 'ZodPipeline', lazy: 'ZodLazy', object: 'ZodObject', array: 'ZodArray', tuple: 'ZodTuple', union: 'ZodUnion', number: 'ZodNumber',
  bigint: 'ZodBigInt', string: 'ZodString', boolean: 'ZodBoolean', date: 'ZodDate', literal: 'ZodLiteral', enum: 'ZodEnum', record: 'ZodRecord',
  map: 'ZodMap', null: 'ZodNull',
};
const checkOf = (c: any): any => {
  const cd = c._zod.def;
  if (cd.check === 'greater_than') return { kind: 'min', value: Number(cd.value), inclusive: cd.inclusive };
  if (cd.check === 'less_than') return { kind: 'max', value: Number(cd.value), inclusive: cd.inclusive };
  if (cd.check === 'min_length') return { kind: 'min', value: cd.minimum };
  if (cd.check === 'length_equals') return { kind: 'length', value: cd.length };
  if (cd.check === 'string_format') {
    if (cd.format === 'regex' && (cd.pattern === DATETIME_3 || cd.pattern === DATETIME_OFFSET_3)) return { kind: 'datetime' };
    return { kind: cd.format === 'guid' ? 'uuid' : cd.format, regex: cd.pattern };
  }
  return { kind: cd.check };
};
const defOf = (s: ZodTypeAny): any => {
  const d: any = (s as any)._zod.def;
  const checks = (d.checks ?? []).map(checkOf);
  const minLength = checks.find((c: any) => c.kind === 'min');
  const exactLength = checks.find((c: any) => c.kind === 'length');
  return {
    ...d,
    typeName: TYPE_NAME[d.type] ?? d.type,
    checks,
    shape: () => d.shape,
    type: d.type === 'array' ? d.element : d.innerType,
    minLength,
    exactLength,
    value: d.values?.[0],
    values: d.type === 'enum' ? Object.values(d.entries) : d.values,
  };
};
const unwrap = (s: ZodTypeAny): ZodTypeAny => {
  const d: any = defOf(s);
  if (['ZodOptional', 'ZodNullable', 'ZodDefault', 'ZodReadonly', 'ZodCatch', 'ZodBranded'].includes(d.typeName)) return unwrap(d.innerType ?? d.type);
  if (d.typeName === 'ZodEffects') return unwrap(d.schema);
  if (d.typeName === 'ZodPipeline') return unwrap(d.in);
  if (d.typeName === 'ZodLazy') return unwrap(d.getter());
  return s;
};

/** The number (or numbers) of B a key names, or undefined when the key names no row. */
function bValue(key: string): number | undefined {
  if (SHOP_KEY.test(key)) return w.bId;
  if (!ID_KEY.test(key)) return undefined;
  const one = key.replace(/Ids$/, 'Id').replace(/^ids$/, 'id');
  if (one === 'id') return plainId;
  return w.bIds.get(one) ?? plainId;
}

/** A value `s` accepts, with B's number in every key that names a row or a shop. */
function gen(s: ZodTypeAny, key = '', depth = 0): unknown {
  if (depth > 12) return undefined;
  const d: any = defOf(s);
  const t = d.typeName as string;
  const b = bValue(key);
  switch (t) {
    case 'ZodOptional':
    case 'ZodDefault':
      // an optional key is filled when it names a row or a shop (that is what is tried), left out otherwise
      return b !== undefined || depth === 0 ? gen(d.innerType, key, depth + 1) : undefined;
    case 'ZodNullable':
    case 'ZodReadonly':
    case 'ZodCatch':
    case 'ZodBranded':
      return gen(d.innerType ?? d.type, key, depth + 1);
    case 'ZodEffects':
      return gen(d.schema, key, depth + 1);
    case 'ZodPipeline':
      return gen(d.in, key, depth + 1);
    case 'ZodLazy':
      return gen(d.getter(), key, depth + 1);
    case 'ZodObject': {
      const out: Record<string, unknown> = {};
      const sh = d.shape();
      for (const k of Object.keys(sh)) {
        const v = gen(sh[k], k, depth + 1);
        if (v !== undefined) out[k] = v;
      }
      return out;
    }
    case 'ZodArray': {
      const n = Math.max(1, d.minLength?.value ?? 0, d.exactLength?.value ?? 0);
      return Array.from({ length: n }, () => gen(d.type, key, depth + 1));
    }
    case 'ZodTuple':
      return d.items.map((i: ZodTypeAny) => gen(i, key, depth + 1));
    case 'ZodUnion':
    case 'ZodDiscriminatedUnion': {
      const opts: ZodTypeAny[] = d.options.values ? [...d.options.values()] : d.options;
      for (const o of opts) {
        const v = gen(o, key, depth + 1);
        if (o.safeParse(v).success) return v;
      }
      return gen(opts[0], key, depth + 1);
    }
    case 'ZodNumber': {
      // B's number, unless the field cannot hold it (a wilaya is 1…58 everywhere: then the field's own range)
      let n = b ?? 1;
      for (const c of d.checks ?? []) {
        if (c.kind === 'min') n = Math.max(n, c.inclusive ? c.value : c.value + 1);
        if (c.kind === 'max') n = Math.min(n, c.inclusive ? c.value : c.value - 1);
      }
      return n;
    }
    case 'ZodBigInt':
      return BigInt(b ?? 1);
    case 'ZodString': {
      if (b !== undefined) return String(b);
      const checks: any[] = d.checks ?? [];
      if (checks.some((c) => c.kind === 'email')) return 'someone@shop-a.test';
      if (checks.some((c) => c.kind === 'url')) return 'https://shop-a.test/x';
      if (checks.some((c) => c.kind === 'uuid')) return '00000000-0000-4000-8000-000000000001';
      if (checks.some((c) => c.kind === 'datetime')) return new Date().toISOString();
      const re = checks.find((c) => c.kind === 'regex')?.regex as RegExp | undefined;
      if (re) for (const c of ['2026-12-14', '0555123456', '12:00', '1', 'a', 'abc', '#ffffff', '2026-12', 'x-y', 'ABC']) if (re.test(c)) return c;
      const min = Math.max(1, ...checks.filter((c) => c.kind === 'min' || c.kind === 'length').map((c) => c.value));
      return 'x'.repeat(min);
    }
    case 'ZodBoolean':
      return false;
    case 'ZodDate':
      return new Date();
    case 'ZodLiteral':
      return d.value;
    case 'ZodEnum':
      return d.values[0];
    case 'ZodNativeEnum':
      return Object.values(d.values)[0];
    case 'ZodRecord':
    case 'ZodMap':
      return {};
    case 'ZodNull':
      return null;
    default:
      return null;
  }
}

/** Does this action take a row or a shop by its number anywhere in its input? */
function takesId(s: ZodTypeAny, depth = 0, key: (k: string) => boolean = (k) => ID_KEY.test(k) || SHOP_KEY.test(k)): boolean {
  if (depth > 12) return false;
  const u = unwrap(s);
  const d: any = defOf(u);
  if (d.typeName === 'ZodObject') {
    const sh = d.shape();
    return Object.keys(sh).some((k) => key(k) || takesId(sh[k], depth + 1, key));
  }
  if (d.typeName === 'ZodArray') return takesId(d.type, depth + 1, key);
  if (d.typeName === 'ZodUnion' || d.typeName === 'ZodDiscriminatedUnion') return (d.options.values ? [...d.options.values()] : d.options).some((o: ZodTypeAny) => takesId(o, depth + 1, key));
  return false;
}

const ACTIONS = Object.keys(REGISTRY)
  .sort()
  .filter((n) => takesId((REGISTRY as Record<string, { input: ZodTypeAny }>)[n].input));

/** Calls every action with B's ids through one door; a leak or a change of B is a failure that names the action. */
/** Does this action take a plain `id` / `ids` (a row of a table only the action knows)? */
const takesPlainId = (s: ZodTypeAny) => takesId(s, 0, (k) => k === 'id' || k === 'ids');

/**
 * Calls every action with B's ids through one door; a leak or a change of B is a failure that names the action.
 * `sweep`: an action that takes a plain `id` is called once with each first and last id of every table where B has
 * rows (so B's purchase, supplier, ticket… is tried, not only its order); otherwise once, with B's last order.
 */
async function tryAll(door: string, c: Ctx, names: readonly string[], sweep = false) {
  const reached: string[] = [];
  let before = await bWriteCount();
  let built = 0;
  const tries: [string, number][] = [];
  for (const name of names) {
    const schema = (REGISTRY as Record<string, { input: ZodTypeAny }>)[name].input;
    if (sweep && takesPlainId(schema)) for (const id of w.plainIds) tries.push([name, id]);
    else tries.push([name, w.bIds.get('orderId')!]);
  }
  for (const [name, id] of tries) {
    const schema = (REGISTRY as Record<string, { input: ZodTypeAny }>)[name].input;
    plainId = id;
    const input = gen(schema);
    if (schema.safeParse(input).success) built++;
    let out: unknown;
    try {
      out = await call(name, { ...c, session: { ...c.session } }, input);
    } catch (e) {
      out = { error: e instanceof Error ? e.message : String(e) };
    }
    let text = '';
    try {
      text = JSON.stringify(out, (_k, v) => (typeof v === 'bigint' ? String(v) : v)) ?? '';
    } catch {
      text = String(out);
    }
    if (text.includes(MARK)) reached.push(`${door} · ${name} (id ${id}): B's data came back`);
    const after = await bWriteCount();
    if (after !== before) reached.push(`${door} · ${name} (id ${id}): B's data changed (${(await bWrites()).join(', ')})`);
    before = after;
  }
  return { reached, built, tries: tries.length };
}

test('the test sees a leak: B through its own door shows the mark, and a write in B is written down', async () => {
  const bOwner = await ctxOf(w.bId, B_OWNER.email, B_OWNER.password);
  const order: any = await call('orders.get', bOwner, { id: w.bIds.get('orderId') });
  assert.ok(JSON.stringify(order).includes(MARK), 'B sees its own order, with the mark');
  const before = await bWriteCount();
  await w.t.shop(w.bSchema).query(`UPDATE orders SET id = id WHERE id = $1`, [w.bIds.get('orderId')]);
  assert.notEqual(await bWriteCount(), before, 'a write in B is seen');
  // and A's own write is not
  const mid = await bWriteCount();
  await w.t.shop('public').query(`UPDATE orders SET id = id WHERE id = (SELECT min(id) FROM orders)`);
  assert.equal(await bWriteCount(), mid, "A's write is not B's");
});

test('the generated list covers every action that takes an id (more than half of all actions today)', () => {
  assert.ok(ACTIONS.length > Object.keys(REGISTRY).length / 2, `${ACTIONS.length} of ${Object.keys(REGISTRY).length} actions take an id`);
  for (const n of ['orders.get', 'orders.update', 'products.save', 'users.update', 'agency.request', 'orders.giveAgency']) {
    if (n in REGISTRY) assert.ok(ACTIONS.includes(n), `${n} is tried`);
  }
});

test("shop A's owner with B's ids: nothing of B comes back, nothing of B changes", { timeout: 1_800_000 }, async () => {
  const { reached, built, tries } = await tryAll('store A owner', w.ownerA, ACTIONS, true);
  assert.deepEqual(reached, []);
  assert.ok(tries > ACTIONS.length * 5, `${tries} calls: a plain id is tried with every table of B`);
  // the input is accepted for almost all of them, so the action really ran with B's ids (not refused at the input)
  assert.ok(built >= ACTIONS.length * 0.9, `inputs built for ${built} of ${ACTIONS.length}`);
});

test("an agency that works for A only, told to work on B: nothing of B comes back, nothing of B changes", { timeout: 1_800_000 }, async () => {
  // working on A (its own store): B's ids in every input
  const onA = await tryAll('agency on A', { ...w.agency, seller: w.aId }, ACTIONS, true);
  // told to work on B, a store it has no contract with
  const onB = await tryAll('agency on B', { ...w.agency, seller: w.bId }, ACTIONS);
  // « all its stores » (each one answering, put together), with B named wherever an action takes a shop
  const onAll = await tryAll('agency on all its stores', { ...w.agency, seller: 'all' }, ACTIONS);
  assert.deepEqual([...onA.reached, ...onB.reached, ...onAll.reached], []);
});

test("A's owner asking for B as « another of my boutiques »: nothing of B comes back, nothing of B changes", { timeout: 1_800_000 }, async () => {
  const one = await tryAll('store A owner, boutique B', { ...w.ownerA, boutique: w.bId }, ACTIONS);
  // « Toutes les boutiques » (only the person's own: A), with B named wherever an action takes a shop
  const all = await tryAll('store A owner, all boutiques', { ...w.ownerA, boutique: 'all' }, ACTIONS);
  assert.deepEqual([...one.reached, ...all.reached], []);
});

