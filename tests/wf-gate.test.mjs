import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fixture, ready, gate, call, ok, refused, read, write, git, watch, assertion, hash, approve } from './wf-helpers.mjs';

test('gate aceita so conteudo testado, tabela completa e revisao nao autora', () => {
  const f = ready(fixture()); assert.equal(JSON.parse(ok(gate(f)).out).verdict, 'APROVADO');
});
test('gate recusa arquivo de outra tarefa e nao muda o index', () => {
  const f = ready(fixture()); write(path.join(f.repo, 'foreign.txt'), 'nao pertence'); ok(git(f, 'add', 'foreign.txt'));
  const before = git(f, 'diff', '--cached').out; refused(gate(f), /outra tarefa/); assert.equal(git(f, 'diff', '--cached').out, before);
});
test('arquivo preparado mas removido somente no disco nao passa como exclusao testada', () => {
  const f = ready(fixture()); fs.unlinkSync(path.join(f.repo, 'work.txt'));
  ok(watch(f, [process.execPath, '-e', "require('assert/strict').equal(require('fs').existsSync('work.txt'),false)"], ['--test', 'result']));
  approve(f); refused(gate(f), /preparado diverge/);
});
test('gate recusa arquivo tocado acima de 300 linhas com mensagem', () => {
  const source = fixture(); write(path.join(source.repo, '.workflows.json'), { version: 1, maxFileLines: 300 });
  const f = ready(source); write(path.join(f.repo, 'work.txt'), 'linha\n'.repeat(301)); ok(git(f, 'add', 'work.txt'));
  refused(gate(f), /300 linhas/);
});
test('gate recusa tabela inexistente/incompleta e teste nao rodado', () => {
  const f = ready(fixture()), original = fs.readFileSync(f.table, 'utf8'); write(f.table, '| Exigencia | Onde | Teste |\n');
  refused(gate(f), /Tabela/); write(f.table, original);
  const book = read(f.file); book.runs = []; write(f.file, book); refused(gate(f), /nao executado/);
});
test('gate nao aprova entrega parcial ou evidencia antiga/adulterada', () => {
  const f = ready(fixture()), book = read(f.file); book.deliveries[0].status = 'partial'; write(f.file, book);
  ok(call('ledger', 'table', '--file', f.file, '--output', f.table));
  const partialReview = read(f.review); partialReview.tableSha256 = hash(fs.readFileSync(f.table)); write(f.review, partialReview);
  ok(call('ledger', 'review', '--file', f.file, '--evidence', f.review));
  refused(gate(f), /partial/);
  book.deliveries[0].status = 'complete'; write(f.file, book); ok(call('ledger', 'table', '--file', f.file, '--output', f.table));
  write(book.runs[0].stdout, 'saida adulterada'); refused(gate(f), /adulterado/);
  write(path.join(f.repo, 'work.txt'), '43\n'); ok(git(f, 'add', 'work.txt')); refused(gate(f), /antigo/);
});
test('teste novo precisa RED real antes do GREEN do mesmo teste', () => {
  const f = ready(fixture()), book = read(f.file); book.newTests = ['result']; write(f.file, book);
  refused(gate(f), /RED/);
  write(path.join(f.repo, 'work.txt'), '41\n'); ok(watch(f, assertion(f), ['--test', 'result', '--phase', 'red', '--expect-failure']));
  write(path.join(f.repo, 'work.txt'), '42\n'); ok(watch(f, assertion(f), ['--test', 'result']));
  ok(gate(f));
});
test('autoaprovacao e revisao sem comparar todas as exigencias recusadas', () => {
  const f = ready(fixture()), review = read(f.review); review.reviewer = 'fixture-author'; write(f.review, review);
  refused(call('ledger', 'review', '--file', f.file, '--evidence', f.review), /independente/);
  review.reviewer = 'fixture-non-author'; review.checkedRequirements = []; write(f.review, review);
  ok(call('ledger', 'review', '--file', f.file, '--evidence', f.review)); refused(gate(f), /todas as exigencias/);
});
test('marco posterior nao cria ciclo, exige classificacao explicita do nao-autor e nao fecha objetivo', () => {
  const f = ready(fixture()), addendum = path.join(f.root, 'addendum.txt'); write(addendum, 'Commit local depois da aprovacao');
  ok(call('ledger', 'add-request', '--file', f.file, '--source', addendum));
  const book = read(f.file); Object.assign(book.deliveries[1], { id: 'COMMITTED', status: 'pending', phase: 'post-commit', where: ['work.txt'], tests: ['result'] });
  write(f.file, book); approve(f);
  const review = read(f.review);
  ok(call('ledger', 'review', '--file', f.file, '--evidence', f.review)); refused(gate(f), /COMMITTED/);
  review.pendingAfterCommit = ['COMMITTED']; write(f.review, review); ok(call('ledger', 'review', '--file', f.file, '--evidence', f.review));
  assert.deepEqual(JSON.parse(ok(gate(f)).out).pendingAfterCommit, ['COMMITTED']);
  assert.equal(read(f.file).deliveries.find(d => d.id === 'COMMITTED').status, 'pending');
});
