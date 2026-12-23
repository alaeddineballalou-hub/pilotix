import { mayUseRoute, type Session } from '@pilotix/shared';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Avatar } from '../pages/profil/Avatar';
import { backend } from '../lib/backend';
import { Icon } from '../ui/kit';
import { AddStoreModal } from './Accounts';
import { BoutiqueLogo, useBoutiques } from './Boutiques';

/** The signed-in account at the right of the header (moved from the sidebar): picture, name and role; the menu opens my profile pages and signs out. */
/** On phones the header has no room for the language and theme buttons: they are in this menu instead (lang / onTheme). */
export function AccountMenu({ session, onLogout, lang, onTheme }: { session: Session; onLogout: () => void; lang?: { value: string; options: string[]; onChange: (l: string) => void }; onTheme?: () => void }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [modal, setModal] = useState<'add' | 'agency' | 'marketer' | null>(null);
  // the boutique open now: its logo and its name at the top (its owner reaches « Mes boutiques » from here)
  const bq = useBoutiques();
  const cur = bq.data?.find((b) => b.current);
  const owns = !!bq.data?.some((b) => b.owner && b.kind === 'store');
  const box = useRef<HTMLDivElement>(null);
  const shop = session.shop;
  useEffect(() => {
    if (!open) return;
    // a tap or click outside (pointerdown: phones too), Escape, or another page: the menu closes
    const down = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    const away = () => setOpen(false);
    document.addEventListener('pointerdown', down);
    document.addEventListener('keydown', key);
    window.addEventListener('hashchange', away);
    return () => (document.removeEventListener('pointerdown', down), document.removeEventListener('keydown', key), window.removeEventListener('hashchange', away));
  }, [open]);
  const p = session.profile;
  const role = session.roles.map((r) => t(`roles.${r}`)).join(' · ');
  const go = (tab: string) => {
    setOpen(false);
    location.hash = `#/profil/${tab}`;
  };
  const item = (icon: string, label: string, on: () => void, cls?: string) => (
    <button type="button" role="menuitem" className={cls} onClick={on}>
      <Icon name={icon} />
      {label}
    </button>
  );
  return (
    <div className="px-me" ref={box}>
      {/* its name is the words written in it; on a phone, where only the picture shows, its title */}
      <button type="button" className="px-me-btn" data-private aria-haspopup="menu" aria-expanded={open} title={t('shell.account', { name: p.name })} onClick={() => setOpen((v) => !v)}>
        {cur?.logo ? <BoutiqueLogo name={cur.name} logo={cur.logo} size={34} /> : <Avatar p={p} />}
        <span className="px-me-t">
          <b>{cur?.name || shop?.name || p.name}</b>
          <small>{shop || cur ? `${p.name} · ${role}` : role}</small>
        </span>
        {shop && shop.supportUnread > 0 && <span className="px-me-dot" aria-hidden="true" />}
        <Icon name="chevron" className="px-me-ch" />
      </button>
      {open && (
        <div className="px-me-menu" role="menu">
          <a className="px-me-head" href="#/profil/infos" onClick={() => setOpen(false)}>
            <Avatar p={p} size="big" />
            <span className="px-me-t">
              <b>{p.name}</b>
              <small>{p.email || role}</small>
            </span>
          </a>
          {item('usercog', t('profil.title'), () => go('infos'))}
          {item('settings', t('profil.tSettings'), () => go('parametres'))}
          {(!shop?.kind || shop.kind === 'store') && !p.agencyId && item('gift', t('profil.tRef'), () => go('parrainage'))}
          {(!shop?.kind || shop.kind === 'store') && !p.agencyId && !shop?.demo && backend.kind !== 'demo' && item('sparkles', t('profil.tAi'), () => go('assistants'))}
          {item('lock', t('profil.pwd'), () => go('securite'))}
          {owns && item('store', t('boutiques.title'), () => (setOpen(false), (location.hash = '#/boutiques')))}
          {shop && !shop.demo && backend.kind !== 'demo' && (shop.canAddStore || shop.canAddAgency || shop.canAddMarketer || mayUseRoute(session, 'support')) && (
            <>
              <hr />
              {/* going to another boutique: the boutique at the bottom of the menu */}
              {shop.canAddStore && item('plus', t('shop.acc.addStore'), () => (setOpen(false), setModal('add')))}
              {shop.canAddAgency && item('headset', t('agency.create'), () => (setOpen(false), setModal('agency')))}
              {shop.canAddMarketer && item('megaphone', t('agency.mk.create'), () => (setOpen(false), setModal('marketer')))}
              {mayUseRoute(session, 'support') && (
                <button type="button" role="menuitem" onClick={() => (setOpen(false), (location.hash = '#/aide/contact'))}>
                  <Icon name="chat" />
                  {t('shop.aide.title')}
                  {shop.supportUnread > 0 && <span className="nav-count ltr">{shop.supportUnread}</span>}
                </button>
              )}
            </>
          )}
          {session.platformStaff && (
            <>
              <hr />
              {item('shield', t('shop.controlRoom'), () => {
                setOpen(false);
                location.hash = '#/platform';
              })}
            </>
          )}
          {(lang || onTheme) && (
            <div className="px-me-phone">
              <hr />
              {lang && (
                <div className="px-me-lang" role="group" aria-label={t('shell.language')}>
                  <Icon name="globe" />
                  {lang.options.map((l) => (
                    <button key={l} type="button" className={l === lang.value ? 'on' : ''} aria-pressed={l === lang.value} onClick={() => lang.onChange(l)}>
                      {l.toUpperCase()}
                    </button>
                  ))}
                </div>
              )}
              {onTheme && item('moon', t('shell.theme'), () => onTheme())}
            </div>
          )}
          <hr />
          {item('logout', t('shell.logout'), () => (setOpen(false), onLogout()), 'px-me-out')}
        </div>
      )}
      {modal === 'add' && <AddStoreModal onClose={() => setModal(null)} />}
      {modal === 'agency' && <AddStoreModal kind="agency" onClose={() => setModal(null)} />}
      {modal === 'marketer' && <AddStoreModal kind="marketer" onClose={() => setModal(null)} />}
    </div>
  );
}
