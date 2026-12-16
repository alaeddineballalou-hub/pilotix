// P1-06b2, review round 1: more of Zod 3's behavior pinned after the Zod 4 upgrade (zodbehavior.test.ts stays as the
// owner left it, D33/D36). Each expected text is what Zod 3.25.76 gave, read through `dispatch` like a merchant sees it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { z } from 'zod';
import { dispatch, proc } from '../index';

const ctx: any = { session: { isAdmin: true, roles: [] } };
const refusal = async (schema: z.ZodType, input: unknown): Promise<string> => {
  const registry = { 'x.check': proc(null, schema as any, async () => 'ran') };
  try {
    await dispatch(registry as any, 'x.check', ctx, input);
  } catch (e) {
    return (e as Error).message;
  }
  return 'accepted';
};

test('Zod 3 texts for lists, records, tuples and choices stay word for word', async () => {
  const cases: [z.ZodType, unknown, string][] = [
    [z.object({ m: z.enum(['a', 'b']) }), {}, 'Champ invalide : m (Required)'],
    [z.object({ m: z.enum(['a', 'b']) }), { m: 1 }, "Champ invalide : m (Expected 'a' | 'b', received number)"],
    [z.object({ m: z.enum(['a', 'b']) }), { m: null }, "Champ invalide : m (Expected 'a' | 'b', received null)"],
    [z.object({ m: z.enum(['a', 'b']) }), { m: [] }, "Champ invalide : m (Expected 'a' | 'b', received array)"],
    [z.object({ m: z.enum(['a', 'b']) }), { m: 'c' }, "Champ invalide : m (Invalid enum value. Expected 'a' | 'b', received 'c')"],
    [z.object({ r: z.record(z.string(), z.number()) }), { r: 3 }, 'Champ invalide : r (Expected object, received number)'],
    [z.object({ r: z.tuple([z.number(), z.number()]) }), { r: 'x' }, 'Champ invalide : r (Expected array, received string)'],
    [z.object({ a: z.union([z.number().int(), z.null()]) }), { a: 1.5 }, 'Champ invalide : a (Expected integer, received float)'],
    [z.object({ a: z.union([z.number().int().positive(), z.string()]) }), { a: -1 }, 'Champ invalide : a (Number must be greater than 0)'],
    [z.object({ a: z.union([z.number(), z.string()]) }), { a: true }, 'Champ invalide : a (Invalid input)'],
  ];
  for (const [schema, input, text] of cases) assert.equal(await refusal(schema, input), text, JSON.stringify(input));
});

test('a field of any value may be left out, as with Zod 3 (me.setUi removes, p.credits.save cleans)', async () => {
  assert.equal(await refusal(z.object({ key: z.string(), value: z.unknown().optional() }), { key: 'a' }), 'accepted');
  assert.equal(await refusal(z.object({ config: z.any().optional() }), {}), 'accepted');
});
