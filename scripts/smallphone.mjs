// The small phone and the slow connections of Pilotix's phone measures (ledger P4-05, S-02c), in one place: used by
// scripts/phone-perf.mjs (the app) and scripts/landing-perf.mjs (the landing pages). See docs/phone-perf.md.

// Connections: download / upload in kbit/s, delay (round trip) in ms. « 4G faible »: Lighthouse's slow 4G. « 3G »: an
// ordinary 3G cell far from the town. « 3G lent »: Chrome DevTools' « Slow 3G » numbers (400 kbit/s, 400 ms).
export const NETWORKS = {
  '4g-faible': { down: 1600, up: 750, rtt: 150 },
  '3g': { down: 780, up: 330, rtt: 300 },
  '3g-lent': { down: 400, up: 400, rtt: 400 },
};

/** The connections asked for (NETS, a comma list), or `all`; an unknown name stops the script. */
export function chosenNets(all = Object.keys(NETWORKS)) {
  const nets = (process.env.NETS || all.join(',')).split(',').map((s) => s.trim()).filter(Boolean);
  for (const n of nets) if (!NETWORKS[n]) { console.error(`unknown connection ${n} (${Object.keys(NETWORKS).join(', ')})`); process.exit(2); }
  return nets;
}

export const PHONE = {
  viewport: { width: 360, height: 640 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
  userAgent: 'Mozilla/5.0 (Linux; Android 11; Go Edition) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
  locale: 'fr-FR',
  timezoneId: 'Africa/Algiers',
};

/** Holds a page to a connection and slows its processor `cpu` times; `take()` = the bytes downloaded since the last one. */
export async function slowDown(page, net, cpu) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: net.rtt,
    downloadThroughput: (net.down * 1000) / 8,
    uploadThroughput: (net.up * 1000) / 8,
  });
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpu });
  let bytes = 0;
  cdp.on('Network.loadingFinished', (e) => { bytes += e.encodedDataLength || 0; });
  return { take: () => { const b = bytes; bytes = 0; return b; } };
}

/** The middle value (the lower one of the two when they are even). */
export const med = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor((s.length - 1) / 2)] : NaN; };
