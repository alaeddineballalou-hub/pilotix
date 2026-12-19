import { type Language } from '@pilotix/shared';
import type { Db } from '../db';
import { iso, isoOrNull, num, numOrNull } from '../db';
import { EN_COURS, enCoursSince, holdersLine, isOld } from '../modules/encours';
import { say } from '../modules/inbox';

/** The products whose orders the demo's confirmation agency has (demoPartners.ts: the small items). */
export const DEMO_AGENCY_SKUS = ['PX-BIB', 'PX-THE', 'PX-BOD'] as const;

/** Extra demo data for the confirmation feature (runs after the main demo seed). users: demo account key → id. */
export async function seed(db: Db, users: Record<string, number>, now: number): Promise<void> {
  void db;
  void users;
  void now;
}

const H = 3_600_000;

/**
 * En cours as a real shop has it (the full demo only: the tests' small one keeps its orders as they are). Most of the
 * orders cancelled these last two weeks had first been called again, so its statistics have saved and lost ones, clients
 * reached and clients who never answered; and a few of them were never called back: they still wait, red and first in the
 * list, most of them with Samira — her superviseur sees it in the red box and in his bell. Fixed choices: nothing random
 * is used.
 */
export async function seedEnCours(db: Db, users: Record<string, number>, now: number, lang: Language = 'fr'): Promise<void> {
  const t = (ms: number) => new Date(ms).toISOString();
  const rows = await db.query(
    `SELECT o.id, o.ref, o.created_at, o.agent_id, e.id AS ev, e.at FROM orders o
       JOIN order_events e ON e.order_id = o.id AND e.kind = 'conf_status' AND e.from_value = 'new' AND e.to_value = 'cancelled'
      WHERE o.conf_status = 'cancelled' AND o.follow_status IS NULL AND NOT o.is_exchange AND o.agent_id IS NOT NULL AND o.came IS DISTINCT FROM 'abandoned'
        AND o.created_at > $1 AND o.created_at < $2 ORDER BY o.created_at DESC, o.id DESC`,
    [t(now - 16 * 24 * H), t(now - 46 * H)],
  );
  // who forgot them: most are Samira's, some Rania's (the same team), two another team's agent's
  const who = [users.conf1, users.conf1, users.conf2, users.conf1, users.conf1, users.conf4, users.conf1, users.conf2, users.conf1, users.conf1, users.conf4, users.conf1, users.conf2].filter(Boolean);
  let forgotten = 0;
  for (const [i, r] of (rows as any[]).entries()) {
    const id = num(r.id);
    const entered = Date.parse(iso(r.created_at)) + 0.5 * H;
    const call = (at: number, from: string, by: unknown) =>
      db.query(`INSERT INTO order_events (order_id, at, user_id, kind, from_value, to_value) VALUES ($1, $2, $3, 'conf_status', $4, 'no_answer')`, [id, t(at), by, from]);
    if (i % 2 === 0 && forgotten < who.length) {
      const agent = who[forgotten];
      // called once or twice (the demo cancels after 3), then nobody
      const tries = Math.min(1 + (forgotten % 2), Math.max(1, Math.floor((now - entered - 15 * H) / (20 * H)) + 1));
      await db.query('DELETE FROM order_events WHERE id = $1', [r.ev]);
      for (let k = 0; k < tries; k++) await call(entered + k * 20 * H, k ? 'no_answer' : 'new', agent);
      await db.query(
        `UPDATE orders SET conf_status = 'no_answer', attempts = $2, last_call_at = $3, next_call_at = NULL, agent_id = $4, conf_manager_id = NULL, assigned_at = created_at + interval '10 minutes', updated_at = $3 WHERE id = $1`,
        [id, tries, t(entered + (tries - 1) * 20 * H), agent],
      );
      forgotten++;
    } else if (i % 5) {
      // called again before it was cancelled: it went through En cours. One in three never answered (cancelled after its
      // 6th call); the others said no at their 2nd, 3rd or 4th one
      const silent = i % 3 === 0;
      const before = silent ? 5 : [1, 1, 2, 1, 3][i % 5];
      const step = Math.min(20 * H, (now - entered - H) / before);
      for (let k = 0; k < before; k++) await call(entered + k * step, k ? 'no_answer' : 'new', r.agent_id);
      const end = t(entered + before * step);
      await db.query(`UPDATE order_events SET from_value = 'no_answer', at = $2, note = COALESCE($3, note) WHERE id = $1`, [r.ev, end, silent ? `Pas de réponse — Annulée automatiquement après ${before + 1} appels sans réponse` : null]);
      await db.query(`UPDATE orders SET attempts = $2, last_call_at = $3, updated_at = $3 WHERE id = $1`, [id, before + (silent ? 1 : 0), end]);
    }
  }
  if (!forgotten) return;
  // the bell, at the start of the call slot (inbox.ts › oldRun): the red box's own numbers, by its own rule — without
  // the orders the demo's agency takes as soon as it is made (demoPartners.ts), so the two say the same
  const waiting = (await db.query(
    `SELECT o.id, o.ref, o.agent_id, o.next_call_at, o.created_at, p.name FROM orders o LEFT JOIN profiles p ON p.id = o.agent_id
      WHERE o.conf_status = ANY($1) AND NOT o.is_exchange
        AND NOT EXISTS (SELECT 1 FROM (SELECT i.product_id FROM order_items i WHERE i.order_id = o.id ORDER BY i.id LIMIT 1) f JOIN products x ON x.id = f.product_id WHERE x.sku = ANY($2))`,
    [EN_COURS, DEMO_AGENCY_SKUS],
  )) as any[];
  const at = await enCoursSince(db, waiting.map((r) => num(r.id)));
  const red = waiting
    .map((r) => ({ ref: String(r.ref), agent: numOrNull(r.agent_id), name: r.name as string | null, since: at.get(num(r.id)) ?? Date.parse(iso(r.created_at)), nextCallAt: isoOrNull(r.next_call_at) }))
    .filter((o) => isOld(o, o.since, now, 36 * H))
    .sort((a, b) => a.since - b.since);
  const line = async (to: number | undefined, title: string, body: string, n: number) => {
    if (to && n) await db.query(`INSERT INTO inbox (profile_id, kind, tag, title, body, url, important, n, created_at) VALUES ($1, 'callback', 'old-demo', $2, $3, '#/confirmation/attente', true, $4, $5)`, [to, title, body, n, t(now - 5 * 60_000)]);
  };
  const mine = red.filter((o) => o.agent === users.conf1);
  await line(users.conf1, say('oldN', lang, { n: mine.length, h: 36 }), mine.slice(0, 4).map((o) => o.ref).join(', ') + (mine.length > 4 ? ` +${mine.length - 4}` : ''), mine.length);
  const team = async (to: number | undefined, list: typeof red) => {
    const who = new Map<number | null, { name: string | null; n: number }>();
    for (const o of list) who.set(o.agent, { name: o.name, n: (who.get(o.agent)?.n ?? 0) + 1 });
    await line(to, say('teamOldN', lang, { n: list.length, h: 36 }), holdersLine([...who.values()], say('noAgent', lang)), who.size);
  };
  await team(users.manager1, red.filter((o) => o.agent === users.conf1 || o.agent === users.conf2));
  await team(users.admin, red);
}
