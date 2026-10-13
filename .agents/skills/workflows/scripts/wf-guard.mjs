import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { args, need, fail, inside, plainPath, cli } from './state.mjs';
import { projectConfig, protectedPath } from './project-config.mjs';

export function words(text) {
  if (/[\r\n;$`|&<>]/.test(text)) fail('Comando composto/dinamico recusado; use caminhos literais e um comando');
  const pattern = /"[^"\r\n]*"|'[^'\r\n]*'|[^\s"']+/g;
  const found = [];
  let end = 0, match;
  while ((match = pattern.exec(text))) {
    if (text.slice(end, match.index).trim() || (end > 0 && match.index === end)) fail('Aspas/concatenacao nao resolvidas');
    found.push(match[0]); end = pattern.lastIndex;
  }
  if (text.slice(end).trim()) fail('Aspas nao resolvidas');
  return found.map(w => /^['"]/.test(w) ? w.slice(1, -1) : w);
}
function native(file) {
  if (process.platform === 'win32' && /^\/[a-z]\//i.test(file)) return `${file[1]}:${file.slice(2)}`;
  return file;
}
function physical(file) {
  file = plainPath(file);
  const tail = [];
  let existing = file;
  while (!fs.existsSync(existing)) {
    tail.unshift(path.basename(existing));
    const parent = path.dirname(existing);
    if (parent === existing) fail('Raiz de caminho inexistente');
    existing = parent;
  }
  return path.join(fs.realpathSync(existing), ...tail);
}
function absolute(file, cwd) {
  file = native(file);
  if (!file || /[*?{},\r\n$`]/.test(file) || file.startsWith('~')) fail(`Caminho nao literal: ${file}`);
  if (process.platform === 'win32' && /^(\\\\|\/\/|[a-z]:[^\\/])/i.test(file)) fail(`Caminho ambiguo/rede recusado: ${file}`);
  return physical(path.resolve(cwd, file));
}
export function roots(repo, scratch) {
  repo = physical(repo); scratch = physical(scratch);
  if (!fs.statSync(repo).isDirectory()) fail('Repo inexistente');
  if (scratch === path.parse(scratch).root || path.relative(os.homedir(), scratch) === '' || inside(repo, scratch, true)) fail('Scratch amplo ou contendo o repo');
  if (inside(scratch, path.join(repo, '.git'), true)) fail('Scratch nao pode ser .git');
  return { repo, scratch };
}
function checkTree(target) {
  let count = 0;
  function visit(file) {
    if (++count > 10000) fail('Arvore grande demais para conferir; divida o alvo');
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink()) fail(`Remocao contendo link/junction recusada: ${file}`);
    if (stat.isDirectory()) for (const name of fs.readdirSync(file)) visit(path.join(file, name));
  }
  if (fs.existsSync(target)) visit(target);
}
function deleteTargets(argv, executable) {
  const targets = [];
  for (let i = 1; i < argv.length; i++) {
    const value = argv[i];
    if (value === '--') { targets.push(...argv.slice(i + 1)); break; }
    if (value.startsWith('-')) {
      if (executable === 'rm' && /^(-[rfv]+|--recursive|--force|--verbose)$/.test(value)) continue;
      if (executable !== 'rm' && /^-(recurse|force|r|f)$/i.test(value)) continue;
      if (executable !== 'rm' && /^-(literalpath|path)$/i.test(value)) continue;
      fail(`Opcao de remocao nao suportada: ${value}`);
    }
    targets.push(value);
  }
  if (!targets.length) fail('Remocao sem alvo literal');
  return targets;
}
function flag(argv, names) {
  const i = argv.findIndex(v => names.some(n => v.toLowerCase() === n.toLowerCase()));
  if (i < 0 || !argv[i + 1]) fail(`Falta ${names.join('/')}`);
  return argv[i + 1];
}
export function inspect({ repo, scratch, cwd = repo, argv, command, role = 'executor', config }) {
  config ||= projectConfig(repo);
  if (config.present) scratch = config.scratch;
  const validated = roots(repo, scratch);
  repo = validated.repo; scratch = validated.scratch;
  cwd = plainPath(cwd);
  argv = argv || words(command || '');
  if (!Array.isArray(argv) || !argv.length || argv.some(v => typeof v !== 'string' || /[\r\n\0]/.test(v))) fail('Comando invalido');
  const exe = path.basename(argv[0]).toLowerCase().replace(/\.(exe|cmd|bat)$/, '');
  if (role === 'reviewer') {
    // Shell is not a read-only capability: even "git diff" can use an external helper.
    fail('Revisor somente-leitura: terminal recusado; use leitor de arquivos/diff do host');
  }
  if (['cmd', 'bash', 'sh', 'powershell', 'pwsh'].includes(exe)) {
    const index = argv.findIndex(v => /^(-c|\/c|-command)$/i.test(v));
    if (index >= 0) {
      const inner = argv.slice(index + 1);
      return inspect({ repo, scratch, cwd, ...(inner.length === 1 ? { command: inner[0] } : { argv: inner }), role, config });
    }
    // Script files are not a security boundary. Host sandbox still applies.
    if (!argv.some(v => /^(-file|--file)$/i.test(v)) && exe !== 'bash' && exe !== 'sh') fail('Shell sem comando literal');
  }
  if (['rm', 'remove-item', 'ri', 'del', 'erase', 'rmdir', 'rd'].includes(exe)) {
    const targets = deleteTargets(argv, exe).map(p => absolute(p, cwd));
    for (const target of targets) {
      const protectedChild = config.protectedPaths.some(p => inside(path.resolve(repo, p.split('*')[0]), target, true));
      if (protectedPath(repo, target, config) || protectedChild) fail(`Pasta protegida: ${target}`);
      if (!inside(target, scratch)) fail(`Remocao fora do scratch declarado: ${target}`);
      checkTree(target);
    }
    return { decision: 'allow', kind: 'delete', targets };
  }
  let target, destination;
  if (exe === 'mklink') {
    const values = argv.slice(1).filter(v => !/^\/(j|d|h)$/i.test(v));
    if (values.length !== 2) fail('mklink exige destino e alvo literais');
    [destination, target] = values;
  } else if (exe === 'ln') {
    if (!argv.some(v => /^(-s|--symbolic|-sf|-fs)$/.test(v))) fail('ln nao suportado');
    const values = argv.slice(1).filter(v => !v.startsWith('-'));
    if (values.length !== 2) fail('ln exige alvo e destino literais');
    [target, destination] = values;
  } else if (exe === 'new-item' && argv.some(v => /^(junction|symboliclink|hardlink)$/i.test(v))) {
    flag(argv, ['-ItemType']); target = flag(argv, ['-Value', '-Target']); destination = flag(argv, ['-Path']);
  }
  if (target) {
    target = absolute(target, cwd); destination = absolute(destination, cwd);
    if (protectedPath(repo, target, config) || protectedPath(repo, destination, config)) fail('Link envolvendo pasta protegida');
    if (inside(target, repo, true) || inside(destination, repo, true)) fail('Criacao de link/junction para ou dentro do repo recusada');
    if (!inside(destination, scratch)) fail('Destino do link fora do scratch');
    return { decision: 'allow', kind: 'link', target, destination };
  }
  if (['touch', 'cp', 'mv', 'copy-item', 'move-item', 'set-content', 'add-content', 'out-file', 'new-item', 'mkdir'].includes(exe)) {
    for (const token of argv.slice(1).filter(t => !t.startsWith('-'))) {
      if (protectedPath(repo, absolute(token, cwd), config)) fail(`Escrita em pasta protegida: ${token}`);
    }
  }
  const joined = argv.join(' ');
  if (/(remove-item|\brm\s+-|mklink|\bln\s+-s|symboliclink|junction)/i.test(joined)) fail('Operacao destrutiva embutida nao resolvida');
  return { decision: 'allow', kind: 'other', note: 'Validador de comandos, nao sandbox; scripts/interpretadores exigem isolamento do host' };
}
cli(() => {
  if (!process.argv[1]?.endsWith('wf-guard.mjs')) return;
  const options = args();
  const argv = options['command-json'] ? JSON.parse(options['command-json']) : undefined;
  console.log(JSON.stringify(inspect({ repo: need(options, 'repo'), scratch: need(options, 'scratch'),
    cwd: options.cwd, command: options['command-text'], argv, role: options.role })));
});
