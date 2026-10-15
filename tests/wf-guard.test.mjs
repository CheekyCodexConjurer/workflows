import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fixture, call, ok, refused, write } from './wf-helpers.mjs';

const guard = (f, text, extra = []) => call('guard', '--repo', f.repo, '--scratch', f.scratch, '--command-text', text, ...extra);
test('rm -rf e Remove-Item -Recurse aceitam apenas alvo literal dentro do scratch', () => {
  const f = fixture(), file = path.join(f.scratch, 'synthetic.txt'); write(file, 'preservar');
  for (const text of [`rm -rf "${file}"`, `Remove-Item -LiteralPath "${file}" -Recurse -Force`]) {
    assert.equal(JSON.parse(ok(guard(f, text)).out).kind, 'delete');
  }
  assert.equal(fs.readFileSync(file, 'utf8'), 'preservar'); // guard checks, never executes.
  for (const text of [`rm -rf "${f.repo}"`, `Remove-Item -LiteralPath "${f.repo}" -Recurse -Force`, `rm -rf "${f.scratch}"`]) refused(guard(f, text), /scratch/);
  assert.equal(fs.readFileSync(path.join(f.repo, 'work.txt'), 'utf8'), '42\n');
});
test('junction e symlink para repo recusados sem criar nada', () => {
  const f = fixture(), link = path.join(f.scratch, 'link');
  for (const text of [`cmd /c mklink /J "${link}" "${f.repo}"`, `ln -s "${f.repo}" "${link}"`,
    `New-Item -ItemType Junction -Path "${link}" -Value "${f.repo}"`]) refused(guard(f, text), /repo/);
  assert.equal(fs.existsSync(link), false);
});
test('remocao contendo junction externa recusada e dado sintetico fica intacto', () => {
  const f = fixture(), external = path.join(f.root, 'external-synthetic'); fs.mkdirSync(external);
  write(path.join(external, 'preserve.txt'), 'nao apagar');
  const container = path.join(f.scratch, 'container'); fs.mkdirSync(container);
  fs.symlinkSync(external, path.join(container, 'alias'), process.platform === 'win32' ? 'junction' : 'dir');
  refused(guard(f, `rm -rf "${container}"`), /link\/junction/);
  refused(guard(f, `Remove-Item -LiteralPath "${path.join(container, 'alias', 'preserve.txt')}" -Recurse`), /Link\/junction/);
  assert.equal(fs.readFileSync(path.join(external, 'preserve.txt'), 'utf8'), 'nao apagar');
});
test('escapes, variaveis, globs, compostos e scratch amplo recusados', () => {
  const f = fixture();
  for (const text of [`rm -rf "${f.scratch}/../repo"`, `rm -rf "${f.scratch}2"`, 'rm -rf $TARGET',
    `rm -rf "${f.scratch}/*"`, `echo ok; rm -rf "${f.repo}"`, `rm -rf "${f.scratch}/a" | echo ok`]) refused(guard(f, text));
  refused(call('guard', '--repo', f.repo, '--scratch', f.root, '--command-text', 'git status'), /amplo/);
});
test('reviewer nao recebe terminal e comando comum continua permitido ao executor', () => {
  const f = fixture();
  refused(guard(f, 'git status', ['--role', 'reviewer']), /somente-leitura/);
  assert.equal(JSON.parse(ok(guard(f, 'git status')).out).decision, 'allow');
});
test('scratch com o mesmo path do repo em outra caixa nao libera remocao', { skip: process.platform !== 'win32' }, () => {
  const f = fixture();
  refused(call('guard', '--repo', f.repo, '--scratch', f.repo.toUpperCase(), '--command-text', 'git status'), /amplo/);
});
// Classification of the write flags (`writeTargets` + pathFlags/dataFlags/switchFlags), exercised
// through `inspect` by the CLI, so nothing had to be exported. Both directions are pinned:
//   - the value of a PATH flag is the real target, so it is checked against the task scope;
//   - the value of a DATA flag and a pure switch never become targets, so an in-scope write is not
//     refused with "Fora da tarefa: x" / "Fora da tarefa: File" (the measured false positive).
// Measured on a disposable copy of the scripts (WF_SCRIPTS): dropping `value` or `itemtype` from
// `dataFlags` turns this test RED. Dropping `path` from `pathFlags` or `nonewline` from
// `switchFlags` is behaviourally inert, because an unclassified flag also contributes its value as
// a target — those two lists are redundant with the fallback, not weak tests.
test('escrita por terminal reconhece o alvo real e nao confunde valor de dado com caminho', () => {
  const f = fixture(), scope = path.join(f.root, 'scope.json');
  write(scope, JSON.stringify(['work.txt']));
  const scoped = text => guard(f, text, ['--scope', scope]);

  // -Path is the write target: in scope it is an allowed, checked write; out of scope it is refused.
  const allowed = scoped(`Set-Content -Path "${path.join(f.repo, 'work.txt')}" -Value x`);
  ok(allowed);
  assert.equal(JSON.parse(allowed.out).kind, 'write');
  refused(scoped(`Set-Content -Path "${path.join(f.repo, 'other.txt')}" -Value x`), /Fora da tarefa: other\.txt/);

  // -Value is DATA, never a target: `x` (and a value shaped like a path) must not be resolved.
  ok(scoped(`Set-Content -Path "${path.join(f.repo, 'work.txt')}" -Value x -NoNewline`));
  ok(scoped(`Set-Content -Path "${path.join(f.repo, 'work.txt')}" -Value "../outro.txt"`));

  // New-Item: -Path is the target; the -ItemType value ("File") is data and must not become one.
  ok(scoped(`New-Item -Path "${path.join(f.repo, 'work.txt')}" -ItemType File`));
  refused(scoped(`New-Item -Path "${path.join(f.repo, 'other.txt')}" -ItemType File`), /Fora da tarefa: other\.txt/);
});
