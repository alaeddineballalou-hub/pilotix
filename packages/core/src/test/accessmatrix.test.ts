// docs/access-matrix.md is written from the code (ledger C-04c1): this test fails when the two differ, so a change of who
// may run an action is always seen in that file's diff. To write it again: UPDATE_ACCESS_MATRIX=1 npm test.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { expandRoles, hasAnyRole, ROLES, type Role } from '@pilotix/shared';
import { accessMatrix, accessMatrixMarkdown, MATRIX_ROLES, rolePasses, staticRights } from '../accessmatrix';
import { rightsNeeded } from '../modules/rights';
import { REGISTRY } from '../registry';
import { makeSession, type Procedure } from '../rpc';

// dist/test → repo root
const FILE = join(__dirname, '..', '..', '..', '..', 'docs', 'access-matrix.md');

test('docs/access-matrix.md is what the code says', () => {
  const now = accessMatrixMarkdown();
  if (process.env.UPDATE_ACCESS_MATRIX) writeFileSync(FILE, now);
  assert.ok(existsSync(FILE), 'docs/access-matrix.md is missing: UPDATE_ACCESS_MATRIX=1 npm test');
  // a Windows checkout may have CRLF line ends
  const saved = readFileSync(FILE, 'utf8').replace(/\r\n/g, '\n');
  assert.ok(saved === now, 'docs/access-matrix.md differs from the code: UPDATE_ACCESS_MATRIX=1 npm test, then check the diff');
});

test('the matrix gives the answer of dispatch’s role check, for every action and every role alone', () => {
  const reg = REGISTRY as unknown as Record<string, Procedure>;
  const rows = accessMatrix();
  assert.equal(rows.length, Object.keys(reg).length);
  for (const row of rows) {
    const p = reg[row.name];
    for (const role of ROLES) {
      const s = makeSession({ id: 1, roles: [role] } as never);
      // what rpc.ts › dispatch checks: `p.roles !== null && !hasRole(session, ...p.roles)` refuses (the admin always passes)
      const dispatchLets = p.roles === null || s.isAdmin || hasAnyRole(s, p.roles);
      if (role === 'admin') {
        assert.equal(dispatchLets, true, row.name);
        continue;
      }
      const shown = row.passes === 'everyone' || row.passes.includes(role);
      assert.equal(shown, dispatchLets, `${row.name} × ${role}`);
    }
  }
});

test('rolePasses counts what a role includes', () => {
  assert.equal(rolePasses(['confirmation'], 'vendeur'), true);
  assert.equal(rolePasses(['confirmation'], 'cm'), true);
  assert.equal(rolePasses(['vendeur'], 'confirmation'), false);
  assert.equal(rolePasses([], 'vendeur'), false);
  assert.equal(rolePasses(null, 'livreur'), true);
  for (const r of MATRIX_ROLES) assert.ok(expandRoles([r]).includes(r));
  assert.ok(!(MATRIX_ROLES as readonly Role[]).includes('admin'));
});

test('staticRights reads the page rights and the action’s own right like rightsNeeded', () => {
  assert.deepEqual(staticRights('orders.create'), [['act:orders.create']]);
  assert.deepEqual(staticRights('orders.setConf'), ['call']);
  assert.deepEqual(staticRights('sav.list').at(0), ['page:sav']);
  // an exception of its page: no page right
  assert.deepEqual(staticRights('campaigns.optin'), []);
  assert.deepEqual(staticRights('me.get'), []);
});

test('staticRights is what rightsGate asks, for every action whose rights do not depend on the call', () => {
  let n = 0;
  for (const row of accessMatrix()) {
    if (row.rights.includes('call')) continue;
    assert.deepEqual(rightsNeeded(row.name, {}, {} as never), row.rights, row.name);
    n++;
  }
  assert.ok(n > 800, String(n));
});
