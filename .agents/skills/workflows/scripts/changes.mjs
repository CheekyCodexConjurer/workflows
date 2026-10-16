import fs from 'node:fs';
import { git, scopePath } from './state.mjs';

// Diff only the declared task, against HEAD, without Git's executable helpers.
// Untracked files are explicit additions; no temporary staging is necessary.
//
// ONE git process per RUN of consecutive tracked paths, instead of one process per scope path:
// the per-file spawn dominated the cost. Measured against the previous implementation on this
// repository's own scope shapes (median of 5, bytes compared every round): 43 files went 3330 ms
// -> 288 ms (11.6x) and 81 files 5675 ms -> 304 ms (18.7x).
//
// Parity with the per-file semantics is EXACT for every scope that has no repeated path, which is
// the only shape `wf-ledger` produces in practice. Two differences are deliberate and pinned by
// `tests/wf-watch.test.mjs`, both with no effect downstream (`wf-gate` reads the changed-file set
// through `new Set`, and `changedRanges`/`newControls` are order-independent):
//   - a REPEATED path in `scope` yields ONE piece here, not one per occurrence: the same file
//     cannot be two different deliveries, so the duplicate is normalised away;
//   - paths are ordered by UTF-8 BYTES, matching git, where a plain `.sort()` would use UTF-16
//     code units and reorder non-BMP names relative to git's output. This is observable ONLY for
//     untracked paths (our code emits those); for tracked paths the whole run goes to git in one
//     call and git re-sorts them itself, which is why the test pins both halves separately.
//
// BATCH only chunks the RUNS so a single spawn stays well inside the interpreter's limits for the
// scopes this repository has (the largest scope here is 97 tracked paths, longest 66 chars, so a
// full 200-path batch is ~3.5k chars against a ~32.7k limit). It is NOT a guarantee for arbitrary
// path lengths: a scope of 200 paths of ~164 chars each would still exceed the Windows command-line
// limit. That is unreachable from `wf-ledger` scope in practice and is stated here rather than
// promised away.
const BATCH = 200;
export function taskDiff(book) {
  const pieces = [];
  let existing = [];
  try { git(book.repo, ['rev-parse', '--verify', '--quiet', 'HEAD']); existing = git(book.repo, ['ls-tree', '-r', '--name-only', '-z', 'HEAD']).split('\0'); }
  catch { /* Fresh disposable repositories have no HEAD yet. */ }
  const tracked = new Set(existing);
  const flush = run => { if (run.length) pieces.push(git(book.repo, ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--unified=0', 'HEAD', '--', ...run])); };
  // Byte order + de-duplication, so the concatenated result matches git's own ordering and holds
  // one piece per file. `seen` is what makes the duplicate rule above true.
  const seen = new Set();
  const ordered = [...book.scope]
    .filter(relative => !seen.has(relative) && (seen.add(relative), true))
    .sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  let run = [];
  for (const relative of ordered) {
    // Every scope path is validated BEFORE being handed to git, exactly as the per-file version did:
    // `scopePath` refuses a path that escapes the repository with "Fora da tarefa", while git would
    // fail deep inside the spawn with a confusing "outside repository" error.
    const file = scopePath(book, relative);
    if (tracked.has(relative)) {
      run.push(relative);
      if (run.length >= BATCH) { flush(run); run = []; }
      continue;
    }
    flush(run); run = [];
    if (!fs.existsSync(file)) continue;
    const bytes = fs.readFileSync(file);
    if (bytes.includes(0)) continue;
    const lines = bytes.toString('utf8').split(/\r?\n/); if (lines.at(-1) === '') lines.pop();
    pieces.push(`diff --git a/${relative} b/${relative}\n--- /dev/null\n+++ b/${relative}\n@@ -0,0 +1,${lines.length} @@\n${lines.map(l => `+${l}`).join('\n')}\n`);
  }
  flush(run);
  return pieces.join('');
}
export function changedRanges(diff) {
  const ranges = {}; let file;
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith('+++ b/')) { file = line.slice(6); ranges[file] ||= []; }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunk && file) {
      const start = Number(hunk[1]), count = hunk[2] === undefined ? 1 : Number(hunk[2]);
      if (count) ranges[file].push([start, start + count - 1]);
    }
  }
  return ranges;
}
export function newControls(diff) {
  const added = new Set(), removed = new Set();
  for (const line of diff.split(/\r?\n/)) {
    if (!/^[+-]/.test(line) || /^(\+\+\+ |--- )/.test(line)) continue;
    const set = line[0] === '+' ? added : removed;
    for (const match of line.matchAll(/(?:process\.env\.|\$env:|getenv\(['"]|environ\[['"])([A-Za-z_][\w]*)/g)) set.add(`env:${match[1]}`);
    for (const match of line.matchAll(/--([A-Za-z][\w-]*)/g)) set.add(`flag:--${match[1]}`);
  }
  return [...added].filter(name => !removed.has(name)).sort();
}
