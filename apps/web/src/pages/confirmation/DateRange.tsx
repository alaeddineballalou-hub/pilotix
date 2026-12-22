// The Statistiques' period (kf) on the app's one date button. Days are Algiers days ('YYYY-MM-DD'), like the server's periods.
import { useTranslation } from 'react-i18next';
import { DateRange as Dates, type Shortcut, shortcutDays, shortcutOf, SHORTCUTS_ROLLING } from '../../ui/DateRange';
import { Kf } from './shared';

const DAY = 86_400_000;
type Range = { from: string; to: string };

export const algToday = () => new Date(Date.now() + 3_600_000).toISOString().slice(0, 10);
const toT = (s: string) => Date.parse(`${s}T00:00:00Z`);
const toS = (t: number) => new Date(t).toISOString().slice(0, 10);
const addD = (s: string, n: number) => toS(toT(s) + n * DAY);

/** The days a quick period covers (same rules as the server's kfRange). */
export function presetRange(p: Kf['per'], today = algToday()): Range {
  switch (p) {
    case 'yesterday':
      return { from: addD(today, -1), to: addD(today, -1) };
    case '7':
      return { from: addD(today, -6), to: today };
    case '30':
      return { from: addD(today, -29), to: today };
    case 'month':
      return { from: `${today.slice(0, 8)}01`, to: today };
    default:
      return { from: today, to: today };
  }
}

const locOf = (lang: string) => (lang.startsWith('ar') ? 'ar-DZ' : lang.startsWith('en') ? 'en-GB' : 'fr-FR');
const fmt = (loc: string, s: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(loc, { timeZone: 'UTC', ...o }).format(toT(s));
const day = (loc: string, s: string, year: boolean) => fmt(loc, s, { day: 'numeric', month: 'short', ...(year ? { year: 'numeric' } : {}) });
export function rangeText(lang: string, r: Range) {
  const loc = locOf(lang);
  if (r.from === r.to) return day(loc, r.from, true);
  return `${day(loc, r.from, r.from.slice(0, 4) !== r.to.slice(0, 4))} → ${day(loc, r.to, true)}`;
}
/** "Aujourd'hui", "7 jours"… or the chosen days, written out. */
export function periodLabel(t: (k: string) => string, lang: string, kf: Kf) {
  return kf.per === 'custom' ? rangeText(lang, { from: kf.from || algToday(), to: kf.to || algToday() }) : t(`confirmation.per.${kf.per}`);
}

const KEY: Record<Exclude<Kf['per'], 'custom'>, Shortcut> = { today: 'today', yesterday: 'yesterday', '7': '7d', '30': '30d', month: 'month' };
const PER: Partial<Record<Shortcut, Kf['per']>> = { today: 'today', yesterday: 'yesterday', '7d': '7', '30d': '30', month: 'month' };

/** The app's date button (ui/DateRange.tsx) for the Statistiques. A week or last month goes to the server as its days.
 *  `all`: « Toutes les dates » is the first choice (En cours › Statistiques); `on`: it is the one picked, whatever `kf` says. */
export function DateRange({ kf, onChange, all }: { kf: Kf; onChange: (p: Pick<Kf, 'per' | 'from' | 'to'>) => void; all?: { on: boolean; pick: () => void } }) {
  const { t } = useTranslation();
  const today = algToday();
  const days: Range = kf.per === 'custom' ? { from: kf.from || today, to: kf.to || today } : presetRange(kf.per, today);
  return (
    <div className="px-dr">
      <Dates
        inline
        days={days}
        period={kf.per === 'custom' ? shortcutOf(days, ['thisweek', 'lastweek', 'lastmonth']) : KEY[kf.per]}
        shortcuts={SHORTCUTS_ROLLING.map((k) => ({ k, label: t(`dates.${k}`) }))}
        onShortcut={(k) => onChange({ per: PER[k] ?? 'custom', ...shortcutDays(k) })}
        onDays={(d) => onChange({ per: 'custom', ...d })}
        all={all}
      />
    </div>
  );
}
