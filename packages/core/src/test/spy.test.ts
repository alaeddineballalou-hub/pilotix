// AI Spy: competitors' Facebook ads for the shop's products. The library data (from the extension or a paid source)
// becomes grouped creatives with a score, own ads are recognised, stopped ads and followed pages make alerts, Claude's
// reading is parsed, and only admins choose the source and its keys.
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { call, Ctx, Db, fromLibrary } from '../index';
import { cleanRawAd, SPY_PAGE_PIC_MAX } from '@pilotix/shared';
import { builderOf, groupKey, jsonIn, linkExpiry, linkFresh, linkTypeOf, nicheOf, pageRules, pricesIn, RawAd, RawAdSchema, sitePageKey, SpySite, spyScore } from '../modules/spy';
import type { REGISTRY } from '../registry';
import { libraryItems, readSite, robotsAllow, runSpy, wallIn } from '../spy-server';
import { EMAILS, setup } from './harness';
import type { z } from 'zod';

type Reg = typeof REGISTRY;
/** call() with the action's real input and output types */
const c = <N extends keyof Reg>(name: N, ctx: Ctx, input: z.input<Reg[N]['input']>) => call(name, ctx, input) as Promise<Awaited<ReturnType<Reg[N]['run']>>>;

let db: Db;
let admin: Ctx;
let mk: Ctx;
let as: (email: string, server?: Ctx['server']) => Promise<Ctx>;
let pou: number;
let bib: number;

before(async () => {
  const s = await setup(150);
  db = s.db;
  as = s.as;
  admin = await s.as(EMAILS.admin);
  mk = await s.as(EMAILS.marketer);
  pou = Number((await db.query(`SELECT id FROM products WHERE sku = 'PX-POU'`))[0].id);
  bib = Number((await db.query(`SELECT id FROM products WHERE sku = 'PX-BIB'`))[0].id);
});

const item = (id: string, page: string, body: string, over: Record<string, unknown> = {}) => ({
  ad_archive_id: id,
  collation_count: 1,
  collation_id: `c${id}`,
  page_id: `p-${page}`,
  start_date: Math.floor(Date.now() / 1000) - 40 * 86_400,
  is_active: true,
  publisher_platform: ['FACEBOOK', 'INSTAGRAM'],
  snapshot: { page_name: page, body: { text: body }, link_url: 'https://shop.dzbuild.app/p/1', cta_text: 'Order now', images: [{ resized_image_url: 'https://scontent.fbcdn.net/x.jpg' }], videos: [], cards: [] },
  ...over,
});

test('library data → an ad (Facebook page, ScrapeCreators and SearchAPI.io share the shape)', () => {
  const a = fromLibrary(item('1234567890123', 'Shop A', 'عربة أطفال 9800 دج'))!;
  assert.equal(a.id, '1234567890123');
  assert.equal(a.pageName, 'Shop A');
  assert.equal(a.body, 'عربة أطفال 9800 دج');
  assert.equal(a.linkUrl, 'https://shop.dzbuild.app/p/1');
  assert.equal(a.mediaUrl, 'https://scontent.fbcdn.net/x.jpg');
  assert.deepEqual(a.platforms, ['FACEBOOK', 'INSTAGRAM']);
  assert.equal(a.isVideo, false);
  // a dynamic ad's template text is not kept; a video is recognised; ISO dates work
  const v = fromLibrary(item('1234567890124', 'Shop B', '{{product.brand}}', { start_date: '2026-09-01T00:00:00Z', snapshot: { page_name: 'Shop B', body: { text: '{{product.name}}' }, videos: [{ video_sd_url: 'https://v', video_preview_image_url: 'https://p' }], cards: [] } }))!;
  assert.equal(v.body, '');
  assert.equal(v.isVideo, true);
  assert.equal(v.mediaUrl, 'https://p');
  assert.equal(v.startedAt, Math.round(Date.parse('2026-09-01T00:00:00Z') / 1000));
  assert.equal(fromLibrary({ snapshot: {} }), null);
  // a provider's answer: the ads wherever their list is
  const nested = { data: { edges: [{ node: { collated_results: [item('111111', 'A', 'x')] } }, { node: { collated_results: [item('222222', 'B', 'y')] } }] } };
  assert.deepEqual(
    libraryItems(nested).map((x) => x.ad_archive_id),
    ['111111', '222222'],
  );
  assert.equal(libraryItems({ searchResults: [item('333333', 'C', 'z')], searchResultsCount: 58 }).length, 1);
});

test('prices, links and shop builders read from an ad', () => {
  assert.deepEqual(pricesIn('سرير 12900 دج بدل 18000 دج'), { price: 12900, old: 18000 });
  assert.deepEqual(pricesIn('Poussette DZD4,400 livraison'), { price: 4400, old: null });
  assert.deepEqual(pricesIn('🔥 كل هذا بسعر Déstockage: 9,800 دج'), { price: 9800, old: null });
  assert.deepEqual(pricesIn('3 500 دج بدل 4 500 دج + 2 إيطاجار'), { price: 3500, old: 4500 });
  assert.deepEqual(pricesIn('livraison 58 wilayas, 0770 12 34 56'), { price: null, old: null });
  assert.equal(linkTypeOf('https://wa.me/213555', null), 'whatsapp');
  assert.equal(linkTypeOf('https://api.whatsapp.com/send', 'Send WhatsApp message'), 'whatsapp');
  assert.equal(linkTypeOf('https://m.me/shop', null), 'messenger');
  assert.equal(linkTypeOf(null, 'Send message'), 'messenger');
  assert.equal(linkTypeOf('https://instagram.com/x', null), 'instagram');
  assert.equal(linkTypeOf('https://fb.me/x', null), 'page');
  assert.equal(linkTypeOf('https://icosiumkids.dzbuild.app/product/1', 'Order now'), 'site');
  assert.equal(builderOf('https://icosiumkids.dzbuild.app/product/1'), 'DZBuild');
  assert.equal(builderOf('https://metaluxe.a.ayor.ai/x'), 'Ayor');
  assert.equal(builderOf('https://shop.example.dz'), null);
  // same page + same text (spaces, emojis aside) = one creative
  assert.equal(groupKey({ id: '1', pageId: 'p1', pageName: 'A', body: 'Poussette 🔥 9800 DA', title: null }), groupKey({ id: '2', pageId: 'p1', pageName: 'A', body: 'poussette 9800 da', title: null }));
  assert.notEqual(groupKey({ id: '1', pageId: 'p1', pageName: 'A', body: 'Poussette', title: null }), groupKey({ id: '1', pageId: 'p2', pageName: 'B', body: 'Poussette', title: null }));
});

test('the score only uses what the library shows', () => {
  const strong = spyScore({ days: 120, copies: 13, active: true, isVideo: true, placements: 5 }, 3);
  assert.equal(strong.total, 100);
  const fresh = spyScore({ days: 1, copies: 1, active: true, isVideo: false, placements: 1 }, 0);
  assert.ok(fresh.total < 20);
  assert.deepEqual(
    strong.parts.map((p) => p.key),
    ['days', 'copies', 'active', 'video', 'placements', 'others'],
  );
});

test('the demo shop shows competitors, its own ad, a brief and findings', async () => {
  const products = await c('spy.products', mk, {});
  const p = products.find((x) => x.id === pou)!;
  assert.ok(p.ads >= 4);
  assert.equal(p.ownAds, 1);
  const v = await c('spy.view', mk, { productId: pou });
  assert.equal(v.demo, true);
  assert.ok(v.ads.length >= 5);
  assert.ok(v.ads.every((a, i) => i === 0 || v.ads[i - 1].score >= a.score), 'sorted by score');
  assert.ok(v.ads.some((a) => a.own));
  assert.ok(v.ads.every((a) => a.media?.startsWith('data:image/svg+xml')));
  assert.equal(v.ads[0].scoreParts.length, 6);
  assert.ok(v.brief && v.brief.hooks.length === 3);
  assert.ok(v.keywords.length >= 3);
  const f = await c('spy.findings', mk, {});
  const kinds = f.map((x) => x.kind);
  for (const k of ['scaling', 'longest', 'yourBest', 'cheaper', 'newcomer']) assert.ok(kinds.includes(k as any), `finding ${k}`);
  const followed = await c('spy.followed', mk, {});
  assert.equal(followed.pages.length, 2);
  assert.ok(followed.events.length >= 3);
});

test('extension: copies are grouped, own ads recognised, stopped ads and followed pages make alerts', async () => {
  await c('spy.settings.save', admin, { source: 'extension', dailyScan: true, scanHour: 6, ownPages: 'Ma Boutique\nmaboutique.dz', maxPerKeyword: 30, keys: {} });
  const raw = (x: any) => fromLibrary(x) as RawAd;
  const since1 = new Date().toISOString();
  const ads = [
    raw(item('500000001', 'Rival', 'Biberon anti-colique 1500 دج', { collation_count: 3 })),
    raw(item('500000002', 'Rival', 'Biberon anti-colique 1500 دج', { collation_count: 2, start_date: Math.floor(Date.now() / 1000) - 80 * 86_400 })),
    raw(item('500000003', 'Other', 'Biberon 1200 DA', { snapshot: { page_name: 'Other', body: { text: 'Biberon 1200 DA' }, link_url: 'https://m.me/other', cards: [] } })),
    raw(item('500000004', 'Ma Boutique', 'Notre biberon 1450 دج', { snapshot: { page_name: 'Ma Boutique', body: { text: 'Notre biberon 1450 دج' }, link_url: 'https://www.maboutique.dz/p/bib', cards: [] } })),
  ];
  await c('spy.follow', mk, { pageKey: 'p-Other', pageName: 'Other', productId: bib, on: true });
  const r = await c('spy.ingest', mk, { productId: bib, keyword: 'biberon', count: 41, ads });
  // all of them Algerian (DA, دج, maboutique.dz) or saying nothing of their country: none left out
  assert.deepEqual(r, { added: 3, updated: 0, skipped: 0 });
  await c('spy.finish', mk, { productId: bib, since: since1 });
  let v = await c('spy.view', mk, { productId: bib });
  const rival = v.ads.find((a) => a.pageName === 'Rival')!;
  assert.equal(rival.copies, 5);
  assert.equal(rival.adId, '500000002', 'the oldest copy is shown');
  assert.ok(rival.days >= 79);
  assert.equal(rival.price, 1500);
  assert.equal(rival.platform, 'DZBuild');
  assert.equal(v.ads.find((a) => a.pageName === 'Other')!.linkType, 'messenger');
  assert.equal(v.ads.find((a) => a.pageName === 'Ma Boutique')!.own, true);
  assert.equal(v.keywords.find((k) => k.q === 'biberon')!.count, 41);
  assert.ok(v.ads.find((a) => a.pageName === 'Other')!.followed);

  // next search: « Other » is gone (stopped), « Rival » changed nothing
  await new Promise((res) => setTimeout(res, 5));
  const since2 = new Date().toISOString();
  await c('spy.ingest', mk, { productId: bib, keyword: 'biberon', count: 40, ads: [ads[0], ads[1], ads[3]] });
  const fin = await c('spy.finish', mk, { productId: bib, since: since2 });
  assert.equal(fin.stopped, 1);
  v = await c('spy.view', mk, { productId: bib });
  assert.equal(v.ads.find((a) => a.pageName === 'Other')!.active, false);
  const ev = await c('spy.followed', mk, {});
  assert.ok(ev.events.some((e) => e.kind === 'new_ad' && e.page === 'Other'));
  assert.ok(ev.events.some((e) => e.kind === 'stopped' && e.page === 'Other'));

  // « pas pertinente »: out of the list, still in « masquées »
  await c('spy.hide', mk, { productId: bib, gkey: rival.gkey, hidden: true });
  v = await c('spy.view', mk, { productId: bib });
  assert.ok(!v.ads.some((a) => a.gkey === rival.gkey));
  assert.equal((await c('spy.hidden', mk, { productId: bib })).length, 1);
  await c('spy.hide', mk, { productId: bib, gkey: rival.gkey, hidden: false });
});

test('a single shop on its own server: only admins choose the source and its keys; keys never come back', async () => {
  // its own server (no control room); this one has no search tools (a test then says where it happens)
  const own: Ctx['server'] = { courier: async () => null, meta: async () => null, hashPassword: async (p) => p };
  const ad = await as(EMAILS.admin, own);
  const m = await as(EMAILS.marketer, own);
  await assert.rejects(c('spy.settings.save', m, { source: 'searchapi', dailyScan: true, scanHour: 6, ownPages: '', maxPerKeyword: 30, keys: { searchapi: 'k' } }), /Accès refusé/);
  await assert.rejects(c('spy.settings.save', ad, { source: 'pilotix', dailyScan: true, scanHour: 6, ownPages: '', maxPerKeyword: 30, keys: {} }), /serveur de Pilotix/);
  await c('spy.settings.save', ad, { source: 'searchapi', dailyScan: true, scanHour: 6, ownPages: '', maxPerKeyword: 30, keys: { searchapi: 'secret-key-123' } });
  const g = await c('spy.settings.get', m, {});
  assert.equal(g.settings.source, 'searchapi');
  assert.equal(g.keys.searchapi, true);
  assert.equal(g.platform, false);
  assert.equal(g.pilotix, null);
  assert.ok(!JSON.stringify(g).includes('secret-key-123'));
  const t = await c('spy.settings.test', ad, { source: 'searchapi' });
  assert.equal(t.ok, false);
  assert.match(t.message, /serveur/);

  // the browser preview shows a shop of Pilotix's server: « Recherche Pilotix » (its made-up day), no key boxes
  const g2 = await c('spy.settings.get', mk, {});
  assert.equal(g2.settings.source, 'pilotix', 'an own key counts as Pilotix’s search there');
  assert.deepEqual(g2.keys, { scrapecreators: false, searchapi: false });
  assert.equal(g2.platform, true);
  assert.deepEqual(g2.pilotix, { used: 6, max: 20, ready: true });
  const v = await c('spy.view', mk, { productId: pou });
  assert.equal(v.source, 'pilotix');
  assert.equal(v.hasKey, true);
  assert.match((await c('spy.settings.test', admin, { source: 'searchapi' })).message, /Pilotix/);
  await c('spy.settings.save', admin, { source: 'scrapecreators', dailyScan: false, scanHour: 6, ownPages: '', maxPerKeyword: 30, keys: { scrapecreators: 'x-key-123456' } });
  assert.equal((await c('spy.settings.get', ad, {})).keys.scrapecreators, false, 'a key sent from the preview is not kept');

  await c('spy.settings.save', ad, { source: 'extension', dailyScan: true, scanHour: 6, ownPages: '', maxPerKeyword: 30, keys: { searchapi: null } });
  assert.equal((await c('spy.settings.get', ad, {})).keys.searchapi, false);
  await assert.rejects(c('spy.search', m, { productId: pou }), /extension/);
});

test('paid source: the server searches every keyword, stores, reads sites; the daily scan runs once a day', async () => {
  const asked: string[] = [];
  const server: Ctx['server'] = {
    courier: async () => null,
    meta: async () => null,
    hashPassword: async (p) => p,
    spy: async (action, args: any) => {
      if (action === 'search') {
        asked.push(args.query);
        assert.equal(args.key, 'sc-key');
        assert.equal(args.country, 'DZ');
        return { count: 12, ads: [fromLibrary(item(`70000${asked.length}`, `Seller ${args.query}`, `Poussette ${args.query} 11900 دج`))] };
      }
      if (action === 'media') return 'data:image/jpeg;base64,AAAA';
      if (action === 'site') return { checkedAt: new Date().toISOString(), ok: true, platform: 'DZBuild', title: 't', price: 11900, oldPrice: 15000, whatsapp: true, wilayas: 58, stopdesk: true };
      throw new Error(action);
    },
  };
  const a = await as(EMAILS.admin, server);
  await c('spy.settings.save', a, { source: 'scrapecreators', dailyScan: true, scanHour: 0, ownPages: '', maxPerKeyword: 30, keys: { scrapecreators: 'sc-key' } });
  await c('spy.keywords.save', a, { productId: pou, keywords: [{ q: 'poussette', lang: 'fr' }, { q: 'عربة أطفال', lang: 'ar' }] });
  const r = await c('spy.search', a, { productId: pou });
  assert.deepEqual(asked, ['poussette', 'عربة أطفال']);
  assert.equal(r.found, 2);
  const v = await c('spy.view', a, { productId: pou });
  const got = v.ads.find((x) => x.pageName === 'Seller poussette')!;
  assert.equal(got.media, 'data:image/jpeg;base64,AAAA');
  assert.equal(got.site?.oldPrice, 15000);
  assert.equal(got.site?.wilayas, 58);
  assert.equal(v.keywords[0].count, 12);
  // the demo ads were not seen by this search: they stop
  assert.ok(r.stopped >= 5);
  // the hourly job: once a day
  asked.length = 0;
  const s1 = await c('spy.scan', a, {});
  assert.equal(s1.ran, true);
  assert.ok(asked.length >= 2);
  const s2 = await c('spy.scan', a, {});
  assert.deepEqual(s2, { ran: false, why: 'done today' });
  await c('spy.settings.save', a, { source: 'extension', dailyScan: true, scanHour: 6, ownPages: '', maxPerKeyword: 30, keys: {} });
});

test('Claude reads the ads (page AI in the preview); without AI the keywords come from the product name', async () => {
  const plain = await c('spy.keywords.suggest', mk, { productId: bib });
  assert.ok(plain.length >= 2);
  assert.ok(plain.some((k) => k.lang === 'price' && /دج/.test(k.q)));
  assert.deepEqual(await c('spy.analyze', mk, { productId: bib }), { analyzed: 0, demo: true });
  await db.query(`UPDATE spy_ads SET ai = NULL WHERE product_id = $1`, [bib]);
  const pageAi: Ctx['dellalAi'] = async (req) => {
    const list = JSON.parse(String(req.messages[0].content).split('Pubs :\n')[1]);
    const out = list.map((x: any) => ({ id: x.id, relevant: !/Other/.test(x.page), same: true, hook: 'Accroche', angle: 'Angle', offer: 'Offre', keep: 'À garder', weak: 'Faible', price: null }));
    return { content: [{ type: 'text', text: 'Voici :\n```json\n' + JSON.stringify(out) + '\n```' }], stop_reason: 'end_turn' };
  };
  const withAi: Ctx = { ...mk, dellalAi: pageAi };
  const r = await c('spy.analyze', withAi, { productId: bib });
  assert.ok(r.analyzed >= 2);
  const v = await c('spy.view', mk, { productId: bib });
  assert.ok(!v.ads.some((a) => a.pageName === 'Other'), 'not relevant → hidden');
  assert.equal(v.ads.find((a) => a.pageName === 'Rival')!.ai?.hook, 'Accroche');
  assert.deepEqual(jsonIn<number[]>('```json\n[1,2]\n```'), [1, 2]);
  assert.equal(jsonIn('pas de json'), null);
});

test("a competitor's page: builder, price, crossed price, the order form", () => {
  const options = Array.from({ length: 70 }, (_, i) => `<option value="${i}">${i}</option>`).join('');
  const html = `<html><head><title>Poussette 3 en 1</title><script src="https://cdn.shopify.com/s.js"></script></head><body><h1>Poussette</h1><span>9,800.00 DZD</span> <s>13,900.00 DZD</s><select name="wilaya">${options}</select><a href="https://wa.me/213">WhatsApp</a> توصيل إلى المكتب</body></html>`;
  const s = readSite(html, 'https://www.finlandshop.site/poussette', 0);
  assert.equal(s.platform, 'Shopify');
  assert.equal(s.price, 9800);
  assert.equal(s.oldPrice, 13900);
  assert.equal(s.wilayas, 69);
  assert.equal(s.whatsapp, true);
  assert.equal(s.stopdesk, true);
  assert.equal(s.title, 'Poussette 3 en 1');
  const plain = readSite('<html><body>Livraison 58 wilayas — 4950 دج</body></html>', 'https://babyjoydz.net/product/1', 0);
  assert.equal(plain.wilayas, 58);
  assert.equal(plain.price, 4950);
});

test('a site’s « no robots » rule (robots.txt) and the protection walls against robots are read right', () => {
  const txt = ['User-agent: *', 'Disallow: /checkout', 'Disallow: /*?variant=', 'Allow: /products/', 'Disallow: /products/private$', '', '# others', 'User-agent: GPTBot', 'Disallow: /'].join('\n');
  assert.equal(robotsAllow(txt, '/products/chaise'), true);
  assert.equal(robotsAllow(txt, '/checkout/123'), false);
  assert.equal(robotsAllow(txt, '/products/chaise?variant=2'), false, 'the longest rule decides');
  assert.equal(robotsAllow(txt, '/products/private'), false);
  assert.equal(robotsAllow(txt, '/products/private-sale'), true, '« $ » is the end of the address');
  assert.equal(robotsAllow('User-agent: *\nDisallow: /', '/x'), false);
  assert.equal(robotsAllow('User-agent: *\nDisallow:', '/x'), true, '« Disallow: » alone forbids nothing');
  assert.equal(robotsAllow('User-agent: GPTBot\nDisallow: /', '/x'), true, 'another robot’s rule is not Pilotix’s');
  assert.equal(robotsAllow('User-agent: PilotixSpy\nDisallow: /\n\nUser-agent: *\nAllow: /', '/x'), false, 'a rule naming Pilotix comes first');
  assert.equal(robotsAllow('User-agent: Googlebot\nUser-agent: *\nDisallow: /shop/', '/shop/a'), false, 'two robots, one group');
  assert.equal(robotsAllow('User-agent: *\nDisallow: /shop/\nAllow: /shop/', '/shop/a'), true, 'Allow wins a tie');
  assert.equal(robotsAllow('<html><body>Page introuvable</body></html>', '/x'), true, 'a page instead of the file: no rule');
  const h = (o: Record<string, string> = {}) => new Headers(o);
  assert.equal(wallIn(403, h({ server: 'cloudflare' }), '<html>Sorry, you have been blocked</html>'), true);
  assert.equal(wallIn(403, h(), '<title>Attention Required! | Cloudflare</title>'), true);
  assert.equal(wallIn(503, h(), '<title>Just a moment...</title><script src="/cdn-cgi/challenge-platform/h/b/orchestrate/jsch/v1"></script>'), true);
  assert.equal(wallIn(200, h({ 'cf-mitigated': 'challenge' }), ''), true);
  assert.equal(wallIn(200, h(), '<html><head><title>Just a moment...</title></head></html>'), true);
  assert.equal(wallIn(429, h(), ''), true, '« too many visits » is a no too');
  assert.equal(wallIn(404, h(), '<title>Page introuvable</title>'), false);
  assert.equal(wallIn(503, h(), '<title>Maintenance</title>'), false, 'a site in trouble is not a wall');
  assert.equal(wallIn(200, h(), '<title>Chaise haute</title><form><div class="g-recaptcha"></div></form>'), false, 'a shop page with a captcha on its form is read');
  assert.equal(sitePageKey('https://www.Shop.dz/products/chaise/?fbclid=1#top'), 'shop.dz/products/chaise');
  assert.equal(sitePageKey('https://shop.dz/'), 'shop.dz');
  assert.equal(sitePageKey('wa.me/213'), null);
});

test('the server reads a site once: never a page its rule forbids, never past a wall, the reason kept', async () => {
  const real = globalThis.fetch;
  const asked: string[] = [];
  const page = '<html><head><title>Lit parapluie</title></head><body><h1>Lit</h1><span>14 500 دج</span> <s>18 000 دج</s></body></html>';
  const html = (body: string, status = 200, headers: Record<string, string> = {}) => new Response(body, { status, headers: { 'content-type': 'text/html', ...headers } });
  globalThis.fetch = (async (input: any) => {
    const u = String(input);
    asked.push(u);
    if (u === 'https://norobots.spy-test.dz/robots.txt') return new Response('User-agent: *\nDisallow: /products/\nAllow: /products/ok', { status: 200 });
    if (u === 'https://walled.spy-test.dz/robots.txt') return new Response('', { status: 404 });
    if (u.startsWith('https://walled.spy-test.dz/'))
      return html('<html><head><title>Just a moment...</title></head><body><script src="/cdn-cgi/challenge-platform/h/b/orchestrate/jsch/v1"></script></body></html>', 403, { server: 'cloudflare', 'cf-mitigated': 'challenge' });
    if (u === 'https://open.spy-test.dz/robots.txt') return new Response('User-agent: GPTBot\nDisallow: /', { status: 200 });
    if (u.startsWith('https://open.spy-test.dz/') || u === 'https://norobots.spy-test.dz/products/ok') return html(page);
    return new Response('', { status: 500 });
  }) as typeof fetch;
  try {
    const ctx = { now: () => Date.now() } as Ctx;
    const site = (url: string) => runSpy('site', { url }, ctx) as Promise<SpySite>;
    const no = await site('https://norobots.spy-test.dz/products/lit?ref=fb');
    assert.deepEqual([no.ok, no.blocked, no.price], [false, 'robots', null]);
    assert.ok(!asked.some((u) => u.includes('/products/lit')), 'a page the rule forbids is never asked for');
    const ok = await site('https://norobots.spy-test.dz/products/ok');
    assert.deepEqual([ok.ok, ok.price, ok.oldPrice], [true, 14500, 18000]);
    assert.equal(asked.filter((u) => u === 'https://norobots.spy-test.dz/robots.txt').length, 1, 'the rule is read once for the site');
    const wall = await site('https://walled.spy-test.dz/lit');
    assert.deepEqual([wall.ok, wall.blocked], [false, 'wall']);
    assert.equal(asked.filter((u) => u === 'https://walled.spy-test.dz/lit').length, 1, 'one try, nothing to get round it');
    const open = await site('https://open.spy-test.dz/lit');
    assert.deepEqual([open.ok, open.price, open.title], [true, 14500, 'Lit parapluie']);
    const down = await site('https://gone.spy-test.dz/lit');
    assert.deepEqual([down.ok, down.blocked], [false, 'down']);
    assert.ok(!asked.includes('https://gone.spy-test.dz/lit'), 'no answer about the rule: the page waits');
  } finally {
    globalThis.fetch = real;
  }
});

test('sites in a round: a wall is asked once, an earlier reading stays; a price given by a person goes on its page and stays', async () => {
  const cha = Number((await db.query(`SELECT id FROM products WHERE sku = 'PX-CHA'`))[0].id);
  const asked: string[] = [];
  let mode: 'good' | 'robots' = 'good';
  const no = (blocked: 'robots' | 'wall'): SpySite => ({ checkedAt: new Date().toISOString(), ok: false, blocked, platform: null, title: null, price: null, oldPrice: null, whatsapp: false, wilayas: null, stopdesk: false });
  const server: Ctx['server'] = {
    courier: async () => null,
    meta: async () => null,
    hashPassword: async (p) => p,
    spy: async (action, args: any) => {
      if (action === 'media') return null;
      if (action !== 'site') throw new Error(action);
      asked.push(args.url);
      if (String(args.url).includes('walled.')) return no('wall');
      if (mode === 'robots') return no('robots');
      return { checkedAt: new Date().toISOString(), ok: true, platform: 'YouCan', title: 'Chaise', price: 8200, oldPrice: 9900, whatsapp: false, wilayas: 58, stopdesk: true };
    },
  };
  const m = await as(EMAILS.marketer, server);
  const ad = (id: string, page: string, link: string, text: string) => fromLibrary(item(id, page, text, { snapshot: { page_name: page, body: { text }, link_url: link, cards: [] } })) as RawAd;
  const ads = [
    ad('810000001', 'Wall Shop', 'https://walled.shop-test.dz/chaise-a', 'Chaise haute A'),
    ad('810000002', 'Wall Shop', 'https://walled.shop-test.dz/chaise-b', 'Chaise haute B'),
    ad('810000003', 'Open Shop', 'https://www.open.shop-test.dz/products/chaise/?fbclid=1', 'Chaise haute évolutive'),
  ];
  const since = new Date().toISOString();
  await c('spy.ingest', m, { productId: cha, keyword: 'chaise haute', count: 3, ads });
  await c('spy.finish', m, { productId: cha, since });
  assert.equal(asked.filter((u) => u.includes('walled.')).length, 1, 'a walled site is asked once per round');
  let v = await c('spy.view', m, { productId: cha });
  const walled = v.ads.filter((a) => a.pageName === 'Wall Shop');
  assert.equal(walled.length, 2);
  assert.ok(walled.every((a) => a.site?.ok === false && a.site.blocked === 'wall' && a.price === null));
  const open = v.ads.find((a) => a.pageName === 'Open Shop')!;
  assert.deepEqual([open.site?.ok, open.site?.price, open.site?.blocked], [true, 8200, null]);
  assert.ok(open.site?.readAt);

  // a week later the shop forbids robots: last week's reading stays, with its date
  mode = 'robots';
  const week = 8 * 86_400_000;
  const later: Ctx = { ...m, now: () => Date.now() + week };
  const since2 = new Date(Date.now() + week - 1000).toISOString();
  await c('spy.ingest', later, { productId: cha, keyword: 'chaise haute', count: 3, ads });
  await c('spy.finish', later, { productId: cha, since: since2 });
  v = await c('spy.view', later, { productId: cha });
  const open2 = v.ads.find((a) => a.pageName === 'Open Shop')!;
  assert.deepEqual([open2.site?.ok, open2.site?.blocked, open2.site?.price, open2.site?.readAt], [false, 'robots', 8200, open.site?.readAt]);

  // a price typed by hand goes on its page's ads (not on the shop's other page); it is the ad's price when it shows none
  const a = walled.find((x) => x.adId === '810000001')!;
  assert.equal((await c('spy.sitePrice', m, { via: 'hand', productId: cha, gkey: a.gkey, price: 7500, oldPrice: 9000 })).saved, 1);
  v = await c('spy.view', m, { productId: cha });
  let a1 = v.ads.find((x) => x.gkey === a.gkey)!;
  assert.deepEqual([a1.manual?.price, a1.manual?.oldPrice, a1.manual?.via, a1.price, a1.oldPrice], [7500, 9000, 'hand', 7500, 9000]);
  // Chrome: found by the page's address (www, a query, a last « / » or a # change nothing)
  const b = walled.find((x) => x.adId === '810000002')!;
  assert.equal((await c('spy.sitePrice', m, { via: 'chrome', url: 'https://www.walled.shop-test.dz/chaise-b/?utm_source=fb#top', price: 7600 })).saved, 1);
  v = await c('spy.view', m, { productId: cha });
  assert.deepEqual([v.ads.find((x) => x.gkey === b.gkey)!.manual?.via, v.ads.find((x) => x.gkey === b.gkey)!.price], ['chrome', 7600]);
  // another address of the same shop (a redirect): the ad on screen; another shop: nothing
  assert.equal((await c('spy.sitePrice', m, { via: 'chrome', url: 'https://walled.shop-test.dz/p/12345', price: 7700, productId: cha, gkey: a.gkey })).saved, 1);
  assert.equal((await c('spy.sitePrice', m, { via: 'chrome', url: 'https://nowhere-test.dz/chaise', price: 7000, productId: cha, gkey: a.gkey })).saved, 0);
  await assert.rejects(c('spy.sitePrice', m, { via: 'chrome', url: 'pas une adresse', price: 7000 }));

  // the server's next round never overwrites it; taken back by hand
  const later2: Ctx = { ...m, now: () => Date.now() + 2 * week };
  await c('spy.ingest', later2, { productId: cha, keyword: 'chaise haute', count: 3, ads });
  await c('spy.finish', later2, { productId: cha, since: new Date(Date.now() + 2 * week - 1000).toISOString() });
  v = await c('spy.view', later2, { productId: cha });
  a1 = v.ads.find((x) => x.gkey === a.gkey)!;
  assert.deepEqual([a1.manual?.price, a1.manual?.via, a1.site?.blocked], [7700, 'chrome', 'wall']);
  await c('spy.sitePrice', m, { via: 'hand', productId: cha, gkey: a.gkey, price: null });
  v = await c('spy.view', m, { productId: cha });
  assert.equal(v.ads.find((x) => x.gkey === a.gkey)!.manual, null);
});

test('« Lire la page »: the offers, the delivery and the promises of a page read by Chrome go on its ads', async () => {
  // the simple rules (no AI): short lines that name them, French or Arabic
  const r = pageRules('Poussette canne\n11 900 DA\nOffre : 2 achetées = 1 offerte\nالتوصيل مجاني لـ 58 ولاية\nGarantie 1 an\nالدفع عند الاستلام\nAjouter au panier');
  assert.deepEqual(r.offers, ['Offre : 2 achetées = 1 offerte']);
  assert.deepEqual([r.delivery, r.deliveryNote], [0, 'التوصيل مجاني لـ 58 ولاية']);
  assert.deepEqual(r.whyUs, ['Garantie 1 an', 'الدفع عند الاستلام']);
  assert.deepEqual([pageRules('Livraison : 400 DA partout').delivery, pageRules('Rien à dire ici').offers], [400, []]);

  const cha = Number((await db.query(`SELECT id FROM products WHERE sku = 'PX-CHA'`))[0].id);
  const ad = fromLibrary(item('820000001', 'Page Shop', 'Chaise pliante', { snapshot: { page_name: 'Page Shop', body: { text: 'Chaise pliante' }, link_url: 'https://page.shop-test.dz/chaise', cards: [] } })) as RawAd;
  await c('spy.ingest', mk, { productId: cha, keyword: 'chaise pliante', count: 1, ads: [ad] });
  const text = 'Chaise pliante\n8 500 DA\nPromo -20 % ce week-end\nLivraison 500 DA, 48 h\nQualité premium, garantie 2 ans';
  // no AI: the rules; a price and the page together
  const a = await c('spy.sitePrice', mk, { via: 'chrome', url: 'https://page.shop-test.dz/chaise', price: 8500, page: { text } });
  assert.equal(a.saved, 1);
  assert.deepEqual([a.read?.ai, a.read?.delivery, a.read?.offers, a.read?.whyUs], [false, 500, ['Promo -20 % ce week-end'], ['Qualité premium, garantie 2 ans']]);
  let v = await c('spy.view', mk, { productId: cha });
  let x = v.ads.find((y) => y.adId === '820000001')!;
  assert.deepEqual([x.manual?.price, x.pageRead?.delivery, x.pageRead?.deliveryNote], [8500, 500, 'Livraison 500 DA, 48 h']);
  // Claude (here the preview's page AI): its JSON; no price in DA on the page: the price stays
  const pageAi: Ctx['dellalAi'] = async () => ({
    content: [{ type: 'text', text: '{"offers":["Pack 2 chaises : 15 000 DA"],"delivery":0,"deliveryNote":"Gratuite partout","whyUs":["Garantie 2 ans","Inventé ? non"]}' }],
    stop_reason: 'end_turn',
  });
  const b = await c('spy.sitePrice', { ...mk, dellalAi: pageAi }, { via: 'chrome', url: 'https://page.shop-test.dz/chaise/', price: null, page: { text } });
  assert.deepEqual([b.saved, b.read?.ai, b.read?.delivery, b.read?.offers], [1, true, 0, ['Pack 2 chaises : 15 000 DA']]);
  v = await c('spy.view', mk, { productId: cha });
  x = v.ads.find((y) => y.adId === '820000001')!;
  assert.deepEqual([x.manual?.price, x.pageRead?.ai, x.pageRead?.deliveryNote], [8500, true, 'Gratuite partout']);
  // a page of no ad here: nothing read, nothing kept; nothing at all to read: refused
  const none = await c('spy.sitePrice', mk, { via: 'chrome', url: 'https://other-test.dz/x', price: null, page: { text } });
  assert.deepEqual(none, { saved: 0, read: null });
  await assert.rejects(c('spy.sitePrice', mk, { via: 'chrome', url: 'https://page.shop-test.dz/chaise', price: null, page: { text: '  ' } }));
});

test('tags: the AI’s Identique / Ressemble / Pas le même, a person’s choice that stays, the shop’s own tags', async () => {
  const lit = Number((await db.query(`SELECT id FROM products WHERE sku = 'PX-LIT'`))[0].id);
  const ad = (id: string, page: string, text: string) => fromLibrary(item(id, page, text, { snapshot: { page_name: page, body: { text }, link_url: `https://${id}.shop-test.dz/lit`, cards: [] } })) as RawAd;
  await c('spy.ingest', mk, { productId: lit, keyword: 'lit parapluie', count: 3, ads: [ad('830000001', 'Same Shop', 'Lit parapluie A'), ad('830000002', 'Near Shop', 'Lit cododo B'), ad('830000003', 'Other Shop', 'Poussette C')] });
  // the AI reads them: same product, a close one, another product
  const pageAi: Ctx['dellalAi'] = async (req) => {
    const list = JSON.parse(String(req.messages[0].content).split('Pubs :\n')[1]);
    const out = list.map((x: any) => ({ id: x.id, relevant: x.page !== 'Other Shop', same: x.page === 'Same Shop', hook: 'h', angle: 'a', offer: 'o', keep: 'k', weak: 'w', price: null }));
    return { content: [{ type: 'text', text: JSON.stringify(out) }], stop_reason: 'end_turn' };
  };
  const withAi: Ctx = { ...mk, dellalAi: pageAi };
  await c('spy.analyze', withAi, { productId: lit });
  let v = await c('spy.view', mk, { productId: lit });
  const by = (page: string) => v.ads.find((a) => a.pageName === page);
  assert.deepEqual([by('Same Shop')?.tag, by('Same Shop')?.tagBy, by('Near Shop')?.tag], ['same', 'ai', 'like']);
  assert.equal(by('Other Shop'), undefined, 'Pas le même: out of the list');
  // a person changes it: kept, even when the AI reads the ad again
  const near = by('Near Shop')!;
  await c('spy.tag', mk, { productId: lit, gkey: near.gkey, tag: 'same' });
  await db.query(`UPDATE spy_ads SET ai = NULL WHERE product_id = $1`, [lit]);
  await c('spy.analyze', withAi, { productId: lit });
  v = await c('spy.view', mk, { productId: lit });
  assert.deepEqual([by('Near Shop')?.tag, by('Near Shop')?.tagBy, by('Near Shop')?.same], ['same', 'person', true]);
  // the shop's own tags: one on an ad; taken out of the list, the ad gets the AI's again
  const saved = await c('spy.tagsSave', mk, { tags: [{ label: 'Concurrent direct' }, { label: 'concurrent DIRECT' }, { label: 'À copier' }] });
  assert.deepEqual(saved.tags.map((t) => t.label), ['Concurrent direct', 'À copier'], 'the same label once');
  const mine = saved.tags[0].id;
  await c('spy.tag', mk, { productId: lit, gkey: by('Same Shop')!.gkey, tag: mine });
  v = await c('spy.view', mk, { productId: lit });
  assert.deepEqual([by('Same Shop')?.tag, by('Same Shop')?.tagBy], [mine, 'person']);
  await assert.rejects(c('spy.tag', mk, { productId: lit, gkey: by('Same Shop')!.gkey, tag: 't:nope' }), /inconnu/);
  await c('spy.tagsSave', mk, { tags: [{ id: saved.tags[1].id, label: 'À copier' }] });
  v = await c('spy.view', mk, { productId: lit });
  assert.deepEqual([by('Same Shop')?.tag, by('Same Shop')?.tagBy], ['same', 'ai']);
  // Pas le même by hand = « Pas pertinente »; brought back, no tag of a person
  await c('spy.tag', mk, { productId: lit, gkey: near.gkey, tag: 'other' });
  assert.ok((await c('spy.hidden', mk, { productId: lit })).some((a) => a.gkey === near.gkey));
  await c('spy.hide', mk, { productId: lit, gkey: near.gkey, hidden: false });
  v = await c('spy.view', mk, { productId: lit });
  assert.equal(by('Near Shop')?.tagBy, 'ai');
});

test('Facebook’s ad library with the extension: an ad kept from there, with its tag, its page followed', async () => {
  const lit = Number((await db.query(`SELECT id FROM products WHERE sku = 'PX-LIT'`))[0].id);
  const raw = fromLibrary(item('840000001', 'Library Shop', 'Lit parapluie pliant 9900 DA', { page_id: 'p-lib-1', snapshot: { page_name: 'Library Shop', body: { text: 'Lit parapluie pliant 9900 DA' }, link_url: 'https://lib.shop-test.dz/lit', cards: [] } })) as RawAd;
  let info = await c('spy.libraryInfo', mk, { adIds: ['840000001'] });
  assert.ok(info.products.some((p) => p.id === lit));
  assert.deepEqual(info.ads, []);
  const r = await c('spy.libraryAd', mk, { productId: lit, ad: raw, tag: 'like', follow: true });
  assert.deepEqual([r.added, r.tag, r.tagBy, r.followed], [true, 'like', 'person', true]);
  info = await c('spy.libraryInfo', mk, { adIds: ['840000001', '999'] });
  assert.deepEqual(info.ads.map((a) => [a.adId, a.productId, a.tag]), [['840000001', lit, 'like']]);
  assert.ok(info.followed.some((f) => f.key === r.pageKey && f.name === 'Library Shop'));
  assert.equal(info.ads[0].pageKey, r.pageKey);
  const v = await c('spy.view', mk, { productId: lit });
  const a = v.ads.find((x) => x.adId === '840000001')!;
  assert.deepEqual([a.source, a.price, a.followed], ['library', 9900, true]);
  // without a tag and without AI: kept, no tag yet; unfollowed
  const r2 = await c('spy.libraryAd', mk, { productId: lit, ad: { ...raw, id: '840000002', body: 'Autre texte' }, follow: false });
  assert.deepEqual([r2.tag, r2.followed], [null, false]);
});

test('videos: Facebook’s link plays while it works; Pilotix keeps no copy of them (1 Dec 2026)', async () => {
  const now = Date.now();
  const DAY = 86_400_000;
  const hex = (ms: number) => Math.floor(ms / 1000).toString(16).toUpperCase();
  const link = (n: number, until: number) => `https://video.falg1-1.fna.fbcdn.net/v/t42.1790-2/v${n}.mp4?_nc_cat=1&oe=${hex(until)}&oh=00_x`;
  const vid = (id: string, page: string, body: string, sd: string | null) =>
    item(id, page, body, {
      snapshot: { page_name: page, body: { text: body }, link_url: 'https://v.shop-test.dz/p', videos: [{ video_sd_url: sd, video_hd_url: 'https://evil.example/x.mp4', video_preview_image_url: 'https://scontent.fbcdn.net/p.jpg' }], cards: [] },
    });
  // the link: Facebook's servers only, the lighter file first; its « oe » part says when it stops working
  assert.equal(fromLibrary(vid('850000001', 'Vid Shop', 'x', link(1, now + 5 * DAY)))!.videoUrl, link(1, now + 5 * DAY));
  assert.equal(fromLibrary(vid('850000002', 'Vid Shop', 'x', null))!.videoUrl, null);
  assert.equal(linkExpiry(link(1, 1_800_000_000_000)), 1_800_000_000_000);
  assert.equal(linkFresh(link(1, now + 30 * 60_000), null, now), false);
  assert.equal(linkFresh(link(1, now + 2 * 3_600_000), null, now), true);
  assert.equal(linkFresh('https://video.fbcdn.net/v/x.mp4', now - DAY, now), true);
  assert.equal(linkFresh('https://video.fbcdn.net/v/x.mp4', now - 6 * DAY, now), false);

  // found by the extension: Facebook's link plays, no copy yet; an expired link plays nothing
  const lit = Number((await db.query(`SELECT id FROM products WHERE sku = 'PX-LIT'`))[0].id);
  const L = { tagged: link(2, now + 5 * DAY), followed: link(3, now + 5 * DAY), other: link(4, now + 5 * DAY), old: link(5, now - DAY) };
  const ads = [
    fromLibrary(vid('850000011', 'Vid Tagged', 'Lit parapluie vidéo A 9900 DA', L.tagged))!,
    fromLibrary(vid('850000012', 'Vid Followed', 'Lit parapluie vidéo B 9900 DA', L.followed))!,
    fromLibrary(vid('850000013', 'Vid Other', 'Lit parapluie vidéo C 9900 DA', L.other))!,
    fromLibrary(vid('850000014', 'Vid Old', 'Lit parapluie vidéo D 9900 DA', L.old))!,
  ];
  await c('spy.ingest', mk, { productId: lit, keyword: 'lit vidéo', count: 4, ads });
  let v = await c('spy.view', mk, { productId: lit });
  const by = (page: string) => v.ads.find((x) => x.pageName === page)!;
  assert.deepEqual([by('Vid Tagged').video, by('Vid Tagged').videoKept], [L.tagged, false]);
  assert.deepEqual([by('Vid Old').isVideo, by('Vid Old').video], [true, null]);

  // no copies on the server any more (the owner, 1 Dec 2026, his choice 3: « no need to save it on our server »): the job
  // copies nothing, not even a tagged ad's or a followed page's video; they play from Facebook's link while it works
  await c('spy.tag', mk, { productId: lit, gkey: by('Vid Tagged').gkey, tag: 'same' });
  await c('spy.follow', mk, { pageKey: by('Vid Followed').pageKey, pageName: 'Vid Followed', productId: lit, on: true });
  assert.ok((await c('spy.keep', mk, { productId: lit, gkey: by('Vid Other').gkey, on: true })).keptAt);
  const kept: string[] = [];
  const server: Ctx['server'] = {
    courier: async () => null,
    meta: async () => null,
    hashPassword: async (p) => p,
    publicApi: 'https://pilotix.test/api',
    spyVideo: async (_action, a) => {
      kept.push(a.url);
      return { key: 'a'.repeat(24), bytes: 1 };
    },
  };
  const a = await as(EMAILS.admin, server);
  assert.deepEqual(await c('spy.videos', a, {}), { kept: 0, failed: 0 });
  assert.deepEqual(kept, [], 'nothing downloaded');
  v = await c('spy.view', a, { productId: lit });
  assert.deepEqual([by('Vid Tagged').video, by('Vid Tagged').videoKept], [L.tagged, false]);
  assert.deepEqual([by('Vid Followed').video, by('Vid Other').video], [L.followed, L.other]);
  // a copy made before still plays (until the owner decides what to do with the old copies)
  await db.query(`UPDATE spy_ads SET video_copy = $2 WHERE product_id = $1 AND page_name = 'Vid Other'`, [lit, 'b'.repeat(24)]);
  v = await c('spy.view', a, { productId: lit });
  assert.deepEqual([by('Vid Other').video, by('Vid Other').videoKept], [`https://pilotix.test/api/lp/spyvid/${'b'.repeat(24)}.mp4`, true]);
});

test('the demo: its video ads play the demo’s own films; each product keeps its own competitors’ ones', async () => {
  const v = await c('spy.view', mk, { productId: pou });
  const videos = v.ads.filter((a) => a.isVideo && a.source === 'demo');
  assert.ok(videos.length >= 3);
  assert.ok(videos.every((a) => a.video === 'demo://spy-video/pou'));
  // the stroller keeps its competitors Kids Store 213's and Prix Choc Bébé's; Bébé Confort DZ is the travel cot's
  // competitor, not the stroller's: its stroller ads wait in « Tous », not kept
  assert.deepEqual([...new Set(videos.filter((a) => a.videoKept).map((a) => a.pageName))].sort(), ['Kids Store 213', 'Prix Choc Bébé']);
  assert.ok(videos.some((a) => a.pageName === 'Bébé Confort DZ' && !a.videoKept));
  const lit = Number((await db.query(`SELECT id FROM products WHERE sku = 'PX-LIT'`))[0].id);
  const lv = (await c('spy.view', mk, { productId: lit })).ads.filter((a) => a.isVideo && a.source === 'demo');
  assert.deepEqual([...new Set(lv.filter((a) => a.videoKept).map((a) => a.pageName))], ['Bébé Confort DZ']);
});

// AI Spy per product (the owner, 30 Nov 2026: « what I save I save per product, do not mix products with each other, even
// shops »): each product has its own competitors; « Tous » holds the new ads of the other shops, sorted with 4 buttons.
test('per product: each product its own competitors; « Tous » and its 4 buttons; an edited ad is « Modifiée »', async () => {
  const lit = Number((await db.query(`SELECT id FROM products WHERE sku = 'PX-LIT'`))[0].id);
  const how = (r: { comps: { pageName: string; how: string }[] }, page: string) => r.comps.find((x) => x.pageName === page)?.how;
  // the demo: the stroller's competitors are not the travel cot's
  let pc = await c('spy.comps', mk, { productId: pou });
  assert.deepEqual([how(pc, 'Prix Choc Bébé'), how(pc, 'Kids Store 213'), how(pc, 'Bébé Confort DZ')], ['follow', 'same', undefined]);
  let lc = await c('spy.comps', mk, { productId: lit });
  assert.deepEqual([how(lc, 'Bébé Confort DZ'), how(lc, 'Prix Choc Bébé')], ['follow', undefined]);
  // a competitor's tab: his Identiques, his Similaires (not sold by the shop), one saved, the stopped one (earlier
  // searches in these tests may have stopped others)
  const pcb = (await c('spy.view', mk, { productId: pou })).ads.filter((a) => a.pageName === 'Prix Choc Bébé');
  assert.deepEqual(
    [pcb.filter((a) => a.tag === 'same').length, pcb.filter((a) => a.tag === 'like').length, pcb.filter((a) => a.keptAt).length, pcb.find((a) => a.price === 32900)?.active],
    [3, 2, 1, false],
  );
  // « Tous »: the other shops' ads, not the competitors' nor the shop's own; the edited one first
  let t = await c('spy.tous', mk, { productId: pou });
  assert.ok(t.ads.some((a) => a.pageName === 'Douceur Bébé') && t.ads.some((a) => a.pageName === 'Bébé Confort DZ'));
  assert.ok(!t.ads.some((a) => a.own || a.pageName === 'Prix Choc Bébé' || a.pageName === 'Kids Store 213'));
  assert.deepEqual(t.ads[0].changed?.price, { from: 12900, to: 11900 });
  assert.equal(pc.tous, t.ads.length);

  const raw = (id: string, page: string, text: string) =>
    fromLibrary(item(id, page, text, { page_id: `p-${page}`, snapshot: { page_name: page, body: { text }, link_url: `https://${page.toLowerCase()}.shop-test.dz/p`, cards: [] } })) as RawAd;
  await c('spy.ingest', mk, {
    productId: pou,
    keyword: 'poussette',
    count: 6,
    ads: [raw('850000001', 'ShopA', 'Poussette A 9900 دج'), raw('850000002', 'ShopB', 'Poussette B'), raw('850000003', 'ShopC', 'Lit C'), raw('850000004', 'ShopD', 'Trotteur D'), raw('850000005', 'ShopE', 'Jouet E'), raw('850000006', 'ShopE', 'Jouet E2')],
  });
  t = await c('spy.tous', mk, { productId: pou });
  const gk = (page: string) => t.ads.filter((a) => a.pageName === page).map((a) => a.gkey);
  for (const p of ['ShopA', 'ShopB', 'ShopC', 'ShopD', 'ShopE']) assert.ok(gk(p).length, `${p} waits in « Tous »`);
  assert.ok(t.ads.every((a) => a.tagBy !== 'person' && !a.own), 'nobody sorted them yet (the AI’s guess shows)');
  // the 4 buttons (« Pas intéressé » on two ads at once); the ad sent to another product was saved (« Garder ») before
  await c('spy.sort', mk, { productId: pou, gkeys: gk('ShopA'), as: 'same' });
  await c('spy.sort', mk, { productId: pou, gkeys: gk('ShopB'), as: 'like' });
  await c('spy.keep', mk, { productId: pou, gkey: gk('ShopC')[0], on: true });
  const moved = await c('spy.sort', mk, { productId: pou, gkeys: gk('ShopC'), as: 'move', toProductId: lit });
  assert.deepEqual(moved, { sorted: 1, moved: 1 });
  await c('spy.sort', mk, { productId: pou, gkeys: gk('ShopD'), as: 'nohave' });
  assert.deepEqual(await c('spy.sort', mk, { productId: pou, gkeys: gk('ShopE'), as: 'no' }), { sorted: 2, moved: 0 });
  t = await c('spy.tous', mk, { productId: pou });
  assert.ok(!t.ads.some((a) => ['ShopA', 'ShopB', 'ShopC', 'ShopD', 'ShopE'].includes(a.pageName)), 'sorted: out of « Tous »');
  // Identique and Similaire: competitors of the stroller only; Autre produit: of the travel cot only
  pc = await c('spy.comps', mk, { productId: pou });
  lc = await c('spy.comps', mk, { productId: lit });
  assert.deepEqual(['ShopA', 'ShopB', 'ShopC', 'ShopD', 'ShopE'].map((p) => how(pc, p)), ['same', 'like', undefined, undefined, undefined]);
  assert.deepEqual(['ShopA', 'ShopB', 'ShopC'].map((p) => how(lc, p)), [undefined, undefined, 'move']);
  const ad = (v: { ads: { pageName: string; tag: string | null; followed: boolean; sortedAt: string | null }[] }, page: string) => v.ads.find((a) => a.pageName === page);
  const vp = await c('spy.view', mk, { productId: pou });
  assert.deepEqual([ad(vp, 'ShopA')?.tag, ad(vp, 'ShopA')?.followed, !!ad(vp, 'ShopA')?.sortedAt, ad(vp, 'ShopB')?.tag], ['same', true, true, 'like']);
  assert.deepEqual([ad(vp, 'ShopC'), ad(vp, 'ShopD'), ad(vp, 'ShopE')], [undefined, undefined, undefined], 'moved away, on the shop page only, gone');
  const vl = await c('spy.view', mk, { productId: lit });
  assert.deepEqual([ad(vl, 'ShopC')?.tag, ad(vl, 'ShopC')?.followed, ad(vl, 'ShopA')], ['same', true, undefined]);
  assert.ok(vl.ads.find((a) => a.pageName === 'ShopC')?.keptAt, '« Garder » goes with the ad');
  const hidden = await c('spy.hidden', mk, { productId: pou });
  assert.deepEqual([hidden.filter((a) => a.pageName === 'ShopE').length, hidden.some((a) => a.pageName === 'ShopD'), hidden.some((a) => a.pageName === 'ShopC')], [2, false, false]);
  assert.equal(Number((await db.query(`SELECT count(*) AS n FROM spy_shop WHERE page_key = 'p-ShopD'`))[0].n), 1, '« On ne l’a pas »: on its shop’s page');

  // the next search: a « Pas intéressé » ad stays gone even edited, an ad sent to another product does not come back
  // (edited or not); another shop's edited ad is « Modifiée », the same ad
  await c('spy.ingest', mk, {
    productId: pou,
    keyword: 'poussette',
    count: 3,
    ads: [raw('850000005', 'ShopE', 'Jouet E nouveau 2900 دج'), raw('850000007', 'ShopF', 'Poussette F 9900 دج'), raw('850000003', 'ShopC', 'Lit C')],
  });
  await c('spy.ingest', mk, { productId: pou, keyword: 'poussette', count: 2, ads: [raw('850000007', 'ShopF', 'Poussette F, prix cassé 8900 دج'), raw('850000003', 'ShopC', 'Lit C, nouveau')] });
  t = await c('spy.tous', mk, { productId: pou });
  assert.ok(!t.ads.some((a) => a.pageName === 'ShopE'), 'Pas intéressé: gone for good');
  assert.ok(!t.ads.some((a) => a.pageName === 'ShopC'), 'Autre produit: it stays on the other product');
  assert.ok(!(await c('spy.view', mk, { productId: pou })).ads.some((a) => a.pageName === 'ShopC'));
  assert.ok(!(await c('spy.hidden', mk, { productId: pou })).some((a) => a.pageName === 'ShopC'));
  await c('spy.compRemove', mk, { productId: pou, pageKey: 'p-ShopC' });
  assert.ok(!(await c('spy.tous', mk, { productId: pou })).ads.some((a) => a.pageName === 'ShopC'), 'not back with « Retirer »');
  assert.deepEqual(
    (await c('spy.shop', mk, { pageKey: 'p-ShopC' })).ads.map((a) => [a.productId, a.tag]),
    [[lit, 'same']],
    '« Par concurrent »: once, on its new product',
  );
  const f = t.ads.filter((a) => a.pageName === 'ShopF');
  assert.equal(f.length, 1, 'the edited ad is the same ad');
  assert.deepEqual([f[0].changed?.text, f[0].changed?.price, f[0].price], [true, { from: 9900, to: 8900 }, 8900]);
  const plain = t.ads.findIndex((a) => !a.changed);
  assert.ok(plain === -1 || t.ads.indexOf(f[0]) < plain, 'the edited ones first');
  // « Retirer de ce produit »: its ads go back to « Tous »
  await c('spy.compRemove', mk, { productId: pou, pageKey: 'p-ShopA' });
  t = await c('spy.tous', mk, { productId: pou });
  assert.ok(t.ads.some((a) => a.pageName === 'ShopA' && a.tag === null));
  assert.equal(how(await c('spy.comps', mk, { productId: pou }), 'ShopA'), undefined);
  // « Garder »: saved on its product, then taken back; an unknown ad is refused
  assert.ok((await c('spy.keep', mk, { productId: pou, gkey: f[0].gkey, on: true })).keptAt);
  assert.ok((await c('spy.tous', mk, { productId: pou })).ads.find((a) => a.gkey === f[0].gkey)?.keptAt);
  assert.deepEqual(await c('spy.keep', mk, { productId: pou, gkey: f[0].gkey, on: false }), { keptAt: null });
  await assert.rejects(c('spy.keep', mk, { productId: pou, gkey: 'nope#1', on: true }), /introuvable/);
  // a tag put from the ad's detail sorts it too: Identique makes its shop a competitor, the ad leaves « Tous »
  await c('spy.tag', mk, { productId: pou, gkey: f[0].gkey, tag: 'same' });
  assert.equal(how(await c('spy.comps', mk, { productId: pou }), 'ShopF'), 'same');
  assert.ok(!(await c('spy.tous', mk, { productId: pou })).ads.some((a) => a.pageName === 'ShopF'));
  // the alerts of one product only
  const al = await c('spy.followed', mk, { productId: lit });
  assert.ok(al.events.length > 0 && al.events.every((e) => e.productId === lit));
  // what the buttons refuse
  await assert.rejects(c('spy.sort', mk, { productId: pou, gkeys: [f[0].gkey], as: 'move' }), /Choisissez le produit/);
  await assert.rejects(c('spy.sort', mk, { productId: pou, gkeys: [f[0].gkey], as: 'move', toProductId: pou }), /déjà ce produit/);
  await assert.rejects(c('spy.sort', mk, { productId: pou, gkeys: ['nope#1'], as: 'same' }), /introuvable/);
  await assert.rejects(c('spy.follow', mk, { pageKey: 'p-ShopX', pageName: 'ShopX', productId: 999999, on: true }), /Produit introuvable/);
});

test('an edited copy: one copy of two gets a new text → two ads, none « Modifiée » again and again', async () => {
  const ech = Number((await db.query(`SELECT id FROM products WHERE sku = 'PX-ECH'`))[0].id);
  const raw = (id: string, text: string) =>
    fromLibrary(item(id, 'ShopG', text, { page_id: 'p-ShopG', snapshot: { page_name: 'ShopG', body: { text }, link_url: 'https://shopg.shop-test.dz/p', cards: [] } })) as RawAd;
  const g = async () =>
    (await c('spy.tous', mk, { productId: ech })).ads
      .filter((a) => a.pageName === 'ShopG')
      .map((a) => [a.body, [...a.adIds].sort(), !!a.changed?.text] as const)
      .sort((x, y) => x[0].localeCompare(y[0]));
  const search = (b: string) => c('spy.ingest', mk, { productId: ech, keyword: 'écharpe', count: 2, ads: [raw('870000001', 'Écharpe G 3500 دج'), raw('870000002', b)] });
  await search('Écharpe G 3500 دج');
  assert.deepEqual(await g(), [['Écharpe G 3500 دج', ['870000001', '870000002'], false]], 'two copies of one ad: one ad');
  // the shop changes the text of its second copy only: two ads now, each with its own copy; again: nothing changes
  for (const n of [1, 2]) {
    await search('Écharpe G, livraison gratuite 3500 دج');
    assert.deepEqual(
      await g(),
      [
        ['Écharpe G 3500 دج', ['870000001'], false],
        ['Écharpe G, livraison gratuite 3500 دج', ['870000002'], false],
      ],
      `search ${n}`,
    );
  }
  // that copy edited again: that ad is « Modifiée », the other one is not
  await search('Écharpe G, livraison 48h 3500 دج');
  assert.deepEqual(await g(), [
    ['Écharpe G 3500 دج', ['870000001'], false],
    ['Écharpe G, livraison 48h 3500 دج', ['870000002'], true],
  ]);
});

test('« Par concurrent »: each competitor once, all its ads, each product saying how it is sorted', async () => {
  const lit = Number((await db.query(`SELECT id FROM products WHERE sku = 'PX-LIT'`))[0].id);
  const shops = await c('spy.shops', mk, {});
  const pcb = shops.find((s) => s.pageName === 'Prix Choc Bébé')!;
  assert.deepEqual(pcb.products.map((p) => p.id), [pou]);
  assert.ok(pcb.online + pcb.stopped >= 6, 'its stroller ads and its travel cot ad');
  assert.ok(shops.some((s) => s.pageName === 'ShopD' && !s.products.length), '« On ne l’a pas »: on its own page, no product');
  assert.ok(!shops.some((s) => s.pageName === 'Douceur Bébé'), 'a shop only seen in « Tous » is no competitor');
  assert.equal(new Set(shops.map((s) => s.pageKey)).size, shops.length, 'each shop once');
  const ads = (await c('spy.shop', mk, { pageKey: pcb.pageKey })).ads;
  assert.ok(ads.some((a) => a.productId === pou && a.tag === 'same' && a.tagBy === 'person' && a.product === 'Poussette canne pliable'));
  assert.ok(ads.some((a) => a.productId === lit && a.tagBy !== 'person'), 'its travel cot ad, not sorted yet');
  assert.ok(ads.some((a) => !a.active), 'stopped ones too');
  assert.ok(ads.every((a) => !a.own) && new Set(ads.map((a) => a.gkey)).size === ads.length, 'each ad once');
  assert.deepEqual((await c('spy.shop', mk, { pageKey: 'p-ShopD' })).ads.map((a) => a.tag), ['nohave']);
  assert.deepEqual((await c('spy.shop', mk, { pageKey: 'nobody' })).ads, []);
});

test('the AI’s « Autre produit »: one of the shop’s other products, never an unknown one', async () => {
  const ech = Number((await db.query(`SELECT id FROM products WHERE sku = 'PX-ECH'`))[0].id);
  // the demo: the baby carrier ad of « Tous » is the AI's « Autre produit » (the baby wrap)
  const demo = (await c('spy.tous', mk, { productId: pou })).ads.find((a) => a.pageName === 'Mama Store Oran');
  assert.deepEqual([demo?.ai?.other, demo?.tagBy], [ech, 'ai']);
  const raw = (id: string, page: string, text: string) =>
    fromLibrary(item(id, page, text, { page_id: `p-${page}`, snapshot: { page_name: page, body: { text }, link_url: `https://${page.toLowerCase()}.shop-test.dz/p`, cards: [] } })) as RawAd;
  await c('spy.ingest', mk, { productId: pou, keyword: 'poussette ia', count: 2, ads: [raw('860000001', 'ShopWrap', 'Écharpe de portage 3500 دج'), raw('860000002', 'ShopOdd', 'Poussette 9900 دج')] });
  let asked = '';
  const pageAi: Ctx['dellalAi'] = async (req) => {
    asked = String(req.messages[0].content);
    const list = JSON.parse(asked.split('Pubs :\n')[1]);
    const out = list.map((x: any) => ({ id: x.id, relevant: x.page !== 'ShopWrap', same: true, other: x.page === 'ShopWrap' ? ech : x.page === 'ShopOdd' ? 999999 : null, hook: 'A', angle: 'A', offer: 'O', keep: 'K', weak: 'W', price: null }));
    return { content: [{ type: 'text', text: JSON.stringify(out) }], stop_reason: 'end_turn' };
  };
  await c('spy.analyze', { ...mk, dellalAi: pageAi }, { productId: pou });
  assert.ok(asked.includes('Autres produits de la boutique') && asked.includes('Écharpe de portage') && !asked.includes('"nom":"Poussette canne pliable"'));
  const t = (await c('spy.tous', mk, { productId: pou })).ads;
  assert.equal(t.find((a) => a.pageName === 'ShopWrap')?.ai?.other, ech);
  assert.equal(t.find((a) => a.pageName === 'ShopOdd')?.ai?.other, null, 'not one of the shop’s products');
});

test('niches: Pilotix reads a product’s niche from its name; the shop can choose another one', async () => {
  assert.deepEqual(
    ['Poussette canne pliable', 'عربة أطفال', 'Lit parapluie', 'Chaise haute évolutive', 'Tapis d’éveil musical', 'Écharpe de portage', 'Lot de 6 bodies coton', 'Clé USB'].map(nicheOf),
    ['Poussettes', 'Poussettes', 'Sommeil', 'Repas', 'Éveil & jouets', 'Portage & sorties', 'Vêtements', 'Autres'],
  );
  const lit = Number((await db.query(`SELECT id FROM products WHERE sku = 'PX-LIT'`))[0].id);
  const p = (await c('spy.products', mk, {})).find((x) => x.id === lit)!;
  assert.deepEqual([p.niche, p.nicheSet], ['Sommeil', false]);
  const set = await c('spy.niche', mk, { productId: lit, niche: ' Voyage ' });
  assert.deepEqual([set.niche, set.nicheSet], ['Voyage', true]);
  const back = await c('spy.niche', mk, { productId: lit, niche: null });
  assert.deepEqual([back.niche, back.nicheSet], ['Sommeil', false]);
});

test('the library bar: an ad kept on the wrong product changes product (hidden on the old one, its follow goes with it)', async () => {
  const lit = Number((await db.query(`SELECT id FROM products WHERE sku = 'PX-LIT'`))[0].id);
  const text = 'Poussette double sens 15900 DA';
  const raw = fromLibrary(item('880000001', 'Wrong Shop', text, { page_id: 'p-wrong-1', snapshot: { page_name: 'Wrong Shop', body: { text }, link_url: 'https://wrong.shop-test.dz/p', cards: [] } })) as RawAd;
  // kept on the wrong product as « Ressemble », its shop followed (1 Dec 2026: « Pouf bébé ourson » for a poussette)
  const r1 = await c('spy.libraryAd', mk, { productId: lit, ad: raw, tag: 'like', follow: true });
  assert.equal(r1.followed, true);
  assert.ok((await c('spy.comps', mk, { productId: lit })).comps.some((x) => x.pageKey === r1.pageKey));
  // the bar's product menu: the right product, then a tag
  const r2 = await c('spy.libraryAd', mk, { productId: pou, ad: raw, tag: 'same', fromProductId: lit });
  assert.deepEqual([r2.tag, r2.tagBy, r2.moved, r2.followed], ['same', 'person', true, true]);
  const info = await c('spy.libraryInfo', mk, { adIds: ['880000001'] });
  assert.deepEqual(
    info.ads.map((a) => [a.productId, a.tag]),
    [[pou, 'same']],
  );
  // gone from the old product (its list, its competitors), a competitor of the new one, its follow with it
  assert.ok(!(await c('spy.view', mk, { productId: lit })).ads.some((a) => a.adId === '880000001'));
  assert.ok(!(await c('spy.comps', mk, { productId: lit })).comps.some((x) => x.pageKey === r1.pageKey));
  assert.ok((await c('spy.comps', mk, { productId: pou })).comps.some((x) => x.pageKey === r1.pageKey));
  assert.equal((await c('spy.followed', mk, {})).pages.find((p) => p.pageKey === r1.pageKey)?.productId, pou);
  // the old product's next search does not bring it back
  await c('spy.ingest', mk, { productId: lit, keyword: 'lit wrong', count: 1, ads: [raw] });
  assert.ok(!(await c('spy.view', mk, { productId: lit })).ads.some((a) => a.adId === '880000001'));
  // the same product again, or an ad never kept on the old one: simply kept, nothing moved
  const r3 = await c('spy.libraryAd', mk, { productId: pou, ad: raw, tag: 'like', fromProductId: pou });
  assert.deepEqual([r3.tag, r3.moved], ['like', false]);
  const r4 = await c('spy.libraryAd', mk, { productId: pou, ad: { ...raw, id: '880000002', body: 'Autre poussette 9900 DA' }, tag: 'same', fromProductId: lit });
  assert.deepEqual([r4.added, r4.moved], [true, false]);
});

test('the market (Algeria by default): a search leaves out the ads that plainly sell to another country, the lists too', async () => {
  const before = (await c('spy.settings.get', admin, {})).settings;
  assert.equal(before.market, 'DZ');
  const ad = (id: string, page: string, text: string, link: string) =>
    fromLibrary(item(id, page, text, { page_id: `p-${page}`, snapshot: { page_name: page, body: { text }, link_url: link, cards: [] } })) as RawAd;
  const ads = [
    ad('890000001', 'Alger Shop', 'Biberon anti-colique 1900 DA, livraison 58 wilayas', 'https://alger.shop-test.dz/b'),
    ad('890000002', 'Casa Shop', 'Biberon anti-colique 59 DH livraison gratuite', 'https://casa-shop.ma/b'),
    ad('890000003', 'Calme Shop', 'Biberon anti-colique, commandez maintenant', 'https://calme.example.app/b'),
  ];
  const mine = (v: { ads: { pageName: string }[] }) => v.ads.map((a) => a.pageName).filter((n) => ads.some((x) => x.pageName === n)).sort();
  const r = await c('spy.ingest', mk, { productId: bib, keyword: 'biberon marché', count: 3, ads });
  assert.deepEqual([r.added, r.skipped], [2, 1]);
  assert.deepEqual(mine(await c('spy.view', mk, { productId: bib })), ['Alger Shop', 'Calme Shop']);
  // a person keeps the Moroccan ad from Facebook's library itself: they chose it, it is kept
  const kept = await c('spy.libraryAd', mk, { productId: bib, ad: ads[1], tag: 'like' });
  assert.equal(kept.added, true);
  assert.deepEqual(mine(await c('spy.view', mk, { productId: bib })), ['Alger Shop', 'Calme Shop', 'Casa Shop']);
  // the shop chooses Morocco: the Algerian ad is left out of the search and of the lists (nobody sorted it)
  await c('spy.settings.save', admin, { ...before, market: 'MA', keys: {} });
  assert.equal((await c('spy.settings.get', admin, {})).settings.market, 'MA');
  const r2 = await c('spy.ingest', mk, { productId: bib, keyword: 'biberon marché', count: 3, ads });
  assert.equal(r2.skipped, 1);
  assert.deepEqual(mine(await c('spy.view', mk, { productId: bib })), ['Calme Shop', 'Casa Shop']);
  assert.ok(!(await c('spy.tous', mk, { productId: bib })).ads.some((a) => a.pageName === 'Alger Shop'));
  // only a country of the list
  await assert.rejects(c('spy.settings.save', admin, { ...before, market: 'US' as never, keys: {} }));
  await c('spy.settings.save', admin, { ...before, keys: {} });
  assert.deepEqual(mine(await c('spy.view', mk, { productId: bib })), ['Alger Shop', 'Calme Shop', 'Casa Shop']);
});

// The owner, 1 Dec 2026: « can I bring the photos of the profile of the competitors », and their likes next to the name.
test('the competitors’ pages: their profile photo (the extension’s copy, else the server’s) and their likes', async () => {
  const PP = 'https://scontent.falg7-1.fna.fbcdn.net/v/t39.30808-1/pp.jpg?stp=dst-jpg_s60x60&oe=FFFFFFFF';
  const withPage = (id: string, page: string, text: string, snap: Record<string, unknown>) => {
    const x = item(id, page, text);
    return { ...x, snapshot: { ...x.snapshot, ...snap } };
  };
  // the library gives them in each ad's snapshot: only Facebook's own links, a count of 0 is no count
  const a = fromLibrary(withPage('870000001', 'Photo Shop', 'Poussette 12900 دج', { page_like_count: 15200, page_profile_picture_url: PP }))!;
  assert.deepEqual([a.pageLikes, a.pagePicUrl, a.pagePic], [15200, PP, null]);
  const odd = fromLibrary(withPage('870000009', 'Odd', 'x', { page_like_count: 0, page_profile_picture_url: 'https://evil.example/pp.jpg' }))!;
  assert.deepEqual([odd.pageLikes, odd.pagePicUrl], [null, null]);

  // the extension's search: its copy of the photo comes with the first ad of each page
  const JPG = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==';
  const ads: RawAd[] = [
    { ...a, pagePic: JPG },
    fromLibrary(withPage('870000002', 'Photo Shop', 'Poussette double 21900 دج', { page_like_count: 15200, page_profile_picture_url: PP }))!,
    fromLibrary(withPage('870000003', 'Link Only', 'Poussette 9900 دج', { page_like_count: 900, page_profile_picture_url: PP }))!,
    { ...fromLibrary(withPage('870000004', 'Bad Pic', 'Poussette 8900 دج', { page_like_count: 40 }))!, pagePic: 'data:text/html;base64,PHNjcmlwdD4=' },
    fromLibrary(item('870000005', 'No Page Data', 'Poussette 7900 دج'))!,
  ];
  await c('spy.ingest', mk, { productId: pou, keyword: 'poussette photo', count: 5, ads });
  let v = await c('spy.view', mk, { productId: pou });
  assert.deepEqual(v.pages['p-Photo Shop'], { pic: JPG, likes: 15200 });
  assert.deepEqual(v.pages['p-Link Only'], { pic: null, likes: 900 }, 'no server here: the photo waits for a copy');
  assert.deepEqual(v.pages['p-Bad Pic'], { pic: null, likes: 40 }, 'anything but a small picture is never kept');
  assert.equal(v.pages['p-No Page Data'], undefined, 'a page the library said nothing about is left out');
  assert.equal(Object.keys(v.pages).length, new Set(Object.keys(v.pages)).size);

  // the server makes the copy the search did not bring, while Facebook's link works
  const asked: string[] = [];
  const server: Ctx['server'] = {
    courier: async () => null,
    meta: async () => null,
    hashPassword: async (p) => p,
    spy: async (action, args: any) => {
      if (action === 'media') {
        asked.push(String(args.url));
        return String(args.url) === PP ? 'data:image/jpeg;base64,BBBB' : null;
      }
      if (action === 'site') return { checkedAt: new Date().toISOString(), ok: false, blocked: 'down' };
      throw new Error(action);
    },
  };
  const mks = await as(EMAILS.marketer, server);
  await c('spy.finish', mks, { productId: pou, since: new Date(Date.now() - 60_000).toISOString() });
  assert.ok(asked.includes(PP));
  v = await c('spy.view', mk, { productId: pou });
  assert.deepEqual(v.pages['p-Link Only'], { pic: 'data:image/jpeg;base64,BBBB', likes: 900 });
  assert.equal(v.pages['p-Photo Shop'].pic, JPG, 'a fresh copy of the extension is not downloaded again');

  // a later search with no photo keeps the copy; new likes replace the old ones
  await c('spy.ingest', mk, { productId: pou, keyword: 'poussette photo', count: 1, ads: [{ ...ads[1], pageLikes: 15300, pagePicUrl: null }] });
  v = await c('spy.view', mk, { productId: pou });
  assert.deepEqual(v.pages['p-Photo Shop'], { pic: JPG, likes: 15300 });

  // a competitor and a shop carry their own; « Tous » and a shop's ads carry the pages of their ads
  await c('spy.follow', mk, { pageKey: 'p-Photo Shop', pageName: 'Photo Shop', productId: pou, on: true });
  const comp = (await c('spy.comps', mk, { productId: pou })).comps.find((x) => x.pageKey === 'p-Photo Shop')!;
  assert.deepEqual([comp.pic, comp.likes], [JPG, 15300]);
  const shop = (await c('spy.shops', mk, {})).find((x) => x.pageKey === 'p-Photo Shop')!;
  assert.deepEqual([shop.pic, shop.likes], [JPG, 15300]);
  assert.deepEqual((await c('spy.shop', mk, { pageKey: 'p-Photo Shop' })).pages, { 'p-Photo Shop': { pic: JPG, likes: 15300 } });
  const tous = await c('spy.tous', mk, { productId: pou });
  for (const ad of tous.ads) if (tous.pages[ad.pageKey]) assert.ok(tous.pages[ad.pageKey].pic || tous.pages[ad.pageKey].likes);
  assert.equal(tous.pages['p-Link Only']?.likes, 900);

  // the demo's pages have a drawn photo and likes; Baby Shop Sétif has none (its initials)
  const demo = (await c('spy.comps', mk, { productId: pou })).comps.find((x) => x.pageName === 'Prix Choc Bébé')!;
  assert.ok(demo.pic?.startsWith('data:image/svg+xml,'));
  assert.equal(demo.likes, 231000);
  await c('spy.follow', mk, { pageKey: 'p-Photo Shop', pageName: 'Photo Shop', productId: pou, on: false });
});

// Bug found 1 Dec 2026: the page passed the extension's ads to spy.ingest field by field and left out the video's link
// (and the new page likes and photo): ads found by a keyword search never had a video to play, nor a page photo.
test('the extension’s ads reach Pilotix whole: the video’s link, the page’s likes and photo (shared cleanRawAd)', async () => {
  const VID = 'https://video.xx.fbcdn.net/v/t42/clean.mp4?oe=FFFFFFFF';
  const PP = 'https://scontent.xx.fbcdn.net/v/t39/clean-pp.jpg?oe=FFFFFFFF';
  const x = item('890000001', 'Clean Shop', 'Poussette clean 11900 دج', {
    snapshot: { page_name: 'Clean Shop', body: { text: 'Poussette clean 11900 دج' }, videos: [{ video_sd_url: VID, video_preview_image_url: 'https://scontent.fbcdn.net/c.jpg' }], cards: [], page_like_count: 3300, page_profile_picture_url: PP },
  });
  const JPG = 'data:image/jpeg;base64,/9j/CLEAN';
  const fromExt = { ...fromLibrary(x)!, pagePic: JPG };
  const clean = cleanRawAd(fromExt as unknown as Record<string, unknown>)!;
  assert.deepEqual([clean.videoUrl, clean.pageLikes, clean.pagePicUrl, clean.pagePic], [VID, 3300, PP, JPG]);
  assert.ok(RawAdSchema.safeParse(clean).success, 'within spy.ingest’s limits');
  // too big or wrong: left out, never the whole ad refused
  const odd = cleanRawAd({ ...fromExt, videoUrl: `${VID}${'x'.repeat(5000)}`, pageLikes: 0, pagePic: `data:image/jpeg;base64,${'A'.repeat(SPY_PAGE_PIC_MAX)}` })!;
  assert.deepEqual([odd.videoUrl, odd.pageLikes, odd.pagePic], [null, null, null]);
  assert.ok(RawAdSchema.safeParse(odd).success);
  assert.equal(cleanRawAd({ id: 'x' }), null);
  // through spy.ingest: the video plays from Facebook's link, the page has its photo and likes
  await c('spy.ingest', mk, { productId: pou, keyword: 'poussette clean', count: 1, ads: [clean] });
  const v = await c('spy.view', mk, { productId: pou });
  assert.equal(v.ads.find((a) => a.adId === '890000001')?.video, VID);
  assert.deepEqual(v.pages['p-Clean Shop'], { pic: JPG, likes: 3300 });
});

// The owner, 1 Dec 2026: « when I press a profile it automatically shows me all his ads, and I watch the video from
// Pilotix directly, no need to save it on our server ».
test('« Toutes ses pubs »: his ads read now on his page, copies together, where AI Spy has them, nothing written', async () => {
  const page = '777000111222';
  const VID = 'https://video.xx.fbcdn.net/v/t42/live.mp4?oe=FFFFFFFF';
  const raw = (id: string, body: string, over: Record<string, unknown> = {}) => fromLibrary(item(id, 'Live Shop', body, { page_id: page, ...over }))!;
  const known = raw('881000001', 'Poussette live 12900 دج');
  await c('spy.ingest', mk, { productId: pou, keyword: 'poussette live', count: 1, ads: [known] });
  const gkey = (await c('spy.tous', mk, { productId: pou })).ads.find((x) => x.adId === '881000001')!.gkey;
  await c('spy.tag', mk, { productId: pou, gkey, tag: 'same' });
  const count = async () => (await db.query(`SELECT (SELECT count(*) FROM spy_ads) AS ads, (SELECT count(*) FROM spy_page) AS pages, (SELECT count(*) FROM spy_events) AS ev`))[0];
  const before = await count();

  const start = Math.floor(Date.now() / 1000);
  const ads = [
    known,
    raw('881000002', 'Poussette double 21900 دج', { start_date: start - 10 * 86_400 }),
    raw('881000003', 'Poussette double 21900 دج', { start_date: start - 12 * 86_400, collation_count: 2 }),
    raw('881000004', 'Ancienne pub 9900 DA', { is_active: false, start_date: start - 90 * 86_400 }),
    raw('881000005', 'Vidéo poussette 13500 دج', {
      start_date: start - 2 * 86_400,
      snapshot: { page_name: 'Live Shop', body: { text: 'Vidéo poussette 13500 دج' }, link_url: 'https://m.me/liveshop', videos: [{ video_sd_url: VID, video_preview_image_url: 'https://scontent.fbcdn.net/v.jpg' }], cards: [] },
    }),
    fromLibrary(item('881000006', 'Someone Else', 'Pas sa pub 5000 DA', { page_id: '999000111222' }))!,
  ];
  const r = await c('spy.shopLive', mk, { pageKey: page, ads });
  assert.deepEqual(
    r.ads.map((a) => [a.id, a.active]),
    [
      ['881000005', true],
      ['881000002', true],
      ['881000001', true],
      ['881000004', false],
    ],
    'his ads only, running first, the newest first; two copies of one text are one ad',
  );
  const [vid, dbl, kn, old] = r.ads;
  assert.deepEqual([vid.isVideo, vid.video, vid.picture, vid.price, vid.linkType], [true, VID, 'https://scontent.fbcdn.net/v.jpg', 13500, 'messenger']);
  assert.deepEqual([dbl.adIds, dbl.copies, dbl.days, dbl.price], [['881000002', '881000003'], 3, 12, 21900]);
  assert.deepEqual(kn.inSpy, { productId: pou, product: kn.inSpy?.product, gkey, tag: 'same', tagBy: 'person' });
  assert.ok(kn.inSpy?.product);
  assert.deepEqual([dbl.inSpy, old.inSpy, old.price], [null, null, 9900]);
  // nothing kept: no ad, no page, no alert written
  assert.deepEqual(await count(), before);
  // a page known only by its name cannot be read; only people who use AI Spy can ask
  await assert.rejects(c('spy.shopLive', mk, { pageKey: 'n:live shop', ads: [] }));
  await assert.rejects(c('spy.shopLive', await as(EMAILS.conf), { pageKey: page, ads: [] }), /Accès refusé/);
});
