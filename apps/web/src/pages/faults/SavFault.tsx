// « Erreur de qui ? » on a SAV ticket (design 2 + 5, the owner's choice, 12 Dec 2026: « I CHOOSE 2 AND 5 »): during the
// call (« Nouvel appel » on the phone, « Nouveau ticket » on the computer) one question by the ticket's problem; Pilotix
// decides the team and the person with its rules (core › modules/faults.ts) and shows it at once. The ticket shows it
// after, « Changer » answers again until the admin decides. A person's name only where the viewer may see it.
import { SAV_FAULT_CHOICES, savFaultAsk, type FaultTeam, type SavFaultChoice } from '@pilotix/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Out } from '../../lib/backend';
import { useAction, useRpc } from '../../lib/query';
import { Icon } from '../../ui/kit';
import { shrink } from './FaultSheet';
import { TEAM_ICON } from './parts';
import './faults.css';

const CHOICE_ICON: Partial<Record<SavFaultChoice, string>> = { not_working: 'power', broken_packed: 'package', broken_transport: 'truck' };

/** The line Pilotix decided (or would decide), as the viewer may see it. */
type Seen = { team: string; who: string | null; mine?: boolean; hidden?: boolean; decided?: boolean };

/** « Erreur du Dépôt · Préparé par Karim »: green for a team, amber « À préciser », grey for the customer. */
export function SavFaultResult({ v, pending }: { v: Seen; pending?: boolean }) {
  const { t } = useTranslation();
  const team = v.team as FaultTeam;
  const tone = team === 'unknown' ? 'unknown' : team === 'client' ? 'client' : '';
  const sub = v.mine
    ? t('sav.fault.mine')
    : v.who
      ? t(`sav.fault.by.${['depot', 'confirmation', 'suivi', 'produit'].includes(team) ? team : 'other'}`, { who: v.who })
      : team === 'unknown'
        ? t('sav.fault.unknownSub')
        : v.hidden
          ? t('sav.fault.hidden')
          : t('sav.fault.how');
  return (
    <div className={`pxsf-res ${tone}${pending ? ' wait' : ''}`} role="status">
      <span className="pxsf-ri" aria-hidden="true">
        <Icon name={TEAM_ICON[team] ?? 'help'} />
      </span>
      <span className="pxsf-rt">
        <b>{t(`sav.fault.of.${team}`, { defaultValue: t(`faults.team.${team}`) })}</b>
        <small>{v.decided ? t('sav.fault.decided') : sub}</small>
      </span>
    </div>
  );
}

/** « Photo du client » (facultative, the owner's « 4 », 12 Dec 2026): never blocks the call; kept with the answer. */
export function SavFaultPhoto({ value, kept, onChange }: { value: string | null; kept?: string | null; onChange: (p: string | null) => void }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  // the photo shown: the new one, else the one already kept with the answer (which stays unless replaced)
  const shownPhoto = value ?? kept ?? null;
  return (
    <div className="pxsf-ph">
      {shownPhoto && (
        <a className="pxsf-thumb" href={shownPhoto} target="_blank" rel="noreferrer" title={t('sav.fault.photoOpen')}>
          <img src={shownPhoto} alt={t('sav.fault.photo')} />
        </a>
      )}
      <label className={`pxsf-addph${busy ? ' busy' : ''}`}>
        <Icon name="camera" /> {shownPhoto ? t('sav.fault.photoChange') : t('sav.fault.photoAdd')}
        {!shownPhoto && <small>{t('sav.fault.photoOpt')}</small>}
        <input
          type="file"
          accept="image/*"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (!f) return;
            setBusy(true);
            shrink(f)
              .then(onChange)
              .catch(() => undefined)
              .finally(() => setBusy(false));
          }}
        />
      </label>
      {value && (
        <button type="button" className="pxsf-dk" onClick={() => onChange(null)}>
          {t('sav.fault.photoRemove')}
        </button>
      )}
    </div>
  );
}

/** The one question of the ticket's problem, its answers, « Je ne sais pas », and what Pilotix decides with it. */
export function SavFaultAsk({
  orderId,
  type,
  value,
  onChange,
  ordered,
  showError,
  photo,
  keptPhoto,
  onPhoto,
}: {
  orderId: number;
  type: string;
  value: SavFaultChoice | null;
  onChange: (c: SavFaultChoice) => void;
  /** what the order says (« velo standard 16P / Gris »): the wrong-article question compares with it */
  ordered?: string;
  /** asked to make the ticket without an answer: the question shows in red */
  showError?: boolean;
  /** the customer's photo with the answer (facultative); `keptPhoto`: the one already kept (changing the answer) */
  photo?: string | null;
  keptPhoto?: string | null;
  onPhoto?: (p: string | null) => void;
}) {
  const { t } = useTranslation();
  const ask = savFaultAsk(type);
  const pre = useRpc('sav.faultPreview', { orderId, type: type as never, choice: value ?? 'unknown' }, { enabled: !!ask && !!value && orderId > 0, staleTime: 30_000 });
  if (!ask) return null;
  const hint = ask === 'matches' ? (ordered ? t('sav.fault.hint.matches', { what: ordered }) : '') : ask === 'who' ? '' : t(`sav.fault.hint.${ask}`);
  const err = showError && !value;
  return (
    <div className={`pxsf${err ? ' err' : ''}`}>
      <h4 className="pxsf-h">
        <Icon name="flag" /> {t('sav.fault.title')}
      </h4>
      <p className="pxsf-q">{t(`sav.fault.ask.${ask}`)}</p>
      {hint && <p className="pxsf-hint">{hint}</p>}
      <div className={`pxsf-opts n${SAV_FAULT_CHOICES[ask].length}${ask === 'who' ? ' who' : ''}`} role="group" aria-label={t(`sav.fault.ask.${ask}`)}>
        {(SAV_FAULT_CHOICES[ask] as readonly SavFaultChoice[]).map((c) => {
          const icon = ask === 'who' ? TEAM_ICON[c as FaultTeam] : CHOICE_ICON[c];
          return (
            <button key={c} type="button" className={`pxsf-o${value === c ? ' on' : ''}`} aria-pressed={value === c} onClick={() => onChange(c)}>
              {icon && <Icon name={icon} />}
              <span>{t(`sav.fault.c.${c}`)}</span>
            </button>
          );
        })}
      </div>
      <button type="button" className={`pxsf-dk${value === 'unknown' ? ' on' : ''}`} aria-pressed={value === 'unknown'} onClick={() => onChange('unknown')}>
        {t('sav.fault.c.unknown')}
      </button>
      {err && <p className="pxsf-need">{t('sav.fault.need')}</p>}
      {onPhoto && <SavFaultPhoto value={photo ?? null} kept={keptPhoto} onChange={onPhoto} />}
      {value && pre.data && (
        <>
          <SavFaultResult v={pre.data} pending={pre.isFetching} />
          {pre.data.decided && <p className="pxsf-hint">{t('sav.fault.decidedPre')}</p>}
        </>
      )}
    </div>
  );
}

type TicketFault = Out<'sav.get'>['fault'];

/** On the ticket: what was decided, « Changer » until the admin decides; nothing said yet: the question. */
export function SavFaultCard({ ticketId, orderId, type, fault, ordered }: { ticketId: number; orderId: number; type: string; fault: TicketFault; ordered?: string }) {
  const { t } = useTranslation();
  const [edit, setEdit] = useState(false);
  const [val, setVal] = useState<SavFaultChoice | null>(fault?.choice ?? null);
  // a new photo only (the one already kept stays unless replaced)
  const [photo, setPhoto] = useState<string | null>(null);
  const save = useAction('sav.fault', { success: t('sav.fault.saved'), onDone: () => (setEdit(false), setPhoto(null)) });
  if (!savFaultAsk(type)) return null;
  if (fault && !edit)
    return (
      <div className="pxsf card">
        <h4 className="pxsf-h">
          <Icon name="flag" /> {t('sav.fault.title')}
        </h4>
        <div className="pxsf-row">
          <SavFaultResult v={fault} />
          {fault.photo && (
            <a className="pxsf-thumb" href={fault.photo} target="_blank" rel="noreferrer" title={t('sav.fault.photoOpen')}>
              <img src={fault.photo} alt={t('sav.fault.photo')} />
            </a>
          )}
          {!fault.decided && (
            <button type="button" className="pxfa-mini" onClick={() => (setVal(fault.choice ?? null), setEdit(true))}>
              <Icon name="pencil" /> {t('sav.fault.change')}
            </button>
          )}
        </div>
      </div>
    );
  return (
    <div className="pxsf card">
      <SavFaultAsk orderId={orderId} type={type} value={val} onChange={setVal} ordered={ordered} photo={photo} keptPhoto={fault?.photo ?? null} onPhoto={setPhoto} />
      <div className="pxsf-acts">
        {fault && (
          <button type="button" className="pxfa-mini" onClick={() => setEdit(false)}>
            {t('common.cancel')}
          </button>
        )}
        <button type="button" className="pxfa-mini k" disabled={!val || save.isPending} onClick={() => val && save.mutate({ id: ticketId, choice: val, ...(photo ? { photo } : {}) })}>
          <Icon name="check" /> {t('sav.fault.save')}
        </button>
      </div>
    </div>
  );
}

/** « velo standard 16P / Gris · Poussette Bleu »: what the order says, for the wrong-article question. */
export function orderedText(items: { name?: string | null; variantTitle?: string | null }[] | undefined) {
  return (items ?? [])
    .map((i) => [i.name, i.variantTitle].filter(Boolean).join(' '))
    .filter(Boolean)
    .slice(0, 3)
    .join(' · ');
}
