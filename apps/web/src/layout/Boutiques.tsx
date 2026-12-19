// The person's boutiques: their logo (or their initials), the list (boutiques.list), and the boutique at the bottom of
// the menu — the one open now; a click lists the others to go into, « Toutes les boutiques », « Mes boutiques »
// and « Ajouter une boutique ». A seller never adds another seller: one account, many boutiques. An agency or a
// marketer's space of the same person is listed apart, under « Agences »: « Toutes les boutiques » never holds it (the
// owner, 19 Dec 2026: « boutique can be mixed but views between agency and seller should be unique »).
import type { Boutique } from '@pilotix/shared';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { allOnRaw } from '../lib/allMode';
import { backend } from '../lib/backend';
import { useRpcFor } from '../lib/query';
import { useMedia } from '../lib/useMedia';
import { useSession } from '../lib/session';
import { Icon } from '../ui/kit';
import { toast } from '../ui/toast';
import { AddStoreModal } from './Accounts';
import { setAllOn, StackLogo, useAllMode } from './AllBoutiques';
import './boutiques.css';

/** The person's boutiques (kept a minute; any change on screen asks again). */
export function useBoutiques() {
  const { session } = useSession();
  return useRpcFor(null, 'boutiques.list', {}, { staleTime: 60_000, enabled: !!session });
}

/** Two letters for a boutique without a logo: « Maison Fatima » → MF. */
export function initials(name: string): string {
  const w = name.trim().split(/\s+/).filter(Boolean);
  const s = w.length > 1 ? w[0][0] + w[1][0] : (w[0] ?? '?').slice(0, 2);
  return s.toUpperCase();
}

/** A boutique's logo, or its initials on a soft square. */
export function BoutiqueLogo({ name, logo, size = 32, className = '' }: { name: string; logo: string | null; size?: number; className?: string }) {
  return logo ? (
    <img className={`bq-logo ${className}`} src={logo} alt="" width={size} height={size} style={{ width: size, height: size }} draggable={false} />
  ) : (
    <span className={`bq-logo bq-logo-none ${className}`} style={{ width: size, height: size, fontSize: Math.round(size * 0.36) }} aria-hidden="true">
      {initials(name)}
    </span>
  );
}

/** Shown when the person has other boutiques, or owns this one (to reach « Mes boutiques »). */
export function showSwitch(list: Boutique[] | undefined): boolean {
  if (!list?.length) return false;
  const cur = list.find((b) => b.current);
  return list.length > 1 || (!!cur && cur.owner && cur.kind === 'store');
}

/** The boutique at the bottom of the menu; its list opens upwards. `folded`: the narrow menu shows the logo only. */
export function BoutiqueSwitch({ folded: foldedMenu }: { folded: boolean }) {
  const { t } = useTranslation();
  // the phone's menu is never narrow (it slides over the page)
  const phone = useMedia('(max-width: 900px)');
  const folded = foldedMenu && !phone;
  const { session, switchStore } = useSession();
  const q = useBoutiques();
  const list = q.data;
  const all = useAllMode();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<number | 'all' | null>(null);
  const [add, setAdd] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; bottom: number; width: number } | null>(null);
  // an agency's line also says what it is (« Agence ») and that it is the one open: its name stays whole
  const least = list?.some((b) => b.kind !== 'store') ? 284 : 248;

  // the list floats above the page (the menu itself cuts what goes past its edges)
  useLayoutEffect(() => {
    if (!open || !btn.current) return;
    const place = () => {
      const r = btn.current!.getBoundingClientRect();
      const width = Math.max(r.width, least);
      const rtl = document.documentElement.dir === 'rtl';
      const left = rtl ? Math.max(8, r.right - width) : Math.min(r.left, window.innerWidth - width - 8);
      setPos({ left, bottom: window.innerHeight - r.top + 8, width });
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [open, folded, least]);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => !btn.current?.contains(e.target as Node) && !menu.current?.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        btn.current?.focus();
      }
    };
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key);
    return () => (document.removeEventListener('mousedown', down), document.removeEventListener('keydown', key));
  }, [open]);

  if (!session || !showSwitch(list)) return null;
  const cur = list!.find((b) => b.current) ?? list![0];
  const owns = list!.some((b) => b.owner && b.kind === 'store');
  const canAdd = backend.kind === 'demo' ? false : !!session.shop?.canAddStore;
  const go = async (b: Boutique, together = false) => {
    // the one pressed, alone (« Toutes les boutiques » off) — or the boutiques together, through one of them
    const before = allOnRaw();
    setAllOn(together);
    if (b.current) return setOpen(false);
    setBusy(together ? 'all' : b.id);
    try {
      await switchStore(b.id);
      setOpen(false);
      location.hash = '#/accueil';
      toast(t('boutiques.switched', { name: together ? t('boutiques.all.title') : b.name }), 'ok');
    } catch (e: any) {
      // not gone in: as it was
      setAllOn(before);
      toast(e?.message ?? t('common.error'), 'bad');
    } finally {
      setBusy(null);
    }
  };
  const kindChip = (b: Boutique) => (b.kind === 'agency' ? t('agency.badge') : b.kind === 'marketer' ? t('agency.mk.badge') : null);
  const stores = list!.filter((b) => b.kind === 'store');
  const partners = list!.filter((b) => b.kind !== 'store');
  const apart = stores.length > 0 && partners.length > 0;
  // « Toutes les boutiques » is in the list from an agency's space too: the list is the same wherever it is opened
  const canAll = all.can || (cur.kind !== 'store' && all.boutiques.length > 1);
  const item = (b: Boutique) => {
    const here = b.current && !all.on;
    return (
      <button key={b.id} type="button" role="menuitem" className={`bq-menu-item${here ? ' here' : ''}`} disabled={busy !== null} onClick={() => void go(b)} aria-current={here ? 'true' : undefined}>
        <BoutiqueLogo name={b.name} logo={b.logo} size={26} />
        <span className="bq-menu-name">{b.name}</span>
        {kindChip(b) && <span className="chip bq-kind">{kindChip(b)}</span>}
        {b.locked && <span className="chip px-chip-bad">{t('shop.acc.locked')}</span>}
        {busy === b.id ? <span className="bq-menu-busy">…</span> : here ? <Icon name="check" className="bq-menu-here" /> : null}
      </button>
    );
  };
  return (
    <div className={`bq-switch${folded ? ' folded' : ''}`}>
      <button
        ref={btn}
        type="button"
        className={`bq-switch-btn${open ? ' open' : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
        title={t('boutiques.switchTitle', { name: cur.name })}
        onClick={() => setOpen((v) => !v)}
      >
        {all.on ? <StackLogo list={all.boutiques} size={folded ? 30 : 32} /> : <BoutiqueLogo name={cur.name} logo={cur.logo} size={folded ? 34 : 36} />}
        {!folded && (
          <>
            <span className="bq-switch-t">
              <b>{all.on ? t('boutiques.all.title') : cur.name}</b>
              <small>{all.on ? t('boutiques.all.count', { count: all.boutiques.length }) : list!.length > 1 ? t('boutiques.switchHint') : t('boutiques.openNow')}</small>
            </span>
            <svg className="bq-switch-ch" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="m7 15 5 5 5-5" />
              <path d="m7 9 5-5 5 5" />
            </svg>
          </>
        )}
      </button>
      {open &&
        pos &&
        createPortal(
          <div ref={menu} className="bq-menu" role="menu" style={{ left: pos.left, bottom: pos.bottom, width: pos.width }}>
            {list!.length > 1 && <span className="bq-menu-cap">{t(apart ? 'boutiques.capStores' : 'boutiques.switch')}</span>}
            {canAll && (
              <button
                type="button"
                role="menuitem"
                className={`bq-menu-item all${all.on ? ' here' : ''}`}
                disabled={busy !== null}
                aria-current={all.on ? 'true' : undefined}
                title={t('boutiques.all.help')}
                onClick={() => void go(all.boutiques.find((b) => b.current) ?? all.boutiques[0], true)}
              >
                <StackLogo list={all.boutiques} size={26} />
                <span className="bq-menu-name">{t('boutiques.all.title')}</span>
                {busy === 'all' ? <span className="bq-menu-busy">…</span> : all.on && <Icon name="check" className="bq-menu-here" />}
              </button>
            )}
            {list!.length > 1 && (apart ? stores : list!).map(item)}
            {apart && (
              <>
                <span className="bq-menu-cap next">{t('boutiques.capPartners')}</span>
                {partners.map(item)}
              </>
            )}
            {list!.length > 1 && (owns || canAdd) && <hr />}
            {owns && (
              <a role="menuitem" className="bq-menu-item" href="#/boutiques" onClick={() => setOpen(false)}>
                <span className="bq-menu-ic">
                  <Icon name="store" />
                </span>
                <span className="bq-menu-name">{t('boutiques.title')}</span>
              </a>
            )}
            {canAdd && (
              <button type="button" role="menuitem" className="bq-menu-item" onClick={() => (setOpen(false), setAdd(true))}>
                <span className="bq-menu-ic">
                  <Icon name="plus" />
                </span>
                <span className="bq-menu-name">{t('shop.acc.addStore')}</span>
              </button>
            )}
          </div>,
          document.body,
        )}
      {add && <AddStoreModal onClose={() => setAdd(false)} />}
    </div>
  );
}
