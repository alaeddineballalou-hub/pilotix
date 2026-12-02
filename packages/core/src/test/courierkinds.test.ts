// C-09: one list of the delivery companies and what each can do. The server's table (`KINDS`, core/couriers/kinds.ts)
// and the lists the screens read (`@pilotix/shared`) must say the same thing: a company added or changed in one place
// and not the other fails here.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { API_COURIER_KINDS, COURIER_KINDS, DESK_COURIER_KINDS, LABEL_COURIER_KINDS } from '@pilotix/shared';
import { KINDS } from '../couriers/kinds';

const where = (f: (k: (typeof KINDS)[keyof typeof KINDS]) => boolean) =>
  Object.values(KINDS)
    .filter(f)
    .map((k) => k.kind)
    .sort();
const sorted = (l: readonly string[]) => [...l].sort();

test('every company kind is in both lists', () => {
  assert.deepEqual(sorted(Object.keys(KINDS)), sorted(COURIER_KINDS));
  for (const [key, k] of Object.entries(KINDS)) assert.equal(k.kind, key);
});

test('« has an API » is the same on the server and on the screens', () => {
  assert.deepEqual(where((k) => k.api), sorted(API_COURIER_KINDS));
});

test('« lists its stop desks » is the same on the server and on the screens', () => {
  assert.deepEqual(where((k) => k.desks), sorted(DESK_COURIER_KINDS));
});

test('the company label: the screens print it for every kind the server can fetch it from, plus E-COM and a custom API (a link given when sent)', () => {
  const fetchable: string[] = where((k) => k.label_);
  for (const kind of fetchable) assert.ok(LABEL_COURIER_KINDS.includes(kind), kind);
  assert.deepEqual(sorted(LABEL_COURIER_KINDS.filter((k) => !fetchable.includes(k))), ['custom', 'ecom']);
});
