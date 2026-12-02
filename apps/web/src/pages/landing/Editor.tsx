// The editor of one landing page: the form on one side, the page itself on the other (live, desktop or phone), drawn
// by the very function the server uses, so what is seen here is what customers get.
import { LandingPreview } from './Preview';
import { followProduct, isProductCopy, LANDING_COLORS, LANDING_DEFAULT_COLOR, LANDING_LIMITS, landingDescriptionImageIds, landingDescriptionImageLine, LandingView, ProductPhotoSet, renderLanding, WHATSAPP_DEFAULT, WHATSAPP_VARS } from '@pilotix/shared';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { backend, Out, rpc } from '../../lib/backend';
import { da } from '../../lib/format';
import { useAction, useRpc } from '../../lib/query';
import { ErrorBox, Field, Icon, Loading } from '../../ui/kit';
import { toast } from '../../ui/toast';
import { SaveBar } from '../ai/agent';
import { useDebounced } from '../depot/OrderList';
import { DescImages, DescImg } from './DescImages';
import { useLandingFrame } from './frame';
import { LinkUse, usePrefixOf, useShownPrefix } from '../../lib/pages';
import { PageAddress } from './Domain';
import { AbandonedPurchase, PagePurchase, PagePurchaseAt } from './PagePurchase';
import { publicUrl } from './index';
import { Img, Photos } from './Photos';
import { PixelSelects } from './Pixels';
type Page = Out<'landing.get'>;
type Level = 'relaxed' | 'normal' | 'strict';
const DESKTOP_W = 1280;

/** id: the page (null: a new one); productId: a new page's product, chosen beforehand (« Personnaliser » on a product). */
export function Editor({ id, productId }: { id: number | null; productId?: number }) {
  const cur = useRpc('landing.get', { id: id ?? 0 }, { enabled: !!id, refetchOnWindowFocus: false });
  if (id && cur.isLoading) return <Loading />;
  if (id && cur.error) return <ErrorBox error={cur.error} onRetry={() => cur.refetch()} />;
  return <Form key={id ?? `new-${productId ?? ''}`} p={id ? cur.data ?? null : null} productId={productId} />;
}

const draftOf = (p: Page | null, productId?: number) => ({
  productId: p?.productId ?? productId ?? 0,
  slug: p?.slug ?? '',
  active: p ? p.active : true,
  title: p?.title ?? '',
  color: p?.color ?? LANDING_DEFAULT_COLOR,
  price: p?.price === null || p?.price === undefined ? '' : String(p.price),
  oldPrice: p?.oldPrice === null || p?.oldPrice === undefined ? '' : String(p.oldPrice),
  description: p?.description ?? '',
  variantLabel: p?.variantLabel ?? 'اللون',
  fraudLevel: (p?.fraudLevel ?? 'normal') as Level,
  pixelId: p?.pixelId ?? '',
  metaPixels: (p?.metaPixels ?? null) as number[] | null,
  tiktokPixels: (p?.tiktokPixels ?? null) as number[] | null,
  /** 'shop': as in Réglages; 'off': no button; 'own': this page's number and message */
  waMode: (p?.whatsapp ? (p.whatsapp.on ? 'own' : 'off') : 'shop') as 'shop' | 'off' | 'own',
  waNumber: p?.whatsapp?.number ?? '',
  waLabel: p?.whatsapp?.label ?? '',
  waMessage: p?.whatsapp?.message ?? '',
  stockMode: (p?.stockMode ?? 'off') as 'off' | 'hide',
  /** « Où vit cette page »: 'default' = as the boutique chose (Réglages › « Lien des pages ») */
  linkUse: (p?.linkUse ?? 'default') as LinkUse,
  /** when its orders count as Meta's Purchase, and its abandoned orders: 'default' = as the boutique chose (Réglages) */
  purchaseAt: (p?.purchaseAt ?? 'default') as PagePurchaseAt,
  abandonedPurchase: (p?.abandonedPurchase ?? 'default') as AbandonedPurchase,
  images: (p?.images ?? []) as Img[],
});
type Draft = ReturnType<typeof draftOf>;
const keyOf = (d: Draft) => JSON.stringify({ ...d, images: d.images.map((i) => [i.id ?? i.url, i.v ?? null]) });

function Form({ p, productId }: { p: Page | null; productId?: number }) {
  const { t } = useTranslation();
  const prefixOf = usePrefixOf();
  const [d, setD] = useState<Draft>(() => draftOf(p, productId));
  const shownPrefix = useShownPrefix(d.linkUse);
  const [saved, setSaved] = useState(() => keyOf(draftOf(p, productId)));
  const [slugTouched, setSlugTouched] = useState(!!p);
  const [device, setDevice] = useState<'phone' | 'desktop'>('phone');
  const [busy, setBusy] = useState(0);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }));
  const products = useRpc('landing.products', {});
  const ctx = useRpc('landing.context', { productId: d.productId }, { enabled: !!d.productId });
  // the product's photos the page follows (its ON variants only: an off one's photos leave the page)
  const photoSet = useMemo<ProductPhotoSet | null>(() => (ctx.data ? ctx.data.photos : null), [ctx.data]);
  // copies the page kept of the product's photos: dropped once (the live ones replace them), without counting as a change
  const cleaned = useRef(false);
  useEffect(() => {
    if (!photoSet || cleaned.current) return;
    cleaned.current = true;
    if (!d.images.some((x) => isProductCopy(x, photoSet))) return;
    const clean = (x: Draft) => ({ ...x, images: x.images.filter((im) => !isProductCopy(im, photoSet)) });
    setSaved((k) => (k === keyOf(d) ? keyOf(clean(d)) : k));
    setD(clean);
  }, [photoSet]); // eslint-disable-line react-hooks/exhaustive-deps
  // the photos the page shows: its own ones, then the product's live ones
  const auto = useMemo(() => (photoSet ? followProduct(d.images, photoSet).add : []), [d.images, photoSet]);
  // the WhatsApp button of Réglages (the preview's thank-you screen shows the one the page will have)
  const shopWa = useRpc('landing.settings.get', {}, { staleTime: 60_000 }).data?.settings.whatsapp;
  // the shop's « Pourquoi nous » picture: every page shows it, the preview too
  const why = useRpc('landing.why.get', {}, { staleTime: 60_000 }).data;
  const save = useAction('landing.save', {
    success: t('landing.ed.saved'),
    onDone: (r) => {
      setSaved(keyOf(d));
      if (!p) location.hash = `#/landing/pages/${r.id}`;
    },
  });
  const dirty = keyOf(d) !== saved;

  // pictures inside the description: each one is a line « [image:12] » of the text. The editor keeps what it has seen
  // of them (the saved page's, the ones added in this visit) for the preview and the list under the text.
  const [descImgs, setDescImgs] = useState<Record<number, DescImg>>(() => Object.fromEntries((p?.descImages ?? []).flatMap((x) => (x.id ? [[x.id, { id: x.id, w: x.w, h: x.h, thumb: x.thumb, src: x.src }]] : []))));
  const descRef = useRef<HTMLTextAreaElement>(null);
  /** where the cursor last was in the description (null: never put there, a picture goes at the end) */
  const descAt = useRef<number | null>(null);
  const descText = useRef(d.description);
  descText.current = d.description;
  const noteCursor = (el: HTMLTextAreaElement) => (descAt.current = el.selectionStart);
  /** a new picture: its line on its own, before the cursor's line when the cursor is at its start, else after it */
  const addDescImage = (img: DescImg) => {
    const text = descText.current;
    const at = Math.min(descAt.current ?? text.length, text.length);
    const nl = text.indexOf('\n', at);
    const pos = at === 0 || text[at - 1] === '\n' ? at : nl === -1 ? text.length : nl;
    const head = `${text.slice(0, pos)}${pos > 0 && text[pos - 1] !== '\n' ? '\n' : ''}${landingDescriptionImageLine(img.id)}`;
    const tail = text.slice(pos);
    const next = `${head}${tail && !tail.startsWith('\n') ? '\n' : ''}${tail}`;
    // the next picture of the same batch goes right after this one
    descAt.current = head.length;
    descText.current = next;
    setDescImgs((m) => ({ ...m, [img.id]: img }));
    set('description', next);
    requestAnimationFrame(() => descRef.current?.setSelectionRange(head.length, head.length));
  };
  const removeDescImage = (id: number) =>
    set(
      'description',
      d.description
        .split('\n')
        .filter((l) => landingDescriptionImageIds(l)[0] !== id)
        .join('\n'),
    );

  // a new page takes its product's name as address, until the address is typed by hand
  useEffect(() => {
    const prod = products.data?.find((x) => x.id === d.productId);
    if (!prod || slugTouched) return;
    let live = true;
    rpc('landing.freeSlug', { name: prod.name, sku: prod.sku, id: p?.id }).then((r) => live && set('slug', r.slug));
    return () => {
      live = false;
    };
  }, [d.productId, products.data]); // eslint-disable-line react-hooks/exhaustive-deps

  // « Écrire avec l'IA » next to the title: one title per click. Claude writes 3 at once: the next clicks show the other
  // two (for the same product and text), then Claude is asked again without the titles already shown.
  const titleId = useId();
  const [aiBusy, setAiBusy] = useState(false);
  const [aiNext, setAiNext] = useState<{ key: string; titles: string[] }>({ key: '', titles: [] });
  const [aiShown, setAiShown] = useState<string[]>([]);
  /** the title before the AI's (« Revenir à avant »), and who wrote the one in the box */
  const [aiUndo, setAiUndo] = useState<{ before: string; by: 'ai' | 'rules' } | null>(null);
  useEffect(() => setAiShown([]), [d.productId]);
  const num = (v: string) => (v === '' || !Number.isFinite(Number(v)) ? null : Math.max(0, Math.round(Number(v))));
  const aiTitle = async () => {
    if (!d.productId) return toast(t('landing.ed.aiNeedProduct'), 'bad');
    const key = `${d.productId}|${d.description}`;
    const before = aiUndo ? aiUndo.before : d.title;
    const show = (title: string, by: 'ai' | 'rules') => {
      set('title', title);
      setAiShown((x) => [...x, title].slice(-12));
      setAiUndo({ before, by });
    };
    const queued = aiNext.key === key ? aiNext.titles.find((x) => x !== d.title) : undefined;
    if (queued) {
      setAiNext((q) => ({ ...q, titles: q.titles.filter((x) => x !== queued) }));
      return show(queued, aiUndo?.by ?? 'ai');
    }
    setAiBusy(true);
    try {
      const r = await rpc('landing.aiTitle', { productId: d.productId, title: d.title, description: d.description, price: num(d.price), oldPrice: num(d.oldPrice), avoid: aiShown.slice(-12) });
      const [first, ...rest] = r.titles;
      if (!first) throw new Error(t('common.error'));
      setAiNext({ key, titles: rest });
      show(first, r.by);
    } catch (e) {
      toast((e as Error).message, 'bad');
    } finally {
      setAiBusy(false);
    }
  };

  const submit = () => {
    if (!d.productId) return toast(t('landing.ed.pickProduct'), 'bad');
    save.mutate({
      id: p?.id,
      productId: d.productId,
      slug: d.slug.trim(),
      active: d.active,
      title: d.title.trim(),
      color: d.color,
      price: d.price === '' ? null : Math.round(Number(d.price) || 0),
      oldPrice: d.oldPrice === '' ? null : Math.round(Number(d.oldPrice) || 0),
      description: d.description,
      variantLabel: d.variantLabel.trim(),
      fraudLevel: d.fraudLevel,
      // a pixel typed on the page before pixels had names: kept until another choice is made
      pixelId: d.metaPixels === null && d.pixelId.trim() ? d.pixelId.trim() : '',
      metaPixels: d.metaPixels,
      tiktokPixels: d.tiktokPixels,
      whatsapp: d.waMode === 'shop' ? null : d.waMode === 'off' ? { on: false, number: '', label: '', message: '' } : { on: true, number: d.waNumber.trim(), label: d.waLabel.trim(), message: d.waMessage.trim() },
      stockMode: d.stockMode,
      linkUse: d.linkUse,
      purchaseAt: d.purchaseAt,
      abandonedPurchase: d.abandonedPurchase,
      images: d.images.map((i) => (i.id ? { id: i.id, v: i.v ?? null } : { url: i.url!, w: i.w, h: i.h, v: i.v ?? null })),
    });
  };
  const remove = async () => {
    if (!p || !window.confirm(t('landing.ed.removeAsk'))) return;
    await rpc('landing.remove', { id: p.id });
    toast(t('landing.ed.removed'), 'ok');
    location.hash = '#/landing/pages';
  };

  // the preview: the public page drawn from the form (debounced so typing stays smooth)
  const view = useDebounced(d, 250);
  const { html, weight } = useMemo(() => {
    const c = ctx.data;
    if (!c) return { html: '', weight: 0 };
    const pagePrice = view.price === '' ? null : Math.round(Number(view.price) || 0);
    const shown = pagePrice ?? c.price;
    const hide = view.stockMode === 'hide';
    // as the server draws them: the variant's own price when it is not the page's, sold out ones marked (when asked),
    // the ones turned OFF always sold out, each in its place
    const variants = [
      ...c.variants.map((x) => {
        const price = pagePrice ?? x.price ?? c.price;
        return { id: x.id, title: x.title, ...(price !== shown ? { price } : {}), ...(hide && x.available !== null && x.available <= 0 ? { out: true } : {}) };
      }),
      ...(c.offVariants ?? []).map((x) => ({ id: x.id, title: x.title, out: true })),
    ].sort((a, b) => a.id - b.id);
    const v: LandingView = {
      slug: view.slug || 'apercu',
      title: view.title.trim() || c.name,
      color: view.color,
      price: shown,
      oldPrice: view.oldPrice === '' ? null : Math.round(Number(view.oldPrice) || 0),
      description: view.description,
      descImages: Object.fromEntries(landingDescriptionImageIds(view.description).flatMap((k) => (descImgs[k] ? [[k, { src: descImgs[k].src, srcset: `${descImgs[k].src} 480w`, thumb: descImgs[k].thumb, w: descImgs[k].w, h: descImgs[k].h }]] : []))),
      variantLabel: view.variantLabel.trim() || 'اللون',
      variants,
      soldOut: (hide && c.soldOut) || !!c.allOff,
      images: (() => {
        const f = photoSet ? followProduct(view.images, photoSet) : { keep: view.images.map((_, i) => i), add: [] };
        return [
          ...f.keep.map((k) => view.images[k]).map((i) => ({ src: i.src, srcset: `${i.src} 480w`, thumb: i.thumb, w: i.w, h: i.h, ...(i.v ? { v: i.v } : {}) })),
          ...f.add.map((a) => ({ src: a.url, srcset: `${a.url} 960w`, thumb: a.url, w: 960, h: 1200, ...(a.v ? { v: a.v } : {}) })),
        ];
      })(),
      fees: c.fees,
      feeSets: c.feeSets,
      variantFee: c.variantFee,
      shopName: c.shopName,
      shopLogo: c.shopLogo,
      ...(why?.image ? { why: { src: why.image.src, srcset: `${why.image.src} 480w`, thumb: why.image.thumb, w: why.image.w, h: why.image.h }, whyFirst: why.first } : {}),
      whatsapp:
        view.waMode === 'own'
          ? { number: view.waNumber, label: view.waLabel || shopWa?.label || WHATSAPP_DEFAULT.label, message: view.waMessage || shopWa?.message || WHATSAPP_DEFAULT.message }
          : view.waMode === 'shop' && shopWa?.on
            ? { number: shopWa.number, label: shopWa.label || WHATSAPP_DEFAULT.label, message: shopWa.message || WHATSAPP_DEFAULT.message }
            : null,
    };
    const r = { mode: 'preview' as const, post: '', geo: '', challenge: 'apercu', bits: c.bits };
    // the weight customers download before pictures (here the pictures are inside the page, as data)
    const light = <T extends { src: string; srcset: string; thumb: string }>(i: T) => ({ ...i, src: 'x', srcset: 'x 480w', thumb: 'x' });
    const bare = renderLanding({ ...v, ...(v.why ? { why: light(v.why) } : {}), images: v.images.map(light), descImages: Object.fromEntries(Object.entries(v.descImages ?? {}).map(([k, i]) => [k, light(i)])) }, r);
    return { html: renderLanding(v, r), weight: new Blob([bare]).size };
  }, [view, ctx.data, shopWa, photoSet, descImgs, why]);
  const frame = useRef<HTMLIFrameElement>(null);
  useLandingFrame(frame);
  // « Ordinateur »: the page drawn 1280 px wide, then scaled down to fit the box
  const box = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setScale(Math.min(1, (el.clientWidth - 28) / DESKTOP_W)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const prod = products.data?.find((x) => x.id === d.productId);

  return (
    <div className="pd lp">
      <div className="lp-ed-top">
        <a className="btn small" href="#/landing/pages">
          <Icon name="chevl" /> {t('landing.ed.back')}
        </a>
        <h1 dir="auto">{p ? d.title || p.productName : t('landing.ed.newTitle')}</h1>
        {p && (
          <a className="btn small" href={publicUrl(p.slug, prefixOf(p.linkUse))} target={backend.kind === 'demo' ? undefined : '_blank'} rel="noreferrer">
            <Icon name="external" /> {t('landing.list.open')}
          </a>
        )}
      </div>
      <div className="lp-ed">
        <form
          className="lp-ed-form"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <section className="card">
            <h2>{t('landing.ed.sProduct')}</h2>
            <Field label={t('landing.ed.product')}>
              <select value={d.productId || ''} onChange={(e) => set('productId', Number(e.target.value))}>
                <option value="">{t('landing.ed.pickProduct')}</option>
                {(products.data ?? []).map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name} · {da(x.price)}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t('landing.ed.slug')} hint={t('landing.ed.slugHint')}>
              <div className="lp-slug">
                <span className="ltr" title={shownPrefix}>
                  <span className="lp-pre">{shownPrefix}</span>
                </span>
                <input
                  className="ltr"
                  value={d.slug}
                  onChange={(e) => {
                    setSlugTouched(true);
                    set('slug', e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '-'));
                  }}
                />
              </div>
            </Field>
            <PageAddress value={d.linkUse} slug={d.slug} onChange={(u) => set('linkUse', u)} />
            <label className="check">
              <input type="checkbox" checked={d.active} onChange={(e) => set('active', e.target.checked)} />
              {t('landing.ed.active')}
            </label>
          </section>

          <section className="card">
            <h2>{t('landing.ed.sLook')}</h2>
            <Field label={t('landing.ed.color')}>
              <div className="lp-colors" role="radiogroup" aria-label={t('landing.ed.color')}>
                {LANDING_COLORS.map((c) => (
                  <button key={c} type="button" role="radio" aria-checked={d.color === c} aria-label={c} className={`lp-sw ${d.color === c ? 'on' : ''}`} style={{ background: c }} onClick={() => set('color', c)} />
                ))}
                <label className="lp-sw lp-sw-pick" title={t('landing.ed.colorOther')}>
                  <input type="color" value={d.color} onChange={(e) => set('color', e.target.value)} aria-label={t('landing.ed.colorOther')} />
                  <Icon name="pipette" />
                </label>
                <code className="ltr">{d.color}</code>
              </div>
            </Field>
            <div className="field lp-ttl">
              <div className="lp-ttl-top">
                <label className="lab" htmlFor={titleId}>
                  {t('landing.ed.title')}
                </label>
                <button type="button" className="btn small lp-ttl-ai" disabled={aiBusy || !d.productId} onClick={aiTitle}>
                  <Icon name="sparkles" /> {aiBusy ? t('landing.ed.aiBusy') : aiUndo ? t('landing.ed.aiAgain') : t('landing.ed.ai')}
                </button>
              </div>
              <input
                id={titleId}
                dir="auto"
                value={d.title}
                placeholder={prod?.name ?? ''}
                onChange={(e) => {
                  set('title', e.target.value);
                  setAiUndo(null);
                }}
              />
              {aiUndo ? (
                <div className="lp-ttl-note" role="status">
                  <Icon name="sparkles" />
                  <span>{aiUndo.by === 'ai' ? t('landing.ed.aiDone') : t('landing.ed.aiRules')}</span>
                  <button
                    type="button"
                    className="linkish"
                    onClick={() => {
                      set('title', aiUndo.before);
                      setAiUndo(null);
                    }}
                  >
                    {t('landing.ed.aiUndo')}
                  </button>
                </div>
              ) : (
                <span className="hint">{t('landing.ed.titleHint')}</span>
              )}
            </div>
            <div className="grid2">
              <Field label={t('landing.ed.price')} hint={ctx.data ? t('landing.ed.priceHint', { price: da(ctx.data.price) }) : undefined}>
                <input type="number" min={0} step={50} value={d.price} placeholder={ctx.data ? String(ctx.data.price) : ''} onChange={(e) => set('price', e.target.value)} />
              </Field>
              <Field label={t('landing.ed.oldPrice')} hint={t('landing.ed.oldPriceHint')}>
                <input type="number" min={0} step={50} value={d.oldPrice} onChange={(e) => set('oldPrice', e.target.value)} />
              </Field>
            </div>
            {ctx.data?.fixedPrice && d.price !== '' && Number(d.price) !== ctx.data.price && <p className="lp-warn-note">{t('landing.ed.fixedPrice', { price: da(ctx.data.price) })}</p>}
          </section>

          <Photos images={d.images} onChange={(f) => setD((x) => ({ ...x, images: f(x.images) }))} onBusy={(n) => setBusy((b) => b + n)} product={ctx.data ? { photo: ctx.data.photo, variants: ctx.data.variants } : null} auto={auto} />

          <section className="card">
            <h2>{t('landing.ed.sText')}</h2>
            {!!ctx.data?.variants.length && (
              <Field label={t('landing.ed.variantLabel')} hint={t('landing.ed.variantHint', { list: ctx.data.variants.map((v) => v.title).join(', ') })}>
                <input dir="auto" value={d.variantLabel} onChange={(e) => set('variantLabel', e.target.value)} />
              </Field>
            )}
            <Field label={t('landing.ed.description')} hint={t('landing.ed.descriptionHint')}>
              <textarea
                ref={descRef}
                dir="auto"
                rows={10}
                value={d.description}
                onChange={(e) => {
                  noteCursor(e.target);
                  set('description', e.target.value);
                }}
                onSelect={(e) => noteCursor(e.currentTarget)}
                onKeyUp={(e) => noteCursor(e.currentTarget)}
                onClick={(e) => noteCursor(e.currentTarget)}
                onBlur={(e) => noteCursor(e.currentTarget)}
              />
            </Field>
            <DescImages text={d.description} known={descImgs} onAdd={addDescImage} onRemove={removeDescImage} onBusy={(n) => setBusy((b) => b + n)} />
          </section>

          <section className="card">
            <h2>{t('landing.ed.sMore')}</h2>
            <PixelSelects meta={d.metaPixels} tiktok={d.tiktokPixels} onChange={(k, v) => setD((x) => ({ ...x, [k]: v, ...(k === 'metaPixels' ? { pixelId: '' } : {}) }))} />
            {d.metaPixels === null && !!d.pixelId && <p className="pd-note">{t('landing.px.legacy', { id: d.pixelId })}</p>}
            <PagePurchase at={d.purchaseAt} abandoned={d.abandonedPurchase} onAt={(v) => set('purchaseAt', v)} onAbandoned={(v) => set('abandonedPurchase', v)} />
            <Field label={t('landing.wa.page')} hint={t('landing.wa.pageHint')}>
              <select value={d.waMode} onChange={(e) => set('waMode', e.target.value as Draft['waMode'])}>
                <option value="shop">{t('landing.wa.mode.shop')}</option>
                <option value="own">{t('landing.wa.mode.own')}</option>
                <option value="off">{t('landing.wa.mode.off')}</option>
              </select>
            </Field>
            {d.waMode === 'own' && (
              <>
                <div className="grid2">
                  <Field label={t('landing.wa.number')} hint={t('landing.wa.numberHint')}>
                    <input className="ltr" type="tel" inputMode="tel" value={d.waNumber} placeholder="0661 23 45 67" onChange={(e) => set('waNumber', e.target.value)} />
                  </Field>
                  <Field label={t('landing.wa.label')}>
                    <input dir="auto" value={d.waLabel} maxLength={LANDING_LIMITS.waLabelMax} placeholder={WHATSAPP_DEFAULT.label} onChange={(e) => set('waLabel', e.target.value)} />
                  </Field>
                </div>
                <Field label={t('landing.wa.message')} hint={t('landing.wa.pageMessageHint')}>
                  <textarea dir="auto" rows={3} maxLength={LANDING_LIMITS.waMessageMax} value={d.waMessage} placeholder={WHATSAPP_DEFAULT.message} onChange={(e) => set('waMessage', e.target.value)} />
                </Field>
                <div className="lp-wa-vars">
                  {WHATSAPP_VARS.map((k) => (
                    <button key={k} type="button" className="chip" onClick={() => set('waMessage', `${d.waMessage}${d.waMessage && !/\s$/.test(d.waMessage) ? ' ' : ''}{${k}}`)}>
                      {`{${k}}`} · {t(`landing.wa.var.${k}`)}
                    </button>
                  ))}
                </div>
              </>
            )}
            <label className="lp-switch">
              <input type="checkbox" checked={d.stockMode === 'hide'} onChange={(e) => set('stockMode', e.target.checked ? 'hide' : 'off')} />
              <span>
                <b>{t('landing.ed.stockHide')}</b>
                <small>{ctx.data?.soldOut ? t('landing.ed.stockAllOut') : t('landing.ed.stockHideHelp')}</small>
              </span>
            </label>
          </section>

          <section className="card">
            <h2>{t('landing.ed.sFraud')}</h2>
            <p className="pd-note">{t('landing.ed.fraudHelp')}</p>
            <div className="lp-levels" role="radiogroup">
              {(['relaxed', 'normal', 'strict'] as Level[]).map((k) => (
                <label key={k} className={`lp-level ${d.fraudLevel === k ? 'on' : ''}`}>
                  <input type="radio" name="lvl" checked={d.fraudLevel === k} onChange={() => set('fraudLevel', k)} />
                  <b>{t(`landing.ed.lvl.${k}`)}</b>
                  <small>{t(`landing.ed.lvlHelp.${k}`)}</small>
                </label>
              ))}
            </div>
          </section>

          <div className="lp-ed-foot">
            {p && (
              <button type="button" className="btn ghost danger lp-ed-del" onClick={remove} aria-label={t('landing.ed.remove')} title={t('landing.ed.remove')}>
                <Icon name="trash" /> <span className="lp-ed-del-t">{t('landing.ed.remove')}</span>
              </button>
            )}
            <SaveBar dirty={dirty || !p} busy={save.isPending} disabled={!d.productId || busy > 0} onSave={submit} label={t('common.save')} />
          </div>
        </form>

        <aside className="lp-pv card">
          <div className="lp-pv-bar">
            <b>{t('landing.ed.preview')}</b>
            <span className="muted small">{weight ? t('landing.ed.weight', { kb: (weight / 1024).toFixed(1) }) : ''}</span>
            <div className="lp-dev" role="tablist">
              {(['phone', 'desktop'] as const).map((k) => (
                <button key={k} type="button" role="tab" aria-selected={device === k} className={device === k ? 'on' : ''} onClick={() => setDevice(k)}>
                  <Icon name={k === 'phone' ? 'phone' : 'columns'} /> {t(`landing.ed.${k}`)}
                </button>
              ))}
            </div>
          </div>
          <div ref={box} className={`lp-pv-box ${device}`} style={device === 'desktop' ? { ['--s' as string]: scale, ['--dw' as string]: `${DESKTOP_W}px` } : undefined}>
            {html ? <LandingPreview frame={frame} title={t('landing.ed.preview')} html={html} /> : <p className="muted">{t('landing.ed.pickProduct')}</p>}
          </div>
        </aside>
      </div>
    </div>
  );
}
