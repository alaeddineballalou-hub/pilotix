// « Lancer une pub ». Simple: five steps (where the ad goes, the product, what you want, the ad, the budget). Pro: everything on one page
// (who sees it, the wilayas left out, the budget's shape, a test of each photo or video, the bid), with the same
// preview and checks. Everything goes to Meta PAUSED and is turned on in one go; the owner may want to say yes first.
// The numbers (what a delivered order may cost, the budgets suggested) come from core (ads.launch.options).
// Marketing › Influenceurs opens it with a creator (…/lancer/avec/<id>: an ad in the shop's name and the creator's) or
// with one of the creator's posts (…/lancer/booster/<post id>: the post itself becomes the ad). The campaigns' tree (Tree.tsx)
// opens it at one of its places (…/lancer/dans/<campaign>[/<ad set>]): a new ad set in that campaign, or new ads in that
// ad set; a new ad set in TEST or SCALE starts from the life ad circle's rules (placeDraft, CircleBudget).
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ADS_PILOT_LIMITS as PL } from '@pilotix/shared';
import { ApiError, backend, Out, rpc } from '../../../lib/backend';
import { da, dec1, n, since, usd, usdBudget, wilayaName } from '../../../lib/format';
import { useAction, useRpc } from '../../../lib/query';
import { store } from '../../../lib/store';
import { Empty, ErrorBox, Icon, Loading } from '../../../ui/kit';
import { useSession } from '../../../lib/session';
import { toast } from '../../../ui/toast';
import { toPlanPhoto } from '../../social/jpeg';
import { readVideo, sendPieces, videoBody, VideoError } from '../../social/video';
import { clientId } from './Hub';
import type { Tree } from './Tree';

type Opt = Out<'ads.launch.options'>;
type P = Opt['products'][number];
/** a group of Landing pages › Groupes: the ad opens its page, the customer picks the product there; its numbers are
 *  those of its product with the lowest limit, so it is used wherever a product is */
type G = Opt['groups'][number];
const isGroup = (p: P | G | null | undefined): p is G => !!p && 'group' in p;
/** what the launch sells: its product, or its group */
const itemOf = (o: Opt, d: { productId: number | null; groupId: number | null }): P | G | null =>
  d.groupId ? (o.groups.find((g) => g.id === d.groupId) ?? null) : (o.products.find((p) => p.id === d.productId) ?? null);
/** the goals a group's ad may have (its page sells: no messages, calls or form) */
const groupGoal = (o: Opt, g: Goal) => (o.groupGoals as string[]).includes(g);
/** a name kept whole inside a sentence or a list: an Arabic name next to Latin text and numbers stays in its order */
const iso = (s: string) => `\u2068${s}\u2069`;
type Media = Out<'ads.media.list'>[number];
type Goal = 'sales' | 'messages' | 'calls' | 'form' | 'awareness' | 'traffic' | 'engagement';
type Channel = 'messenger' | 'instagram' | 'whatsapp';
type Lang = 'darija' | 'fr' | 'ar';
const SIMPLE_GOALS: Goal[] = ['sales', 'messages', 'calls', 'form', 'awareness'];
const PRO_GOALS: Goal[] = [...SIMPLE_GOALS, 'traffic', 'engagement'];
const GOAL_ICON: Record<Goal, string> = { sales: 'cart', messages: 'message', calls: 'phone', form: 'clipboard', awareness: 'eye', traffic: 'globe', engagement: 'heart' };
const CTA: Record<Goal, string> = { sales: 'shop', messages: 'message', calls: 'call', form: 'signup', awareness: 'learn', traffic: 'learn', engagement: 'learn' };

interface Draft {
  id: number | null;
  clientId: string;
  goal: Goal;
  productId: number | null;
  /** …or a group (never both) */
  groupId: number | null;
  name: string;
  mediaIds: number[];
  text: { primary: string; headline: string };
  lang: Lang;
  channels: Channel[];
  welcome: { text: string; questions: string[] } | null;
  phone: string;
  formId: string | null;
  newForm: { name: string; commune: boolean; variant: boolean; privacyUrl: string; lang: 'fr' | 'ar' } | null;
  postId: string | null;
  budgetUsd: number;
  budgetLevel: 'campaign' | 'adset';
  split: 'one' | 'perMedia';
  excludeWilayas: number[];
  ageMin: number;
  ageMax: number;
  genders: (1 | 2)[];
  advantageAudience: boolean;
  useAudiences: boolean;
  bid: { strategy: 'LOWEST_COST_WITHOUT_CAP' | 'COST_CAP' | 'LOWEST_COST_WITH_BID_CAP'; usd: number | null } | null;
  start: string | null;
  pixelId: string | null;
  /** Marketing › Influenceurs: the creator whose name the ad carries too, or whose post is boosted */
  partnerId: number | null;
  partnerContentId: string | null;
  /** « Où va la pub ? »: a campaign already made (a new ad set in it), or one of its ad sets; null: a new campaign */
  into: { campaignId: string; adsetId: string | null } | null;
  /** the product's bid limit (DA): a new ad set in TEST or SCALE starts from it */
  bidLimitDzd: number | null;
  /** « Animation Meta (gratuite) »: Meta's AI makes the photo ads move a little (off unless turned on) */
  imageAnimation: boolean;
}
const fresh = (): Draft => ({
  id: null,
  clientId: clientId(),
  goal: 'sales',
  productId: null,
  groupId: null,
  name: '',
  mediaIds: [],
  text: { primary: '', headline: '' },
  lang: (store.get('ads-lang') as Lang) || 'darija',
  channels: ['messenger'],
  welcome: null,
  phone: '',
  formId: null,
  newForm: null,
  postId: null,
  budgetUsd: 10,
  budgetLevel: 'campaign',
  split: 'one',
  excludeWilayas: [],
  ageMin: PL.ageMin,
  ageMax: PL.ageMax,
  genders: [],
  advantageAudience: true,
  useAudiences: true,
  bid: null,
  start: null,
  pixelId: null,
  partnerId: null,
  partnerContentId: null,
  into: null,
  bidLimitDzd: null,
  imageAnimation: false,
});
/** the goals a creator's post may be boosted for (an Instagram post gets the shop's link and button) */
const BOOST_GOALS: Record<'INSTAGRAM' | 'FACEBOOK', Goal[]> = { INSTAGRAM: ['sales', 'traffic', 'awareness'], FACEBOOK: ['awareness'] };
const specOf = (d: Draft) => ({
  goal: d.goal,
  productId: d.groupId ? null : d.productId,
  groupId: d.groupId,
  name: d.name.trim() || 'Pub',
  mediaIds: d.mediaIds,
  text: d.text,
  channels: d.channels,
  welcome: d.goal === 'messages' ? d.welcome : null,
  phone: d.goal === 'calls' ? d.phone || null : null,
  formId: d.goal === 'form' ? d.formId : null,
  newForm: d.goal === 'form' && !d.formId ? d.newForm : null,
  postId: d.goal === 'engagement' ? d.postId : null,
  budgetUsd: d.budgetUsd,
  budgetLevel: d.budgetLevel,
  split: d.split,
  excludeWilayas: d.excludeWilayas,
  ageMin: d.ageMin,
  ageMax: d.ageMax,
  genders: d.genders,
  advantageAudience: d.advantageAudience,
  useAudiences: d.useAudiences,
  bid: d.bid,
  start: d.start,
  pixelId: d.pixelId,
  partnerId: d.goal === 'engagement' ? null : d.partnerId,
  partnerContentId: d.goal === 'engagement' ? null : d.partnerContentId,
  into: d.into,
  bidLimitDzd: d.into ? d.bidLimitDzd : null,
  imageAnimation: d.imageAnimation,
});

/** the campaign and ad set a draft goes into (null: a new campaign) */
function placeOf(tree: Tree | null, d: Draft) {
  const c = d.into && tree ? (tree.campaigns.find((x) => x.id === d.into!.campaignId) ?? null) : null;
  const s = c && d.into?.adsetId ? (tree!.adsets.find((x) => x.id === d.into!.adsetId && x.campaignId === c.id) ?? null) : null;
  return { c, s };
}

/**
 * « Où va la pub ? »: the draft at that place. The campaign's goal (a « Ventes » campaign takes sales ads); an ad set's
 * product (its ads sell it); a new ad set in TEST or SCALE with the life ad circle's rules: one ad set, all of Algeria,
 * every age, Advantage+ audience, the shop's lists left out, no bid cap in TEST (SCALE's cap: CircleBudget).
 */
function placeDraft(tree: Tree, o: Opt, d: Draft, into: Draft['into']): Partial<Draft> {
  const c = into ? tree.campaigns.find((x) => x.id === into.campaignId) : null;
  if (!into || !c) return { into: null };
  const s = into.adsetId ? (tree.adsets.find((x) => x.id === into.adsetId && x.campaignId === c.id) ?? null) : null;
  const out: Partial<Draft> = { into: { campaignId: c.id, adsetId: s?.id ?? null } };
  if (c.goals.length && !c.goals.includes(d.goal)) out.goal = c.goals[0] as Goal;
  if (s) {
    out.split = 'one';
    // what the ad set sells: its group's page, or its product
    const g = s.groupId ? o.groups.find((x) => x.id === s.groupId) : null;
    const p = g ? null : o.products.find((x) => s.productIds.includes(x.id));
    const x = g ?? p;
    if (x) Object.assign(out, { productId: g ? null : x.id, groupId: g ? g.id : null, name: x.name, pixelId: d.pixelId ?? x.landing?.pixelId ?? null });
    return out;
  }
  out.budgetLevel = c.cbo ? 'campaign' : 'adset';
  if (c.kind) Object.assign(out, { split: 'one', excludeWilayas: [], ageMin: PL.ageMin, ageMax: PL.ageMax, genders: [], advantageAudience: true, useAudiences: true, ...(c.kind === 'test' ? { bid: null } : {}) });
  return out;
}
const phoneOk = (v: string) => /^\+213[5-7]\d{8}$/.test(v.replace(/\s/g, '')) || /^0[5-7]\d{8}$/.test(v.replace(/\s/g, ''));

export function Launch({ base, rest }: { base: string; rest?: string[] }) {
  const { t } = useTranslation();
  const { has } = useSession();
  // opened from Influenceurs: …/lancer/avec/<creator> or …/lancer/booster/<post>
  const pre = useMemo(() => {
    const id = rest?.[2] ? decodeURIComponent(rest[2]) : '';
    return { partnerId: rest?.[1] === 'avec' && /^\d+$/.test(id) ? Number(id) : null, contentId: rest?.[1] === 'booster' && /^[\w.:-]{3,80}$/.test(id) ? id : null };
  }, [rest]);
  // opened from the campaigns' tree: …/lancer/dans/<campaign>[/<ad set>]
  const at = useMemo(
    () => (rest?.[1] === 'dans' && /^\d{6,25}$/.test(rest?.[2] ?? '') ? { campaignId: rest![2], adsetId: /^\d{6,25}$/.test(rest?.[3] ?? '') ? rest![3] : null } : null),
    [rest],
  );
  const q = useRpc('ads.launch.options', { contentId: pre.contentId });
  const lib = useRpc('ads.media.list', {});
  const treeQ = useRpc('ads.tree.state', {});
  const tree = treeQ.data ?? null;
  const [mode, setMode] = useState<'simple' | 'pro'>(() => (store.get('ads-launch-mode') === 'pro' ? 'pro' : 'simple'));
  const [step, setStep] = useState(0);
  const [d, setD] = useState<Draft>(() => ({ ...fresh(), partnerId: pre.partnerId, partnerContentId: pre.contentId }));
  const [done, setDone] = useState<Out<'ads.launch.go'> | null>(null);
  const set = (p: Partial<Draft>) => setD((o) => ({ ...o, ...p }));
  const o = q.data;
  const product = o ? itemOf(o, d) : null;
  // a creator's post to boost: its creator, and a goal it may be boosted for
  const boost = d.partnerContentId && o?.boost?.id === d.partnerContentId ? o.boost : null;
  useEffect(() => {
    if (!boost) return;
    const allowed = BOOST_GOALS[boost.platform];
    setD((x) => ({ ...x, partnerId: boost.partnerId ?? x.partnerId, mediaIds: [], goal: allowed.includes(x.goal) ? x.goal : allowed[0] }));
  }, [boost?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // a creator chosen in Influenceurs, now: the same one here
  useEffect(() => {
    if (pre.partnerId) setD((x) => ({ ...x, partnerId: pre.partnerId, partnerContentId: null }));
    else if (pre.contentId) setD((x) => ({ ...x, partnerContentId: pre.contentId }));
  }, [pre.partnerId, pre.contentId]);
  // a place of the tree: the draft goes there (its campaign's goal, its ad set's product, the circle's rules)
  const top = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!at || !tree || !o) return;
    setD((x) => ({ ...x, ...placeDraft(tree, o, x, at) }));
    setStep(0);
    top.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [at?.campaignId, at?.adsetId, !!tree, !!o]); // eslint-disable-line react-hooks/exhaustive-deps
  const cancelBoost = () => {
    set({ partnerContentId: null });
    location.hash = `${base}/lancer`;
  };
  const place = placeOf(tree, d);
  // a campaign already made takes the goals of its objective only; a group, the goals its page can have
  const goalsOf = (all: Goal[]) => {
    const g = (boost ? all.filter((x) => BOOST_GOALS[boost.platform].includes(x)) : all).filter((x) => !d.groupId || groupGoal(o!, x));
    const fit = place.c?.goals.length ? g.filter((x) => place.c!.goals.includes(x)) : g;
    return fit.length ? fit : g;
  };
  const chooseMode = (m: 'simple' | 'pro') => {
    setMode(m);
    store.set('ads-launch-mode', m);
  };
  if (q.error) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  if (!o) return <Loading />;
  if (done)
    return (
      <Done
        r={done}
        base={base}
        onAgain={() => {
          setDone(null);
          setD(fresh());
          setStep(0);
          if (at) location.hash = `${base}/lancer`;
        }}
      />
    );
  const problems = readiness(t, o, d, product, lib.data ?? [], tree);
  const props = { o, d, set, product, lib: lib.data ?? [], refetchLib: () => lib.refetch(), cancelBoost, tree, treeFailed: !!treeQ.error };
  return (
    <div className="pa-launch" ref={top}>
      <div className="pa-launch-head">
        <div>
          <h2>{t('pilotads.launch.title')}</h2>
          <p className="muted">{t('pilotads.launch.sub')}</p>
        </div>
        <div className="pa-mode" role="radiogroup" aria-label={t('pilotads.mode.label')}>
          {(['simple', 'pro'] as const).map((m) => (
            <button key={m} type="button" role="radio" aria-checked={mode === m} className={mode === m ? 'on' : ''} onClick={() => chooseMode(m)}>
              {t(`pilotads.mode.${m}`)}
            </button>
          ))}
        </div>
      </div>
      {o.guard.stopped && <div className="error">{t('pilotads.stop.isOnLaunch')}</div>}
      {!o.account && (
        <div className="warnbox ads-connect">
          <span>{t('pilotads.launch.noAccount')}</span>
          {/* the door to Pilot AI › Comptes › Publicité Meta (the admin's page) */}
          {has() && (
            <a className="btn small primary" href="#/comptes/pub">
              <Icon name="link" /> {t('ads.connectBtn')}
            </a>
          )}
        </div>
      )}
      {mode === 'simple' ? (
        <div className="pa-wizard">
          <ol className="pa-steps" aria-label={t('pilotads.launch.stepsLabel')}>
            {(['where', 'product', 'goal', 'ad', 'budget'] as const).map((k, i) => (
              <li key={k} className={i === step ? 'on' : i < step ? 'done' : ''}>
                <button type="button" onClick={() => i <= step && setStep(i)} disabled={i > step} aria-current={i === step ? 'step' : undefined}>
                  <b className="ltr">{i < step ? <Icon name="check" /> : i + 1}</b>
                  <span>{t(`pilotads.step.${k}`)}</span>
                </button>
              </li>
            ))}
          </ol>
          <div className="pa-wizard-body">
            <div className="pa-wizard-main">
              {step === 0 && <StepWhere {...props} />}
              {step === 1 && <StepProduct {...props} onNext={() => setStep(2)} />}
              {step === 2 && <StepGoal {...props} goals={goalsOf(SIMPLE_GOALS)} />}
              {step === 3 && <StepAd {...props} />}
              {step === 4 && <StepBudget {...props} />}
              <div className="pa-nav">
                {step > 0 && (
                  <button type="button" className="btn" onClick={() => setStep(step - 1)}>
                    {t('common.back')}
                  </button>
                )}
                {step < 4 ? (
                  <button type="button" className="btn primary" disabled={!stepOk(step, d, product, !!boost)} onClick={() => setStep(step + 1)}>
                    {t('pilotads.launch.next')}
                  </button>
                ) : (
                  <GoButton o={o} d={d} problems={problems} mode="simple" onDone={setDone} onSaved={(id) => set({ id })} />
                )}
              </div>
            </div>
            <aside className="pa-wizard-side">
              <Preview o={o} d={d} lib={lib.data ?? []} />
              {step === 4 && <Checks problems={problems} />}
            </aside>
          </div>
        </div>
      ) : (
        <div className="pa-pro">
          <div className="pa-pro-main">
            <section className="card">
              <h3 className="pa-h">{t('pilotads.into.q')}</h3>
              <StepWhere {...props} compact />
            </section>
            <section className="card">
              <h3 className="pa-h">{t('pilotads.pro.what')}</h3>
              <StepProduct {...props} compact />
              <StepGoal {...props} goals={goalsOf(PRO_GOALS)} compact />
            </section>
            <section className="card">
              <h3 className="pa-h">{t('pilotads.pro.ad')}</h3>
              <StepAd {...props} pro />
            </section>
            <section className="card">
              <h3 className="pa-h">{t('pilotads.pro.who')}</h3>
              {place.s ? <p className="note">{t('pilotads.into.keepWho', { name: place.s.name })}</p> : <Targeting {...props} />}
            </section>
            <section className="card">
              <h3 className="pa-h">{t('pilotads.pro.money')}</h3>
              <StepBudget {...props} pro />
              {!place.s && <ProMoney {...props} cbo={!!place.c?.cbo} />}
            </section>
          </div>
          <aside className="pa-pro-side">
            <Preview o={o} d={d} lib={lib.data ?? []} />
            {!d.into && <TestPlan d={d} product={product} />}
            <Checks problems={problems} />
            <GoButton o={o} d={d} problems={problems} mode="pro" onDone={setDone} onSaved={(id) => set({ id })} />
          </aside>
        </div>
      )}
      <Launches onOpen={(l) => {
        setD({ ...fresh(), ...(l.spec as any), id: l.id, clientId: clientId(), lang: d.lang, phone: l.spec.phone ?? '', mediaIds: l.spec.mediaIds ?? [], bid: l.spec.bid ?? null });
        setStep(mode === 'simple' ? 4 : 0);
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }} />
    </div>
  );
}

const stepOk = (step: number, d: Draft, p: P | G | null, boosting = false) =>
  step === 1 ? !!p : step === 3 ? boosting || (!!d.text.primary.trim() && (d.mediaIds.length > 0 || d.goal === 'engagement')) : true;

/** What is still missing before « Lancer » (the server checks it again). */
function readiness(t: (k: string, o?: any) => string, o: Opt, d: Draft, p: P | G | null, lib: Media[], tree: Tree | null): { ok: boolean; text: string }[] {
  const out: { ok: boolean; text: string }[] = [];
  const at = placeOf(tree, d);
  // a saved launch whose campaign (or ad set) is gone since: another place is needed
  const gone = !!d.into && !!tree && (!at.c || (!!d.into.adsetId && !at.s));
  out.push({ ok: !gone, text: gone ? t('pilotads.into.gone') : t('pilotads.into.check', { where: at.c ? `${at.c.name} › ${at.s ? at.s.name : t('pilotads.into.newAdsetShort')}` : t('pilotads.into.newWhere') }) });
  out.push({
    ok: !!p,
    text: isGroup(p) ? t('pilotads.check.group', { name: iso(p.name), count: p.group.count }) : p ? t('pilotads.check.product', { name: p.name }) : o.groups.length ? t('pilotads.check.noItem') : t('pilotads.check.noProduct'),
  });
  if (isGroup(p) && !groupGoal(o, d.goal)) out.push({ ok: false, text: t('pilotads.group.goals') });
  out.push({ ok: !!o.page, text: o.page ? t('pilotads.check.page', { name: o.page.name }) : t('pilotads.check.noPage') });
  if (d.goal === 'sales' || d.goal === 'traffic')
    out.push({ ok: !!p?.landing, text: !p ? t('pilotads.check.landingFirst') : p.landing ? (isGroup(p) ? t('pilotads.check.groupPage') : t('pilotads.check.landing')) : isGroup(p) ? t('pilotads.check.noGroupPage') : t('pilotads.check.noLanding') });
  if (d.goal === 'sales') out.push({ ok: !!(d.pixelId || p?.landing?.pixelId || o.pixels.length), text: o.pixels.length || p?.landing?.pixelId ? t('pilotads.check.pixel') : t('pilotads.check.noPixel') });
  if (d.goal === 'calls') out.push({ ok: phoneOk(d.phone), text: phoneOk(d.phone) ? t('pilotads.check.phone', { v: d.phone }) : t('pilotads.check.noPhone') });
  if (d.goal === 'messages') out.push({ ok: d.channels.length > 0, text: d.channels.length ? t('pilotads.check.channels', { v: d.channels.map((c) => t(`pilotads.ch.${c}`)).join(' + ') }) : t('pilotads.check.noChannels') });
  if (d.goal === 'form') out.push({ ok: !!d.formId || !!(d.newForm?.privacyUrl && /^https?:\/\//.test(d.newForm.privacyUrl)), text: d.formId || d.newForm?.privacyUrl ? t('pilotads.check.form') : t('pilotads.check.noForm') });
  const boost = d.partnerContentId && o.boost?.id === d.partnerContentId ? o.boost : null;
  const partner = o.partners.find((x) => x.id === d.partnerId) ?? null;
  if (d.partnerContentId) out.push({ ok: !!boost?.boostable, text: boost ? (boost.boostable ? t('pilotads.partner.checkBoost', { name: partner?.name ?? boost.author.name }) : (boost.errors[0]?.message ?? t('partners.posts.elig.INELIGIBLE'))) : t('pilotads.partner.checkNoBoost') });
  else if (d.goal !== 'engagement') {
    const sel = lib.filter((m) => d.mediaIds.includes(m.id));
    out.push({ ok: sel.length > 0, text: sel.length ? t('pilotads.check.media', { n: sel.length }) : t('pilotads.check.noMedia') });
    out.push({ ok: !!d.text.primary.trim(), text: d.text.primary.trim() ? t('pilotads.check.text') : t('pilotads.check.noText') });
    if (partner) out.push({ ok: true, text: partner.status === 'pending' ? t('pilotads.partner.pending', { name: partner.name }) : t('pilotads.partner.check', { name: partner.name }) });
  } else out.push({ ok: !!d.postId, text: d.postId ? t('pilotads.check.post') : t('pilotads.check.noPost') });
  if (at.s || at.c?.cbo) out.push({ ok: true, text: t('pilotads.into.checkKeep') });
  else {
    // TEST and SCALE: the money comes from the bid limit
    if (at.c?.kind) out.push({ ok: !!d.bidLimitDzd && !!o.rate, text: !o.rate ? t('pilotads.into.needRate') : d.bidLimitDzd ? t('pilotads.into.checkLimit', { v: da(d.bidLimitDzd) }) : t('pilotads.into.checkNoLimit') });
    out.push({ ok: d.budgetUsd >= 1, text: t('pilotads.check.budget', { v: usdBudget(d.budgetUsd) }) });
  }
  if (o.guard.stopped) out.push({ ok: false, text: t('pilotads.stop.isOn') });
  return out;
}

// ---------------------------------------------------------------- step 0: where the ad goes
/**
 * « Où va la pub ? »: a new campaign (as before), a campaign already made (a new ad set in it, filled with the life ad
 * circle's rules in TEST and SCALE), or one of its ad sets (only the ads go in: its product, budget and people stay).
 */
function StepWhere({ o, d, set, tree, treeFailed, compact }: { o: Opt; d: Draft; set: (p: Partial<Draft>) => void; tree: Tree | null; treeFailed?: boolean; compact?: boolean }) {
  const { t } = useTranslation();
  // the campaigns could not be read: the ad makes its own campaign, as before
  if (!tree) return treeFailed ? <p className="note">{t('pilotads.into.noTree')}</p> : <Loading />;
  const { c, s } = placeOf(tree, d);
  const sets = c ? tree.adsets.filter((x) => x.campaignId === c.id) : [];
  const choose = (into: Draft['into']) => set(placeDraft(tree, o, d, into));
  const off = (x: { on: boolean }, k: 'offC' | 'offS') => (x.on ? '' : ` · ${t(`pilotads.into.${k}`)}`);
  return (
    <div className="pa-into">
      {!compact && <h3 className="pa-q">{t('pilotads.into.q')}</h3>}
      <div className="pa-into-row">
        <label className="field">
          <span className="lab">{t('pilotads.into.campaign')}</span>
          <select value={c?.id ?? ''} onChange={(e) => choose(e.target.value ? { campaignId: e.target.value, adsetId: null } : null)}>
            <option value="">{t('pilotads.into.newCampaign')}</option>
            {tree.campaigns.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
                {off(x, 'offC')}
              </option>
            ))}
          </select>
        </label>
        {c && (
          <label className="field">
            <span className="lab">{t('pilotads.into.adset')}</span>
            <select value={s?.id ?? ''} onChange={(e) => choose({ campaignId: c.id, adsetId: e.target.value || null })}>
              <option value="">{t('pilotads.into.newAdset')}</option>
              {sets.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                  {off(x, 'offS')}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {!c && <p className="note">{t('pilotads.into.newNote')}</p>}
      {c && !c.on && <div className="warnbox">{t('pilotads.into.off', { name: c.name })}</div>}
      {s && !s.on && <div className="warnbox">{t('pilotads.into.offSet', { name: s.name })}</div>}
      {s && <p className="note">{t('pilotads.into.keep')}</p>}
      {c && !s && c.cbo && <p className="note">{t('pilotads.into.cbo', { name: c.name })}</p>}
      {c && !s && !c.cbo && c.kind && (
        <div className="pa-circlenote">
          <Icon name="sparkles" />
          <span>{t(`pilotads.into.circle.${c.kind}`)}</span>
        </div>
      )}
      {c && c.goals.length === 1 && <p className="note">{t('pilotads.into.goal', { goal: t(`pilotads.goal.${c.goals[0]}.name`) })}</p>}
    </div>
  );
}

// ---------------------------------------------------------------- step 1: the product (or a group)
function StepProduct({ o, d, set, compact, onNext, tree }: { o: Opt; d: Draft; set: (p: Partial<Draft>) => void; compact?: boolean; onNext?: () => void; tree?: Tree | null }) {
  const { t } = useTranslation();
  const [q, setQ] = useState('');
  // an ad set already made sells its own product (or its own group): only that one
  const { s: inSet } = placeOf(tree ?? null, d);
  const ownGroups = inSet?.groupId ? o.groups.filter((g) => g.id === inSet.groupId) : [];
  const own = inSet && !ownGroups.length ? o.products.filter((p) => inSet.productIds.includes(p.id)) : [];
  const locked = own.length + ownGroups.length > 0;
  const prods = locked ? own : o.products;
  const match = (name: string) => !q.trim() || name.toLowerCase().includes(q.trim().toLowerCase());
  const list = prods.filter((p) => match(p.name));
  const groups = (locked ? ownGroups : o.groups).filter((g) => match(g.name));
  const cur = itemOf(o, d);
  // a new ad set in a campaign already made is named after what it sells (« Poussette canne pliable »), as in TEST
  const autoName = (x: P | G, goal: Goal) => (d.into ? x.name : `${x.name} — ${t(`pilotads.goal.${goal}.short`)}`);
  const choose = (x: P | G) => {
    const group = isGroup(x);
    // a group's ad opens its page: a goal it cannot have becomes « Ventes sur la page »
    const goal: Goal = group && !groupGoal(o, d.goal) ? 'sales' : d.goal;
    // the name Pilotix gave follows the new choice; a name the person wrote stays
    const name = !d.name || (cur && d.name === autoName(cur, d.goal)) ? autoName(x, goal) : d.name;
    // TEST and SCALE: the bid limit typed before for this product comes back
    const limit = d.into && !inSet && !group ? { bidLimitDzd: tree?.prefill.bidLimits[String(x.id)] ?? d.bidLimitDzd } : {};
    set({ productId: group ? null : x.id, groupId: group ? x.id : null, goal, name, pixelId: d.pixelId ?? x.landing?.pixelId ?? null, ...limit });
    if (!compact) onNext?.();
  };
  if (!o.products.length) return <Empty>{t('pilotads.launch.noProducts')}</Empty>;
  const withGroups = locked ? ownGroups.length > 0 : o.groups.length > 0;
  if (compact)
    return (
      <>
        <label className="field">
          <span className="lab">{t(withGroups ? 'pilotads.step.productOrGroup' : 'pilotads.step.product')}</span>
          <select
            value={d.groupId ? `g${d.groupId}` : d.productId ? `p${d.productId}` : ''}
            onChange={(e) => {
              const v = e.target.value;
              const x = v.startsWith('g') ? o.groups.find((g) => g.id === Number(v.slice(1))) : o.products.find((p) => p.id === Number(v.slice(1)));
              if (x) choose(x);
            }}
          >
            <option value="">{t(withGroups ? 'pilotads.launch.pickItem' : 'pilotads.launch.pickProduct')}</option>
            {withGroups ? (
              <>
                {prods.length > 0 && (
                  <optgroup label={t('pilotads.launch.products')}>
                    {prods.map((p) => (
                      <option key={`p${p.id}`} value={`p${p.id}`}>
                        {`${iso(p.name)} · ${da(p.price)}`}
                      </option>
                    ))}
                  </optgroup>
                )}
                <optgroup label={t('pilotads.launch.groups')}>
                  {(locked ? ownGroups : o.groups).map((g) => (
                    <option key={`g${g.id}`} value={`g${g.id}`}>
                      {`${iso(g.name)} · ${t('pilotads.group.count', { count: g.group.count })}`}
                    </option>
                  ))}
                </optgroup>
              </>
            ) : (
              prods.map((p) => (
                <option key={`p${p.id}`} value={`p${p.id}`}>
                  {`${iso(p.name)} · ${da(p.price)}`}
                </option>
              ))
            )}
          </select>
          {cur && <LimitLine p={cur} />}
        </label>
        {isGroup(cur) && <GroupNote o={o} g={cur} />}
      </>
    );
  return (
    <div>
      <h3 className="pa-q">{t('pilotads.ask.product')}</h3>
      {locked && <p className="note">{t('pilotads.into.ownProduct', { name: inSet!.name })}</p>}
      {prods.length + groups.length > 6 && <input className="pa-search" type="search" placeholder={t(withGroups ? 'pilotads.launch.searchItem' : 'pilotads.launch.search')} value={q} onChange={(e) => setQ(e.target.value)} />}
      <div className="pa-prods">
        {list.map((p) => (
          <button key={p.id} type="button" className={`pa-prod ${!d.groupId && d.productId === p.id ? 'on' : ''}`} onClick={() => choose(p)}>
            <span className="pa-prod-pic">{p.photo ? <img src={p.photo} alt="" /> : <Icon name="package" />}</span>
            <span className="pa-prod-txt">
              <b>{p.name}</b>
              <span className="ltr">{da(p.price)}</span>
              <LimitLine p={p} />
            </span>
          </button>
        ))}
      </div>
      {withGroups && (
        <div className="pa-groups">
          <h3 className="pa-q">
            <Icon name="layers" /> {t('pilotads.ask.group')}
          </h3>
          <p className="note">{t('pilotads.group.help')}</p>
          <div className="pa-prods">
            {groups.map((g) => (
              <button key={`g${g.id}`} type="button" className={`pa-prod pa-prod-group ${d.groupId === g.id ? 'on' : ''}`} onClick={() => choose(g)}>
                <span className="pa-prod-pic">
                  {g.photo ? <img src={g.photo} alt="" /> : <Icon name="layers" />}
                  <b className="pa-gcount ltr" aria-hidden>
                    {g.group.count}
                  </b>
                </span>
                <span className="pa-prod-txt">
                  <b>{g.name}</b>
                  <span>{t('pilotads.group.from', { count: g.group.count, price: da(g.price) })}</span>
                  <LimitLine p={g} />
                  {g.group.count > o.groupMany && <small className="pa-gmany">{t('pilotads.group.manyShort', { max: o.groupMany })}</small>}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** A group chosen: its products, and a word when it has too many (the ad shows too many choices). */
function GroupNote({ o, g }: { o: Opt; g: G }) {
  const { t } = useTranslation();
  return (
    <div className="pa-gnote">
      <p className="note">
        <Icon name="layers" /> {t('pilotads.group.has', { count: g.group.count, names: g.group.names.map(iso).join(' · ') })}
      </p>
      {g.group.count > o.groupMany && <div className="warnbox">{t('pilotads.group.many', { n: g.group.count, max: o.groupMany })}</div>}
    </div>
  );
}

function LimitLine({ p }: { p: P | G }) {
  const { t } = useTranslation();
  if (p.limit.maxDzd <= 0) return <small className="neg">{isGroup(p) ? t('pilotads.group.none', { name: iso(p.group.lowest) }) : t('pilotads.limit.none')}</small>;
  return (
    <small className="pa-limit">
      {t('pilotads.limit.line', { max: da(p.limit.maxDzd) })}
      {isGroup(p) && <em> · {t('pilotads.group.lowest', { name: iso(p.group.lowest) })}</em>}
      {p.estimated && <em> · {t('pilotads.limit.estimated')}</em>}
    </small>
  );
}

// ---------------------------------------------------------------- step 2: what you want
function StepGoal({ o, d, set, product, goals, compact }: { o: Opt; d: Draft; set: (p: Partial<Draft>) => void; product: P | G | null; goals: Goal[]; compact?: boolean }) {
  const { t } = useTranslation();
  const choose = (g: Goal) => {
    // a new ad set in a campaign already made keeps the product's own name (« Poussette canne pliable »)
    const name = product ? (d.into ? product.name : `${product.name} — ${t(`pilotads.goal.${g}.short`)}`) : d.name;
    set({ goal: g, name, ...(g === 'calls' && !d.phone ? { phone: o.phone } : {}), ...(g === 'form' && !d.formId && !d.newForm ? { newForm: o.forms.length ? null : { name: name.slice(0, PL.newFormNameMax), commune: true, variant: false, privacyUrl: o.privacyUrl, lang: 'fr' } } : {}) });
  };
  return (
    <div className="pa-goalstep">
      {!compact && <h3 className="pa-q">{t('pilotads.ask.goal')}</h3>}
      <div className={`pa-goals ${compact ? 'compact' : ''}`} role="radiogroup" aria-label={t('pilotads.step.goal')}>
        {goals.map((g) => (
          <button key={g} type="button" role="radio" aria-checked={d.goal === g} className={`pa-goal ${d.goal === g ? 'on' : ''}`} onClick={() => choose(g)}>
            <Icon name={GOAL_ICON[g]} />
            <b>{t(`pilotads.goal.${g}.name`)}</b>
            {!compact && <span>{t(`pilotads.goal.${g}.text`)}</span>}
          </button>
        ))}
      </div>
      {!compact && <p className="pa-tip"><Icon name="info" /> {t(`pilotads.goal.${d.goal}.tip`)}</p>}
      <GoalFields o={o} d={d} set={set} product={product} />
    </div>
  );
}

function GoalFields({ o, d, set, product }: { o: Opt; d: Draft; set: (p: Partial<Draft>) => void; product: P | G | null }) {
  const { t } = useTranslation();
  if (d.goal === 'sales' || d.goal === 'traffic')
    return isGroup(product) && !product.landing ? (
      <div className="warnbox">
        {t('pilotads.check.noGroupPage')} <a href="#/landing/groupes">{t('pilotads.launch.openGroups')}</a>
      </div>
    ) : product && !product.landing ? (
      <div className="warnbox">
        {t('pilotads.check.noLanding')} <a href="#/landing">{t('pilotads.launch.makeLanding')}</a>
      </div>
    ) : product?.landing ? (
      <>
        <p className="note ltr pa-url">
          <Icon name="link" /> {product.landing.url}
        </p>
        {/* the page on the platform's address: the ad shows it (PILOTIX.ONLINE) until the shop's own domain is ready */}
        {!product.landing.own && backend.kind === 'remote' && (
          <p className="note pa-domain">
            {t('pilotads.domain.platform', { host: hostOf(product.landing.url) })} <a href="#/landing/reglages">{t('pilotads.domain.set')}</a>
          </p>
        )}
      </>
    ) : null;
  if (d.goal === 'messages') {
    const toggle = (c: Channel) => set({ channels: d.channels.includes(c) ? d.channels.filter((x) => x !== c) : [...d.channels, c] });
    const w = d.welcome ?? { text: '', questions: ['', '', ''] };
    return (
      <div className="pa-fields">
        <span className="lab">{t('pilotads.msg.where')}</span>
        <div className="pa-chips">
          {(['messenger', 'instagram', 'whatsapp'] as Channel[]).map((c) => (
            <button key={c} type="button" className={`chip ${d.channels.includes(c) ? 'on' : ''}`} aria-pressed={d.channels.includes(c)} onClick={() => toggle(c)}>
              <Icon name={c === 'whatsapp' ? 'whatsapp' : 'message'} /> {t(`pilotads.ch.${c}`)}
            </button>
          ))}
        </div>
        <p className="note">{t('pilotads.msg.dellal')}</p>
        {d.channels.includes('messenger') && (
          <>
            <label className="field">
              <span className="lab">{t('pilotads.msg.welcome')}</span>
              <input value={w.text} maxLength={PL.welcomeTextMax} placeholder={t('pilotads.msg.welcomePh')} onChange={(e) => set({ welcome: { ...w, text: e.target.value } })} />
            </label>
            <div className="pa-qs">
              {[0, 1, 2].map((k) => (
                <input key={k} value={w.questions[k] ?? ''} maxLength={PL.welcomeQuestionMax} placeholder={t('pilotads.msg.question', { n: k + 1 })} onChange={(e) => { const qs = [...w.questions]; qs[k] = e.target.value; set({ welcome: { ...w, questions: qs } }); }} />
              ))}
            </div>
          </>
        )}
      </div>
    );
  }
  if (d.goal === 'calls')
    return (
      <label className="field">
        <span className="lab">{t('pilotads.call.phone')}</span>
        <input className="ltr" type="tel" value={d.phone} placeholder="+213 6…" onChange={(e) => set({ phone: e.target.value })} aria-invalid={!!d.phone && !phoneOk(d.phone)} />
        <small className="note">{t('pilotads.call.note')}</small>
      </label>
    );
  if (d.goal === 'form') {
    const nf = d.newForm ?? { name: d.name.slice(0, PL.newFormNameMax), commune: true, variant: false, privacyUrl: o.privacyUrl, lang: 'fr' as const };
    return (
      <div className="pa-fields">
        <label className="field">
          <span className="lab">{t('pilotads.form.which')}</span>
          <select value={d.formId ?? ''} onChange={(e) => set(e.target.value ? { formId: e.target.value, newForm: null } : { formId: null, newForm: nf })}>
            <option value="">{t('pilotads.form.new')}</option>
            {o.forms.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        </label>
        {!d.formId && (
          <div className="pa-newform">
            <label className="field">
              <span className="lab">{t('pilotads.form.name')}</span>
              <input value={nf.name} maxLength={PL.newFormNameMax} onChange={(e) => set({ newForm: { ...nf, name: e.target.value } })} />
            </label>
            <p className="note">{t('pilotads.form.asks')}</p>
            <label className="pa-check">
              <input type="checkbox" checked={nf.commune} onChange={(e) => set({ newForm: { ...nf, commune: e.target.checked } })} /> {t('pilotads.form.commune')}
            </label>
            <label className="pa-check">
              <input type="checkbox" checked={nf.variant} onChange={(e) => set({ newForm: { ...nf, variant: e.target.checked } })} /> {t('pilotads.form.variant')}
            </label>
            <label className="field">
              <span className="lab">{t('pilotads.form.privacy')}</span>
              <input className="ltr" type="url" value={nf.privacyUrl} placeholder="https://…" onChange={(e) => set({ newForm: { ...nf, privacyUrl: e.target.value } })} />
              <small className="note">{t('pilotads.form.privacyNote')}</small>
            </label>
            <label className="field">
              <span className="lab">{t('pilotads.form.lang')}</span>
              <select value={nf.lang} onChange={(e) => set({ newForm: { ...nf, lang: e.target.value as 'fr' | 'ar' } })}>
                <option value="fr">Français</option>
                <option value="ar">العربية</option>
              </select>
            </label>
          </div>
        )}
        <p className="note">{t('pilotads.form.toOrders')}</p>
      </div>
    );
  }
  if (d.goal === 'engagement')
    return (
      <label className="field">
        <span className="lab">{t('pilotads.post.which')}</span>
        <select value={d.postId ?? ''} onChange={(e) => set({ postId: e.target.value || null })}>
          <option value="">{t('pilotads.post.pick')}</option>
          {o.posts.map((p) => (
            <option key={p.id} value={p.id}>
              {(p.text || p.id).slice(0, 60)} {p.at ? `· ${t('pilotads.ago', { d: since(p.at) })}` : ''}
            </option>
          ))}
        </select>
        <input className="ltr" value={d.postId ?? ''} placeholder={t('pilotads.post.paste')} onChange={(e) => set({ postId: e.target.value.replace(/[^\d_]/g, '') || null })} />
      </label>
    );
  return <p className="note">{t('pilotads.goal.awareness.more')}</p>;
}

// ---------------------------------------------------------------- step 3: the ad (photos or videos, words)
function StepAd({ o, d, set, product, lib, refetchLib, pro, cancelBoost }: { o: Opt; d: Draft; set: (p: Partial<Draft>) => void; product: P | G | null; lib: Media[]; refetchLib: () => void; pro?: boolean; cancelBoost: () => void }) {
  const { t } = useTranslation();
  const [variants, setVariants] = useState<{ primary: string; headline: string }[]>([]);
  const [by, setBy] = useState<'ai' | 'ready' | null>(null);
  const [idea, setIdea] = useState('');
  const write = useAction('ads.launch.copy', {
    silent: true,
    onDone: (r) => {
      setVariants(r.variants);
      setBy(r.by);
      if (!d.text.primary.trim() && r.variants[0]) set({ text: r.variants[0] });
      if (d.goal === 'messages' && !d.welcome?.text) set({ welcome: r.welcome });
    },
  });
  // a group: words that sell the choice (its page), never one of its products
  const ask = (lang = d.lang) =>
    product && write.mutate(isGroup(product) ? { productId: null, groupId: product.id, goal: d.goal, lang, idea } : { productId: product.id, groupId: null, goal: d.goal, lang, idea });
  // the first time this step opens with a product (or a group): three versions at once
  const asked = useRef<string>('');
  const which = product ? `${isGroup(product) ? 'g' : 'p'}${product.id}` : '';
  useEffect(() => {
    const k = `${which}:${d.goal}:${d.lang}`;
    if (product && d.goal !== 'engagement' && !d.partnerContentId && asked.current !== k) {
      asked.current = k;
      ask();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [which, d.goal, d.lang]);
  if (d.goal === 'engagement') return <p className="note">{t('pilotads.post.noAd')}</p>;
  if (d.partnerContentId)
    return (
      <div className="pa-ad">
        {!pro && <h3 className="pa-q">{t('pilotads.ask.ad')}</h3>}
        <BoostCard o={o} d={d} onCancel={cancelBoost} />
      </div>
    );
  return (
    <div className="pa-ad">
      {!pro && <h3 className="pa-q">{t('pilotads.ask.ad')}</h3>}
      <PartnerPick o={o} d={d} set={set} />
      <MediaPicker d={d} set={set} lib={lib} refetchLib={refetchLib} product={product} />
      {/* Meta's Image Animation (the owner, 22 Dec 2026: « OK »): free, photos only, off unless turned on */}
      {lib.some((m) => m.kind === 'photo' && d.mediaIds.includes(m.id)) && (
        <label className="pa-check pa-anim">
          <input type="checkbox" checked={d.imageAnimation} onChange={(e) => set({ imageAnimation: e.target.checked })} />
          <span>
            <b>
              <Icon name="sparkles" /> {t('pilotads.anim.title')}
            </b>
            <small>{t('pilotads.anim.help')}</small>
          </span>
        </label>
      )}
      <div className="pa-words">
        <div className="pa-words-head">
          <span className="lab">{t('pilotads.ad.words')}</span>
          <div className="pa-mode small" role="radiogroup" aria-label={t('pilotads.ad.lang')}>
            {(['darija', 'fr', 'ar'] as Lang[]).map((l) => (
              <button key={l} type="button" role="radio" aria-checked={d.lang === l} className={d.lang === l ? 'on' : ''} onClick={() => { set({ lang: l, text: { primary: '', headline: '' } }); store.set('ads-lang', l); }}>
                {t(`pilotads.lang.${l}`)}
              </button>
            ))}
          </div>
        </div>
        {pro && (
          <div className="pa-idea">
            <input value={idea} maxLength={PL.ideaMax} placeholder={t('pilotads.ad.ideaPh')} onChange={(e) => setIdea(e.target.value)} />
            <button type="button" className="btn small" disabled={!product || write.isPending} onClick={() => ask()}>
              <Icon name="sparkles" /> {t('pilotads.ad.rewrite')}
            </button>
          </div>
        )}
        {write.isPending ? (
          <p className="muted pa-writing">
            <Icon name="sparkles" /> {t('pilotads.ad.writing')}
          </p>
        ) : (
          !!variants.length && (
            <div className="pa-variants">
              {variants.map((v, k) => (
                <button key={k} type="button" className={`pa-variant ${d.text.primary === v.primary ? 'on' : ''}`} onClick={() => set({ text: v })} dir={d.lang === 'fr' ? 'ltr' : 'rtl'}>
                  <small>{t('pilotads.ad.version', { n: k + 1 })}</small>
                  <span>{v.primary}</span>
                </button>
              ))}
            </div>
          )
        )}
        {by === 'ready' && !!variants.length && <p className="note">{t('pilotads.ad.ready')}</p>}
        <label className="field">
          <span className="lab">{t('pilotads.ad.primary')}</span>
          <textarea rows={5} maxLength={PL.primaryTextMax} value={d.text.primary} dir={d.lang === 'fr' ? 'ltr' : 'rtl'} onChange={(e) => set({ text: { ...d.text, primary: e.target.value } })} />
        </label>
        <label className="field">
          <span className="lab">{t('pilotads.ad.headline')}</span>
          <input value={d.text.headline} maxLength={80} dir={d.lang === 'fr' ? 'ltr' : 'rtl'} onChange={(e) => set({ text: { ...d.text, headline: e.target.value } })} />
        </label>
        {!pro && (
          <button type="button" className="btn small" disabled={!product || write.isPending} onClick={() => ask()}>
            <Icon name="sparkles" /> {t('pilotads.ad.more')}
          </button>
        )}
      </div>
    </div>
  );
}

/** « Avec un influenceur »: the ad in the shop's name and a creator's (Partenaires › Influenceurs) */
function PartnerPick({ o, d, set }: { o: Opt; d: Draft; set: (p: Partial<Draft>) => void }) {
  const { t } = useTranslation();
  if (!o.partners.length) return null;
  const p = o.partners.find((x) => x.id === d.partnerId) ?? null;
  const shop = o.page?.name ?? t('pilotads.preview.page');
  return (
    <div className="pa-partner">
      <div className="pa-partner-head">
        <Icon name="handshake" /> {t('pilotads.partner.title')}
        <a href="#/influenceurs">{t('pilotads.partner.manage')}</a>
      </div>
      <select value={d.partnerId ?? ''} aria-label={t('pilotads.partner.title')} onChange={(e) => set({ partnerId: e.target.value ? Number(e.target.value) : null })}>
        <option value="">{t('pilotads.partner.none')}</option>
        {o.partners.map((x) => (
          <option key={x.id} value={x.id}>
            {x.name}
            {x.igUsername && `@${x.igUsername}` !== x.name ? ` · @${x.igUsername}` : ''}
            {x.status === 'pending' ? ` (${t('partners.st.pending')})` : ''}
          </option>
        ))}
      </select>
      <p className={p?.status === 'pending' ? 'pa-partner-warn' : 'muted'}>
        {p ? (p.status === 'pending' ? t('pilotads.partner.pending', { name: p.name }) : p.status === 'page' ? t('pilotads.partner.page', { name: p.name }) : t('pilotads.partner.both', { shop, name: p.name })) : t('pilotads.partner.help')}
      </p>
    </div>
  );
}

/** a creator's post boosted: it keeps its picture and words (Marketing › Influenceurs › Booster) */
function BoostCard({ o, d, onCancel }: { o: Opt; d: Draft; onCancel: () => void }) {
  const { t } = useTranslation();
  const b = o.boost && o.boost.id === d.partnerContentId ? o.boost : null;
  if (!b) return <Loading />;
  const name = o.partners.find((x) => x.id === (d.partnerId ?? b.partnerId))?.name ?? b.author.name;
  return (
    <div className="pa-boost">
      {b.thumb ? <img src={b.thumb} alt="" /> : <span className="pa-boost-pic" aria-hidden="true" />}
      <div>
        <b>{t('pilotads.partner.boostTitle', { name })}</b>
        <p dir="auto">{b.caption.length > 220 ? `${b.caption.slice(0, 219)}…` : b.caption}</p>
        <p className="muted">{b.platform === 'FACEBOOK' ? t('pilotads.partner.boostFb') : t('pilotads.partner.boostHelp')}</p>
        {!b.boostable ? <p className="pa-err">{b.errors[0]?.message ?? t('partners.posts.elig.INELIGIBLE')}</p> : b.errors[0] && <p className="pa-partner-warn">{b.errors[0].message}</p>}
        <button type="button" className="btn small" onClick={onCancel}>
          {t('pilotads.partner.cancelBoost')}
        </button>
      </div>
    </div>
  );
}

function MediaPicker({ d, set, lib, refetchLib, product: item }: { d: Draft; set: (p: Partial<Draft>) => void; lib: Media[]; refetchLib: () => void; product: P | G | null }) {
  // « Photo du produit »: a product's own photo (a group has no one photo of its own)
  const product = isGroup(item) ? null : item;
  const { t } = useTranslation();
  const file = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState('');
  const [pct, setPct] = useState(0);
  const toggle = (id: number) => set({ mediaIds: d.mediaIds.includes(id) ? d.mediaIds.filter((x) => x !== id) : d.mediaIds.length >= PL.mediaMax ? d.mediaIds : [...d.mediaIds, id] });
  const addFiles = async (files: FileList | null) => {
    const all = Array.from(files ?? []);
    if (file.current) file.current.value = '';
    let ids = [...d.mediaIds];
    for (const f of all.slice(0, Math.max(0, PL.mediaMax - ids.length))) {
      const isVid = f.type.startsWith('video/') || /\.(mp4|m4v|mov)$/i.test(f.name);
      try {
        if (isVid) {
          setBusy('video');
          setPct(0);
          let meta;
          try {
            meta = await readVideo(f);
          } catch (e) {
            toast(t(e instanceof VideoError && e.code === 'type' ? 'pilotads.media.videoType' : 'pilotads.media.videoBad'), 'bad');
            continue;
          }
          const r = await rpc('ads.media.videoStart', { mime: meta.mime as 'video/mp4' | 'video/quicktime', size: f.size, w: meta.w, h: meta.h, duration: Math.max(1, meta.duration), thumb: meta.thumb });
          if (r.upload) {
            if (!backend.upload) throw new Error(t('pilotads.media.videoLost'));
            const body = await videoBody(f, meta.mime);
            await sendPieces(body, r.chunk, (part, piece) => backend.upload!(`/cm/video/${r.id}/${r.key}?part=${part}`, piece), setPct);
            await rpc('ads.media.videoDone', { id: r.id });
          }
          ids = [...ids, r.id];
          set({ mediaIds: ids });
        } else {
          setBusy('photo');
          const ph = await toPlanPhoto(f);
          const r = await rpc('ads.media.photo', { jpeg: ph.jpeg, thumb: ph.thumb, w: ph.w, h: ph.h });
          ids = [...ids, r.id];
          set({ mediaIds: ids });
        }
      } catch (e: any) {
        toast(e?.message ?? t('common.error'), 'bad');
      }
    }
    setBusy('');
    setPct(0);
    refetchLib();
  };
  // the product's own photo, made an ad photo in one tap: its bytes come from the server (its HD photo from Produits ›
  // Photos when it has one, else its small picture). Never a fetch of its data: address: the site's security refuses it.
  const useProductPhoto = async () => {
    if (!product?.photo) return;
    try {
      setBusy('photo');
      const src = await rpc('ads.media.productPhoto', { productId: product.id });
      if (!src) throw new Error('no photo');
      const bytes = Uint8Array.from(atob(src.base64), (c) => c.charCodeAt(0));
      const ph = await toPlanPhoto(new Blob([bytes], { type: src.type }));
      const r = await rpc('ads.media.photo', { jpeg: ph.jpeg, thumb: ph.thumb, w: ph.w, h: ph.h });
      set({ mediaIds: [...d.mediaIds, r.id] });
      refetchLib();
    } catch (e) {
      toast(e instanceof ApiError ? e.message : t('pilotads.media.photoBad'), 'bad');
    } finally {
      setBusy('');
    }
  };
  return (
    <div className="pa-media">
      <div className="pa-media-head">
        <span className="lab">{t('pilotads.media.title', { n: d.mediaIds.length })}</span>
        <span className="note">{t('pilotads.media.tip')}</span>
      </div>
      <div className="pa-grid">
        <button type="button" className="pa-add" onClick={() => file.current?.click()} disabled={!!busy}>
          <Icon name="upload" />
          <span>{busy === 'video' ? `${Math.round(pct * 100)} %` : busy ? t('pilotads.media.sending') : t('pilotads.media.add')}</span>
        </button>
        {product?.photo && !lib.length && (
          <button type="button" className="pa-add" onClick={useProductPhoto} disabled={!!busy}>
            <img src={product.photo} alt="" />
            <span>{t('pilotads.media.useProduct')}</span>
          </button>
        )}
        {lib.map((m) => {
          const k = d.mediaIds.indexOf(m.id);
          return (
            <button key={m.id} type="button" className={`pa-tile ${k >= 0 ? 'on' : ''}`} aria-pressed={k >= 0} onClick={() => toggle(m.id)} disabled={!m.ready}>
              {m.url ? <img src={m.url} alt="" loading="lazy" /> : <span className="pa-tile-ph"><Icon name={m.kind === 'video' ? 'film' : 'image'} /></span>}
              {m.kind === 'video' && <span className="pa-vid ltr"><Icon name="play" /> {m.duration ? `${Math.round(m.duration)} s` : ''}</span>}
              {k >= 0 && <b className="pa-pick ltr">{k + 1}</b>}
            </button>
          );
        })}
      </div>
      <input ref={file} type="file" accept="image/jpeg,image/png,image/webp,video/mp4,video/quicktime" multiple hidden onChange={(e) => void addFiles(e.target.files)} />
    </div>
  );
}

/**
 * A number the person types (a budget in dollars, an age). The box may stay empty while they type, and a tap selects
 * what is in it, so a new number replaces it: « 2 » typed in a box showing 10 no longer gives 102 (seen 17 Nov 2026).
 * A number out of its limits goes back to the last good one when they leave the box. « , » or « . » for decimals.
 */
function NumBox({ value, min, max = Infinity, whole = false, onChange }: { value: number; min: number; max?: number; whole?: boolean; onChange: (v: number) => void }) {
  const [txt, setTxt] = useState(String(value));
  // the tap that put the cursor in the box: its release would undo the selection
  const fresh = useRef(false);
  const num = (v: string) => Number(v.replace(',', '.'));
  useEffect(() => {
    if (num(txt) !== value) setTxt(String(value));
  }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  const ok = (v: string) => !!v && num(v) >= min && num(v) <= max;
  return (
    <input
      type="text"
      inputMode={whole ? 'numeric' : 'decimal'}
      className="ltr"
      value={txt}
      onFocus={(e) => {
        fresh.current = true;
        e.currentTarget.setSelectionRange(0, e.currentTarget.value.length);
      }}
      onMouseUp={(e) => {
        if (fresh.current) e.preventDefault();
        fresh.current = false;
      }}
      onChange={(e) => {
        const v = e.target.value.replace(whole ? /\D/g : /[^\d.,]/g, '');
        setTxt(v);
        if (ok(v)) onChange(num(v));
      }}
      onBlur={() => {
        fresh.current = false;
        if (!ok(txt)) setTxt(String(value));
      }}
    />
  );
}

/** « https://pilotix.online/boutique/page » → « pilotix.online » ('' when it is not an address) */
function hostOf(url: string): string {
  try {
    return url ? new URL(url).host : '';
  } catch {
    return '';
  }
}

// ---------------------------------------------------------------- step 4: the budget
function StepBudget({ o, d, set, product, pro, tree }: { o: Opt; d: Draft; set: (p: Partial<Draft>) => void; product: P | G | null; pro?: boolean; tree?: Tree | null }) {
  const { t } = useTranslation();
  const { c, s } = placeOf(tree ?? null, d);
  // the ads go in an ad set (or a campaign) that has its own money: nothing to choose here
  if (s || c?.cbo) {
    const v = s ? (s.budgetLevel === 'campaign' ? c?.budgetUsd ?? null : s.budgetUsd) : (c?.budgetUsd ?? null);
    return (
      <div className="pa-money">
        {!pro && <h3 className="pa-q">{t('pilotads.ask.budget')}</h3>}
        <div className="pa-keepbox">
          <Icon name="checkcircle" />
          <span>{s && s.budgetLevel !== 'campaign' ? t('pilotads.into.keepBudget', { v: v !== null ? t('pilotads.perDay', { v: usdBudget(v) }) : '—' }) : t('pilotads.into.campaignBudget', { name: c!.name, v: v !== null ? t('pilotads.perDay', { v: usdBudget(v) }) : '—' })}</span>
        </div>
        <Safety o={o} />
      </div>
    );
  }
  const packs = product?.packs ?? [
    { key: 'test' as const, usd: 5, delivered: null },
    { key: 'best' as const, usd: 10, delivered: null },
    { key: 'fast' as const, usd: 20, delivered: null },
  ];
  return (
    <div className="pa-money">
      {!pro && <h3 className="pa-q">{t('pilotads.ask.budget')}</h3>}
      {c?.kind && tree && <CircleBudget o={o} d={d} set={set} product={product} tree={tree} kind={c.kind} pro={pro} />}
      {!c?.kind && product && product.limit.maxDzd > 0 && (
        <div className="pa-limitbox">
          <div>
            <span className="lab">{t('pilotads.limit.maxLabel')}</span>
            <b className="ltr">{da(product.limit.maxDzd)}</b>
          </div>
          <div>
            <span className="lab">{t('pilotads.limit.targetLabel')}</span>
            <b className="ltr">{da(product.limit.targetDzd)}</b>
          </div>
          <p>
            {isGroup(product)
              ? t('pilotads.group.explain', { name: iso(product.group.lowest), delivered: n(product.delivered), share: Math.round(product.share * 100) })
              : t('pilotads.limit.explain', { delivered: n(product.delivered), share: Math.round(product.share * 100) })}
          </p>
        </div>
      )}
      {!c?.kind && <div className="pa-packs" role="radiogroup" aria-label={t('pilotads.budget.perDay')}>
        {packs.map((p) => (
          <button key={p.key} type="button" role="radio" aria-checked={d.budgetUsd === p.usd} className={`pa-pack ${d.budgetUsd === p.usd ? 'on' : ''}`} onClick={() => set({ budgetUsd: p.usd })}>
            <small>{t(`pilotads.pack.${p.key}`)}</small>
            <b className="ltr">{t('pilotads.perDay', { v: usd(p.usd, 0) })}</b>
            {o.rate && <span className="ltr muted">≈ {da(Math.round(p.usd * o.rate))}</span>}
            <span>{p.delivered !== null ? t('pilotads.pack.delivered', { n: dec1(p.delivered * 7) }) : t('pilotads.pack.noData')}</span>
          </button>
        ))}
      </div>}
      <label className="field pa-own">
        <span className="lab">{t('pilotads.budget.own')}</span>
        <span className="pa-usd">
          <NumBox value={d.budgetUsd} min={PL.budgetUsdMin} onChange={(v) => set({ budgetUsd: v })} />
          <b>$</b>
        </span>
      </label>
      {!o.owner && (o.guard.launchYes || (o.guard.yesAboveUsd !== null && d.budgetUsd > o.guard.yesAboveUsd)) && <div className="warnbox">{t('pilotads.launch.ownerYes')}</div>}
      <Safety o={o} />
    </div>
  );
}

/** What Pilote auto does with an ad that loses, as its rule « Arrêter les pertes » is set: alone, advice only, nothing. */
function Safety({ o }: { o: Opt }) {
  const { t } = useTranslation();
  return <p className="note">{t(o.stopRule === 'auto' ? 'pilotads.launch.safety' : o.stopRule === 'suggest' ? 'pilotads.launch.safetySuggest' : 'pilotads.launch.safetyOff')}</p>;
}

/**
 * A new ad set in TEST or SCALE: its money comes from the product's bid limit (what a confirmed order may cost in ads,
 * the owner's formula), typed once and kept for this product. TEST: the whole test is « purchases × bid limit » for its
 * days, spent as a daily budget, no bid cap. SCALE: the bid cap is the bid limit, the start budget Pilot Checks' one.
 */
function CircleBudget({ o, d, set, product, tree, kind, pro }: { o: Opt; d: Draft; set: (p: Partial<Draft>) => void; product: P | G | null; tree: Tree; kind: 'test' | 'scale'; pro?: boolean }) {
  const { t } = useTranslation();
  // a product's bid limit is kept (a group's is typed each time)
  const saved = product && !isGroup(product) ? (tree.prefill.bidLimits[String(product.id)] ?? null) : null;
  // the bid limit typed before for this product comes back
  useEffect(() => {
    if (saved && d.bidLimitDzd === null) set({ bidLimitDzd: saved });
  }, [product?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const rate = o.rate;
  const lim = d.bidLimitDzd && rate ? d.bidLimitDzd / rate : null;
  // whole dollars a day, as the owner counts them (5, 10, 17 $…)
  const testUsd = lim ? Math.max(1, Math.round((tree.prefill.testBuys * lim) / tree.prefill.testDays)) : null;
  const cap = lim ? Math.round(lim * 100) / 100 : null;
  const base = tree.prefill.budgetBase === null ? null : tree.currency === 'DZD' ? (rate ? Math.max(1, Math.round((tree.prefill.budgetBase / rate) * 10) / 10) : null) : tree.prefill.budgetBase;
  // the money follows the bid limit (typed again: worked out again; the budget can still be changed below)
  useEffect(() => {
    if (kind === 'test' && testUsd !== null && (d.budgetUsd !== testUsd || d.bid)) set({ budgetUsd: testUsd, bid: null });
    if (kind === 'scale' && cap !== null && (d.bid?.strategy !== 'LOWEST_COST_WITH_BID_CAP' || d.bid.usd !== cap || (base !== null && d.budgetUsd !== base)))
      set({ bid: { strategy: 'LOWEST_COST_WITH_BID_CAP', usd: cap }, ...(base !== null ? { budgetUsd: base } : {}) });
  }, [d.bidLimitDzd, rate, kind]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="pa-circlebox">
      {/* in Pro « Où va la pub ? » shows it just above */}
      {!pro && (
        <div className="pa-circlenote">
          <Icon name="sparkles" />
          <span>{t(`pilotads.into.circle.${kind}`)}</span>
        </div>
      )}
      <label className="field">
        <span className="lab">{t('pilotads.into.bidLimit')}</span>
        <span className="pa-usd">
          <NumBox value={d.bidLimitDzd ?? 0} min={0} whole onChange={(v) => set({ bidLimitDzd: v > 0 ? Math.round(v) : null })} />
          <b>DA</b>
        </span>
        <small className="muted">{t('pilotads.into.bidLimitTip')}</small>
      </label>
      {!rate ? (
        <div className="warnbox">{t('pilotads.into.needRate')}</div>
      ) : !d.bidLimitDzd ? (
        <p className="note">{t('pilotads.into.typeLimit')}</p>
      ) : kind === 'test' ? (
        <p className="note">{t('pilotads.into.testBudget', { buys: tree.prefill.testBuys, limit: da(d.bidLimitDzd), days: tree.prefill.testDays, v: usd(testUsd, 0) })}</p>
      ) : (
        <p className="note">{t('pilotads.into.scaleCap', { cap: usd(cap, 2), limit: da(d.bidLimitDzd), base: base !== null ? usd(base, 0) : '—' })}</p>
      )}
    </div>
  );
}

function ProMoney({ d, set, cbo }: { d: Draft; set: (p: Partial<Draft>) => void; cbo?: boolean }) {
  const { t } = useTranslation();
  return (
    <div className="pa-promoney">
      <label className="field">
        <span className="lab">{t('pilotads.pro.level')}</span>
        <select value={d.budgetLevel} disabled={!!d.into} onChange={(e) => set({ budgetLevel: e.target.value as Draft['budgetLevel'] })}>
          <option value="campaign">{t('pilotads.pro.levelCampaign')}</option>
          <option value="adset">{t('pilotads.pro.levelAdset')}</option>
        </select>
      </label>
      <label className="field">
        <span className="lab">{t('pilotads.pro.split')}</span>
        <select value={d.split} disabled={!!d.into?.adsetId} onChange={(e) => set({ split: e.target.value as Draft['split'] })}>
          <option value="one">{t('pilotads.pro.splitOne')}</option>
          <option value="perMedia">{t('pilotads.pro.splitTest')}</option>
        </select>
      </label>
      {!cbo && <label className="field">
        <span className="lab">{t('pilotads.pro.bid')}</span>
        <select value={d.bid?.strategy ?? 'LOWEST_COST_WITHOUT_CAP'} onChange={(e) => set({ bid: e.target.value === 'LOWEST_COST_WITHOUT_CAP' ? null : { strategy: e.target.value as NonNullable<Draft['bid']>['strategy'], usd: d.bid?.usd ?? null } })}>
          <option value="LOWEST_COST_WITHOUT_CAP">{t('pilotads.pro.bidLowest')}</option>
          <option value="COST_CAP">{t('pilotads.pro.bidCost')}</option>
          <option value="LOWEST_COST_WITH_BID_CAP">{t('pilotads.pro.bidCap')}</option>
        </select>
      </label>}
      {!cbo && d.bid && (
        <label className="field">
          <span className="lab">{t('pilotads.pro.bidAmount')}</span>
          <span className="pa-usd">
            <input type="number" min={0.1} step={0.1} value={d.bid.usd ?? ''} onChange={(e) => set({ bid: { ...d.bid!, usd: Number(e.target.value) || null } })} />
            <b>$</b>
          </span>
        </label>
      )}
      <label className="field">
        <span className="lab">{t('pilotads.pro.start')}</span>
        <input type="datetime-local" value={d.start ? d.start.slice(0, 16) : ''} onChange={(e) => set({ start: e.target.value ? new Date(e.target.value).toISOString() : null })} />
      </label>
    </div>
  );
}

// ---------------------------------------------------------------- Pro: who sees the ad
function Targeting({ o, d, set }: { o: Opt; d: Draft; set: (p: Partial<Draft>) => void }) {
  const { t } = useTranslation();
  const weak = o.wilayas.filter((w) => w.weak);
  const [add, setAdd] = useState('');
  const aud = o.audiences.filter((a) => a.on);
  const own = d.productId ? o.productAudiences.find((p) => p.id === d.productId) : undefined;
  const names = [
    // the product's own lookalike takes the place of the one of all the buyers
    ...aud.filter((a) => !(own?.lookalike && a.kind === 'lookalike')).map((a) => (a.events ? t(`pilotads.aud.${a.kind}.name`) : `${t(`pilotads.aud.${a.kind}.name`)} (${n(a.size)})`)),
    ...(own?.leaveOut ? [t('pilotads.who.ownBuyers')] : []),
    ...(own?.lookalike ? [t('pilotads.who.ownLookalike')] : []),
  ];
  return (
    <div className="pa-target">
      <div className="pa-fields">
        <span className="lab">{t('pilotads.who.wilayas')}</span>
        {!!weak.length && !weak.every((w) => d.excludeWilayas.includes(w.id)) && (
          <div className="pa-weak">
            <Icon name="truck" />
            <span>{t('pilotads.who.weak', { list: weak.slice(0, 6).map((w) => `${wilayaName(w.id)} ${w.rate} %`).join(', ') })}</span>
            <button type="button" className="btn small" onClick={() => set({ excludeWilayas: [...new Set([...d.excludeWilayas, ...weak.map((w) => w.id)])] })}>
              {t('pilotads.who.leaveOut')}
            </button>
          </div>
        )}
        <div className="pa-chips">
          {!d.excludeWilayas.length && <span className="muted">{t('pilotads.who.allDz')}</span>}
          {d.excludeWilayas.map((id) => (
            <button key={id} type="button" className="chip on" onClick={() => set({ excludeWilayas: d.excludeWilayas.filter((x) => x !== id) })} aria-label={t('pilotads.who.putBack', { w: wilayaName(id) })}>
              {wilayaName(id)} <Icon name="x" />
            </button>
          ))}
          <select value={add} onChange={(e) => { const id = Number(e.target.value); if (id) set({ excludeWilayas: [...new Set([...d.excludeWilayas, id])] }); setAdd(''); }} aria-label={t('pilotads.who.add')}>
            <option value="">{t('pilotads.who.add')}</option>
            {o.wilayas.filter((w) => !d.excludeWilayas.includes(w.id) && w.id <= 48).map((w) => (
              <option key={w.id} value={w.id}>
                {wilayaName(w.id)} {w.rate !== null ? `· ${w.rate} %` : ''}
              </option>
            ))}
          </select>
        </div>
        {d.excludeWilayas.some((x) => x > 48) && <p className="note">{t('pilotads.who.newWilayas')}</p>}
      </div>
      <div className="pa-row3">
        <label className="field">
          <span className="lab">{t('pilotads.who.age')}</span>
          <span className="pa-age">
            <NumBox value={d.ageMin} min={PL.ageMin} max={PL.ageMax} whole onChange={(v) => set({ ageMin: v })} />
            <span>–</span>
            <NumBox value={d.ageMax} min={PL.ageMin} max={PL.ageMax} whole onChange={(v) => set({ ageMax: v })} />
          </span>
        </label>
        <label className="field">
          <span className="lab">{t('pilotads.who.gender')}</span>
          <select value={d.genders.length === 1 ? String(d.genders[0]) : ''} onChange={(e) => set({ genders: e.target.value ? [Number(e.target.value) as 1 | 2] : [] })}>
            <option value="">{t('pilotads.who.everyone')}</option>
            <option value="2">{t('pilotads.who.women')}</option>
            <option value="1">{t('pilotads.who.men')}</option>
          </select>
        </label>
        <label className="pa-check pa-adv">
          <input type="checkbox" checked={d.advantageAudience} onChange={(e) => set({ advantageAudience: e.target.checked })} />
          <span>
            <b>{t('pilotads.who.advantage')}</b>
            <small>{t('pilotads.who.advantageTip')}</small>
          </span>
        </label>
      </div>
      <label className="pa-check">
        <input type="checkbox" checked={d.useAudiences} onChange={(e) => set({ useAudiences: e.target.checked })} />
        <span>
          <b>{t('pilotads.who.audiences')}</b>
          <small>{names.length ? names.join(' · ') : t('pilotads.who.noAudiences')}</small>
        </span>
      </label>
      {d.goal === 'sales' && o.pixels.length > 1 && (
        <label className="field">
          <span className="lab">{t('pilotads.who.pixel')}</span>
          <select value={d.pixelId ?? ''} onChange={(e) => set({ pixelId: e.target.value || null })}>
            <option value="">{t('pilotads.who.pixelAuto')}</option>
            {o.pixels.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      )}
    </div>
  );
}

/** Pro: what a test costs and what it may bring, for each budget (3 days at least, Meta's learning). */
function TestPlan({ d, product }: { d: Draft; product: P | G | null }) {
  const { t } = useTranslation();
  const packs = product?.packs ?? [];
  if (!packs.length) return null;
  const items = d.split === 'perMedia' ? Math.max(1, d.mediaIds.length) : 1;
  return (
    <section className="card pa-test">
      <h3 className="pa-h">{t('pilotads.test.title')}</h3>
      <table>
        <thead>
          <tr>
            <th>{t('pilotads.test.budget')}</th>
            <th className="num">{t('pilotads.test.days3')}</th>
            <th className="num">{t('pilotads.test.delivered')}</th>
          </tr>
        </thead>
        <tbody>
          {packs.map((p) => (
            <tr key={p.key} className={d.budgetUsd === p.usd ? 'on' : ''}>
              <td className="ltr">{t('pilotads.perDay', { v: usd(p.usd * items, 0) })}</td>
              <td className="num ltr">{usd(p.usd * items * 3, 0)}</td>
              <td className="num">{p.delivered !== null ? `≈ ${dec1(p.delivered * items * 3)}` : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="note">{d.split === 'perMedia' ? t('pilotads.test.perMedia', { n: items }) : t('pilotads.test.note')}</p>
    </section>
  );
}

// ---------------------------------------------------------------- the preview, the checks, « Lancer »
function Preview({ o, d, lib }: { o: Opt; d: Draft; lib: Media[] }) {
  const { t } = useTranslation();
  const boost = d.partnerContentId && o.boost?.id === d.partnerContentId ? o.boost : null;
  const pic = lib.find((m) => m.id === d.mediaIds[0]);
  const first = boost ? { url: boost.thumb, kind: boost.mediaType === 'VIDEO' ? 'video' : 'photo' } : pic;
  const shop = o.page?.name ?? t('pilotads.preview.page');
  const partner = d.goal === 'engagement' ? null : (o.partners.find((x) => x.id === d.partnerId)?.name ?? (boost ? boost.author.name : null));
  // a partnership ad: two names in its head (a boosted post: the creator first)
  const name = boost && partner ? partner : shop;
  const second = partner ? (boost ? shop : partner) : null;
  const text = boost ? boost.caption : d.text.primary;
  const item = itemOf(o, d);
  const url = item?.landing?.url ?? '';
  const host = (() => {
    try {
      return url ? new URL(url).host : '';
    } catch {
      return '';
    }
  })();
  return (
    <section className="card pa-preview" aria-label={t('pilotads.preview.title')}>
      <h3 className="pa-h">{t('pilotads.preview.title')}</h3>
      <div className="pa-fb">
        <div className="pa-fb-head">
          <span className="pa-fb-two">
            <span className="pa-fb-av">{name.slice(0, 1)}</span>
            {second && <span className="pa-fb-av">{second.slice(0, 1)}</span>}
          </span>
          <span>
            <b>{second ? t('pilotads.partner.and', { a: name, b: second }) : name}</b>
            <small>{second ? t('pilotads.partner.paid') : t('pilotads.preview.sponsored')}</small>
          </span>
        </div>
        <p className="pa-fb-text" dir={boost ? 'auto' : d.text.primary ? (d.lang === 'fr' ? 'ltr' : 'rtl') : undefined}>{text || t('pilotads.preview.textPh')}</p>
        <div className="pa-fb-media">
          {first?.url ? <img src={first.url} alt="" className={!boost && d.imageAnimation && first.kind === 'photo' ? 'pa-fb-moving' : undefined} /> : <Icon name="image" />}
          {!boost && d.imageAnimation && first?.kind === 'photo' && (
            <span className="pa-fb-anim">
              <Icon name="sparkles" /> {t('pilotads.anim.badge')}
            </span>
          )}
          {first?.kind === 'video' && <span className="pa-fb-play"><Icon name="play" /></span>}
          {!boost && d.mediaIds.length > 1 && <span className="pa-fb-more ltr">+{d.mediaIds.length - 1}</span>}
        </div>
        <div className="pa-fb-foot">
          <span dir={d.text.headline ? (d.lang === 'fr' ? 'ltr' : 'rtl') : undefined}>
            <small>{d.goal === 'messages' ? t(`pilotads.ch.${d.channels[0] ?? 'messenger'}`) : d.goal === 'calls' ? d.phone : host || shop}</small>
            <b>{boost ? item?.name || t('pilotads.preview.headlinePh') : d.text.headline || t('pilotads.preview.headlinePh')}</b>
          </span>
          <span className="pa-fb-cta">{t(`pilotads.cta.${CTA[d.goal]}`)}</span>
        </div>
      </div>
    </section>
  );
}

function Checks({ problems }: { problems: { ok: boolean; text: string }[] }) {
  const { t } = useTranslation();
  return (
    <section className="card pa-checks">
      <h3 className="pa-h">{t('pilotads.check.title')}</h3>
      <ul>
        {problems.map((p, k) => (
          <li key={k} className={p.ok ? 'ok' : 'no'}>
            <Icon name={p.ok ? 'checkcircle' : 'xcircle'} /> {p.text}
          </li>
        ))}
      </ul>
    </section>
  );
}

function GoButton({ o, d, problems, mode, onDone, onSaved }: { o: Opt; d: Draft; problems: { ok: boolean }[]; mode: 'simple' | 'pro'; onDone: (r: Out<'ads.launch.go'>) => void; onSaved: (id: number) => void }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const ready = problems.every((p) => p.ok);
  const toOwner = !o.owner && (o.guard.launchYes || (o.guard.yesAboveUsd !== null && d.budgetUsd > o.guard.yesAboveUsd));
  const save = async () => {
    const r = await rpc('ads.launch.save', { id: d.id, clientId: d.id ? null : d.clientId, mode, spec: specOf(d) });
    onSaved(r.id);
    return r.id;
  };
  const go = async () => {
    setBusy(true);
    try {
      const id = await save();
      const r = await rpc('ads.launch.go', { id });
      onDone(r);
    } catch (e: any) {
      toast(e?.message ?? t('common.error'), 'bad', 8000);
    } finally {
      setBusy(false);
    }
  };
  const keep = async () => {
    try {
      await save();
      toast(t('pilotads.launch.saved'), 'ok');
    } catch (e: any) {
      toast(e?.message ?? t('common.error'), 'bad');
    }
  };
  return (
    <div className="pa-go">
      <button type="button" className="btn primary big" disabled={!ready || busy} onClick={go}>
        <Icon name="megaphone" /> {busy ? t('pilotads.launch.sending') : toOwner ? t('pilotads.launch.toOwner') : t('pilotads.launch.go', { v: usdBudget(d.budgetUsd) })}
      </button>
      <button type="button" className="btn ghost" disabled={busy || (!d.productId && !d.groupId)} onClick={keep}>
        {t('pilotads.launch.keep')}
      </button>
    </div>
  );
}

function Done({ r, base, onAgain }: { r: Out<'ads.launch.go'>; base: string; onAgain: () => void }) {
  const { t } = useTranslation();
  const live = r.status === 'live';
  return (
    <div className="card pa-done">
      <span className={`pa-done-ico ${live ? 'ok' : 'mid'}`}>
        <Icon name={live ? 'checkcircle' : 'clock'} />
      </span>
      <h2>{live ? t('pilotads.done.live') : t('pilotads.done.waiting')}</h2>
      <p className="muted">{live ? t('pilotads.done.liveText', { name: r.name }) : t('pilotads.done.waitingText')}</p>
      <div className="pa-done-btns">
        <a className="btn primary" href={base}>
          {t('pilotads.done.see')}
        </a>
        <button type="button" className="btn" onClick={onAgain}>
          {t('pilotads.done.again')}
        </button>
      </div>
      {live && <p className="note">{t('pilotads.done.next')}</p>}
    </div>
  );
}

// ---------------------------------------------------------------- the launches (drafts, waiting, live)
type L = Out<'ads.launch.list'>['launches'][number];
function Launches({ onOpen }: { onOpen: (l: L) => void }) {
  const { t } = useTranslation();
  const q = useRpc('ads.launch.list', {});
  const yes = useAction('ads.launch.approve', { success: (r) => (r.status === 'live' ? t('pilotads.done.live') : t('pilotads.wait.refused')) });
  const remove = useAction('ads.launch.remove', { success: t('pilotads.launch.removed') });
  const rows = q.data?.launches ?? [];
  const tone = useMemo(() => ({ live: 'ok', paused: 'mid', stopped: 'off', issue: 'bad', draft: 'off', waiting_yes: 'mid', launching: 'mid', failed: 'bad', refused: 'bad' }) as Record<string, string>, []);
  if (!rows.length) return null;
  return (
    <section className="card pa-launches">
      <div className="card-head">
        <h2>
          {t('pilotads.launches.title')}
          <span className="count">{rows.length}</span>
        </h2>
      </div>
      <ul>
        {rows.map((l) => (
          <li key={l.id}>
            <Icon name={GOAL_ICON[l.goal as Goal] ?? 'megaphone'} />
            <div className="pa-l-what">
              <b>{l.name}</b>
              <span className="muted">
                {l.groupId ? `${t('pilotads.launches.group', { name: iso(l.groupName ?? '') })} · ` : ''}
                {t(`pilotads.goal.${l.goal}.name`)} · {t('pilotads.perDay', { v: usdBudget(l.budgetUsd) })}
                {l.partnerName ? ` · ${t('pilotads.partner.with', { name: l.partnerName })}` : ''} · {l.by ?? '—'} · {t('pilotads.ago', { d: since(l.createdAt) })}
              </span>
              {l.error && <span className="pa-err">{l.error}</span>}
            </div>
            {/* a live launch: what Meta does with it now (paused in Mes pubs or in Meta: « En pause ») */}
            <span className={`badge t-${tone[l.now ?? l.status] ?? 'off'}`}>{t(`pilotads.lst.${l.now ?? l.status}`)}</span>
            <span className="pa-l-btns">
              {(l.status === 'draft' || l.status === 'failed') && (
                <button type="button" className="btn small" onClick={() => onOpen(l)}>
                  {t('pilotads.launches.open')}
                </button>
              )}
              {q.data?.owner && l.status === 'waiting_yes' && (
                <>
                  <button type="button" className="btn small" disabled={yes.isPending} onClick={() => yes.mutate({ id: l.id, yes: false })}>
                    {t('pilotads.wait.no')}
                  </button>
                  <button type="button" className="btn small primary" disabled={yes.isPending} onClick={() => yes.mutate({ id: l.id, yes: true })}>
                    {t('pilotads.wait.yes')}
                  </button>
                </>
              )}
              {['draft', 'failed', 'refused'].includes(l.status) && (
                <button type="button" className="pa-ib" aria-label={t('common.delete')} title={t('common.delete')} disabled={remove.isPending} onClick={() => remove.mutate({ id: l.id })}>
                  <Icon name="trash" />
                </button>
              )}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
