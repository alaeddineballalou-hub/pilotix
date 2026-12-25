// A landing page's big pictures under the form wait for the main photo (ledger S-02d): the page's small script run in a
// fake browser. On 3G they took the line from the main photo (2.5 s instead of 1.7 s before it showed, docs/cdn.md).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { renderLanding, shieldPage, unshieldPage } from '@pilotix/shared';

const pic = (n: number, over: any = {}) => ({ id: n, src: `/i/${n}/480.webp`, srcset: `/i/${n}/480.webp 480w, /i/${n}/960.webp 960w`, thumb: '', w: 960, h: 2400, ...over });
const VIEW: any = {
  slug: 'p', title: 'مكتب', color: '#0f766e', price: 4950, oldPrice: null, description: 'Avant\n[image:5]\n[image:6]', descImages: { 5: pic(5), 6: pic(6) },
  why: pic(7), variantLabel: '', variants: [], soldOut: false, images: [pic(1)], fees: {}, shopName: 'Baby Joy', pixelId: '', tiktokId: '', whatsapp: null, productId: 26,
};
const R: any = { mode: 'live', post: '/o', geo: '/g/', lead: '/l', imgBase: '/i/', viewId: 'abc123def456gh', challenge: 'k', bits: 1 };
const page = (over: any = {}) => renderLanding({ ...VIEW, ...over }, R);
const holdOf = (html: string) => [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).find((s) => s.includes('MutationObserver'));

/** the page's pictures arriving one after the other, as the browser reads the page */
function open(html: string, o: { photo?: 'loading' | 'done'; lazy?: boolean } = {}) {
  const script = holdOf(html)!;
  const wanted = [...html.slice(html.indexOf(script)).matchAll(/<img class="di"[^>]*>/g)].map((m) => Object.fromEntries([...m[0].matchAll(/([\w-]+)="([^"]*)"/g)].map((a) => [a[1], a[2]])));
  const imgs: any[] = [];
  const on: Record<string, (() => void)[]> = {};
  const listen = (n: string, f: () => void) => (on[n] ??= []).push(f);
  let seen: (() => void) | null = null;
  const timers: { ms: number; fn: () => void }[] = [];
  const mi: any = { complete: o.photo === 'done', addEventListener: listen, ...(o.lazy === false ? {} : { loading: 'eager' }) };
  vm.runInNewContext(script, {
    document: {
      documentElement: {}, addEventListener: listen,
      getElementById: (id: string) => (id === 'mi' ? mi : null),
      querySelectorAll: (sel: string) => { assert.equal(sel, 'img.di[srcset]'); return imgs.filter((x) => 'srcset' in x.at); },
    },
    // like the browser's: told nothing before it watches the whole page
    MutationObserver: class { constructor(private f: () => void) {} observe(_: any, w: any) { if (w?.childList && w?.subtree) seen = this.f; } disconnect() { seen = null; } },
    setTimeout: (fn: () => void, ms: number) => timers.push({ ms, fn }),
  });
  return {
    imgs, wanted, timers,
    /** the browser reads the next picture, and tells the page's script before it draws anything */
    next: () => {
      const at: Record<string, string> = { ...wanted[imgs.length] };
      imgs.push({ at, getAttribute: (k: string) => at[k] ?? null, setAttribute: (k: string, v: string) => { at[k] = v; }, removeAttribute: (k: string) => { delete at[k]; }, set src(v: string) { at.src = v; }, get src() { return at.src; } });
      seen?.();
    },
    fire: (n: string) => (on[n] ?? []).slice().forEach((f) => f()),
  };
}
const held = (x: any) => !('srcset' in x.at) && x.at.src.startsWith('data:image/svg+xml,');

test('the description’s pictures and « Pourquoi nous » wait for the main photo, then come back as they were, still lazy', () => {
  for (const end of ['load', 'error', 'time']) {
    const b = open(page());
    assert.equal(b.wanted.length, 3);
    b.next();
    assert.ok(held(b.imgs[0]), 'put aside as soon as it is read');
    // the same size: nothing moves on the page
    assert.match(b.imgs[0].at.src, /width='960' height='2400'/);
    b.next();
    b.next();
    b.fire('DOMContentLoaded');
    assert.ok(b.imgs.every(held));
    assert.ok(b.imgs.every((x) => x.at.loading === 'lazy'));
    if (end === 'time') {
      assert.deepEqual(b.timers.map((t) => t.ms), [10000], 'a main photo that hangs does not hold them for ever');
      b.timers[0].fn();
    } else b.fire(end);
    assert.deepEqual(b.imgs.map((x) => x.at), b.wanted, end);
    // later events (another photo picked in the gallery) change nothing
    b.fire('load');
    b.fire('error');
    assert.deepEqual(b.imgs.map((x) => x.at), b.wanted);
  }
});

test('the main photo there before the end of the page: the pictures read after it are never put aside', () => {
  const b = open(page());
  b.next();
  b.fire('load');
  b.next();
  b.next();
  b.fire('DOMContentLoaded');
  assert.deepEqual(b.imgs.map((x) => x.at), b.wanted);
});

test('nothing is touched: main photo already there, a browser without lazy loading, a picture inside the page', () => {
  for (const o of [{ photo: 'done' as const }, { lazy: false }]) {
    const b = open(page(), o);
    b.next();
    b.fire('DOMContentLoaded');
    assert.deepEqual(b.imgs[0].at, b.wanted[0]);
  }
  const inside = open(page({ why: null, description: '[image:5]', descImages: { 5: pic(5, { src: 'data:image/webp;base64,AAAA', srcset: '' }) } }));
  inside.next();
  assert.deepEqual(inside.imgs[0].at, inside.wanted[0]);
});

test('a page read without running its scripts (the ads’ checks) has every picture’s real address', () => {
  const html = page();
  for (const n of [5, 6, 7]) assert.match(html, new RegExp(`<img class="di" src="/i/${n}/480\\.webp" srcset="/i/${n}/480\\.webp 480w, /i/${n}/960\\.webp 960w"`));
  // the script stands before the pictures, and a page sent scrambled gives it back the same
  assert.ok(html.indexOf(holdOf(html)!) < html.indexOf('<img class="di"'));
  assert.equal(holdOf(unshieldPage(shieldPage(html))), holdOf(html));
});

test('no script on a page that has no main photo, or no such picture', () => {
  assert.equal(holdOf(page({ images: [] })), undefined);
  assert.equal(holdOf(page({ description: 'Texte', why: null })), undefined);
});
