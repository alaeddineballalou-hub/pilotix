// Mon profil › Appels (11 Dec 2026, the owner: « A and the app check »): the phone check before Pilotix records the calls.
// In the Pilotix Android app: allow the calls list and the audio files, turn on the phone's automatic call recording, make
// one test call, then « Vérifier »: Pilotix looks for the recording of that call and says whether it can read it (shared
// callrec.ts › phoneVerdict). The result goes to the managers (core callrec.report). An iPhone: never possible, said at
// once. A computer or a phone's browser: the check needs the app. Nothing sent carries a number or a file name.
import { GOOGLE_DIALER, phoneVerdict, type PhoneCheckReason, type PhoneCheckStatus, type PhoneFacts } from '@pilotix/shared';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { askPhone, canSync, checkPhone, checkPlace, iosVersion, openPhoneSettings, openRobotSettings, phoneFacts, phoneLabel } from '../../lib/callRec';
import { syncNow, useCallSync } from '../../lib/callSync';
import { appBridgeKnown, useAppBridge } from '../../lib/appBridge';
import { when as whenOf } from '../../lib/format';
import { useAction, useRpc } from '../../lib/query';
import { Icon, Loading } from '../../ui/kit';
import './calls.css';

type Result = { status: PhoneCheckStatus; reason: PhoneCheckReason | null };

/** The result's box: its colour, title and text, and under them whether it reached the managers (`foot`). */
function ResultBox({ r, foot }: { r: Result; foot: ReactNode }) {
  const { t } = useTranslation();
  const tone = r.status === 'ok' ? 'ok' : 'bad';
  const key = r.status === 'blocked' ? `blocked_${r.reason ?? 'no_recording'}` : r.status;
  return (
    <div className={`px-cr-result t-${tone}`} role="status">
      <Icon name={r.status === 'ok' ? 'checkcircle' : 'xcircle'} />
      <div>
        <b>{t(`profil.rec.res.${key}.t`)}</b>
        <p>{t(`profil.rec.res.${key}.d`)}</p>
        {foot}
      </div>
    </div>
  );
}

/** The last check saved (another day, another phone): one short line, so it never reads as the result of now. */
function LastLine({ r, when }: { r: Result; when: string }) {
  const { t } = useTranslation();
  const tone = r.status === 'ok' ? 'ok' : 'bad';
  return (
    <p className="px-cr-last small">
      <span className="muted">{t('profil.rec.last', { when })}</span>
      <span className={`badge t-${tone}`}>{t(`profil.rec.pill.${r.status}`)}</span>
      {r.status === 'blocked' && r.reason ? <span className="muted">{t(`profil.rec.reason.${r.reason}`)}</span> : null}
    </p>
  );
}

/** One step of the check: done (a tick), or its number and what to do. */
function Step({ n, done, title, children }: { n: number; done: boolean; title: string; children?: ReactNode }) {
  return (
    <li className={`px-cr-step${done ? ' done' : ''}`}>
      <span className="px-cr-n" aria-hidden="true">
        {done ? <Icon name="check" /> : n}
      </span>
      <div className="px-cr-sb">
        <b>{title}</b>
        {children}
      </div>
    </li>
  );
}

/**
 * Where the Pilotix robot stopped (mobile/…/CallRobot.java): its step in words, why, and « Copier le rapport » — what
 * the screen showed (every digit hidden), to paste to Claude, who fixes the robot when Google changes its app.
 */
function RobotStop({ stop }: { stop: { step: string; reason: string; dump?: string | null; at?: number } }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState<boolean | 'show'>(false);
  const text = `Robot Pilotix — étape ${stop.step} (${stop.reason})\n${stop.dump ?? ''}`;
  // the phone refuses the copy: the report shown, to select by hand
  const copy = () => {
    const w = navigator.clipboard?.writeText(text);
    if (!w) return setCopied('show');
    void w.then(() => setCopied(true)).catch(() => setCopied('show'));
  };
  return (
    <div className="px-cr-robot-stop">
      <p className="px-cr-warn small">
        {t('profil.rec.robot.stop', { step: t(`profil.rec.robot.step.${stop.step}`, { defaultValue: stop.step }) })}
        {stop.at ? ` · ${whenOf(new Date(stop.at).toISOString())}` : ''}
      </p>
      <p className="muted small">{stop.reason}</p>
      {stop.dump && (
        <button type="button" className="btn small" onClick={copy}>
          {copied === true ? t('profil.rec.robot.copied') : t('profil.rec.robot.copy')}
        </button>
      )}
      {stop.dump && copied === 'show' && <textarea className="px-cr-robot-dump" readOnly value={text} rows={6} onFocus={(e) => e.currentTarget.select()} />}
    </div>
  );
}

/**
 * Step 2: how the sending of this phone's recordings goes (lib/callSync): off (the administrator did not turn it on),
 * on (how many went today, the last round, its error), or what is missing first (the app to update, the permissions).
 */
function SyncBox({ allowed }: { allowed: boolean }) {
  const { t } = useTranslation();
  const s = useCallSync();
  const [busy, setBusy] = useState(false);
  const ready = canSync();
  const now = async () => {
    setBusy(true);
    try {
      await syncNow();
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={`px-cr-sync${s.state === 'on' && ready && allowed ? ' on' : ''}`}>
      <div className="px-cr-sync-h">
        <Icon name="upload" />
        <b>{t('callrec.sync.t')}</b>
      </div>
      {!ready ? (
        <p className="small">{t('callrec.sync.update')}</p>
      ) : !allowed ? (
        <p className="small">{t('callrec.sync.allow')}</p>
      ) : s.state === 'off' ? (
        <p className="small">{t('callrec.sync.off')}</p>
      ) : (
        <>
          <p className="small">
            <b>{s.state === 'on' ? t('callrec.sync.on', { count: s.sent }) : t('callrec.sync.idle')}</b>
          </p>
          {s.at && <p className="muted small">{t('callrec.sync.last', { when: whenOf(new Date(s.at).toISOString()) })}</p>}
          {s.error && <p className="px-cr-warn small">{t('callrec.sync.err', { msg: s.error })}</p>}
          {s.robot && <RobotStop stop={s.robot} />}
          <div className="row">
            <button type="button" className="btn small" disabled={busy} onClick={() => void now()}>
              {t('callrec.sync.now')}
            </button>
          </div>
        </>
      )}
      <p className="muted small">{t('callrec.sync.how')}</p>
    </div>
  );
}

export function Calls() {
  const { t } = useTranslation();
  // in the app, the first moment: its plugins are asked first (lib/appBridge), then the page knows where it is
  useAppBridge();
  const place = checkPlace();
  const mine = useRpc('callrec.mine', {});
  const report = useAction('callrec.report', { silent: true });
  const [facts, setFacts] = useState<PhoneFacts | null>(null);
  const [busy, setBusy] = useState<'ask' | 'check' | null>(null);
  const [fresh, setFresh] = useState<Result | null>(null);
  const [missing, setMissing] = useState<'call' | null>(null);
  const [broken, setBroken] = useState(false);
  /** the robot's test stopped (a Google « Téléphone » phone): where, why, what the screen showed */
  const [robotStop, setRobotStop] = useState<{ step: string; reason: string; dump?: string | null } | null>(null);

  // in the app: what the phone allows, at once and each time the person comes back (from the phone's settings or a call)
  useEffect(() => {
    if (place !== 'app') return;
    const read = () =>
      phoneFacts()
        .then((f) => (setFacts(f), setBroken(false)))
        .catch(() => setBroken(true));
    void read();
    const back = () => document.visibilityState === 'visible' && void read();
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  }, [place]);

  // what was sent last, to send it again after a failure (« Renvoyer »)
  const sent = useRef<Parameters<typeof report.mutate>[0] | null>(null);
  const sendNow = (p: Parameters<typeof report.mutate>[0]) => {
    sent.current = p;
    report.mutate(p);
  };

  // an iPhone: never possible; said once to the managers, only when no check is saved yet: opening Pilotix on an
  // iPhone never replaces the result of the Android phone the person calls with
  const sentIphone = useRef(false);
  useEffect(() => {
    if (place !== 'iphone' || !mine.data || mine.data.check || sentIphone.current) return;
    sentIphone.current = true;
    sendNow({ status: 'iphone', brand: 'Apple', model: 'iPhone', os: iosVersion() });
    // once the last check is known: the action's object changes on every render, the ref keeps it to one send
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [place, mine.data]);

  /** Under a result: sending · not sent (and « Renvoyer ») · sent · or when it was saved. Never « sent » before it is. */
  const footOf = (savedAt: string | null): ReactNode => {
    if (report.isPending) return <span className="small">{t('profil.rec.sending')}</span>;
    if (report.isError)
      return (
        <span className="px-cr-fail small">
          {t('profil.rec.notSent')}
          {sent.current && (
            <button type="button" className="btn small" onClick={() => sent.current && report.mutate(sent.current)}>
              {t('profil.rec.resend')}
            </button>
          )}
        </span>
      );
    if (report.isSuccess) return <span className="small">{t('profil.rec.sent')}</span>;
    return savedAt ? <span className="small">{t('profil.rec.sentAt', { when: savedAt })}</span> : null;
  };

  const send = (f: PhoneFacts, r: Result) =>
    sendNow({
      status: r.status,
      reason: r.reason,
      brand: f.brand ?? null,
      model: f.model ?? null,
      os: f.android ? `Android ${f.android}` : null,
      dialer: f.dialer ?? null,
      dialerName: f.dialerName ?? null,
      folder: f.recording?.folder ?? null,
      ext: f.recording?.ext ?? null,
    });

  const allow = async () => {
    setBusy('ask');
    try {
      setFacts(await askPhone());
    } catch {
      setBroken(true);
    } finally {
      setBusy(null);
    }
  };

  const verify = async () => {
    setBusy('check');
    setMissing(null);
    setRobotStop(null);
    try {
      // a Google « Téléphone » phone with the robot on: the robot fetches the test call's recording (a few seconds)
      const f = await checkPhone(facts?.dialer === GOOGLE_DIALER && facts.robot === true);
      setFacts(f);
      // the robot stopped: not a result for the managers (it may be the robot's own problem) — where, to try again
      if (f.robotFail && !f.recording) {
        setRobotStop({ ...f.robotFail, dump: f.robotDump ?? null });
        return;
      }
      const v = phoneVerdict(f);
      if ('missing' in v) {
        if (v.missing === 'call') setMissing('call');
        return;
      }
      setFresh(v);
      send(f, v);
    } catch {
      setBroken(true);
    } finally {
      setBusy(null);
    }
  };

  const last = mine.data?.check ?? null;
  const lastLine = last && !fresh ? <LastLine r={last} when={whenOf(last.at)} /> : null;

  if (!appBridgeKnown()) return <Loading />;
  if (place !== 'app') {
    return (
      <section className="card px-pf-card px-cr">
        <h2>{t('profil.rec.title')}</h2>
        <p className="muted">{t('profil.rec.why')}</p>
        {place === 'iphone' ? (
          <ResultBox r={{ status: 'iphone', reason: null }} foot={footOf(last?.status === 'iphone' ? whenOf(last.at) : null)} />
        ) : (
          <div className="px-cr-note">
            <Icon name="phone" />
            <p>{t(`profil.rec.place.${place === 'old-app' ? 'old' : place === 'android-web' ? 'web' : 'pc'}`)}</p>
          </div>
        )}
        {/* on an iPhone, the Android phone's check stays the one the managers see */}
        {(place !== 'iphone' || last?.status !== 'iphone') && lastLine}
      </section>
    );
  }

  if (!facts) return broken ? <p className="muted">{t('profil.rec.broken')}</p> : <Loading />;
  const allowed = facts.calls === 'granted' && facts.audio === 'granted';
  const denied = facts.calls === 'denied' || facts.audio === 'denied';
  const google = facts.dialer === GOOGLE_DIALER;
  /** the app has the Pilotix robot (made after 12 Dec 2026): its facts say whether it is on */
  const robotApp = typeof facts.robot === 'boolean';
  const result = fresh;

  return (
    <section className="card px-pf-card px-cr">
      <h2>{t('profil.rec.title')}</h2>
      <p className="muted">{t('profil.rec.why')}</p>
      {lastLine}
      <ol className="px-cr-steps">
        <Step n={1} done={allowed} title={t('profil.rec.s1.t')}>
          {!allowed && (
            <>
              <p className="muted small">{t(denied ? 'profil.rec.s1.denied' : 'profil.rec.s1.d')}</p>
              <div className="row">
                <button type="button" className="btn primary" disabled={busy !== null} onClick={() => void allow()}>
                  {t('profil.rec.s1.btn')}
                </button>
                {/* Android remembers a « Don't allow »: then only its settings can give it */}
                {denied && (
                  <button type="button" className="btn" onClick={() => void openPhoneSettings().catch(() => setBroken(true))}>
                    {t('profil.rec.s1.settings')}
                  </button>
                )}
              </div>
            </>
          )}
        </Step>
        <Step n={2} done={result?.status === 'ok'} title={t('profil.rec.s2.t')}>
          {google && !robotApp ? (
            <>
              <p className="px-cr-warn small">{t('profil.rec.s2.google', { app: facts.dialerName || t('profil.rec.s2.phoneApp') })}</p>
              <p className="muted small">{t('profil.rec.robot.update')}</p>
            </>
          ) : google ? (
            result?.status !== 'ok' && <p className="muted small">{t('profil.rec.robot.auto')}</p>
          ) : (
            result?.status !== 'ok' && <p className="muted small">{t('profil.rec.s2.d', { app: facts.dialerName || t('profil.rec.s2.phoneApp') })}</p>
          )}
        </Step>
        {/* Google's « Téléphone »: the Pilotix robot takes its recordings (Android's accessibility settings) */}
        {google && robotApp && (
          <Step n={3} done={facts.robot === true} title={t('profil.rec.robot.t')}>
            <p className="muted small">{t('profil.rec.robot.d')}</p>
            {facts.robot ? (
              <p className="small">{t('profil.rec.robot.ready')}</p>
            ) : (
              <>
                <p className="muted small">{t('profil.rec.robot.how')}</p>
                <div className="row">
                  <button type="button" className="btn primary" onClick={() => void openRobotSettings().catch(() => setBroken(true))}>
                    {t('profil.rec.robot.on')}
                  </button>
                  <button type="button" className="btn" onClick={() => void openPhoneSettings().catch(() => setBroken(true))}>
                    {t('profil.rec.robot.appInfo')}
                  </button>
                </div>
                <p className="muted small">{t('profil.rec.robot.restricted')}</p>
              </>
            )}
          </Step>
        )}
        <Step n={google && robotApp ? 4 : 3} done={result?.status === 'ok'} title={t('profil.rec.s3.t')}>
          {result?.status !== 'ok' && <p className="muted small">{t(google && robotApp ? 'profil.rec.robot.test' : 'profil.rec.s3.d')}</p>}
          {missing === 'call' && <p className="px-cr-warn small">{t('profil.rec.s3.noCall')}</p>}
          {robotStop && <RobotStop stop={robotStop} />}
          <button type="button" className={`btn${result?.status === 'ok' ? '' : ' primary'}`} disabled={!allowed || busy !== null} onClick={() => void verify()}>
            {busy === 'check' ? t('profil.rec.s3.checking') : result ? t('profil.rec.s3.again') : t('profil.rec.s3.btn')}
          </button>
        </Step>
      </ol>
      {result && <ResultBox r={result} foot={footOf(null)} />}
      <SyncBox allowed={allowed} />
      {facts.model && (
        <p className="muted small px-cr-phone">
          {phoneLabel(facts.brand, facts.model)}
          {facts.android ? ` · Android ${facts.android}` : ''}
        </p>
      )}
    </section>
  );
}
