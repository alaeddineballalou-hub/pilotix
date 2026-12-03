// AI Spy's spy guard (deploy/docker-compose.yml › spyguard): the browser box's only way out, from the server's image
// without its secrets, and never on the server's network. The box's pages reach the public internet through it (port
// 3128: never a private address, ports 80 and 443 only), open only while the spy reader holds its control line (a socket
// file in a folder only these two share) (packages/core/src/spy-browser.ts › startSpyGuard).
//   node apps/server/dist/spyguard.js
import { startSpyGuard, STRICT_GUARD } from '@pilotix/core/dist/spy-browser';

// a page asking again and again for what it may not have: 30 lines a minute at most in the log
let lines = 0;
setInterval(() => {
  if (lines > 30) console.log(`AI Spy guard: ${lines - 30} more refused this minute`);
  lines = 0;
}, 60_000).unref();
const say = (s: string) => {
  if (lines++ < 30) console.log(s.slice(0, 200));
};

// its own rules whatever the environment says (PILOTIX_ALLOW_PRIVATE_URLS never counts here)
startSpyGuard({ control: process.env.SPY_CONTROL || '/run/spyctl/guard.sock', guard: { ...STRICT_GUARD, onRefuse: (what) => say(`AI Spy guard: refused ${what}`) } }).then(
  (g) => console.log(`AI Spy guard: ready (port ${g.guard.port}; shut until the spy reader reads a page)`),
  (e) => {
    console.error(`AI Spy guard: could not start — ${(e as Error).message}`);
    process.exit(1);
  },
);
