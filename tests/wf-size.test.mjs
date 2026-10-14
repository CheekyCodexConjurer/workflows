import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixture, init, approve, gate, call, ok, refused, read, write, watch, assertion, git, scripts } from './wf-helpers.mjs';

// Unit access to the policy that actually serves the gate: `scripts` honours WF_SCRIPTS, so the
// RED run (WF_SCRIPTS pointing at the previous revision) exercises the previous module.
const policy = await import(pathToFileURL(path.join(scripts, 'project-config.mjs')).href);
const { sizeVerdict, isCodeFile, sizeBands } = policy;
const dynamic = { maxFileLines: null };
const strict = lines => ({ maxFileLines: lines });
const verdict = (relative, lines, options = {}) => {
  assert.equal(typeof sizeVerdict, 'function', 'project-config.mjs deve exportar sizeVerdict (politica dinamica 300/450/600)');
  return sizeVerdict(relative, lines, { config: dynamic, ...options });
};
// A ready fixture whose task also touches `name`. mode 'new' keeps the file out of HEAD (new code
// file); mode 'legacy' commits it first and then adds one localized line to the legacy file.
const scenario = ({ name, lines, mode = 'new', maxFileLines = null, extraConfig = {} }) => {
  const f = fixture();
  write(path.join(f.repo, '.workflows.json'), { version: 1, maxFileLines,
    tests: { result: { command: assertion(f), timeoutSeconds: 8 } }, ...extraConfig });
  const spec = read(f.spec);
  spec.scope = ['work.txt', name]; spec.deliveries[0].where = ['work.txt', name]; write(f.spec, spec);
  write(path.join(f.repo, name), 'x\n'.repeat(mode === 'legacy' ? lines - 1 : lines));
  init(f); ok(git(f, 'init'));
  ok(git(f, 'add', '--', 'work.txt', ...(mode === 'legacy' ? [name] : [])));
  ok(git(f, 'config', 'user.email', 'fixture@example.com')); ok(git(f, 'config', 'user.name', 'fixture'));
  ok(git(f, '-c', 'commit.gpgsign=false', 'commit', '-m', 'base'));
  if (mode === 'legacy') write(path.join(f.repo, name), 'x\n'.repeat(lines));
  ok(git(f, 'add', '--', name));
  ok(watch(f, assertion(f), ['--test', 'result']));
  const book = read(f.file);
  Object.assign(book.deliveries[0], { status: 'complete', where: ['work.txt', name], tests: ['result'] });
  write(f.file, book);
  return approve({ ...f, table: path.join(f.root, 'table.md'), review: path.join(f.root, 'review.json') });
};
const exception = (f, name, reason = 'Arquivo legado coeso com uma unica responsabilidade, excecao revisada') =>
  ok(call('ledger', 'size-exception', '--file', f.file, '--path', name, '--reason', reason));

test('politica dinamica exporta as faixas e reconhece arquivo de codigo', () => {
  assert.deepEqual(sizeBands, { ideal: 300, justify: 450, block: 600 });
  assert.equal(typeof isCodeFile, 'function');
  for (const ext of ['.mjs', '.js', '.ts', '.ps1', '.psm1', '.py', '.sh', '.go', '.rs', '.java', '.cs', '.c', '.h', '.cpp', '.hpp']) {
    assert.equal(isCodeFile(`src/arquivo${ext}`), true, ext);
  }
  for (const ext of ['.md', '.json', '.txt', '.yaml']) assert.equal(isCodeFile(`arquivo${ext}`), false, ext);
});
test('faixas ideal e de coesao nao bloqueiam; a coesao pede responsabilidade clara', () => {
  assert.deepEqual(verdict('a.mjs', 300), { ok: true, band: 'ideal', message: null });
  const cohesion = verdict('a.mjs', 301);
  assert.equal(cohesion.ok, true); assert.equal(cohesion.band, 'cohesion');
  assert.match(cohesion.message, /responsabilidade clara/);
  const limit = verdict('a.mjs', 450);
  assert.equal(limit.ok, true); assert.equal(limit.band, 'cohesion');
});
test('faixa 451..600 exige justificativa arquitetural e excecao registrada', () => {
  const first = verdict('a.mjs', 451);
  assert.equal(first.ok, false); assert.equal(first.band, 'justify');
  assert.match(first.message, /justificativa arquitetural/); assert.match(first.message, /excecao registrada/);
  assert.equal(verdict('a.mjs', 600).ok, false);
  const justified = verdict('a.mjs', 600, { justified: true });
  assert.equal(justified.ok, true); assert.equal(justified.band, 'justified');
});
test('acima de 600 bloqueia arquivo novo e permite correcao localizada no legado justificado', () => {
  const blocked = verdict('a.mjs', 601, { isNew: true });
  assert.equal(blocked.ok, false); assert.equal(blocked.band, 'block'); assert.match(blocked.message, /bloqueado/);
  assert.match(blocked.message, /excecao estrutural comprovada/);
  const legacy = verdict('a.mjs', 601);
  assert.equal(legacy.ok, false); assert.equal(legacy.band, 'legacy'); assert.match(legacy.message, /correcao localizada/);
  const fixed = verdict('a.mjs', 601, { justified: true });
  assert.equal(fixed.ok, true); assert.equal(fixed.band, 'legacy-justified'); assert.match(fixed.message, /correcao localizada/);
  // Frozen escape hatch: a record-and-review exception is the only way a new file exceeds 600.
  const nuevo = verdict('a.mjs', 601, { isNew: true, justified: true });
  assert.equal(nuevo.ok, true); assert.equal(nuevo.band, 'new-justified');
  assert.match(nuevo.message, /excecao estrutural comprovada/); assert.match(nuevo.message, /revisor/);
});
test('arquivo nao-codigo nunca bloqueia pelo tamanho dinamico', () => {
  assert.deepEqual(verdict('README.md', 300), { ok: true, band: 'ideal', message: null });
  const doc = verdict('README.md', 906);
  assert.equal(doc.ok, true); assert.equal(doc.band, 'non-code'); assert.match(doc.message, /nao bloqueia/);
  for (const name of ['tests/dados.json', 'notas.txt', 'ci.yaml']) assert.equal(verdict(name, 1200).ok, true, name);
});
test('limite declarado pelo projeto vence a politica dinamica e aparece na mensagem', () => {
  const config = strict(300);
  assert.deepEqual(verdict('a.mjs', 300, { config }), { ok: true, band: 'ideal', message: null });
  const over = verdict('a.mjs', 301, { config });
  assert.equal(over.ok, false); assert.equal(over.band, 'project-limit'); assert.match(over.message, /300 linhas/);
  assert.equal(verdict('a.mjs', 301, { config, justified: true }).ok, true);
  assert.equal(verdict('README.md', 301, { config }).ok, false);
});

test('gate bloqueia arquivo de codigo novo acima de 600 linhas', () => {
  const f = scenario({ name: 'god.mjs', lines: 601 });
  refused(gate(f), /bloqueado acima de 600 linhas/);
});
test('arquivo novo acima de 600 exige excecao estrutural registrada e conferida pelo revisor', () => {
  // No exception: hard block (REQ literal "Bloqueado para novos arquivos de codigo").
  const f = scenario({ name: 'god.mjs', lines: 700 });
  refused(gate(f), /bloqueado acima de 600 linhas/);
  // Recorded structural exception: the one frozen escape hatch ("salvo excecao estrutural
  // comprovada"), verified by the independent reviewer after the book revision changed.
  exception(f, 'god.mjs');
  approve(f);
  const result = ok(gate(f));
  assert.equal(JSON.parse(result.out).verdict, 'APROVADO');
  assert.match(result.err, /excecao estrutural comprovada/);
  assert.match(result.err, /revisor/);
});
test('gate aceita e avisa arquivo de codigo novo na faixa de coesao (301 linhas)', () => {
  const f = scenario({ name: 'coeso.mjs', lines: 301 });
  const result = ok(gate(f));
  assert.equal(JSON.parse(result.out).verdict, 'APROVADO');
  assert.match(result.err, /responsabilidade clara/);
});
test('limite do projeto vence: maxFileLines 300 recusa 301 linhas com a mensagem do limite', () => {
  const f = scenario({ name: 'grande.mjs', lines: 301, maxFileLines: 300 });
  refused(gate(f), /acima de 300 linhas/);
});
test('documentacao de 906 linhas nao bloqueia o gate', () => {
  const f = scenario({ name: 'README.md', lines: 906 });
  const result = ok(gate(f));
  assert.equal(JSON.parse(result.out).verdict, 'APROVADO');
  assert.match(result.err, /tratamento proprio/);
});
test('legado acima de 600 exige excecao: recusa sem ela e aceita correcao localizada com ela', () => {
  const f = scenario({ name: 'god.mjs', lines: 700, mode: 'legacy' });
  refused(gate(f), /legado acima de 600 linhas/);
  exception(f, 'god.mjs');
  const result = ok(gate(f));
  assert.equal(JSON.parse(result.out).verdict, 'APROVADO');
  assert.match(result.err, /correcao localizada/);
});
test('faixa 451..600 exige excecao: recusa antes e aceita apos size-exception e nova aprovacao', () => {
  const f = scenario({ name: 'medio.mjs', lines: 500, mode: 'legacy' });
  refused(gate(f), /exige justificativa arquitetural e excecao registrada/);
  exception(f, 'medio.mjs');
  approve(f);
  assert.equal(JSON.parse(ok(gate(f)).out).verdict, 'APROVADO');
});
test('justificativa registrada no livro tambem libera a faixa 451..600', () => {
  const f = scenario({ name: 'medio.mjs', lines: 500, mode: 'legacy' });
  refused(gate(f), /justificativa arquitetural e excecao registrada/);
  ok(call('ledger', 'justify', '--file', f.file, '--name', 'medio.mjs', '--reason', 'Arquivo coeso, responsabilidade unica e limite de dominio revisado'));
  approve(f);
  assert.equal(JSON.parse(ok(gate(f)).out).verdict, 'APROVADO');
});

test('size-exception grava excecao validada como objeto com motivo, data e revisao', () => {
  const f = init(fixture());
  exception(f, 'work.txt', 'Correcao localizada em arquivo legado coeso e revisado');
  const entry = read(f.file).sizeExceptions['work.txt'];
  assert.equal(typeof entry, 'object');
  assert.equal(entry.reason, 'Correcao localizada em arquivo legado coeso e revisado');
  assert.ok(!Number.isNaN(Date.parse(entry.date)));
  assert.ok(Number.isInteger(entry.revision) && entry.revision > 1);
});
test('size-exception recusa motivo curto demais', () => {
  const f = init(fixture());
  refused(call('ledger', 'size-exception', '--file', f.file, '--path', 'work.txt', '--reason', 'curto demais'), /20 caracteres/);
  assert.equal(read(f.file).sizeExceptions, undefined);
});
test('size-exception recusa caminho fora do escopo do livro', () => {
  const f = init(fixture());
  refused(call('ledger', 'size-exception', '--file', f.file, '--path', 'fora.mjs', '--reason', 'Motivo longo o bastante para passar da validacao minima'),
    /so para arquivo da tarefa/);
});
test('size-exception recusa duplicata exata', () => {
  const f = init(fixture());
  const reason = 'Excecao registrada para arquivo legado coeso e revisado';
  exception(f, 'work.txt', reason);
  refused(call('ledger', 'size-exception', '--file', f.file, '--path', 'work.txt', '--reason', reason), /ja registrada/);
});

// This test pins a real defect found while exercising the policy. It is intentionally failing: it
// documents the gap and must not be weakened in the test.
test('DEFEITO: motivo de excecao que nao e texto falha com erro interno em vez de recusa clara', () => {
  const f = fixture();
  write(path.join(f.repo, '.workflows.json'), { version: 1, maxFileLines: 300 });
  const spec = read(f.spec);
  spec.scope = ['work.txt', 'grande.mjs']; spec.deliveries[0].where = ['work.txt', 'grande.mjs']; write(f.spec, spec);
  write(path.join(f.repo, 'grande.mjs'), 'x\n'.repeat(350));
  init(f); ok(git(f, 'init')); ok(git(f, 'add', '--', 'work.txt'));
  ok(git(f, 'config', 'user.email', 'fixture@example.com')); ok(git(f, 'config', 'user.name', 'fixture'));
  ok(git(f, '-c', 'commit.gpgsign=false', 'commit', '-m', 'base'));
  ok(git(f, 'add', '--', 'grande.mjs'));
  const book = read(f.file);
  book.sizeExceptions = { 'grande.mjs': { reason: 12345, date: '2026-10-14T00:00:00.000Z', revision: 3 } };
  write(f.file, book);
  const result = gate(f);
  assert.notEqual(result.code, 0, 'livro adulterado precisa ser recusado');
  assert.doesNotMatch(result.err, /is not a function/, `recusa precisa ser mensagem de dominio, nao erro interno: ${result.err.trim().split('\n').at(-1)}`);
});
