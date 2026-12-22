import { useState } from 'react';
import { store } from '../../lib/store';

/** « Comparer » with the days before: on unless this person turned it off (kept on this device, computer and phone page). */
export function useCompare(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(() => store.get('ads-compare') !== '0');
  return [on, (v) => (setOn(v), store.set('ads-compare', v ? '1' : '0'))];
}
