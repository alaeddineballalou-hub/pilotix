// Payment plans workspace for the Confirmation Agency. Templates, bonuses and assignments are separate.
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { agentPlanTask, type AgentPlanTask, DEFAULT_MANAGEMENT_PLAN, expandRoles, PAY_TASK_ROLE, PAY_TASKS_DELIVERED_ONLY, type PayTask, PLAN_LIMITS, planPriceBrackets, simulateManagementPlan, type ManagementPlanConfig, type Role, validatePriceBrackets } from '@pilotix/shared';
import { useAction, useRpc } from '../../lib/query';
import { rpc } from '../../lib/backend';
import { BillLines } from '../agency/parts';
import { PlanSummary } from './PlanSummary';
import { PlanApply, type PlanApplyChoice } from './PlanApply';
import pilotixLogo from '../../assets/logo-dark.svg';

type Kind='billing'|'agent';
type Tab=Kind|'bonus'|'assignment';
type Plan={id:number;kind:Kind;name:string;configuration:ManagementPlanConfig;active:boolean};
type TargetKind='seller'|'agent';
const currency=(n:number)=>Math.round(n).toLocaleString('fr-FR')+' DA';
const nn=(v:string)=>Math.max(0,Number(v)||0);
const int=(v:string)=>Math.floor(nn(v));
const copy=<T,>(x:T):T=>structuredClone(x);
const MODES=[['fixed','Salaire + Prime fixe'],['percent','Salaire + Prime en pourcentage'],['tier','Système de paliers de prix'],['none','Salaire fixe']] as const;
/** The agency's jobs that have their own pay (the owner, 9 Dec 2026: a plan for each role), with what counts for each. */
const TASKS:readonly [AgentPlanTask,string,string][]=[
  ['directeur','Directeur','Chaque commande livrée de l’agence, chez tous les vendeurs.'],
  ['client_manager','Client manager','Chaque commande livrée de l’agence chez son client.'],
  ['superviseur','Agent superviseur','Chaque commande livrée de son équipe (pas les siennes : elles comptent dans ses autres plans).'],
  ['confirmation','Agent confirmation','Chaque commande qu’il a confirmée.'],
  ['suivi','Agent suivi','Chaque commande livrée qu’il a suivie.'],
  ['sav','Agent SAV','Chaque commande sauvée par lui (Relivrer ou swap), une fois livrée.'],
  ['reclamation','Agent réclamation','Chaque commande sauvée par lui (Relivrer ou swap), une fois livrée.'],
];
const taskName=(k:AgentPlanTask)=>TASKS.find(x=>x[0]===k)?.[1]??k;
/** Paid on delivered orders only, no choice of moment, no upsell (all but confirmation and superviseur). */
const deliveredOnly=(k:AgentPlanTask)=>(PAY_TASKS_DELIVERED_ONLY as readonly string[]).includes(k);
/** How a person is paid (the owner's 5 choices, 9 Dec 2026): each one is a method, with or without the monthly salary. */
type Way='salary'|'per'|'percent'|'tier'|'mix'|'profit';
const WAYS:readonly [Way,string,string][]=[['salary','Salaire fixe','le même chaque mois'],['per','Par commande','DA pour chacune'],['percent','Pourcentage','% du prix'],['tier','Paliers de prix','produit plus cher, plus de DA'],['mix','Fixe + commande','les deux ensemble'],['profit','Fixe + % bénéfice','bénéfice net du mois']];
/** « Fixe + % bénéfice »: the Directeur's plan only (the owner, 9 Dec 2026: « salaire + 30 % from net profit after all charge »). */
const waysFor=(task:AgentPlanTask|null)=>WAYS.filter(([w])=>w!=='profit'||task==='directeur');
const wayOf=(c:ManagementPlanConfig):Way=>(c.profitRate??0)>0?'profit':c.method==='none'?'salary':c.method==='percent'?'percent':c.method==='tier'?'tier':c.monthly>0?'mix':'per';
const wayPatch=(w:Way,c:ManagementPlanConfig):Partial<ManagementPlanConfig>=>w==='profit'?{method:'none',rate:0,profitRate:c.profitRate||30}:{profitRate:0,...(w==='salary'?{method:'none',rate:0}:w==='per'?{method:'fixed',monthly:0}:w==='mix'?{method:'fixed'}:{method:w})};
const UPS=[['double','Double confirmation'],['qty','QTY — Quantité supplémentaire'],['percent','Pourcentage du prix unitaire'],['fixed','Montant fixe']] as const;
const blankPlan=(kind:Kind):ManagementPlanConfig=>({...copy(DEFAULT_MANAGEMENT_PLAN),...(kind==='agent'?{agentTask:'confirmation' as const}:{}),bonus:{enabled:false,threshold:100,amount:0},upsell:{enabled:false,method:'double',rate:0,trigger:'delivered',ruleVersion:2}});
const editable=(p:ManagementPlanConfig):ManagementPlanConfig=>({...copy(p),ranges:copy(planPriceBrackets(p)),bonus:{...p.bonus,enabled:false},upsell:{...p.upsell,method:p.upsell.method==='qty'?'qty':p.upsell.method,trigger:'delivered',ruleVersion:2}});
const ym=()=>{const d=new Date(Date.now()+3600000);return d.getUTCFullYear()+'-'+String(d.getUTCMonth()+1).padStart(2,'0')};

/**
 * `only`: the tabs shown (Utilisateurs › Affectations: the agents' assignments; Facturation › Plans: the plans, the
 * bonuses and the sellers' plans); `bare`: no big header (inside another page); `noPayroll`: the agents' pay is in
 * Facturation › Agents; `assign`: which assignments (agents or sellers).
 */
export function AgencyPaymentPlans({initialKind='billing',only,bare=false,noPayroll=false,assign:assignOnly}:{initialKind?:Tab;only?:Tab[];bare?:boolean;noPayroll?:boolean;assign?:TargetKind}) {
  const { t }=useTranslation();
  const [tab,setTab]=useState<Tab>(initialKind);
  const q=useRpc('management.plans',{});
  // Pilotix makes one plan for each open job that has none (management.rolePlans), then the list shows it
  const agentTab=!only||only.includes('agent');
  // (once the list is loaded: asked while it loads, the same question would get the old answer)
  const refetchPlans=q.refetch;
  const listed=q.isSuccess&&!q.isFetching;
  const madeOnce=useRef(false);
  useEffect(()=>{if(!agentTab||!listed||madeOnce.current)return;madeOnce.current=true;rpc('management.rolePlans',{}).then(r=>{if(r.made)void refetchPlans()}).catch(()=>0)},[agentTab,listed,refetchPlans]);
  const bq=useRpc('management.bonuses',{});
  const contracts=useRpc('management.billingTargets',{});
  const users=useRpc('users.list',{activeOnly:true});
  const [month,setMonth]=useState(ym);
  const payroll=useRpc('management.payroll',{month},{enabled:!noPayroll&&(!only||only.includes('agent'))});
  const save=useAction('management.planSave',{success:r=>'people' in r&&typeof r.people==='number'&&r.people>0?t('paie.apply.saved',{count:r.people}):'Plan enregistré'});
  const clone=useAction('management.planClone',{success:'Plan dupliqué'});
  const remove=useAction('management.planDelete',{success:r=>r.archived?'Plan archivé pour conserver les historiques':'Plan supprimé'});
  const assign=useAction('management.planAssign',{success:'Plan agent affecté'});
  const propose=useAction('management.billingPropose',{success:'Proposition envoyée au vendeur'});
  const close=useAction('management.payrollClose',{success:'Paie clôturée'});
  const respondBonus=useAction('management.bonusRespond',{success:'Réponse envoyée au vendeur'});
  const offerBonus=useAction('management.bonusOfferAgent',{success:'Prime proposée à l’agent : visible dans Mes bonus'});
  const [editing,setEditing]=useState<{id:number|null;kind:Kind;name:string;configuration:ManagementPlanConfig}|null>(null);
  const [bonusOfferValues,setBonusOfferValues]=useState<Record<number,{agentId:string;amount:string}>>({});
  const [assignmentKind,setAssignmentKind]=useState<TargetKind>(assignOnly??'seller');
  const [error,setError]=useState('');
  // the box picked (« Fixe + commande » with a salary still at 0 reads as « Par commande » from the plan alone)
  const [wayPick,setWayPick]=useState<Way|null>(null);
  const plans=(q.data?.plans??[]).filter(p=>p.active) as Plan[];
  const selectedPlan=editing?plans.find(p=>p.id===editing.id):undefined;
  // « Affecté »: in use, never deleted · locked: an active contract's, duplicated to change · held: given to people in
  // Paie, its new prices ask from when and for whom (PlanApply, Paie step 1)
  const blockedIds=q.data?.blockedPlanIds??[];
  const lockedIds=q.data?.lockedPlanIds??blockedIds;
  const planLinked=!!selectedPlan && lockedIds.includes(selectedPlan.id);
  const planInUse=!!selectedPlan && blockedIds.includes(selectedPlan.id);
  const planHeld=!!selectedPlan && !planLinked && (q.data?.heldPlanIds??[]).includes(selectedPlan.id);
  const [applyOpen,setApplyOpen]=useState(false);
  const planHistorical=!!selectedPlan && (q.data?.historicPlanIds??[]).includes(selectedPlan.id);
  const requests=bq.data?.requests??[];
  const offers=bq.data?.offers??[];
  const planError=editing?getPlanError(editing.configuration,editing.name):'';
  const canEdit=!!editing&&!planLinked;
  const suiviPlan=editing?.kind==='agent'&&deliveredOnly(agentPlanTask(editing.configuration));
  const planTask=editing?.kind==='agent'?agentPlanTask(editing.configuration):null;
  const legacyReadOnly=!!planLinked&&!!selectedPlan&&selectedPlan.configuration.upsell.ruleVersion!==2;
  const patch=(change:Partial<ManagementPlanConfig>)=>{
    setEditing(p=>p?{...p,configuration:{...p.configuration,...change}}:p);setError('');
  };
  const selectPlan=(p:Plan)=>{const linked=lockedIds.includes(p.id);const config=p.kind==='agent'?{...p.configuration,agentTask:agentPlanTask(p.configuration)}:p.configuration;setEditing({id:p.id,kind:p.kind,name:p.name,configuration:linked?copy(config):editable(config)});setWayPick(null);setError('')};
  const newPlan=(kind:Kind)=>{setEditing({id:null,kind,name:'Nouveau plan',configuration:blankPlan(kind)});setWayPick(null);setError('')};
  const saveCurrent=()=>{if(!editing||planError||planLinked)return;if(planHeld&&editing.id){setApplyOpen(true);return}save.mutate({...(editing.id?{id:editing.id}:{}),kind:editing.kind,name:editing.name,configuration:editing.configuration},{onSuccess:r=>setEditing(p=>p?{...p,id:r.id}:p)})};
  const applyCurrent=(apply:PlanApplyChoice)=>{if(!editing?.id)return;save.mutate({id:editing.id,kind:editing.kind,name:editing.name,configuration:editing.configuration,apply},{onSuccess:()=>setApplyOpen(false)})};
  const removeCurrent=()=>{if(!editing?.id||planInUse)return;if(!confirm(planHistorical?'Archiver cette tarification de l’ancien contrat ? L’historique sera conservé.':'Supprimer cette tarification non affectée ?'))return;remove.mutate({id:editing.id},{onSuccess:()=>setEditing(null)})};
  useEffect(()=>{setEditing(null);setError('');setApplyOpen(false)},[tab]);
  const agentRows=(users.data??[]).filter(u=>u.roles.some(r=>['confirmation','suivi','agent_manager'].includes(r)));
  return <div className="ppm agx-page">
    {!bare&&<header className="ppm-head">
      <div className="ppm-brand"><img src={pilotixLogo} alt="Pilotix" className="ppm-real-logo"/><div><b>Plans de paiement</b><small>Confirmation Agency · Management</small></div></div>
      <span className="ppm-live">Pilotix</span>
    </header>}
    {(!only||only.length>1)&&<nav className="ppm-tabs" aria-label="Plans de paiement">
      {([['billing','Plans vendeurs'],['agent','Plans des agents'],['bonus','Bonus'],['assignment',assignOnly==='seller'?'Plan de chaque vendeur':'Affectations']] as const).filter(([id])=>!only||only.includes(id)).map(([id,label])=>
        <button key={id} type="button" className={'ppm-tab '+(tab===id?'on':'')} onClick={()=>setTab(id)}>{label}</button>)}
    </nav>}
    {(tab==='billing'||tab==='agent')&&<>
      <section className="card ppm-panel">
        <div className="ppm-row"><div><h2>{tab==='billing'?'Plans vendeurs':'Plans des agents'}</h2><p className="muted">{tab==='billing'?'Tarifs facturés aux contrats vendeurs':'Salaire et primes de votre équipe'}</p></div>
          <button type="button" className="btn primary" onClick={()=>newPlan(tab)}>+ Nouveau plan</button></div>
        {q.isLoading?<p>Chargement…</p>:q.error?<p className="form-err">{q.error.message}</p>:
          <div className="ppm-cards">{plans.filter(p=>p.kind===tab).map(p=>
            <button key={p.id} type="button" className={'ppm-plan-card '+(editing?.id===p.id?'on':'')} onClick={()=>selectPlan(p)}>
              <b>{p.name}</b>{p.kind==='agent'&&<small>{taskName(agentPlanTask(p.configuration))}</small>}<small>{p.kind==='agent'?WAYS.find(w=>w[0]===wayOf(p.configuration))?.[1]:MODES.find(m=>m[0]===p.configuration.method)?.[1]}</small>
              {blockedIds.includes(p.id)?
                <span className="ppm-pill">Affecté</span>:(q.data?.historicPlanIds??[]).includes(p.id)?
                <span className="ppm-pill clear">Ancien contrat</span>:<span className="ppm-pill clear">Libre</span>}
            </button>)}</div>}
      </section>
      {editing&&editing.kind===tab&&<section className="card ppm-panel">
        <div className="ppm-row"><h2>{editing.id?'Configuration du plan':'Nouveau plan'}</h2>{planLinked?<span className="ppm-pill">🔒 Plan affecté</span>:planHeld&&<span className="ppm-pill">Affecté</span>}</div>
        {planLinked&&<p className="agx-note">Ce plan est lié à un vendeur actif ou à un agent. Dupliquez-le pour modifier les tarifs.</p>}
        {planHeld&&<p className="agx-note">{t('paie.apply.held')}</p>}
        {!planLinked&&planHistorical&&<p className="agx-note">Ancien contrat : la tarification peut être archivée ; les factures passées restent intactes.</p>}
        {legacyReadOnly&&selectedPlan&&<div className="agx-note"><b>Conditions historiques acceptées (non modifiables)</b><PlanSummary plan={selectedPlan.configuration}/></div>}
        <div className="ppm-grid">
          <label className="field"><span className="lab">Nom du plan</span><input disabled={!canEdit} maxLength={PLAN_LIMITS.nameMax} value={editing.name} onChange={e=>setEditing(p=>p?{...p,name:e.target.value}:p)}/></label>
          {tab==='agent'&&<label className="field"><span className="lab">Rôle payé</span><select disabled={!canEdit||planHeld} title={planHeld?t('paie.apply.sameJob'):undefined} value={agentPlanTask(editing.configuration)} onChange={e=>{
            const task=e.target.value as AgentPlanTask;
            patch({agentTask:task,...(task!=='directeur'?{profitRate:0}:{}),...(deliveredOnly(task)||task==='superviseur'?{trigger:'delivered'}:{}),...(deliveredOnly(task)?{upsell:{...editing.configuration.upsell,enabled:false,rate:0,trigger:'delivered',ruleVersion:2}}:{})});
          }}>{TASKS.map(([k,label])=><option key={k} value={k}>{label}</option>)}</select></label>}
          {tab==='agent'&&planTask&&<p className="agx-note">Ce qui compte : {TASKS.find(x=>x[0]===planTask)?.[2]}</p>}
          {/* D24 A: a shop's dépôt agents are paid by its Caisse › Paie (`core/modules/pay.ts`), never by an agency plan */}
          {tab==='agent'&&<p className="agx-note">{t('admin.agentPlanDepot')}</p>}
          {tab==='agent'?<div className="field ppm-ways"><span className="lab">Comment est-il payé ?</span>
            <div className="ppm-way-grid" role="radiogroup" aria-label="Comment est-il payé ?">{waysFor(planTask).map(([w,label,hint])=>
              <button key={w} type="button" role="radio" aria-checked={(wayPick??wayOf(editing.configuration))===w} disabled={!canEdit} className={'ppm-way '+((wayPick??wayOf(editing.configuration))===w?'on':'')} onClick={()=>{setWayPick(w);patch(wayPatch(w,editing.configuration))}}><b>{label}</b><small>{hint}</small></button>)}</div>
          </div>:<label className="field"><span className="lab">Mode de calcul</span><select disabled={!canEdit} value={editing.configuration.method} onChange={e=>patch({method:e.target.value as ManagementPlanConfig['method']})}>
            {MODES.map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>}
          {editing.configuration.method!=='none'&&!suiviPlan&&planTask!=='superviseur'&&<label className="field"><span className="lab">Commission principale déclenchée</span><select disabled={!canEdit} value={editing.configuration.trigger} onChange={e=>patch({trigger:e.target.value as 'confirmed'|'delivered'})}>
            <option value="confirmed">Commande confirmée</option><option value="delivered">Commande livrée</option></select></label>}
          {(suiviPlan||planTask==='superviseur')&&editing.configuration.method!=='none'&&<p className="agx-note">Payé quand la commande est livrée.</p>}
          {(editing.configuration.method==='fixed'||editing.configuration.method==='percent')&&<label className="field"><span className="lab">{editing.configuration.method==='fixed'?(suiviPlan?'Prime fixe / commande livrée (DA)':'Prime fixe / opération (DA)'):'Prime (% du prix unitaire produit)'}</span>
            <input disabled={!canEdit} type="number" min={0} max={editing.configuration.method==='percent'?PLAN_LIMITS.percentMax:PLAN_LIMITS.amountMax} value={editing.configuration.rate} onChange={e=>patch({rate:nn(e.target.value)})}/></label>}
          {(tab!=='agent'||(wayPick??wayOf(editing.configuration))!=='per')&&<label className="field"><span className="lab">{tab==='agent'?'Salaire fixe mensuel (DA)':'Forfait mensuel vendeur (DA)'}</span>
            <input disabled={!canEdit} type="number" min={0} value={editing.configuration.monthly} onChange={e=>patch({monthly:nn(e.target.value)})}/></label>}
          {tab==='agent'&&(wayPick??wayOf(editing.configuration))==='profit'&&<label className="field"><span className="lab">% du bénéfice net du mois</span>
            <input disabled={!canEdit} type="number" min={1} max={100} value={editing.configuration.profitRate??0} onChange={e=>patch({profitRate:Math.min(100,nn(e.target.value))})}/>
            <small className="agx-note">Bénéfice net = reçu des vendeurs − paie de l’équipe − primes − charges du mois ; une perte passe au mois suivant. Détail dans Paie et tarifs › Charges.</small></label>}
        </div>
        {editing.configuration.method==='tier'&&<div className="ppm-section">
          <div className="ppm-row"><h3>Système de paliers de prix</h3><small>{planPriceBrackets(editing.configuration).length} paliers</small></div>
          <p className="muted">Limites modifiables · aucun trou ni chevauchement · dernier palier illimité. Le calcul utilise le prix unitaire du produit, jamais le total de la commande.</p>
          {planPriceBrackets(editing.configuration).map((t,i,all)=><div key={i} className="ppm-tier">
            <div className="ppm-row"><b>Palier {i+1}</b><button className="btn small" type="button" disabled={!canEdit||all.length===1} onClick={()=>patch({ranges:removeRange(all,i)})}>Supprimer</button></div>
            <div className="ppm-tier-grid">
              <label className="field"><span className="lab">De (DA)</span><input type="number" min={0} step={1} disabled={!canEdit||i===0} value={t.from} onChange={e=>patch({ranges:changeBound(all,i,'from',int(e.target.value))})}/></label>
              <label className="field"><span className="lab">À (DA)</span>{i===all.length-1?<span className="ppm-infinity">∞</span>:<input type="number" min={t.from} step={1} disabled={!canEdit} value={t.to??''} onChange={e=>patch({ranges:changeBound(all,i,'to',int(e.target.value))})}/>}</label>
              <label className="field"><span className="lab">Prime (DA)</span><input type="number" min={0} disabled={!canEdit} value={t.amount} onChange={e=>patch({ranges:all.map((x,j)=>j===i?{...x,amount:nn(e.target.value)}:x)})}/></label>
            </div>
          </div>)}
          <button type="button" className="btn ppm-add" disabled={!canEdit||planPriceBrackets(editing.configuration).length>=PLAN_LIMITS.rangesMax} onClick={()=>patch({ranges:addRange(planPriceBrackets(editing.configuration))})}>+ Ajouter un palier</button>
        </div>}
        {!suiviPlan&&<div className="ppm-section">
          <div className="ppm-row"><h3>Prime Upsell</h3><span className="ppm-pill">{legacyReadOnly?'Conditions historiques':'Livrée uniquement'}</span></div>
          <label className="ppm-toggle"><input type="checkbox" disabled={!canEdit} checked={editing.configuration.upsell.enabled} onChange={e=>patch({upsell:{...editing.configuration.upsell,enabled:e.target.checked,trigger:'delivered',ruleVersion:2}})}/> Activer la prime Upsell</label>
          {editing.configuration.upsell.enabled&&<>
            <div className="ppm-up-modes">{UPS.map(([value,label])=>
              <label key={value} className={'ppm-up-mode '+(editing.configuration.upsell.method===value?'on':'')}>
                <input type="radio" name="ppm-upsell" disabled={!canEdit} checked={editing.configuration.upsell.method===value} onChange={()=>patch({upsell:{...editing.configuration.upsell,method:value,trigger:'delivered',ruleVersion:2}})}/><span>{legacyReadOnly&&value==='percent'?'Pourcentage de la valeur ajoutée (ancien)':label}</span>
              </label>)}</div>
            {(editing.configuration.upsell.method==='percent'||editing.configuration.upsell.method==='fixed')&&
              <label className="field ppm-input"><span className="lab">{editing.configuration.upsell.method==='percent'?'Pourcentage du prix unitaire (%)':'Montant fixe upsell (DA)'}</span>
                <input type="number" disabled={!canEdit} min={0} max={editing.configuration.upsell.method==='percent'?PLAN_LIMITS.percentMax:PLAN_LIMITS.amountMax} value={editing.configuration.upsell.rate} onChange={e=>patch({upsell:{...editing.configuration.upsell,rate:nn(e.target.value)}})}/></label>}
            {/* what Paie really pays (pay.ts › upsellPay, the owner's rule of 10 Dec 2026: each product added at its own price) */}
            <p className="agx-note">{editing.configuration.upsell.method==='double'?'Double confirmation : pour chaque produit en plus (un autre produit, ou plus de pièces du même), une prime de plus, calculée sur le prix de CE produit (son palier), une fois par produit. Ex. : le client ajoute un produit à 4 500 DA → + la prime du palier 2 001 – 5 000 DA.':' '}
              {editing.configuration.upsell.method==='qty'?'QTY : la même prime, calculée sur le prix du produit en plus (son palier), pour CHAQUE pièce en plus.':''}
              {editing.configuration.upsell.method==='percent'?'Pourcentage : prix UNITAIRE du produit en plus × taux / 100, pour chaque pièce en plus. Jamais sur le total de commande.':''}
              {editing.configuration.upsell.method==='fixed'?'Fixe : un montant fixe, une fois par commande avec upsell.':''}
              {' '}Changer de produit, de couleur ou de taille n’est pas un upsell (« Montage » non plus). Prime générée uniquement après livraison. Une confirmation déjà payée est conservée et n'est pas payée une deuxième fois.</p>
            {planTask==='superviseur'&&<p className="agx-note">Superviseur : la même règle sur chaque commande de son équipe, avec SES paliers.</p>}
            {/* D23 A: management plans count an upsell once per order; Caisse › Paie counts each extra article */}
            <p className="agx-note">{t('admin.upsellWays.agency')}</p>
          </>}
        </div>}
        {tab==='agent'&&!suiviPlan&&<p className="agx-note">Commissions uniquement sur les commandes attribuées à cet agent en confirmation.</p>}
        {planError&&<p className="form-err" role="alert">{planError}</p>}
        {error&&<p className="form-err" role="alert">{error}</p>}
        <div className="row agx-actions">
          <button type="button" className="btn primary" disabled={!canEdit||!!planError||save.isPending} onClick={saveCurrent}>Enregistrer</button>
          <button type="button" className="btn" disabled={!editing.id||clone.isPending} onClick={()=>clone.mutate({id:editing.id!},{onSuccess:()=>setEditing(null)})}>Dupliquer</button>
          <button type="button" className="btn" disabled={!editing.id||planInUse||remove.isPending} onClick={removeCurrent}>{planHistorical?'Archiver':'Supprimer'}</button>
        </div>
        {applyOpen&&editing.id&&<PlanApply id={editing.id} name={editing.name} configuration={editing.configuration} busy={save.isPending} onCancel={()=>setApplyOpen(false)} onConfirm={applyCurrent}/>}
      </section>}
      {tab==='agent'&&!noPayroll&&<section className="card ppm-panel">
        <div className="ppm-row"><h2>Paie des agents</h2><label className="field"><span className="lab">Mois</span><input type="month" value={month} onChange={e=>setMonth(e.target.value)}/></label></div>
        <p className="muted">Chaque plan rémunère uniquement les commandes attribuées à l’agent pour la confirmation ou le suivi.</p>
        {payroll.isLoading?<p>Chargement…</p>:payroll.error?<p className="form-err">{payroll.error.message}</p>:payroll.data&&<>
          {payroll.data.rows.map(row=><details key={row.id} className="ppm-payrow"><summary>{row.name} · {row.operations} opérations · <b>{currency(row.total)}</b></summary><BillLines lines={row.lines} total={row.total}/></details>)}
          {!payroll.data.rows.length&&<p>Aucune rémunération enregistrée pour ce mois.</p>}
          <h3>Total : {currency(payroll.data.total)}</h3>
          {payroll.data.closedAt?<p className="agx-note">Mois clôturé · {new Date(payroll.data.closedAt).toLocaleDateString('fr-FR')}</p>:
            <button className="btn" disabled={close.isPending||month>=ym()} onClick={()=>{if(confirm('Clôturer définitivement la paie de ce mois ?'))close.mutate({month})}}>Valider la paie</button>}
        </>}
      </section>}
    </>}
    {tab==='bonus'&&<>
      <section className="card ppm-panel">
        <div className="ppm-row"><div>
          <h2>Demandes de bonus des vendeurs</h2>
          <p className="muted">Seul le vendeur crée la demande. L'agence peut l'accepter ou la refuser, puis définir la prime à proposer à un agent.</p>
        </div><span className="ppm-pill">{requests.filter(r=>r.status==='pending').length} en attente</span></div>
        {bq.isLoading&&<p>Chargement…</p>}
        {bq.error&&<p role="alert" className="form-err">{bq.error.message}</p>}
        {!bq.isLoading&&!requests.length&&<p className="agx-note">Aucune demande. Le vendeur peut envoyer sa proposition depuis Agences → son contrat.</p>}
      </section>
      {requests.map(r=><section className="card ppm-panel" key={r.id}>
        <div className="ppm-row">
          <div><h3>{r.name}</h3><p className="muted">{r.sellerName} · Objectif {r.threshold} commandes {r.trigger==='confirmed'?'confirmées':'livrées'} · Offre vendeur {currency(r.amount)}</p></div>
          <span className={'ppm-pill '+(r.status==='accepted'?'clear':'')}>{r.status==='pending'?'À décider':r.status==='accepted'?'Acceptée':'Refusée'}</span>
        </div>
        {r.status==='pending'&&r.contractStatus==='active'&&
          <div className="row agx-actions">
            <button className="btn" type="button" disabled={respondBonus.isPending} onClick={()=>respondBonus.mutate({linkId:r.linkId,bonusId:r.id,accept:false})}>Refuser</button>
            <button className="btn primary" type="button" disabled={respondBonus.isPending} onClick={()=>respondBonus.mutate({linkId:r.linkId,bonusId:r.id,accept:true})}>Accepter la demande</button>
          </div>}
        {r.status==='pending'&&r.contractStatus!=='active'&&<p className="agx-note">Contrat terminé : cette demande ne peut plus être acceptée.</p>}
        {r.status==='accepted'&&r.contractStatus==='active'&&<div className="ppm-section">
          <h4>Offrir un bonus à l'agent</h4>
          <p className="muted small">Le montant agent est indépendant de l'offre vendeur. Il est visible immédiatement dans son espace « Mes bonus » et calculé sur les opérations futures.</p>
          <div className="ppm-grid">
            <label className="field"><span className="lab">Agent</span>
              <select value={bonusOfferValues[r.id]?.agentId??''} onChange={e=>setBonusOfferValues(v=>({...v,[r.id]:{...v[r.id],agentId:e.target.value,amount:v[r.id]?.amount??''}}))}>
                <option value="">Sélectionner l'agent</option>
                {agentRows.filter(u=>!offers.some(o=>o.sellerBonusId===r.id&&o.agentId===u.id)).map(u=><option key={u.id} value={u.id}>{u.name}</option>)}
              </select></label>
            <label className="field"><span className="lab">Prime pour cet agent (DA)</span>
              <input type="number" min={1} max={PLAN_LIMITS.amountMax} value={bonusOfferValues[r.id]?.amount??''}
                onChange={e=>setBonusOfferValues(v=>({...v,[r.id]:{...v[r.id],agentId:v[r.id]?.agentId??'',amount:e.target.value}}))}/></label>
          </div>
          <button className="btn primary" type="button"
            disabled={offerBonus.isPending||!bonusOfferValues[r.id]?.agentId||!Number.isSafeInteger(Number(bonusOfferValues[r.id]?.amount))||Number(bonusOfferValues[r.id]?.amount)<1||Number(bonusOfferValues[r.id]?.amount)>PLAN_LIMITS.amountMax}
            onClick={()=>offerBonus.mutate({linkId:r.linkId,bonusId:r.id,agentId:Number(bonusOfferValues[r.id].agentId),amount:Number(bonusOfferValues[r.id].amount)})}>
            Offrir ce bonus à l'agent
          </button>
        </div>}
        {offers.filter(o=>o.sellerBonusId===r.id).map(o=><div key={o.agentBonusId} className="ppm-bonus-active">
          <span>{o.agentName} · {currency(o.amount)} · Bonus agent affecté</span><span className="ppm-pill clear">Visible par l'agent</span>
        </div>)}
      </section>)}
    </>}
    {tab==='assignment'&&<>
      <section className="card ppm-panel">
        <h2>{assignOnly==='agent'?'Affectations des agents':assignOnly==='seller'?'Affectations des vendeurs':'Affectations'}</h2>
        <p className="muted">{assignOnly==='agent'?'Le plan de paie et les bonus de chaque agent.':assignOnly==='seller'?'Le plan de chaque vendeur et de ses produits : il reste en attente jusqu’à son acceptation.':'Associez les plans et bonus aux vendeurs et aux agents. Une proposition tarifaire vendeur reste en attente d\'acceptation.'}</p>
        {!assignOnly&&<div className="ppm-tabs sub">
          <button className={'ppm-tab '+(assignmentKind==='seller'?'on':'')} onClick={()=>setAssignmentKind('seller')}>Vendeurs</button>
          <button className={'ppm-tab '+(assignmentKind==='agent'?'on':'')} onClick={()=>setAssignmentKind('agent')}>Agents</button>
        </div>}
      </section>
      {assignmentKind==='seller'?<>
        {contracts.isLoading?<p>Chargement vendeurs…</p>:contracts.error?<p className="form-err">{contracts.error.message}</p>:
          !(contracts.data??[]).length?<section className="card ppm-panel">Aucun contrat vendeur actif.</section>:
          contracts.data?.map(c=><section className="card ppm-panel" key={c.id}>
            <h3>{c.name}</h3>
            {[{id:0,name:'Plan général du contrat'},...c.products].map(prod=><div className="ppm-slot" key={prod.id}>
              <PlanAssignment label={prod.name} plans={plans.filter(p=>p.kind==='billing')} current={c.terms.find(t=>t.productId===prod.id&&t.status==='pending')?.planId??c.terms.find(t=>t.productId===prod.id&&t.status==='accepted')?.planId??null}
                onApply={id=>propose.mutate({linkId:c.id,productId:prod.id,planId:id})} busy={propose.isPending} action="Proposer au vendeur"/>
              {c.terms.filter(t=>t.productId===prod.id&&t.status==='pending').map(t=><small key={t.id} className="ppm-pending">En attente vendeur : {t.name}</small>)}
            </div>)}
            <div className="ppm-section"><h4>Bonus demandés par ce vendeur</h4>
              {requests.filter(r=>r.linkId===c.id).map(r=><p key={r.id} className="small">{r.name} · {currency(r.amount)} · {r.status==='accepted'?'Acceptée':r.status==='pending'?'En attente':'Refusée'}</p>)}
              {!requests.some(r=>r.linkId===c.id)&&<p className="muted small">Aucune demande de bonus.</p>}
            </div>
          </section>)}
      </>:<>
        {users.error&&<p className="form-err">{users.error.message}</p>}
        {!agentRows.length&&<section className="card ppm-panel">Aucun agent actif disponible.</section>}
        {agentRows.map(u=><section key={u.id} className="card ppm-panel">
          <h3>{u.name}</h3>
          <PlanAssignment label="Plan de rémunération" plans={plans.filter(p=>p.kind==='agent')} agentRoles={u.roles}
            current={q.data?.assignments.find(a=>a.targetKind==='agent'&&a.targetId===u.id)?.planId??null}
            busy={assign.isPending} action="Affecter" onApply={id=>assign.mutate({targetKind:'agent',targetId:u.id,planId:id})}/>
          <div className="ppm-section"><h4>Bonus visibles par l'agent</h4>
            {offers.filter(o=>o.agentId===u.id).map(o=><div className="ppm-bonus-active" key={o.agentBonusId}>
              <span>{o.name} · {currency(o.amount)}</span><span className="ppm-pill clear">Affecté</span>
            </div>)}
            {!offers.some(o=>o.agentId===u.id)&&<p className="muted small">Aucun bonus offert par l'agence.</p>}
          </div>
        </section>)}
      </>}
    </>}
  </div>;
}
function getPlanError(p:ManagementPlanConfig,name:string) {
  if(p.agentTask&&(deliveredOnly(p.agentTask)||p.agentTask==='superviseur')&&p.trigger!=='delivered')return 'Ce plan est rémunéré à la livraison';
  if(p.agentTask&&deliveredOnly(p.agentTask)&&p.upsell.enabled)return 'Ce plan ne compte pas les upsells';
  if((p.profitRate??0)>0&&(p.agentTask!=='directeur'||p.method!=='none'))return 'Une part du bénéfice va avec le plan du Directeur et un salaire fixe';
  if((p.profitRate??0)>100)return 'La part du bénéfice ne peut pas dépasser 100 %';
  if(!name.trim()||name.length>PLAN_LIMITS.nameMax)return `Nom obligatoire (maximum ${PLAN_LIMITS.nameMax} caractères)`;
  if([p.rate,p.monthly,p.upsell.rate,...planPriceBrackets(p).map(t=>t.amount)].some(v=>!Number.isFinite(v)||v<0||v>PLAN_LIMITS.amountMax))return `Montant invalide (0 à ${String(PLAN_LIMITS.amountMax).replace(/\B(?=(\d{3})+(?!\d))/g,' ')} DA)`;
  if(p.method==='percent'&&p.rate>PLAN_LIMITS.percentMax)return `Pourcentage supérieur à ${PLAN_LIMITS.percentMax} %`;
  if(p.method==='tier'){const err=validatePriceBrackets(planPriceBrackets(p));if(err)return err}
  if(p.upsell.enabled&&['double','qty'].includes(p.upsell.method)&&p.method==='none')return 'Double / QTY nécessite une commission principale';
  if(p.upsell.enabled&&p.upsell.method==='percent'&&p.upsell.rate>PLAN_LIMITS.percentMax)return `Pourcentage upsell supérieur à ${PLAN_LIMITS.percentMax} %`;
  if(p.upsell.enabled&&p.upsell.trigger!=='delivered')return 'Upsell toujours à la livraison';
  try{simulateManagementPlan(p,{productPrice:16950,operations:1,upsells:1,incrementalValue:1000,originalQty:1,deliveredQty:2})}catch(e){return e instanceof Error?e.message:'Configuration invalide'}
  return '';
}
function changeBound(all:{from:number;to:number|null;amount:number}[],i:number,field:'from'|'to',value:number){
  return all.map((t,j)=>j===i?{...t,[field]:value}:field==='from'&&j===i-1?{...t,to:value-1}:field==='to'&&j===i+1?{...t,from:value+1}:t);
}
function addRange(all:{from:number;to:number|null;amount:number}[]) {
  const prev=all[all.length-1],from=prev.from+10000;
  return [...all.slice(0,-1),{...prev,to:from-1},{from,to:null,amount:0}];
}
function removeRange(all:{from:number;to:number|null;amount:number}[],i:number){
  const next=all.filter((_,j)=>j!==i).map(x=>({...x}));
  if(i===0)next[0].from=0;else if(i===all.length-1)next[next.length-1].to=null;else next[i-1].to=all[i].to;
  return next;
}
function PlanAssignment({label,plans,current,onApply,busy,action,agentRoles}:{label:string;plans:Plan[];current:number|null;onApply:(id:number|null)=>void;busy:boolean;action:string;agentRoles?:Role[]}){
  const [value,setValue]=useState(current===null?'':String(current));
  useEffect(()=>setValue(current===null?'':String(current)),[current]);
  // a plan's job needs its role (a team leader's plan: agent_manager)
  const roleOf=(p:Plan):Role=>PAY_TASK_ROLE[agentPlanTask(p.configuration) as PayTask] as Role;
  const incompatible=(p:Plan)=>p.kind==='agent'&&!!agentRoles&&!expandRoles(agentRoles).includes(roleOf(p));
  return <div className="ppm-assignment"><label className="field"><span className="lab">{label}</span><select value={value} disabled={busy} onChange={e=>setValue(e.target.value)}>
    <option value="">Aucun plan / retirer</option>{plans.map(p=><option key={p.id} value={p.id} disabled={incompatible(p)}>{p.name}{p.kind==='agent'?' · '+taskName(agentPlanTask(p.configuration)):''}{incompatible(p)?' (rôle incompatible)':''}</option>)}
  </select></label><button className="btn" disabled={busy||plans.some(p=>String(p.id)===value&&incompatible(p))} onClick={()=>onApply(value?Number(value):null)}>{action}</button></div>;
}
