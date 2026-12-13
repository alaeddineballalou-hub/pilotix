// Trap alarm (ledger P1-01): which requests are someone using a fake key or a fake address of a downloaded copy of
// Pilotix (@pilotix/shared › trapHit), and that a normal request never is. The server's hook, the journal and the
// Doctor's alarm: scripts/trap-test.mjs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TRAP_COPIES, TRAP_KEYS, TRAP_PATHS, trapHit } from '@pilotix/shared';
import { shieldRequestPath } from '../platform/shields';

const hit = (url: string, headers: Record<string, unknown> = {}) => trapHit(url, headers, shieldRequestPath(url));

test('every copy has its own key and address, all different, none a real route', () => {
  assert.deepEqual([...TRAP_COPIES], ['web', 'extension', 'app']);
  const keys = TRAP_COPIES.map((c) => TRAP_KEYS[c]);
  const paths = TRAP_COPIES.map((c) => TRAP_PATHS[c]);
  assert.equal(new Set(keys).size, 3);
  assert.equal(new Set(paths).size, 3);
  for (const k of keys) assert.match(k, /^plx_live_[A-Za-z0-9_-]{24,}$/);
  for (const p of paths) assert.match(p, /^\/api\/internal\/[a-z]+$/);
});

test('a fake key in a header or in the query is caught, with its copy', () => {
  for (const c of TRAP_COPIES) {
    const k = TRAP_KEYS[c];
    assert.deepEqual(hit('/api/rpc/orders.list', { authorization: `Bearer ${k}` }), { copy: c, how: 'key' });
    assert.deepEqual(hit('/api/orders', { 'x-api-key': k }), { copy: c, how: 'key' });
    assert.deepEqual(hit('/api/health', { cookie: `a=1; token=${k}` }), { copy: c, how: 'key' });
    assert.deepEqual(hit(`/api/orders?key=${k}`), { copy: c, how: 'key' });
    assert.deepEqual(hit(`/api/orders?key=${encodeURIComponent(k).replace('p', '%70')}`), { copy: c, how: 'key' }, 'percent-escaped');
    assert.deepEqual(hit('/api/orders', { 'x-api-key': ['other', k] }), { copy: c, how: 'key' }, 'a header given twice');
  }
});

test('a fake address is caught however it is written, with its copy', () => {
  for (const c of TRAP_COPIES) {
    const p = TRAP_PATHS[c];
    assert.deepEqual(hit(p), { copy: c, how: 'address' });
    assert.deepEqual(hit(`${p}/`), { copy: c, how: 'address' });
    assert.deepEqual(hit(`${p}/orders?x=1`), { copy: c, how: 'address' });
    assert.deepEqual(hit(p.toUpperCase()), { copy: c, how: 'address' });
    assert.deepEqual(hit(p.replace('/api/', '/api//')), { copy: c, how: 'address' }, 'double slash');
    assert.deepEqual(hit(p.replace('/api/', '/api/x/../')), { copy: c, how: 'address' }, '« .. »');
    assert.deepEqual(hit(p.replace('/api/', '/api/s/ma-boutique/')), { copy: c, how: 'address' }, 'a shop’s own link');
    assert.deepEqual(hit(p.replace('internal', '%69nternal')), { copy: c, how: 'address' }, 'percent-escaped');
  }
});

test('normal requests are never caught', () => {
  const normal: Array<[string, Record<string, unknown>]> = [
    ['/api/health', {}],
    ['/api/rpc/orders.list', { authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzIjoxfQ.x', cookie: 'lang=fr' }],
    ['/api/internal', {}],
    ['/api/internal/exports', {}],
    ['/api/internal/synced', {}],
    ['/api/lp/ma-page/order?plx_live_=1', {}],
    ['/api/hooks/orders/site-1?key=plx_live_abc', { 'x-api-key': 'plx_live_m4A' }],
    ['/api/rpc/x?q=%E0%A4%A', { authorization: 'Bearer plx_live_' }],
  ];
  for (const [url, h] of normal) assert.equal(hit(url, h), null, url);
  assert.equal(trapHit('', undefined), null);
  assert.equal(trapHit(undefined as unknown as string, undefined), null);
});
