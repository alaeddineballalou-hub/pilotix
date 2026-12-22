// Effective-dated, immutable assignment copies. Editing a template never reprices past work.
import { agentPlanTask, AgencyCounts, BillLine, ManagementPlanConfig, NO_COUNTS, partnerBill, simulateManagementPlan, SQL_FOLLOW_DELIVERED, FOLLOW_DELIVERED } from '@pilotix/shared';
import { Db, iso, num } from '../db';
import { bad, Ctx, forbidden, notFound } from '../rpc';
import type { Tenancy } from '../platform/tenancy';
import type { Link } from './agencies';
import { teamCountsSql } from './carts';
import { payBoss } from './paymanagers';
import { serviceIds } from './orders';
import { agentDiscount, payOrderShape } from './pay';

export const json = (x: any): any => typeof x === 'string' ? JSON.parse(x) : x;
/** The agency's seller prices (Paie et tarifs › Prix vendeurs): its admin, or a person he chose. */
async function agencyPayBoss(ctx: Ctx) {
  if (ctx.shop?.kind !== 'agency' || !ctx.t) throw forbidden('Réservé à l’administrateur de l’agence');
  await payBoss(ctx);
  return ctx.t;
}
export function agencyAdmin(ctx: Ctx) {
  if (!ctx.session.isAdmin || ctx.shop?.kind !== 'agency' || !ctx.t) throw forbidden('Réservé à l’administrateur de l’agence');
  return ctx.t;
}
export function period(month: string) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw bad('Mois invalide');
  const [y,m] = month.split('-').map(Number);
  return { from:new Date(Date.UTC(y,m-1,1)-3600000).toISOString(), to:new Date(Date.UTC(y,m,1)-3600000).toISOString() };
}
interface Term {
  id:number; target:number; planId:number|null; name:string; config:ManagementPlanConfig|null; at:string;
}
const term = (r:any, target:string):Term => ({id:num(r.id),target:num(r[target]),planId:r.plan_id===null?null:num(r.plan_id),name:r.name,config:json(r.configuration),at:iso(r.effective_at)});
// Product-specific terms override the contract default; removing that override falls back to the default.
function chosen(terms:Term[], target:number, at:string):Term|undefined {
  const latest=(key:number)=>terms.filter(t=>t.target===key&&t.at<=at).sort((a,b)=>b.at.localeCompare(a.at)||b.id-a.id)[0];
  const own=latest(target);
  return target!==0 && !own?.config ? latest(0) : own ?? latest(0);
}
const cutoff = (to:string, now:number) => new Date(Math.min(Date.parse(to)-1,now)).toISOString();
function inRange(at:any, from:string, to:string) { return !!at && iso(at)>=from && iso(at)<to; }
/** One order's part of a bill: a confirmation (`main`: one per different product the customer ordered; `primary`: the
 *  first one, what is counted once per order), or a product sold in addition (its extra pieces). */
export interface Operation { price:number; product:number; main:boolean; primary:boolean; upsell:number; originalQty:number; deliveredQty:number; confirmed:string|null; delivered:string|null; row:any; }
/**
 * An order is one confirmation per different product ordered, at its price as it is now, and its real upsell: the same rule as Paie
 * (pay.ts › payOrderShape; the owner, 10 and 22 Dec 2026: « changing the product is not upsell », « we count confirmation
 * more for that product only », then his « YES » to the bill counting like Paie). Until then each product and colour of the
 * order, the ones changed for another included, was one confirmation, and each new one an upsell too: a colour changed
 * was billed three times.
 */
async function operations(db:Db, agency:number, from:string, to:string):Promise<Operation[]> {
  const rows=await db.query(`SELECT o.*,
    (SELECT jsonb_agg(jsonb_build_object('productId',i.product_id,'variantId',i.variant_id,'qty',i.qty,'unitPrice',i.unit_price,'isUpsell',i.is_upsell) ORDER BY i.id)
       FROM order_items i WHERE i.order_id=o.id) AS live_items
    FROM sales o WHERE (o.conf_agency_id=$1 OR o.follow_agency_id=$1)
    AND ((o.confirmed_at >= $2 AND o.confirmed_at < $3) OR (o.delivered_at >= $2 AND o.delivered_at < $3))`,[agency,from,to]);
  const result:Operation[]=[];
  const services=await serviceIds(db);
  for(const r of rows){
    const current=json(r.live_items) as {productId:number;variantId:number|null;qty:number;unitPrice:number;isUpsell:boolean}[]|null;
    const originals=json(r.orig_items) as {productId:number;variantId:number|null;qty:number;unitPrice:number}[]|null;
    const live=current??[];
    // An older order without a snapshot has no reliable quantity-increase evidence: use the live quantity as baseline.
    const before=originals??live.filter(i=>!i.isUpsell);
    if(!live.length&&!before.length)continue;
    const shape=payOrderShape(live.map(i=>({p:num(i.productId),v:i.variantId,q:num(i.qty),u:num(i.unitPrice),n:''})),before,services,agentDiscount(r));
    const at={upsell:num(r.upsell_value),confirmed:r.confirmed_at?iso(r.confirmed_at):null,
      delivered:r.delivered_at&&(FOLLOW_DELIVERED as readonly string[]).includes(r.follow_status)?iso(r.delivered_at):null,row:r};
    shape.base.forEach((b,k)=>result.push({...at,price:b.price,product:b.productId,main:true,primary:k===0,originalQty:b.qty,deliveredQty:b.qty}));
    for(const x of shape.extras)result.push({...at,price:x.price,product:x.productId,main:false,primary:false,originalQty:0,deliveredQty:x.qty});
  }
  return result;
}
interface Bucket { term:Term; main:number; upsell:number; count:number; upsells:number; }
function addEvent(buckets:Map<number,Bucket>, t:Term, o:Operation, event:'confirmed'|'delivered', upsellOwner=true, rec?:OrderPrice) {
  if(!t.config) return;
  const p=t.config;
  // The suivi is one per order; old contracts too. The products sold in addition only carry the upsell.
  const main=p.trigger===event&&(p.agentTask==='suivi'||p.upsell.ruleVersion!==2?o.primary:o.main);
  const up=p.agentTask!=='suivi'&&upsellOwner&&p.upsell.enabled&&(p.upsell.ruleVersion===2 ? (event==='delivered'&&!o.main) : (o.primary&&o.upsell>0&&p.upsell.trigger===event));
  if(!main&&!up) return;
  const calc=simulateManagementPlan({...p,monthly:0,bonus:{...p.bonus,enabled:false}},
    {productPrice:o.price,operations:main?1:0,upsells:up?1:0,incrementalValue:o.upsell,originalQty:o.originalQty,deliveredQty:o.deliveredQty});
  const b=buckets.get(t.id)??{term:t,main:0,upsell:0,count:0,upsells:0};
  b.main+=calc.main; b.upsell+=calc.upsell;b.count+=main?1:0;b.upsells+=up?1:0;buckets.set(t.id,b);
  rec?.(o,calc.main+calc.upsell);
}
function planLines(buckets:Map<number,Bucket>, active:Term[]):BillLine[] {
  const lines:BillLine[]=[];
  const add=(label:string,qty:number,amount:number)=>{if(amount>0) lines.push({key:'plan',label,qty,price:qty?amount/qty:amount,amount});};
  for(const b of buckets.values()) {
    add(`${b.term.name} · ${b.term.config?.trigger==='confirmed'?'Confirmations':'Livraisons'}`,b.count,b.main);
    add(`${b.term.name} · Upsells`,b.upsells,b.upsell);
  }
  for(const t of active) {
    if(!t.config) continue;
    add(`${t.name} · Forfait mensuel`,1,t.config.monthly);
    const count=[...buckets.values()].filter(b=>b.term.target===t.target).reduce((n,b)=>n+b.count,0);
    if(t.config.bonus.enabled&&count>=t.config.bonus.threshold) add(`${t.name} · Prime d’objectif`,1,t.config.bonus.amount);
  }
  return lines;
}

export interface BonusEvent {id:string;at:string;event:'confirmed'|'delivered';linkId?:number}
/** Independent bonuses are counted once per recipient and month using effective-dated snapshots. */
export async function bonusLines(db:Db,targetKind:'seller'|'agent',targetId:number,events:BonusEvent[],end:string):Promise<BillLine[]> {
  const rows=await db.query(`SELECT t.*,b.source_link_id FROM management_bonus_terms t
    JOIN management_bonus_rules b ON b.id=t.bonus_id
    WHERE t.target_kind=$1 AND t.target_id=$2 AND t.effective_at<=$3
    ORDER BY t.effective_at,t.id`,[targetKind,targetId,end]);
  const ids=[...new Set(rows.map(r=>num(r.bonus_id)))];const lines:BillLine[]=[];
  for(const id of ids){
    const versions=rows.filter(r=>num(r.bonus_id)===id);
    // Unassigning mid-month cannot erase an objective already earned before removal.
    const current=versions.filter(v=>v.enabled).at(-1);
    if(!current)continue;
    const counted=new Set<string>();
    for(const event of events){
      if(event.at>end)continue;
      const rule=versions.filter(r=>iso(r.effective_at)<=event.at).at(-1);
      // Agent bonuses offered after a seller's request apply ONLY to that seller's contract.
      if(rule?.enabled && rule.trigger===event.event &&
        (targetKind!=='agent'||rule.source_link_id===null||num(rule.source_link_id)===event.linkId))
        counted.add(event.id+':'+event.event);
    }
    const threshold=num(current.threshold),amount=num(current.amount);
    if(counted.size>=threshold&&amount>0)lines.push({key:'plan',label:current.name+' · Bonus indépendant ('+counted.size+'/'+threshold+')',qty:1,price:amount,amount});
  }
  return lines;
}
/** A contract's actual bill, using accepted rules at the time of each operation. */
/** One order event under the contract's price list (per confirmed, per delivered, per upsell). */
function legacyPart(o:Operation,event:'confirmed'|'delivered',p:{perConfirmed:number;perDelivered:number;perUpsell:number},rec:OrderPrice,upsold=o.upsell>0) {
  const a=event==='confirmed'?num(p.perConfirmed):num(p.perDelivered)+(upsold?num(p.perUpsell):0);
  if(a>0)rec(o,Math.round(a));
}
/** A contract with no accepted plan: every order event of the month under its price list (first product line only). */
function legacyParts(ops:Operation[],L:Link,from:string,to:string,rec:OrderPrice) {
  for(const o of ops){
    if(!o.primary)continue;
    if(o.confirmed&&inRange(o.confirmed,from,to)&&num(o.row.conf_agency_id)===L.info.agency.id)legacyPart(o,'confirmed',L.info.prices,rec);
    // the same orders agencyCounts counts (its upsell: has_upsell)
    if(o.delivered&&inRange(o.delivered,from,to))legacyPart(o,'delivered',L.info.prices,rec,!!o.row.has_upsell);
  }
}
/** Caisse agence: each order's part of a seller's bill (its plan or price-list amounts). Fixed amounts (monthly, bonuses)
 *  belong to no order: they are the bill's total minus these parts. */
export type OrderPrice=(o:Operation,amount:number)=>void;
export async function contractBill(t:Tenancy,L:Link,month:string,counts:AgencyCounts,now:number,rec?:OrderPrice) {
  const {from,to}=period(month);
  const monthly=!!L.info.startedAt&&L.info.startedAt<to&&(!L.info.endedAt||L.info.endedAt>=from);
  const legacy=()=>partnerBill(L.info.kind,L.info.prices,counts,{monthly});
  if(L.info.kind!=='agency'||!L.storeOk) return legacy();
  const rows=await t.shop(L.agencySchema).query(`SELECT * FROM management_billing_terms WHERE link_id=$1 AND status='accepted' AND effective_at<$2 ORDER BY effective_at,id`,[L.info.id,to]);
  const allOps=await operations(t.shop(L.storeSchema),L.info.agency.id,from,to);
  const monthEvents:BonusEvent[]=[];
  for(const o of allOps)for(const event of ['confirmed','delivered'] as const){
    const at=o[event];
    if(!inRange(at,from,to)||at!<L.info.startedAt!||(L.info.endedAt&&at!>=L.info.endedAt))continue;
    if(event==='confirmed'&&num(o.row.conf_agency_id)!==L.info.agency.id)continue;
    if(event==='delivered'&&num(o.row.follow_agency_id)!==L.info.agency.id)continue;
    monthEvents.push({id:String(o.row.id),at:at!,event});
  }
  const bonuses=await bonusLines(t.shop(L.agencySchema),'seller',L.info.id,monthEvents,cutoff(to,now));
  if(!rows.length) {
    if(rec)legacyParts(allOps,L,from,to,rec);
    const b=legacy();const lines=[...b.lines,...bonuses];return {lines,total:lines.reduce((n,l)=>n+l.amount,0)};
  }
  const terms=rows.map(r=>term(r,'product_id'));
  const old:AgencyCounts={...NO_COUNTS,received:counts.received,returned:counts.returned};
  const buckets=new Map<number,Bucket>();
  const oldEvents=new Set<string>();
  for(const o of allOps) {
    for(const event of ['confirmed','delivered'] as const) {
      const at=o[event];
      if(!inRange(at,from,to)||at!<L.info.startedAt!||(L.info.endedAt&&at!>=L.info.endedAt)) continue;
      // Confirmation work belongs only to the agency that confirmed the order.
      if(event==='confirmed'&&num(o.row.conf_agency_id)!==L.info.agency.id) continue;
      // Once confirmed under a plan, the whole order (including later delivery/upsell) keeps that copy.
      const original=o.confirmed?chosen(terms,o.product,o.confirmed):undefined;
      const use=original?.config?original:chosen(terms,o.product,at!);
      if(use?.config) addEvent(buckets,use,o,event,true,rec);
      // (the price list is per order: its confirmation part says it all)
      else if(o.primary&&!oldEvents.has(String(o.row.id)+':'+event)) {
        oldEvents.add(String(o.row.id)+':'+event);
        if(rec)legacyPart(o,event,L.info.prices,rec);
        if(event==='confirmed')old.confirmed++;
        else{old.delivered++;if(o.upsell>0)old.upsells++;}
      }
    }
  }
  const end=cutoff(to,Math.min(now,L.info.endedAt?Date.parse(L.info.endedAt)-1:now));
  const active=[...new Set(terms.map(t=>t.target))].map(target=>terms.filter(t=>t.target===target&&t.at<=end).sort((a,b)=>b.at.localeCompare(a.at)||b.id-a.id)[0]).filter((t):t is Term=>!!t);
  const defaultPlan=active.find(t=>t.target===0);
  const oldBill=partnerBill('agency',{...L.info.prices,monthly:defaultPlan?.config?0:L.info.prices.monthly},old,{monthly});
  const lines=[...oldBill.lines,...planLines(buckets,active),...bonuses];
  return {lines,total:lines.reduce((n,l)=>n+l.amount,0)};
}

export async function billingTargets(ctx:Ctx) {
  const t=await agencyPayBoss(ctx);
  const links=await t.platform.query(`SELECT l.id,l.products,s.name,s.schema_name FROM platform.agency_links l JOIN platform.shops s ON s.id=l.store_id WHERE l.agency_id=$1 AND l.status='active' ORDER BY s.name,l.id`,[ctx.shop!.id]);
  const out=[];
  for(const l of links) {
    const products=await t.shop(l.schema_name).query(`SELECT id,name FROM products WHERE active AND archived_at IS NULL ${l.products?'AND id=ANY($1)':''} ORDER BY name`,l.products?[json(l.products)]:[]);
    const terms=await ctx.db.query(`SELECT id,product_id,plan_id,name,configuration,status,effective_at FROM management_billing_terms WHERE link_id=$1 AND status<>'rejected' ORDER BY proposed_at DESC,id DESC`,[l.id]);
    out.push({id:num(l.id),name:l.name as string,products:products.map(p=>({id:num(p.id),name:p.name as string})),terms:terms.map(r=>({id:num(r.id),productId:num(r.product_id),planId:r.plan_id===null?null:num(r.plan_id),name:r.name as string,configuration:json(r.configuration) as ManagementPlanConfig|null,status:r.status as string,effectiveAt:r.effective_at?iso(r.effective_at):null}))});
  }
  return out;
}
export async function proposeBilling(ctx:Ctx,i:{linkId:number;productId:number;planId:number|null}) {
  const t=await agencyPayBoss(ctx);
  const l=(await t.platform.query(`SELECT l.*,s.schema_name FROM platform.agency_links l JOIN platform.shops s ON s.id=l.store_id WHERE l.id=$1 AND l.agency_id=$2 AND l.status='active'`,[i.linkId,ctx.shop!.id]))[0];
  if(!l)throw notFound('Contrat actif introuvable');
  if(i.productId) {
    if(l.products&&!json(l.products).map(Number).includes(i.productId))throw forbidden('Produit non confié à votre agence');
    if(!(await t.shop(l.schema_name).query('SELECT 1 FROM products WHERE id=$1 AND active AND archived_at IS NULL',[i.productId])).length)throw notFound('Produit introuvable');
  }
  const p=i.planId===null?null:(await ctx.db.query(`SELECT * FROM management_payment_plans WHERE id=$1 AND kind='billing' AND active`,[i.planId]))[0];
  if(i.planId!==null&&!p)throw bad('Plan de facturation incompatible ou inactif');
  await ctx.db.tx(async db=>{
    // Serialize proposals for this contract and slot. Historical accepted copies are never updated.
    const active=(await db.query('SELECT status,agency_id FROM platform.agency_links WHERE id=$1 FOR UPDATE',[i.linkId]))[0];
    if(active?.status!=='active'||num(active.agency_id)!==ctx.shop!.id)throw bad('Ce contrat n’est plus actif');
    await db.query(`UPDATE management_billing_terms SET status='rejected' WHERE link_id=$1 AND product_id=$2 AND status='pending'`,[i.linkId,i.productId]);
    await db.query(`INSERT INTO management_billing_terms(link_id,product_id,plan_id,name,configuration,proposed_at) VALUES($1,$2,$3,$4,$5,$6)`,[i.linkId,i.productId,p?.id??null,p?.name??'Tarif historique / plan du contrat',p?JSON.stringify(json(p.configuration)):null,new Date(ctx.now()).toISOString()]);
  });
  return {ok:true};
}
/** The seller's view and decision are always checked against their own contract. */
export async function contractTerms(t:Tenancy,L:Link) {
  if(L.info.kind!=='agency')return [];
  const products=await t.shop(L.storeSchema).query('SELECT id,name FROM products');
  const names=new Map(products.map(p=>[num(p.id),String(p.name)]));
  return (await t.shop(L.agencySchema).query(`SELECT * FROM management_billing_terms WHERE link_id=$1 AND status<>'rejected' ORDER BY proposed_at DESC,id DESC`,[L.info.id])).map(r=>({id:num(r.id),productId:num(r.product_id),productName:num(r.product_id)?names.get(num(r.product_id))??'Produit archivé':'Tous les produits',name:String(r.name),configuration:json(r.configuration) as ManagementPlanConfig|null,status:String(r.status),effectiveAt:r.effective_at?iso(r.effective_at):null}));
}
export async function decideTerms(ctx:Ctx,L:Link,termId:number,accept:boolean) {
  if(!ctx.session.isAdmin||ctx.shop?.kind!=='store'||L.info.store.id!==ctx.shop.id||L.info.status!=='active')throw forbidden();
  const t=ctx.t!;
  await t.shop(L.agencySchema).tx(async db=>{
    const active=(await db.query('SELECT status,store_id FROM platform.agency_links WHERE id=$1 FOR UPDATE',[L.info.id]))[0];
    if(active?.status!=='active'||num(active.store_id)!==ctx.shop!.id)throw bad('Ce contrat n’est plus actif');
    const r=(await db.query(`SELECT * FROM management_billing_terms WHERE id=$1 AND link_id=$2 AND status='pending' FOR UPDATE`,[termId,L.info.id]))[0];
    if(!r)throw notFound('Proposition en attente introuvable');
    if(accept&&num(r.product_id)&&L.info.products&&!L.info.products.includes(num(r.product_id)))throw bad('Ce produit n’est plus confié à l’agence');
    await db.query(`UPDATE management_billing_terms SET status=$2,effective_at=$3 WHERE id=$1`,[termId,accept?'accepted':'rejected',accept?new Date(ctx.now()).toISOString():null]);
  });
  return {ok:true};
}

/** Closing an employee closes future assignment accrual, while keeping their history. */
export async function stopAgentPlan(ctx:Ctx,id:number) {
  await ctx.db.tx(async db=>{
    const p=(await db.query('SELECT active,roles FROM profiles WHERE id=$1 FOR UPDATE',[id]))[0];
    if(p?.active&&p.roles.some((r:string)=>['confirmation','suivi','agent_manager'].includes(r)))return;
    if((await db.query("SELECT 1 FROM management_plan_assignments WHERE target_kind='agent' AND target_id=$1",[id])).length){
      await db.query('INSERT INTO management_agent_terms(profile_id,plan_id,name,configuration,effective_at) VALUES($1,NULL,$2,NULL,$3)',[id,'Affectation terminée',new Date(ctx.now()).toISOString()]);
      await db.query("DELETE FROM management_plan_assignments WHERE target_kind='agent' AND target_id=$1",[id]);
    }
    const bs=await db.query("SELECT b.* FROM management_bonus_assignments a JOIN management_bonus_rules b ON b.id=a.bonus_id WHERE a.target_kind='agent' AND a.target_id=$1",[id]);
    for(const b of bs)await db.query('INSERT INTO management_bonus_terms(target_kind,target_id,bonus_id,name,trigger,threshold,amount,enabled,effective_at) VALUES($1,$2,$3,$4,$5,$6,$7,false,$8)',['agent',id,b.id,b.name,b.trigger,b.threshold,b.amount,new Date(ctx.now()).toISOString()]);
    if(bs.length)await db.query("DELETE FROM management_bonus_assignments WHERE target_kind='agent' AND target_id=$1",[id]);
  });
}
/** A fixed monthly salary is counted once if its assignment worked in this month, including a final month. */
function salaryTerm(history:Term[],from:string,end:string):Term|undefined {
  const sorted=[...history].sort((a,b)=>a.at.localeCompare(b.at)||a.id-b.id);
  return sorted.filter((t,i)=>t.config&&t.at<=end&&(!sorted[i+1]||sorted[i+1].at>from)&&(sorted[i+1]?.at!==t.at)).pop();
}

export async function agencyPayroll(ctx:Ctx,month:string) {
  const t=agencyAdmin(ctx);const {from,to}=period(month);
  const frozen=(await ctx.db.query('SELECT details,closed_at,total FROM management_payrolls WHERE month=$1',[month]))[0];
  if(frozen)return {month,rows:json(frozen.details) as {id:number;name:string;operations:number;lines:BillLine[];total:number}[],total:num(frozen.total),closedAt:iso(frozen.closed_at)};
  const people=await ctx.db.query('SELECT id,name,email FROM profiles WHERE agency_id IS NULL ORDER BY name');
  const terms=(await ctx.db.query('SELECT * FROM management_agent_terms WHERE effective_at<$1 ORDER BY effective_at,id',[to])).map(r=>term(r,'profile_id'));
  const links=await t.platform.query(`SELECT l.id,s.schema_name,l.started_at,l.ended_at
    FROM platform.agency_links l JOIN platform.shops s ON s.id=l.store_id
    WHERE l.agency_id=$1 AND l.started_at IS NOT NULL AND s.status<>'deleted'`,[ctx.shop!.id]);
  const bySchema=new Map<string,any[]>();
  for(const l of links)bySchema.set(String(l.schema_name),[...(bySchema.get(String(l.schema_name))??[]),l]);
  const byEmail=new Map(people.map(p=>[String(p.email).toLowerCase(),num(p.id)]));
  const buckets=new Map<number,Map<number,Bucket>>();
  const allBonusEvents=new Map<number,BonusEvent[]>();
  for(const [schema,contractLinks] of bySchema) {
    const db=t.shop(schema);
    const profiles=await db.query('SELECT id,email,agency_profile_id FROM profiles WHERE agency_id=$1',[ctx.shop!.id]);
    const owned=new Set(people.map(p=>num(p.id)));
    const ids=new Map(profiles.map(p=>[num(p.id),p.agency_profile_id==null?byEmail.get(String(p.email).toLowerCase()):owned.has(num(p.agency_profile_id))?num(p.agency_profile_id):undefined]));
    for(const o of await operations(db,ctx.shop!.id,from,to))for(const event of ['confirmed','delivered'] as const) {
      const at=o[event];if(!inRange(at,from,to))continue;
      const link=contractLinks.find(l=>iso(l.started_at)<=at!&&(!l.ended_at||at!<iso(l.ended_at)));
      // Do not credit an operation to an ended or not-yet-started seller contract.
      if(!link)continue;
      const conf=num(o.row.conf_agency_id)===ctx.shop!.id?ids.get(num(o.row.agent_id)):undefined;
      const follow=event==='delivered'&&num(o.row.follow_agency_id)===ctx.shop!.id?ids.get(num(o.row.follow_agent_id)):undefined;
      // An assignment to one task never earns the other task's commission, even for dual-role agents.
      for(const [task,id] of [['confirmation',conf],['suivi',follow]] as const){
        if(!id)continue;
        const history=terms.filter(t=>t.target===id);
        const current=chosen(history,id,at!);
        // Confirmation and its later upsell keep the plan that existed when this order was confirmed.
        const use=task==='confirmation'&&o.confirmed?chosen(history,id,o.confirmed):current;
        const bonusConfig=current?.config??use?.config;
        if(!bonusConfig||agentPlanTask(bonusConfig)===task){
          const es=allBonusEvents.get(id)??[];es.push({id:String(o.row.id),at:at!,event,linkId:num(link.id)});allBonusEvents.set(id,es);
        }
        if(!use?.config||agentPlanTask(use.config)!==task)continue;
        const scoped={...use,config:{...use.config,agentTask:task}};
        const b=buckets.get(id)??new Map<number,Bucket>();addEvent(b,scoped,o,event,task==='confirmation');buckets.set(id,b);}
    }
  }
  const rows=[];
  for(const p of people.filter(p=>terms.some(t=>t.target===num(p.id))||allBonusEvents.has(num(p.id)))) {
    const id=num(p.id);const active=salaryTerm(terms.filter(t=>t.target===id),from,cutoff(to,ctx.now()));
    const b=buckets.get(id)??new Map<number,Bucket>();
    const lines=[...planLines(b,active?[active]:[]),...await bonusLines(ctx.db,'agent',id,allBonusEvents.get(id)??[],cutoff(to,ctx.now()))];
    rows.push({id,name:String(p.name),operations:[...b.values()].reduce((n,b)=>n+b.count,0),lines,total:lines.reduce((n,l)=>n+l.amount,0)});
  }
  return {month,rows,total:rows.reduce((n,r)=>n+r.total,0),closedAt:null as string|null};
}

/**
 * The agents' bonuses won in a month, by agent (profile id → DA): the same rule and amounts as Facturation › Agents
 * (agencyPayroll above: each agent's confirmed / delivered orders of the month in the sellers' stores, `bonusLines`).
 * Bonuses only — that page's plans are not counted (Paie et tarifs pays the agency's people: the owner, 10 Dec 2026).
 * For the agency's net profit (agencyprofit.ts).
 */
export async function agencyBonusTotals(t: Tenancy, db: Db, agencyId: number, month: string, now: number): Promise<Map<number, number>> {
  const {from,to}=period(month);
  const people=await db.query('SELECT id,email FROM profiles WHERE agency_id IS NULL');
  const terms=(await db.query('SELECT * FROM management_agent_terms WHERE effective_at<$1 ORDER BY effective_at,id',[to])).map(r=>term(r,'profile_id'));
  const links=await t.platform.query(`SELECT l.id,s.schema_name,l.started_at,l.ended_at
    FROM platform.agency_links l JOIN platform.shops s ON s.id=l.store_id
    WHERE l.agency_id=$1 AND l.started_at IS NOT NULL AND s.status<>'deleted'`,[agencyId]);
  const bySchema=new Map<string,any[]>();
  for(const l of links)bySchema.set(String(l.schema_name),[...(bySchema.get(String(l.schema_name))??[]),l]);
  const byEmail=new Map(people.map((p:any)=>[String(p.email).toLowerCase(),num(p.id)]));
  const owned=new Set(people.map((p:any)=>num(p.id)));
  const events=new Map<number,BonusEvent[]>();
  for(const [schema,contractLinks] of bySchema) {
    const sdb=t.shop(schema);
    const profiles=await sdb.query('SELECT id,email,agency_profile_id FROM profiles WHERE agency_id=$1',[agencyId]);
    const ids=new Map(profiles.map((p:any)=>[num(p.id),p.agency_profile_id==null?byEmail.get(String(p.email).toLowerCase()):owned.has(num(p.agency_profile_id))?num(p.agency_profile_id):undefined]));
    for(const o of await operations(sdb,agencyId,from,to))for(const event of ['confirmed','delivered'] as const) {
      const at=o[event];if(!inRange(at,from,to))continue;
      const link=contractLinks.find(l=>iso(l.started_at)<=at!&&(!l.ended_at||at!<iso(l.ended_at)));
      if(!link)continue;
      const conf=num(o.row.conf_agency_id)===agencyId?ids.get(num(o.row.agent_id)):undefined;
      const follow=event==='delivered'&&num(o.row.follow_agency_id)===agencyId?ids.get(num(o.row.follow_agent_id)):undefined;
      for(const [task,id] of [['confirmation',conf],['suivi',follow]] as const){
        if(!id)continue;
        const history=terms.filter(x=>x.target===id);
        const current=chosen(history,id,at!);
        const use=task==='confirmation'&&o.confirmed?chosen(history,id,o.confirmed):current;
        const bonusConfig=current?.config??use?.config;
        if(!bonusConfig||agentPlanTask(bonusConfig)===task){const es=events.get(id)??[];es.push({id:String(o.row.id),at:at!,event,linkId:num(link.id)});events.set(id,es);}
      }
    }
  }
  const out=new Map<number,number>();
  for(const [id,es] of events){
    const sum=(await bonusLines(db,'agent',id,es,cutoff(to,now))).reduce((n,l)=>n+l.amount,0);
    if(sum)out.set(id,sum);
  }
  return out;
}

/**
 * Facturation › Agents: each of the agency's agents' month in its sellers' stores and a score out of 100.
 * Confirmation: of the orders given to them (created in the month), how many they confirmed × how many of those were
 * delivered (of the finished ones). Suivi: of the parcels they followed that ended in the month, how many were delivered.
 * An agent doing both: the average of the two.
 */
export async function agencyAgentScores(ctx:Ctx,month:string) {
  const t=agencyAdmin(ctx);const {from,to}=period(month);
  const people=await ctx.db.query('SELECT id,name,email FROM profiles WHERE agency_id IS NULL ORDER BY name');
  const byEmail=new Map(people.map(p=>[String(p.email).toLowerCase(),num(p.id)]));
  const owned=new Set(people.map(p=>num(p.id)));
  const shops=await t.platform.query(`SELECT DISTINCT s.schema_name FROM platform.agency_links l JOIN platform.shops s ON s.id=l.store_id
    WHERE l.agency_id=$1 AND l.started_at IS NOT NULL AND s.status<>'deleted'`,[ctx.shop!.id]);
  type A={received:number;decided:number;confirmed:number;delivered:number;returned:number;followed:number;followDelivered:number};
  const acc=new Map<number,A>();
  const get=(id:number)=>{let a=acc.get(id);if(!a){a={received:0,decided:0,confirmed:0,delivered:0,returned:0,followed:0,followDelivered:0};acc.set(id,a)}return a};
  for(const s of shops){
    const db=t.shop(String(s.schema_name));
    try{
      const profiles=await db.query('SELECT id,email,agency_profile_id FROM profiles WHERE agency_id=$1',[ctx.shop!.id]);
      const idOf=new Map(profiles.map(p=>[num(p.id),p.agency_profile_id==null?byEmail.get(String(p.email).toLowerCase()):owned.has(num(p.agency_profile_id))?num(p.agency_profile_id):undefined]));
      const conf=await db.query(`SELECT agent_id AS a, count(*)::int AS received,
          count(*) FILTER (WHERE conf_status IN ('confirmed','cancelled','wrong_number','fake'))::int AS decided,
          count(*) FILTER (WHERE conf_status='confirmed')::int AS confirmed,
          count(*) FILTER (WHERE conf_status='confirmed' AND follow_status IN (${SQL_FOLLOW_DELIVERED}))::int AS delivered,
          count(*) FILTER (WHERE conf_status='confirmed' AND follow_status IN ('returned','returning','lost'))::int AS returned
        FROM orders WHERE conf_agency_id=$1 AND agent_id IS NOT NULL AND created_at>=$2 AND created_at<$3 AND ${teamCountsSql()} GROUP BY 1`,[ctx.shop!.id,from,to]);
      for(const r of conf){const id=idOf.get(num(r.a));if(!id)continue;const a=get(id);a.received+=num(r.received);a.decided+=num(r.decided);a.confirmed+=num(r.confirmed);a.delivered+=num(r.delivered);a.returned+=num(r.returned)}
      const fol=await db.query(`SELECT follow_agent_id AS a, count(*)::int AS ended,
          count(*) FILTER (WHERE follow_status IN (${SQL_FOLLOW_DELIVERED}))::int AS delivered
        FROM orders WHERE follow_agency_id=$1 AND follow_agent_id IS NOT NULL AND follow_status IN ('delivered','exchanged','returned','returning','lost')
          AND coalesce(delivered_at,returned_at,updated_at)>=$2 AND coalesce(delivered_at,returned_at,updated_at)<$3 GROUP BY 1`,[ctx.shop!.id,from,to]);
      for(const r of fol){const id=idOf.get(num(r.a));if(!id)continue;const a=get(id);a.followed+=num(r.ended);a.followDelivered+=num(r.delivered)}
    }catch{/* a store not ready */}
  }
  const pct=(x:number,n:number)=>n>0?x/n:null;
  return people.filter(p=>acc.has(num(p.id))).map(p=>{
    const a=acc.get(num(p.id))!;
    const confRate=pct(a.confirmed,a.decided),delRate=pct(a.delivered,a.delivered+a.returned),folRate=pct(a.followDelivered,a.followed);
    const conf=confRate===null?null:confRate*(delRate??1);
    const parts=[conf,folRate].filter((x):x is number=>x!==null);
    return {id:num(p.id),name:String(p.name),...a,score:parts.length?Math.round(100*parts.reduce((s,x)=>s+x,0)/parts.length):null};
  });
}
