#!/usr/bin/env node
// Verifies that the rules installed in the host roots match this repository,
// so a new chat in any workspace loads the same delegation contract.
//
// usage: node tools/rules-sync-check.mjs [--verbose] [--root <path> ...]
//
// Targets: $DSH_HOME, $CODEX_HOME, <home>/.dsh and <home>/.codex (existing only).
// Passing --root checks only the given roots, and a missing root is an error.
// AGENTS.md is compared by managed block only, because personal content outside
// the block belongs to the host. Newline style is ignored: CRLF and LF are equal.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';

const START = '<!-- WORKFLOWS_START -->';
const END = '<!-- WORKFLOWS_END -->';
const RULE_FILES = ['RULES-plan.md', 'RULES-code.md', 'RULES-research.md', 'RULES-review.md', 'RULES-delegate.md'];
const FILES = ['AGENTS.md', ...RULE_FILES];

// The comparison below is byte-for-byte against the repository, so a host that
// is behind always fails, whatever words the rules use. There is deliberately no
// wording checklist here: it would fail on a host that is already identical
// after a legitimate rule rewrite, and it cannot be satisfied by syncing.

function fail(message) {
  console.error(message);
  process.exit(2);
}

function parseArgs(argv) {
  const roots = [];
  let verbose = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--verbose') {
      verbose = true;
      continue;
    }
    if (arg === '--root') {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) fail('--root exige um caminho');
      roots.push(resolve(value));
      index += 1;
      continue;
    }
    if (arg.startsWith('--root=')) {
      const value = arg.slice('--root='.length);
      if (!value) fail('--root exige um caminho');
      roots.push(resolve(value));
      continue;
    }
    fail(`argumento desconhecido: ${arg}`);
  }
  return { verbose, roots };
}

const normalize = (text) => text.replace(/\r\n/g, '\n');
const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function countMarkers(text, marker) {
  return [...text.matchAll(new RegExp(escapeRe(marker), 'g'))].length;
}

function managedBlock(text) {
  if (countMarkers(text, START) !== 1 || countMarkers(text, END) !== 1) return null;
  const start = text.indexOf(START);
  const end = text.indexOf(END);
  if (end < start) return null;
  return normalize(text.slice(start, end + END.length));
}

const { verbose, roots: explicitRoots } = parseArgs(process.argv.slice(2));
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

if (explicitRoots.length > 0) {
  for (const root of explicitRoots) {
    if (!existsSync(root)) fail(`destino inexistente: ${root}`);
    if (!statSync(root).isDirectory()) fail(`destino nao e diretorio: ${root}`);
  }
}

function targets() {
  if (explicitRoots.length > 0) return explicitRoots;
  const candidates = [process.env.DSH_HOME, process.env.CODEX_HOME, join(homedir(), '.dsh'), join(homedir(), '.codex')];
  const seen = new Set();
  return candidates
    .filter(Boolean)
    .map((root) => resolve(root))
    .filter((root) => (seen.has(root) ? false : seen.add(root)))
    .filter((root) => existsSync(root) && statSync(root).isDirectory());
}

const sources = new Map();
for (const file of FILES) {
  const path = join(repoRoot, file);
  if (!existsSync(path)) fail(`arquivo de origem ausente no repositorio: ${file}`);
  const text = normalize(readFileSync(path, 'utf8'));
  if (file === 'AGENTS.md') {
    const block = managedBlock(text);
    if (block === null) fail('AGENTS.md de origem precisa de exatamente um par de marcadores WORKFLOWS, com START antes de END');
    sources.set(file, block);
  } else {
    sources.set(file, text);
  }
}

const roots = targets();
if (roots.length === 0) fail('nenhum destino encontrado (DSH_HOME, CODEX_HOME, ~/.dsh, ~/.codex)');

let checked = 0;
const problems = [];

for (const root of roots) {
  for (const file of FILES) {
    const targetPath = join(root, file);
    const report = (kind, detail) => {
      problems.push({ root, file, kind });
      console.log(detail ? `${kind}  ${root}  ${file}  (${detail})` : `${kind}  ${root}  ${file}`);
    };
    if (!existsSync(targetPath)) {
      report('FALTA');
      continue;
    }
    const installed = normalize(readFileSync(targetPath, 'utf8'));
    const compared = file === 'AGENTS.md' ? managedBlock(installed) : installed;
    if (compared === null) {
      report('SEM BLOCO', 'marcadores ausentes, duplicados ou fora de ordem');
      continue;
    }
    checked += 1;
    if (compared !== sources.get(file)) {
      report('DIVERGE');
      continue;
    }
    if (verbose) console.log(`OK  ${root}  ${file}`);
  }
}

if (problems.length === 0) {
  console.log(`sincronizado: ${checked} arquivo(s) em ${roots.length} destino(s)`);
  process.exit(0);
}

console.log(`\n${problems.length} problema(s) em ${roots.length} destino(s), ${checked} arquivo(s) conferido(s). Chats novos carregariam regras divergentes.`);
process.exit(1);
