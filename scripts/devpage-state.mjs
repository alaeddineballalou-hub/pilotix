#!/usr/bin/env node
// The « Development Pilotix » page (owner's artifact, 1 Dec 2026): reads the plan and prints it as JSON.
// Plain parsing, no AI: docs/autopilot/LEDGER.md (tasks), docs/autopilot/DECISIONS.md (questions for the owner),
// the newest docs/weekly/*.md (the 6 gates) and git log (what happened last). The scheduled task « Pilotix — page
// Développement » runs it every hour and publishes the result as the page's file state.json; the page never reads
// GitHub. The plain-words lines the owner reads come from words.json on the branch artifact-devpage (--words): a line
// counts for the plan text it was written for (same hash); `missing` lists what needs a line (new or changed).
//   node scripts/devpage-state.mjs [--words ../devpage/words.json] [--split <dir>] > state.json   (from the repo root)
// --split also writes the page's database documents, one file each (live.json: what changes every hour; tasks-<part>.json:
// the tasks' words and text; decisions.json: the questions) and hashes.json: the task writes only the documents whose hash
// changed, so each hour stays small. The page reads those documents; state.json (the whole plan) is only its fallback.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const wordsFile = arg('--words');
const splitDir = arg('--split');
const words = wordsFile && existsSync(wordsFile) ? JSON.parse(readFileSync(wordsFile, 'utf8')) : {};

const read = (p) => readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
const hash = (s) => createHash('sha1').update(s).digest('hex').slice(0, 12);
const plain = (s) =>
  s
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();

/** One table row's cells: a pipe inside `code` or written \| stays in its cell. */
function cells(line) {
  const out = [];
  let cur = '';
  let code = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '\\' && line[i + 1] === '|') {
      cur += '|';
      i++;
    } else if (ch === '`') {
      code = !code;
      cur += ch;
    } else if (ch === '|' && !code) {
      out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  out.push(cur.trim());
  return out.slice(1, -1);
}

function sectionKey(heading) {
  if (/^Owner priority/i.test(heading)) return 'C';
  if (/^Systems track/i.test(heading)) return 'S';
  const m = /^Phase (\d)/i.exec(heading);
  return m ? `P${m[1]}` : null;
}

// ---------------------------------------------------------------- the tasks (LEDGER.md)
const ledger = read('docs/autopilot/LEDGER.md');
const sections = [];
const byId = new Map();
let sec = null;
for (const line of ledger.split('\n')) {
  const h = /^## (.+)$/.exec(line);
  if (h) {
    const key = sectionKey(h[1]);
    sec = key ? { key, heading: h[1].trim(), ids: [] } : null;
    if (sec && !sections.some((s) => s.key === key)) sections.push(sec);
    continue;
  }
  if (!sec || !line.startsWith('| ') || /^\|\s*ID\s*\|/.test(line) || /^\|\s*-/.test(line)) continue;
  const c = cells(line);
  if (c.length < 7) continue;
  const [id, text, needsRaw, decRaw, risk, statusRaw, evidence] = c;
  // a row « (moved up) … see Phase 0 » repeats a task kept in its own section
  if (/^\(moved up\)/i.test(text)) continue;
  if (byId.has(id)) continue;
  const bold = /^\*\*(.+?)\*\*/.exec(text);
  const flat = plain(text);
  let title = bold ? plain(bold[1]).replace(/\.$/, '') : flat.split(/(?<=[a-z0-9)`»])\. |: /i)[0];
  if (title.length > 150) title = `${title.slice(0, 147)}…`;
  const status = (statusRaw.toLowerCase().match(/[a-z]+/) || ['todo'])[0];
  const needs = needsRaw === '—' || !needsRaw ? [] : needsRaw.split(',').map((s) => s.trim()).filter(Boolean);
  const decisions = [...new Set((decRaw.match(/\bD\d+\b/g) || []))];
  const t = {
    id,
    section: sec.key,
    title,
    text: flat.length > 1200 ? `${flat.slice(0, 1197)}…` : flat,
    status,
    needs,
    decisions,
    risk: risk || 'normal',
    evidence: plain(evidence).slice(0, 400),
    sha: (evidence.match(/\b[0-9a-f]{7,40}\b/) || [''])[0].slice(0, 8),
    group: /^see /i.test(plain(evidence)),
    placeholder: id.endsWith('-*'),
    hash: hash(flat),
  };
  byId.set(id, t);
  sec.ids.push(id);
}
const tasks = [...byId.values()];

// ---------------------------------------------------------------- the questions (DECISIONS.md)
const decisionsText = read('docs/autopilot/DECISIONS.md');
const decisions = [];
for (const block of decisionsText.split(/\n(?=### D\d+)/).slice(1)) {
  const head = /^### (D\d+)\s*[—-]\s*(.+)$/m.exec(block);
  if (!head) continue;
  const fields = {};
  let cur = null;
  for (const line of block.split('\n').slice(1)) {
    const f = /^- ([A-Za-z ]+?):\s?(.*)$/.exec(line);
    if (f) {
      cur = f[1].toLowerCase();
      fields[cur] = f[2];
    } else if (cur && /^\s{2,}\S/.test(line)) fields[cur] += ` ${line.trim()}`;
    else if (line.trim() === '') cur = null;
  }
  const options = [];
  const opt = plain(fields.options || '');
  const parts = opt.split(/(?:^|\s)([A-F])\)\s+/);
  let want = 'A';
  for (let i = 1; i < parts.length; i += 2) {
    if (parts[i] !== want) {
      if (options.length) options[options.length - 1].text += ` ${parts[i]}) ${parts[i + 1]}`;
      continue;
    }
    const raw = (parts[i + 1] || '').trim();
    options.push({ key: parts[i], text: raw.replace(/\s*\((recommended[^)]*)\)\s*/i, ' ').trim(), recommended: /\(recommended/i.test(raw) });
    want = String.fromCharCode(want.charCodeAt(0) + 1);
  }
  const status = /open/i.test(fields.status || '') ? 'open' : 'closed';
  const answer = plain(fields.answer || '');
  const title = plain(head[2]);
  const why = plain(fields['why it needs you'] || '');
  decisions.push({
    id: head[1],
    title,
    status,
    holds: (fields.holds || '').match(/\b[A-Z]\d?-[0-9]+[a-z0-9-]*\b|\bP\d-\*|\bS-\d+[ab]?\b/g) || [],
    why,
    simple: plain(fields['in simple words'] || ''),
    options,
    answer,
    // an open question's line explains the question, a closed one's says what was chosen
    hash: hash(status === 'open' ? `open|${title}|${why}|${JSON.stringify(options)}` : `closed|${title}|${answer}`),
  });
}

// ---------------------------------------------------------------- what can run next (RUNNER.md §3)
const done = (id) => byId.get(id)?.status === 'done';
const sectionDone = (key) => tasks.filter((t) => t.section === key).every((t) => t.status === 'done');
const openDecision = (id) => decisions.find((d) => d.id === id)?.status === 'open';
function needMet(n) {
  const phase = /^(P\d) done$/i.exec(n);
  if (phase) return sectionDone(phase[1].toUpperCase());
  return done(n);
}
for (const t of tasks) t.runnable = t.status === 'todo' && !t.placeholder && t.needs.every(needMet) && !t.decisions.some(openDecision);
const leaf = tasks.filter((t) => !t.group && !t.placeholder);
const count = (list) => ({
  total: list.length,
  done: list.filter((t) => t.status === 'done').length,
  doing: list.filter((t) => t.status === 'doing').length,
  todo: list.filter((t) => t.status === 'todo').length,
  held: list.filter((t) => t.status === 'held').length,
  blocked: list.filter((t) => t.status === 'blocked').length,
});

// ---------------------------------------------------------------- the 6 gates (newest weekly checkpoint)
let weekly = null;
const gates = [];
if (existsSync('docs/weekly')) {
  const f = readdirSync('docs/weekly').filter((n) => /^\d{4}-\d{2}-\d{2}\.md$/.test(n)).sort().pop();
  if (f) {
    weekly = f.replace(/\.md$/, '');
    const w = read(`docs/weekly/${f}`);
    const part = w.split(/^## /m).find((p) => /^6 hard gates/i.test(p)) || '';
    for (const line of part.split('\n')) {
      if (!/^\|\s*\d+\s*\|/.test(line)) continue;
      const [n, gate, status, why] = cells(line);
      gates.push({ n: Number(n), gate: plain(gate), status: plain(status), why: plain(why || '') });
    }
  }
}

// ---------------------------------------------------------------- what happened last (git)
const git = (...a) => {
  try {
    return execFileSync('git', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
};
const activity = git('log', '-20', '--format=%h%x09%cI%x09%s')
  .split('\n')
  .filter(Boolean)
  .map((l) => {
    const [sha, at, subject] = l.split('\t');
    return { sha, at, subject: subject.slice(0, 200) };
  });
const auto = activity.find((a) => /^(Autopilot|Ledger)\b/.test(a.subject));
const lastDone = activity
  .flatMap((a) => [...a.subject.matchAll(/\b([CPST]\d?-[0-9]+[a-z0-9-]*)\s+done\b/gi)].map((m) => ({ id: m[1], at: a.at, sha: a.sha })))
  .slice(0, 8);

// ---------------------------------------------------------------- the autopilot itself: working now, between runs, stopped
// Its heartbeat (RUNNER §1.5, branch artifact-autopilot) and its work branches preview/ap-*: the task fetches them first
//   git fetch -q --depth=1 origin artifact-autopilot:refs/remotes/origin/artifact-autopilot
//   git fetch -q --depth=1 origin '+refs/heads/preview/ap-*:refs/remotes/origin/preview/ap-*'
const pausedText = existsSync('docs/autopilot/PAUSED') ? read('docs/autopilot/PAUSED').trim().slice(0, 300) : null;
let heartbeat = null;
try {
  const h = JSON.parse(git('show', 'origin/artifact-autopilot:autopilot.json') || 'null');
  if (h && typeof h === 'object')
    heartbeat = { state: String(h.state || ''), task: String(h.task || ''), step: String(h.step || '').slice(0, 160), at: String(h.at || ''), run: String(h.run || '') };
} catch {
  heartbeat = null;
}
const branches = git('for-each-ref', '--sort=-committerdate', '--count=5', '--format=%(refname:short)%09%(committerdate:iso-strict)%09%(subject)', 'refs/remotes/origin/preview/ap-*')
  .split('\n')
  .filter(Boolean)
  .map((l) => {
    const [ref, at, subject] = l.split('\t');
    return { branch: ref.replace(/^origin\//, ''), task: ref.replace(/^origin\/preview\/ap-/, ''), at, subject: (subject || '').slice(0, 160) };
  });

// ---------------------------------------------------------------- plain words (words.json, branch artifact-devpage)
const missing = { sections: [], tasks: [], decisions: [] };
for (const s of sections) {
  s.title = words.sections?.[s.key] || '';
  if (!s.title) missing.sections.push(s.key);
}
for (const t of tasks) {
  const w = words.tasks?.[t.id];
  // a task line written for an older text still reads well (notes get added); it is listed to be written again
  t.simple = w?.words || '';
  if (!w || w.hash !== t.hash) missing.tasks.push(t.id);
}
for (const d of decisions) {
  const w = words.decisions?.[d.id];
  const fresh = w && w.hash === d.hash ? w.words : '';
  if (d.status === 'open') {
    // the plan's own « In simple words » wins; otherwise the line written for this exact question
    if (!d.simple) d.simple = fresh;
    if (!d.simple) missing.decisions.push(d.id);
  } else {
    d.summary = fresh;
    if (!fresh) missing.decisions.push(d.id);
  }
}

const head = git('log', '-1', '--format=%h%x09%cI%x09%s').split('\t');
const state = {
  commit: { sha: head[0] || '', at: head[1] || '', subject: (head[2] || '').slice(0, 200) },
  paused: pausedText !== null,
  autopilot: { paused: pausedText !== null, pausedText, heartbeat, branches },
  sections: sections.map((s) => ({ key: s.key, heading: s.heading, title: s.title, ids: s.ids, counts: count(leaf.filter((t) => t.section === s.key)) })),
  tasks,
  counts: count(leaf),
  doing: leaf.filter((t) => t.status === 'doing').map((t) => t.id),
  next: tasks.filter((t) => t.runnable).slice(0, 3).map((t) => t.id),
  held: leaf.filter((t) => t.status === 'held' || t.status === 'blocked').map((t) => t.id),
  open: decisions.filter((d) => d.status === 'open').map((d) => d.id),
  lastAutopilot: auto ? { sha: auto.sha, at: auto.at, subject: auto.subject } : null,
  lastDone,
  activity: activity.slice(0, 12),
  decisions,
  weekly,
  gates,
  missing,
};
// contentHash: the same plan gives the same hash, so the task republishes only when something changed
const generatedAt = new Date().toISOString();
console.log(JSON.stringify({ generatedAt, contentHash: hash(JSON.stringify(state)), ...state }, null, 1));

if (splitDir) {
  mkdirSync(splitDir, { recursive: true });
  const docs = {};
  const cut = (s, n) => (s && s.length > n ? `${s.slice(0, n - 1)}…` : s || '');
  // what changes every hour: statuses, what runs, the autopilot, the gates; a note only for the tasks that wait
  const live = {
    commit: state.commit,
    paused: state.paused,
    autopilot: { ...state.autopilot, branches: state.autopilot.branches.slice(0, 3) },
    sections: state.sections,
    counts: state.counts,
    doing: state.doing,
    next: state.next,
    held: state.held,
    open: state.open,
    lastAutopilot: state.lastAutopilot,
    lastDone: state.lastDone.slice(0, 5),
    activity: state.activity.slice(0, 8),
    statuses: Object.fromEntries(tasks.map((t) => [t.id, t.status])),
    notes: Object.fromEntries(tasks.filter((t) => ['held', 'blocked', 'doing'].includes(t.status)).map((t) => [t.id, cut(t.evidence, 220)])),
    weekly: state.weekly,
    gates: state.gates,
  };
  docs.live = { generatedAt, contentHash: hash(JSON.stringify(live)), ...live };
  // the tasks' words and text: they change only when the ledger's text or a plain-words line changes
  for (const s of sections)
    docs[`tasks-${s.key}`] = {
      key: s.key,
      tasks: tasks
        .filter((t) => t.section === s.key)
        .map((t) => ({ id: t.id, title: t.title, simple: t.simple, needs: t.needs, decisions: t.decisions, risk: t.risk, text: cut(t.text, 360), group: t.group, placeholder: t.placeholder })),
    };
  // an answered question only needs its line in the history; an open one needs everything
  docs.decisions = {
    decisions: decisions.map((d) => (d.status === 'open' ? { ...d, answer: cut(d.answer, 400) } : { id: d.id, title: d.title, status: d.status, summary: d.summary || cut(d.answer, 160) })),
  };
  const hashes = {};
  for (const [name, data] of Object.entries(docs)) {
    const { generatedAt: _g, ...rest } = data;
    hashes[name] = hash(JSON.stringify(rest));
    writeFileSync(join(splitDir, `${name}.json`), JSON.stringify(data));
  }
  writeFileSync(join(splitDir, 'hashes.json'), JSON.stringify(hashes));
}
