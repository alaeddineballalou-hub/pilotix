// Négociation (Formation and École, part 4: the owner, 22 Dec 2026, design 1 « Liste »): the people who came and did not
// pay yet, what holds them back, the offer (the price less a discount the owner allows, paid in parts) and the next
// follow-up; « Accord » when they agree, with the day they pay the first part (the part « Payé » marks: the owner, 22 Dec
// 2026, The Closer earns at the first payment). En cours, À relancer (follow-ups due), Accord; Réglages for the owners.
import { algiersParts, firstPart, isShopOwner, LEADS_LIMITS, NEGO_OBJECTIONS, type NegoObjection } from '@pilotix/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { da, dayMonth, when } from '../../lib/format';
import { useAction } from '../../lib/query';
import { rightOn } from '../../lib/rights';
import { useSession } from '../../lib/session';
import { Icon } from '../../ui/kit';
import { amountOf, AskPaidSheet, CallLink, dayName, type Lead, PaidSheet, phoneShown, ReasonSheet, type Settings, Sheet } from './bits';

const DAY = 86_400_000;
/** A day from today at an hour, in Algiers (no summer time: UTC+1). */
const dayAt = (n: number, hour: string) => new Date(`${algiersParts(new Date(Date.now() + n * DAY).toISOString()).date}T${hour}:00+01:00`).toISOString();
const dayOnly = (n: number) => algiersParts(new Date(Date.now() + n * DAY).toISOString()).date;
const today = () => algiersParts(new Date().toISOString()).date;

/** The offer in words: « 22 000 DA en 2 fois », with the price before the discount struck. */
export function OfferLine({ l }: { l: Lead }) {
  const { t } = useTranslation();
  if (!l.offer) return null;
  // the price before the discount, as it was when the offer was made
  const before = l.offer.base > l.offer.price ? l.offer.base : null;
  return (
    <span className="ldf-offer">
      {before ? <s>{da(before)}</s> : null}
      <b>{da(l.offer.price)}</b>
      {l.offer.parts > 1 ? <span>{t('leadsflow.nego.inParts', { count: l.offer.parts })}</span> : null}
    </span>
  );
}

/** « Négocier » or « Changer »: what holds the person back, the offer and the next follow-up. */
export function NegoSheet({ l, settings, onClose }: { l: Lead; settings: Settings; onClose: () => void }) {
  const { t } = useTranslation();
  const save = useAction('pipeline.negotiate', { success: t('leadsflow.nego.saved', { name: l.name }), onDone: onClose });
  const max = settings.nego.maxDiscount;
  const maxParts = settings.nego.maxParts;
  // the session's price when it has one (never another; a session at 0 DA has none); else the price before the discount
  // given at the last offer, so a new offer never takes a discount off a discount
  const fixed = l.price || null;
  const [ownPrice, setOwnPrice] = useState(fixed ? '' : l.offer ? String(l.offer.base) : '');
  const price = fixed ?? amountOf(ownPrice);
  const [objection, setObjection] = useState<NegoObjection | null>(l.objection);
  const [discount, setDiscount] = useState(String(l.offer ? l.offer.base - l.offer.price : 0));
  // no discount allowed any more (Réglages): none is sent, whatever the last offer had
  const off = max > 0 ? amountOf(discount) : 0;
  const [parts, setParts] = useState(Math.min(l.offer?.parts ?? 1, maxParts));
  const quick = [
    { k: 'd1', v: dayAt(1, '10:00') },
    { k: 'd2', v: dayAt(2, '10:00') },
    { k: 'd7', v: dayAt(7, '10:00') },
    { k: 'none', v: '' },
  ];
  const later = l.callAt && Date.parse(l.callAt) > Date.now() ? l.callAt : null;
  const [pick, setPick] = useState(later ? 'own' : quick[0].v);
  const [own, setOwn] = useState(later ? `${algiersParts(later).date}T${algiersParts(later).time}` : '');
  const callAt = pick === 'own' ? (own ? new Date(`${own}:00+01:00`).toISOString() : null) : pick || null;
  const [note, setNote] = useState(l.note);
  const offer = Math.max(0, price - off);
  const bad = off > max ? (max ? t('leadsflow.nego.maxOff', { amount: da(max) }) : t('leadsflow.nego.noOff')) : price > 0 && off >= price ? t('leadsflow.nego.offTooBig') : '';
  const ok = !!objection && price > 0 && !bad && parts >= 1 && parts <= maxParts && (!callAt || Date.parse(callAt) > Date.now()) && (pick !== 'own' || !!own);
  return (
    <Sheet
      title={l.stage === 'nego' ? t('leadsflow.nego.editTitle', { name: l.name }) : t('leadsflow.nego.title', { name: l.name })}
      onClose={onClose}
      foot={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={!ok || save.isPending}
            onClick={() => objection && save.mutate({ id: l.id, objection, ...(fixed ? {} : { price }), discount: off, parts, callAt, note })}
          >
            {t('leadsflow.nego.save')}
          </button>
        </>
      }
    >
      {l.accordAt ? <p className="ldf-err">{t('leadsflow.nego.undoAccord')}</p> : null}
      <p className="ldf-lab">{t('leadsflow.nego.why')}</p>
      <div className="ldf-chips ldf-wrap" role="radiogroup" aria-label={t('leadsflow.nego.why')}>
        {NEGO_OBJECTIONS.map((o) => (
          <button key={o} type="button" role="radio" aria-checked={objection === o} className={`ldf-chip ${objection === o ? 'on' : ''}`} onClick={() => setObjection(o)}>
            {t(`leadsflow.nego.obj.${o}`)}
          </button>
        ))}
      </div>
      {fixed ? (
        <p className="ldf-sub">{t('leadsflow.nego.sessionPrice', { amount: da(fixed) })}</p>
      ) : (
        <label className="field">
          <span className="lab">{t('leadsflow.nego.price')}</span>
          <input inputMode="numeric" value={ownPrice} onChange={(e) => setOwnPrice(e.target.value)} placeholder="25 000" />
        </label>
      )}
      {max > 0 ? (
        <label className="field">
          <span className="lab">{t('leadsflow.nego.discount', { amount: da(max) })}</span>
          <input inputMode="numeric" value={discount} onChange={(e) => setDiscount(e.target.value)} placeholder="0" aria-invalid={!!bad} />
        </label>
      ) : (
        <p className="ldf-sub">{t('leadsflow.nego.noOff')}</p>
      )}
      {bad ? <p className="ldf-err">{bad}</p> : null}
      {maxParts > 1 && (
        <>
          <p className="ldf-lab">{t('leadsflow.nego.parts')}</p>
          <div className="ldf-chips ldf-wrap" role="radiogroup" aria-label={t('leadsflow.nego.parts')}>
            {Array.from({ length: maxParts }, (_, k) => k + 1).map((n) => (
              <button key={n} type="button" role="radio" aria-checked={parts === n} className={`ldf-chip ${parts === n ? 'on' : ''}`} onClick={() => setParts(n)}>
                {t('leadsflow.nego.partsN', { count: n })}
              </button>
            ))}
          </div>
        </>
      )}
      {price > 0 && !bad ? (
        <p className="ldf-sum">
          {parts > 1 ? t('leadsflow.nego.sumParts', { amount: da(offer), count: parts, first: da(firstPart(offer, parts)) }) : t('leadsflow.nego.sum', { amount: da(offer) })}
        </p>
      ) : null}
      <p className="ldf-lab">{t('leadsflow.nego.follow')}</p>
      <div className="ldf-chips ldf-wrap" role="radiogroup" aria-label={t('leadsflow.nego.follow')}>
        {quick.map((q) => (
          <button key={q.k} type="button" role="radio" aria-checked={pick === q.v} className={`ldf-chip ${pick === q.v ? 'on' : ''}`} onClick={() => setPick(q.v)}>
            {t(`leadsflow.nego.when.${q.k}`)}
          </button>
        ))}
        <button type="button" role="radio" aria-checked={pick === 'own'} className={`ldf-chip ${pick === 'own' ? 'on' : ''}`} onClick={() => setPick('own')}>
          {t('leadsflow.nego.when.own')}
        </button>
      </div>
      {pick === 'own' && (
        <label className="field">
          <span className="lab">{t('leadsflow.nego.when.own')}</span>
          <input type="datetime-local" value={own} onChange={(e) => setOwn(e.target.value)} />
        </label>
      )}
      <label className="field">
        <span className="lab">{t('leadsflow.nego.note')}</span>
        <textarea className="ldf-scriptin" rows={2} maxLength={LEADS_LIMITS.note} value={note} onChange={(e) => setNote(e.target.value)} placeholder={t('leadsflow.nego.notePh')} dir="auto" />
      </label>
    </Sheet>
  );
}

/** « Accord »: the person agrees to the offer; the day they pay its first part. */
export function AccordSheet({ l, onClose }: { l: Lead; onClose: () => void }) {
  const { t } = useTranslation();
  const save = useAction('pipeline.accord', { success: t('leadsflow.nego.accorded', { name: l.name }), onDone: onClose });
  const quick = [
    { k: 'today', v: dayOnly(0) },
    { k: 'tomorrow', v: dayOnly(1) },
    { k: 'in3', v: dayOnly(3) },
    { k: 'in7', v: dayOnly(7) },
  ];
  const [pick, setPick] = useState(quick[1].v);
  const [own, setOwn] = useState('');
  const payOn = own || pick;
  const ok = /^\d{4}-\d{2}-\d{2}$/.test(payOn) && payOn >= today();
  return (
    <Sheet
      title={t('leadsflow.nego.accordTitle', { name: l.name })}
      onClose={onClose}
      foot={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button type="button" className="btn primary" disabled={!ok || save.isPending} onClick={() => save.mutate({ id: l.id, payOn })}>
            {t('leadsflow.nego.accord')}
          </button>
        </>
      }
    >
      {l.offer && (
        <p className="ldf-sum">
          {l.offer.parts > 1 ? t('leadsflow.nego.sumParts', { amount: da(l.offer.price), count: l.offer.parts, first: da(l.offer.first) }) : t('leadsflow.nego.sum', { amount: da(l.offer.price) })}
        </p>
      )}
      <p className="ldf-lab">{t('leadsflow.nego.payOn')}</p>
      <div className="ldf-chips ldf-wrap" role="radiogroup" aria-label={t('leadsflow.nego.payOn')}>
        {quick.map((q) => (
          <button key={q.k} type="button" role="radio" aria-checked={!own && pick === q.v} className={`ldf-chip ${!own && pick === q.v ? 'on' : ''}`} onClick={() => (setOwn(''), setPick(q.v))}>
            {t(`leadsflow.nego.pay.${q.k}`)}
          </button>
        ))}
      </div>
      <label className="field">
        <span className="lab">{t('leadsflow.nego.payOnOwn')}</span>
        <input type="date" value={own} min={today()} onChange={(e) => setOwn(e.target.value)} />
      </label>
      <p className="ldf-sub">{t('leadsflow.nego.accordHelp')}</p>
    </Sheet>
  );
}

type NegoTab = 'encours' | 'relancer' | 'accord';

export function NegoList({ rows, tab, settings }: { rows: Lead[]; tab: NegoTab; settings: Settings }) {
  return (
    <ul className="ldf-simple">
      {rows.map((l) => (
        <NegoRow key={l.id} l={l} tab={tab} settings={settings} />
      ))}
    </ul>
  );
}

function NegoRow({ l, tab, settings }: { l: Lead; tab: NegoTab; settings: Settings }) {
  const { t } = useTranslation();
  const { session } = useSession();
  const [sheet, setSheet] = useState<'nego' | 'accord' | 'pay' | 'ask' | 'lose' | null>(null);
  const close = rightOn('act:pipeline.close');
  const cash = rightOn('act:pipeline.paid');
  const gap = l.paySaid === 'paid' && !l.paidAt;
  // « Il a payé » with nothing marked: the boutique's owners settle it
  const settle = !gap || (!!session && isShopOwner(session));
  const agreed = tab === 'accord';
  const late = agreed ? !!l.payOn && algiersParts(l.payOn).date < today() : !!l.callAt && Date.parse(l.callAt) <= Date.now();
  // the pay day came and nothing is marked, or (no agreement yet) 2 days since the RDV with nothing asked: ask; a gap:
  // the owners answer it here
  const payDay = agreed && !!l.payOn && algiersParts(l.payOn).date <= today();
  const check = !agreed && l.payCheckDue;
  const ask = payDay || gap || check;
  return (
    <li className={`ldf-nrow ${gap ? 'gap' : ''}`}>
      <div className="ldf-sid">
        <b dir="auto">{l.name}</b>
        <span className="ldf-sub">
          <span className="ltr">{phoneShown(l.phone)}</span>
          {l.cameAt ? ` · ${t('leadsflow.nego.came', { when: dayMonth(l.cameAt) })}` : ''}
        </span>
      </div>
      <div className="ldf-nmid">
        <OfferLine l={l} />
        <span className="ldf-nobj">
          {l.objection ? <span className="ldf-st waiting">{t(`leadsflow.nego.obj.${l.objection}`)}</span> : null}
          {l.note ? (
            <span className="ldf-sub ldf-nnote" dir="auto">
              « {l.note} »
            </span>
          ) : null}
        </span>
      </div>
      <div className="ldf-nwhen">
        {gap ? (
          <span className="ldf-st gap">{t('leadsflow.venus.gap')}</span>
        ) : agreed ? (
          l.payOn ? (
            <span className={`ldf-st ${late ? 'absent' : 'came'}`}>{late ? t('leadsflow.nego.payLate', { day: dayName(l.payOn).toLowerCase() }) : t('leadsflow.nego.payOnX', { day: dayName(l.payOn).toLowerCase() })}</span>
          ) : null
        ) : l.callAt ? (
          <span className={`ldf-st ${late ? 'absent' : 'waiting'}`}>{late ? t('leadsflow.nego.followLate', { when: when(l.callAt) }) : t('leadsflow.nego.followAt', { when: when(l.callAt) })}</span>
        ) : (
          <span className="ldf-st shut">{t('leadsflow.nego.noFollow')}</span>
        )}
        {check && !gap ? <span className="ldf-st waiting">{t('leadsflow.venus.due')}</span> : null}
      </div>
      <div className="ldf-sacts">
        <CallLink l={l} onOpen={() => undefined} small label={false} />
        {agreed && cash && (
          <button type="button" className="btn small primary" onClick={() => setSheet('pay')}>
            <Icon name="wallet" />
            <span className="ldf-call-l">{t('leadsflow.door.paid')}</span>
          </button>
        )}
        {ask && close && settle && (
          <button type="button" className={`btn small ${check ? '' : 'ldf-go'}`} onClick={() => setSheet('ask')} aria-label={t('leadsflow.venus.ask')}>
            <Icon name="help" />
            <span className="ldf-call-l">{t('leadsflow.venus.ask')}</span>
          </button>
        )}
        {close && settle && (
          <button type="button" className="btn small" onClick={() => setSheet('nego')} aria-label={t('leadsflow.nego.editX', { name: l.name })}>
            <Icon name="pencil" />
            <span className="ldf-call-l">{t('leadsflow.nego.edit')}</span>
          </button>
        )}
        {!agreed && close && settle && (
          <button type="button" className="btn small primary" onClick={() => setSheet('accord')} disabled={!l.offer}>
            <Icon name="check" />
            <span className="ldf-call-l">{t('leadsflow.nego.accord')}</span>
          </button>
        )}
        {close && settle && (
          <button type="button" className="btn small" onClick={() => setSheet('lose')} aria-label={t('leadsflow.act.lose')}>
            <span className="ldf-call-l">{t('leadsflow.act.lose')}</span>
            <Icon name="x" />
          </button>
        )}
      </div>
      {sheet === 'nego' && <NegoSheet l={l} settings={settings} onClose={() => setSheet(null)} />}
      {sheet === 'accord' && <AccordSheet l={l} onClose={() => setSheet(null)} />}
      {sheet === 'pay' && <PaidSheet l={l} onClose={() => setSheet(null)} />}
      {sheet === 'ask' && <AskPaidSheet l={l} onClose={() => setSheet(null)} />}
      {sheet === 'lose' && <ReasonSheet l={l} kind="lose" onClose={() => setSheet(null)} />}
    </li>
  );
}

/** Négociation › Réglages (the owners): the most a closer may take off, the most parts. */
export function NegoSettings({ settings }: { settings: Settings }) {
  const { t } = useTranslation();
  const save = useAction('pipeline.negoSave', { success: t('leadsflow.negoSet.saved') });
  const [max, setMax] = useState(String(settings.nego.maxDiscount));
  const [parts, setParts] = useState(settings.nego.maxParts);
  const off = amountOf(max);
  const changed = off !== settings.nego.maxDiscount || parts !== settings.nego.maxParts;
  return (
    <div className="ldf-set">
      <section className="ldf-set-card">
        <h2>{t('leadsflow.negoSet.offTitle')}</h2>
        <p className="ldf-set-help">{t('leadsflow.negoSet.offHelp')}</p>
        <label className="field ldf-short">
          <span className="lab">{t('leadsflow.negoSet.off')}</span>
          <input inputMode="numeric" value={max} onChange={(e) => setMax(e.target.value)} placeholder="0" />
        </label>
      </section>
      <section className="ldf-set-card">
        <h2>{t('leadsflow.negoSet.partsTitle')}</h2>
        <p className="ldf-set-help">{t('leadsflow.negoSet.partsHelp')}</p>
        <div className="ldf-chips ldf-wrap" role="radiogroup" aria-label={t('leadsflow.negoSet.partsTitle')}>
          {Array.from({ length: LEADS_LIMITS.maxParts }, (_, k) => k + 1).map((n) => (
            <button key={n} type="button" role="radio" aria-checked={parts === n} className={`ldf-chip ${parts === n ? 'on' : ''}`} onClick={() => setParts(n)}>
              {n === 1 ? t('leadsflow.negoSet.once') : t('leadsflow.nego.partsN', { count: n })}
            </button>
          ))}
        </div>
      </section>
      <div className="ldf-set-foot">
        <button type="button" className="btn primary" disabled={!changed || save.isPending} onClick={() => save.mutate({ maxDiscount: off, maxParts: parts })}>
          {t('leadsflow.negoSet.save')}
        </button>
      </div>
    </div>
  );
}
