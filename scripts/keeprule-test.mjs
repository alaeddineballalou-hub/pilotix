// Check of what a cache (Cloudflare, a browser) may keep of the server's photos and videos (ledger S-02a), on a running
// server filled with the demo shop (seed:demo). LOCAL ONLY: it adds a photo and two small videos to the demo shop.
//   1. a photo or video that is there: kept a year, never asked again (its address changes with it), a video's byte
//      ranges too (Cloudflare and Meta read a video in pieces)
//   2. one that is not there (or not yet: a video still being sent): « 404 », kept by nobody — then, once it is there,
//      the same address gives it at once
//   3. an answer whose route says nothing is kept by nobody; a route's own rule is never touched
//   API=http://localhost:3000/api node scripts/keeprule-test.mjs     (staging: API=http://localhost:3100/api)
const API = (process.env.API || 'http://localhost:3000/api').replace(/\/+$/, '');
if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(`${API}/`)) throw new Error('local server only');
let failed = 0;
const check = (cond, label, extra) => {
  console.log(`${cond ? '✓' : '✗'} ${label}${!cond && extra !== undefined ? ` — ${typeof extra === 'string' ? extra : JSON.stringify(extra).slice(0, 300)}` : ''}`);
  if (!cond) {
    failed++;
    if (process.env.GITHUB_ACTIONS) console.log(`::error title=Keep rule::${label}`);
  }
};
const ask = async (path, opts = {}) => {
  const r = await fetch(API + path, { redirect: 'manual', signal: AbortSignal.timeout(20_000), ...opts });
  const body = Buffer.from(await r.arrayBuffer());
  return { status: r.status, body, cache: r.headers.get('cache-control') ?? '', h: (k) => r.headers.get(k) ?? '' };
};
const show = (r) => `${r.status} « ${r.cache || 'no Cache-Control'} »`;
const YEAR = 'public, max-age=31536000, immutable';
const json = (body, token) => ({ method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });

const login = await ask('/auth/login', json({ email: 'admin@demo.pilotix.dz', password: 'demo-pilotix' }));
const token = JSON.parse(login.body.toString()).token;
check(!!token, 'the demo shop’s administrator logs in', show(login));
if (!token) process.exit(1);
const rpc = async (name, body) => {
  const r = await ask(`/rpc/${name}`, json(body, token));
  if (r.status >= 300) throw new Error(`${name}: ${r.status} ${r.body.toString().slice(0, 200)}`);
  return JSON.parse(r.body.toString());
};
/** the key of a planned post's file is in the address the server gives back */
const pathOf = (url) => new URL(url).pathname.replace(/^.*?(\/(?:s\/[^/]+\/)?lp\/)/, '$1');

// made-up files: only their first bytes look like a JPEG (« /9j/ » in base64) or a WebP
const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(600, 7)]);
const webp = Buffer.concat([Buffer.from('RIFF\x10\x00\x00\x00WEBP', 'latin1'), Buffer.alloc(400, 9)]).toString('base64');

console.log('\nA photo that is there: kept a year');
const img = await rpc('landing.addImage', { w: 960, h: 960, t160: webp, w480: webp, w960: webp });
let r = await ask(`/lp/img/${img.id}/480.webp`);
check(r.status === 200 && r.cache === YEAR && r.body.length > 100, 'a page’s picture', show(r));
r = await ask(`/lp/img/${img.id}/480.webp`, { method: 'HEAD' });
check(r.status === 200 && r.cache === YEAR, 'the same, asked without its body (HEAD)', show(r));
const pic = await rpc('cm.plan.photo', { jpeg: jpeg.toString('base64'), thumb: jpeg.toString('base64'), w: 1080, h: 1080, name: 'keeprule.jpg' });
console.log(`  (cm.plan.photo gives: ${Object.keys(pic).join(', ')})`);
const small = pathOf(pic.thumb ?? pic.url);
const full = small.replace(/-s\.jpg$/, '.jpg');
for (const [p, what] of [[full, 'a planned post’s photo'], [full.replace(/\.jpg$/, '-s.jpg'), 'its small copy']]) {
  r = await ask(p);
  check(r.status === 200 && r.cache === YEAR && r.body.equals(jpeg), what, `${p}: ${show(r)}`);
}

console.log('\nA planned post’s video: « not found » while it is being sent (kept by nobody), then kept a year, whole or in pieces');
for (const [mime, ext] of [['video/mp4', 'mp4'], ['video/quicktime', 'mov']]) {
  const bytes = Buffer.alloc(5000, ext);
  const v = await rpc('cm.plan.videoStart', { mime, size: bytes.length, w: 720, h: 1280, duration: 5, thumb: jpeg.toString('base64'), name: `keeprule.${ext}` });
  const at = `/lp/vid/${v.id}/${v.key}.${ext}`;
  r = await ask(at);
  check(r.status === 404 && r.cache === 'no-store', `.${ext}, not all here yet: 404, kept by nobody`, show(r));
  const put = await ask(`/cm/video/${v.id}/${v.key}?part=0`, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream', Authorization: `Bearer ${token}` }, body: bytes });
  if (put.status >= 300) throw new Error(`cm/video: ${put.status} ${put.body}`);
  await rpc('cm.plan.videoDone', { id: v.id });
  r = await ask(at);
  check(r.status === 200 && r.cache === YEAR && r.body.equals(bytes) && r.h('content-length') === '5000' && r.h('accept-ranges') === 'bytes', `.${ext}, whole: kept a year, its size said`, show(r));
  r = await ask(at, { headers: { Range: 'bytes=100-199' } });
  check(r.status === 206 && r.cache === YEAR && r.h('content-range') === 'bytes 100-199/5000' && r.body.equals(bytes.subarray(100, 200)), `.${ext}, a piece: 206, kept a year`, show(r));
  r = await ask(at, { headers: { Range: 'bytes=9000-' } });
  check(r.status === 416 && r.cache === 'no-store', `.${ext}, a piece after its end: 416, kept by nobody`, show(r));
}

console.log('\nOne that is not there: « 404 », kept by nobody (every door of the photos and videos)');
const K = 'a'.repeat(24);
const doors = [
  '/lp/img/999999999/480.webp', '/lp/img/999999999/meta.jpg', '/lp/img/1/481.webp', '/lp/hd/999999999/480-abc.webp', '/lp/hd/999999999/meta-abc.jpg',
  '/lp/pp/999999999/m-abc.jpg', '/lp/pp/999999999/v1-abc.png', `/lp/vid/999999999/${K}.mp4`, `/lp/vid/999999999/${K}.mov`, `/lp/spyvid/${K}.mp4`,
  `/lp/pic/999999999/${K}.jpg`, `/lp/pic/999999999/${K}-s.jpg`, `/lp/dp/999999999/${K}.jpg`, `/lp/ph/999999999/${K}`,
  '/s/no-such-shop/lp/img/1/480.webp', '/lp/no/such/door.jpg', '/no-such-door.css', '/no-such-door.mp4',
];
const got = await Promise.all(doors.map(async (p) => [p, await ask(p)]));
for (const [p, a] of got) check(a.status === 404 && a.cache === 'no-store', p, show(a));

console.log('\nThe other answers: nothing said = kept by nobody; a route’s own rule stays');
for (const [p, status, cache] of [
  ['/health', 200, 'no-store'],
  ['/legal', 200, 'no-store'],
  ['/lp/geo/16', 200, 'public, max-age=2592000, immutable'],
  ['/lp/icon/abc', 200, 'public, max-age=604800'],
  ['/pages-robots.txt', 200, 'public, max-age=3600'],
  ['/lp/preview-host', 200, 'public, max-age=3600'],
]) {
  r = await ask(p);
  check(r.status === status && r.cache === cache, `${p}: « ${cache} »`, show(r));
}
r = await ask('/rpc/me.get', json({}));
check(r.status === 401 && r.cache === 'no-store', 'an action refused (no login): kept by nobody', show(r));
r = await ask('/rpc/me.get', json({}, token));
check(r.status < 300 && r.cache === 'no-store', 'an action’s answer: kept by nobody', show(r));

console.log(failed ? `\n❌ ${failed} check(s) failed` : '\n✅ photos and videos are kept a year; what is not there is kept by nobody');
process.exit(failed ? 1 : 0);
