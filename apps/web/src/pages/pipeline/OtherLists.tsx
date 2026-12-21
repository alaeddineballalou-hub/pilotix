// RDV, Négociation and Terminé, for now: who is booked when (with the session, the closer, the WhatsApp message), who
// is in negotiation, who paid, who was lost and why (« Reprendre » sends a lost lead back to Qualifiés). Their own
// actions come in the next parts: « Venu » / « Absent » and « Payé » at the door, the follow-ups of a negotiation.
import { useTranslation } from 'react-i18next';
import { when } from '../../lib/format';
import { useAction } from '../../lib/query';
import { rightOn } from '../../lib/rights';
import { useSession } from '../../lib/session';
import { Icon } from '../../ui/kit';
import { CallLink, type Lead, Origin, phoneShown, Score, waRdvUrl } from './bits';

export function SimpleList({ rows, kind }: { rows: Lead[]; kind: 'rdv' | 'nego' | 'closed' | 'lost' }) {
  return (
    <ul className="ldf-simple">
      {rows.map((l) => (
        <SimpleRow key={l.id} l={l} kind={kind} />
      ))}
    </ul>
  );
}

function SimpleRow({ l, kind }: { l: Lead; kind: 'rdv' | 'nego' | 'closed' | 'lost' }) {
  const { t } = useTranslation();
  const { session } = useSession();
  const reopen = useAction('pipeline.reopen', { success: t('leadsflow.done.backToCloser', { name: l.name }) });
  const at = l.rdvSession?.startsAt ?? l.rdvAt;
  const late = kind === 'rdv' && at && Date.parse(at) < Date.now();
  return (
    <li className={`ldf-srow k-${kind}`}>
      <div className="ldf-sid">
        <b dir="auto">{l.name}</b>
        <span className="ldf-sub">
          <span className="ltr">{phoneShown(l.phone)}</span> · <Origin l={l} />
        </span>
      </div>
      <div className="ldf-smid">
        {kind === 'rdv' && at && (
          <div className={`ldf-when ${late ? 'late' : ''}`}>
            <Icon name="calendar" />
            <span>
              <b>{when(at)}</b>
              {l.rdvSession && <small dir="auto">{[l.rdvSession.title, l.rdvSession.city].filter(Boolean).join(' · ')}</small>}
            </span>
          </div>
        )}
        {kind === 'lost' && (
          <span className="ldf-why" dir="auto">
            {l.lostReason || t('leadsflow.lostNo')}
          </span>
        )}
        {(kind === 'closed' || kind === 'lost') && <span className="ldf-sub">{when(l.stageAt)}</span>}
      </div>
      <span className="ldf-sub ldf-closer">{l.closer ? t('leadsflow.closerX', { name: l.closer }) : ''}</span>
      <Score l={l} />
      <div className="ldf-sacts">
        <CallLink l={l} onOpen={() => undefined} small label={false} />
        {kind === 'rdv' && (
          <a className="btn small" href={waRdvUrl(l, session?.shop?.name ?? '', t)} target="_blank" rel="noopener noreferrer" aria-label={t('leadsflow.sendWaX', { name: l.name })}>
            <Icon name="whatsapp" />
          </a>
        )}
        {kind === 'lost' && rightOn('act:pipeline.close') && (
          <button type="button" className="btn small" aria-label={t('leadsflow.act.reopen')} disabled={reopen.isPending} onClick={() => reopen.mutate({ id: l.id, from: 'perdus' })}>
            <Icon name="undo" />
            <span className="ldf-call-l">{t('leadsflow.act.reopen')}</span>
          </button>
        )}
      </div>
    </li>
  );
}
