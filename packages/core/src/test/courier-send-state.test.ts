// « Où va le colis quand on l’envoie ? » (owner, 3 Dec 2026: « per default in prêt à expédier and we can change it
// whenever we want for each courier individually »): one choice per company, two cards, « Prêt à expédier » by default.
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { KINDS } from '../couriers/kinds';
import { sendState, SEND_STATE } from '../couriers/zr';
import { flag } from '../couriers/util';
import type { CourierCompany } from '../couriers/types';

const real = globalThis.fetch;
afterEach(() => (globalThis.fetch = real));

const zrCompany = (settings: Record<string, unknown>) =>
  ({ id: 1, name: 'ZR', kind: 'zr', secret: { api_key: 'k', tenant: 't' }, settings, statusMap: {}, shop: { name: 'S', fromWilayaId: 16, fromWilaya: 'Alger' }, cacheKey: `send-${Math.random()}` }) as unknown as CourierCompany;
const workflows = (ok = true) => {
  const calls: string[] = [];
  globalThis.fetch = (async (u: string) => {
    calls.push(String(u));
    if (!ok) return new Response('boom', { status: 500 });
    const items = [{ isDefault: true, states: [{ id: 'id-recue', name: 'commande_recue' }, { id: 'id-pret', name: 'pret_a_expedier' }, { id: 'id-livre', name: 'livre' }] }];
    return new Response(JSON.stringify({ items, hasNext: false }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return calls;
};

test('every company with the choice: the same question, « Prêt à expédier » by default, ZR included', () => {
  const withChoice = Object.values(KINDS).filter((k) => k.fields.some((f) => f.look === 'send'));
  assert.deepEqual(withChoice.map((k) => k.kind).sort(), ['ecom', 'ecotrack', 'noest', 'zr', 'zr_legacy']);
  for (const k of withChoice) {
    const f = k.fields.find((x) => x.look === 'send')!;
    assert.equal(f.key, 'validate');
    assert.equal(f.type, 'check');
    assert.equal(f.default, true, k.kind);
    assert.equal(f.label, 'Où va le colis quand on l’envoie ?');
  }
  // a company saved before the choice existed (no setting): « Prêt à expédier »
  assert.equal(flag({ settings: {} }, 'validate', true), true);
});

test('ZR: « Prêt à expédier » by default, « Pas encore expédié » when chosen, its id read once from ZR', async () => {
  const calls = workflows();
  const c = zrCompany({});
  assert.equal(await sendState(c), 'id-pret');
  assert.equal(await sendState(c), 'id-pret');
  assert.equal(calls.length, 1, 'kept, not read again');
  assert.equal(await sendState({ ...c, settings: { validate: false } } as CourierCompany), 'id-recue');
  assert.equal(SEND_STATE.ready, 'pret_a_expedier');
});

test('ZR: its statuses unreadable → no state sent (ZR’s own first state), the parcel is never blocked for it', async () => {
  workflows(false);
  assert.equal(await sendState(zrCompany({})), null);
});
