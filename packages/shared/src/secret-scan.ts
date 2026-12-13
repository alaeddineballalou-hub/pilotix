// Secret scan (ledger P1-03a, security exam point « keys only on the server » + « Git history », ROADMAP Phase 1 item 10):
// what a real key looks like, in one place. The build (scripts/secret-scan.mjs, CI job « Secret scan ») refuses a push
// whose files or commits carry one, and the whole Git history was scanned once with the same list. A plain list of
// shapes, no AI. A change made on purpose (a new kind of key Pilotix starts to use) adds its shape here, in the same commit.
// Plain TypeScript with no import and no type-only syntax that needs a compiler (Node reads this file directly).

export interface SecretShape {
  /** short name shown in the build's message (never the key itself) */
  id: string;
  /** what it is, for the owner */
  label: string;
  /** the key's shape; global flag added by the scanner */
  re: RegExp;
}

/** Shapes of real keys of the services Pilotix or its developers use. Each one specific enough to never match normal
 *  code (a prefix the provider prints on every key, a fixed length). */
export const SECRET_SHAPES: readonly SecretShape[] = Object.freeze([
  { id: 'private-key', label: 'private key file (RSA / EC / SSH / PGP)', re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/ },
  { id: 'aws', label: 'AWS access key', re: /(?<![A-Z0-9])(?:AKIA|ASIA)[0-9A-Z]{16}(?![A-Za-z0-9])/ },
  { id: 'github', label: 'GitHub token', re: /(?<![A-Za-z0-9])(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})/ },
  { id: 'anthropic', label: 'Anthropic API key', re: /\bsk-ant-[A-Za-z0-9_-]{30,}/ },
  { id: 'openai', label: 'OpenAI API key', re: /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}T3BlbkFJ[A-Za-z0-9_-]{20,}/ },
  { id: 'google', label: 'Google API key', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { id: 'stripe', label: 'Stripe live key', re: /\b(?:sk|rk)_live_[0-9A-Za-z]{20,}\b/ },
  { id: 'slack', label: 'Slack token', re: /\bxox[abposr]-[0-9A-Za-z-]{20,}/ },
  { id: 'telegram', label: 'Telegram bot token', re: /\b\d{8,10}:AA[0-9A-Za-z_-]{33}\b/ },
  { id: 'meta', label: 'Meta (Facebook / WhatsApp) access token', re: /\bEAA[A-Z][0-9A-Za-z]{90,}/ },
  { id: 'sendgrid', label: 'SendGrid key', re: /\bSG\.[0-9A-Za-z_-]{22}\.[0-9A-Za-z_-]{43}\b/ },
  { id: 'npm', label: 'npm token', re: /\bnpm_[0-9A-Za-z]{36}\b/ },
  { id: 'cloudflare', label: 'Cloudflare API token', re: /\bCLOUDFLARE_API_TOKEN\s*[=:]\s*["']?[0-9A-Za-z_-]{40}\b/ },
  { id: 'url-password', label: 'password written in a database / Redis address', re: /\b(?:postgres(?:ql)?|redis|rediss|mysql|mongodb(?:\+srv)?|amqp):\/\/[^\s:@/'"`]+:[^\s@/'"`$<{]{8,}@(?!(?:localhost|127\.0\.0\.1|postgres|redis|db)(?:[:/'"`\s]|$))[^\s/'"`]+/ },
]);

/** Values shaped like one of SECRET_SHAPES on purpose that open nothing anywhere. Exact values only, never a pattern.
 *  (The trap alarm's fake keys, shared/src/trap.ts, have a shape of their own that no line above matches, and the
 *  scan's own test builds its planted keys while it runs.) */
export const SECRET_SCAN_FAKE_VALUES: readonly string[] = Object.freeze([
  // AWS's own documentation example (Signature V4), used by core/src/test/hdphotos.test.ts to check the signing
  'AKIAIOSFODNN7EXAMPLE',
]);

/** Keys public by design, allowed only in their one file: the kind of key and why it is not a secret. */
export const SECRET_SCAN_PUBLIC: readonly { path: RegExp; id: string; why: string }[] = Object.freeze([
  {
    path: /^mobile\/android\/app\/google-services\.json$/,
    id: 'google',
    why: 'Firebase app key: Google ships it inside every Android app on purpose (it names the Firebase project, it opens nothing by itself); its limits are set in the Google Cloud console',
  },
]);

/** Files never committed whatever they hold: a real settings file. `.env.example` and friends stay allowed. */
export const SECRET_FILES: readonly RegExp[] = Object.freeze([
  /(^|\/)\.env(\.(?!example$|sample$|template$|test$)[^/]+)?$/,
  /(^|\/)id_(rsa|ecdsa|ed25519|dsa)$/,
  /\.(pem|p12|pfx|key|keystore|jks)$/,
]);

/** Files the scan reads no further: built or locked output, never written by hand. */
export const SECRET_SCAN_SKIP: readonly RegExp[] = Object.freeze([
  /(^|\/)package-lock\.json$/,
  /(^|\/)node_modules\//,
  /\.(png|jpe?g|gif|webp|ico|mp4|mp3|wav|ogg|woff2?|ttf|otf|zip|gz|pdf|apk|aab|jar)$/i,
]);

export interface SecretFinding {
  id: string;
  label: string;
  line: number;
  /** the start of the value only (4 characters + length): the build never prints a whole key */
  hint: string;
}

/** The keys found in one text (a file, or the lines a commit adds), `path` the file's path from the repository's root.
 *  Fake values of SECRET_SCAN_FAKE_VALUES and the public keys of SECRET_SCAN_PUBLIC (in their own file) skipped. */
export function findSecrets(text: string, path = ''): SecretFinding[] {
  const out: SecretFinding[] = [];
  const file = String(path ?? '').replace(/\\/g, '/');
  const publicHere = SECRET_SCAN_PUBLIC.filter((p) => p.path.test(file)).map((p) => p.id);
  const lines = String(text ?? '').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.length > 20_000) continue; // a built one-line file: not written by hand
    for (const s of SECRET_SHAPES) {
      if (publicHere.includes(s.id)) continue;
      const re = new RegExp(s.re.source, s.re.flags.includes('g') ? s.re.flags : s.re.flags + 'g');
      for (const m of line.matchAll(re)) {
        const v = m[0];
        if (SECRET_SCAN_FAKE_VALUES.includes(v)) continue;
        out.push({ id: s.id, label: s.label, line: i + 1, hint: `${v.slice(0, 4)}… (${v.length} characters)` });
      }
    }
  }
  return out;
}

/** Is this path a file that must never be committed (a real `.env`, a private key file)? */
export function isSecretFile(path: string): boolean {
  const p = String(path ?? '').replace(/\\/g, '/');
  return SECRET_FILES.some((re) => re.test(p));
}

/** Is this path one the scan skips (lock file, pictures, fonts…)? */
export function secretScanSkips(path: string): boolean {
  const p = String(path ?? '').replace(/\\/g, '/');
  return SECRET_SCAN_SKIP.some((re) => re.test(p));
}
