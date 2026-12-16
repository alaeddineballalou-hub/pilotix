// Control room › Doctor › « La facture du mois » (ledger R-12): what Pilotix costs this month, line by line. The AI lines
// are read by the server; the others are typed here once a month; each line may have a limit (the Doctor warns above it).
// Amounts are typed as « 12.50 » and kept as whole cents in their own currency (USD or DZD), never converted.
import { BILL_CURRENCIES, billFlags } from '@pilotix/shared';
import type { BillCurrency, CostLine, CostMonth } from '@pilotix/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { usePAction, usePRpc } from '../../lib/platform';
import { Card } from '../../ui/kit';
import { toast } from '../../ui/toast';

const K = 'doctor.bill.';

/** « 12.50 », « 12,5 », « 12 » → 1250 cents; '' → null; anything else → undefined (refused). */
export function parseCents(s: string): number | null | undefined {
  const v = s.trim().replace(/\s/g, '');
  if (!v) return null;
  const m = /^(\d{1,8})(?:[.,](\d{1,2}))?$/.exec(v);
  if (!m) return undefined;
  return Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
}

const money = (cents: number | null, cur: BillCurrency) => (cents === null ? '—' : `${(cents / 100).toFixed(2)} ${cur === 'USD' ? '$' : 'DA'}`);
const asText = (cents: number | null) => (cents === null ? '' : (cents / 100).toFixed(2));

export function BillCard() {
  const { t } = useTranslation();
  const q = usePRpc('p.bill.get', {}, { refetchInterval: 60_000 });
  // support staff may not see it (owner and managers only): nothing shown
  if (q.error || !q.data) return null;
  const b = q.data as CostMonth;
  return (
    <Card title={t(K + 'title') + ` · ${b.month}`}>
      <p className="muted small">{t(K + 'help')}</p>
      <table className="dr-jobs">
        <thead>
          <tr>
            <th>{t(K + 'line')}</th>
            <th>{t(K + 'month')}</th>
            <th>{t(K + 'currency')}</th>
            <th>{t(K + 'limit')}</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {b.lines.map((l) => (
            <Row key={l.line} l={l} month={b.month} />
          ))}
        </tbody>
        <tfoot>
          <tr>
            <td>
              <b>{t(K + 'total')}</b>
            </td>
            <td colSpan={4}>
              <b className="ltr">
                {money(b.totals.USD, 'USD')} · {money(b.totals.DZD, 'DZD')}
              </b>
            </td>
          </tr>
          <tr>
            <td>{t(K + 'perShop', { count: b.activeShops })}</td>
            <td colSpan={4} className="ltr">
              {b.activeShops ? `${money(b.perShop.USD, 'USD')} · ${money(b.perShop.DZD, 'DZD')}` : t(K + 'noShop')}
            </td>
          </tr>
        </tfoot>
      </table>
    </Card>
  );
}

function Row({ l, month }: { l: CostLine; month: string }) {
  const { t } = useTranslation();
  const [cost, setCost] = useState(l.source === 'hand' ? asText(l.cents) : '');
  const [limit, setLimit] = useState(asText(l.limitCents));
  const [cur, setCur] = useState<BillCurrency>(l.currency);
  const saveCost = usePAction('p.bill.setCost', { silent: true });
  const saveLimit = usePAction('p.bill.setLimit', { silent: true });
  const read = l.source === 'read';
  const flags = billFlags(l);
  const save = async () => {
    const c = read ? null : parseCents(cost);
    const lim = parseCents(limit);
    if (c === undefined || lim === undefined) return toast(t(K + 'bad'), 'bad');
    try {
      if (!read && (c !== (l.source === 'hand' ? l.cents : null) || cur !== l.currency)) await saveCost.mutateAsync({ month, line: l.line, currency: cur, cents: c });
      if (lim !== l.limitCents || cur !== l.currency) await saveLimit.mutateAsync({ month, line: l.line, currency: read ? 'USD' : cur, cents: lim });
      toast(t(K + 'saved'), 'ok');
    } catch (e) {
      toast((e as Error).message, 'bad');
    }
  };
  const busy = saveCost.isPending || saveLimit.isPending;
  return (
    <tr className={flags.includes('limit') ? 'dr-bad' : flags.includes('double') ? 'dr-warn' : undefined}>
      <td>
        <b>{t(`${K}l.${l.line}`)}</b>
        <br />
        <small className="muted">
          {read ? t(K + 'read') : l.source === 'none' ? t(K + 'none') : l.monthBefore !== null ? t(K + 'before', { n: money(l.monthBefore, l.currency) }) : ''}
          {read && l.week !== null && <> · {t(K + 'week', { now: money(l.week, 'USD'), before: money(l.weekBefore, 'USD') })}</>}
          {flags.includes('limit') && <b> · {t(K + 'over')}</b>}
          {flags.includes('double') && <b> · {t(K + 'doubled')}</b>}
        </small>
      </td>
      <td className="ltr">{read ? money(l.cents, 'USD') : <input style={{ width: "7em" }} inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} placeholder="0.00" aria-label={t(K + 'month')} />}</td>
      <td>
        {read ? (
          'USD'
        ) : (
          <select style={{ width: "7em" }} value={cur} onChange={(e) => setCur(e.target.value as BillCurrency)} aria-label={t(K + 'currency')}>
            {BILL_CURRENCIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        )}
      </td>
      <td className="ltr">
        <input style={{ width: "7em" }} inputMode="decimal" value={limit} onChange={(e) => setLimit(e.target.value)} placeholder="—" aria-label={t(K + 'limit')} />
      </td>
      <td>
        <button type="button" className="btn small" disabled={busy} onClick={() => void save()}>
          {t(K + 'save')}
        </button>
      </td>
    </tr>
  );
}
