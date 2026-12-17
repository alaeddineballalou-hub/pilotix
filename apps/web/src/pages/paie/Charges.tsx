// Paie et tarifs › Charges (an agency; the owner, 9–10 Dec 2026: « the director take salaire + 30 % from net profit
// after all charge », then every cost on its own line: « frais agent, agent manager, his salary director and
// everything »). The month's charges the admin types (rent, internet…), then the month's net profit line by line and
// the Directeur's share. Every number comes from the server (core: modules/agencyprofit.ts › management.netProfit).
import { PLAN_LIMITS } from '@pilotix/shared';
import { FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Out } from '../../lib/backend';
import { da, dateOnly } from '../../lib/format';
import { useAction, useRpc } from '../../lib/query';
import { ErrorBox, Icon, Loading } from '../../ui/kit';
import { ConfirmButton } from '../admin/bits';
import { inMarketer } from '../../lib/features';
import { addMonth, monthLabel } from '../agency/parts';

type Net = Out<'management.netProfit'>;
type Group = Net['groups'][number];
type GroupKey = Group['key'];
/** The two blocks of costs, in the order of the owner's picture (10 Dec 2026). */
const AGENTS: GroupKey[] = ['sponsor', 'confirmation', 'suivi', 'sav', 'bonus', 'other'];
const CHEFS: GroupKey[] = ['superviseur', 'client_manager', 'directeur'];
/** A marketing agency's (17 Dec 2026): its Agent sponsors, no confirmation, suivi, SAV or agents' bonus lines. */
const MK_AGENTS: GroupKey[] = ['sponsor', 'other'];
/** A line's name (a marketing agency's own words where it has them: « Superviseurs »). */
const groupName = (t: (k: string) => string, k: GroupKey) => t(inMarketer() && k === 'superviseur' ? 'paie.mk.charges.superviseur' : `paie.charges.net.group.${k}`);
const SUGGEST = ['loyer', 'electricite', 'internet', 'credit', 'materiel', 'transport'] as const;

/** This month, Algiers time (the server says which months exist: it refuses one not begun). */
function monthNow() {
  const d = new Date(Date.now() + 3_600_000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}
/** « 1er janvier » : the 1st of the month after `ym`, when its share joins the Directeur's pay. */
function firstOfNext(ym: string, lang: string) {
  const [y, m] = addMonth(ym, 1).split('-').map(Number);
  const d = new Intl.DateTimeFormat(lang === 'ar' ? 'ar-DZ-u-nu-latn' : lang, { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(Date.UTC(y, m - 1, 1));
  return lang === 'fr' ? d.replace(/^1 /, '1er ') : d;
}
/** A cost: « − 100 000 DA » (a correction can make it money back: « + 5 000 DA ») */
const minus = (v: number) => (v > 0 ? `− ${da(v)}` : v < 0 ? `+ ${da(-v)}` : da(0));
const signed = (v: number) => (v < 0 ? `− ${da(-v)}` : da(v));

export function Charges() {
  const { t, i18n } = useTranslation();
  const now = monthNow();
  const [month, setMonth] = useState(now);
  const q = useRpc('management.netProfit', { month });
  const months = Array.from({ length: 12 }, (_, i) => addMonth(now, -i));
  return (
    <div className="pch">
      <label className="pch-month">
        <span>{t('paie.charges.month')}</span>
        <select value={month} onChange={(e) => setMonth(e.target.value)}>
          {months.map((m) => (
            <option key={m} value={m}>
              {monthLabel(m, i18n.language)}
            </option>
          ))}
        </select>
      </label>
      {q.error ? (
        <ErrorBox error={q.error} onRetry={() => q.refetch()} />
      ) : !q.data ? (
        <Loading />
      ) : (
        <div className="pch-grid">
          <ChargesCard net={q.data} />
          <NetCard net={q.data} />
        </div>
      )}
    </div>
  );
}

/** The month's charges: add one (a word, an amount, a note), remove one; locked once the Directeur's share is paid. */
function ChargesCard({ net }: { net: Net }) {
  const { t } = useTranslation();
  const L = (k: string, o?: Record<string, unknown>) => t(`paie.charges.${k}`, o);
  const [label, setLabel] = useState('');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const add = useAction('management.chargeAdd', {
    success: L('added'),
    onDone: () => {
      setLabel('');
      setAmount('');
      setNote('');
    },
  });
  const del = useAction('management.chargeDelete', { success: L('removed') });
  const amt = Math.round(Number(amount));
  const ok = label.trim().length > 0 && Number.isFinite(amt) && amt >= 1 && amt <= PLAN_LIMITS.amountMax;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (ok && !add.isPending) add.mutate({ month: net.month, label: label.trim(), amount: amt, note: note.trim() || null });
  };
  return (
    <section className="card pch-card">
      <div className="pch-head">
        <h3>{L('title')}</h3>
        <b className="num ltr">{da(net.chargesTotal)}</b>
      </div>
      <p className="muted small">{L('help')}</p>
      {net.locked ? (
        <p className="agx-note warn pch-locked">
          <Icon name="lock" /> {L('locked')}
        </p>
      ) : (
        <form className="pch-add" onSubmit={submit}>
          <label className="field pch-what">
            <span className="lab">{L('label')}</span>
            <input maxLength={80} value={label} placeholder={L('labelPh')} onChange={(e) => setLabel(e.target.value)} />
          </label>
          <div className="pch-sugg" role="group" aria-label={L('label')}>
            {SUGGEST.map((k) => {
              const word = L(`suggest.${k}`);
              return (
                <button key={k} type="button" className={`chip${label.trim() === word ? ' on' : ''}`} onClick={() => setLabel(word)}>
                  {word}
                </button>
              );
            })}
          </div>
          <label className="field pch-amount">
            <span className="lab">{L('amount')}</span>
            <input type="number" inputMode="numeric" min={1} max={PLAN_LIMITS.amountMax} value={amount} onChange={(e) => setAmount(e.target.value)} />
          </label>
          <label className="field pch-note">
            <span className="lab">{L('note')}</span>
            <input maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          <button type="submit" className="btn primary pch-go" disabled={!ok || add.isPending}>
            <Icon name="plus" /> {L('add')}
          </button>
        </form>
      )}
      {net.charges.length === 0 ? (
        <p className="muted small pch-empty">{L('none')}</p>
      ) : (
        <ul className="pch-list">
          {net.charges.map((c) => (
            <li key={c.id}>
              <span className="pch-li-tx">
                <b>{c.label}</b>
                {c.note && <span className="muted small">{c.note}</span>}
                <span className="muted small">{L('by', { name: c.by ?? '—', d: dateOnly(c.at) })}</span>
              </span>
              <b className="num ltr">{da(c.amount)}</b>
              {!net.locked && (
                <ConfirmButton className="icon-btn pch-del" question={L('removeSure')} disabled={del.isPending} onConfirm={() => del.mutate({ id: c.id })}>
                  <Icon name="trash" />
                  <span className="sr-only">{L('remove')}</span>
                </ConfirmButton>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The month's net profit, each cost on its own line (tap a line: who), then the Directeur's share. */
function NetCard({ net }: { net: Net }) {
  const { t, i18n } = useTranslation();
  const L = (k: string, o?: Record<string, unknown>) => t(`paie.charges.net.${k}`, o);
  const S = (k: string, o?: Record<string, unknown>) => t(`paie.charges.share.${k}`, o);
  const by = new Map(net.groups.map((g) => [g.key, g]));
  const block = (keys: GroupKey[]) => keys.map((k) => by.get(k)).filter((g): g is Group => !!g && (g.key !== 'other' || g.amount !== 0));
  const agents = block(inMarketer() ? MK_AGENTS : AGENTS);
  const chefs = block(CHEFS);
  const sum = (gs: Group[]) => gs.reduce((n, g) => n + g.amount, 0);
  // the loss of the months before (the Directeur's: one per agency); the profit his % applies to
  const share = net.shares[0];
  const carried = share?.carried ?? 0;
  const result = net.net - carried;
  const month = monthLabel(net.month, i18n.language);
  const first = firstOfNext(net.month, i18n.language);
  return (
    <section className="card pch-card pch-net">
      <div className="pch-head">
        <h3>{L('title', { month })}</h3>
      </div>
      {net.running && <p className="agx-note pch-running">{L('running')}</p>}
      <ul className="pch-lines">
        <li className="pch-sec pch-in">
          <details>
            <summary>
              <span>
                <Chev />
                {L('received')}
                <small className="muted">{L('receivedHelp')}</small>
              </span>
              <b className="num ltr">{`+ ${da(net.received)}`}</b>
            </summary>
            {net.bills.length ? (
              <ul className="pch-who">
                {net.bills.map((b, i) => (
                  <li key={`${b.store}-${i}`}>
                    <span>{b.store}</span>
                    <span className="num ltr">{da(b.amount)}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted small pch-who-none">{L('noBills')}</p>
            )}
          </details>
        </li>
        <Block title={L('agents')} groups={agents} total={sum(agents)} />
        <Block title={L('chefs')} groups={chefs} total={sum(chefs)} />
        <li className="pch-sec">
          <details>
            <summary>
              <span>
                <Chev />
                {L('charges')}
              </span>
              <b className="num ltr">{minus(net.chargesTotal)}</b>
            </summary>
            {net.charges.length ? (
              <ul className="pch-who">
                {net.charges.map((c) => (
                  <li key={c.id}>
                    <span>{c.label}</span>
                    <span className="num ltr">{minus(c.amount)}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted small pch-who-none">{t('paie.charges.none')}</p>
            )}
          </details>
        </li>
        {carried > 0 && (
          <>
            <li className="pch-sub">
              <span>{L('monthResult')}</span>
              <b className="num ltr">{signed(net.net)}</b>
            </li>
            <li className="pch-sec pch-carried">
              <span>
                {L('carried')}
                <small className="muted">{L('carriedHelp')}</small>
              </span>
              <b className="num ltr">{minus(carried)}</b>
            </li>
          </>
        )}
        <li className={`pch-result${result < 0 ? ' neg' : ''}`}>
          <span>= {result < 0 ? L('loss') : L('result')}</span>
          <b className="num ltr">{signed(result)}</b>
        </li>
      </ul>
      {result < 0 && <p className="agx-note warn">{L('lossNote', { v: da(-result) })}</p>}
      {net.paidNet !== null && <p className="agx-note">{L('paidNet', { v: signed(net.paidNet) })}</p>}
      {net.shares.length ? (
        net.shares.map((s) => (
          <div key={s.id} className={`pch-share${s.amount > 0 ? '' : ' zero'}`}>
            <div className="pch-share-tx">
              <span className="pch-share-l">{S('title', { name: s.name })}</span>
              <small>{s.amount > 0 ? S('of', { rate: s.rate, v: da(s.base) }) : S('zero')}</small>
              {s.amount > 0 && <small>{net.locked ? S('paid') : net.running ? S('running', { d: first }) : S('past', { d: first })}</small>}
            </div>
            <b className="num ltr pch-share-v">{da(s.amount)}</b>
          </div>
        ))
      ) : net.planned ? (
        <p className="agx-note pch-noshare">{S('notYet')}</p>
      ) : (
        <div className="agx-note pch-noshare">
          <span>{S('none')}</span>
          <a className="btn small" href="#/paie/modeles">
            {S('open')}
          </a>
        </div>
      )}
    </section>
  );
}

/** › on a line that opens (⌄ once open; ‹ in Arabic) */
const Chev = () => <Icon name="chevr" className="pch-chev" />;

/** « Frais des agents » or « Les chefs »: the block's total, then one line per job (tap: who). */
function Block({ title, groups, total }: { title: string; groups: Group[]; total: number }) {
  const { t } = useTranslation();
  return (
    <li className="pch-sec">
      <div className="pch-sec-h">
        <span>{title}</span>
        <b className="num ltr">{minus(total)}</b>
      </div>
      <ul className="pch-groups">
        {groups.map((g) => (
          <li key={g.key} className={g.amount ? undefined : 'pch-nil'}>
            {g.people.length ? (
              <details>
                <summary>
                  <span>
                    <Chev />
                    {groupName(t, g.key)} <small className="muted ltr">· {g.people.length}</small>
                  </span>
                  <span className="num ltr">{minus(g.amount)}</span>
                </summary>
                <ul className="pch-who">
                  {g.people.map((p) => (
                    <li key={p.id}>
                      <span>{p.name}</span>
                      <span className="num ltr">{minus(p.amount)}</span>
                    </li>
                  ))}
                </ul>
              </details>
            ) : (
              <div className="pch-g-row">
                <span>{groupName(t, g.key)}</span>
                <span className="num ltr">{minus(0)}</span>
              </div>
            )}
          </li>
        ))}
      </ul>
    </li>
  );
}
