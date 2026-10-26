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
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';

const START = '<!-- WORKFLOWS_START -->';
const END = '<!-- WORKFLOWS_END -->';
const RULE_FILES = ['RULES-plan.md', 'RULES-code.md', 'RULES-research.md', 'RULES-review.md', 'RULES-delegate.md'];
const FILES = ['AGENTS.md', ...RULE_FILES];
export const PLUGIN_REL_DIR = 'plugins/dsh-delegation-enforcement';
export const PLUGIN_REL_DIRS = [
  PLUGIN_REL_DIR,
  'plugins/dsh-workflow-parallel-guard',
];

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

export function isDshRoot(targetRoot, options = {}) {
  const resolved = resolve(targetRoot);
  const env = options.env ?? process.env;
  if (Array.isArray(options.dshRoots) && options.dshRoots.some((r) => resolve(r) === resolved)) {
    return true;
  }
  if (env.DSH_HOME && resolve(env.DSH_HOME) === resolved) {
    return true;
  }
  const base = basename(resolved).toLowerCase();
  if (base === '.codex' || base.startsWith('.codex') || base.includes('codex')) {
    return false;
  }
  if (base === '.dsh' || base.startsWith('.dsh') || base.includes('dsh')) {
    return true;
  }
  if (existsSync(join(resolved, 'plugins')) && statSync(join(resolved, 'plugins')).isDirectory()) {
    return true;
  }
  return false;
}

export function listPluginFiles(sourceRepoRoot, relDirs = PLUGIN_REL_DIRS) {
  if (Array.isArray(relDirs)) {
    return relDirs.flatMap((dir) => listPluginFiles(sourceRepoRoot, dir));
  }
  const relDir = relDirs;
  const absDir = join(sourceRepoRoot, ...relDir.split('/'));
  if (!existsSync(absDir) || !statSync(absDir).isDirectory()) return [];
  const entries = readdirSync(absDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  const result = [];
  for (const entry of entries) {
    if (entry.name.endsWith('.tmp')) continue;
    const childRel = `${relDir}/${entry.name}`;
    if (entry.isDirectory()) {
      result.push(...listPluginFiles(sourceRepoRoot, childRel));
    } else if (entry.isFile()) {
      result.push(childRel);
    }
  }
  return result;
}

export function resolveTargetRoots({ roots: explicitRoots = [], env = process.env, onError = fail } = {}) {
  if (explicitRoots.length > 0) {
    const resolvedRoots = explicitRoots.map((r) => resolve(r));
    for (const root of resolvedRoots) {
      if (!existsSync(root)) onError(`destino inexistente: ${root}`);
      if (!statSync(root).isDirectory()) onError(`destino nao e diretorio: ${root}`);
    }
    return resolvedRoots;
  }
  const candidates = [env.DSH_HOME, env.CODEX_HOME, join(homedir(), '.dsh'), join(homedir(), '.codex')];
  const seen = new Set();
  return candidates
    .filter(Boolean)
    .map((root) => resolve(root))
    .filter((root) => (seen.has(root) ? false : seen.add(root)))
    .filter((root) => existsSync(root) && statSync(root).isDirectory());
}

export function checkRulesSync(options = {}) {
  const defaultRepoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const sourceRepoRoot = options.repoRoot ? resolve(options.repoRoot) : defaultRepoRoot;
  const verbose = Boolean(options.verbose);
  const silent = Boolean(options.silent);
  const env = options.env ?? process.env;
  const onError = options.onError ?? ((msg) => {
    throw new Error(msg);
  });

  const roots = resolveTargetRoots({ roots: options.roots ?? [], env, onError });
  if (roots.length === 0) onError('nenhum destino encontrado (DSH_HOME, CODEX_HOME, ~/.dsh, ~/.codex)');

  const sources = new Map();
  for (const file of FILES) {
    const path = join(sourceRepoRoot, file);
    if (!existsSync(path)) onError(`arquivo de origem ausente no repositorio: ${file}`);
    const text = normalize(readFileSync(path, 'utf8'));
    if (file === 'AGENTS.md') {
      const block = managedBlock(text);
      if (block === null) onError('AGENTS.md de origem precisa de exatamente um par de marcadores WORKFLOWS, com START antes de END');
      sources.set(file, block);
    } else {
      sources.set(file, text);
    }
  }

  const pluginFiles = listPluginFiles(sourceRepoRoot);
  for (const relFile of pluginFiles) {
    const path = join(sourceRepoRoot, ...relFile.split('/'));
    sources.set(relFile, normalize(readFileSync(path, 'utf8')));
  }

  let checked = 0;
  const problems = [];

  for (const root of roots) {
    const filesForRoot =
      pluginFiles.length > 0 && isDshRoot(root, { env, dshRoots: options.dshRoots })
        ? [...FILES, ...pluginFiles]
        : FILES;

    for (const file of filesForRoot) {
      const targetPath = join(root, ...file.split('/'));
      const report = (kind, detail) => {
        problems.push({ root, file, kind });
        if (!silent) {
          console.log(detail ? `${kind}  ${root}  ${file}  (${detail})` : `${kind}  ${root}  ${file}`);
        }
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
      if (verbose && !silent) console.log(`OK  ${root}  ${file}`);
    }
  }

  return { ok: problems.length === 0, checked, roots, problems };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const { verbose, roots: explicitRoots } = parseArgs(process.argv.slice(2));
  const { ok, checked, roots, problems } = checkRulesSync({ verbose, roots: explicitRoots, onError: fail });

  if (ok) {
    console.log(`sincronizado: ${checked} arquivo(s) em ${roots.length} destino(s)`);
    process.exit(0);
  }

  console.log(`\n${problems.length} problema(s) em ${roots.length} destino(s), ${checked} arquivo(s) conferido(s). Chats novos carregariam regras divergentes.`);
  process.exit(1);
}
