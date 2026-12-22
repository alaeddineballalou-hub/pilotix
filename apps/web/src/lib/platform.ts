// The control room's link to the server (Pilotix staff, not a shop account): its own login and token.
import type { PlatformRegistry, StaffSession } from '@pilotix/core';
import { withRobotCheck } from './robot';
import type { ServerDoctorReport } from '@pilotix/shared';
import { keepPreviousData, useMutation, useQuery, useQueryClient, UseQueryOptions } from '@tanstack/react-query';
import type { z } from 'zod';
import { toast } from '../ui/toast';
import { ApiError, apiUrl } from './backend';
import { store } from './store';

type Reg = PlatformRegistry;
export type PName = keyof Reg;
export type PIn<N extends PName> = z.input<Reg[N]['input']>;
export type POut<N extends PName> = Awaited<ReturnType<Reg[N]['run']>>;
export type Staff = StaffSession;

let token = store.get('ptoken');
let onLogout: () => void = () => {};
export const setOnStaffLogout = (fn: () => void) => (onLogout = fn);

const base = () => (apiUrl() || window.location.origin).replace(/\/+$/, '');

async function req<T>(path: string, body?: unknown, method: 'GET' | 'POST' = 'POST'): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${base()}/api/platform${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
    });
  } catch {
    throw new ApiError(0, 'Serveur injoignable. Vérifiez votre connexion.');
  }
  const data = await res.json().catch(() => undefined);
  if (res.status === 401 && token && !path.startsWith('/auth/')) {
    staffLogout();
    onLogout();
  }
  if (!res.ok) throw new ApiError(res.status, (data as any)?.message || res.statusText, data);
  return data as T;
}

export const savedStaff = (): Staff | null => (token ? store.json<Staff | null>('pstaff', null) : null);

function keep(r: { token: string; staff: Staff; device?: string }) {
  token = r.token;
  store.set('ptoken', r.token);
  store.set('pstaff', JSON.stringify(r.staff));
  if (r.device) store.set('pdevice', r.device);
  return r.staff;
}

/** The password; then the code of the person's authenticator app (`step: 'totp'`), or the code e-mailed (`step: 'code'`). */
export async function staffLogin(email: string, password: string): Promise<Staff | { step: 'code'; ticket: string; email: string } | { step: 'totp'; ticket: string }> {
  // after a few wrong passwords the server asks Cloudflare's robot check too (lib/robot.ts)
  const r = await withRobotCheck((turnstile) =>
    req<{ token: string; staff: Staff } | { step: 'code'; ticket: string; email: string } | { step: 'totp'; ticket: string }>('/auth/login', { email, password, device: store.get('pdevice') || undefined, ...(turnstile ? { turnstile } : {}) }),
  );
  return 'step' in r ? r : keep(r);
}
/** The authenticator app's code (« remember this device »: 30 days without it on this browser). */
export async function staffTotp(ticket: string, code: string, remember: boolean): Promise<Staff> {
  return keep(await req<{ token: string; staff: Staff; device?: string }>('/auth/totp', { ticket, code, remember }));
}
/** The code of the two-step login (« remember this device »: 30 days without it on this browser). */
export async function staffCode(ticket: string, code: string, remember: boolean): Promise<Staff> {
  return keep(await req<{ token: string; staff: Staff; device?: string }>('/auth/code', { ticket, code, remember }));
}

/** The server's health (sizes, backups, disk): GET /api/platform/health. */
export type Health = {
  db: { total: number; platform: number; shops: { id: number; name: string; bytes: number; rows?: number }[]; tables?: { name: string; bytes: number; rows: number }[]; countedAt?: string | null; partial?: boolean };
  backups: { count: number; last: { name: string; bytes: number; at: string } | null; bytes: number; recent: { name: string; bytes: number; at: string }[] };
  disk: { total: number; free: number } | null;
  server: { startedAt: string; node: string; memory: number; mail: boolean; jobs: boolean };
};
export const serverHealth = () => req<Health>('/health', undefined, 'GET');
export interface CourierProbe {
  kind: string;
  ok: boolean;
  reached: boolean;
  message: string;
  ms: number;
}
/** Calls every delivery company's API from the server (made-up keys: alive and reached?). */
export const couriersTest = () => req<{ at: string; results: CourierProbe[] }>('/couriers/test', {});
export interface CourierCheckStep {
  step: string;
  ok: boolean | null;
  ms: number;
  detail: string;
}
export interface CourierCheckResult {
  ok: boolean;
  deep: boolean;
  at: string;
  steps: CourierCheckStep[];
}
/** One company's API with the team's saved test keys (deep: a real test parcel created then cancelled). */
export const courierCheck = (company: string, deep: boolean) => req<CourierCheckResult>('/couriers/check', { company, deep });
/** Every company with saved test keys, checked in the background (results arrive in p.couriers.tests). */
export const courierCheckAll = () => req<{ startedAt: string; companies: string[] }>('/couriers/checkAll', {});
/** « Changements API » › « Vérifier maintenant »: the whole look, in the background (the list arrives in p.couriers.state). */
export const courierWatchNow = () => req<{ running: boolean; startedAt: string | null }>('/couriers/watch', {});

/** Doctor: the server's health (owner and managers). */
export const serverDoctor = () => req<ServerDoctorReport>('/doctor');
/** Doctor: « Résolu » / « Ignorer » / « Ré-afficher » an alert no page can fix; answers with the new report. */
export const doctorDismiss = (id: string, kind: 'solve' | 'ignore' | 'restore') => req<ServerDoctorReport>('/doctor/dismiss', { id, kind });
/** The bug detector now (test robot, outside services, data checker): its new report. */
export const doctorWatch = () => req<ServerDoctorReport>('/doctor/watch', {});
/** Cloudflare Turnstile for every shop: connect the account (owner; token '' keeps the saved one), remove it, sync now. */
export const turnstileSave = (body: { accountId: string; token: string }) => req<NonNullable<ServerDoctorReport['turnstile']>>('/turnstile/save', body);
export const turnstileStatus = () => req<NonNullable<ServerDoctorReport['turnstile']>>('/turnstile/status', {});
/** Control room › Réglages › Code WhatsApp: the code that proves every account's phone (the token never comes back). */
export interface OtpStatus {
  on: boolean;
  wanted: boolean;
  ready: boolean;
  phoneId: string;
  tokenSet: boolean;
  template: string;
  lang: string;
  button: boolean;
  lastError: string | null;
  lastSentAt: string | null;
  accounts: number;
  withPhone: number;
  verified: number;
}
export const otpStatus = () => req<OtpStatus>('/otp/status', {});
export const otpSave = (body: { on: boolean; phoneId: string; token?: string; template: string; lang: string; button: boolean }) => req<OtpStatus>('/otp/save', body);
export const otpTest = (phone: string) => req<OtpStatus>('/otp/test', { phone });
/** New secrets for the widgets (owner): how many changed, and which did not. */
export const turnstileRotate = () => req<NonNullable<ServerDoctorReport['turnstile']> & { rotated: { changed: number; failed: { name: string; error: string }[] } }>('/turnstile/rotate', {});
export const turnstileSync = () => req<NonNullable<ServerDoctorReport['turnstile']>>('/turnstile/sync', {});

/** Sauvegardes › Copie hors du serveur (apps/server/src/offsite.ts): Backblaze B2, encrypted with the owner's passphrase. */
export interface OffsiteStatus {
  configured: boolean;
  bucket: string;
  keyId: string;
  keySet: boolean;
  passphraseSet: boolean;
  lastAt: string | null;
  lastFile: string | null;
  lastBytes: number | null;
  lastError: string | null;
  lastTryAt: string | null;
  newest: { name: string; at: string; bytes: number } | null;
  sent: boolean;
}
export const offsiteStatus = () => req<OffsiteStatus>('/backup/status', {});
export const offsiteSave = (body: { bucket: string; keyId?: string; key?: string; passphrase?: string; clear?: boolean }) => req<OffsiteStatus>('/backup/save', body);
export const offsiteTest = () => req<OffsiteStatus>('/backup/test', {});
export const offsiteSend = () => req<OffsiteStatus>('/backup/send', {});

export function staffLogout() {
  token = null;
  store.set('ptoken', null);
  store.set('pstaff', null);
}

export async function prpc<N extends PName>(name: N, input: PIn<N>): Promise<POut<N>> {
  const out = await req<POut<N>>(`/rpc/${name}`, input ?? {});
  // a new password: the server hands this session a fresh token
  if (name === 'p.me.password' && typeof (out as any)?.token === 'string') {
    token = (out as any).token;
    store.set('ptoken', token);
  }
  return out;
}

export function usePRpc<N extends PName>(name: N, input: PIn<N>, opts: Partial<UseQueryOptions<POut<N>, Error>> = {}) {
  return useQuery<POut<N>, Error>({ queryKey: ['p', name, input], queryFn: () => prpc(name, input), placeholderData: keepPreviousData, ...opts });
}

export function usePAction<N extends PName>(name: N, opts: { success?: string | ((r: POut<N>) => string); onDone?: (r: POut<N>) => void; silent?: boolean } = {}) {
  const qc = useQueryClient();
  return useMutation<POut<N>, Error, PIn<N>>({
    mutationFn: (input) => prpc(name, input),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['p'] });
      if (opts.success) toast(typeof opts.success === 'function' ? opts.success(r) : opts.success, 'ok');
      opts.onDone?.(r);
    },
    onError: (e) => {
      if (!opts.silent) toast(e.message, 'bad');
    },
  });
}
