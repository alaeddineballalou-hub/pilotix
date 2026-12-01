// Suivi › each tab's own « Statistiques » (the owner, 1 Dec 2026), opened from the chart next to « Réglages »:
// Nouvelles alertes · Alertes en cours · Swap · Commandes sauvées · Réclamation. Counted by the alert's day. Each person
// his own line, a manager his team's, the seller his agents and each agency as one line, an agency's chief by team.
// The money (« Argent sauvé ») only in Commandes sauvées, only for the seller and the agency's chief (server decides).
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSession } from '../../lib/session';
import { useRpc } from '../../lib/query';
import { da, n, pct } from '../../lib/format';
import { CoChip } from '../../ui/CoIcon';
import { ErrorBox, Help, Loading } from '../../ui/kit';
import { DateRange, algToday } from '../confirmation/DateRange';
import type { Kf } from '../confirmation/shared';
import '../confirmation/confirmation.css';
import './deliveryStats.css';
import './tabStats.css';

export type StatsTab = 'alertes_new' | 'alertes_encours' | 'swap' | 'traites' | 'reclamation';
type Nums = {
  received: number; firstMin: number[]; onTime: number; waiting: number; reachedFirst: number; missed: number;
  inProgress: number; forgotten: number; reachedFinal: number; treated: number; decideMin: number[]; relivrer: number; modifier: number; annuler: number; lostInProgress: number;
  swappable: number; swapped: number; swapDelivered: number; swapCancelled: number; swapMissed: number; swapMin: number[];
  saved: number; savedRelivrer: number; savedModifier: number; savedSwap: number; pending: number; failed: number;
};
type Line = { key: string; kind: 'agent' | 'agency' | 'none'; name: string; team: { key: string; name: string } | null; n: Nums };
type ClaimLine = { key: string; name: string; kind: string | null; total: number; open: number; silent48: number; answerMin: number[]; delivered: number; closed: number; reasons: Record<string, number> };
type CourierLine = { key: string; name: string; kind: string | null; min: number[] };
type Money = { total: number; margin: number; returnFees: number; swapNet: number; unknown: number; rate: { shipped: number; delivered: number; saved: number } };

function add(a: Nums, b: Nums): Nums {
  const x: any = {};
  for (const k of Object.keys(a) as (keyof Nums)[]) x[k] = Array.isArray(a[k]) ? [...(a[k] as number[]), ...(b[k] as number[])] : (a[k] as number) + (b[k] as number);
  return x;
}
const median = (v: number[]) => {
  if (!v.length) return null;
  const s = [...v].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
/** minutes, short: 11 min · 3h10 · 2 j */
const dur = (m: number | null) => (m === null ? '—' : m < 60 ? `${Math.round(m)} min` : m < 24 * 60 ? `${Math.floor(m / 60)}h${String(Math.round(m % 60)).padStart(2, '0')}` : `${Math.round(m / 1440)} j`);
const per = (a: number, b: number) => (b ? pct(a / b, 0) : '—');
/** a count with its share: 4 (33%) */
const nPct = (a: number, b: number) => (b ? `${n(a)} (${pct(a / b, 0)})` : n(a));

function Tile({ label, help, value, sub, tone = '' }: { label: string; help: string; value: string; sub?: string; tone?: '' | 'bad' | 'dark' | 'good' | 'warn' }) {
  return (
    <div className={`px-sx-tile pxts-t ${tone}`}>
      <div className="lb">
        {label}
        <Help text={help} label={label} />
      </div>
      <div className="v ltr">{value}</div>
      {sub && <div className="gl">{sub}</div>}
    </div>
  );
}

type Col = { label: string; v: (x: Nums) => string; bad?: (x: Nums) => boolean; phone?: boolean };
const COLS: Record<Exclude<StatsTab, 'reclamation'>, Col[]> = {
  alertes_new: [
    { label: 'Alertes', v: (x) => n(x.received) },
    { label: 'Délai médian', v: (x) => dur(median(x.firstMin)), phone: true },
    { label: 'À temps', v: (x) => per(x.onTime, x.firstMin.length), phone: true },
    { label: 'En attente', v: (x) => n(x.waiting), bad: (x) => x.waiting > 0 },
    { label: 'Joignabilité', v: (x) => per(x.reachedFirst, x.firstMin.length) },
    { label: 'Ratées', v: (x) => n(x.missed), bad: (x) => x.missed > 0, phone: true },
  ],
  alertes_encours: [
    { label: 'Alertes', v: (x) => n(x.received) },
    { label: 'Oubliées', v: (x) => n(x.forgotten), bad: (x) => x.forgotten > 0, phone: true },
    { label: 'Joignab.', v: (x) => per(x.reachedFinal, x.treated) },
    { label: 'Décision', v: (x) => dur(median(x.decideMin)), phone: true },
    { label: 'Relivrer', v: (x) => n(x.relivrer) },
    { label: 'Modifier', v: (x) => n(x.modifier) },
    { label: 'Annulé', v: (x) => nPct(x.annuler, x.treated), phone: true },
    { label: 'Perdues', v: (x) => n(x.lostInProgress), bad: (x) => x.lostInProgress > 0 },
  ],
  swap: [
    { label: 'Swappables', v: (x) => n(x.swappable) },
    { label: 'Swaps', v: (x) => nPct(x.swapped, x.swappable), phone: true },
    { label: 'Livrés', v: (x) => n(x.swapDelivered) },
    { label: 'Annulés', v: (x) => n(x.swapCancelled), phone: true },
    { label: 'Ratés', v: (x) => n(x.swapMissed), bad: (x) => x.swapMissed > 0, phone: true },
    { label: 'Délai', v: (x) => dur(median(x.swapMin)) },
  ],
  traites: [
    { label: 'Alertes', v: (x) => n(x.received) },
    { label: 'Relivrer', v: (x) => n(x.savedRelivrer) },
    { label: 'Modifier', v: (x) => n(x.savedModifier) },
    { label: 'Swap', v: (x) => n(x.savedSwap) },
    { label: 'Sauvées', v: (x) => nPct(x.saved, x.received), phone: true },
    { label: 'En attente', v: (x) => n(x.pending) },
    { label: 'Échecs', v: (x) => n(x.failed), bad: (x) => x.failed > 0, phone: true },
  ],
};

const PERIOD_DEFAULT: Record<StatsTab, Kf['per']> = { alertes_new: 'today', alertes_encours: 'today', swap: '30', traites: '30', reclamation: '30' };

export function SuiviTabStats({ tab, scope }: { tab: StatsTab; /** « Toutes les boutiques »: the boutiques kept */ scope?: Record<string, unknown> }) {
  const { session } = useSession();
  const [kf, setKf] = useState<Kf>({ per: PERIOD_DEFAULT[tab], basis: 'created', from: algToday(), to: algToday(), view: 'deliv' });
  // an agency's chief sees his teams side by side (the owner, 1 Dec 2026); the seller his agents, each agency one line
  const agency = !!session?.profile.agencyId || session?.shop?.kind === 'agency';
  const [by, setBy] = useState<'team' | 'agent'>(agency ? 'team' : 'agent');
  const q = useRpc('suivi.tabStats', { ...scope, tab, per: kf.per, from: kf.from, to: kf.to } as never, { refetchInterval: 120_000 });
  const live = useRpc('suivi.counts', (scope ?? {}) as never, { refetchInterval: 60_000 }).data as Record<string, number> | undefined;
  const D = q.data as unknown as { firstMinutes: number; solveHours: number; lines: Line[]; claims: ClaimLine[] | null; money: Money | null; courier?: CourierLine[] } | undefined;
  return (
    <section className="card px-st px-cf px-ds pxts">
      <div className="px-sx">
        <div className="px-sx-fb">
          <DateRange custom kf={kf} onChange={(p: Pick<Kf, 'per' | 'from' | 'to'>) => setKf((v) => ({ ...v, ...p }))} />
          <span className="muted small pxts-basis">{tab === 'reclamation' ? 'Date de la réclamation' : "Date de l'alerte"}</span>
        </div>
        {q.error ? <ErrorBox error={q.error} onRetry={() => q.refetch()} /> : !D ? <Loading /> : tab === 'reclamation' ? <Claims lines={D.claims ?? []} /> : <Body tab={tab} D={D} live={live} by={by} setBy={setBy} />}
      </div>
    </section>
  );
}

function Body({ tab, D, live, by, setBy }: { tab: Exclude<StatsTab, 'reclamation'>; D: { firstMinutes: number; solveHours: number; lines: Line[]; money: Money | null; courier?: CourierLine[] }; live?: Record<string, number>; by: 'team' | 'agent'; setBy: (v: 'team' | 'agent') => void }) {
  const zero = D.lines[0]?.n ? Object.fromEntries(Object.entries(D.lines[0].n).map(([k, v]) => [k, Array.isArray(v) ? [] : 0])) as unknown as Nums : null;
  const T = zero ? D.lines.reduce((s, l) => add(s, l.n), zero) : null;
  const teams = D.lines.some((l) => l.team);
  // the table: one line per agent (an agency one line), or per team; « Non affectées » last
  const grouped = new Map<string, { key: string; name: string; kind: Line['kind'] | 'team'; n: Nums }>();
  for (const l of D.lines) {
    const g = by === 'team' && l.team ? { key: `t:${l.team.key}`, name: l.team.name, kind: 'team' as const } : { key: l.key, name: l.kind === 'none' ? 'Non affectées' : l.name, kind: l.kind };
    const old = grouped.get(g.key);
    grouped.set(g.key, { ...g, n: old ? add(old.n, l.n) : l.n });
  }
  const rows = [...grouped.values()].sort((a, b) => (a.kind === 'none' ? 1 : b.kind === 'none' ? -1 : b.n.received - a.n.received || a.name.localeCompare(b.name)));
  if (!T) return <div className="empty-box">Aucune alerte sur cette période</div>;
  const cols = COLS[tab];
  return (
    <>
      <Cards tab={tab} T={T} D={D} live={live} />
      {tab === 'alertes_encours' && !!D.courier?.length && (
        <div className="px-sx-tile pxts-courier">
          <div className="lb">
            Délai courier (pas dans le score agent)
            <Help label="Délai courier" text="Le temps du milieu entre la réclamation de « Relivrer » et le colis remis en livraison par la société. C'est la vitesse de la société, pas celle de l'agent." />
          </div>
          <div className="pxts-cr">
            {D.courier.map((c) => {
              const m = median(c.min);
              return (
                <span key={c.key} className={m !== null && m > 24 * 60 ? 'pxts-bad' : ''}>
                  <CoChip companyId={c.key === 'own' ? null : Number(c.key)} kind={c.kind} className={`pxs-co k-${c.kind || 'other'} px-liv-co`} aria-hidden="true">{c.name.slice(0, 3).toUpperCase()}</CoChip>
                  {c.name} · <b className="ltr">{dur(m)}</b>
                </span>
              );
            })}
          </div>
        </div>
      )}
      {tab === 'traites' && T.saved > 0 && (
        <>
          <div className="px-liv-bar" aria-label="Sauvées par">
            {([['Relivrer', T.savedRelivrer, 'var(--px-navy, #1B2A47)'], ['Modifier', T.savedModifier, 'var(--px-orange, #F7A823)'], ['Swap', T.savedSwap, 'var(--ok)']] as const)
              .filter((p) => p[1] > 0)
              .map((p) => <div key={p[0]} title={`${p[0]} : ${p[1]}`} style={{ width: `${(p[1] / T.saved) * 100}%`, background: p[2] }} />)}
          </div>
          <div className="px-liv-legend">
            <span><i style={{ background: 'var(--px-navy, #1B2A47)' }} />Relivrer {n(T.savedRelivrer)}</span>
            <span><i style={{ background: 'var(--px-orange, #F7A823)' }} />Modifier {n(T.savedModifier)}</span>
            <span><i style={{ background: 'var(--ok)' }} />Swap {n(T.savedSwap)}</span>
          </div>
        </>
      )}
      <div className="px-sx-sec row">
        <span>{by === 'team' ? 'Par équipe' : 'Par agent'}</span>
        {teams && (
          <div className="px-sx-seg">
            <button type="button" className={by === 'team' ? 'on' : ''} onClick={() => setBy('team')}>Par équipe</button>
            <button type="button" className={by === 'agent' ? 'on' : ''} onClick={() => setBy('agent')}>Par agent</button>
          </div>
        )}
      </div>
      <div className="tbl-wrap">
        <table className="tbl px-ov-tbl px-sx-tbl pxts-tbl">
          <thead>
            <tr>
              <th>{by === 'team' ? 'Équipe' : 'Agent'}</th>
              {cols.map((c) => <th key={c.label} className={`num${c.phone ? '' : ' pxts-wide'}`}>{c.label}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key} className={r.kind === 'none' ? 'pxts-none' : r.kind === 'agency' ? 'pxts-agency' : ''}>
                <td data-l="">{r.name}{r.kind === 'agency' && <span className="muted small"> (agence)</span>}</td>
                {cols.map((c) => <td key={c.label} className={`num ltr${c.phone ? '' : ' pxts-wide'}${c.bad?.(r.n) ? ' pxts-bad' : ''}`} data-l={c.label}>{c.v(r.n)}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function Cards({ tab, T, D, live }: { tab: Exclude<StatsTab, 'reclamation'>; T: Nums; D: { firstMinutes: number; solveHours: number; money: Money | null }; live?: Record<string, number> }) {
  const called = T.firstMin.length;
  if (tab === 'alertes_new')
    return (
      <div className="px-liv-grid pxts-g6">
        <Tile label="Alertes reçues" help="Colis devenus alerte sur la période (le jour de l'alerte, jamais celui de la commande)." value={n(T.received)} sub="colis annulés" />
        <Tile tone="warn" label="Délai médian" help="Le temps du milieu entre l'arrivée de l'alerte et le premier appel (ou la première action)." value={dur(median(T.firstMin))} sub="1er appel" />
        <Tile label="Appelées à temps" help={`Alertes appelées dans le délai réglé dans Suivi › Réglages (aujourd'hui ${dur(D.firstMinutes)}).`} value={per(T.onTime, called)} sub={`${n(T.onTime)} / ${n(called)} · ${dur(D.firstMinutes)}`} />
        <Tile tone={T.waiting ? 'bad' : ''} label="En attente" help="Alertes de la période que personne n'a encore appelées." value={n(T.waiting)} sub="pas encore appelées" />
        <Tile label="Joignabilité" help="Premiers appels où le client a répondu (pas « Pas de réponse » ni « Occupé »)." value={per(T.reachedFirst, called)} sub="au 1er appel" />
        <Tile tone="dark" label="Alertes ratées" help="Le colis est reparti en retour avant que quelqu'un appelle : on ne peut plus le relivrer." value={n(T.missed)} sub="retour sans appel" />
      </div>
    );
  if (tab === 'alertes_encours')
    return (
      <div className="px-liv-grid pxts-g5">
        <Tile label="En cours" help="Alertes travaillées (au moins un appel) sans décision encore." value={n(live?.alertes_encours ?? T.inProgress)} sub="maintenant" />
        <Tile tone={T.forgotten ? 'bad' : ''} label="Oubliées" help={`Alertes en cours depuis plus de ${D.solveHours} h sans décision.`} value={n(T.forgotten)} sub={`plus de ${D.solveHours} h`} />
        <Tile label="Joignabilité finale" help="Alertes décidées où le client a été joint (pas « Perdu · Injoignable »)." value={per(T.reachedFinal, T.treated)} sub="après toutes les tentatives" />
        <Tile tone="warn" label="Délai de décision" help="Le temps du milieu entre l'alerte et la décision : Relivrer, Modifier ou Annuler." value={dur(median(T.decideMin))} sub="médian" />
        <Tile tone="dark" label="Perdues en cours" help="Alertes travaillées mais reparties en retour avant une décision." value={n(T.lostInProgress)} sub="retour avant action" />
      </div>
    );
  if (tab === 'swap')
    return (
      <div className="px-liv-grid pxts-g6">
        <Tile label="Swappables now" help="Colis que ZR peut encore swapper, maintenant (la liste Suivi › Swap)." value={n(live?.swap ?? 0)} sub={`${n(T.swappable)} sur la période`} />
        <Tile label="Taux de swap" help="Swaps faits ÷ colis swappables de la période (annulés par le client ou injoignables)." value={per(T.swapped, T.swappable)} sub={`${n(T.swapped)} / ${n(T.swappable)}`} />
        <Tile tone="warn" label="Délai de swap" help="Le temps du milieu entre l'annulation et le swap." value={dur(median(T.swapMin))} sub="médian" />
        <Tile label="Swaps livrés" help="Swaps reçus par le nouveau client." value={n(T.swapDelivered)} sub={`${per(T.swapDelivered, T.swapped)} des swaps`} />
        <Tile tone="bad" label="Swaps annulés" help="Swaps faits, mais le nouveau client a annulé aussi." value={n(T.swapCancelled)} sub="nouveau client a annulé" />
        <Tile tone="dark" label="Swaps ratés" help="Colis swappables repartis en retour sans swap." value={n(T.swapMissed)} sub="retournés sans swap" />
      </div>
    );
  const m = D.money;
  const up = m && m.rate.shipped ? m.rate.saved / m.rate.shipped : null;
  return (
    <div className="px-liv-grid pxts-g6">
      <Tile tone="good" label="Commandes sauvées" help="Livrées après Relivrer, Modifier, ou livrées au nouveau client d'un swap." value={n(T.saved)} sub="livrées après action" />
      <Tile label="Taux de sauvetage" help="Commandes sauvées ÷ toutes les alertes de la période." value={per(T.saved, T.received)} sub={`${n(T.saved)} / ${n(T.received)} alertes`} />
      <Tile label="En attente" help="Action faite, colis de nouveau sur la route, pas encore livré." value={n(T.pending)} sub="sur la route" />
      <Tile tone="dark" label="Échecs" help="Action faite, mais le colis a été annulé de nouveau (il va au Swap)." value={n(T.failed)} sub="ré-annulées" />
      {m && up !== null && (
        <Tile tone="good" label="Taux de livraison poussé" help="Le taux de livraison de la période (livrées ÷ terminées, au jour du changement de statut), moins le même taux sans les commandes sauvées par Relivrer et Modifier. Un swap n'en fait pas partie : c'est la commande d'un nouveau client." value={`+${Math.round(up * 1000) / 10} pts`} sub={`${per(m.rate.delivered, m.rate.shipped)} avec · ${per(m.rate.delivered - m.rate.saved, m.rate.shipped)} sans`} />
      )}
      {m && (
        <Tile tone="good" label="Argent sauvé" help="Relivrer et Modifier : marge du produit + frais de retour évités. Swap : frais de retour − frais de swap. Une commande sans frais de retour connu n'est pas comptée." value={da(m.total)} sub={m.unknown ? `${n(m.unknown)} sans frais de retour connu` : 'marge + retour évité'} />
      )}
    </div>
  );
}


function Claims({ lines }: { lines: ClaimLine[] }) {
  const { t, i18n } = useTranslation();
  // the motif's own name (the réclamation's categories); an unknown one as it is
  const why = (k: string) => (i18n.exists(`suivi.rec.reasons.${k}`) ? t(`suivi.rec.reasons.${k}`) : k);
  if (!lines.length) return <div className="empty-box">Aucune réclamation sur cette période</div>;
  const T = lines.reduce((s, l) => ({ ...s, total: s.total + l.total, open: s.open + l.open, silent48: s.silent48 + l.silent48, answerMin: [...s.answerMin, ...l.answerMin], delivered: s.delivered + l.delivered, closed: s.closed + l.closed }), { total: 0, open: 0, silent48: 0, answerMin: [] as number[], delivered: 0, closed: 0 });
  const reasons = new Map<string, number>();
  for (const l of lines) for (const [k, v] of Object.entries(l.reasons)) reasons.set(k, (reasons.get(k) ?? 0) + v);
  const top = [...reasons.entries()].sort((a, b) => b[1] - a[1]);
  const max = Math.max(1, ...top.map((x) => x[1]));
  return (
    <>
      <div className="px-liv-grid four">
        <Tile label="Ouvertes" help="Réclamations de la période sans réponse finale." value={n(T.open)} sub={`${n(T.total)} sur la période`} />
        <Tile tone={T.silent48 ? 'bad' : ''} label="Sans réponse > 48 h" help="Réclamations envoyées il y a plus de 48 h, toujours sans réponse de la société." value={n(T.silent48)} sub="la société ignore" />
        <Tile tone="warn" label="Délai de réponse" help="Le temps du milieu entre l'envoi et la réponse de la société." value={dur(median(T.answerMin))} sub="médian" />
        <Tile tone="good" label="Finies en livré" help="Réclamations terminées dont le colis a été livré." value={per(T.delivered, T.closed)} sub={`${n(T.delivered)} / ${n(T.closed)}`} />
      </div>
      <div className="px-sx-sec">Par société</div>
      <div className="tbl-wrap">
        <table className="tbl px-ov-tbl px-sx-tbl pxts-tbl">
          <thead>
            <tr><th>Société</th><th className="num pxts-wide">Réclamations</th><th className="num pxts-wide">Ouvertes</th><th className="num pxts-wide">&gt; 48 h</th><th className="num">Délai</th><th className="num">Finies en livré</th></tr>
          </thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.key}>
                <td><CoChip companyId={l.key === 'own' ? null : Number(l.key)} kind={l.kind} className={`pxs-co k-${l.kind || 'other'} px-liv-co`} aria-hidden="true">{l.name.slice(0, 3).toUpperCase()}</CoChip> {l.name}</td>
                <td className="num ltr pxts-wide">{n(l.total)}</td>
                <td className="num ltr pxts-wide">{n(l.open)}</td>
                <td className={`num ltr pxts-wide${l.silent48 ? ' pxts-bad' : ''}`}>{n(l.silent48)}</td>
                <td className="num ltr">{dur(median(l.answerMin))}</td>
                <td className="num ltr">{per(l.delivered, l.closed)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {top.length > 0 && (
        <>
          <div className="px-sx-sec">Top motifs</div>
          <div className="px-sx-tile pxts-motifs">
            {top.slice(0, 6).map(([k, v]) => (
              <div key={k} className="pxts-mo">
                <span>{why(k)}</span>
                <i style={{ width: `${(v / max) * 100}%` }} />
                <b className="ltr">{n(v)}</b>
              </div>
            ))}
          </div>
        </>
      )}
    </>
  );
}
