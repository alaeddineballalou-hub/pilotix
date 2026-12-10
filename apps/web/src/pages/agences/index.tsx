// « Agences » and « Marketers » (the store's administrator), two pages that never mix: its confirmation agencies, its
// marketers. The store's code to give to them, finding one by its code, requests both ways, what the store gives each
// one (an agency: tasks and products; a marketer: products, and ad sets to its people in Marketing › Marketer), its
// prices (set by the agency or the marketer: accept new ones or end), its people, the month's numbers and its payment
// requests.
import { AgencyCounts, AgencyLinkInfo, AgencyTask, NO_COUNTS, PartnerKind, PLAN_LIMITS } from '@pilotix/shared';
import { FormEvent, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Out, rpc } from '../../lib/backend';
import { useAction, useRpc } from '../../lib/query';
import { useSession } from '../../lib/session';
import { CopyCode } from '../../ui/CopyCode';
import { Card, Empty, ErrorBox, Field, Icon, Loading } from '../../ui/kit';
import { Modal } from '../../ui/modal';
import { toast } from '../../ui/toast';
import { BillLines, BillsList, CountsLine, CountsRow, EndModal, Lead, LinkStatus, monthLabel, MonthPicker, PriceList, TaskChips, TaskPicker, useTp } from '../agency/parts';
import type { PageProps } from '../registry';
import { ProSearch, ProFindCard } from '../pro';
import '../agency/agency.css';
import { PlanSummary } from '../admin/PlanSummary';

type Home = Out<'partners.home'>;
type Product = Home['products'][number];

const monthNow = () => {
  const d = new Date(Date.now() + 3_600_000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};

/** The page of each kind, and the address of one of them: #/agences/<id>, #/marketers/<id>. */
const PAGE_OF: Record<PartnerKind, string> = { agency: 'agences', marketer: 'marketers' };
const linkHref = (l: { kind: PartnerKind; id: number }) => `#/${PAGE_OF[l.kind]}/${l.id}`;

/** « Agences »: the store's confirmation agencies (#/agences), one of them (#/agences/<id>). */
export function Agences({ sub }: PageProps) {
  const id = sub && /^\d+$/.test(sub) ? Number(sub) : null;
  return id ? <AgencyDetail id={id} kind="agency" /> : <AgencyList kind="agency" />;
}

/** « Marketers »: the marketers running the store's ads (#/marketers), one of them (#/marketers/<id>). */
export function Marketers({ sub }: PageProps) {
  const id = sub && /^\d+$/.test(sub) ? Number(sub) : null;
  if (sub === 'pro') return <ProSearch />;
  return id ? <AgencyDetail id={id} kind="marketer" /> : <AgencyList kind="marketer" />;
}

function AgencyList({ kind }: { kind: PartnerKind }) {
  const { t } = useTranslation();
  const tp = useTp(kind);
  const q = useRpc('partners.home', {});
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  const h = q.data!;
  const mine = h.links.filter((l) => l.kind === kind);
  const received = mine.filter((l) => l.status === 'pending' && l.requestedBy === 'agency');
  const sent = mine.filter((l) => l.status === 'pending' && l.requestedBy === 'store');
  const active = mine.filter((l) => l.status === 'active');
  const past = mine.filter((l) => l.status !== 'pending' && l.status !== 'active');
  return (
    <div className="agx-page">
      <div className="agx-grid">
        <section className="card agx-hero">
          <div className="agx-hero-t">
            <small>{t('agency.store.yourCode')}</small>
            <span className="agx-code">{h.code ? <CopyCode code={h.code} /> : '—'}</span>
            <p className="muted">{tp('store.codeText')}</p>
          </div>
        </section>
        <FindAgency key={kind} kind={kind} products={h.products} links={h.links} />
      </div>
      {kind === 'marketer' && <ProFindCard />}
      {received.length > 0 && (
        <Card title={tp('store.received')} badge={<span className="nav-count nc-a">{received.length}</span>}>
          <div className="agx-links">
            {received.map((l) => (
              <ReceivedFromAgency key={l.id} l={l} products={h.products} links={h.links} />
            ))}
          </div>
        </Card>
      )}
      <Card title={tp('store.agencies')} help={tp('store.agenciesHelp')}>
        {active.length ? (
          <div className="agx-links">
            {active.map((l) => (
              <AgencyCard key={l.id} l={l} c={h.counts[String(l.id)]} products={h.products} />
            ))}
          </div>
        ) : (
          <Empty>{tp('store.none')}</Empty>
        )}
      </Card>
      {sent.length > 0 && (
        <Card title={t('agency.sent')}>
          <div className="agx-links">
            {sent.map((l) => (
              <SentToAgency key={l.id} l={l} products={h.products} />
            ))}
          </div>
        </Card>
      )}
      {past.length > 0 && (
        <details className="card agx-past">
          <summary>
            {t('agency.past')} <span className="muted">({past.length})</span>
          </summary>
          <ul className="agx-past-list">
            {past.map((l) => (
              <li key={l.id}>
                <b>{l.agency.name}</b> <LinkStatus l={l} side="store" />
                {l.status === 'ended' && <a href={linkHref(l)}>{t('agency.seeDetail')}</a>}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

/**
 * What other agencies already have, for one of these tasks: their products (they go to them), or every product.
 * Marketers share products (each one is judged on its own ad sets): nothing is taken.
 */
export function takenBy(links: AgencyLinkInfo[], exceptId: number | null, tasks: AgencyTask[], kind: PartnerKind = 'agency') {
  const map = new Map<number, string>();
  let all: string | null = null;
  if (kind === 'marketer') return { map, all };
  for (const l of links) {
    if (l.kind !== 'agency' || l.status !== 'active' || l.id === exceptId || !l.tasks.some((k) => tasks.includes(k))) continue;
    if (l.products === null) all = l.agency.name;
    else for (const p of l.products) map.set(p, l.agency.name);
  }
  return { map, all };
}

/** « Tous les produits (aussi les nouveaux) » or a choice of products (those of another agency are shown, not offered). */
export function ProductPicker({ products, value, onChange, taken, kind }: { products: Product[]; value: number[] | null; onChange: (v: number[] | null) => void; taken: ReturnType<typeof takenBy>; kind: PartnerKind }) {
  const { t } = useTranslation();
  const tp = useTp(kind);
  const [q, setQ] = useState('');
  // the products still free first, those of another agency after
  const shown = useMemo(
    () => products.filter((p) => !q.trim() || p.name.toLowerCase().includes(q.trim().toLowerCase())).sort((a, b) => Number(taken.map.has(a.id)) - Number(taken.map.has(b.id))),
    [products, q, taken],
  );
  const sel = new Set(value ?? []);
  return (
    <div className="agx-products">
      <label className={`agx-pick-it ${value === null ? 'on' : ''} ${taken.all ? 'agx-taken' : ''}`}>
        <input type="radio" checked={value === null} disabled={!!taken.all} onChange={() => onChange(null)} />
        <Icon name="layers" />
        <span>
          <b>{t('agency.allProducts')}</b>
          <small className="muted">{taken.all ? t('agency.store.allTaken', { name: taken.all }) : tp('allProductsHelp')}</small>
        </span>
      </label>
      <label className={`agx-pick-it ${value !== null ? 'on' : ''}`}>
        <input type="radio" checked={value !== null} onChange={() => onChange(value ?? [])} />
        <Icon name="tag" />
        <span>
          <b>{t('agency.someProducts')}</b>
          <small className="muted">{tp('someProductsHelp')}</small>
        </span>
      </label>
      {value !== null && (
        <div className="agx-plist">
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('agency.searchProduct')} aria-label={t('agency.searchProduct')} />
          <ul className="agx-checks">
            {shown.map((p) => {
              const other = taken.map.get(p.id);
              return (
                <li key={p.id}>
                  <label className={other ? 'agx-taken' : ''}>
                    <input type="checkbox" checked={sel.has(p.id)} disabled={!!other && !sel.has(p.id)} onChange={() => onChange(sel.has(p.id) ? [...sel].filter((x) => x !== p.id) : [...sel, p.id])} />
                    <span>
                      <b>{p.name}</b>
                      {!p.active && <small className="muted">{t('agency.inactive')}</small>}
                    </span>
                    {other && <span className="chip">{t('agency.store.takenBy', { name: other })}</span>}
                  </label>
                </li>
              );
            })}
            {!shown.length && <li className="muted small">{t('common.noResults')}</li>}
          </ul>
          <small className="muted">{t('agency.nChosen', { count: sel.size })}</small>
        </div>
      )}
    </div>
  );
}

/**
 * How an agency gets the seller's orders by itself (the owner's rule, 26 Nov 2026: by channel, not product, nothing to
 * tick — kept on 10 Dec 2026, his « 1 »: shown clearly on its card): the landing pages' orders go to it, the others
 * stay with his own team (routing.ts).
 */
function AutoRule({ l }: { l: AgencyLinkInfo }) {
  const { t } = useTranslation();
  if (l.kind !== 'agency') return null;
  return (
    <p className="agx-auto">
      <Icon name="zap" />
      <span>{t('agency.store.autoRule', { name: l.agency.name })}</span>
    </p>
  );
}

/** The products given to a marketer, in words; an agency's orders (owner's rule, 26 Nov 2026: by channel, not product). */
function ProductsText({ l, products }: { l: AgencyLinkInfo; products: Product[] }) {
  const { t } = useTranslation();
  if (l.kind === 'agency') return <>{t('agency.store.landingOrders')}</>;
  if (l.products === null) return <>{t('agency.allProducts')}</>;
  const names = products.filter((p) => l.products!.includes(p.id)).map((p) => p.name);
  return <>{names.length > 3 ? t('agency.nProducts', { count: names.length }) : names.join(', ') || t('agency.nProducts', { count: l.products.length })}</>;
}

/** « Ajouter une agence » / « Ajouter un marketer »: its code, then what the store gives; its prices are its own. */
function FindAgency({ products, links, kind }: { products: Product[]; links: AgencyLinkInfo[]; kind: PartnerKind }) {
  const { t } = useTranslation();
  const tp = useTp(kind);
  const [code, setCode] = useState('');
  const [found, setFound] = useState<Out<'partners.find'> | null>(null);
  const [tasks, setTasks] = useState<AgencyTask[]>(kind === 'marketer' ? ['marketing'] : ['confirmation']);
  const [chosen, setChosen] = useState<number[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const ask = useAction('partners.request', { success: t('agency.requestSent'), onDone: () => (setFound(null), setCode('')) });
  const find = async (e: FormEvent) => {
    e.preventDefault();
    setErr('');
    setFound(null);
    setBusy(true);
    try {
      setFound(await rpc('partners.find', { code, kind }));
    } catch (x: any) {
      setErr(x?.message ?? t('common.error'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title={tp('store.add')} className="agx-find-card">
      <Lead>{tp('store.addText')}</Lead>
      <form className="agx-find" onSubmit={find}>
        <input dir="ltr" className="agx-code-in" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder={kind === 'marketer' ? 'MK-7K2Q' : 'AG-7K2Q'} aria-label={tp('agencyCode')} maxLength={10} />
        <button className="btn" disabled={busy || code.replace(/[^A-Za-z0-9]/g, '').length < 4}>
          <Icon name="search" /> {busy ? '…' : t('agency.find')}
        </button>
      </form>
      {err && <p className="form-err">{err}</p>}
      {found && (
        <div className="agx-found">
          <div className="agx-found-head">
            <span className={`agx-where-ic ${kind === 'marketer' ? 'mkx-ic' : 'agx-ic'}`}>
              <Icon name={kind === 'marketer' ? 'megaphone' : 'headset'} />
            </span>
            <b>{found.agency.name}</b>
            <span className="chip agx-st agx-st-ok">
              <Icon name="shield" /> {tp('verified')}
            </span>
          </div>
          {found.link ? (
            <p className="agx-note">{found.link.status === 'active' ? tp('store.alreadyActive') : t('agency.alreadyPending')}</p>
          ) : (
            <>
              <div className="agx-sub">
                <b>{t('agency.store.theirPrices')}</b>
                <Lead>{tp('store.theirPricesText')}</Lead>
                {found.agency.priced ? <PriceList p={found.agency.prices} kind={kind} /> : <p className="agx-note warn">{tp('store.noPriceYet')}</p>}
              </div>
              {kind === 'agency' && (
                <Field label={t('agency.store.tasksGiven')}>
                  <TaskPicker value={tasks} onChange={setTasks} />
                </Field>
              )}
              {kind === 'agency' ? (
                // an agency gets the landing pages' orders, every product (routing.ts): nothing to choose
                <p className="agx-note">{t('agency.store.channelRule')}</p>
              ) : (
                <Field label={t('agency.store.productsGiven')}>
                  <ProductPicker products={products} value={chosen} onChange={setChosen} taken={takenBy(links, null, tasks, kind)} kind={kind} />
                </Field>
              )}
              <div className="row agx-actions">
                <button type="button" className="btn" onClick={() => setFound(null)}>
                  {t('common.cancel')}
                </button>
                <button
                  type="button"
                  className="btn primary"
                  disabled={!tasks.length || (kind !== 'agency' && chosen !== null && !chosen.length) || !found.agency.priced || ask.isPending}
                  onClick={() => ask.mutate({ agencyId: found.agency.id, tasks, products: kind === 'agency' ? null : chosen })}
                >
                  <Icon name="send" /> {t('agency.sendRequest')}
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </Card>
  );
}

/** What the store gives an agency: the tasks and products (when it accepts, or later). */
function WorkModal({ l, products, links, accept, onClose }: { l: AgencyLinkInfo; products: Product[]; links: AgencyLinkInfo[]; accept?: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const tp = useTp(l.kind);
  const [tasks, setTasks] = useState<AgencyTask[]>(l.tasks);
  const [chosen, setChosen] = useState<number[] | null>(l.products);
  const [alerts, setAlerts] = useState<AgencyTask[]>(l.agencyAlerts ?? []);
  const agencyAlerts = alerts.filter((task) => tasks.includes(task));
  const done = (r: { problems: string[] }) => {
    r.problems.forEach((p) => toast(p, 'bad', 7000));
    onClose();
  };
  const answer = useAction('partners.answer', { success: t('agency.answered'), onDone: done });
  const work = useAction('partners.setWork', { success: t('agency.store.workSaved'), onDone: done });
  const busy = answer.isPending || work.isPending;
  const ok = tasks.length > 0 && (chosen === null || chosen.length > 0);
  return (
    <Modal
      wide
      title={accept ? t('agency.store.acceptTitle', { name: l.agency.name }) : t('agency.store.workTitle', { name: l.agency.name })}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={!ok || busy}
            onClick={() => (accept ? answer.mutate({ id: l.id, accept: true, tasks, products: chosen, agencyAlerts }) : work.mutate({ id: l.id, tasks, products: chosen, agencyAlerts }))}
          >
            {accept ? t('agency.accept') : t('common.save')}
          </button>
        </>
      }
    >
      {accept && (
        <div className="agx-sub">
          <b>{t('agency.store.theirPrices')}</b>
          <PriceList p={l.prices} kind={l.kind} />
        </div>
      )}
      {l.kind === 'agency' && (
        <Field label={t('agency.store.tasksGiven')}>
          <TaskPicker value={tasks} onChange={setTasks} />
        </Field>
      )}
      {l.kind === 'agency' ? (
        // an agency gets the landing pages' orders, every product (routing.ts): nothing to choose
        <p className="agx-note">{t('agency.store.channelRule')}</p>
      ) : (
        <Field label={t('agency.store.productsGiven')}>
          <ProductPicker products={products} value={chosen} onChange={setChosen} taken={takenBy(links, l.id, tasks, l.kind)} kind={l.kind} />
        </Field>
      )}
      {l.kind === 'agency' && <fieldset className="agx-sub">
        <legend>{t('agency.alerts.toAgency')}</legend>
        {tasks.map((task) => <label key={task} className="row">
          <input type="checkbox" checked={alerts.includes(task)} onChange={() => setAlerts((old) => old.includes(task) ? old.filter((item) => item !== task) : [...old, task])} />
          {t(`agency.task.${task}`)}
        </label>)}
      </fieldset>}
      {!accept && <p className="small muted">{tp('store.workRule')}</p>}
    </Modal>
  );
}

function ReceivedFromAgency({ l, products, links }: { l: AgencyLinkInfo; products: Product[]; links: AgencyLinkInfo[] }) {
  const { t } = useTranslation();
  const tp = useTp(l.kind);
  const [open, setOpen] = useState(false);
  const answer = useAction('partners.answer', { success: t('agency.answered') });
  const offer=useRpc('partners.link',{id:l.id},{enabled:l.kind==='agency'});
  return (
    <article className="agx-link">
      <header>
        <b>{l.agency.name}</b>
        <span className="muted ltr small">{l.agency.code}</span>
        <LinkStatus l={l} side="store" />
      </header>
      <p className="small">{tp('store.agencyAsks')}</p>
      {l.kind === 'agency' && <TaskChips tasks={l.tasks} />}
      <div className="agx-sub">
        <small className="muted">{t('agency.store.theirPrices')}</small>
        <PriceList p={l.prices} compact kind={l.kind} />
      </div>
      {offer.data?.planTerms.filter(p=>p.status==='pending').map(p=><div key={p.id} className="agx-note"><b>Plan inclus : {p.name}</b><PlanSummary plan={p.configuration}/><p>Accepter le contrat accepte ce plan pour les prochaines opérations.</p></div>)}
      {offer.error&&<p className="form-err">{offer.error.message}</p>}
      <div className="row agx-actions">
        <button type="button" className="btn" disabled={answer.isPending} onClick={() => answer.mutate({ id: l.id, accept: false })}>
          {t('agency.refuse')}
        </button>
        <button type="button" className="btn primary" disabled={l.kind==='agency'&&(offer.isLoading||!!offer.error)} onClick={() => setOpen(true)}>
          <Icon name="check" /> {t('agency.accept')}
        </button>
      </div>
      {open && <WorkModal l={l} products={products} links={links} accept onClose={() => setOpen(false)} />}
    </article>
  );
}

function SentToAgency({ l, products }: { l: AgencyLinkInfo; products: Product[] }) {
  const { t } = useTranslation();
  const cancel = useAction('partners.cancel', { success: t('agency.cancelled') });
  return (
    <article className="agx-link">
      <header>
        <b>{l.agency.name}</b>
        <LinkStatus l={l} side="store" />
      </header>
      {l.kind === 'agency' && <TaskChips tasks={l.tasks} />}
      <p className="small muted">
        <ProductsText l={l} products={products} />
      </p>
      <div className="row agx-actions">
        <button type="button" className="btn" disabled={cancel.isPending} onClick={() => cancel.mutate({ id: l.id })}>
          {t('agency.cancelRequest')}
        </button>
      </div>
    </article>
  );
}

function AgencyCard({ l, c, products }: { l: AgencyLinkInfo; c?: AgencyCounts & { total: number }; products: Product[] }) {
  const { t } = useTranslation();
  const tp = useTp(l.kind);
  return (
    <a className="agx-link agx-link-go" href={linkHref(l)}>
      <header>
        <b>{l.agency.name}</b>
        <LinkStatus l={l} side="store" />
        {l.pricesNew && <span className="chip agx-st agx-st-wait">{t('agency.store.newPrices')}</span>}
      </header>
      {l.kind === 'agency' && <TaskChips tasks={l.tasks} />}
      <AutoRule l={l} />
      <p className="small muted">
        {l.kind !== 'agency' && (
          <>
            <ProductsText l={l} products={products} />
            {' · '}
          </>
        )}
        {l.agents.length ? tp('nAgents', { count: l.agents.length }) : tp('store.noAgentYet')}
      </p>
      <CountsLine c={c ?? NO_COUNTS} total={c?.total ?? 0} kind={l.kind} />
      <span className="agx-go">
        {t('agency.seeDetail')} <Icon name="chevr" />
      </span>
    </a>
  );
}

function AgencyDetail({ id, kind }: { id: number; kind: PartnerKind }) {
  const { t, i18n } = useTranslation();
  const max = monthNow();
  const [month, setMonth] = useState(max);
  const q = useRpc('partners.link', { id, month });
  const tp = useTp(kind);
  const home = useRpc('partners.home', {});
  const [modal, setModal] = useState<'work' | 'end' | null>(null);
  const {session}=useSession();
  const [bonusName,setBonusName]=useState('');
  const [bonusEvent,setBonusEvent]=useState<'confirmed'|'delivered'>('delivered');
  const [bonusGoal,setBonusGoal]=useState('100');
  const [bonusAmount,setBonusAmount]=useState('');
  const requestBonus=useAction('partners.requestBonus',{success:'Bonus demandé à l’agence : en attente de sa décision',
    onDone:()=>{setBonusName('');setBonusAmount('')}});
  const yes = useAction('partners.acceptPrices', { success: t('agency.store.pricesAccepted') });
  const decidePlan=useAction('partners.decidePlan',{success:'Réponse enregistrée'});
  const paid = useAction('partners.billPaid', { success: t('agency.store.paidSaved') });
  if (q.isLoading && !q.data) return <Loading />;
  if (q.error) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  const d = q.data!;
  const l = d.link;
  // an agency's link opened on « Marketers » (or the other way): its own page
  if (l.kind !== kind) {
    location.replace(linkHref(l));
    return <Loading />;
  }
  const products = home.data?.products ?? [];
  const live = l.status === 'active';
  const back = `#/${PAGE_OF[l.kind]}`;
  return (
    <div className="agx-page">
      <a className="agx-back" href={back}>
        <Icon name="chevl" /> <BackLabel kind={l.kind} />
      </a>
      <section className="card agx-head">
        <div>
          <h1>{l.agency.name}</h1>
          <div className="row">
            <span className="muted ltr">{l.agency.code}</span>
            <LinkStatus l={l} side="store" />
          </div>
        </div>
      </section>
      {d.planTerms.filter(p=>p.status==='pending').map(p=><section key={p.id} className="card agx-banner"><div><h3>Nouveau plan proposé : {p.name}</h3><p>{p.productName} · Applicable aux prochaines opérations après votre acceptation.</p><PlanSummary plan={p.configuration}/><div className="row agx-actions"><button className="btn" disabled={decidePlan.isPending} onClick={()=>decidePlan.mutate({id,termId:p.id,accept:false})}>Refuser</button><button className="btn primary" disabled={decidePlan.isPending} onClick={()=>decidePlan.mutate({id,termId:p.id,accept:true})}>Accepter le plan</button></div></div></section>)}
      {l.kind==='agency'&&live&&session?.isAdmin&&<section className="card ppm-panel">
        <div className="ppm-row"><div><h2>Demander un bonus à l'agence</h2>
          <p className="muted">Vous proposez l'objectif et le montant. L'agence accepte ou refuse ; si elle accepte, elle choisit séparément le bonus à offrir à son agent.</p>
        </div><span className="ppm-pill">Demande vendeur</span></div>
        <div className="ppm-grid">
          <label className="field"><span className="lab">Nom du bonus</span><input maxLength={PLAN_LIMITS.nameMax} value={bonusName} onChange={e=>setBonusName(e.target.value)} placeholder="Bonus objectif livraison"/></label>
          <label className="field"><span className="lab">Opérations</span>
            <select value={bonusEvent} onChange={e=>setBonusEvent(e.target.value as 'confirmed'|'delivered')}>
              <option value="confirmed">Commandes confirmées</option><option value="delivered">Commandes livrées</option>
            </select></label>
          <label className="field"><span className="lab">Objectif (opérations)</span><input type="number" min={1} max={PLAN_LIMITS.bonusThresholdMax} value={bonusGoal} onChange={e=>setBonusGoal(e.target.value)}/></label>
          <label className="field"><span className="lab">Montant proposé à l'agence (DA)</span><input type="number" min={1} max={PLAN_LIMITS.amountMax} value={bonusAmount} onChange={e=>setBonusAmount(e.target.value)}/></label>
        </div>
        <button className="btn primary" type="button"
          disabled={requestBonus.isPending||!bonusName.trim()||!Number.isSafeInteger(Number(bonusGoal))||Number(bonusGoal)<1||Number(bonusGoal)>PLAN_LIMITS.bonusThresholdMax||!Number.isSafeInteger(Number(bonusAmount))||Number(bonusAmount)<1||Number(bonusAmount)>PLAN_LIMITS.amountMax}
          onClick={()=>requestBonus.mutate({linkId:id,name:bonusName.trim(),trigger:bonusEvent,threshold:Number(bonusGoal),amount:Number(bonusAmount)})}>
          Envoyer la demande de bonus
        </button>
      </section>}
      {l.kind==='agency'&&d.bonusTerms.length>0&&<section className="card ppm-panel">
        <h3>Mes demandes de bonus</h3>
        {d.bonusTerms.map(b=><div className="ppm-bonus-active" key={b.id}>
          <div><b>{b.name}</b><p className="muted small">{b.threshold} commandes {b.trigger==='confirmed'?'confirmées':'livrées'} · {b.amount.toLocaleString('fr-FR')} DA</p></div>
          <span className={'ppm-pill '+(b.status==='accepted'?'clear':'')}>{b.status==='accepted'?'Acceptée':b.status==='pending'?'En attente':b.status==='rejected'?'Refusée':'Historique'}</span>
        </div>)}
      </section>}
      {d.planTerms.some(p=>p.status==='accepted')&&<details className="card"><summary>Historique des plans acceptés</summary>{d.planTerms.filter(p=>p.status==='accepted').map(p=><div key={p.id}><h4>{p.productName} · {p.name} · {p.effectiveAt?new Date(p.effectiveAt).toLocaleString('fr-FR'):''}</h4><PlanSummary plan={p.configuration}/></div>)}</details>}
      {l.pricesNew && live && (
        <section className="card agx-banner" role="status">
          <Icon name="tag" />
          <div>
            <b>{t('agency.store.newPricesTitle', { name: l.agency.name })}</b>
            <p>{t('agency.store.newPricesText')}</p>
            <div className="agx-compare">
              <div>
                <small className="muted">{t('agency.store.nowPrices')}</small>
                <PriceList p={l.prices} compact kind={l.kind} />
              </div>
              <div>
                <small className="muted">{t('agency.store.nextPrices')}</small>
                <PriceList p={l.pricesNew} compact kind={l.kind} />
              </div>
            </div>
            <div className="row agx-actions">
              <button type="button" className="btn" onClick={() => setModal('end')}>
                {t('agency.end')}
              </button>
              <button type="button" className="btn primary" disabled={yes.isPending} onClick={() => yes.mutate({ id })}>
                <Icon name="check" /> {t('agency.store.acceptPrices')}
              </button>
            </div>
          </div>
        </section>
      )}
      <div className="agx-grid">
        <Card
          title={t('agency.store.given')}
          help={tp('store.givenHelp')}
          actions={
            live && (
              <button type="button" className="btn small" onClick={() => setModal('work')}>
                <Icon name="pencil" /> {t('common.edit')}
              </button>
            )
          }
        >
          {l.kind === 'agency' && <TaskChips tasks={l.tasks} />}
          {l.kind === 'agency' ? (
            <AutoRule l={l} />
          ) : (
            <p className="small">
              <ProductsText l={l} products={products} />
            </p>
          )}
        </Card>
        <Card title={t('agency.pricesTitle')} help={tp('store.pricesHelp')}>
          <PriceList p={l.prices} kind={l.kind} />
        </Card>
        <Card
          title={tp('store.theirAgents')}
          help={tp('store.theirAgentsHelp')}
          actions={
            l.kind === 'marketer' &&
            live && (
              <a className="btn small" href="#/marketing/marketer">
                <Icon name="megaphone" /> {t('agency.mk.store.giveAdsets')}
              </a>
            )
          }
        >
          {l.agents.length ? (
            <ul className="agx-people">
              {l.agents.map((a) => (
                <li key={a.profileId}>
                  <Icon name="user" /> {a.name}
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted small">{tp('store.noAgentYet')}</p>
          )}
        </Card>
      </div>
      <Card title={t('agency.monthTitle')} actions={<MonthPicker value={month} max={max} onChange={setMonth} />}>
        <Lead>{tp('store.monthText', { m: monthLabel(month, i18n.language) })}</Lead>
        <CountsRow c={d.counts} total={d.bill.total} kind={l.kind} />
        <BillLines lines={d.bill.lines} total={d.bill.total} kind={l.kind} />
      </Card>
      <Card title={t('agency.payments')} help={tp('store.paymentsHelp')}>
        <BillsList
          bills={d.bills}
          action={(b) =>
            b.status === 'requested' && (
              <button type="button" className="btn small primary" disabled={paid.isPending} onClick={() => paid.mutate({ billId: b.id })}>
                <Icon name="check" /> {t('agency.store.markPaid')}
              </button>
            )
          }
        />
      </Card>
      {live && (
        <section className="card agx-danger">
          <div>
            <b>{t('agency.endTitle')}</b>
            <p className="small muted">{tp('endTextStore')}</p>
          </div>
          <button type="button" className="btn danger" onClick={() => setModal('end')}>
            {t('agency.end')}
          </button>
        </section>
      )}
      {modal === 'work' && <WorkModal l={l} products={products} links={home.data?.links ?? []} onClose={() => setModal(null)} />}
      {modal === 'end' && <EndModal name={l.agency.name} proc="partners.end" id={l.id} back={back} onClose={() => setModal(null)} text={tp('endTextStore')} />}
    </div>
  );
}

/** « Vos agences » / « Vos marketers » (the back link of a partner's page). */
function BackLabel({ kind }: { kind: PartnerKind }) {
  const tp = useTp(kind);
  return <>{tp('store.back')}</>;
}
