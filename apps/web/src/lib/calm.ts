// Two small clocks of the app, kept apart from the pages so they can be tested alone (apps/web/test/calm.test.mjs).

/** `run` soon after it is asked (`soon` ms), then once per `every` ms at most, however many times it is asked. */
export function atMost(run: () => void, soon: number, every: number): { ask: () => void; stop: () => void } {
  let t: ReturnType<typeof setTimeout> | undefined;
  let last = -Infinity;
  return {
    ask() {
      t ??= setTimeout(
        () => {
          t = undefined;
          last = Date.now();
          run();
        },
        Math.max(soon, last + every - Date.now()),
      );
    },
    stop() {
      clearTimeout(t);
      t = undefined;
    },
  };
}

/** Asks `ready` every `every` ms until it says yes, then `done`, once. `still` says no: given up, nothing is done. Returns how to stop it. */
export function whenReady(o: { every: number; still: () => boolean; ready: () => Promise<boolean>; done: () => void }): () => void {
  const t = setInterval(() => {
    void (async () => {
      if (!o.still()) return clearInterval(t);
      if (!(await o.ready())) return;
      clearInterval(t);
      if (o.still()) o.done();
    })();
  }, o.every);
  return () => clearInterval(t);
}
