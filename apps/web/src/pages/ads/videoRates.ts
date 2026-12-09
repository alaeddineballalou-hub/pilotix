// A product's videos (the owner, 9 Dec 2026): the colour of each rate — 'ok' good, 'mid' medium, 'neg' weak, '' none.
// Hook above 30 %, Hold above 40 % (his words); orange two thirds of the way. Frequency: lower is better (the ad rules'
// fatigue line, 2.2). Qualité: Confirmation › Statistiques' leads qualifiés ÷ leads, red under 90 %.
export const RATE_LIMITS = { hook: [0.3, 0.2], hold: [0.4, 0.27], lpvRate: [0.65, 0.5], conv: [0.08, 0.04], quality: [0.9, 0.9] } as const;
export type RateTone = 'ok' | 'mid' | 'neg' | '';
export const rateTone = (k: keyof typeof RATE_LIMITS, v: number | null): RateTone =>
  v === null ? '' : v >= RATE_LIMITS[k][0] ? 'ok' : v >= RATE_LIMITS[k][1] ? 'mid' : 'neg';
export const freqTone = (v: number | null): RateTone => (v === null ? '' : v < 2.2 ? 'ok' : v < 2.5 ? 'mid' : 'neg');
export const freqText = (v: number | null) => (v === null ? '—' : v.toLocaleString(undefined, { maximumFractionDigits: 2 }));
