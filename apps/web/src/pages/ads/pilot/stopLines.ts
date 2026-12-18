// « Mettre en pause » on a product's card (Mes pubs, Simple): what it stops, ad set by ad set. Kept apart from the page
// so it can be tested alone (apps/web/test/ads-stop-lines.test.mjs).
import type { Out } from '../../../lib/backend';

type Adset = Out<'ads.overview'>['adsets'][number];

/** What « Mettre en pause » stops in one ad set: all of it, this product's ads only, or nothing (`ids` empty). */
export interface StopLine<S = Adset> {
  set: S;
  ids: string[];
  whole: boolean;
  /** the other products it sells */
  others: string;
}

/**
 * An ad set that sells only this product stops whole. One that sells others too: this product's ads alone (core says
 * which page each ad sends people to), the other products keep selling (18 Dec 2026: the whole ad set was paused,
 * without a question). Its ads not known: left on, and the window says so. Only the others' ads still run in it (this
 * product's were stopped before): no line, nothing is left to stop there. `productId` null: a group's, always whole.
 */
export function stopLines<S extends Pick<Adset, 'id' | 'productIds' | 'adsOn'>>(live: S[], productId: number | null, names: Map<number, string>): StopLine<S>[] {
  return live.flatMap((set): StopLine<S>[] => {
    const rest = productId === null ? [] : set.productIds.filter((p) => p !== productId);
    const others = rest.map((p) => names.get(p) ?? `#${p}`).join(', ');
    const on = set.adsOn ?? [];
    const mine = on.filter((x) => x.productId === productId);
    if (!rest.length || (mine.length > 0 && mine.length === on.length)) return [{ set, ids: [set.id], whole: true, others }];
    if (!mine.length && on.length > 0 && on.every((x) => x.productId !== null)) return [];
    return [{ set, ids: mine.map((x) => x.id), whole: false, others }];
  });
}
