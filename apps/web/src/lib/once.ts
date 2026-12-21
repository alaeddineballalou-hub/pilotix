import { useRef } from 'react';

/** A new one-use key (letters, digits and « - », as the server's OnceKey wants). */
export function newOnceKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

/**
 * S-12e — a form that moves stock sends a one-use key with it (`once`). When its answer was lost (a cut, « Serveur
 * injoignable ») and the same form is sent again, it carries the same key: the server gives back the first answer and
 * moves nothing a second time. The key changes as soon as what is sent changes, and after a success (`done`).
 */
export function useOnce() {
  const last = useRef<{ key: string; sent: string } | null>(null);
  return {
    stamp<T extends object>(input: T): T & { once: string } {
      const sent = JSON.stringify(input);
      if (!last.current || last.current.sent !== sent) last.current = { key: newOnceKey(), sent };
      return { ...input, once: last.current.key };
    },
    done() {
      last.current = null;
    },
  };
}
