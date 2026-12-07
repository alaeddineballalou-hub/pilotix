// Pilotix extension — what the bubble on ZR's « Swaps » page (zr.js) knows about ZR's swap form, without the page: how
// ZR writes each value, and whether what its form holds now is what Pilotix's order asks for. Kept apart so the tests
// check it without a browser (test/zrform.test.mjs).
// ZR's « Créer une demande de swap » window (read 30 Nov 2026): Type de livraison (« À domicile » / « Stopdesk »), Prix,
// Client existant, Nom du nouveau client, Numéro de téléphone principal / secondaire (+213…), Wilaya (« 16. Alger »),
// Commune, Rue, Code postal — ZR fills them with the OLD customer's phone and address when the window opens.
(() => {
  /** A text as the comparisons see it: no accents, no case, only letters and digits (Arabic letters kept). */
  const norm = (s) =>
    String(s ?? '')
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9؀-ۿ]+/g, '');

  /** A phone as 213XXXXXXXXX: « 0550 12 34 56 », « +213 550 12 34 56 » and « 00213550123456 » are one number. */
  const phoneKey = (s) => {
    let d = String(s ?? '').replace(/\D/g, '');
    if (d.startsWith('00')) d = d.slice(2);
    if (d.startsWith('0')) d = '213' + d.slice(1);
    else if (d.length === 9) d = '213' + d;
    return d;
  };

  /** One of ZR's amounts (« 4 350,00 », « 4350 ») in whole DA; null: none. */
  const amount = (s) => {
    const t = String(s ?? '')
      .replace(/[\s  ]/g, '')
      .replace(/(DA|DZD|دج)$/i, '');
    if (!t) return null;
    const n = Number(/,\d{1,2}$/.test(t) ? t.replace(/\./g, '').replace(',', '.') : t.replace(/,/g, ''));
    return Number.isFinite(n) ? Math.round(n) : null;
  };

  /** The number of one of ZR's wilayas (« 16. Alger » → 16); null: none. */
  const wilayaCode = (s) => {
    const m = /^\s*(\d{1,2})\s*[.\-–]/.exec(String(s ?? ''));
    return m ? Number(m[1]) : null;
  };

  /** Wilayas ZR spells another way than Pilotix (after `norm`): Pilotix's name → ZR's other spellings. */
  const WILAYA_ALIAS = Object.freeze({
    tamanrasset: ['tamanghasset', 'tamenghasset'],
    tipaza: ['tipasa'],
    aintemouchent: ['ainemouchent'],
    msila: ['msila'],
    alger: ['algiers', 'alger'],
    elbayadh: ['bayadh'],
    oumelbouaghi: ['oumelbouagui'],
    bordjbouarreridj: ['bba'],
  });
  /**
   * Is ZR's wilaya `s` the order's? ZR writes « 16. Alger » in some places and only « Alger » in its swap window (seen
   * 2 Dec 2026: « Tébessa », « Relizane »): its number when it has one, else its name (no accents, no case).
   */
  const sameWilaya = (s, c) => {
    const code = wilayaCode(s);
    if (code !== null) return code === c.wilaya;
    const n = norm(String(s ?? '').replace(/^\s*\d{1,2}\s*[.\-–]\s*/, ''));
    if (!n) return false;
    const mine = norm(c.zrWilaya || c.wilayaName);
    return !!mine && (n === mine || (WILAYA_ALIAS[mine] ?? []).includes(n) || norm(c.wilayaName) === n);
  };

  /** What to type in one of ZR's lists so that it shows the right option: without accents first (ZR's list may not
   *  match « Tébessa » to « Tebessa »), as Pilotix writes it, then only its first letters (ZR's spelling may differ). */
  const plain = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '');
  const searchWords = (...names) => {
    const out = [];
    for (const v of names.filter(Boolean).map(String)) for (const w of [plain(v), v, plain(v).replace(/^(el|ain|oued|sidi|bordj|ouled|beni|bou)\s+/i, '').slice(0, 4)]) if (w && !out.includes(w)) out.push(w);
    return out;
  };

  /** ZR's two kinds of delivery, from its words. */
  const TYPE_LABEL = Object.freeze({ home: 'À domicile', 'pickup-point': 'Stopdesk' });
  const typeOf = (s) => {
    const n = norm(s);
    if (!n) return null;
    if (n.includes('domicile') || n.includes('home')) return 'home';
    if (/stop|desk|bureau|relais|pickup/.test(n)) return 'pickup-point';
    return null;
  };

  /** 4350 → « 4 350 DA » */
  const da = (n) => `${Math.round(Number(n) || 0).toLocaleString('fr-FR').replace(/[  ]/g, ' ')} DA`;
  /** +213550123456 → « +213 550 12 34 56 » (easier to read; copied as ZR writes it) */
  const spaced = (p) => {
    const d = phoneKey(p);
    return d.length === 12 ? `+${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6, 8)} ${d.slice(8, 10)} ${d.slice(10)}` : String(p ?? '');
  };

  /**
   * The bubble's lines for one order `c` (from Pilotix: suivi.zrSwapCard) against what ZR's window shows now (`zr`: the
   * text of each box). Each line: what goes in ZR (`value`, copied as `copy`), and `ok`: true (ZR's box has it), false
   * (ZR has something else — the old customer's — or nothing), null (Pilotix cannot tell: the agent picks it in ZR).
   */
  function lines(c, zr) {
    const L = [];
    const home = c.type !== 'pickup-point';
    L.push({ key: 'type', label: 'Livraison', value: TYPE_LABEL[c.type] ?? String(c.type), copy: TYPE_LABEL[c.type] ?? '', ok: typeOf(zr.type) === c.type });
    L.push({ key: 'price', label: 'Prix', value: da(c.total), copy: String(c.total), ok: amount(zr.price) === c.total });
    L.push({ key: 'name', label: 'Nom', value: c.name, copy: c.name, ok: !!norm(zr.name) && norm(zr.name) === norm(c.name) });
    L.push({ key: 'phone', label: 'Téléphone', value: spaced(c.phone), copy: c.phone ?? '', ok: !!c.phone && phoneKey(zr.phone) === phoneKey(c.phone) });
    // the second phone: the order's, or ZR's box emptied (it may still hold the old customer's)
    if (c.phone2 || phoneKey(zr.phone2)) L.push({ key: 'phone2', label: 'Téléphone 2', value: c.phone2 ? spaced(c.phone2) : 'Aucun : à vider', copy: c.phone2 ?? '', ok: phoneKey(zr.phone2) === phoneKey(c.phone2) });
    L.push({ key: 'wilaya', label: 'Wilaya', value: `${c.wilaya}. ${c.wilayaName}`, copy: c.wilayaName, ok: sameWilaya(zr.wilaya, c) });
    if (home) {
      const com = c.zrCommune || c.commune;
      L.push({ key: 'commune', label: 'Commune', value: com, copy: com, ok: !!norm(com) && sameCommune(zr.commune, c) });
      L.push({ key: 'street', label: 'Rue', value: c.street || '—', copy: c.street, ok: norm(zr.street) === norm(c.street) });
    } else {
      // a bureau: ZR lists its own; the agent picks the order's one there
      L.push({ key: 'desk', label: 'Bureau', value: c.desk || 'Le bureau de la commande', copy: c.desk || '', ok: null });
    }
    return L;
  }

  /**
   * Which of ZR's options to choose for a line (its index in `labels`), or -1: none for sure — the agent picks it. Only
   * the exact one: a parcel sent to the wrong town is worse than a box left red.
   */
  function pick(key, labels, c) {
    const wants = key === 'commune' ? [...new Set([c.zrCommune, c.commune].map(norm).filter(Boolean).flatMap((w) => [w, ...(COMMUNE_ALIAS[w] ?? [])]))] : [];
    const hits = [];
    labels.forEach((l, i) => {
      if (key === 'wilaya' ? sameWilaya(l, c) : key === 'type' ? typeOf(l) === c.type : wants.includes(norm(l))) hits.push(i);
    });
    if (hits.length === 1) return hits[0];
    if (hits.length > 1 || key !== 'commune' || !wants.length) return -1;
    // ZR spells a commune a bit differently (« Chelghoum Laid » / « Chelghoum Lahd »): the one closest name, only when it
    // is close (a letter or two) and no other name is as close — else the agent picks it
    let best = -1;
    let bestD = Infinity;
    let next = Infinity;
    labels.forEach((l, i) => {
      const n = norm(l);
      if (!n) return;
      const d = Math.min(...wants.map((w) => dist(n, w)));
      if (d < bestD) [best, bestD, next] = [i, d, bestD];
      else if (d < next) next = d;
    });
    // a letter for every 4 (3 at most); and every other name of the list at least 2 letters further
    const room = Math.min(3, Math.ceil(Math.min(...wants.map((w) => w.length)) / 4));
    return best >= 0 && bestD <= room && next >= bestD + 2 ? best : -1;
  }
  /** Communes ZR writes in short (after `norm`): Pilotix's name → ZR's */
  const COMMUNE_ALIAS = Object.freeze({ bordjbouarreridj: ['bbarreridj'], lemsane: ['lemcene'] });
  /** how many letters to change to go from `a` to `b` */
  function dist(a, b) {
    let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
      const cur = [i];
      for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
    return prev[b.length];
  }
  /** Is ZR's commune `s` the order's? (the same names as `pick`) */
  const sameCommune = (s, c) => !!norm(s) && pick('commune', [s], c) === 0;

  globalThis.__pilotixZrForm = Object.freeze({ norm, phoneKey, amount, wilayaCode, sameWilaya, searchWords, typeOf, TYPE_LABEL, da, spaced, lines, pick, sameCommune });
})();
