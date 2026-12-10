// A page reads a value one line before it is made: TypeScript says nothing when the read sits in a callback, and the page
// breaks as soon as that callback runs while the function is still on its first lines (a list's .filter/.map, useMemo,
// useState's first value). 10 Dec 2026: an agency's Confirmation with a chef d'équipe showed « Cette page a eu un
// problème » (« Cannot access … before initialization »): « Assigner un manager » read `session` in a .filter() 43 lines
// before `const { session } = useSession()`. This test reads every file of the web app for that mistake.
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));

/** callbacks run at once, where they are written: a list's, useMemo's and useState's first value */
const AT_ONCE = new Set(['filter', 'map', 'flatMap', 'some', 'every', 'find', 'findIndex', 'findLast', 'findLastIndex', 'forEach', 'reduce', 'reduceRight', 'sort', 'toSorted', 'useMemo', 'useState', 'useReducer']);

const filesIn = (dir) =>
  readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? filesIn(p) : /\.tsx?$/.test(n) && !n.endsWith('.d.ts') ? [p] : [];
  });

const fnLike = (n) =>
  ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n) || ts.isMethodDeclaration(n) || ts.isConstructorDeclaration(n) || ts.isGetAccessorDeclaration(n) || ts.isSetAccessorDeclaration(n);

const namesOf = (b) => (ts.isIdentifier(b) ? [b] : b.elements.flatMap((e) => (ts.isOmittedExpression(e) ? [] : namesOf(e.name))));

/** a function that runs where it is written: a list's or a hook's callback above, or (() => …)() */
function atOnce(fn) {
  const p = fn.parent;
  if (ts.isParenthesizedExpression(p) && ts.isCallExpression(p.parent) && p.parent.expression === p) return true;
  if (!ts.isCallExpression(p) || !p.arguments.includes(fn)) return false;
  const callee = p.expression;
  return AT_ONCE.has(ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isIdentifier(callee) ? callee.text : '');
}

/** the reads of a `const`/`let` above its own line that run before the line is reached: « file:line name » */
function lateReads(program, file) {
  const checker = program.getTypeChecker();
  const sf = program.getSourceFile(file);
  const found = [];
  const scopes = [sf];
  const collect = (n) => {
    if (fnLike(n) && n.body && ts.isBlock(n.body)) scopes.push(n);
    ts.forEachChild(n, collect);
  };
  collect(sf);
  for (const scope of scopes) {
    const late = new Map();
    for (const s of ts.isSourceFile(scope) ? scope.statements : scope.body.statements) {
      if (!ts.isVariableStatement(s) || !(s.declarationList.flags & ts.NodeFlags.BlockScoped)) continue;
      for (const d of s.declarationList.declarations)
        for (const id of namesOf(d.name)) {
          const sym = checker.getSymbolAtLocation(id);
          if (sym) late.set(sym, { name: id.text, at: s.getStart(sf) });
        }
    }
    if (!late.size) continue;
    // every function between the read and the scope runs at once (none: the read is on the scope's own lines)
    const runsNow = (n) => {
      for (let a = n.parent; a && a !== scope; a = a.parent) if (fnLike(a) && !atOnce(a)) return false;
      return true;
    };
    const walk = (n) => {
      // types are not run (a `type C` may share its name with a `const C`)
      if (ts.isTypeNode(n) || ts.isTypeAliasDeclaration(n) || ts.isInterfaceDeclaration(n)) return;
      if (ts.isIdentifier(n)) {
        const short = ts.isShorthandPropertyAssignment(n.parent) && n.parent.name === n;
        const sym = short ? checker.getShorthandAssignmentValueSymbol(n.parent) : checker.getSymbolAtLocation(n);
        const decl = sym && late.get(sym);
        if (decl && n.getStart(sf) < decl.at && runsNow(n)) found.push(`${relative(SRC, file).replaceAll('\\', '/')}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1} ${decl.name}`);
      }
      ts.forEachChild(n, walk);
    };
    ts.forEachChild(ts.isSourceFile(scope) ? scope : scope.body, walk);
  }
  return found;
}

const programOf = (files) => ts.createProgram(files, { noResolve: true, noLib: true, types: [], jsx: ts.JsxEmit.Preserve, target: ts.ScriptTarget.ES2022 });

test('the check finds the 10 Dec 2026 mistake, and leaves what runs later alone', () => {
  const dir = mkdtempSync(join(tmpdir(), 'render-order-'));
  const file = join(dir, 'queue.tsx');
  writeFileSync(
    file,
    [
      'export function Queue({ people }: { people: { chef: boolean; key: string }[] }) {',
      '  const managers = people.filter((p) => p.chef && p.key !== String(session?.profile.id));',
      '  const onClick = () => session; // runs on a click: fine',
      '  useEffect(() => void session, []); // runs after the page is drawn: fine',
      '  const own = people.map((session) => session.key); // its own « session »: fine',
      '  const { session } = useSession();',
      '  return <div onClick={onClick}>{managers.length + own.length}</div>;',
      '}',
    ].join('\n'),
  );
  assert.deepEqual(
    lateReads(programOf([file]), file).map((f) => f.slice(f.lastIndexOf(':') + 1)),
    ['2 session'],
  );
});

test('no file of the web app reads a value, at once, before its own line', () => {
  const files = filesIn(SRC);
  const program = programOf(files);
  assert.deepEqual(files.flatMap((f) => lateReads(program, f)), []);
});
