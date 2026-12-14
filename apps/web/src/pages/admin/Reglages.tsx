// Réglages: Boutique · Dépôts (a line to Produits › Dépôts) · Commandes du site web (webhook) · Mise à jour automatique des colis (cron) · Meta Ads · Score client ·
// and for the store's owner only (a multi-shop server): delete the store and all its data.
import { ADMIN_LIMITS } from '@pilotix/shared';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { server, shopApi } from '../../lib/backend';
import { useSession } from '../../lib/session';
import { pageIsOn } from '../../lib/features';
import { when } from '../../lib/format';
import { useAction, useRpc } from '../../lib/query';
import { Card, ErrorBox, Field, Help, Icon, Loading, copyText } from '../../ui/kit';
import { CopyCode } from '../../ui/CopyCode';
import { Modal } from '../../ui/modal';
import { toast } from '../../ui/toast';
import { ConfirmButton, intOf, WilayaOptions } from './bits';
import { DepotForm, Wh } from './DepotForm';
import { publicBase } from './Canaux';
import { ScoreRulesCard } from './ScoreRules';

export function ReglagesPage() {
  const q = useRpc('admin.settings.get', {});
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  const s = q.data!;
  return (
    <div className="settings-grid">
      <ShopCard s={s} />
      <StoreCodeCard />
      {/* the depots are managed in Produits & stock › Dépôts (add, change, hide, the stock of each: owner's choice, 25 Nov
          2026, step 7 of his table); a plan without that tab keeps the card here (its depot's name and address) */}
      {pageIsOn('produits', 'depots') ? <MovedDepotsCard /> : <DepotsCard />}
      {/* « Commandes du site web » is in Management › Canaux de vente now (owner's choice, 24 Nov 2026) */}
      <MovedWebCard />
      <CronCard cronKey={s.cron.key} last={s.lastSync} />
      <MetaCard meta={s.meta} />
      <ScoreRulesCard />
      <DeleteStoreCard />
    </div>
  );
}

/** The store's code (a multi-shop server): a partner (confirmation agency, marketer) types it to send the store a request. */
function StoreCodeCard() {
  const { t } = useTranslation();
  const { session } = useSession();
  const code = session?.shop?.code;
  if (!code || session?.shop?.demo) return null;
  return (
    <Card title={t('agency.store.codeTitle')} help={t('agency.store.codeHelp')} className="agx-codecard">
      <p className="agx-code-line">
        <CopyCode code={code} />
      </p>
      <p className="small muted">{t('agency.store.codeTextAll')}</p>
      <span className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <a className="btn small" href="#/agences">
          <Icon name="handshake" /> {t('nav.agences')}
        </a>
        <a className="btn small" href="#/marketers">
          <Icon name="trend" /> {t('nav.marketers')}
        </a>
      </span>
    </Card>
  );
}

/** Only the store's owner (the person who created it): the store and all its data are deleted for good. */
function DeleteStoreCard() {
  const { t } = useTranslation();
  const { session, logout, enter } = useSession();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const shop = session?.shop;
  if (!shop || !shop.owner || shop.primary || shop.demo) return null;
  const go = async () => {
    setBusy(true);
    setError('');
    try {
      const r = await server.deleteStore(password, name);
      toast(t('admin.settings.deleted', { name: shop.name }), 'ok');
      // the person goes on in another store of theirs, else back to the login page
      if (r.next) enter(r.next);
      else logout();
      location.hash = '#/accueil';
    } catch (e: any) {
      setError(e?.message ?? t('common.error'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title={t('admin.settings.danger')} help={t('admin.settings.dangerHelp')}>
      <p className="small">{t('admin.settings.deleteText')}</p>
      <button type="button" className="btn danger" onClick={() => setOpen(true)}>
        {t('admin.settings.deleteStore')}
      </button>
      {open && (
        <Modal
          title={t('admin.settings.deleteTitle', { name: shop.name })}
          onClose={() => setOpen(false)}
          footer={
            <>
              <button type="button" className="btn" onClick={() => setOpen(false)}>
                {t('admin.cancel')}
              </button>
              <button type="button" className="btn danger" disabled={busy || !password || name.trim().toLowerCase() !== shop.name.trim().toLowerCase()} onClick={go}>
                {busy ? '…' : t('admin.settings.deleteForever')}
              </button>
            </>
          }
        >
          <p className="px-ban px-ban-bad">{t('admin.settings.deleteWarn')}</p>
          <Field label={t('admin.settings.deleteName', { name: shop.name })}>
            <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
          </Field>
          <Field label={t('admin.settings.deletePassword')}>
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
          </Field>
          {error && <p className="form-err">{error}</p>}
        </Modal>
      )}
    </Card>
  );
}

type S = NonNullable<ReturnType<typeof useRpc<'admin.settings.get'>>['data']>;

function ShopCard({ s }: { s: S }) {
  const { t } = useTranslation();
  const companies = useRpc('admin.companies', {});
  const [v, setV] = useState({ name: s.shop.name, from: s.shop.fromWilayaId, company: s.shop.defaultCompanyId });
  const save = useAction('admin.shop.save', { success: t('admin.settings.saved') });
  return (
    <div className="card">
      <h2>{t('admin.settings.shop')}</h2>
      <label className="field">
        <span className="lab">
          {t('admin.settings.shopName')}
          <Help text={t('admin.settings.shopNameHelp')} />
        </span>
        <input value={v.name} maxLength={ADMIN_LIMITS.shopNameMax} onChange={(e) => setV({ ...v, name: e.target.value })} />
      </label>
      <Field label={t('admin.settings.fromWilaya')}>
        <select value={v.from} onChange={(e) => setV({ ...v, from: Number(e.target.value) })}>
          <WilayaOptions />
        </select>
      </Field>
      <label className="field">
        <span className="lab">
          {t('admin.settings.defaultCompany')}
          <Help text={t('admin.settings.defaultCompanyHelp')} />
        </span>
        <select value={v.company ?? ''} onChange={(e) => setV({ ...v, company: e.target.value ? Number(e.target.value) : null })}>
          <option value="">{t('admin.settings.none')}</option>
          {companies.data?.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </label>
      {/* the auto-cancel and the agents' WhatsApp text are Confirmation's own settings now (Confirmation › Réglages) */}
      <p className="muted small">
        {t('admin.settings.movedConf')} <a href="#/confirmation/reglages">{t('admin.settings.movedConfLink')}</a> · {t('admin.settings.movedSav')} <a href="#/sav/reglages">{t('admin.settings.movedSavLink')}</a>
      </p>
      <div className="row end">
        <button
          className="btn primary"
          disabled={save.isPending || !v.name.trim()}
          onClick={() => save.mutate({ name: v.name.trim(), fromWilayaId: v.from, defaultCompanyId: v.company })}
        >
          {t('admin.settings.save')}
        </button>
      </div>
    </div>
  );
}


function DepotsCard() {
  const { t } = useTranslation();
  const q = useRpc('admin.warehouses.list', {});
  const [edit, setEdit] = useState<Wh | 'new' | null>(null);
  return (
    <Card
      title={t('admin.settings.depots')}
      help={t('admin.settings.depotsHelp')}
      actions={
        <button className="btn" onClick={() => setEdit('new')}>
          {t('admin.settings.addDepot')}
        </button>
      }
    >
      {q.isLoading ? (
        <Loading />
      ) : q.error ? (
        <ErrorBox error={q.error} onRetry={() => q.refetch()} />
      ) : (
        <div className="tbl-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>{t('admin.settings.colDepot')}</th>
                <th>{t('admin.settings.colCommune')}</th>
                <th>{t('admin.settings.colState')}</th>
              </tr>
            </thead>
            <tbody>
              {q.data?.map((w) => (
                <tr key={w.id} className="clickable" tabIndex={0} onClick={() => setEdit(w)} onKeyDown={(e) => e.key === 'Enter' && setEdit(w)}>
                  <td data-l={t('admin.settings.colDepot')}>
                    <b>{w.name}</b>
                    {w.isDefault && <span className="chip">{t('admin.settings.isDefault')}</span>}
                  </td>
                  <td data-l={t('admin.settings.colCommune')}>{w.commune || '—'}</td>
                  <td data-l={t('admin.settings.colState')}>
                    <span className={`badge t-${w.active ? 'ok' : 'off'}`}>{w.active ? t('admin.settings.active') : t('admin.settings.inactive')}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {edit && <DepotForm w={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
    </Card>
  );
}

/** « Dépôts »: in Produits & stock › Dépôts, with their stock and the transfers. */
function MovedDepotsCard() {
  const { t } = useTranslation();
  return (
    <Card title={t('admin.settings.depots')} className="set-moved">
      <p className="muted small">
        {t('admin.settings.movedDepots')} <a href="#/produits/depots">{t('admin.settings.movedDepotsLink')}</a>
      </p>
    </Card>
  );
}

/** « Commandes du site web »: moved to Management › Canaux de vente (it is one more sales channel). */
function MovedWebCard() {
  const { t } = useTranslation();
  return (
    <Card title={t('admin.settings.web')} className="set-moved">
      <p className="muted small">
        {t('admin.settings.movedWeb')} <a href="#/management/canaux">{t('admin.settings.movedWebLink')}</a>
      </p>
    </Card>
  );
}

function CronCard({ cronKey, last }: { cronKey: string; last: { at: string; checked: number; changed: number } | null }) {
  const { t } = useTranslation();
  const [key, setKey] = useState(cronKey);
  useEffect(() => setKey(cronKey), [cronKey]);
  const rotate = useAction('admin.cron.rotate', { success: t('admin.settings.rotated'), onDone: (r) => setKey(r.key) });
  const code = `# Pilotix : mise à jour des colis toutes les 30 min de 7 h à 22 h (heure d’Algérie)\nCRON_TZ=Africa/Algiers\n*/30 7-22 * * * curl -fsS -X POST -H "x-webhook-key: ${key || 'CLE'}" "${shopApi(publicBase())}/hooks/cron" >/dev/null`;
  return (
    <Card title={t('admin.settings.cron')} help={t('admin.settings.cronHelp')}>
      {last ? <div className="okbox">{t('admin.settings.lastSync', { when: when(last.at), checked: last.checked, changed: last.changed })}</div> : <p className="muted small">{t('admin.settings.noSync')}</p>}
      <details>
        <summary>{t('admin.settings.cronSetup')}</summary>
        <p className="muted small">{t('admin.settings.cronSetupHelp')}</p>
        <pre className="code ltr">{code}</pre>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <button
            className="btn"
            onClick={async () => {
              await copyText(code);
              toast(t('admin.settings.copied'), 'ok');
            }}
          >
            {t('admin.settings.cronCopy')}
          </button>
          <ConfirmButton className="btn small danger" question={t('admin.settings.rotateConfirm')} onConfirm={() => rotate.mutate({})}>
            {t('admin.settings.rotate')}
          </ConfirmButton>
        </div>
      </details>
    </Card>
  );
}

/**
 * Publicité · Meta: read only. The ad accounts come from the Facebook account linked in Pilot AI › Comptes (the one place
 * where Meta is connected); nothing is pasted here any more. A key pasted here before still works: said, with the way
 * to Comptes (which names it and can remove it).
 */
function MetaCard({ meta }: { meta: { adAccountId: string; connected: boolean; linked?: { adAccountId: string; name: string; account: string; count?: number } | null } }) {
  const { t } = useTranslation();
  const go = (label: string, primary = false) => (
    <a className={`btn small ${primary ? 'primary' : 'ghost'}`} href="#/comptes">
      {label}
    </a>
  );
  return (
    <Card title={t('admin.settings.meta')} help={t('admin.settings.metaHelp')}>
      {meta.linked ? (
        <div className="okbox row" style={{ gap: 10, justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <span>
            <bdi>{(meta.linked.count ?? 1) > 1 ? t('admin.settings.metaLinkedMany', { count: meta.linked.count, account: meta.linked.account }) : t('admin.settings.metaLinked', { name: meta.linked.name, account: meta.linked.account })}</bdi>
          </span>
          {go(t('admin.settings.metaChange'))}
        </div>
      ) : meta.connected ? (
        <div className="warnbox row" style={{ gap: 10, justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <span>
            <bdi>{t('admin.settings.metaOld', { id: meta.adAccountId })}</bdi>
          </span>
          {go(t('admin.settings.metaOpen'), true)}
        </div>
      ) : (
        <div className="warnbox row" style={{ gap: 10, justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <span>{t('admin.settings.metaNot')}</span>
          {go(t('admin.settings.metaOpen'), true)}
        </div>
      )}
    </Card>
  );
}
