// RDV › Venus and Absents, Négociation and Terminé: who came and still has to pay (with the 2-day check: the agent asks
// the person, « Il a payé » with nothing marked is an alert), who was absent (another RDV, or « Perdu »), who is in
// negotiation, who paid, who was lost and why (« Reprendre » sends a lost lead back to Qualifiés).
import { useState } from 'react';
import { isShopOwner, negotiates } from '@pilotix/shared';
import { useTranslation } from 'react-i18next';
import { da, when } from '../../lib/format';
import { useAction } from '../../lib/query';
import { currentShop } from '../../lib/features';
import { rightOn } from '../../lib/rights';
import { useSession } from '../../lib/session';
import { Icon } from '../../ui/kit';
import { AskPaidSheet, CallLink, type Lead, Origin, PaidSheet, phoneShown, ReasonSheet, RebookSheet, Score, type Settings } from './bits';
import { NegoSheet } from './Nego';

export type ListKind = 'came' | 'absent' | 'nego' | 'closed' | 'lost';

export function SimpleList({ rows, kind, settings }: { rows: Lead[]; kind: ListKind; settings: Settings }) {
  return (
    <ul className="ldf-simple">
      {rows.map((l) => (
        <SimpleRow key={l.id} l={l} kind={kind} settings={settings} />
      ))}
    </ul>
  );
}

function SimpleRow({ l, kind, settings }: { l: Lead; kind: ListKind; settings: Settings }) {
  const { t } = useTranslation();
  const [sheet, setSheet] = useState<'pay' | 'ask' | 'rebook' | 'lose' | 'nego' | null>(null);
  const reopen = useAction('pipeline.reopen', { success: t('leadsflow.done.backToCloser', { name: l.name }) });
  const at = l.rdvSession?.startsAt ?? l.rdvAt;
  const close = rightOn('act:pipeline.close');
  // « Il a payé » with nothing marked: the boutique's owners settle it (« Payé », or their answer), never « Perdu » before
  const { session } = useSession();
  const settle = !(l.paySaid === 'paid' && !l.paidAt) || (!!session && isShopOwner(session));
  return (
    <li className={`ldf-srow k-${kind} ${l.paySaid === 'paid' ? 'gap' : ''}`}>
      <div className="ldf-sid">
        <b dir="auto">{l.name}</b>
        <span className="ldf-sub">
          <span className="ltr">{phoneShown(l.phone)}</span> · <Origin l={l} />
        </span>
      </div>
      <div className="ldf-smid">
        {(kind === 'came' || kind === 'absent') && at && (
          <div className="ldf-when">
            <Icon name="calendar" />
            <span>
              <b>{kind === 'came' ? t('leadsflow.venus.cameAt', { when: when(l.cameAt) }) : t('leadsflow.absent.at', { when: when(at) })}</b>
              {l.rdvSession && <small dir="auto">{[l.rdvSession.title, l.rdvSession.city].filter(Boolean).join(' · ')}</small>}
            </span>
          </div>
        )}
        {kind === 'came' && <PayState l={l} />}
        {kind === 'lost' && (
          <span className="ldf-why" dir="auto">
            {l.lostReason || t('leadsflow.lostNo')}
          </span>
        )}
        {kind === 'closed' && l.paidAmount !== null && <b className="ldf-paid">{t('leadsflow.closes.paid', { amount: da(l.paidAmount), by: l.paidBy ?? '—' })}</b>}
        {kind === 'closed' && l.offer && l.offer.parts > 1 && <span className="ldf-sub">{t('leadsflow.closes.firstOf', { total: da(l.offer.price), count: l.offer.parts })}</span>}
        {(kind === 'closed' || kind === 'lost') && <span className="ldf-sub">{when(l.paidAt ?? l.stageAt)}</span>}
      </div>
      <span className="ldf-sub ldf-closer">{l.closer ? t('leadsflow.closerX', { name: l.closer }) : ''}</span>
      <Score l={l} />
      <div className="ldf-sacts">
        <CallLink l={l} onOpen={() => undefined} small label={false} />
        {kind === 'came' && close && settle && negotiates(currentShop()?.business) && (
          <button type="button" className="btn small ldf-go" onClick={() => setSheet('nego')}>
            <Icon name="handshake" />
            <span className="ldf-call-l">{t('leadsflow.nego.go')}</span>
          </button>
        )}
        {kind === 'came' && close && settle && (
          <button type="button" className="btn small" onClick={() => setSheet('ask')}>
            <Icon name="help" />
            <span className="ldf-call-l">{t('leadsflow.venus.ask')}</span>
          </button>
        )}
        {(kind === 'came' || kind === 'nego') && rightOn('act:pipeline.paid') && (
          <button type="button" className="btn small primary" onClick={() => setSheet('pay')}>
            <Icon name="wallet" />
            <span className="ldf-call-l">{t('leadsflow.door.paid')}</span>
          </button>
        )}
        {kind === 'absent' && close && (
          <button type="button" className="btn small primary" onClick={() => setSheet('rebook')}>
            <Icon name="calendar" />
            <span className="ldf-call-l">{t('leadsflow.absent.rebook')}</span>
          </button>
        )}
        {(kind === 'came' || kind === 'absent') && close && settle && (
          <button type="button" className="btn small" onClick={() => setSheet('lose')} aria-label={t('leadsflow.act.lose')}>
            <span className="ldf-call-l">{t('leadsflow.act.lose')}</span>
            <Icon name="x" />
          </button>
        )}
        {kind === 'lost' && close && (
          <button type="button" className="btn small" aria-label={t('leadsflow.act.reopen')} disabled={reopen.isPending} onClick={() => reopen.mutate({ id: l.id, from: 'perdus' })}>
            <Icon name="undo" />
            <span className="ldf-call-l">{t('leadsflow.act.reopen')}</span>
          </button>
        )}
      </div>
      {sheet === 'pay' && <PaidSheet l={l} onClose={() => setSheet(null)} />}
      {sheet === 'ask' && <AskPaidSheet l={l} onClose={() => setSheet(null)} />}
      {sheet === 'rebook' && <RebookSheet l={l} onClose={() => setSheet(null)} />}
      {sheet === 'lose' && <ReasonSheet l={l} kind="lose" onClose={() => setSheet(null)} />}
      {sheet === 'nego' && <NegoSheet l={l} settings={settings} onClose={() => setSheet(null)} />}
    </li>
  );
}

/** Came, not paid: nothing yet, « À demander » (2 days), what the person said (« Écart » if they say they paid). */
function PayState({ l }: { l: Lead }) {
  const { t } = useTranslation();
  if (l.paySaid === 'paid') return <span className="ldf-st gap">{t('leadsflow.venus.gap')}</span>;
  if (l.paySaid === 'not_paid') return <span className="ldf-st absent">{t('leadsflow.venus.notPaid')}</span>;
  if (l.payCheckDue) return <span className="ldf-st waiting">{t('leadsflow.venus.due')}</span>;
  return <span className="ldf-st came">{t('leadsflow.venus.toPay')}</span>;
}
