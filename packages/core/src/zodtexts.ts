// P1-06b2: Zod 4 writes new default texts for a refused field. Merchants read them in « Champ invalide : … (…) »
// (rpc.ts › dispatch, platform/procs.ts, mcp-tools.ts), so this global error map gives back Zod 3's texts, word for
// word (pinned by test/zodbehavior.test.ts). A text a schema gives itself (`.min(1, 'Nom requis')`, `refine(…, 'x')`)
// still wins over this map. Loaded once by rpc.ts, before any check runs.
import { z } from 'zod';

const kindOf = (v: unknown): string => {
  if (v === undefined) return 'undefined';
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (typeof v === 'number') return Number.isNaN(v) ? 'nan' : 'number';
  if (typeof v === 'object') {
    if (v instanceof Date) return 'date';
    if (v instanceof Map) return 'map';
    if (v instanceof Set) return 'set';
    if (typeof (v as any).then === 'function') return 'promise';
    return 'object';
  }
  return typeof v;
};

const joinValues = (vals: readonly unknown[], sep = ' | '): string =>
  vals.map((v) => (typeof v === 'string' ? `'${v}'` : String(v))).join(sep);

const SIZE_WORDS: Record<string, [string, string]> = { string: ['String', 'character(s)'], array: ['Array', 'element(s)'], set: ['Set', 'element(s)'] };

const tooBig = (iss: any): string | undefined => {
  const n = iss.maximum, o = iss.origin;
  if (SIZE_WORDS[o]) {
    const [w, u] = SIZE_WORDS[o];
    return `${w} must contain ${iss.exact ? 'exactly' : iss.inclusive ? 'at most' : o === 'string' ? 'under' : 'fewer than'} ${n} ${u}`;
  }
  if (o === 'number' || o === 'bigint' || o === 'int') {
    const w = o === 'bigint' ? 'BigInt' : 'Number';
    return `${w} must be ${iss.exact ? 'exactly equal to ' : iss.inclusive ? 'less than or equal to ' : 'less than '}${n}`;
  }
  if (o === 'date') return `Date must be ${iss.exact ? 'exactly equal to ' : iss.inclusive ? 'smaller than or equal to ' : 'smaller than '}${new Date(Number(n))}`;
  return undefined;
};

const tooSmall = (iss: any): string | undefined => {
  const n = iss.minimum, o = iss.origin;
  if (SIZE_WORDS[o]) {
    const [w, u] = SIZE_WORDS[o];
    return `${w} must contain ${iss.exact ? 'exactly' : iss.inclusive ? 'at least' : 'over'} ${n} ${u}`;
  }
  if (o === 'number' || o === 'bigint' || o === 'int') {
    const w = o === 'bigint' ? 'BigInt' : 'Number';
    return `${w} must be ${iss.exact ? 'exactly equal to ' : iss.inclusive ? 'greater than or equal to ' : 'greater than '}${n}`;
  }
  if (o === 'date') return `Date must be ${iss.exact ? 'exactly equal to ' : iss.inclusive ? 'greater than or equal to ' : 'greater than '}${new Date(Number(n))}`;
  return undefined;
};

const FORMAT_WORDS: Record<string, string> = { regex: 'Invalid', guid: 'Invalid uuid', uuid: 'Invalid uuid', email: 'Invalid email', url: 'Invalid url', datetime: 'Invalid datetime', date: 'Invalid date', time: 'Invalid time' };

// Issues after which Zod 3 gave up on a union's choice (« aborted »), unlike a rule that only failed (« dirty »).
const FATAL = new Set(['invalid_type', 'invalid_value', 'invalid_union', 'invalid_key', 'invalid_element']);
// Zod 4 reports « a number but not whole » as a wrong type; for Zod 3 it was a rule (`.int()`) that only failed.
// (Zod 4 only says « expected int » once the value is a finite number; a choice's issues no longer carry the value.)
const isIntRule = (e: any): boolean => e.code === 'invalid_type' && e.expected === 'int';

/** Zod 3's text for one issue; undefined = leave Zod's own. Exported for the test. */
export const zod3Text = (iss: any): string | undefined => {
  switch (iss.code) {
    case 'invalid_type': {
      if (iss.input === undefined) return 'Required';
      if (iss.expected === 'int') return kindOf(iss.input) === 'number' ? 'Expected integer, received float' : `Expected integer, received ${kindOf(iss.input)}`;
      if (iss.expected === 'date' && iss.input instanceof Date) return 'Invalid date';
      // Zod 4 names a record « record » and a tuple « tuple »; Zod 3 said « object » and « array ».
      const expected = iss.expected === 'record' ? 'object' : iss.expected === 'tuple' ? 'array' : iss.expected;
      return `Expected ${expected}, received ${kindOf(iss.input)}`;
    }
    case 'invalid_value': {
      const type = iss.inst?._zod?.def?.type;
      if (type === 'literal' && iss.values.length === 1) return `Invalid literal value, expected ${JSON.stringify(iss.values[0])}`;
      // Zod 3 checked the type first: a missing value is « Required », a value that is not text « Expected 'a' | 'b',
      // received number ».
      if (type === 'enum' && iss.input === undefined) return 'Required';
      if (type === 'enum' && typeof iss.input !== 'string') return `Expected ${joinValues(iss.values)}, received ${kindOf(iss.input)}`;
      if (type === 'enum') return `Invalid enum value. Expected ${joinValues(iss.values)}, received ${typeof iss.input === 'string' ? `'${iss.input}'` : String(iss.input)}`;
      return 'Invalid input';
    }
    case 'too_big': return tooBig(iss);
    case 'too_small': return tooSmall(iss);
    case 'invalid_format': {
      if (iss.format === 'starts_with') return `Invalid input: must start with "${iss.prefix}"`;
      if (iss.format === 'ends_with') return `Invalid input: must end with "${iss.suffix}"`;
      if (iss.format === 'includes') return `Invalid input: must include "${iss.includes}"`;
      return FORMAT_WORDS[iss.format] ?? `Invalid ${iss.format}`;
    }
    case 'unrecognized_keys': return `Unrecognized key(s) in object: ${iss.keys.map((k: string) => `'${k}'`).join(', ')}`;
    case 'invalid_key': return iss.issues?.[0]?.message ?? 'Invalid input';
    case 'not_multiple_of': return `Number must be a multiple of ${iss.divisor}`;
    case 'invalid_union':
      if (iss.note === 'No matching discriminator' && Array.isArray(iss.options)) return `Invalid discriminator value. Expected ${joinValues(iss.options)}`;
      {
        // Zod 3 gave back the first choice that had the right type but failed a rule of its own (`.int()`, `.min()`,
        // a refine…) with that rule's text. Zod 4 says « Invalid input »: the same text comes back when the rule is
        // on the choice itself (empty path); a rule deeper inside keeps « Invalid input » (the path cannot move).
        const dirty = (iss.errors ?? []).find((list: any[]) => list.length > 0 && list.every((e) => !FATAL.has(e.code) || isIntRule(e)));
        if (dirty && dirty[0].path.length === 0 && typeof dirty[0].message === 'string') return dirty[0].message;
      }
      return 'Invalid input';
    case 'invalid_element':
    case 'custom':
      return 'Invalid input';
    default:
      return undefined;
  }
};

z.config({ customError: zod3Text });
