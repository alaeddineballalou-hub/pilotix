// Pilotix extension — the Pilotix mark on each line of ZR's own « Swaps » list (app.zrexpress.app/parcel-swap,
// « Commandes éligibles au swap »): next to ZR's « Créer un swap », whether Pilotix lets that parcel swap now (the one rule
// of Suivi › Swap and of the bubble: the customer cancelled or all the team's calls made, not sent back on the road by the
// team, fewer than 2 swaps), how many confirmed orders wait for exactly its products, or why not. ZR's tab already holds
// only what ZR itself would swap: the mark adds what Pilotix knows. The owner's choice (2 Dec 2026): design 2 « Signé
// Pilotix », every mark the same width so the logos make one straight line down the list; a click opens the whole reason.
// What Pilotix knows comes from the open Pilotix tab (background.js › askPilotix, with the agent's own rights): one
// question for all the lines on screen (suivi.zrSwapRows). A line whose ZR status Pilotix may not have read yet (it reads
// ZR every 30 minutes) is read again at ZR at once (delivery.syncOne), then asked once more — as the bubble does.
// Each mark is drawn in its own closed shadow root: ZR's page cannot read it. Only the lines' tracking numbers are read;
// nothing is typed or clicked in ZR's page.
(() => {
  const alive = () => {
    try {
      return !!chrome.runtime?.id;
    } catch {
      return false;
    }
  };
  // after an update the old copy is cut off from the worker: the new one takes over (one mark per line)
  if (globalThis.__pilotixZrRows?.alive?.()) return;
  globalThis.__pilotixZrRows?.remove?.();
  const V = globalThis.__pilotixZrRowsView;
  if (!V) return;

  const FONT = chrome.runtime.getURL('fonts/rubik-latin.woff2');
  const UPDATED = 'L’extension Pilotix a été mise à jour : rechargez cette page.';
  /** ZR's « Créer un swap » button of each line (read 2 Dec 2026), else any button saying so */
  const BUTTON = 'button.parcel-swap-action-button';
  const SAYS_SWAP = /cr[ée]er un swap/i;
  /** one question for at most this many lines (ZR's biggest page) */
  const CHUNK = 100;
  /** a line's answer is asked again after this long (agents work on the parcels meanwhile) */
  const FRESH_MS = 3 * 60_000;
  /** Pilotix closed or not answering: asked again this often */
  const RETRY_MS = 60_000;
  /** parcels read again at ZR on one visit of the page, at most (each one is a question to ZR) */
  const REREAD_MAX = 20;
  /** the mark's width: the same on every line, so the logos make one straight line — full (232, or a little less to fit
   *  ZR's list), or small on a narrow screen */
  const FULL_W = 232;
  const MIN_FULL_W = 200;
  const TINY_W = 72;
  /** ZR's gap between the items of its line's last cell (0.5rem) */
  const GAP = 8;

  const send = (msg) =>
    new Promise((ok) => {
      try {
        chrome.runtime.sendMessage(msg, (r) => ok(chrome.runtime.lastError ? { ok: false, message: UPDATED } : r));
      } catch {
        ok({ ok: false, message: UPDATED });
      }
    });
  /** an action of the open Pilotix tab (actions.js lists the ones this page may ask) */
  const ask = (name, input) => send({ kind: 'pilotix', name, input });

  // Pilotix's letters (Rubik), once for the page (zr.js may have asked already), else the system's
  if (!globalThis.__pilotixZrFont) {
    globalThis.__pilotixZrFont = true;
    try {
      const face = new FontFace('Pilotix Sans', `url("${FONT}") format("woff2")`, { weight: '400 700' });
      face.load().then(() => document.fonts.add(face), () => {});
    } catch {
      /* the system's letters */
    }
  }

  // ---------------------------------------------------------------- the drawing
  const I = {
    check: '<svg class="i" viewBox="0 0 24 24"><path d="M20 6 9 17l-5-5"/></svg>',
    x: '<svg class="i" viewBox="0 0 24 24"><path d="M18 6 6 18M6 6l12 12"/></svg>',
    bang: '<svg class="i" viewBox="0 0 24 24"><path d="M12 6v8M12 18.5v.01"/></svg>',
    close: '<svg class="i" viewBox="0 0 24 24"><path d="M18 6 6 18M6 6l12 12"/></svg>',
  };
  const ICON = { ok: I.check, none: I.bang, no: I.x };
  // Pilotix's app icon (navy tile, orange wave, the winking face), drawn here: nothing is loaded from elsewhere
  const MARK =
    '<svg viewBox="0 0 512 512" class="logo" aria-hidden="true"><clipPath id="pxr"><rect width="512" height="512" rx="120"/></clipPath><g clip-path="url(#pxr)"><rect width="512" height="512" fill="#1B2A47"/><path d="M0,250 C120,200 200,320 300,280 C380,248 440,230 512,250 V512 H0 Z" fill="#F7A823"/><path d="M146,296 C217.4,372 324.5,364.4 384,272 C324.5,329.82 217.4,337.42 146,296 Z" fill="#1B2A47"/><circle cx="186" cy="186" r="40" fill="#F7A823"/><path d="M290,186 H364" stroke="#F7A823" stroke-width="30" stroke-linecap="round" fill="none"/></g></svg>';
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  const BASE = `
:host { all: initial; }
* { box-sizing: border-box; }
.w { font: 400 12.5px/1 'Pilotix Sans', system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif; color: #1F2633; -webkit-font-smoothing: antialiased; }
svg.i { width: 12px; height: 12px; fill: none; stroke: currentColor; stroke-width: 3; stroke-linecap: round; stroke-linejoin: round; flex: none; }
svg.logo { width: 20px; height: 20px; flex: none; display: block; }
button { font: inherit; color: inherit; cursor: pointer; border: 0; background: none; padding: 0; margin: 0; }
button:focus-visible { outline: 2px solid #F28B1E; outline-offset: 2px; }
.s { display: inline-flex; align-items: center; gap: 4px; font-weight: 600; flex: none; }
.ok .s { color: #0F6B3A; } .none .s { color: #7A4A00; } .no .s { color: #B0302A; } .unk .s, .off .s, .err .s { color: #5F6673; }
[hidden] { display: none !important; }`;

  // one line's mark: the same width on every line, so the logos make one straight line (the owner, 2 Dec 2026)
  const MARK_CSS = `${BASE}
.w { display: flex; width: 100%; }
.mk { display: flex; align-items: center; gap: 7px; width: 100%; height: 28px; padding: 0 11px 0 4px; border-radius: 10px; background: #fff;
  border: 1px solid #E6E1DA; box-shadow: 0 1px 2px rgba(8,14,28,.07), 0 3px 8px rgba(8,14,28,.05); white-space: nowrap; text-align: left; transition: border-color .15s ease, box-shadow .15s ease; }
.mk:hover { border-color: #F2C48A; box-shadow: 0 1px 2px rgba(8,14,28,.07), 0 4px 12px rgba(242,139,30,.14); }
.sep { width: 1px; height: 14px; background: #E6E1DA; flex: none; }
.dt { color: #4F5663; min-width: 0; overflow: hidden; text-overflow: ellipsis; font-variant-numeric: tabular-nums; }
.tiny .mk { gap: 5px; padding: 0 8px 0 4px; }
.tiny .s { font-variant-numeric: tabular-nums; }
.sk { flex: 1; min-width: 0; max-width: 150px; height: 9px; border-radius: 5px; background: linear-gradient(90deg, #ECE8E3, #F6F4F1, #ECE8E3); background-size: 200% 100%; animation: sh 1.2s linear infinite; }
@keyframes sh { from { background-position: 100% 0; } to { background-position: -100% 0; } }
@media (prefers-reduced-motion: reduce) { .sk { animation: none; } .mk { transition: none; } }`;

  // the card a click opens: the whole reason, under the mark (one for the page)
  const CARD_CSS = `${BASE}
.card { position: fixed; width: 300px; max-width: calc(100vw - 16px); background: #fff; border-radius: 16px; overflow: hidden; z-index: 2147483000;
  box-shadow: 0 18px 44px rgba(8,14,28,.3), 0 3px 10px rgba(8,14,28,.16); animation: pop .18s cubic-bezier(.2,.8,.2,1); }
@keyframes pop { from { opacity: 0; transform: translateY(-4px); } to { opacity: 1; transform: none; } }
@media (prefers-reduced-motion: reduce) { .card { animation: none; } }
.hd { display: flex; align-items: center; gap: 8px; padding: 10px 6px 10px 12px; border-bottom: 1px solid #ECE6DE; }
.hd svg.logo { width: 24px; height: 24px; }
.hd .s { font-size: 14px; flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.hd .tr { display: block; font-size: 11.5px; font-weight: 400; color: #5F6673; margin-top: 2px; }
.ti { flex: 1; min-width: 0; }
.x { width: 30px; height: 30px; border-radius: 9px; display: grid; place-items: center; color: #5F6673; flex: none; }
.x:hover { background: #F6F4F1; }
.bd { padding: 12px 14px 14px; font-size: 13.5px; line-height: 1.45; color: #1F2633; }
.again { margin-top: 10px; height: 34px; padding: 0 12px; border-radius: 11px; border: 1px solid #ECE6DE; font-weight: 600; color: #1B2A47; }
.again:hover { border-color: #F28B1E; }`;

  /** what is known of each parcel, by its tracking number: { kind: 'load' | 'off' | 'err' | 'row', row?, message?, at } */
  const known = new Map();
  /** the marks on the page: ZR's line (tr) → { host, root, t, sig } */
  const marks = new Map();
  // ZR fades what scrolls under its last cell (a gradient left of its button group): with a full mark in the group the fade
  // would lie over the « Montant » column, while ZR's list never scrolls then (roomFor) — so it is off on those lines only
  const pageStyle = document.createElement('style');
  pageStyle.setAttribute('data-pilotix-swap-lines', '');
  pageStyle.textContent = 'td.row-actions > div[data-pilotix-full]::before { display: none !important; }';
  /** ZR's line cell group holding a mark: marked full or not */
  const fullMark = (group, on) => (on ? group?.setAttribute('data-pilotix-full', '') : group?.removeAttribute('data-pilotix-full'));
  /** that Pilotix does not know the marks yet (an older Pilotix page): none shown */
  let old = false;
  /** the marks' width now: full ones, or 'tiny' ones when ZR's list has no room for them (a narrow screen) — the marks
   *  never make ZR's list scroll */
  let markW = FULL_W;
  let mode = 'full';
  /** ZR's list changed size or lines: its room is measured again */
  let measureAgain = true;

  /** The marks' width ZR's list has room for: its narrowest width (min-content) without the marks, against the width it
   *  has — a full mark (up to 232), else a small one. Measured at once and put back before the screen is drawn (nothing
   *  moves for the agent). */
  function roomFor(button) {
    const table = button.closest('table');
    const box = table?.closest('.table-container') ?? table?.parentElement;
    if (!table || !box) return FULL_W;
    const now = marks.size ? markW + GAP : 0;
    const before = table.style.width;
    table.style.width = 'min-content';
    const narrowest = table.getBoundingClientRect().width;
    table.style.width = before;
    const free = Math.floor(box.clientWidth - (narrowest - now) - GAP);
    return free >= MIN_FULL_W ? Math.min(FULL_W, free) : TINY_W;
  }

  function paintMark(m) {
    const v = V.view(known.get(m.t));
    const sig = JSON.stringify([v, markW]);
    if (sig === m.sig) return;
    m.sig = sig;
    m.host.style.width = `${markW}px`;
    const inner =
      v.kind === 'load'
        ? `${MARK}<span class="sk"></span>`
        : mode === 'tiny'
          ? `${MARK}<span class="s">${ICON[v.kind] ?? ''}${esc(v.tiny)}</span>`
          : `${MARK}<span class="s">${ICON[v.kind] ?? ''}${esc(v.status)}</span>${v.detail ? `<span class="sep"></span><span class="dt">${esc(v.detail)}</span>` : ''}`;
    m.root.innerHTML = `<style>${MARK_CSS}</style><div class="w ${v.kind}${mode === 'tiny' ? ' tiny' : ''}"><button class="mk" type="button" aria-haspopup="dialog" aria-label="${esc(v.label)}" title="${esc(v.full ?? v.label)}"${v.kind === 'load' ? ' aria-busy="true"' : ''}>${inner}</button></div>`;
    // the words after the line do not fit (« Même wilaya » takes more room): Pilotix's short form, « 3 cmd »
    const dt = m.root.querySelector('.dt');
    if (dt && v.brief && dt.scrollWidth > dt.clientWidth + 1) dt.textContent = v.brief;
  }

  /** a mark for ZR's line `tr`, right before its « Créer un swap » button */
  function markFor(tr, button, t) {
    let m = marks.get(tr);
    if (m && (!m.host.isConnected || m.host.nextElementSibling !== button)) {
      m.host.remove();
      m = null;
    }
    if (!m) {
      const host = document.createElement('span');
      host.setAttribute('data-pilotix-swap-line', '');
      host.style.cssText = `display:inline-flex;flex:none;align-self:flex-start;min-width:0;margin-inline:0;padding:0;width:${FULL_W}px;`;
      // the agent's clicks and keys on the mark stay on it (ZR's line must not take them)
      for (const ev of ['mousedown', 'mouseup', 'click', 'pointerdown', 'pointerup', 'touchstart', 'keydown', 'keyup']) host.addEventListener(ev, (e) => e.stopPropagation());
      const root = host.attachShadow({ mode: 'closed' });
      m = { host, root, t, sig: '' };
      root.addEventListener('click', (e) => {
        if (e.target.closest?.('button.mk')) openCard(m);
      });
      button.parentElement.insertBefore(host, button);
      marks.set(tr, m);
    }
    if (m.t !== t) {
      m.t = t;
      m.sig = '';
    }
    paintMark(m);
    fullMark(button.parentElement, mode === 'full');
    if (!pageStyle.isConnected) (document.head ?? document.documentElement).appendChild(pageStyle);
  }

  function dropMarks() {
    for (const m of marks.values()) {
      fullMark(m.host.parentElement, false);
      m.host.remove();
    }
    marks.clear();
    pageStyle.remove();
    closeCard();
    measureAgain = true;
  }

  // ---------------------------------------------------------------- the card of one mark (a click)
  const cardHost = document.createElement('div');
  cardHost.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;z-index:2147483000;';
  for (const ev of ['mousedown', 'mouseup', 'click', 'pointerdown', 'pointerup', 'touchstart', 'keydown', 'keyup', 'focusin']) cardHost.addEventListener(ev, (e) => e.stopPropagation());
  const cardRoot = cardHost.attachShadow({ mode: 'closed' });
  let cardOf = null;

  function openCard(m) {
    if (cardOf === m) return closeCard();
    cardOf = m;
    paintCard();
  }
  function paintCard() {
    const m = cardOf;
    if (!m) return;
    const v = V.view(known.get(m.t));
    const again = v.kind === 'off' || v.kind === 'err' || v.kind === 'no' || v.kind === 'unk';
    cardRoot.innerHTML = `<style>${CARD_CSS}</style><div class="w ${v.kind}"><div class="card" role="dialog" aria-label="${esc(v.label)}"><div class="hd">${MARK}<div class="ti"><span class="s">${ICON[v.kind] ?? ''}${esc(v.status || 'Pilotix')}${v.detail ? ` · ${esc(v.detail)}` : ''}</span><span class="tr">${esc(m.t)}</span></div><button class="x" type="button" data-act="close" aria-label="Fermer">${I.close}</button></div><div class="bd">${esc(v.full ?? 'Pilotix lit ce colis…')}${again ? `<div><button class="again" type="button" data-act="again">Relire</button></div>` : ''}</div></div></div>`;
    if (!cardHost.isConnected) document.documentElement.appendChild(cardHost);
    // under the mark, or above it near the bottom of the screen
    const r = m.host.getBoundingClientRect();
    const card = cardRoot.querySelector('.card');
    const h = card.getBoundingClientRect().height || 150;
    const left = Math.max(8, Math.min(r.right - 300, innerWidth - 308));
    const top = r.bottom + 8 + h > innerHeight - 8 ? Math.max(8, r.top - 8 - h) : r.bottom + 8;
    card.style.left = `${left}px`;
    card.style.top = `${top}px`;
    cardRoot.querySelector('[data-act="close"]')?.focus({ preventScroll: true });
  }
  function closeCard() {
    if (!cardOf) return;
    const m = cardOf;
    cardOf = null;
    cardRoot.innerHTML = '';
    cardHost.remove();
    if (m.host.isConnected) m.root.querySelector('button.mk')?.focus({ preventScroll: true });
  }
  cardRoot.addEventListener('click', (e) => {
    const b = e.target.closest?.('button');
    if (!b) return;
    if (b.dataset.act === 'close') return closeCard();
    if (b.dataset.act === 'again' && cardOf) {
      const t = cardOf.t;
      const k = known.get(t);
      known.set(t, { kind: 'load', at: Date.now() });
      reread.delete(t);
      paintAll();
      // a parcel Pilotix knows: read again at ZR first (as the bubble's « Relire chez ZR »)
      void (k?.kind === 'row' && k.row?.found ? readAgain([t], true) : askLines([t]));
    }
  });
  const onKey = (e) => {
    if (e.key === 'Escape' && cardOf) closeCard();
  };
  const onDown = (e) => {
    if (cardOf && !e.composedPath().includes(cardHost) && !e.composedPath().includes(cardOf.host)) closeCard();
  };
  document.addEventListener('keydown', onKey, true);
  document.addEventListener('mousedown', onDown, true);
  const onScroll = () => cardOf && closeCard();
  addEventListener('scroll', onScroll, true);

  // ---------------------------------------------------------------- asking Pilotix
  let asking = false;
  const waiting = new Set();
  /** the parcels already read again at ZR on this visit (never in a loop) */
  const reread = new Set();

  async function askLines(ts) {
    for (const t of ts) waiting.add(t);
    if (asking) return;
    asking = true;
    try {
      while (waiting.size && alive() && !old) {
        const batch = [...waiting].slice(0, CHUNK);
        for (const t of batch) waiting.delete(t);
        const r = await ask('suivi.zrSwapRows', { trackings: batch });
        const at = Date.now();
        if (r?.ok) {
          const seen = new Set();
          for (const row of r.out?.rows ?? []) {
            seen.add(row.t);
            known.set(row.t, { kind: 'row', row, at });
          }
          // a line Pilotix left out (not a tracking number for it): « Pas dans vos colis »
          for (const t of batch) if (!seen.has(t)) known.set(t, { kind: 'row', row: { t, found: false }, at });
          const again = (r.out?.rows ?? []).filter((x) => x.found && x.readAgain && !reread.has(x.t)).map((x) => x.t);
          if (again.length) void readAgain(again);
        } else {
          const why = V.trouble(r?.message);
          if (why === 'old') {
            old = true;
            dropMarks();
            return;
          }
          for (const t of batch) known.set(t, { kind: why, message: r?.message ?? '', at });
        }
        paintAll();
      }
    } finally {
      asking = false;
    }
  }

  /** Pilotix may not have read ZR's last status of these parcels yet: read each again at ZR (one after the other), then
   *  ask once more. `asked`: the agent's « Relire » (always done). */
  let rereading = Promise.resolve();
  function readAgain(ts, asked = false) {
    rereading = rereading.then(async () => {
      const done = [];
      for (const t of ts) {
        if (!alive() || old) return;
        if (!asked && (reread.has(t) || reread.size >= REREAD_MAX)) continue;
        reread.add(t);
        const id = known.get(t)?.row?.id;
        if (id) await ask('delivery.syncOne', { orderId: id });
        done.push(t);
      }
      if (done.length) {
        for (const t of done) known.set(t, { ...(known.get(t) ?? {}), at: 0 });
        await askLines(done);
      }
    });
    return rereading;
  }

  // ---------------------------------------------------------------- watching ZR's list
  function lines() {
    const out = [];
    let buttons = [...document.querySelectorAll(BUTTON)];
    if (!buttons.length) buttons = [...document.querySelectorAll('tr button')].filter((b) => SAYS_SWAP.test(b.textContent || b.getAttribute('aria-label') || ''));
    for (const b of buttons) {
      const tr = b.closest('tr');
      const t = V.tracking(tr?.cells?.[0]?.textContent ?? '');
      if (tr && t && b.parentElement) out.push({ tr, b, t });
    }
    return out;
  }

  function paintAll() {
    if (!alive()) return stop();
    for (const m of marks.values()) paintMark(m);
    if (cardOf) {
      if (cardOf.host.isConnected) paintCard();
      else closeCard();
    }
  }

  let timer = 0;
  let lastRetry = 0;
  let lastCount = 0;
  function tick() {
    if (!alive()) return stop();
    if (old || !location.pathname.startsWith('/parcel-swap')) return void (marks.size && dropMarks());
    const now = Date.now();
    const ls = lines();
    const here = new Set(ls.map((l) => l.tr));
    // lines gone (another page of the list, a search): their marks too
    for (const [tr, m] of marks)
      if (!here.has(tr) || !tr.isConnected) {
        fullMark(m.host.parentElement, false);
        m.host.remove();
        marks.delete(tr);
        if (cardOf === m) closeCard();
      }
    if (ls.length && (measureAgain || ls.length !== lastCount)) {
      markW = roomFor(ls[0].b);
      mode = markW >= MIN_FULL_W ? 'full' : 'tiny';
      measureAgain = false;
      lastCount = ls.length;
    }
    const toAsk = [];
    const retry = now - lastRetry > RETRY_MS;
    for (const { tr, b, t } of ls) {
      const k = known.get(t);
      if (!k) {
        known.set(t, { kind: 'load', at: now });
        toAsk.push(t);
      } else if ((k.kind === 'row' && now - k.at > FRESH_MS) || ((k.kind === 'off' || k.kind === 'err') && retry)) toAsk.push(t);
      markFor(tr, b, t);
    }
    if (retry && toAsk.length) lastRetry = now;
    if (toAsk.length) void askLines(toAsk);
  }
  const obs = new MutationObserver((records) => {
    // our own marks changing are not ZR's list changing
    if (records.every((r) => r.target instanceof Element && r.target.closest?.('[data-pilotix-swap-line]'))) return;
    clearTimeout(timer);
    timer = setTimeout(tick, 250);
  });
  obs.observe(document.documentElement, { childList: true, subtree: true });
  const every = setInterval(tick, 1500);
  // back from the Pilotix tab (opened, logged in): asked again at once
  const onFocus = () => {
    lastRetry = 0;
    tick();
  };
  addEventListener('focus', onFocus);
  // a window made narrower or wider: room measured again
  const onResize = () => {
    measureAgain = true;
    clearTimeout(timer);
    timer = setTimeout(tick, 250);
  };
  addEventListener('resize', onResize);
  // Pilotix's letters arrived: each mark drawn (and fitted) again
  const onFonts = () => {
    for (const m of marks.values()) m.sig = '';
    paintAll();
  };
  document.fonts?.addEventListener?.('loadingdone', onFonts);
  tick();

  function stop() {
    obs.disconnect();
    clearInterval(every);
    clearTimeout(timer);
    removeEventListener('focus', onFocus);
    removeEventListener('resize', onResize);
    document.fonts?.removeEventListener?.('loadingdone', onFonts);
    removeEventListener('scroll', onScroll, true);
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('mousedown', onDown, true);
    dropMarks();
    cardHost.remove();
  }
  globalThis.__pilotixZrRows = { alive, remove: stop };
})();
