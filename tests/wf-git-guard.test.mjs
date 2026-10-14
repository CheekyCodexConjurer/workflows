import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { scripts, fixture, init, call, ok, refused, read, write } from './wf-helpers.mjs';

// Every assertion goes through the guard CLI, which only inspects a command: nothing here ever
// executes Git. The repository is a disposable fixture from fixture(), so even a wrong verdict
// cannot reach real work.
const guard = (f, argv, extra = []) => call('guard', '--repo', f.repo, '--scratch', f.scratch,
  '--command-json', JSON.stringify(argv), ...extra);
function allowed(f, argv, extra = []) {
  const result = guard(f, argv, extra);
  assert.equal(result.code, 0, `esperava liberar [${argv.join(' ')}]: ${result.err.trim() || result.out}`);
  return JSON.parse(result.out);
}
function blocked(f, argv, pattern, extra = []) {
  const result = guard(f, argv, extra);
  assert.equal(result.code, 2, `esperava recusar [${argv.join(' ')}] com saida 2: ${result.out || result.err}`);
  assert.match(result.err + result.out, pattern);
  return result;
}

// Requirement 5.1 of the request: these destroy, replace or publish work, so each one is refused
// by default. The key is the rule name that the Portuguese refusal message must name.
// Only genuinely destructive forms belong here. Previews (`-n`/`--dry-run`) are deliberately absent:
// they are asserted ALLOW in their own test below, because `-n` wins in any cluster position.
const destructive = {
  reset: [['git', 'reset', '--hard'], ['git', 'reset', '--merge'], ['git', 'reset', '--keep'], ['git', 'reset'], ['git', 'reset', 'HEAD~1']],
  clean: [['git', 'clean', '-f'], ['git', 'clean', '-d'], ['git', 'clean', '-x'], ['git', 'clean', '-fd'], ['git', 'clean', '-df'],
    ['git', 'clean', '-fdx'], ['git', 'clean', '-xf'], ['git', 'clean', '-dx'], ['git', 'clean', '-xd']],
  checkout: [['git', 'checkout', '--', 'work.txt'], ['git', 'checkout', '--', '.'], ['git', 'checkout', '.']],
  restore: [['git', 'restore', 'work.txt'], ['git', 'restore', '--', '.'], ['git', 'restore']],
  push: [['git', 'push'], ['git', 'push', '--force'], ['git', 'push', 'origin', 'main']],
  pull: [['git', 'pull']],
  merge: [['git', 'merge', 'main']],
  rebase: [['git', 'rebase', 'main']],
  stash: [['git', 'stash', 'drop'], ['git', 'stash', 'clear']],
  branch: [['git', 'branch', '-D', 'main'], ['git', 'branch', '-d', 'main'], ['git', 'branch', '--delete', 'main'],
    ['git', 'branch', '-f', 'main', 'HEAD~1'], ['git', 'branch', '--force', 'main', 'HEAD~1']],
  tag: [['git', 'tag', '-d', 'v1'], ['git', 'tag', '--delete', 'v1'],
    ['git', 'tag', '-f', 'v1'], ['git', 'tag', '--force', 'v1']],
  // `update-ref` is destructive in EVERY form, not only with `-d`/`--no-deref`: the plain
  // `update-ref <ref> <value>` rewrites the ref. Real git confirms `git update-ref HEAD HEAD~1`
  // moves HEAD. The unflagged forms below are the regression guard for that gap.
  'update-ref': [['git', 'update-ref', '-d', 'refs/heads/main'], ['git', 'update-ref', '--no-deref', 'refs/heads/main', 'HEAD'],
    ['git', 'update-ref', 'HEAD', 'HEAD~1'], ['git', 'update-ref', 'refs/heads/main', 'HEAD~1'],
    ['git', 'update-ref', 'HEAD~1', 'HEAD']],
  reflog: [['git', 'reflog', 'delete', 'HEAD'], ['git', 'reflog', 'expire', '--all']],
  'filter-branch': [['git', 'filter-branch', '--tree-filter', 'true']],
  gc: [['git', 'gc', '--prune=now'], ['git', 'gc', '--prune'], ['git', 'gc', '--prune=never']],
  // Families added after independent probing found them escaping. Every destructiveness claim was
  // verified against real git: `apply -R` reverted a working-tree edit, `read-tree -m -u` cleared a
  // staged change, `symbolic-ref HEAD <ref>` moved HEAD, `am`/`cherry-pick --abort` and
  // `bisect reset` discard in-progress state, `worktree remove` deletes a worktree.
  'read-tree': [['git', 'read-tree', '-m', '-u', 'HEAD'], ['git', 'read-tree', '--reset', '-u', 'HEAD'], ['git', 'read-tree', '--reset']],
  apply: [['git', 'apply', '-R', 'p.patch'], ['git', 'apply', '--reverse', 'p.patch']],
  // Only the WRITE form (two non-flag args, or `-m`): the one-arg form is a read and must stay allowed.
  'symbolic-ref': [['git', 'symbolic-ref', 'HEAD', 'refs/heads/outra'], ['git', 'symbolic-ref', '-m', 'x', 'refs/heads/y']],
  am: [['git', 'am', '--abort']],
  'cherry-pick': [['git', 'cherry-pick', '--abort']],
  bisect: [['git', 'bisect', 'reset']],
  worktree: [['git', 'worktree', 'remove', '../x'], ['git', 'worktree', 'prune']],
  // `switch -f`/`--discard-changes` discards local modifications and `-C` resets a branch; verified
  // against real git (`git switch -f outra` replaced an edited file with HEAD). `checkout-index -f`
  // overwrites working-tree files from the index (verified: `-a -f` restored an edited file).
  switch: [['git', 'switch', '-f', 'outra'], ['git', 'switch', '--discard-changes', 'outra'], ['git', 'switch', '-C', 'nova']],
  'checkout-index': [['git', 'checkout-index', '-a', '-f'], ['git', 'checkout-index', '--force', '-a']],
  'commit-amend': [['git', 'commit', '--amend'], ['git', 'commit', '--amend', '-m', 'x']]
};
// The literal Portuguese contract of one message per rule, kept as the test contract.
const why = {
  reset: 'git reset descarta trabalho', clean: 'git clean apaga arquivos nao rastreados',
  checkout: 'git checkout descarta alteracoes locais', restore: 'git restore descarta alteracoes locais',
  push: 'publicacao remota nao autorizada', pull: 'git pull altera historico/working tree',
  merge: 'git merge altera historico', rebase: 'git rebase reescreve historico',
  stash: 'descarte de stash e irreversivel', branch: 'remocao ou movimento de branch nao autorizado',
  tag: 'remocao ou movimento de tag nao autorizado', 'update-ref': 'movimento direto de ref',
  reflog: 'descarte de reflog', 'filter-branch': 'reescrita de historico', gc: 'poda agressiva de objetos',
  'read-tree': 'git read-tree -u sobrescreve o working tree',
  apply: 'git apply -R reverte alteracoes do working tree',
  'symbolic-ref': 'git symbolic-ref redireciona ou apaga ref',
  am: 'abortar am descarta a aplicacao em andamento',
  'cherry-pick': 'abortar cherry-pick descarta trabalho',
  bisect: 'bisect reset descarta o estado da bisseccao',
  worktree: 'remocao de worktree nao autorizada',
  switch: 'git switch -f descarta alteracoes locais',
  'checkout-index': 'git checkout-index -f sobrescreve o working tree',
  'commit-amend': 'git commit --amend reescreve historico'
};

test('toda forma destrutiva de git e recusada por padrao, sem executar nada', () => {
  const f = fixture();
  for (const [rule, forms] of Object.entries(destructive)) {
    for (const argv of forms) {
      const result = blocked(f, argv, new RegExp(`Git destrutivo bloqueado \\(${rule}\\): ${why[rule]}`));
      assert.match(result.err, /Sem autorizacao literal registrada no livro; leitura\/consulta permanece liberada/);
    }
  }
  // The guard inspects: the fixture file the blocked commands name is untouched on disk.
  assert.equal(fs.readFileSync(path.join(f.repo, 'work.txt'), 'utf8'), '42\n');
});

test('consultas somente-leitura continuam liberadas (inclusive as do pedido)', () => {
  const f = fixture();
  const queries = [
    ['git', 'status'], ['git', 'status', '--short'], ['git', 'diff'], ['git', 'diff', '--stat'],
    ['git', 'log'], ['git', 'log', '--oneline', '-n', '5'], ['git', 'show', 'HEAD'],
    ['git', 'ls-files'], ['git', 'ls-tree', '-r', 'HEAD'], ['git', 'rev-parse', 'HEAD'],
    ['git', 'branch'], ['git', 'branch', '-a'], ['git', 'tag'], ['git', 'tag', '-l'],
    ['git', 'remote', '-v'], ['git', 'config', '--get', 'user.name'], ['git', 'check-ignore', 'work.txt'],
    ['git', 'stash', 'list'], ['git', 'worktree', 'list'], ['git', '--no-pager', 'log', '--oneline'],
    ['git', '-c', 'core.pager=cat', 'status'],
    // The READ form of the newly gated subcommands must survive the write-form block.
    ['git', 'symbolic-ref', 'HEAD'], ['git', 'symbolic-ref', '--short', 'HEAD'],
    ['git', 'apply', '--check', 'p.patch'], ['git', 'bisect', 'log'], ['git', 'am', '--continue'],
    ['git', 'read-tree'], // index-only: no `-u`, so the working tree is untouched
    // The SAFE form of each newly gated subcommand must survive.
    ['git', 'switch', 'main'], ['git', 'switch', '-c', 'nova'], ['git', 'checkout-index', '-a'],
    ['git', 'branch'], ['git', 'branch', '-a'], ['git', 'tag'], ['git', 'tag', '-l']
  ];
  for (const argv of queries) {
    const verdict = allowed(f, argv);
    assert.equal(verdict.decision, 'allow');
    assert.equal(verdict.kind, 'git');
    assert.deepEqual(verdict.argv, argv);
    assert.match(verdict.note, /leitura\/consulta liberada/);
  }
});

test('escrita local de git (add/commit/mv/rm) nao e tratada como destrutiva', () => {
  const f = fixture();
  for (const argv of [['git', 'add', '--', 'work.txt'], ['git', 'commit', '-m', 'x'], ['git', 'mv', 'work.txt', 'other.txt'], ['git', 'rm', 'work.txt']]) {
    assert.equal(allowed(f, argv).kind, 'git');
  }
  // Forms that only look like work: dry-runs and stash/checkout that keep local content.
  for (const argv of [['git', 'clean', '-n'], ['git', 'clean', '--dry-run'], ['git', 'stash', 'push'], ['git', 'stash', 'apply'], ['git', 'checkout', 'main'], ['git', 'checkout', '-b', 'feature']]) {
    assert.equal(allowed(f, argv).decision, 'allow');
  }
});

test('wrappers de shell sao desembrulhados antes da decisao', () => {
  const f = fixture();
  const nested = [
    ['cmd', '/c', 'git push'], ['bash', '-c', 'git reset --hard'], ['sh', '-c', 'git checkout -- .'],
    ['pwsh', '-Command', 'git clean -fd'], ['powershell', '-Command', 'git branch -D main'],
    ['cmd', '/c', 'git', 'push'], ['bash', '-c', 'git', 'reset', '--hard'],
    ['cmd', '/c', 'powershell -Command "git push"'], ['pwsh', '-Command', 'cmd /c "git reset --hard"']
  ];
  for (const argv of nested) blocked(f, argv, /Git destrutivo bloqueado/);
  assert.deepEqual(allowed(f, ['cmd', '/c', 'git', 'status']).argv, ['git', 'status']);
  assert.deepEqual(allowed(f, ['cmd', '/c', 'git', 'commit', '-m', 'x']).argv, ['git', 'commit', '-m', 'x']);
  assert.deepEqual(allowed(f, ['pwsh', '-Command', 'git diff']).argv, ['git', 'diff']);
  // A preview stays a preview through the unwrapping too: the exception must survive the same path.
  assert.deepEqual(allowed(f, ['pwsh', '-Command', 'git clean -nfd']).argv, ['git', 'clean', '-nfd']);
  assert.deepEqual(allowed(f, ['cmd', '/c', 'git', 'push', '--dry-run']).argv, ['git', 'push', '--dry-run']);
});

test('autorizacao literal no livro libera, e a mesma autorizacao volta a bloquear quando removida', () => {
  const f = fixture();
  const spec = read(f.spec);
  spec.needs = [...spec.needs, 'git reset'];
  write(f.spec, spec);
  init(f);
  const run = argv => guard(f, argv, ['--ledger', f.file]);
  blocked(f, ['git', 'reset', '--hard'], /Git destrutivo bloqueado \(reset\)/, ['--ledger', f.file]);
  blocked(f, ['git', 'push'], /publicacao remota/, ['--ledger', f.file]);
  ok(call('ledger', 'authorize', '--file', f.file, '--item', 'git reset',
    '--quote', 'pode executar sem pedir nova aprovacao', '--date', '2026-10-14T00:00:00Z'));
  assert.equal(JSON.parse(ok(run(['git', 'reset', '--hard'])).out).decision, 'allow');
  // The authorization is literal: it never becomes a blanket release for other operations.
  blocked(f, ['git', 'push'], /publicacao remota/, ['--ledger', f.file]);
  const book = read(f.file);
  book.authorizations = [];
  write(f.file, book);
  blocked(f, ['git', 'reset', '--hard'], /Git destrutivo bloqueado \(reset\)/, ['--ledger', f.file]);
});

test('autorizacao do comando exato nao libera variante com outra flag', () => {
  const f = fixture();
  const spec = read(f.spec);
  spec.needs = [...spec.needs, 'git reset --hard'];
  write(f.spec, spec);
  init(f);
  ok(call('ledger', 'authorize', '--file', f.file, '--item', 'git reset --hard',
    '--quote', 'Entregue valor 42, com prova', '--date', '2026-10-14T00:00:00Z'));
  const extra = ['--ledger', f.file];
  assert.equal(JSON.parse(ok(guard(f, ['git', 'reset', '--hard'], extra)).out).decision, 'allow');
  blocked(f, ['git', 'reset', '--soft'], /Git destrutivo bloqueado \(reset\)/, extra);
});

// Regression for the `--force` hole: the long forms escaped rules that only matched the short
// cluster, so these commands were permitted although they discard/delete exactly like the short ones.
test('formas longas --force de clean e checkout sao tratadas como destrutivas', () => {
  const f = fixture();
  for (const argv of [['git', 'clean', '--force'], ['git', 'clean', '--force', '-d'], ['git', 'clean', '--force=1'],
    ['git', 'clean', '--dir'], ['git', 'clean', '--ignored'], ['git', 'checkout', '-f'], ['git', 'checkout', '-f', 'main'],
    ['git', 'checkout', '--force', '.'], ['git', 'checkout', '--force', 'main']]) {
    blocked(f, argv, /Git destrutivo bloqueado \((clean|checkout)\)/);
  }
  // O outro lado da regra: previews e trocas de branch nao descartam nada e continuam liberados.
  // Os previews com cluster completo (`-nd`/`-ndx`/`-nfd`) ficam no teste dedicado aos previews.
  for (const argv of [['git', 'clean', '-n'], ['git', 'clean', '--dry-run'],
    ['git', 'checkout', 'main'], ['git', 'checkout', '-b', 'feature'], ['git', 'checkout', '--quiet', 'main']]) {
    allowed(f, argv);
  }
});

test('item literal git-destrutivo e a lista --authorized liberam, sem virar liberacao geral', () => {
  const f = fixture();
  const spec = read(f.spec);
  spec.needs = [...spec.needs, 'git-destrutivo'];
  write(f.spec, spec);
  init(f);
  // A umbrella item of FROZEN 4: literal, and accepted both from the book and from the host list.
  blocked(f, ['git', 'push'], /publicacao remota/, ['--ledger', f.file]);
  ok(call('ledger', 'authorize', '--file', f.file, '--item', 'git-destrutivo',
    '--quote', 'pode executar sem pedir nova aprovacao', '--date', '2026-10-14T00:00:00Z'));
  assert.equal(read(f.file).authorizations[0].item, 'git-destrutivo');
  assert.equal(JSON.parse(ok(guard(f, ['git', 'push'], ['--ledger', f.file])).out).decision, 'allow');
  assert.equal(JSON.parse(ok(guard(f, ['git', 'clean', '--force'], ['--authorized', 'git-destrutivo'])).out).decision, 'allow');
  // A non-matching authorization never releases a different operation.
  blocked(f, ['git', 'rebase', 'main'], /git rebase reescreve historico/, ['--authorized', 'git push']);
  blocked(f, ['git', 'push'], /publicacao remota/, ['--authorized', 'git reset']);
  assert.equal(JSON.parse(ok(guard(f, ['git', 'push'], ['--authorized', 'git push'])).out).decision, 'allow');
});

test('a lista authorized chega pela linha de comando e pela interface do modulo', async () => {
  const f = fixture();
  assert.equal(JSON.parse(ok(guard(f, ['git', 'push'], ['--authorized', 'git push'])).out).decision, 'allow');
  blocked(f, ['git', 'rebase', 'main'], /Git destrutivo bloqueado \(rebase\)/, ['--authorized', 'git push']);
  const { inspect } = await import(pathToFileURL(path.join(scripts, 'wf-guard.mjs')).href);
  const verdict = inspect({ repo: f.repo, scratch: f.scratch, argv: ['git', 'reset', '--hard'], authorized: ['git reset'] });
  assert.equal(verdict.decision, 'allow');
  assert.throws(() => inspect({ repo: f.repo, scratch: f.scratch, argv: ['git', 'reset', '--hard'] }), /Git destrutivo bloqueado \(reset\)/);
});

// The preview rule, locked as a positive regression so nobody "simplifies" the clean regex back into
// reading `-n` as force. Verified against real Git 2.x in a temp repo holding `junk.txt` and `sub/`:
// every preview form below prints "Would remove ..." with exit 0 and leaves both on disk. Only the
// non-mutating preview forms were run here; the contrast is `git clean -fd`, which prints
// "Removing ..." and deletes them (evidence from the scripts front, not reproduced in this suite:
// these tests never execute a command, they only ask the guard for a verdict).
// `-n` is `--dry-run` in any cluster position, so a preview must never be blocked.
// `push --dry-run` likewise publishes nothing: against a bare remote it leaves 0 commits there.
test('previews de clean e push sao liberados, em qualquer posicao do cluster', () => {
  const f = fixture();
  const previews = [
    ['git', 'clean', '-n'], ['git', 'clean', '--dry-run'],
    // `-n` first, middle and last in the cluster, mixed with the destructive letters.
    ['git', 'clean', '-nfd'], ['git', 'clean', '-ndf'], ['git', 'clean', '-fn'], ['git', 'clean', '-nxf'],
    ['git', 'clean', '-nd'], ['git', 'clean', '-ndx'], ['git', 'clean', '-nx'],
    // Split tokens, including the long form combined with a destructive flag.
    ['git', 'clean', '-n', '-d'], ['git', 'clean', '--dry-run', '-d'], ['git', 'clean', '--dry-run', '-x'],
    ['git', 'clean', '-d', '--dry-run'], ['git', 'clean', '--dry-run', '--force'],
    ['git', 'push', '--dry-run'], ['git', 'push', '--dry-run', 'origin', 'main'], ['git', 'push', '-n']
  ];
  for (const argv of previews) {
    assert.equal(allowed(f, argv).kind, 'git', `preview deve continuar liberado: ${argv.join(' ')}`);
  }
  // The other side of the same rule: removing `-n` must still be refused, so the preview exception
  // cannot be satisfied by weakening the destructive detection itself.
  for (const argv of [['git', 'clean', '-fd'], ['git', 'clean', '-df'], ['git', 'push', '--force']]) {
    blocked(f, argv, /Git destrutivo bloqueado \((clean|push)\)/);
  }
  // A combined push cluster is NOT treated as a preview: only the exact `-n`/`--dry-run` forms are.
  blocked(f, ['git', 'push', '-nf'], /publicacao remota nao autorizada/);
});

// Recorded while checking the other direction: `-f -d -x` spelled as separate tokens IS still
// refused (each token matches the cluster), so the fix did not open that hole. Kept as a regression
// so a later tightening of the regex cannot silently start allowing the split spelling.
test('formas destrutivas separadas em tokens continuam recusadas', () => {
  const f = fixture();
  for (const argv of [['git', 'clean', '-f', '-d', '-x'], ['git', 'clean', '-f', '-d'], ['git', 'clean', '-d', '-f'], ['git', 'clean', '-x', '-f']]) {
    blocked(f, argv, /Git destrutivo bloqueado \(clean\)/);
  }
});

// The scratch exemption only exists when the scratch lives inside the repo, as it does in this
// project (`.local/workflows/scratch`). fixture() puts it in a sibling directory, so this case builds
// the nested layout on purpose: with a sibling scratch the branch is never reached and could be
// deleted without any test noticing.
test('escrita no scratch aninhado no repo e liberada mesmo fora do escopo', () => {
  const f = fixture();
  const scratch = path.join(f.repo, '.local', 'workflows', 'scratch');
  fs.mkdirSync(scratch, { recursive: true });
  const spec = read(f.spec);
  spec.scratch = scratch;
  write(f.spec, spec);
  init(f);
  assert.equal(read(f.file).scratch, scratch);
  const scope = path.join(f.root, 'scope.json');
  write(scope, ['work.txt']);
  const nested = { ...f, scratch };
  const scoped = argv => guard(nested, argv, ['--scope', scope]);
  // The scratch is the designated working area: not declared, still writable, nested included.
  assert.equal(JSON.parse(ok(scoped(['touch', path.join(scratch, 'notes.md')])).out).kind, 'write');
  assert.equal(JSON.parse(ok(scoped(['mkdir', path.join(scratch, 'deep')])).out).kind, 'write');
  assert.equal(JSON.parse(ok(guard(nested, ['touch', path.join(scratch, 'sem-escopo.txt')])).out).kind, 'write');
  // Scope and protection still apply inside the repo proper.
  assert.equal(ok(scoped(['touch', path.join(f.repo, 'work.txt')])).code, 0);
  blocked(nested, ['touch', path.join(f.repo, 'other.txt')], /Fora da tarefa: other\.txt/, ['--scope', scope]);
  blocked(nested, ['touch', path.join(f.repo, '.git', 'config')], /Escrita em pasta protegida/, ['--scope', scope]);
});


