// Suivi › Statistiques — « per date de changement de statut » (the owner's rule, 30 Nov 2026): each order is counted on
// the day its delivery status changed: Livrées the day it became Livrée, Retours the day it became Annulée (its return
// started), Échanges the day it was swapped, Dispatchées the day it left. Never a dispatch cohort (until 30 Nov: the
// parcels sent in the period, then how many of THOSE were delivered — « today » showed 1 livrée out of 37 sent).
// Additive quantities only, never averaged percentages; every rate is ÷ the orders finished in the period (`done`).
import { kfRange, faultOfCourierWords } from '@pilotix/shared';
import { z } from 'zod';
import { Ctx, forbidden, proc } from '../rpc';
import { getSetting } from '../settings';
import { agencyLead, agencyOf, andSql, queueSql } from './agencyscope';
import { actedAtSql } from './alerttouch';
import { swapAtSql } from './courierfees';
import { cancelDaySql, followChangedHintSql, followDaySql } from './statusday';

export const canDeliveryStats = (ctx: Ctx) => agencyOf(ctx) !== null
  ? agencyLead(ctx) && ctx.session.roles.includes('suivi')
  : ctx.shop?.kind !== 'agency' && ctx.shop?.kind !== 'marketer' &&
    (ctx.session.isAdmin || ctx.session.roles.includes('vendeur') || ctx.session.roles.includes('agent_manager'));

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
const SWAPPED = (o: string) => `(${o}.follow_status = 'cancelled' AND ${o}.sub_status = 'annule_swappe')`;
/** The day an order finished its delivery (null: not finished — on the road, or not sent yet). SQL on an orders row. */
export const deliveryDoneSql = (o = 'o') => `CASE
    WHEN ${o}.follow_status = 'delivered' THEN ${o}.delivered_at
    WHEN ${o}.follow_status IN ('returning','returned') THEN ${cancelDaySql(o)}
    WHEN ${SWAPPED(o)} THEN coalesce(${swapAtSql(o)}, ${followDaySql(o)})
    WHEN ${o}.follow_status = 'exchanged' THEN ${followDaySql(o)}
    WHEN ${o}.follow_status IN ('lost','cancelled') AND ${o}.shipped_at IS NOT NULL THEN ${followDaySql(o)}
  END`;
const time = (v: unknown) => (v instanceof Date ? v.getTime() : v === null || v === undefined ? NaN : Date.parse(String(v)));
async function deliveryStats(ctx:Ctx,i:z.infer<typeof input>) {
  if (!canDeliveryStats(ctx)) throw forbidden();
  const {a,b}=kfRange(ctx.now(),i);
  const teams=await getSetting(ctx.db,'teams');
  const scope=queueSql(ctx,'follow');
  // A manager's statistics contain only assigned orders in their follow-up teams, not the free queue.
  const manager=agencyOf(ctx)===null&&!ctx.session.isAdmin&&!ctx.session.roles.includes('vendeur');
  const restricted=manager||ctx.deliveryStatsRestricted===true;
  const managed=ctx.deliveryStatsRestricted ? [...new Set([ctx.session.profile.id,...(ctx.deliveryStatsTeams??[]).flatMap(t=>t.agentIds)])] : manager ? [...new Set([ctx.session.profile.id,...teams.filter(t=>t.managerId===ctx.session.profile.id).flatMap(t=>t.agentIds)])] : [];
  const inRange=(x:string)=>`(${x} >= $1 AND ${x} < $2)`;
  // `o` = the orders that left or finished in the period, each with the day it finished. The inner query first keeps the
  // orders with a date or a history step in the period (a cheap hint), so the days read from the history and the costly
  // checks (intervention, damage) never run on the shop's whole history (OFFSET 0 keeps that order: review, 30 Nov 2026)
  const rows=await ctx.db.query(`SELECT o.id,o.follow_status,o.sub_status,o.ext_status,o.shipped_at,o.delivered_at,o.delivery_attempts,o.done_at,
    o.follow_agent_id,o.follow_agency_id,o.company_id,co.name AS company_name,o.livreur_id,
    COALESCE(o.route_product_id, it.product_id) AS product_id,COALESCE(p.name,it.name) AS product_name,
    CASE WHEN o.follow_status='delivered' AND ${inRange('o.done_at')}
      THEN EXISTS(SELECT 1 FROM (${actedAtSql('o')}) a WHERE a.at>o.shipped_at AND a.at<=COALESCE(o.delivered_at,now())) ELSE false END AS acted,
    CASE WHEN ${inRange('o.done_at')} THEN (EXISTS(SELECT 1 FROM claims c WHERE c.order_id=o.id AND c.reason='damaged')
      OR EXISTS(SELECT 1 FROM order_faults f WHERE f.order_id=o.id AND f.reason='broken')) ELSE false END AS damage
    FROM (SELECT o.*, ${deliveryDoneSql('o')} AS done_at FROM sales o
      WHERE o.follow_status IS NOT NULL AND (${inRange('o.shipped_at')} OR ${followChangedHintSql('o','$1','$2')})${andSql(scope)}${restricted?' AND o.follow_agent_id = ANY($3::bigint[])':''}
      OFFSET 0) o
    LEFT JOIN delivery_companies co ON co.id=o.company_id
    LEFT JOIN LATERAL (SELECT product_id,name FROM order_items WHERE order_id=o.id ORDER BY is_upsell,id LIMIT 1) it ON true
    LEFT JOIN products p ON p.id=COALESCE(o.route_product_id,it.product_id)
    WHERE ${inRange('o.shipped_at')} OR ${inRange('o.done_at')}`,
    [new Date(a).toISOString(),new Date(b).toISOString(),...(restricted?[managed]:[])]);
  const grouped=new Map<string,DeliveryStatsRow>();
  const within=(v:unknown)=>{const t=time(v);return t>=a&&t<b;};
  for(const o of rows) {
    const sent=within(o.shipped_at), done=within(o.done_at);
    if(!sent&&!done)continue;
    const product={key:String(o.product_id??'none'),name:String(o.product_name??'Sans produit')};
    const company={key:String(o.company_id??(o.livreur_id?'own':'none')),name:String(o.company_name??(o.livreur_id?'Livreurs internes':'Sans société'))};
    const t=teams.find(t=>t.agentIds.includes(Number(o.follow_agent_id))||t.managerId===Number(o.follow_agent_id));
    const agencyTeam=ctx.deliveryStatsTeams?.find(t=>t.agentIds.includes(Number(o.follow_agent_id)));
    const team=agencyTeam ? {key:agencyTeam.id,name:agencyTeam.name} : o.follow_agency_id ? {key:'agency:'+o.follow_agency_id,name:'Agence #'+o.follow_agency_id} : t ? {key:t.id,name:t.name} : {key:'none',name:'Non assigné'};
    const k=JSON.stringify([product.key,company.key,team.key]);
    let row=grouped.get(k);
    if(!row){row={product,company,team,totals:blankDeliveryTotals()};grouped.set(k,row);}
    const v=row.totals;
    if(sent)v.sent++;
    if(!done)continue;
    v.done++;
    const status=String(o.follow_status??'');
    if(status==='delivered'){
      v.delivered++; if(o.acted)v.with++;else v.without++;
      const ms=time(o.delivered_at)-time(o.shipped_at);
      if(Number.isFinite(ms)&&ms>=0){v.delayMs+=ms;v.delayN++;}
    }else if((status==='cancelled'&&o.sub_status==='annule_swappe')||status==='exchanged')v.exchanges++;
    else if(status==='returned'||status==='returning')v.returns++;
    else v.other++;
    if(o.damage||faultOfCourierWords(o.ext_status)==='broken')v.damage++;
    // Pilotix's counter records failed attempts. A delivered order adds the successful attempt.
    // A zero on a non-delivered order is not evidence of a known attempt count.
    const failed=Number(o.delivery_attempts);
    if(Number.isFinite(failed)&&failed>=0&&(failed>0||status==='delivered')){v.attempts+=failed+(status==='delivered'?1:0);v.attemptsN++;}
  }
  return {rows:[...grouped.values()]};
}
export const deliveryStatsProcs={
  'suivi.statsOn':proc(null,z.object({}),async(ctx)=>({on:canDeliveryStats(ctx)})),
  'suivi.stats':proc(null,input,deliveryStats),
};
