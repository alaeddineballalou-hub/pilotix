// Pictures of the critical screens (ledger P0-09), taken from the demo build so they show no real data.
//   git fetch --depth 1 origin artifact-build && mkdir -p /tmp/demo && git archive FETCH_HEAD | tar -x -C /tmp/demo
//   (cd /tmp/demo && python3 -m http.server 8812) &   then   node scripts/baseline-screens.cjs [http://localhost:8812]
// Writes docs/baseline-screens/<name>.png (computer 1440x900, phone 390x844). Compare later pictures with these.
const { chromium } = require('playwright');
const path = require('path');
const BASE = process.argv[2] || 'http://localhost:8812';
const OUT = path.join(__dirname, '..', 'docs', 'baseline-screens');
// [file name, demo account, page]: the screens each team lives in all day
const SHOTS = [
  ['accueil-vendeur', 'vendeur', 'accueil'],
  ['commandes-tout-admin', 'admin', 'commandes--tout'],
  ['confirmation-attente-samira', 'samira', 'confirmation--attente'],
  ['suivi-alertes-nadia', 'nadia', 'suivi--alertes'],
  ['depot-preparer-karim', 'karim', 'depot--preparer'],
  ['dashboard-karim', 'karim', 'dashboard'],
  ['depot-dispatchees-karim', 'karim', 'depot--dispatchees'],
  ['depot-retours-karim', 'karim', 'depot--retours'],
  ['produits-admin', 'admin', 'produits'],
  ['livraison-admin', 'admin', 'livraison--api'],
  ['caisse-admin', 'admin', 'caisse'],
  ['sav-tickets-manager', 'manager1', 'sav--tickets'],
  ['accueil-manager-yacine', 'yacine', 'accueil'],
];
const PHONE = ['confirmation-attente-samira', 'suivi-alertes-nadia', 'depot-preparer-karim'];

(async () => {
  const browser = await chromium.launch();
  const take = async (name, account, page, size, suffix) => {
    const ctx = await browser.newContext({ viewport: size, deviceScaleFactor: 1, locale: 'fr-FR', timezoneId: 'Africa/Algiers' });
    const p = await ctx.newPage();
    await p.goto(`${BASE}/#essayer-${account}---${page}`);
    await p.waitForFunction(() => !document.body.innerText.includes('Chargement'), null, { timeout: 90_000 }).catch(() => {});
    await p.waitForTimeout(2500);
    await p.screenshot({ path: path.join(OUT, `${name}${suffix}.png`) });
    console.log(`${name}${suffix}: ${p.url().split('#')[1] ?? ''}`);
    await ctx.close();
  };
  for (const [name, account, page] of SHOTS) await take(name, account, page, { width: 1440, height: 900 }, '');
  for (const [name, account, page] of SHOTS.filter((s) => PHONE.includes(s[0]))) await take(name, account, page, { width: 390, height: 844 }, '-phone');
  await browser.close();
})();
