/**
 * S-11e2: the worker's box starts beside the server's, which first does the database steps (`migrate.js`, up to several
 * minutes for a long one) and only then answers. The worker asks until it does: no job ever runs on a database half-way.
 * The second copy of the website waits the same way (S-01, WAITS_FOR_SITE).
 * No end to the wait: a server that never answers has no jobs either, as with one box.
 */
export async function waitForSite(url: string, say: (m: string) => void, every = 2_000, who = 'worker'): Promise<void> {
  if (!url) return;
  for (let i = 0; ; i++) {
    const ok = await fetch(url, { signal: AbortSignal.timeout(5_000) }).then(
      (r) => r.ok,
      () => false,
    );
    if (ok) return;
    if (i % 30 === 0) say(`The ${who} waits for the site to answer (the database steps first)`);
    await new Promise((r) => setTimeout(r, every));
  }
}
