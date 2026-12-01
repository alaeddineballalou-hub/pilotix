// Suivi › Statistiques — « per date de changement de statut » (the owner's rule, 30 Nov 2026): each order is counted on
// the day its delivery status changed: Livrées the day it became Livrée, Retours the day it became Annulée (its return
// started), Échanges the day it was swapped, Dispatchées the day it left. Never a dispatch cohort (until 30 Nov: the
// parcels sent in the period, then how many of THOSE were delivered — « today » showed 1 livrée out of 37 sent).
// Additive quantities only, never averaged percentages; every rate is ÷ the orders finished in the period (`done`).
import { isShopManager, isShopOwner, SQL_FOLLOW_ON_ROAD } from '@pilotix/shared';
import { kfRange, faultOfCourierWords } from '@pilotix/shared';
import { z } from 'zod';
import { num } from '../db';
import { Ctx, forbidden, proc } from '../rpc';
import { getSetting } from '../settings';
import { agencyLead, agencyOf, andSql, queueSql } from './agencyscope';
import { actedAtSql } from './alerttouch';
import { PICKED_UP_SQL } from './orders';
import { deliveryDoneSql, deliveryOutcomeSql, followChangedHintSql } from './statusday';

export const canDeliveryStats = (ctx: Ctx) => agencyOf(ctx) !== null
  ? agencyLead(ctx) && ctx.session.roles.includes('suivi')
  : ctx.shop?.kind !== 'agency' && ctx.shop?.kind !== 'marketer' &&
    isShopManager(ctx.session);

const input = z.object({
  per: z.enum(['today','yesterday','7','30','month','custom']).default('30'),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});
/** sent: left in the period · done: finished in the period = delivered + returns + exchanges (swapped or exchanged) + other (lost, cancelled by its company) */
export type DeliveryTotals = { sent:number; done:number; delivered:number; without:number; with:number; returns:number; exchanges:number; other:number; damage:number; delayMs:number; delayN:number; attempts:number; attemptsN:number };
export const blankDeliveryTotals = (): DeliveryTotals => ({sent:0,done:0,delivered:0,without:0,with:0,returns:0,exchanges:0,other:0,damage:0,delayMs:0,delayN:0,attempts:0,attemptsN:0});
export function addDeliveryTotals(a: DeliveryTotals,b: DeliveryTotals): DeliveryTotals {
  const x = blankDeliveryTotals();
  for (const k of Object.keys(x) as (keyof DeliveryTotals)[]) x[k]=a[k]+b[k];
  return x;
}
export type DeliveryGroup = {key:string;name:string;totals:DeliveryTotals};
export type DeliveryStatsRow = {product: {key:string;name:string}; company:{key:string;name:string}; team:{key:string;name:string}; totals:DeliveryTotals};
/** « Argent dehors » now, by product × company × team: `n` parcels its company has (not delivered, not cancelled, alerts
 *  included) and `da` the money they bring back (outMoney). Not a period's: it never follows the dates. */
export type DeliveryOutRow = {product:{key:string;name:string}; company:{key:string;name:string;id:number|null;kind:string|null}; team:{key:string;name:string}; n:number; da:number};
/**
 * What a parcel on the road brings back (the owner, 1 Dec 2026: « money outside in en cours, not delivered, not cancel »,
 * then « do not count the delivery fees for company »): what its client pays, less its company's fee — the cost kept on
 * the parcel, else its delivery price. The shop's own livreurs hand back the whole amount (their pay is apart), as in
 * Caisse. Never below 0 (an exchange its client pays nothing for).
 */
export function outMoney(o:{total:unknown;delivery_cost:unknown;delivery_fee:unknown;livreur_id:unknown;company_kind:unknown}): number {
  const own=o.company_kind==='own'||!!o.livreur_id;
  const fee=own?0:num(o.delivery_cost)||num(o.delivery_fee);
  return Math.max(0,num(o.total)-fee);
}
export function summarizeDeliveryRows(rows:DeliveryStatsRow[]) {
  return rows.reduce((a,r)=>addDeliveryTotals(a,r.totals),blankDeliveryTotals());
}
export function groupDeliveryRows(rows:DeliveryStatsRow[], group:'product'|'company'|'team'): DeliveryGroup[] {
  const map = new Map<string,DeliveryGroup>();
  for (const r of rows) {
    const g=r[group]; const old=map.get(g.key);
    map.set(g.key,{...g,totals:addDeliveryTotals(old?.totals??blankDeliveryTotals(),r.totals)});
  }
  return [...map.values()];
}
const time = (v: unknown) => (v instanceof Date ? v.getTime() : v === null || v === undefined ? NaN : Date.parse(String(v)));
async function deliveryStats(ctx:Ctx,i:z.infer<typeof input>) {
  if (!canDeliveryStats(ctx)) throw forbidden();
  const {a,b}=kfRange(ctx.now(),i);
  const teams=await getSetting(ctx.db,'teams');
  const scope=queueSql(ctx,'follow');
  // A manager's statistics contain only assigned orders in their follow-up teams, not the free queue.
  const manager=agencyOf(ctx)===null&&!isShopOwner(ctx.session);
  const restricted=manager||ctx.deliveryStatsRestricted===true;
  const managed=ctx.deliveryStatsRestricted ? [...new Set([ctx.session.profile.id,...(ctx.deliveryStatsTeams??[]).flatMap(t=>t.agentIds)])] : manager ? [...new Set([ctx.session.profile.id,...teams.filter(t=>t.managerId===ctx.session.profile.id).flatMap(t=>t.agentIds)])] : [];
  const inRange=(x:string)=>`(${x} >= $1 AND ${x} < $2)`;
  // `o` = the orders that left or finished in the period, each with the day it finished. The inner query first keeps the
  // orders with a date or a history step in the period (a cheap hint), so the days read from the history and the costly
  // checks (intervention, damage) never run on the shop's whole history (OFFSET 0 keeps that order: review, 30 Nov 2026)
  const rows=await ctx.db.query(`SELECT o.id,o.follow_status,o.sub_status,o.ext_status,o.shipped_at,o.delivered_at,o.delivery_attempts,o.done_at,o.outcome,
    o.follow_agent_id,o.follow_agency_id,o.company_id,co.name AS company_name,o.livreur_id,
    COALESCE(o.route_product_id, it.product_id) AS product_id,COALESCE(p.name,it.name) AS product_name,
    CASE WHEN o.follow_status='delivered' AND ${inRange('o.done_at')}
      THEN EXISTS(SELECT 1 FROM (${actedAtSql('o')}) a WHERE a.at>o.shipped_at AND a.at<=COALESCE(o.delivered_at,now())) ELSE false END AS acted,
    CASE WHEN ${inRange('o.done_at')} THEN (EXISTS(SELECT 1 FROM claims c WHERE c.order_id=o.id AND c.reason='damaged')
      OR EXISTS(SELECT 1 FROM order_faults f WHERE f.order_id=o.id AND f.reason='broken')) ELSE false END AS damage
    FROM (SELECT o.*, ${deliveryDoneSql('o')} AS done_at, ${deliveryOutcomeSql('o')} AS outcome FROM sales o
      WHERE o.follow_status IS NOT NULL AND ${followChangedHintSql('o','$1','$2',['shipped_at'])}${andSql(scope)}${restricted?' AND o.follow_agent_id = ANY($3::bigint[])':''}
      OFFSET 0) o
    LEFT JOIN delivery_companies co ON co.id=o.company_id
    LEFT JOIN LATERAL (SELECT product_id,name FROM order_items WHERE order_id=o.id ORDER BY is_upsell,id LIMIT 1) it ON true
    LEFT JOIN products p ON p.id=COALESCE(o.route_product_id,it.product_id)
    WHERE ${inRange('o.shipped_at')} OR ${inRange('o.done_at')}`,
    [new Date(a).toISOString(),new Date(b).toISOString(),...(restricted?[managed]:[])]);
  const grouped=new Map<string,DeliveryStatsRow>();
  const within=(v:unknown)=>{const t=time(v);return t>=a&&t<b;};
  // an order's product, company and team: the same three keys for the period's rows and for « Argent dehors »
  const keysOf=(o:any)=>{
    const product={key:String(o.product_id??'none'),name:String(o.product_name??'Sans produit')};
    const company={key:String(o.company_id??(o.livreur_id?'own':'none')),name:String(o.company_name??(o.livreur_id?'Livreurs internes':'Sans société'))};
    const t=teams.find(t=>t.agentIds.includes(Number(o.follow_agent_id))||t.managerId===Number(o.follow_agent_id));
    const agencyTeam=ctx.deliveryStatsTeams?.find(t=>t.agentIds.includes(Number(o.follow_agent_id)));
    const team=agencyTeam ? {key:agencyTeam.id,name:agencyTeam.name} : o.follow_agency_id ? {key:'agency:'+o.follow_agency_id,name:'Agence #'+o.follow_agency_id} : t ? {key:t.id,name:t.name} : {key:'none',name:'Non assigné'};
    return {product,company,team};
  };
  for(const o of rows) {
    const sent=within(o.shipped_at), done=within(o.done_at);
    if(!sent&&!done)continue;
    const {product,company,team}=keysOf(o);
    const k=JSON.stringify([product.key,company.key,team.key]);
    let row=grouped.get(k);
    if(!row){row={product,company,team,totals:blankDeliveryTotals()};grouped.set(k,row);}
    const v=row.totals;
    if(sent)v.sent++;
    if(!done)continue;
    v.done++;
    const status=String(o.follow_status??''), outcome=String(o.outcome??'');
    if(outcome==='delivered'){
      v.delivered++; if(o.acted)v.with++;else v.without++;
      const ms=time(o.delivered_at)-time(o.shipped_at);
      if(Number.isFinite(ms)&&ms>=0){v.delayMs+=ms;v.delayN++;}
    }else if(outcome==='exchange')v.exchanges++;
    else if(outcome==='return')v.returns++;
    else v.other++;
    if(o.damage||faultOfCourierWords(o.ext_status)==='broken')v.damage++;
    // Pilotix's counter records failed attempts. A delivered order adds the successful attempt.
    // A zero on a non-delivered order is not evidence of a known attempt count.
    const failed=Number(o.delivery_attempts);
    if(Number.isFinite(failed)&&failed>=0&&(failed>0||status==='delivered')){v.attempts+=failed+(status==='delivered'?1:0);v.attemptsN++;}
  }
  // « Argent dehors » (the owner's choice 3, 1 Dec 2026): every parcel its company has right now — Suivi › En livraison's
  // parcels (one handed over and not taken yet is still in Dispatchées), whatever day it left. Money: « only for super
  // admin [and] seller » (the owner, 1 Dec 2026) — never an agent manager nor an agency, so `null` for them (not sent)
  if(agencyOf(ctx)!==null||!isShopOwner(ctx.session))return {rows:[...grouped.values()],out:null as DeliveryOutRow[]|null};
  const road=await ctx.db.query(`SELECT o.total,o.delivery_fee,o.delivery_cost,o.livreur_id,o.company_id,co.name AS company_name,co.kind AS company_kind,
    o.follow_agent_id,o.follow_agency_id,COALESCE(o.route_product_id, it.product_id) AS product_id,COALESCE(p.name,it.name) AS product_name
    FROM sales o
    LEFT JOIN delivery_companies co ON co.id=o.company_id
    LEFT JOIN LATERAL (SELECT product_id,name FROM order_items WHERE order_id=o.id ORDER BY is_upsell,id LIMIT 1) it ON true
    LEFT JOIN products p ON p.id=COALESCE(o.route_product_id,it.product_id)
    WHERE o.follow_status IN (${SQL_FOLLOW_ON_ROAD}) AND ${PICKED_UP_SQL('o')}${andSql(scope)}`);
  const out=new Map<string,DeliveryOutRow>();
  for(const o of road){
    const {product,company,team}=keysOf(o);
    const k=JSON.stringify([product.key,company.key,team.key]);
    let row=out.get(k);
    if(!row){row={product,company:{...company,id:o.company_id==null?null:num(o.company_id),kind:o.company_kind??(o.livreur_id?'own':null)},team,n:0,da:0};out.set(k,row);}
    row.n++;row.da+=outMoney(o);
  }
  return {rows:[...grouped.values()],out:[...out.values()] as DeliveryOutRow[]|null};
}
export const deliveryStatsProcs={
  'suivi.statsOn':proc(null,z.object({}),async(ctx)=>({on:canDeliveryStats(ctx)})),
  'suivi.stats':proc(null,input,deliveryStats),
};
