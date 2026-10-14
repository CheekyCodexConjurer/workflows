import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { scripts, fixture, init, call, ok, refused, read, write, git, approve, gate } from './wf-helpers.mjs';

const IDENTITY = ['-c', 'user.name=fixture', '-c', 'user.email=fixture@test'];
const declared = (extra = {}) => ({ command: [process.execPath, '-e', 'process.exit(0)'], timeoutSeconds: 30, ...extra });

// A committed project whose scope, config tests and files are all under test control. Selection and
// reuse depend on real diffs against HEAD, so the baseline is committed instead of left untracked.
function scenario({ files, tests, scope }) {
  const f = fixture();
  f.table = path.join(f.root, 'table.md');
  f.review = path.join(f.root, 'review.json');
  write(path.join(f.repo, '.workflows.json'), { version: 1, tests });
  for (const [relative, data] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(f.repo, relative)), { recursive: true });
    write(path.join(f.repo, relative), data);
  }
  const spec = read(f.spec);
  spec.scope = scope;
  write(f.spec, spec);
  init(f);
  ok(git(f, 'init'));
  ok(git(f, ...IDENTITY, 'add', '--', ...scope));
  ok(git(f, ...IDENTITY, 'commit', '-m', 'base'));
  return f;
}
const run = (f, id) => call('watch', '--ledger', f.file, '--project-test', id, '--timeout', '20');
const stage = (f, ...relative) => ok(git(f, ...IDENTITY, 'add', '--', ...relative));
function deliver(f, { where, tests }) {
  const book = read(f.file);
  Object.assign(book.deliveries[0], { status: 'complete', where, tests });
  write(f.file, book);
  approve(f);
  return read(f.file);
}
const runsOf = (f, id) => read(f.file).runs.filter(r => r.id === id);
const refusedGate = (f, pattern) => refused(gate(f), pattern);

test('cumprimento 7: teste citado por entrega continua obrigatorio', () => {
  const f = scenario({
    files: { 'work.txt': '42\n', 'src/a.mjs': 'a1\n' },
    tests: { canary: declared(), alpha: declared({ paths: ['src/a.mjs'] }) },
    scope: ['work.txt', 'src/a.mjs']
  });
  write(path.join(f.repo, 'src/a.mjs'), 'a2\n'); stage(f, 'src/a.mjs');
  deliver(f, { where: ['work.txt'], tests: ['canary'] });
  // No `paths`, no `always`: only the delivery citation can make `canary` mandatory.
  refusedGate(f, /Teste canary nao executado\/aprovado/);
  ok(run(f, 'canary')); ok(run(f, 'alpha'));
  assert.equal(JSON.parse(ok(gate(f)).out).verdict, 'APROVADO');
});

test('cumprimento 6: so o teste cujo paths casa e exigido; o resto aparece em testsSkipped sem rodar a suite inteira', () => {
  const f = scenario({
    files: { 'work.txt': '42\n', 'src/a.mjs': 'a1\n', 'src/b.mjs': 'b1\n' },
    tests: { canary: declared(), alpha: declared({ paths: ['src/a.mjs'] }), beta: declared({ paths: ['src/b.mjs'] }) },
    scope: ['work.txt', 'src/a.mjs', 'src/b.mjs']
  });
  write(path.join(f.repo, 'src/a.mjs'), 'a2\n'); stage(f, 'src/a.mjs');
  deliver(f, { where: ['work.txt'], tests: ['canary'] });
  ok(run(f, 'canary'));
  // Prova da direcao oposta: `alpha` casa com o arquivo alterado e sem GREEN o gate nao fecha.
  refusedGate(f, /Teste alpha nao executado\/aprovado/);
  ok(run(f, 'alpha'));
  const verdict = JSON.parse(ok(gate(f)).out);
  assert.deepEqual(verdict.testsRequired, ['canary', 'alpha']);
  assert.deepEqual(verdict.testsSkipped, [{ id: 'beta', reason: 'nenhuma entrega/arquivo afetado exige este teste' }]);
  // `beta` nunca rodou e mesmo assim o gate fechou: nenhuma execucao completa da suite foi exigida.
  assert.equal(runsOf(f, 'beta').length, 0);
  assert.ok(read(f.file).runs.every(r => !(r.argv || []).includes('--test')));
});

test('cumprimento 6 (inverso): o teste cujo paths casa continua obrigatorio quando o alterado e o outro', () => {
  const f = scenario({
    files: { 'work.txt': '42\n', 'src/a.mjs': 'a1\n', 'src/b.mjs': 'b1\n' },
    tests: { canary: declared(), alpha: declared({ paths: ['src/a.mjs'] }), beta: declared({ paths: ['src/b.mjs'] }) },
    scope: ['work.txt', 'src/a.mjs', 'src/b.mjs']
  });
  write(path.join(f.repo, 'src/b.mjs'), 'b2\n'); stage(f, 'src/b.mjs');
  deliver(f, { where: ['work.txt'], tests: ['canary'] });
  ok(run(f, 'canary'));
  refusedGate(f, /Teste beta nao executado\/aprovado/);
  ok(run(f, 'beta'));
  const verdict = JSON.parse(ok(gate(f)).out);
  assert.deepEqual(verdict.testsRequired, ['canary', 'beta']);
  assert.deepEqual(verdict.testsSkipped.map(s => s.id), ['alpha']);
  assert.equal(runsOf(f, 'alpha').length, 0);
});

test('cumprimento 8: always: true forca um teste que a selecao por paths descartaria', () => {
  const f = scenario({
    files: { 'work.txt': '42\n', 'src/a.mjs': 'a1\n' },
    tests: { canary: declared(), alpha: declared({ paths: ['src/a.mjs'] }), gamma: declared({ always: true, paths: ['nunca/**'] }) },
    scope: ['work.txt', 'src/a.mjs']
  });
  write(path.join(f.repo, 'src/a.mjs'), 'a2\n'); stage(f, 'src/a.mjs');
  deliver(f, { where: ['work.txt'], tests: ['canary'] });
  ok(run(f, 'canary')); ok(run(f, 'alpha'));
  // `gamma` nao casa com arquivo nenhum nem e citado: so `always` pode exigi-lo.
  refusedGate(f, /Teste gamma nao executado\/aprovado/);
  ok(run(f, 'gamma'));
  const verdict = JSON.parse(ok(gate(f)).out);
  assert.deepEqual(verdict.testsRequired, ['canary', 'alpha', 'gamma']);
  assert.deepEqual(verdict.testsSkipped, []);
});

test('cumprimento 9: alterar arquivo do escopo que nenhum teste observa nao invalida a prova', () => {
  const f = scenario({
    files: { 'work.txt': '42\n', 'docs/notes.md': 'nota v1\n' },
    tests: { canary: declared() },
    scope: ['work.txt', 'docs/notes.md']
  });
  ok(run(f, 'canary'));
  deliver(f, { where: ['work.txt'], tests: ['canary'] });
  // `canary` observa apenas work.txt (via delivery.where): docs/notes.md e trabalho alheio a prova.
  write(path.join(f.repo, 'docs/notes.md'), 'nota v2\n'); stage(f, 'docs/notes.md');
  approve(f);
  assert.equal(JSON.parse(ok(gate(f)).out).verdict, 'APROVADO');
});

test('cumprimento 9 (inverso): alterar arquivo observado reporta ficou antigo e recusa', () => {
  const f = scenario({
    files: { 'work.txt': '42\n', 'docs/notes.md': 'nota v1\n' },
    tests: { canary: declared() },
    scope: ['work.txt', 'docs/notes.md']
  });
  ok(run(f, 'canary'));
  deliver(f, { where: ['work.txt'], tests: ['canary'] });
  write(path.join(f.repo, 'docs/notes.md'), 'nota v2\n'); stage(f, 'docs/notes.md');
  write(path.join(f.repo, 'work.txt'), '43\n'); stage(f, 'work.txt');
  approve(f);
  refusedGate(f, /Teste canary ficou antigo: conteudo\/configuracao mudou/);
});

test('paths com glob: arquivo coberto pelo glob invalida a prova gravada', () => {
  const f = scenario({
    files: { 'work.txt': '42\n', 'src/a.mjs': 'a1\n', 'src/b.mjs': 'b1\n' },
    tests: { alpha: declared({ paths: ['src/*.mjs'] }) },
    scope: ['work.txt', 'src/a.mjs', 'src/b.mjs']
  });
  write(path.join(f.repo, 'src/a.mjs'), 'a2\n'); stage(f, 'src/a.mjs');
  deliver(f, { where: ['src/a.mjs'], tests: ['alpha'] });
  ok(run(f, 'alpha'));
  assert.equal(JSON.parse(ok(gate(f)).out).verdict, 'APROVADO');
  // `src/b.mjs` tambem casa com `src/*.mjs`: se o glob fosse comparado literalmente, nada invalidaria.
  write(path.join(f.repo, 'src/b.mjs'), 'b2\n'); stage(f, 'src/b.mjs');
  refusedGate(f, /Teste alpha ficou antigo: conteudo\/configuracao mudou/);
});

test('cumprimento 9 com glob: arquivo fora do glob nao invalida a prova', () => {
  const f = scenario({
    files: { 'work.txt': '42\n', 'src/a.mjs': 'a1\n', 'src/b.mjs': 'b1\n', 'docs/notes.md': 'nota v1\n' },
    tests: { alpha: declared({ paths: ['src/*.mjs'] }) },
    scope: ['work.txt', 'src/a.mjs', 'src/b.mjs', 'docs/notes.md']
  });
  ok(run(f, 'alpha'));
  deliver(f, { where: ['src/a.mjs'], tests: ['alpha'] });
  write(path.join(f.repo, 'docs/notes.md'), 'nota v2\n'); stage(f, 'docs/notes.md');
  approve(f);
  assert.equal(JSON.parse(ok(gate(f)).out).verdict, 'APROVADO');
});

test('cumprimento 10: observedPaths devolve a uniao declarada, ignora o resto e devolve null sem declaracao', async () => {
  const state = await import(pathToFileURL(path.join(scripts, 'state.mjs')).href);
  assert.equal(typeof state.observedPaths, 'function', 'state.mjs deve exportar observedPaths');
  const config = {
    tests: { t1: { paths: ['src/*.mjs'] }, t2: {} },
    liveSurfaces: [{ id: 's1', paths: ['proc/**'], test: 't2' }, { id: 's2', paths: ['nunca/**'], test: 't1' }]
  };
  const book = { deliveries: [
    { id: 'D1', where: ['work.txt', 'sub\\dir\\x.mjs'], tests: ['t1'] },
    { id: 'D2', where: ['docs/outro.md'], tests: ['t9'] }
  ] };
  // t1: paths declarados + where das entregas que o citam + liveSurfaces cujo test e t1.
  assert.deepEqual(state.observedPaths(book, 't1', config), ['nunca/**', 'src/*.mjs', 'sub/dir/x.mjs', 'work.txt']);
  // t2: nenhuma entrega cita e nao ha paths, mas a superficie ao vivo declara o que ele observa.
  assert.deepEqual(state.observedPaths(book, 't2', config), ['proc/**']);
  // Entregas de outros testes nunca entram no conjunto: sem nenhuma declaracao propria, e null.
  assert.equal(state.observedPaths({ deliveries: [{ id: 'D2', where: ['docs/outro.md'], tests: ['t9'] }] }, 't1', { tests: {} }), null);
  // Sem declaracao: null, para o gate manter o comportamento conservador de escopo inteiro.
  assert.equal(state.observedPaths(book, 't3', config), null);
  assert.equal(state.observedPaths({ deliveries: [] }, 't9', { tests: {} }), null);
  // Entradas explicitas entram na uniao e a saida e ordenada, sem duplicar where repetido.
  assert.deepEqual(state.observedPaths({ deliveries: [{ where: ['b.txt', 'b.txt'], tests: ['t9'] }] }, 't9', { tests: {} }, ['a.txt']), ['a.txt', 'b.txt']);
});

test('o projeto aceita paths[] e always no teste e recusa valores invalidos', async () => {
  const f = fixture();
  const file = path.join(f.repo, '.workflows.json');
  const { projectConfig } = await import(pathToFileURL(path.join(scripts, 'project-config.mjs')).href);
  write(file, { version: 1, tests: { ok: declared({ paths: ['src/*.mjs'], always: true }) } });
  const config = projectConfig(f.repo, { warn: false });
  assert.deepEqual(config.tests.ok.paths, ['src/*.mjs']);
  assert.equal(config.tests.ok.always, true);
  for (const tests of [{ bad: declared({ paths: 'src/*.mjs' }) }, { bad: declared({ paths: [] }) },
    { bad: declared({ paths: ['/abs.mjs'] }) }, { bad: declared({ always: 'sim' }) }]) {
    write(file, { version: 1, tests });
    assert.throws(() => projectConfig(f.repo, { warn: false }), /(paths|always)/);
  }
});
