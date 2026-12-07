import { ReactNode, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { pageIsOn } from '../../lib/features';
import { useAction, useRpc } from '../../lib/query';
import { useSession } from '../../lib/session';
import { da, pct } from '../../lib/format';
import { useScope } from '../../lib/seller';
import { ErrorBox, Field, Icon, Loading, Tabs } from '../../ui/kit';
import { Modal } from '../../ui/modal';
import { toast } from '../../ui/toast';
import { ConfirmButton } from '../admin/bits';
import { bidi } from './stockui';
import { arabicName } from '@pilotix/shared';
import { combosOf, MAX_COMBOS, Opt, skuOf, titleOf, VariantOptions, VRow } from './VariantOptions';
import { DraftFacts, formToGuide, formTr, GuideEditor, GuideForm, guideProblem, guideToForm, guideWaiting, isSizeOption, readLang, renameGuideSize, sendGuidePics, sizeValues, useGuideTranslate } from './guide';
import { PhotoLine, PhotosHandle, ProductPhotos } from './ProductPhotos';
import { MontageBlock, montageForm, montageInput } from './Montage';

interface PackRow {
  qty: string;
  price: string;
}
interface PartRow {
  name: string;
  max: string;
}
interface ServiceRow { id?: number; name: string; price: string; cost: string; }

/** a field the form cannot be saved without */
const Req = ({ children }: { children: ReactNode }) => (
  <>
    {children} <b className="pf-req">*</b>
  </>
);

const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Create / edit a product, in the sections of the « Nouveau produit » screen: basic information, prices & margin (with the
 *  maximum discount), stock & logistics, options (variants), photos (the one place where its pictures are added:
 *  ProductPhotos), then SAV parts, packs and linked products. */
/** onCreated: a NEW product was saved (Produits proposes its landing page). */
/** tab: « guide » opens the product's Guide de vente (the product list's chip). focus: the part a « À faire » chip of the
 *  list opens (its HD photos, its prices). There is no « Description » box: the Guide de vente IS the product's
 *  description (20 Nov 2026, every shop). */
export type FormFocus = 'photo' | 'prices';
/** waiting: Pilotix keeps it off until it is Ready (« À faire »): its « Actif » box stays ticked (the seller wants it sold). */
export function ProductForm({ id, onClose, onCreated, tab, focus, waiting }: { id: number | null; onClose: () => void; onCreated?: (p: { id: number; name: string; isService: boolean; active: boolean }) => void; tab?: 'product' | 'guide'; focus?: FormFocus; waiting?: boolean }) {
  const { t } = useTranslation();
  const cur = useRpc('catalog.product', { id: id ?? 0 }, { enabled: !!id });
  if (id && cur.isLoading) return <Modal title="…" onClose={onClose}><Loading /></Modal>;
  if (id && cur.error) return <Modal title="…" onClose={onClose}><ErrorBox error={cur.error} /></Modal>;
  return <Form p={id ? cur.data ?? null : null} onClose={onClose} onCreated={onCreated} key={id ?? 'new'} t={t} tab={tab} focus={focus} waiting={waiting} />;
}

function Form({ p, onClose, onCreated, t, tab: firstTab, focus, waiting }: { p: any; onClose: () => void; onCreated?: (p: { id: number; name: string; isService: boolean; active: boolean }) => void; t: (k: string, o?: any) => string; tab?: 'product' | 'guide'; focus?: FormFocus; waiting?: boolean }) {
  const { session } = useSession();
  const admin = !!session?.isAdmin;
  const all = useRpc('catalog.products', {});
  const grids = useRpc('catalog.feeGrids', {});
  const lotsCfg = useRpc('stock.batchConfig', {});
  const [f, setF] = useState({
    name: p?.name ?? '',
    sku: p?.sku ?? '',
    price: p ? String(p.price) : '',
    cost: p ? String(p.cost) : '',
    weightKg: String(p?.weightKg ?? 1),
    photo: p?.photo ?? '',
    isService: !!p?.isService,
    hasBatches: !!p?.hasBatches,
    active: p ? !!p.active || !!waiting : true,
    fixedPrice: !!p?.fixedPrice,
    maxDiscount: p ? (p.maxDiscount === null ? '' : String(p.maxDiscount)) : '',
    feeGrid: p?.feeGrid ?? '',
    barcode: p?.barcode ?? '',
    brand: p?.brand ?? '',
    externalId: p?.externalId ?? '',
    pageUrl: p?.pageUrl ?? '',
    sellerId: p?.sellerId ? String(p.sellerId) : '',
    alertQty: String(p?.alertQty ?? 0),
    defaultCompanyId: p?.defaultCompanyId ? String(p.defaultCompanyId) : '',
  });
  const [vars, setVars] = useState<VRow[]>(() => (p?.variants ?? []).filter((v: any) => v.title !== '').map((v: any) => ({ id: v.id, title: v.title, sku: v.sku, price: v.price === null ? '' : String(v.price), cost: v.cost == null ? '' : String(v.cost), maxDiscount: v.maxDiscount == null ? '' : String(v.maxDiscount), weightKg: v.weightKg == null ? '' : String(v.weightKg), alertQty: v.alertQty == null ? '' : String(v.alertQty), feeGrid: v.feeGrid ?? '', photo: v.photo ?? '', active: v.active, titleAr: v.titleAr ?? '' })));
  // Options (Taille, Couleur, Fille / Garçon…): the variants are made from them. A product made before, with variants typed
  // one by one, keeps that list until « Organiser en options » is chosen.
  const [opts, setOpts] = useState<Opt[]>(() => (p?.options ?? []).map((o: Opt) => ({ name: o.name, values: [...o.values] })));
  const [optMode, setOptMode] = useState<boolean>(() => !p || (p.options ?? []).length > 0 || !(p.variants ?? []).some((v: any) => v.title !== ''));
  const variantPricing = (optMode && combosOf(opts).length > 0) || (!optMode && vars.length > 0);
  // combinations of the saved options that are not variants: they were unticked when the product was saved
  const [skipped] = useState<Set<string>>(() => {
    const saved = new Set<string>((p?.variants ?? []).map((v: any) => String(v.title).trim().toLowerCase()));
    return new Set(combosOf(p?.options ?? []).map((c) => titleOf(c).toLowerCase()).filter((x) => !saved.has(x)));
  });
  const [packs, setPacks] = useState<PackRow[]>(() => (p?.packs ?? []).map((x: any) => ({ qty: String(x.qty), price: String(x.price) })));
  const [montage, setMontage] = useState(() => montageForm(p?.montage));
  const [services, setServices] = useState<ServiceRow[]>(() => (p?.services ?? []).map((s: any) => ({ id: s.id, name: s.name, price: String(s.price), cost: String(s.cost) })));
  const [hasParts, setHasParts] = useState((p?.parts ?? []).length > 0);
  const [parts, setParts] = useState<PartRow[]>(() => (p?.parts ?? []).map((x: any) => ({ name: x.name, max: x.max === null ? '' : String(x.max) })));
  const [linked, setLinked] = useState<Set<number>>(() => new Set(p?.linked ?? []));
  const [relQ, setRelQ] = useState('');
  // the second tab: the product's sales guide (what the agents read during a call, what Dellal and CM AI answer with)
  const [tab, setTab] = useState<'product' | 'guide'>(firstTab ?? 'product');
  // a phone: the rare fields (barcode, brand, external id, page link, seller) wait behind « Plus de détails »
  const [rare, setRare] = useState(false);
  const { i18n } = useTranslation();
  const [guide, setGuide] = useState<GuideForm>(() => guideToForm(p?.guide ?? null, p?.guideTr, readLang(i18n.language), p?.guidePics));
  // saved: Pilot AI translates the guide's new lines into the other languages
  const translate = useGuideTranslate();
  useEffect(() => {
    if (hasParts && !parts.length) setParts([{ name: '', max: '' }]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasParts]);
  // Photos picked before the product (or a new colour / size) was saved wait in the Photos box: sent once it is saved,
  // each to its line; the form stays open meanwhile. The same for the pictures just put on the guide's answers: the
  // guide is saved with the product, then each one leaves for its answer.
  const photos = useRef<PhotosHandle>(null);
  const [sending, setSending] = useState<{ done: number; total: number } | null>(null);
  // Produits › « À faire »: the chip « + Photo HD / Prix » opens the form on that part (« + Guide de vente »: its tab)
  const formEl = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (!focus) return;
    const go = window.setTimeout(() => {
      const el = formEl.current?.querySelector<HTMLElement>(`[data-focus="${focus}"]`);
      el?.scrollIntoView({ block: 'center' });
      (el?.matches('input, textarea') ? el : el?.querySelector<HTMLElement>('input:not([type=file]), textarea'))?.focus({ preventScroll: true });
    }, 80);
    return () => window.clearTimeout(go);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const scope = useScope();
  const qc = useQueryClient();
  const guideNow = useRef(guide);
  guideNow.current = guide;
  const save = useAction('catalog.saveProduct', {
    success: t('produits.form.saved'),
    onDone: (r) => {
      const done = () => {
        onClose();
        if (!p) onCreated?.(r);
        if (r.hasGuide) void translate.run(r.id);
      };
      const n = photos.current?.waiting() ?? 0;
      const pics = guideWaiting(guideNow.current).length;
      if (!n && !pics) return done();
      const total = n + pics;
      setSending({ done: 0, total });
      void (async () => {
        if (n) await photos.current!.flush({ id: r.id, variants: r.variants.map((v) => ({ id: v.id, title: v.title })) }, (d) => setSending({ done: d, total }));
        if (!pics) return;
        const out = await sendGuidePics(r.id, guideNow.current, scope, (d) => setSending({ done: n + d, total }));
        if (out.failed) toast(`${t('produits.guide.pics.notSent', { count: out.failed })}${out.error ? ` ${out.error}` : ''}`, 'bad');
        // the product and its guide as they are now, pictures included
        await qc.invalidateQueries();
      })().finally(done);
    },
  });
  // Archiver (administrators): out of the lists, kept for the orders; deleted later from Management › Archives
  const archive = useAction('archive.set', { success: (r) => (r.done ? t('produits.form.archived') : t('produits.form.archiveStock')), onDone: (r) => r.done && onClose() });
  const canArchive = !!p && admin && pageIsOn('management', 'archive');
  const removeProduct = useAction('archive.removeProduct', { success: t('produits.form.removed'), onDone: () => onClose() });
  const set = (k: keyof typeof f, v: string | boolean) => setF({ ...f, [k]: v });
  // the colours / sizes that are on, in the options' order: each one has its photos (the Photos box)
  const low = (x: string) => x.trim().toLowerCase();
  const photoLines: PhotoLine[] = (() => {
    const on = vars.filter((v) => v.title.trim() && v.active);
    const first = optMode ? combosOf(opts).flatMap((c) => on.filter((v) => low(v.title) === low(titleOf(c))).slice(0, 1)) : [];
    return [...first, ...on.filter((v) => !first.includes(v))].map((v) => ({ id: v.id, title: v.title.trim(), photo: v.photo }));
  })();
  const setMainPhoto = (photo: string) => setF((old) => ({ ...old, photo }));
  const setLinePhoto = (line: { id?: number; title: string }, photo: string) => setVars((prev) => prev.map((x) => ((line.id ? x.id === line.id : low(x.title) === low(line.title)) ? { ...x, photo } : x)));
  const brands = [...new Set((all.data ?? []).map((x) => x.brand).filter((x): x is string => !!x))].sort();
  const others = (all.data ?? []).filter((x) => !x.isService && x.id !== p?.id);
  const q = norm(relQ);
  const relList = others.filter((x) => !q || norm(x.name).includes(q) || linked.has(x.id)).sort((a, b) => Number(linked.has(b.id)) - Number(linked.has(a.id))).slice(0, 80);
  /** values the shop already uses for each option name (Couleur → Noir, Rose…), offered as suggestions */
  const usedValues = new Map<string, string[]>();
  for (const x of others)
    for (const o of ((x as any).options ?? []) as Opt[]) {
      const k = o.name.trim().toLowerCase();
      usedValues.set(k, [...new Set([...(usedValues.get(k) ?? []), ...o.values])]);
    }

  // The codes (SKU) are Pilotix's: a new product or line gets its own when it is saved, one already saved keeps its
  // code (the form does not show or change them; the Excel import still sets them, and a former code keeps working).
  const submit = () => {
    if (!f.name.trim()) return toast(t('produits.form.needName'), 'bad');
    if (!variantPricing && (f.price === '' || f.cost === '' || f.alertQty === '')) return toast(t('produits.form.needRequired'), 'bad');
    const combos = optMode ? combosOf(opts) : [];
    if (optMode && opts.some((o) => !o.name.trim() && o.values.length)) return toast(t('produits.form.opt.needName'), 'bad');
    if (combos.length > MAX_COMBOS) return toast(t('produits.form.opt.tooMany', { count: combos.length }), 'bad');
    const price = (v: VRow) => v.price === '' ? null : Math.round(Number(v.price));
    const cost = (v: VRow) => v.cost === '' ? null : Math.round(Number(v.cost));
    const maxDiscount = (v: VRow) => v.maxDiscount === '' ? null : Math.round(Number(v.maxDiscount));
    const weightKg = (v: VRow) => v.weightKg === '' ? null : Number(v.weightKg);
    const alertQty = (v: VRow) => v.alertQty === '' ? null : Math.round(Number(v.alertQty));
    const feeGrid = (v: VRow) => v.feeGrid || null;
    const photo = (v: VRow) => v.photo.trim() || null;
    const base = f.sku.trim() || f.name.trim();
    const want = new Set(combos.map((c) => titleOf(c).toLowerCase()));
    const variants = optMode
      ? [
          // one per combination: a new one only when ticked; one already saved keeps its id (and is switched off when unticked)
          ...combos.flatMap((c) => {
            const v = vars.find((x) => x.title.trim().toLowerCase() === titleOf(c).toLowerCase());
            return v && (v.id || v.active) ? [{ id: v.id, title: titleOf(c), sku: v.sku.trim() || (v.id ? null : skuOf(base, c)), price: price(v), cost: cost(v), maxDiscount: maxDiscount(v), weightKg: weightKg(v), alertQty: alertQty(v), feeGrid: feeGrid(v), photo: photo(v), active: v.active, ...(v.titleAr !== undefined ? { titleAr: v.titleAr.trim() } : {}) }] : [];
          }),
          ...vars.filter((v) => v.id && !want.has(v.title.trim().toLowerCase())).map((v) => ({ id: v.id, title: v.title.trim(), sku: v.sku.trim() || null, price: price(v), cost: cost(v), maxDiscount: maxDiscount(v), weightKg: weightKg(v), alertQty: alertQty(v), feeGrid: feeGrid(v), photo: photo(v), active: v.active, ...(v.titleAr !== undefined ? { titleAr: v.titleAr.trim() } : {}) })),
        ]
      : vars.filter((v) => v.title.trim() || v.id).map((v) => ({ id: v.id, title: v.title.trim(), sku: v.sku.trim() || null, price: price(v), cost: cost(v), maxDiscount: maxDiscount(v), weightKg: weightKg(v), alertQty: alertQty(v), feeGrid: feeGrid(v), photo: photo(v), active: v.active, ...(v.titleAr !== undefined ? { titleAr: v.titleAr.trim() } : {}) }));
    // Keep legacy variant overrides. Blank fields inherit the existing product pricing.
    // New products with variants must have an explicit sale and purchase price per active variant.
    if (variantPricing && !p && variants.some((v) => v.active && (v.price == null || v.cost == null))) {
      return toast('Enter purchase and selling prices for every active variant.', 'bad');
    }
    if (services.some((s) => !s.name.trim() || s.price === '' || s.cost === '')) return toast('Enter a name, selling price and service cost for each additional service.', 'bad');
    if (services.some((s) => /^montage/i.test(s.name.trim()))) return toast(t('produits.montage.useSwitch'), 'bad');
    if (montage.on && (montage.price === '' || montage.cost === '')) return toast(t('produits.montage.needPrice'), 'bad');
    const sales = formToGuide(guide, sizeValues(optMode ? opts : []));
    const problem = guideProblem(sales, t);
    if (problem) {
      setTab('guide');
      return toast(problem, 'bad');
    }
    save.mutate({
      id: p?.id,
      name: f.name.trim(),
      sku: f.sku.trim() || null,
      price: variantPricing && !p ? (variants.find((v) => v.active)?.price ?? 0) : Math.round(Number(f.price) || 0),
      cost: variantPricing && !p ? (variants.find((v) => v.active)?.cost ?? 0) : Math.round(Number(f.cost) || 0),
      weightKg: Number(f.weightKg) || 0,
      photo: f.photo.trim() || null,
      isService: f.isService,
      ...(lotsCfg.data?.on ? { hasBatches: f.hasBatches } : {}),
      active: f.active,
      fixedPrice: f.fixedPrice,
      maxDiscount: f.maxDiscount === '' ? null : Math.max(0, Math.round(Number(f.maxDiscount) || 0)),
      feeGrid: f.feeGrid || null,
      barcode: f.barcode.trim() || null,
      brand: f.brand.trim() || null,
      externalId: f.externalId.trim() || null,
      pageUrl: f.pageUrl.trim() || null,
      sellerId: f.sellerId ? Number(f.sellerId) : null,
      alertQty: Math.max(0, Math.round(Number(f.alertQty) || 0)),
      defaultCompanyId: f.defaultCompanyId ? Number(f.defaultCompanyId) : null,
      variants,
      options: optMode ? opts.filter((o) => o.name.trim() && o.values.length).map((o) => ({ name: o.name.trim(), values: o.values })) : undefined,
      packs: packs.filter((x) => Number(x.qty) > 1 && Number(x.price) > 0).map((x) => ({ qty: Math.round(Number(x.qty)), price: Math.round(Number(x.price)) })),
      linked: [...linked],
      parts: hasParts ? parts.filter((x) => x.name.trim()).map((x) => ({ name: x.name.trim(), max: x.max === '' ? null : Math.round(Number(x.max)) || null })) : [],
      services: services.map((x) => ({ id: x.id, name: x.name.trim(), price: Math.round(Number(x.price)), cost: Math.round(Number(x.cost)) })),
      montage: f.isService ? null : montageInput(montage),
      guide: sales,
      guideTr: formTr(guide, sales),
    });
  };
  /** what « Écrire avec l'IA » knows of the product: this form as it is now (saved or not) */
  const draftFacts = (): DraftFacts => {
    const names = new Map((all.data ?? []).map((x) => [x.id, x.name] as const));
    return {
      productId: p?.id,
      name: f.name.trim(),
      brand: f.brand.trim() || undefined,
      price: Math.round(Number(f.price) || 0) || undefined,
      variants: [...new Set((optMode ? combosOf(opts).map((c) => titleOf(c)) : vars.map((v) => v.title.trim())).filter(Boolean))].slice(0, 200),
      packs: packs.filter((x) => Number(x.qty) > 1 && Number(x.price) > 0).map((x) => ({ qty: Math.round(Number(x.qty)), price: Math.round(Number(x.price)) })),
      linked: [...linked].map((x) => names.get(x)).filter((x): x is string => !!x).slice(0, 50),
      services: services.filter((x) => x.name.trim()).map((x) => ({ name: x.name.trim(), price: Math.round(Number(x.price) || 0) })),
      options: optMode ? opts.filter((o) => o.name.trim() && o.values.length).map((o) => ({ name: o.name.trim(), values: o.values })) : [],
      linkedIds: [...linked],
    };
  };

  return (
    <Modal
      wide
      className="pf-modal"
      title={p ? t('produits.form.editTitle', { name: p.name }) : t('produits.form.newTitle')}
      onClose={onClose}
      footer={
        <>
          {!!p && admin && <ConfirmButton className="btn danger ghost" disabled={removeProduct.isPending} question={t('produits.form.removeAsk', { name: p.name })} onConfirm={() => removeProduct.mutate({ id: p.id })}><Icon name="trash" /> {t('produits.form.remove')}</ConfirmButton>}
          {canArchive && (
            <ConfirmButton className="btn ghost" disabled={archive.isPending} question={t('produits.form.archiveAsk')} onConfirm={() => archive.mutate({ kind: 'products', ids: [p.id], archived: true })}>
              <Icon name="archive" /> {t('produits.form.archive')}
            </ConfirmButton>
          )}
          <span className="grow" />
          <button className="btn" disabled={!!sending} onClick={onClose}>
            {t('common.close')}
          </button>
          <button className="btn primary" disabled={save.isPending || !!sending} onClick={submit}>
            {sending ? t('produits.hd.sending', sending) : p ? t('common.save') : t('produits.form.create')}
          </button>
        </>
      }
    >
      <div className="pf-tabs">
        <Tabs value={tab} onChange={setTab} items={[{ value: 'product', label: t('produits.guide.productTab') }, { value: 'guide', label: t('produits.guide.tab') }]} />
      </div>
      <div hidden={tab !== 'guide'}>
        <GuideEditor value={guide} onChange={setGuide} facts={draftFacts} products={others.map((x) => ({ id: x.id, name: x.name }))} pictures={p?.guidePictures !== false} />
      </div>
      <form
        ref={formEl}
        className="pf"
        hidden={tab !== 'product'}
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <section className="pf-sec pf-basic">
          <h3>{t('produits.form.basic')}</h3>
          <div className="pf-grid4">
            <Field label={<Req>{t('produits.form.name')}</Req>}>
              <input required value={f.name} onChange={(e) => set('name', e.target.value)} />
            </Field>
            <div className={`pf-rare ${rare ? 'open' : ''}`}>
            <Field label={t('produits.form.barcode')}>
              <input className="ltr" value={f.barcode} onChange={(e) => set('barcode', e.target.value)} />
            </Field>
            <Field label={t('produits.form.brand')}>
              <input list="pf-brands" value={f.brand} placeholder={t('produits.form.brandPh')} onChange={(e) => set('brand', e.target.value)} />
              <datalist id="pf-brands">
                {brands.map((b) => (
                  <option key={b} value={b} />
                ))}
              </datalist>
            </Field>
            <Field label={t('produits.form.externalId')}>
              <input className="ltr" value={f.externalId} onChange={(e) => set('externalId', e.target.value)} />
            </Field>
            <Field label={t('produits.form.pageUrl')}>
              <input className="ltr" placeholder="https://…" value={f.pageUrl} onChange={(e) => set('pageUrl', e.target.value)} />
            </Field>
            <Field label={t('produits.form.seller')}>
              <select value={f.sellerId} onChange={(e) => set('sellerId', e.target.value)}>
                <option value="">{t('produits.form.sellerPh')}</option>
                {grids.data?.sellers.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </select>
            </Field>
            </div>
          </div>
          <button type="button" className="pf-rare-btn" aria-expanded={rare} onClick={() => setRare((o) => !o)}>
            <span>
              <b>{t('produits.form.rareMore')}</b> <small>{t('produits.form.rareWhat')}</small>
            </span>
            <Icon name="chevron" className={`pd-chev ${rare ? 'open' : ''}`} />
          </button>
          {/* the product's description is its Guide de vente: one text, written in the other tab */}
          <div className="pf-desc-guide">
            <Icon name="book" />
            <span>{t('produits.form.descriptionIsGuide')}</span>
            <button
              type="button"
              className="btn small"
              onClick={(e) => {
                // the guide opens at its top (« En bref »), not as far down as this line was
                const box = e.currentTarget.closest<HTMLElement>('.modal-body, .pxk-body');
                setTab('guide');
                box?.scrollTo({ top: 0 });
              }}
            >
              {t('produits.form.openGuide')}
            </button>
          </div>
        </section>

        <div className="pf-two pf-prices">
          {!variantPricing && <section className="pf-sec" data-focus="prices">
            <h3>{t('produits.form.pricing')}</h3>
            <div className="grid2">
              <Field label={<Req>{t('produits.form.cost')}</Req>}>
                <input type="number" min={0} step={50} value={f.cost} onChange={(e) => set('cost', e.target.value)} />
              </Field>
              <Field label={<Req>{t('produits.form.price')}</Req>}>
                <input type="number" min={0} step={50} value={f.price} onChange={(e) => set('price', e.target.value)} />
              </Field>
            </div>
            {!f.isService && !(Number(f.cost) > 0) && <p className="pf-warn">⚠ {t('produits.form.noCost')}</p>}
            {Number(f.price) > 0 && Number(f.cost) > 0 && (
              <p className={`pf-margin ${Number(f.price) - Number(f.cost) < 0 ? 'bad' : ''}`}>
                {t('produits.form.marginIs', { m: bidi(da(Number(f.price) - Number(f.cost))), r: bidi(pct((Number(f.price) - Number(f.cost)) / Number(f.price))) })}
              </p>
            )}
            <Field
              label={
                <>
                  {t('produits.form.maxDiscount')}
                  {!admin && <Icon name="lock" className="pd-lock" />}
                </>
              }
              hint={f.maxDiscount === '' ? t('produits.form.maxDiscountHint') : t('produits.prices.floor', { price: bidi(da(Math.max(0, (Number(f.price) || 0) - (Number(f.maxDiscount) || 0)))) })}
            >
              <input type="number" min={0} step={50} disabled={!admin} placeholder={t('produits.prices.noLimit')} value={f.maxDiscount} onChange={(e) => set('maxDiscount', e.target.value)} />
            </Field>
            <label className="check">
              <input type="checkbox" checked={f.fixedPrice} onChange={(e) => set('fixedPrice', e.target.checked)} />
              {t('produits.form.fixedPrice')}
            </label>
          </section>}

          <section className="pf-sec" style={variantPricing ? { gridColumn: '1 / -1' } : undefined}>
            <h3>{variantPricing ? 'Product availability & delivery' : t('produits.form.logistics')}</h3>
            <div className="grid2">
              {!variantPricing && <><Field label={<Req>{t('produits.form.alertQty')}</Req>} hint={t('produits.form.alertQtyHint')}>
                <input type="number" min={0} step={1} disabled={f.isService} value={f.alertQty} onChange={(e) => set('alertQty', e.target.value)} />
              </Field>
              <Field label={t('produits.form.weight')}>
                <input type="number" min={0} step={0.1} value={f.weightKg} onChange={(e) => set('weightKg', e.target.value)} />
              </Field>
              <Field label={t('produits.form.feeGrid')} hint={t('produits.form.feeGridHint')}>
                <select value={f.feeGrid} onChange={(e) => set('feeGrid', e.target.value)}>
                  <option value="">{grids.data?.defaultGrid ? `— ${grids.data.defaultGrid} —` : '—'}</option>
                  {grids.data?.grids.map((g) => (
                    <option key={g} value={g}>
                      {g}
                    </option>
                  ))}
                  {f.feeGrid && !grids.data?.grids.includes(f.feeGrid) && <option value={f.feeGrid}>{f.feeGrid}</option>}
                </select>
              </Field>
              </>}
              <Field label={t('produits.form.company')}>
                <select value={f.defaultCompanyId} onChange={(e) => set('defaultCompanyId', e.target.value)}>
                  <option value="">{t('produits.form.companyPh')}</option>
                  {grids.data?.companies.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
            <div className="pf-checks">
              <label className="check">
                <input type="checkbox" checked={f.isService} onChange={(e) => set('isService', e.target.checked)} />
                {t('produits.form.isService')}
              </label>
              <label className="check">
                <input type="checkbox" checked={f.active} onChange={(e) => set('active', e.target.checked)} />
                {t('produits.form.active')}
              </label>
              {waiting && f.active && <p className="muted small">{t('produits.ready.lockedHint')}</p>}
              {lotsCfg.data?.on && !f.isService && (
                <label className="check" title={t('produits.form.hasBatchesHint')}>
                  <input type="checkbox" checked={f.hasBatches} onChange={(e) => set('hasBatches', e.target.checked)} />
                  {t('produits.form.hasBatches')}
                </label>
              )}
            </div>
          </section>
        </div>

        <section className="pf-sec pf-variants">
          <div className="pf-head">
            <h3>{t('produits.form.variants')}</h3>
            {!optMode && (
              <div className="row" style={{ gap: 8 }}>
                <button type="button" className="btn small" onClick={() => setOptMode(true)}>
                  <Icon name="layers" />
                  {t('produits.form.opt.organize')}
                </button>
                <button type="button" className="btn small primary" onClick={() => setVars([...vars, { title: '', sku: '', price: '', cost: '', maxDiscount: '', weightKg: '', alertQty: '', feeGrid: '', photo: '', active: true }])}>
                  <Icon name="plus" />
                  {t('produits.form.addVariant')}
                </button>
              </div>
            )}
          </div>
          {optMode ? (
            <VariantOptions opts={opts} setOpts={setOpts} vars={vars} setVars={setVars} basePrice={Number(f.price) || 0} baseCost={Number(f.cost) || 0} basePhoto={f.photo} baseDiscount={f.maxDiscount === '' ? null : Number(f.maxDiscount) || 0} admin={admin} used={usedValues} skipped={skipped} feeGrids={grids.data?.grids ?? []} onRenameValue={(o, from, to) => isSizeOption(o.name) && setGuide((g) => renameGuideSize(g, from, to))} />
          ) : (
            <>
              {vars.length ? (
                <div className="items-ed">
                  {vars.map((v, i) => (
                    <div key={v.id ?? `n${i}`} className="item-row bjpv-row">
                      <input aria-label={t('produits.form.variants')} value={v.title} placeholder={t('produits.form.variantPh')} onChange={(e) => setVars(vars.map((x, k) => (k === i ? { ...x, title: e.target.value } : x)))} />
                      <input dir="rtl" aria-label={`${t('produits.form.titleAr')} ${v.title}`} title={t('produits.form.titleArHint')} value={v.titleAr ?? ''} placeholder={arabicName(v.title) || t('produits.form.titleAr')} onChange={(e) => setVars(vars.map((x, k) => (k === i ? { ...x, titleAr: e.target.value } : x)))} />
                      <span className="muted small">{(v.photo || f.photo) && <img src={v.photo || f.photo} alt="" style={{ width: 32, height: 32, objectFit: 'contain', verticalAlign: 'middle' }} />} Margin: {da(Number(v.price || f.price || 0) - Number(v.cost || f.cost || 0))}</span>
                      <input type="number" min={0} step={50} aria-label={`Purchase price ${v.title}`} value={v.cost} placeholder={f.cost || 'Purchase (DA)'} onChange={(e) => setVars(vars.map((x, k) => k === i ? { ...x, cost: e.target.value } : x))} />
                      <input type="number" min={0} step={50} aria-label={`Selling price ${v.title}`} value={v.price} placeholder={f.price || 'Sale (DA)'} onChange={(e) => setVars(vars.map((x, k) => k === i ? { ...x, price: e.target.value } : x))} />
                      <input type="number" min={0} step={50} disabled={!admin} aria-label={`Maximum discount ${v.title}`} value={v.maxDiscount} placeholder={f.maxDiscount || 'Max. discount'} onChange={(e) => setVars(vars.map((x, k) => k === i ? { ...x, maxDiscount: e.target.value } : x))} />
                      <input type="number" min={0} step={0.1} aria-label="Weight" value={v.weightKg} placeholder="Weight (kg)" onChange={(e) => setVars(vars.map((x, k) => (k === i ? { ...x, weightKg: e.target.value } : x)))} />
                      <input type="number" min={0} step={1} aria-label="Minimum stock" value={v.alertQty} placeholder="Minimum stock" onChange={(e) => setVars(vars.map((x, k) => (k === i ? { ...x, alertQty: e.target.value } : x)))} />
                      <select aria-label="Delivery grid" value={v.feeGrid} onChange={(e) => setVars(vars.map((x, k) => (k === i ? { ...x, feeGrid: e.target.value } : x)))}><option value="">Product default</option>{(grids.data?.grids ?? []).map((g) => <option key={g} value={g}>{g}</option>)}</select>
                      <label className="check">
                        <input type="checkbox" checked={v.active} onChange={(e) => setVars(vars.map((x, k) => (k === i ? { ...x, active: e.target.checked } : x)))} />
                        {t('produits.form.variantActive')}
                      </label>
                      {v.id ? (
                        <span />
                      ) : (
                        <button type="button" className="icon-btn" aria-label={t('produits.form.remove')} onClick={() => setVars(vars.filter((_, k) => k !== i))}>
                          ✕
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <p className="pf-empty">
                  <Icon name="package" />
                  {t('produits.form.noVariants')}
                </p>
              )}
              <p className="muted small">{t('produits.form.variantsHelp')}</p>
            </>
          )}
        </section>

        <section className="pf-sec pf-photo" data-focus="photo">
          <ProductPhotos ref={photos} productId={p?.id ?? null} lines={photoLines} photo={f.photo} onMain={setMainPhoto} onLine={setLinePhoto} />
        </section>

        {!f.isService && <MontageBlock value={montage} onChange={setMontage} />}

        <section className="pf-sec">
        <h3>{t('produits.montage.otherTitle')}</h3>
        <p className="muted small">{t('produits.montage.otherHelp')}</p>
        <div className="items-ed">
          {services.map((sv, index) => (
            <div key={sv.id ?? `new-${index}`} className="item-row bjpt-row">
              <input aria-label="Service name" placeholder={t('produits.montage.otherPh')} value={sv.name} onChange={(e) => setServices((old) => old.map((x, k) => k === index ? { ...x, name: e.target.value } : x))} />
              <input aria-label="Service selling price (DA)" type="number" min={0} step={50} placeholder="Selling price (DA)" value={sv.price} onChange={(e) => setServices((old) => old.map((x, k) => k === index ? { ...x, price: e.target.value } : x))} />
              <input aria-label="Service cost (DA)" type="number" min={0} step={50} placeholder="Service cost (DA)" value={sv.cost} onChange={(e) => setServices((old) => old.map((x, k) => k === index ? { ...x, cost: e.target.value } : x))} />
              <button type="button" className="icon-btn" aria-label="Remove service" onClick={() => setServices((old) => old.filter((_, k) => k !== index))}>✕</button>
            </div>
          ))}
          <button type="button" className="btn small" onClick={() => setServices((old) => [...old, { name: '', price: '', cost: '' }])}>{t('produits.montage.otherAdd')}</button>
        </div>
        </section>

        <section className="pf-sec">
        <h3>{t('produits.form.parts')}</h3>
        <Field label={t('produits.form.hasParts')}>
          <select value={hasParts ? 'yes' : 'no'} onChange={(e) => setHasParts(e.target.value === 'yes')}>
            <option value="no">{t('common.no')}</option>
            <option value="yes">{t('common.yes')}</option>
          </select>
        </Field>
        <p className="muted small">{t('produits.form.partsHelp')}</p>
        {hasParts && (
          <div className="items-ed">
            {parts.map((x, i) => (
              <div key={i} className="item-row bjpt-row">
                <input aria-label={t('produits.form.parts')} value={x.name} placeholder={t('produits.form.partPh')} onChange={(e) => setParts(parts.map((y, k) => (k === i ? { ...y, name: e.target.value } : y)))} />
                <input type="number" min={1} step={1} aria-label={t('produits.form.partMax')} value={x.max} placeholder={t('produits.form.partMax')} onChange={(e) => setParts(parts.map((y, k) => (k === i ? { ...y, max: e.target.value } : y)))} />
                <button type="button" className="icon-btn" aria-label={t('produits.form.remove')} onClick={() => setParts(parts.filter((_, k) => k !== i))}>
                  ✕
                </button>
              </div>
            ))}
            <div>
              <button type="button" className="btn small" onClick={() => setParts([...parts, { name: '', max: '' }])}>
                {t('produits.form.addPart')}
              </button>
            </div>
          </div>
        )}

        </section>

        <details className="pf-sec pf-more" open={services.length > 0 || (!!p && (packs.length > 0 || hasParts || linked.size > 0))}>
          <summary>{t('produits.form.more')}</summary>
        <h3>{t('produits.form.upsell')}</h3>
        <p className="muted small">{t('produits.form.upsellHelp')}</p>
        <div className="items-ed">
          {packs.map((x, i) => (
            <div key={i} className="item-row bjpt-row">
              <label className="row small">
                <span className="muted">{t('produits.form.packQty')}</span>
                <input type="number" min={2} step={1} value={x.qty} placeholder="2" onChange={(e) => setPacks(packs.map((y, k) => (k === i ? { ...y, qty: e.target.value } : y)))} />
              </label>
              <label className="row small">
                <span className="muted">{t('produits.form.packPrice')}</span>
                <input type="number" min={0} step={50} value={x.price} placeholder="18000" onChange={(e) => setPacks(packs.map((y, k) => (k === i ? { ...y, price: e.target.value } : y)))} />
              </label>
              <button type="button" className="icon-btn" aria-label={t('produits.form.remove')} onClick={() => setPacks(packs.filter((_, k) => k !== i))}>
                ✕
              </button>
            </div>
          ))}
          <div>
            <button type="button" className="btn small" onClick={() => setPacks([...packs, { qty: String(packs.length ? Math.max(...packs.map((y) => Number(y.qty) || 1)) + 1 : 2), price: '' }])}>
              {t('produits.form.addPack')}
            </button>
          </div>
        </div>
        <Field label={t('produits.form.linked')}>
          <input type="search" aria-label={t('produits.form.linkedPh')} placeholder={t('produits.form.linkedPh')} value={relQ} onChange={(e) => setRelQ(e.target.value)} />
        </Field>
        <div className="qd2-rel">
          {relList.map((x) => (
            <label key={x.id} className="check">
              <input
                type="checkbox"
                checked={linked.has(x.id)}
                onChange={(e) => {
                  const s = new Set(linked);
                  e.target.checked ? s.add(x.id) : s.delete(x.id);
                  setLinked(s);
                }}
              />
              {x.name}
              {!x.active && <small className="muted"> {t('produits.form.inactive')}</small>}
            </label>
          ))}
        </div>

        </details>
      </form>
    </Modal>
  );
}
