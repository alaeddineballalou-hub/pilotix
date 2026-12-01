// AI Spy's market (owner, 1 Dec 2026: « spy only the Algerian market, skip the ads that do not target Algeria »): the
// countries an ad plainly sells to, read from what it shows:
//  - the currency of its prices (« 3500 دج », « 199 DH », « 39 € », « 45 DT »…);
//  - its site's country ending (.dz, .ma, .tn…);
//  - a phone number written with its country code (+213…, 00212…, wa.me/216…);
//  - Algeria's own words (58 / 69 wilayas, « جميع الولايات », stop desk, Yalidine, ZR Express…).
// A search leaves out an ad that shows only other countries. An ad that shows nothing of the kind is kept: Facebook's
// library was searched in the market's country, and a guess would hide real competitors. Never a country's name alone
// (« huile d'argan du Maroc », « made in France » are said in Algerian ads too), never a local phone number (Algeria's
// and Morocco's mobiles both start 05/06/07).
import type { SpyMarket } from '@pilotix/shared';

/** A country an ad can point to: the markets, and a few close ones that are never a market here ('EU': the euro). */
export type AdCountry = SpyMarket | 'LY' | 'MR' | 'EU';

// a price: « 3500 », « 3 500 », « 12,900 », « 39.90 »
const NUM = String.raw`\d{1,3}(?:[\s.,  ]\d{3})+(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?`;
// no letter or digit right after (Arabic too): « DA » but not « DAte », « دج » but not « دجاج »
const END = String.raw`(?![\p{L}\p{N}])`;
const START = String.raw`(?<![\p{L}\p{N}])`;

/** currencies written after a price (and, for codes and €, before it), and the countries each one means */
const CURRENCIES: [string, AdCountry[]][] = [
  [String.raw`دج|د\.ج|دينار جزائري|DZD|DA|Da|da`, ['DZ']],
  [String.raw`درهم مغربي|DH|Dh|dh|Dhs|DHS|dhs|MAD|dirhams?|Dirhams?`, ['MA']],
  [String.raw`درهم إماراتي|درهم اماراتي|AED|د\.إ`, ['AE']],
  [String.raw`درهم`, ['MA', 'AE']],
  [String.raw`دينار تونسي|د\.ت|DT|TND|dinars? tunisiens?`, ['TN']],
  [String.raw`دينار ليبي|د\.ل|LYD`, ['LY']],
  [String.raw`جنيه|ج\.م|EGP|L\.E|LE`, ['EG']],
  [String.raw`ريال سعودي|ر\.س|SAR|SR`, ['SA']],
  [String.raw`أوقية|اوقية|MRU|ouguiyas?`, ['MR']],
  [String.raw`€|EUR|euros?|Euros?`, ['EU']],
];
const CURRENCY_RES = CURRENCIES.map(([cur, countries]) => ({
  after: new RegExp(String.raw`(?:${NUM})\s*(?:${cur})${END}`, 'gu'),
  // only codes and € come before a price (« € 39 », « MAD 199 », « DZD 4400 »)
  before: new RegExp(String.raw`${START}(?:${cur})\s*(?:${NUM})`, 'gu'),
  countries,
}));
const BEFORE_OK = /^(€|EUR|DZD|دج|MAD|TND|EGP|SAR|AED|LYD|MRU)/;

/** a site's country ending */
const TLD: Record<string, AdCountry> = { dz: 'DZ', ma: 'MA', tn: 'TN', eg: 'EG', sa: 'SA', ae: 'AE', fr: 'FR', ly: 'LY', mr: 'MR', be: 'EU', de: 'EU', es: 'EU', it: 'EU' };
const DOMAIN_RE = /(?:^|[^\p{L}\p{N}@.-])((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+([a-z]{2,6}))(?=$|[^\p{L}\p{N}-])/giu;

/** a phone number with its country code: the code, and how many digits follow it */
const PHONES: [string, RegExp, AdCountry][] = [
  ['213', /^213[2-7]\d{7,8}$/, 'DZ'],
  ['212', /^212[5-8]\d{8}$/, 'MA'],
  ['216', /^216[2-9]\d{7}$/, 'TN'],
  ['218', /^218[2-9]\d{7,8}$/, 'LY'],
  ['222', /^222[2-4]\d{7}$/, 'MR'],
  ['20', /^201[0125]\d{8}$/, 'EG'],
  ['966', /^9665\d{8}$/, 'SA'],
  ['971', /^9715\d{8}$/, 'AE'],
  ['33', /^33[1-9]\d{8}$/, 'FR'],
];
// « +213 5 55 12 34 56 », « 00212-6… » in the text; « wa.me/2135… », « phone=2126… » in a link
const PHONE_TEXT_RE = /(?:\+|(?<!\d)00)\s?(\d[\d\s.\-()]{6,18}\d)/g;
const PHONE_LINK_RE = /(?:wa\.me\/|phone=|tel:\+?)(\d{8,15})/gi;

/** Algeria's own words: the wilayas, the stop desk, its delivery companies, its name */
const DZ_WORDS = new RegExp(
  [
    String.raw`${START}(?:58|69|48)\s*(?:ولاية|ولايه|wilayas?|Wilayas?|WILAYAS?)${END}`,
    String.raw`(?:ولاية|wilayas?)\s*(?:58|69)${END}`,
    String.raw`(?:جميع|كل|كامل|لكل|لجميع|لكامل)\s+(?:ال)?ولايات`,
    String.raw`(?:toutes les|tout les|les)\s+(?:58|69)?\s*wilayas?`,
    String.raw`stop\s?-?desk|ستوب\s?ديسك|سطوب\s?ديسك`,
    String.raw`yalidine|ياليدين|zr\s?express|maystro|noest|ecotrack|guepex|procolis`,
    String.raw`الجزائر|الجزاير|alg[ée]rie|algeria`,
    String.raw`${START}dz${END}`,
  ].join('|'),
  'iu',
);

export interface MarketText {
  body?: string | null;
  title?: string | null;
  linkUrl?: string | null;
  pageName?: string | null;
}

/** The countries an ad plainly sells to (none: it does not say). */
export function adCountries(a: MarketText): Set<AdCountry> {
  const out = new Set<AdCountry>();
  const text = `${a.body ?? ''}\n${a.title ?? ''}`.replace(/[‎‏؜]/g, '');
  for (const c of CURRENCY_RES) {
    c.after.lastIndex = 0;
    c.before.lastIndex = 0;
    if (c.after.test(text)) for (const k of c.countries) out.add(k);
    for (const m of text.matchAll(c.before)) if (BEFORE_OK.test(m[0])) for (const k of c.countries) out.add(k);
  }
  const links = `${a.linkUrl ?? ''} ${text}`;
  for (const m of links.matchAll(DOMAIN_RE)) {
    const host = m[1].toLowerCase();
    // Facebook's, Instagram's and WhatsApp's own addresses say nothing of the shop's country
    if (/(^|\.)(facebook|fb|instagram|whatsapp|messenger)\./.test(host)) continue;
    const k = TLD[m[2].toLowerCase()];
    if (k) out.add(k);
  }
  const phones = [...text.matchAll(PHONE_TEXT_RE)].map((m) => m[1]).concat([...links.matchAll(PHONE_LINK_RE)].map((m) => m[1]));
  for (const p of phones) {
    const d = p.replace(/\D/g, '');
    for (const [code, re, k] of PHONES) if (d.startsWith(code) && re.test(d)) out.add(k);
  }
  if (DZ_WORDS.test(`${text}\n${a.pageName ?? ''}`)) out.add('DZ');
  return out;
}

/**
 * The ad plainly sells to other countries, never to this market: left out of a search. An ad that says nothing of its
 * country, or names the market among others, stays.
 */
export function outsideMarket(a: MarketText, market: SpyMarket): boolean {
  const c = adCountries(a);
  if (!c.size) return false;
  if (c.has(market) || (market === 'FR' && c.has('EU'))) return false;
  return true;
}
