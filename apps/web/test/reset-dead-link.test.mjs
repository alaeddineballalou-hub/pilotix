// The page of a « Mot de passe oublié » or invitation link (layout/ResetPassword, ledger R-01): it asks the server what
// the link is first. A used or too old link shows « Ce lien n'est plus valable » and « Demander un nouveau lien », never
// the form (before 14 Dec 2026 the person typed the new password twice before learning the link was dead). A live link,
// or a server that could not be asked, shows the form (the server checks the link again when it is sent).
// The page is bundled with esbuild (its neighbours replaced by small stand-ins) and drawn with React's server renderer.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const WEB = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(join(WEB, 'package.json'));
const esbuild = require('esbuild');

const STUBS = {
  '../lib/backend': 'export const linkKind = async () => ({ kind: null }); export const resetPasswordWithLink = async () => ({ ok: true });',
  '../lib/route': 'export const leaveAddress = () => {};',
  './Login': 'export const openForgotNext = () => {};',
  './AuthShell': `import { createElement as h } from 'react';
    export const AuthShell = ({ children }) => h('main', null, children);
    export const AuthTitle = ({ a, sub }) => h('header', null, h('h1', null, a), sub ? h('p', null, sub) : null);
    export const PasswordInput = (p) => h('input', { ...p, type: 'password' });`,
  // the app's JSX runtime (lib/jsx) adds link handling: React's own draws the same page
  '@pilotix/jsx/jsx-runtime': "export * from 'react/jsx-runtime';",
  'react-i18next': "export const useTranslation = () => ({ t: (k) => '[' + k + ']' });",
};

async function load() {
  const out = join(mkdtempSync(join(tmpdir(), 'reset-page-')), 'page.cjs');
  await esbuild.build({
    // one bundle: the page, and the React it draws with
    stdin: { contents: "export * from './src/layout/ResetPassword.tsx'; export { createElement } from 'react'; export { renderToStaticMarkup } from 'react-dom/server';", resolveDir: WEB, loader: 'ts' },
    bundle: true,
    platform: 'node',
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' },
    format: 'cjs',
    jsx: 'automatic',
    jsxImportSource: 'react',
    outfile: out,
    nodePaths: [join(WEB, 'node_modules'), join(WEB, '../../node_modules')],
    plugins: [
      {
        name: 'stubs',
        setup(b) {
          b.onResolve({ filter: /.*/ }, (a) => (a.path in STUBS ? { path: a.path, namespace: 'stub' } : undefined));
          b.onLoad({ filter: /.*/, namespace: 'stub' }, (a) => ({ contents: STUBS[a.path], loader: 'jsx', resolveDir: WEB }));
        },
      },
    ],
    logLevel: 'silent',
  });
  const page = require(out);
  const draw = (props) => page.renderToStaticMarkup(page.createElement(page.ResetPasswordPage, { token: 'tok', ...props }));
  return { page, draw };
}

const FORM = /<form|type="password"|\[login\.resetSave\]/;

test('what the server says decides the page: only « null » (used, too old) is a dead link', async () => {
  const { page } = await load();
  assert.equal(page.linkState(null), 'dead');
  assert.equal(page.linkState('reset'), 'ok');
  assert.equal(page.linkState('invite'), 'ok');
  assert.equal(page.linkState('unknown'), 'ok', 'the server could not be asked: the form, the server checks again');
});

test('a dead link never shows the form: « ce lien n’est plus valable » and « demander un nouveau lien »', async () => {
  const { draw } = await load();
  for (const invite of [false, true]) {
    const html = draw({ link: 'dead', invite });
    assert.doesNotMatch(html, FORM, html);
    assert.match(html, /\[login\.linkDeadTitle\]/);
    assert.match(html, /\[login\.linkDeadText\]/);
    assert.match(html, /\[login\.linkDeadAsk\]/);
  }
});

test('while the link is being checked: no form yet', async () => {
  const { draw } = await load();
  assert.doesNotMatch(draw({ link: 'checking' }), FORM);
});

test('a live link (or the server not reached): the form', async () => {
  const { draw } = await load();
  const html = draw({ link: 'ok' });
  assert.match(html, /<form/);
  assert.match(html, /type="password"/);
  assert.doesNotMatch(html, /\[login\.linkDeadTitle\]/);
});
