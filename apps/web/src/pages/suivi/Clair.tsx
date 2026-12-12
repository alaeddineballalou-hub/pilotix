// Suivi · « Clair » (the owner's design 1, 25 Nov 2026): the four lists of the alert bar — Nouvelles alertes, En cours,
// Résolu, Swap — one line per parcel with its company's small icon, the company's status in colour (a tap opens the
// history), three counters on top that are filters too, buttons only when there is something to do, and the alert
// opened like Confirmation's order: « Statut » (Pas de réponse, Occupé, Rappel, Client annule), « Relivrer », and beside
// it « Réclamation » and « Modifier » (the owner, 30 Nov 2026: « put it beside Relivrer, not inside »). En cours shows the tries like Confirmation (dots, then what comes next); « Relivrer » puts the parcel
// back on the road (out of En cours), Résolu fills itself when the company delivers (no button), a cancelled parcel is
// in Annulés (with « Swap »).
import type { Order } from '@pilotix/shared';
import { Fragment, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { callWhen, da, when, wilayaName } from '../../lib/format';
import { useRpc } from '../../lib/query';
import { AgencyChip, Empty, Icon, RemovableChip } from '../../ui/kit';
import { toast } from '../../ui/toast';
import { useAgentName } from '../../lib/agentName';
import { AssignOptions, type AssignTo } from '../../ui/assignOptions';
import { Sheet } from '../../ui/Sheet';
import { AskCall, AskMsg, HistoryButton } from '../confirmation/History';
import { AgentTag, ManagerTag, ToGiveTag } from '../confirmation/PhoneList';
import { rpc } from '../../lib/backend';
import { useQueryClient } from '@tanstack/react-query';
import { LastCallCell } from '../../ui/LastCallCell';
import { eventText } from '../orders/OrderCard';
import { AlertTodo, CoBadge, Journey, OfficeBox, tipKey, type PExtra } from './PhoneSuivi';
import { namesOf, trackOf, variantsOf } from '../../lib/items';
import { ModifyMenu } from './ModifyMenu';
import { OrderNotes } from '../orders/OrderNotes';
import { SwapInZr } from './SwapZrSpace';
import './clair.css';

// erreurs: the problems to fix on their own (« Quand une alerte commence », the owner, 26 Nov 2026), drawn like the new alerts
// held: « Bloqué » (the owner, 2 Dec 2026) — « Livré mais annulé » réclamation open at ZR, no swap until ZR ends it
export const CLAIR_TABS = ['alertes_new', 'alertes_encours', 'erreurs', 'resolus', 'swap', 'annules', 'held'] as const;
export type ClairTab = (typeof CLAIR_TABS)[number];
export const isClairTab = (t: string): t is ClairTab => (CLAIR_TABS as readonly string[]).includes(t);
/** the three counters of each list, in order ('all': the whole list) */
export const CLAIR_BUCKETS: Record<ClairTab, readonly string[]> = {
  alertes_new: ['late', 'soon', 'ok'],
  alertes_encours: ['call', 'later', 'zr'],
  erreurs: ['late', 'soon', 'ok'],
  resolus: ['reclamation', 'swap', 'all'],
  // Suivi › Swap (the owner, 3 Dec 2026, choice 1 « Compteurs »): an order waits for it / none yet — the reason is on
  // the line (the customer cancelled / never answered the team's calls)
  swap: ['swappable', 'nomatch', 'all'],
  annules: ['client', 'zr', 'all'],
  // Bloqué: waiting for ZR's answer, more than 48 h without one
  held: ['wait', 'late', 'all'],
};
const TONE: Record<ClairTab, Record<string, string>> = {
  alertes_new: { late: 'late', soon: 'soon', ok: 'ok' },
  alertes_encours: { call: 'late', later: 'soon', zr: 'off' },
  erreurs: { late: 'late', soon: 'soon', ok: 'ok' },
  resolus: { reclamation: 'soon', swap: 'navy', all: 'off' },
  swap: { swappable: 'ok', nomatch: 'soon', all: 'off' },
  annules: { client: 'late', zr: 'late', all: 'off' },
  held: { wait: 'soon', late: 'late', all: 'off' },
};

export type ClairX = PExtra & {
  last?: { key: 'no_answer' | 'busy' | 'called' | 'callback' | 'relivrer' | 'claim' | 'lost'; at: string; note: string | null } | null;
  callbackAt?: string | null;
  savedBy?: string | null;
  cancelBy?: 'client' | 'zr' | null;
  backWhy?: string | null;
  bucket?: string;
  /** Suivi › Swap: the confirmed orders at the depot that could take the parcel */
  waiting?: number;
  /** Suivi › Swap: the order it goes to (« Swappable »: one order for one parcel); null: none now (« En attente de match ») */
  match?: { id: number; ref: string } | null;
  /** Suivi › Swap: why it can be swapped — the team sent it (« Envoyer au Swap », its reason in swapNote), the customer
   *  cancelled, or never answered the team's calls */
  swapWhy?: 'asked' | 'client' | 'calls';
  swapNote?: string | null;
  /** Suivi › Bloqué: its open « Livré mais annulé » réclamation (number, sent, ZR's state and answer, late after 48 h) */
  held?: { id: number; ref: string; sentAt: string | null; status: string | null; answer: string | null; late: boolean } | null;
};
export type ClairRow = Order & { seller?: { id: number; name: string }; extra?: ClairX | null };
/** A line's details: its own on a line of « Tous les vendeurs » (order numbers repeat from one seller to another). */
export const clairX = (o: ClairRow, extra: Record<number, ClairX>): ClairX | undefined => (o.seller ? (o.extra ?? undefined) : extra[o.id]);
export type StatusKey = 'no_answer' | 'busy' | 'callback';

/** The three counters over a list: a tap shows only those parcels, a second tap (or « Tous ») all of them. */
export function ClairCounters({ tab, counts, value, onPick }: { tab: ClairTab; counts?: Record<string, number> | null; value: string | null; onPick: (k: string | null) => void }) {
  const { t } = useTranslation();
  return (
    <div className="svk" role="group" aria-label={t('suivi.clair.counters')}>
      {CLAIR_BUCKETS[tab].map((k) => {
        const on = value === k || (k === 'all' && !value);
        return (
          <button key={k} type="button" className={`svk-c t-${TONE[tab][k]}${on && value ? ' on' : ''}`} aria-pressed={!!value && value === k} onClick={() => onPick(k === 'all' || value === k ? null : k)}>
            <b className="ltr">{counts ? counts[k] ?? 0 : '—'}</b>
            <small>{t(`suivi.clair.k.${tab}.${k}`)}</small>
          </button>
        );
      })}
    </div>
  );
}

/** The company's words in colour: blue on its way, orange postponed, red a real problem. */
export function zrTone(text: string | null): 'blue' | 'orange' | 'red' {
  const r = (text ?? '').toLowerCase();
  if (/report|demain|nouvelle date|programm/.test(r)) return 'orange';
  if (/erron|faux|fausse|incorrect|invalide|mauvais|injoign|r[ée]pond|absent|refus|annul|ferm|[ée]teint|introuvable|desservi|probl|endommag|perdu|retour|wrong|cancel/.test(r)) return 'red';
  return 'blue';
}

/** « ● Numéro erroné »: the company's status, a tap opens the parcel's history (company and Pilotix, newest first). */
export function ZrStatus({ o, text }: { o: Order; text: string | null }) {
  const { t } = useTranslation();
  const v = text || t('suivi.clair.noNews');
  return (
    <HistoryButton orderId={o.id} refLabel={o.ref} className={`svc-zr z-${zrTone(text)}`} title={t('suivi.clair.histOf', { ref: o.ref })}>
      <i aria-hidden="true" />
      <span>{v}</span>
      <Icon name="history" />
    </HistoryButton>
  );
}

/** The company's words with its name in front, once (« ZR : Commande annulée », never « ZR Express : ZR Express : … »). */
function coSays(t: (k: string, o?: Record<string, unknown>) => string, o: Order, v: string) {
  const co = o.companyName || o.livreurName || t('suivi.zr');
  return /^[A-Za-zÀ-ÿ]{2,12}\s?:/.test(v) || v.toLowerCase().startsWith(co.toLowerCase()) ? v : t('suivi.clair.zrSays', { co, v });
}

/** Nothing in the tab; « Résolu » still says how it fills (the owner: nothing to do there). */
function ClairEmpty({ tab }: { tab: ClairTab }) {
  const { t } = useTranslation();
  return (
    <>
      <Empty>{t(`suivi.clair.empty.${tab}`)}</Empty>
      {tab === 'resolus' && (
        <p className="svc-note">
          <Icon name="info" /> {t('suivi.clair.resolvedNote')}
        </p>
      )}
    </>
  );
}

/** The calls on an alert in dots, then « 2/6 » (Préférences › Appels du Suivi). */
export function CallDots({ tr }: { tr?: { done: number; need: number } | null }) {
  const { t } = useTranslation();
  if (!tr) return <span className="muted">—</span>;
  return (
    <span className="svc-dots" title={t('suivi.tries.count', { done: tr.done, need: tr.need })}>
      {Array.from({ length: tr.need }, (_, k) => (
        <i key={k} className={k < tr.done ? 'on' : ''} />
      ))}
      <small className="ltr">
        {tr.done}/{tr.need}
      </small>
    </span>
  );
}

const fmtMin = (t: (k: string, o?: any) => string, m: number) => (m >= 60 ? t('suivi.clock.h', { h: Math.floor(m / 60), m: String(Math.round(m % 60)).padStart(2, '0') }) : t('suivi.clock.m', { m: Math.max(1, Math.round(m)) }));
/** « +2 h 02 » late (red), « 23 min » left: the alert's clock in working time. */
function ClockText({ x }: { x?: ClairX }) {
  const { t } = useTranslation();
  const c = x?.clock;
  if (!c) return <span className="muted">—</span>;
  const m = Math.abs(c.left);
  // dir auto, not ltr: Arabic « 52 سا 54 » keeps its order (ltr showed « 52 54 سا »)
  return (
    <b className={`svc-clk ${c.state}`} dir="auto">
      {c.state === 'late' ? `+${fmtMin(t, m)}` : fmtMin(t, m)}
    </b>
  );
}
/** Résolu › « Livré »: « 10:12 » today, « Hier », else « 23/11 ». */
function deliveredText(t: (k: string) => string, iso: string | null | undefined) {
  if (!iso) return '—';
  const d = new Date(iso);
  const today = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  if (d.toDateString() === today.toDateString()) return `${p(d.getHours())}:${p(d.getMinutes())}`;
  const y = new Date(today);
  y.setDate(y.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return t('suivi.clair.yesterday');
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}`;
}

/**
 * En cours › « Statut interne » (the owner, 25 Nov 2026: like Confirmation's « Tentatives »): the calls as dots and
 * « 2/6 », then what comes next under them — « Rappel 16:00 » (red once its time passed: to call now), « Pas de
 * réponse », « Occupé », « Réclamation envoyée ».
 */
export function TriesCell({ x }: { x?: ClairX }) {
  const { t } = useTranslation();
  const l = x?.last;
  let chip: ReactNode = null;
  if (l?.key === 'callback' && x?.callbackAt) {
    const late = Date.parse(x.callbackAt) <= Date.now();
    chip = (
      <span className={`svc-next ${late ? 'late' : 'soon'}`} title={late ? t('suivi.clair.next.late') : when(x.callbackAt)}>
        {t('suivi.clair.next.callback', { when: callWhen(x.callbackAt) })}
      </span>
    );
  } else if (l) chip = <span className={`svc-next ${l.key === 'claim' ? 'info' : 'off'}`}>{t(`suivi.clair.last.${l.key}`)}</span>;
  return (
    <span className="svc-tries">
      <CallDots tr={x?.tries} />
      {chip}
    </span>
  );
}

/** What the company asks to fix (a wrong number, a wrong commune): the third button of a line. */
/** How a list is drawn: an error of Erreurs like a new alert (its fix button, its clock). */
export const drawnAs = (tab: ClairTab): ClairTab => (tab === 'erreurs' ? 'alertes_new' : tab);

/** « Attribuer » (the owner, 26 Nov 2026: like Confirmation's): a manager ticks alerts to give them to a suivi agent;
 *  the line shows its agent, with ✕ to take it back. */
export interface ClairPick {
  picked: ReadonlySet<string>;
  toggle: (o: ClairRow) => void;
  all: (on: boolean) => void;
  removeAgent?: (o: ClairRow) => void;
  /** ✕ on the agent manager: empties his box (the owner, 10 Dec 2026: two assignments) */
  removeManager?: (o: ClairRow) => void;
}
export const clairKey = (o: ClairRow) => `${o.seller?.id ?? 0}:${o.id}`;

/** The fix button on a new alert's line: « Corriger le n° ». No « Corriger la commune » any more: « Commune erronée » is
 *  no alert, the company fixes it alone (the owner, 2 Dec 2026: « remove comune eronme and everything related to it from
 *  suivi »). */
export function fixOf(reason: string | null): 'number' | null {
  return tipKey(reason) === 'number' ? 'number' : null;
}

export interface ClairHandlers {
  onOpen: (o: ClairRow) => void;
  onSwap: (o: ClairRow) => void;
  canSwap: (o: ClairRow) => boolean;
  canWork: (o: ClairRow) => boolean;
}

/** Where the parcel goes, on every card and line: « Commune, Wilaya » (the owner, 1 Dec 2026: « the card should show
 *  commune and wilaya »); a bureau says so first. No red commune any more (the owner, 2 Dec 2026: « Commune erronée »
 *  is no alert). */
export function Place({ o }: { o: ClairRow }) {
  const { t } = useTranslation();
  const c = o.commune?.trim() ?? '';
  const w = o.wilayaId ? wilayaName(o.wilayaId) : '';
  if (!c && !w) return null;
  const desk = o.isStopdesk ? t('suivi.courier.desk') : '';
  return (
    <span className="svc-place" title={[desk, [c, w].filter(Boolean).join(', '), o.address].filter(Boolean).join(' · ')}>
      <Icon name="mappin" />
      <span dir="auto">
        {desk && `${desk} · `}
        {c && <span>{c}</span>}
        {c && w ? ', ' : ''}
        {w}
      </span>
    </span>
  );
}

/** Call and WhatsApp, round (they ask how, like Confirmation; a call is written on the order). */
export function CallMsg({ o }: { o: ClairRow }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  if (o.phoneHidden) return null;
  return (
    <span className="svc-cm" onClick={(e) => e.stopPropagation()}>
      <AskCall phone={o.phone} className="svc-ib call" label={`${t('suivi.act.call')} ${o.customerName} ${o.phone}`} onCall={() => rpc('orders.logCall', { id: o.id }, o.seller?.id).then(() => qc.invalidateQueries(), () => {})}>
        <Icon name="phone" />
      </AskCall>
      <AskMsg order={o} ready={t('suivi.ph.waText', { nom: o.customerName, ref: o.ref })} className="svc-ib wa" label={`${t('suivi.ph.message')} ${o.phone}`}>
        <Icon name="message" />
      </AskMsg>
    </span>
  );
}

/** The table of the four lists (tablet, computer); a line opens under itself (`open` draws it). */
/** The table can be wider than the screen (it scrolls sideways): the alert opened under a line keeps to the part that
 *  shows, so its right side — the price — is never cut (it was hidden at 1440 px, 30 Nov 2026). */
function useVisibleWidth() {
  // a callback ref: the table shows up after the list loads (an empty list draws no table)
  const ro = useRef<ResizeObserver | null>(null);
  return useCallback((el: HTMLDivElement | null) => {
    ro.current?.disconnect();
    ro.current = null;
    if (!el) return;
    const set = () => el.style.setProperty('--svc-vis', `${el.clientWidth}px`);
    set();
    if (typeof ResizeObserver === 'undefined') return;
    ro.current = new ResizeObserver(set);
    ro.current.observe(el);
  }, []);
}

/** Bloqué: how long its réclamation waits (« 3 h », « 2 j »), from when it was sent. */
function heldAge(t: (k: string, o?: Record<string, unknown>) => string, at: string | null): string {
  const ms = at ? Date.now() - Date.parse(at) : NaN;
  if (!Number.isFinite(ms) || ms < 0) return '—';
  const h = Math.floor(ms / 3_600_000);
  // under an hour: its minutes (« 1 h » just after sending said an hour had passed)
  if (h < 1) return t('suivi.clair.heldMinutes', { n: Math.max(1, Math.floor(ms / 60_000)) });
  return h < 24 ? t('suivi.clair.heldHours', { n: h }) : t('suivi.clair.heldDays', { n: Math.floor(h / 24) });
}

/** Bloqué: the « Livré mais annulé » réclamation — its number, ZR's category, and ZR's state or last answer. */
function HeldClaim({ x }: { x?: ClairX }) {
  const { t } = useTranslation();
  const c = x?.held;
  if (!c) return <span className="muted">—</span>;
  return (
    <span className="svc-hc">
      <span>
        <b className="ltr">{c.ref}</b> · {t('suivi.clair.heldCat')}
      </span>
      <small dir="auto">{c.answer || c.status || t('suivi.clair.heldNoAnswer')}</small>
    </span>
  );
}

/** Bloqué: no swap until ZR ends the réclamation (the owner, 2 Dec 2026). */
function HeldLock() {
  const { t } = useTranslation();
  return (
    <span className="svc-lock">
      <Icon name="lock" /> {t('suivi.clair.heldLock')}
    </span>
  );
}

export function ClairTable({ tab, rows, extra, reasonOf, openKey, open, h, pick }: { tab: ClairTab; rows: ClairRow[]; extra: Record<number, ClairX>; reasonOf: (o: Order, x?: ClairX) => string | null; openKey: string | null; open: (o: ClairRow) => ReactNode; h: ClairHandlers; pick?: ClairPick }) {
  const wrap = useVisibleWidth();
  const { t } = useTranslation();
  const who = useAgentName();
  if (!rows.length) return <ClairEmpty tab={tab} />;
  const key = (o: ClairRow) => `${o.seller?.id ?? 0}:${o.id}`;
  // an error (Erreurs) is drawn like a new alert: its fix button, its clock
  const v = drawnAs(tab);
  // a manager's alert lists: « Agent manager » then « Agent suivi », right after the customer (the owner's design 1,
  // 9 Dec 2026: « the same for alerts », then « 2 »: columns as in Confirmation, the table scrolls sideways when the
  // screen is short) — they take the place of the names under the customer
  const twoCols = !!pick && (v === 'alertes_new' || tab === 'alertes_encours');
  const whoCols = twoCols ? [{ k: 'mgr', l: t('suivi.col.fmanager') }, { k: 'fag', l: t('suivi.col.fagent') }] : [];
  const cols: { k: string; l: string; cls?: string }[] =
    v === 'alertes_new'
      ? // (no « Wilaya » column: « Commune, Wilaya » is under the customer on every list, the owner, 1 Dec 2026)
        [{ k: 'order', l: t('suivi.clair.trackCol') }, { k: 'client', l: t('suivi.col.client') }, ...whoCols, { k: 'product', l: t('suivi.col.products'), cls: 'svc-hide-tb' }, { k: 'amount', l: t('suivi.clair.amount'), cls: 'num svc-hide-tb' }, { k: 'zr', l: t('suivi.clair.zr') }, { k: 'time', l: t('suivi.clair.time'), cls: 'num' }, { k: 'since', l: t('confirmation.col.time') }, { k: 'act', l: '' }]
      : tab === 'alertes_encours'
        ? [{ k: 'order', l: t('suivi.clair.trackCol') }, { k: 'client', l: t('suivi.col.client') }, ...whoCols, { k: 'zr', l: t('suivi.clair.zr') }, { k: 'tries', l: t('suivi.clair.triesCol') }, { k: 'since', l: t('confirmation.col.time') }, { k: 'act', l: '' }]
        : tab === 'resolus'
          ? [{ k: 'order', l: t('suivi.clair.trackCol') }, { k: 'client', l: t('suivi.col.client') }, { k: 'product', l: t('suivi.col.products'), cls: 'svc-hide-tb' }, { k: 'amount', l: t('suivi.clair.amount'), cls: 'num' }, { k: 'delivered', l: t('suivi.clair.delivered') }, { k: 'saved', l: t('suivi.clair.savedBy') }, { k: 'problem', l: t('suivi.clair.problem'), cls: 'svc-hide-tb' }, { k: 'since', l: t('confirmation.col.time') }]
          : tab === 'swap'
            ? [{ k: 'order', l: t('suivi.clair.trackCol') }, { k: 'client', l: t('suivi.col.client') }, { k: 'product', l: t('suivi.col.products'), cls: 'svc-hide-tb' }, { k: 'amount', l: t('suivi.clair.amount'), cls: 'num svc-hide-tb' }, { k: 'swapwhy', l: t('suivi.clair.zr') }, { k: 'waiting', l: t('suivi.swapZr.matchCol') }, { k: 'since', l: t('confirmation.col.time') }, { k: 'act', l: '' }]
          : tab === 'held'
            ? // Bloqué (2 Dec 2026): its « Livré mais annulé » réclamation, how long it waits, and no swap
              [{ k: 'order', l: t('suivi.clair.trackCol') }, { k: 'client', l: t('suivi.col.client') }, { k: 'amount', l: t('suivi.clair.amount'), cls: 'num svc-hide-tb' }, { k: 'zr', l: t('suivi.clair.zr') }, { k: 'heldclaim', l: t('suivi.clair.heldClaim') }, { k: 'heldwait', l: t('suivi.clair.heldWait'), cls: 'num' }, { k: 'heldlock', l: '' }, { k: 'act', l: '' }]
          : [{ k: 'order', l: t('suivi.clair.trackCol') }, { k: 'client', l: t('suivi.col.client') }, { k: 'product', l: t('suivi.col.products'), cls: 'svc-hide-tb' }, { k: 'amount', l: t('suivi.clair.amount'), cls: 'num' }, { k: 'why', l: t('suivi.clair.why') }, { k: 'since', l: t('confirmation.col.time') }, { k: 'act', l: '' }];
  const opens = v === 'alertes_new' || v === 'alertes_encours' || tab === 'swap';
  const cell = (o: ClairRow, k: string): ReactNode => {
    const x = clairX(o, extra);
    const reason = reasonOf(o, x);
    switch (k) {
      case 'order':
        // the parcel's tracking (what ZR and its livreur know it by) and the customer's number, not the order's own number
        // (the owner, 1 Dec 2026: « in commande we put tracking, not commande, and the number of the client »); the
        // order's number in its tooltip and its history. « Tous les vendeurs », « Toutes les boutiques »: the seller after
        // the number, so the row keeps room for the ticks' column and its call buttons stay on the screen
        return (
          <span className="svc-ord">
            {opens && (
              <span className={`svc-chev${openKey === key(o) ? ' on' : ''}`} aria-hidden="true">
                <Icon name="chevron" />
              </span>
            )}
            <span className="svc-ord-s" title={o.ref}>
              <b className="ltr svc-trk">{trackOf(o) || o.ref}</b>
              <small>
                <span className="ltr">{o.phone}</span>
                {o.seller && <> · {o.seller.name}</>}
              </small>
            </span>
          </span>
        );
      case 'client':
        return (
          <span className="svc-cli">
            <CoBadge o={o} x={x} />
            {pick && !twoCols ? (
              // a manager's list: who has the alert, under the customer (✕ takes it back)
              <span className="svc-cli-t">
                <b>{o.customerName}</b>
                <Place o={o} />
                {who.storeSide && o.followAgencyId ? (
                  // an alert of the store's agency: the agency, never its agent (owner's rule, 26 Nov 2026)
                  <span className="svc-agent">
                    <AgencyChip name={who.follow(o)!} />
                  </span>
                ) : o.followAgentName ? (
                  // an agent manager holding it works it himself (the owner, 10 Dec 2026: « Agent suivi : Yacine », never
                  // « à donner »): his name once, as its agent
                  <span className="svc-agent" onClick={(e) => e.stopPropagation()}>
                    {o.followManagerName && !o.followAgentIsManager && <RemovableChip name={o.followManagerName} tone="mgr" />}
                    <RemovableChip name={o.followAgentName} removeLabel={t('suivi.removeAgent')} onRemove={pick.removeAgent ? () => pick.removeAgent!(o) : undefined} />
                  </span>
                ) : (
                  <small className="muted">{t('suivi.give.nobody')}</small>
                )}
              </span>
            ) : (
              <span className="svc-cli-t">
                <b>{o.customerName}</b>
                <Place o={o} />
              </span>
            )}
          </span>
        );
      case 'mgr': {
        // its agent manager's box (an older alert: its agent's chef); an agency's alert on the store's side: the agency only
        if ((who.storeSide && o.followAgencyId) || !o.followManagerName) return <span className="muted">—</span>;
        const off = o.followAgentIsManager ? pick?.removeAgent : o.followManagerId ? pick?.removeManager : undefined;
        return (
          <span onClick={(e) => e.stopPropagation()}>
            <RemovableChip name={o.followManagerName} tone="mgr" removeLabel={t('confirmation.removeManager')} onRemove={off ? () => off(o) : undefined} />
          </span>
        );
      }
      case 'fag':
        if (who.storeSide && o.followAgencyId) return <AgencyChip name={who.follow(o)!} />;
        // in its manager's box, not given to a suivi agent yet (« à donner »); an agent manager holding it works it himself
        // (the owner, 10 Dec 2026: « Agent suivi : Yacine »)
        if (!o.followAgentId && o.followManagerId) return <small className="muted">— {t('confirmation.toGive')}</small>;
        return o.followAgentName ? (
          <span onClick={(e) => e.stopPropagation()}>
            <RemovableChip name={o.followAgentName} removeLabel={t('suivi.removeAgent')} onRemove={pick?.removeAgent ? () => pick.removeAgent!(o) : undefined} />
          </span>
        ) : (
          <small className="muted">{t('suivi.give.nobody')}</small>
        );
      case 'product':
        return <span className="svc-clamp">{namesOf(o.items)}</span>;
      case 'amount':
        return <span className="ltr">{da(o.total)}</span>;
      case 'zr': {
        const fx = v === 'alertes_new' ? fixOf(reason) : null;
        return (
          <span className="svc-zrc">
            <ZrStatus o={o} text={reason} />
            {fx && h.canWork(o) && (
              <button type="button" className="svc-fixb" onClick={(e) => (e.stopPropagation(), h.onOpen(o))}>
                <Icon name="pencil" /> {t(`suivi.clair.fix.${fx}`)}
              </button>
            )}
          </span>
        );
      }
      case 'time':
        return <ClockText x={x} />;
      case 'tries':
        return <TriesCell x={x} />;
      case 'since':
        return <LastCallCell at={o.lastRecordedCallAt} />;
      case 'delivered':
        return (
          <span className="svc-dlv">
            <Icon name="checkcircle" /> <span dir="auto">{deliveredText(t, o.deliveredAt)}</span>
          </span>
        );
      case 'saved':
        return x?.savedBy ? (
          <span className="svc-who">
            <i aria-hidden="true">{x.savedBy.slice(0, 1).toUpperCase()}</i>
            {x.savedBy}
          </span>
        ) : (
          <span className="muted">—</span>
        );
      case 'problem':
        return <span className="svc-clamp muted">{x?.alertReason || reason || '—'}</span>;
      case 'swapwhy':
        // ZR's status now, not the reason its alert started with (the owner, 3 Dec 2026: « Ne répond pas 2 » shown when
        // ZR already said « Ne répond pas 3 »)
        return (
          <span className="svc-zrc">
            <ZrStatus o={o} text={o.extStatus ?? reason} />
            <SwapWhy x={x} />
            {/* a smaller screen (≤ 1400 px): the « Match » column is hidden, its chip comes here */}
            <span className="svc-swm-in">
              <SwapMatch x={x} />
            </span>
          </span>
        );
      case 'waiting':
        return <SwapMatch x={x} />;
      case 'heldclaim':
        return <HeldClaim x={x} />;
      case 'heldwait':
        return <b className={`svc-hwait${x?.held?.late ? ' late' : ''}`}>{x?.held ? heldAge(t, x.held.sentAt) : '—'}</b>;
      case 'heldlock':
        return <HeldLock />;
      case 'why':
        return (
          <span className="svc-last svc-why z-red">
            <i aria-hidden="true" />
            {x?.cancelBy === 'client' ? t('suivi.clair.cancelClient') : coSays(t, o, x?.backWhy || reason || t('suivi.clair.cancelled'))}
          </span>
        );
      case 'act':
        // Suivi › Swap: for now in ZR (Pilotix's own swap « bientôt »); Annulés: nothing to do any more (Terminé's rule)
        // (one under the other: the row keeps the screen's width, 1440 px cut them)
        if (tab === 'swap') return h.canSwap(o) ? <SwapInZr o={o} stack /> : null;
        if (tab === 'annules') return null;
        if (tab === 'held') return <CallMsg o={o} />;
        if (tab === 'alertes_encours' && x?.bucket === 'zr')
          return (
            <span className="svc-wait" title={t('suivi.clair.waitZr', { co: o.companyName || t('suivi.zr') })}>
              <Icon name="hourglass" /> <span className="svc-wl">{t('suivi.clair.waitZr', { co: o.companyName || t('suivi.zr') })}</span>
              <span className="svc-ws">{t('suivi.clair.waitZrShort')}</span>
            </span>
          );
        // (a call back not due yet: its hour is in « Statut interne », the buttons stay for a customer who calls early)
        return (
          <span className="svc-acts">
            {tab === 'alertes_encours' && x?.bucket === 'call' && <b className="svc-recall">{t('suivi.clair.recall')}</b>}
            <CallMsg o={o} />
          </span>
        );
    }
    return null;
  };
  return (
    <div ref={wrap} className="tbl-wrap svc-wrap">
      <table className={`tbl svc-tbl svt-${tab}`}>
        <thead>
          <tr>
            {pick && (
              <th className="ck svc-c-ck">
                <input type="checkbox" aria-label={t('suivi.give.all')} checked={rows.length > 0 && rows.every((o) => pick.picked.has(clairKey(o)))} onChange={(e) => pick.all(e.target.checked)} />
              </th>
            )}
            {cols.map((c) => (
              <th key={c.k} className={`svc-c-${c.k} ${c.cls ?? ''}`}>
                {c.l}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((o) => {
            const on = openKey === key(o);
            return (
              <Fragment key={key(o)}>
                <tr className={`clickable${on ? ' svc-on' : ''}${pick?.picked.has(key(o)) ? ' sel' : ''}`} onClick={() => h.onOpen(o)}>
                  {pick && (
                    <td className="ck svc-c-ck" onClick={(e) => e.stopPropagation()}>
                      <input type="checkbox" aria-label={t('suivi.give.one', { ref: o.ref })} checked={pick.picked.has(key(o))} onChange={() => pick.toggle(o)} />
                    </td>
                  )}
                  {cols.map((c) => (
                    <td key={c.k} className={`svc-c-${c.k} ${c.cls ?? ''}`} data-l={c.l}>
                      {cell(o, c.k)}
                    </td>
                  ))}
                </tr>
                {on && (
                  <tr className="svc-open">
                    <td colSpan={cols.length + (pick ? 1 : 0)}>
                      {/* width 0 + min-width 100 %: the opened alert fills the row without moving the columns */}
                      <div className="svc-openin">{open(o)}</div>
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
      {tab === 'resolus' && (
        <p className="svc-note">
          <Icon name="info" /> {t('suivi.clair.resolvedNote')}
        </p>
      )}
    </div>
  );
}

/** The computer's bar over a manager's alerts (the owner, 26 Nov 2026: like Confirmation's): the ticked alerts to the
 *  seller's agency or to someone of the giver's own team, or back to nobody (an agency's alerts stay with it). */
export function GiveBar({ rows, to, removable, onGive, onGiveAgency, onManager, onClear }: { rows: ClairRow[]; to: AssignTo; removable: boolean; onGive: (rows: ClairRow[], agentId: number | null) => void; onGiveAgency: (rows: ClairRow[], agencyId: number) => void; /** into the manager's box (suivi.assignManager), never as the agent */ onManager?: (rows: ClairRow[], managerId: number) => void; onClear: () => void }) {
  const { t } = useTranslation();
  const n = rows.length;
  const none = n === 0;
  const tip = t('confirmation.tb.tipNone');
  // (no agents for the admin when the team has managers: they give to their agents — suivi/index.tsx › giveShown)
  const agents = to.agents.filter((a) => !to.managers?.some((m) => m.id === a.id));
  // (then the agency joins « Assigner un manager », the owner, 10 Dec 2026)
  const agencyUp = !agents.length && !!to.managers?.length;
  return (
    <div className="qacts svc-give" role="toolbar" aria-label={t('suivi.give.bar')}>
      <span className={`qa-info ${n ? 'on' : ''}`}>
        {n ? t('confirmation.tb.selected', { count: n }) : t('confirmation.tb.none')}
        {n > 0 && (
          <button type="button" className="linkish" onClick={onClear}>
            {t('common.unselect')}
          </button>
        )}
      </span>
      <span className="qa-grp">
        {!!to.managers?.length && (
          <label className={`btn small qa-btn qa-wrap qa-mgr ${none ? 'is-dis' : ''}`} title={none ? tip : t('confirmation.tb.assignManager')}>
            <span className="qa-ic">
              <Icon name="usercog" />
            </span>
            <select
              className="qa-sel"
              aria-label={t('confirmation.tb.assignManager')}
              disabled={none}
              value=""
              onChange={(e) => {
                const raw = e.target.value;
                if (raw.startsWith('a')) {
                  const ag = Number(raw.slice(1));
                  if (ag) onGiveAgency(rows, ag);
                  return;
                }
                const v = Number(raw);
                if (v) onManager?.(rows, v);
              }}
            >
              <option value="" hidden>
                {t('confirmation.tb.assignManager')}
              </option>
              <AssignOptions to={{ agencies: agencyUp ? to.agencies : [], agents: to.managers }} peopleGroup={t('confirmation.tb.managerGroup')} />
            </select>
          </label>
        )}
        {(agents.length > 0 || (!agencyUp && to.agencies.length > 0)) && <label className={`btn small qa-btn qa-wrap ${none ? 'is-dis' : ''}`} title={none ? tip : t('confirmation.tb.assign')}>
          <span className="qa-ic">
            <Icon name="userplus" />
          </span>
          <select
            className="qa-sel"
            aria-label={t('confirmation.tb.assign')}
            disabled={none}
            value=""
            onChange={(e) => {
              const raw = e.target.value;
              if (raw.startsWith('a')) {
                const ag = Number(raw.slice(1));
                if (ag) onGiveAgency(rows, ag);
                return;
              }
              const v = Number(raw);
              if (v) onGive(rows, v);
            }}
          >
            <option value="" hidden>
              {t('confirmation.tb.assign')}
            </option>
            <AssignOptions to={{ agencies: to.agencies, agents }} />
          </select>
        </label>}
        <button
          type="button"
          className="btn small qa-btn qa-danger"
          aria-label={t('confirmation.tb.removeAgent')}
          disabled={none || !removable}
          title={none ? tip : t('confirmation.tb.removeAgent')}
          onClick={() => onGive(rows, null)}
        >
          <span className="qa-ic">
            <Icon name="userminus" />
          </span>
          <span className="qa-tx">{t('confirmation.tb.removeAgent')}</span>
        </button>
      </span>
    </div>
  );
}

/** Suivi › Swap: why it can be swapped — the team sent it (« Envoyer au Swap »: its reason), the customer cancelled, or
 *  never answered the team's calls. */
function SwapWhy({ x }: { x?: ClairX }) {
  const { t } = useTranslation();
  const why = x?.swapWhy ?? x?.bucket;
  return (
    <small className="svc-swwhy">
      <Icon name="check" /> {why === 'asked' ? t('suivi.swapZr.whyAsked', { why: x?.swapNote ?? '' }) : t(why === 'client' ? 'suivi.swapZr.whyClient' : 'suivi.swapZr.whyCalls')}
    </small>
  );
}

/** Suivi › Swap (the owner, 3 Dec 2026, choice 1 « Compteurs »): « Swappable » — a confirmed order at the depot takes it
 *  (its number) and how many could —, or « En attente » of an order (one order takes one parcel only: the one it went to
 *  is said). */
function SwapMatch({ x }: { x?: ClairX }) {
  const { t } = useTranslation();
  if (x?.waiting == null) return null;
  if (x.match)
    return (
      <span className="svc-swm">
        <b className="svc-swchip ok">
          <Icon name="check" /> {t('suivi.swapZr.swappable')}
        </b>
        <small>
          <b className="ltr">{x.match.ref}</b> · {t('suivi.swapZr.orders', { count: x.waiting })}
        </small>
      </span>
    );
  return (
    <span className="svc-swm">
      <b className="svc-swchip wait">
        <Icon name="hourglass" /> {t('suivi.swapZr.noMatch')}
      </b>
      {x.waiting > 0 && <small>{t('suivi.swapZr.taken', { count: x.waiting })}</small>}
    </span>
  );
}

/** The phone's lines: a card each, the buttons on the right. */
export function ClairCards({ tab, rows, extra, reasonOf, h, pick, showWho }: { tab: ClairTab; rows: ClairRow[]; extra: Record<number, ClairX>; reasonOf: (o: Order, x?: ClairX) => string | null; h: ClairHandlers; pick?: ClairPick; /** a manager's cards: its agent manager and its suivi agent (the owner's design 1, 9 Dec 2026, « 5 ») */ showWho?: boolean }) {
  const { t } = useTranslation();
  const who = useAgentName();
  if (!rows.length) return <ClairEmpty tab={tab} />;
  // an error (Erreurs) is drawn like a new alert: its fix button, its clock
  const v = drawnAs(tab);
  return (
    <ul className={`svc-cards svt-${v}`}>
      {rows.map((o) => {
        const x = clairX(o, extra);
        const reason = reasonOf(o, x);
        const fx = v === 'alertes_new' ? fixOf(reason) : null;
        // Suivi › Swap: its two buttons under the card, side by side (on the right they squeezed the customer's name)
        const right =
          tab === 'swap' || tab === 'annules' || tab === 'resolus' ? null : tab === 'alertes_encours' && x?.bucket === 'zr' ? (
            <span className="svc-wait">
              <Icon name="hourglass" /> {t('suivi.clair.waitZrShort')}
            </span>
          ) : (
            <CallMsg o={o} />
          );
        return (
          <li key={`${o.seller?.id ?? 0}:${o.id}`} className={`svc-card${pick ? ' svc-pick' : ''}${pick?.picked.has(clairKey(o)) ? ' sel' : ''}`} onClick={() => (pick ? pick.toggle(o) : h.onOpen(o))}>
            {pick && <input type="checkbox" className="svc-ck" aria-label={t('suivi.give.one', { ref: o.ref })} checked={pick.picked.has(clairKey(o))} onChange={() => pick.toggle(o)} onClick={(e) => e.stopPropagation()} />}
            <div className="svc-card-m">
              <div className="svc-card-t">
                <CoBadge o={o} x={x} />
                <b className="svc-name">{o.customerName}</b>
                {v === 'alertes_new' && <ClockText x={x} />}
                {tab === 'alertes_encours' && x?.bucket === 'call' && <b className="svc-recall">{t('suivi.clair.recall')}</b>}
                {(tab === 'resolus' || tab === 'swap' || tab === 'annules' || tab === 'held') && <b className="svc-amt ltr">{da(o.total)}</b>}
              </div>
              <div className="svc-card-s svc-trkl" title={o.ref}>
                <span className="ltr">{trackOf(o) || o.ref}</span>
                <span className="ltr">{o.phone}</span>
              </div>
              <div className="svc-card-s">
                <Place o={o} />
              </div>
              {showWho && (
                <div className="svc-card-s svc-who">
                  {who.storeSide && o.followAgencyId ? (
                    <AgentTag name={who.follow(o)} agency />
                  ) : (
                    <>
                      {/* an agent manager holding it works it himself (« Agent suivi : Yacine »): his name once */}
                      {o.followManagerName && !o.followAgentIsManager && <ManagerTag name={o.followManagerName} />}
                      {!o.followAgentId && o.followManagerId ? <ToGiveTag /> : <AgentTag name={o.followAgentName} />}
                    </>
                  )}
                </div>
              )}
              <div className="svc-card-s"><LastCallCell at={o.lastRecordedCallAt} labelled /></div>
              {v === 'alertes_new' && (
                <div className="svc-card-s" onClick={(e) => e.stopPropagation()}>
                  <ZrStatus o={o} text={reason} />
                </div>
              )}
              {tab === 'alertes_encours' && (
                <div className="svc-card-s">
                  <TriesCell x={x} />
                </div>
              )}
              {tab === 'resolus' && (
                <div className="svc-card-s">
                  <span className="svc-dlv">
                    <Icon name="checkcircle" /> {t('suivi.clair.deliveredAt', { v: deliveredText(t, o.deliveredAt) })}
                  </span>
                  {x?.savedBy && (
                    <span className="svc-who">
                      <i aria-hidden="true">{x.savedBy.slice(0, 1).toUpperCase()}</i>
                      {x.savedBy}
                    </span>
                  )}
                </div>
              )}
              {tab === 'swap' && (
                <div className="svc-card-s" onClick={(e) => e.stopPropagation()}>
                  <ZrStatus o={o} text={o.extStatus ?? reason} />
                  <SwapWhy x={x} />
                  <SwapMatch x={x} />
                </div>
              )}
              {tab === 'held' && (
                <div className="svc-card-s svc-heldc" onClick={(e) => e.stopPropagation()}>
                  <ZrStatus o={o} text={reason} />
                  <HeldClaim x={x} />
                  <span className="svc-heldf">
                    <HeldLock />
                    {x?.held && <b className={`svc-hwait${x.held.late ? ' late' : ''}`}>{heldAge(t, x.held.sentAt)}</b>}
                  </span>
                </div>
              )}
              {tab === 'annules' && (
                <div className="svc-card-s">
                  <span className="svc-last svc-why z-red">
                    <i aria-hidden="true" />
                    {x?.cancelBy === 'client' ? t('suivi.clair.cancelClient') : coSays(t, o, x?.backWhy || reason || t('suivi.clair.cancelled'))}
                  </span>
                  <span className="muted small svc-clamp">{namesOf(o.items)}</span>
                </div>
              )}
              {fx && h.canWork(o) && (
                <button type="button" className="svc-fixb" onClick={(e) => (e.stopPropagation(), h.onOpen(o))}>
                  <Icon name="pencil" /> {t(`suivi.clair.fix.${fx}`)}
                </button>
              )}
              {tab === 'swap' && h.canSwap(o) && (
                <div className="svc-card-f" onClick={(e) => e.stopPropagation()}>
                  <SwapInZr o={o} />
                </div>
              )}
            </div>
            {right && (
              <div className="svc-card-r" onClick={(e) => e.stopPropagation()}>
                {right}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** « Annuler » on an alert: only after a call saved in Pilotix (the owner, 3 Dec 2026: « client cancel after calling
 *  him », his « okkey go ahed » to « Annuler stays locked until at least 1 call is saved »). Before that it stays greyed and
 *  says why on a tap — the server refuses it too (suivi.act, suivi.resolve). */
export function CancelButton({ o, x, onCancel, className = 'svc-sec rd', label, icon = 'xcircle' }: { o: Order; x?: ClairX; onCancel: () => void; className?: string; label?: string; icon?: string }) {
  const { t } = useTranslation();
  const locked = o.followStatus === 'alert' && x?.called === false;
  return (
    <button
      type="button"
      className={`${className}${locked ? ' locked' : ''}`}
      aria-disabled={locked || undefined}
      title={locked ? t('suivi.clair.cancelLocked') : undefined}
      onClick={locked ? () => toast(t('suivi.clair.cancelLocked'), 'info', 6000) : onCancel}
    >
      <Icon name={locked ? 'lock' : icon} /> {label ?? t('suivi.clair.cancel')}
    </button>
  );
}

/** The « Statut » menu of an alert: two calls that count and a call back. (« Réclamation » left it for « Relivrer », the
 *  owner, 30 Nov 2026; « Client annule » for its own button « Annuler », 1 Dec 2026.) */
export function StatusMenu({ x, onPick, onClose }: { o: Order; x?: ClairX; onPick: (k: StatusKey) => void; onClose: () => void }) {
  const { t } = useTranslation();
  const tr = x?.tries;
  // « Pas de réponse »: the next try at once, the last one cancels the alert by itself; « Occupé » keeps the try (the
  // owner, 1 Dec 2026)
  const n = tr ? Math.min(tr.done + 1, tr.need) : 0;
  const next = tr ? t(n >= tr.need ? 'suivi.clair.menu.callLast' : 'suivi.clair.menu.callN', { n, need: tr.need }) : '';
  const items: { k: StatusKey; icon: string; tone?: string; sub: string }[] = [
    { k: 'no_answer', icon: 'phoneoff', tone: 'or', sub: next },
    { k: 'busy', icon: 'phone', tone: 'or', sub: t('suivi.clair.menu.busySub') },
    { k: 'callback', icon: 'clock', tone: 'bl', sub: t('suivi.clair.menu.callbackSub') },
  ];
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <>
      <div className="svc-menu-bg" onClick={onClose} />
      <div className="svc-menu" role="menu" aria-label={t('suivi.clair.status')}>
        {items.map((it) => (
          <button key={it.k} type="button" role="menuitem" className={`svc-mi ${it.tone ?? ''}`} onClick={() => (onClose(), onPick(it.k))}>
            <Icon name={it.icon} />
            <b>{t(`suivi.clair.menu.${it.k}`)}</b>
            <small>{it.sub}</small>
          </button>
        ))}
      </div>
    </>
  );
}

/** « Rappel »: the day and the hour to call back (the alert shows in « Plus tard » until then). */
export function RappelSheet({ o, onClose }: { o: Order; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const p = (n: number) => String(n).padStart(2, '0');
  const d0 = new Date(Date.now() + 2 * 3_600_000);
  const [day, setDay] = useState(`${d0.getFullYear()}-${p(d0.getMonth() + 1)}-${p(d0.getDate())}`);
  const [time, setTime] = useState(`${p(d0.getHours())}:00`);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const save = async () => {
    setBusy(true);
    setErr('');
    try {
      const at = new Date(`${day}T${time}:00`).toISOString();
      await rpc('suivi.callResult', { id: o.id, result: 'callback', at });
      void qc.invalidateQueries();
      onClose();
    } catch (e: any) {
      setErr(e?.message ?? String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet
      className="svc-sheet"
      title={t('suivi.clair.rappel.title')}
      sub={`${o.ref} · ${o.customerName}`}
      onClose={onClose}
      foot={
        <button type="button" className="btn primary block" disabled={busy || !day || !time} onClick={save}>
          {busy ? '…' : t('suivi.clair.rappel.ok')}
        </button>
      }
    >
      <div className="svc-rap">
        <label className="field">
          <span className="lab">{t('suivi.clair.rappel.day')}</span>
          <input type="date" value={day} onChange={(e) => setDay(e.target.value)} />
        </label>
        <label className="field">
          <span className="lab">{t('suivi.clair.rappel.time')}</span>
          <input type="time" value={time} step={300} onChange={(e) => setTime(e.target.value)} />
        </label>
      </div>
      {err && <p className="svc-err">{err}</p>}
    </Sheet>
  );
}

/** The parcel's history in a sheet (the phone's « Historique » chip): the company's news and Pilotix's, newest first. */
export function HistorySheet({ o, onClose }: { o: Order; onClose: () => void }) {
  const { t } = useTranslation();
  const meta = useRpc('orders.uiMeta', {}, { staleTime: 5 * 60_000 });
  const names = new Map(Object.entries(meta.data?.names ?? {}));
  const ev = useRpc('orders.events', { id: o.id }, { staleTime: 15_000 });
  const name = (v: string | null) => (v ? names.get(v) ?? v : '—');
  const company = (v: string | null) => (v ? names.get(`c${v}`) ?? v : '—');
  const list = ev.data ? [...ev.data].reverse() : [];
  return (
    <Sheet className="svc-sheet" title={t('suivi.clair.histOf', { ref: o.ref })} sub={t('suivi.clair.histSub')} onClose={onClose} tall>
      {!ev.data ? (
        <p className="muted small">…</p>
      ) : (
        <ol className="svc-tl">
          {list.map((e) => {
            const bad = e.kind === 'follow_status' && ['alert', 'failed', 'returning', 'returned', 'cancelled', 'lost'].includes(e.toValue ?? '');
            const ok = e.kind === 'follow_status' && ['delivered', 'shipped'].includes(e.toValue ?? '');
            return (
              <li key={e.id} className={bad ? 'al' : ok ? 'ok' : ''}>
                <b>{e.kind === 'note' ? e.note : eventText(t, e, name, company)}</b>
                <small>
                  <span className="ltr">{when(e.at)}</span>
                  {e.userName ? ` · ${e.userName}` : ''}
                </small>
                {e.note && e.kind !== 'note' && <q>{e.note}</q>}
              </li>
            );
          })}
        </ol>
      )}
    </Sheet>
  );
}

/** The alert opened under its line (tablet, computer): where the parcel is and what to do on the left, with « Statut »
 *  (an alert only), « Relivrer », « Annuler » and « Modifier » (the owner, 1 Dec 2026: « Réclamation » always goes with
 *  « Relivrer », no button of its own), and « Livré mais annulé » (the owner, 2 Dec 2026, choice 5: the customer received
 *  and paid, ZR says otherwise — its réclamation, then Bloqué); the order, the customer and the history on the right. */
export function AlertPanel({ o, x, reason, statusOpen, onStatus, menu, onRelivrer, onCancel, onReorder, onPaid, modify }: { o: Order; x?: ClairX; reason: string | null; statusOpen: boolean; onStatus: () => void; menu: ReactNode; onRelivrer?: () => void; onCancel?: () => void; onReorder?: () => void; onPaid?: () => void; modify?: boolean }) {
  const { t } = useTranslation();
  const ev = useRpc('orders.events', { id: o.id }, { staleTime: 15_000 });
  const meta = useRpc('orders.uiMeta', {}, { staleTime: 5 * 60_000 });
  const names = new Map(Object.entries(meta.data?.names ?? {}));
  const name = (v: string | null) => (v ? names.get(v) ?? v : '—');
  const company = (v: string | null) => (v ? names.get(`c${v}`) ?? v : '—');
  const list = ev.data ? [...ev.data].reverse().slice(0, 4) : [];
  const late = x?.clock?.state === 'late' ? fmtMin(t, Math.abs(x.clock.left)) : null;
  return (
    <div className="svc-panel" onClick={(e) => e.stopPropagation()}>
      <section className="svc-pl">
        <span className={`svc-pzr z-${zrTone(reason)}`}>
          <Icon name="alert" /> {!reason ? t('suivi.clair.noNews') : coSays(t, o, reason)}
        </span>
        <Journey o={o} label={reason} />
        <AlertTodo o={o} x={x} reason={reason} onAgain={onRelivrer} />
        {/* the notes for the team and the livreur, saved with « Enregistrer la note », as in Confirmation (the owner, 1 Dec
            2026; the phone's parcel page has them too) */}
        <OrderNotes key={o.id} order={o} />
      </section>
      <section className="svc-pr">
        <div className="svc-prod">
          <span className="svc-pic" aria-hidden="true">
            <Icon name="package" />
          </span>
          <span>
            <b>{namesOf(o.items)}</b>
            <small>
              {o.items.some((i) => i.variantTitle) ? `${variantsOf(o.items)} · ` : ''}×{o.items.reduce((s, i) => s + i.qty, 0)}
            </small>
          </span>
          <b className="ltr">{da(o.total)}</b>
        </div>
        <div className="svc-g2">
          <div>
            <small>{t('suivi.col.client')}</small>
            <b>{o.customerName}</b>
            {!o.phoneHidden && <span className="ltr">{o.phone}</span>}
          </div>
          <div>
            <small>{o.isStopdesk ? t('suivi.ph.desk') : t('suivi.ph.home')}</small>
            <b>
              {wilayaName(o.wilayaId)}
              {o.commune ? `, ${o.commune}` : ''}
            </b>
            <span>{o.address || '—'}</span>
          </div>
        </div>
        {/* the ZR office holding the parcel, to call it (the owner, 2 Dec 2026, choice 1) */}
        <OfficeBox o={o} x={x} />
        <div className="svc-ph">
          <h5>
            <Icon name="history" /> {t('suivi.clair.history')}
          </h5>
          <ol className="svc-tl small">
            {list.map((e) => (
              <li key={e.id} className={e.kind === 'follow_status' && e.toValue === 'alert' ? 'al' : ''}>
                <b>{e.kind === 'note' ? e.note : eventText(t, e, name, company)}</b>
                <small>
                  <span className="ltr">{when(e.at)}</span>
                  {e.userName ? ` · ${e.userName}` : ''}
                </small>
              </li>
            ))}
          </ol>
          <HistoryButton orderId={o.id} refLabel={o.ref} className="svc-hall" title={t('suivi.clair.histOf', { ref: o.ref })}>
            {t('suivi.clair.histAll')}
          </HistoryButton>
        </div>
      </section>
      <div className="svc-pbar">
        {statusOpen && menu}
        {/* only for who can work it: no « Changer le statut » that does nothing (the owner, 10 Dec 2026) */}
        {o.followStatus === 'alert' && !!menu && (
          <button type="button" className="svc-stat" aria-haspopup="menu" aria-expanded={statusOpen} onClick={onStatus}>
            <Icon name="menu" /> {t('suivi.clair.change')}
            <span className="svc-cur">{t(x?.last ? 'suivi.clair.curWork' : 'suivi.clair.curNew')}</span>
            <Icon name="chevron" />
          </button>
        )}
        {onRelivrer && (
          <button type="button" className="svc-reliv pc" onClick={onRelivrer}>
            <Icon name="refresh" /> {t('suivi.clair.relivrer')}
          </button>
        )}
        {onCancel && <CancelButton o={o} x={x} onCancel={onCancel} />}
        {/* « Recommander » (the owner, 8 Dec 2026): the customer refused it — locked like « Annuler » until a call */}
        {onReorder && <CancelButton o={o} x={x} onCancel={onReorder} className="svc-sec rco-btn" label={t('suivi.reorder.button')} icon="refresh" />}
        {modify && <ModifyMenu o={o} />}
        {onPaid && (
          <button type="button" className="svc-sec gr" onClick={onPaid}>
            <Icon name="checkcircle" /> {t('suivi.clair.paid')}
          </button>
        )}
        <small className="svc-pinfo">
          {x?.tries ? t('suivi.tries.count', { done: x.tries.done, need: x.tries.need }) : ''}
          {late ? ` · ${t('suivi.clair.lateBy', { v: late })}` : ''}
        </small>
      </div>
    </div>
  );
}
