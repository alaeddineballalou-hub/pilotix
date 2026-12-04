// Pilotix extension — its own errors go to Pilotix's Doctor (S-15e3), like the site's (apps/web/src/lib/watch.ts).
// Loaded first everywhere the extension runs: the service worker (background.js imports it), its pages (popup, the
// customer card on WhatsApp Web, the Ads Manager panel) and its scripts on other sites (the manifest's content scripts).
//   - Only the extension's own errors: an error whose file or stack is not in this extension (the site's own scripts on
//     WhatsApp Web, Facebook, ZR…) is never told, and an old copy cut off by an update (« Extension context
//     invalidated ») neither.
//   - Each error: its piece (the names are shared's EXT_PIECES), its message with the file and line in this extension
//     (no build step: they are the real ones), and on the popup and the Ads Manager panel the last buttons pressed there,
//     as raw words: the Pilotix page keeps them only through shared's browserStep (no personal data), as for its own
//     screens. The customer card and the scripts on other sites never send steps (their screens show customers).
//   - The extension has no Pilotix session: the service worker keeps the errors (chrome.storage.session, at most 20, the
//     same one told once per 10 minutes) and hands them to an open Pilotix tab (bridge.js), which tells the Doctor
//     (apps/web/src/lib/extBridge.ts › 'ext-error'). No Pilotix tab open: they wait for one.
(() => {
  const QUIET_MS = 10 * 60_000;
  const KEEP = 20;
  const STEPS = 10;
  const KEY = 'pilotixErrors';

  // ---------------------------------------------------------------- plain parts (test/errors.test.mjs)
  /** The first place in this extension in a stack (or the error's own file): « background.js:120:5 », else ''. */
  function place(base, stack, file, line, col) {
    const at = String(stack ?? '')
      .split('\n')
      .find((l) => l.includes(base));
    const m = at?.slice(at.indexOf(base) + base.length).match(/^([\w./-]{1,80}):(\d+):(\d+)/);
    if (m) return `${m[1]}:${m[2]}:${m[3]}`;
    if (typeof file === 'string' && file.startsWith(base)) return `${file.slice(base.length).split(/[?#]/)[0]}${line ? `:${line}` : ''}${line && col ? `:${col}` : ''}`;
    return '';
  }
  /** The error is the extension's own: its file, or a line of its stack, is in this extension. */
  const ours = (base, stack, file) => (typeof file === 'string' && file.startsWith(base)) || String(stack ?? '').includes(base);
  /** Its message, one line, no address, at most 200 characters, with its place. */
  function sentence(base, message, where) {
    const m = String(message ?? '')
      .split(base)
      .join('')
      .replace(/(chrome-extension|https?):\/\/\S+/g, '…')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 200);
    return m ? (where ? `${m} — ${where}` : m) : '';
  }
  /** Errors that are not a bug in the extension: an old copy left on a page after an update, a closed tab. */
  const noise = (message) => /Extension context invalidated|Receiving end does not exist|message port closed|No tab with id|ResizeObserver loop/i.test(String(message));
  /** The piece of the extension this script runs in (shared's EXT_PIECES). */
  function pieceOf(href, worker) {
    if (worker) return 'worker';
    let u;
    try {
      u = new URL(href);
    } catch {
      return 'bridge';
    }
    if (u.protocol === 'chrome-extension:') {
      const p = u.pathname.replace(/^\//, '');
      return p === 'popup.html' ? 'popup' : p === 'card.html' ? 'card' : p === 'adspanel.html' ? 'adspanel' : 'popup';
    }
    if (u.hostname === 'web.whatsapp.com') return 'whatsapp';
    if (u.hostname === 'adsmanager.facebook.com' || (u.hostname === 'business.facebook.com' && u.pathname.startsWith('/adsmanager'))) return 'adsmanager';
    if (/(^|\.)facebook\.com$/.test(u.hostname)) return 'library';
    if (u.hostname === 'app.zrexpress.app') return 'zr';
    return 'bridge';
  }
  /** The same error told once per 10 minutes (digits blurred, like the site's). */
  const keyOf = (item) => `${item.piece}|${item.message.replace(/\d+/g, '#')}`;
  /** The pieces: the same list as shared's EXT_PIECES (packages/shared/src/doctor.ts; test/errors.test.mjs compares). */
  const PIECES = ['worker', 'popup', 'card', 'adspanel', 'bridge', 'whatsapp', 'library', 'adsmanager', 'zr'];
  globalThis.pilotixErrorKit = { place, ours, sentence, noise, pieceOf, keyOf, PIECES, QUIET_MS, KEEP, STEPS };

  // ---------------------------------------------------------------- in Chrome
  let id;
  try {
    id = globalThis.chrome?.runtime?.id;
  } catch {
    id = undefined;
  }
  if (!id || globalThis.pilotixErrors) return;
  const base = `chrome-extension://${id}/`;
  const worker = typeof document === 'undefined';
  const piece = pieceOf(globalThis.location?.href ?? '', worker);
  // steps only on the extension's own pages that show no customer (S-15e review rule: never a list's line)
  const steps = [];
  if (piece === 'popup' || piece === 'adspanel') {
    document.addEventListener(
      'click',
      (e) => {
        const el = e.target?.closest?.('button,[role="button"],a[href]');
        if (!el) return;
        const inRow = el.tagName !== 'BUTTON' || !!el.closest('tr,li,[role="row"],[role="listitem"],[data-private]');
        steps.push({ text: inRow ? '' : String(el.getAttribute('aria-label') || el.textContent || '').slice(0, 100), inRow });
        if (steps.length > STEPS) steps.splice(0, steps.length - STEPS);
      },
      true,
    );
  }

  // the same error told once per 10 minutes, here (a script that throws in a loop sends one) and in the worker
  const told = new Map();
  function fresh(item) {
    const now = Date.now();
    const k = keyOf(item);
    if (now - (told.get(k) ?? 0) < QUIET_MS) return false;
    told.set(k, now);
    if (told.size > 200) for (const [x, t] of told) if (now - t > QUIET_MS) told.delete(x);
    return true;
  }

  // the service worker: keeps them and hands them to a Pilotix tab (background.js gives the way: setDeliver).
  // Every read-change-write of the stored list goes through one chain: two errors at once never write over each other.
  let deliver = null;
  let timer = null;
  let chain = Promise.resolve();
  const serial = (fn) => (chain = chain.then(fn, fn).catch(() => {}));
  async function read() {
    const r = await chrome.storage.session.get(KEY).catch(() => ({}));
    return Array.isArray(r?.[KEY]) ? r[KEY] : [];
  }
  const write = (list) => chrome.storage.session.set({ [KEY]: list.slice(-KEEP) }).catch(() => {});
  function keep(item) {
    if (!fresh(item)) return chain;
    return serial(async () => {
      const list = await read();
      // after the worker slept (its memory gone), the same error already waiting is not kept twice
      if (list.some((x) => keyOf(x) === keyOf(item))) return;
      list.push(item);
      await write(list);
      soon();
    });
  }
  function soon(ms = 3_000) {
    if (timer || !deliver) return;
    timer = setTimeout(() => {
      timer = null;
      void flush();
    }, ms);
  }
  let flushing = false;
  async function flush() {
    if (flushing || !deliver) return;
    flushing = true;
    try {
      let sent = [];
      await serial(async () => {
        sent = (await read()).slice(0, 10);
      });
      if (!sent.length) return;
      if (await deliver({ version: chrome.runtime.getManifest().version, items: sent }).catch(() => false)) {
        let more = false;
        await serial(async () => {
          // only the ones sent go; one kept meanwhile stays
          const now = (await read()).filter((x) => !sent.some((s) => s.at === x.at && s.message === x.message));
          await write(now);
          more = now.length > 0;
        });
        if (more) soon(1_000);
      }
    } catch {
      /* tried again at the next error or Pilotix page */
    } finally {
      flushing = false;
    }
  }

  function tell(message, stack, file, line, col) {
    try {
      if (noise(message) || (!worker && !ours(base, stack, file))) return;
      // the engine's own message with the extension's place: this extension never builds a selector or an error text
      // from a customer's details, so none reaches here (keep it so; the server also masks phones and e-mails)
      const text = sentence(base, message, place(base, stack, file, line, col));
      if (!text) return;
      const item = { piece, message: text, steps: piece === 'popup' || piece === 'adspanel' ? steps.slice() : [], at: Date.now() };
      if (worker) void keep(item);
      else if (fresh(item)) chrome.runtime.sendMessage({ kind: 'pilotix-error', item }, () => void chrome.runtime.lastError);
    } catch {
      /* never an error about an error */
    }
  }
  globalThis.addEventListener('error', (e) => tell(e.message || e.error?.message, e.error?.stack, e.filename, e.lineno, e.colno));
  globalThis.addEventListener('unhandledrejection', (e) => {
    const r = e.reason;
    tell(r?.message ?? String(r ?? ''), r?.stack, '', 0, 0);
  });

  globalThis.pilotixErrors = {
    /** background.js: how to hand the errors to an open Pilotix tab (true: one took them), and the first try. */
    setDeliver(fn) {
      deliver = fn;
      soon(1_000);
    },
    /** background.js: an error a page or a script of the extension sent here (its sender checked there). */
    take(item, senderUrl) {
      if (!worker || !item || typeof item !== 'object' || typeof item.message !== 'string' || !item.message) return chain;
      // the piece from where the message comes (Chrome says it), not from what it claims
      const from = pieceOf(String(senderUrl ?? ''), false);
      // steps only from the pages that may send them (the card and the scripts on other sites never do)
      const may = from === 'popup' || from === 'adspanel';
      const st = may && Array.isArray(item.steps) ? item.steps.slice(-STEPS).filter((s) => s && typeof s.text === 'string').map((s) => ({ text: s.text.slice(0, 100), inRow: s.inRow !== false })) : [];
      return keep({ piece: from, message: item.message.slice(0, 300), steps: st, at: Date.now() });
    },
    /** a Pilotix tab just loaded: the errors waiting go now */
    retry: () => soon(2_000),
    /** tests only: send now; the stored list once settled */
    _flush: () => flush(),
    _settled: () => chain,
  };
})();
