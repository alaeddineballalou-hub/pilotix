import { type Language } from '@pilotix/shared';
import type { Db } from '../db';
import { iso, num } from '../db';
import { say } from '../modules/inbox';

/** Extra demo data for the confirmation feature (runs after the main demo seed). users: demo account key → id. */
export async function seed(db: Db, users: Record<string, number>, now: number): Promise<void> {
  void db;
  void users;
  void now;
}

const H = 3_600_000;

/**
 * En cours as a real shop has it (the full demo only: the tests' small one keeps its orders as they are). Most of the
 * orders cancelled these last two weeks had first been called again, so « Taux de conversion » has saved and lost ones;
 * and a few of them were never called back: they still wait, red and first in the list, most of them with Samira — her
 * superviseur sees it in the red box and in his bell. Fixed choices: nothing random is used.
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
  // who forgot them: Samira 8, Rania 3 (the same team), then another team's agent 2
  const who = [users.conf1, users.conf1, users.conf2, users.conf1, users.conf1, users.conf4, users.conf1, users.conf2, users.conf1, users.conf1, users.conf4, users.conf1, users.conf2].filter(Boolean);
  const forgotten: { ref: string; agent: number; since: number }[] = [];
  for (const [i, r] of (rows as any[]).entries()) {
    const id = num(r.id);
    const entered = Date.parse(iso(r.created_at)) + 0.5 * H;
    const call = (at: number, from: string, by: unknown) =>
      db.query(`INSERT INTO order_events (order_id, at, user_id, kind, from_value, to_value) VALUES ($1, $2, $3, 'conf_status', $4, 'no_answer')`, [id, t(at), by, from]);
    if (i % 2 === 0 && forgotten.length < who.length) {
      const agent = who[forgotten.length];
      // called once or twice (the demo cancels after 3), then nobody
      const tries = Math.min(1 + (forgotten.length % 2), Math.max(1, Math.floor((now - entered - 15 * H) / (20 * H)) + 1));
      await db.query('DELETE FROM order_events WHERE id = $1', [r.ev]);
      for (let k = 0; k < tries; k++) await call(entered + k * 20 * H, k ? 'no_answer' : 'new', agent);
      await db.query(
        `UPDATE orders SET conf_status = 'no_answer', attempts = $2, last_call_at = $3, next_call_at = NULL, agent_id = $4, conf_manager_id = NULL, assigned_at = created_at + interval '10 minutes', updated_at = $3 WHERE id = $1`,
        [id, tries, t(entered + (tries - 1) * 20 * H), agent],
      );
      forgotten.push({ ref: String(r.ref), agent, since: entered });
    } else if (i % 5) {
      // called again before it was cancelled: it went through En cours
      const end = Date.parse(iso(r.at));
      await call(Math.min(entered, end - 60_000), 'new', r.agent_id);
      await db.query(`UPDATE order_events SET from_value = 'no_answer' WHERE id = $1`, [r.ev]);
      await db.query(`UPDATE orders SET attempts = $2, last_call_at = $3 WHERE id = $1`, [id, 1 + (i % 3), t(end)]);
    }
  }
  if (!forgotten.length) return;
  // the bell, at the start of the call slot (inbox.ts › oldRun)
  const of = (agent: number) => forgotten.filter((o) => o.agent === agent).sort((a, b) => a.since - b.since);
  const line = (to: number | undefined, title: string, body: string, n: number) =>
    to
      ? db.query(`INSERT INTO inbox (profile_id, kind, tag, title, body, url, important, n, created_at) VALUES ($1, 'callback', 'old-demo', $2, $3, '#/confirmation/attente', true, $4, $5)`, [to, title, body, n, t(now - 5 * 60_000)])
      : null;
  const mine = of(users.conf1);
  await line(users.conf1, say('oldN', lang, { n: mine.length, h: 36 }), mine.slice(0, 4).map((o) => o.ref).join(', ') + (mine.length > 4 ? ` +${mine.length - 4}` : ''), mine.length);
  const names = new Map((await db.query('SELECT id, name FROM profiles')).map((p: any) => [num(p.id), String(p.name)]));
  const count = (ids: number[]) =>
    ids
      .map((id) => ({ id, n: of(id).length }))
      .filter((x) => x.n)
      .sort((a, b) => b.n - a.n);
  const tell = async (to: number | undefined, ids: number[]) => {
    const c = count(ids);
    await line(to, say('teamOldN', lang, { n: c.reduce((s, x) => s + x.n, 0), h: 36 }), c.map((x) => `${names.get(x.id) ?? ''} ${x.n}`.trim()).join(' · '), c.length);
  };
  await tell(users.manager1, [users.conf1, users.conf2]);
  await tell(users.admin, [...new Set(forgotten.map((o) => o.agent))]);
}
