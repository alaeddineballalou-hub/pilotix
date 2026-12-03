// The pages and the robots (the owner, 3 Dec 2026: « I don't want any page to give information … it should never let
// someone see it through ads spy tools »): what a robot reading a live page gets (shieldPage), who is refused
// (pageVisitor), and the « no robots » sign (PAGES_ROBOTS_TXT) as Pilotix's own AI Spy reads it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { landingPrice, PAGE_DESCRIPTION, PAGES_ROBOTS_TXT, pageVisitor, renderGroup, renderLanding, shieldPage, unshieldPage, whatsappNumber, arabicName } from '@pilotix/shared';
import { robotsAllow } from '../spy-server';

const VIEW: any = {
  slug: 'balancoire-simple', title: 'أرجوحة الأطفال', color: '#0f766e', price: 4950, oldPrice: 6900,
  description: 'أرجوحة متينة تتحمل حتى 15 كغ، السعر الخاص 4950 فقط', descImages: {}, variantLabel: 'اللون',
  variants: [{ id: 1, title: 'Rouge', price: 5250, available: 4 }, { id: 2, title: 'Bleu', price: null, out: true }],
  soldOut: false, images: [{ src: 'https://babyjoydz.net/api/lp/pp/26/m-ab12.webp', srcset: '', v: null }],
  fees: { 16: 730, 31: 870 }, shopName: 'Baby Joy', pixelId: '987654321012345', tiktokId: 'CABCDEFGHIJ1234567', productId: 26,
  whatsapp: { number: '0797316287', label: 'واتساب', message: 'سلام' },
};
const live = () =>
  renderLanding(VIEW, { mode: 'live', post: 'https://babyjoydz.net/api/lp/balancoire-simple/order', geo: '/api/lp/geo/', lead: '/api/lp/balancoire-simple/lead', seen: '/api/lp/balancoire-simple/seen', viewId: 'abc123def456gh', challenge: 'k1.r2.0123456789abcdef0123456789abcdef', bits: 10, url: 'https://babyjoydz.net/balancoire-simple' });

/** what a person's browser does with a shielded page: runs its first script, which writes the body and sets the settings */
function browse(html: string) {
  const script = /<body><script>([\s\S]*?)<\/script>/.exec(html)![1];
  let written = '';
  const window: Record<string, unknown> = {};
  vm.runInNewContext(script, { window, document: { write: (s: string) => (written += s) } });
  // the settings as plain data (objects made inside the fake browser have that browser's own prototypes)
  return { written, cfg: JSON.parse(JSON.stringify(window.__LP ?? window.__LG ?? null)) };
}
/** the same « random » key at every run (what a robot could read never depends on luck in these tests) */
function seeded(n: number) {
  return () => {
    n = (n + 0x6d2b79f5) | 0;
    let t = Math.imul(n ^ (n >>> 15), 1 | n);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const WA = whatsappNumber('0797316287');
const RED = arabicName('Rouge');
const bodyOf = (html: string) => html.slice(html.indexOf('<body>') + 6, html.indexOf('<script>window.__L'));
const cfgOf = (html: string) => JSON.parse(/<script>window\.__L[PG]=([\s\S]*?)<\/script>/.exec(html)![1]);

test('a robot reading a live page gets its name and main photo, never its price, offers, delivery prices, pixel, WhatsApp or description', () => {
  const plain = live();
  for (const s of [landingPrice(4950), landingPrice(6900), landingPrice(5250), '987654321012345', WA, '"16":730', RED, 'نفذت الكمية', 'تتحمل حتى 15', 'balancoire-simple/order'])
    assert.ok(plain.includes(s), `the plain page has « ${s} » (else this test checks nothing)`);
  for (const seed of [1, 2, 3]) {
    const out = shieldPage(plain, seeded(seed));
    for (const s of [landingPrice(4950), landingPrice(6900), landingPrice(5250), '4950', '6900', '5250', '987654321012345', 'CABCDEFGHIJ1234567', WA, '"16":730', '"31":870', RED, 'نفذت الكمية', 'تتحمل حتى 15', 'السعر', 'balancoire-simple/order', '<form', 'اطلب الآن'])
      assert.ok(!out.includes(s), `« ${s} » is not readable in the page sent`);
  }
  const out = shieldPage(plain, seeded(4));
  assert.ok(out.includes('<title>أرجوحة الأطفال</title>'), 'the name stays: the tab and the link previews show it');
  assert.ok(out.includes('og:image" content="https://babyjoydz.net/api/lp/pp/26/m-ab12.webp"'), 'the main photo stays for the link previews');
  assert.ok(out.includes(`<meta name="description" content="${PAGE_DESCRIPTION}">`) && out.includes(`<meta property="og:description" content="${PAGE_DESCRIPTION}">`));
  assert.ok(!/<meta name="description" content="(?!التوصيل)/.test(out), 'no other description line');
  assert.equal((out.match(/<script>/g) ?? []).length, 2, 'the unscrambler, then the page’s own script, unchanged');
  assert.ok(out.endsWith('</body></html>'));
});

test('a browser gets back exactly the page it had: the same body where it was, the same settings, before the page’s own script', () => {
  const plain = live();
  const out = shieldPage(plain);
  const b = browse(out);
  assert.equal(b.written, bodyOf(plain));
  assert.deepEqual(b.cfg, cfgOf(plain));
  const page = /<\/script>(<script>[\s\S]*<\/body><\/html>)$/.exec(out)![1];
  assert.ok(plain.endsWith(page), 'the page’s own script follows, as it was');
  // the checks' and tests' own reading gives the same page back
  assert.equal(bodyOf(unshieldPage(out)), bodyOf(plain));
  assert.deepEqual(cfgOf(unshieldPage(out)), cfgOf(plain));
});

test('a new key at every visit; the page stays light; a page in another shape goes as it is', () => {
  const plain = live();
  const [a, b] = [shieldPage(plain), shieldPage(plain)];
  assert.notEqual(a, b, 'two visits never get the same scrambled text');
  assert.equal(browse(a).written, browse(b).written);
  assert.ok(a.length < plain.length * 1.5, `${a.length} vs ${plain.length}`);
  for (const other of ['<html><body>no settings</body></html>', 'not a page', '']) assert.equal(shieldPage(other), other);
  assert.equal(unshieldPage(plain), plain, 'a page that was never shielded reads as it is');
});

test('a group page: its products and their prices are scrambled the same way, its settings back in window.__LG', () => {
  const items = [
    { slug: 'a', title: 'كرسي أطفال', price: 2300, oldPrice: 2900, image: null },
    { slug: 'b', title: 'مقعد سيارة', price: 7950, oldPrice: null, image: null, soldOut: true },
  ];
  const plain = renderGroup({ slug: 'g', title: 'منتجاتنا', subtitle: 'كل شيء للطفل', color: '#0f766e', theme: 'grid', items, shopName: 'Baby Joy', pixelId: '987654321012345' } as any, { mode: 'live', viewId: 'grpview0000001', seen: '/api/lp/g/seen' } as any);
  assert.ok(plain.includes(landingPrice(7950)) && plain.includes('كرسي أطفال'));
  const out = shieldPage(plain, seeded(5));
  for (const s of [landingPrice(2300), landingPrice(2900), landingPrice(7950), '7950', 'كرسي أطفال', 'مقعد سيارة', '987654321012345', 'كل شيء للطفل']) assert.ok(!out.includes(s), s);
  const b = browse(out);
  assert.equal(b.written, bodyOf(plain));
  assert.deepEqual(b.cfg, cfgOf(plain));
});

test('the wall: robots that say what they are get no page; the ads’ checks get the plain page; people and previews the page', () => {
  // the ads platforms' checks read without running the page's script: the plain page (same content, no cloaking)
  const ad = [
    'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
    'facebookexternalhit/1.1;line/13.0.0',
    'meta-externalads/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)',
    'facebookcatalog/1.0',
    'Mozilla/5.0 (compatible; Facebot)',
    'Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/99.0 Mobile Safari/537.36 (compatible; AdsBot-Google-Mobile; +http://www.google.com/mobile/adsbot.html)',
    'Mozilla/5.0 (X11; Linux x86_64; Storebot-Google/1.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
    'Mozilla/5.0 (Linux; Android 5.0) AppleWebKit/537.36 (KHTML, like Gecko) Mobile Safari/537.36 (compatible; TikTokSpider; ttspider-feedback@tiktok.com)',
    'Mozilla/5.0 (Linux; Android 5.0) AppleWebKit/537.36 (KHTML, like Gecko) Mobile Safari/537.36 (compatible; Bytespider; spider-feedback@bytedance.com)',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36 (compatible; Snap URL Preview Service; bot; snapchat; https://developers.snap.com/robots)',
  ];
  const page = [
    'Mozilla/5.0 (Linux; Android 13; SM-A536B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36',
    'Mozilla/5.0 (Linux; Android 12; 2201117TG Build/SKQ1.211103.001; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/440.0.0.31.105;]',
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 307.0.0.34.111',
    'Mozilla/5.0 (Linux; Android 10; CUBOT X30) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/119.0 Mobile Safari/537.36',
    'Mozilla/5.0 (Linux; Android 11; CUBOT_KINGKONG_7 Build/RP1A.200720.011) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/118.0 Mobile Safari/537.36',
    // phones whose names hold a robot's word (the review's own examples): still phones
    'Mozilla/5.0 (Linux; Android 11; Robot-edition X1) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/118.0 Mobile Safari/537.36',
    'Mozilla/5.0 (Linux; Android 12; RUBY PRO) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/118.0 Mobile Safari/537.36',
    'Mozilla/5.0 (Linux; Android 9; SPIDER X; Crawl Edition) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/110.0 Mobile Safari/537.36',
    'Mozilla/5.0 (Linux; Android 10; Python Z2; Scrapbook) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/110.0 Mobile Safari/537.36',
    'Opera/9.80 (Android; Opera Mini/7.6.40234/191.317; U; fr) Presto/2.12.423 Version/12.16',
    'WhatsApp/2.23.20.0 A',
    'TelegramBot (like TwitterBot)',
    'Twitterbot/1.0',
    // a browser driven by a program is how some checks open a page: never refused
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/120.0.0.0 Safari/537.36',
    'Dalvik/2.1.0 (Linux; U; Android 11; M2010J19SG Build/RKQ1.201004.002)',
    'okhttp/4.12.0',
    'node',
  ];
  const robot = [
    '',
    '   ',
    'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
    'Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)',
    'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)',
    'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ChatGPT-User/1.0; +https://openai.com/bot)',
    'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)',
    'Mozilla/5.0 (compatible; PerplexityBot/1.0; +https://perplexity.ai/perplexitybot)',
    'Mozilla/5.0 (Linux; Android 7.0;) AppleWebKit/537.36 (KHTML, like Gecko) Mobile Safari/537.36 (compatible; PetalBot;+https://webmaster.petalsearch.com/site/petalbot)',
    'meta-externalagent/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)',
    'meta-externalfetcher/1.1',
    'meta-webindexer/1.1',
    'Mozilla/5.0 (compatible; AhrefsBot/7.0; +http://ahrefs.com/robot/)',
    'Mozilla/5.0 (compatible; SemrushBot/7~bl; +http://www.semrush.com/bot.html)',
    'Mozilla/5.0 (compatible; Baiduspider/2.0; +http://www.baidu.com/search/spider.html)',
    'Screaming Frog SEO Spider/19.0',
    'CCBot/2.0 (https://commoncrawl.org/faq/)',
    'python-requests/2.31.0',
    'Python-urllib/3.11',
    'curl/8.4.0',
    'Wget/1.21.4',
    'Go-http-client/1.1',
    'axios/1.6.2',
    'node-fetch/1.0 (+https://github.com/bitinn/node-fetch)',
    'Scrapy/2.11.0 (+https://scrapy.org)',
    'Java/17.0.2',
    'PostmanRuntime/7.36.0',
  ];
  for (const ua of ad) assert.equal(pageVisitor(ua), 'ad', ua);
  for (const ua of page) assert.equal(pageVisitor(ua), 'page', ua);
  for (const ua of robot) assert.equal(pageVisitor(ua), 'robot', ua);
  assert.equal(pageVisitor(undefined), 'robot');
});

test('the « no robots » sign: Pilotix’s own AI Spy (and every polite robot) stops at the pages; Meta’s photos and the ads’ checks stay open', () => {
  for (const path of ['/balancoire-simple', '/baby-joy-dz/balancoire-simple', '/', '/llms.txt', '/api/lp/balancoire-simple', '/api/s/baby-joy-dz/lp/balancoire-simple', '/api/lp/balancoire-simple/order', '/api/lp/geo/16'])
    assert.equal(robotsAllow(PAGES_ROBOTS_TXT, path), false, `AI Spy: ${path}`);
  for (const path of ['/api/lp/pic/12/a.jpg', '/api/lp/vid/3/b.mp4', '/api/lp/dp/7/c.jpg', '/api/lp/pp/26/m-ab12.webp', '/api/lp/hd/9/480-x.webp', '/api/s/baby-joy-dz/lp/vid/3/b.mp4', '/api/s/baby-joy-dz/lp/icon/3'])
    assert.equal(robotsAllow(PAGES_ROBOTS_TXT, path), true, `photos and videos: ${path}`);
  // every robot the wall lets through is named in the sign (a polite one never stops at it)
  for (const agent of ['facebookexternalhit', 'facebot', 'facebookcatalog', 'meta-externalads', 'adsbot-google', 'storebot-google', 'tiktokspider', 'bytespider', 'snapchat', 'pinterestbot', 'whatsapp', 'telegrambot', 'twitterbot', 'linkedinbot', 'discordbot', 'slackbot', 'skypeuripreview', 'viber'])
    for (const path of ['/balancoire-simple', '/baby-joy-dz/balancoire-simple', '/api/lp/pic/12/a.jpg'])
      assert.equal(robotsAllow(PAGES_ROBOTS_TXT, path, agent), true, `${agent}: ${path}`);
  assert.equal(robotsAllow(PAGES_ROBOTS_TXT, '/balancoire-simple', 'gptbot'), false);
});
