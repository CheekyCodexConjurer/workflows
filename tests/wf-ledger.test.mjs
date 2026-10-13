import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fixture, init, call, ok, refused, read, write } from './wf-helpers.mjs';

test('init/show preservam pedido original, idioma e historico sem sobrescrever', () => {
  const f = init(fixture()), book = read(f.file);
  assert.equal(book.goal, 'Entregar valor 42'); assert.equal(book.language, 'pt-BR');
  assert.equal(book.originalRequest, fs.readFileSync(f.request, 'utf8'));
  assert.deepEqual(JSON.parse(ok(call('ledger', 'show', '--file', f.file)).out), book);
  const before = fs.readFileSync(f.file);
  refused(call('ledger', 'init', '--file', f.file, '--spec', f.spec));
  assert.deepEqual(fs.readFileSync(f.file), before);
});
test('autorizacao literal resolve bloqueio e impede esperar pela mesma permissao', () => {
  const f = init(fixture());
  ok(call('ledger', 'block', '--file', f.file, '--item', 'execute', '--reason', 'Falta autorizacao'));
  ok(call('ledger', 'authorize', '--file', f.file, '--item', 'execute', '--quote', 'pode executar sem pedir nova aprovacao', '--date', '2026-10-13T12:00:00-03:00'));
  const before = fs.readFileSync(f.file);
  refused(call('ledger', 'block', '--file', f.file, '--item', 'execute', '--reason', 'aguardar'), /ja consta/);
  assert.deepEqual(fs.readFileSync(f.file), before);
  assert.equal(read(f.file).blocks[0].status, 'resolved');
  assert.equal(read(f.file).authorizations[0].quote, 'pode executar sem pedir nova aprovacao');
});
test('autorizar exige citacao real e data; bloquear exige item conhecido', () => {
  const f = init(fixture());
  refused(call('ledger', 'authorize', '--file', f.file, '--item', 'execute', '--quote', 'inventada', '--date', '2026-10-13T12:00:00Z'), /literal/);
  refused(call('ledger', 'authorize', '--file', f.file, '--item', 'execute', '--quote', 'pode executar', '--date', 'ontem'), /ISO/);
  refused(call('ledger', 'block', '--file', f.file, '--item', 'fantasma', '--reason', 'x'), /desconhecido/);
  assert.equal(read(f.file).authorizations.length, 0);
});
test('medicao 1.2 s supera automaticamente a decisao 5 s com evidencia', () => {
  const f = init(fixture()), evidence = path.join(f.root, 'measurement.txt');
  write(evidence, 'latencia medida: 5 s');
  ok(call('ledger', 'decide', '--file', f.file, '--id', 'old', '--key', 'latency', '--value', '5 s', '--evidence', evidence));
  write(evidence, 'latencia medida: 1.2 s');
  ok(call('ledger', 'decide', '--file', f.file, '--id', 'new', '--key', 'latency', '--value', '1.2 s', '--evidence', evidence));
  const decisions = read(f.file).decisions;
  assert.equal(decisions[0].status, 'superseded'); assert.equal(decisions[0].supersededBy, 'new');
  assert.deepEqual(decisions.filter(d => d.status === 'active').map(d => d.value), ['1.2 s']);
  ok(call('ledger', 'supersede', '--file', f.file, '--id', 'old', '--by', 'new'));
  refused(call('ledger', 'supersede', '--file', f.file, '--id', 'new', '--by', 'old'), /ativa/);
});
test('BRAIN/ALINHAMENTO/COMMIT nao criam livro; paths escapando recusados', () => {
  for (const mode of ['BRAIN', 'ALINHAMENTO', 'COMMIT']) {
    const f = fixture(), spec = read(f.spec); spec.mode = mode; write(f.spec, spec);
    refused(call('ledger', 'init', '--file', f.file, '--spec', f.spec), /proibido/); assert.equal(fs.existsSync(f.file), false);
  }
  const f = fixture(), spec = read(f.spec); spec.scope = ['../outside.txt']; write(f.spec, spec);
  refused(call('ledger', 'init', '--file', f.file, '--spec', f.spec), /Fora/); assert.equal(fs.existsSync(f.file), false);
});
test('livro ocupado falha claramente sem perder estado', () => {
  const f = init(fixture()), before = fs.readFileSync(f.file); write(`${f.file}.lock`, 'outro escritor');
  refused(call('ledger', 'next', '--file', f.file, '--text', 'trocar'), /ocupado/);
  assert.deepEqual(fs.readFileSync(f.file), before);
});
test('livro corrompido nao aceita revisao sem numero ou historico ausente', () => {
  const f = init(fixture()), book = read(f.file); book.revision = null; write(f.file, book);
  refused(call('ledger', 'next', '--file', f.file, '--text', 'mudar'), /corrompido/);
  assert.equal(read(f.file).revision, null);
});
