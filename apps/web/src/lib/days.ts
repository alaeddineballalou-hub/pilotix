// Days as YYYY-MM-DD (Algiers) and the shortcuts of the app's one date button (ui/DateRange.tsx).

/** Two days, both counted, as YYYY-MM-DD. */
export type Days = { from: string; to: string };

export const DAY = 86_400_000;
export const ms = (d: string) => Date.parse(`${d}T00:00:00Z`);
export const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
export const loc = (lang: string) => (lang.startsWith('ar') ? 'ar-DZ' : lang.startsWith('en') ? 'en-GB' : 'fr-FR');

/** Today in Algiers. */
export const dayNow = () => iso(Date.now() + 3_600_000);

/** The shortcuts, the same ones on every page (the owner, 22 Dec 2026: « every date filter […] should look like this »). */
export type Shortcut = 'today' | 'yesterday' | 'thisweek' | 'lastweek' | '7d' | '30d' | 'month' | 'lastmonth';
export const SHORTCUTS: Shortcut[] = ['today', 'yesterday', 'thisweek', 'lastweek', 'month', 'lastmonth'];
/** … with the last 7 and 30 days, where the statistics had them */
export const SHORTCUTS_ROLLING: Shortcut[] = ['today', 'yesterday', 'thisweek', 'lastweek', '7d', '30d', 'month', 'lastmonth'];

/** The days of a shortcut. Weeks start on Saturday in Algeria: the one rule for every page. */
export function shortcutDays(k: Shortcut, today = dayNow()): Days {
  const back = (n: number) => iso(ms(today) - n * DAY);
  const sinceSat = (new Date(ms(today)).getUTCDay() + 1) % 7;
  const first = `${today.slice(0, 8)}01`;
  switch (k) {
    case 'today':
      return { from: today, to: today };
    case 'yesterday':
      return { from: back(1), to: back(1) };
    case 'thisweek':
      return { from: back(sinceSat), to: today };
    case 'lastweek':
      return { from: back(sinceSat + 7), to: back(sinceSat + 1) };
    case '7d':
      return { from: back(6), to: today };
    case '30d':
      return { from: back(29), to: today };
    case 'month':
      return { from: first, to: today };
    case 'lastmonth': {
      const end = iso(ms(first) - DAY);
      return { from: `${end.slice(0, 8)}01`, to: end };
    }
  }
}

/** The shortcut these days are, today; else « custom ». */
export const shortcutOf = (d: Days, keys = SHORTCUTS): Shortcut | 'custom' =>
  keys.find((k) => {
    const r = shortcutDays(k);
    return r.from === d.from && r.to === d.to;
  }) ?? 'custom';

/** The same number of days just before. */
export const daysBefore = (r: Days): Days => {
  const len = ms(r.to) - ms(r.from) + DAY;
  return { from: iso(ms(r.from) - len), to: iso(ms(r.from) - DAY) };
};

/** « 12 – 18 Dec »; the year only when it is not this one. */
export function daysText(r: Days, lang: string): string {
  const year = iso(Date.now() + 3_600_000).slice(0, 4);
  const f = new Intl.DateTimeFormat(loc(lang), { day: 'numeric', month: 'short', timeZone: 'UTC', ...(r.from.startsWith(year) && r.to.startsWith(year) ? {} : { year: 'numeric' }) });
  return r.from === r.to ? f.format(ms(r.from)) : f.formatRange(ms(r.from), ms(r.to));
}
