// Which module writes which tables, read from the source files (ledger S-13, docs/ROADMAP.md idea 13: one app, its
// borders written down). `docs/table-writers.md` is written from here; `tablewriters.test.ts` fails when the two differ,
// so a file that starts writing a table shows in that file's diff. Nothing here runs in the app: it only reads.
//
// How: every text of the code (a template and texts joined with `+` count as one) is searched for INSERT INTO, UPDATE … SET,
// DELETE FROM, MERGE INTO, TRUNCATE and COPY … FROM. A table's name that is not written in full there (`UPDATE ${table}`)
// is worked out from the same file (a constant, a list walked by `for`, a choice `a ? b : c`, what the calls of a function
// give it), else it must be in BY_HAND.
// What it cannot read stops the test instead of being left out (`unread`).
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';

// dist/test → repo root
export const ROOT = join(__dirname, '..', '..', '..', '..');

/** The code that works on the live site, and how its files are called in the document. */
export const PLACES: [string, string][] = [
  ['packages/core/src', ''],
  ['apps/server/src', 'server/'],
];

/** Left out: the tests, the database steps (each runs once) and what fills the demo shops or a new shop's first rows. */
export const LEFT_OUT = /^(test\/|migrations\/|seeds\/|seed\.ts$|seedload\.ts$|demo[A-Z]\w*\.ts$)/;

/** Every table that has a `shop_id`: the code takes their names from the database itself. */
export const ALL_SHOP_TABLES = '(every shop table)';

/** Tables whose name reaches the text from outside its function: `file › what is written there` → the tables. */
export const BY_HAND: Record<string, string[]> = {
  // px_move_shop: an old shop of its own moved into the shared tables
  'platform/shared.ts › public.%I': [ALL_SHOP_TABLES],
  // a shop deleted for good
  'platform/shops.ts › public.%I': [ALL_SHOP_TABLES],
};

export type Verb = 'add' | 'change' | 'delete';
export interface Write {
  file: string;
  table: string;
  verb: Verb;
}
export interface Scan {
  writes: Write[];
  /** a table's name nobody could work out, as BY_HAND would call it */
  byHand: string[];
  /** a write this reader does not understand, with its place */
  unread: string[];
  /** every table the code creates */
  tables: Set<string>;
  /** tables that live for one connection or one change only (CREATE TEMP TABLE): not in the document */
  temp: Set<string>;
}

const HOLE = /\u0001(\d+)\u0002/;
const TARGET = String.raw`((?:[\w".%$]|\u0001\d+\u0002)+)`;
const WRITES: [RegExp, Verb][] = [
  [new RegExp(String.raw`\bINSERT\s+INTO\s+${TARGET}`, 'gi'), 'add'],
  [new RegExp(String.raw`\bCOPY\s+${TARGET}\s*(?:\([^)]*\)\s*)?FROM\b`, 'g'), 'add'],
  [new RegExp(String.raw`\bUPDATE\s+(?:ONLY\s+)?${TARGET}(?:\s+(?:AS\s+)?(?!SET\b)\w+)?\s+SET\b`, 'gi'), 'change'],
  [new RegExp(String.raw`\bMERGE\s+INTO\s+(?:ONLY\s+)?${TARGET}`, 'gi'), 'change'],
  [new RegExp(String.raw`\bDELETE\s+FROM\s+(?:ONLY\s+)?${TARGET}`, 'gi'), 'delete'],
  [new RegExp(String.raw`\bTRUNCATE\s+(?:TABLE\s+)?(?:ONLY\s+)?${TARGET}`, 'g'), 'delete'],
];
/**
 * The words of a write, in capitals as the code writes them: each must be one of WRITES. Not writes: locks (FOR UPDATE),
 * triggers, rights (GRANT … UPDATE ON), a text that is the word UPDATE alone (Meta's catalogue method).
 */
const WORDS = /\bINSERT\s+INTO\b|\bMERGE\s+INTO\b|\bDELETE\s+FROM\b|\bTRUNCATE\b|(?<!\b(?:FOR|FOR\s+NO\s+KEY|DO|OR|ON|AFTER|BEFORE)\s+)\bUPDATE\b(?=\s(?!\s*ON\b))/g;
const TEMPS = /\bCREATE\s+TEMP(?:ORARY)?\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([\w".]+)/gi;
const CREATES = /\bCREATE\s+(?:UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([\w".]+)/gi;

const clean = (name: string) => name.replace(/"/g, '').replace(/^public\.(?!%)/, '');

/** A text of the code: its words, each `${…}` replaced by a hole. */
interface Text {
  sql: string;
  holes: ts.Expression[];
}

const isText = (n: ts.Node): n is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral | ts.TemplateExpression => ts.isStringLiteralLike(n) || ts.isTemplateExpression(n);
const isJoin = (n: ts.Node): n is ts.BinaryExpression => ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken;

function textOf(n: ts.Expression, t: Text = { sql: '', holes: [] }): Text {
  const hole = (e: ts.Expression) => void ((t.sql += `\u0001${t.holes.length}\u0002`), t.holes.push(e));
  if (ts.isParenthesizedExpression(n)) return textOf(n.expression, t);
  if (isJoin(n)) return textOf(n.right, textOf(n.left, t));
  if (ts.isStringLiteralLike(n)) t.sql += n.text;
  else if (ts.isTemplateExpression(n)) {
    t.sql += n.head.text;
    for (const s of n.templateSpans) {
      hole(s.expression);
      t.sql += s.literal.text;
    }
  } else hole(n);
  return t;
}

/** What a name stands for: the nearest declaration around it in its file. */
function declared(id: ts.Identifier): ts.VariableDeclaration | ts.ParameterDeclaration | ts.BindingElement | null {
  for (let at: ts.Node | undefined = id.parent; at; at = at.parent) {
    let found: ReturnType<typeof declared> = null;
    const names = (d: ts.VariableDeclaration | ts.ParameterDeclaration | ts.BindingElement): void => {
      if (ts.isIdentifier(d.name)) {
        if (d.name.text === id.text) found = d;
      } else for (const e of d.name.elements) if (ts.isBindingElement(e)) names(e);
    };
    if (ts.isBlock(at) || ts.isSourceFile(at) || ts.isCaseClause(at) || ts.isDefaultClause(at)) {
      for (const s of at.statements) if (ts.isVariableStatement(s)) s.declarationList.declarations.forEach(names);
    } else if (ts.isForOfStatement(at) || ts.isForStatement(at) || ts.isForInStatement(at)) {
      if (at.initializer && ts.isVariableDeclarationList(at.initializer)) at.initializer.declarations.forEach(names);
    } else if (ts.isFunctionLike(at)) at.parameters.forEach(names);
    if (found) return found;
  }
  return null;
}

const bare = (n: ts.Expression): ts.Expression => (ts.isAsExpression(n) || ts.isParenthesizedExpression(n) || ts.isSatisfiesExpression(n) || ts.isNonNullExpression(n) ? bare(n.expression) : n);

/** What the calls of a function give one of its parameters; null when it can be called from elsewhere or handed over. */
function argumentsOf(p: ts.ParameterDeclaration): ts.Expression[] | null {
  const fn = p.parent;
  const holder = ts.isFunctionDeclaration(fn) ? fn : ts.isVariableDeclaration(fn.parent) ? fn.parent : null;
  const statement = holder && ts.isVariableDeclaration(holder) ? holder.parent.parent : holder;
  if (!holder?.name || !ts.isIdentifier(holder.name) || !statement || p.dotDotDotToken || p.initializer) return null;
  if (ts.canHaveModifiers(statement) && ts.getModifiers(statement)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) return null;
  const name = holder.name;
  const at = fn.parameters.indexOf(p);
  const given: (ts.Expression | undefined)[] = [];
  const look = (n: ts.Node): void => {
    if (ts.isIdentifier(n) && n.text === name.text && n !== name && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) && !(ts.isPropertyAssignment(n.parent) && n.parent.name === n))
      given.push(ts.isCallExpression(n.parent) && n.parent.expression === n ? n.parent.arguments[at] : undefined);
    ts.forEachChild(n, look);
  };
  look(p.getSourceFile());
  return given.length && given.every((g) => g !== undefined) ? (given as ts.Expression[]) : null;
}

/** Every value an expression can have, or null when its file does not say. */
export function values(expr: ts.Expression, deep = 0): string[] | null {
  if (deep > 20) return null; // a function that calls itself
  const n = bare(expr);
  const all = (list: readonly ts.Expression[]) => {
    const got = list.map((e) => values(e, deep + 1));
    return got.length && got.every((g) => g !== null) ? [...new Set(got.flat() as string[])] : null;
  };
  if (ts.isConditionalExpression(n)) return all([n.whenTrue, n.whenFalse]);
  if (isText(n) || isJoin(n)) {
    const t = textOf(n);
    return t.holes.reduce<string[] | null>((out, h, i) => {
      const v = out && values(h, deep + 1);
      return v && out.flatMap((o) => v.map((x) => o.replace(`\u0001${i}\u0002`, () => x)));
    }, [t.sql]);
  }
  if (ts.isIdentifier(n)) {
    const d = declared(n);
    if (d && ts.isParameter(d)) {
      const given = argumentsOf(d);
      return given && all(given);
    }
    if (d && ts.isBindingElement(d)) {
      // for (const [table, col] of [['a', 'x'], ['b', 'y']])
      const list = d.parent.parent;
      if (!ts.isArrayBindingPattern(d.parent) || !ts.isVariableDeclaration(list) || !ts.isForOfStatement(list.parent.parent)) return null;
      const rows = bare(list.parent.parent.expression);
      if (!ts.isArrayLiteralExpression(rows)) return null;
      const at = d.parent.elements.indexOf(d);
      const cells = rows.elements.map((r) => (ts.isArrayLiteralExpression(bare(r)) ? (bare(r) as ts.ArrayLiteralExpression).elements[at] : undefined));
      return cells.every((c) => c !== undefined) ? all(cells as ts.Expression[]) : null;
    }
    if (!d || !ts.isVariableDeclaration(d) || !ts.isVariableDeclarationList(d.parent)) return null;
    if (ts.isForOfStatement(d.parent.parent)) {
      // for (const table of ['a', 'b'])
      const list = bare(d.parent.parent.expression);
      return ts.isArrayLiteralExpression(list) ? all(list.elements) : null;
    }
    return d.initializer && d.parent.flags & ts.NodeFlags.Const ? values(d.initializer, deep + 1) : null;
  }
  if (ts.isElementAccessExpression(n) || ts.isPropertyAccessExpression(n)) {
    if (!ts.isIdentifier(n.expression)) return null;
    const d = declared(n.expression);
    const init = d && ts.isVariableDeclaration(d) && d.initializer ? bare(d.initializer) : null;
    if (!init || !ts.isObjectLiteralExpression(init) || !init.properties.every(ts.isPropertyAssignment)) return null;
    const props = init.properties as ts.NodeArray<ts.PropertyAssignment>;
    const key = ts.isPropertyAccessExpression(n) ? n.name.text : null;
    return all(props.filter((p) => key === null || (p.name as ts.Identifier).text === key).map((p) => p.initializer));
  }
  return null;
}

/** The writes of one file. `steps`: the constants that are database steps (PLATFORM_MIGRATIONS), not read. */
export function scanFile(file: string, source: string, steps: ReadonlySet<string> = new Set()): Scan {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const out: Scan = { writes: [], byHand: [], unread: [], tables: new Set(), temp: new Set() };
  const read = (n: ts.Expression) => {
    const t = textOf(n);
    // a comment of the SQL is not a write (its length is kept); « -- » inside a quoted value is not a comment
    const sql = t.sql.replace(/'[^']*'|\/\*[\s\S]*?\*\/|--[^\n]*/g, (c) => (c[0] === "'" ? c : ' '.repeat(c.length)));
    const seen = new Set<number>();
    for (const [re, verb] of WRITES)
      for (const m of sql.matchAll(re)) {
        seen.add(m.index!);
        const add = (table: string) => out.writes.push({ file, table: clean(table), verb });
        const holes = [...m[1].matchAll(new RegExp(HOLE, 'g'))].map((h) => t.holes[Number(h[1])]);
        if (!holes.length && !m[1].includes('%')) {
          add(m[1]);
          continue;
        }
        const written = m[1].replace(new RegExp(HOLE, 'g'), (_, i) => `\${${t.holes[Number(i)].getText(sf)}}`);
        let names: string[] | null = m[1].includes('%') ? null : [m[1]];
        for (const h of holes) {
          const v = names && values(h);
          names = v && names!.flatMap((x) => v.map((y) => x.replace(HOLE, () => y)));
        }
        if (names) names.forEach(add);
        else {
          const key = `${file} › ${written}`;
          out.byHand.push(key);
          for (const table of BY_HAND[key] ?? []) add(table);
        }
      }
    for (const m of sql.matchAll(WORDS))
      if (!seen.has(m.index!)) out.unread.push(`${file}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1} « ${sql.slice(m.index!, m.index! + 60).replace(/\s+/g, ' ')} »`);
  };
  const walk = (n: ts.Node, inText: boolean): void => {
    if (ts.isStringLiteralLike(n) || ts.isTemplateExpression(n) || isJoin(n)) {
      if (!inText) {
        const { sql } = textOf(n);
        for (const m of sql.matchAll(CREATES)) out.tables.add(clean(m[1]));
        for (const m of sql.matchAll(TEMPS)) out.temp.add(clean(m[1]));
      }
      if (!inText && !inStep(n)) read(n);
      // the parts of a join are read with it; what is inside a `${…}` is a text of its own
      if (isJoin(n)) for (const side of [n.left, n.right]) walk(side, isText(side) || isJoin(side));
      else if (ts.isTemplateExpression(n)) n.templateSpans.forEach((s) => walk(s.expression, false));
      return;
    }
    ts.forEachChild(n, (c) => walk(c, false));
  };
  const inStep = (n: ts.Node): boolean => {
    for (let at: ts.Node | undefined = n; at; at = at.parent) if (ts.isVariableDeclaration(at) && ts.isIdentifier(at.name) && steps.has(at.name.text) && ts.isSourceFile(at.parent.parent.parent)) return true;
    return false;
  };
  walk(sf, false);
  return out;
}

/** The constants of the platform's database steps: `PLATFORM_MIGRATIONS` and every constant it is made of. */
export function stepNames(sources: Map<string, string>): Set<string> {
  const made = new Map<string, Set<string>>();
  const twice = new Set<string>();
  for (const [file, source] of sources) {
    if (!/_SQL\b|\bP\d+\b|PLATFORM_MIGRATIONS/.test(source)) continue;
    for (const s of ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true).statements)
      if (ts.isVariableStatement(s))
        for (const d of s.declarationList.declarations)
          if (ts.isIdentifier(d.name) && d.initializer) {
            if (made.has(d.name.text) && /^P\d+$|_SQL$/.test(d.name.text)) twice.add(d.name.text);
            const uses = made.get(d.name.text) ?? new Set<string>();
            const look = (n: ts.Node): void => void (ts.isIdentifier(n) ? uses.add(n.text) : ts.forEachChild(n, look));
            look(d.initializer);
            made.set(d.name.text, uses);
          }
  }
  const steps = new Set<string>();
  const take = (name: string): void => {
    if (steps.has(name) || !made.has(name) || !/^(P\d+|[A-Z0-9_]+_SQL|PLATFORM_MIGRATIONS)$/.test(name)) return;
    steps.add(name);
    made.get(name)!.forEach(take);
  };
  take('PLATFORM_MIGRATIONS');
  // a step's name used for something else too would hide that something
  for (const name of steps) if (twice.has(name)) throw new Error(`« ${name} » is a database step and another constant: give one of them another name`);
  return steps;
}

export function sourceFiles(): Map<string, string> {
  const files = new Map<string, string>();
  for (const [dir, prefix] of PLACES)
    for (const e of readdirSync(join(ROOT, dir), { recursive: true, withFileTypes: true })) {
      if (!e.isFile() || !e.name.endsWith('.ts')) continue;
      const path = join(e.parentPath, e.name);
      files.set(prefix + relative(join(ROOT, dir), path).replace(/\\/g, '/'), readFileSync(path, 'utf8'));
    }
  return files;
}

export function scanAll(files = sourceFiles()): Scan {
  const steps = stepNames(files);
  const out: Scan = { writes: [], byHand: [], unread: [], tables: new Set(), temp: new Set() };
  for (const [file, source] of files) {
    if (file.startsWith('test/')) continue;
    const one = scanFile(file, source, steps);
    one.tables.forEach((t) => out.tables.add(t));
    if (LEFT_OUT.test(file)) continue;
    out.writes.push(...one.writes.filter((w) => !one.temp.has(w.table)));
    out.byHand.push(...one.byHand);
    out.unread.push(...one.unread);
  }
  return out;
}

const VERBS: Verb[] = ['add', 'change', 'delete'];

/** Table → file → what it does there, all in alphabetical order. */
export function writersOf(writes: Write[]): Map<string, Map<string, Verb[]>> {
  const sorted = <T>(m: Map<string, T>) => new Map([...m].sort(([a], [b]) => (a < b ? -1 : 1)));
  const out = new Map<string, Map<string, Verb[]>>();
  for (const w of writes) {
    const files = out.get(w.table) ?? new Map<string, Verb[]>();
    files.set(w.file, VERBS.filter((v) => v === w.verb || files.get(w.file)?.includes(v)));
    out.set(w.table, files);
  }
  for (const [table, files] of out) out.set(table, sorted(files));
  return sorted(out);
}

/** `docs/table-writers.md`, as the code says today. */
export function tableWritersMarkdown(scan: Scan): string {
  const all = writersOf(scan.writes);
  const every = all.get(ALL_SHOP_TABLES);
  all.delete(ALL_SHOP_TABLES);
  const rows = (pick: (writers: number) => boolean) =>
    [...all].filter(([, files]) => pick(files.size)).map(([table, files]) => `| \`${table}\` | ${files.size} | ${[...files].map(([f, v]) => `\`${f}\` (${v.join(', ')})`).join(' · ')} |`);
  const one = rows((n) => n === 1);
  const several = rows((n) => n > 1);
  const nobody = [...scan.tables].filter((t) => !all.has(t)).sort();
  const files = new Set(scan.writes.map((w) => w.file));
  return [
    '# Who writes which table',
    '',
    '_Written by the code (`packages/core/src/test/tablewriters.ts`, ledger S-13). Do not edit by hand: change the code, then',
    'run `npm test` with `UPDATE_TABLE_WRITERS=1` set and commit this file. `core/src/test/tablewriters.test.ts` fails when it',
    'differs from the code._',
    '',
    '## One app, on purpose',
    '',
    'Pilotix stays one app (docs/ROADMAP.md, idea 13): one code, one database. The website and the worker are two processes of',
    'that same code. A separate service needs a measured problem and a decision of the owner (AGENTS.md §3.9).',
    '',
    'What keeps the parts apart is this list. **A new line in its diff = a file that starts writing a table it did not write',
    'before.** Before accepting it: does the table already have a module that owns its rule (AGENTS.md §5)? Then call that',
    'module instead of writing its table.',
    '',
    '## How to read it',
    '',
    '- A file without a folder is in `packages/core/src`; `server/` is `apps/server/src`.',
    '- add = INSERT, change = UPDATE, delete = DELETE. `INSERT … ON CONFLICT DO UPDATE` counts as add.',
    '- The file is the one where the write is **written**: a module that calls another one’s function is not listed.',
    '- Not here: the database steps (each runs once), the demo shops and a new shop’s first rows (`seed*.ts`, `seeds/`,',
    '  `demo*.ts`), the tests, `scripts/`, and what the database does by itself (rows deleted with their parent, the triggers',
    '  that keep `platform.logins` and `product_photo_trash`).',
    '- Not seen: SQL words put together from separate texts (`[…].join`), and SQL in small letters when it is `truncate` or',
    '  `copy`, or an `update` whose `set` is in another text. Any other write that cannot be read stops the test.',
    '',
    `${all.size} tables written by ${files.size} files: ${one.length} by one file, ${several.length} by several.`,
    '',
    '## Tables written by several files',
    '',
    '| Table | Files | Written by |',
    '|---|--:|---|',
    ...several,
    '',
    '## Tables written by one file',
    '',
    '| Table | Files | Written by |',
    '|---|--:|---|',
    ...one,
    '',
    '## Every shop table at once',
    '',
    'These take the tables’ names from the database itself (every table with a `shop_id`):',
    '',
    ...[...(every ?? [])].map(([f, v]) => `- \`${f}\` (${v.join(', ')})`),
    '',
    '## Tables no file here writes',
    '',
    'Made by a database step; no file writes them by name (« every shop table at once » still counts for those with a `shop_id`):',
    '',
    ...nobody.map((t) => `- \`${t}\``),
    '',
  ].join('\n');
}
