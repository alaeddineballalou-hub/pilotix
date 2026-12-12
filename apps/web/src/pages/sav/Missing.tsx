// « Ce qui manque » (the owner, 12 Dec 2026: « we never guess so the one who entered the ticket should enter the qty
// and choose the original variant product for that part »): the person ticks the order's article (its variant shows),
// then « Article entier » or « Pièces », and types every quantity — nothing is ticked or filled in for him. Used on a
// new « Pièce ou article manquant » ticket (computer and phone) and on its exchange (« Pièce ou article manquant »:
// what leaves, nothing comes back). The server checks the same (core sav.ts › missingOf).
import { SAV_MISSING_LIMITS } from '@pilotix/shared';
import type { OrderItem, SavMissingLine } from '@pilotix/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from '../../ui/kit';
import './missing.css';

type Item = OrderItem & { id: number };
export interface DraftPart {
  name: string;
  /** as typed: '' until the person writes it */
  qty: string;
}
export interface DraftLine {
  itemId: number;
  mode: 'whole' | 'parts' | null;
  whole: string;
  parts: DraftPart[];
}
export type MissingDraft = DraftLine[];

const M = SAV_MISSING_LIMITS;
const qtyOf = (s: string) => (/^\d+$/.test(s.trim()) ? Number(s.trim()) : NaN);
const okQty = (s: string, max: number) => {
  const n = qtyOf(s);
  return Number.isInteger(n) && n >= 1 && n <= max;
};
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** A ticket's « Ce qui manque » as the form holds it: the exchange starts from what the ticket's maker typed. */
export function draftFrom(lines: SavMissingLine[] | null | undefined): MissingDraft {
  return (lines ?? []).map((l) => ({
    itemId: l.itemId,
    mode: l.whole !== null ? 'whole' : 'parts',
    whole: l.whole !== null ? String(l.whole) : '',
    parts: l.parts.map((p) => ({ name: p.name, qty: String(p.qty) })),
  }));
}

/** What is still to fill in (none: ready to send). */
export function missingProblems(draft: MissingDraft, items: Item[]): string[] {
  const out = new Set<string>();
  if (!draft.length) out.add('pickLine');
  for (const l of draft) {
    const it = items.find((i) => i.id === l.itemId);
    if (!l.mode) out.add('pickMode');
    else if (l.mode === 'whole') {
      if (!okQty(l.whole, it?.qty ?? 999)) out.add('wholeQty');
    } else {
      if (!l.parts.length) out.add('noPart');
      if (l.parts.some((p) => !okQty(p.qty, M.partQtyMax))) out.add('qty');
    }
  }
  return [...out];
}

/** sav.create › missing */
export const missingInput = (draft: MissingDraft) =>
  draft.map((l) => ({
    itemId: l.itemId,
    whole: l.mode === 'whole' ? qtyOf(l.whole) : null,
    parts: l.mode === 'parts' ? l.parts.map((p) => ({ name: p.name.trim(), qty: qtyOf(p.qty) })) : [],
  }));

/** sav.exchange › lines, for « Pièce ou article manquant » */
export const exchangeLines = (draft: MissingDraft) =>
  draft.map((l) =>
    l.mode === 'whole'
      ? { itemId: l.itemId, qty: qtyOf(l.whole), whole: true }
      : { itemId: l.itemId, qty: 1, parts: l.parts.map((p) => ({ name: p.name.trim(), qty: qtyOf(p.qty) })) },
  );

/** « velo standard 16P / Gris : 1 × Guidon, 1 × Frein » · « 2 × velo standard 16P / Gris (article entier) » */
export function missingLabel(lines: SavMissingLine[], wholeWord: string) {
  return lines
    .map((l) => {
      const art = `${l.name}${l.variantTitle ? ` ${l.variantTitle}` : ''}`;
      return l.whole !== null ? `${l.whole} × ${art} (${wholeWord})` : `${art} : ${l.parts.map((p) => `${p.qty} × ${p.name}`).join(', ')}`;
    })
    .join(' · ');
}

export function MissingEditor({
  items,
  parts,
  value,
  onChange,
  showErrors,
}: {
  items: Item[];
  /** each product's parts list (Produits › Pièces), to pick from */
  parts: Record<number, { name: string }[]>;
  value: MissingDraft;
  onChange: (v: MissingDraft) => void;
  /** the person pressed the button: show what is missing in red */
  showErrors: boolean;
}) {
  const { t } = useTranslation();
  const [other, setOther] = useState<Record<number, string>>({});
  const lineOf = (id: number) => value.find((l) => l.itemId === id);
  const set = (id: number, patch: Partial<DraftLine>) => onChange(value.map((l) => (l.itemId === id ? { ...l, ...patch } : l)));
  const toggle = (id: number) => onChange(lineOf(id) ? value.filter((l) => l.itemId !== id) : [...value, { itemId: id, mode: null, whole: '', parts: [] }]);
  const addPart = (id: number, raw: string) => {
    const l = lineOf(id);
    const name = raw.trim().slice(0, M.partNameMax);
    if (!l || !name || l.parts.length >= M.partsMax || l.parts.some((p) => same(p.name, name))) return false;
    set(id, { parts: [...l.parts, { name, qty: '' }] });
    return true;
  };
  const dropPart = (id: number, name: string) => {
    const l = lineOf(id);
    if (l) set(id, { parts: l.parts.filter((p) => !same(p.name, name)) });
  };
  const setPartQty = (id: number, name: string, qty: string) => {
    const l = lineOf(id);
    if (l) set(id, { parts: l.parts.map((p) => (same(p.name, name) ? { ...p, qty } : p)) });
  };
  const addOther = (id: number) => {
    if (addPart(id, other[id] ?? '')) setOther((s) => ({ ...s, [id]: '' }));
  };

  return (
    <div className="pxm">
      <div className="pxm-h">
        <b>{t('sav.mi.title')}</b>
        <small>{t('sav.mi.help')}</small>
      </div>
      {showErrors && !value.length && <p className="pxm-err">{t('sav.mi.err.pickLine')}</p>}
      {items.map((i) => {
        const l = lineOf(i.id);
        const list = parts[i.productId] ?? [];
        return (
          <div key={i.id} className={`pxm-ln${l ? ' on' : ''}`}>
            <button type="button" className="pxm-art" role="checkbox" aria-checked={!!l} onClick={() => toggle(i.id)}>
              <span className={`pxm-ck${l ? ' on' : ''}`}>{l && <Icon name="check" />}</span>
              <span className="pxm-an">
                <b>{i.name}</b>
                {i.variantTitle && <span className="pxm-var">{i.variantTitle}</span>}
              </span>
              <small>{t('sav.mi.ordered', { count: i.qty })}</small>
            </button>
            {l && (
              <div className="pxm-body">
                <div className="pxm-modes" role="radiogroup" aria-label={t('sav.mi.what')}>
                  {(['whole', 'parts'] as const).map((m) => (
                    <button key={m} type="button" role="radio" aria-checked={l.mode === m} className={`pxm-mode${l.mode === m ? ' on' : ''}`} onClick={() => set(i.id, { mode: m })}>
                      {t(`sav.mi.${m}`)}
                    </button>
                  ))}
                </div>
                {showErrors && !l.mode && <p className="pxm-err">{t('sav.mi.err.pickMode')}</p>}
                {l.mode === 'whole' && (
                  <>
                    <div className="pxm-row">
                      <span className="pxm-pn">{t('sav.mi.howMany')}</span>
                      <QtyBox value={l.whole} bad={showErrors && !okQty(l.whole, i.qty)} label={`${t('sav.mi.howMany')} ${i.name}`} placeholder={t('sav.mi.qty')} onChange={(v) => set(i.id, { whole: v })} />
                    </div>
                    {showErrors && !okQty(l.whole, i.qty) && <p className="pxm-err">{t('sav.mi.err.wholeQty', { n: i.qty })}</p>}
                  </>
                )}
                {l.mode === 'parts' && (
                  <>
                    {list.length > 0 && (
                      <div className="pxm-chips">
                        {list.map((p) => {
                          const on = l.parts.some((x) => same(x.name, p.name));
                          return (
                            <button key={p.name} type="button" className={`pxm-chip${on ? ' on' : ''}`} aria-pressed={on} onClick={() => (on ? dropPart(i.id, p.name) : addPart(i.id, p.name))}>
                              <Icon name={on ? 'check' : 'plus'} /> {p.name}
                            </button>
                          );
                        })}
                      </div>
                    )}
                    {l.parts.map((p) => (
                      <div key={p.name} className="pxm-row">
                        <span className="pxm-pn">{p.name}</span>
                        <QtyBox value={p.qty} bad={showErrors && !okQty(p.qty, M.partQtyMax)} label={`${t('sav.mi.qty')} ${p.name}`} placeholder={t('sav.mi.qty')} onChange={(v) => setPartQty(i.id, p.name, v)} />
                        <button type="button" className="pxm-x" aria-label={t('sav.mi.remove', { v: p.name })} onClick={() => dropPart(i.id, p.name)}>
                          <Icon name="x" />
                        </button>
                      </div>
                    ))}
                    {showErrors && l.parts.some((p) => !okQty(p.qty, M.partQtyMax)) && <p className="pxm-err">{t('sav.mi.err.qty')}</p>}
                    {showErrors && !l.parts.length && <p className="pxm-err">{t('sav.mi.err.noPart')}</p>}
                    <div className="pxm-add">
                      <input
                        value={other[i.id] ?? ''}
                        maxLength={M.partNameMax}
                        placeholder={t('sav.mi.otherPart')}
                        aria-label={t('sav.mi.otherPart')}
                        onChange={(e) => setOther((s) => ({ ...s, [i.id]: e.target.value }))}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            addOther(i.id);
                          }
                        }}
                      />
                      <button type="button" className="pxm-addb" onClick={() => addOther(i.id)}>
                        <Icon name="plus" /> {t('sav.mi.add')}
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** A quantity box: empty until the person types it (« we never guess »), digits only. */
function QtyBox({ value, bad, label, placeholder, onChange }: { value: string; bad: boolean; label: string; placeholder: string; onChange: (v: string) => void }) {
  return (
    <input
      className={`pxm-q ltr${bad ? ' bad' : ''}`}
      type="text"
      inputMode="numeric"
      pattern="[0-9]*"
      maxLength={3}
      value={value}
      placeholder={placeholder}
      aria-label={label}
      aria-invalid={bad}
      onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 3))}
    />
  );
}
