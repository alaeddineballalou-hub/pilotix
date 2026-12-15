// P1-06b1: what Pilotix's input checks (Zod) do today, pinned before the Zod 4 upgrade (GHSA-mrhx-c7xc-m3w5,
// docs/advisories.md). Zod 4 changes default texts and several rules; the upgrade must keep every line below as it is
// (a global error map for the texts, z.partialRecord for records keyed by a list, the old email / uuid rules…).
// It imports `z` from 'zod' on purpose: P1-06b2 bumps the package and this file must pass unchanged.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { z } from 'zod';
import { dispatch, proc } from '../index';
import { anyUuid, listRecord, literalWithText } from '../zodkit';

const ctx: any = { session: { isAdmin: true, roles: [] } };
const refusal = async (schema: z.ZodTypeAny, input: unknown): Promise<string> => {
  const registry = { 'x.check': proc(null, schema, async () => 'ran') };
  try {
    await dispatch(registry as any, 'x.check', ctx, input);
  } catch (e) {
    return (e as Error).message;
  }
  return 'accepted';
};

test('the text a merchant sees when a field is refused stays word for word', async () => {
  const cases: [z.ZodTypeAny, unknown, string][] = [
    [z.object({ name: z.string() }), {}, 'Champ invalide : name (Required)'],
    [z.object({ n: z.number() }), { n: 'x' }, 'Champ invalide : n (Expected number, received string)'],
    [z.object({ s: z.string().max(5) }), { s: 'abcdefg' }, 'Champ invalide : s (String must contain at most 5 character(s))'],
    [z.object({ s: z.string().trim().min(1) }), { s: '   ' }, 'Champ invalide : s (String must contain at least 1 character(s))'],
    [z.object({ n: z.number().int() }), { n: 1.5 }, 'Champ invalide : n (Expected integer, received float)'],
    [z.object({ n: z.number().int().positive() }), { n: 0 }, 'Champ invalide : n (Number must be greater than 0)'],
    [z.object({ n: z.number().min(0) }), { n: -1 }, 'Champ invalide : n (Number must be greater than or equal to 0)'],
    [z.object({ n: z.number().max(10) }), { n: 11 }, 'Champ invalide : n (Number must be less than or equal to 10)'],
    [z.object({ a: z.array(z.number()).max(2) }), { a: [1, 2, 3] }, 'Champ invalide : a (Array must contain at most 2 element(s))'],
    [z.object({ a: z.array(z.number()) }), { a: [1, 'x'] }, 'Champ invalide : a.1 (Expected number, received string)'],
    [z.object({ k: z.enum(['a', 'b']) }), { k: 'c' }, "Champ invalide : k (Invalid enum value. Expected 'a' | 'b', received 'c')"],
    [z.object({ e: z.string().email() }), { e: 'nope' }, 'Champ invalide : e (Invalid email)'],
    [z.object({ u: z.string().uuid() }), { u: 'nope' }, 'Champ invalide : u (Invalid uuid)'],
    [z.object({ u: z.string().url() }), { u: 'nope' }, 'Champ invalide : u (Invalid url)'],
    [z.object({ d: z.string().datetime() }), { d: 'nope' }, 'Champ invalide : d (Invalid datetime)'],
    [z.object({ r: z.string().regex(/^\d+$/) }), { r: 'a' }, 'Champ invalide : r (Invalid)'],
    [z.object({ t: z.literal(true) }), { t: false }, 'Champ invalide : t (Invalid literal value, expected true)'],
    [z.object({ b: z.boolean() }), { b: 'yes' }, 'Champ invalide : b (Expected boolean, received string)'],
    [z.object({ s: z.string() }), { s: null }, 'Champ invalide : s (Expected string, received null)'],
    [z.object({ r: z.record(z.string().regex(/^\d+$/), z.number()) }), { r: { a: 1 } }, 'Champ invalide : r.a (Invalid)'],
    [z.object({ a: z.number() }).strict(), { a: 1, b: 2 }, "Champ invalide : entrée (Unrecognized key(s) in object: 'b')"],
    [z.object({ a: z.number().optional() }), 'x', 'Champ invalide : entrée (Expected object, received string)'],
    // several wrong fields: the first one of the schema is named
    [z.object({ a: z.number(), b: z.number() }), { a: 'x', b: 'y' }, 'Champ invalide : a (Expected number, received string)'],
    // a field with a default that is given but wrong is refused, not replaced by its default
    [z.object({ deep: z.boolean().default(false) }), { deep: 'yes' }, 'Champ invalide : deep (Expected boolean, received string)'],
    // a text the code gives itself stays as written
    [z.object({ p: z.record(z.string(), z.number()).refine((x) => Object.keys(x).length <= 1, 'Trop de personnes') }), { p: { a: 1, b: 2 } }, 'Champ invalide : p (Trop de personnes)'],
    [z.object({ t: literalWithText(true, 'Acceptez les conditions') }), { t: false }, 'Champ invalide : t (Acceptez les conditions)'],
  ];
  for (const [schema, input, text] of cases) assert.equal(await refusal(schema, input), text, JSON.stringify(input));
});

test('the rules Zod 4 changes keep what Pilotix accepts today', async () => {
  // a record keyed by a list (agencybell, notify, dellal…): any part of the list, not every key
  const byKind = z.object({ rules: listRecord(z.enum(['a', 'b', 'c']), z.number()) });
  assert.deepEqual(byKind.parse({ rules: { a: 1 } }), { rules: { a: 1 } });
  assert.deepEqual(byKind.parse({ rules: {} }), { rules: {} });
  assert.match(await refusal(byKind, { rules: { d: 1 } }), /^Champ invalide : rules\.d /);
  // a record with only its values given (orders.utm, delivery.secret, site.langHref…): any text key
  assert.deepEqual(z.record(z.string(), z.string()).parse({ x: 'y', '12': 'z' }), { x: 'y', '12': 'z' });
  // a missing field with a default gets it; one given is kept
  const withDefault = z.object({ deep: z.boolean().default(false), settings: z.record(z.string(), z.unknown()).default({}) });
  assert.deepEqual(withDefault.parse({}), { deep: false, settings: {} });
  assert.deepEqual(withDefault.parse({ deep: true, settings: { a: 1 } }), { deep: true, settings: { a: 1 } });
  // unknown keys are dropped (not refused) unless .strict()
  assert.deepEqual(z.object({ a: z.number() }).parse({ a: 1, b: 2 }), { a: 1 });
  // e-mails and ids accepted today stay accepted
  const email = z.string().email();
  for (const ok of ['a@b.co', 'first.last+tag@sub.example.dz', "o'neil@example.com", 'x_y-z@example-shop.com']) assert.equal(email.safeParse(ok).success, true, ok);
  for (const no of ['a@b', 'a b@c.com', '@c.com', 'a@.com']) assert.equal(email.safeParse(no).success, false, no);
  const uuid = anyUuid();
  for (const ok of ['00000000-0000-0000-0000-000000000000', '123e4567-e89b-12d3-a456-426614174000', '123e4567-e89b-02d3-0456-426614174000']) assert.equal(uuid.safeParse(ok).success, true, ok);
  // whole numbers: a big one inside the safe range passes, a float does not
  assert.equal(z.number().int().safeParse(9_007_199_254_740_991).success, true);
  assert.equal(z.number().int().safeParse(2.5).success, false);
  // the values a trim / transform gives are what the action receives
  assert.deepEqual(z.object({ s: z.string().trim().min(1) }).parse({ s: '  x  ' }), { s: 'x' });
});
