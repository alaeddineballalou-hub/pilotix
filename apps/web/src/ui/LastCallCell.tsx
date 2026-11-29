import { useTranslation } from 'react-i18next';
import { dateTime } from '../lib/format';
import { useNow } from '../pages/confirmation/Countdown';
import './last-call.css';

const MINUTE = 60_000;
const relative = new Map<string, Intl.RelativeTimeFormat>();

export function LastCallCell({ at, labelled }: { at: string | null; labelled?: boolean }) {
  const { t } = useTranslation();
  const cell = at ? <LastCallTime at={at} /> : <span className="last-call-missing">{t('confirmation.col.neverCalled')}</span>;
  return labelled ? <span className="last-call"><small className="muted">{t('confirmation.col.time')}</small>{cell}</span> : cell;
}

function LastCallTime({ at }: { at: string }) {
  const { t, i18n } = useTranslation();
  const now = useNow();

  const locale = i18n.resolvedLanguage ?? i18n.language;
  let formatter = relative.get(locale);
  if (!formatter) {
    formatter = new Intl.RelativeTimeFormat(locale, { numeric: 'always', style: 'short' });
    relative.set(locale, formatter);
  }
  const minutes = Math.max(0, Math.floor((now - Date.parse(at)) / MINUTE));
  const [value, unit] = minutes < 60 ? [-minutes, 'minute'] as const
    : minutes < 1440 ? [-Math.floor(minutes / 60), 'hour'] as const
    : [-Math.floor(minutes / 1440), 'day'] as const;
  return (
    <time className="last-call" dateTime={at} dir="auto">
      <span>{minutes === 0 ? t('confirmation.col.justCalled') : formatter.format(value, unit)}</span>
      <small className="muted">{dateTime(at)}</small>
    </time>
  );
}
