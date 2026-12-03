// The shops' pages and the robots (the owner, 3 Dec 2026: « I don't want any page to give information … it should never
// let someone see it through ads spy tools »; level 3 of 5, « robot wall »). Three locks, each one in one place:
//  - shieldPage: a live page's own text — the price, the offers, the delivery prices, the variants and their stock, the
//    pixel, the WhatsApp number, the description, the photos — travels scrambled, with a new key at every visit, and the
//    browser puts it back at once. A robot that reads the page's text (a spy tool, an AI reader, a price grabber) gets
//    only the product's name and its main photo (the link previews), never the rest.
//  - pageVisitor: the robots that say what they are (search, AI, SEO, archives, scripts) get no page at all.
//  - PAGES_ROBOTS_TXT: the pages' « no robots » sign (Pilotix's own AI Spy follows it: « Site bloqué »).
// The one line never crossed: every visitor gets the same content — a person, Meta's and TikTok's ad checks, the link
// previews. A page shown to an ad check and hidden from the customers (or the reverse) is « cloaking », and Meta closes
// ad accounts for it. The ads' checks read pages without running their JavaScript (Meta's facebookexternalhit does
// not run it), so they get the page plainly, as the server builds it: the same content a phone shows once its script ran
// (found by the independent review, 3 Dec 2026: scrambled, they would have read an empty page).
// What no lock can stop, said plainly: a person (or a program driving a real browser like one) who opens the page sees
// it; a program calling itself one of the ads' checks gets the plain page; the key travels in the page, so someone who
// writes a decoder for Pilotix's pages can read them; and the ad's own picture is public in Meta's Ad Library.

/** The one line about a page that robots and link previews read (its head): never its price, offers or description. */
export const PAGE_DESCRIPTION = 'التوصيل لجميع الولايات والدفع عند الاستلام.';

/**
 * The characters a page's text is scrambled in: printable ASCII but « " », « < » and « \ » (they would need escaping in
 * the page's script), and the whole Arabic block. Anything else (emoji, accents) stays as it is.
 */
const ASCII_SAFE = (() => {
  let s = '';
  for (let c = 0x20; c <= 0x7e; c++) if (c !== 0x22 && c !== 0x3c && c !== 0x5c) s += String.fromCharCode(c);
  return s;
})();
const ARABIC_FROM = 0x600;
const ARABIC_SIZE = 0x100;

/** n numbers 0…n-1 in a new order (Fisher–Yates) */
function shuffled(n: number, rnd: () => number): number[] {
  const a = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** a string for a page's script: JSON's escaping, plus « < » and the two line separators (never a « </script> ») */
const jsString = (s: string) => JSON.stringify(s).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

/**
 * The browser's side: unscramble (the two alphabets say what each character stands for), then the page's settings in
 * window[V] and its body written where this script stands — before the page's own script runs, as if it had always been
 * there. Plain ES5: the oldest phones that run the page run this.
 */
const decoder = (a: string, b: string, s: string, v: string) =>
  `(function(){var a=${jsString(a)},b=${jsString(b)},s=${jsString(s)},S='',m={},i,c,t,o=[],r='';` +
  `for(c=32;c<127;c++)if(c!=34&&c!=60&&c!=92)S+=String.fromCharCode(c);` +
  `for(i=0;i<a.length;i++)m[a.charCodeAt(i)]=S.charCodeAt(i);for(i=0;i<b.length;i++)m[b.charCodeAt(i)]=${ARABIC_FROM}+i;` +
  `for(i=0;i<s.length;i++){c=s.charCodeAt(i);t=m[c];o.push(t===undefined?c:t)}` +
  `for(i=0;i<o.length;i+=4096)r+=String.fromCharCode.apply(null,o.slice(i,i+4096));` +
  `i=r.indexOf('\\n');window.${v}=JSON.parse(r.slice(0,i));document.write(r.slice(i+1))})();`;

/** a live page cut in its parts: head, body, settings (window.__LP / __LG) and the page's own script after them */
function partsOf(html: string): { head: string; body: string; v: string; cfg: string; tail: string } | null {
  const b = html.indexOf('<body>');
  if (b < 0) return null;
  const at = html.indexOf('<script>window.__L', b);
  if (at < 0) return null;
  const m = /^<script>window\.(__L[PG])=/.exec(html.slice(at));
  const end = html.indexOf('</script>', at);
  if (!m || end < 0) return null;
  return { head: html.slice(0, b), body: html.slice(b + 6, at), v: m[1], cfg: html.slice(at + m[0].length, end), tail: html.slice(end + 9) };
}

/**
 * A live landing page or group page (renderLanding / renderGroup, mode « live ») as it leaves the server: the head keeps
 * the title, the main photo and the link previews' tags, with PAGE_DESCRIPTION as their text; the body and the page's
 * settings go scrambled with a key made for this one visit. The page's own script is unchanged and finds everything in
 * place. A page in another shape (its parts not found) is sent as it is: a customer always gets a working page.
 */
export function shieldPage(html: string, rnd: () => number = Math.random): string {
  const p = partsOf(html);
  if (!p) return html;
  const head = p.head.replace(/<meta (name="description"|property="og:description") content="[^"]*">/g, `<meta $1 content="${PAGE_DESCRIPTION}">`);
  const pa = shuffled(ASCII_SAFE.length, rnd);
  const pb = shuffled(ARABIC_SIZE, rnd);
  const map = new Map<number, number>();
  for (let k = 0; k < ASCII_SAFE.length; k++) map.set(ASCII_SAFE.charCodeAt(k), ASCII_SAFE.charCodeAt(pa[k]));
  for (let k = 0; k < ARABIC_SIZE; k++) map.set(ARABIC_FROM + k, ARABIC_FROM + pb[k]);
  const plain = `${p.cfg}\n${p.body}`;
  const out: string[] = [];
  for (let i = 0; i < plain.length; i++) {
    const c = plain.charCodeAt(i);
    out.push(String.fromCharCode(map.get(c) ?? c));
  }
  const a = pa.map((k) => ASCII_SAFE[k]).join('');
  const b = pb.map((k) => String.fromCharCode(ARABIC_FROM + k)).join('');
  return `${head}<body><script>${decoder(a, b, out.join(''), p.v)}</script>${p.tail}`;
}

/** A shielded page as the browser shows it (its body and settings put back), for checks and tests; any other page as it is. */
export function unshieldPage(html: string): string {
  const m = /<body><script>\(function\(\)\{var a=("(?:[^"\\]|\\.)*"),b=("(?:[^"\\]|\\.)*"),s=("(?:[^"\\]|\\.)*"),[\s\S]*?window\.(__L[PG])=JSON\.parse[\s\S]*?\}\)\(\);<\/script>/.exec(html);
  if (!m) return html;
  const [a, b, s] = [m[1], m[2], m[3]].map((x) => JSON.parse(x) as string);
  const back = new Map<number, number>();
  for (let k = 0; k < a.length; k++) back.set(a.charCodeAt(k), ASCII_SAFE.charCodeAt(k));
  for (let k = 0; k < b.length; k++) back.set(b.charCodeAt(k), ARABIC_FROM + k);
  let plain = '';
  for (let i = 0; i < s.length; i++) plain += String.fromCharCode(back.get(s.charCodeAt(i)) ?? s.charCodeAt(i));
  const n = plain.indexOf('\n');
  return `${html.slice(0, m.index)}<body>${plain.slice(n + 1)}<script>window.${m[4]}=${plain.slice(0, n)}</script>${html.slice(m.index + m[0].length)}`;
}

/**
 * The ads platforms' checks, which read a page without running its JavaScript: they get the plain page (« ad »), the
 * content a phone shows once the page's script ran. Meta (facebookexternalhit, Facebot, facebookcatalog,
 * facebookplatform, meta-externalads), Google Ads and Shopping (AdsBot, Mediapartners, Storebot), Microsoft Ads
 * (adidxbot, BingPreview), TikTok / ByteDance, Snapchat, Pinterest. Their in-app browsers, matched too, get that same
 * plain page: it works as before.
 */
const AD_CHECKS =
  /facebookexternalhit|facebot|facebookcatalog|facebookplatform|meta-externalads|adsbot|mediapartners-google|google-adwords|google-display-ads|storebot-google|adidxbot|bingpreview|tiktok|bytedance|bytespider|snapchat|snap url preview|pinterest/i;
/** The link previews of the apps people share links in: they read the head (the name, the main photo), always given. */
const PREVIEWS = /whatsapp|telegrambot|twitterbot|linkedinbot|viber|discordbot|slackbot|skypeuripreview/i;
/**
 * Robots and programs that say what they are, by their own names — never a plain word a phone's name could hold
 * (« Robot », « Ruby », « Spider » phones stay phones): « …bot/ » (Googlebot/2.1, GPTBot/1.2…), search, AI and SEO
 * robots by name, Meta's AI robots (meta-externalagent, meta-externalfetcher, meta-webindexer), archives, and the
 * scripts and HTTP libraries' own names. Never a browser: a browser driven by a program (headless) gets the page, as a
 * person does. (No look-behind in these patterns: this file is in the app's bundle too, and older iPhones refuse the
 * whole bundle over one.)
 */
const DECLARED_ROBOTS =
  /[a-z0-9]bot\/|googlebot|bingbot|yandex|baiduspider|duckduckbot|petalbot|applebot|amazonbot|gptbot|chatgpt-user|oai-searchbot|claudebot|claude-user|claude-searchbot|claude-web|anthropic-ai|perplexitybot|perplexity-user|ccbot|cohere-ai|diffbot|youbot|meta-externalagent|meta-externalfetcher|meta-webindexer|googleother|google-inspectiontool|google-extended|feedfetcher|semrushbot|ahrefsbot|mj12bot|dotbot|dataforseobot|blexbot|serpstatbot|seznambot|sogou|exabot|ia_archiver|archive\.org_bot|screaming frog|sitebulb|spider\/|crawler\/|^python|aiohttp|httpx|^curl\/|^wget\/|go-http-client|^java\/|apache-httpclient|node-fetch|^axios\/|libwww-perl|lwp::|guzzlehttp|postmanruntime|insomnia|httpie|winhttp|scrapy|^ruby|^php\//i;

/**
 * Who asks for a page (the wall in front of the pages, a shop's home and its website): « ad » = an ads platform's check
 * (the plain page); « robot » = a robot that says what it is (no page, a 403); « page » = everyone else, link previews
 * included (the page, its text scrambled). A request without a browser name is a robot. The CUBOT phones are phones.
 */
export function pageVisitor(ua: string | null | undefined): 'ad' | 'page' | 'robot' {
  const u = String(ua ?? '').trim();
  if (!u) return 'robot';
  if (AD_CHECKS.test(u)) return 'ad';
  if (PREVIEWS.test(u)) return 'page';
  return DECLARED_ROBOTS.test(u.replace(/cubot/gi, 'cu-phone')) ? 'robot' : 'page';
}

/** The pages' files Meta and the messengers download (posts, stories, Dellal's photos, product photos, the icon). */
const MEDIA = ['pic', 'vid', 'dp', 'pp', 'hd', 'img', 'icon', 'ph'];

/**
 * The « no robots » sign of the pages' addresses (go.<domain> and every shop's own domain). Robots in general: only the
 * photos and videos Meta fetches stay open (a story's video is refused from a site whose robots.txt closes it). The
 * ads' checks and the link previews (AD_CHECKS, PREVIEWS: the same robots) are named and may read everything.
 */
export const PAGES_ROBOTS_TXT = [
  '# The pages are for the people who come from the ads, not for robots. Photos and videos stay open: Meta downloads them.',
  'User-agent: *',
  ...MEDIA.flatMap((f) => [`Allow: /api/lp/${f}/`, `Allow: /api/s/*/lp/${f}/`]),
  'Disallow: /',
  '',
  '# The ads (Meta, Google Ads, TikTok…) and link previews: they see the same pages as every customer',
  ...[
    'facebookexternalhit', 'Facebot', 'facebookcatalog', 'meta-externalads', 'AdsBot-Google', 'AdsBot-Google-Mobile', 'Mediapartners-Google',
    'Storebot-Google', 'adidxbot', 'BingPreview', 'TikTokSpider', 'Bytespider', 'Snapchat', 'Pinterestbot',
    'WhatsApp', 'TelegramBot', 'Twitterbot', 'LinkedInBot', 'Viber', 'Discordbot', 'Slackbot', 'Slackbot-LinkExpanding', 'SkypeUriPreview',
  ].map((a) => `User-agent: ${a}`),
  'Allow: /',
  '',
].join('\n');
