// Meta's answers the server writes in French (packages/core/src/meta.ts, modules/ads.ts, modules/adsmgr.ts), in the
// person's language: the link that expired, Meta that does not answer or limits the requests, an ad account it did not
// give. Anything else is Meta's own words (« Meta : … »): shown as they are.
import type { TFunction } from 'i18next';

const KNOWN: [RegExp, string][] = [
  [/jeton Meta a expiré|compte Meta n’est plus relié/i, 'expired'],
  [/^Meta n’est pas connecté/i, 'notLinked'],
  [/^Meta limite les (demandes|envois)/i, 'limit'],
  [/^Meta (injoignable|indisponible)/i, 'unreachable'],
  [/^Meta n’a pas fini la dernière mise à jour/i, 'audBusy'],
  [/^Meta n’a pas accepté tous les pixels/i, 'audPixels'],
];

export function metaText(t: TFunction, s: string | null | undefined): string {
  if (!s) return '';
  // « Meta n’a pas donné les chiffres de 2 comptes pub cette fois (<pourquoi>) : … »: the reason said in its own words
  const part = /^Meta n’a pas donné les chiffres de (\d+) comptes? pub cette fois(?: \((.+)\))?/.exec(s);
  if (part) return [t('ads.metaErr.partial', { count: Number(part[1]) }), part[2] ? metaText(t, part[2]) : ''].filter(Boolean).join(' ');
  const k = KNOWN.find(([re]) => re.test(s))?.[1];
  return k ? t(`ads.metaErr.${k}`) : s;
}
