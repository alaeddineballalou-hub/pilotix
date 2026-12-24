// Studio photo › Atelier (the owner's design 5, 22 Dec 2026): for one product, its photos (one per variant), 5 ideas (a
// place, a child of the product's age, a colour), the big preview (Pub · Vidéo 4 s · Photo sans texte), the ad's words
// (Pilotix's own: the AI never writes them) and the whole pack. His three rules on every picture: the product's age (from
// its sales guide), Algerian children, one photo per variant. The pictures are Higgsfield's (createur.atelierMake, the
// shop's credits); in the browser preview (no Higgsfield) they are EXAMPLES drawn from the variant's own photo. The
// website photos made by Higgsfield go to their variant (« Enregistrer dans le produit »); the ads are downloaded. A
// 4-second video starts from an ad's picture made by Higgsfield (Seedance 2.5, with its sound: createur.atelierVideo, then
// checked every 5 s until it is ready); Pilotix's words (the pub's, without the strengths) are shown over it and written
// into the file when it is downloaded (ateliervideo.ts). In the preview, the video is the example picture coming closer.
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ATELIER_KIDS, ATELIER_PLACES, AtelierKid, AtelierPlace } from '@pilotix/shared';
import { Out, rpc } from '../../lib/backend';
import { useRpc } from '../../lib/query';
import { ErrorBox, Field, Help, Icon, Loading } from '../../ui/kit';
import { toast } from '../../ui/toast';
import { AdWords, atelierWordsLayer, drawAtelierAd, exampleBase } from './atelierimg';
import { burnWords, recordType, videoUrl } from './ateliervideo';
import { aiPhoto, AiPhoto, download, savable } from './studioimg';

const K = 'studio.at.';
type Product = Out<'createur.studio'>['products'][number];
type At = Out<'createur.atelier'>;
type Age = NonNullable<At['age']>;
type Variant = At['variants'][number];
export type AtelierShop = { name: string; phone: string; logo: string | null } | null;

const PLACES = ATELIER_PLACES;
type Place = AtelierPlace;
const KIDS = ATELIER_KIDS;
type Kid = AtelierKid;
const ALL = 'all' as const;
type Choice = number | typeof ALL;
type Idea = { key: string; place: Place; kid: Kid; age: number | null; variant: Choice };
type Feat = { text: string; on: boolean };
/** a variant's photo: what the page shows, and the team's own (sent to Higgsfield in place of Pilotix's) */
type Pic = { show: string | null; mine: AiPhoto | null };
/** a picture of the pack: made by Higgsfield (its `shot`, and until when it can be made again once for free), or an
 *  example (the preview) */
type Made = { src: string; ai: boolean; shot: number | null; freeUntil: number };
/** the server gives the free remake for 24 h; the page says « gratuit » a little less long, so it never says it wrongly */
const FREE_SHOWN_MS = 23.5 * 3600_000;
/** an idea's video: Higgsfield's (an address of its MP4 in this page), or the preview's example (its picture) */
type Vid = { src: string; still: boolean };
/** a video is checked every 5 s, for 20 minutes at most */
const VIDEO_POLL_MS = 5000;
const VIDEO_MAX_MS = 20 * 60_000;
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const clock = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
const errText = (e: unknown) => String((e as { message?: string })?.message ?? e ?? '').slice(0, 300);
type Tab = 'ad' | 'video' | 'clean';
const TABS: Tab[] = ['ad', 'video', 'clean'];
const CTA = 'اطلب الآن';
const COD = 'الدفع عند الاستلام';
const DA = 'دج';
const MAX_FEATS = 3;
/** « un enfant par couleur »: 6 colours at most on one picture (the server's limit; the first 6) */
const GROUP_MAX = 6;

/** The 5 first ideas: the colours in turn (the last one all of them, when they are colours and not sizes), the places
 *  for the child's age, the ages from the middle of the product's range. */
function firstIdeas(vs: Variant[], whole: Age | null, many: boolean): Idea[] {
  const young = (whole?.max ?? whole?.min ?? 36) <= 24;
  const places: Place[] = young ? ['living', 'bedroom', 'garden', 'park', 'patio'] : ['garden', 'bedroom', 'playroom', 'patio', 'school'];
  const kids: Kid[] = ['girl', 'girl', 'boy', 'boy', many ? 'group' : 'two'];
  return places.map((place, k) => {
    const variant: Choice = k === 4 && many ? ALL : vs[k % vs.length].id;
    const age = (variant === ALL ? whole : (vs.find((v) => v.id === variant)?.age ?? whole)) ?? null;
    return { key: `i${k}`, place, kid: kids[k], variant, age: age ? (age.picks[k] ?? age.choices[0] ?? null) : null };
  });
}

/** The nearest age of a range (when the idea moves to a colour or a size with another range). */
const nearest = (age: Age | null, m: number | null) => (!age ? null : m == null ? age.picks[0] : age.choices.reduce((b, c) => (Math.abs(c - m) < Math.abs(b - m) ? c : b), age.choices[0]));

export function Atelier({ product, shop }: { product: Product; shop: AtelierShop }) {
  // never the kept answer: its list of videos still on their way must be fresh, or a paid video would not come back
  // (the auditor, 24 Dec 2026)
  const q = useRpc('createur.atelier', { productId: product.id }, { gcTime: 0, refetchOnMount: 'always' });
  // only the first answer of this opening is waited for: a later refetch (the window focused again) never closes the
  // page, whose pictures live in it
  if (q.isLoading || (q.data && q.data.product.id !== product.id)) return <Loading />;
  // a refetch that failed keeps the answer before it: the page and its paid pictures stay (the auditor, 24 Dec 2026)
  if (!q.data) return <ErrorBox error={q.error} onRetry={() => q.refetch()} />;
  return <Workshop at={q.data} shop={shop} />;
}

function Workshop({ at, shop }: { at: At; shop: AtelierShop }) {
  const { t } = useTranslation();
  const vs: Variant[] = useMemo(
    () => (at.variants.length ? at.variants : [{ id: 0, title: at.product.name, titleAr: '', price: at.product.price, photo: at.product.photo, age: null }]),
    [at],
  );
  const sized = vs.some((v) => v.age);
  // « un enfant par couleur » for colours only: sizes have their own ages (the auditor, 24 Dec 2026)
  const many = vs.length > 1 && !sized;
  const noAge = !at.age && !sized;
  const ageOf = (v: Choice): Age | null => (v === ALL ? at.age : (vs.find((x) => x.id === v)?.age ?? at.age));
  const priceOf = (v: Choice) => (v === ALL ? at.product.price : (vs.find((x) => x.id === v)?.price ?? at.product.price));
  const [pics, setPics] = useState<Record<number, Pic>>(() => Object.fromEntries(vs.map((v) => [v.id, { show: v.photo, mine: null }])));
  const [ver, setVer] = useState<Record<number, number>>({});
  // the pack's pictures: « s:<variant> » (website photos), « i:<idea> » (the ads' pictures)
  const [made, setMade] = useState<Record<string, Made>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [pack, setPack] = useState<{ done: number; total: number } | null>(null);
  const [saving, setSaving] = useState(false);
  const cr = useRpc('createur.state', {});
  const [ideas, setIdeas] = useState<Idea[]>(() => firstIdeas(vs, at.age, many));
  const [sel, setSel] = useState(0);
  const [tab, setTab] = useState<Tab>('ad');
  const [title, setTitle] = useState(at.title);
  const [feats, setFeats] = useState<Feat[]>(() => {
    const list = at.strengths.slice(0, 5).map((text, k) => ({ text, on: k < MAX_FEATS }));
    while (list.length < MAX_FEATS) list.push({ text: '', on: true });
    return list;
  });
  const [cta, setCta] = useState(CTA);
  const [logoOn, setLogoOn] = useState(true);
  const [codOn, setCodOn] = useState(true);
  const [ad, setAd] = useState<string | null>(null);
  const [clean, setClean] = useState<string | null>(null);
  const [packAds, setPackAds] = useState<Record<string, string>>({});
  const [sites, setSites] = useState<Record<number, string>>({});
  const [logo, setLogo] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const upFor = useRef<number | null>(null);
  const cache = useRef(new Map<string, Promise<string>>());
  // the videos (« i:<idea> »), those being made (since when), the words laid over the shown one, its sound
  const [vids, setVids] = useState<Record<string, Vid>>({});
  const [vwork, setVwork] = useState<Record<string, number>>({});
  const [now, setNow] = useState(() => Date.now());
  const [layer, setLayer] = useState<string | null>(null);
  const [burning, setBurning] = useState(false);
  const [sound, setSound] = useState(false);
  const audio = useRef<AudioContext | null>(null);
  const urls = useRef(new Set<string>());
  // false once the page is closed or another product opened: its video checks stop (the videos wait on the server)
  const alive = useRef(true);
  const idea = ideas[sel] ?? ideas[0];
  const ikey = `i:${idea.key}`;

  // the videos' addresses are freed when the page closes
  useEffect(() => {
    const kept = urls.current;
    alive.current = true;
    return () => {
      alive.current = false;
      for (const u of kept) URL.revokeObjectURL(u);
      void audio.current?.close().catch(() => undefined);
    };
  }, []);
  // the time shown while Higgsfield makes a video
  const making = Object.keys(vwork).length;
  useEffect(() => {
    if (!making) return;
    const h = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(h);
  }, [making]);

  // the shop's logo, read once as a picture of this page (a logo kept elsewhere must not stop the drawing)
  useEffect(() => {
    let live = true;
    const src = shop?.logo;
    if (!src) return;
    void (async () => {
      try {
        const url = src.startsWith('data:') ? src : URL.createObjectURL(await (await fetch(src)).blob());
        if (live) setLogo(url);
      } catch {
        if (live) setLogo(null);
      }
    })();
    return () => {
      live = false;
    };
  }, [shop?.logo]);

  const group = vs.slice(0, GROUP_MAX);
  const srcs = (v: Choice) => (v === ALL ? group.map((x) => pics[x.id]?.show) : [pics[v]?.show]).filter((x): x is string => !!x);
  const base = (v: Choice) => {
    const key = v === ALL ? `all:${vs.map((x) => ver[x.id] ?? 0).join('.')}` : `${v}:${ver[v] ?? 0}`;
    let p = cache.current.get(key);
    if (!p) {
      p = exampleBase(srcs(v), t(K + 'example'));
      cache.current.set(key, p);
    }
    return p;
  };
  // a picture of the pack: Higgsfield's when it is made, else the example
  const picOf = (key: string, v: Choice) => (made[key] ? Promise.resolve(made[key].src) : base(v));
  const words = (i: Idea): AdWords => ({
    title: title.trim(),
    price: priceOf(i.variant),
    currency: DA,
    age: ageOf(i.variant)?.ar ?? '',
    strengths: feats.filter((f) => f.on && f.text.trim()).map((f) => f.text.trim()).slice(0, MAX_FEATS),
    cta: cta.trim(),
    cod: codOn ? COD : '',
    logo: logoOn ? logo : null,
    shop: logoOn ? (shop?.name ?? '') : '',
  });

  // the idea shown: its picture and its ad (redrawn a moment after a word changes)
  useEffect(() => {
    let live = true;
    const h = setTimeout(async () => {
      try {
        const b = await picOf(`i:${idea.key}`, idea.variant);
        if (live) setClean(b);
        const a = await drawAtelierAd(b, words(idea));
        if (live) setAd(a);
      } catch {
        if (live) setAd(null);
      }
    }, 120);
    return () => {
      live = false;
      clearTimeout(h);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idea, title, feats, cta, logoOn, codOn, logo, ver, made]);

  // the words over the video (the pub's, without the strengths): redrawn a moment after a word changes
  useEffect(() => {
    if (tab !== 'video') return;
    let live = true;
    const h = setTimeout(async () => {
      try {
        const c = await atelierWordsLayer(words(idea));
        if (live) setLayer(c.toDataURL('image/png'));
      } catch {
        if (live) setLayer(null);
      }
    }, 120);
    return () => {
      live = false;
      clearTimeout(h);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, idea, title, feats, cta, logoOn, codOn, logo]);

  // the whole pack: one website photo per variant and the 5 ads (after the words settle)
  useEffect(() => {
    let live = true;
    const h = setTimeout(async () => {
      try {
        const site: Record<number, string> = {};
        for (const v of vs) site[v.id] = await picOf(`s:${v.id}`, v.id);
        if (live) setSites(site);
        const out: Record<string, string> = {};
        for (const i of ideas) out[i.key] = await drawAtelierAd(await picOf(`i:${i.key}`, i.variant), words(i));
        if (live) setPackAds(out);
      } catch {
        /* the pack waits for the next change */
      }
    }, 450);
    return () => {
      live = false;
      clearTimeout(h);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ideas, title, feats, cta, logoOn, codOn, logo, ver, made]);

  const ageText = (m: number | null) => (m == null ? '—' : m === 0 ? t(K + 'newborn') : m % 12 === 0 ? t(K + 'years', { count: m / 12 }) : t(K + 'months', { count: m }));
  const kidText = (kid: Kid, m: number | null) => (m != null && m < 12 && (kid === 'girl' || kid === 'boy') ? t(K + `kids.${kid === 'girl' ? 'babyGirl' : 'babyBoy'}`) : t(K + `kids.${kid}`));
  const allText = vs.length > GROUP_MAX ? t(K + 'firstColors', { n: GROUP_MAX }) : t(K + 'allColors');
  const variantText = (v: Choice) => (v === ALL ? allText : (vs.find((x) => x.id === v)?.title ?? ''));
  const setIdea = (k: number, f: (i: Idea) => Idea) => setIdeas((old) => old.map((x, n) => (n === k ? f(x) : x)));
  const onFile = async (files: FileList | null) => {
    const f = files?.[0];
    const id = upFor.current;
    if (!f || id == null) return;
    try {
      // shrunk for Higgsfield (1024 px), and shown as it is sent
      const { photo } = await aiPhoto(f);
      setPics((p) => ({ ...p, [id]: { show: `data:${photo.mime};base64,${photo.data}`, mine: photo } }));
      setVer((v) => ({ ...v, [id]: (v[id] ?? 0) + 1 }));
    } catch {
      toast(t('studio.notImage'), 'bad');
    }
  };

  // ---------------------------------------------------------------- Higgsfield
  const real = (id: number) => id !== 0;
  /** What one picture asks: its colours (one, or all for « un enfant par couleur »), the place, the child, the age. */
  const ask = (variant: Choice, kind: 'site' | 'ad', place: Place, kid: Kid, age: number | null) => {
    const ids = (variant === ALL ? group.map((x) => x.id) : [variant]).filter(real);
    const photos = (variant === ALL ? group.map((x) => x.id) : [variant]).flatMap((id) => {
      const mine = pics[id]?.mine;
      return mine ? [{ variantId: real(id) ? id : null, ...mine }] : [];
    });
    return { productId: at.product.id, variantIds: ids, kind, place, kid, age: age ?? -1, photos };
  };
  const makeOne = async (key: string, variant: Choice, q: ReturnType<typeof ask>): Promise<boolean> => {
    if (q.age < 0) {
      toast(t(K + 'noAge'), 'bad');
      return false;
    }
    try {
      // a picture Higgsfield made already: made again (free once when it was made with credits)
      const prev = made[key];
      const r = await rpc('createur.atelierMake', prev?.ai && prev.shot ? { ...q, remakeOf: prev.shot } : q);
      const next: Made = r.demo
        ? { src: await base(variant), ai: false, shot: null, freeUntil: 0 }
        : { src: `data:image/jpeg;base64,${r.image}`, ai: true, shot: r.shot, freeUntil: r.freeRemake ? Date.now() + FREE_SHOWN_MS : 0 };
      setMade((m) => ({ ...m, [key]: next }));
      if (!r.demo && r.free) toast(t(K + 'freeDone'), 'ok');
      return true;
    } catch (e) {
      toast(errText(e), 'bad');
      return false;
    } finally {
      void cr.refetch();
    }
  };
  /** the website photo of a variant: the same place for every colour, a girl and a boy in turn, the middle age */
  const siteAsk = (v: Variant, n: number) => ask(v.id, 'site', firstIdeas(vs, at.age, many)[0].place, n % 2 ? 'boy' : 'girl', (v.age ?? at.age)?.picks[0] ?? null);
  const makeIdea = async () => {
    setBusy(`i:${idea.key}`);
    await makeOne(`i:${idea.key}`, idea.variant, ask(idea.variant, 'ad', idea.place, idea.kid, idea.age));
    setBusy(null);
  };
  const makeAll = async () => {
    const jobs = [...vs.map((v, n) => ({ key: `s:${v.id}`, variant: v.id as Choice, q: siteAsk(v, n) })), ...ideas.map((i) => ({ key: `i:${i.key}`, variant: i.variant, q: ask(i.variant, 'ad', i.place, i.kid, i.age) }))];
    setPack({ done: 0, total: jobs.length });
    for (const [n, j] of jobs.entries()) {
      // the page left (another product, another kind): the rest is not made, no credits spent for nothing
      if (!alive.current) break;
      setBusy(j.key);
      // one that fails stops the rest (its reason is shown): no credits spent for nothing
      if (!(await makeOne(j.key, j.variant, j.q))) break;
      setPack({ done: n + 1, total: jobs.length });
    }
    setBusy(null);
    setPack(null);
  };
  /** the website photos made by Higgsfield go to their variant (first photo, and its small picture) */
  const saveSites = async () => {
    setSaving(true);
    let n = 0;
    try {
      for (const v of vs) {
        const m = made[`s:${v.id}`];
        if (!m?.ai) continue;
        await rpc('createur.studioSave', { productId: at.product.id, variantId: real(v.id) ? v.id : null, ...(await savable(m.src)) });
        n++;
      }
      toast(t(K + 'saved', { count: n }), 'ok');
    } catch (e) {
      toast(errText(e), 'bad');
    } finally {
      setSaving(false);
    }
  };
  // ---------------------------------------------------------------- the 4-second videos
  /** a video starts from the ad's picture made by Higgsfield (the preview: from its example) */
  const canVideo = (key: string) => !at.server || !!(made[key]?.ai && made[key].shot);
  const keepVideo = (key: string, v: Vid) =>
    setVids((all) => {
      const old = all[key];
      if (old && !old.still) {
        URL.revokeObjectURL(old.src);
        urls.current.delete(old.src);
      }
      if (!v.still) urls.current.add(v.src);
      return { ...all, [key]: v };
    });
  const working0 = (key: string) =>
    setVwork((w) => {
      const n = { ...w };
      delete n[key];
      return n;
    });
  /** Higgsfield is asked for one idea's video (the shop's credits): its id, or null (the reason is shown) */
  const startVideo = async (key: string): Promise<number | null> => {
    const m = made[key];
    if (!m?.ai || !m.shot) {
      toast(t(K + 'videoFirst'), 'bad');
      return null;
    }
    try {
      const i = ideas.find((x) => `i:${x.key}` === key);
      // its idea and its colour, so a page opened again shows it with the same words
      const idea = `${key.slice(2)}:${i && i.variant !== ALL ? i.variant : 0}`;
      const r = await rpc('createur.atelierVideo', { productId: at.product.id, shot: m.shot, image: m.src.slice(m.src.indexOf(',') + 1), idea });
      return r.demo ? null : r.video;
    } catch (e) {
      toast(errText(e), 'bad');
      return null;
    } finally {
      void cr.refetch();
    }
  };
  /**
   * its video, checked every 5 s until it is here (a cut connection is asked again). Once it is in the page, the server is
   * told (it deletes Higgsfield's copy); a page closed before stops asking, and the video waits for its next opening.
   */
  const waitVideo = async (key: string, id: number): Promise<boolean> => {
    const until = Date.now() + VIDEO_MAX_MS;
    while (alive.current && Date.now() < until) {
      await sleep(VIDEO_POLL_MS);
      if (!alive.current) return false;
      try {
        const r = await rpc('createur.atelierVideoCheck', { video: id });
        if (!alive.current) return false;
        if (r.status === 'making') continue;
        if (r.status === 'failed') {
          toast(r.error, 'bad');
          void cr.refetch();
          return false;
        }
        keepVideo(key, { src: videoUrl(r.video, r.mime), still: false });
        void rpc('createur.atelierVideoGot', { video: id }).catch(() => undefined);
        return true;
      } catch {
        /* asked again */
      }
    }
    if (alive.current) toast(t(K + 'videoLong'), 'bad');
    return false;
  };
  // the videos asked before (the page closed, another product opened): asked for again, each on its idea and its
  // colour (« i1:<variant> »; 0: all of them)
  useEffect(() => {
    if (!at.server) return;
    const todo = at.videos
      .map((v) => {
        const [idea, vid] = String(v.idea ?? '').split(':');
        return { id: v.id, idea, variant: Number(vid) || 0, since: new Date(v.madeAt).getTime() || Date.now() };
      })
      .filter((v) => ideas.some((i) => i.key === v.idea));
    if (!todo.length) return;
    setIdeas((old) =>
      old.map((i) => {
        const v = todo.find((x) => x.idea === i.key);
        const back: Choice | null = !v ? null : v.variant === 0 ? (many ? ALL : null) : vs.some((x) => x.id === v.variant) ? v.variant : null;
        return back == null || back === i.variant ? i : { ...i, variant: back, kid: back === ALL ? 'group' : i.kid === 'group' ? 'girl' : i.kid, age: nearest(ageOf(back), i.age) };
      }),
    );
    setVwork((w) => ({ ...w, ...Object.fromEntries(todo.map((v) => [`i:${v.idea}`, v.since])) }));
    for (const v of todo) void waitVideo(`i:${v.idea}`, v.id).finally(() => working0(`i:${v.idea}`));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const makeVideo = async (i: Idea) => {
    const key = `i:${i.key}`;
    if (!at.server) {
      keepVideo(key, { src: await picOf(key, i.variant), still: true });
      return;
    }
    setVwork((w) => ({ ...w, [key]: Date.now() }));
    try {
      const id = await startVideo(key);
      if (id) await waitVideo(key, id);
    } finally {
      working0(key);
    }
  };
  /** all the ads' videos: asked one after the other (the first refusal stops the rest), then waited for together */
  const makeVideos = async () => {
    const todo = ideas.filter((i) => canVideo(`i:${i.key}`));
    if (!at.server) {
      for (const i of todo) await makeVideo(i);
      return;
    }
    const since = Date.now();
    setVwork((w) => ({ ...w, ...Object.fromEntries(todo.map((i) => [`i:${i.key}`, since])) }));
    const started: [string, number][] = [];
    for (const i of todo) {
      // the page left: no more videos asked (those asked wait on the server, found again on the next opening)
      if (!alive.current) break;
      const id = await startVideo(`i:${i.key}`);
      if (!id) break;
      started.push([`i:${i.key}`, id]);
    }
    for (const i of todo) if (!started.some(([k]) => k === `i:${i.key}`)) working0(`i:${i.key}`);
    await Promise.all(
      started.map(async ([key, id]) => {
        try {
          await waitVideo(key, id);
        } finally {
          working0(key);
        }
      }),
    );
  };
  /** the video with Pilotix's words written in, as a file (it plays once, 4 s, to be recorded with its sound) */
  const downloadVideo = async (i: Idea, n: number) => {
    const v = vids[`i:${i.key}`];
    if (!v) return;
    if (!recordType()) {
      toast(t(K + 'noRecorder'), 'bad');
      return;
    }
    // the sound needs this click: the page's AudioContext is made (or woken) now, before anything waits
    if (!v.still) {
      try {
        audio.current ??= new AudioContext();
        void audio.current.resume().catch(() => undefined);
      } catch {
        audio.current = null;
      }
    }
    setBurning(true);
    try {
      const out = await burnWords(v.still ? { still: v.src } : { video: v.src }, await atelierWordsLayer(words(i)), at.videoTool.seconds, v.still ? null : audio.current);
      const url = URL.createObjectURL(out.blob);
      download(url, `${name(`video-${n + 1}`)}.${out.ext}`);
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      if (!v.still && !out.sound) toast(t(K + 'noSound'), 'bad');
    } catch {
      toast(t(K + 'noRecorder'), 'bad');
    } finally {
      setBurning(false);
    }
  };
  const videoPrice = at.videoTool.credits;
  const videoReady = ideas.filter((i) => canVideo(`i:${i.key}`)).length;
  const vid = vids[ikey];
  const vNote = !at.server ? 'videoPreview' : vid ? 'videoMade' : canVideo(ikey) ? 'videoReady' : 'videoFirst';

  const price = at.tool.credits;
  /** what a picture costs now: nothing when it is the free remake of a picture made with credits */
  const costOf = (key: string) => (made[key]?.ai && made[key].freeUntil > Date.now() ? 0 : price);
  const packCost = [...vs.map((v) => costOf(`s:${v.id}`)), ...ideas.map((i) => costOf(`i:${i.key}`))].reduce((a, n) => a + n, 0);
  const sitesMade = vs.filter((v) => made[`s:${v.id}`]?.ai).length;
  const ideaMade = !!made[`i:${idea.key}`];
  const working = busy !== null || saving;
  const shown = tab === 'ad' ? ad : tab === 'clean' ? clean : null;
  const on = feats.filter((f) => f.on && f.text.trim()).length;
  const name = (x: string) => `${at.product.name}-${x}`.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');

  return (
    <div className="at">
      <div className="at-grid">
        {/* the 5 ideas, the three rules and the product's photos (one per variant) */}
        <section className="st-step at-ideas">
          <h2>{t(K + 'ideas')}</h2>
          <span className="muted small">{t(K + 'ideasHelp')}</span>
          <div className={`at-rules${noAge ? ' bad' : ''}`}>
            <b>{t(K + 'rules')}</b>
            <span>• {noAge ? t(K + 'noAge') : sized ? t(K + 'ruleAgeSize') : t(K + 'ruleAge', { age: at.age?.text ?? '' })}</span>
            <span>• {t(K + 'ruleKids')}</span>
            <span>• {t(K + 'rulePic')}</span>
          </div>
          <div className="at-pics-head">
            <b>{t(K + 'pics')}</b>
            <Help text={t(K + 'picsHelp')} label={t(K + 'pics')} />
          </div>
          <div className="at-pics">
            {vs.map((v) => (
              <button
                key={v.id}
                type="button"
                className="at-pic"
                aria-label={t(K + 'picChange', { name: v.title })}
                onClick={() => {
                  upFor.current = v.id;
                  fileRef.current?.click();
                }}
              >
                {pics[v.id]?.show ? <img src={pics[v.id]!.show!} alt="" /> : <span className="at-pic-empty"><Icon name="camera" /></span>}
                <span className="at-pic-name">{v.title}</span>
              </button>
            ))}
          </div>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            hidden
            onChange={(e) => {
              void onFile(e.target.files);
              e.target.value = '';
            }}
          />
          <div className="at-list">
            {ideas.map((i, k) => (
              <div key={i.key} className="at-idea-box">
                <button type="button" className={`at-idea${k === sel ? ' on' : ''}`} aria-pressed={k === sel} onClick={() => setSel(k)}>
                  {packAds[i.key] ? <img src={packAds[i.key]} alt="" /> : <span className="at-idea-ph" />}
                  <span className="at-idea-text">
                    <b>{t(K + `places.${i.place}`)}</b>
                    <span className="muted small">
                      {kidText(i.kid, i.age)} · {ageText(i.age)} · {variantText(i.variant)}
                    </span>
                  </span>
                </button>
                {k === sel && (
                  <div className="at-idea-edit">
                    <Field label={t(K + 'place')}>
                      <select value={i.place} onChange={(e) => setIdea(k, (x) => ({ ...x, place: e.target.value as Place }))}>
                        {PLACES.map((p) => (
                          <option key={p} value={p}>
                            {t(K + `places.${p}`)}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field label={t(K + 'kid')}>
                      <select value={i.kid} onChange={(e) => setIdea(k, (x) => ({ ...x, kid: e.target.value as Kid }))}>
                        {KIDS.filter((x) => x !== 'group' || many).map((x) => (
                          <option key={x} value={x}>
                            {t(K + `kids.${x}`)}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field label={t(K + 'age')}>
                      <select
                        value={i.age ?? ''}
                        disabled={!ageOf(i.variant)}
                        onChange={(e) => setIdea(k, (x) => ({ ...x, age: Number(e.target.value) }))}
                      >
                        {!ageOf(i.variant) && <option value="">—</option>}
                        {(ageOf(i.variant)?.choices ?? []).map((m) => (
                          <option key={m} value={m}>
                            {ageText(m)}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field label={t(K + 'variant')}>
                      <select
                        value={String(i.variant)}
                        onChange={(e) => {
                          const v: Choice = e.target.value === ALL ? ALL : Number(e.target.value);
                          setIdea(k, (x) => ({ ...x, variant: v, kid: v === ALL ? 'group' : x.kid === 'group' ? 'girl' : x.kid, age: nearest(ageOf(v), x.age) }));
                        }}
                      >
                        {vs.map((v) => (
                          <option key={v.id} value={v.id}>
                            {v.title}
                          </option>
                        ))}
                        {many && <option value={ALL}>{allText}</option>}
                      </select>
                    </Field>
                  </div>
                )}
              </div>
            ))}
          </div>
        </section>

        {/* the big preview */}
        <section className="st-step at-view">
          <div className="at-switch" role="group" aria-label={t(K + 'view')}>
            {TABS.map((x) => (
              <button key={x} type="button" aria-pressed={tab === x} onClick={() => setTab(x)}>
                {t(K + `tab.${x}`)}
              </button>
            ))}
          </div>
          {tab === 'video' ? (
            <div className={`at-big-box at-vid${vwork[ikey] ? ' busy' : ''}`}>
              {vid ? (
                vid.still ? (
                  <img className="at-big at-zoom" src={vid.src} alt={t(K + 'videoAlt', { n: sel + 1 })} />
                ) : (
                  <video className="at-big" src={vid.src} autoPlay loop muted={!sound} playsInline aria-label={t(K + 'videoAlt', { n: sel + 1 })} />
                )
              ) : clean ? (
                <img className="at-big" src={clean} alt={t(K + 'videoAlt', { n: sel + 1 })} />
              ) : (
                <div className="at-big at-wait">
                  <Loading />
                </div>
              )}
              {layer && <img className="at-overlay" src={layer} alt="" aria-hidden="true" />}
              {!vid && !vwork[ikey] && (
                <span className="at-vid-todo">
                  <Icon name="film" /> {t(K + 'videoTodo')}
                </span>
              )}
              {(vwork[ikey] || burning) && (
                <span className="at-making">
                  <Loading />
                  {burning ? t(K + 'burning') : t(K + 'videoMaking', { time: clock(now - vwork[ikey]) })}
                </span>
              )}
            </div>
          ) : shown ? (
            <div className={`at-big-box${busy === `i:${idea.key}` ? ' busy' : ''}`}>
              <img className="at-big" src={shown} alt={t(K + 'bigAlt', { place: t(K + `places.${idea.place}`), variant: variantText(idea.variant) })} />
              {busy === `i:${idea.key}` && (
                <span className="at-making">
                  <Loading />
                  {t(K + 'making')}
                </span>
              )}
            </div>
          ) : (
            <div className="at-big at-wait">
              <Loading />
            </div>
          )}
          {tab === 'video' ? (
            <div className="at-go">
              <button
                type="button"
                className="btn"
                disabled={!!vwork[ikey] || burning || !at.videoTool.on || !canVideo(ikey)}
                title={canVideo(ikey) ? undefined : t(K + 'videoFirst')}
                onClick={() => void makeVideo(idea)}
              >
                <Icon name={vid ? 'refresh' : 'film'} /> {vid ? t(K + 'redoVideo') : t(K + 'makeVideo')}
                {at.server && videoPrice > 0 && <span className="muted"> · {t(K + 'cr', { n: videoPrice })}</span>}
              </button>
              {vid && !vid.still && (
                <button type="button" className="btn" aria-pressed={sound} onClick={() => setSound((x) => !x)}>
                  <Icon name={sound ? 'volume' : 'volumeoff'} /> {t(K + 'sound')}
                </button>
              )}
              <button type="button" className="btn" disabled={!vid || burning || !!vwork[ikey]} onClick={() => void downloadVideo(idea, sel)}>
                <Icon name="download" /> {t(K + 'downloadVideo')}
              </button>
            </div>
          ) : (
            <div className="at-go">
              <button type="button" className="btn" disabled={working || noAge || !at.tool.on} onClick={() => void makeIdea()}>
                <Icon name={ideaMade ? 'refresh' : 'sparkles'} /> {ideaMade ? t(K + 'redo') : t(K + 'make')}
                {price > 0 && <span className="muted"> · {costOf(`i:${idea.key}`) ? t(K + 'cr', { n: price }) : t(K + 'free')}</span>}
              </button>
              <button
                type="button"
                className="btn"
                disabled={!!vwork[ikey] || burning || !at.videoTool.on || !canVideo(ikey)}
                title={canVideo(ikey) ? undefined : t(K + 'videoFirst')}
                onClick={() => (setTab('video'), void makeVideo(idea))}
              >
                <Icon name="play" /> {t(K + 'makeVideo')}
                {at.server && videoPrice > 0 && <span className="muted"> · {t(K + 'cr', { n: videoPrice })}</span>}
              </button>
              <button type="button" className="btn" disabled={!shown} onClick={() => shown && download(shown, `${name(tab === 'ad' ? `pub-${sel + 1}` : `photo-${sel + 1}`)}.jpg`)}>
                <Icon name="download" /> {t(K + 'download')}
              </button>
            </div>
          )}
          <p className="muted small at-note">
            {tab === 'video'
              ? t(K + vNote)
              : !at.server
                ? t(K + 'preview')
                : made[`i:${idea.key}`]?.ai
                  ? t(K + (price > 0 && !costOf(`i:${idea.key}`) ? 'madeFreeNote' : 'madeNote'))
                  : t(K + 'exampleNote')}
          </p>
        </section>

        {/* the ad's words: Pilotix's */}
        <section className="st-step at-words">
          <h2>{t(K + 'words')}</h2>
          <span className="muted small">{t(K + 'wordsHelp')}</span>
          <Field label={t(K + 'title')}>
            <input value={title} maxLength={60} dir="rtl" lang="ar" placeholder={t(K + 'titlePh')} onChange={(e) => setTitle(e.target.value)} />
          </Field>
          <Field label={t(K + 'price')}>
            <input value={priceOf(idea.variant) != null ? `${priceOf(idea.variant)} ${DA}` : '—'} readOnly dir="rtl" lang="ar" className="at-ro" />
          </Field>
          <Field label={t(K + 'ageField')}>
            <input value={ageOf(idea.variant)?.ar ?? '—'} readOnly dir="rtl" lang="ar" className="at-ro" />
          </Field>
          <fieldset className="at-feats">
            <legend>{t(K + 'strengths')}</legend>
            {feats.map((f, k) => (
              <label key={k} className={`at-feat${f.on ? ' on' : ''}`}>
                <input
                  type="checkbox"
                  checked={f.on}
                  disabled={!f.on && on >= MAX_FEATS}
                  onChange={(e) => setFeats((old) => old.map((x, n) => (n === k ? { ...x, on: e.target.checked } : x)))}
                  aria-label={t(K + 'strengthOn', { n: k + 1 })}
                />
                <input
                  type="text"
                  value={f.text}
                  maxLength={40}
                  dir="rtl"
                  lang="ar"
                  placeholder={t(K + 'strengthPh')}
                  onChange={(e) => setFeats((old) => old.map((x, n) => (n === k ? { ...x, text: e.target.value } : x)))}
                />
              </label>
            ))}
            {at.strengthsMissing > 0 && <span className="muted small">{t(K + 'strengthsMissing', { count: at.strengthsMissing })}</span>}
          </fieldset>
          <Field label={t(K + 'cta')}>
            <input value={cta} maxLength={24} dir="rtl" lang="ar" onChange={(e) => setCta(e.target.value)} />
          </Field>
          <div className="at-toggles">
            <label className="st-check-line">
              <input type="checkbox" checked={logoOn} onChange={(e) => setLogoOn(e.target.checked)} /> {shop?.logo ? t(K + 'logo') : t(K + 'shopName', { name: shop?.name ?? '' })}
            </label>
            <label className="st-check-line">
              <input type="checkbox" checked={codOn} onChange={(e) => setCodOn(e.target.checked)} /> <span lang="ar">{COD}</span>
            </label>
          </div>
          <button type="button" className="btn primary" disabled={!ad} onClick={() => ad && download(ad, `${name(`pub-${sel + 1}`)}.jpg`)}>
            <Icon name="download" /> {t(K + 'downloadAd')}
          </button>
        </section>
      </div>

      {/* the whole pack */}
      <section className="st-step at-pack">
        <div className="at-pack-head">
          <h2>{t(K + 'pack', { n: vs.length })}</h2>
          <div className="at-go">
            <button type="button" className="btn primary" disabled={working || noAge || !at.tool.on} onClick={() => void makeAll()}>
              <Icon name="sparkles" /> {pack ? t(K + 'packMaking', { done: pack.done, total: pack.total }) : t(K + 'packMake')}
              {!pack && price > 0 && <span> · {t(K + 'cr', { n: packCost })}</span>}
            </button>
            <button
              type="button"
              className="btn"
              disabled={making > 0 || burning || !at.videoTool.on || !videoReady}
              title={videoReady ? undefined : t(K + 'packVideosWait')}
              onClick={() => void makeVideos()}
            >
              <Icon name="film" /> {making ? t(K + 'packVideosMaking', { count: making }) : t(K + 'packVideos', { count: videoReady || ideas.length })}
              {!making && at.server && videoPrice > 0 && videoReady > 0 && <span> · {t(K + 'cr', { n: videoPrice * videoReady })}</span>}
            </button>
            <button type="button" className="btn" disabled={working || !sitesMade} onClick={() => void saveSites()} title={sitesMade ? undefined : t(K + 'packSaveWait')}>
              <Icon name="check" /> {t(K + 'packSave')}
            </button>
          </div>
        </div>
        <span className="muted small">{t(K + 'packHelp')}</span>
        <div className="at-pack-grid">
          {vs.map((v) => (
            <figure key={`s${v.id}`} className={busy === `s:${v.id}` ? 'busy' : undefined}>
              {sites[v.id] ? <img src={sites[v.id]} alt={t(K + 'siteAlt', { name: v.title })} /> : <span className="at-idea-ph at-tile" />}
              <figcaption>
                {made[`s:${v.id}`]?.ai && <Icon name="check" />} {v.title}
              </figcaption>
            </figure>
          ))}
          {ideas.map((i, k) => (
            <figure key={i.key} className={busy === `i:${i.key}` ? 'busy' : undefined}>
              <button type="button" className={`at-tile-btn${k === sel && tab !== 'video' ? ' on' : ''}`} onClick={() => (setSel(k), setTab('ad'))} aria-label={t(K + 'showAd', { n: k + 1 })}>
                {packAds[i.key] ? <img src={packAds[i.key]} alt="" /> : <span className="at-idea-ph at-tile" />}
              </button>
              <figcaption>
                {made[`i:${i.key}`]?.ai && <Icon name="check" />} {t(K + 'adN', { n: k + 1 })}
              </figcaption>
            </figure>
          ))}
          {ideas.some((i) => vids[`i:${i.key}`] || vwork[`i:${i.key}`]) ? (
            ideas.map((i, k) => {
              const v = vids[`i:${i.key}`];
              return (
                <figure key={`v${i.key}`} className={vwork[`i:${i.key}`] ? 'busy' : undefined}>
                  <button type="button" className={`at-tile-btn${k === sel && tab === 'video' ? ' on' : ''}`} onClick={() => (setSel(k), setTab('video'))} aria-label={t(K + 'showVideo', { n: k + 1 })}>
                    {v ? v.still ? <img src={v.src} alt="" /> : <video className="at-tile" src={v.src} muted autoPlay loop playsInline /> : <span className="at-idea-ph at-tile" />}
                  </button>
                  <figcaption>
                    {v && <Icon name="check" />} {t(K + 'videoN', { n: k + 1 })}
                  </figcaption>
                </figure>
              );
            })
          ) : (
            <figure>
              <span className="at-videos">{t(K + 'videos')}</span>
              <figcaption>{t(K + 'tab.video')}</figcaption>
            </figure>
          )}
        </div>
      </section>
    </div>
  );
}
