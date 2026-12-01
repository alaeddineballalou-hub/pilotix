// AI Spy: the competitors' Facebook pages as Pilotix last saw them, their profile photo and likes (the owner, 1 Dec 2026:
// « can I bring the photos of the profile of the competitors », their likes next to the name). The lists of ads carry
// them in `pages` (each page once, by page key): each list on screen remembers them here, and every round mark
// (ShopMark) reads its page's by page key. Competitors and shops carry their own (SpyComp.pic, SpyShop.pic).
import type { SpyPageLook, SpyPageLooks } from '@pilotix/core';
import { useEffect, useSyncExternalStore } from 'react';
import { DEMO_BUILD } from '../../lib/backend';

const looks = new Map<string, SpyPageLook>();
const subs = new Set<() => void>();
let version = 0;
const subscribe = (f: () => void) => {
  subs.add(f);
  return () => {
    subs.delete(f);
  };
};
const current = () => version;

/** Keeps the pages of a list (the newest list wins). */
export function rememberLooks(pages: SpyPageLooks | null | undefined): void {
  if (!pages) return;
  let changed = false;
  for (const [key, look] of Object.entries(pages)) {
    const had = looks.get(key);
    if (had && had.pic === look.pic && had.likes === look.likes) continue;
    looks.set(key, look);
    changed = true;
  }
  if (!changed) return;
  version++;
  for (const f of subs) f();
}

/** Remembers the pages of a list while it is on screen. */
export function useRememberLooks(pages: SpyPageLooks | null | undefined): void {
  useEffect(() => rememberLooks(pages), [pages]);
}

/** What Pilotix knows of a page (its photo, its likes); null: nothing yet. */
export function usePageLook(pageKey: string): SpyPageLook | null {
  useSyncExternalStore(subscribe, current, current);
  return looks.get(pageKey) ?? null;
}

/**
 * Facebook's own public link to a page's profile photo, by its id: shown while Pilotix has no copy of it yet (a page no
 * search has brought since the extension 2.3.0), the initials when it does not load. Never in the demo: its pages are
 * invented.
 */
export const fbPagePhoto = (pageKey: string): string | null =>
  !DEMO_BUILD && /^\d{5,30}$/.test(pageKey) ? `https://graph.facebook.com/${pageKey}/picture?type=normal` : null;

// ---------------------------------------------------------------- « Toutes ses pubs » (1 Dec 2026)
/** The competitor whose ads are read now on Facebook (his profile pressed): one at a time, shown over the page (SpyLive). */
export interface LiveShop {
  pageKey: string;
  pageName: string;
}
let live: LiveShop | null = null;
const liveSubs = new Set<() => void>();
const subscribeLive = (f: () => void) => {
  liveSubs.add(f);
  return () => {
    liveSubs.delete(f);
  };
};
const currentLive = () => live;
const setLive = (s: LiveShop | null) => {
  live = s;
  for (const f of liveSubs) f();
};
/** Opens « Toutes ses pubs » for a Facebook page (its id): its ads are read at once. */
export const openShopLive = (s: LiveShop) => setLive({ ...s });
export const closeShopLive = () => setLive(null);
export function useShopLive(): LiveShop | null {
  return useSyncExternalStore(subscribeLive, currentLive, currentLive);
}
/** Only a Facebook page (its digits) can be read; a page known by its name only cannot. */
export const isFbPage = (pageKey: string) => /^\d{5,30}$/.test(pageKey);
