import { useQueryClient } from '@tanstack/react-query';
import { phoneIntl, type OrderEvent } from '@pilotix/shared';
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { when } from '../../lib/format';
import { hasMouse } from '../../lib/useMedia';
import { useBackLayer } from '../../lib/backLayer';
import { rpc } from '../../lib/backend';
import { useRpc } from '../../lib/query';
import { useScope } from '../../lib/seller';
import { telHref, waHref } from './shared';
import { copyText, Icon } from '../../ui/kit';
import { PhoneOf } from '../../ui/PhoneOf';
import { CallRecordings } from '../../ui/CallRecordings';
import { toast } from '../../ui/toast';
import { eventText } from '../orders/OrderCard';

/** The order's history in a small floating tab: what happened, when, and who did it (newest first). */
export function HistoryTab({ orderId, refLabel, anchor, onClose }: { orderId: number; refLabel: string; anchor: HTMLElement; onClose: () => void }) {
  const { t } = useTranslation();
  const meta = useRpc('orders.uiMeta', {}, { staleTime: 5 * 60_000 });
  const names = new Map(Object.entries(meta.data?.names ?? {}));
  const ev = useRpc('orders.events', { id: orderId }, { placeholderData: undefined, staleTime: 15_000 });
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ top: -9999, left: -9999 });
  useLayoutEffect(() => {
    const place = () => {
      const a = anchor.getBoundingClientRect();
      const w = box.current?.offsetWidth ?? 340;
      const h = box.current?.offsetHeight ?? 200;
      const left = Math.min(Math.max(8, a.right - w), window.innerWidth - w - 8);
      const below = a.bottom + 6;
      const top = below + h > window.innerHeight - 8 && a.top - h - 6 > 8 ? a.top - h - 6 : Math.min(below, window.innerHeight - h - 8);
      setPos({ top: Math.max(8, top), left });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => (window.removeEventListener('resize', place), window.removeEventListener('scroll', place, true));
  }, [anchor, ev.data]);
  useEffect(() => {
    const down = (e: MouseEvent) => {
      if (box.current?.contains(e.target as Node) || anchor.contains(e.target as Node)) return;
      onClose();
    };
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key);
    return () => (document.removeEventListener('mousedown', down), document.removeEventListener('keydown', key));
  }, [anchor, onClose]);
  const name = (v: string | null) => (v ? names.get(v) ?? v : '—');
  const company = (v: string | null) => (v ? names.get(`c${v}`) ?? v : '—');
  const list: OrderEvent[] = ev.data ? [...ev.data].reverse() : [];
  return createPortal(
    <div ref={box} className="px-hist" role="dialog" aria-label={t('confirmation.hist.title', { ref: refLabel })} style={{ top: pos.top, left: pos.left }}>
      <div className="px-hist-h">
        <Icon name="history" />
        <b>{t('confirmation.hist.title', { ref: refLabel })}</b>
        <button type="button" className="px-hist-x" aria-label={t('common.close')} onClick={onClose}>
          <Icon name="x" />
        </button>
      </div>
      {/* its calls' recordings, for the administrator and the chefs d'équipe (call recording, step 2) */}
      <CallRecordings orderId={orderId} place="tab" />
      {!ev.data ? (
        <div className="px-hist-empty">…</div>
      ) : list.length === 0 ? (
        <div className="px-hist-empty">{t('confirmation.hist.none')}</div>
      ) : (
        <ol className="px-hist-list">
          {list.map((e) => (
            <li key={e.id} className={`k-${e.kind}`}>
              <span className="px-hist-dot" />
              <div>
                <div className="px-hist-what">{eventText(t, e, name, company)}</div>
                <div className="px-hist-meta">
                  <span className="ltr">{when(e.at)}</span>
                  {e.userName && <span> · {e.userName}</span>}
                </div>
                {e.note && <div className="px-hist-note">{e.note}</div>}
              </div>
            </li>
          ))}
        </ol>
      )}
    </div>,
    document.body,
  );
}

/** A button that opens the history tab of one order. Its name is the words written in it (« Numéro erroné »), as a person
 *  who speaks to the screen says them; `title` comes after, or is the name of a button with only an icon. `label`: the
 *  name, when the words alone do not say what the button is (« Voir »); it begins with those words. */
export function HistoryButton({ orderId, refLabel, className, children, title, label }: { orderId: number; refLabel: string; className: string; children: React.ReactNode; title: string; label?: string }) {
  const [el, setEl] = useState<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" ref={setEl} className={`${className} ${open ? 'on' : ''}`} aria-expanded={open} aria-label={label} title={title} onClick={(e) => (e.stopPropagation(), setOpen((v) => !v))}>
        {children}
      </button>
      {open && el && <HistoryTab orderId={orderId} refLabel={refLabel} anchor={el} onClose={() => setOpen(false)} />}
    </>
  );
}

/** The phone number with two small icons beside it: call (logged on the order) and message (asks SMS or WhatsApp). */
export function PhoneCell({ order }: { order: { id: number; ref: string; phone: string; customerName: string; phoneHidden?: boolean } }) {
  const qc = useQueryClient();
  const { t } = useTranslation();
  const seller = useScope();
  const [btn, setBtn] = useState<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  // 3 days after the order is over the server sends no number (oldphones.ts): « Numéro caché », nothing to call
  if (order.phoneHidden) return <PhoneOf o={order} />;
  return (
    <span className="px-ph" onClick={(e) => e.stopPropagation()}>
      <span className="qph ltr">{order.phone}</span>
      <span className="px-ph-acts">
        <a className="px-ph-i" href={telHref(order.phone)} aria-label={t('confirmation.callNum', { p: order.phone })} title={t('confirmation.call')} onClick={() => rpc('orders.logCall', { id: order.id }, seller).then(() => qc.invalidateQueries(), () => {})}>
          <Icon name="phone" />
        </a>
        <button type="button" ref={setBtn} className={`px-ph-i ${open ? 'on' : ''}`} aria-haspopup="menu" aria-expanded={open} aria-label={t('confirmation.msgNum', { p: order.phone })} title={t('confirmation.message')} onClick={() => setOpen((v) => !v)}>
          <Icon name="message" />
        </button>
      </span>
      {open && btn && <MsgMenu order={order} anchor={btn} onClose={() => setOpen(false)} />}
    </span>
  );
}

/** The small box under a call or message button: placed under the button (above it when there is no room), closed by a
 * tap elsewhere (on a touch screen that tap only closes it), a scroll or Échap. Used on computers (phone column) and on phones (order cards and the opened order). */
function ChoiceBox({ anchor, onClose, label, children }: { anchor: HTMLElement; onClose: () => void; label: string; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ top: -9999, left: -9999 });
  useLayoutEffect(() => {
    const a = anchor.getBoundingClientRect();
    const w = box.current?.offsetWidth ?? 260;
    const h = box.current?.offsetHeight ?? 150;
    const top = a.bottom + 6 + h > window.innerHeight - 8 ? a.top - h - 6 : a.bottom + 6;
    setPos({ top: Math.max(8, top), left: Math.min(Math.max(8, a.left + a.width / 2 - w / 2), window.innerWidth - w - 8) });
  }, [anchor]);
  // touch screens: an invisible veil takes the tap that closes the box, so it doesn't also open what is under it
  const touch = !hasMouse();
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', key);
    if (touch) return () => document.removeEventListener('keydown', key);
    const outside = (e: Event) => !box.current?.contains(e.target as Node) && !anchor.contains(e.target as Node) && onClose();
    const scroll = (e: Event) => !box.current?.contains(e.target as Node) && onClose();
    document.addEventListener('pointerdown', outside);
    window.addEventListener('scroll', scroll, true);
    return () => (document.removeEventListener('keydown', key), document.removeEventListener('pointerdown', outside), window.removeEventListener('scroll', scroll, true));
  }, [anchor, onClose, touch]);
  return createPortal(
    // a portal still sends its clicks up to the React parents (an order card would open): keep them here
    <>
      {touch && <BackCloses onClose={onClose} />}
      {touch && (
        <div
          className="px-msg-veil"
          aria-hidden="true"
          onClick={(e) => {
            e.stopPropagation();
            onClose();
          }}
        />
      )}
      <div ref={box} className="px-msg" role="menu" aria-label={label} style={{ top: pos.top, left: pos.left }} onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
        {children}
      </div>
    </>,
    document.body,
  );
}

/** The phone's back button closes the open menu, not the page under it. */
function BackCloses({ onClose }: { onClose: () => void }) {
  useBackLayer(() => onClose());
  return null;
}

/** Small menu under the message icon: SMS or WhatsApp. The ready message is copied, then the app opens with it filled in. */
export function MsgMenu({ order, anchor, onClose, ready }: { order: { ref: string; phone: string; customerName: string }; anchor: HTMLElement; onClose: () => void; ready?: string }) {
  const { t } = useTranslation();
  const meta = useRpc('orders.uiMeta', {}, { staleTime: 5 * 60_000 });
  // `ready`: a page's own message (Suivi); otherwise the shop's template from Réglages
  const tpl = ready ?? meta.data?.whatsappTemplate ?? 'Bonjour {nom}, ici {boutique} à propos de votre commande {ref}.';
  const vars = { nom: order.customerName, boutique: meta.data?.shopName ?? 'Pilotix', ref: order.ref };
  const text = tpl.replace(/\{(nom|boutique|ref)\}/g, (_, k: 'nom' | 'boutique' | 'ref') => vars[k]);
  const go = async (href: string) => {
    const ok = await copyText(text);
    if (ok) toast(t('confirmation.msg.copied'), 'ok');
    window.open(href, '_blank', 'noopener');
    onClose();
  };
  return (
    <ChoiceBox anchor={anchor} onClose={onClose} label={t('confirmation.message')}>
      <div className="px-msg-h">{t('confirmation.msg.how')}</div>
      <button type="button" role="menuitem" className="px-msg-it" onClick={() => go(`sms:${order.phone}?body=${encodeURIComponent(text)}`)}>
        <span className="px-msg-ic sms">
          <Icon name="message" />
        </span>
        <span>
          <b>{t('confirmation.msg.sms')}</b>
          <small>{t('confirmation.msg.smsSub')}</small>
        </span>
      </button>
      <button type="button" role="menuitem" className="px-msg-it" onClick={() => go(waHref(order.phone, tpl, vars))}>
        <span className="px-msg-ic wa">
          <Icon name="whatsapp" />
        </span>
        <span>
          <b>WhatsApp</b>
          <small>{t('confirmation.msg.waSub')}</small>
        </span>
      </button>
      <div className="px-msg-txt">{text}</div>
    </ChoiceBox>
  );
}

/** Small menu under a call button (phones): a normal phone call, or WhatsApp (its chat opens: one more tap on 📞 calls).
 * `onCall` runs when a way is picked (Confirmation and Suivi count the call on the order). */
export function CallMenu({ phone, anchor, onClose, onCall }: { phone: string; anchor: HTMLElement; onClose: () => void; onCall?: () => void }) {
  const { t } = useTranslation();
  // the link opens the phone app or WhatsApp first; the menu closes right after
  const picked = () => {
    onCall?.();
    setTimeout(onClose, 0);
  };
  return (
    <ChoiceBox anchor={anchor} onClose={onClose} label={t('confirmation.call')}>
      <div className="px-msg-h">{t('confirmation.callBy.how')}</div>
      <a role="menuitem" className="px-msg-it" href={telHref(phone)} onClick={picked}>
        <span className="px-msg-ic tel">
          <Icon name="phone" />
        </span>
        <span>
          <b>{t('confirmation.callBy.phone')}</b>
          <small>{t('confirmation.callBy.phoneSub')}</small>
        </span>
      </a>
      <a role="menuitem" className="px-msg-it" href={`https://wa.me/${phoneIntl(phone)}`} target="_blank" rel="noopener" onClick={picked}>
        <span className="px-msg-ic wa">
          <Icon name="whatsapp" />
        </span>
        <span>
          <b>WhatsApp</b>
          <small>{t('confirmation.callBy.waSub')}</small>
        </span>
      </a>
    </ChoiceBox>
  );
}

/** A call button that asks first (phone or WhatsApp). The page keeps its own look through `className`. */
export function AskCall({ phone, className, label, onCall, children }: { phone: string; className: string; label: string; onCall?: () => void; children: ReactNode }) {
  const [btn, setBtn] = useState<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  // no number (hidden 3 days after the order is over: oldphones.ts): no button that would call nobody
  if (!phone?.trim()) return null;
  return (
    <>
      <button
        type="button"
        ref={setBtn}
        className={`${className}${open ? ' on' : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
      >
        {children}
      </button>
      {open && btn && <CallMenu phone={phone} anchor={btn} onCall={onCall} onClose={() => setOpen(false)} />}
    </>
  );
}

/** A message button that asks first (SMS or WhatsApp), with the ready message. */
export function AskMsg({ order, ready, className, label, children }: { order: { ref: string; phone: string; customerName: string }; ready?: string; className: string; label: string; children: ReactNode }) {
  const [btn, setBtn] = useState<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  if (!order.phone?.trim()) return null;
  return (
    <>
      <button
        type="button"
        ref={setBtn}
        className={`${className}${open ? ' on' : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
      >
        {children}
      </button>
      {open && btn && <MsgMenu order={order} ready={ready} anchor={btn} onClose={() => setOpen(false)} />}
    </>
  );
}
