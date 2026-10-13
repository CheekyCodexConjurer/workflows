import fs from 'node:fs';
import { git, scopePath } from './state.mjs';

// Diff only the declared task, against HEAD, without Git's executable helpers.
// Untracked files are explicit additions; no temporary staging is necessary.
export function taskDiff(book) {
  const pieces = [];
  let existing = [];
  try { git(book.repo, ['rev-parse', '--verify', '--quiet', 'HEAD']); existing = git(book.repo, ['ls-tree', '-r', '--name-only', '-z', 'HEAD']).split('\0'); }
  catch { /* Fresh disposable repositories have no HEAD yet. */ }
  for (const relative of [...book.scope].sort()) {
    const file = scopePath(book, relative);
    if (existing.includes(relative)) {
      pieces.push(git(book.repo, ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--unified=0', 'HEAD', '--', relative]));
    } else if (fs.existsSync(file)) {
      const bytes = fs.readFileSync(file);
      if (bytes.includes(0)) continue;
      const lines = bytes.toString('utf8').split(/\r?\n/); if (lines.at(-1) === '') lines.pop();
      pieces.push(`diff --git a/${relative} b/${relative}\n--- /dev/null\n+++ b/${relative}\n@@ -0,0 +1,${lines.length} @@\n${lines.map(l => `+${l}`).join('\n')}\n`);
    }
  }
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
