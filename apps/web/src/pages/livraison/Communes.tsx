// Sociétés de livraison › a company › « Communes » (the owner's « 0 faute » plan, 30 Nov 2026, lock 3): each commune of
// the official list and the company's own commune it is linked to. Pilotix links alone when two proofs agree (the same
// name and Arabic name, or the same sound and Arabic name); the others a person links here once (« Lier »), or says the
// company does not have it (« Pas chez eux »). Until then no order is confirmed to that company at home there. Every
// night the company's list is read again (a commune it removed shows « N'existe plus ») and the bell says what changed.
import { WILAYAS } from '@pilotix/shared';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Out } from '../../lib/backend';
import { dateTime, wilaya } from '../../lib/format';
import { useAction, useRpc } from '../../lib/query';
import { Empty, ErrorBox, Icon, Loading } from '../../ui/kit';
import { Modal } from '../../ui/modal';
import { useIsPhone } from '../../lib/useMedia';
import type { Company } from './forms';
import './communes.css';

type Row = Out<'communes.links'>['rows'][number];
type State = NonNullable<Row['state']>;
const TONE: Record<State, string> = { ok: 'ok', check: 'warn', none: 'off', gone: 'bad' };
/** the reasons Pilotix gives (communelinks › WHY), said in the screen's language */
const WHY_KEY: Record<string, string> = {
  'Aucune commune de ce nom chez la société': 'none',
  'Même nom, mais le nom arabe est différent': 'arabic',
  'Même son seulement': 'sound',
  'Même nom arabe seulement': 'arOnly',
  'Nom proche seulement': 'close',
  'La société n’a plus cette commune': 'gone',
  'La même commune de la société qu’une autre commune': 'twice',
  'Pas chez la société (dit par une personne)': 'hand',
};
const SAME_NAME = 'Même nom, mais le nom arabe est différent';

export function CommunesModal({ company, onClose }: { company: Company; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const ar = i18n.language === 'ar';
  const [show, setShow] = useState<'todo' | 'all'>('todo');
  const [w, setW] = useState<number | ''>('');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<number | null>(null);
  const links = useRpc('communes.links', { companyId: company.id, show, wilayaId: w || null });
  const refresh = useAction('communes.refresh', { success: (r) => t('livraison.communes.refreshed', { count: r.changes }) });
  const same = useAction('communes.linkSameName', { success: (r) => t('livraison.communes.sameDone', { count: r.linked }) });
  const d = links.data;
  const rows = useMemo(() => {
    const k = q.trim().toLowerCase();
    if (!k || !d) return d?.rows ?? [];
    return d.rows.filter((r) => [r.fr, r.ar, r.before ?? '', r.extName ?? ''].some((x) => x.toLowerCase().includes(k)));
  }, [d, q]);
  const sameCount = (d?.rows ?? []).filter((r) => r.state === 'check' && r.how === 'auto' && r.why === SAME_NAME).length;
  const why = (r: Row) => (r.why ? (WHY_KEY[r.why] ? t(`livraison.communes.why.${WHY_KEY[r.why]}`) : r.why) : null);
  return (
    <Modal title={t('livraison.communes.title', { name: company.name })} onClose={onClose} wide className="pxcm">
      <p className="muted pxcm-lead">{t('livraison.communes.lead', { name: company.name })}</p>
      {links.isLoading ? (
        <Loading />
      ) : links.error ? (
        <ErrorBox error={links.error} onRetry={() => links.refetch()} />
      ) : !d?.list ? (
        <Empty>{t('livraison.communes.noList', { name: company.name })}</Empty>
      ) : (
        <>
          <div className="pxcm-counts" role="group" aria-label={t('livraison.communes.title', { name: company.name })}>
            <span className="pxcm-n ok">
              <b className="ltr">{d.counts.ok}</b> <span>{t('livraison.communes.count.ok', { count: d.counts.ok })}</span>
            </span>
            <span className={`pxcm-n ${d.counts.check ? 'warn' : 'zero'}`}>
              <b className="ltr">{d.counts.check}</b> <span>{t('livraison.communes.count.check', { count: d.counts.check })}</span>
            </span>
            <span className={`pxcm-n ${d.counts.none ? 'off' : 'zero'}`}>
              <b className="ltr">{d.counts.none}</b> <span>{t('livraison.communes.count.none', { count: d.counts.none })}</span>
            </span>
            <span className={`pxcm-n ${d.counts.gone ? 'bad' : 'zero'}`}>
              <b className="ltr">{d.counts.gone}</b> <span>{t('livraison.communes.count.gone', { count: d.counts.gone })}</span>
            </span>
          </div>
          {d.failed.length > 0 && <p className="pxcm-warn">{t('livraison.communes.failed', { count: d.failed.length, list: d.failed.map((x) => String(x).padStart(2, '0')).join(', ') })}</p>}
          <div className="row pxcm-bar">
            <select value={show} onChange={(e) => setShow(e.target.value as 'todo' | 'all')} aria-label={t('livraison.communes.show')}>
              <option value="todo">{t('livraison.communes.todo', { count: d.counts.check + d.counts.none + d.counts.gone })}</option>
              <option value="all">{t('livraison.communes.all')}</option>
            </select>
            <select value={w} onChange={(e) => setW(e.target.value ? Number(e.target.value) : '')} aria-label={t('livraison.fees.wilaya')}>
              <option value="">{t('livraison.desks.allWilayas')}</option>
              {WILAYAS.map((_, i) => (
                <option key={i} value={i + 1}>
                  {wilaya(i + 1)}
                </option>
              ))}
            </select>
            <input className="pxcm-q" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('livraison.communes.search')} aria-label={t('livraison.communes.search')} />
            <span className="grow pxcm-sp" />
            {sameCount > 0 && (
              <button className="btn" disabled={same.isPending} onClick={() => same.mutate({ companyId: company.id, wilayaId: w || null })}>
                {t('livraison.communes.sameAll', { count: sameCount })}
              </button>
            )}
            <button className="btn" disabled={refresh.isPending} onClick={() => refresh.mutate({ companyId: company.id })}>
              <Icon name="refresh" /> {refresh.isPending ? t('common.loading') : t('livraison.communes.refresh')}
            </button>
          </div>
          {!rows.length ? (
            <Empty>{show === 'todo' ? t('livraison.communes.allOk', { name: company.name }) : t('livraison.communes.empty')}</Empty>
          ) : (
            <div className="tbl-wrap pxcm-list">
              <table className="tbl">
                <thead>
                  <tr>
                    <th>{t('livraison.communes.ours')}</th>
                    <th>{t('livraison.communes.theirs', { name: company.name })}</th>
                    <th>{t('livraison.communes.stateCol')}</th>
                    <th className="wide" />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <CommuneRow key={r.code} r={r} ar={ar} company={company} why={why(r)} open={open === r.code} onOpen={() => setOpen(open === r.code ? null : r.code)} onDone={() => setOpen(null)} />
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="muted pxcm-foot">
            <Icon name="clock" /> {d.guardAt ? t('livraison.communes.guardAt', { at: dateTime(d.guardAt) }) : t('livraison.communes.guardNever')}
          </p>
        </>
      )}
    </Modal>
  );
}

function CommuneRow({ r, ar, company, why, open, onOpen, onDone }: { r: Row; ar: boolean; company: Company; why: string | null; open: boolean; onOpen: () => void; onDone: () => void }) {
  const { t } = useTranslation();
  const phone = useIsPhone();
  const link = useAction('communes.link', { success: t('livraison.communes.linked'), onDone });
  const state = (r.state ?? 'check') as State;
  const picker = open && <Picker r={r} company={company} busy={link.isPending} onPick={(o) => link.mutate({ companyId: company.id, code: r.code, extId: o?.id ?? null, extName: o?.name ?? null })} onCancel={onDone} />;
  const name = ar ? r.ar || r.fr : r.fr;
  const before = ar ? r.beforeAr : r.before;
  return (
    <>
      <tr className={open ? 'pxcm-open' : ''}>
        <td data-l={t('livraison.communes.ours')}>
          <span className="pxcm-name">
            <b>{name}</b>
            <small>
              {wilaya(r.wilayaId)}
              {before ? ` · ${t('common.communeBefore', { name: before })}` : ''}
            </small>
          </span>
        </td>
        <td data-l={t('livraison.communes.theirs', { name: company.name })}>
          {r.extName ? (
            <span className="pxcm-name">
              <b>{r.extName}</b>
              {r.extAr && <small dir="rtl">{r.extAr}</small>}
            </span>
          ) : (
            <span className="muted">—</span>
          )}
        </td>
        <td data-l={t('livraison.communes.stateCol')}>
          <span className={`badge t-${TONE[state]}`}>{t(`livraison.communes.state.${state}`)}</span>
          {r.how === 'hand' && <small className="pxcm-how">{t('livraison.communes.byHand')}</small>}
          {state !== 'ok' && why && <small className="pxcm-why">{why}</small>}
        </td>
        <td className="wide px-act" data-l="">
          <div className="row pxcm-acts">
            {state === 'check' && r.extId && (
              <button className="btn small primary" disabled={link.isPending} onClick={() => link.mutate({ companyId: company.id, code: r.code, extId: r.extId, extName: r.extName })}>
                {t('livraison.communes.link')}
              </button>
            )}
            <button className="btn small" onClick={onOpen} aria-expanded={open}>
              {state === 'ok' ? t('livraison.communes.change') : t('livraison.communes.choose')}
            </button>
          </div>
          {/* the phone: the choice inside the commune's own card */}
          {phone && picker}
        </td>
      </tr>
      {!phone && open && (
        <tr className="pxcm-pick">
          <td colSpan={4}>{picker}</td>
        </tr>
      )}
    </>
  );
}

/** The company's communes of that wilaya, to link one by hand (or « Pas chez eux »). */
function Picker({ r, company, busy, onPick, onCancel }: { r: Row; company: Company; busy: boolean; onPick: (o: { id: string; name: string } | null) => void; onCancel: () => void }) {
  const { t } = useTranslation();
  const opts = useRpc('communes.options', { companyId: company.id, wilayaId: r.wilayaId });
  // by its place in the list: two communes of a company can share an id (Ecotrack's postal codes)
  const [pick, setPick] = useState<number | null>(null);
  const list = opts.data ?? [];
  const cur = pick ?? list.findIndex((o) => o.id === r.extId && o.name === r.extName);
  if (opts.isLoading) return <Loading />;
  if (opts.error) return <ErrorBox error={opts.error} onRetry={() => opts.refetch()} />;
  return (
    <div className="pxcm-picker">
      <label>
        <span>{t('livraison.communes.pickLabel', { name: company.name, commune: r.fr })}</span>
        <select value={cur} onChange={(e) => setPick(Number(e.target.value))}>
          <option value={-1}>{t('livraison.communes.pickNone')}</option>
          {list.map((o, k) => (
            <option key={`${k}-${o.id}`} value={k} disabled={!!o.takenBy && o.takenBy !== r.fr}>
              {o.name}
              {o.ar ? ` · ${o.ar}` : ''}
              {o.takenBy && o.takenBy !== r.fr ? ` (${t('livraison.communes.takenBy', { name: o.takenBy })})` : ''}
            </option>
          ))}
        </select>
      </label>
      <div className="row">
        <button className="btn small primary" disabled={busy || cur < 0 || !list[cur]} onClick={() => list[cur] && onPick(list[cur])}>
          {t('livraison.communes.link')}
        </button>
        <button className="btn small" disabled={busy} onClick={() => onPick(null)}>
          {t('livraison.communes.notThere')}
        </button>
        <span className="grow" />
        <button className="btn small ghost" onClick={onCancel}>
          {t('common.cancel')}
        </button>
      </div>
    </div>
  );
}
