#!/usr/bin/env node
// Copies this repository's rules into the host roots so new chats in any
// workspace load the same delegation contract.
//
// usage: node tools/rules-sync.mjs [--apply] [--root <path> ...]
//
// Without --apply it only reports what would change (dry run).
// AGENTS.md keeps the host's personal content: only the managed block between
// the WORKFLOWS markers is replaced, and the host's newline style is preserved.
// A host file whose markers are missing, duplicated or out of order is refused
// instead of rewritten, because a blind slice would drop personal text.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';

const START = '<!-- WORKFLOWS_START -->';
const END = '<!-- WORKFLOWS_END -->';
const RULE_FILES = ['RULES-plan.md', 'RULES-code.md', 'RULES-research.md', 'RULES-review.md', 'RULES-delegate.md'];
const ALL_FILES = ['AGENTS.md', ...RULE_FILES];
export const PLUGIN_REL_DIR = 'plugins/dsh-delegation-enforcement';
export const PLUGIN_REL_DIRS = [
  PLUGIN_REL_DIR,
  'plugins/dsh-workflow-parallel-guard',
];

function fail(message) {
  console.error(message);
  process.exit(2);
}

function parseArgs(argv) {
  const roots = [];
  let apply = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--apply') {
      apply = true;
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
  return { apply, roots };
}

const normalize = (text) => text.replace(/\r\n/g, '\n');
const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function countMarkers(text, marker) {
  return [...text.matchAll(new RegExp(escapeRe(marker), 'g'))].length;
}

// Returns the normalised managed block, or null when the file cannot be edited
// safely: markers must appear exactly once each and START must come first.
function managedBlock(text) {
  if (countMarkers(text, START) !== 1 || countMarkers(text, END) !== 1) return null;
  const start = text.indexOf(START);
  const end = text.indexOf(END);
  if (end < start) return null;
  return normalize(text.slice(start, end + END.length));
}

function dominantEol(text) {
  const crlf = (text.match(/\r\n/g) ?? []).length;
  const lf = (text.match(/\n/g) ?? []).length - crlf;
  return crlf > lf ? '\r\n' : '\n';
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

// Write each file through a temporary sibling plus rename, so an interrupted
// run cannot leave a truncated file in a host root.
function writeAtomic(path, write) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    write(tmp);
    renameSync(tmp, path);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
}

export function syncRules(options = {}) {
  const defaultRepoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const sourceRepoRoot = options.repoRoot ? resolve(options.repoRoot) : defaultRepoRoot;
  const apply = Boolean(options.apply);
  const env = options.env ?? process.env;
  const onError = options.onError ?? ((msg) => {
    throw new Error(msg);
  });

  for (const file of ALL_FILES) {
    if (!existsSync(join(sourceRepoRoot, file))) onError(`arquivo de origem ausente no repositorio: ${file}`);
  }

  const sourceAgents = normalize(readFileSync(join(sourceRepoRoot, 'AGENTS.md'), 'utf8'));
  const sourceBlock = managedBlock(sourceAgents);
  if (sourceBlock === null) {
    onError('AGENTS.md de origem precisa de exatamente um par de marcadores WORKFLOWS, com START antes de END');
  }

  const roots = resolveTargetRoots({ roots: options.roots ?? [], env, onError });
  if (roots.length === 0) onError('nenhum destino encontrado (DSH_HOME, CODEX_HOME, ~/.dsh, ~/.codex)');

  const pluginFiles = listPluginFiles(sourceRepoRoot);
  const changes = [];

  for (const root of roots) {
    const agentsPath = join(root, 'AGENTS.md');
    if (!existsSync(agentsPath)) {
      changes.push({ root, label: 'criar AGENTS.md apenas com o bloco gerenciado', path: agentsPath, content: `${sourceBlock}\n` });
    } else {
      const installed = readFileSync(agentsPath, 'utf8');
      const block = managedBlock(installed);
      if (block === null) {
        onError(`${agentsPath}: marcadores WORKFLOWS ausentes, duplicados ou fora de ordem. Nada foi escrito; corrija o arquivo manualmente.`);
      }
      if (block !== sourceBlock) {
        const eol = dominantEol(installed);
        const rendered = eol === '\r\n' ? sourceBlock.replace(/\r?\n/g, '\r\n') : sourceBlock;
        const start = installed.indexOf(START);
        const end = installed.indexOf(END) + END.length;
        changes.push({
          root,
          label: 'atualizar bloco gerenciado de AGENTS.md',
          path: agentsPath,
          content: installed.slice(0, start) + rendered + installed.slice(end),
        });
      }
    }

    for (const file of RULE_FILES) {
      const sourcePath = join(sourceRepoRoot, file);
      const targetPath = join(root, file);
      const source = normalize(readFileSync(sourcePath, 'utf8'));
      if (existsSync(targetPath) && normalize(readFileSync(targetPath, 'utf8')) === source) continue;
      changes.push({
        root,
        label: existsSync(targetPath) ? `atualizar ${file}` : `criar ${file}`,
        path: targetPath,
        copyFrom: sourcePath,
      });
    }

    if (pluginFiles.length > 0 && isDshRoot(root, { env, dshRoots: options.dshRoots })) {
      for (const relFile of pluginFiles) {
        const sourcePath = join(sourceRepoRoot, ...relFile.split('/'));
        const targetPath = join(root, ...relFile.split('/'));
        const source = normalize(readFileSync(sourcePath, 'utf8'));
        if (existsSync(targetPath) && normalize(readFileSync(targetPath, 'utf8')) === source) continue;
        changes.push({
          root,
          label: existsSync(targetPath) ? `atualizar ${relFile}` : `criar ${relFile}`,
          path: targetPath,
          copyFrom: sourcePath,
        });
      }
    }
  }

  if (apply) {
    for (const change of changes) {
      if (change.content !== undefined) writeAtomic(change.path, (tmp) => writeFileSync(tmp, change.content, 'utf8'));
      else writeAtomic(change.path, (tmp) => copyFileSync(change.copyFrom, tmp));
    }
  }

  return { applied: apply, roots, changes };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const { apply, roots: explicitRoots } = parseArgs(process.argv.slice(2));
  const { roots, changes } = syncRules({ apply, roots: explicitRoots, onError: fail });

  if (changes.length === 0) {
    console.log(`ja sincronizado em ${roots.length} destino(s)`);
    process.exit(0);
  }

  for (const change of changes) console.log(`${apply ? 'APLICADO' : 'PENDENTE'}  ${change.root}  ${change.label}`);

  if (!apply) {
    console.log(`\n${changes.length} mudanca(s). Rode com --apply para sincronizar.`);
    process.exit(0);
  }

  console.log(`\nsincronizado: ${changes.length} arquivo(s) em ${roots.length} destino(s). Chats novos usam esta versao; chats ativos mantem a carregada.`);
}
