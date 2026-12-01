// Confirmation › « Changer le statut » (the owner, 1 Dec 2026: « remove abandoned cart from choice, leave only the one
// in cancel »). « Panier abandonné » is no longer a line of its own in the menu; it stays one of the reasons inside
// « Annulée », so an order is still cancelled as an abandoned cart from there (and still says why).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { CANCEL_REASONS } from '@pilotix/shared';

const WEB = join(__dirname, '..', '..', '..', '..', 'apps/web/src');

test('Confirmation › « Changer le statut »: « Panier abandonné » only inside « Annulée »', () => {
  const src = readFileSync(join(WEB, 'pages/confirmation/Detail.tsx'), 'utf-8');
  const at = src.indexOf('function StatusMenu(');
  assert.notEqual(at, -1, 'StatusMenu not found');
  const from = src.indexOf("step === 'menu' && (", at);
  const to = src.indexOf("step === 'try' &&", from);
  assert.ok(from > at && to > from, 'the menu block not found');
  const menu = src.slice(from, to);
  assert.match(menu, /pickAsk\('cancelled'\)/, '« Annulée » is still in the menu');
  assert.doesNotMatch(menu, /abandoned_cart/, '« Panier abandonné » is back as its own line in the menu');
  assert.ok((CANCEL_REASONS as readonly string[]).includes('abandoned_cart'), '« Panier abandonné » is still a reason inside « Annulée »');
});
