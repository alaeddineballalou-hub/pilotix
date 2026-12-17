// The form « Modifier » of a person: his boss and, for a chef, the people right under him (teamtree.ts holds the tree).
import { z } from 'zod';
import { fitsUnder, isShopOwner } from '@pilotix/shared';
import { num } from '../db';
import { bad, Ctx, forbidden, proc } from '../rpc';
import { getSetting, setSetting } from '../settings';
import { bossOf, place, Team, treeOf, underOf } from './teamtree';
import { jobOf, jobSetup } from './agencyjobs';

/** Who may set the tree: the owner / admin, or a chef given « Peut créer des comptes » — only inside his own tree. */
function limitOf(ctx: Ctx, teams: readonly Team[]): Set<number> | null {
  if (isShopOwner(ctx.session)) return null;
  if (!ctx.session.canManageUsers) throw forbidden();
  return new Set(treeOf(teams, Number(ctx.session.profile.id)));
}

/** The roles that sit in a team: a chef d'équipe and the people who work orders. */
const TEAM_ROLES = ['agent_manager', 'confirmation', 'suivi', 'sav', 'cm'];
/** A marketing agency's media buyers sit in its pyramid too (the owner's choice 1, 17 Dec 2026); a store's never do. */
const teamRolesOf = (ctx: Ctx) => (ctx.shop?.kind === 'marketer' ? [...TEAM_ROLES, 'marketer'] : TEAM_ROLES);

export const teamTreeProcs = {
  /** The form « Modifier »: this person's boss, the people right under him, and who can be picked. */
  'teams.of': proc(null, z.object({ id: z.number().int().positive().nullable() }), async (ctx, i) => {
    const teams = await getSetting(ctx.db, 'teams');
    const lim = limitOf(ctx, teams);
    const rows = await ctx.db.query(`SELECT id, name, roles, active FROM profiles WHERE active ORDER BY name`);
    const teamRoles = teamRolesOf(ctx);
    const people = rows
      .map((r: any) => ({ id: num(r.id), name: String(r.name ?? ''), chef: (r.roles as string[]).includes('agent_manager'), admin: (r.roles as string[]).includes('admin') || (r.roles as string[]).includes('vendeur'), roles: r.roles as string[] }))
      // only the people who sit in a team: chefs and those who work orders (never the dépôt, livreurs, a store's marketers)
      .filter((p: { admin: boolean; roles: string[] }) => !p.admin && p.roles.some((r) => teamRoles.includes(r)))
      .map((p: { id: number; name: string; chef: boolean }) => ({ id: p.id, name: p.name, chef: p.chef, boss: bossOf(teams, p.id), under: underOf(teams, p.id).length, mine: !lim || lim.has(p.id) }));
    const id = i.id;
    return {
      boss: id ? bossOf(teams, id) : null,
      people: id ? (teams.find((t) => Number(t.managerId) === id)?.agentIds.map(Number) ?? []) : [],
      under: id ? underOf(teams, id) : [],
      all: people,
      me: Number(ctx.session.profile.id),
      limited: !!lim,
    };
  }),

  /** Saves this person's place: his boss and (a chef) the people right under him. */
  'teams.place': proc(
    null,
    z.object({ id: z.number().int().positive(), boss: z.number().int().positive().nullable(), people: z.array(z.number().int().positive()).max(500).nullable() }),
    async (ctx, i) => {
      const teams = await getSetting(ctx.db, 'teams');
      const lim = limitOf(ctx, teams);
      const rows = await ctx.db.query(`SELECT id, name, roles FROM profiles WHERE active`);
      const P = new Map<number, { name: string; roles: string[] }>(rows.map((r: any) => [num(r.id), { name: String(r.name ?? ''), roles: r.roles as string[] }]));
      const names = new Map([...P].map(([k, v]) => [k, v.name]));
      const known = (x: number) => {
        if (!P.has(x)) throw bad('Personne introuvable');
      };
      known(i.id);
      if (i.boss !== null) {
        known(i.boss);
        if (!P.get(i.boss)!.roles.includes('agent_manager')) throw bad(`${names.get(i.boss)} n’est pas chef d’équipe`);
      }
      if (i.people?.length && !P.get(i.id)!.roles.includes('agent_manager')) throw bad('Seul un chef d’équipe a des personnes sous lui');
      i.people?.forEach(known);
      // a partner's space: the pyramid (shared/agency-jobs.ts › AGENCY_UNDER, a marketing agency's MARKETING_UNDER),
      // each job under the jobs above it
      const kind = ctx.shop?.kind;
      if (kind === 'agency' || kind === 'marketer') {
        const setup = await jobSetup(ctx.db, kind);
        const job = (id: number) => jobOf(setup, id, P.get(id)!.roles, kind);
        const fits = (who: number, boss: number) => {
          const j = job(who);
          const bj = job(boss);
          if (j && bj && !fitsUnder(j, bj, kind)) throw bad(`${names.get(who)} ne peut pas être sous ${names.get(boss)} : un poste se place sous le poste juste au-dessus (Équipe › Personnes)`);
        };
        if (i.boss !== null) fits(i.id, i.boss);
        for (const p of i.people ?? []) fits(p, i.id);
      }
      if (lim) {
        // a chef with « Peut créer des comptes »: only his own people, under himself or one of his people
        const me = Number(ctx.session.profile.id);
        if (!lim.has(i.id) || i.id === me) throw forbidden('Vous ne pouvez placer que les personnes de votre équipe');
        if (i.boss === null || !lim.has(i.boss)) throw forbidden('Le chef doit être vous ou une personne de votre équipe');
        const free = new Set(teams.flatMap((t) => t.agentIds.map(Number)));
        if (i.people?.some((p) => !lim.has(p) && free.has(p))) throw forbidden('Cette personne est déjà dans une autre équipe');
      }
      const next = place(teams, i.id, i.boss, i.people, names);
      await setSetting(ctx.db, 'teams', next, ctx.session.profile.id);
      ctx.emit({ type: 'settings' });
      return { ok: true, boss: bossOf(next, i.id), under: underOf(next, i.id) };
    },
  ),
};
