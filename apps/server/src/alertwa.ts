// Red alerts on WhatsApp (ledger P0-07b, D18 answer A, 2 Dec 2026): the same red alerts the Doctor e-mails (watchers.ts
// `alertStaff`) also go to the WhatsApp numbers of control room › Réglages › Paiement, from Pilotix's own WhatsApp
// number (the one of the sign-up code, otp.ts), with the owner's Meta template « alerte_pilotix » (Utility, French):
//   « Pilotix : {{1}} alerte(s) rouge(s) — {{2}}. Ouvrez le Doctor. »
// Until Meta approves it, Meta refuses the message (« modèle introuvable »): written in the server's log, the e-mail
// still goes. The sender and the numbers are kept in memory from the last run with the database up, so the alert « Base
// de données arrêtée » can still leave. Never throws.
import { Logger } from '@nestjs/common';
import { phoneWa } from '@pilotix/shared';
import * as core from '@pilotix/core';
import type { CoreService } from './core.service';
import { readOtp } from './otp';

const log = new Logger('AlertWhatsApp');
// a test copy may point at a fake Meta (scripts/alerts-test.mjs); never in production
const GRAPH = (process.env.NODE_ENV !== 'production' && process.env.WHATSAPP_GRAPH_URL) || 'https://graph.facebook.com/v21.0';
export const ALERT_TEMPLATE = 'alerte_pilotix';

let sender: { phoneId: string; token: string; numbers: string[] } | null = null;

/** Read while the database answers, so the sender is known the day it does not. */
export async function refreshAlertSender(svc: CoreService): Promise<void> {
  const otp = await readOtp(svc);
  const numbers = (await core.platformSettings(svc.t)).payment.alert.numbers;
  sender = otp.phoneId && otp.token && numbers.length ? { phoneId: otp.phoneId, token: otp.token, numbers: [...numbers] } : null;
}

/** A template variable as Meta takes it: one line, no tab, never more than 4 spaces in a row, not empty. */
const param = (s: string) => ({ type: 'text', text: s.replace(/[\n\r\t]+/g, ' ').replace(/ {4,}/g, '   ').trim().slice(0, 200) || '-' });

/** The red alerts' titles to every number: 'sent', 'off' (no sender or no number) or the errors. */
export async function alertWhatsApp(titles: string[]): Promise<string> {
  const s = sender;
  if (!s || !titles.length) return 'off';
  const errors: string[] = [];
  for (const n of s.numbers) {
    try {
      const res = await fetch(`${GRAPH}/${encodeURIComponent(s.phoneId)}/messages`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${s.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: phoneWa(n),
          type: 'template',
          template: {
            name: ALERT_TEMPLATE,
            language: { code: 'fr' },
            components: [{ type: 'body', parameters: [param(String(titles.length)), param(titles.join(' · '))] }],
          },
        }),
        signal: AbortSignal.timeout(15_000),
      });
      const data: any = await res.json().catch(() => ({}));
      if (!res.ok || data?.error) errors.push(`${n} : ${String(data?.error?.code === 132001 ? 'modèle « alerte_pilotix » pas encore approuvé' : data?.error?.message ?? res.status).slice(0, 120)}`);
    } catch {
      errors.push(`${n} : WhatsApp injoignable`);
    }
  }
  if (!errors.length) return 'sent';
  log.warn(`red alert: ${errors.join(' · ')}`);
  return `erreur : ${errors.join(' · ')}`.slice(0, 300);
}
