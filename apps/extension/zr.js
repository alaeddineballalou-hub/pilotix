// Pilotix extension — the bubble on ZR's own « Swaps » page (app.zrexpress.app/parcel-swap). While ZR's « Créer une
// demande de swap » window is open on a parcel, a Pilotix bubble (bottom left) shows how many orders can take it. A click
// opens the card: those orders (exactly the same products, the same wilaya first: Pilotix's own Swap list) and, for the
// one chosen, each value ZR's window needs — green when ZR's box already has it, red when it still holds something else
// (ZR opens the window with the OLD customer's phone and address). Each line has a copy button, and « Remplir dans ZR »
// types the red ones into ZR's boxes. The agent checks and clicks ZR's own « Continuer »: Pilotix never makes the swap.
// When ZR's window closes after « Continuer », Pilotix reads the parcel again at once (delivery.syncOne) and puts it on
// the new customer's order.
// What Pilotix knows comes from the open Pilotix tab (background.js › askPilotix, with the agent's own rights). The card is
// drawn in a closed shadow root: ZR's page cannot read it. Only ZR's swap window is read or typed into.
// The bubble is Pilotix's face (zrface.js): it laughs once when Pilotix finds orders for the parcel, and gets angry (red,
// steaming) when Pilotix refuses the swap or does not know the parcel. Each plays once, 1.4 s.
(() => {
  const alive = () => {
    try {
      return !!chrome.runtime?.id;
    } catch {
      return false;
    }
  };
  // after an update the old copy is cut off from the worker: the new one takes over (one bubble on the page)
  if (globalThis.__pilotixZr?.alive?.()) return;
  globalThis.__pilotixZr?.remove?.();
  const F = globalThis.__pilotixZrForm;
  if (!F) return;
  /** the bubble's face (zrface.js); without it the bubble is the still icon */
  const FACE = globalThis.__pilotixZrFace ?? null;

  const TRACKING = /^[A-Z0-9][A-Z0-9-]{4,58}$/i;
  const FONT = chrome.runtime.getURL('fonts/rubik-latin.woff2');
  const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const UPDATED = 'L’extension Pilotix a été mise à jour : rechargez cette page.';
  const send = (msg) =>
    new Promise((ok) => {
      try {
        chrome.runtime.sendMessage(msg, (r) => ok(chrome.runtime.lastError ? { ok: false, message: UPDATED } : r));
      } catch {
        ok({ ok: false, message: UPDATED });
      }
    });
  /** an action of the open Pilotix tab (actions.js lists the two this page may ask) */
  const ask = (name, input) => send({ kind: 'pilotix', name, input });

  // ---------------------------------------------------------------- ZR's swap window
  /** ZR's boxes, by their label (its « title »): French first, the English ZR may show */
  const FIELDS = {
    tracking: ['numerodesuivi', 'trackingnumber'],
    type: ['typedelivraison', 'deliverytype'],
    price: ['prix', 'price'],
    name: ['nomdunouveauclient', 'newcustomer'],
    phone: ['numerodetelephoneprincipal', 'primaryphone', 'mainphone'],
    phone2: ['numerodetelephonesecondaire', 'secondaryphone'],
    wilaya: ['wilaya', 'province'],
    commune: ['commune', 'municipality'],
    street: ['rue', 'street'],
    postal: ['codepostal', 'postalcode', 'zipcode'],
  };
  function fieldsOf(modal) {
    const out = {};
    for (const w of modal.querySelectorAll('.input-form-control')) {
      const l = w.querySelector('.input-form-label');
      const lab = F.norm(l?.getAttribute('title') || l?.textContent || '');
      if (!lab) continue;
      for (const [k, names] of Object.entries(FIELDS))
        if (!out[k] && names.some((n) => lab.startsWith(n))) {
          out[k] = w;
          break;
        }
    }
    return out;
  }
  /** ZR's open swap window: the one with a tracking-number box */
  function swapWindow() {
    for (const m of document.querySelectorAll('.app-modal.is-open')) {
      const f = fieldsOf(m);
      if (f.tracking) return { el: m, f };
    }
    return null;
  }
  const textIn = (w) => w?.querySelector('input.input-body, textarea') ?? null;
  const selectIn = (w) => w?.querySelector('input.custom-select__input') ?? null;
  /** what a box of ZR's shows now */
  function shown(w) {
    if (!w) return '';
    if (selectIn(w)) return (w.querySelector('.custom-select__single-value')?.textContent || '').trim();
    return (textIn(w)?.value || '').trim();
  }
  const zrNow = (f) => ({ type: shown(f.type), price: shown(f.price), name: shown(f.name), phone: shown(f.phone), phone2: shown(f.phone2), wilaya: shown(f.wilaya), commune: shown(f.commune), street: shown(f.street) });

  // ---------------------------------------------------------------- typing into ZR's boxes (only when the agent asks)
  /** a value put in a box: ZR's page sees it as typed (its own scripts check it, as for a person) */
  function put(input, v) {
    input.focus();
    input.value = v;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }
  async function setText(w, v) {
    const el = textIn(w);
    if (!el) return false;
    put(el, v);
    el.blur();
    await sleep(80);
    return true;
  }
  /** waits until `get` gives something (every 100 ms), or null after `ms` */
  async function until(get, ms) {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
      const v = get();
      if (v) return v;
    }
    return null;
  }
  /** One of ZR's lists: types `words` (one after the other) to show its options, then clicks the only right one. */
  async function choose(w, key, c, words) {
    const input = selectIn(w);
    if (!input) return false;
    const optsNow = () => [...(w.querySelector('.custom-select__option') ? w : document).querySelectorAll('.custom-select__option')];
    // first ZR's whole list, nothing typed: Pilotix finds the name itself (ZR's search misses « Bir El Ater » for its
    // « Bir-El-Ater »). ZR may still be reading a new wilaya's communes: Pilotix waits for them
    put(input, '');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40, bubbles: true }));
    const whole = await until(() => {
      const opts = optsNow();
      if (!opts.length) return null;
      const i = F.pick(key, opts.map((o) => o.textContent || ''), c);
      return i >= 0 ? opts[i] : null;
    }, key === 'commune' ? 4000 : 1500);
    if (whole) {
      whole.scrollIntoView?.({ block: 'nearest' });
      whole.click();
      await sleep(150);
      input.blur();
      return true;
    }
    for (const word of words) {
      put(input, word);
      const t0 = Date.now();
      const opt = await until(() => {
        const opts = optsNow();
        const i = F.pick(key, opts.map((o) => o.textContent || ''), c);
        if (i >= 0) return opts[i];
        // ZR says « Aucune option » for this word: the next word at once (not 3.5 s each)
        if (!opts.length && Date.now() - t0 > 700 && document.querySelector('.custom-select__menu-notice--no-options')) return 'none';
        return null;
      }, 3500);
      if (opt && opt !== 'none') {
        opt.click();
        await sleep(150);
        input.blur();
        return true;
      }
    }
    // none for sure: the list closes and the box keeps what it had (the agent picks it)
    put(input, '');
    input.blur();
    return false;
  }

  /** « Remplir dans ZR »: every red line typed into ZR's window; what could not be done is said. Never « Continuer ». */
  async function fill(c) {
    const win = swapWindow();
    if (!win) return { done: 0, left: ['la fenêtre de ZR est fermée'] };
    let f = win.f;
    const redNow = () => new Set(F.lines(c, zrNow(f)).filter((l) => l.ok === false).map((l) => l.key));
    let red = redNow();
    let done = 0;
    const left = [];
    // the new client's name FIRST: ZR empties the wilaya, the commune, the street and the phone when it is typed (seen 7
    // Dec 2026 — the name typed last emptied the wilaya and commune Pilotix had just chosen)
    if (red.has('name')) {
      if (f.name && (await setText(f.name, c.name))) done++;
      else left.push('Nom');
      await sleep(400);
      f = fieldsOf(win.el);
      red = redNow();
      red.delete('name');
    }
    if (red.has('type')) {
      if (await choose(f.type, 'type', c, [c.type === 'home' ? 'domicile' : 'stop'])) done++;
      else left.push('Livraison');
      // ZR may show other boxes for a bureau
      await sleep(250);
      f = fieldsOf(win.el);
    }
    let moved = false;
    if (red.has('wilaya') && f.wilaya) {
      moved = await choose(f.wilaya, 'wilaya', c, [...F.searchWords(c.zrWilaya, c.wilayaName), String(c.wilaya)]);
      if (moved) {
        done++;
        // ZR reads that wilaya's communes
        await sleep(700);
        f = fieldsOf(win.el);
      } else left.push('Wilaya');
    }
    if (c.type !== 'pickup-point' && f.commune && (red.has('commune') || moved)) {
      if (await choose(f.commune, 'commune', c, F.searchWords(c.zrCommune || c.commune))) done++;
      else left.push('Commune');
    }
    const text = { name: c.name, phone: c.phone ?? '', phone2: c.phone2 ?? '', street: c.street, price: String(c.total) };
    for (const k of ['phone', 'phone2', 'street', 'price']) {
      if (!red.has(k)) continue;
      if (f[k] && (await setText(f[k], text[k]))) done++;
      else left.push(LABEL[k]);
    }
    // another wilaya: the old customer's postal code no longer fits
    if (moved && f.postal && shown(f.postal)) await setText(f.postal, '');
    await sleep(250);
    // what ZR's boxes say now
    for (const l of F.lines(c, zrNow(fieldsOf(win.el)))) if (l.ok === false && !left.includes(l.label)) left.push(l.label);
    return { done, left };
  }
  const LABEL = { name: 'Nom', phone: 'Téléphone', phone2: 'Téléphone 2', street: 'Rue', price: 'Prix' };

  // ---------------------------------------------------------------- the bubble and its card
  const host = document.createElement('div');
  host.id = 'pilotix-zr';
  host.style.cssText = 'position:fixed;left:0;bottom:0;width:0;height:0;z-index:2147483000;';
  const root = host.attachShadow({ mode: 'closed' });
  // the agent's clicks and keys in the card stay in the card (ZR's window must not take them as « clicked outside »)
  for (const t of ['mousedown', 'mouseup', 'click', 'pointerdown', 'pointerup', 'touchstart', 'keydown', 'keyup', 'focusin'])
    host.addEventListener(t, (e) => e.stopPropagation());
  // Pilotix's letters (Rubik), else the system's
  try {
    const face = new FontFace('Pilotix Sans', `url("${FONT}") format("woff2")`, { weight: '400 700' });
    face.load().then(() => document.fonts.add(face), () => {});
  } catch {
    /* the system's letters */
  }

  const I = {
    copy: '<svg viewBox="0 0 24 24"><rect x="9" y="9" width="12" height="12" rx="2.5"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
    check: '<svg viewBox="0 0 24 24"><path d="M20 6 9 17l-5-5"/></svg>',
    bang: '<svg viewBox="0 0 24 24"><path d="M12 6v8M12 18.5v.01"/></svg>',
    what: '<svg viewBox="0 0 24 24"><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3M12 17.5v.01"/></svg>',
    left: '<svg viewBox="0 0 24 24"><path d="m15 18-6-6 6-6"/></svg>',
    right: '<svg viewBox="0 0 24 24"><path d="m9 18 6-6-6-6"/></svg>',
    x: '<svg viewBox="0 0 24 24"><path d="M18 6 6 18M6 6l12 12"/></svg>',
    pen: '<svg viewBox="0 0 24 24"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>',
    redo: '<svg viewBox="0 0 24 24"><path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/></svg>',
  };
  // Pilotix's app icon (navy tile, orange wave, the winking face), drawn here: nothing is loaded from elsewhere
  const MARK =
    '<svg viewBox="0 0 512 512" class="mk" aria-hidden="true"><clipPath id="pxt"><rect width="512" height="512" rx="112"/></clipPath><g clip-path="url(#pxt)"><rect width="512" height="512" fill="#1B2A47"/><path d="M0,250 C120,200 200,320 300,280 C380,248 440,230 512,250 V512 H0 Z" fill="#F7A823"/><path d="M146,296 C217.4,372 324.5,364.4 384,272 C324.5,329.82 217.4,337.42 146,296 Z" fill="#1B2A47"/><circle cx="186" cy="186" r="40" fill="#F7A823"/><path d="M290,186 H364" stroke="#F7A823" stroke-width="30" stroke-linecap="round" fill="none"/></g></svg>';
  // the bubble's icon, drawn from its face at rest (the same picture as MARK), each part ready to move
  const rest = FACE?.paths(FACE.frame('', 0));
  const LIVE = rest
    ? `<svg viewBox="0 0 512 512" class="mk" aria-hidden="true"><clipPath id="pxf"><rect width="512" height="512" rx="112"/></clipPath><g clip-path="url(#pxf)"><rect class="f-bg" width="512" height="512" fill="${rest.bg}"/><path class="f-wave" d="${rest.wave.d}" fill="${rest.wave.fill}"/><path class="f-mouth" d="${rest.mouth.d}" fill="${rest.mouth.fill}"/>${['le', 're', 'bl', 'br']
        .map((k) => `<path class="f-${k}" d="${rest[k].d}" fill="none" stroke="${FACE.ORANGE}" stroke-width="${rest[k].w}" stroke-linecap="round"${rest[k].op === undefined ? '' : ` opacity="${rest[k].op}"`}/>`)
        .join('')}</g></svg>`
    : MARK;
  // the steam of the angry face: puffs around the bubble (three times its size, behind it and behind the card)
  const STEAM = FACE
    ? `<svg class="steam" viewBox="-512 -512 1536 1536" aria-hidden="true">${FACE.STEAM.map(
        () => `<g class="pf" opacity="0">${FACE.PUFF.map(([x, y, r]) => `<circle cx="${x}" cy="${y}" r="${r + 6}" fill="#8F98A8"/>`).join('')}${FACE.PUFF.map(([x, y, r]) => `<circle cx="${x}" cy="${y}" r="${r}" fill="#E6E9EE"/>`).join('')}</g>`,
      ).join('')}</svg>`
    : '';

  root.innerHTML = `<style>
:host { all: initial; }
* { box-sizing: border-box; }
.w { font: 400 14px/1.35 'Pilotix Sans', system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif; color: #1F2633; -webkit-font-smoothing: antialiased; }
.num { font-variant-numeric: tabular-nums; }
svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; flex: none; }
svg.mk { stroke: none; }
button { font: inherit; color: inherit; cursor: pointer; border: 0; background: none; padding: 0; }
button:focus-visible { outline: 2px solid #F28B1E; outline-offset: 2px; }
/* the bubble is Pilotix's app icon itself (the owner's ask, 1 Dec 2026: no white circle, just the logo) */
.bub { position: fixed; left: 22px; bottom: 22px; width: 56px; height: 56px; border-radius: 12px; display: block;
  box-shadow: 0 10px 24px rgba(8,14,28,.38), 0 2px 6px rgba(8,14,28,.22); transition: transform .18s cubic-bezier(.2,.8,.2,1); }
.bub:hover { transform: translateY(-2px); }
.bub svg.mk { width: 56px; height: 56px; display: block; }
.steam { position: fixed; left: -34px; bottom: -34px; width: 168px; height: 168px; overflow: visible; pointer-events: none; stroke: none; }
.bub .bd { position: absolute; top: -7px; right: -7px; min-width: 22px; height: 22px; padding: 0 6px; border-radius: 11px; background: #C2372F; color: #fff;
  font-size: 12.5px; font-weight: 700; display: grid; place-items: center; border: 2px solid #fff; }
.bub .bd.ok { background: #17834A; }
.bub .bd.wait { background: #5F6673; }
.card { position: fixed; left: 16px; bottom: 92px; width: 330px; max-height: calc(100vh - 110px); display: flex; flex-direction: column; background: #fff;
  border-radius: 22px; overflow: hidden; box-shadow: 0 26px 64px rgba(8,14,28,.38), 0 4px 12px rgba(8,14,28,.2);
  transform-origin: 30px 100%; animation: pop .22s cubic-bezier(.2,.8,.2,1); }
@keyframes pop { from { opacity: 0; transform: translateY(8px) scale(.97); } to { opacity: 1; transform: none; } }
@media (prefers-reduced-motion: reduce) { .card { animation: none; } .bub { transition: none; } }
.hd { display: flex; align-items: center; gap: 9px; padding: 12px 8px 10px 14px; border-bottom: 1px solid #ECE6DE; }
.hd svg.mk { width: 26px; height: 26px; }
.hd .ti { flex: 1; min-width: 0; }
.hd .t { font-weight: 600; font-size: 14.5px; }
.hd .tr { font-size: 12px; color: #5F6673; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sp { flex: 1; }
.chip { display: inline-flex; align-items: center; gap: 5px; height: 24px; padding: 0 10px; border-radius: 999px; font-size: 12px; font-weight: 500; white-space: nowrap; }
.chip.ok { background: #E3F3EA; color: #0F6B3A; } .chip.bad { background: #FCEAE8; color: #B0302A; } .chip.off { background: #F1EEEA; color: #4F5663; } .chip.mid { background: #FFF0D2; color: #7A4A00; }
.x { width: 32px; height: 32px; border-radius: 10px; display: grid; place-items: center; color: #5F6673; }
.x:hover { background: #F6F4F1; }
.sw { display: flex; align-items: center; gap: 8px; padding: 12px 10px; background: #FFF3E6; border-bottom: 1px solid #F6E2C8; }
.ib { width: 34px; height: 34px; border-radius: 12px; border: 1px solid #ECE6DE; background: #fff; display: grid; place-items: center; color: #1B2A47; flex: none; }
.ib:hover:not(:disabled) { border-color: #F28B1E; }
.ib:disabled { opacity: .35; cursor: default; }
.mid { flex: 1; min-width: 0; text-align: center; }
.nm { font-weight: 600; font-size: 15.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sb { font-size: 12.5px; color: #5F6673; margin: 1px 0 6px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.tags { display: flex; gap: 5px; justify-content: center; flex-wrap: wrap; }
.tags .chip { height: 21px; font-size: 11.5px; padding: 0 8px; }
.dots { display: flex; gap: 5px; justify-content: center; margin-top: 7px; }
.dots i { width: 7px; height: 7px; border-radius: 50%; background: #E8CFAE; }
.dots i.on { width: 18px; border-radius: 4px; background: #F28B1E; }
.rows { padding: 4px 10px; overflow-y: auto; min-height: 0; }
.r { display: flex; align-items: center; gap: 9px; min-height: 40px; border-bottom: 1px solid #F3EFEA; padding: 0 2px; }
.r:last-child { border-bottom: 0; }
.st { width: 18px; height: 18px; border-radius: 50%; display: grid; place-items: center; flex: none; color: #fff; }
.st svg { width: 11px; height: 11px; stroke-width: 3.2; }
.st.ok { background: #17834A; } .st.bad { background: #C2372F; } .st.unk { background: #B7791F; }
.l { width: 76px; font-size: 12px; color: #5F6673; flex: none; }
.v { flex: 1; min-width: 0; font-size: 14px; font-weight: 500; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; padding: 4px 0; }
/* a narrow card (a small screen: ZR's window is close): each label above its value, nothing cut */
.card.narrow .r { display: grid; grid-template-columns: 18px 1fr 32px; column-gap: 9px; padding: 3px 2px; min-height: 0; }
.card.narrow .r .st { grid-row: 1 / span 2; align-self: center; }
.card.narrow .r .cp { grid-column: 3; grid-row: 1 / span 2; align-self: center; }
.card.narrow .r .l { grid-column: 2; width: auto; font-size: 11.5px; }
.card.narrow .r .v { grid-column: 2; padding: 0; line-height: 1.25; }
.cp { width: 32px; height: 32px; border-radius: 10px; border: 1px solid #ECE6DE; display: grid; place-items: center; color: #1B2A47; flex: none; }
.cp:hover { border-color: #F28B1E; }
.cp.done { background: #17834A; border-color: #17834A; color: #fff; }
.ft { padding: 10px 12px 12px; border-top: 1px solid #ECE6DE; }
.go { width: 100%; height: 44px; border-radius: 14px; background: linear-gradient(135deg, #F7A823, #F28B1E); color: #1B2A47; font-weight: 600; font-size: 15px;
  display: flex; align-items: center; justify-content: center; gap: 8px; box-shadow: 0 6px 16px rgba(242,139,30,.3); }
.go svg { width: 17px; height: 17px; }
.go:disabled { background: #F1EEEA; color: #5F6673; box-shadow: none; cursor: default; }
.note { margin: 8px 2px 0; font-size: 12.5px; }
.note.ok { color: #0F6B3A; } .note.bad { color: #B0302A; }
.fine { margin: 6px 2px 0; font-size: 11.5px; color: #5F6673; text-align: center; }
.msg { padding: 16px 16px 18px; font-size: 14px; }
.msg p { margin: 0 0 8px; } .msg .muted { color: #5F6673; font-size: 12.5px; }
.again { margin-top: 6px; height: 38px; padding: 0 14px; border-radius: 12px; border: 1px solid #ECE6DE; display: inline-flex; align-items: center; gap: 7px; font-weight: 600; color: #1B2A47; }
.toast { position: fixed; left: 22px; bottom: 26px; max-width: 380px; padding: 10px 14px; border-radius: 14px; background: #1B2A47; color: #fff; font-size: 13.5px;
  box-shadow: 0 10px 26px rgba(8,14,28,.35); animation: pop .22s cubic-bezier(.2,.8,.2,1); }
.toast.ok { background: #17834A; } .toast.bad { background: #B0302A; }
[hidden] { display: none !important; }
</style><div class="w">${STEAM}<div class="card" hidden></div><button class="bub" hidden aria-label="Pilotix : swap de ce colis">${LIVE}<span class="bd"></span></button><div class="toast" hidden role="status"></div></div>`;
  const $ = (s) => root.querySelector(s);
  const bub = $('.bub');
  const card = $('.card');
  const toastEl = $('.toast');

  /** what the bubble knows: the parcel open in ZR's window and Pilotix's answer for it */
  const S = { tracking: '', status: 'idle', out: null, error: '', pick: 0, open: false, filling: false, note: null, copied: '', sig: '' };
  let win = null;
  /** « Continuer » clicked in ZR's swap window: Pilotix reads the parcel again once the window closes */
  let pending = null;

  async function load(t, readFirst = null) {
    Object.assign(S, { tracking: t, status: 'loading', out: null, error: '', pick: 0, note: null, sig: '' });
    paint();
    // « Relire chez ZR »: the parcel read again at ZR first
    if (readFirst) await ask('delivery.syncOne', { orderId: readFirst });
    let r = await ask('suivi.zrSwapCard', { tracking: t });
    // Pilotix may not have read ZR's last status yet (it reads them every 30 minutes): once at once, then again
    if (r?.ok && r.out?.found && !r.out.allowed && r.out.readAgain) {
      const s = await ask('delivery.syncOne', { orderId: r.out.parcel.id });
      if (s?.ok) r = await ask('suivi.zrSwapCard', { tracking: t });
    }
    if (S.tracking !== t) return;
    if (r?.ok) Object.assign(S, { status: 'ready', out: r.out });
    else Object.assign(S, { status: 'error', error: r?.message || 'Pilotix ne répond pas.' });
    paint();
    feel(t);
  }

  const cands = () => (S.status === 'ready' && S.out?.found && S.out.allowed ? (S.out.cands ?? []) : []);
  const chosen = () => cands()[Math.min(S.pick, Math.max(0, cands().length - 1))] ?? null;

  function badge() {
    const bd = $('.bd');
    const n = cands().length;
    bd.className = 'bd';
    if (S.status === 'loading') return ((bd.className = 'bd wait'), (bd.textContent = '…'));
    if (S.status === 'error' || (S.status === 'ready' && (!S.out?.found || !S.out.allowed))) return (bd.textContent = '!');
    if (!n) return ((bd.className = 'bd wait'), (bd.textContent = '0'));
    bd.textContent = String(n);
  }

  // ---------------------------------------------------------------- the bubble's face: it laughs, it gets angry
  const faceEl = Object.fromEntries(['bg', 'wave', 'mouth', 'le', 're', 'bl', 'br'].map((k) => [k, $(`.f-${k}`)]));
  const puffEls = [...root.querySelectorAll('.steam .pf')];
  function drawFace(st) {
    const p = FACE.paths(st);
    faceEl.bg.setAttribute('fill', p.bg);
    for (const k of ['wave', 'mouth']) {
      faceEl[k].setAttribute('d', p[k].d);
      faceEl[k].setAttribute('fill', p[k].fill);
    }
    for (const k of ['le', 're', 'bl', 'br']) {
      faceEl[k].setAttribute('d', p[k].d);
      faceEl[k].setAttribute('stroke-width', p[k].w);
      if (p[k].op !== undefined) faceEl[k].setAttribute('opacity', p[k].op);
    }
    // no steam behind the open card (it would peek out at its corner)
    p.steam.forEach((s, i) => {
      puffEls[i]?.setAttribute('opacity', s && !S.open ? s.op : 0);
      if (s) puffEls[i]?.setAttribute('transform', s.transform);
    });
  }
  let moodFrame = 0;
  /** plays one mood once ('laugh' or 'angry'), on the clock: a late frame skips ahead, the end is always the icon */
  function mood(kind) {
    if (!FACE || !faceEl.bg) return;
    cancelAnimationFrame(moodFrame);
    let calm = false;
    try {
      calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch {
      /* moves */
    }
    const t0 = performance.now();
    const step = (now) => {
      const u = (now - t0) / 1000;
      if (!alive() || u >= FACE.DUR[kind]) {
        moodFrame = 0;
        return drawFace(FACE.frame('', 0));
      }
      drawFace(FACE.frame(kind, u, calm));
      moodFrame = requestAnimationFrame(step);
    };
    moodFrame = requestAnimationFrame(step);
  }
  /** what this parcel made the face do last (one laugh, one anger per parcel: not again when its window opens again) */
  let felt = '';
  /** Pilotix's answer for the parcel `t`: a laugh when it has orders for it, anger when it refuses the swap (or does not know
   *  the parcel). Nothing for no order, or when Pilotix does not answer (that is not a refusal). */
  function feel(t) {
    if (S.status !== 'ready' || !S.out) return;
    const kind = !S.out.found || !S.out.allowed ? 'angry' : cands().length ? 'laugh' : '';
    if (!kind || felt === `${t}|${kind}`) return;
    felt = `${t}|${kind}`;
    mood(kind);
  }

  function rowsHtml(c, ls) {
    return ls
      .map((l) => {
        const st = l.ok === true ? `<span class="st ok" title="Déjà dans ZR">${I.check}</span>` : l.ok === false ? `<span class="st bad" title="Pas encore dans ZR">${I.bang}</span>` : `<span class="st unk" title="À choisir dans ZR">${I.what}</span>`;
        const cp = l.copy ? `<button class="cp${S.copied === l.key ? ' done' : ''}" data-copy="${esc(l.key)}" aria-label="Copier : ${esc(l.label)}" title="Copier">${S.copied === l.key ? I.check : I.copy}</button>` : '';
        return `<div class="r">${st}<span class="l">${esc(l.label)}</span><span class="v${l.key === 'phone' || l.key === 'phone2' || l.key === 'price' ? ' num' : ''}" title="${esc(l.value)}">${esc(l.value)}</span>${cp}</div>`;
      })
      .join('');
  }

  /** the card's whole content (drawn again only when something it shows changed) */
  function paint() {
    if (!alive()) return;
    badge();
    if (!S.open) {
      card.hidden = true;
      S.sig = '';
      return;
    }
    const c = chosen();
    const ls = c && win ? F.lines(c, zrNow(win.f)) : [];
    const red = ls.filter((l) => l.ok === false).length;
    const sig = JSON.stringify([S.status, S.error, S.pick, S.filling, S.note, S.copied, c?.id ?? null, ls.map((l) => l.ok)]);
    if (sig === S.sig && !card.hidden) return;
    S.sig = sig;
    card.hidden = false;
    const room = win ? Math.floor(win.el.getBoundingClientRect().left) - 28 : 330;
    const wide = Math.max(280, Math.min(330, room));
    card.style.width = `${wide}px`;
    card.classList.toggle('narrow', wide < 310);
    const head = `<div class="hd">${MARK}<div class="ti"><div class="t">Swap</div><div class="tr num" title="${esc(S.tracking)}">${esc(S.tracking)}</div></div>${c ? (red ? `<span class="chip bad">${red} à changer</span>` : '<span class="chip ok">Tout est bon</span>') : ''}<button class="x" data-act="close" aria-label="Fermer">${I.x}</button></div>`;
    let body;
    if (S.status === 'loading') body = '<div class="msg"><p>Pilotix cherche ce colis…</p></div>';
    else if (S.status === 'error') body = `<div class="msg"><p>${esc(S.error)}</p><button class="again" data-act="again">${I.redo}Réessayer</button></div>`;
    else if (!S.out?.found) body = '<div class="msg"><p>Ce colis n’est pas dans vos colis Pilotix.</p><p class="muted">Une autre boutique, ou un colis qui n’est pas à vous dans Suivi.</p></div>';
    else if (!S.out.allowed)
      body = `<div class="msg"><p>Pilotix ne permet pas ce swap maintenant.</p>${S.out.why ? `<p class="muted">${esc(S.out.why)}</p>` : ''}<p class="muted">Un swap se fait quand le client a annulé ou ne répond pas.</p><button class="again" data-act="again">${I.redo}Relire chez ZR</button></div>`;
    else if (!c) body = '<div class="msg"><p>Aucune commande confirmée ne demande exactement ce colis.</p><p class="muted">Le colis revient au dépôt.</p></div>';
    else {
      const n = cands().length;
      const where = [c.type === 'pickup-point' ? c.desk || 'Bureau' : c.zrCommune || c.commune, c.wilayaName].filter(Boolean).join(', ');
      const dots = n > 1 ? `<div class="dots">${cands().map((_, i) => `<i class="${i === S.pick ? 'on' : ''}"></i>`).join('')}</div>` : '';
      body = `<div class="sw"><button class="ib" data-act="prev" aria-label="Commande précédente" ${S.pick <= 0 ? 'disabled' : ''}>${I.left}</button><div class="mid"><div class="nm">${esc(c.name)}</div><div class="sb"><span class="num">${esc(c.ref)}</span> · ${esc(where)}</div><div class="tags">${c.sameWilaya ? '<span class="chip ok">Même wilaya</span>' : '<span class="chip mid">Autre wilaya</span>'}${c.packed ? '<span class="chip off">Déjà emballée</span>' : '<span class="chip off">Pas encore emballée</span>'}</div>${dots}</div><button class="ib" data-act="next" aria-label="Commande suivante" ${S.pick >= n - 1 ? 'disabled' : ''}>${I.right}</button></div>
<div class="rows">${rowsHtml(c, ls)}</div>
<div class="ft"><button class="go" data-act="fill" ${S.filling || !red ? 'disabled' : ''}>${I.pen}${S.filling ? 'Pilotix remplit…' : red ? 'Remplir dans ZR' : 'Tout est déjà dans ZR'}</button>${S.note ? `<p class="note ${S.note.kind}">${esc(S.note.text)}</p>` : ''}<p class="fine">Puis vérifiez et cliquez « Continuer » dans ZR. Pilotix ne crée jamais le swap.</p></div>`;
    }
    card.innerHTML = head + body;
  }

  let toastTimer = 0;
  function toast(text, kind = '') {
    toastEl.className = `toast ${kind}`;
    toastEl.textContent = text;
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (toastEl.hidden = true), 9000);
  }

  async function copy(v) {
    try {
      await navigator.clipboard.writeText(v);
      return true;
    } catch {
      try {
        const ta = document.createElement('textarea');
        ta.value = v;
        ta.style.cssText = 'position:fixed;left:-9999px;opacity:0';
        root.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        return ok;
      } catch {
        return false;
      }
    }
  }

  root.addEventListener('click', async (e) => {
    const b = e.target.closest?.('button');
    if (!b) return;
    if (b === bub) {
      S.open = !S.open;
      return paint();
    }
    const act = b.dataset.act;
    if (act === 'close') {
      S.open = false;
      return paint();
    }
    if (act === 'prev' || act === 'next') {
      S.pick = Math.max(0, Math.min(cands().length - 1, S.pick + (act === 'next' ? 1 : -1)));
      S.note = null;
      return paint();
    }
    if (act === 'again') return void load(S.tracking, S.out?.found && !S.out.allowed ? S.out.parcel.id : null);
    if (act === 'fill') {
      const c = chosen();
      if (!c || S.filling) return;
      S.filling = true;
      S.note = null;
      paint();
      const r = await fill(c).catch(() => ({ done: 0, left: ['erreur'] }));
      S.filling = false;
      S.note = r.left.length
        ? { kind: 'bad', text: `À faire à la main dans ZR : ${r.left.join(', ')}.` }
        : { kind: 'ok', text: `Rempli : ${r.done} case${r.done > 1 ? 's' : ''}.` };
      return paint();
    }
    const key = b.dataset.copy;
    if (key) {
      const c = chosen();
      const l = c && win ? F.lines(c, zrNow(win.f)).find((x) => x.key === key) : null;
      if (l && (await copy(l.copy))) {
        S.copied = key;
        paint();
        setTimeout(() => {
          if (S.copied === key) {
            S.copied = '';
            paint();
          }
        }, 1500);
      }
    }
  });

  // ---------------------------------------------------------------- after « Continuer »: Pilotix reads the parcel again
  const STARTS = /^(continuer|confirmer|valider|creer|enregistrer|continue|confirm|submit|save|create)/;
  const onClick = (e) => {
    const b = e.target?.closest?.('button');
    if (!b || !win || !win.el.contains(b) || !S.out?.parcel?.id) return;
    if (STARTS.test(F.norm(b.textContent))) pending = { orderId: S.out.parcel.id, at: Date.now() };
  };
  document.addEventListener('click', onClick, true);

  async function afterSwap(p) {
    toast('Pilotix lit le colis chez ZR…');
    // ZR applies its swap first
    await sleep(2500);
    const r = await ask('delivery.syncOne', { orderId: p.orderId });
    if (!r?.ok) return toast(r?.message || 'Pilotix ne répond pas : il relira ce colis tout seul dans 30 minutes.', 'bad');
    const sw = r.out?.swaps ?? [];
    toast(sw.length ? `Swap vu par Pilotix : ${sw.join(', ')}` : 'Pilotix ne voit pas encore de swap sur ce colis : il relit les colis ZR tout seul toutes les 30 minutes.', sw.length ? 'ok' : '');
  }

  // ---------------------------------------------------------------- watching ZR's page
  let timer = 0;
  function tick() {
    if (!alive()) return stop();
    const w = location.pathname.startsWith('/parcel-swap') ? swapWindow() : null;
    const t = w ? shown(w.f.tracking).toUpperCase() : '';
    if (w && TRACKING.test(t)) {
      win = w;
      if (!host.isConnected) document.documentElement.appendChild(host);
      bub.hidden = false;
      if (t !== S.tracking) void load(t);
      else paint();
      return;
    }
    win = null;
    bub.hidden = true;
    card.hidden = true;
    S.tracking = '';
    S.sig = '';
    // the window closed after « Continuer » (and ZR's own confirmation, if any): read the parcel again now
    if (pending && !document.querySelector('.app-modal.is-open')) {
      const p = pending;
      pending = null;
      if (Date.now() - p.at < 10 * 60_000) {
        if (!host.isConnected) document.documentElement.appendChild(host);
        void afterSwap(p);
      }
    }
  }
  const obs = new MutationObserver(() => {
    clearTimeout(timer);
    timer = setTimeout(tick, 250);
  });
  obs.observe(document.documentElement, { childList: true, subtree: true });
  // ZR's boxes change while the agent types: the card follows
  const every = setInterval(tick, 700);
  tick();

  function stop() {
    obs.disconnect();
    clearInterval(every);
    clearTimeout(timer);
    cancelAnimationFrame(moodFrame);
    document.removeEventListener('click', onClick, true);
    host.remove();
  }
  globalThis.__pilotixZr = { alive, remove: stop };
})();
