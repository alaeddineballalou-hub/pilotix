// Who may run each action of a shop, read from the code itself (ledger C-04c1, 1 Dec 2026): the roles of every
// `proc([…])` in REGISTRY (checked by `rpc.ts › dispatch`) and the rights `modules/rights.ts › rightsGate` asks
// (Utilisateurs › Rôles), with the roles that have each right by default (`@pilotix/shared › RIGHTS`).
// `docs/access-matrix.md` is written from here; `test/accessmatrix.test.ts` fails when the two differ, so any change of
// who may run an action shows in that file's diff. Nothing here decides anything: it only reads.
import { expandRoles, RIGHTS, ROLES, ROUTE_ROLES, type Role, type RouteKey } from '@pilotix/shared';
import { PAGE_PROCS, PROC_RIGHTS } from './modules/rights';
import { REGISTRY } from './registry';
import type { Procedure } from './rpc';

/** The roles a person can be given, the administrator apart (who passes every role check). */
export const MATRIX_ROLES = ROLES.filter((r) => r !== 'admin') as Exclude<Role, 'admin'>[];

export interface AccessRow {
  name: string;
  /** the roles written on the action: null = every logged-in person, [] = the administrator only */
  roles: readonly Role[] | null;
  /** the roles that pass alone (a person with only that role; what a role includes counts: a vendeur is a confirmation…) */
  passes: 'everyone' | readonly Role[];
  /** the rights Utilisateurs › Rôles asks (each group: any one of it), or 'call' when it depends on the call */
  rights: readonly (readonly string[] | 'call')[];
}

/** Does a person with only `role` pass `dispatch`'s role check of an action written with `roles`? */
export const rolePasses = (roles: readonly Role[] | null, role: Role) => roles === null || expandRoles([role]).some((r) => roles.includes(r));

/** The rights of an action as `rightsNeeded` reads them, without a call: a right that depends on the call is 'call'. */
export function staticRights(name: string): AccessRow['rights'] {
  const out: (readonly string[] | 'call')[] = [];
  const page = PAGE_PROCS.find(([p, , except]) => name.startsWith(p) && !except?.includes(name));
  if (page) out.push(typeof page[1] === 'string' ? [page[1]] : page[1]);
  const n = PROC_RIGHTS[name];
  if (typeof n === 'function') out.push('call');
  else if (n) out.push(typeof n === 'string' ? [n] : n);
  return out;
}

export function accessMatrix(registry: Record<string, Pick<Procedure, 'roles'>> = REGISTRY as unknown as Record<string, Procedure>): AccessRow[] {
  return Object.keys(registry)
    .sort()
    .map((name) => {
      const roles = registry[name].roles;
      return { name, roles, passes: roles === null ? 'everyone' : MATRIX_ROLES.filter((r) => rolePasses(roles, r)), rights: staticRights(name) };
    });
}

/** The server's own routes outside the actions (`ROUTE_ROLES`, ledger C-04c3): the roles that pass alone. */
export function routeMatrix(): { key: RouteKey; roles: readonly Role[]; passes: readonly Role[] }[] {
  return (Object.keys(ROUTE_ROLES) as RouteKey[]).sort().map((key) => {
    const roles: readonly Role[] = ROUTE_ROLES[key];
    return { key, roles, passes: MATRIX_ROLES.filter((r) => rolePasses(roles, r)) };
  });
}

const ROLE_SHORT: Record<Exclude<Role, 'admin'>, string> = {
  vendeur: 'V',
  agent_manager: 'AM',
  confirmation: 'C',
  suivi: 'S',
  depot: 'D',
  livreur: 'L',
  marketer: 'M',
  sav: 'SAV',
  cm: 'CM',
};

const rightsText = (r: AccessRow['rights']) => (r.length ? r.map((g) => (g === 'call' ? 'depends on the call' : g.map((x) => `\`${x}\``).join(' or '))).join(' and ') : '—');

/** `docs/access-matrix.md`, as the code says today. */
export function accessMatrixMarkdown(): string {
  const rows = accessMatrix();
  const head = `| Action | ${MATRIX_ROLES.map((r) => ROLE_SHORT[r]).join(' | ')} | Rights asked (Utilisateurs › Rôles) |`;
  const sep = `|---|${MATRIX_ROLES.map(() => ':-:').join('|')}|---|`;
  const lines = rows.map((row) => {
    const cells = MATRIX_ROLES.map((r) => (row.passes === 'everyone' || row.passes.includes(r) ? '✓' : ''));
    return `| \`${row.name}\` | ${cells.join(' | ')} | ${rightsText(row.rights)} |`;
  });
  const count = (f: (r: AccessRow) => boolean) => rows.filter(f).length;
  // `proc(['admin'], …)` is the administrator only too
  const adminOnly = (r: AccessRow) => !!r.roles && r.roles.every((x) => x === 'admin');
  const rights = RIGHTS.map(
    (d) =>
      `| \`${d.id}\` | ${d.roles === null ? 'everyone' : d.roles.length ? d.roles.join(', ') : '— (administrator only)'} | ${d.noAgence ? 'no' : ''} | ${d.extraFor?.join(', ') ?? ''}${d.person ? (d.extraFor ? ' · one person' : 'one person') : ''} | ${d.locked ? 'locked' : d.hideOnly ? 'hidden only' : ''} |`,
  );
  return [
    '# Access matrix — who may run each action',
    '',
    '_Written by the code (`packages/core/src/accessmatrix.ts`, ledger C-04c1). Do not edit by hand: change the code, then',
    'run `npm test` with `UPDATE_ACCESS_MATRIX=1` set and commit this file. `core/src/test/accessmatrix.test.ts` fails when',
    'it differs from the code._',
    '',
    '## How a call is let in',
    '',
    '1. **Role check** (`rpc.ts › dispatch`): the roles written on the action (`proc([…])`). The administrator passes every',
    '   one. A role counts with what it includes (`ROLE_INCLUDES`: a vendeur is also confirmation, suivi, depot and marketer;',
    '   an agent manager is also confirmation and suivi; a community manager is also confirmation).',
    '2. **Rights** (`modules/rights.ts › rightsGate`, in a store only): the page, tab or button rights the action asks, as',
    '   the shop\'s Utilisateurs › Rôles left them. By default each role has the rights listed at the end; the administrator',
    '   and a partner\'s agents (agency, not marketer) are not asked.',
    '3. **The action itself** may refuse more (whose order, an agency\'s own people, a manager only…) — not in this table.',
    '   Also not here: the plan\'s features and a locked shop (`rpc.ts › shopAllows`), and an agency\'s limits',
    '   (`agencyscope.ts › agencyGate`).',
    '',
    `Columns: ${MATRIX_ROLES.map((r) => `${ROLE_SHORT[r]} = ${r}`).join(', ')}. ✓ = a person with only that role passes the role check.`,
    '',
    `${rows.length} actions: ${count((r) => r.roles === null)} for every logged-in person, ${count(adminOnly)} for the administrator only, ${count((r) => !!r.roles && !adminOnly(r))} for some roles; ${count((r) => r.rights.length > 0)} ask a right.`,
    '',
    '## Actions',
    '',
    head,
    sep,
    ...lines,
    '',
    '## Server routes outside the actions',
    '',
    '`@pilotix/shared › ROUTE_ROLES`, checked with `mayUseRoute` by `apps/server` (`api.ts`, `mcp.ts`) and read by the web',
    'to show or hide the same thing. The administrator passes every one; no right is asked. Same columns as above.',
    '',
    `| Route | ${MATRIX_ROLES.map((r) => ROLE_SHORT[r]).join(' | ')} | Written roles |`,
    `|---|${MATRIX_ROLES.map(() => ':-:').join('|')}|---|`,
    ...routeMatrix().map((r) => `| \`${r.key}\` | ${MATRIX_ROLES.map((x) => (r.passes.includes(x) ? '✓' : '')).join(' | ')} | ${r.roles.length ? r.roles.join(', ') : '— (administrator only)'} |`),
    '',
    '## Rights and who has them by default',
    '',
    '`@pilotix/shared › RIGHTS`. A role also has the rights of the roles it includes. « Agence » = agents of a confirmation',
    'agency working in the store: like Confirmation, unless « no ».',
    '',
    '| Right | Default roles | Agence | May be given « en plus » to | Note |',
    '|---|---|:-:|---|---|',
    ...rights,
    '',
  ].join('\n');
}
