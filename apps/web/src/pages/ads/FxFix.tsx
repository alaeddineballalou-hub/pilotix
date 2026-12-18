// The dollar rates of the months with ad spend and none of their own: the owner writes them right where they are asked
// (Marketing › Marketer, on the computer and the phone). Publicité's own field shows only the month he looks at, so an
// older month had nowhere to be written (18 Dec 2026). The rate Publicité uses meanwhile is proposed.
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ADS_LIMITS } from '@pilotix/shared';
import { useAction } from '../../lib/query';
import './fxfix.css';

/** 2026-12 → décembre 2026 */
export const monthName = (ym: string, lang: string) => new Date(ym + '-15T00:00:00Z').toLocaleDateString(lang === 'ar' ? 'ar-DZ' : lang, { month: 'long', year: 'numeric' });

export function FxFixes({ months, hints }: { months: string[]; hints: Record<string, number | null> }) {
  return (
    <div className="fxfix">
      {months.map((ym) => (
        <FxFix key={ym} ym={ym} hint={hints[ym] ?? null} />
      ))}
    </div>
  );
}

function FxFix({ ym, hint }: { ym: string; hint: number | null }) {
  const { t, i18n } = useTranslation();
  const [v, setV] = useState(hint ? String(hint) : '');
  const save = useAction('ads.setFx', { success: t('ads.fxSaved') });
  const ok = Number(v) >= ADS_LIMITS.fxRateMin;
  return (
    <label>
      <span>{t('marketer.fxFix', { month: monthName(ym, i18n.language) })}</span>
      <input type="number" inputMode="decimal" min={ADS_LIMITS.fxRateMin} step={0.5} placeholder="250" value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && ok && save.mutate({ ym, rate: Number(v) })} />
      <button type="button" className="btn small" disabled={!ok || save.isPending} onClick={() => save.mutate({ ym, rate: Number(v) })}>
        {t('ads.fxSave')}
      </button>
    </label>
  );
}
