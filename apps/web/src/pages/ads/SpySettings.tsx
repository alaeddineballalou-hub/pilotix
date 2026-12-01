// AI Spy › Réglages (#/spy/reglages; it was #/marketing/spy/reglages): where the ads come from (the free Pilotix Chrome
// extension, or the server: on Pilotix's server « Recherche Pilotix », Pilotix's own key set in the control room, with a
// daily number of searches; a single shop on its own server brings its own paid key, ScrapeCreators or SearchAPI.io),
// the daily scan, the shop's own pages, how many ads per keyword, whether Claude reads the ads, and how to install the
// extension. Only admins save.
import type { SpySource } from '@pilotix/core';
import { SPY_MARKETS, type SpyMarket } from '@pilotix/shared';
import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Out } from '../../lib/backend';
import { dateOnly, n } from '../../lib/format';
import { useAction, useRpc } from '../../lib/query';
import { useSession } from '../../lib/session';
import { detectExtension, EXT_VERSION, EXT_ZIP, type ExtStatus } from '../../lib/spyExtension';
import { copyText, ErrorBox, Field, Icon, Loading } from '../../ui/kit';
import { toast } from '../../ui/toast';
import { SaveBar } from '../ai/agent';
import './spy.css';

/** a single shop's own paid key (never on Pilotix's server: there the key is Pilotix's) */
type Paid = 'scrapecreators' | 'searchapi';
const isOwn = (s: SpySource): s is Paid => s === 'scrapecreators' || s === 'searchapi';
/** Pilotix's server (and its preview): the extension or « Recherche Pilotix »; a single shop: the extension or its own key */
const sourcesOf = (platform: boolean): SpySource[] => (platform ? ['extension', 'pilotix'] : ['extension', 'scrapecreators', 'searchapi']);
/** The extension's download from this website (apps/extension, zipped by the website's build: scripts/extension-zips.mjs). */

export function SpySettingsView() {
  const { t } = useTranslation();
  const q = useRpc('spy.settings.get', {}, { refetchOnWindowFocus: false });
  return (
    <div className="spy view">
      <section className="card spy-set-head">
        <a className="btn small" href="#/spy">
          <Icon name="chevl" className="spy-flip" /> {t('spy.set.back')}
        </a>
        <div className="spy-set-title">
          <h2>
            <Icon name="settings" /> {t('spy.set.title')}
          </h2>
          <p className="note">{t('spy.set.help')}</p>
        </div>
      </section>
      {q.isLoading ? <Loading /> : q.error || !q.data ? <ErrorBox error={q.error} onRetry={() => q.refetch()} /> : <Form key={JSON.stringify([q.data.settings, q.data.keys])} data={q.data} />}
      <TagsCard />
      <ExtensionCard />
    </div>
  );
}

/** « Mes tags »: the shop's own tags for the ads, next to Identique, Ressemble and Pas le même (12 at most). */
function TagsCard() {
  const { t } = useTranslation();
  const q = useRpc('spy.tags', {});
  const [list, setList] = useState<{ id?: string; label: string }[] | null>(null);
  const [draft, setDraft] = useState('');
  const save = useAction('spy.tagsSave', { success: t('spy.tag.savedList'), onDone: () => setList(null) });
  const tags = list ?? q.data?.tags ?? [];
  const dirty = list !== null;
  const add = () => {
    const label = draft.trim().slice(0, 30);
    if (!label || tags.some((x) => x.label.toLowerCase() === label.toLowerCase()) || tags.length >= 12) return;
    setList([...tags, { label }]);
    setDraft('');
  };
  return (
    <section className="card spy-tagscard" aria-labelledby="spy-tags-h">
      <div className="card-head">
        <h2 id="spy-tags-h">
          <Icon name="tag" /> {t('spy.tag.mine')}
        </h2>
      </div>
      <p className="note">{t('spy.tag.mineHelp')}</p>
      <div className="spy-tagscard-list">
        {['same', 'like', 'other'].map((k) => (
          <span key={k} className={`spy-tagbtn spy-tagbtn-${k} on`}>
            {t(`spy.tag.${k}`)}
          </span>
        ))}
        {tags.map((x, k) => (
          <span key={x.id ?? `new${k}`} className="spy-tagbtn spy-tagbtn-own on">
            {x.label}
            <button type="button" className="spy-tagx" aria-label={t('spy.tag.remove', { tag: x.label })} onClick={() => setList(tags.filter((_, j) => j !== k))}>
              <Icon name="x" />
            </button>
          </span>
        ))}
      </div>
      <form
        className="spy-tagscard-add"
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <input value={draft} maxLength={30} placeholder={t('spy.tag.newPh')} aria-label={t('spy.tag.new')} onChange={(e) => setDraft(e.target.value)} disabled={tags.length >= 12} />
        <button type="submit" className="btn small" disabled={!draft.trim() || tags.length >= 12}>
          <Icon name="plus" /> {t('spy.tag.add')}
        </button>
      </form>
      {dirty && (
        <div className="row">
          <button type="button" className="btn small primary" disabled={save.isPending} onClick={() => save.mutate({ tags: tags.map((x) => (x.id ? { id: x.id, label: x.label } : { label: x.label })) })}>
            {t('spy.tag.saveList')}
          </button>
          <button type="button" className="btn small ghost" onClick={() => setList(null)}>
            {t('spy.site.cancel')}
          </button>
        </div>
      )}
    </section>
  );
}

type Keys = Record<Paid, string>;
const NO_KEYS: Keys = { scrapecreators: '', searchapi: '' };

function Form({ data }: { data: Out<'spy.settings.get'> }) {
  const { t } = useTranslation();
  const { session } = useSession();
  const admin = !!session?.isAdmin;
  const init = { ...data.settings, maxPerKeyword: String(data.settings.maxPerKeyword) };
  const [f, setF] = useState(init);
  const [keys, setKeys] = useState<Keys>(NO_KEYS);
  const save = useAction('spy.settings.save', { success: t('spy.set.saved'), onDone: () => setKeys(NO_KEYS) });
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  const dirty = JSON.stringify(init) !== JSON.stringify(f) || !!keys.scrapecreators.trim() || !!keys.searchapi.trim();
  const values = () => ({
    source: f.source,
    dailyScan: f.dailyScan,
    scanHour: f.scanHour,
    ownPages: f.ownPages.slice(0, 2000),
    maxPerKeyword: Math.max(5, Math.min(100, Math.round(Number(f.maxPerKeyword) || 30))),
    market: f.market,
  });
  // '' keeps the stored key, null removes it
  const submit = () => save.mutate({ ...values(), keys: { scrapecreators: keys.scrapecreators.trim(), searchapi: keys.searchapi.trim() } });
  const removeKey = (s: Paid) => window.confirm(t('spy.set.removeAsk')) && save.mutate({ ...values(), keys: s === 'scrapecreators' ? { scrapecreators: null } : { searchapi: null } });
  const paid = f.source !== 'extension';
  const missingKey = isOwn(f.source) && !data.keys[f.source] && !keys[f.source].trim();
  // Pilotix's search, not switched on yet in the control room: the extension in the meantime
  const pilotixOff = f.source === 'pilotix' && !data.pilotix?.ready;
  const sources = sourcesOf(data.platform);
  const max = data.pilotix?.max ?? 20;
  const ownId = useId();
  return (
    <form
      className="spy-set"
      onSubmit={(e) => {
        e.preventDefault();
        if (admin && dirty) submit();
      }}
    >
      {!admin && <div className="warnbox">{t('spy.set.adminOnly')}</div>}

      <section className="card" aria-labelledby="spy-src-h">
        <h2 id="spy-src-h">
          <Icon name="search" /> {t('spy.set.source')}
        </h2>
        <p className="note">{t(data.platform ? 'spy.set.sourceHelpPilotix' : 'spy.set.sourceHelp')}</p>
        <div className={`spy-sources ${sources.length === 2 ? 'two' : ''}`} role="radiogroup" aria-labelledby="spy-src-h">
          {sources.map((s) => (
            <div key={s} className={`spy-scard ${f.source === s ? 'on' : ''}`}>
              <label className="spy-scard-h">
                <input type="radio" name="spy-source" value={s} checked={f.source === s} disabled={!admin} onChange={() => set('source', s)} />
                <span>
                  <b>{t(`spy.set.src.${s}.name`)}</b>
                  <span className={`badge ${s === 'extension' || s === 'pilotix' ? 't-ok' : 't-mid'}`}>{t(`spy.set.src.${s}.price`)}</span>
                </span>
              </label>
              <p className="note">{t(`spy.set.src.${s}.desc`, { max })}</p>
              {s === 'pilotix' && <PilotixDay q={data.pilotix} />}
              {isOwn(s) && <KeyField source={s} stored={data.keys[s]} value={keys[s]} admin={admin} onChange={(v) => setKeys((k) => ({ ...k, [s]: v }))} onRemove={() => removeKey(s)} />}
            </div>
          ))}
        </div>
        {missingKey && <div className="warnbox">{t('spy.set.missingKey', { name: t(`spy.set.src.${f.source}.name`) })}</div>}
        {pilotixOff && <div className="warnbox">{t('spy.set.pilotixOff')}</div>}
        <div className="spy-market">
          <Field label={t('spy.set.market')} hint={t('spy.set.marketHint')}>
            <select value={f.market} disabled={!admin} onChange={(e) => set('market', e.target.value as SpyMarket)}>
              {SPY_MARKETS.map((m) => (
                <option key={m} value={m}>
                  {t(`spy.set.markets.${m}`)}
                </option>
              ))}
            </select>
          </Field>
        </div>
      </section>

      <div className="spy-setgrid">
        <section className="card" aria-labelledby="spy-scan-h">
          <h2 id="spy-scan-h">
            <Icon name="clock" /> {t('spy.set.scan')}
          </h2>
          <label className="spy-switch">
            <input type="checkbox" checked={f.dailyScan} disabled={!admin} onChange={(e) => set('dailyScan', e.target.checked)} />
            <span>
              <b>{t('spy.set.daily')}</b>
              <small>{data.platform ? t('spy.set.dailyHelpPilotix', { max }) : t('spy.set.dailyHelp')}</small>
            </span>
          </label>
          <Field label={t('spy.set.hour')} hint={t('spy.set.hourHint')}>
            <select value={f.scanHour} disabled={!admin || !f.dailyScan} onChange={(e) => set('scanHour', Number(e.target.value))}>
              {Array.from({ length: 24 }, (_, h) => (
                <option key={h} value={h}>
                  {t('spy.set.hourOpt', { h: String(h).padStart(2, '0') })}
                </option>
              ))}
            </select>
          </Field>
          {!paid && <p className="note">{t('spy.set.scanExt')}</p>}
          <p className="note">{data.lastScan ? t('spy.set.lastScan', { day: dateOnly(`${data.lastScan}T12:00:00Z`) }) : t('spy.set.noScan')}</p>
        </section>

        <section className="card" aria-labelledby="spy-own-h">
          <h2 id="spy-own-h">
            <Icon name="flag" /> {t('spy.set.own')}
          </h2>
          <div className="field">
            <label className="lab" htmlFor={ownId}>
              {t('spy.set.ownPages')}
            </label>
            <textarea id={ownId} rows={4} dir="auto" maxLength={2000} disabled={!admin} value={f.ownPages} placeholder={t('spy.set.ownPh')} onChange={(e) => set('ownPages', e.target.value)} />
            <span className="hint">{t('spy.set.ownHint')}</span>
          </div>
          <Field label={t('spy.set.max')} hint={t('spy.set.maxHint')}>
            <input type="number" inputMode="numeric" min={5} max={100} step={5} disabled={!admin} value={f.maxPerKeyword} onChange={(e) => set('maxPerKeyword', e.target.value)} />
          </Field>
        </section>
      </div>

      <section className="card" aria-labelledby="spy-ai-h">
        <h2 id="spy-ai-h">
          <Icon name="sparkles" /> {t('spy.set.ai')}
          <span className={`badge ${data.ai ? 't-ok' : 't-off'}`}>{data.ai ? t('spy.set.aiOn') : t('spy.set.aiOff')}</span>
        </h2>
        <p className="note">{t('spy.set.aiHelp')}</p>
        <a className="btn small spy-self" href="#/messages/reglages">
          <Icon name="chat" /> {t('spy.set.aiLink')}
        </a>
      </section>

      {admin && (
        <div className="spy-savebar">
          <SaveBar dirty={dirty} busy={save.isPending} onSave={submit} label={t('common.save')} />
        </div>
      )}
    </form>
  );
}

/** « Recherche Pilotix »: ready or not, and this shop's searches today against its daily number (1 search = 1 keyword). */
function PilotixDay({ q }: { q: Out<'spy.settings.get'>['pilotix'] }) {
  const { t } = useTranslation();
  if (!q) return null;
  if (!q.ready)
    return (
      <p className="spy-pil off" role="status">
        <i aria-hidden="true" /> {t('spy.set.pilotixNotReady')}
      </p>
    );
  const full = q.used >= q.max;
  return (
    <div className={`spy-pil ${full ? 'full' : ''}`} role="status">
      <p>
        <i aria-hidden="true" /> {full ? t('spy.set.pilotixFull', { max: n(q.max) }) : t('spy.set.pilotixReady')}
      </p>
      <div className="spy-pil-bar" aria-hidden="true">
        <span style={{ width: `${Math.min(100, Math.round((q.used / Math.max(1, q.max)) * 100))}%` }} />
      </div>
      <small>{t('spy.set.pilotixToday', { used: n(q.used), max: n(q.max) })}</small>
    </div>
  );
}

function KeyField({ source, stored, value, admin, onChange, onRemove }: { source: Paid; stored: boolean; value: string; admin: boolean; onChange: (v: string) => void; onRemove: () => void }) {
  const { t } = useTranslation();
  const id = useId();
  const test = useAction('spy.settings.test');
  const [res, setRes] = useState<Out<'spy.settings.test'> | null>(null);
  const run = () => test.mutate({ source, key: value.trim() || undefined }, { onSuccess: setRes });
  return (
    <div className="spy-key">
      <div className="field">
        <label className="lab" htmlFor={id}>
          {t('spy.set.key')}
        </label>
        <div className="spy-keyrow">
          <input
            id={id}
            className="ltr"
            type="password"
            autoComplete="off"
            spellCheck={false}
            disabled={!admin}
            value={value}
            placeholder={stored ? '••••••••' : t(`spy.set.src.${source}.ph`)}
            onChange={(e) => onChange(e.target.value)}
          />
          <button type="button" className="btn small" disabled={!admin || test.isPending || (!stored && !value.trim())} onClick={run}>
            {test.isPending ? t('spy.set.testing') : t('spy.set.test')}
          </button>
        </div>
        <span className="hint">{stored ? t('spy.set.keyStored') : t('spy.set.keyNone')}</span>
      </div>
      {stored && admin && (
        <button type="button" className="spy-link danger" onClick={onRemove}>
          {t('spy.set.removeKey')}
        </button>
      )}
      {res && <TestResult r={res} />}
    </div>
  );
}

function TestResult({ r }: { r: Out<'spy.settings.test'> }) {
  const { t } = useTranslation();
  if (r.message)
    return (
      <div className="spy-test" role="status">
        {r.message}
      </div>
    );
  return (
    <div className={`spy-test ${r.ok ? 'ok' : 'bad'}`} role="status">
      <b>{r.ok ? t('spy.set.testOk', { n: n(r.count) }) : t('spy.set.testNone')}</b>
      {r.sample.length > 0 && (
        <ul>
          {r.sample.map((s, i) => (
            <li key={i}>
              <b dir="auto">{s.page}</b> · <span dir="auto">{s.text || '—'}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** « 1.0.0 » older than « 1.1.0 » (numbers compared part by part). */
/** Pilotix's own addresses: the extension knows them already (apps/extension/sites.js BUILT_IN). */
const BUILT_IN = ['https://pilotix.online', 'https://direct.pilotix.online'];
const olderThan = (v: string, than: string) => {
  const a = v.split('.').map((x) => Number(x) || 0);
  const b = than.split('.').map((x) => Number(x) || 0);
  for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) < (b[i] ?? 0);
  return false;
};

/** Is the extension on this page, and how to install it (shown in the settings and when a search needs it). */
export function ExtensionCard({ onClose }: { onClose?: () => void }) {
  const { t } = useTranslation();
  const [st, setSt] = useState<ExtStatus | null>(null);
  const check = () => {
    setSt(null);
    void detectExtension(1200).then(setSt);
  };
  useEffect(check, []);
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  // Pilotix's own addresses are in the extension already; a shop's own server is added in its popup
  const own = !BUILT_IN.includes(origin);
  // an older copy works, without « Lire la page » and the rest: the new folder « pilotix » replaces it
  const old = !!st?.installed && olderThan(st.version ?? '1', EXT_VERSION);
  // « Pilotix Spy » 1.x or « Pilotix WhatsApp » 1.0 still there next to « Pilotix »: they are removed
  const both = !!st?.installed && !old && !!st.older;
  return (
    <section className="card spy-ext" aria-labelledby="spy-ext-h">
      <div className="card-head">
        <h2 id="spy-ext-h">
          <Icon name="puzzle" /> {t('spy.ext.title')}
        </h2>
        <div className="row">
          <span className={`badge ${!st ? 't-off' : st.installed ? (old ? 't-warn' : 't-ok') : 't-bad'}`} role="status">
            {!st ? t('spy.ext.checking') : st.installed ? t(old ? 'spy.ext.old' : 'spy.ext.on', { v: st.version ?? '1' }) : t('spy.ext.off')}
          </span>
          {onClose && (
            <button type="button" className="btn small ghost" onClick={onClose} aria-label={t('spy.close')}>
              <Icon name="x" />
            </button>
          )}
        </div>
      </div>
      <p className="note">{t('spy.ext.help')}</p>
      {old && <p className="note spy-ext-old">{t('spy.ext.update', { v: EXT_VERSION })}</p>}
      {both && <p className="note spy-ext-old">{t('spy.ext.both')}</p>}
      <ol className="spy-steps">
        <li>
          {t('spy.ext.s1')}{' '}
          <a className="btn small primary spy-dl" href={EXT_ZIP} download>
            <Icon name="download" /> {t('spy.ext.s1Btn')}
          </a>
        </li>
        <li>{t('spy.ext.unzip')}</li>
        <li>
          {t('spy.ext.s2a')} <code className="ltr">chrome://extensions</code> {t('spy.ext.s2b')}
        </li>
        {own && (
          <li>
            {t('spy.ext.s3')}{' '}
            <span className="spy-origin">
              <code className="ltr">{origin}</code>
              <button type="button" className="spy-iconbtn" aria-label={t('spy.ext.copyOrigin')} onClick={async () => ((await copyText(origin)) ? toast(t('spy.copied'), 'ok') : toast(t('spy.copyFail'), 'bad'))}>
                <Icon name="copy" />
              </button>
            </span>
          </li>
        )}
      </ol>
      <div className="row">
        <button type="button" className="btn small" onClick={check}>
          <Icon name="refresh" /> {t('spy.ext.recheck')}
        </button>
        {onClose && (
          <a className="btn small ghost" href="#/spy/reglages">
            <Icon name="settings" /> {t('spy.settings')}
          </a>
        )}
      </div>
    </section>
  );
}
