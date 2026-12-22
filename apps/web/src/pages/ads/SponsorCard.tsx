// Publicité › Résultats par produit: the card a number opens (the owner, 12 Dec 2026: « do the same for sponsor in better
// way when I click on en cours it shows me … I can read interesting things », then his design « 3 »). A tab per number
// of the line (a product's, or one video's), a few sentences that say what matters, a bar that splits the number (a
// press on a part keeps only its orders), then the orders in Confirmation › Statistiques' own cards. The numbers are the
// table's: the server lists the very orders the number counts (ads.ts › productOrders, adscard.ts).
import { ReactNode, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type { Out } from '../../lib/backend';
import { da, n, wilayaName } from '../../lib/format';
import { useRpc } from '../../lib/query';
import { ErrorBox, Icon, Loading } from '../../ui/kit';
import { Modal } from '../../ui/modal';
import { Card } from '../confirmation/StatsOrders';
import './sponsorCard.css';

/** The numbers of a line that open the card, in the order of its tabs. */
export const CARD_TABS = ['leads', 'fake', 'confirmed', 'toCall', 'cancelled', 'delivered', 'run', 'returns', 'dup'] as const;
export type CardKind = (typeof CARD_TABS)[number];
/** A line of the table: a product (or one of its videos: adId), its name and its numbers. */
export interface CardLine {
  /** null: every product of the page (a day of the graph) */
  productId: number | null;
  adId?: string;
  /** the graph's campaign: the orders of its ads */
  campaign?: string;
  name: string;
  nums: Record<CardKind, number>;
}
type Data = Extract<Out<'ads.productOrders'>, { hidden: false }>;
type Fact = Data['facts'][number];
type Row = Data['rows'][number];

/** The colour of each part of a bar (good, middle, bad…), and of a returns' wilaya by its rank. */
const TONE: Record<string, string> = {
  'leads.confirmed': 'ok',
  'leads.pending': 'mid',
  'leads.cancelled': 'warn',
  'leads.fake': 'neg',
  'fake.fake': 'neg',
  'fake.wrong_number': 'warn',
  'fake.not_ordered': 'mid',
  'fake.competitor': 'ink',
  'fake.noAnswer': 'off',
  'confirmed.depot': 'sky',
  'confirmed.road': 'mid',
  'confirmed.delivered': 'ok',
  'confirmed.back': 'neg',
  'confirmed.cancelled': 'ink',
  'toCall.h1': 'ok',
  'toCall.h6': 'mid',
  'toCall.h24': 'warn',
  'toCall.more': 'neg',
  'cancelled.price': 'neg',
  'cancelled.fee': 'warn',
  'cancelled.changed_mind': 'mid',
  'cancelled.elsewhere': 'ink',
  'cancelled.too_long': 'sky',
  'cancelled.not_serious': 'off',
  'cancelled.cart': 'off',
  'cancelled.other': 'off',
  'cancelled.none': 'off',
  'delivered.d2': 'ok',
  'delivered.d4': 'mid',
  'delivered.d7': 'warn',
  'delivered.more': 'neg',
  'delivered.unknown': 'off',
  'run.depot': 'sky',
  'run.road': 'mid',
  'run.alert': 'neg',
  'returns.other': 'off',
  'dup.dup': 'off',
};
const RETURN_TONES = ['neg', 'warn', 'mid'];

/** A part's words: its own, or a returns' wilaya. */
function partLabel(t: TFunction, kind: CardKind, k: string): string {
  if (kind === 'returns' && /^w\d+$/.test(k)) return wilayaName(Number(k.slice(1)));
  return t(`ads.card.part.${kind}.${k}`);
}

/** A sentence with its marks: <b>…</b> bold, <ok>…</ok> green, <neg>…</neg> red (only these, as plain text). */
function rich(s: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /<(b|ok|neg)>(.*?)<\/\1>/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let k = 0;
  while ((m = re.exec(s))) {
    if (m.index > last) out.push(s.slice(last, m.index));
    out.push(
      <b key={k++} className={m[1] === 'b' ? undefined : m[1]}>
        {m[2]}
      </b>,
    );
    last = re.lastIndex;
  }
  if (last < s.length) out.push(s.slice(last));
  return out;
}

/** « 5 h », « 2 jours »: how long, in the person's words. */
const since = (t: TFunction, hours: number) => (hours < 48 ? t('ads.card.hours', { count: Math.max(1, hours) }) : t('ads.card.days', { count: Math.floor(hours / 24) }));

function factText(t: TFunction, kind: CardKind, f: Fact, line: string): string {
  const p = {
    count: f.count ?? 0,
    of: f.of ?? 0,
    pct: f.pct ?? 0,
    line,
    name: f.name ?? '',
    times: f.times ?? '',
    money: f.money === undefined ? '' : da(f.money),
    d: f.d === undefined ? '' : String(f.d).replace('.', ','),
    since: f.h !== undefined ? since(t, f.h) : f.d !== undefined ? t('ads.card.days', { count: f.d }) : '',
    label: f.part ? partLabel(t, kind, f.part) : '',
    wname: f.w ? wilayaName(f.w) : '',
  };
  return t(`ads.card.f.${f.k}`, p);
}

/** The card's own line under an order: the video it came from (a product's line), how long it waits, its fees… */
function extraOf(t: TFunction, kind: CardKind, r: Row): ReactNode {
  const bits: ReactNode[] = [];
  if (r.video)
    bits.push(
      <span key="v" className="spc-vid">
        <Icon name="play" />
        {r.video}
      </span>,
    );
  if (kind === 'toCall') bits.push(<span key="w">{t('ads.card.x.waits', { since: since(t, r.hours) })}</span>);
  if (kind === 'delivered' && r.days !== null) bits.push(<span key="d">{t('ads.card.x.deliveredIn', { count: Math.max(1, Math.round(r.days)) })}</span>);
  if (kind === 'run') bits.push(<span key="r">{r.days !== null ? t('ads.card.x.onRoad', { since: t('ads.card.days', { count: r.days }) }) : t('ads.card.x.depot')}</span>);
  if (kind === 'returns' && r.money) bits.push(<span key="m">{t('ads.card.x.fees', { money: da(r.money) })}</span>);
  if (!bits.length) return null;
  return <span className="spc-x">{bits.flatMap((b, i) => (i ? [' · ', b] : [b]))}</span>;
}

/** The dates of the card's numbers: « 1 déc. → 10 déc. » */
function periodText(lang: string, from: string, to: string): string {
  const f = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString(lang, { day: 'numeric', month: 'short' });
  return from === to ? f(from) : `${f(from)} → ${f(to)}`;
}

/** `part`: opened on one part of its bar (« + 26 annulées après »: « Confirmées », those cancelled since). */
export function SponsorCard({ line, kind: first, part: firstPart, from, to, accountId, onClose }: { line: CardLine; kind: CardKind; part?: string; from: string; to: string; accountId: string; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const [kind, setKind] = useState<CardKind>(first);
  const [part, setPart] = useState<string | null>(firstPart ?? null);
  const [limit, setLimit] = useState(60);
  const q = useRpc('ads.productOrders', { productId: line.productId, ...(line.adId ? { adId: line.adId } : {}), ...(line.campaign ? { campaign: line.campaign } : {}), from, to, accountId, kind, part, limit }, { staleTime: 30_000 });
  const D = q.data;
  const pick = (k: CardKind) => {
    setKind(k);
    setPart(null);
    setLimit(60);
  };
  // on a phone the tabs scroll sideways: the one open stays in sight
  const tabs = useRef<HTMLDivElement>(null);
  useEffect(() => {
    tabs.current?.querySelector('.on')?.scrollIntoView({ inline: 'center', block: 'nearest' });
  }, [kind]);
  const shown = CARD_TABS.filter((k) => k !== 'dup' || line.nums.dup > 0);
  const tone = (k: string, i: number) => (kind === 'returns' && /^w\d+$/.test(k) ? RETURN_TONES[i] ?? 'off' : TONE[`${kind}.${k}`] ?? 'off');
  const total = D && !D.hidden ? D.bar.reduce((s, b) => s + b.n, 0) : 0;
  return createPortal(
    <Modal
      sheet
      wide
      className="px-cfo spc"
      title={
        <span className="px-cfo-t">
          <span dir="auto">{line.name}</span>
          <small>{periodText(i18n.language || 'fr', from, to)}</small>
        </span>
      }
      onClose={onClose}
    >
      <div ref={tabs} className="px-cfo-tabs" role="tablist" aria-label={line.name}>
        {shown.map((k) => (
          <button key={k} type="button" role="tab" aria-selected={k === kind} className={k === kind ? 'on' : ''} disabled={!line.nums[k] && k !== kind} onClick={() => pick(k)}>
            {t(`ads.card.tab.${k}`)}
            <b className="ltr">{n(k === kind && D && !D.hidden ? D.total : line.nums[k])}</b>
          </button>
        ))}
      </div>
      {q.error ? (
        <ErrorBox error={q.error} onRetry={() => q.refetch()} />
      ) : !D ? (
        <Loading />
      ) : D.hidden ? (
        <p className="note">{t('ads.listOwnerOnly')}</p>
      ) : (
        <div className={q.isFetching ? 'spc-busy' : ''}>
          {D.facts.length > 0 && (
            <div className="spc-story">
              {D.facts.map((f, i) => (
                <p key={`${f.k}-${i}`} className={i === 0 ? 'lead' : undefined}>
                  {rich(factText(t, kind, f, line.name))}
                </p>
              ))}
            </div>
          )}
          {D.bar.length > 0 && kind !== 'dup' && (
            <div className="spc-bar-w">
              <div className="spc-bar-h">{t(`ads.card.barTitle.${kind}`)}</div>
              <div className="spc-bar" role="group" aria-label={t(`ads.card.barTitle.${kind}`)}>
                {D.bar.map((b, i) => (
                  <button
                    key={b.k}
                    type="button"
                    className={`t-${tone(b.k, i)}${part && part !== b.k ? ' dim' : ''}${part === b.k ? ' on' : ''}`}
                    style={{ flexGrow: b.n }}
                    title={`${partLabel(t, kind, b.k)} · ${b.n}`}
                    aria-pressed={part === b.k}
                    onClick={() => {
                      setPart((p) => (p === b.k ? null : b.k));
                      setLimit(60);
                    }}
                  >
                    {b.n / Math.max(1, total) >= 0.06 && <b className="ltr">{n(b.n)}</b>}
                  </button>
                ))}
              </div>
              <div className="spc-leg">
                {D.bar.map((b, i) => (
                  <button
                    key={b.k}
                    type="button"
                    className={part === b.k ? 'on' : part ? 'dim' : ''}
                    aria-pressed={part === b.k}
                    onClick={() => {
                      setPart((p) => (p === b.k ? null : b.k));
                      setLimit(60);
                    }}
                  >
                    <i className={`t-${tone(b.k, i)}`} />
                    <span dir="auto">{partLabel(t, kind, b.k)}</span> · <b className="ltr">{n(b.n)}</b>
                  </button>
                ))}
              </div>
            </div>
          )}
          {D.rows.length ? (
            <ul className="pxn-cards px-cfo-list">
              {D.rows.map((r) => (
                <li key={r.id}>
                  <Card r={r} seller={null} extra={extraOf(t, kind, r)} />
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-sx-empty">{t('ads.card.none')}</p>
          )}
          {D.count > D.rows.length && limit < 200 && (
            <button type="button" className="px-cfo-more" disabled={q.isFetching} onClick={() => setLimit((l) => Math.min(200, l + 60))}>
              {t('ads.card.more', { n: n(D.rows.length), of: n(D.count) })}
            </button>
          )}
        </div>
      )}
    </Modal>,
    document.body,
  );
}
