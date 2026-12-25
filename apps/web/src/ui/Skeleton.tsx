// Grey boxes in the shape of what is coming, while a list or the numbers load (ledger R-03: Accueil, Commandes,
// Confirmation, Suivi, Dépôt), instead of « Chargement… » alone on an empty screen. One component, four shapes:
//   table   a computer's list: a head and rows; on a phone the same rows become cards, as the tables do there
//   cards   the phone's cards (`wide`: laid out side by side on a computer, like .px-wide)
//   kpis    the number boxes
//   panel   a card's lines (Co-Pilot, a team's board)
// Only drawing: the call, the data and its order are the page's own. A screen reader hears « Chargement… » once.
// It keeps the class « loading »: ui/motion.ts knows by it that the data has landed.
import { useTranslation } from 'react-i18next';
import { useIsPhone } from '../lib/useMedia';
import { SKELETON_COUNT, SKELETON_LINES, type SkeletonKind, skeletonOf } from './skeletonOf';
import { Loading } from './kit';
import { useViewMode } from './ViewSwitch';
import './skeleton.css';

const times = (n: number) => Array.from({ length: n }, (_, i) => i);

export function Skeleton({ kind, wide, count = SKELETON_COUNT[kind] + (wide ? 3 : 0) }: { kind: SkeletonKind; count?: number; wide?: boolean }) {
  const { t } = useTranslation();
  return (
    <div className={`loading sk sk-${kind}${wide ? ' sk-wide' : ''}`} role="status" data-px-still="">
      <span className="sr-only">{t('common.loading')}</span>
      {/* the number boxes stand in the real ones' own grid (.kpis): the same columns at every width */}
      <div className={kind === 'kpis' ? 'sk-b kpis' : 'sk-b'} aria-hidden="true">
        {times(count).map((i) => (
          <div key={i} className="sk-item">
            {times(SKELETON_LINES[kind]).map((k) => (
              <i key={k} />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

/** A page whose code is still on its way: the shape it opens with (lists: a table, cards on a phone). */
export function PageSkeleton({ page, sub }: { page: string; sub?: string }) {
  const phone = useIsPhone();
  const [mode] = useViewMode(page);
  const kind = skeletonOf(page, sub, phone, mode);
  if (!kind) return <Loading />;
  return kind === 'cards' ? (
    <Skeleton kind="cards" wide={!phone} />
  ) : (
    <div className="card">
      <Skeleton kind={kind} />
    </div>
  );
}
