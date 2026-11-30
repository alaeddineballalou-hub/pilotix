import assert from 'node:assert/strict';
import { before,test } from 'node:test';
import { call, Ctx, Db, setSetting } from '../index';
import { kfRange } from '@pilotix/shared';
import { EMAILS, setup } from './harness';
import { groupDeliveryRows, summarizeDeliveryRows } from '../modules/deliveryStats';
import { cancelDaySql, confDaySql } from '../modules/statusday';
import { CONF_DONE_BAD } from '@pilotix/shared';
let db:Db;
let as:(email:string)=>Promise<Ctx>;
before(async()=>{({db,as}=await setup(300));});
const P={per:'30'} as const;
const iso=(t:number)=>new Date(t).toISOString();
test('delivery statistics count each order on the day its status changed and preserve totals for every grouping',async()=>{
 const owner=await as(EMAILS.vendeur);
 const result=await call('suivi.stats',owner,P);
 const t=summarizeDeliveryRows(result.rows);
 const {a,b}=kfRange(owner.now(),P);
 const R=[iso(a),iso(b)];
 const n=async(where:string)=>Number((await db.query(`SELECT count(*)::int AS n FROM sales o WHERE ${where}`,R))[0].n);
 assert.equal(t.sent,await n('shipped_at >= $1 AND shipped_at < $2'));
 assert.equal(t.delivered,await n(`follow_status='delivered' AND delivered_at >= $1 AND delivered_at < $2`));
 // the whole history, without the period hint: the hint must never drop an order
 assert.equal(t.returns,await n(`follow_status IN ('returning','returned') AND ${cancelDaySql('o')} >= $1 AND ${cancelDaySql('o')} < $2`));
 assert.ok(t.delivered>0,'the demo shop has deliveries in the last 30 days');
 assert.equal(t.delivered,t.with+t.without);
 assert.equal(t.done,t.delivered+t.returns+t.exchanges+t.other);
 for(const g of ['product','company','team'] as const){
   const list=groupDeliveryRows(result.rows,g);
   assert.equal(list.reduce((n,r)=>n+r.totals.sent,0),t.sent);
   assert.equal(list.reduce((n,r)=>n+r.totals.done,0),t.done);
   assert.equal(list.reduce((n,r)=>n+r.totals.delayN,0),t.delayN);
   assert.equal(list.reduce((n,r)=>n+r.totals.attemptsN,0),t.attemptsN);
 }
});
// The bug (owner, 30 Nov 2026): « Aujourd'hui » took the parcels sent today, then counted how many of THOSE were
// delivered — 1 livrée out of 37 sent, on a day with many deliveries of parcels sent earlier.
test('a parcel sent days ago and delivered or cancelled today counts today; one sent today counts only as sent',async()=>{
 const owner=await as(EMAILS.vendeur);
 const T={per:'today'} as const;
 const {a,b}=kfRange(owner.now(),T);
 const today=iso(a+(b-a)/2), old=iso(a-10*86400000);
 const ids=(await db.query(`SELECT id FROM orders WHERE NOT is_exchange ORDER BY id LIMIT 3`)).map((r:any)=>Number(r.id));
 const [x,y,z]=ids;
 // x and y on the road since 10 days, z not sent yet
 await db.query(`UPDATE orders SET follow_status='out_for_delivery',sub_status=NULL,shipped_at=$2,delivered_at=NULL,returning_at=NULL,returned_at=NULL WHERE id = ANY($1::bigint[])`,[[x,y],old]);
 await db.query(`UPDATE orders SET follow_status='to_prepare',sub_status=NULL,shipped_at=NULL,delivered_at=NULL,returning_at=NULL,returned_at=NULL WHERE id=$1`,[z]);
 const before=summarizeDeliveryRows((await call('suivi.stats',owner,T)).rows);
 await db.query(`UPDATE orders SET follow_status='delivered',delivered_at=$2 WHERE id=$1`,[x,today]);
 await db.query(`UPDATE orders SET follow_status='returning',returning_at=$2 WHERE id=$1`,[y,today]);
 await db.query(`UPDATE orders SET follow_status='out_for_delivery',shipped_at=$2 WHERE id=$1`,[z,today]);
 const after=summarizeDeliveryRows((await call('suivi.stats',owner,T)).rows);
 assert.equal(after.delivered-before.delivered,1,'delivered today, sent 10 days ago');
 assert.equal(after.returns-before.returns,1,'cancelled today, sent 10 days ago');
 assert.equal(after.done-before.done,2);
 assert.equal(after.sent-before.sent,1,'only z left today');
 // z is on the road: never finished, so no rate counts it
 assert.equal(after.done,after.delivered+after.returns+after.exchanges+after.other);
});
// Review, 30 Nov 2026: a parcel its company cancelled keeps its cancel day when the depot receives it later; a parcel
// cancelled again after going back on the road counts on its new day (through the real status change).
test('a company-cancelled parcel received at the depot today counts on its cancel day, not today',async()=>{
 const owner=await as(EMAILS.vendeur);
 const {a,b}=kfRange(owner.now(),{per:'today'});
 const cancelDay=iso(a-5*86400000), left=iso(a-12*86400000);
 const [x]=(await db.query(`SELECT id FROM orders WHERE NOT is_exchange AND follow_status IS NOT NULL ORDER BY id LIMIT 1 OFFSET 7`)).map((r:any)=>Number(r.id));
 await db.query(`UPDATE orders SET follow_status='cancelled',sub_status=NULL,shipped_at=$2,delivered_at=NULL,returning_at=NULL,returned_at=NULL,updated_at=$3 WHERE id=$1`,[x,left,cancelDay]);
 await db.query(`INSERT INTO order_events (order_id,at,kind,from_value,to_value) VALUES ($1,$2,'follow_status','shipped','cancelled')`,[x,cancelDay]);
 const today0=summarizeDeliveryRows((await call('suivi.stats',owner,{per:'today'})).rows);
 const week0=summarizeDeliveryRows((await call('suivi.stats',owner,{per:'7'})).rows);
 await call('orders.setFollow',await as(EMAILS.admin),{ids:[x],status:'returned'});
 const today1=summarizeDeliveryRows((await call('suivi.stats',owner,{per:'today'})).rows);
 const week1=summarizeDeliveryRows((await call('suivi.stats',owner,{per:'7'})).rows);
 assert.equal(today1.returns-today0.returns,0,'cancelled 5 days ago: not a return of today');
 assert.equal(week1.done,week0.done,'still finished on its cancel day');
 assert.equal(week1.returns-week0.returns,1);
 const day={from:iso(a),to:iso(b)};
 const listed=(await call('orders.list',owner,{ids:[x],follow:['returning','returned'],dateField:'cancel_at',...day,pageSize:50})).rows.map((o:any)=>Number(o.id));
 assert.ok(!listed.includes(x),'not in today’s Annulées › Retours either');
});
test('a parcel cancelled again after going back on the road counts on its new cancel day',async()=>{
 const owner=await as(EMAILS.vendeur), admin=await as(EMAILS.admin);
 const {a}=kfRange(owner.now(),{per:'today'});
 const [x]=(await db.query(`SELECT id FROM orders WHERE NOT is_exchange AND follow_status IS NOT NULL ORDER BY id LIMIT 1 OFFSET 8`)).map((r:any)=>Number(r.id));
 await db.query(`UPDATE orders SET follow_status='returning',sub_status=NULL,shipped_at=$2,delivered_at=NULL,returning_at=$3,returned_at=NULL,cashed=false WHERE id=$1`,[x,iso(a-20*86400000),iso(a-15*86400000)]);
 await call('orders.setFollow',admin,{ids:[x],status:'out_for_delivery'});
 const before=summarizeDeliveryRows((await call('suivi.stats',owner,{per:'today'})).rows);
 await call('orders.setFollow',admin,{ids:[x],status:'returning'});
 const after=summarizeDeliveryRows((await call('suivi.stats',owner,{per:'today'})).rows);
 assert.equal(after.returns-before.returns,1,'cancelled again today');
});
test('Terminé › Annulées lists cancellations by the day they happened, not the day the order was created',async()=>{
 const owner=await as(EMAILS.vendeur);
 const {a,b}=kfRange(owner.now(),{per:'today'});
 const today=iso(a+(b-a)/2), old=iso(a-20*86400000);
 const [r,c]=(await db.query(`SELECT id FROM orders WHERE NOT is_exchange ORDER BY id DESC LIMIT 2`)).map((x:any)=>Number(x.id));
 await db.query(`UPDATE orders SET created_at=$2,follow_status='returning',returning_at=$3,returned_at=NULL WHERE id=$1`,[r,old,today]);
 await db.query(`UPDATE orders SET created_at=$2,conf_status='cancelled',follow_status=NULL WHERE id=$1`,[c,old]);
 await db.query(`INSERT INTO order_events (order_id,at,kind,from_value,to_value) VALUES ($1,$2,'conf_status','new','cancelled')`,[c,today]);
 const day={from:iso(a),to:iso(b)};
 const shown=async(f:Record<string,unknown>)=>(await call('orders.list',owner,{...f,...day,pageSize:50})).rows.map((o:any)=>Number(o.id));
 assert.ok((await shown({ids:[r],follow:['returning','returned'],dateField:'cancel_at'})).includes(r));
 assert.ok(!(await shown({ids:[r],follow:['returning','returned']})).includes(r),'by creation date it is 20 days old');
 assert.ok((await shown({ids:[c],conf:['cancelled'],dateField:'conf_at'})).includes(c));
 const whole=Number((await db.query(`SELECT count(*)::int AS n FROM orders o WHERE NOT o.is_exchange AND o.conf_status='cancelled' AND ${confDaySql('o')} >= $1 AND ${confDaySql('o')} < $2`,[day.from,day.to]))[0].n);
 assert.equal((await call('orders.list',owner,{conf:['cancelled'],dateField:'conf_at',...day,pageSize:1})).total,whole,'the hint never drops an order');
 assert.ok(!(await shown({ids:[c],conf:['cancelled']})).includes(c),'by creation date it is 20 days old');
});
// Owner, 30 Nov 2026 (« YES SAME »): Terminé's tiles count like Suivi › Statistiques, and each tile matches its list.
test('Terminé counts delivered, returns and finished parcels like the statistics; its tiles match its lists',async()=>{
 const owner=await as(EMAILS.vendeur);
 const {a,b}=kfRange(owner.now(),P);
 const day={from:iso(a),to:iso(b)};
 const t=summarizeDeliveryRows((await call('suivi.stats',owner,P)).rows);
 const r:any=await call('orders.cancelReport',owner,day);
 assert.equal(r.returns.delivered,t.delivered);
 assert.equal(r.returns.n,t.returns);
 assert.equal(r.returns.done,t.done,'the same finished parcels: the same delivery performance');
 assert.ok(t.done>0);
 const total=async(f:Record<string,unknown>)=>((await call('orders.list',owner,{...f,...day,pageSize:1})) as any).total;
 assert.equal(r.conf.n,await total({conf:[...CONF_DONE_BAD],dateField:'conf_at'}));
 assert.equal(r.returns.n,await total({follow:['returning','returned'],dateField:'cancel_at'}));
});
test('ordinary agents cannot retrieve delivery statistics; manager is limited to their own assigned team',async()=>{
 const agent=await as(EMAILS.suivi);
 assert.deepEqual(await call('suivi.statsOn', agent, {}), { on: false });
 await assert.rejects(call('suivi.stats',agent,P));
 const manager=await as(EMAILS.manager);
 assert.deepEqual(await call('suivi.statsOn', manager, {}), { on: true });
 const m=manager.session.profile.id;
 const a=agent.session.profile.id;
 await setSetting(db,'teams',[{id:'test-team',name:'Test team',managerId:m,agentIds:[a]}]);
 const result=await call('suivi.stats',manager,P);
 const range=kfRange(manager.now(),P);
 const expected=await db.query('SELECT count(*)::int AS n FROM sales WHERE shipped_at >= $1 AND shipped_at < $2 AND follow_agent_id=ANY($3::bigint[])',[iso(range.a),iso(range.b),[m,a]]);
 assert.equal(summarizeDeliveryRows(result.rows).sent,Number(expected[0].n));
});
