// Suivi › the parcel page: the ZR livreur once (the owner, 2 Dec 2026, « 1 yes »: on the phone he showed in the office
// box under the client and again in the « Chez ZR Express » card). The card leaves him out exactly when the box has him
// (PhoneSuivi.tsx › livreurInBox: ZR, while he has the parcel), and the box keeps his own office when it is not the
// parcel's. The order card (Commandes) has no office box: its « Chez … » card keeps him.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const WEB = join(__dirname, '..', '..', '..', '..', 'apps/web/src');
const read = (f: string) => readFileSync(join(WEB, f), 'utf-8');

test('Suivi › parcel page: the livreur in the office box, and no longer again in « Chez ZR Express »', () => {
  const ph = read('pages/suivi/PhoneSuivi.tsx');
  // one rule for both places
  assert.match(ph, /const livreurInBox = \(o: Order, x\?: PExtra\) => x\?\.companyKind === 'zr' && LIVREUR_WHEN\.includes\(o\.followStatus \?\? ''\);/);
  assert.match(ph, /const lv = info\?\.livreur && livreurInBox\(o, x\) \? info\.livreur : null;/);
  // the page draws the box, and tells the card to leave him out by the same rule
  assert.match(ph, /^\s*<OfficeBox o=\{o\} x=\{x\} \/>$/m, 'drawn on its own line, never inside a condition');
  assert.match(ph, /<CourierPanel o=\{o\} phone noLivreur=\{livreurInBox\(o, x\)\}/);
  // his own office stays (« Chez … » showed it), unless it is the parcel's office already in the box
  assert.match(ph, /const lvHub = lv\?\.hub\?\.trim\(\) && !sameName\(lv\.hub, office\?\.name\) \? lv\.hub\.trim\(\) : null;/);
  // the card hides its livreur row when told (the phone's block and the computer's card)
  const cp = read('pages/suivi/CourierPanel.tsx');
  assert.match(cp, /<CourierBlock [^\n]*noLivreur=\{noLivreur\} \/>/);
  assert.match(cp, /\{info\?\.livreur && !noLivreur && \(\s*<div className="pxz-lv">/);
  assert.match(cp, /\{info\.livreur && !noLivreur && \(\s*<div className="pxz-row">/);
});

test('Commandes › the order card: no office box there, so « Chez … » keeps the livreur', () => {
  const oc = read('pages/orders/OrderCard.tsx');
  assert.match(oc, /<CourierPanel o=\{o\} phone=\{isPhone\} \/>/);
  assert.doesNotMatch(oc, /noLivreur/);
  assert.doesNotMatch(oc, /<OfficeBox/);
});
