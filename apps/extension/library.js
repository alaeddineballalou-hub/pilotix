// Pilotix extension — buttons on Facebook's ad library (facebook.com/ads/library), for the person browsing it: on each
// ad, the product it competes with, its tag (Identique, Ressemble, Pas le même, or one of the shop's own tags) and
// « Suivre la boutique ». A tag or a follow keeps the ad in AI Spy (the worker reads the ad from the page's own data,
// then the open Pilotix tab saves it with the person's rights). Nothing is clicked, liked or sent on Facebook.
// The bar is drawn in a closed shadow root: Facebook's page sees an empty element.
// 1 Dec 2026 (owner): the bar sits on each ad's own card, also when the page shows one ad only; it asks Pilotix again by
// itself when Pilotix was not open yet (and « Réessayer »); an ad already kept can change product from its menu (then a
// tag: the ad leaves the old product, as « Autre produit » in AI Spy).
(() => {
  const alive = () => {
    try {
      return !!chrome.runtime?.id;
    } catch {
      return false;
    }
  };
  if (globalThis.__pilotixLibrary?.alive?.()) return;
  globalThis.__pilotixLibrary?.remove?.();

  const ID_RE = /(?:Library ID|ID dans la biblioth[eè]que|ID de la biblioth[eè]que|ID de la biblioteca|معرف المكتبة|معرّف المكتبة|المعرّف في المكتبة)\s*[:：]?\s*(\d{8,20})/i;
  const TAGS = [
    ['same', 'Identique'],
    ['like', 'Ressemble'],
    ['other', 'Pas le même'],
  ];
  /** card element → { id, host, ui } */
  const cards = new Map();
  /** what Pilotix said: products, own tags, the ads kept in AI Spy (by id), the pages followed ({ key, name }) */
  let info = { products: [], tags: [], ads: new Map(), followed: [], error: '' };
  let productId = null;
  let asked = new Set();

  const send = (msg) =>
    new Promise((ok) => {
      try {
        chrome.runtime.sendMessage(msg, (r) => ok(chrome.runtime.lastError ? { ok: false, message: 'L’extension a été mise à jour : rechargez cette page.' } : r));
      } catch {
        ok({ ok: false, message: 'L’extension a été mise à jour : rechargez cette page.' });
      }
    });

  // ---------------------------------------------------------------- the ads on the page
  /** the elements that say « Library ID: 123… » */
  function idNodes() {
    const out = [];
    const skip = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'TEXTAREA', 'INPUT']);
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (/\d{8,20}/.test(n.data) && !skip.has(n.parentElement?.tagName ?? '') ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT),
    });
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const el = n.parentElement;
      const m = el && ID_RE.exec(el.textContent || '');
      if (m) out.push([el, m[1]]);
    }
    return out;
  }
  const idsIn = (el) => {
    const t = el.textContent || '';
    const re = new RegExp(ID_RE.source, 'gi');
    const s = new Set();
    for (const m of t.matchAll(re)) s.add(m[1]);
    return s.size;
  };
  /** the link to the ad's Facebook page (its name is the link's text) */
  const pageLink = (card) => [...card.querySelectorAll('a[href]')].find((a) => /^https:\/\/(www\.|web\.)?facebook\.com\/(?!ads\/|l\.php)[^?#]+/.test(a.href) && (a.textContent || '').trim());
  /** the parts of the page around the ads (its search boxes, its menus): never inside an ad's card */
  const AROUND = 'input:not([type]), input[type="text"], input[type="search"], textarea, [role="search"], [role="combobox"], [role="banner"], [role="navigation"], header, nav';
  /** a box that may still be the ad's: not the page itself, no other ad, none of the page's own parts */
  const roomy = (p) => !!p && p !== document.body && p !== document.documentElement && idsIn(p) <= 1 && !p.querySelector(AROUND);
  /**
   * the ad's card: the smallest box around its id that also holds the link to its page (the card itself: its id is at
   * the top, its page and creative under it). Never a box with another ad or the page's search box and menus: with one ad
   * on the page (a page's own ads), its card, not the whole page (until 2.1.0 the bar went to the top of the page). No
   * page link (another kind of page): the biggest box that may still be the ad's.
   */
  function cardOf(el) {
    let card = el;
    while (!pageLink(card) && roomy(card.parentElement)) card = card.parentElement;
    return card;
  }
  /** what the card shows (used when the page's data no longer has the ad: it came later, as the person scrolled) */
  function domData(card) {
    const links = [...card.querySelectorAll('a[href]')];
    const page = pageLink(card);
    const out = links.map((a) => a.href).find((h) => /l\.facebook\.com\/l\.php\?u=/.test(h));
    let link = null;
    try {
      link = out ? new URL(out).searchParams.get('u') : null;
    } catch {
      link = null;
    }
    let body = '';
    for (const d of card.querySelectorAll('div, span')) {
      const t = (d.innerText || '').trim();
      if (t.length > body.length && getComputedStyle(d).whiteSpace.startsWith('pre') && !ID_RE.test(t)) body = t;
    }
    const img = [...card.querySelectorAll('img')].filter((i) => i.naturalWidth >= 120).sort((a, b) => b.naturalWidth * b.naturalHeight - a.naturalWidth * a.naturalHeight)[0];
    const video = card.querySelector('video');
    return {
      pageName: (page?.textContent || '').trim().slice(0, 200),
      pageUrl: page?.href ?? null,
      body: body.slice(0, 6000),
      linkUrl: link,
      mediaUrl: video?.poster || img?.src || null,
      isVideo: !!video,
      // the video's own file on Facebook's servers (a blob: player stream is no file: left out)
      videoUrl: /^https:\/\//.test(video?.currentSrc || video?.src || '') ? video.currentSrc || video.src : null,
    };
  }

  // ---------------------------------------------------------------- the bar on each ad
  const CSS = `
:host { all: initial; display: block; margin: 0 0 8px; }
.bar { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 7px 8px; border: 1px solid #dde2ec; border-radius: 10px; background: #f7f9fc;
  font: 600 12.5px/1.3 system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif; color: #1b2a47; }
img { width: 18px; height: 18px; border-radius: 4px; }
select { height: 28px; max-width: 170px; border: 1px solid #dde2ec; border-radius: 7px; background: #fff; color: #1b2a47; font: inherit; font-weight: 600; }
button { height: 28px; padding: 0 9px; border: 1px solid #dde2ec; border-radius: 999px; background: #fff; color: #1b2a47; font: inherit; cursor: pointer; }
button:hover:not(:disabled) { border-color: #f28b1e; }
button:disabled { opacity: .6; cursor: default; }
button.on.same { background: #e3f5ea; border-color: #1f9d57; color: #137a3b; }
button.on.like { background: #fff2da; border-color: #f2b544; color: #8a5a00; }
button.on.other { background: #fce7e5; border-color: #d6453d; color: #b42318; }
button.on.own { background: #e8eef8; border-color: #2459d6; color: #2459d6; }
button.follow.on { background: #1b2a47; border-color: #1b2a47; color: #fff; }
button.retry { border-color: #f28b1e; color: #b25a00; }
button[hidden] { display: none; }
.tags { display: inline-flex; flex-wrap: wrap; gap: 4px; }
.msg { flex-basis: 100%; font-weight: 500; color: #5d6b85; }
.msg.ok { color: #137a3b; font-weight: 700; }
.msg.bad { color: #b42318; }
.msg:empty { display: none; }
@media (prefers-color-scheme: dark) {
  .bar { background: #1b2538; border-color: #34415c; color: #e8ecf4; }
  select, button { background: #232f46; border-color: #34415c; color: #e8ecf4; }
  button.retry { border-color: #f28b1e; color: #ffb35c; }
  .msg { color: #9aa6bd; }
}`;

  function bar(card, id) {
    const host = document.createElement('div');
    host.className = 'pilotix-library-bar';
    const root = host.attachShadow({ mode: 'closed' });
    root.innerHTML = `<style>${CSS}</style><div class="bar" role="group" aria-label="Pilotix"><img alt="Pilotix" src="${chrome.runtime.getURL('icons/icon32.png')}"><select aria-label="Produit"></select><span class="tags"></span><button class="follow" type="button">☆ Suivre la boutique</button><button class="retry" type="button" hidden>⟳ Réessayer</button><span class="msg" role="status"></span></div>`;
    const ui = { root, select: root.querySelector('select'), tags: root.querySelector('.tags'), follow: root.querySelector('.follow'), retry: root.querySelector('.retry'), msg: root.querySelector('.msg') };
    ui.select.addEventListener('change', () => {
      const pid = Number(ui.select.value) || null;
      const c = cards.get(card);
      const saved = c && info.ads.get(c.id);
      if (c && saved) {
        // an ad already in AI Spy: only this one, and it moves once a tag is chosen for the new product
        c.pick = pid && pid !== saved.productId ? pid : null;
        c.ui.msg.className = 'msg';
        paint(c);
        return;
      }
      productId = pid;
      chrome.storage.local.set({ libraryProduct: productId }).catch(() => {});
      for (const x of cards.values()) paint(x);
    });
    ui.retry.addEventListener('click', () => retryLater(true));
    ui.follow.addEventListener('click', () => {
      const c = cards.get(card);
      if (c) save(card, id, { follow: !followedOf(c) });
    });
    card.prepend(host);
    // pick: another product chosen in the menu of an ad already kept (null: none)
    return { id, host, ui, card, busy: false, pick: null, pageKey: null, pageName: (pageLink(card)?.textContent || '').trim() };
  }

  /** its page is followed in AI Spy: by its key once the ad is kept, else by the page's name */
  function followedOf(c) {
    const key = c.pageKey ?? info.ads.get(c.id)?.pageKey ?? null;
    if (key) return info.followed.some((f) => f.key === key);
    const name = (c.pageName || '').toLowerCase();
    return !!name && info.followed.some((f) => f.name.toLowerCase() === name);
  }

  const productName = (pid) => info.products.find((p) => p.id === pid)?.name ?? '';

  function paint(c) {
    const { ui } = c;
    const saved = info.ads.get(c.id);
    // the products to choose from (the ad's own when it is in AI Spy already, or the one chosen to move it to)
    if (ui.select.options.length !== info.products.length) {
      ui.select.replaceChildren(...info.products.map((p) => new Option(p.name, String(p.id))));
    }
    const moving = !!saved && !!c.pick && c.pick !== saved.productId;
    const pid = (moving ? c.pick : null) ?? saved?.productId ?? productId;
    if (pid) ui.select.value = String(pid);
    ui.select.disabled = c.busy || !info.products.length;
    const tags = [...TAGS, ...info.tags.map((t) => [t.id, t.label])];
    ui.tags.replaceChildren(
      ...tags.map(([k, label]) => {
        const b = document.createElement('button');
        b.type = 'button';
        const on = !moving && saved?.tag === k;
        b.className = `${['same', 'like', 'other'].includes(k) ? k : 'own'}${on ? ' on' : ''}`;
        b.textContent = `${on && saved.tagBy === 'ai' ? '✦ ' : ''}${label}`;
        b.title = on ? (saved.tagBy === 'ai' ? 'Mis par l’IA' : 'Mis par vous') : moving ? `Mettre ce tag : la pub passe sur « ${productName(pid)} »` : 'Mettre ce tag (la pub va dans AI Spy)';
        b.setAttribute('aria-pressed', String(on));
        b.disabled = c.busy || !pid;
        b.addEventListener('click', () => !on && save(c.card, c.id, { tag: k }));
        return b;
      }),
    );
    const f = followedOf(c);
    ui.follow.className = `follow${f ? ' on' : ''}`;
    ui.follow.textContent = f ? '★ Suivie' : '☆ Suivre la boutique';
    // changing product: a tag first (the follow goes with the ad)
    ui.follow.disabled = c.busy || !pid || moving;
    ui.retry.hidden = !info.error || c.busy;
    if (!c.busy && !ui.msg.className.includes('bad') && !ui.msg.className.includes('ok'))
      ui.msg.textContent =
        info.error || (moving ? `Choisissez le tag : la pub passe de « ${saved.product} » à « ${productName(pid)} ».` : saved ? `Dans AI Spy · ${saved.product}` : '');
  }

  async function save(card, id, what) {
    const c = cards.get(card);
    if (!c || c.busy) return;
    const saved = info.ads.get(id);
    const pid = (saved && c.pick && c.pick !== saved.productId ? c.pick : null) ?? saved?.productId ?? productId;
    if (!pid) return;
    // an ad kept on another product: it changes product (it leaves the old one)
    const from = saved && saved.productId !== pid ? saved.productId : null;
    c.busy = true;
    c.ui.msg.className = 'msg';
    c.ui.msg.textContent = 'Enregistrement dans AI Spy…';
    paint(c);
    const r = await send({ kind: 'library-save', adId: id, productId: pid, fromProductId: from, tag: what.tag ?? null, follow: what.follow, dom: domData(card) });
    c.busy = false;
    if (!r?.ok) {
      c.ui.msg.className = 'msg bad';
      c.ui.msg.textContent = r?.message || 'Pilotix ne répond pas.';
    } else {
      const o = r.out;
      info.ads.set(id, { adId: id, productId: pid, product: productName(pid), gkey: o.gkey, tag: o.tag, tagBy: o.tagBy });
      c.pick = null;
      c.pageKey = o.pageKey;
      info.followed = info.followed.filter((f) => f.key !== o.pageKey);
      if (o.followed) info.followed.push({ key: o.pageKey, name: c.pageName });
      c.ui.msg.className = 'msg ok';
      c.ui.msg.textContent = from
        ? `Déplacée sur « ${productName(pid)} ».`
        : what.follow === true
          ? 'Boutique suivie dans AI Spy.'
          : what.follow === false
            ? 'Boutique plus suivie.'
            : 'Enregistrée dans AI Spy.';
      setTimeout(() => {
        c.ui.msg.className = 'msg';
        paint(c);
      }, 4000);
    }
    paint(c);
  }

  // ---------------------------------------------------------------- what Pilotix knows of the ads on screen
  /** the ads Pilotix could not tell about yet (no Pilotix tab open, logged out…): asked again by themselves */
  const missing = new Set();
  let retryTimer = null;
  let retryWait = 0;

  /** asks again for those ads: soon, then less and less often (now: « Réessayer », or the tab back into view) */
  function retryLater(now = false) {
    clearTimeout(retryTimer);
    retryTimer = null;
    if (!missing.size) return;
    retryWait = now ? 0 : Math.min(retryWait ? retryWait * 2 : 3000, 30000);
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (!alive()) return stop();
      // a hidden tab is asked again when it comes back into view
      if (document.visibilityState !== 'visible') return;
      const onScreen = new Set([...cards.values()].map((c) => c.id));
      const ids = [...missing].filter((id) => onScreen.has(id));
      missing.clear();
      if (ids.length) load(ids);
    }, retryWait);
  }

  async function load(ids) {
    const r = await send({ kind: 'pilotix', name: 'spy.libraryInfo', input: { adIds: ids.slice(0, 120) } });
    if (!r?.ok) {
      for (const id of ids) missing.add(id);
      info.error = r?.message || 'Pilotix ne répond pas.';
      for (const c of cards.values()) paint(c);
      retryLater();
      return;
    }
    for (const id of ids) missing.delete(id);
    retryWait = 0;
    info.error = '';
    const o = r.out;
    info.products = o.products;
    info.tags = o.tags;
    info.followed = o.followed;
    for (const a of o.ads) info.ads.set(a.adId, a);
    if (!productId || !info.products.some((p) => p.id === productId)) productId = info.products[0]?.id ?? null;
    for (const c of cards.values()) paint(c);
  }

  let timer = null;
  function scan() {
    timer = null;
    if (!alive()) return stop();
    if (document.visibilityState !== 'visible') return; // AI Spy's own searches open the library in a hidden tab
    const fresh = [];
    for (const [el, id] of idNodes()) {
      const card = cardOf(el);
      let c = cards.get(card);
      if (c && c.id !== id) {
        c.host.remove();
        cards.delete(card);
        c = null;
      }
      if (!c) {
        c = bar(card, id);
        cards.set(card, c);
        if (!asked.has(id)) fresh.push(id);
        paint(c);
      } else if (!c.host.isConnected) card.prepend(c.host);
    }
    for (const [card, c] of cards) if (!card.isConnected) cards.delete(card);
    if (fresh.length) {
      for (const id of fresh) asked.add(id);
      load(fresh);
    }
  }
  const later = () => {
    if (!timer) timer = setTimeout(scan, 700);
  };
  const obs = new MutationObserver(later);
  /** back into view (the person opened Pilotix in another tab and comes back): asked again now */
  const back = () => document.visibilityState === 'visible' && retryLater(true);
  function stop() {
    obs.disconnect();
    clearTimeout(retryTimer);
    document.removeEventListener('visibilitychange', later);
    document.removeEventListener('visibilitychange', back);
  }
  chrome.storage.local
    .get('libraryProduct')
    .then((v) => {
      productId = Number(v.libraryProduct) || null;
    })
    .catch(() => {})
    .finally(() => {
      obs.observe(document.body, { childList: true, subtree: true });
      document.addEventListener('visibilitychange', later);
      document.addEventListener('visibilitychange', back);
      later();
    });

  globalThis.__pilotixLibrary = {
    alive,
    remove: () => {
      stop();
      for (const c of cards.values()) c.host.remove();
    },
  };
})();
