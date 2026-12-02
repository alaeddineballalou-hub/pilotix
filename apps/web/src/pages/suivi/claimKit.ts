// Réclamations: what the computer dialogs and the phone sheets share — who receives the claim, the new-claim form,
// the message to send (WhatsApp / e-mail / copy) and the claim rows.
import type { ClaimReason, ClaimSpace, Order } from '@pilotix/shared';
import { CLAIM_REASONS, claimReasonsOf } from '@pilotix/shared';
import { createElement, ReactNode, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { rpc, type In, type ProcName } from '../../lib/backend';
import { trackOf } from '../../lib/items';
import { useAction, useRpc } from '../../lib/query';
import { SellerScope, useScope } from '../../lib/seller';
import { copyText } from '../../ui/kit';
import { toast } from '../../ui/toast';
import { claimText, ClaimCompany } from './common';

// the problems and the part each one belongs to: packages/shared › claims.ts (one list for the server and the screens)
export { CLAIM_REASONS };
export type Reason = ClaimReason;
/** the first problem each part's form offers */
const FIRST: Record<ClaimSpace, Reason> = { suivi: 'late', depot: 'noreturn', caisse: 'money' };
export type Via = 'whatsapp' | 'email' | 'copy' | 'phone';
export const STATUS_TONE: Record<string, string> = { waiting: 't-warn', still_waiting: 't-bad', resolved: 't-ok', lost: 't-bad' };
export const REASON_ICON: Record<Reason, string> = { relivrer: 'refresh', late: 'clock', nocall: 'phoneoff', fakedeliv: 'package', fakeret: 'undo', delivpaid: 'checkcircle', address: 'navigation', damaged: 'boxminus', lost: 'search', money: 'coins', noreturn: 'truck', other: 'chat' };

export interface Target {
  name: string;
  wa: string | null;
  email: string | null;
  phone: string | null;
}

export interface SentClaim {
  id: number;
  ref: string;
  reason: string;
  details: string;
  viaApi?: boolean;
  extId?: string | null;
  extRef?: string | null;
  extError?: string | null;
  companyName?: string | null;
  /** EcoTrack, NOEST, Zimou: the réclamation also went to the company as a note on the parcel, or its refusal */
  noteSent?: boolean;
  noteError?: string | null;
}

export interface ClaimRow {
  id: number;
  ref: string;
  orderId: number | null;
  orderRef: string | null;
  tracking: string | null;
  companyName: string | null;
  livreurName: string | null;
  livreurPhone: string | null;
  companyId: number | null;
  reason: string;
  details: string;
  status: 'waiting' | 'still_waiting' | 'resolved' | 'lost';
  stage?: 'wait' | 'answered' | 'relancer' | 'manager' | 'done';
  pushes?: number;
  dueAt?: string;
  notes: { at: string; text: string; status?: string | null; ext?: { id: string | null; by?: string | null; mine: boolean } }[];
  createdAt: string;
  updatedAt: string;
  sentAt: string | null;
  /** how it went last: 'note' = only its note went to the company (the next WhatsApp is its first message, not a relance) */
  channel?: string;
  viaApi: boolean;
  extId: string | null;
  extRef: string | null;
  extStatus: string | null;
  extAnswer: string | null;
  extError: string | null;
  /** 'courier': made in the courier's own app (ZR) and brought into Pilotix */
  origin?: 'pilotix' | 'courier';
  /** the courier's category, in its words (ZR: « Relancer un colis ») */
  extCategory?: string | null;
  /** the courier's work on it is over (solved or refused) */
  extClosed?: boolean;
  /** made by the « Relivrer » button (its details are the motif chosen there), not by hand */
  byRelivrer?: boolean;
  /** another réclamation here follows the same one at the courier: deleting this one leaves it open there for that one */
  sharedRef?: string | null;
  /** with every seller together (« Tous les vendeurs », « Toutes les boutiques »): the seller it belongs to */
  seller?: { id: number; name: string };
}

export type ClaimFilter = 'open' | 'todo' | 'answered' | 'manager' | 'resolved' | 'lost' | 'all';
type SellerCounts = { id: number; name: string; counts: Record<string, number> };

/**
 * The réclamation list, the same on a computer and a phone: one seller's (a store, an agency with one seller chosen),
 * or every seller's together (an agency's « Tous les vendeurs », « Toutes les boutiques »: `all`) — each line then
 * with its seller, and its buttons work in that seller's store (the owner, 30 Nov 2026). A filter by team in a store
 * (Utilisateurs › Équipes), by seller with every seller.
 */
export function useClaimList(target: 'company' | 'livreur', space: ClaimSpace = 'suivi') {
  const all = useScope() === 'all';
  const [filt, setFilt] = useState<ClaimFilter>('open');
  const [team, setTeam] = useState('');
  const [seller, setSeller] = useState(0);
  const q = useRpc('suivi.claims', { target, space, status: filt, ...(team && !all ? { teamId: team } : {}) });
  const contacts = useRpc('suivi.contacts', {}).data;
  const sellers: SellerCounts[] = all ? ((q.data as { bySeller?: SellerCounts[] } | undefined)?.bySeller ?? []) : [];
  const rows = ((q.data?.rows ?? []) as ClaimRow[]).filter((c) => !seller || c.seller?.id === seller);
  const counts = ((seller ? sellers.find((x) => x.id === seller)?.counts : q.data?.counts) ?? {}) as Record<string, number>;
  /** the line's delivery company in its own seller's store (a company has its own id in each store) */
  const companyOf = (c: ClaimRow) =>
    (contacts?.companies as (ClaimCompany & { seller?: { id: number } })[] | undefined)?.find((x) => x.id === c.companyId && (!c.seller || x.seller?.id === c.seller.id));
  return {
    all,
    filt,
    setFilt,
    team,
    setTeam,
    seller,
    setSeller,
    sellers,
    q,
    rows,
    counts,
    contacts,
    companyOf,
    hasApi: target === 'company' && !!contacts?.companies.some((x: ClaimCompany) => x.api),
    /** a call about one line, in its seller's store */
    call: <N extends ProcName>(c: ClaimRow, name: N, input: In<N>) => rpc(name, input, c.seller?.id),
    /** a dialog about one line, in its seller's store */
    scoped: (c: ClaimRow | null | undefined, node: ReactNode): ReactNode => (c?.seller ? createElement(SellerScope, { seller: c.seller.id, children: node }) : node),
  };
}

/** Closed here (« Résolue » or « Perdue ») while the courier still works on it. */
export const stillOpenThere = (c: ClaimRow) => !!c.extId && (c.status === 'resolved' || c.status === 'lost') && c.extClosed === false;

/** Who receives the claim of an order: its courier's claim desk, or our own livreur. `note`: it also goes to the
 *  courier as a note on the parcel (EcoTrack, NOEST, Zimou). */
export function useTarget(o: Order | null, toLivreur: boolean) {
  const c = useRpc('suivi.contacts', {}).data;
  if (!o || !c) return { target: null as Target | null, shop: c?.shopName ?? '', own: false, api: false, note: false, ready: !!c };
  const comp = c.companies.find((x: ClaimCompany) => x.id === o.companyId);
  const own = toLivreur || comp?.kind === 'own';
  if (own) {
    const lv = c.livreurs.find((l: { id: number }) => l.id === o.livreurId);
    return { target: { name: lv?.name ?? o.livreurName ?? '—', wa: lv?.phone ?? null, email: null, phone: lv?.phone ?? null }, shop: c.shopName, own, api: false, note: false, ready: true };
  }
  const tracked = !!trackOf(o);
  return { target: comp ? { name: comp.name, wa: comp.wa, email: comp.email, phone: comp.phone } : null, shop: c.shopName, own, api: !!comp?.api && tracked, note: !!comp?.note && tracked, ready: true };
}

export interface ClaimFormProps {
  pre?: Order | null;
  toLivreur?: boolean;
  reason?: Reason;
  details?: string;
  /** the part it is made from (Suivi, Dépôt, Caisse): its form offers only that part's problems */
  space?: ClaimSpace;
  onClose: () => void;
}

/** Step 1: the order and the problem → the claim is saved (and created at ZR through its API), or step 2: send it. */
export function useClaimForm({ pre, toLivreur = false, reason, details = '', space = 'suivi', onClose }: ClaimFormProps) {
  const { t } = useTranslation();
  const reasons = claimReasonsOf(space);
  const [o, setO] = useState<Order | null>(pre ?? null);
  const [q, setQ] = useState(pre ? trackOf(pre) || pre.ref : '');
  const [deb, setDeb] = useState('');
  const [mot, setMot] = useState<Reason>(reason && reasons.includes(reason) ? reason : FIRST[space]);
  const [det, setDet] = useState(details);
  const [err, setErr] = useState('');
  const [made, setMade] = useState<SentClaim | null>(null);
  const [cat, setCat] = useState('');
  const { target, shop, own, api, note, ready } = useTarget(o, toLivreur);
  const cats = useRpc('suivi.claimCategories', { companyId: o?.companyId ?? 0 }, { enabled: api && !!o?.companyId, staleTime: 600_000 });
  useEffect(() => {
    const h = setTimeout(() => setDeb(q.trim()), 250);
    return () => clearTimeout(h);
  }, [q]);
  const res = useRpc('suivi.findOrders', { q: deb }, { enabled: deb.length >= 2 && !o });
  const create = useAction('suivi.claimCreate', {
    onDone: (c) => {
      if (c.extId) {
        toast(t('suivi.rec.apiSent', { ref: c.ref, name: c.companyName ?? '', n: c.extRef ?? '' }), 'ok');
        onClose();
      } else setMade(c);
    },
  });
  // opened from an alert: the tracking is copied for a courier's desk that asks for it first (not for one taking the
  // claim through its API)
  useEffect(() => {
    if (!ready || !pre || api || toLivreur) return;
    const v = trackOf(pre);
    if (v) copyText(v).then((ok) => ok && toast(t('suivi.rec.copiedTracking', { v }), 'ok'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);
  const prepare = () => {
    setErr('');
    if (!o) return setErr(t('suivi.rec.chooseOrder'));
    const message = claimText(t, { ref: '…', reason: mot, details: det.trim() }, o, target?.name ?? '', shop);
    create.mutate({ orderId: o.id, reason: mot, details: det.trim(), message, channel: 'whatsapp', toLivreur: own, viaApi: api, categoryId: api && cat ? cat : null });
  };
  return {
    o,
    q,
    deb,
    search: (v: string) => (setQ(v), setO(null)),
    choose: (x: Order) => (setO(x), setQ(x.ref)),
    found: (res.data ?? []) as Order[],
    searching: res.isFetching && !res.data,
    mot,
    setMot,
    /** the problems this part's form offers */
    reasons,
    det,
    setDet,
    cat,
    setCat,
    cats: (cats.data ?? []) as { id: string; name: string }[],
    catsLoading: cats.isLoading,
    err,
    made,
    target,
    shop,
    own,
    api,
    note,
    create,
    prepare,
  };
}

/** Step 2: the message, editable, sent by WhatsApp / e-mail / copy; each way is written in the claim history. */
export function useSendClaim({ claim, order, target, shop, again, onClose }: { claim: SentClaim; order: Order | null; target: Target; shop: string; again: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const push = useAction('suivi.claimPush', {
    onDone: (c) => {
      if (c.extId) {
        toast(t('suivi.rec.apiSent', { ref: c.ref, name: c.companyName ?? '', n: c.extRef ?? '' }), 'ok');
        onClose();
      } else toast(c.extError ?? t('suivi.rec.apiFailed', { name: target.name }), 'bad');
    },
  });
  const [text, setText] = useState(() => claimText(t, claim, order, target.name, shop, again));
  const [done, setDone] = useState(false);
  const upd = useAction('suivi.claimUpdate', { silent: true });
  const mark = (via: Via) => {
    if (done) return;
    setDone(true);
    upd.mutate({ id: claim.id, sentVia: via, message: text }, { onSuccess: () => toast(again ? t('suivi.rec.reminded', { ref: claim.ref }) : t('suivi.rec.sent', { ref: claim.ref, name: target.name }), 'ok') });
  };
  const lines = text.split('\n');
  const mail = target.email ? `mailto:${encodeURIComponent(target.email)}?subject=${encodeURIComponent(lines[1] || 'Réclamation')}&body=${encodeURIComponent(text)}` : null;
  const copy = async () => {
    await copyText(text);
    toast(t('common.copied'), 'ok');
    mark('copy');
  };
  return { push, text, setText, done, mark, mail, copy };
}
