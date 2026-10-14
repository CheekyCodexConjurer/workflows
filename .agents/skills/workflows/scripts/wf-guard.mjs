import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { args, need, fail, inside, plainPath, cli, readJson, ledger, noWriteModes } from './state.mjs';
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
// Flags that take no value at all, so they never consume the following token.
const switchFlags = /^-(force|recurse|verbose|debug|nonewline|append|passthru|confirm|whatif|wait|update|container|asplaintext|symboliclink|junction|hardlink|compress|noprefix|remove|quiet|silent|p|r|f|v|n)$/i;
// Flags whose value IS a filesystem path: their value is a real write target.
const pathFlags = /^-(path|literalpath|destination|target|outfile|fullname|childpath|parentpath|file|t)$/i;
// Flags whose value is DATA (source text, a name, a type, an encoding): never a target.
// Reading these as paths is what produced the measured false positives, e.g.
// `Set-Content -Path <in-scope> -Value x` failing with "Fora da tarefa: x".
const dataFlags = /^-(value|inputobject|itemtype|name|namespace|encoding|stream|filter|include|exclude|erroraction|warningaction|informationaction|verboseaction|totalcount|first|last|skip|delimiter|separator|header|width|wrap|credential|argumentlist|computername|property|expandproperty|literalvalue|replace|newvalue)$/i;
export function writeTargets(tokens, exe = '') {
  const isCopy = ['cp', 'copy', 'copy-item'].includes(exe.toLowerCase());
  const hasDest = tokens.some((t, i) => /^-(destination|target|outfile)$/i.test(t) && tokens[i + 1]);
  const targets = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === '--') {
      const rest = tokens.slice(i + 1).filter(t => !t.startsWith('-'));
      if (isCopy && !hasDest && rest.length > 1) targets.push(rest.at(-1));
      else targets.push(...rest);
      break;
    }
    if (!token.startsWith('-')) { targets.push(token); continue; }
    if (switchFlags.test(token)) continue;
    const value = tokens[i + 1];
    if (value === undefined || value.startsWith('-')) continue;
    if (pathFlags.test(token)) { targets.push(value); i++; continue; }
    // A known data flag contributes no target. An unclassified flag keeps its value
    // as a candidate, so an unknown destination spelling is still checked.
    if (dataFlags.test(token)) { i++; continue; }
    targets.push(value); i++;
  }
  if (isCopy && !hasDest && targets.length > 1) return [targets.at(-1)];
  return targets;
}
// Destructive Git history/worktree operations are blocked by default. A literal authorization
// (recorded in the book, or passed by the host) is required to run any of them. Read-only
// queries stay allowed so legitimate inspection never regresses.
export const destructiveGit = [
  { name: 'reset', sub: 'reset', why: 'git reset descarta trabalho' },
  // `-f`/`-d`/`-x` in a short cluster, plus the long forms. `--force=` is accepted by git;
  // `--dry-run`/`-n` is a preview and is cancelled below instead of being read as force.
  { name: 'clean', sub: 'clean', flags: /^(-[a-z]*[fdx]|--force$|--(?:force|dir|ignored)(?:=|$))/i, cancel: previewClean, why: 'git clean apaga arquivos nao rastreados' },
  { name: 'checkout', sub: 'checkout', discard: true, why: 'git checkout descarta alteracoes locais' },
  // `switch -f`/`--discard-changes` throws away local modifications; `-C`/`--force-create` resets a
  // branch. Verified against real git: `git switch -f outra` replaced an edited file with HEAD.
  // A plain `switch <branch>` is the safe analogue of `checkout <branch>` and stays allowed.
  { name: 'switch', sub: 'switch', flags: /^(-[a-z]*[fC]|--(?:force|discard-changes|force-create))$/, why: 'git switch -f descarta alteracoes locais' },
  // `checkout-index -f` overwrites working-tree files from the index. Verified against real git:
  // `git checkout-index -a -f` restored an edited file. Without `-f` it refuses to overwrite.
  { name: 'checkout-index', sub: 'checkout-index', flags: /^(-[a-z]*f[a-z]*|--force)$/i, why: 'git checkout-index -f sobrescreve o working tree' },
  { name: 'restore', sub: 'restore', why: 'git restore descarta alteracoes locais' },
  // `push --dry-run` only reports what would be sent; nothing leaves the machine.
  { name: 'push', sub: 'push', cancel: previewExact, why: 'publicacao remota nao autorizada' },
  { name: 'pull', sub: 'pull', why: 'git pull altera historico/working tree' },
  { name: 'merge', sub: 'merge', why: 'git merge altera historico' },
  { name: 'rebase', sub: 'rebase', why: 'git rebase reescreve historico' },
  { name: 'stash', sub: 'stash', words: ['drop', 'clear'], why: 'descarte de stash e irreversivel' },
  // `-d`/`--delete` removes the branch; `-f`/`--force` moves it without checkout. Both verified
  // against real git (`git branch -f outra master` moved `outra`). One rule per subcommand: the
  // lookup below takes the first match, so a second entry for the same sub would never be reached.
  { name: 'branch', sub: 'branch', flags: /^(-[a-zA-Z]*[dDMfC][a-zA-Z]*|--(?:delete|force|move|copy))$/, why: 'remocao ou movimento de branch nao autorizado' },
  // Same pairing for tags: `-d` deletes, `-f` moves an existing tag (verified: `v1` 9fbb1f9 -> 3cd2e84).
  { name: 'tag', sub: 'tag', flags: /^(-[dD]|--delete|-f|--force)$/, why: 'remocao ou movimento de tag nao autorizado' },
  // `update-ref` moves a ref in every positional form: `-d` deletes it, and the plain
  // `update-ref <ref> <value>` / `update-ref HEAD <value>` rewrites it. Verified against real
  // git: `git update-ref HEAD HEAD~1` really moves HEAD. The ONE exception is `--stdin` carrying
  // only `verify` commands, which is a read (verified: `update-ref --stdin` with `verify` exits 0
  // and changes nothing), so that form is cancelled. `--help`/no args just print usage.
  { name: 'update-ref', sub: 'update-ref', cancel: previewUpdateRef, why: 'movimento direto de ref' },
  { name: 'reflog', sub: 'reflog', words: ['delete', 'expire'], why: 'descarte de reflog' },
  { name: 'filter-branch', sub: 'filter-branch', why: 'reescrita de historico' },
  { name: 'gc', sub: 'gc', flags: /^--prune/, why: 'poda agressiva de objetos' },
  // `read-tree -u`/`--reset -u` writes the index into the working tree. Verified against real git:
  // with a staged change present, `read-tree -m -u HEAD` cleared both the staged change and the
  // working-tree edit. Only the `-u`/`--reset` forms touch disk; a plain `read-tree` writes the
  // index alone, which is still a state change but not a worktree discard, so it is gated on `-u`.
  { name: 'read-tree', sub: 'read-tree', flags: /^(-[a-z]*u|--reset|--reset=)/i, why: 'git read-tree -u sobrescreve o working tree' },
  { name: 'apply', sub: 'apply', words: ['-R', '--reverse'], why: 'git apply -R reverte alteracoes do working tree' },
  // `symbolic-ref` retargets or DELETES HEAD/refs. Verified against real git:
  // `git symbolic-ref HEAD refs/heads/outra` moved HEAD and `git symbolic-ref -d refs/heads/alias`
  // deleted a real symbolic ref. Only the one-positional READ form is safe, so block unless the
  // call is exactly a read: `--short`/`-q` plus a single ref, and no `-d`/`--delete`/`-m`.
  { name: 'symbolic-ref', sub: 'symbolic-ref', when: parts => !readOnlySymbolicRef(parts), why: 'git symbolic-ref redireciona ou apaga ref' },
  // `am --abort`/`cherry-pick --abort`/`bisect reset` discard in-progress work and restore state.
  { name: 'am', sub: 'am', words: ['--abort'], why: 'abortar am descarta a aplicacao em andamento' },
  { name: 'cherry-pick', sub: 'cherry-pick', words: ['--abort'], why: 'abortar cherry-pick descarta trabalho' },
  { name: 'bisect', sub: 'bisect', words: ['reset'], why: 'bisect reset descarta o estado da bisseccao' },
  { name: 'worktree', sub: 'worktree', words: ['remove', 'prune'], why: 'remocao de worktree nao autorizada' },
  { name: 'commit-amend', sub: 'commit', flags: /^--amend(?:=|$)/, why: 'git commit --amend reescreve historico' },
  { name: 'replace', sub: 'replace', when: parts => parts.some(v => /^(-[dDf]|--delete|--force|--graft)$/.test(v)) || parts.filter(v => !v.startsWith('-')).length >= 2, why: 'git replace altera/remove refs de substituicao' },
  { name: 'notes', sub: 'notes', words: ['remove', 'prune', 'clear'], why: 'git notes remove/prune apaga notas' },
  { name: 'update-index', sub: 'update-index', flags: /^--(?:force-remove|remove|assume-unchanged|skip-worktree)$/, why: 'git update-index altera rastreamento do indice' },
  { name: 'submodule', sub: 'submodule', words: ['deinit'], why: 'git submodule deinit desregistra submodulo' },
  { name: 'remote', sub: 'remote', words: ['remove', 'rm', 'set-url', 'prune'], why: 'git remote altera/remove remoto' },
  { name: 'prune', sub: 'prune', why: 'git prune remove objetos' }
];
// Force flags discard local work even without an explicit pathspec, so they block on their own.
const forceFlags = /^(-f|--force)$/i;
// A preview flag makes git print what it would do and change nothing. Verified against real git:
// `clean -nd/-ndx/-nx` report "Would remove ..." and leave the tree intact, and `push --dry-run`
// adds no commit to the remote. A preview must win over `-f`/`-d`/`-x`, never be read as one.
// `clean`: `-n` is dry-run and wins in any cluster position (`-ndf`, `-fn`), matching real git.
function previewClean(args) {
  return args.some(v => /^-[a-z]*n[a-z]*$/i.test(v)) || args.some(v => /^--dry-run$/i.test(v));
}
// `push`: only the exact `-n`/`--dry-run` forms; combined clusters are not assumed to be previews.
function previewExact(args) {
  return args.some(v => /^(-n|--dry-run)$/i.test(v));
}
// `symbolic-ref` is safe ONLY in its read form: an optional quiet/short flag plus exactly one ref,
// with no writing flag. `-d`/`--delete` (deletes a symbolic ref, verified against real git) and
// `-m` (reflog message, implies a write) must never be treated as reads. Counting non-flag
// arguments alone was insufficient: `-d <ref>` has only one positional and writes.
function readOnlySymbolicRef(parts) {
  if (parts.some(v => /^(-d|--delete|-m|--mute)$/i.test(v))) return false;
  const values = parts.filter(v => !v.startsWith('-'));
  return values.length === 1;
}
// `update-ref` has no read-only positional form, but `--stdin` fed only `verify` lines is a pure
// read (verified against real git: exit 0, no ref changed). We cannot see stdin, so ANY other
// stdin verb (`update`, `create`, `delete`, `symref-*`) keeps the command blocked; only the
// explicitly verify-shaped invocation is cancelled.
function previewUpdateRef(args) {
  const stdin = args.some(v => v === '--stdin');
  if (!stdin) return false;
  const verbs = args.filter(v => /^(update|create|delete|symref-update|symref-create|symref-delete)$/i.test(v));
  return verbs.length === 0;
}
// Git global options precede the subcommand and may consume the following token as their value.
// Stripping only a bare `-c` was a real bypass: in `git -C . reset --hard` and
// `git -c k=v reset --hard` the VALUE (`.` / `k=v`) became the first non-flag token, matched no
// rule, and the destructive subcommand was allowed. Verified end-to-end through the host hook:
// `git -C . reset --hard` really discarded uncommitted work. Each entry below is a global option
// that takes a value, so its value is consumed along with it.
const gitGlobalValueOptions = new Set([
  '-c', '-C', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--super-prefix', '--config-env', '--attr-source'
]);
// Options that take NO value must still be dropped so they are not mistaken for a subcommand.
const gitGlobalBareOptions = new Set([
  '-p', '--paginate', '-P', '--no-pager', '--bare', '--no-replace-objects', '--literal-pathspecs',
  '--glob-pathspecs', '--noglob-pathspecs', '--icase-pathspecs', '--no-optional-locks', '--version', '--help'
]);
// Returns the argument list with git global options removed, so the subcommand is always found.
// IMPORTANT: only KNOWN global options BEFORE the subcommand are dropped. Once the subcommand
// token is reached, it and all remaining arguments are preserved untouched.
export function stripGitGlobals(argv) {
  const out = [];
  const tokens = argv.slice(1);
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === '--') { out.push(...tokens.slice(i)); break; }
    if (!token.startsWith('-')) { out.push(...tokens.slice(i)); break; }
    // The `--opt=value` single-token form: drop it whole when `opt` is a known global.
    if (token.startsWith('--') && token.includes('=')) {
      if (gitGlobalValueOptions.has(token.slice(0, token.indexOf('=')))) continue;
      out.push(token); continue;
    }
    // The two-token form `--opt value` / `-c value`: drop the option AND its value.
    if (gitGlobalValueOptions.has(token)) { i++; continue; }
    if (gitGlobalBareOptions.has(token)) continue;
    out.push(token);
  }
  return out;
}
export function gitDestructive(argv) {
  const args = stripGitGlobals(argv);
  const sub = args.find(v => !v.startsWith('-'));
  if (!sub) return null;
  const after = args.slice(args.indexOf(sub) + 1);
  const found = destructiveGit.find(item => item.sub === sub);
  if (!found) return null;
  if (found.cancel && found.cancel(args)) return null;
  // A rule may need to count arguments rather than match a flag (e.g. `symbolic-ref <ref>` reads,
  // `symbolic-ref <ref> <value>` writes). `when` receives the tokens after the subcommand.
  if (found.when && !found.when(after)) return null;
  if (found.flags && !args.some(v => found.flags.test(v))) return null;
  if (found.words && !after.some(v => found.words.includes(v))) return null;
  if (found.discard) {
    // `checkout` is destructive with: a force flag, an explicit discard pathspec (`--`, `.`, `*`),
    // or no argument at all. A plain branch/tag switch stays allowed.
    const discards = after.some(v => forceFlags.test(v))
      || after.includes('--') || after.some(v => /^\.$|^\.\/|^\*$/.test(v)) || after.length === 0;
    if (!discards) return null;
  }
  return found;
}
function gitVerdict(argv, { authorized }) {
  const found = gitDestructive(argv);
  if (!found) return null;
  const literal = `git ${found.name}`;
  // Authorization is literal: the specific operation, the exact command, or the umbrella item.
  const allowed = [literal, argv.join(' '), 'git-destrutivo'];
  if ([...authorized].some(a => allowed.includes(a))) return null;
  fail(`Git destrutivo bloqueado (${found.name}): ${found.why}. Sem autorizacao literal registrada no livro; leitura/consulta permanece liberada`);
}
function gitRepoCheck(argv, repo, cwd) {
  const tokens = argv.slice(1);
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === '--' || !token.startsWith('-')) break;
    let opt = token, val = tokens[i + 1];
    if (token.startsWith('--') && token.includes('=')) {
      opt = token.slice(0, token.indexOf('=')); val = token.slice(token.indexOf('=') + 1);
    } else if (['-C', '--git-dir', '--work-tree'].includes(opt)) {
      i++;
    } else { continue; }
    if (['-C', '--git-dir', '--work-tree'].includes(opt) && val) {
      const resolved = physical(path.resolve(cwd, native(val)));
      if (!inside(resolved, repo, true)) fail('Fora da tarefa: git aponta para fora do repositorio');
    }
  }
}
function isGitReadOnly(argv) {
  const args = stripGitGlobals(argv);
  const sub = args.find(v => !v.startsWith('-'));
  if (!sub) return true;
  if (['status', 'log', 'diff', 'show', 'rev-parse', 'ls-files', 'ls-tree', 'cat-file', 'check-ignore', 'config', 'describe', 'shortlog'].includes(sub)) return true;
  if (sub === 'symbolic-ref') return readOnlySymbolicRef(args.slice(args.indexOf(sub) + 1));
  if (sub === 'branch') return args.includes('--list') || args.includes('--show-current') || args.filter(v => !v.startsWith('-')).length === 1;
  if (sub === 'tag') return args.includes('-l') || args.includes('--list') || args.filter(v => !v.startsWith('-')).length === 1;
  if (sub === 'remote') return args.includes('-v') || args.filter(v => !v.startsWith('-')).length === 1;
  if (sub === 'stash' || sub === 'worktree') return args.includes('list');
  return false;
}
export function inspect({ repo, scratch, cwd = repo, argv, command, role = 'executor', config, scope, authorized = [], book, mode }) {
  config ||= projectConfig(repo);
  if (config.present) scratch = config.scratch;
  const validated = roots(repo, scratch);
  repo = validated.repo; scratch = validated.scratch;
  cwd = plainPath(cwd);
  argv = argv || words(command || '');
  if (!Array.isArray(argv) || !argv.length || argv.some(v => typeof v !== 'string' || /[\r\n\0]/.test(v))) fail('Comando invalido');
  const exe = path.basename(argv[0]).toLowerCase().replace(/\.(exe|cmd|bat)$/, '');
  const activeMode = mode || book?.mode;
  if (role === 'reviewer') {
    // Shell is not a read-only capability: even "git diff" can use an external helper.
    fail('Revisor somente-leitura: terminal recusado; use leitor de arquivos/diff do host');
  }
  if (['cmd', 'bash', 'sh', 'powershell', 'pwsh'].includes(exe)) {
    const index = argv.findIndex(v => /^(-c|\/c|-command)$/i.test(v));
    if (index >= 0) {
      const inner = argv.slice(index + 1);
      return inspect({ repo, scratch, cwd, ...(inner.length === 1 ? { command: inner[0] } : { argv: inner }), role, config, scope, authorized, book, mode: activeMode });
    }
    // Script files are not a security boundary. Host sandbox still applies.
    if (!argv.some(v => /^(-file|--file)$/i.test(v)) && exe !== 'bash' && exe !== 'sh') fail('Shell sem comando literal');
  }
  if (exe === 'git') {
    const quoted = new Set([...(book?.authorizations || []).map(a => a.item), ...authorized]);
    gitRepoCheck(argv, repo, cwd);
    if (noWriteModes.includes(activeMode)) {
      const isCodegraphUntrack = argv.join(' ').includes('rm') && argv.includes('.codegraph');
      if (!isGitReadOnly(argv) && !isCodegraphUntrack) {
        fail(`Modo ${activeMode} somente-leitura: git mutante recusado`);
      }
    }
    const blocked = gitVerdict(argv, { authorized: quoted });
    if (blocked) fail(blocked);
    return { decision: 'allow', kind: 'git', argv,
      note: 'Git destrutivo bloqueado por padrao; leitura/consulta liberada. Validador de comandos, nao sandbox.' };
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
  if (['touch', 'cp', 'mv', 'copy-item', 'move-item', 'set-content', 'add-content', 'out-file', 'new-item', 'mkdir', 'tee-object', 'ni', 'sc', 'tee', 'set-item', 'clear-content', 'export-csv', 'export-clixml', 'copy', 'move', 'md'].includes(exe)) {
    const codegraphDir = path.join(path.resolve(repo), '.codegraph');
    for (const token of writeTargets(argv.slice(1), exe)) {
      const full = absolute(token, cwd);
      if (protectedPath(repo, full, config)) fail(`Escrita em pasta protegida: ${token}`);
      // The declared scratch is the designated working area; task scope only constrains the repo itself.
      if (inside(full, scratch)) continue;
      if (noWriteModes.includes(activeMode)) {
        if (!inside(full, scratch) && !inside(full, codegraphDir, true) && inside(full, repo)) {
          fail(`Modo ${activeMode} somente-leitura: escrita no repositorio recusada`);
        }
      }
      // Task scope: an in-repo write outside the declared files belongs to another task.
      if (scope && inside(full, repo) && !scope.includes(path.relative(repo, full).replaceAll('\\', '/'))) {
        fail(`Fora da tarefa: ${path.relative(repo, full).replaceAll('\\', '/')}; escrita fora dos arquivos declarados exige ampliar o escopo`);
      }
    }
    return { decision: 'allow', kind: 'write', note: 'Escrita conferida contra escopo e pastas protegidas' };
  }
  const joined = argv.join(' ');
  if (/(remove-item|\brm\s+-|mklink|\bln\s+-s|symboliclink|junction)/i.test(joined)) fail('Operacao destrutiva embutida nao resolvida');
  return { decision: 'allow', kind: 'other', note: 'Validador de comandos, nao sandbox; scripts/interpretadores exigem isolamento do host' };
}
cli(() => {
  if (!process.argv[1]?.endsWith('wf-guard.mjs')) return;
  const options = args();
  const argv = options['command-json'] ? JSON.parse(options['command-json']) : undefined;
  const scope = options.scope ? readJson(options.scope) : undefined;
  const book = options.ledger ? ledger(options.ledger) : undefined;
  console.log(JSON.stringify(inspect({ repo: need(options, 'repo'), scratch: need(options, 'scratch'),
    cwd: options.cwd, command: options['command-text'], argv, role: options.role, scope, book, mode: options.mode || book?.mode,
    authorized: options.authorized ? [].concat(options.authorized) : (book?.authorizations || []).map(a => a.item) })));
});
