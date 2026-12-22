// A seller's bill with a plan counts an order like Paie: one confirmation per different product ordered, at its price, and the real upsell.
// Before (22 Dec 2026), a product or a colour changed was billed three times: the old one, the new one, and an upsell.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_MANAGEMENT_PLAN, NO_AGENCY_PRICES } from '@pilotix/shared';
import { call, Ctx, login, migrate, migrateAll, pgliteTenancy, seedBase, shopCtx, shopStatus, provisionShop } from '../index';

const PW='Agency-Test-Password-123!';
const ym=(ms:number)=>new Date(ms+3600000).toISOString().slice(0,7);

test('a seller’s bill: one confirmation per product ordered, a change is never an upsell, only what is sold in addition is',async()=>{
 const {PGlite}=await import('@electric-sql/pglite');const pg=new PGlite();const t=pgliteTenancy(pg as any);
 try{
  await migrate(t.shop('public'),sql=>t.exec('public',sql));
  await seedBase(t.shop('public'),{name:'Pilotix',email:'platform-test@example.dz',password:PW});
  await migrateAll(t);
  const business=(await t.platform.query("SELECT id FROM platform.plans WHERE code='business'"))[0];
  const owner={name:'Owner',email:'owner-ppm@example.dz'};
  const store=await provisionShop(t,{name:'Example Seller',owner,password:PW,verified:true,kind:'store',planId:Number(business.id),trialDays:30});
  const agency=await provisionShop(t,{name:'Example Agency',owner,password:PW,verified:true,kind:'agency',planId:null,trialDays:0});
  let clock=Date.now()+60000;
  const ctx=async(s:any,email=owner.email):Promise<Ctx>=>({db:t.shop(s.schema),session:await login(t.shop(s.schema),email,PW),shop:shopCtx(s,shopStatus(s,clock,3)),t,now:()=>clock,emit:()=>{}});
  const chief=await ctx(agency),seller=await ctx(store);
  const rpc=(c:Ctx,n:string,i:any={})=>call(n,c,i) as Promise<any>;
  await t.platform.query('UPDATE platform.shops SET agency_verified_at=now() WHERE id=$1',[agency.id]);
  await rpc(chief,'agency.prices',{prices:{...NO_AGENCY_PRICES,perConfirmed:5}});
  const prod=async(name:string,price:number,vs:[string,number][],service=false)=>{
   const id=Number((await seller.db.query("INSERT INTO products(name,sku,price,is_service) VALUES($1,$1,$2,$3) RETURNING id",[name,price,service]))[0].id);
   const v:number[]=[];
   for(const [title,p] of vs)v.push(Number((await seller.db.query("INSERT INTO product_variants(product_id,title,sku,price) VALUES($1,$2,$3,$4) RETURNING id",[id,title,name+title,p]))[0].id));
   return {id,v};
  };
  const std=await prod('STD',9950,[['Noir',9950],['Rouge',9950]]),cuir=await prod('CUIR',17950,[['Bleu',17950],['16P',14950]]),hat=await prod('HAT',1600,[['B',1600]]),mount=await prod('SRV',1000,[['S',1000]],true);
  const created=await rpc(chief,'users.create',{name:'Nora',email:'nora-ppm@example.dz',phone:'0712345678',password:PW,roles:['confirmation']});
  const link=await rpc(chief,'agency.request',{storeId:store.id,tasks:['confirmation','suivi']});
  await rpc(seller,'partners.answer',{id:link.id,accept:true,products:null});
  const mapped=Number((await seller.db.query('SELECT id FROM profiles WHERE agency_id=$1 AND agency_profile_id=$2',[agency.id,created.id]))[0].id);
  const cfg=(trigger:'confirmed'|'delivered')=>({...structuredClone(DEFAULT_MANAGEMENT_PLAN),method:'tier' as const,trigger,ranges:[{from:0,to:2000,amount:40},{from:2001,to:5000,amount:60},{from:5001,to:10000,amount:80},{from:10001,to:15000,amount:100},{from:15001,to:null,amount:120}],upsell:{enabled:true,method:'qty' as const,rate:0,trigger:'delivered' as const,ruleVersion:2 as const}});
  type I={productId:number;variantId:number;qty:number};
  const I=(p:{id:number;v:number[]},k:number,qty:number):I=>({productId:p.id,variantId:p.v[k],qty});
  const cases:[string,I[],I[],number,number?][]=[
   ['nothing changed',[I(std,0,1)],[I(std,0,1)],80],
   ['a colour changed',[I(std,0,1)],[I(std,1,1)],80],
   ['a product changed for a dearer one: the new one\u2019s price only',[I(std,0,1)],[I(cuir,0,1)],120],
   ['two changed for two dearer ones',[I(std,0,2)],[I(cuir,1,2)],100],
   ['a second piece',[I(std,0,1)],[I(std,0,2)],160],
   ['a second piece in another colour',[I(std,0,1)],[I(std,0,1),I(std,1,1)],160],
   ['a hat added',[I(std,0,1)],[I(std,0,1),I(hat,0,1)],120],
   ['a product changed and a hat added',[I(std,0,1)],[I(cuir,0,1),I(hat,0,1)],160],
   ['a service added',[I(std,0,1)],[I(std,0,1),I(mount,0,1)],80],
   ['two products ordered by the customer himself: one confirmation each, as Paie',[I(std,0,1),I(hat,0,1)],[I(std,0,1),I(hat,0,1)],120],
   ['two of the same ordered by the customer himself: one confirmation',[I(std,0,2)],[I(std,0,2)],80],
   ['two of the same ordered by himself, a third sold',[I(std,0,2)],[I(std,0,3)],160],
   ['a second piece with a remise: never paid',[I(std,0,1)],[I(std,0,2)],80,500],
  ];
  let n=0;
  for(const trigger of ['delivered','confirmed'] as const){
   const plan=await rpc(chief,'management.planSave',{name:'Tiers '+trigger,kind:'billing',configuration:cfg(trigger)});
   await rpc(chief,'management.billingPropose',{linkId:link.id,productId:0,planId:plan.id});
   const pending=(await rpc(seller,'partners.link',{id:link.id})).planTerms.find((x:any)=>x.status==='pending');
   await rpc(seller,'partners.decidePlan',{id:link.id,termId:pending.id,accept:true});
   clock+=2000;
   let last=(await rpc(seller,'partners.link',{id:link.id})).bill.total;
   for(const [name,from,to,want,remise] of cases){
    n++;
    const o=await rpc(seller,'orders.create',{customerName:'Client',phone:'06615566'+String(10+n),wilayaId:31,commune:'Oran',items:from});
    await seller.db.query('UPDATE orders SET agent_id=$2,conf_agency_id=$3 WHERE id=$1',[o.id,mapped,agency.id]);
    await rpc(seller,'orders.update',{id:o.id,items:to,...(remise?{discount:remise}:{})});
    await seller.db.query("UPDATE orders SET conf_status='confirmed',confirmed_at=$2,follow_status='delivered',delivered_at=$3,follow_agent_id=$4,follow_agency_id=$5 WHERE id=$1",[o.id,new Date(clock+1000).toISOString(),new Date(clock+2000).toISOString(),mapped,agency.id]);
    clock+=3000;
    const bill=(await rpc(seller,'partners.link',{id:link.id})).bill;
    assert.equal(bill.total-last,want,`${trigger}: ${name}`);
    last=bill.total;
   }
  }
 }finally{await pg.close()}
});
