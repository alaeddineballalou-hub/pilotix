// Management › Affectation automatique: who gets a new order (Confirmation) and a new alert (Suivi), without anyone
// choosing — the way (Manuel, Tour de rôle, Moins chargé), the rules, and each agent's own settings (in or out of the
// split, ×2, his hours, his channels and products). « Répartir maintenant » gives what is waiting at once.
import { ADMIN_LIMITS, CONF_STATUSES, CONF_TODO, SALES_CHANNELS } from '@pilotix/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Out } from '../../lib/backend';
import { useAction, useRpc } from '../../lib/query';
import { ErrorBox, Icon, Loading } from '../../ui/kit';
import { Modal } from '../../ui/modal';
import { toast } from '../../ui/toast';
import '../livraison/prefs.css';
import './affectation.css';

type Data = Out<'assign.get'>;
type Cfg = Data['cfg'];
type AreaCfg = Cfg['conf'];
type AgentCfg = Cfg['agents'][string];
type Tab = 'conf' | 'follow' | 'agents';
const MODES: AreaCfg['mode'][] = ['manual', 'turn', 'load'];
const MODE_ICON: Record<string, string> = {
  manual: 'pencil',
  turn: 'refresh',
  load: 'sliders',
  smart: 'sparkles',
};
const AGENT0: AgentCfg = {
  out: false,
  weight: 1,
  channels: [],
  products: [],
  from: null,
  to: null,
  langs: [],
  senior: false,
  shops: [],
  woman: false,
};

/** `agency`: a confirmation agency's own page (Facturation › Affectation): its orders in every store, its agents. */
/**
 * `areas`: the parts shown (Confirmation › Réglages: its own part and the agents; Management: the rest). `embedded`: inside
 * another card (no card of its own, no title).
 */
/** The way an area gives by itself: the chefs' (« D'abord aux chefs d'équipe ») or the agents'. */
export const areaMode = (a: { mode: string; chefs?: boolean; chefsMode?: string }) => (a.chefs ? a.chefsMode ?? 'turn' : a.mode);
/** Its short name (a tab's badge, a folded card's state): « Chefs : Tour de rôle » or « Moins chargé ». */
export const areaLabel = (t: (k: string, o?: Record<string, unknown>) => string, a: { mode: string; chefs?: boolean; chefsMode?: string }) =>
  a.chefs ? t('admin.aa.badgeChefs', { m: t(`admin.aa.mode.${areaMode(a)}`) }) : t(`admin.aa.mode.${a.mode}`);

export function Affectation({ agency = false, areas = ['conf', 'follow'], embedded = false }: { agency?: boolean; areas?: readonly ('conf' | 'follow')[]; embedded?: boolean } = {}) {
  const { t } = useTranslation();
  // the same page and the same answers; the agency's own actions in its space
  const P = (agency ? { get: 'agency.assign.get', set: 'agency.assign.set', run: 'agency.assign.run' } : { get: 'assign.get', set: 'assign.set', run: 'assign.run' }) as { get: 'assign.get'; set: 'assign.set'; run: 'assign.run' };
  const q = useRpc(P.get, {}, { refetchInterval: 30_000 });
  const products = (useRpc('catalog.search', { limit: 100 }, { enabled: !agency }).data ?? []).map((p) => ({ id: p.id, name: p.name }));
  const [tab, setTab] = useState<Tab>(areas[0] ?? 'agents');
  const [draft, setDraft] = useState<Cfg | null>(null);
  const [pick, setPick] = useState<number | null>(null);
  const save = useAction(P.set, {
    success: t('admin.aa.saved'),
    onDone: () => setDraft(null),
  });
  const run = useAction(P.run, {
    success: (r) => {
      const m = (r.conf.moved ?? 0) + (r.follow.moved ?? 0);
      return t(m ? 'admin.aa.ranMoved' : 'admin.aa.ran', { n: r.conf.assigned + r.follow.assigned, b: r.conf.back + r.follow.back, m });
    },
  });
  if (q.isLoading) return <Loading />;
  if (q.error || !q.data) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  const d = q.data;
  const v = draft ?? d.cfg;
  const dirty = !!draft && JSON.stringify(draft) !== JSON.stringify(d.cfg);
  const setArea = (k: 'conf' | 'follow', p: Partial<AreaCfg>) => setDraft({ ...v, [k]: { ...v[k], ...p } });
  const setRot = (k: 'conf' | 'follow', p: Partial<AreaCfg['rotation']>) => setArea(k, { rotation: { ...v[k].rotation, ...p } });
  const agentOf = (id: number): AgentCfg => ({
    ...AGENT0,
    ...(v.agents[String(id)] ?? {}),
  });
  const setAgent = (id: number, p: Partial<AgentCfg>) =>
    setDraft({
      ...v,
      agents: { ...v.agents, [String(id)]: { ...agentOf(id), ...p } },
    });
  // the line of the turns: the manager's order, then the others
  const people = [...new Map([...d.conf, ...d.follow].map((x) => [x.id, x])).values()];
  const ordered = [...people].sort((a, b) => {
    const ia = v.order.indexOf(a.id);
    const ib = v.order.indexOf(b.id);
    return (ia < 0 ? 1e6 + a.id : ia) - (ib < 0 ? 1e6 + b.id : ib);
  });
  const move = (id: number, dir: -1 | 1) => {
    const ids = ordered.map((x) => x.id);
    const i = ids.indexOf(id);
    const j = i + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    setDraft({ ...v, order: ids });
  };

  const area = (k: 'conf' | 'follow') => {
    const a = v[k];
    const r = a.rotation;
    const list = k === 'conf' ? d.conf : d.follow;
    const on = list.filter((x) => x.online && !agentOf(x.id).out);
    return (
      <>
        {/* chefs first (the owner, 9 Dec 2026, choice 1): new orders go to a chef d'équipe in turn, then his own split —
            Suivi's alerts too (the owner's « 4 », 9 Dec 2026) */}
        {(
          <section className="pf-group">
            <label className="pf-row">
              <span className="pf-text">
                <b>{t('admin.aa.chefs')}</b>
                <small>{t(k === 'conf' ? 'admin.aa.chefsHint' : 'admin.aa.chefsHintFollow')}</small>
              </span>
              <input type="checkbox" role="switch" className="pf-sw" checked={!!a.chefs} onChange={(e) => setArea(k, { chefs: e.target.checked })} />
            </label>
            {/* admin → chefs, its own choice (the owner, 10 Dec 2026: « three types of affectation … each one has his
                own affectation auto »): the same three as each chef's « Affectation de mon équipe » */}
            {a.chefs && (
              <div className="pf-row pf-col">
                <span className="pf-text">
                  <b>{t('admin.aa.chefsHow')}</b>
                </span>
                <div className="aa-modes" role="radiogroup" aria-label={t('admin.aa.chefsHow')}>
                  {MODES.map((m) => (
                    <label key={m} className={`aa-mode ${(a.chefsMode ?? 'turn') === m ? 'on' : ''}`}>
                      <input type="radio" name={`aa-chefs-${k}`} checked={(a.chefsMode ?? 'turn') === m} onChange={() => setArea(k, { chefsMode: m as 'manual' | 'turn' | 'load' })} />
                      <Icon name={MODE_ICON[m]} />
                      <b>{t(`admin.aa.mode.${m}`)}</b>
                      <small>{t(`admin.aa.chefsModeHint.${m}`)}</small>
                    </label>
                  ))}
                </div>
              </div>
            )}
          </section>
        )}
        <section className="pf-group">
          <h3>{t(a.chefs ? 'admin.aa.howNoChef' : 'admin.aa.how')}</h3>
          <div className="aa-modes" role="radiogroup" aria-label={t('admin.aa.how')}>
            {MODES.map((m) => (
              <label key={m} className={`aa-mode ${a.mode === m ? 'on' : ''}`}>
                <input type="radio" name={`aa-${k}`} checked={a.mode === m} onChange={() => setArea(k, { mode: m })} />
                <Icon name={MODE_ICON[m]} />
                <b>{t(`admin.aa.mode.${m}`)}</b>
                <small>{t(`admin.aa.modeHint.${m}`)}</small>
              </label>
            ))}
          </div>
          {a.mode === 'turn' && (
            <div className="pf-row pf-col">
              <span className="pf-text">
                <b>{t('admin.aa.by')}</b>
                <small>{t('admin.aa.byHint')}</small>
              </span>
              <div className="pf-chips">
                {(['all', 'channel', 'product'] as const).map((b) => (
                  <label key={b} className={`pf-chip ${a.by === b ? 'on' : ''}`}>
                    <input type="radio" name={`aa-by-${k}`} checked={a.by === b} onChange={() => setArea(k, { by: b })} />
                    <Icon name="checkcircle" />
                    {t(`admin.aa.byOpt.${b}`)}
                  </label>
                ))}
              </div>
            </div>
          )}
        </section>

        {a.mode !== 'manual' && k === 'follow' && (
          <section className="pf-group">
            <h3>{t('admin.aa.when')}</h3>
            <div className="aa-modes aa-modes-2" role="radiogroup" aria-label={t('admin.aa.when')}>
              {(['alert', 'shipped'] as const).map((w) => (
                <label key={w} className={`aa-mode ${a.when === w ? 'on' : ''}`}>
                  <input type="radio" name="aa-when" checked={a.when === w} onChange={() => setArea(k, { when: w })} />
                  <Icon name={w === 'alert' ? 'alert' : 'truck'} />
                  <b>{t(`admin.aa.whenOpt.${w}`)}</b>
                  <small>{t(`admin.aa.whenHint.${w}`)}</small>
                </label>
              ))}
            </div>
            <label className="pf-row">
              <span className="pf-text">
                <b>{t('admin.aa.toConfirmer')}</b>
                <small>{t('admin.aa.toConfirmerHint')}</small>
              </span>
              <input type="checkbox" role="switch" className="pf-sw" checked={a.toConfirmer} onChange={(e) => setArea(k, { toConfirmer: e.target.checked })} />
            </label>
          </section>
        )}

        {a.mode !== 'manual' && (
          <section className="pf-group">
            <h3>{t('admin.aa.rules')}</h3>
            {(['sameClient', 'respectAccess', 'speedFirst', 'womenToWomen', 'hideHistory'] as const).map((r) => (
              <label key={r} className="pf-row">
                <span className="pf-text">
                  <b>{t(`admin.aa.rule.${r}`)}</b>
                  <small>{t(`admin.aa.ruleHint.${r}`)}</small>
                </span>
                <input type="checkbox" role="switch" className="pf-sw" checked={a[r]} onChange={(e) => setArea(k, { [r]: e.target.checked })} />
              </label>
            ))}
            {a.womenToWomen && products.length > 0 && (
              <div className="pf-row pf-col aa-women">
                <span className="pf-text">
                  <b>{t('admin.aa.womenProducts')}</b>
                  <small>{t('admin.aa.womenProductsHint', { n: people.filter((x) => agentOf(x.id).woman).length })}</small>
                </span>
                <div className="pf-chips pf-chips-s aa-prods">
                  {products.map((p) => (
                    <label key={p.id} className={`pf-chip ${v.womenProducts.includes(p.id) ? 'on' : ''}`}>
                      <input type="checkbox" checked={v.womenProducts.includes(p.id)} onChange={() => setDraft({ ...v, womenProducts: v.womenProducts.includes(p.id) ? v.womenProducts.filter((y) => y !== p.id) : [...v.womenProducts, p.id] })} />
                      <Icon name="checkcircle" />
                      {p.name}
                    </label>
                  ))}
                </div>
              </div>
            )}
          </section>
        )}

        {a.mode !== 'manual' && (
          <section className="pf-group">
            <h3>{t('admin.aa.limits')}</h3>
            <div className="pf-row">
              <span className="pf-text">
                <b>{t('admin.aa.max')}</b>
                <small>{t('admin.aa.maxHint')}</small>
              </span>
              <label className="pf-num">
                <input
                  type="number"
                  min={0}
                  max={ADMIN_LIMITS.assign.maxPerAgent}
                  inputMode="numeric"
                  aria-label={t('admin.aa.max')}
                  value={a.max}
                  onChange={(e) =>
                    setArea(k, {
                      max: Math.max(0, Math.min(ADMIN_LIMITS.assign.maxPerAgent, Math.round(Number(e.target.value) || 0))),
                    })
                  }
                />
              </label>
            </div>
            {k === 'conf' && (
              <div className="pf-row pf-col">
                <span className="pf-text">
                  <b>{t('admin.aa.excluded')}</b>
                  <small>{t('admin.aa.excludedHint')}</small>
                </span>
                <div className="pf-chips pf-chips-s">
                  {CONF_STATUSES.map((s) => (
                    <label key={s} className={`pf-chip ${a.excluded.includes(s) ? 'on' : ''}`}>
                      <input
                        type="checkbox"
                        checked={a.excluded.includes(s)}
                        onChange={() =>
                          setArea(k, {
                            excluded: a.excluded.includes(s) ? a.excluded.filter((x) => x !== s) : [...a.excluded, s],
                          })
                        }
                      />
                      <Icon name="checkcircle" />
                      {t(`status.conf.${s}`)}
                    </label>
                  ))}
                </div>
              </div>
            )}
            <div className="pf-row">
              <span className="pf-text">
                <b>{t('admin.aa.offline')}</b>
                <small>{t('admin.aa.offlineHint')}</small>
              </span>
              <label className="pf-num">
                <input
                  type="number"
                  min={ADMIN_LIMITS.assign.offlineMin}
                  max={ADMIN_LIMITS.assign.offlineMax}
                  inputMode="numeric"
                  aria-label={t('admin.aa.offline')}
                  value={a.offlineMin}
                  onChange={(e) =>
                    setArea(k, {
                      offlineMin: Math.max(ADMIN_LIMITS.assign.offlineMin, Math.min(ADMIN_LIMITS.assign.offlineMax, Math.round(Number(e.target.value) || 15))),
                    })
                  }
                />
                <span>{t('admin.aa.min')}</span>
              </label>
            </div>
          </section>
        )}
        {a.mode !== 'manual' && (
          <section className="pf-group aa-rot">
            <h3>{t('admin.aa.rot.title')}</h3>
            <label className="pf-row">
              <span className="pf-text">
                <b>{t('admin.aa.rot.on')}</b>
                <small>{t(k === 'conf' ? 'admin.aa.rot.onHint' : 'admin.aa.rot.onHintFollow')}</small>
              </span>
              <input type="checkbox" role="switch" className="pf-sw" checked={r.on} onChange={(e) => setRot(k, { on: e.target.checked })} />
            </label>
            {r.on && (
              <>
                <div className="pf-row">
                  <span className="pf-text">
                    <b>{t('admin.aa.rot.minutes')}</b>
                    <small>{t(k === 'conf' ? 'admin.aa.rot.minutesHint' : 'admin.aa.rot.minutesHintFollow')}</small>
                  </span>
                  <label className="pf-num">
                    <input
                      type="number"
                      min={ADMIN_LIMITS.assign.rotationMinutesMin}
                      max={ADMIN_LIMITS.assign.rotationMinutesMax}
                      inputMode="numeric"
                      aria-label={t('admin.aa.rot.minutes')}
                      value={r.minutes}
                      onChange={(e) => setRot(k, { minutes: Math.max(ADMIN_LIMITS.assign.rotationMinutesMin, Math.min(ADMIN_LIMITS.assign.rotationMinutesMax, Math.round(Number(e.target.value) || 30))) })}
                    />
                    <span>{t('admin.aa.min')}</span>
                  </label>
                </div>
                {k === 'conf' && (
                  <div className="pf-row pf-col">
                    <span className="pf-text">
                      <b>{t('admin.aa.rot.statuses')}</b>
                      <small>{t('admin.aa.rot.statusesHint')}</small>
                    </span>
                    <div className="pf-chips pf-chips-s">
                      {CONF_TODO.map((s) => (
                        <label key={s} className={`pf-chip ${r.statuses.includes(s) ? 'on' : ''}`}>
                          <input type="checkbox" checked={r.statuses.includes(s)} onChange={() => setRot(k, { statuses: r.statuses.includes(s) ? r.statuses.filter((x) => x !== s) : [...r.statuses, s] })} />
                          <Icon name="checkcircle" />
                          {t(`status.conf.${s}`)}
                        </label>
                      ))}
                    </div>
                  </div>
                )}
                <label className="pf-row">
                  <span className="pf-text">
                    <b>{t('admin.aa.rot.noCall')}</b>
                    <small>{t('admin.aa.rot.noCallHint')}</small>
                  </span>
                  <input type="checkbox" role="switch" className="pf-sw" checked={r.noCall} onChange={(e) => setRot(k, { noCall: e.target.checked })} />
                </label>
                <div className="pf-row pf-col">
                  <span className="pf-text">
                    <b>{t('admin.aa.rot.to')}</b>
                    <small>{t('admin.aa.rot.toHint')}</small>
                  </span>
                  <div className="pf-chips aa-rot-to">
                    <label className={`pf-chip ${r.target === null ? 'on' : ''}`}>
                      <input type="radio" name={`aa-rt-${k}`} checked={r.target === null} onChange={() => setRot(k, { target: null })} />
                      <Icon name="checkcircle" />
                      {t('admin.aa.rot.toMode', { m: t(`admin.aa.mode.${a.mode}`) })}
                    </label>
                    <label className={`pf-chip ${r.target !== null ? 'on' : ''}`}>
                      <input type="radio" name={`aa-rt-${k}`} checked={r.target !== null} disabled={!list.length} onChange={() => setRot(k, { target: list[0]?.id ?? null })} />
                      <Icon name="checkcircle" />
                      {t('admin.aa.rot.toAgent')}
                    </label>
                    {r.target !== null && (
                      <select aria-label={t('admin.aa.rot.toAgent')} value={r.target} onChange={(e) => setRot(k, { target: Number(e.target.value) })}>
                        {!list.some((x) => x.id === r.target) && <option value={r.target}>—</option>}
                        {list.map((x) => (
                          <option key={x.id} value={x.id}>
                            {x.name}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                </div>
                <div className="pf-row">
                  <span className="pf-text">
                    <b>{t('admin.aa.rot.lead')}</b>
                    <small>{t('admin.aa.rot.leadHint')}</small>
                  </span>
                  <label className="pf-num">
                    <input
                      type="number"
                      min={0}
                      max={ADMIN_LIMITS.assign.toLeadAfterMax}
                      inputMode="numeric"
                      aria-label={t('admin.aa.rot.lead')}
                      value={r.toLeadAfter}
                      onChange={(e) => setRot(k, { toLeadAfter: Math.max(0, Math.min(ADMIN_LIMITS.assign.toLeadAfterMax, Math.round(Number(e.target.value) || 0))) })}
                    />
                    <span>{t('admin.aa.rot.moves')}</span>
                  </label>
                </div>
                {k === 'conf' && (
                  <div className="pf-row">
                    <span className="pf-text">
                      <b>{t('admin.aa.rot.setStatus')}</b>
                      <small>{t('admin.aa.rot.setStatusHint')}</small>
                    </span>
                    <select className="aa-rot-sel" aria-label={t('admin.aa.rot.setStatus')} value={r.setStatus} onChange={(e) => setRot(k, { setStatus: e.target.value as AreaCfg['rotation']['setStatus'] })}>
                      <option value="">{t('admin.aa.rot.same')}</option>
                      {CONF_TODO.map((s) => (
                        <option key={s} value={s}>
                          {t(`status.conf.${s}`)}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                <p className="aa-rot-note">
                  <Icon name="refresh" />
                  <span>{t('admin.aa.rot.note')}</span>
                </p>
              </>
            )}
          </section>
        )}

        <section className="pf-group aa-live">
          <h3>{t('admin.aa.now')}</h3>
          <div className="aa-now">
            <span>
              <b className="ltr">{d.waiting[k]}</b> {t(k === 'conf' ? 'admin.aa.waitingConf' : 'admin.aa.waitingFollow')}
            </span>
            <span>
              <b className="ltr">{on.length}</b> {t('admin.aa.onlineN', { count: on.length })}
            </span>
            <button
              type="button"
              className="btn primary small"
              disabled={run.isPending || a.mode === 'manual' || dirty}
              onClick={() => run.mutate({})}
              title={dirty ? t('admin.aa.saveFirst') : undefined}
            >
              <Icon name="refresh" /> {t('admin.aa.runNow')}
            </button>
          </div>
          <ul className="aa-people">
            {list.map((x) => (
              <li key={x.id} className={!x.online || agentOf(x.id).out ? 'off' : ''}>
                <span className={`aa-dot ${x.online ? (x.free ? 'ok' : 'call') : 'off'}`} title={t(x.online ? (x.free ? 'admin.aa.st.free' : 'admin.aa.st.call') : 'admin.aa.st.off')} />
                <b>{x.name}</b>
                <small>{agentOf(x.id).out ? t('admin.aa.st.out') : !x.inHours ? t('admin.aa.st.hours') : t(x.online ? (x.free ? 'admin.aa.st.free' : 'admin.aa.st.call') : 'admin.aa.st.off')}</small>
                <span className="aa-load ltr" title={x.elsewhere ? t('admin.aa.elsewhere', { n: x.elsewhere }) : t('admin.aa.loadTip')}>
                  {x.load}
                  {a.max > 0 ? ` / ${a.max}` : ''}
                </span>
              </li>
            ))}
          </ul>
        </section>
      </>
    );
  };

  return (
    <div className={embedded ? 'pf aa aa-in' : 'card pf aa'}>
      {!embedded && (
        <div className="pf-head">
          <div className="pf-title">
            <h2>{t('admin.aa.title')}</h2>
            <p className="muted">{t(agency ? 'admin.aa.helpAgency' : 'admin.aa.help')}</p>
          </div>
        </div>
      )}
      <div className="aa-tabs" role="tablist">
        {([...areas, 'agents'] as const).map((k) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>
            <span className="aa-full">{t(`admin.aa.tab.${k}`)}</span>
            <span className="aa-short">{t(`admin.aa.role.${k === 'follow' ? 'follow' : k === 'conf' ? 'conf' : 'agents'}`)}</span>
            {k !== 'agents' && <span className={`aa-badge ${areaMode(v[k]) === 'manual' ? '' : 'on'}`}>{areaLabel(t, v[k])}</span>}
          </button>
        ))}
      </div>

      {/* called, not mounted: a component made at each render would be re-created at each key typed (focus lost) */}
      {tab === 'conf' && area('conf')}
      {tab === 'follow' && area('follow')}
      {tab === 'agents' && (
        <section className="pf-group">
          <h3>{t('admin.aa.agentsT')}</h3>
          <p className="pf-lead">{t('admin.aa.agentsHint')}</p>
          <div className="tbl-wrap">
            <table className="tbl aa-tbl">
              <thead>
                <tr>
                  <th>{t('admin.aa.col.order')}</th>
                  <th>{t('admin.aa.col.agent')}</th>
                  <th>{t('admin.aa.col.in')}</th>
                  <th>{t('admin.aa.col.woman')}</th>
                  <th>{t('admin.aa.col.weight')}</th>
                  <th>{t('admin.aa.col.hours')}</th>
                  <th>{t('admin.aa.col.access')}</th>
                </tr>
              </thead>
              <tbody>
                {ordered.map((x, i) => {
                  const c = agentOf(x.id);
                  const roles = [d.conf.some((y) => y.id === x.id) ? t('admin.aa.role.conf') : '', d.follow.some((y) => y.id === x.id) ? t('admin.aa.role.follow') : ''].filter(Boolean).join(' · ');
                  return (
                    <tr key={x.id} className={c.out ? 'dim' : ''}>
                      <td data-l={t('admin.aa.col.order')} className="aa-ord">
                        <span className="ltr">{i + 1}</span>
                        <button type="button" className="bjp-ib" aria-label={t('admin.aa.up')} disabled={i === 0} onClick={() => move(x.id, -1)}>
                          <span aria-hidden="true">▲</span>
                        </button>
                        <button type="button" className="bjp-ib" aria-label={t('admin.aa.down')} disabled={i === ordered.length - 1} onClick={() => move(x.id, 1)}>
                          <span aria-hidden="true">▼</span>
                        </button>
                      </td>
                      <td data-l={t('admin.aa.col.agent')} className="aa-name">
                        <span className={`aa-dot ${x.online ? (x.free ? 'ok' : 'call') : 'off'}`} /> <b>{x.name}</b>
                        <small className="muted"> {roles}</small>
                      </td>
                      <td data-l={t('admin.aa.col.in')} className="aa-in">
                        <input type="checkbox" role="switch" className="pf-sw" aria-label={t('admin.aa.col.in')} checked={!c.out} onChange={(e) => setAgent(x.id, { out: !e.target.checked })} />
                      </td>
                      <td data-l={t('admin.aa.col.woman')} className="aa-w">
                        <label className="aa-fem">
                          <input type="checkbox" checked={c.woman} onChange={(e) => setAgent(x.id, { woman: e.target.checked })} />
                          {t('admin.aa.isWoman')}
                        </label>
                      </td>
                      <td data-l={t('admin.aa.col.weight')} className="aa-w">
                        <select value={c.weight} aria-label={t('admin.aa.col.weight')} onChange={(e) => setAgent(x.id, { weight: Number(e.target.value) })}>
                          {[1, 2, 3].map((w) => (
                            <option key={w} value={w}>
                              ×{w}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td data-l={t('admin.aa.col.hours')} className="aa-hours">
                        <select
                          value={c.from ?? ''}
                          aria-label={t('admin.aa.from')}
                          onChange={(e) =>
                            setAgent(x.id, {
                              from: e.target.value === '' ? null : Number(e.target.value),
                              to: e.target.value === '' ? null : (c.to ?? 17),
                            })
                          }
                        >
                          <option value="">{t('admin.aa.anyTime')}</option>
                          {Array.from({ length: 24 }, (_, h) => (
                            <option key={h} value={h}>
                              {String(h).padStart(2, '0')}:00
                            </option>
                          ))}
                        </select>
                        {c.from !== null && (
                          <>
                            <span>→</span>
                            <select value={c.to ?? ''} aria-label={t('admin.aa.to')} onChange={(e) => setAgent(x.id, { to: Number(e.target.value) })}>
                              {Array.from({ length: 24 }, (_, h) => (
                                <option key={h} value={h}>
                                  {String(h).padStart(2, '0')}:00
                                </option>
                              ))}
                            </select>
                          </>
                        )}
                      </td>
                      <td data-l={t('admin.aa.col.access')} className="aa-acc">
                        <button type="button" className="aa-accb" onClick={() => setPick(x.id)}>
                          <Icon name="pencil" />
                          {c.channels.length || c.products.length
                            ? t('admin.aa.limited', {
                                c: c.channels.length,
                                p: c.products.length,
                              })
                            : t('admin.aa.all')}
                          {x.shops.length > 1 && <span className="aa-shopn">{t('admin.aa.shopsN', { n: c.shops.length ? c.shops.filter((id) => x.shops.includes(id)).length : x.shops.length })}</span>}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {pick !== null && (
        <AccessModal
          name={people.find((x) => x.id === pick)?.name ?? ''}
          value={agentOf(pick)}
          products={products}
          shops={d.shops.filter((b) => people.find((x) => x.id === pick)?.shops.includes(b.id))}
          onClose={() => setPick(null)}
          onSave={(p) => {
            setAgent(pick, p);
            setPick(null);
          }}
        />
      )}

      {dirty && (
        <div className="pf-foot" role="region" aria-label={t('livraison.prefs.unsaved')}>
          <span className="pf-state">{t('livraison.prefs.unsaved')}</span>
          <button type="button" className="btn" onClick={() => setDraft(null)}>
            {t('common.cancel')}
          </button>
          <button type="button" className="btn primary" disabled={save.isPending} onClick={() => save.mutate(v)}>
            {save.isPending ? '…' : t('common.save')}
          </button>
        </div>
      )}
    </div>
  );
}

/** What an agent may get: some sales channels and products (none ticked: everything). */
function AccessModal({
  name,
  value,
  products,
  shops,
  onClose,
  onSave,
}: {
  name: string;
  value: AgentCfg;
  products: { id: number; name: string }[];
  shops: { id: number; name: string; current: boolean }[];
  onClose: () => void;
  onSave: (p: Partial<AgentCfg>) => void;
}) {
  const { t } = useTranslation();
  const [ch, setCh] = useState<string[]>(value.channels);
  const [pr, setPr] = useState<number[]>(value.products);
  const [sh, setSh] = useState<number[]>(value.shops);
  const flip = <T,>(l: T[], x: T) => (l.includes(x) ? l.filter((y) => y !== x) : [...l, x]);
  return (
    <Modal
      sheet
      title={t('admin.aa.accessT', { name })}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn ghost" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button type="button" className="btn primary" onClick={() => onSave({ channels: ch, products: pr, shops: sh })}>
            {t('admin.aa.done')}
          </button>
        </>
      }
    >
      <p className="muted small">{t('admin.aa.accessHint')}</p>
      {shops.length > 1 && (
        <>
          <h4 className="aa-h4">{t(shops.some((b) => b.current) ? 'admin.aa.shops' : 'admin.aa.sellers')}</h4>
          <p className="muted small">{t(shops.some((b) => b.current) ? 'admin.aa.shopsHint' : 'admin.aa.sellersHint')}</p>
          <div className="pf-chips pf-chips-s">
            {shops.map((b) => (
              <label key={b.id} className={`pf-chip ${sh.includes(b.id) ? 'on' : ''}`}>
                <input type="checkbox" checked={sh.includes(b.id)} onChange={() => setSh(flip(sh, b.id))} />
                <Icon name="checkcircle" />
                {b.name}
                {b.current && <small className="muted"> · {t('admin.aa.thisShop')}</small>}
              </label>
            ))}
          </div>
        </>
      )}
      <h4 className="aa-h4">{t('admin.aa.channels')}</h4>
      <div className="pf-chips pf-chips-s">
        {SALES_CHANNELS.map((c) => (
          <label key={c} className={`pf-chip ${ch.includes(c) ? 'on' : ''}`}>
            <input type="checkbox" checked={ch.includes(c)} onChange={() => setCh(flip(ch, c))} />
            <Icon name="checkcircle" />
            {t(`status.channel.${c}`)}
          </label>
        ))}
      </div>
      {products.length > 0 && (
        <>
          <h4 className="aa-h4">{t('admin.aa.products')}</h4>
          <div className="pf-chips pf-chips-s aa-prods">
            {products.map((p) => (
              <label key={p.id} className={`pf-chip ${pr.includes(p.id) ? 'on' : ''}`}>
                <input type="checkbox" checked={pr.includes(p.id)} onChange={() => setPr(flip(pr, p.id))} />
                <Icon name="checkcircle" />
                {p.name}
              </label>
            ))}
          </div>
        </>
      )}
    </Modal>
  );
}

/** A confirmation agency's « Affectation » (its menu, under Facturation): its orders in every store, to its own agents. */
export function AgencyAffectation() {
  return <Affectation agency />;
}

/**
 * A chef d'équipe's own split (Confirmation › Réglages; the owner, 9 Dec 2026): how the orders he gets go to his team
 * — Manuel (he gives them by hand), Tour de rôle, Moins chargé — and, for each person right under him (the owner, 10 Dec
 * 2026: « hours work for each of his team … affect the plan of confirmation », his design 2 « Cartes »): in or out of the
 * split, hours, part (×1 ×2 ×3) and pay plan; and his own maximum per agent. Hours and part are the same ones as the
 * admin's Affectation › Agents (one place). The pay plan only with the admin's pay access (Paie et tarifs › Accès): it is
 * read and changed with the pay's own actions (pay.board / pay.assign), which check that access again.
 */
type Hrs = { from: number | null; to: number | null; weight: number };
type Chef = Out<'assign.chef.get'>;
type ChefPerson = Chef['people'][number];
type PayBoard = Out<'pay.board'>;
const HOURS = Array.from({ length: 24 }, (_, h) => h);
const hh = (h: number) => `${String(h).padStart(2, '0')}:00`;

export function ChefAffectation() {
  const { t } = useTranslation();
  const q = useRpc('assign.chef.get', {}, { refetchInterval: 30_000 });
  // the pay plans: only with the admin's pay access
  const board = useRpc('pay.board', {}, { enabled: !!q.data?.canPay, staleTime: 30_000 });
  const [mode, setMode] = useState<'manual' | 'turn' | 'load' | null>(null);
  const [out, setOut] = useState<number[] | null>(null);
  const [max, setMax] = useState<number | null>(null);
  const [hrs, setHrs] = useState<Record<string, Hrs>>({});
  // `${person}:${task}` → the plan picked
  const [plans, setPlans] = useState<Record<string, number | null>>({});
  const [busy, setBusy] = useState(false);
  const save = useAction('assign.chef.set', { silent: true });
  const assign = useAction('pay.assign', { silent: true });
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorBox error={q.error} />;
  const d = q.data!;
  const b: PayBoard | undefined = d.canPay ? board.data : undefined;
  const m = mode ?? d.mode;
  const o = out ?? d.people.filter((x) => x.out).map((x) => x.id);
  const mx = max ?? d.max;
  const hoursOf = (p: ChefPerson): Hrs => hrs[String(p.id)] ?? { from: p.from, to: p.to, weight: p.weight };
  const setHours = (p: ChefPerson, h: Partial<Hrs>) => setHrs((x) => ({ ...x, [String(p.id)]: { ...hoursOf(p), ...h } }));
  const payOf = (id: number) => b?.people.find((x) => x.id === id);
  const planNow = (id: number, task: string) => payOf(id)?.plans.find((x) => x.task === task)?.planId ?? null;
  const planPicked = (id: number, task: string) => (`${id}:${task}` in plans ? plans[`${id}:${task}`] : planNow(id, task));
  const planChanges = Object.entries(plans).filter(([k, v]) => {
    const [id, task] = k.split(':');
    return v !== planNow(Number(id), task);
  });
  const hoursChanged = d.people.filter((p) => {
    const h = hrs[String(p.id)];
    return !!h && (h.from !== p.from || h.to !== p.to || h.weight !== p.weight);
  });
  const dirty = mode !== null || out !== null || (max !== null && max !== d.max) || hoursChanged.length > 0 || planChanges.length > 0;
  const team = d.people.filter((p) => !p.chef);

  const doSave = async () => {
    const bad = hoursChanged.find((p) => {
      const h = hoursOf(p);
      return h.from !== null && h.from === h.to;
    });
    if (bad) return toast(t('admin.aa.chefHoursBad', { name: bad.name }), 'bad');
    setBusy(true);
    try {
      await save.mutateAsync({
        mode: m,
        out: o,
        ...(max !== null ? { max } : {}),
        ...(hoursChanged.length ? { people: Object.fromEntries(hoursChanged.map((p) => [String(p.id), hoursOf(p)])) } : {}),
      });
      // each plan changed, one by one (the pay's own action: a new plan counts from now)
      for (const [k, planId] of planChanges) {
        const [id, task] = k.split(':');
        await assign.mutateAsync({ personId: Number(id), task: task as never, planId });
      }
      toast(t('admin.aa.saved'), 'ok');
      setMode(null);
      setOut(null);
      setMax(null);
      setHrs({});
      setPlans({});
    } catch (e: any) {
      toast(e?.message ?? t('common.error'), 'bad');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="aa-chef">
      {!d.on && <p className="aa-note">{t('admin.aa.chefOff')}</p>}
      {!d.top && <p className="aa-note">{t('admin.aa.chefNotTop')}</p>}
      <section className="pf-group">
        <h3>{t('admin.aa.chefHow')}</h3>
        <div className="aa-modes" role="radiogroup" aria-label={t('admin.aa.chefHow')}>
          {(['manual', 'turn', 'load'] as const).map((x) => (
            <label key={x} className={`aa-mode ${m === x ? 'on' : ''}`}>
              <input type="radio" name="aa-chef" checked={m === x} onChange={() => setMode(x)} />
              <Icon name={MODE_ICON[x]} />
              <b>{t(`admin.aa.mode.${x}`)}</b>
              <small>{t(`admin.aa.chefModeHint.${x}`)}</small>
            </label>
          ))}
        </div>
      </section>
      <section className="pf-group aa-max">
        <div className="pf-row">
          <span className="pf-text">
            <b>{t('admin.aa.chefMax')}</b>
            <small>{t('admin.aa.chefMaxHint', { n: d.areaMax })}</small>
          </span>
          <span className="pf-num">
            <input
              type="number"
              min={0}
              max={ADMIN_LIMITS.assign.maxPerAgent}
              value={mx}
              aria-label={t('admin.aa.chefMax')}
              onChange={(e) => setMax(Math.max(0, Math.min(ADMIN_LIMITS.assign.maxPerAgent, Math.floor(Number(e.target.value) || 0))))}
            />
            <span>{t('admin.aa.chefMaxUnit')}</span>
          </span>
        </div>
      </section>
      <section className="pf-group">
        <h3>{t('admin.aa.chefTeam', { n: d.people.length })}</h3>
        {d.people.length === 0 && <p className="muted small">{t('admin.aa.chefNobody')}</p>}
        <div className="aa-cards">
          {d.people.map((p) => {
            if (p.chef)
              return (
                <div key={p.id} className="aa-card">
                  <div className="aa-card-h">
                    <span className={`aa-dot ${p.online ? 'ok' : ''}`} aria-hidden />
                    <b>{p.name}</b>
                    <small>{t('admin.aa.chefPersonChef')}</small>
                  </div>
                </div>
              );
            const h = hoursOf(p);
            const isOut = o.includes(p.id);
            const job = [p.conf ? t('admin.aa.role.conf') : '', p.follow ? t('admin.aa.role.follow') : ''].filter(Boolean).join(' · ');
            const state = isOut ? t('admin.aa.st.out') : !p.inHours ? t('admin.aa.st.hours') : t(p.online ? 'admin.aa.st.free' : 'admin.aa.st.off');
            const pay = payOf(p.id);
            return (
              <div key={p.id} className={`aa-card ${isOut ? 'out' : ''}`}>
                <div className="aa-card-h">
                  <span className={`aa-dot ${p.online && !isOut ? 'ok' : ''}`} aria-hidden />
                  <b>{p.name}</b>
                  <small>
                    {[job, state, t('admin.aa.chefLoad', { n: p.load })].filter(Boolean).join(' · ')}
                  </small>
                  <input type="checkbox" role="switch" className="pf-sw" checked={!isOut} aria-label={t('admin.aa.chefIn', { name: p.name })} onChange={(e) => setOut(e.target.checked ? o.filter((x) => x !== p.id) : [...o, p.id])} />
                </div>
                <div className="aa-line">
                  {t('admin.aa.col.hours')}
                  <span className="aa-hours">
                    <select value={h.from ?? ''} aria-label={`${p.name} · ${t('admin.aa.from')}`} onChange={(e) => setHours(p, e.target.value === '' ? { from: null, to: null } : { from: Number(e.target.value), to: h.to ?? 17 })}>
                      <option value="">{t('admin.aa.anyTime')}</option>
                      {HOURS.map((x) => (
                        <option key={x} value={x}>
                          {hh(x)}
                        </option>
                      ))}
                    </select>
                    {h.from !== null && (
                      <>
                        <span>→</span>
                        <select value={h.to ?? ''} aria-label={`${p.name} · ${t('admin.aa.to')}`} onChange={(e) => setHours(p, { to: Number(e.target.value) })}>
                          {HOURS.map((x) => (
                            <option key={x} value={x}>
                              {hh(x)}
                            </option>
                          ))}
                        </select>
                      </>
                    )}
                  </span>
                </div>
                <div className="aa-line">
                  <span title={t('admin.aa.chefPartTip')}>{t('admin.aa.col.weight')}</span>
                  <span className="aa-seg" role="group" aria-label={`${p.name} · ${t('admin.aa.col.weight')}`}>
                    {[1, 2, 3].map((w) => (
                      <button key={w} type="button" className={h.weight === w ? 'on' : ''} aria-pressed={h.weight === w} onClick={() => setHours(p, { weight: w })}>
                        ×{w}
                      </button>
                    ))}
                  </span>
                </div>
                {!d.canPay ? (
                  <div className="aa-line">
                    {t('admin.aa.chefPlan')}
                    <span className="aa-lock">🔒 {t('admin.aa.chefPlanLocked')}</span>
                  </div>
                ) : !b ? null : (
                  (pay?.allowed ?? []).map((task) => {
                    const list = b.plans.filter((x) => x.task === task);
                    const v = planPicked(p.id, task);
                    const need = !!pay?.required.includes(task) && v === null;
                    return (
                      <div key={task} className="aa-line">
                        {(pay?.allowed.length ?? 0) > 1 ? `${t('admin.aa.chefPlan')} · ${t(`paie.tasks.${task}`)}` : t('admin.aa.chefPlan')}
                        {list.length ? (
                          <select className={need ? 'aa-noplan' : ''} value={v ?? ''} aria-label={`${p.name} · ${t('admin.aa.chefPlan')} ${t(`paie.tasks.${task}`)}`} onChange={(e) => setPlans((x) => ({ ...x, [`${p.id}:${task}`]: e.target.value ? Number(e.target.value) : null }))}>
                            <option value="">{t('paie.board.plans.none')}</option>
                            {list.map((x) => (
                              <option key={x.id} value={x.id}>
                                {x.name}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <span className="aa-lock">{t('paie.board.plans.noPlans')}</span>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            );
          })}
        </div>
        {team.length > 0 && <p className="aa-chef-note">{d.canPay ? t('admin.aa.chefNotePay') : t('admin.aa.chefNoteLocked')}</p>}
      </section>
      <div className="aa-save">
        <button className="btn primary" disabled={!dirty || busy} onClick={() => void doSave()}>
          {busy ? '…' : t('common.save')}
        </button>
      </div>
    </div>
  );
}
