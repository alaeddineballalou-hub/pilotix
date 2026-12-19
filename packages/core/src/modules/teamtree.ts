// Team levels (the owner, 8 Dec 2026, choice 1 « Dans la fiche »): a chef d'équipe leads agents, and a chef d'équipe
// with other chefs under him is a « Manager » (same role, a level). Everyone has one boss at most. A chef sees, leads
// and is paid on everyone under him, down the whole tree. A chef with nobody under him sees himself and the free
// orders only.
//
// The tree lives in the `teams` setting as before: one team per chef (managerId), its people (agentIds) — and a chef
// can now be among another chef's people. This file is the one place that reads the tree.
import { bad, forbidden } from '../rpc';
import type { SettingsMap } from '../settings';

export type Team = SettingsMap['teams'][number];

/** Everyone under this chef, down the whole tree (never himself; a loop stops). */
export function underOf(teams: readonly Team[], me: number): number[] {
  const out = new Set<number>();
  const walk = (boss: number) => {
    for (const t of teams)
      if (Number(t.managerId) === boss)
        for (const a of t.agentIds.map(Number))
          if (a !== me && !out.has(a)) {
            out.add(a);
            walk(a);
          }
  };
  walk(Number(me));
  return [...out];
}

/** This chef and everyone under him. */
export const treeOf = (teams: readonly Team[], me: number): number[] => [Number(me), ...underOf(teams, me)];

/** The teams with each one's people stretched down the tree: what a chef is responsible for (sees, is paid on). */
export const deepTeams = (teams: readonly Team[]): Team[] => teams.map((t) => (t.managerId ? { ...t, agentIds: underOf(teams, Number(t.managerId)) } : t));

/** The teams a chef can look at one by one: his own and those of the chefs under him. A chef with no other chef under him
 *  has his own only: none to pick. */
export function teamsUnder(teams: readonly Team[], me: number): Team[] {
  const tree = new Set(treeOf(teams, me));
  const mine = teams.filter((t) => t.managerId && tree.has(Number(t.managerId)));
  return mine.length > 1 ? mine : [];
}

/** This person's boss (null: none). */
export const bossOf = (teams: readonly Team[], id: number): number | null => teams.find((t) => t.managerId && t.agentIds.map(Number).includes(Number(id)))?.managerId ?? null;

/**
 * SQL: the ids under this chef, down the whole tree, read from the `teams` setting of the database it runs on.
 * UNION (not UNION ALL) stops a loop.
 */
export function underSql(me: number): string {
  // built into SQL: only a whole positive number goes there
  if (!Number.isSafeInteger(me) || me <= 0) throw forbidden();
  return `(WITH RECURSIVE e(m, a) AS (
      SELECT (t->>'managerId')::bigint, x.v::bigint FROM settings s,
        jsonb_array_elements(CASE WHEN jsonb_typeof(s.value) = 'array' THEN s.value ELSE '[]'::jsonb END) t,
        jsonb_array_elements_text(COALESCE(t->'agentIds', '[]'::jsonb)) x(v)
      WHERE s.key = 'teams' AND (t->>'managerId') ~ '^[0-9]+$' AND x.v ~ '^[0-9]+$'),
    u(id) AS (SELECT a FROM e WHERE m = ${me} UNION SELECT e.a FROM e JOIN u ON e.m = u.id)
    SELECT id FROM u WHERE id <> ${me})`;
}

/**
 * Puts one person in the tree: his boss (null: none) and, for a chef, the people right under him (null: unchanged).
 * One boss each: a person put under someone leaves his old boss. Never a loop: a boss cannot be under the person.
 */
export function place(teams: readonly Team[], who: number, boss: number | null, people: number[] | null, names: Map<number, string>): Team[] {
  if (boss === who) throw bad('Une personne ne peut pas être son propre chef');
  const out: Team[] = teams.map((t) => ({ ...t, agentIds: t.agentIds.map(Number) }));
  const teamFor = (chef: number): Team => {
    let t = out.find((x) => Number(x.managerId) === chef);
    if (!t) {
      t = { id: `m${chef}`, name: `Équipe ${names.get(chef) ?? chef}`, managerId: chef, agentIds: [] };
      out.push(t);
    }
    return t;
  };
  const putUnder = (chef: number, p: number) => {
    for (const t of out) t.agentIds = t.agentIds.filter((a) => a !== p);
    teamFor(chef).agentIds.push(p);
  };
  if (people !== null) {
    const list = [...new Set(people.map(Number))].filter((p) => p !== who);
    const mine = teamFor(who);
    // the ones taken out of his team have no boss now
    mine.agentIds = mine.agentIds.filter((a) => list.includes(a));
    for (const p of list) if (!mine.agentIds.includes(p)) putUnder(who, p);
  }
  if (boss !== null) {
    if (underOf(out, who).includes(boss)) throw bad(`${names.get(boss) ?? 'Ce chef'} est déjà sous cette personne`);
    putUnder(boss, who);
  } else for (const t of out) t.agentIds = t.agentIds.filter((a) => a !== who);
  return out;
}

