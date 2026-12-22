// The server's own routes outside the shop actions read one definition (ledger C-04c3, 1 Dec 2026): `ROUTE_ROLES` /
// `mayUseRoute` in @pilotix/shared, used by apps/server (api.ts, mcp.ts) and by the web to show or hide the same thing.
// This file pins `mayUseRoute` against the inline checks it replaced, for every set of roles, and refuses an inline copy
// coming back in those server files (behavior for merchants stays the same).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { ROLES, ROUTE_ROLES, mayUseRoute, type Role, type RouteKey } from '@pilotix/shared';
import { routeMatrix } from '../accessmatrix';
import { hasRole, makeSession } from '../rpc';

type Session = ReturnType<typeof makeSession>;

function everySession(): Session[] {
  const out: Session[] = [];
  for (let mask = 0; mask < 1 << ROLES.length; mask++) {
    const roles = ROLES.filter((_, i) => mask & (1 << i)) as Role[];
    out.push(makeSession({ id: 1, roles } as unknown as Session['profile']));
  }
  return out;
}

// dist/test → repo root
const ROOT = join(__dirname, '..', '..', '..', '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

/** The checks as they were written before C-04c3. */
const BEFORE: Record<RouteKey, (s: Session) => boolean> = {
  'shop.domain.set': (s) => !!s.isAdmin,
  support: (s) => !!s.isAdmin,
  'me.referrals': (s) => !!s.isAdmin,
  'mcp.log.team': (s) => !!s.isAdmin,
  'cm.video.part': (s) => hasRole(s, 'marketer'),
  // new with R-06a: the administrators only
  'auth.twostep.reset': (s) => !!s.isAdmin,
};

test('mayUseRoute gives what each inline check gave, for every set of roles', () => {
  const sessions = everySession();
  assert.equal(sessions.length, 1024);
  assert.deepEqual(Object.keys(BEFORE).sort(), Object.keys(ROUTE_ROLES).sort());
  for (const key of Object.keys(ROUTE_ROLES) as RouteKey[])
    for (const s of sessions) assert.equal(mayUseRoute(s, key), BEFORE[key](s), `${key} × ${s.roles.join(',')}`);
  // a web session whose isAdmin is false and roles are plain strings (the agency « view-as » session)
  assert.equal(mayUseRoute({ isAdmin: false, roles: ['confirmation', 'marketer'] }, 'mcp.log.team'), false);
  assert.equal(mayUseRoute({ isAdmin: false, roles: ['confirmation', 'marketer'] }, 'cm.video.part'), true);
});

test('the matrix rows of the routes give mayUseRoute’s answer for each role alone', () => {
  for (const row of routeMatrix())
    for (const role of ROLES) {
      if (role === 'admin') continue;
      const s = makeSession({ id: 1, roles: [role] } as unknown as Session['profile']);
      assert.equal(row.passes.includes(role), mayUseRoute(s, row.key), `${row.key} × ${role}`);
    }
});

test('each route of the server reads mayUseRoute, and no inline copy comes back', () => {
  const api = read('apps/server/src/api.ts');
  const mcp = read('apps/server/src/mcp.ts');
  const where: Record<RouteKey, string> = { 'shop.domain.set': api, support: api, 'me.referrals': api, 'cm.video.part': api, 'auth.twostep.reset': api, 'mcp.log.team': mcp };
  for (const [key, src] of Object.entries(where)) assert.ok(src.includes(`mayUseRoute(req.session, '${key}')`), key);
  for (const [file, src] of [['api.ts', api], ['mcp.ts', mcp]] as const) {
    assert.doesNotMatch(src, /!\s*req\.session\.isAdmin\b/, `${file}: an inline administrator check — add the route to ROUTE_ROLES`);
    assert.doesNotMatch(src, /core\.hasRole\(\s*req\.session/, `${file}: an inline role check — add the route to ROUTE_ROLES`);
  }
});

test('the web shows or hides these routes with mayUseRoute', () => {
  assert.match(read('apps/web/src/pages/landing/Domain.tsx'), /mayUseRoute\(session, 'shop\.domain\.set'\)/);
  assert.match(read('apps/web/src/pages/profil/Assistants.tsx'), /mayUseRoute\(session, 'mcp\.log\.team'\)/);
  assert.match(read('apps/web/src/main.tsx'), /contact=\{mayUseRoute\(session, 'support'\)/);
  assert.equal(read('apps/web/src/layout/AccountMenu.tsx').match(/mayUseRoute\(session, 'support'\)/g)?.length, 2);
});
