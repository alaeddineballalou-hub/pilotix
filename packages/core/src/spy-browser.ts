// AI Spy reads a competitor's page as a browser shows it — SERVER ONLY (the owner, 3 Dec 2026: « make my ad spy tool
// open the website of a concurant »). spy-server.ts › site asks for it only when the page's own text gives no price (a
// page its JavaScript builds), with the same rules as its plain read: the site's « no robots » sign is followed before
// anything is opened, a wall against robots is a no (never got round: no hiding that it is a program, no captcha
// solving), one try, one page at a time, 30 s at most; photos, videos and fonts are never asked for.
// A competitor's page runs its own code in that browser. Everything the browser asks for goes through the guard below,
// which reaches the public internet only (publicfetch.ts's rule: never the server's own network, its database, its
// services, the cloud's metadata address; every IP a name gives is checked, and the connection goes to the IP checked,
// so a name cannot change its address in between). Loopback is never left out of the guard (Chrome's own exception).
// Where the browser is (SPY_BROWSER):
//  - unix:/run/spy/reader.sock — the live server's way (deploy/docker-compose.yml, owner's yes 3 Dec 2026 « OKK »;
//    reviewed by another AI model the same day): the server shares no network with any part of it. It asks the spy
//    reader through a socket file (a shared folder, read only for the server) and gets the page's HTML back, checked
//    and cut to size. The spy reader (startSpyReader, no secrets) drives Playwright's browser server, which runs in its
//    own box (spybrowser) on a network with no way out and no address of the server's machine. The box's pages go out
//    through the spy guard (startSpyGuard, no secrets, not on the server's network), open only while the reader holds
//    its control line (a second socket file, shared by these two only);
//  - ws://… — a Playwright browser server: the spy reader's own way (and the tests');
//  - a path (/usr/bin/google-chrome) — a Chrome / Chromium of this machine, started for each read with a guard of its
//    own: development and the tests only; refused on a production server (its pages would run next to its secrets).
import { lookup } from 'node:dns/promises';
import { chmod, lstat, rm } from 'node:fs/promises';
import { createServer, request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { connect, createServer as createNetServer, isIP, isIPv4, type Socket } from 'node:net';
import { privateAddress, publicAddressAllowed } from './publicfetch';

export interface GuardOptions {
  /** a name's IPs (default: the DNS) */
  resolve?: (host: string) => Promise<string[]>;
  /** may the browser reach this IP, asked for under this name (default: the public internet only) */
  allow?: (ip: string, host: string) => boolean;
  /** the ports a page may reach (default: 80 and 443; any with PILOTIX_ALLOW_PRIVATE_URLS=1, a development server) */
  ports?: number[] | null;
  /** is the road open now (default: always); the spy guard opens it only while the spy reader reads a page */
  open?: () => boolean;
  /** told each refusal (« host:port »): the spy guard's log */
  onRefuse?: (what: string) => void;
  /** where the guard listens (default: 127.0.0.1, a free port) */
  host?: string;
  port?: number;
}

export interface Guard {
  /** the guard's address for a browser of this machine */
  url: string;
  port: number;
  /** what a page asked for and was refused (« host:port »): its tries at the server's own network (the last ones) */
  refused: string[];
  /** ends every connection open through the guard now (the read is over) */
  cut(): void;
  close(): Promise<void>;
}

/** The spy guard's own rules, whatever this machine's settings say: the public internet only, the web's ports only. */
export const STRICT_GUARD: Pick<GuardOptions, 'allow' | 'ports'> = { allow: (ip) => !privateAddress(ip), ports: [80, 443] };

const dnsIps = async (host: string) => (await lookup(host, { all: true })).map((r) => r.address);

type Rules = { resolve: (host: string) => Promise<string[]>; allow: (ip: string, host: string) => boolean; ports: number[] | null; open: () => boolean };

/** host:port → the checked IP to connect to; null = refused (the road shut, a port not allowed, no IP, or one IP that is not allowed) */
async function target(host: string, port: number, o: Rules): Promise<string | null> {
  if (!o.open()) return null;
  if (!Number.isInteger(port) || port < 1 || port > 65535 || (o.ports && !o.ports.includes(port))) return null;
  const h = host.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '');
  if (!h) return null;
  const ips = isIP(h) ? [h] : await o.resolve(h).catch(() => [] as string[]);
  // every IP the name gives must be allowed: a name that points both outside and inside is refused
  if (!ips.length || !ips.every((ip) => o.allow(ip, h))) return null;
  // the road may have shut while the name was looked up; an IPv4 first (the boxes' networks have no IPv6)
  return o.open() ? (ips.find((ip) => isIPv4(ip)) ?? ips[0]) : null;
}

/** The guard: an HTTP proxy for the browser that only connects where target() allows, to the IP it checked. */
export async function startGuard(opts: GuardOptions = {}): Promise<Guard> {
  const dev = process.env.PILOTIX_ALLOW_PRIVATE_URLS === '1';
  const o: Rules = {
    resolve: opts.resolve ?? dnsIps,
    allow: opts.allow ?? ((ip) => publicAddressAllowed(ip)),
    ports: opts.ports !== undefined ? opts.ports : dev ? null : [80, 443],
    open: opts.open ?? (() => true),
  };
  const refused: string[] = [];
  const refuse = (what: string) => {
    // a page asking again and again: only the last ones are kept
    if (refused.length >= 1000) refused.splice(0, 500);
    refused.push(what);
    opts.onRefuse?.(what);
  };
  // the connections open now through the guard: cut() ends them when the read is over
  const open = new Set<Socket>();
  const keep = (s: Socket) => {
    open.add(s);
    s.once('close', () => open.delete(s));
  };
  const server = createServer(async (req, res) => {
    // plain http asked through the guard: the whole address is in the request line
    let u: URL;
    try {
      u = new URL(req.url ?? '');
    } catch {
      res.writeHead(400).end();
      return;
    }
    const port = Number(u.port || 80);
    const ip = u.protocol === 'http:' ? await target(u.hostname, port, o) : null;
    if (!ip) {
      refuse(`${u.hostname}:${port}`);
      res.writeHead(403).end();
      return;
    }
    const headers: IncomingHttpHeaders = { ...req.headers, host: u.host };
    delete headers['proxy-connection'];
    delete headers['proxy-authorization'];
    // a connection of its own for each request (never one kept open for another address)
    const up = httpRequest({ host: ip, port, method: req.method, path: `${u.pathname}${u.search}`, headers, timeout: 20_000, agent: false }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    });
    up.once('socket', keep);
    up.on('timeout', () => up.destroy());
    up.on('error', () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    req.pipe(up);
  });
  server.on('connection', keep);
  // https and wss: a tunnel to the checked IP; the browser's own encryption goes through it untouched
  server.on('connect', async (req, client: Socket, head: Buffer) => {
    client.on('error', () => undefined);
    const m = /^\[?([^\]]+?)\]?:(\d{1,5})$/.exec(req.url ?? '');
    const ip = m ? await target(m[1], Number(m[2]), o) : null;
    if (!m || !ip) {
      refuse(req.url ?? '');
      client.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      return;
    }
    const up = connect({ host: ip, port: Number(m[2]) });
    keep(up);
    up.setTimeout(30_000, () => up.destroy());
    up.on('error', () => client.destroy());
    up.on('close', () => client.destroy());
    client.on('close', () => up.destroy());
    up.on('connect', () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head?.length) up.write(head);
      up.pipe(client);
      client.pipe(up);
    });
  });
  await new Promise<void>((ok, ko) => {
    server.once('error', ko);
    server.listen(opts.port ?? 0, opts.host ?? '127.0.0.1', () => ok());
  });
  const port = (server.address() as { port: number }).port;
  const cut = () => {
    for (const s of open) s.destroy();
    open.clear();
  };
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    refused,
    cut,
    close: () =>
      new Promise<void>((done) => {
        cut();
        server.close(() => done());
      }),
  };
}

/** A read longer than this is cut everywhere (a read takes about 30 s at most: its own limits below). */
const READ_MAX_MS = 90_000;

/** a Unix socket for this process, at `path` (an old one left there is replaced), for this user only */
async function listenAt(server: { listen(path: string, cb: () => void): unknown; once(e: 'error', cb: (e: Error) => void): unknown }, path: string) {
  await rm(path, { force: true });
  await new Promise<void>((ok, ko) => {
    server.once('error', ko);
    server.listen(path, () => ok());
  });
  await chmod(path, 0o600);
}

export interface SpyGuardOptions {
  /** the control line's socket file: a read is going on while a connection to it is open (the spy reader's) */
  control: string;
  /** where the guard listens (default 0.0.0.0:3128) */
  guardHost?: string;
  guardPort?: number;
  /** the guard's rules (default STRICT_GUARD; tests: a made-up name for a page of this machine) */
  guard?: Omit<GuardOptions, 'open' | 'host' | 'port'>;
}

export interface SpyGuard {
  guard: Guard;
  /** reads going on now (control lines open) */
  reading(): number;
  close(): Promise<void>;
}

/**
 * The spy guard (deploy/docker-compose.yml › spyguard, apps/server/src/spyguard.ts): the browser box's only way out,
 * open only while a read holds a control line (a socket file only the spy reader can reach, never the box); when the
 * last read ends, every connection still open through the guard is cut.
 */
export async function startSpyGuard(o: SpyGuardOptions): Promise<SpyGuard> {
  let reading = 0;
  const guard = await startGuard({ ...STRICT_GUARD, ...o.guard, open: () => reading > 0, host: o.guardHost ?? '0.0.0.0', port: o.guardPort ?? 3128 });
  const control = createNetServer((c) => {
    reading++;
    let done = false;
    const end = () => {
      if (done) return;
      done = true;
      clearTimeout(cap);
      c.destroy();
      // the last read is over: the box's road out shuts, and what it still has open through the guard is cut
      if (--reading === 0) guard.cut();
    };
    const cap = setTimeout(end, READ_MAX_MS + 30_000);
    c.on('error', end);
    c.on('end', end);
    c.on('close', end);
    c.resume();
  });
  await listenAt(control, o.control);
  return {
    guard,
    reading: () => reading,
    close: async () => {
      await new Promise<void>((done) => control.close(() => done()));
      await guard.close();
    },
  };
}

export interface SpyReaderOptions {
  /** the socket file the server asks through (/run/spy/reader.sock) */
  socket: string;
  /** the browser box: ws://spybrowser:3000/spy */
  box: string;
  /** the spy guard, for the box's pages: http://spyguard:3128 */
  guardUrl: string;
  /** the spy guard's control line (/run/spyctl/guard.sock): held during each read */
  control: string;
}

/** a control line to the spy guard: its road out is open until the line is closed */
const controlLine = (path: string) =>
  new Promise<() => void>((ok, ko) => {
    const s = connect(path);
    s.once('connect', () => {
      s.removeListener('error', ko);
      s.on('error', () => undefined);
      ok(() => s.destroy());
    });
    s.once('error', ko);
  });

/**
 * The spy reader (deploy/docker-compose.yml › spyreader, apps/server/src/spyreader.ts): reads a page with the browser
 * box for the server, which asks through a socket file (POST /read {url, userAgent, timeoutMs}) and gets the page back
 * as JSON. No secrets; never on the server's network; its own memory cap (a huge page, or a broken box, costs it, not
 * the server).
 */
export async function startSpyReader(o: SpyReaderOptions): Promise<{ close(): Promise<void> }> {
  const inTurn = lineOfReads();
  const server = createServer((req, res) => {
    if (req.method !== 'POST' || req.url !== '/read') {
      res.writeHead(404).end();
      return;
    }
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (d: string) => {
      body += d;
      if (body.length > 8192) req.destroy();
    });
    req.on('end', () =>
      void answer().catch(() => {
        // whatever went wrong, the reader keeps running and says so
        if (!res.headersSent) res.writeHead(500);
        res.end();
      }),
    );
    async function answer() {
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(body);
      } catch {
        /* nothing usable */
      }
      // « null », a number, a list: not a question (reviewed 3 Dec 2026: « null » stopped the reader)
      const ask = (parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}) as { url?: unknown; userAgent?: unknown; timeoutMs?: unknown };
      const url = typeof ask.url === 'string' && ask.url.length <= 4096 && /^https?:\/\//i.test(ask.url) ? ask.url : null;
      if (!url) {
        res.writeHead(400).end();
        return;
      }
      const shown = await inTurn(() =>
        readWithin(url, o.box, {
          guardUrl: o.guardUrl,
          hold: () => controlLine(o.control),
          userAgent: typeof ask.userAgent === 'string' ? ask.userAgent.slice(0, 400) : undefined,
          timeoutMs: typeof ask.timeoutMs === 'number' ? Math.min(Math.max(ask.timeoutMs, 1000), 30_000) : undefined,
        }),
      );
      if (!shown) {
        res.writeHead(502).end();
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(shown));
    }
  });
  await listenAt(server, o.socket);
  return { close: () => new Promise<void>((done) => server.close(() => done())) };
}

export interface ShownPage {
  html: string;
  status: number;
  /** the page's address once loaded (after its redirects) */
  url: string;
  headers: Record<string, string>;
  /** what the page asked for and the guard refused (« host:port »); the spy guard keeps it in its log instead */
  refused: string[];
}

export interface BrowserOptions {
  /** where the browser is: unix:… (the spy reader), ws://… (a Playwright browser server) or a path (Chrome here); default SPY_BROWSER */
  browser?: string;
  /** the guard's rules, for a browser of this machine (tests) */
  guard?: GuardOptions;
  /** the guard a browser server's pages go out through (default SPY_GUARD_URL) */
  guardUrl?: string;
  /** called as the read starts (its turn come); what it gives back is called once the read is over (the spy reader's control line) */
  hold?: () => Promise<() => void>;
  userAgent?: string;
  /** the page's load, at most (default 20 s); the whole read gets 10 s more */
  timeoutMs?: number;
}

const where = (o: BrowserOptions) => (o.browser ?? process.env.SPY_BROWSER ?? '').trim();
/** a browser of this machine runs the pages next to the server's secrets: never on a production server */
const usable = (w: string) => !!w && (/^(unix:|wss?:\/\/)/.test(w) || process.env.NODE_ENV !== 'production');

/** Is a browser set up for AI Spy? */
export const browserOn = (o: BrowserOptions = {}) => usable(where(o));

const MAX_WAITING = 3;
/** one page at a time; a few more may wait their turn, the others get no browser read this time */
function lineOfReads() {
  let line: Promise<unknown> = Promise.resolve();
  let waiting = 0;
  return (job: () => Promise<ShownPage | null>): Promise<ShownPage | null> => {
    if (waiting >= MAX_WAITING) return Promise.resolve(null);
    waiting++;
    const run = line
      .then(job)
      .catch(() => null)
      .finally(() => {
        waiting--;
      });
    line = run;
    return run;
  };
}
// the server's line (showPage); each spy reader has its own (another process on the live server)
const serverLine = lineOfReads();

/** one read, never more than READ_MAX_MS whatever happens to the browser */
function readWithin(url: string, w: string, o: BrowserOptions): Promise<ShownPage | null> {
  let late: NodeJS.Timeout | undefined;
  const read = w.startsWith('unix:') ? askReader(w.slice(5), url, o) : readOnce(url, w, o);
  return Promise.race([read, new Promise<null>((done) => (late = setTimeout(() => done(null), READ_MAX_MS)))]).finally(() => clearTimeout(late));
}

/** The page as a browser shows it once its JavaScript ran; null: no browser, too many reads waiting, or it failed. */
export function showPage(url: string, o: BrowserOptions = {}): Promise<ShownPage | null> {
  const w = where(o);
  if (!usable(w)) return Promise.resolve(null);
  return serverLine(() => readWithin(url, w, o));
}

/** what the spy reader answered, checked and cut to size: it comes from where a competitor's page ran */
function shownFrom(raw: string, asked: string): ShownPage | null {
  let v: Record<string, unknown>;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!v || typeof v !== 'object' || typeof v.html !== 'string') return null;
  const status = typeof v.status === 'number' && Number.isInteger(v.status) && v.status >= 0 && v.status < 1000 ? v.status : 0;
  const url = typeof v.url === 'string' && v.url.length <= 4096 && /^https?:\/\//i.test(v.url) ? v.url : asked;
  const headers: Record<string, string> = {};
  if (v.headers && typeof v.headers === 'object' && !Array.isArray(v.headers))
    for (const [k, h] of Object.entries(v.headers as Record<string, unknown>).slice(0, 100)) if (typeof h === 'string' && k.length <= 100) headers[k.toLowerCase()] = h.slice(0, 4096);
  const refused = Array.isArray(v.refused) ? v.refused.filter((r): r is string => typeof r === 'string').slice(0, 200).map((r) => r.slice(0, 300)) : [];
  return { html: v.html.slice(0, 1_500_000), status, url, headers, refused };
}

/** The server's side: ask the spy reader through its socket file (never a link or a file left in its place). */
async function askReader(path: string, url: string, o: BrowserOptions): Promise<ShownPage | null> {
  const st = await lstat(path).catch(() => null);
  if (!st?.isSocket()) return null;
  const body = JSON.stringify({ url, userAgent: o.userAgent, timeoutMs: o.timeoutMs });
  const raw = await new Promise<string | null>((done) => {
    let over = false;
    const finish = (v: string | null) => {
      if (over) return;
      over = true;
      done(v);
    };
    const req = httpRequest({ socketPath: path, method: 'POST', path: '/read', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }, timeout: READ_MAX_MS }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        finish(null);
        return;
      }
      const parts: Buffer[] = [];
      let size = 0;
      res.on('data', (d: Buffer) => {
        size += d.length;
        // the page is cut at 1.5 MB by the reader: much more is not an answer of the reader's
        if (size > 4_000_000) {
          req.destroy();
          finish(null);
        } else parts.push(d);
      });
      res.on('end', () => finish(Buffer.concat(parts).toString('utf8')));
      res.on('error', () => finish(null));
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => finish(null));
    req.end(body);
  });
  return raw === null ? null : shownFrom(raw, url);
}

/**
 * Chrome's own roads around a proxy: QUIC and WebRTC's direct UDP, closed (its names are looked up by the guard, never by
 * Chrome). No « --disable-features » here: it would replace Playwright's own list, and Chrome would wake its Google
 * services again (seen on GitHub's runners, 3 Dec 2026: www.google.com, gstatic, clients2 through the guard).
 * The box cannot be given these (Playwright's server refuses a client's own Chrome options): there, its network has no
 * road at all for them.
 */
const START_MS = 45_000;
const CLOSED_ROADS = ['--disable-quic', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp', '--webrtc-ip-handling-policy=disable_non_proxied_udp'];

async function readOnce(url: string, w: string, o: BrowserOptions): Promise<ShownPage | null> {
  const { chromium } = await import('playwright-core');
  const remote = /^wss?:\/\//.test(w);
  // a browser of this machine: a guard of its own for this read; a browser server: the spy guard. Closed whatever
  // happens (3 Dec 2026: a Chrome too slow to start left its guard open, and the tests' process never ended)
  const guard = remote ? null : await startGuard(o.guard);
  let release: (() => void) | undefined;
  try {
    const server = guard ? guard.url : (o.guardUrl ?? process.env.SPY_GUARD_URL ?? '').trim();
    if (!server) return null;
    release = await o.hold?.();
    // « <-loopback> »: the page's calls to 127.0.0.1 / localhost go through the guard too (Chrome leaves them out by itself)
    const proxy = { server, bypass: '<-loopback>' };
    // a first start on a busy machine is slow (GitHub's runners, 3 Dec 2026: over 15 s): 45 s to start or connect
    const browser = guard
      ? await chromium.launch({ executablePath: w, headless: true, args: CLOSED_ROADS, proxy, timeout: START_MS })
      : await chromium.connect(w, { timeout: START_MS, headers: { 'x-playwright-launch-options': JSON.stringify({ headless: true, timeout: START_MS }) } });
    const pageTime = o.timeoutMs ?? 20_000;
    const stop = setTimeout(() => void browser.close().catch(() => undefined), pageTime + 10_000);
    try {
      const ctx = await browser.newContext({
        // the box's Chrome has no road of its own: its pages get the spy guard as their only one
        ...(guard ? {} : { proxy }),
        userAgent: o.userAgent,
        locale: 'fr-DZ',
        viewport: { width: 390, height: 844 },
        isMobile: true,
        serviceWorkers: 'block',
        acceptDownloads: false,
      });
      const page = await ctx.newPage();
      await page.route('**/*', (r) => (['image', 'media', 'font'].includes(r.request().resourceType()) ? r.abort() : r.continue()));
      const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: pageTime });
      // its JavaScript fills the page: a moment for its calls to answer (never more than 5 s)
      await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => undefined);
      const html = (await page.content()).slice(0, 1_500_000);
      return { html, status: res?.status() ?? 0, url: page.url(), headers: res ? await res.allHeaders() : {}, refused: guard ? guard.refused.slice() : [] };
    } finally {
      clearTimeout(stop);
      await browser.close().catch(() => undefined);
    }
  } finally {
    release?.();
    await guard?.close();
  }
}
