// One place for « the shop's owner » and « a manager » (ledger C-04a, 1 Dec 2026). `isShopOwner` / `isShopManager` live in
// @pilotix/shared; the copies written again in core and web read them. This file pins them against the inline checks they
// replaced, for every set of roles, and refuses a new inline copy (behavior for merchants stays the same).
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { test } from 'node:test';
import { isShopManager, isShopOwner, ROLES, type Role } from '@pilotix/shared';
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
