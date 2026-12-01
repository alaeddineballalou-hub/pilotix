import { useState } from 'react';
import { useRpc } from '../../lib/query';
import { da, n, pct } from '../../lib/format';
import { CoChip } from '../../ui/CoIcon';
import { ErrorBox, Help, Loading } from '../../ui/kit';
import { DateRange, algToday } from '../confirmation/DateRange';
import type { Kf } from '../confirmation/shared';
import '../confirmation/confirmation.css';
import './deliveryStats.css';

/** sent: left in the period · done: finished in the period (delivered, returned, swapped, other) — each order on the day its status changed */
type Totals = {sent:number;done:number;delivered:number;without:number;with:number;returns:number;exchanges:number;other:number;damage:number;delayMs:number;delayN:number;attempts:number;attemptsN:number};
type Group = 'product'|'company'|'team';
type Choice = {key:string;name:string};
type Row = Record<Group,Choice> & {totals:Totals};
/** « Argent dehors » now: `n` parcels their company has, `da` the money they bring back (company fees left out) */
type OutRow = {product:Choice;company:Choice&{id:number|null;kind:string|null};team:Choice;n:number;da:number};
const coShort=(name:string)=>name.replace(/express|livraison/gi,'').trim().slice(0,3).toUpperCase();
const zero=():Totals=>({sent:0,done:0,delivered:0,without:0,with:0,returns:0,exchanges:0,other:0,damage:0,delayMs:0,delayN:0,attempts:0,attemptsN:0});
function sum(rows:Row[]):Totals {
  const out=zero();for(const row of rows)for(const k of Object.keys(out) as (keyof Totals)[])out[k]+=row.totals[k];return out;
}
const ratio=(a:number,b:number)=>b?a/b:null;
const decimal=(v:number|null,suffix='')=>v===null?'N/D':new Intl.NumberFormat('fr-DZ',{maximumFractionDigits:1,minimumFractionDigits:1}).format(v)+suffix;
const percent=(a:number,b:number)=>b?pct(a/b,1):'—';
function Tile({label,help,value,sub,main=false}:{label:string;help:string;value:string;sub:string;main?:boolean}){
  return <div className={`px-sx-tile${main?' main':''}`}><div className="lb">{label}<Help text={help} label={label}/></div><div className="v ltr">{value}</div><div className="gl">{sub}</div></div>;
}
// Every rate is ÷ the orders finished in the period (the owner's rule, 30 Nov 2026: pending left out = « performance »)
const columns=[
  {k:'sent',label:'Dispatchées',v:(t:Totals)=>t.sent,fmt:(t:Totals)=>n(t.sent)},
  {k:'delivered',label:'Livrées',v:(t:Totals)=>t.delivered,fmt:(t:Totals)=>n(t.delivered)},
  {k:'perf',label:'Performance',v:(t:Totals)=>ratio(t.delivered,t.done),fmt:(t:Totals)=>percent(t.delivered,t.done)},
  {k:'returns',label:'Retours',v:(t:Totals)=>ratio(t.returns,t.done),fmt:(t:Totals)=>percent(t.returns,t.done)},
  {k:'exchange',label:'Échanges',v:(t:Totals)=>ratio(t.exchanges,t.done),fmt:(t:Totals)=>percent(t.exchanges,t.done)},
  {k:'without',label:'Sans intervention',v:(t:Totals)=>ratio(t.without,t.done),fmt:(t:Totals)=>percent(t.without,t.done)},
  {k:'with',label:'Avec intervention',v:(t:Totals)=>ratio(t.with,t.done),fmt:(t:Totals)=>percent(t.with,t.done)},
  {k:'delay',label:'Délai moyen',v:(t:Totals)=>ratio(t.delayMs,t.delayN),fmt:(t:Totals)=>decimal(t.delayN?t.delayMs/t.delayN/86400000:null,' j')},
  {k:'damage',label:'Endommagés signalés',v:(t:Totals)=>ratio(t.damage,t.done),fmt:(t:Totals)=>percent(t.damage,t.done)},
  {k:'attempts',label:'Tentatives moy.',v:(t:Totals)=>ratio(t.attempts,t.attemptsN),fmt:(t:Totals)=>decimal(ratio(t.attempts,t.attemptsN))},
];
const labels:Record<Group,string>={product:'Produit',company:'Société',team:'Équipe'};
const groups:Group[]=['product','company','team'];
export function DeliveryStats({scope}:{scope?:Record<string,unknown>}={}){
  const [kf,setKf]=useState<Kf>({per:'30',basis:'created',from:algToday(),to:algToday(),view:'deliv'});
  const [group,setGroup]=useState<Group>('product');
  const [filters,setFilters]=useState<Record<Group,string>>({product:'',company:'',team:''});
  const [sort,setSort]=useState('sent');
  const [asc,setAsc]=useState(false);
  const q=useRpc('suivi.stats',{...scope,per:kf.per,from:kf.from,to:kf.to},{refetchInterval:120000,placeholderData:undefined});
  const raw:Row[]=q.data?.rows??[];
  // the money: only the seller and the administrator get it (the owner, 1 Dec 2026); anyone else gets null, no section
  const money=Array.isArray(q.data?.out);
  const outRaw:OutRow[]=q.data?.out??[];
  // the filters' choices: what left or finished in the period, and what is on the road now
  const choices=(g:Group)=>[...new Map([...raw,...outRaw].map(r=>[r[g].key,{key:r[g].key,name:r[g].name}])).values()].sort((a,b)=>a.name.localeCompare(b.name));
  const rows=raw.filter(r=>groups.every(g=>!filters[g]||filters[g]===r[g].key));
  const t=sum(rows);
  // « Argent dehors » (the owner's choice 3, 1 Dec 2026): the total now, then each company's part, the biggest first
  const outRows=outRaw.filter(r=>groups.every(g=>!filters[g]||filters[g]===r[g].key));
  const outT=outRows.reduce((s,r)=>({n:s.n+r.n,da:s.da+r.da}),{n:0,da:0});
  const byCo=new Map<string,OutRow['company']&{n:number;da:number}>();
  for(const r of outRows){const old=byCo.get(r.company.key);if(old){old.n+=r.n;old.da+=r.da;}else byCo.set(r.company.key,{...r.company,n:r.n,da:r.da});}
  const cos=[...byCo.values()].sort((a,b)=>b.da-a.da||a.name.localeCompare(b.name));
  const coMax=Math.max(1,...cos.map(c=>c.da));
  const by=new Map<string,{name:string;key:string;rows:Row[]}>();
  for(const r of rows){const x=r[group];const old=by.get(x.key);if(old)old.rows.push(r);else by.set(x.key,{...x,rows:[r]});}
  const col=columns.find(x=>x.k===sort)??columns[0];
  const table=[...by.values()].map(r=>({...r,totals:sum(r.rows)})).sort((a,b)=>{
    const x=col.v(a.totals),y=col.v(b.totals);if(x===null)return y===null?0:1;if(y===null)return -1;
    return (x-y)*(asc?1:-1)||a.name.localeCompare(b.name);
  });
  const parts=[['Sans intervention',t.without,'var(--ok)'],['Avec intervention',t.with,'#3779D6'],['Retours',t.returns,'var(--coral)'],['Échanges',t.exchanges,'#8B5CC7'],['Autres',t.other,'var(--muted)']] as const;
  const count=(v:number,label='commandes')=>n(v)+' '+label;
  const rate=(v:number)=>percent(v,t.done);
  const setPeriod=(p:Pick<Kf,'per'|'from'|'to'>)=>{setKf(v=>({...v,...p}));setFilters({product:'',company:'',team:''});};
  return <section className="card px-st px-cf px-ds"><div className="px-sx">
    <div className="px-sx-fb"><DateRange custom kf={kf} onChange={setPeriod}/>
      {groups.map(g=><select key={g} className="px-sx-pill" aria-label={labels[g]} value={filters[g]} onChange={e=>setFilters(x=>({...x,[g]:e.target.value}))}><option value="">{g==='product'?'Tous les produits':g==='company'?'Toutes les sociétés':'Toutes les équipes'}</option>{choices(g).map(x=><option key={x.key} value={x.key}>{x.name}</option>)}</select>)}
    </div>
    {q.error?<ErrorBox error={q.error} onRetry={()=>q.refetch()}/>:!q.data?<Loading/>:<>
      <div className="px-sx-sec first">Performance générale · {n(t.done)} commandes livrées ou annulées</div>
      <div className="px-liv-grid four">
        <Tile main label="Performance de livraison" help="Commandes livrées ÷ commandes terminées sur la période (livrées, retournées, échangées ou perdues). Chaque commande est comptée le jour où son statut a changé, pas le jour de son envoi." value={rate(t.delivered)} sub={count(t.delivered,'livrées')}/>
        <Tile label="Retours" help="Commandes devenues Annulées sur la période (le jour où le retour a commencé, pas le jour où le colis revient au dépôt) ÷ commandes terminées sur la période." value={rate(t.returns)} sub={count(t.returns)}/>
        <Tile label="Dispatchées" help="Colis partis du dépôt sur la période, comptés le jour de leur départ." value={n(t.sent)} sub="colis partis sur la période"/>
        <Tile label="Échanges" help="Colis swappés vers un autre client ou échangés sur la période (le jour du swap ou de l’échange) ÷ commandes terminées sur la période." value={rate(t.exchanges)} sub={count(t.exchanges)}/>
      </div>
      <div className="px-liv-grid two">
        <Tile label="Sans intervention" help="Livrées sans intervention humaine enregistrée après dispatch ÷ commandes terminées sur la période." value={rate(t.without)} sub={count(t.without,'livrées')}/>
        <Tile label="Avec intervention" help="Livrées après intervention humaine enregistrée ÷ commandes terminées sur la période. Ne prouve pas la causalité." value={rate(t.with)} sub={count(t.with,'livrées')}/>
      </div>
      <div className="px-liv-grid three">
        <Tile label="Délai moyen de livraison" help="Moyenne du délai dispatch → livraison des commandes livrées sur la période, pour les dates disponibles." value={decimal(t.delayN?t.delayMs/t.delayN/86400000:null,' j')} sub="Dispatch → Livraison"/>
        <Tile label="Colis endommagés" help="Dommages signalés dans les réclamations, erreurs ou statuts du transporteur ÷ commandes terminées sur la période. Les dommages non signalés ne sont pas connus." value={rate(t.damage)} sub={count(t.damage,'colis signalés')}/>
        <Tile label="Nombre moyen de tentatives" help="Tentatives échouées enregistrées + livraison réussie, sur les commandes terminées sur la période avec tentative connue. Les données non renseignées peuvent être partielles." value={decimal(ratio(t.attempts,t.attemptsN))} sub={n(t.attemptsN)+' commandes renseignées'}/>
      </div>
      {t.done>0&&<><div className="px-liv-bar" aria-label="Répartition des commandes terminées">{parts.filter(p=>p[1]>0).map(p=><div key={p[0]} title={p[0]+' : '+rate(p[1])} style={{width:(p[1]/t.done*100)+'%',background:p[2]}}/>)}</div>
      <div className="px-liv-legend">{parts.filter(p=>p[1]>0||p[0]!=='Autres').map(p=><span key={p[0]}><i style={{background:p[2]}}/>{p[0]} {rate(p[1])}</span>)}</div></>}
      {money&&<><div className="px-sx-sec">Argent dehors · maintenant</div>
      <div className="px-sx-tile px-liv-out">
        <div className="lb">Total chez les sociétés<Help label="Argent dehors" text="Ce que les sociétés vont vous rendre pour les colis qu’elles ont maintenant : pas encore livrés, pas annulés, alertes comprises. Pour chaque colis : ce que le client paie, moins les frais de livraison de la société. Vos propres livreurs rendent tout, comme dans Caisse. Ne change pas avec la période ; suit les filtres produit, société et équipe."/></div>
        <div className="px-liv-out-top"><span className="v ltr">{da(outT.da)}</span><span className="gl">{outT.n?`${n(outT.n)} colis en route · sans les frais de livraison`:'Aucun colis en route'}</span></div>
        {cos.map(c=><div key={c.key} className="px-liv-out-row">
          <span className="px-liv-out-name"><CoChip companyId={c.id} kind={c.kind} className={`pxs-co k-${c.kind||'other'} px-liv-co`} aria-hidden="true">{coShort(c.name)||'—'}</CoChip><span title={c.name}>{c.name}</span></span>
          <span className="px-liv-out-bar" aria-hidden="true"><i style={{width:(c.da/coMax*100)+'%'}}/></span>
          <b className="ltr">{da(c.da)}</b>
          <small>{n(c.n)} colis</small>
        </div>)}
      </div></>}
      <div className="px-sx-sec row"><span>Statistiques de livraison</span></div>
      <div className="px-sx-fb"><span className="muted small">Regrouper par</span><div className="px-sx-seg">{groups.map(g=><button type="button" key={g} className={group===g?'on':''} onClick={()=>setGroup(g)}>{labels[g]}</button>)}</div>
      <span className="muted small">Trier par</span><select className="px-sx-pill" value={sort} aria-label="Trier par" onChange={e=>setSort(e.target.value)}>{columns.map(c=><option key={c.k} value={c.k}>{c.label}</option>)}</select><button className="btn small" type="button" aria-label={asc?'Tri croissant':'Tri décroissant'} onClick={()=>setAsc(!asc)}>{asc?'↑':'↓'}</button></div>
      <div className="tbl-wrap"><table className="tbl px-ov-tbl px-sx-tbl px-liv-table"><thead><tr><th>{labels[group]}</th>{columns.map(c=><th key={c.k} className="num">{c.label}</th>)}</tr></thead>
      <tbody>{[...table,{key:'total',name:'Total',totals:t}].map(r=><tr key={r.key} className={r.key==='total'?'tot':''}><td data-l={labels[group]}>{r.name}</td>{columns.map(c=><td key={c.k} className="num ltr" data-l={c.label}>{c.fmt(r.totals)}</td>)}</tr>)}</tbody></table></div>
    </>}
  </div></section>;
}
