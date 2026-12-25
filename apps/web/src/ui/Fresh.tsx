// « À jour il y a 12 s »: how old the numbers on the screen are (ledger S-10b, docs/late-numbers.md). It counts on by
// itself while the page stays open.
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { dur } from '../lib/format';

/** The time now, again every 5 seconds while the page is seen. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => !document.hidden && setNow(Date.now()), 5000);
    const back = () => !document.hidden && setNow(Date.now());
    document.addEventListener('visibilitychange', back);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', back);
    };
  }, []);
  return now;
}

/** `at`: when it was read, on this device's clock (null: not known, nothing is shown). `words`: other words than « À jour ». */
export function Fresh({ at, words, className = '' }: { at: number | null; words?: { now: string; ago: (d: string) => string }; className?: string }) {
  const { t } = useTranslation();
  const now = useNow();
  if (at === null) return null;
  const ms = Math.max(0, now - at);
  const d = ms < 60_000 ? t('common.fresh.s', { n: Math.floor(ms / 1000) }) : dur(ms);
  const text = ms < 10_000 ? (words?.now ?? t('common.fresh.now')) : words ? words.ago(d) : t('common.fresh.ago', { d });
  return <span className={`px-fresh ${className}`.trim()}>{text}</span>;
}

/**
 * When a team board's numbers were read, on this device's clock. The server's time is kept between the answer's arrival
 * and the longest the server may give the same board again: a phone whose clock is wrong is never shown hours of delay.
 */
export function boardAt(q: { data?: { readAt: string; keptMs: number }; dataUpdatedAt: number; isPlaceholderData: boolean }): number | null {
  if (!q.data || q.isPlaceholderData || !q.dataUpdatedAt) return null;
  const at = Math.min(q.dataUpdatedAt, Math.max(q.dataUpdatedAt - q.data.keptMs, Date.parse(q.data.readAt)));
  // an older server does not say it (an update taken back while the page is open)
  return Number.isFinite(at) ? at : null;
}
