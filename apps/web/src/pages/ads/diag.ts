// The advice of an ad set (core: ads.ts › adsetDiagnostic, or Pilote auto's open suggestion), in the same words on every
// screen: « Que faire ? », the Diagnosis column, the cards of « Mes pubs », the phone and the marketer's page.
import type { TFunction } from 'i18next';

type Diag = { k: string; tone: string; names?: string[] };
/** What to do, in one sentence (« part »: it names the products that lose). */
export const diagDo = (t: TFunction, d: Diag): string => t(`ads.diagDo.${d.k}`, { names: (d.names ?? []).join(', ') });
/** An advice that asks for a move (not « stable », « too early » or « stopped »). */
export const asksMove = (d: Diag) => !['ok', 'wait', 'off'].includes(d.k);
export const DIAG_ICON: Record<string, string> = { scale: 'trend', cut: 'cut', part: 'cut', trim: 'trenddown', deliver: 'truck', confirm: 'phone', hook: 'film', fatigue: 'film', audience: 'users', page: 'globe' };
/** The most urgent first. */
export const DIAG_ORDER: Record<string, number> = { cut: 0, part: 1, deliver: 2, confirm: 3, trim: 4, scale: 5, fatigue: 6, audience: 7, hook: 8, page: 9 };
