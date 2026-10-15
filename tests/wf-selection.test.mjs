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
// `settings` acrescenta campos da configuracao (superficies ao vivo, por exemplo) que precisam ser
// identicos na versao de HEAD e na do working tree para a mudanca continuar sendo local.
function scenario({ files, tests, scope, settings = {} }) {
  const f = fixture();
  f.table = path.join(f.root, 'table.md');
  f.review = path.join(f.root, 'review.json');
  write(path.join(f.repo, '.workflows.json'), { version: 1, tests, ...settings });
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

test('cumprimento 10: observedPaths usa a cobertura propria da suite e so cai no where sem ela', async () => {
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
  // t1 tem cobertura PROPRIA (`paths` + superficie ao vivo) e ela manda sozinha. O `where` da entrega
  // nao entra: ele diz onde a ENTREGA mexeu, e uma entrega cita varias suites com um `where` de dezenas
  // de arquivos — inclui-lo fazia a suite "observar" arquivo que ela nao executa e re-executar a toa
  // (medido: o contrato era invalidado por edicao em `wf-gate.mjs`, que ele nao roda).
  assert.deepEqual(state.observedPaths(book, 't1', config), ['nunca/**', 'src/*.mjs']);
  // t2: nao tem `paths`, mas a superficie ao vivo declara o que ele observa — tambem cobertura propria.
  assert.deepEqual(state.observedPaths(book, 't2', config), ['proc/**']);
  // Sem cobertura propria, o `where` das entregas que o citam e a unica aproximacao disponivel: evita
  // cair na comparacao do escopo inteiro e continua invalidando quando o que a entrega tocou muda.
  assert.deepEqual(state.observedPaths(book, 't9', config), ['docs/outro.md']);
  // Entregas de outros testes nunca entram no conjunto: sem nenhuma fonte, e null.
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

// (a) Mudanca LOCAL: mudam so definicoes de suites — `timeoutSeconds` de `alpha` e `paths` de
// `gama`. As suites alteradas passam a ser exigidas pela propria configuracao, e `beta` — que nada
// observa de alterado — nao pode ser exigida.
// (e) Este e o controle negativo: com a regra antiga (qualquer `.workflows.json` no diff exigia
// todas as suites) o gate recusaria por `beta`, que nunca rodou, e o `ok(gate(f))` falharia.
test('mudanca local no .workflows.json exige a suite alterada e nao todas', () => {
  const f = scenario({
    files: { 'work.txt': '42\n' },
    tests: { canary: declared(), alpha: declared({ paths: ['src/a.mjs'], timeoutSeconds: 30 }),
      beta: declared({ paths: ['src/b.mjs'] }), gama: declared({ paths: ['src/g.mjs'] }) },
    scope: ['work.txt', '.workflows.json']
  });
  write(path.join(f.repo, '.workflows.json'), { version: 1, tests: {
    canary: declared(), alpha: declared({ paths: ['src/a.mjs'], timeoutSeconds: 45 }),
    beta: declared({ paths: ['src/b.mjs'] }), gama: declared({ paths: ['src/g.mjs', 'src/h.mjs'] }) } });
  stage(f, '.workflows.json');
  deliver(f, { where: ['work.txt'], tests: ['canary'] });
  ok(run(f, 'canary')); ok(run(f, 'alpha')); ok(run(f, 'gama'));
  const verdict = JSON.parse(ok(gate(f)).out);
  assert.deepEqual(verdict.testsRequired, ['canary', 'alpha', 'gama']);
  assert.equal(verdict.testsRequiredReasons.alpha, 'suite afetada: timeoutSeconds');
  assert.equal(verdict.testsRequiredReasons.gama, 'suite afetada: paths');
  assert.deepEqual(verdict.testsSkipped.map(s => s.id), ['beta']);
  assert.equal(runsOf(f, 'beta').length, 0, 'beta nao pode ter sido exigida nem executada');
});

// (b) Suite NOVA no mapa: ela ainda nao tem execucao registrada, entao e exigida sozinha — o pedido
// e explicito que incluir uma suite nao pode forcar as demais. `beta` nada observa de alterado e
// continua pulada; `delta` nao casa com arquivo nenhum e ainda assim precisa rodar uma vez.
test('suite nova no mapa exige apenas ela e nao fica sem execucao', () => {
  const f = scenario({
    files: { 'work.txt': '42\n', 'src/s.mjs': 's1\n' },
    tests: { canary: declared(), beta: declared({ paths: ['src/b.mjs'] }) },
    scope: ['work.txt', 'src/s.mjs', '.workflows.json']
  });
  write(path.join(f.repo, '.workflows.json'), { version: 1, tests: {
    canary: declared(), beta: declared({ paths: ['src/b.mjs'] }),
    sigma: declared({ paths: ['src/s.mjs'] }), delta: declared({ paths: ['src/d.mjs'] }) } });
  write(path.join(f.repo, 'src/s.mjs'), 's2\n');
  stage(f, 'src/s.mjs', '.workflows.json');
  deliver(f, { where: ['work.txt'], tests: ['canary'] });
  ok(run(f, 'canary')); ok(run(f, 'sigma'));
  // A suite nova, sem execucao registrada, nao pode passar.
  refusedGate(f, /Teste delta nao executado\/aprovado/);
  ok(run(f, 'delta'));
  const verdict = JSON.parse(ok(gate(f)).out);
  assert.deepEqual([...verdict.testsRequired].sort(), ['canary', 'delta', 'sigma']);
  assert.equal(verdict.testsRequiredReasons.sigma, 'arquivo afetado');
  assert.equal(verdict.testsRequiredReasons.delta, 'suite nova sem execucao registrada');
  // Controle negativo da correcao: `beta` NAO e exigida pela inclusao de `delta`.
  assert.deepEqual(verdict.testsSkipped.map(s => s.id), ['beta']);
  assert.equal(runsOf(f, 'beta').length, 0, 'incluir suite nova nao pode forcar as demais');
});

// (b) Dependencia compartilhada: o lockfile/`package.json` tem alcance desconhecido mesmo sem
// `.workflows.json` no diff, entao a cobertura volta a ser ampla.
test('dependencia compartilhada alterada exige cobertura ampla', () => {
  const f = scenario({
    files: { 'work.txt': '42\n', 'package.json': '{"name":"fixture"}\n' },
    tests: { canary: declared(), beta: declared() },
    scope: ['work.txt', 'package.json', '.workflows.json']
  });
  write(path.join(f.repo, 'package.json'), '{"name":"fixture","version":"2"}\n');
  stage(f, 'package.json');
  deliver(f, { where: ['work.txt'], tests: ['canary'] });
  ok(run(f, 'canary'));
  refusedGate(f, /Teste beta nao executado\/aprovado/);
  ok(run(f, 'beta'));
  const verdict = JSON.parse(ok(gate(f)).out);
  assert.deepEqual([...verdict.testsRequired].sort(), ['beta', 'canary']);
  assert.equal(verdict.testsRequiredReasons.beta, 'configuracao global alterada');
});

// Remocao de suite: `beta` sai e `gamma` passa a declarar o mesmo alcance. A cobertura removida nao
// pode ficar sem prova, entao `gamma` e exigida. O motivo nomeia PRIMEIRO o fato dominante (assumiu a
// cobertura de `beta`) e, em seguida, que a propria definicao mudou: sem o primeiro, o relatorio
// esconderia que ela passou a responder por algo que saiu da configuracao.
test('suite removida: quem assume a cobertura e exigido', () => {
  const f = scenario({
    files: { 'work.txt': '42\n' },
    tests: { canary: declared(), beta: declared({ paths: ['src/*.mjs'] }), gamma: declared({ paths: ['src/legado/**'] }) },
    scope: ['work.txt', '.workflows.json']
  });
  write(path.join(f.repo, '.workflows.json'), { version: 1, tests: {
    canary: declared(), gamma: declared({ paths: ['src/*.mjs', 'src/legado/**'] }) } });
  stage(f, '.workflows.json');
  deliver(f, { where: ['work.txt'], tests: ['canary'] });
  ok(run(f, 'canary'));
  refusedGate(f, /Teste gamma nao executado\/aprovado/);
  ok(run(f, 'gamma'));
  const verdict = JSON.parse(ok(gate(f)).out);
  assert.deepEqual([...verdict.testsRequired].sort(), ['canary', 'gamma']);
  assert.match(verdict.testsRequiredReasons.gamma, /^suite removida: cobertura reaproveitada de beta/);
  assert.match(verdict.testsRequiredReasons.gamma, /suite afetada: paths/);
});

// Suite removida em que a sucessora NAO muda os proprios `paths` (ela ja declarava o mesmo alcance):
// o motivo tem de cita-la mesmo assim. Sem isso, a cobertura removida ficaria sem prova nomeada.
test('suite removida sem mudanca na sucessora ainda exige a sucessora', () => {
  const f = scenario({
    files: { 'work.txt': '42\n', 'src/x.mjs': 'x1\n' },
    tests: { canary: declared(), beta: { ...declared({ paths: ['src/x.mjs'] }), timeoutSeconds: 31 },
      gamma: declared({ paths: ['src/x.mjs'] }) },
    scope: ['work.txt', 'src/x.mjs', '.workflows.json']
  });
  write(path.join(f.repo, '.workflows.json'), { version: 1, tests: {
    canary: declared(), gamma: declared({ paths: ['src/x.mjs'] }) } });
  stage(f, '.workflows.json');
  deliver(f, { where: ['work.txt'], tests: ['canary'] });
  ok(run(f, 'canary'));
  refusedGate(f, /Teste gamma nao executado\/aprovado/);
  ok(run(f, 'gamma'));
  const verdict = JSON.parse(ok(gate(f)).out);
  assert.equal(verdict.testsRequiredReasons.gamma, 'suite removida: cobertura reaproveitada de beta');
  assert.deepEqual([...verdict.testsRequired].sort(), ['canary', 'gamma']);
});

// Remover a suite do mapa nao apaga o que uma entrega declarava observar: `beta` sai da configuracao,
// mas a entrega continua citando o ID. O gate nao fecha — e a recusa passou a vir ANTES, da remocao
// sem quem assuma a cobertura (mais forte que "nao executado": barra a exigencia de suite que sumiu).
test('suite removida citada por entrega nao fecha sem prova', () => {
  const f = scenario({
    files: { 'work.txt': '42\n' },
    tests: { canary: declared(), beta: declared({ paths: ['src/b.mjs'] }) },
    scope: ['work.txt', '.workflows.json']
  });
  write(path.join(f.repo, '.workflows.json'), { version: 1, tests: { canary: declared() } });
  stage(f, '.workflows.json');
  deliver(f, { where: ['work.txt'], tests: ['canary', 'beta'] });
  ok(run(f, 'canary'));
  refusedGate(f, /Suite removida sem quem assuma a cobertura: beta/);
});

// BLOCKER P2 da revisao independente: MANTE A CHAVE no mapa e PERDER os `paths` nao e o mesmo que ser
// suite agregada. A suite deixa de ser citada por "arquivo afetado", e o que ela cobria fica sem prova
// nenhuma — `removalReason` nao pega, porque ele so olha suites AUSENTES do mapa. O gate APROVAVA com
// o arquivo alterado e nada o cobrindo. O par de casos abaixo fixa os dois lados: sem herdeiro RECUSA;
// com a cobertura assumida por outra suite segue valido (senao a exigencia volta a ser cerimonial).
test('suite que mantem a chave e perde os paths nao fica sem cobertura', () => {
  const f = scenario({
    files: { 'work.txt': '42\n', 'src/b.mjs': 'b1\n' },
    tests: { canary: declared(), beta: declared({ paths: ['src/b.mjs'] }) },
    scope: ['work.txt', 'src/b.mjs', '.workflows.json']
  });
  // `beta` mantem o ID e perde os `paths`; nenhuma outra suite declara `src/b.mjs`.
  write(path.join(f.repo, '.workflows.json'), { version: 1, tests: { canary: declared(), beta: declared() } });
  write(path.join(f.repo, 'src/b.mjs'), 'b2\n');
  stage(f, '.workflows.json', 'src/b.mjs');
  deliver(f, { where: ['work.txt'], tests: ['canary'] });
  ok(run(f, 'canary'));
  // Cobertura sumiu sem herdeiro: exigir `beta` (a suite que perdeu os `paths`) e o minimo.
  refusedGate(f, /Teste beta/);
});

test('suite que perde os paths com a cobertura assumida por outra nao e exigida', () => {
  const f = scenario({
    files: { 'work.txt': '42\n', 'src/b.mjs': 'b1\n' },
    tests: { canary: declared({ paths: ['src/b.mjs'] }), beta: declared({ paths: ['src/b.mjs'] }) },
    scope: ['work.txt', 'src/b.mjs', '.workflows.json']
  });
  // `beta` perde os `paths`, mas `canary` passa a declarar o mesmo caminho: a cobertura foi assumida,
  // entao exigir `beta` seria prova cerimonial (e faria a agregada do projeto real voltar a ser exigida).
  write(path.join(f.repo, '.workflows.json'), { version: 1, tests: { canary: declared({ paths: ['src/b.mjs'] }), beta: declared() } });
  write(path.join(f.repo, 'src/b.mjs'), 'b2\n');
  stage(f, '.workflows.json', 'src/b.mjs');
  deliver(f, { where: ['src/b.mjs'], tests: ['canary'] });
  ok(run(f, 'canary'));
  const verdict = JSON.parse(ok(gate(f)).out);
  assert.equal(verdict.verdict, 'APROVADO');
  assert.deepEqual([...verdict.testsRequired].sort(), ['canary']);
});

// Conferencia sem caso que a matasse: uma suite que SAIU da configuracao mas segue no HEAD e citada
// por entrega tem o comando conferido contra o que ela declarava no HEAD (`declarado || doHead`).
// Sem essa segunda origem, `declarado` fica indefinido e a execucao de comando LIVRE passaria como se
// fosse a do HEAD. O caso precisa de herdeiro (`paths` em comum) para nao cair antes na recusa de
// cobertura orfa, e de um comando DIVERGENTE para o guarda de `argv` ser o que recusa.
test('suite que saiu da config e segue no HEAD tem o comando do HEAD conferido', () => {
  const f = scenario({
    files: { 'work.txt': '42\n', 'src/b.mjs': 'b1\n' },
    // `beta` declara um comando DISTINTO no HEAD: e contra ELE que a execucao e conferida depois que a
    // suite sai da configuracao. Sem essa distincao o comando livre coincidiria e nada seria provado.
    tests: { canary: declared(), beta: declared({ paths: ['src/b.mjs'], command: [process.execPath, '-e', 'process.exit(0)', 'beta'] }) },
    scope: ['work.txt', 'src/b.mjs', '.workflows.json']
  });
  // `canary` herda os `paths` de `beta` ao sair esta da configuracao: cobertura assumida, sem orfa.
  write(path.join(f.repo, '.workflows.json'), { version: 1, tests: { canary: declared({ paths: ['src/b.mjs'] }) } });
  stage(f, '.workflows.json');
  deliver(f, { where: ['work.txt', 'src/b.mjs'], tests: ['canary', 'beta'] });
  ok(run(f, 'canary'));
  // `beta` executa comando LIVRE: nao e o que ela declarava no HEAD. Um comando que DIVERGE do HEAD
  // e o que faz o guarda de `argv` ser quem recusa.
  ok(call('watch', '--ledger', f.file, '--test', 'beta', '--timeout', '20',
    '--command-json', JSON.stringify([process.execPath, '-e', 'process.exit(0)'])));
  ok(call('ledger', 'table', '--file', f.file, '--output', f.table));
  approve(f);
  refusedGate(f, /Teste beta nao usou comando configurado/);
});

// (d) Nao regride a selecao que ja existia: com uma mudanca LOCAL na configuracao e arquivos
// alterados, entrega, paths, always e superficie ao vivo continuam exigindo cada uma a sua suite,
// pela sua propria regra, e `outro` continua pulada.
test('mudanca local preserva entrega, paths, always e superficie ao vivo', () => {
  const surfaces = [{ id: 'sup', paths: ['src/sup.mjs'], test: 'superficie' }];
  const suites = {
    entrega: declared(),
    alvo: declared({ paths: ['src/alvo.mjs'], timeoutSeconds: 30 }),
    sempre: declared({ always: true, paths: ['nunca/**'] }),
    superficie: declared({ kind: 'live' }),
    outro: declared({ paths: ['src/outro.mjs'] })
  };
  const config = { version: 1, tests: suites, liveSurfaces: surfaces };
  const f = scenario({
    files: { 'work.txt': '42\n', 'src/alvo.mjs': 'a1\n', 'src/sup.mjs': 's1\n', 'src/outro.mjs': 'o1\n' },
    tests: suites,
    settings: { liveSurfaces: surfaces },
    scope: ['work.txt', 'src/alvo.mjs', 'src/sup.mjs', 'src/outro.mjs', '.workflows.json']
  });
  write(path.join(f.repo, '.workflows.json'), { ...config, tests: { ...suites, alvo: declared({ paths: ['src/alvo.mjs'], timeoutSeconds: 45 }) } });
  write(path.join(f.repo, 'src/alvo.mjs'), 'a2\n');
  write(path.join(f.repo, 'src/sup.mjs'), 's2\n');
  stage(f, 'src/alvo.mjs', 'src/sup.mjs', '.workflows.json');
  deliver(f, { where: ['work.txt'], tests: ['entrega'] });
  for (const id of ['entrega', 'alvo', 'sempre', 'superficie']) ok(run(f, id));
  const verdict = JSON.parse(ok(gate(f)).out);
  assert.deepEqual([...verdict.testsRequired].sort(), ['alvo', 'entrega', 'sempre', 'superficie']);
  assert.equal(verdict.testsRequiredReasons.entrega, 'entrega D1');
  assert.equal(verdict.testsRequiredReasons.alvo, 'arquivo afetado');
  assert.equal(verdict.testsRequiredReasons.sempre, 'sempre obrigatorio no projeto');
  assert.equal(verdict.testsRequiredReasons.superficie, 'superficie sup');
  assert.deepEqual(verdict.testsSkipped.map(s => s.id), ['outro']);
});

// COMPROVACAO 2 e 3 — validade por SUITE. O cenario muda o `.workflows.json` na definicao de OUTRA
// suite (comprovacao 2: a prova da primeira continua valida, sem reexecucao) e depois altera um
// arquivo DECLARADO nos `paths` da primeira (comprovacao 3: a prova fica antiga e o gate recusa).
// Antes deste mecanismo a prova usava o digest do arquivo inteiro: corrigir a agulha de mutacao ou a
// definicao de outra suite invalidava os 16 arquivos de `wf-scripts` sem nenhum deles ter mudado.
test('mudar a definicao de OUTRA suite nao invalida a prova; mudar um arquivo coberto invalida', () => {
  const f = scenario({
    files: { 'work.txt': '42\n', 'src/a.mjs': 'a1\n', 'src/b.mjs': 'b1\n' },
    tests: { alpha: declared({ paths: ['src/a.mjs'] }), beta: declared({ paths: ['src/b.mjs'], timeoutSeconds: 30 }) },
    scope: ['work.txt', 'src/a.mjs', 'src/b.mjs', '.workflows.json']
  });
  ok(run(f, 'alpha'));
  deliver(f, { where: ['work.txt'], tests: ['alpha'] });
  // Comprovacao 2: so `beta` muda (timeout). `beta` passa a ser exigida por ter mudado a si mesma;
  // `alpha` nao observa `beta` e a prova dela continua valida, sem reexecucao.
  write(path.join(f.repo, '.workflows.json'), { version: 1, tests: {
    alpha: declared({ paths: ['src/a.mjs'] }), beta: declared({ paths: ['src/b.mjs'], timeoutSeconds: 45 }) } });
  stage(f, '.workflows.json');
  refusedGate(f, /Teste beta nao executado\/aprovado/);
  ok(run(f, 'beta'));
  approve(f); // a revisao precisa descrever a configuracao atual para o fechamento legitimo passar
  const verdict = JSON.parse(ok(gate(f)).out);
  assert.equal(verdict.verdict, 'APROVADO', 'a prova de alpha sobrevive a mudanca de outra suite');
  assert.equal(verdict.testsRequiredReasons.beta, 'suite afetada: timeoutSeconds');
  assert.equal(runsOf(f, 'alpha').length, 1, 'alpha NAO foi reexecutada');
  // Comprovacao 3: agora um arquivo dos `paths` de `alpha` muda -> recusa por prova antiga.
  write(path.join(f.repo, 'src/a.mjs'), 'a2\n');
  stage(f, 'src/a.mjs');
  refusedGate(f, /Teste alpha ficou antigo/);
  // E a propria definicao de `alpha` tambem invalida a prova dela.
  ok(run(f, 'alpha'));
  write(path.join(f.repo, '.workflows.json'), { version: 1, tests: {
    alpha: declared({ paths: ['src/a.mjs'], timeoutSeconds: 45 }), beta: declared({ paths: ['src/b.mjs'], timeoutSeconds: 45 }) } });
  stage(f, '.workflows.json');
  refusedGate(f, /Teste alpha ficou antigo: definicao da suite mudou/);
});

// COMPROVACAO 5 — por configuracao, sem caminho fixo: os nomes de suite e de arquivo sao arbitrarios
// e o mecanismo nao depende de nenhum nome deste repositorio. O projeto de teste usa outro conjunto
// de suites; o hash por suite, a classificacao proporcional e a frescura funcionam igual.
test('validade por suite funciona em projeto arbitrario sem nome fixo de repositorio', () => {
  const f = scenario({
    files: { 'lib/um.mjs': 'u1\n', 'lib/dois.mjs': 'd1\n' },
    tests: { 'checagem-um': declared({ paths: ['lib/um.mjs'] }), 'checagem-dois': declared({ paths: ['lib/dois.mjs'] }) },
    scope: ['lib/um.mjs', 'lib/dois.mjs', '.workflows.json']
  });
  ok(run(f, 'checagem-um'));
  deliver(f, { where: ['lib/um.mjs'], tests: ['checagem-um'] });
  write(path.join(f.repo, '.workflows.json'), { version: 1, tests: {
    'checagem-um': declared({ paths: ['lib/um.mjs'] }), 'checagem-dois': declared({ paths: ['lib/dois.mjs'], timeoutSeconds: 44 }) } });
  stage(f, '.workflows.json');
  // So a suite cuja definicao mudou e exigida; a outra continua coberta pela prova que ja tinha.
  refusedGate(f, /Teste checagem-dois nao executado\/aprovado/);
  ok(run(f, 'checagem-dois'));
  approve(f);
  const verdict = JSON.parse(ok(gate(f)).out);
  assert.equal(verdict.verdict, 'APROVADO');
  assert.equal(verdict.testsRequiredReasons['checagem-dois'], 'suite afetada: timeoutSeconds');
  assert.equal(runsOf(f, 'checagem-um').length, 1, 'a suite nao afetada nao foi reexecutada');
});

// COMPROVACAO 1 — o fechamento aceita cobertura ESPECIFICA suficiente, sem execucao completa: so as
// suites que o impacto exige rodam e as demais ficam em `testsSkipped` com motivo.
test('fechamento aceita cobertura especifica suficiente sem execucao completa', () => {
  const f = scenario({
    files: { 'work.txt': '42\n', 'src/a.mjs': 'a1\n', 'src/b.mjs': 'b1\n', 'src/c.mjs': 'c1\n' },
    tests: { canary: declared(), alpha: declared({ paths: ['src/a.mjs'] }),
      beta: declared({ paths: ['src/b.mjs'] }), gama: declared({ paths: ['src/c.mjs'] }) },
    scope: ['work.txt', 'src/a.mjs', 'src/b.mjs', 'src/c.mjs']
  });
  write(path.join(f.repo, 'src/a.mjs'), 'a2\n'); stage(f, 'src/a.mjs');
  deliver(f, { where: ['work.txt'], tests: ['canary'] });
  ok(run(f, 'canary')); ok(run(f, 'alpha'));
  const verdict = JSON.parse(ok(gate(f)).out);
  assert.equal(verdict.verdict, 'APROVADO');
  assert.deepEqual(verdict.testsRequired, ['canary', 'alpha']);
  assert.deepEqual(verdict.testsSkipped.map(s => s.id).sort(), ['beta', 'gama']);
  assert.equal(runsOf(f, 'beta').length + runsOf(f, 'gama').length, 0, 'nenhuma suite nao exigida rodou');
});

// COMPROVACAO 4 — teste necessario ausente continua bloqueando; e um teste que RODA e FALHA tambem.
test('teste necessario ausente ou falho continua bloqueando o fechamento', () => {
  const ausente = scenario({
    files: { 'work.txt': '42\n', 'src/a.mjs': 'a1\n' },
    tests: { canary: declared(), alpha: declared({ paths: ['src/a.mjs'] }) },
    scope: ['work.txt', 'src/a.mjs']
  });
  write(path.join(ausente.repo, 'src/a.mjs'), 'a2\n'); stage(ausente, 'src/a.mjs');
  deliver(ausente, { where: ['work.txt'], tests: ['canary'] });
  ok(run(ausente, 'canary'));
  refusedGate(ausente, /Teste alpha nao executado\/aprovado/);

  // Falho: a suite e exigida, executa de verdade e sai com erro -> a execucao nao pode virar prova
  // verde, e o gate continua recusando o fechamento.
  const falho = scenario({
    files: { 'work.txt': '42\n', 'src/a.mjs': 'a1\n' },
    tests: { canary: declared(), alpha: { command: [process.execPath, '-e', 'process.exit(3)'], timeoutSeconds: 30, paths: ['src/a.mjs'] } },
    scope: ['work.txt', 'src/a.mjs']
  });
  write(path.join(falho.repo, 'src/a.mjs'), 'a2\n'); stage(falho, 'src/a.mjs');
  deliver(falho, { where: ['work.txt'], tests: ['canary', 'alpha'] });
  ok(run(falho, 'canary'));
  const falha = call('watch', '--ledger', falho.file, '--project-test', 'alpha', '--timeout', '20');
  assert.notEqual(falha.code, 0, 'a suite exigida realmente falhou');
  assert.equal(runsOf(falho, 'alpha').at(-1).exitCode, 3, 'a falha ficou registrada');
  refusedGate(falho, /Teste alpha nao executado\/aprovado/);
});
// COMPATIBILIDADE do Item 1: registro antigo, gravado antes do campo `suiteSha256`, NAO pode virar
// aprovacao silenciosa. A escolha foi comparar com o hash GLOBAL (mais estrita) quando o campo novo
// falta: sem ele nao da para saber a qual definicao aquela prova corresponde, e presumir equivalencia
// aceitaria prova de uma suite que mudou. Por isso o registro velho segue valido apenas enquanto a
// configuracao INTEIRA nao mudou; qualquer alteracao o invalida.
test('registro antigo sem suiteSha256 nao aprova depois de mudar a configuracao', () => {
  const f = scenario({
    files: { 'work.txt': '42\n', 'src/a.mjs': 'a1\n', 'docs/n.md': 'v1\n' },
    tests: { canary: declared(), alpha: declared({ paths: ['src/a.mjs'] }), beta: declared({ paths: ['src/b.mjs'] }) },
    scope: ['work.txt', 'src/a.mjs', 'docs/n.md', '.workflows.json']
  });
  ok(run(f, 'canary')); ok(run(f, 'alpha'));
  deliver(f, { where: ['work.txt'], tests: ['canary', 'alpha'] });
  // O registro real tem o campo novo; apaga-lo simula uma execucao anterior a esta correcao.
  const book = read(f.file);
  for (const record of book.runs) delete record.suiteSha256;
  write(f.file, book);
  // `docs/n.md` nao e observado por nenhuma das duas suites: alteracao alheia a prova, so para haver
  // o que preparar. Sem mudanca de configuracao, o registro antigo continua valido.
  write(path.join(f.repo, 'docs/n.md'), 'v2\n'); stage(f, 'docs/n.md'); approve(f);
  assert.equal(JSON.parse(ok(gate(f)).out).verdict, 'APROVADO');
  // Com a definicao de OUTRA suite alterada, o registro antigo NAO pode passar: sem o campo novo,
  // `alpha` cai na comparacao global e a configuracao inteira mudou.
  write(path.join(f.repo, '.workflows.json'), { version: 1, tests: {
    canary: declared(), alpha: declared({ paths: ['src/a.mjs'] }), beta: declared({ paths: ['src/b.mjs'], timeoutSeconds: 45 }) } });
  stage(f, '.workflows.json'); approve(f);
  refusedGate(f, /Teste (canary|alpha) ficou antigo: conteudo\/configuracao mudou/);
});

// ITEM 2 — campo FORA de `tests` continua GLOBAL: `liveSurfaces`, `mutation`, `maxFileLines`,
// `protectedPaths` e idioma mudam o alcance de varios, entao nenhuma suite fica de fora. O contraste
// com a mudanca local (Item 2) e o ponto: o mesmo arquivo, mudanca de alcance diferente.
test('mudar campo fora de tests exige cobertura ampla', () => {
  const surfaces = [{ id: 'sup', paths: ['src/sup.mjs'], test: 'superficie' }];
  const suites = { canary: declared(), alvo: declared({ paths: ['src/alvo.mjs'] }), superficie: declared({ kind: 'live' }) };
  const f = scenario({
    files: { 'work.txt': '42\n', 'src/alvo.mjs': 'a1\n', 'src/sup.mjs': 's1\n' },
    tests: suites,
    settings: { liveSurfaces: surfaces },
    scope: ['work.txt', 'src/alvo.mjs', 'src/sup.mjs', '.workflows.json']
  });
  // Muda SO um campo fora de `tests` (declara uma segunda superficie): alcance desconhecido.
  write(path.join(f.repo, '.workflows.json'), { version: 1, tests: suites,
    liveSurfaces: [...surfaces, { id: 'sup2', paths: ['src/outro.mjs'], test: 'superficie' }] });
  stage(f, '.workflows.json');
  deliver(f, { where: ['work.txt'], tests: ['canary'] });
  ok(run(f, 'canary'));
  // `alvo` nada observa de alterado e ainda assim e exigida: cobertura ampla. A recusa pode citar
  // `superficie` (a superficie ao vivo, exigida pelo mesmo motivo) antes de `alvo` — a ordem das
  // recusas nao e contrato, o conjunto exigido e. A checagem do conjunto tem de ser FEITA AQUI: o
  // gate para na primeira suite ausente, entao uma segunda execucao so citaria `alvo` depois de
  // `superficie` ser provida.
  const primeira = call('gate', '--ledger', f.file, '--table', f.table);
  refused(primeira, /Teste (alvo|superficie) nao executado\/aprovado/);
  ok(run(f, 'superficie'));
  const segunda = call('gate', '--ledger', f.file, '--table', f.table);
  refused(segunda, /Teste alvo nao executado\/aprovado/);
  ok(run(f, 'alvo'));
  approve(f);
  const verdict = JSON.parse(ok(gate(f)).out);
  assert.equal(verdict.verdict, 'APROVADO');
});

// Sem versao anterior em HEAD (arquivo novo no repositorio, ou repositorio ainda sem HEAD) nao ha o
// que comparar: o alcance e desconhecido, entao a mudanca e global e nenhuma suite fica de fora. A
// chamada e direta porque, sem HEAD, o gate nem chega a comparar o index. Na direcao oposta, o
// arquivo fora do diff nao cita suite nenhuma.
test('configuracao sem versao anterior em HEAD exige todas as suites', async () => {
  const f = fixture();
  write(path.join(f.repo, '.workflows.json'), { version: 1, tests: { alfa: declared(), beta: declared() } });
  const { projectConfig } = await import(pathToFileURL(path.join(scripts, 'project-config.mjs')).href);
  const { requiredTests } = await import(pathToFileURL(path.join(scripts, 'wf-gate.mjs')).href);
  const config = projectConfig(f.repo, { warn: false });
  const required = requiredTests({ repo: f.repo, deliveries: [] }, config, new Set(['.workflows.json']));
  assert.deepEqual([...required.keys()].sort(), ['alfa', 'beta']);
  assert.equal(required.get('alfa'), 'configuracao global alterada');
  assert.equal(requiredTests({ repo: f.repo, deliveries: [] }, config, new Set(['work.txt'])).size, 0);
});

// Achado P1-selecao da revisao independente: APAGAR o `.workflows.json` inteiro apagava tambem a
// exigencia. `changedRanges` nao registra arquivo DELETADO (`+++ /dev/null`), entao `root` ficava
// indefinido e a selecao devolvia exigencia NENHUMA — a remocao maxima (todas as suites) exigia a
// menor prova, bastando refazer so o teste citado pela entrega. A verificacao seguinte mostrou a
// mesma classe em duas variacoes: remocao PARCIAL sem quem assuma a cobertura, e HEAD ILEGIVEL. As
// tres RECUSAM o fechamento nomeando o que sumiu. Reviver os IDs antigos seria pior: sem `config`
// declarada, `argv` e `observedPaths` nao seriam conferidos e uma prova vazia passaria.
test('apagar a configuracao inteira recusa o fechamento em vez de zerar a exigencia', async () => {
  const f = fixture();
  const config = { version: 1, tests: { alfa: declared(), beta: declared(), gama: declared() } };
  write(path.join(f.repo, '.workflows.json'), config);
  write(path.join(f.repo, 'work.txt'), 'v1\n');
  ok(git(f, 'init'));
  ok(git(f, ...IDENTITY, 'add', '--', '.workflows.json', 'work.txt'));
  ok(git(f, ...IDENTITY, 'commit', '-m', 'base'));
  fs.rmSync(path.join(f.repo, '.workflows.json'));
  const { projectConfig } = await import(pathToFileURL(path.join(scripts, 'project-config.mjs')).href);
  const { removalReason, requiredTests } = await import(pathToFileURL(path.join(scripts, 'wf-gate.mjs')).href);
  const configApos = projectConfig(f.repo, { warn: false });
  assert.deepEqual(Object.keys(configApos.tests), [], 'sem o arquivo nao ha suite declarada');
  // `removalReason` e a funcao publica que decide; sem remocao orfa o gate segue o caminho normal.
  assert.match(removalReason(f.repo, configApos, new Set()), /Suite removida sem quem assuma a cobertura: alfa, beta, gama/);
  // E a propria selecao recusa, em vez de devolver "exigencia nenhuma".
  assert.throws(() => requiredTests({ repo: f.repo, deliveries: [], scope: ['work.txt'] }, configApos, new Set(['work.txt'])),
    /Suite removida sem quem assuma a cobertura/);
  // Remocao PARCIAL sem quem assuma a cobertura tambem recusa (o caso que escapava antes).
  const parcial = { version: 1, tests: { canary: declared() } };
  write(path.join(f.repo, '.workflows.json'), parcial);
  const configParcial = projectConfig(f.repo, { warn: false });
  assert.match(removalReason(f.repo, configParcial, new Set()),
    /Suite removida sem quem assuma a cobertura: alfa, beta, gama/);
  // Caminho legitimo: uma suite sobrevivente que declara os MESMOS `paths` assume a cobertura. O
  // cenario troca a base do HEAD por uma suite com alcance declarado, para haver o que herdar.
  const comPaths = { version: 1, tests: { beta: declared({ paths: ['src/x.mjs'] }) } };
  write(path.join(f.repo, '.workflows.json'), comPaths);
  ok(git(f, ...IDENTITY, 'add', '--', '.workflows.json'));
  ok(git(f, ...IDENTITY, 'commit', '-m', 'beta com alcance'));
  const herdado = { version: 1, tests: { beta: declared({ paths: ['src/x.mjs'] }), canary: declared({ paths: ['src/x.mjs'] }) } };
  write(path.join(f.repo, '.workflows.json'), herdado);
  const configHerdado = projectConfig(f.repo, { warn: false });
  assert.equal(removalReason(f.repo, configHerdado, new Set()), null, 'cobertura herdada nao recusa');
  // Suite removida que a ENTREGA cita NAO e isenta: sai do mapa, a entrega ainda a cita, e ninguem
  // assumiu a cobertura dela — recusa. Antes a isencao deixava a exigencia valer com comando livre, e
  // uma execucao trivial com `console.log` aprovava: a suite removida provava nada.
  const semBeta = { version: 1, tests: { canary: declared({ paths: ['outro.txt'] }) } };
  write(path.join(f.repo, '.workflows.json'), semBeta);
  const configSemBeta = projectConfig(f.repo, { warn: false });
  assert.match(removalReason(f.repo, configSemBeta, new Set(['beta'])),
    /Suite removida sem quem assuma a cobertura: beta/, 'citada por entrega tambem recusa aqui');
  assert.match(removalReason(f.repo, configSemBeta, new Set()),
    /Suite removida sem quem assuma a cobertura: beta/, 'a isencao nao muda a decisao');
  // HEAD ILEGIVEL (declarava `tests` nao-objeto): sem saber o que existia, o alcance e desconhecido e
  // a resposta e recusar — nunca "nenhuma exigencia". O HEAD e montado pelo Git direto, porque o
  // proprio carregador de configuracao recusaria esse conteudo.
  const f2 = fixture();
  write(path.join(f2.repo, '.workflows.json'), { version: 1, tests: [] });
  write(path.join(f2.repo, 'work.txt'), 'v1\n');
  ok(git(f2, 'init'));
  ok(git(f2, ...IDENTITY, 'add', '--', '.workflows.json', 'work.txt'));
  ok(git(f2, ...IDENTITY, 'commit', '-m', 'base ilegivel'));
  fs.rmSync(path.join(f2.repo, '.workflows.json'));
  const configSemArquivo = projectConfig(f2.repo, { warn: false });
  assert.match(removalReason(f2.repo, configSemArquivo, new Set()), /HEAD ilegivel/);
});

// Ressalva P3-1 do revisor: ID citado por entrega que NAO existe na configuracao nem no HEAD nao tem
// comando legitimo, mas `if (declared)` pulava a conferencia e uma execucao com `--command-json`
// livre APROVAVA — a exigencia provava nada. O comentario declarava a rota coberta; nao estava.
test('ID citado pela entrega que nao existe na configuracao nem no HEAD e recusado', () => {
  const f = scenario({
    files: { 'work.txt': '42\n' },
    tests: { canary: declared() },
    scope: ['work.txt', '.workflows.json']
  });
  deliver(f, { where: ['work.txt'], tests: ['canary'] });
  ok(run(f, 'canary'));
  // O ID fabricado entra no livro citado pela entrega (o campo `tests` da entrega nao e validado
  // contra a configuracao) e a execucao e registrada pelo caminho real, com comando livre.
  // O ID fabricado entra no livro citado pela entrega (o campo `tests` da entrega nao e validado
  // contra a configuracao) e a execucao e registrada pelo caminho real, com comando livre. A ordem
  // importa: a alteracao observada vem ANTES, para a prova de `fantasma` nascer fresca e o gate
  // chegar ao guarda de comando — antes disso a propria frescura ja recusaria.
  const book = read(f.file);
  book.deliveries[0].tests = ['canary', 'fantasma'];
  write(f.file, book);
  write(path.join(f.repo, 'work.txt'), '43\n');
  stage(f, 'work.txt');
  ok(run(f, 'canary'));
  ok(call('watch', '--ledger', f.file, '--test', 'fantasma', '--timeout', '20',
    '--command-json', JSON.stringify([process.execPath, '-e', 'process.exit(0)'])));
  ok(call('ledger', 'table', '--file', f.file, '--output', f.table));
  approve(f);
  refusedGate(f, /fantasma nao existe na configuracao do projeto nem existia no HEAD/);
});

// Achado do revisor na reverificacao do delta: a isencao `id !== 'mutation'` era LARGA DEMAIS. Projeto
// que DECLARA suites e NAO configura `mutation` aprovava uma entrega citando SO `mutation`, provada
// com comando livre: `mutation` nao vem de `tests`, entao sem `config.mutation` nao existe comando
// legitimo contra o que comparar — e o `testsRequired` saia vazio. A isencao so se justifica quando
// `config.mutation` fornece o comando. Nao e hipotetico: um projeto sem mutacao configurada cai nisso.
test('entrega que cita so mutation sem mutacao configurada e recusada', () => {
  // `scenario` NAO declara `mutation` por padrao — e exatamente essa a condicao do achado.
  const f = scenario({
    files: { 'work.txt': '42\n' },
    tests: { canary: declared() },
    scope: ['work.txt', '.workflows.json']
  });
  deliver(f, { where: ['work.txt'], tests: ['mutation'] });
  // A ordem importa (mesma razao do caso `fantasma`): a alteracao observada vem ANTES da execucao,
  // para a prova de `mutation` nascer fresca e o gate chegar ao guarda de comando — invertido, a
  // propria frescura recusaria primeiro e o guarda nunca seria exercitado.
  write(path.join(f.repo, 'work.txt'), '43\n');
  stage(f, 'work.txt');
  ok(call('watch', '--ledger', f.file, '--test', 'mutation', '--timeout', '20',
    '--command-json', JSON.stringify([process.execPath, '-e', 'process.exit(0)'])));
  ok(call('ledger', 'table', '--file', f.file, '--output', f.table));
  approve(f);
  refusedGate(f, /mutation nao existe na configuracao do projeto nem existia no HEAD/);
});


