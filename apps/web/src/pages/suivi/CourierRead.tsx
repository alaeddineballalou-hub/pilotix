// Suivi: when the delivery companies' statuses were last read (ledger S-10b, docs/late-numbers.md). One line: the company
// read the longest ago, and by name any company not read at all; « ? » says each one.
import { useTranslation } from 'react-i18next';
import { dur } from '../../lib/format';
import { useRpc } from '../../lib/query';
import { Fresh } from '../../ui/Fresh';
import { Help } from '../../ui/kit';

export function CourierRead() {
  const { t } = useTranslation();
  const q = useRpc('delivery.readAge', {}, { refetchInterval: 60_000, retry: false });
  const read = (q.data ?? []).flatMap((c) => (c.seconds === null ? [] : [c.seconds]));
  const unread = (q.data ?? []).filter((c) => c.seconds === null).map((c) => c.company);
  if (!q.data?.length || !q.dataUpdatedAt) return null;
  const each = q.data.map((c) => {
    const when = !c.keys ? t('suivi.read.noKeys') : c.seconds === null ? t('suivi.read.never') : c.seconds < 60 ? t('suivi.read.one0') : t('suivi.read.one', { d: dur(c.seconds * 1000) });
    return `${c.company} : ${when}${c.live ? ` (${t('suivi.read.live')})` : ''}`;
  });
  return (
    <p className="muted small sv-read">
      {read.length > 0 && <Fresh at={q.dataUpdatedAt - Math.max(...read) * 1000} words={{ now: t('suivi.read.now'), ago: (d) => t('suivi.read.ago', { d }) }} />}
      {unread.length > 0 && <b>{t('suivi.read.unread', { list: unread.join(', ') })}</b>}
      <Help text={`${t('suivi.read.help')} ${each.join(' · ')}`} label={t('suivi.read.label')} />
    </p>
  );
}
