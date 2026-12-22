// S-11c: Meta's and TikTok's messages, the couriers' calls and the SMS gateway's events are saved in the queue, answered 200, then worked, with retries
// (apps/server/src/hookqueue.ts). What a second try needs to know, so that one message is never answered twice and never
// makes two orders.
import type { Db } from './db';
import { num } from './db';
import { AppError } from './rpc';

/** What Dellal does that must not be done twice (reading a price or a photo again is harmless). */
const ACTING_TOOLS = ['create_order', 'update_order', 'callback', 'handoff', 'stop_follow_ups'];

/** A courier that does not answer (or Pilotix's own turn that did not come), fails on its side, or asks to slow down. */
export function courierAway(e: unknown): boolean {
  const c = e as { status?: unknown; httpStatus?: unknown } | null;
  const status = Number(c?.httpStatus ?? c?.status ?? 0);
  return e instanceof AppError && (status === 429 || status >= 500);
}

/**
 * Trying again would change nothing: a refusal of the core (a right, a missing field, the shop's plan) or a value the
 * database cannot take (PostgreSQL classes 22 and 23). Everything else (the database away, a cut) is worth another try,
 * and so is a courier that does not answer, fails on its side (5xx) or asks to slow down (couriers/util › CourierError).
 */
export function hookRefused(e: unknown): boolean {
  if (e instanceof AppError) return !courierAway(e);
  const code = (e as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^2[23][0-9A-Z]{3}$/.test(code);
}

/**
 * A customer message already stored by a try that was cut before its answer was planned: its conversation and number,
 * null when it is not there, when its answer was already on its way (`answering`), or when someone (Dellal or the team)
 * has written after it.
 */
export async function unansweredMessage(db: Db, m: { channel: string; externalId: string; messageId?: string | null }): Promise<{ conversationId: number; messageId: number } | null> {
  if (!m.messageId) return null;
  const r = (
    await db.query(
      `SELECT m.id, m.conversation_id FROM conv_messages m JOIN conversations c ON c.id = m.conversation_id
        WHERE c.channel = $1 AND c.external_id = $2 AND m.external_id = $3 AND m.role = 'customer'
          AND NOT (COALESCE(m.meta, '{}'::jsonb) ? 'answering')
          AND NOT EXISTS (SELECT 1 FROM conv_messages x WHERE x.conversation_id = m.conversation_id AND x.id > m.id AND x.role IN ('agent', 'staff'))`,
      [m.channel, m.externalId, m.messageId],
    )
  )[0];
  return r ? { conversationId: num(r.conversation_id), messageId: num(r.id) } : null;
}

/**
 * Did an answer cut in the middle already act since this customer message? It was about to write to the customer (the
 * mark `answering` that runAgent puts on the message it answers, just before it sends), something was written to them, an
 * order was made in the chat, or a tool that changes something worked. Then it is not run a second time.
 */
export async function answerActed(db: Db, conversationId: number, messageId: number): Promise<boolean> {
  const r = await db.query(
    `SELECT 1 FROM conv_messages WHERE conversation_id = $1 AND id > $2
        AND (role IN ('agent', 'staff') OR (role = 'tool' AND meta->>'tool' = ANY($3::text[]) AND meta->'result'->>'error' IS NULL))
     UNION ALL
     SELECT 1 FROM conv_messages WHERE conversation_id = $1 AND id >= $2 AND role = 'customer' AND meta ? 'answering'
     UNION ALL
     SELECT 1 FROM orders o JOIN conv_messages m ON m.id = $2 AND m.conversation_id = $1
      WHERE o.conversation_id = $1 AND o.created_at >= m.created_at
     LIMIT 1`,
    [conversationId, messageId, ACTING_TOOLS],
  );
  return r.length > 0;
}
