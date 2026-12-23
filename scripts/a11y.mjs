// The accessibility check of the browser journeys (ledger R-10, ROADMAP Phase 3 item 6): what a person who sees badly,
// or uses a keyboard or a screen reader, cannot read or reach on the pages the five journeys open
// (scripts/browser-journeys.mjs calls it). Two parts, both only look at the page (what fades in is brought to its end):
//   - axe-core (dev only, never in the website): its WCAG 2.1 A and AA rules, among them the contrast of the texts and
//     a name on every field, button and link; and its « tabindex » rule (an order of the Tab key forced by hand);
//   - the keyboard, which axe does not look at: « keyboard-reach » (it answers a click, and no Tab key ever gets there)
//     and « keyboard-order » (the Tab key goes backwards between two neighbours: the order drawn is not the page's).
//
// The problems of today are listed in docs/accessibility.md, a number per page. They are warnings; a number that goes UP
// is red. Fewer than listed: write the list again, so that they cannot come back.
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const LIST = join(ROOT, 'docs', 'accessibility.md');
const AXE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');

// the moving pictures beside the login form: drawings, hidden from screen readers, that never hold still
const PICTURES = '.pxt-vis[aria-hidden="true"], .pxt-bg[aria-hidden="true"]';

/** in the page: the problems of `only` (a window that covers the page) or of the whole page, each as { rule, what, n } */
async function lookInPage([only, pictures]) {
  const drawing = (node) => !!(node instanceof Element ? node : node?.parentElement)?.closest(pictures);
  // the page has stopped changing (a list still filling, a search still answering)
  await new Promise((done) => {
    let quiet = setTimeout(end, 500);
    const stop = setTimeout(end, 5000);
    const o = new MutationObserver((changes) => {
      if (changes.every((c) => drawing(c.target))) return;
      clearTimeout(quiet);
      quiet = setTimeout(end, 500);
    });
    function end() { clearTimeout(quiet); clearTimeout(stop); o.disconnect(); done(); }
    o.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  });
  // a window still fading in is unseen or pale: bring to its end what ends, hold still what never does
  const all = document.getAnimations().filter((a) => a.playState === 'running' && !drawing(a.effect?.target));
  const endless = all.filter((a) => a.effect?.getComputedTiming().endTime === Infinity);
  for (const a of all) if (!endless.includes(a)) a.finish();
  for (const a of endless) { a.pause(); a.currentTime = 0; }

  const css = (e) => e.localName + [...e.classList].sort().map((c) => `.${c}`).join('');
  // the element, and where it is: up to its two nearest parents that have a class
  const what = (e) => {
    const up = [];
    for (let p = e.parentElement; p && up.length < 2; p = p.parentElement) if (p.classList.length) up.unshift(css(p));
    return [...up, css(e)].join(' > ');
  };
  const at = only ? [...document.querySelectorAll(only)].find((e) => e.checkVisibility()) : document.body;
  if (!at) throw new Error(`nothing shows at ${only}`);
  const inside = [at, ...at.querySelectorAll('*')];
  const props = (e) => Object.keys(e).find((x) => x.startsWith('__reactProps$'));
  // without them « keyboard-reach » would find nothing, for ever
  if (!inside.some(props)) throw new Error('React no longer writes its handlers on the elements (__reactProps$): fix keyboard-reach');

  // The rows of a list repeat the same problem once per order: it counts as in its worst row, whatever the list holds.
  const found = new Map();
  const add = (rule, e) => {
    const key = `${rule} ${what(e)}`;
    const f = found.get(key) ?? found.set(key, { rule, what: what(e), out: 0, rows: new Map() }).get(key);
    const row = e.closest('tbody tr, .pxp-card, .svc-card, .pk-card, .pxd-ord');
    if (row) f.rows.set(row, (f.rows.get(row) ?? 0) + 1);
    else f.out++;
  };
  try {
    const r = await window.axe.run({ include: [at], exclude: [...at.querySelectorAll(pictures)] }, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] },
      rules: { tabindex: { enabled: true } },
      resultTypes: ['violations'],
      elementRef: true,
    });
    for (const v of r.violations) for (const n of v.nodes) add(v.id, n.element);

    const seen = (e) => e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && e.getClientRects().length > 0 && !e.closest('[inert], [aria-hidden="true"]');
    const tab = inside.filter((e) => e.matches('a[href], button, input, select, textarea, summary, [tabindex], [contenteditable="true"]') && e.tabIndex >= 0 && !e.disabled && seen(e));
    if (!tab.length) throw new Error('nothing on the page can be seen or used: it was not looked at');
    const stops = new Set(tab);
    const clicks = (e) => typeof e[props(e)]?.onClick === 'function';
    for (const e of inside) {
      if (stops.has(e) || !clicks(e) || !seen(e) || e.disabled || e.localName === 'label') continue;
      if (!e.textContent.trim() && !e.querySelector('svg, img')) continue; // the grey behind a window
      if (tab.some((t) => e.contains(t) || t.contains(e))) continue;
      add('keyboard-reach', e);
    }
    for (let i = 1; i < tab.length; i++) {
      if (tab[i].parentElement !== tab[i - 1].parentElement) continue;
      const a = tab[i - 1].getBoundingClientRect(), b = tab[i].getBoundingClientRect();
      const row = b.top < a.bottom && a.top < b.bottom;
      if (row ? b.right <= a.left : b.bottom <= a.top) add('keyboard-order', tab[i]);
    }
  } finally {
    for (const a of endless) a.play();
  }
  return [...found.values()].map((f) => ({ rule: f.rule, what: f.what, n: f.out + Math.max(0, ...f.rows.values()) }));
}

/** the problems of the page as it is now, or of the window `only` open over it */
export async function look(page, only) {
  if (!(await page.evaluate(() => !!window.axe))) await page.evaluate(AXE);
  return page.evaluate(lookInPage, [only, PICTURES]);
}

// ---------------------------------------------------------------- the login page's designs
// The login page is drawn by chance among its designs (apps/web/src/layout/authThemes.tsx): each one is looked at, so
// that the same website always gives the same number.
const DESIGNS = Number(/export const THEME_COUNT = (\d+);/.exec(readFileSync(join(ROOT, 'apps', 'web', 'src', 'layout', 'authThemes.tsx'), 'utf8'))?.[1]);
const chosen = new WeakSet();
/** the login page `url` opened with this design: the page's own list of designs turned on (kept in the browser) holds
 *  this one alone, written before its scripts run (later, the server's answer may write the list again) */
export async function openDesign(page, url, n) {
  if (!chosen.has(page)) {
    chosen.add(page);
    await page.addInitScript(() => {
      const n = /^design (\d+)$/.exec(window.name)?.[1];
      if (n) localStorage.setItem('px-login-designs', `[${n}]`);
    });
    await page.goto(url);
  }
  await page.evaluate((n) => { window.name = `design ${n}`; }, n);
  await page.reload();
  await page.locator(`[data-design="${n}"] #login-email`).waitFor();
}
/** the problems of every design of the login page, each kind counted as in its worst design */
export async function lookAtDesigns(page, url) {
  if (!(DESIGNS > 0)) throw new Error('THEME_COUNT of authThemes.tsx is not found any more');
  const worst = new Map();
  for (let n = 1; n <= DESIGNS; n++) {
    await openDesign(page, url, n);
    for (const f of await look(page)) {
      const key = `${f.rule} ${f.what}`;
      if (!(worst.get(key)?.n >= f.n)) worst.set(key, f);
    }
  }
  await page.evaluate(() => { window.name = ''; localStorage.removeItem('px-login-designs'); });
  return [...worst.values()];
}

// ---------------------------------------------------------------- the list, docs/accessibility.md
const MARKS = ['<!-- written by scripts/a11y.mjs: start -->', '<!-- written by scripts/a11y.mjs: end -->'];
const SIZES = ['phone', 'computer'];
const total = (found) => found.reduce((n, f) => n + f.n, 0);
const cells = (line) => line.split('|').slice(1, -1).map((c) => c.trim());

/** what the list says: { limits: « page · size » → number, known: « page · size · rule · what » } */
export function readList(text = readFileSync(LIST, 'utf8')) {
  const [a, b] = MARKS.map((m) => text.indexOf(m));
  if (a < 0 || b < a) throw new Error('docs/accessibility.md lost its marks');
  const limits = new Map();
  const known = new Set();
  for (const c of text.slice(a, b).split(/\r?\n/).filter((l) => l.startsWith('|')).map(cells)) {
    if (c.length === 3 && /^\d+$/.test(c[1])) SIZES.forEach((s, i) => limits.set(`${c[0]} · ${s}`, Number(c[i + 1])));
    if (c.length === 5 && /^\d+$/.test(c[4])) known.add([c[0], c[1], ...c.slice(2, 4).map((x) => x.replaceAll('`', ''))].join(' · '));
  }
  return { limits, known };
}

/** `seen`: [{ page, size, found }] of one run. { up: lines that are red, down: pages with fewer than listed }.
 *  `whole`: every journey ran, so a listed page nobody looked at is red too. */
export function judge({ limits, known }, seen, whole) {
  const up = [];
  const down = [];
  for (const { page, size, found } of seen) {
    const key = `${page} · ${size}`;
    const n = total(found);
    if (!limits.has(key)) up.push(`${key}: not in docs/accessibility.md`);
    else if (n > limits.get(key)) {
      const added = found.filter((f) => !known.has([key, f.rule, f.what].join(' · ')));
      up.push(`${key}: ${n} problems, ${limits.get(key)} listed${(added.length ? added : found).map((f) => `\n    ${f.rule} × ${f.n}: ${f.what}`).join('')}`);
    } else if (n < limits.get(key)) down.push(`${key}: ${n} problems, ${limits.get(key)} listed`);
  }
  if (whole) for (const key of limits.keys()) if (!seen.some((s) => `${s.page} · ${s.size}` === key)) up.push(`${key}: listed, and no journey looked at it`);
  return { up, down };
}

/** writes the list again; never a higher number for a page already in it. `seen`: every page, or the others would be
 *  lost, and come back later with any number. */
export function writeList(seen) {
  const text = readFileSync(LIST, 'utf8');
  const old = readList(text);
  const higher = judge(old, seen.filter((s) => old.limits.has(`${s.page} · ${s.size}`)), false).up;
  if (higher.length) throw new Error(`a number may not go up, fix these instead:\n${higher.join('\n')}`);
  const pages = [...new Set(seen.map((s) => s.page))].sort((a, b) => a.localeCompare(b, 'fr'));
  const of = (page, size) => seen.find((s) => s.page === page && s.size === size)?.found ?? [];
  const lines = ['| Page | Phone | Computer |', '|---|---:|---:|', ...pages.map((p) => `| ${p} | ${SIZES.map((s) => total(of(p, s))).join(' | ')} |`),
    '', '| Page | Size | Rule | Where | Count |', '|---|---|---|---|---:|',
    ...pages.flatMap((p) => SIZES.flatMap((s) => [...of(p, s)].sort((a, b) => (a.rule + a.what < b.rule + b.what ? -1 : 1)).map((f) => `| ${p} | ${s} | \`${f.rule}\` | \`${f.what}\` | ${f.n} |`)))];
  const [a, b] = MARKS.map((m) => text.indexOf(m));
  writeFileSync(LIST, `${text.slice(0, a + MARKS[0].length)}\n\n${lines.join('\n')}\n\n${text.slice(b)}`);
}

// ---------------------------------------------------------------- the check's own test (browser-journeys.mjs --broken)
const PLANTED = ['button-name', 'label', 'color-contrast', 'tabindex', 'keyboard-reach', 'keyboard-order'];
/** one problem of each kind put in the page (never in the website): each must be found, and turn its page red.
 *  Answers what is wrong, or null. */
export async function plantedTest(page, name, size) {
  const list = readList();
  const before = await look(page);
  for (const rule of PLANTED) {
    await page.evaluate((rule) => {
      const box = document.createElement('div');
      box.id = 'planted';
      box.style.cssText = 'position:fixed;top:0;left:0;z-index:99999;background:#fff;color:#000';
      box.innerHTML = {
        'button-name': '<button type="button" class="p"><svg width="20" height="20"></svg></button>',
        label: '<input class="p">',
        'color-contrast': '<p class="p" style="color:#ccc">texte trop pâle</p>',
        tabindex: '<button type="button" class="p" tabindex="3">avant tout le monde</button>',
        'keyboard-reach': '<div class="p">un clic seulement</div>',
        'keyboard-order': '<div style="display:flex;flex-direction:row-reverse"><button type="button">un</button><button type="button" class="p">deux</button></div>',
      }[rule];
      document.querySelector('.pxa-form').append(box); // where the page's own fields are
      // as React marks an element that has an onClick
      if (rule === 'keyboard-reach') box.querySelector('.p').__reactProps$planted = { onClick() {} };
    }, rule);
    const found = await look(page);
    await page.evaluate(() => document.getElementById('planted').remove());
    const count = (f) => total(f.filter((x) => x.rule === rule));
    if (count(found) !== count(before) + 1) return `${rule} was planted and not found`;
    // the page's own number is the limit here, so that one more is one too many
    const limits = new Map([[`${name} · ${size}`, total(before)]]);
    if (!judge({ limits, known: list.known }, [{ page: name, size, found }], false).up.length) return `${rule} was planted and its page stayed green`;
  }
  return null;
}
