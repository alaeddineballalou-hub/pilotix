// P1-06b2: Pilotix's own small Zod helpers, for the three rules Zod 4 changed and Pilotix keeps as they were
// (pinned by test/zodbehavior.test.ts). Use them instead of the bare Zod calls named below.
import { z } from 'zod';

/** A record keyed by a list (`z.enum([...])`) where any part of the list may be given, as Zod 3's `z.record` did:
 * Zod 4's `z.record(z.enum(...), …)` wants every key. A key outside the list is refused at its own path
 * (`rules.d`) with Zod 3's text « Invalid enum value. Expected … », not as an unknown key of the whole record. */
export const listRecord = <K extends z.core.$ZodType<string, string>, V extends z.core.SomeType>(keys: K, value: V) =>
  z.partialRecord(z.string().pipe(keys), value);

/** Any id written 8-4-4-4-12 in hexadecimal, as Zod 3's `z.string().uuid()` accepted (Zod 4's refuses versions it
 * does not know, e.g. « version 0 »). Refused with the same text: « Invalid uuid ». */
export const anyUuid = () => z.string().guid();

/** A literal refused with Pilotix's own text (Zod 3's `{ errorMap: () => ({ message }) }`, which Zod 4 ignores). */
export const literalWithText = <T extends z.core.util.Literal>(value: T, message: string) => z.literal(value, { error: message });

// Zod 3's date-time rule (its own source, zod 3.25.76 `types.ts › datetimeRegex`): seconds may be left out
// (« 2026-12-15T10:00Z »), which Zod 4's `.datetime()` refuses.
const DATE_3 = `((\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-((0[13578]|1[02])-(0[1-9]|[12]\\d|3[01])|(0[469]|11)-(0[1-9]|[12]\\d|30)|(02)-(0[1-9]|1\\d|2[0-8])))`;
const TIME_3 = `([01]\\d|2[0-3]):[0-5]\\d(:[0-5]\\d(\\.\\d+)?)?`;
export const DATETIME_3 = new RegExp(`^${DATE_3}T${TIME_3}(Z)$`);
export const DATETIME_OFFSET_3 = new RegExp(`^${DATE_3}T${TIME_3}(Z|([+-]\\d{2}:?\\d{2}))$`);

/** A date and time as Zod 3's `z.string().datetime(opts)` accepted it, refused with the same text « Invalid datetime ». */
export const isoDateTime = (opts: { offset?: boolean } = {}) => z.string().regex(opts.offset ? DATETIME_OFFSET_3 : DATETIME_3, { error: 'Invalid datetime' });

/** Zod 3's `.partial()`: a field left out stays out, even one that has a default (Zod 4 fills its default in, so
 * a « save only what changed » action would overwrite the fields not sent with their defaults). */
export const partial3 = <T extends z.ZodRawShape>(o: z.ZodObject<T>): z.ZodObject<{ [K in keyof T]: z.ZodOptional<T[K]> }> => {
  const shape: Record<string, z.ZodType> = {};
  for (const [k, v] of Object.entries(o.shape) as [string, any][]) shape[k] = (v._zod.def.type === 'default' ? v._zod.def.innerType : v).optional();
  return o.partial().extend(shape) as any;
};
