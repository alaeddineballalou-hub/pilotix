// One place for « the shop's owner » and « a manager » (ledger C-04a, 1 Dec 2026). `isShopOwner` / `isShopManager` live in
// @pilotix/shared; the copies written again in core and web read them. This file pins them against the inline checks they
// replaced, for every set of roles, and refuses a new inline copy (behavior for merchants stays the same).
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { test } from 'node:test';
import { hasAnyRole, isLivreurOnly, isShopManager, isShopOwner, PAID_STAFF, ROLES, type Role } from '@pilotix/shared';
import { hasRole, makeSession } from '../rpc';

type Session = ReturnType<typeof makeSession>;

/** Every subset of the roles, as a session would be made at login (roles expanded, `isAdmin` from them). */
function everySession(): Session[] {
  const out: Session[] = [];
  for (let mask = 0; mask < 1 << ROLES.length; mask++) {
    const roles = ROLES.filter((_, i) => mask & (1 << i)) as Role[];
    out.push(makeSession({ id: 1, roles } as unknown as Session['profile']));
  }
  return out;
}

test('isShopOwner gives what the inline « isAdmin || vendeur » gave, for every set of roles', () => {
  const sessions = everySession();
  assert.equal(sessions.length, 1024);
  for (const s of sessions) {
    assert.equal(isShopOwner(s), s.isAdmin || s.roles.includes('vendeur'), s.roles.join(','));
    assert.equal(!isShopOwner(s), !s.isAdmin && !s.roles.includes('vendeur'), s.roles.join(','));
  }
  // a session whose isAdmin was set apart from its roles (as tests and system sessions do) still counts as the owner
  assert.equal(isShopOwner({ isAdmin: true, roles: [] }), true);
  assert.equal(isShopOwner({ isAdmin: false, roles: ['confirmation', 'agent_manager'] }), false);
});

test('isShopManager gives what the inline manager checks gave, for every set of roles', () => {
  for (const s of everySession()) {
    const was = s.isAdmin || hasRole(s, 'agent_manager', 'vendeur');
    assert.equal(isShopManager(s), was, s.roles.join(','));
    assert.equal(isShopManager(s), s.isAdmin || s.roles.some((r: string) => r === 'agent_manager' || r === 'vendeur'), s.roles.join(','));
    assert.equal(isShopManager(s), s.isAdmin || s.roles.includes('vendeur') || s.roles.includes('agent_manager'), s.roles.join(','));
  }
  assert.equal(isShopManager({ isAdmin: true, roles: [] }), true);
  assert.equal(isShopManager({ isAdmin: false, roles: ['agent_manager'] }), true);
  assert.equal(isShopManager({ isAdmin: false, roles: ['confirmation', 'suivi', 'depot', 'livreur', 'marketer', 'sav', 'cm'] }), false);
});

test('no new inline copy of the owner / manager check in core, server or web', () => {
  const root = join(__dirname, '..', '..', '..', '..');
  const copies = [
    // isAdmin || …roles.includes('vendeur')   and   !…isAdmin && !…roles.includes('vendeur')
    /isAdmin\s*\|\|\s*[\w.?!]*roles\??\.includes\('vendeur'\)/,
    /!\s*[\w.?]*isAdmin\s*&&\s*![\w.?]*roles\??\.includes\('vendeur'\)/,
    // hasRole(s, 'agent_manager', 'vendeur') (hasRole lets the admin in), isAdmin || roles.some(agent_manager | vendeur)
    // and its negation. rights.ts `suivi.assign` / `suivi.giveTo` read roles.some(…) without the admin: they Differ, kept.
    /hasRole\(\s*[\w.]+\s*,\s*'agent_manager',\s*'vendeur'\s*\)/,
    /isAdmin\s*\|\|\s*[\w.?]*roles\??\.some\(\(?r\)?\s*=>\s*r\s*===\s*'agent_manager'\s*\|\|\s*r\s*===\s*'vendeur'\)/,
    /!\s*isAdmin\s*&&.*!\s*[\w.?]*roles\??\.some\(\(?r\)?\s*=>\s*r\s*===\s*'agent_manager'\s*\|\|\s*r\s*===\s*'vendeur'\)/,
  ];
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const p = join(dir, e.name);
      if (e.isDirectory()) return ['node_modules', 'dist', 'migrations', 'test'].includes(e.name) ? [] : walk(p);
      return /\.tsx?$/.test(e.name) && !/\.test\./.test(e.name) ? [p] : [];
    });
  const found: string[] = [];
  for (const base of ['packages/core/src', 'packages/shared/src', 'apps/server/src', 'apps/web/src'])
    for (const file of walk(join(root, base))) {
      const rel = relative(root, file).split(sep).join('/');
      if (rel === 'packages/shared/src/index.ts') continue;
      readFileSync(file, 'utf-8').split(/\r?\n/).forEach((line, i) => {
        if (copies.some((re) => re.test(line))) found.push(`${rel}:${i + 1}: ${line.trim()}`);
      });
    }
  assert.deepEqual(found, []);
});

// ---- C-04b (1 Dec 2026): the other role copies of docs/duplication.md §6

test('hasRole / hasAnyRole give what the inline « isAdmin || roles.some(…) » gave (core hasRole, MCP tools)', () => {
  for (const s of everySession())
    for (let mask = 0; mask < 1 << ROLES.length; mask++) {
      const want = ROLES.filter((_, i) => mask & (1 << i)) as Role[];
      const was = s.isAdmin || want.some((r) => s.roles.includes(r));
      if (hasRole(s, ...want) !== was || hasAnyRole(s, want) !== was) assert.fail(`${s.roles.join(',')} / ${want.join(',')}: expected ${was}`);
    }
  // the MCP link's person: roles as plain strings, isAdmin given apart
  assert.equal(hasAnyRole({ isAdmin: true, roles: [] }, ['livreur']), true);
  assert.equal(hasAnyRole({ isAdmin: false, roles: ['suivi'] }, []), false);
  assert.equal(hasAnyRole({ isAdmin: false, roles: ['suivi'] }, ['confirmation', 'suivi']), true);
});

test('isLivreurOnly gives what delivery.ts isLivreurOnly and orders.ts onlyOwnDeliveries gave, for every set of roles', () => {
  const was = (s: { isAdmin: boolean; roles: readonly string[] }) =>
    !s.isAdmin && s.roles.includes('livreur') && !s.roles.some((r) => ['confirmation', 'suivi', 'depot'].includes(r));
  for (const s of everySession())
    for (const isAdmin of [false, true]) {
      // isAdmin also set apart from the roles (tests, system sessions, the web's homeFor)
      const t = { isAdmin, roles: s.roles };
      assert.equal(isLivreurOnly(t), was(t), `${isAdmin} ${s.roles.join(',')}`);
      assert.equal(hasAnyRole(t, ['livreur', 'sav']), isAdmin || s.roles.includes('livreur') || s.roles.includes('sav'));
    }
  assert.equal(isLivreurOnly({ isAdmin: false, roles: ['livreur'] }), true);
  assert.equal(isLivreurOnly({ isAdmin: false, roles: ['livreur', 'marketer', 'sav'] }), true);
  assert.equal(isLivreurOnly({ isAdmin: true, roles: ['livreur'] }), false);
  assert.equal(isLivreurOnly({ isAdmin: false, roles: ['livreur', 'depot'] }), false);
});

test('PAID_STAFF is the list caisses.ts and pay.ts each wrote', () => {
  assert.deepEqual([...PAID_STAFF], ['confirmation', 'suivi', 'depot', 'agent_manager']);
});

test('web managesAgents (isShopManager) gives what has("agent_manager", "vendeur") gave, also in an agency view-as', () => {
  // lib/session.tsx: has = isAdmin || roles.some(want), and AgentView replaces it by roles.some(want) with isAdmin false
  for (const s of everySession()) {
    assert.equal(isShopManager(s), s.isAdmin || ['agent_manager', 'vendeur'].some((r) => s.roles.includes(r as Role)), s.roles.join(','));
    for (const tasks of [undefined, ['confirmation'], ['suivi'], ['marketer']])
      for (const kind of ['agency', 'marketer']) {
        // the roles AgentView gives (lib/session.tsx)
        const lead = s.isAdmin || s.roles.includes('agent_manager');
        const roles = (kind === 'marketer' ? (lead || s.roles.includes('marketer') ? ['marketer'] : []) : lead ? ['confirmation', 'suivi', 'sav'] : s.roles.filter((r) => r === 'confirmation' || r === 'suivi' || r === 'sav')).filter(
          (r) => !tasks || tasks.includes(r),
        );
        const view = { isAdmin: false, roles };
        assert.equal(isShopManager(view), ['agent_manager', 'vendeur'].some((r) => roles.includes(r)), s.roles.join(','));
      }
  }
});

test('no new inline copy of the C-04b role checks in core, server or web', () => {
  const root = join(__dirname, '..', '..', '..', '..');
  const copies = [
    // web manager checks: has('agent_manager', 'vendeur') in either order (read managesAgents)
    /\bhas\(\s*'(agent_manager',\s*'vendeur|vendeur',\s*'agent_manager)'\s*\)/,
    // « livreur only » written again (read isLivreurOnly)
    /roles\??\.includes\('livreur'\)\s*&&\s*!\s*[\w.?]*roles\??\.some\(/,
    // the caisse / pay staff list written again as a constant (read PAID_STAFF); the same roles as a `proc([…])` gate
    // (faults.ts) or a menu / rights line (shared menu.ts, rights.ts: they cannot import index.ts) are other rules, kept
    /=\s*\['confirmation',\s*'suivi',\s*'depot',\s*'agent_manager'\]/,
  ];
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const p = join(dir, e.name);
      if (e.isDirectory()) return ['node_modules', 'dist', 'migrations', 'test'].includes(e.name) ? [] : walk(p);
      return /\.tsx?$/.test(e.name) && !/\.test\./.test(e.name) ? [p] : [];
    });
  const found: string[] = [];
  for (const base of ['packages/core/src', 'packages/shared/src', 'apps/server/src', 'apps/web/src'])
    for (const file of walk(join(root, base))) {
      const rel = relative(root, file).split(sep).join('/');
      if (rel === 'packages/shared/src/index.ts') continue;
      readFileSync(file, 'utf-8').split(/\r?\n/).forEach((line, i) => {
        if (copies.some((re) => re.test(line))) found.push(`${rel}:${i + 1}: ${line.trim()}`);
      });
    }
  assert.deepEqual(found, []);
});
