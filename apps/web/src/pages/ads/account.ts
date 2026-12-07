// Publicité's ad account picker (7 Dec 2026): one choice for Simple, Pro and every part of the page (the cards, the
// tree, the ad sets, day by day and month by month). Nothing = the shop's main ad account; 'all' = every ad account.
import { useEffect, useState } from 'react';
import { store } from '../../lib/store';

const KEY = 'ads-account';
const EVENT = 'px-ads-account';

export function useAdsAccount(): [string | null, (v: string) => void] {
  const [v, setV] = useState<string | null>(() => store.get(KEY) || null);
  useEffect(() => {
    const on = () => setV(store.get(KEY) || null);
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, []);
  const set = (x: string) => {
    store.set(KEY, x);
    window.dispatchEvent(new Event(EVENT));
  };
  return [v, set];
}
