// Control room › Doctor: the health of the Pilotix server — machine, database, background jobs, errors in the code,
// shops that went silent, settings. Looks again every 15 seconds and when you come back to the page (no button). In the preview (no server) it shows an example.
import type { DbWeek, DoctorAppBuild, DoctorCache, DoctorCut, DoctorBreaker, DoctorFailedJob, DoctorItem, DoctorTurnstile, RoadVerdict, ServerDoctorReport } from '@pilotix/shared';
import { doctorScore, doctorSort, errorForClaude, roadTone } from '@pilotix/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { clock, dur, n, shortWhen, when } from '../../lib/format';
import { doctorDismiss, doctorWatch, serverDoctor, turnstileSync } from '../../lib/platform';
import { Card, copyText, ErrorBox, Icon, Loading } from '../../ui/kit';
import { toast } from '../../ui/toast';
import { DoctorHero, DoctorList, fmtParams } from '../doctor/parts';
import { BillCard } from './BillCard';

export function DoctorPage({ demo, owner }: { demo?: boolean; owner?: boolean }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  // the preview has no server: what the owner hides is kept in the page
  const [demoHidden, setDemoHidden] = useState<Record<string, 'solve' | 'ignore'>>({});
  const q = useQuery<ServerDoctorReport, Error>({ queryKey: ['p', 'doctor', !!demo, demoHidden], queryFn: () => (demo ? Promise.resolve(demoReport(demoHidden)) : serverDoctor()), refetchInterval: 15_000, refetchOnWindowFocus: true });
  const [busy, setBusy] = useState(false);
  const act = async (id: string, kind: 'solve' | 'ignore' | 'restore') => {
    const done = t(kind === 'solve' ? 'doctor.act.solved' : kind === 'ignore' ? 'doctor.act.ignored' : 'doctor.act.restored');
    if (demo) {
      setDemoHidden((h) => {
        const n = { ...h };
        if (kind === 'restore') delete n[id];
        else n[id] = kind;
        return n;
      });
      toast(done, 'ok');
      return;
    }
    setBusy(true);
    try {
      qc.setQueryData(['p', 'doctor', false, demoHidden], await doctorDismiss(id, kind));
      toast(done, 'ok');
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(false);
    }
  };
  // « Lancer les tests »: the bug detector now (robot, outside services, data) instead of its next run
  const [testing, setTesting] = useState(false);
  const runTests = async () => {
    if (demo) return toast(t('doctor.robot.demo'), 'ok');
    setTesting(true);
    try {
      qc.setQueryData(['p', 'doctor', false, demoHidden], await doctorWatch());
      toast(t('doctor.robot.done'), 'ok');
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setTesting(false);
    }
  };
  if (q.error) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  if (!q.data) return <Loading />;
  const r = q.data;
  const g = r.gauges;
  const f = r.facts;
  return (
    <div className="dr pp-stack">
      {demo && <p className="dr-demo">{t('doctor.demoNote')}</p>}
      <DoctorHero title={t('doctor.serverTitle')} sub={t('doctor.serverSub')} badge={t('doctor.onlyYou')} score={r.score} items={r.items} checkedAt={r.checkedAt} />
      <div className="dr-gauges">
        <Gauge label={t('doctor.gauge.cpu')} icon="sliders" v={g.cpu} warn={0.75} bad={0.95} sub={t('doctor.gauge.cores', { count: f.cores })} />
        <Gauge label={t('doctor.gauge.memory')} icon="layers" v={g.memory} warn={0.8} bad={0.92} sub={t('doctor.u.mb', { n: n(f.memoryTotalMb) })} />
        <Gauge label={t('doctor.gauge.disk')} icon="package" v={g.disk} warn={0.8} bad={0.9} sub={f.diskTotalMb ? t('doctor.u.mb', { n: n(f.diskTotalMb) }) : '—'} />
        <Gauge label={t('doctor.gauge.db')} icon="list" v={g.dbConnections} warn={0.7} bad={0.9} sub={f.dbSizeMb !== null ? t('doctor.gauge.dbSize', { size: n(f.dbSizeMb) }) : '—'} />
      </div>
      <div className="dr-facts">
        <span>
          {t('doctor.f.version')} <b className="ltr">{f.version}</b>
        </span>
        <span>
          Node <b className="ltr">{f.node}</b>
        </span>
        <span>
          {t('doctor.f.appUp')} <b>{dur(f.appUptimeS * 1000)}</b>
        </span>
        <span>
          {t('doctor.f.serverUp')} <b>{dur(f.serverUptimeS * 1000)}</b>
        </span>
        <span>
          {t('doctor.f.db')} <b className="ltr">{f.dbPingMs ?? '—'} ms</b>
        </span>
        <span>
          {t('doctor.f.shops')} <b>{f.shops}</b>
        </span>
        {f.dbWeek && <DbWeekFacts w={f.dbWeek} />}
      </div>
      <DoctorList items={r.items} onAction={busy ? undefined : (id, kind) => act(id, kind)} />
      {r.cuts && <Cuts cuts={r.cuts} />}
      {r.apps !== undefined && <Apps apps={r.apps} />}
      {r.caches !== undefined && <Caches caches={r.caches} />}
      <Card
        title={t('doctor.robot.title')}
        badge={
          <button type="button" className="btn small" disabled={testing} onClick={runTests}>
            <Icon name="play" /> {testing ? t('doctor.robot.running') : t('doctor.robot.run')}
          </button>
        }
      >
        <p className="muted small">{t('doctor.robot.help')}</p>
        {r.robot ? (
          <>
            <ul className="dr-robot">
              {r.robot.steps.map((s) => (
                <li key={s.name} className={s.ok ? (s.ms >= 5000 ? 'dr-warn' : 'dr-ok') : 'dr-bad'}>
                  <span className="dr-robot-mark">{s.ok ? (s.skipped ? '–' : '✓') : '✗'}</span>
                  <span>
                    <b>{t(`doctor.robot.step.${s.name}`, { defaultValue: s.label })}</b>
                    {!s.ok && s.error && <small>{s.error}</small>}
                    {s.skipped && <small>{t('doctor.robot.skipped')}</small>}
                  </span>
                  <span className="ltr muted small">{s.ms} ms</span>
                </li>
              ))}
            </ul>
            <small className="muted">{t('doctor.robot.last', { when: shortWhen(r.robot.at), shop: r.robot.shop ?? '—' })}</small>
          </>
        ) : (
          <p className="muted">{t('doctor.robot.notYet')}</p>
        )}
      </Card>
      {!!r.muted?.length && (
        <section className="dr-muted">
          <h3>
            <Icon name="pause" /> {t('doctor.act.mutedTitle')} <span>{r.muted.length}</span>
          </h3>
          <ul>
            {r.muted.map((m) => (
              <li key={m.id}>
                <span>
                  <b>{t(`doctor.c.${m.id}.title`, { ...fmtParams(m.params), count: Number(m.params?.count ?? 1) })}</b>
                  <small>{t('doctor.act.mutedUntil', { date: shortWhen(m.until), by: m.by })}</small>
                </span>
                <button type="button" className="btn small" disabled={busy} onClick={() => act(m.id, 'restore')}>
                  {t('doctor.act.restore')}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {r.turnstile && <Cloudflare ts={r.turnstile} demo={!!demo} owner={!!owner} />}
      {!demo && <BillCard />}
      <div className="dr-two">
        <Card title={t('doctor.jobs.title')}>
          <table className="dr-jobs">
            <thead>
              <tr>
                <th>{t('doctor.jobs.name')}</th>
                <th>{t('doctor.jobs.state')}</th>
                <th>{t('doctor.jobs.last')}</th>
              </tr>
            </thead>
            <tbody>
              {r.jobs.map((j) => (
                <tr key={j.name}>
                  <td>
                    <b>{t(`doctor.job.${j.name}`, { defaultValue: j.name })}</b>
                    <br />
                    <small className="muted">{t('doctor.jobs.every', { time: dur(j.every) })}</small>
                  </td>
                  <td>
                    <span className={`dr-dot dr-${j.state}`} />
                    {t(`doctor.jobs.st.${j.state}`)}
                    {j.state === 'failing' && j.lastError && (
                      <>
                        <br />
                        <small className="muted">{j.lastError}</small>
                      </>
                    )}
                  </td>
                  <td className="muted small">{j.lastOkAt ? shortWhen(j.lastOkAt) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!!r.queues?.length && (
            <>
              <h4 className="dr-sub">{t('doctor.queues.title')}</h4>
              <ul className="dr-queues">
                {r.queues.map((q) => (
                  <li key={q.name}>
                    <b>{t(`doctor.queues.${q.name}`)}</b>
                    <small className="muted">
                      {t('doctor.queues.line', { waiting: n(q.waiting), active: n(q.active), delayed: n(q.delayed) })}
                      {!!q.oldestWaitMs && q.oldestWaitMs >= 60_000 && ` · ${t('doctor.queues.oldest', { time: dur(q.oldestWaitMs) })}`}
                    </small>
                  </li>
                ))}
              </ul>
            </>
          )}
        </Card>
        {r.failedJobs && <FailedJobs list={r.failedJobs} />}
        {r.breakers && <Breakers list={r.breakers} />}
        <Card title={t('doctor.errs.title')} badge={r.errors.length ? <span className="pp-count bad">{r.errors.length}</span> : undefined}>
          {r.errors.length ? (
            <ul className="dr-errs">
              {r.errors.map((e, i) => (
                <li key={i}>
                  <span className={`dr-x ${e.level === 'warn' ? 'dr-warn' : ''}`}>× {e.count}</span>
                  <div>
                    <div className="dr-src">
                      {e.source}
                      {e.shop ? ` · ${e.shop}` : ''} · {t(`doctor.errs.${e.level}`)}
                    </div>
                    <code>{e.message}</code>
                  </div>
                  <small className="muted">{shortWhen(e.at)}</small>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">
              <Icon name="checkcircle" /> {t('doctor.errs.none')}
            </p>
          )}
          <p className="muted small">{t('doctor.errs.memory')}</p>
        </Card>
        {r.history && (
          <Card title={t('doctor.hist.title')} badge={r.history.some((h) => h.isNew || h.cameBack) ? <span className="pp-count bad">{r.history.filter((h) => h.isNew || h.cameBack).length}</span> : undefined}>
            {r.history.length ? (
              <ul className="dr-errs">
                {r.history.map((h, i) => (
                  <li key={i}>
                    <span className={`dr-x ${h.level === 'warn' ? 'dr-warn' : ''}`}>× {n(h.count)}</span>
                    <div>
                      <div className="dr-src">
                        {h.isNew && <b className="pp-count bad">{t('doctor.hist.new')}</b>} {h.cameBack && <b className="pp-count bad">{t('doctor.hist.back')}</b>} {h.source} · {t(`doctor.errs.${h.level}`)}
                      </div>
                      <code>{h.message}</code>
                      <div className="muted small">
                        {t('doctor.hist.people', { count: h.people })} · {t('doctor.hist.shops', { count: h.shops })}
                        {h.shopList.length ? ` (${h.shopList.join(', ')})` : ''} · {t('doctor.hist.first')} {shortWhen(h.firstAt)} <b className="ltr">{h.firstVersion.slice(0, 8)}</b> · {t('doctor.hist.last')} {shortWhen(h.lastAt)} <b className="ltr">{h.lastVersion.slice(0, 8)}</b>
                      </div>
                      {h.sample && (
                        <div className="muted small">
                          {t('doctor.hist.where', { page: h.sample.page, device: t(`doctor.hist.device.${h.sample.device}`), copy: t(`doctor.hist.copy.${h.sample.copy}`), role: h.sample.role })}
                          {h.sample.steps.length > 0 && (
                            <details>
                              <summary>{t('doctor.hist.steps', { count: h.sample.steps.length })}</summary>
                              <ol className="small">
                                {h.sample.steps.map((s, j) => (
                                  <li key={j}>{s}</li>
                                ))}
                              </ol>
                            </details>
                          )}
                        </div>
                      )}
                      <button
                        type="button"
                        className="btn small ghost"
                        onClick={() => void copyText(errorForClaude(h)).then((ok) => toast(t(ok ? 'doctor.hist.copied' : 'doctor.hist.copyFailed'), ok ? 'ok' : 'bad'))}
                      >
                        <Icon name="copy" /> {t('doctor.hist.copyFor')}
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted">
                <Icon name="checkcircle" /> {t('doctor.hist.none')}
              </p>
            )}
            <p className="muted small">{t('doctor.hist.help')}</p>
          </Card>
        )}
      </div>
    </div>
  );
}

/** S-14b: the outside services (couriers) that stopped answering, so their calls were stopped for a while. */
function Breakers({ list }: { list: DoctorBreaker[] }) {
  const { t } = useTranslation();
  const down = list.filter((b) => b.state !== 'closed').length;
  return (
    <Card title={t('doctor.breaker.title')} badge={down ? <span className="pp-count bad">{down}</span> : undefined}>
      {list.length ? (
        <ul className="dr-errs">
          {list.map((b) => (
            <li key={b.service}>
              <span className={`dr-x ${b.state === 'closed' ? 'dr-warn' : ''}`}>× {n(b.days.reduce((s, d) => s + d.n, 0))}</span>
              <div>
                <div className="dr-src" dir="ltr">
                  {b.service}
                </div>
                <div>
                  {b.state === 'open' && b.until ? t('doctor.breaker.open', { when: clock(b.until) }) : t(`doctor.breaker.${b.state === 'closed' ? 'closed' : 'trying'}`)}
                  {b.state === 'closed' && b.okAt && ` · ${t('doctor.breaker.okSince', { when: shortWhen(b.okAt) })}`}
                </div>
                <div className="muted small">{b.days.map((d) => t('doctor.breaker.day', { day: `${d.day.slice(8)}/${d.day.slice(5, 7)}`, n: n(d.n) })).join(' · ')}</div>
              </div>
              <small className="muted">{shortWhen(b.lastOpenAt)}</small>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">
          <Icon name="checkcircle" /> {t('doctor.breaker.none')}
        </p>
      )}
      <p className="muted small">{t('doctor.breaker.help')}</p>
    </Card>
  );
}

/** S-11d: the background jobs that failed in the last 7 days: which job, which shop, why, how many tries. */
function FailedJobs({ list }: { list: DoctorFailedJob[] }) {
  const { t } = useTranslation();
  // still failing: not worked again since (a received message given up never does)
  const open = list.filter((f) => !f.okAt).length;
  return (
    <Card title={t('doctor.failed.title')} badge={open ? <span className="pp-count bad">{open}</span> : undefined}>
      {list.length ? (
        <ul className="dr-errs">
          {list.map((f, i) => (
            <li key={i}>
              <span className={`dr-x ${f.okAt ? 'dr-warn' : ''}`}>× {n(f.count)}</span>
              <div>
                <div className="dr-src">
                  {t(`doctor.job.${f.name}`, { defaultValue: f.name })}
                  {!f.name.startsWith('mail-') && ` · ${f.shop ?? t('doctor.failed.whole')}`}
                </div>
                <code>{f.why || '—'}</code>
                <div className="muted small">
                  {t(/^(hook|mail)-/.test(f.name) ? 'doctor.failed.tries' : 'doctor.failed.inRow', { n: n(f.tries) })}
                  {f.count > 1 && ` · ${t('doctor.failed.first')} ${shortWhen(f.firstAt)}`}
                  {f.okAt && ` · ${t('doctor.failed.okSince', { when: shortWhen(f.okAt) })}`}
                </div>
              </div>
              <small className="muted">{shortWhen(f.lastAt)}</small>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">
          <Icon name="checkcircle" /> {t('doctor.failed.none')}
        </p>
      )}
      <p className="muted small">{t('doctor.failed.help')}</p>
    </Card>
  );
}

/**
 * Cloudflare Turnstile kept by Pilotix for every shop: how many domains of the free plan are used (upgrade before it is
 * full), the widgets and their domains, the last sync; the owner connects the Cloudflare account here (once).
 */
function Cloudflare({ ts, demo, owner }: { ts: DoctorTurnstile; demo: boolean; owner: boolean }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const used = ts.maxDomains ? ts.domains / ts.maxDomains : 0;
  const tone = ts.waiting.length || used >= 0.95 ? 'dr-bad' : used >= 0.8 ? 'dr-warn' : '';
  const sync = async () => {
    if (demo) return toast(t('doctor.cf.demo'), 'ok');
    setBusy(true);
    try {
      await turnstileSync();
      toast(t('doctor.cf.syncedOk'), 'ok');
      await qc.invalidateQueries({ queryKey: ['p', 'doctor'] });
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title={t('doctor.cf.title')} help={t('doctor.cf.help')} badge={ts.configured ? <span className={`pp-count ${tone ? 'bad' : ''}`}>{`${ts.domains} / ${ts.maxDomains}`}</span> : undefined}>
      <div className="dr-cf">
        {ts.configured ? (
          <>
            <div className="dr-cf-top">
              <section className="dr-gauge">
                <div className="dr-gauge-h">
                  <span>{t('doctor.cf.domains')}</span>
                  <Icon name="shield" />
                </div>
                <b className="dr-gauge-v ltr">
                  {ts.domains} <small>/ {ts.maxDomains}</small>
                </b>
                <div className={`dr-bar ${tone}`}>
                  <i style={{ width: `${Math.min(100, Math.round(used * 100))}%` }} />
                </div>
                <small>{t('doctor.cf.left', { count: Math.max(0, ts.maxDomains - ts.domains) })}</small>
              </section>
              <section className="dr-gauge">
                <div className="dr-gauge-h">
                  <span>{t('doctor.cf.widgets')}</span>
                  <Icon name="layers" />
                </div>
                <b className="dr-gauge-v ltr">
                  {ts.widgets.length} <small>/ {ts.maxWidgets}</small>
                </b>
                <div className={`dr-bar ${ts.widgets.length >= ts.maxWidgets ? 'dr-warn' : ''}`}>
                  <i style={{ width: `${Math.round((ts.widgets.length / ts.maxWidgets) * 100)}%` }} />
                </div>
                <small>{t('doctor.cf.perWidget', { count: ts.perWidget })}</small>
              </section>
            </div>
            {(used >= 0.8 || ts.waiting.length > 0) && <p className={`dr-cf-up ${tone}`}>{ts.waiting.length ? t('doctor.cf.full', { count: ts.waiting.length }) : t('doctor.cf.soon', { pct: Math.round(used * 100) })}</p>}
            {ts.lastError && !ts.waiting.length && <p className="dr-cf-up dr-warn">{ts.lastError}</p>}
            <ul className="dr-cf-w">
              {ts.widgets.map((w) => (
                <li key={w.sitekey}>
                  <b>{w.name}</b> <small className="muted ltr">{`${w.domains.length} / ${ts.perWidget}`}</small>
                  <div className="dr-cf-d">
                    {w.domains.map((d) => (
                      <span key={d} className="ltr">
                        {d}
                      </span>
                    ))}
                  </div>
                </li>
              ))}
            </ul>
            <div className="dr-cf-a">
              <small className="muted">
                <Icon name="lock" /> {t('doctor.cf.lockedShort')} · {t('doctor.cf.account')} <span className="ltr">{ts.accountId}</span> · {t('doctor.cf.synced')} {ts.lastSyncAt ? shortWhen(ts.lastSyncAt) : '—'}
              </small>
              <button type="button" className="btn small" disabled={busy} onClick={sync}>
                <Icon name="refresh" /> {t('doctor.cf.sync')}
              </button>
            </div>
          </>
        ) : (
          <div className="dr-cf-a">
            <p className="muted" style={{ margin: 0, flex: '1 1 260px' }}>
              {owner ? t('doctor.cf.off') : t('doctor.cf.offOthers')}
            </p>
            {owner && (
              <a className="btn small primary" href="#/platform/settings">
                <Icon name="settings" /> {t('doctor.cf.goSettings')}
              </a>
            )}
          </div>
        )}
      </div>
    </Card>
  );
}

function Gauge({ label, icon, v, warn, bad, sub }: { label: string; icon: string; v: number | null; warn: number; bad: number; sub: string }) {
  const tone = v === null ? '' : v >= bad ? 'dr-bad' : v >= warn ? 'dr-warn' : '';
  return (
    <section className="dr-gauge">
      <div className="dr-gauge-h">
        <span>{label}</span>
        <Icon name={icon} />
      </div>
      <b className="dr-gauge-v ltr">{v === null ? '—' : `${Math.round(v * 100)} %`}</b>
      <div className={`dr-bar ${tone}`}>
        <i style={{ width: `${Math.round((v ?? 0) * 100)}%` }} />
      </div>
      <small>{sub}</small>
    </section>
  );
}

/** What the page looks like on a real server (the preview has none). */
const DEMO_ACTIONS: Record<string, ('solve' | 'ignore')[]> = {
  restarted: ['solve'],
  errors: ['solve', 'ignore'],
  errorsNew: ['solve', 'ignore'],
  trap: ['solve', 'ignore'],
  securityExam: ['solve', 'ignore'],
  courierSync: ['solve', 'ignore'],
  jobs: ['solve', 'ignore'],
  jobBacklog: ['solve', 'ignore'],
  jobFails: ['solve', 'ignore'],
  courierDelay: ['solve', 'ignore'],
  silentShops: ['solve', 'ignore'],
  config: ['ignore'],
  robot: ['solve', 'ignore'],
  browser: ['solve', 'ignore'],
  certs: ['solve', 'ignore'],
  dataIssues: ['solve', 'ignore'],
  reconcile: ['solve', 'ignore'],
  lateNumbers: ['solve', 'ignore'],
  diskSoon: ['solve', 'ignore'],
};

// ---------------------------------------------------------------- Coupures (27 Nov 2026)
/** The roads shown on each cut, in this order (shared/roads: « app » is in the verdict only). */
const ROADS = ['edge', 'cf', 'direct', 'net'] as const;
/** What each counter adds up (the last 7 days). */
const CUT_GROUPS: { key: string; verdicts: RoadVerdict[]; bad?: boolean }[] = [
  { key: 'isp', verdicts: ['isp_cloudflare', 'isp_pilotix', 'international', 'both'], bad: true },
  { key: 'server', verdicts: ['server', 'cf_to_server'] },
  { key: 'device', verdicts: ['offline'] },
];
const SHOWN = 6;
const lasted = (ms: number) => (ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))} s` : dur(ms));

/**
 * Control room › Doctor › Coupures: every cut a screen of the team saw, where the road was cut (the screen tested each
 * road at that moment: web lib/roads) and the person's internet company (the server: cuts.ts). Newest first.
 */
function Cuts({ cuts }: { cuts: DoctorCut[] }) {
  const { t } = useTranslation();
  const [all, setAll] = useState(false);
  const week = cuts.filter((c) => Date.now() - Date.parse(c.at) < 7 * 86_400_000);
  return (
    <Card className="dr-cuts" title={t('doctor.cuts.title')} help={t('doctor.cuts.help')} badge={cuts.length ? <span className="pp-count">{cuts.length}</span> : undefined}>
      <p className="muted small">{t('doctor.cuts.sub')}</p>
      <div className="dr-cuts-n" aria-label={t('doctor.cuts.week')}>
        {CUT_GROUPS.map((g) => {
          const count = week.filter((c) => g.verdicts.includes(c.verdict)).length;
          return (
            <div key={g.key}>
              <small>{t(`doctor.cuts.n.${g.key}`)}</small>
              <b className={g.bad && count ? 'dr-n-bad' : ''}>{count}</b>
            </div>
          );
        })}
      </div>
      <small className="muted">{t('doctor.cuts.week')}</small>
      {cuts.length ? (
        <ul className="dr-cut-list">
          {(all ? cuts : cuts.slice(0, SHOWN)).map((c) => (
            <CutRow key={`${c.at}|${c.shop}|${c.page}|${c.via}`} c={c} />
          ))}
        </ul>
      ) : (
        <p className="muted">
          <Icon name="checkcircle" /> {t('doctor.cuts.none')}
        </p>
      )}
      {cuts.length > SHOWN && (
        <button type="button" className="btn small" onClick={() => setAll(!all)}>
          {all ? t('doctor.cuts.less') : t('doctor.cuts.all', { count: cuts.length })}
        </button>
      )}
    </Card>
  );
}

/** Control room › Doctor › App Android: how many logins are on each version of the phone app (R-07b, server appbuilds.ts). */
function Apps({ apps }: { apps: DoctorAppBuild[] | null }) {
  const { t } = useTranslation();
  return (
    <Card title={t('doctor.apps.title')} help={t('doctor.apps.help')}>
      {apps?.length ? (
        <table className="dr-jobs">
          <thead>
            <tr>
              <th>{t('doctor.apps.build')}</th>
              <th>{t('doctor.apps.week')}</th>
              <th>{t('doctor.apps.month')}</th>
              <th>{t('doctor.apps.last')}</th>
            </tr>
          </thead>
          <tbody>
            {apps.map((a) => (
              <tr key={a.build}>
                <td>
                  <b>{a.build ? t('doctor.apps.n', { build: a.build }) : t('doctor.apps.old')}</b>
                </td>
                <td>{n(a.week)}</td>
                <td>{n(a.month)}</td>
                <td className="ltr">{a.lastDay.split('-').reverse().join('/')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="muted">{t(apps ? 'doctor.apps.none' : 'doctor.apps.unknown')}</p>
      )}
    </Card>
  );
}

/** Control room › Doctor › Mémoire rapide: what each small memory cache of the server is worth (S-03a, server cachestats.ts). */
function Caches({ caches }: { caches: DoctorCache[] | null }) {
  const { t } = useTranslation();
  const share = (r: DoctorCache['today']) => {
    const all = r.hits + r.misses;
    return all ? `${(Math.floor((r.hits / all) * 1000) / 10).toFixed(1)}\u00a0%` : '—';
  };
  return (
    <Card title={t('doctor.caches.title')} help={t('doctor.caches.help')}>
      {caches ? (
        <table className="dr-jobs">
          <thead>
            <tr>
              <th>{t('doctor.caches.name')}</th>
              <th>{t('doctor.caches.kept')}</th>
              <th>{t('doctor.caches.today')}</th>
              <th>{t('doctor.caches.week')}</th>
            </tr>
          </thead>
          <tbody>
            {caches.map((c) => (
              <tr key={c.name}>
                <td>
                  <b>{t(`doctor.caches.n.${c.name}`)}</b>
                </td>
                <td>{c.keptMs ? t('doctor.caches.s', { n: n(c.keptMs / 1000) }) : t('doctor.caches.off')}</td>
                <td className="ltr">{share(c.today)}</td>
                <td>
                  <span className="ltr">{share(c.week)}</span>
                  <br />
                  <small className="muted">{t('doctor.caches.reads', { n: n(c.week.hits + c.week.misses) })}</small>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="muted">{t('doctor.caches.unknown')}</p>
      )}
    </Card>
  );
}

function CutRow({ c }: { c: DoctorCut }) {
  const { t } = useTranslation();
  const isp = c.isp ?? t('doctor.cuts.ispUnknown');
  // the page as the menu names it (« Dépôt »), else as it was told
  const page = c.page ? t(`nav.${c.page}`, { defaultValue: c.page.charAt(0).toUpperCase() + c.page.slice(1) }) : '';
  return (
    <li>
      <div className="dr-cut-top">
        <div className="dr-cut-when">
          <b>
            {when(c.at)}
            {c.endAt && <> {t('doctor.cuts.to')} {clock(c.endAt)}</>}
          </b>
          {c.endAt && <span className="muted"> · {lasted(Date.parse(c.endAt) - Date.parse(c.at))}</span>}
          <small className="muted">
            {[isp, t(`doctor.cuts.dev.${c.device}`), page, c.shop, c.via === 'door' ? t('doctor.cuts.viaDoor') : null].filter(Boolean).join(' · ')}
          </small>
        </div>
        <span className={`dr-cut-v dr-cut-${roadTone(c.verdict)}`}>{t(`doctor.cuts.v.${c.verdict}`, { isp })}</span>
      </div>
      <div className="dr-cut-roads">
        {ROADS.map((k) => {
          const v = c.roads[k];
          return (
            <span key={k} className={`dr-road ${v === true ? 'dr-road-ok' : v === false ? 'dr-road-no' : 'dr-road-na'}`}>
              <Icon name={v === true ? 'check' : v === false ? 'xcircle' : 'help'} />
              {t(`doctor.cuts.road.${k}`)}
            </span>
          );
        })}
      </div>
    </li>
  );
}

function demoReport(hidden: Record<string, 'solve' | 'ignore'> = {}): ServerDoctorReport {
  const now = Date.now();
  const ago = (min: number) => new Date(now - min * 60_000).toISOString();
  const items: DoctorItem[] = [
    { id: 'cpu', level: 'ok', area: 'server', params: { pct: 23.5, cores: 4 } },
    { id: 'memory', level: 'warn', area: 'server', params: { pct: 84.2, total: 7936 } },
    { id: 'disk', level: 'bad', area: 'server', params: { pct: 91.4, free: 6420 } },
    { id: 'restarted', level: 'ok', area: 'server', params: { minutes: 4210 } },
    { id: 'shields', level: 'warn', area: 'server', params: { count: 2, blocked: 1 }, href: '#/platform/shields', list: [{ label: '⛔ POST /api/hooks/orders/*', n: 170, unit: 'min' }, { label: '👁 /api/lp/geo/*', n: 50, unit: 'min' }] },
    { id: 'trap', level: 'bad', area: 'server', params: { count: 1, copies: 'web' }, href: '#/platform/shields', list: [{ label: '203.0.113.7 · web · clé', n: 3, unit: 'n' }] },
    { id: 'securityExam', level: 'warn', area: 'server', params: { passed: 25, total: 27, red: 1, night: ago(300), real: ago(290) }, list: [{ label: 'Security header: Content-Security-Policy · pilotix.online', n: 1, unit: 'n' }] },
    { id: 'dbPing', level: 'ok', area: 'database', params: { ms: 3 } },
    { id: 'dbConnections', level: 'ok', area: 'database', params: { used: 18, max: 100, waiting: 0 } },
    { id: 'dbSlow', level: 'ok', area: 'database', params: { count: 0 } },
    { id: 'redis', level: 'ok', area: 'jobs', params: { ms: 2 } },
    { id: 'jobs', level: 'bad', area: 'jobs', params: { count: 1 }, list: [{ label: 'courier-sync', n: 124, unit: 'min' }] },
    { id: 'jobFails', level: 'bad', area: 'jobs', params: { count: 7, yesterday: 2, inRow: 1, streak: 4 }, list: [{ label: 'courier-sync · boutique-amine', n: 4, unit: 'n' }, { label: 'courier-sync (24 h)', n: 5, unit: 'n' }, { label: 'sheets-sync (24 h)', n: 2, unit: 'n' }] },
    { id: 'courierDelay', level: 'bad', area: 'jobs', params: { min: 124, count: 1, companies: 9 }, list: [{ label: 'boutique-amine · ZR Express · 401 Unauthorized', n: 124, unit: 'min' }] },
    { id: 'jobBacklog', level: 'ok', area: 'jobs', params: { waiting: 2, active: 3, delayed: 31, min: 0 } },
    {
      id: 'errors',
      level: 'bad',
      area: 'code',
      params: { hour: 6, day: 41, repeat: 1 },
      list: [
        { label: '[boutique-amine] ZR: 401 Unauthorized (token expired)', n: 28, unit: 'n' },
        { label: 'TypeError: Cannot read properties of undefined (reading "wilaya")', n: 9, unit: 'n' },
      ],
    },
    { id: 'courierSync', level: 'bad', area: 'code', params: { count: 1 }, list: [{ label: 'boutique-amine · ZR: 401 Unauthorized (token expired)', n: 28, unit: 'n' }] },
    { id: 'errorsNew', level: 'bad', area: 'code', params: { fresh: 1, back: 1, version: 'f64961de1a2b' }, list: [{ label: 'Nouvelle · TypeError: Cannot read properties of undefined (reading "wilaya")', n: 9, unit: 'n' }, { label: 'Revenue après Résolu · ZR: 401 Unauthorized (token expired)', n: 28, unit: 'n' }] },
    { id: 'silentShops', level: 'warn', area: 'shops', params: { count: 1 }, list: [{ label: 'Maison Sara', n: 52, unit: 'hours' }] },
    { id: 'config', level: 'warn', area: 'config', params: { count: 1 }, list: [{ label: 'SMTP_HOST (e-mails)', n: 0, unit: 'text' }] },
    { id: 'turnstile', level: 'ok', area: 'config', params: { domains: 23, max: 200, pct: 11.5, widgets: 3, maxWidgets: 20, waiting: 0 } },
    // the bug detector (an example)
    { id: 'robot', level: 'warn', area: 'robot', params: { steps: 6, failed: 0, min: 4 }, list: [{ label: 'Chiffres de l’Accueil', n: 6120, unit: 'ms' }] },
    {
      id: 'browser',
      level: 'bad',
      area: 'code',
      params: { errors: 412, loops: 1, slow: 2 },
      list: [
        { label: '#/accueil · Boucle : stats.overview demandé 60 fois en 10 s (admin, ordinateur)', n: 402, unit: 'n' },
        { label: '#/suivi · Lent : orders.list a pris 9 s (suivi, téléphone)', n: 3, unit: 'n' },
      ],
    },
    { id: 'smtp', level: 'ok', area: 'outside' },
    { id: 'certs', level: 'warn', area: 'outside', params: { count: 1 }, list: [{ label: 'www.bijoux-setif.com', n: 9, unit: 'days' }] },
    { id: 'backup', level: 'ok', area: 'outside', params: { hours: 7 } },
    { id: 'wal', level: 'ok', area: 'outside', params: { min: 2, risk: 0 } },
    { id: 'dataIssues', level: 'warn', area: 'data', params: { count: 3, shops: 1 }, list: [{ label: 'Maison Sara · stock négatif', n: 3, unit: 'n' }] },
    { id: 'reconcile', level: 'warn', area: 'data', params: { count: 3, shops: 1 }, list: [{ label: 'Maison Sara · 11/2026 · encaissées mais dans aucun versement (2) : PX1042, PX1038', n: 9_800, unit: 'da' }, { label: 'Maison Sara · stock différent de ses mouvements (1) : Robe Rouge (Dépôt principal) : stock 12, mouvements 10 [PX1017]', n: 2, unit: 'n' }] },
    { id: 'lateNumbers', level: 'ok', area: 'data', params: { shops: 4 } },
    { id: 'diskSoon', level: 'warn', area: 'trends', params: { days: 6.5, pct: 91.4 } },
  ];
  const sorted = doctorSort(
    items.filter((i) => !hidden[i.id]).map((i) => ((i.level === 'bad' || i.level === 'warn') && DEMO_ACTIONS[i.id] ? { ...i, actions: DEMO_ACTIONS[i.id] } : i)),
  );
  const muted = Object.entries(hidden)
    .filter(([, k]) => k === 'ignore')
    .map(([id]) => ({ id, until: new Date(now + 7 * 86_400_000).toISOString(), by: 'Pilotix', params: items.find((i) => i.id === id)?.params }));
  const job = (name: string, every: number, state: ServerDoctorReport['jobs'][number]['state'], okMin: number | null, err?: string) => ({
    name,
    every,
    state,
    lastOkAt: okMin === null ? null : ago(okMin),
    lastErrorAt: err ? ago(3) : null,
    lastError: err ?? null,
    runs: 120,
    fails: err ? 4 : 0,
  });
  return {
    checkedAt: new Date(now).toISOString(),
    score: doctorScore(sorted),
    items: sorted,
    gauges: { cpu: 0.235, memory: 0.842, disk: 0.914, dbConnections: 0.18 },
    facts: { serverUptimeS: 19 * 86400, appUptimeS: 4210 * 60, node: 'v22.11.0', version: '3.0.0', cores: 4, memoryTotalMb: 7936, diskTotalMb: 74_500, dbSizeMb: 1840, dbPingMs: 3, shops: 7, dbWeek: { sizeMb: 1840, growthMb: 38, days: 7, cacheHit: 0.9987, busiestCommitsPerS: 14.2, busiestAt: '2026-12-15T09:00:00.000Z' } },
    jobs: [
      job('courier-sync', 30 * 60_000, 'failing', 124, 'Connection timeout (api.zrexpress.app)'),
      job('sheets-sync', 2 * 60_000, 'ok', 1),
      job('notify-run', 60_000, 'ok', 0),
      job('landing-run', 60_000, 'ok', 0),
      job('cm-sweep', 3 * 60_000, 'ok', 2),
      job('dellal-catchup', 3 * 60_000, 'ok', 1),
      job('dellal-followups', 15 * 60_000, 'ok', 9),
      job('spy-scan', 60 * 60_000, 'ok', 31),
      job('meta-sync', 86_400_000, 'ok', 600),
      job('turnstile-sync', 30 * 60_000, 'ok', 12),
    ],
    // S-11d: the failed jobs kept 7 days, and the queues (an example)
    failedJobs: [
      { name: 'courier-sync', shop: 'boutique-amine', why: 'Connection timeout (api.zrexpress.app)', tries: 4, count: 28, firstAt: ago(26 * 60), lastAt: ago(3), okAt: null },
      { name: 'hook-incoming', shop: 'maison-sara', why: '1 not done: connect ECONNREFUSED 127.0.0.1:5432', tries: 10, count: 1, firstAt: ago(5 * 60), lastAt: ago(5 * 60), okAt: null },
      { name: 'mail-invite', shop: null, why: 'connect ETIMEDOUT smtp-relay.brevo.com:587', tries: 5, count: 1, firstAt: ago(7 * 60), lastAt: ago(7 * 60), okAt: null },
      { name: 'sheets-sync', shop: 'maison-sara', why: 'Google Sheets: 503 Service Unavailable', tries: 2, count: 2, firstAt: ago(31 * 60), lastAt: ago(30 * 60), okAt: ago(30 * 60 - 2) },
    ],
    // S-14b: the couriers stopped for a while (an example)
    breakers: [
      { service: 'api.zrexpress.app', state: 'open', until: ago(-1), days: [{ day: ago(0).slice(0, 10), n: 2 }, { day: ago(26 * 60).slice(0, 10), n: 1 }], lastOpenAt: ago(1), okAt: null },
      { service: 'api.yalidine.app', state: 'closed', until: null, days: [{ day: ago(50 * 60).slice(0, 10), n: 1 }], lastOpenAt: ago(50 * 60), okAt: ago(50 * 60 - 6) },
    ],
    queues: [
      { name: 'jobs', waiting: 2, active: 3, delayed: 31, oldestWaitMs: 4000 },
      { name: 'hooks', waiting: 0, active: 1, delayed: 0, oldestWaitMs: null },
      { name: 'couriers', waiting: 0, active: 0, delayed: 1, oldestWaitMs: null },
      { name: 'answers', waiting: 0, active: 2, delayed: 1, oldestWaitMs: null },
      { name: 'mails', waiting: 0, active: 1, delayed: 0, oldestWaitMs: null },
    ],
    robot: {
      at: ago(4),
      shop: 'boutique',
      steps: [
        { name: 'site', label: 'Site', ok: true, ms: 182 },
        { name: 'api', label: 'API', ok: true, ms: 41 },
        { name: 'orders.list', label: 'Liste', ok: true, ms: 230 },
        { name: 'orders.counts', label: 'Compteurs', ok: true, ms: 95 },
        { name: 'stats.overview', label: 'Accueil', ok: true, ms: 6120 },
      ],
    },
    turnstile: {
      configured: true,
      accountId: '023e…c353',
      widgets: [
        { sitekey: '0x4AAAAAAA1', name: 'Pilotix 1', domains: ['pilotix.online', 'maison-sara.com', 'boutique-amine.dz', 'bebe-confort.shop', 'www.toutpourbebe.com', 'kids-dz.com', 'ma-boutique.store', 'luna-baby.com', 'oran-shop.com', 'mode-alger.com'] },
        { sitekey: '0x4AAAAAAA2', name: 'Pilotix 2', domains: ['setif-store.com', 'deco-maison.dz', 'beauty-dz.com', 'sport-alger.shop', 'cuisine-pro.dz', 'kabylie-shop.com', 'vape-dz.store', 'tech-oran.com', 'bijoux-dz.com', 'jouets-annaba.com'] },
        { sitekey: '0x4AAAAAAA3', name: 'Pilotix 3', domains: ['parfum-blida.com', 'chaussures-dz.shop', 'sacs-constantine.com'] },
      ],
      domains: 23,
      maxDomains: 200,
      maxWidgets: 20,
      perWidget: 10,
      waiting: [],
      lastSyncAt: ago(12),
      lastError: null,
    },
    muted,
    cuts: demoCuts(now),
    apps: [
      { build: 86, week: 12, month: 14, lastDay: new Date(now).toISOString().slice(0, 10) },
      { build: 57, week: 1, month: 2, lastDay: new Date(now - 2 * 86_400_000).toISOString().slice(0, 10) },
      { build: 0, week: 0, month: 1, lastDay: new Date(now - 12 * 86_400_000).toISOString().slice(0, 10) },
    ],
    // S-03a: the server's memory caches (an example)
    caches: [
      { name: 'sessions', keptMs: 30_000, today: { hits: 18_420, misses: 1_260 }, week: { hits: 121_300, misses: 8_940 } },
      { name: 'shops', keptMs: 15_000, today: { hits: 24_110, misses: 2_380 }, week: { hits: 158_700, misses: 16_020 } },
      { name: 'settings', keptMs: 15_000, today: { hits: 6_050, misses: 1_410 }, week: { hits: 40_200, misses: 9_800 } },
      { name: 'rights', keptMs: 10_000, today: { hits: 9_730, misses: 3_020 }, week: { hits: 66_100, misses: 20_900 } },
      { name: 'boards', keptMs: 20_000, today: { hits: 140, misses: 310 }, week: { hits: 960, misses: 2_240 } },
      { name: 'system', keptMs: 30_000, today: { hits: 7_880, misses: 640 }, week: { hits: 51_000, misses: 4_300 } },
    ],
    errors: [
      { at: ago(3), level: 'error', source: 'Courier sync', shop: 'boutique-amine', message: 'ZR: 401 Unauthorized (token expired)', count: 28 },
      { at: ago(17), level: 'error', source: 'API', shop: null, message: 'TypeError: Cannot read properties of undefined (reading "wilaya")\n    at orderForm (orders.js:412:18)', count: 9 },
      { at: ago(48), level: 'warn', source: 'Sheets sync', shop: 'maison-sara', message: 'Commandes site: 3 ligne(s) refusée(s)', count: 4 },
    ],
    // S-15d: the 30-day groups (an example)
    history: [
      { level: 'error', source: 'API', message: 'TypeError: Cannot read properties of undefined (reading "wilaya")', firstAt: ago(95), lastAt: ago(17), count: 9, people: 4, shops: 2, shopList: ['boutique-amine', 'maison-sara'], firstVersion: 'f64961de1a2b', lastVersion: 'f64961de1a2b', isNew: true, cameBack: false },
      // S-15e: a browser error, with where it happened and the steps before it (an example)
      {
        level: 'error',
        source: 'Navigateur · confirmation',
        message: 'Erreur : TypeError: Cannot read properties of null (reading "commune") — assets/index-3f2a.js:1:48213 (agent, téléphone)',
        firstAt: ago(40),
        lastAt: ago(6),
        count: 5,
        people: 2,
        shops: 1,
        shopList: ['boutique-amine'],
        firstVersion: 'f64961de1a2b',
        lastVersion: 'f64961de1a2b',
        isNew: true,
        cameBack: false,
        sample: { page: 'confirmation', device: 'phone', copy: 'site', role: 'agent', at: ago(6), steps: ['Page accueil', 'Lien → confirmation', 'Bouton « Suivante »', 'Bouton dans une ligne', 'Bouton « Changer la wilaya »', 'Bouton « Enregistrer »'] },
      },
      { level: 'error', source: 'Courier sync', message: 'ZR: 401 Unauthorized (token expired)', firstAt: ago(9 * 24 * 60), lastAt: ago(3), count: 212, people: 0, shops: 1, shopList: ['boutique-amine'], firstVersion: '92d289c2a0c1', lastVersion: 'f64961de1a2b', isNew: false, cameBack: true },
      { level: 'warn', source: 'Sheets sync', message: 'Commandes site: 3 ligne(s) refusée(s)', firstAt: ago(21 * 24 * 60), lastAt: ago(48), count: 63, people: 0, shops: 1, shopList: ['maison-sara'], firstVersion: '2df07c3a3b11', lastVersion: 'f64961de1a2b', isNew: false, cameBack: false },
    ],
  };
}

/** The preview's cuts (no server): one of each kind the owner meets. */
function demoCuts(now: number): DoctorCut[] {
  const at = (min: number) => new Date(now - min * 60_000).toISOString();
  const roads = (code: string) => {
    const [edge, cf, direct, net, app] = [...code].map((x) => (x === 'o' ? true : x === 'x' ? false : null));
    return { edge, cf, direct, net, app };
  };
  return [
    { at: at(38), endAt: at(35), shop: 'boutique', isp: 'Mobilis', device: 'phone', page: 'confirmation', roads: roads('xxoox'), verdict: 'isp_cloudflare', via: 'cut' },
    { at: at(190), endAt: null, shop: 'boutique', isp: 'Djezzy', device: 'phone', page: 'suivi', roads: roads('xooox'), verdict: 'isp_pilotix', via: 'door' },
    { at: at(26 * 60), endAt: at(26 * 60 - 4), shop: 'maison-sara', isp: 'Algérie Télécom', device: 'computer', page: 'depot', roads: roads('ooxox'), verdict: 'server', via: 'cut' },
    { at: at(50 * 60), endAt: at(50 * 60 - 2), shop: 'boutique', isp: 'Ooredoo', device: 'phone', page: 'confirmation', roads: roads('xxxxx'), verdict: 'offline', via: 'cut' },
  ];
}

/** S-08a: the database's week (the sharding trigger of docs/scaling.md is read from it). */
function DbWeekFacts({ w }: { w: DbWeek }) {
  const { t } = useTranslation();
  const mb = (x: number) => t('doctor.u.mb', { n: n(Math.round(x)) });
  return (
    <span>
      {t('doctor.f.week')} <b className="ltr">{w.growthMb === null ? '—' : `${w.growthMb >= 0 ? '+' : ''}${mb(w.growthMb)}`}</b> {t('doctor.f.growth')} · <b className="ltr">{w.cacheHit === null ? '—' : `${(Math.floor(w.cacheHit * 1000) / 10).toFixed(1)} %`}</b> {t('doctor.f.hit')} · {t('doctor.f.busiest')}{' '}
      <b className="ltr">{w.busiestCommitsPerS === null ? '—' : `${w.busiestCommitsPerS} ${t('doctor.f.cps')}`}</b>
    </span>
  );
}
