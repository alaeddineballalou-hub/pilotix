// One button for the dates (the owner, 22 Dec 2026, his choice 2 « One button + compare »): it says the period and its
// days; it opens the shortcuts, one calendar (first day, then last day) and « Comparer » with the days just before.
// A panel under the button on a computer or tablet, a sheet from the bottom on a phone.
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useIsPhone } from '../lib/useMedia';
import { type Days, DAY, dayNow, daysBefore, daysText, iso, loc, ms, shortcutDays, shortcutOf, SHORTCUTS } from '../lib/days';
import { Float } from './Float';
import { Icon } from './kit';
import { Sheet } from './Sheet';
import './dateRange.css';

export * from '../lib/days';

export function DateRange<K extends string>({ days, period, shortcuts, max = dayNow(), onShortcut, onDays, all, inline, compare, onCompare }: {
  /** null: no days (« all » is on) */
  days: Days | null;
  period: K | 'custom';
  shortcuts: { k: K; label: string }[];
  /** the last day that can be chosen (today) */
  max?: string;
  onShortcut: (k: K) => void;
  /** without it: the shortcuts only, no calendar (a page whose numbers exist only for the last 7, 30… days) */
  onDays?: (d: Days) => void;
  /** « Toutes les dates », first of the shortcuts */
  all?: { label?: string; on: boolean; pick: () => void };
  /** as wide as its words, beside a title or other buttons (else: the whole field) */
  inline?: boolean;
  compare?: boolean;
  onCompare?: (on: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const phone = useIsPhone();
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const allName = all?.label ?? t('dates.all');
  const name = all?.on ? allName : shortcuts.find((s) => s.k === period)?.label;
  const title = t('dates.title');
  const text = days && !all?.on ? daysText(days, i18n.language) : '';
  const close = () => setOpen(false);
  const body = (
    <div className={`pxdt${onDays ? '' : ' short'}`}>
      <div className="pxdt-main">
        <div className="pxdt-list" role="group" aria-label={title}>
          {all && (
            <button type="button" aria-pressed={all.on} className={all.on ? 'on' : ''} onClick={() => (all.pick(), close())}>
              {allName}
            </button>
          )}
          {shortcuts.map((s) => (
            <button key={s.k} type="button" aria-pressed={!all?.on && s.k === period} className={!all?.on && s.k === period ? 'on' : ''} onClick={() => (onShortcut(s.k), close())}>
              {s.label}
            </button>
          ))}
        </div>
        {onDays && <Calendar days={all?.on ? null : days} max={max} onDays={(d) => (onDays(d), close())} />}
      </div>
      {onCompare && days && (
        <label className="pxdt-cmp">
          <input type="checkbox" role="switch" checked={!!compare} onChange={(e) => onCompare(e.target.checked)} />
          <b>{t('dates.compare')}</b>
          <span>{t('dates.with', { days: daysText(daysBefore(days), i18n.language) })}</span>
        </label>
      )}
    </div>
  );
  return (
    <>
      <button ref={anchor} type="button" className={`pxdt-btn${open ? ' open' : ''}${inline ? ' inline' : ''}`} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <Icon name="calendar" />
        {name && <b>{name}</b>}
        {text && <span className={name ? '' : 'only'}>{text}</span>}
        <i className="pxdt-dn" aria-hidden="true" />
      </button>
      {open &&
        (phone ? (
          <Sheet title={title} onClose={close}>
            {body}
          </Sheet>
        ) : (
          <Float anchor={anchor} onClose={close} minWidth={onDays ? 520 : 200} maxHeight={500} className="pxdt-float">
            {body}
          </Float>
        ))}
    </>
  );
}

/** A list's date filter: « Toutes les dates », a shortcut or free days, kept as two days ('' = none). */
export function DateFilter({ from, to, onChange, inline }: { from: string; to: string; onChange: (d: Days) => void; inline?: boolean }) {
  const { t } = useTranslation();
  const none = !from && !to;
  // (one end only, from an older visit: up to today, or that one day)
  const days = none ? null : { from: from || to, to: to || (from > dayNow() ? from : dayNow()) };
  return (
    <DateRange
      inline={inline}
      days={days}
      period={days ? shortcutOf(days) : 'custom'}
      shortcuts={SHORTCUTS.map((k) => ({ k, label: t(`dates.${k}`) }))}
      onShortcut={(k) => onChange(shortcutDays(k))}
      onDays={onChange}
      all={{ on: none, pick: () => onChange({ from: '', to: '' }) }}
    />
  );
}

/** The last 7, 30… days, on the pages whose numbers exist only so (0: since the start). */
export function LastDays<D extends number>({ value, options, onChange }: { value: D; options: { d: D; label: string }[]; onChange: (d: D) => void }) {
  return <DateRange inline days={null} period={String(value)} shortcuts={options.map((o) => ({ k: String(o.d), label: o.label }))} onShortcut={(k) => onChange(Number(k) as D)} />;
}

/** One month; weeks start on Saturday. A first press is the first day, the second the last one (either order). */
function Calendar({ days, max, onDays }: { days: Days | null; max: string; onDays: (d: Days) => void }) {
  const { t, i18n } = useTranslation();
  const [month, setMonth] = useState((days?.to ?? max).slice(0, 7));
  const [first, setFirst] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const l = loc(i18n.language);
  const start = ms(`${month}-01`);
  const lead = (new Date(start).getUTCDay() + 1) % 7;
  const cells = Array.from({ length: 42 }, (_, k) => iso(start + (k - lead) * DAY)).filter((d, k, all) => k < 28 || all[k - (k % 7)]!.slice(0, 7) <= month);
  const move = (k: number) => setMonth(iso(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1 + k, 1)).slice(0, 7));
  const end = over ?? first;
  const shown: Days | null = first && end ? (first <= end ? { from: first, to: end } : { from: end, to: first }) : days;
  const press = (d: string) => {
    if (!first) return setFirst(d);
    onDays(first <= d ? { from: first, to: d } : { from: d, to: first });
  };
  const full = new Intl.DateTimeFormat(l, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  return (
    <div className="pxdt-cal">
      <div className="pxdt-head">
        <button type="button" aria-label={t('dates.prevMonth')} onClick={() => move(-1)}>
          <i className="pxdt-ar back" aria-hidden="true" />
        </button>
        <b>{new Intl.DateTimeFormat(l, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(start)}</b>
        <button type="button" aria-label={t('dates.nextMonth')} disabled={month >= max.slice(0, 7)} onClick={() => move(1)}>
          <i className="pxdt-ar" aria-hidden="true" />
        </button>
      </div>
      <div className="pxdt-grid" onMouseLeave={() => setOver(null)}>
        {cells.slice(0, 7).map((d) => (
          <span key={d} className="pxdt-wd" aria-hidden="true">
            {new Intl.DateTimeFormat(l, { weekday: 'short', timeZone: 'UTC' }).format(ms(d))}
          </span>
        ))}
        {cells.map((d) => {
          const on = !!shown && d >= shown.from && d <= shown.to;
          const cls = [d.slice(0, 7) !== month && 'out', on && 'in', d === shown?.from && 'a', d === shown?.to && 'z', d === max && 'now'].filter(Boolean).join(' ');
          return (
            <button key={d} type="button" className={cls} disabled={d > max} aria-label={full.format(ms(d))} aria-pressed={on} onMouseEnter={() => first && setOver(d)} onClick={() => press(d)}>
              <em>{Number(d.slice(8))}</em>
            </button>
          );
        })}
      </div>
      <p className="pxdt-tip" aria-live="polite">{t(first ? 'dates.pickLast' : 'dates.pickFirst')}</p>
    </div>
  );
}
