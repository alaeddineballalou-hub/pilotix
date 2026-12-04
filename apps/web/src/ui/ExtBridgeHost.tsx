import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, inBrowserDemo, rpc, sendClientReport, type ProcName } from '../lib/backend';
import { extensionReports } from '../lib/watch';
import { getSpyScreen, startExtBridge } from '../lib/extBridge';
import { da } from '../lib/format';
import { ambientSeller, type Seller } from '../lib/seller';
import { toast } from './toast';

/**
 * The bubble on ZR's « Swaps » page (apps/extension/zr.js) asks for a parcel by its tracking number: in the seller or
 * boutique open here first, else in all of them (« Tous les vendeurs », « Toutes les boutiques »: Suivi › Swap lists
 * them all) — and its next actions on that parcel (« Relire », the swap just made in ZR) go where it was found.
 */
const bubbleSeller = new Map<number, Seller>();
async function bubbleRpc(name: 'suivi.zrSwapCard' | 'delivery.syncOne', input: any): Promise<unknown> {
  if (name === 'delivery.syncOne') return rpc(name, input, bubbleSeller.get(Number(input?.orderId)));
  const here = ambientSeller();
  const first = await rpc(name, input).then(
    (out) => ({ out: out as any, err: null }),
    (err: unknown) => ({ out: null, err }),
  );
  const keep = (out: any, s: Seller | undefined) => {
    if (!out?.found) return out;
    if (s === undefined) bubbleSeller.delete(out.parcel.id);
    else bubbleSeller.set(out.parcel.id, s);
    return out;
  };
  if (first.out?.found) return keep(first.out, first.out.seller?.id ?? here);
  // not in the one open here: in every seller or boutique of this person (one store alone: the same answer again)
  const all = here === 'all' ? null : ((await rpc(name, input, 'all').catch(() => null)) as any);
  if (all?.found) return keep(all, all.seller?.id);
  if (first.err) throw first.err;
  return first.out;
}

/**
 * The Pilotix mark on each line of ZR's « Swaps » list (apps/extension/zrrows.js) asks for all its lines at once: in the
 * seller or boutique open here first, then the ones not found in all of them, like the bubble — and each parcel's « Relire »
 * (delivery.syncOne) goes where it was found.
 */
async function rowsRpc(input: any): Promise<unknown> {
  const here = ambientSeller();
  const first = (await rpc('suivi.zrSwapRows', { trackings: input?.trackings ?? [] })) as { rows: any[] };
  const byT = new Map<string, any>(first.rows.map((r) => [r.t, r]));
  const missing = first.rows.filter((r) => !r.found).map((r) => r.t);
  if (here !== 'all' && missing.length) {
    const all = (await rpc('suivi.zrSwapRows', { trackings: missing }, 'all').catch(() => null)) as { rows: any[] } | null;
    for (const r of all?.rows ?? []) if (r.found) byT.set(r.t, r);
  }
  for (const r of byT.values()) {
    if (!r.found) continue;
    const s: Seller | undefined = r.seller?.id ?? here;
    if (s === undefined) bubbleSeller.delete(r.id);
    else bubbleSeller.set(r.id, s);
  }
  return { rows: [...byT.values()] };
}

/** Answers the Pilotix Chrome extension on every page (lib/extBridge): it has no session, this page has. */
export function ExtBridgeHost() {
  const qc = useQueryClient();
  const { t } = useTranslation();
  const tr = useRef(t);
  tr.current = t;
  useEffect(() => {
    const plain = (e: unknown): never => {
      if (e instanceof ApiError && e.status === 401) throw new Error(tr.current('spy.site.loginFirst'));
      throw e;
    };
    return startExtBridge({
      async sitePrice(p) {
        const r = await rpc('spy.sitePrice', { via: 'chrome', url: p.url, price: p.price, oldPrice: p.oldPrice, page: p.text ? { text: p.text } : undefined, ...(getSpyScreen() ?? {}) }).catch(plain);
        void qc.invalidateQueries();
        const t = tr.current;
        const msg =
          p.price !== null
            ? r.saved
              ? t('spy.site.chromeOk', { price: da(p.price), count: r.saved })
              : t('spy.site.chromeNone', { price: da(p.price) })
            : r.saved
              ? t('spy.site.readOk', { count: r.saved })
              : t('spy.site.readNone');
        toast(msg, r.saved ? 'ok' : 'info');
        return r;
      },
      // S-15e3: the extension's errors, sent now; not taken (logged out, the demo, no network): the extension keeps them
      async extError(items) {
        if (inBrowserDemo()) return false;
        return sendClientReport(extensionReports(items)).then(
          () => true,
          () => false,
        );
      },
      rpc: (name, input) =>
        (name === 'suivi.zrSwapCard' || name === 'delivery.syncOne' ? bubbleRpc(name, input) : name === 'suivi.zrSwapRows' ? rowsRpc(input) : rpc(name as ProcName, input as never)).catch(plain),
    });
  }, [qc]);
  return null;
}
