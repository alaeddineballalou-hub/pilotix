// Named role groups for the actions' role lists (ledger C-04c2, 1 Dec 2026). The `proc([…])` lists written again in
// several modules read one group of @pilotix/shared; a list of one role is written as that role. Who may run each action
// did not change: `docs/access-matrix.md` (written by the code, `accessmatrix.test.ts`) is the same file as before.
// This file pins the groups' values and refuses a new copy of a group, or a new local alias, in a role list.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { test } from 'node:test';
import * as shared from '@pilotix/shared';

const GROUPS: Record<string, readonly string[]> = {
  ORDER_TEAM: ['confirmation', 'suivi', 'depot'],
  CALL_TEAM: ['confirmation', 'suivi'],
  PARCEL_TEAM: ['suivi', 'depot'],
  SHOP_MANAGERS: ['agent_manager', 'vendeur'],
  CONF_MANAGERS: ['confirmation', 'agent_manager', 'vendeur'],
  SUIVI_MANAGERS: ['suivi', 'agent_manager', 'vendeur'],
  DELIVERY_TEAM: ['suivi', 'depot', 'livreur'],
  ORDER_STAFF: ['confirmation', 'suivi', 'depot', 'agent_manager'],
  MARKETING_WATCH: ['marketer', 'confirmation'],
  MARKETING_OWNER: ['marketer', 'vendeur'],
};

/** Role lists of one module only, kept in it on purpose (`docs/duplication.md` §6): not a group of @pilotix/shared. */
const LOCAL_LISTS: Record<string, readonly string[]> = {
  'modules/cm.ts CM_ROLES': ['confirmation', 'marketer', 'cm'],
  'modules/dellal.ts SELLERS': ['confirmation', 'cm'],
  'modules/sav.ts SAV_ROLES': ['confirmation', 'suivi', 'depot', 'sav'],
  'modules/caisses.ts STAFF': shared.PAID_STAFF,
};

const setKey = (roles: readonly string[]) => [...new Set(roles)].sort().join(',');

test('the role groups keep the values of the lists they replaced', () => {
  const s = shared as unknown as Record<string, readonly string[]>;
  for (const [name, roles] of Object.entries(GROUPS)) assert.deepEqual([...s[name]], [...roles], name);
  for (const roles of Object.values(GROUPS)) for (const r of roles) assert.ok((shared.ROLES as readonly string[]).includes(r), r);
  // two groups never hold the same roles (else a list could read either one)
  const keys = Object.values(GROUPS).map(setKey);
  assert.equal(new Set(keys).size, keys.length);
  // isLivreurOnly reads ORDER_TEAM: the same answer as its old inline list, for every set of roles
  for (let mask = 0; mask < 1 << shared.ROLES.length; mask++) {
    const roles = shared.ROLES.filter((_, i) => mask & (1 << i)).filter((r) => r !== 'admin');
    const was = roles.includes('livreur') && !roles.some((r) => ['confirmation', 'suivi', 'depot'].includes(r));
    assert.equal(shared.isLivreurOnly({ isAdmin: false, roles }), was, roles.join(','));
  }
});

test('no action role list copies a group or hides one role behind a local name', () => {
  const root = join(__dirname, '..', '..', '..', '..');
  const base = join(root, 'packages/core/src');
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const p = join(dir, e.name);
      if (e.isDirectory()) return ['node_modules', 'dist', 'migrations', 'test'].includes(e.name) ? [] : walk(p);
      return /\.ts$/.test(e.name) && !/\.test\./.test(e.name) ? [p] : [];
    });
  const byKey = new Map(Object.entries(GROUPS).map(([n, r]) => [setKey(r), n]));
  const found: string[] = [];
  let lists = 0;
  for (const file of walk(base)) {
    const rel = relative(base, file).split(sep).join('/');
    const text = readFileSync(file, 'utf-8');
    for (const m of text.matchAll(/\bproc\(\s*\[([^\]]*)\]/g)) {
      const parts = m[1].split(',').map((x) => x.trim()).filter(Boolean);
      if (!parts.length || parts.some((p) => p === '…')) continue;
      lists++;
      const at = `${rel}:${text.slice(0, m.index).split('\n').length}: [${parts.join(', ')}]`;
      const roles: string[] = [];
      for (const p of parts) {
        const spread = p.match(/^\.\.\.(\w+)$/);
        if (!spread) {
          roles.push(p.replace(/^'|'$/g, ''));
          continue;
        }
        const local = LOCAL_LISTS[`${rel} ${spread[1]}`];
        if (GROUPS[spread[1]]) roles.push(...GROUPS[spread[1]]);
        else if (local) roles.push(...local);
        else found.push(`${at} (…${spread[1]} is neither a group of @pilotix/shared nor a kept local list)`);
      }
      const group = byKey.get(setKey(roles));
      if (group && !(parts.length === 1 && parts[0] === `...${group}`)) found.push(`${at} (write [...${group}])`);
    }
  }
  assert.ok(lists > 500, `only ${lists} role lists read: the search no longer finds them`);
  assert.deepEqual(found, []);
});
