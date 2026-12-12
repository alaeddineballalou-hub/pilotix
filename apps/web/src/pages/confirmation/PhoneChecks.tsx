// Confirmation › Réglages › « Enregistrement des appels » (11 Dec 2026, the owner: « A and the app check »): the phone of
// each person who calls, as its last check in the Pilotix app said it (Mon profil › Appels): « Peut enregistrer »,
// « Bloqué » (Google's app, no recording found, a file Pilotix may not open), « Impossible » (an iPhone) or « En attente »
// (not done yet). The owner sees everyone who calls, a chef d'équipe himself and his team (core callrec.team decides).
// « Demander le test » rings the bell of the people still to do it (or to do it again).
//
// Step 2, the recordings (the owner, 11 Dec 2026): on top of the card, the switch (the administrator only: turned on
// after the ANPDP declaration and telling the clients, he ticks that he did), its state (since when, how many are kept,
// 30 days), and « Qui a écouté » — who listened to which call, and when (the administrator only).
import type { PhoneCheckRow } from '@pilotix/shared';
import type { TFunction } from 'i18next';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { phoneLabel } from '../../lib/callRec';
import { when } from '../../lib/format';
import { useAction, useRpc } from '../../lib/query';
import { useInAgency } from '../../lib/session';
import { Switch } from '../admin/bits';
import { Empty, Icon, Loading } from '../../ui/kit';
import './phoneChecks.css';

/** The list (shared by the folded card's summary and the card itself: asked once). */
export const usePhoneChecks = (enabled: boolean) => useRpc('callrec.team', {}, { enabled, staleTime: 30_000 });

/** The recording's state (shared by the folded card's summary and the card itself: asked once). */
export const useRecState = (enabled: boolean) => useRpc('callrec.state', {}, { enabled, staleTime: 30_000 });

/** The switch, the state, and « Qui a écouté ». */
function RecSwitch() {
  const { t } = useTranslation();
  const inAgency = useInAgency();
  const st = useRecState(true);
  const set = useAction('callrec.setOn', { success: (r) => t(r.on ? 'callrec.cfg.turnedOn' : 'callrec.cfg.turnedOff') });
  const [asking, setAsking] = useState(false);
  const [done, setDone] = useState(false);
  const [seeLog, setSeeLog] = useState(false);
  const log = useRpc('callrec.listens', {}, { enabled: !!st.data?.admin && seeLog, staleTime: 15_000 });
  if (!st.data) return <Loading />;
  const s = st.data;
  return (
    <div className={`px-rs${s.on ? ' on' : ''}`}>
      <div className="px-rs-top">
        <span className="px-rs-ic">
          <Icon name="mic" />
        </span>
        <div className="px-rs-txt">
          <b>{t(s.on ? 'callrec.cfg.on' : 'callrec.cfg.off')}</b>
          <span className="muted small">
            {s.on ? [s.since && t('callrec.cfg.since', { when: when(s.since) }), t('callrec.cfg.kept', { count: s.kept, days: s.keepDays })].filter(Boolean).join(' · ') : t('callrec.cfg.offD')}
          </span>
        </div>
        {s.admin && (
          <Switch
            checked={s.on || asking}
            disabled={set.isPending}
            label={t('callrec.cfg.switch')}
            onChange={(v) => (v ? (setAsking(true), setDone(false)) : (setAsking(false), s.on && set.mutate({ on: false })))}
          />
        )}
      </div>
      {s.storage === 'off' && <p className="px-rs-warn small">{t('callrec.cfg.noStorage')}</p>}
      {/* turning it on: after the ANPDP declaration and telling the clients (the owner's rule, 11 Dec 2026) */}
      {s.admin && asking && !s.on && (
        <div className="px-rs-ask">
          <p className="small">{t('callrec.cfg.law')}</p>
          <label className="px-rs-check small">
            <input type="checkbox" checked={done} onChange={(e) => setDone(e.target.checked)} />
            <span>{t('callrec.cfg.lawDone')}</span>
          </label>
          <div className="row">
            <button type="button" className="btn primary" disabled={!done || set.isPending} onClick={() => set.mutate({ on: true }, { onSuccess: () => setAsking(false) })}>
              {t('callrec.cfg.turnOn')}
            </button>
            <button type="button" className="btn" onClick={() => setAsking(false)}>
              {t('common.cancel')}
            </button>
          </div>
        </div>
      )}
      <p className="muted small px-rs-who">{t(inAgency ? 'callrec.cfg.whoAgency' : 'callrec.cfg.who')}</p>
      {s.admin && (
        <div className="px-rs-log">
          <button type="button" className="btn small" aria-expanded={seeLog} onClick={() => setSeeLog((v) => !v)}>
            <Icon name="eye" />
            {t('callrec.cfg.log')}
          </button>
          {seeLog &&
            (!log.data ? (
              <Loading />
            ) : !log.data.rows.length ? (
              <p className="muted small">{t('callrec.cfg.logNone')}</p>
            ) : (
              <ul className="px-rs-list">
                {log.data.rows.map((r, k) => (
                  <li key={k}>
                    <b>{r.who || '—'}</b>
                    <span className="muted small">{t('callrec.cfg.logLine', { agent: r.agent || '—', ref: r.orderRef, call: when(r.callAt) })}</span>
                    <span className="muted small ltr">{when(r.at)}</span>
                  </li>
                ))}
              </ul>
            ))}
        </div>
      )}
    </div>
  );
}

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
  if (!rows.length)
    return (
      <div className="px-pc">
        <RecSwitch />
        <Empty>{t('confirmation.cfg.rec.none')}</Empty>
      </div>
    );
  const ids = toAsk(rows);
  return (
    <div className="px-pc">
      <RecSwitch />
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
