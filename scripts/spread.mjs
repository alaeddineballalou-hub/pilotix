#!/usr/bin/env node
// One address in front of 2+ copies of the website (ledger S-05d), for local staging and the tests: each request goes to
// the next copy, in turn. The live server's sharing is Caddy's (S-01); this one is for a computer without it.
//
//   PORT=3100 COPIES=3101,3102 node scripts/spread.mjs        (scripts/staging-local.sh --two starts it)
//
// A copy that refuses the connection got nothing of the request: the next one is asked. A connection cut in the middle
// answers 502 and is never sent again by itself (the copy may have done the work: AGENTS.md §3.7). Live updates: a
// websocket stays on its copy. Socket.IO's « polling » needs one copy per screen (S-01) and is not shared here.
import { createServer, request } from 'node:http';
import { connect } from 'node:net';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const HOST = '127.0.0.1';

export function openSpread({ port, copies }) {
  const live = new Set();
  /** given: requests each copy took; cut: answers lost in the middle; next: which copy the next request is for */
  const state = { next: 0, given: Object.fromEntries(copies.map((c) => [c, 0])), cut: 0 };
  const turn = () => {
    const first = state.next++ % copies.length;
    return copies.map((_, i) => copies[(first + i) % copies.length]);
  };
  const box = createServer((req, res) => {
    const parts = [];
    req.on('error', () => res.destroy());
    req.on('data', (d) => parts.push(d));
    req.on('end', () => {
      const body = Buffer.concat(parts);
      const { 'transfer-encoding': _chunks, ...headers } = req.headers;
      if (body.length) headers['content-length'] = String(body.length);
      const order = turn();
      const ask = (i) => {
        if (i >= order.length) {
          res.writeHead(502, { 'content-type': 'application/json' });
          return res.end('{"message":"no copy of the website answers"}');
        }
        const p = request({ host: HOST, port: order[i], path: req.url, method: req.method, headers, agent: false }, (r) => {
          state.given[order[i]]++;
          res.writeHead(r.statusCode, r.headers);
          r.on('error', () => res.destroy());
          r.pipe(res);
        });
        p.on('error', (e) => {
          if (e.code === 'ECONNREFUSED') return ask(i + 1);
          state.cut++;
          if (res.headersSent) return res.destroy();
          res.writeHead(502, { 'content-type': 'application/json' });
          res.end('{"message":"the copy stopped before its answer"}');
        });
        p.end(body);
      };
      ask(0);
    });
  });
  box.on('upgrade', (req, sock, head) => {
    live.add(sock);
    let up = null;
    sock.on('error', () => up?.destroy());
    sock.on('close', () => (live.delete(sock), up?.destroy()));
    const order = turn();
    const ask = (i) => {
      if (i >= order.length || sock.destroyed) return sock.destroy();
      let open = false;
      up = connect(order[i], HOST, () => {
        open = true;
        const lines = [];
        for (let k = 0; k < req.rawHeaders.length; k += 2) lines.push(`${req.rawHeaders[k]}: ${req.rawHeaders[k + 1]}`);
        up.write(`${req.method} ${req.url} HTTP/1.1\r\n${lines.join('\r\n')}\r\n\r\n`);
        if (head?.length) up.write(head);
        sock.pipe(up).pipe(sock);
      });
      up.on('error', () => (open ? sock.destroy() : ask(i + 1)));
    };
    ask(0);
  });
  /** closes it and what still hangs on it (server.close() waits for websockets forever) */
  const stop = () => {
    for (const s of live) s.destroy();
    box.closeAllConnections();
    box.close();
  };
  return new Promise((ok, ko) => box.once('error', ko).listen(port, () => ok({ state, stop })));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const copies = (process.env.COPIES || '').split(',').map(Number).filter(Boolean);
  if (!copies.length) throw new Error('COPIES=3101,3102: the ports of the copies');
  const s = await openSpread({ port: Number(process.env.PORT || 3100), copies });
  console.log(`shared between the copies on ports ${copies.join(', ')}`);
  let said = '';
  setInterval(() => {
    const now = JSON.stringify({ given: s.state.given, cut: s.state.cut });
    if (now !== said) console.log((said = now));
  }, 5000);
}
