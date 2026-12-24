// What a cache may keep of the server's answers (ledger S-02a). Cloudflare sits in front of the site, and an answer that
// says nothing (no Cache-Control) is kept by its own rules when the address ends like a file (.webp, .jpg, .mp4…): a
// « not found » 3 minutes, a found one 2 hours (developers.cloudflare.com/cache/how-to/configure-cache-status-code).
// So a photo or a planned post's video asked for one second too early, or while the database did not answer, stayed
// « not found » for everyone, Meta included, for 3 minutes. The website's own files had the same trouble on 30 Nov 2026
// (deploy/Caddyfile; scripts/caddy-test.mjs). The rule, here for every answer of the server: only what a route says may
// be kept is kept; an answer that says nothing is kept by nobody. The routes' own rules (photos and videos: a year,
// « immutable ») are never touched. scripts/keeprule-test.mjs checks both.

/** Placed on the server's Fastify instance at the start (main.ts), before any hook that may answer. */
export function keepOnlyWhatIsSaid(fastify: { addHook: (name: 'onSend', fn: (req: any, reply: any, payload: unknown, done: (e: Error | null, payload?: unknown) => void) => void) => unknown }): void {
  fastify.addHook('onSend', (_req, reply, payload, done) => {
    if (!reply.hasHeader('cache-control')) reply.header('cache-control', 'no-store');
    done(null, payload);
  });
}
