// Pilotix extension: the Pilotix mark on each line of ZR's « Swaps » list (zrrowsview.js), without Chrome.
// Run: node apps/extension/test/zrrowsview.test.mjs
// The owner's choice (2 Dec 2026): design 2 « Signé Pilotix » — the logo, the answer in a bold word or two, a few words
// after a line; a click opens the whole reason. Every answer of Pilotix (suivi.zrSwapRows) must read right, and never by
// its colour alone: each kind has its own words.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

// zrrowsview.js is a content script (no module): it puts its functions on globalThis
const box = {};
vm.runInNewContext(readFileSync(new URL('../zrrowsview.js', import.meta.url), 'utf8'), { globalThis: box });
const V = box.__pilotixZrRowsView;

test('the tracking number of a line, as ZR writes it', () => {
  assert.equal(V.tracking(' 21-u9mak589vm-zr '), '21-U9MAK589VM-ZR');
  assert.equal(V.tracking('16-S8T8ZV7DVZ-ZR'), '16-S8T8ZV7DVZ-ZR');
  // the cell may hold more than the number (a dot, a copy button's word)
  assert.equal(V.tracking('● 09-S8E59AIRYM-ZR Copier'), '09-S8E59AIRYM-ZR');
  assert.equal(V.tracking(''), '');
  assert.equal(V.tracking('Numéro de suivi'), '');
});

const row = (x) => ({ kind: 'row', row: { t: '21-U9MAK589VM-ZR', found: true, id: 7, ref: 'PX7', why: null, short: null, readAgain: false, waiting: 0, sameWilayaOnly: false, ...x } });

test('swappable: « Swap » and the orders waiting; none waiting: « 0 commande »; ZR’s south: « Même wilaya »', () => {
  const v = V.view(row({ allowed: true, waiting: 3 }));
  assert.deepEqual([v.kind, v.status, v.detail], ['ok', 'Swap', '3 commandes']);
  assert.equal(v.label, 'Pilotix : Swap · 3 commandes', 'what a screen reader says');
  assert.match(v.full, /3 commandes attendent exactement ce colis\. Cliquez « Créer un swap »/);
  const one = V.view(row({ allowed: true, waiting: 1 }));
  assert.deepEqual([one.detail], ['1 commande']);
  assert.match(one.full, /^1 commande attend exactement/);
  const none = V.view(row({ allowed: true, waiting: 0 }));
  assert.deepEqual([none.kind, none.status, none.detail], ['none', 'Swap', '0 commande']);
  assert.match(none.full, /il revient au dépôt/);
  const south = V.view(row({ allowed: true, waiting: 2, sameWilayaOnly: true }));
  assert.deepEqual([south.kind, south.status, south.detail], ['ok', 'Même wilaya', '2 commandes']);
  // the small mark of a narrow screen: the number after its sign
  assert.deepEqual([v.tiny, none.tiny, south.tiny], ['3', '0', '2']);
  // when « 3 commandes » does not fit the mark: Pilotix's short form
  assert.deepEqual([v.brief, none.brief, south.brief], ['3 cmd', '0 cmd', '2 cmd']);
  assert.match(south.full, /ZR ne swappe ce colis que dans sa wilaya/);
});

test('not swappable: « Pas de swap », Pilotix’s few words, its whole sentence on a click', () => {
  const v = V.view(row({ allowed: false, waiting: null, short: '1/3 appels', why: 'Swap seulement si le client a annulé, ou après les 3 appels dans Alertes en cours (1 faits)' }));
  assert.deepEqual([v.kind, v.status, v.detail], ['no', 'Pas de swap', '1/3 appels']);
  assert.match(v.full, /après les 3 appels/);
  // nothing more from Pilotix: still says it plainly
  const bare = V.view(row({ allowed: false, waiting: null }));
  assert.deepEqual([bare.status, bare.detail], ['Pas de swap', '']);
  assert.ok(bare.full.length > 0);
});

test('not one of the person’s parcels, Pilotix closed, Pilotix not answering, still asking', () => {
  assert.deepEqual([V.view({ kind: 'row', row: { t: 'X', found: false } }).kind, V.view({ kind: 'row', row: { t: 'X', found: false } }).status], ['unk', 'Pas dans vos colis']);
  const off = V.view({ kind: 'off', message: 'Ouvrez Pilotix dans ce Chrome (et connectez-vous), puis réessayez.' });
  assert.deepEqual([off.kind, off.status], ['off', 'Ouvrez Pilotix']);
  assert.match(off.full, /connectez-vous/);
  assert.deepEqual([V.view({ kind: 'err', message: 'Pilotix n’a pas répondu' }).status], ['Pilotix ne répond pas']);
  for (const s of [undefined, null, { kind: 'load' }]) assert.equal(V.view(s).kind, 'load');
  assert.deepEqual([V.view({ kind: 'row', row: { t: 'X', found: false } }).tiny, off.tiny], ['?', '!']);
});

test('what an error of the Pilotix tab means: an older Pilotix or no swap rights (no mark), no tab or logged out, anything else', () => {
  assert.equal(V.trouble('Action refusée'), 'old', 'that Pilotix does not know the marks yet: none shown');
  assert.equal(V.trouble('Action refusée.'), 'old');
  // a person who does not swap (her role, or her rights): no mark either, never « Pilotix ne répond pas » on every line
  assert.equal(V.trouble('Accès refusé'), 'old');
  assert.equal(V.trouble('Votre rôle n’a pas ce droit dans cette boutique (Utilisateurs › Rôles)'), 'old');
  assert.equal(V.trouble('Ouvrez Pilotix dans ce Chrome (et connectez-vous), puis réessayez.'), 'off');
  assert.equal(V.trouble('Pilotix n’a pas répondu : rechargez l’onglet Pilotix, puis réessayez.'), 'err');
  assert.equal(V.trouble(undefined), 'err');
});

test('every kind has its own words: never told by its colour alone', () => {
  const kinds = [row({ allowed: true, waiting: 2 }), row({ allowed: true, waiting: 0 }), row({ allowed: false, short: 'Relivré' }), { kind: 'row', row: { t: 'X', found: false } }, { kind: 'off' }, { kind: 'err' }].map((s) => V.view(s));
  const words = kinds.map((v) => `${v.status}|${v.detail}`);
  assert.equal(new Set(words).size, words.length);
  for (const v of kinds) assert.ok(v.status, `${v.kind}: a word`);
});
