import { z } from 'zod';
import { isoDateTime } from '../zodkit';
import { proc, forbidden, bad, notFound, takeActionLocks, AppError } from '../rpc';
/** A change that met another one in progress: try again. */
const conflict=(m:string)=>new AppError('conflict',m);
import { AGENCY_JOBS, agentPlanTask, DEFAULT_MANAGEMENT_PLAN, expandRoles, jobIsOpen, type ManagementPlanConfig, MARKETING_JOBS, MARKETING_PAY_TASKS, PAY_TASK_ROLE, payTasksIn, payTasksOfJob, PLAN_LIMITS, type Role, simulateManagementPlan, validatePriceBrackets } from '@pilotix/shared';

import { payBoss } from './paymanagers';
import { jobSetup } from './agencyjobs';
import { agencyAdmin, agencyAgentScores, agencyPayroll, billingTargets, json, period, proposeBilling } from './planledger';

const Amount = z.number().finite().min(0).max(PLAN_LIMITS.amountMax);
const Pct = z.number().finite().min(0).max(PLAN_LIMITS.percentMax);
const Config = z.object({
  agentTask: z.enum(['confirmation','suivi','superviseur','depot','directeur','client_manager','sav','reclamation','sponsor']).optional(),
  method: z.enum(['none','fixed','percent','tier']),
  trigger: z.enum(['confirmed','delivered','prepared']),
  rate: Amount,
  tiers: z.tuple([Amount,Amount,Amount]),
  thresholds: z.tuple([Amount,Amount]).optional(),
  ranges: z.array(z.object({from:z.number().int().min(0),to:z.number().int().min(0).nullable(),amount:Amount})).min(1).max(PLAN_LIMITS.rangesMax).optional(),
  monthly: Amount,
  // an agency Directeur's share of the month's net profit, in % (shared/management-plans.ts › profitRate)
  profitRate: z.number().int().min(0).max(100).optional(),
  // a marketing agency's plan: DA per ad set réussi, the bonus once a month after N réussis (shared/management-plans.ts)
  perSuccess: Amount.optional(),
  successBonus: z.object({ after:z.number().int().min(1).max(PLAN_LIMITS.bonusThresholdMax), amount:Amount }).strict().nullable().optional(),
  bonus: z.object({ enabled:z.boolean(),threshold:z.number().int().min(0).max(PLAN_LIMITS.bonusThresholdMax),amount:Amount }),
  upsell: z.object({ enabled:z.boolean(),method:z.enum(['double','qty','fixed','percent']),rate:Amount,trigger:z.enum(['confirmed','delivered']),ruleVersion:z.literal(2).optional() }),
}).strict();
const Kind = z.enum(['billing','agent']);
const Id = z.number().int().positive();
/** Only current assignments block deletion. Historical accepted contract terms remain immutable. */
async function livePlanIds(ctx:any, db:any, forEdit=false):Promise<Set<number>> {
  const assigned=await db.query('SELECT DISTINCT plan_id FROM management_plan_assignments');
  const ids=new Set<number>(assigned.map((r:any)=>Number(r.plan_id)));
  // a plan given to someone in Paie (pay.ts › pay_plan_slots) is in use too (the owner, 10 Dec 2026: its card said
  // « Libre » while Adel had it): never deleted or archived. Its prices can change (`forEdit`, Paie step 1, 11 Dec 2026:
  // « Dupliquez-le » made an agent move to another plan and back): the change then reaches its holders from a day the owner
  // picks, or nobody (management.planSave › apply)
  if(!forEdit)for(const r of await db.query('SELECT DISTINCT plan_id FROM pay_plan_slots'))ids.add(Number(r.plan_id));
  if(ctx.shop?.kind==='agency'){
    const seller=await db.query(`
      SELECT DISTINCT bt.plan_id
      FROM management_billing_terms bt
      JOIN platform.agency_links l ON l.id=bt.link_id
      WHERE l.agency_id=$1 AND l.status='active' AND bt.plan_id IS NOT NULL
      AND (bt.status='pending' OR (bt.status='accepted' AND NOT EXISTS (
        SELECT 1 FROM management_billing_terms newer
        WHERE newer.link_id=bt.link_id AND newer.product_id=bt.product_id
          AND newer.status='accepted'
          AND (newer.effective_at>bt.effective_at OR (newer.effective_at=bt.effective_at AND newer.id>bt.id))
      )))
    `,[ctx.shop.id]);
    for(const r of seller)ids.add(Number(r.plan_id));
  }
  return ids;
}

/** The fee templates and the agency's seller prices (Paie et tarifs): the admin, or a person he chose. */
export async function needSellerAdmin(ctx: any) {
  // (a marketing agency's « Paie et tarifs » too: the owner's choices of 17 Dec 2026)
  await payBoss(ctx);
}
/** The space a plan is saved in: a marketing agency's plans are its own kind (validPlan). */
type Space = 'store' | 'agency' | 'marketer';
const spaceOf = (ctx: any): Space => (ctx.shop?.kind === 'agency' || ctx.shop?.kind === 'marketer' ? ctx.shop.kind : 'store');
/** The pay jobs that exist in a confirmation agency only (shared/pay.ts › PAY_TASKS). */
const AGENCY_ONLY = ['directeur', 'client_manager', 'sav', 'reclamation'] as const;
/** The name of the plan Pilotix makes for each job (management.rolePlans). */
const ROLE_PLAN_NAME: Record<string, string> = { directeur: 'Directeur', client_manager: 'Client manager', superviseur: 'Agent superviseur', confirmation: 'Agent confirmation', suivi: 'Agent suivi', sav: 'Agent SAV', reclamation: 'Agent réclamation' };
/** A marketing agency's: its jobs (shared/agency-jobs.ts › MARKETING_JOBS). */
const MK_PLAN_NAME: Record<string, string> = { directeur: 'Directeur', client_manager: 'Client manager', superviseur: 'Superviseur (son équipe)', sponsor: 'Agent sponsor' };
/**
 * A marketing agency's plan (the owner, 17 Dec 2026, choice 5): one of its jobs, any mix of a salary, an amount per ad set
 * réussi, a % of the net profit and a bonus after N réussis — never an amount per order, an upsell or an order bonus.
 * Those pieces exist in a marketing agency only.
 */
function validMarketingPlan(c: z.infer<typeof Config>, kind: 'billing'|'agent', space: Space) {
  const mk = (c.perSuccess ?? 0) > 0 || !!c.successBonus;
  if (space !== 'marketer') {
    if (mk || c.agentTask === 'sponsor') throw bad('Ce plan existe seulement dans une agence marketing');
    return;
  }
  if (kind === 'billing') throw bad('Les prix de vos vendeurs se règlent dans Vendeurs');
  if (!(MARKETING_PAY_TASKS as readonly string[]).includes(agentPlanTask(c))) throw bad('Ce travail n’existe pas dans une agence marketing');
  if (c.method !== 'none') throw bad('Un plan marketing ne paie pas de commande : salaire, ad set réussi, % du profit ou bonus');
  if (c.upsell.enabled) throw bad('Un plan marketing ne compte pas d’upsell');
  if (c.bonus.enabled) throw bad('Le bonus d’un plan marketing se compte en ad sets réussis');
  if (c.successBonus && c.successBonus.amount <= 0) throw bad('Donnez le montant du bonus');
}
function validPlan(c: z.infer<typeof Config>, kind: 'billing'|'agent', space: Space = 'store') {
  validMarketingPlan(c, kind, space);
  if (kind === 'billing' && c.agentTask !== undefined) throw bad('Le type confirmation / suivi est réservé aux plans Agent Pay');
  if (kind === 'agent' && agentPlanTask(c) === 'suivi') {
    if (c.trigger !== 'delivered') throw bad('Un plan de suivi est rémunéré à la livraison');
    if (c.upsell.enabled) throw bad('Les plans de suivi ne comptent pas les upsells');
  }
  // a dépôt plan pays each order prepared; a team leader's plan, his team's delivered orders
  if (kind === 'agent' && agentPlanTask(c) === 'depot') {
    if (c.trigger !== 'prepared') throw bad('Un plan de dépôt est rémunéré à la préparation');
    if (c.upsell.enabled) throw bad('Les plans de dépôt ne comptent pas les upsells');
  }
  // an agency's Directeur, Client manager, SAV and réclamation agents: paid when the orders are delivered, no upsell
  if (kind === 'agent' && (AGENCY_ONLY as readonly string[]).includes(agentPlanTask(c))) {
    if (c.trigger !== 'delivered') throw bad('Ce plan est rémunéré à la livraison');
    if (c.upsell.enabled) throw bad('Ce plan ne compte pas les upsells');
  }
  // a share of the net profit: an agency Directeur's plan only, with his monthly salary, never per order (the owner,
  // 9 Dec 2026: « salaire + 30 % from net profit after all charge »)
  // (a marketing agency: any of its plans, a % of its ad sets' net profit — validMarketingPlan)
  if ((c.profitRate ?? 0) > 0) {
    if (kind !== 'agent' || (agentPlanTask(c) !== 'directeur' && space !== 'marketer')) throw bad('Une part du bénéfice est réservée au plan du Directeur');
    if (c.method !== 'none') throw bad('Une part du bénéfice va avec un salaire fixe, pas avec une commission par commande');
  }
  if (kind === 'agent' && agentPlanTask(c) === 'superviseur' && c.trigger !== 'delivered') throw bad('Un plan de superviseur est rémunéré à la livraison des commandes de son équipe');
  if ((kind === 'billing' || agentPlanTask(c) !== 'depot') && c.trigger === 'prepared') throw bad('Seul un plan de dépôt est rémunéré à la préparation');
  if (c.method === 'percent' && c.rate > 100) throw bad('Le pourcentage ne peut pas dépasser 100');
  if (c.upsell.method === 'percent' && c.upsell.rate > 100) throw bad('Le pourcentage upsell ne peut pas dépasser 100');
  if (c.upsell.enabled && ['double','qty'].includes(c.upsell.method) && (c.method === 'none' || (!c.upsell.ruleVersion && c.trigger !== 'confirmed'))) throw bad('Double confirmation ou QTY nécessite une commission principale');
  if (c.upsell.ruleVersion===2 && c.upsell.enabled && c.upsell.trigger!=='delivered') throw bad('Upsell uniquement à la livraison');
  if (c.upsell.ruleVersion===2 && c.bonus.enabled) throw bad('Configurez les bonus dans leur onglet séparé');
  if(c.method==='tier'&&c.ranges){const err=validatePriceBrackets(c.ranges);if(err)throw bad(err);}
  // Validate with the same calculator used for the UI simulation.
  try { simulateManagementPlan(c, {productPrice:16950,operations:1,upsells:1,incrementalValue:1000}); }
  catch(e) { throw bad(e instanceof Error?e.message:'Configuration invalide'); }
}
export const managementPlanProcs = {
  /**
   * An agency: one agent plan for each of its open jobs that has none yet (the owner, 9 Dec 2026: « it should be created
   * for each role »). Made as a salary of 0 DA, paid at delivery: its admin picks how it pays and the amounts. Under a
   * lock, so two pages opened at once make each plan once. Returns how many it made.
   */
  'management.rolePlans': proc(null, z.object({}), async ctx => {
    const space = spaceOf(ctx);
    if (space === 'store') return { made: 0 };
    await needSellerAdmin(ctx);
    const setup = await jobSetup(ctx.db, space);
    return ctx.db.tx(async db => {
      await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`role-plans:${ctx.shop!.id}`]);
      // any plan of the job, archived too: one the admin archived is not made again
      const have = new Set((await db.query(`SELECT configuration FROM management_payment_plans WHERE kind = 'agent'`)).map((r: any) => agentPlanTask(json(r.configuration))));
      let made = 0;
      // a marketing agency: its jobs' plans (a Superviseur's two: his team's and his own ad sets', the Agent sponsor's)
      const jobs: readonly string[] = space === 'marketer' ? MARKETING_JOBS : AGENCY_JOBS;
      for (const job of jobs) {
        const tasks = space === 'marketer' ? payTasksIn('marketer', [], false, job) : payTasksOfJob(job).slice(0, 1);
        if (!jobIsOpen(setup, job as any, space)) continue;
        for (const task of tasks) {
          if (have.has(task)) continue;
          const configuration: ManagementPlanConfig = {
            ...DEFAULT_MANAGEMENT_PLAN,
            agentTask: task,
            method: 'none',
            trigger: 'delivered',
            rate: 0,
            monthly: 0,
            ...(space === 'marketer' ? { perSuccess: 0, profitRate: 0, successBonus: null } : {}),
            bonus: { enabled: false, threshold: 100, amount: 0 },
            upsell: { enabled: false, method: 'double', rate: 0, trigger: 'delivered', ruleVersion: 2 },
          };
          await db.query(`INSERT INTO management_payment_plans (kind, name, configuration) VALUES ('agent', $1, $2)`, [`Plan ${(space === 'marketer' ? MK_PLAN_NAME : ROLE_PLAN_NAME)[task]}`, JSON.stringify(configuration)]);
          have.add(task);
          made++;
        }
      }
      return { made };
    });
  }),
  'management.plans': proc(null, z.object({}), async ctx => {
    await needSellerAdmin(ctx);
    const plans = await ctx.db.query('SELECT id, kind, name, configuration, active FROM management_payment_plans ORDER BY id DESC');
    const assignments = await ctx.db.query('SELECT target_kind, target_id, plan_id FROM management_plan_assignments');
    // in use (« Affecté »: never deleted or archived) / locked (an active contract: duplicated to change)
    const blockedPlanIds=[...await livePlanIds(ctx,ctx.db)];
    const lockedPlanIds=[...await livePlanIds(ctx,ctx.db,true)];
    // agent plans given to people in Paie: their new prices ask from when, and for whom (Paie step 1)
    const heldPlanIds=(await ctx.db.query('SELECT DISTINCT plan_id FROM pay_plan_slots')).map((r:any)=>Number(r.plan_id));
    const past=await ctx.db.query('SELECT plan_id FROM management_billing_terms WHERE plan_id IS NOT NULL UNION SELECT plan_id FROM management_agent_terms WHERE plan_id IS NOT NULL');
    const historicPlanIds=[...new Set(past.map(r=>Number(r.plan_id)))];
    return { blockedPlanIds,lockedPlanIds,heldPlanIds,historicPlanIds,plans: plans.map(p=>({id:Number(p.id),kind:p.kind,name:p.name,configuration:typeof p.configuration==='string'?JSON.parse(p.configuration):p.configuration,active:p.active})),
      assignments:assignments.map(a=>({targetKind:a.target_kind as string,targetId:Number(a.target_id),planId:Number(a.plan_id)})) };
  }),
  /**
   * `apply`: for an agent plan given to people in Paie (Paie step 1, 11 Dec 2026), from when its new prices count (`from`,
   * a day not paid yet; none: now) and whether its holders get them (`people`; false: only the people given it next).
   */
  'management.planSave': proc(null, z.object({ id:Id.optional(),kind:Kind,name:z.string().trim().min(1).max(PLAN_LIMITS.nameMax),configuration:Config,apply:z.object({from:isoDateTime().optional(),people:z.boolean()}).optional() }), async (ctx,i) => {
    await needSellerAdmin(ctx);
    const configuration = i.kind === 'agent' ? { ...i.configuration, agentTask: agentPlanTask(i.configuration) } : i.configuration;
    validPlan(configuration, i.kind, spaceOf(ctx));
    if (i.kind === 'agent' && spaceOf(ctx) === 'store' && (AGENCY_ONLY as readonly string[]).includes(agentPlanTask(configuration))) throw bad('Ce travail existe seulement dans une agence');
    if (i.id) {
      const old = (await ctx.db.query('SELECT kind FROM management_payment_plans WHERE id=$1 AND active=true',[i.id]))[0];
      if (!old) throw notFound('Plan introuvable');
      if (old.kind !== i.kind) throw bad('Le type de plan ne peut pas changer');
      if((await livePlanIds(ctx,ctx.db,true)).has(i.id))throw bad('Plan affecté (contrat actif) : dupliquez-le avant modification');
      const held=i.kind==='agent'&&(await ctx.db.query('SELECT 1 FROM pay_plan_slots WHERE plan_id=$1 LIMIT 1',[i.id])).length>0;
      if(held){
        if(!i.apply)throw bad('Plan affecté : choisissez à partir de quel jour les nouveaux prix comptent, ou dupliquez-le');
        const was=(await ctx.db.query('SELECT configuration FROM management_payment_plans WHERE id=$1',[i.id]))[0];
        const task=agentPlanTask(configuration);
        if(agentPlanTask(json(was.configuration))!==task)throw bad('Ce plan sert à des personnes : son travail ne change pas. Dupliquez-le pour un autre travail');
        const now=ctx.now();
        const from=i.apply.from?Date.parse(i.apply.from):null;
        if(from!==null&&from>now)throw bad('Choisissez aujourd’hui ou un jour passé');
        const { planHolders, assignPayPlan, payKeep, paySpace } = await import('./pay');
        // an agency's people: their jobs and their orders in each seller's store (pay.ts › paySpace)
        paySpace(ctx);
        // a pay manager who is not an administrator never changes his own pay or an administrator's (second review)
        const keep=await payKeep(ctx);
        const by=ctx.session.profile.id;
        const write=async(locked:number[]|null)=>{
          // checked for everyone before anything is written: a day already paid for one of them changes nothing
          const { people }=i.apply!.people?await planHolders(ctx.db,i.id!,task as any,now,from,keep):{ people:[] as { id:number; from:number|null }[] };
          if(locked&&people.some(p=>!locked.includes(p.id)))throw conflict('Ce plan vient d’être donné à quelqu’un d’autre : réessayez');
          // all or nothing: the plan and each person's copy
          await ctx.db.tx(async tx=>{
            // the transaction is another handle: it reads the agency's people the agency's way too (second review)
            paySpace({ ...ctx, db:tx });
            await tx.query('UPDATE management_payment_plans SET name=$2,configuration=$3,updated_at=now() WHERE id=$1',[i.id,i.name,JSON.stringify(configuration)]);
            for(const p of people)await assignPayPlan(tx,now,p.id,task as any,i.id!,by,undefined,p.from,'edit');
          });
          return { id:i.id!, people:people.length };
        };
        if(from===null||!i.apply.people)return write(null);
        // counted from a past day: never while one of them is being paid (pay.pay and pay.assign hold the same marks)
        const ids=(await planHolders(ctx.db,i.id,task as any,now,null,keep)).people.map(p=>p.id).sort((a,b)=>a-b);
        const lock=await takeActionLocks(ctx.db,ids.map(id=>`pay:${id}`),by);
        if(lock.taken.size<ids.length){await lock.release();throw conflict('Un paiement de l’une de ces personnes est en cours, réessayez');}
        try{return await write(ids)}finally{await lock.release()}
      }
      await ctx.db.query('UPDATE management_payment_plans SET name=$2,configuration=$3,updated_at=now() WHERE id=$1',[i.id,i.name,JSON.stringify(configuration)]);
      return { id:i.id };
    }
    const saved=(await ctx.db.query('INSERT INTO management_payment_plans (kind,name,configuration) VALUES ($1,$2,$3) RETURNING id',[i.kind,i.name,JSON.stringify(configuration)]))[0];
    return { id:Number(saved.id) };
  }),
  /** The money before and after new prices of an agent plan in use, for each person on it (Paie step 1). */
  'management.planPreview': proc(null, z.object({ id:Id,configuration:Config,from:isoDateTime().optional() }), async (ctx,i) => {
    await needSellerAdmin(ctx);
    const configuration={ ...i.configuration, agentTask:agentPlanTask(i.configuration) };
    validPlan(configuration,'agent',spaceOf(ctx));
    const { planPreview, payKeep, paySpace } = await import('./pay');
    paySpace(ctx);
    return planPreview(ctx.db,ctx.now(),i.id,configuration,i.from?Date.parse(i.from):null,await payKeep(ctx));
  }),
  'management.planClone': proc(null, z.object({id:Id}), async (ctx,i) => {
    await needSellerAdmin(ctx);
    const old=(await ctx.db.query('SELECT kind,name,configuration FROM management_payment_plans WHERE id=$1',[i.id]))[0];
    if (!old) throw notFound('Plan introuvable');
    const r=(await ctx.db.query("INSERT INTO management_payment_plans(kind,name,configuration) VALUES($1,$2,$3) RETURNING id",[old.kind,old.name+' — Copie',JSON.stringify(json(old.configuration))]))[0];
    return {id:Number(r.id)};
  }),
  'management.planAssign': proc([], z.object({targetKind:z.enum(['product','agent']),targetId:Id,planId:Id.nullable()}), async (ctx,i)=>{
    await needSellerAdmin(ctx);
    if(ctx.shop?.kind==='agency' && i.targetKind==='product') throw bad('Affectez un plan au contrat vendeur et à ses produits');
    await ctx.db.tx(async db=>{
      const target=(await db.query(i.targetKind==='product'?'SELECT id FROM products WHERE id=$1 FOR UPDATE':'SELECT id,roles,agency_id,active FROM profiles WHERE id=$1 FOR UPDATE',[i.targetId]))[0];
      if(!target)throw notFound('Utilisateur ou produit introuvable');
      if(i.targetKind==='agent' && (target.agency_id || !target.active || !target.roles.some((r:string)=>['confirmation','suivi','agent_manager'].includes(r)))) throw bad('Choisissez un agent actif de votre équipe');
      const plan=i.planId===null?null:(await db.query('SELECT * FROM management_payment_plans WHERE id=$1 AND active=true',[i.planId]))[0];
      if(i.planId!==null && (!plan || plan.kind!==(i.targetKind==='agent'?'agent':'billing')))throw bad('Plan incompatible ou inactif');
      const config = plan ? json(plan.configuration) : null;
      if (i.targetKind === 'agent' && config) {
        validPlan(config, 'agent', spaceOf(ctx));
        const task = agentPlanTask(config);
        // the agency's own jobs are paid by Paie (pay.ts) only, never here too (a salary would be paid twice)
        if ((AGENCY_ONLY as readonly string[]).includes(task)) throw bad('Donnez ce plan dans la fiche de la personne (Utilisateurs)');
        const role = PAY_TASK_ROLE[task] as Role;
        if (!expandRoles(target.roles).includes(role)) throw bad(`Ce plan de ${task} nécessite un agent avec le rôle ${role}`);
        config.agentTask = task;
      }
      if(i.targetKind==='agent') await db.query('INSERT INTO management_agent_terms(profile_id,plan_id,name,configuration,effective_at) VALUES($1,$2,$3,$4,$5)',[i.targetId,i.planId,plan?.name??'Aucun plan',config?JSON.stringify(config):null,new Date(ctx.now()).toISOString()]);
      if(i.planId===null)await db.query('DELETE FROM management_plan_assignments WHERE target_kind=$1 AND target_id=$2',[i.targetKind,i.targetId]);
      else await db.query('INSERT INTO management_plan_assignments(target_kind,target_id,plan_id) VALUES($1,$2,$3) ON CONFLICT(target_kind,target_id) DO UPDATE SET plan_id=EXCLUDED.plan_id,updated_at=now()',[i.targetKind,i.targetId,i.planId]);
    });
    return {ok:true};
  }),
  'management.billingTargets': proc(null,z.object({}),billingTargets),
  'management.billingPropose': proc(null,z.object({linkId:Id,productId:z.number().int().min(0).default(0),planId:Id.nullable()}),proposeBilling),
  'management.payroll': proc([],z.object({month:z.string()}),(ctx,i)=>agencyPayroll(ctx,i.month)),
  /** Facturation › Agents: each agent's month and score out of 100 (confirmation × delivery, follow-up delivery). */
  'management.agentScores': proc([],z.object({month:z.string()}),(ctx,i)=>agencyAgentScores(ctx,i.month)),
  'management.payrollClose': proc([],z.object({month:z.string()}),async(ctx,i)=>{
    agencyAdmin(ctx);
    const {to}=period(i.month);
    if(Date.parse(to)>ctx.now())throw bad('Attendez la fin du mois avant de valider la paie');
    const pay=await agencyPayroll(ctx,i.month);
    if(!pay.closedAt)await ctx.db.query('INSERT INTO management_payrolls(month,details,total,closed_at) VALUES($1,$2,$3,$4) ON CONFLICT(month) DO NOTHING',[i.month,JSON.stringify(pay.rows),pay.total,new Date(ctx.now()).toISOString()]);
    return {ok:true};
  }),
  'management.planDelete': proc(null,z.object({id:Id}),async(ctx,i)=>{
    await needSellerAdmin(ctx);
    return ctx.db.tx(async db=>{
      const p=(await db.query('SELECT id FROM management_payment_plans WHERE id=$1 AND active FOR UPDATE',[i.id]))[0];
      if(!p)throw notFound('Plan introuvable');
      if((await livePlanIds(ctx,db)).has(i.id))throw bad('Plan toujours affecté à un contrat actif ou à un agent');
      // (a plan someone once had in Paie keeps that history too: deleting it failed on its pay_plan_terms)
      const history=(await db.query("SELECT 1 FROM management_billing_terms WHERE plan_id=$1 UNION ALL SELECT 1 FROM management_agent_terms WHERE plan_id=$1 UNION ALL SELECT 1 FROM pay_plan_terms WHERE plan_id=$1 LIMIT 1",[i.id])).length;
      if(history)await db.query('UPDATE management_payment_plans SET active=false,updated_at=now() WHERE id=$1',[i.id]);
      else await db.query('DELETE FROM management_payment_plans WHERE id=$1',[i.id]);
      return {ok:true,archived:!!history};
    });
  }),
  'management.planArchive': proc(null,z.object({id:Id}),async(ctx,i)=>{
    await needSellerAdmin(ctx);
    if((await livePlanIds(ctx,ctx.db)).has(i.id))throw bad('Retirez les affectations actives avant d’archiver ce plan');
    await ctx.db.query('UPDATE management_payment_plans SET active=false,updated_at=now() WHERE id=$1',[i.id]);
    return {ok:true};
  }),
};
