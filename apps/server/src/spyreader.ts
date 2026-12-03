// AI Spy's spy reader (deploy/docker-compose.yml › spyreader): reads a competitor's page with the browser box for the
// server, from the server's image without its secrets, and never on the server's network. The server asks through a
// socket file (/run/spy/reader.sock, a folder only these two share, read only for the server) and gets the page's HTML
// back; during each read it holds the spy guard's control line, which opens the box's only way out
// (packages/core/src/spy-browser.ts › startSpyReader).
//   node apps/server/dist/spyreader.js
import { startSpyReader } from '@pilotix/core/dist/spy-browser';

startSpyReader({
  socket: process.env.SPY_READER_SOCKET || '/run/spy/reader.sock',
  box: process.env.SPY_BOX || 'ws://spybrowser:3000/spy',
  guardUrl: process.env.SPY_GUARD_URL || 'http://spyguard:3128',
  control: process.env.SPY_CONTROL || '/run/spyctl/guard.sock',
}).then(
  () => console.log('AI Spy reader: ready'),
  (e) => {
    console.error(`AI Spy reader: could not start — ${(e as Error).message}`);
    process.exit(1);
  },
);
