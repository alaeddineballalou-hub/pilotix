// Point de vente: the boutique's counter — Vendre (the products and the ticket), Ventes du jour, Clôture (the drawer
// counted) and Réglages (the owner). Shown once an administrator turns it on (Management › Modules). A service seller's
// is its door (the owner, 21 Dec 2026: « Point de vente » kept as the door): who came, who paid (pipeline/DoorDesk).
import { isShopOwner, sellsService } from '@pilotix/shared';
import { MENU_TABS, menuTabName } from '@pilotix/shared';
import { lazy, Suspense } from 'react';
import { useTranslation } from 'react-i18next';
import { currentShop } from '../../lib/features';
import { useSession } from '../../lib/session';
import { Loading, StageBar } from '../../ui/kit';
import type { PageProps } from '../registry';
import { Close } from './Close';
import { Sales } from './Sales';
import { Sell } from './Sell';
import { PosSettingsPage } from './Settings';
import './pos.css';

const DoorDesk = lazy(() => import('../pipeline/DoorDesk').then((m) => ({ default: m.DoorDesk })));
import { tabOn } from '../../lib/rights';

/** the page's tabs: the menu's list (packages/shared/src/menu.ts), shared with Utilisateurs › Rôles */
const TABS = MENU_TABS.pos;
type Tab = (typeof TABS)[number];

export function Pos({ sub }: PageProps) {
  const { t } = useTranslation();
  const { session } = useSession();
  const manage = !!session && isShopOwner(session);
  if (sellsService(currentShop()?.business))
    return (
      <Suspense fallback={<Loading />}>
        <DoorDesk />
      </Suspense>
    );
  const tabs = TABS.filter((k) => (k !== 'reglages' || manage) && tabOn('pos', k));
  const view: Tab = (tabs as readonly string[]).includes(sub ?? '') ? (sub as Tab) : 'vendre';
  return (
    <div className="pos">
      <StageBar flow={false} current={view} items={tabs.map((k) => ({ key: k, label: t(menuTabName('pos', k)), href: `#/pos/${k}` }))} />
      {view === 'vendre' ? <Sell /> : view === 'ventes' ? <Sales /> : view === 'cloture' ? <Close /> : <PosSettingsPage />}
    </div>
  );
}
