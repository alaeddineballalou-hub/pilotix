// R-03: while Accueil, Commandes, Confirmation, Suivi and Dépôt load, grey boxes in the shape of their rows or cards.
// The shape each page opens with, and that none of their lists goes back to « Chargement… » alone.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { SKELETON_COUNT, SKELETON_LINES, skeletonOf } from '../src/ui/skeletonOf.ts';

const src = (f) => readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

test('each page opens with its own shape: a table on a computer, cards on a phone, boxes on Accueil', () => {
  for (const phone of [true, false]) assert.equal(skeletonOf('accueil', undefined, phone), 'kpis');
  for (const page of ['commandes', 'confirmation', 'livrees', 'retournees']) {
    assert.equal(skeletonOf(page, undefined, false), 'table', page);
    assert.equal(skeletonOf(page, undefined, true), 'cards', page);
  }
  // Dépôt › À préparer is cards everywhere; its other stages are tables on a computer once « Tableau » is chosen
  assert.equal(skeletonOf('depot', undefined, false), 'cards');
  assert.equal(skeletonOf('depot', 'preparer', false), 'cards');
  assert.equal(skeletonOf('depot', 'retours', false, 'table'), 'table');
  // « Cartes » (the first choice) or « Tableau », as the person left it: Dépôt's stages and Suivi › En livraison
  assert.equal(skeletonOf('depot', 'retours', false), 'cards');
  // (Suivi without a tab name opens En livraison)
  for (const sub of [undefined, 'enlivraison']) assert.equal(skeletonOf('suivi', sub, false), 'cards');
  assert.equal(skeletonOf('suivi', 'alertes_new', false), 'table');
  assert.equal(skeletonOf('suivi', undefined, true), 'cards');
  assert.equal(skeletonOf('suivi', 'enlivraison', false, 'table'), 'table');
});

test('a page or a tab that is not a list keeps « Chargement… »', () => {
  assert.equal(skeletonOf('caisse', undefined, false), null);
  assert.equal(skeletonOf('confirmation', 'reglages', false), null);
  assert.equal(skeletonOf('depot', 'stats', true), null);
  assert.equal(skeletonOf('suivi', 'messages', true), null);
});

test('every shape has rows and bars to draw', () => {
  for (const k of ['table', 'cards', 'kpis', 'panel']) assert.ok(SKELETON_COUNT[k] > 0 && SKELETON_LINES[k] > 0, k);
});

test('the five pages draw the grey boxes while their data loads, never « Chargement… » alone', () => {
  // these files hold only lists or boxes: no « Loading » left at all
  for (const f of ['pages/orders/OrderTable.tsx', 'pages/confirmation/index.tsx', 'pages/confirmation/EnCoursOrders.tsx', 'pages/suivi/Reclamation.tsx', 'pages/suivi/index.tsx', 'pages/depot/OrderList.tsx', 'pages/depot/PhonePrep.tsx', 'pages/depot/PhoneStages.tsx', 'pages/home/cards.tsx', 'pages/dashboard/Doctor.tsx', 'pages/dashboard/board/Board.tsx']) {
    const s = src(f);
    assert.match(s, /<Skeleton kind=/, f);
    assert.doesNotMatch(s, /<Loading\b/, f);
  }
  // these also load small windows and figures: the list or the boxes of each, one by one
  const lists = { 'pages/boutiques/all.tsx': 5, 'pages/suivi/Claims.tsx': 1, 'pages/suivi/PhoneClaims.tsx': 1, 'pages/orders/PhoneDone.tsx': 1, 'pages/dashboard/Mine.tsx': 1 };
  for (const [f, n] of Object.entries(lists)) assert.ok(src(f).split('<Skeleton kind=').length - 1 >= n, f);
  for (const f of ['pages/orders/index.tsx', 'pages/confirmation/index.tsx', 'pages/suivi/index.tsx', 'pages/depot/Depot.tsx', 'pages/home/index.tsx', 'pages/agency/work.tsx']) assert.match(src(f), /<PageSkeleton page=/, f);
  assert.match(src('pages/home/index.tsx'), /!d \? \(\n\s*<Skeleton kind="kpis"/);
  // the page's own code still on its way
  assert.match(src('main.tsx'), /<Suspense fallback=\{<PageSkeleton page=\{page!\} sub=\{sub\} \/>\}>\n\s*<Page key/);
});

test('a screen reader hears « Chargement… », not the boxes; the entrances still know the data has landed', () => {
  const s = src('ui/Skeleton.tsx');
  assert.match(s, /role="status"/);
  assert.match(s, /className="sr-only">\{t\('common\.loading'\)\}/);
  assert.match(s, /'sk-b kpis' : 'sk-b'\} aria-hidden="true"/);
  assert.match(s, /`loading sk /);
  assert.match(src('ui/skeleton.css'), /prefers-reduced-motion: reduce/);
});
