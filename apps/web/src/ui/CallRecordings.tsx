// Call recording, step 2 (the owner, 11 Dec 2026): an order's calls, recorded by the agents' phones and sent by the
// Pilotix Android app, to listen to — only the administrator (every call) and a chef d'équipe (his team's); never the
// seller, never the agent (core callrec.forOrder answers only what the person may hear). Kept 30 days. Each listen is
// written down (the administrator sees « Qui a écouté » in Confirmation › Réglages).
// Shown on the order's card (above its history) and at the top of the lists' history tab. In a confirmation agency: its
// own people's calls on that seller's order (only in the agency's space, the owner: « only the agency »).
// Heard here only, never downloaded (12 Dec 2026, the check of the recordings: a copy would leave Pilotix and outlive the
// 30 days): no download in the player, no « Télécharger » link; a kind no browser plays (AMR) says so instead.
import { CALL_MIME, type CallExt } from '@pilotix/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { rpc } from '../lib/backend';
import { when } from '../lib/format';
import { useRpc } from '../lib/query';
import { useScope } from '../lib/seller';
import { isChef, useInAgency, useSession } from '../lib/session';
import { Icon } from './kit';
import { toast } from './toast';
import './callRecordings.css';

/** 102 → « 1:42 » */
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;

/** May this person hear recordings here, and of which seller's order (an agency: the order's seller)? */
export function useRecScope(): { on: boolean; sellerId?: number } {
  const { session } = useSession();
  const scope = useScope();
  const inAgency = useInAgency();
  const may = !!session && (session.isAdmin || isChef(session) || !!session.profile.agencyLead);
  if (!may || scope === 'all') return { on: false };
  if (inAgency) return typeof scope === 'number' ? { on: true, sellerId: scope } : { on: false };
  return { on: true };
}

export function CallRecordings({ orderId, place }: { orderId: number; place: 'card' | 'tab' }) {
  const { t } = useTranslation();
  const scope = useScope();
  const rs = useRecScope();
  const q = useRpc('callrec.forOrder', { orderId, ...(rs.sellerId ? { sellerId: rs.sellerId } : {}) }, { enabled: rs.on, staleTime: 30_000, retry: false });
  const [open, setOpen] = useState<{ id: number; url: string; mime: string } | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const rows = q.data?.rows ?? [];
  if (!rs.on || !rows.length) return null;

  const listen = async (id: number) => {
    if (open?.id === id) return setOpen(null);
    setBusy(id);
    try {
      const r = await rpc('callrec.listen', { id }, scope);
      setOpen({ id, url: r.url, mime: r.mime });
    } catch (e) {
      toast(e instanceof Error ? e.message : t('common.error'), 'bad');
    } finally {
      setBusy(null);
    }
  };
  const playable = (ext: CallExt) => typeof document !== 'undefined' && document.createElement('audio').canPlayType(CALL_MIME[ext]) !== '';

  return (
    <div className={`px-crx px-crx-${place}`}>
      <div className="px-crx-h">
        <Icon name="mic" />
        <b>{t('callrec.title', { count: rows.length })}</b>
        <span className="px-crx-keep">{t('callrec.keep')}</span>
      </div>
      <ul className="px-crx-list">
        {rows.map((r) => {
          const on = open?.id === r.id;
          const can = playable(r.ext);
          return (
            <li key={r.id} className={`px-crx-row${on ? ' on' : ''}${can ? '' : ' mute'}`}>
              {can ? (
                <button type="button" className="px-crx-play" aria-label={t(on ? 'callrec.close' : 'callrec.listen', { name: r.agent })} title={t(on ? 'callrec.close' : 'callrec.listen', { name: r.agent })} disabled={busy !== null} onClick={() => void listen(r.id)}>
                  {busy === r.id ? (
                    <span className="px-crx-wait" />
                  ) : on ? (
                    <Icon name="x" />
                  ) : (
                    <svg className="px-crx-tri" viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M8.5 5.8v12.4c0 .8.9 1.3 1.6.9l9.6-6.2c.6-.4.6-1.4 0-1.8l-9.6-6.2c-.7-.4-1.6.1-1.6.9Z" fill="currentColor" />
                    </svg>
                  )}
                </button>
              ) : (
                <span className="px-crx-play off" aria-hidden="true">
                  <Icon name="mic" />
                </span>
              )}
              <div className="px-crx-what">
                <div className="px-crx-top">
                  <b>{r.agent || t('callrec.someone')}</b>
                  <span className={`px-crx-dir d-${r.dir}`}>
                    <Icon name="phone" />
                    {t(`callrec.dir.${r.dir}`)}
                  </span>
                </div>
                <div className="px-crx-meta">
                  <span className="ltr">{when(r.at)}</span>
                  <span aria-hidden="true">·</span>
                  <span className="ltr">{mmss(r.seconds)}</span>
                  {r.source === 'upload' && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>{t('callrec.byHand')}</span>
                    </>
                  )}
                </div>
                {!can && <div className="px-crx-note">{t('callrec.unplayable', { ext: r.ext.toUpperCase() })}</div>}
                {/* the browser plays it from Pilotix's bucket (a link for 15 minutes), never offers to download it */}
                {on && open && <audio className="px-crx-audio" src={open.url} controls controlsList="nodownload noremoteplayback" autoPlay preload="auto" onContextMenu={(e) => e.preventDefault()} />}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
