// Confirmation › Réglages › « Enregistrement des appels » (11 Dec 2026, the owner: « A and the app check »): the phone of
// each person who calls, as its last check in the Pilotix app said it (Mon profil › Appels): « Peut enregistrer »,
// « Bloqué » (Google's app, no recording found, a file Pilotix may not open), « Impossible » (an iPhone) or « En attente »
// (not done yet). The owner sees everyone who calls, a chef d'équipe himself and his team (core callrec.team decides).
// « Demander le test » rings the bell of the people still to do it (or to do it again).
import type { PhoneCheckRow } from '@pilotix/shared';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { phoneLabel } from '../../lib/callRec';
import { when } from '../../lib/format';
import { useAction, useRpc } from '../../lib/query';
import { Empty, Loading } from '../../ui/kit';
import './phoneChecks.css';

/** The list (shared by the folded card's summary and the card itself: asked once). */
export const usePhoneChecks = (enabled: boolean) => useRpc('callrec.team', {}, { enabled, staleTime: 30_000 });

/** « 1 prêt · 2 bloqués · 1 en attente » (an iPhone counts with the blocked). */
export function phoneSummary(t: TFunction, rows: PhoneCheckRow[]): string {
  const ok = rows.filter((r) => r.check?.status === 'ok').length;
  const bad = rows.filter((r) => r.check && r.check.status !== 'ok').length;
  const wait = rows.filter((r) => !r.check).length;
  return [ok && t('confirmation.cfg.rec.sOk', { count: ok }), bad && t('confirmation.cfg.rec.sBad', { count: bad }), wait && t('confirmation.cfg.rec.sWait', { count: wait })]
    .filter(Boolean)
    .join(' · ');
}

/** The people worth asking: not done yet, or blocked by something the test can find again (not Google's app, not an iPhone). */
const toAsk = (rows: PhoneCheckRow[]) => rows.filter((r) => !r.check || (r.check.status === 'blocked' && r.check.reason !== 'google_dialer')).map((r) => r.id);

export function PhoneChecks() {
  const { t } = useTranslation();
  const q = usePhoneChecks(true);
  // once an hour per person (core callrec.ask): asking again sooner rings nobody, and says so
  const ask = useAction('callrec.ask', { success: (r) => (r.asked ? t('confirmation.cfg.rec.asked', { count: r.asked }) : t('confirmation.cfg.rec.already')) });
  if (!q.data) return <Loading />;
  const rows = q.data.rows;
  if (!rows.length) return <Empty>{t('confirmation.cfg.rec.none')}</Empty>;
  const ids = toAsk(rows);
  return (
    <div className="px-pc">
      <p className="muted small px-pc-how">{t('confirmation.cfg.rec.how')}</p>
      {ids.length > 0 && (
        <div className="row end">
          <button type="button" className="btn primary" disabled={ask.isPending} onClick={() => ask.mutate({ ids })}>
            {t('confirmation.cfg.rec.ask', { count: ids.length })}
          </button>
        </div>
      )}
      <ul className="px-pc-list">
        {rows.map((r) => {
          const c = r.check;
          const tone = !c ? 'warn' : c.status === 'ok' ? 'ok' : 'bad';
          const pill = !c ? 'wait' : c.status;
          const why = !c ? t('confirmation.cfg.rec.notYet') : c.status === 'blocked' && c.reason ? t(`confirmation.cfg.rec.why.${c.reason}`, { app: c.dialerName || '' }) : c.status === 'iphone' ? c.os ?? '' : '';
          return (
            <li key={r.id} className="px-pc-row">
              <div className="px-pc-top">
                <b className="px-pc-name">{r.name}</b>
                <span className={`badge t-${tone}`}>{t(`confirmation.cfg.rec.pill.${pill}`)}</span>
              </div>
              <span className="muted small">{[c ? phoneLabel(c.brand, c.model) : '', why].filter(Boolean).join(' · ')}</span>
              {c && <span className="muted small px-pc-at">{t('confirmation.cfg.rec.at', { when: when(c.at) })}</span>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
