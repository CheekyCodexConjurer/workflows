import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fixture, ready, gate, call, ok, refused, read, write, git, watch, assertion, hash, approve,
  init, snapshot, parts, partReview, scores } from './wf-helpers.mjs';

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
  write(f.file, book);
  // O acrescimo cria uma SEGUNDA exigencia: um livro com mais de uma exigencia so fecha com a
  // divisao declarada e revisada (`wf-ledger parts` + `review-surface`), e uma parte pode responder
  // pelas duas. O que este caso prova (post-commit/`pendingAfterCommit`) nao muda.
  const part = { id: 'P-1', title: 'Pedido e marco posterior', files: ['work.txt'], requirements: ['D1', 'COMMITTED'], status: 'stable' };
  parts(f, [part]); partReview(f, part, ['D1', 'COMMITTED']); approve(f);
  const review = read(f.review);
  ok(call('ledger', 'review', '--file', f.file, '--evidence', f.review)); refused(gate(f), /COMMITTED/);
  review.pendingAfterCommit = ['COMMITTED']; write(f.review, review); ok(call('ledger', 'review', '--file', f.file, '--evidence', f.review));
  assert.deepEqual(JSON.parse(ok(gate(f)).out).pendingAfterCommit, ['COMMITTED']);
  assert.equal(read(f.file).deliveries.find(d => d.id === 'COMMITTED').status, 'pending');
});

// ---------------------------------------------------------------------------------------------
// Revisao por parte: exigencias independentes, uma por secao `##` do pedido, um arquivo por parte,
// entregas completas com where/tests validos e um GREEN do teste `result` — o mesmo caminho de
// `ready()`, so que com duas exigencias e sem revisao final registrada.
const partRequest = ['## Parte A', '', 'O arquivo a.txt contem 42.', '', '## Parte B', '', 'O arquivo b.txt contem 43.', ''].join('\n');
const partA = { id: 'P-A', title: 'Parte A', files: ['a.txt'], requirements: ['REQ-1'], status: 'stable' };
const partB = { id: 'P-B', title: 'Parte B', files: ['b.txt'], requirements: ['REQ-2'], status: 'stable' };
const whole = { id: 'P-AB', title: 'Pedido completo', files: ['a.txt', 'b.txt'], requirements: ['REQ-1', 'REQ-2'], status: 'stable' };
const proofOfBoth = f => probe(f, '42\n', '43\n');
// GREEN do teste `result': observa os dois arquivos do escopo, entao mudar qualquer um dos dois
// invalida a prova de teste (o gate recusa "Teste result ficou antigo" antes de olhar as partes).
const probe = (f, a, b) => [process.execPath, '-e', 'const fs=require("fs"),a=require("assert/strict");'
  + `a.equal(fs.readFileSync(${JSON.stringify(path.join(f.repo, 'a.txt'))},'utf8'),${JSON.stringify(a)});`
  + `a.equal(fs.readFileSync(${JSON.stringify(path.join(f.repo, 'b.txt'))},'utf8'),${JSON.stringify(b)});console.log('result=2')`];
// Livro com DUAS exigencias, dois arquivos no escopo e entregas completas: partes podem ser
// declaradas e revisadas por revisores irmaos.
function divisible() {
  const f = fixture(), spec = read(f.spec);
  write(f.request, partRequest);
  write(path.join(f.repo, 'a.txt'), '42\n'); write(path.join(f.repo, 'b.txt'), '43\n');
  spec.scope = ['a.txt', 'b.txt']; write(f.spec, spec);
  init(f); ok(git(f, 'init')); ok(git(f, 'add', '--', 'a.txt', 'b.txt'));
  ok(watch(f, proofOfBoth(f), ['--test', 'result']));
  const book = read(f.file);
  Object.assign(book.deliveries[0], { status: 'complete', where: ['a.txt'], tests: ['result'] });
  Object.assign(book.deliveries[1], { status: 'complete', where: ['b.txt'], tests: ['result'] });
  write(f.file, book);
  return { ...f, table: path.join(f.root, 'table.md'), review: path.join(f.root, 'review.json') };
}
// Livro de UMA exigencia e NENHUMA parte, pronto para aprovar: `ready()` sem a revisao final.
function indivisible() {
  const f = fixture();
  init(f); ok(git(f, 'init')); ok(git(f, 'add', '--', 'work.txt'));
  ok(watch(f, assertion(f), ['--test', 'result']));
  const book = read(f.file);
  Object.assign(book.deliveries[0], { status: 'complete', where: ['work.txt'], tests: ['result'] });
  write(f.file, book);
  return { ...f, table: path.join(f.root, 'table.md'), review: path.join(f.root, 'review.json') };
}
// Prova final montada mas NAO registrada: mesma forma que `approve` grava, usada onde o livro deve
// recusar (com `ok` nao daria para observar a recusa).
function candidateReview(f, extra = {}) {
  const book = read(f.file), file = path.join(f.root, 'review-candidate.json'), config = path.join(f.repo, '.workflows.json');
  ok(call('ledger', 'table', '--file', f.file, '--output', f.table));
  write(file, { reviewer: 'revisor-final-2', verdict: 'APROVADA', requestSha256: book.requestSha256,
    requirementsSha256: book.requirementsSha256, configSha256: hash(fs.existsSync(config) ? fs.readFileSync(config) : ''),
    snapshot: snapshot(book), tableSha256: hash(fs.readFileSync(f.table)), checkedRequirements: book.deliveries.map(d => d.id),
    blockers: [], scores, checkedControls: [], startedAt: '2026-10-15T11:00:00.000Z', finishedAt: '2026-10-15T11:05:00.000Z', ...extra });
  return file;
}

// (a) Duas partes independentes e estaveis, revisores irmaos de periodos SOBREPOSTOS; a revisao
// final com connections fecha. A sobreposicao e provada comparando datas, nao so os campos.
test('duas partes com revisores irmaos sobrepostos e revisao final das ligacoes fecham', () => {
  const f = divisible();
  parts(f, [partA, partB]);
  const a = partReview(f, partA, ['REQ-1'], { startedAt: '2026-10-15T10:00:00.000Z', finishedAt: '2026-10-15T10:20:00.000Z' });
  const b = partReview(f, partB, ['REQ-2'], { startedAt: '2026-10-15T10:05:00.000Z', finishedAt: '2026-10-15T10:25:00.000Z' });
  assert.notEqual(a.reviewer, b.reviewer, 'cada parte tem o proprio revisor');
  assert.ok(Date.parse(a.startedAt) < Date.parse(a.finishedAt) && Date.parse(b.startedAt) < Date.parse(b.finishedAt));
  assert.ok(Date.parse(a.startedAt) < Date.parse(b.finishedAt) && Date.parse(b.startedAt) < Date.parse(a.finishedAt),
    'os dois periodos realmente se sobrepoem (10:00-10:20 e 10:05-10:25)');
  approve(f, { reviewer: 'revisor-final', consolidateSurfaces: true, connections: ['a.txt e b.txt cobrem o pedido completo'],
    startedAt: '2026-10-15T10:30:00.000Z', finishedAt: '2026-10-15T10:35:00.000Z' });
  const book = read(f.file);
  const lastPart = Math.max(...book.surfaceReviews.map(s => Date.parse(s.finishedAt)));
  assert.ok(Date.parse(book.review.startedAt) > lastPart, 'a revisao final comeca depois de a ultima parte terminar');
  const result = JSON.parse(ok(gate(f)).out);
  assert.equal(result.verdict, 'APROVADO');
  assert.deepEqual(result.parts, [{ id: 'P-A', files: ['a.txt'], reviewer: 'revisor-P-A' },
    { id: 'P-B', files: ['b.txt'], reviewer: 'revisor-P-B' }]);
});
// O gate reconstroi identidade e periodo da prova de parte a partir do ARQUIVO de prova, nao do
// livro: o registro e o indice, a prova e o documento. Sem isto, editar o livro bastava para aprovar
// uma prova do proprio autor ou uma revisao final anterior as partes, que o livro recusa registrar.
// Os dois casos FORJAM o livro de proposito: o que se prova e que o gate le o documento no disco.
test('gate recusa prova de parte assinada pelo autor mesmo com o livro editado', () => {
  const f = divisible();
  parts(f, [partA, partB]);
  const a = partReview(f, partA, ['REQ-1']);
  partReview(f, partB, ['REQ-2']);
  approve(f, { reviewer: 'revisor-final', consolidateSurfaces: true, connections: ['a e b cobrem o pedido'] });
  const book = read(f.file);
  // A prova em disco passa a estar assinada pelo autor. O livro e forjado de forma COERENTE com ela
  // (arquivo novo + hash novo no registro), que e a unica forma de chegar na checagem de identidade:
  // o `wf-ledger` recusa registrar essa prova, entao o atacante teria de editar o livro a mao.
  const proof = path.join(f.root, `surface-${partA.id}.json`);
  write(proof, { ...a, reviewer: book.author });
  const record = book.surfaceReviews.find(s => s.partId === partA.id);
  record.evidence = proof;
  record.evidenceSha256 = hash(fs.readFileSync(proof));
  record.reviewer = 'revisor-inventado';
  write(f.file, book);
  refused(gate(f), /Revisor da parte P-A nao pode ser o autor/);
});

test('gate recusa revisao final anterior ao fim da ultima parte mesmo com o livro editado', () => {
  const f = divisible();
  parts(f, [partA, partB]);
  const a = partReview(f, partA, ['REQ-1'], { finishedAt: '2026-10-15T10:20:00.000Z' });
  const b = partReview(f, partB, ['REQ-2'], { finishedAt: '2026-10-15T10:25:00.000Z' });
  approve(f, { reviewer: 'revisor-final', consolidateSurfaces: true, connections: ['a e b cobrem o pedido'],
    startedAt: '2026-10-15T10:30:00.000Z', finishedAt: '2026-10-15T10:35:00.000Z' });
  // As provas de parte no disco terminam DEPOIS da final (11:00 de `approve`). O livro recusa
  // registrar essa final, entao forja-se o registro de forma coerente com os arquivos de prova; e a
  // leitura do disco, nao do indice, que faz o gate recusar.
  const book = read(f.file);
  for (const [part, proof, late] of [[partA, a, '2026-10-15T12:10:00.000Z'], [partB, b, '2026-10-15T12:15:00.000Z']]) {
    const file = path.join(f.root, `surface-${part.id}.json`);
    write(file, { ...proof, finishedAt: late });
    const record = book.surfaceReviews.find(s => s.partId === part.id);
    record.evidence = file;
    record.evidenceSha256 = hash(fs.readFileSync(file));
    record.finishedAt = late;
  }
  write(f.file, book);
  assert.ok(Date.parse('2026-10-15T12:15:00.000Z') > Date.parse(read(f.file).review.startedAt), 'a prova termina depois da final');
  refused(gate(f), /Revisao final comecou antes de a ultima parte terminar/);
});

// As checagens do fechamento leem o INDICE do livro; por isso o indice tem de bater com o documento
// de prova. Cada caso forja SO o livro (nenhum arquivo de prova e tocado) e prova que o gate recusa o
// que o proprio livro nunca produziria: periodo impossivel, prova sem datas e final anterior as partes.
test('gate nao aceita indice da revisao final divergente da prova', () => {
  const f = divisible();
  parts(f, [partA, partB]);
  partReview(f, partA, ['REQ-1'], { finishedAt: '2026-10-15T10:20:00.000Z' });
  partReview(f, partB, ['REQ-2'], { finishedAt: '2026-10-15T10:25:00.000Z' });
  approve(f, { reviewer: 'revisor-final', consolidateSurfaces: true, connections: ['a e b cobrem o pedido'] });
  const book = read(f.file);
  // (1) So o indice muda: o periodo da final passa a ser posterior as partes.
  book.review.startedAt = '2026-10-15T13:00:00.000Z';
  write(f.file, book);
  refused(gate(f), /Registro da revisao final diverge da prova: startedAt/);
  // (2) Apagar o campo do indice tambem nao pode pular a conferencia.
  const apagado = read(f.file); delete apagado.review.startedAt; write(f.file, apagado);
  refused(gate(f), /Registro da revisao final diverge da prova: startedAt/);
  // (3) Cobertura forjada no indice, prova intacta.
  const cobertura = read(f.file); cobertura.review.checkedRequirements = []; write(f.file, cobertura);
  refused(gate(f), /Registro da revisao final diverge da prova: checkedRequirements/);
});

// Falso positivo do reparo anterior, medido pela revisao: o livro normaliza os campos de tempo para
// ISO canonico ao registrar, enquanto a prova guarda o token como o revisor escreveu. Comparar texto
// recusava um fechamento LEGITIMO so por diferenca de formato.
test('gate aceita revisao legitima cujo periodo so difere no formato ISO', () => {
  const f = indivisible();
  const only = { id: 'P-1', files: ['work.txt'], requirements: ['D1'], status: 'stable' };
  parts(f, [only]);
  partReview(f, only, ['D1']);
  approve(f, { reviewer: 'revisor-final', startedAt: '2026-10-15T11:00:00Z', finishedAt: '2026-10-15T11:05:00Z' });
  const book = read(f.file);
  assert.equal(book.review.startedAt, '2026-10-15T11:00:00.000Z', 'o livro canoniza o instante no indice');
  assert.equal(book.review.startedAt, book.review.startedAt.trim());
  // O instante e o mesmo do token da prova: o fechamento nao pode ser recusado por formato.
  assert.equal(JSON.parse(fs.readFileSync(book.review.evidence, 'utf8')).startedAt, '2026-10-15T11:00:00Z');
  assert.equal(JSON.parse(ok(gate(f)).out).verdict, 'APROVADO');
});

test('gate recusa prova de parte sem periodo mesmo com o livro editado', () => {
  const f = divisible();
  parts(f, [partA, partB]);
  const a = partReview(f, partA, ['REQ-1']);
  partReview(f, partB, ['REQ-2']);
  approve(f, { reviewer: 'revisor-final', consolidateSurfaces: true, connections: ['a e b cobrem o pedido'] });
  const book = read(f.file);
  // Prova de parte sem `finishedAt`, com o hash do registro coerente: o periodo ausente nao pode
  // virar "conferencia pulada".
  const proof = path.join(f.root, `surface-${partA.id}.json`);
  const semData = { ...a }; delete semData.finishedAt;
  write(proof, semData);
  const record = book.surfaceReviews.find(s => s.partId === partA.id);
  record.evidence = proof;
  record.evidenceSha256 = hash(fs.readFileSync(proof));
  write(f.file, book);
  refused(gate(f), /Revisao da parte P-A exige startedAt e finishedAt ISO/);
});

// Uma `liveSurface` cujos arquivos estao FORA do escopo do livro nao entra no snapshot de nenhuma
// execucao (o snapshot cobre o escopo). Compara-la marcava a prova como antiga para sempre, mesmo
// sem ninguem ter tocado nela: o requisito de execucao real da superficie ja e condicionado ao
// escopo, entao a frescura tem de ser tambem.
test('superficie ao vivo fora do escopo nao torna a prova antiga para sempre', () => {
  const f = fixture();
  const command = assertion(f);
  write(path.join(f.repo, '.workflows.json'), { version: 1,
    tests: { result: { command, timeoutSeconds: 30, kind: 'live', paths: ['work.txt'] } },
    liveSurfaces: [{ id: 'fora-do-escopo', paths: ['other/thing.mjs'], test: 'result' }] });
  const prepared = ready(f);
  const book = read(f.file);
  assert.deepEqual(book.scope, ['work.txt'], 'o escopo nao inclui o caminho da superficie');
  assert.ok(!fs.existsSync(path.join(f.repo, 'other/thing.mjs')), 'o caminho nem existe no repositorio');
  assert.equal(JSON.parse(ok(gate(prepared)).out).verdict, 'APROVADO');
});

// O observado pode ser declarado por DIRETORIO (prefixo), como `requiredTests` ja trata ao citar a
// suite. Se a frescura resolvesse so chave exata e glob, o conjunto ficaria vazio e uma mudanca real
// dentro do diretorio passaria sem invalidar a prova — pior que o defeito que a restricao ao escopo
// corrigiu. Medido pela revisao independente com `paths: ['src']`.
test('observado declarado por diretorio ainda invalida a prova quando o arquivo muda', () => {
  const f = fixture();
  const command = assertion(f);
  fs.mkdirSync(path.join(f.repo, 'src'));
  write(path.join(f.repo, 'src/a.txt'), 'v1\n');
  write(path.join(f.repo, '.workflows.json'), { version: 1,
    tests: { result: { command, timeoutSeconds: 30, paths: ['src'] } } });
  const spec = read(f.spec);
  spec.scope = ['work.txt', 'src/a.txt']; write(f.spec, spec);
  const prepared = ready(f);
  assert.equal(JSON.parse(ok(gate(prepared)).out).verdict, 'APROVADO');
  write(path.join(f.repo, 'src/a.txt'), 'v2\n');
  ok(git(f, 'add', '--', 'src/a.txt', 'work.txt'));
  refused(gate(prepared), /ficou antigo/);
});

// A revisao final ja era conferida campo a campo contra o documento; a revisao de PARTE nao era, e
// por isso editar SO o indice (REPROVADA -> APROVADA, com o arquivo de prova intacto) fazia o gate
// aprovar uma parte que o documento reprova. Medido pela revisao final das ligacoes.
test('gate nao aceita indice da revisao de parte divergente da prova', () => {
  const f = divisible();
  parts(f, [partA, partB]);
  partReview(f, partA, ['REQ-1']);
  partReview(f, partB, ['REQ-2']);
  approve(f, { reviewer: 'revisor-final', consolidateSurfaces: true, connections: ['a e b cobrem o pedido'] });
  assert.equal(JSON.parse(ok(gate(f)).out).verdict, 'APROVADO', 'controle: o fechamento legitimo aprova');
  // (1) A DIRECAO REAL do ataque: a PROVA no disco reprova a parte e o INDICE foi editado para
  // APROVADA, com o hash do registro apontando para a prova (que continua intacta). O livro nunca
  // produz esse estado — ele recusa registrar a final com a parte reprovada —, entao ele so existe
  // por edicao manual, que e exatamente o que a conferencia indice-vs-documento tem de pegar.
  // (Forjar APROVADA sobre APROVADA nao prova nada.)
  const aprovado = read(f.file);
  const forjado = JSON.parse(JSON.stringify(aprovado));
  const alvo = forjado.surfaceReviews.find(s => s.partId === partA.id);
  const prova = path.join(f.root, `surface-${partA.id}.json`);
  const provaOriginal = fs.readFileSync(prova, 'utf8');
  write(prova, { ...alvo, verdict: 'REPROVADA',
    blockers: [{ severity: 'P2', where: 'a.txt', expected: 'x', observed: 'y', evidence: 'z' }] });
  alvo.evidence = prova;
  alvo.evidenceSha256 = hash(fs.readFileSync(prova));
  write(f.file, forjado);
  assert.equal(read(f.file).surfaceReviews.find(s => s.partId === partA.id).verdict, 'APROVADA', 'o indice segue otimista');
  assert.equal(JSON.parse(fs.readFileSync(prova, 'utf8')).verdict, 'REPROVADA', 'a prova no disco reprova');
  refused(gate(f), /Registro da revisao da parte P-A diverge da prova: verdict/);
  // Restaurando livro E prova, o mesmo fechamento volta a aprovar: a recusa nao e efeito colateral.
  write(f.file, aprovado);
  fs.writeFileSync(prova, provaOriginal);
  assert.equal(JSON.parse(ok(gate(f)).out).verdict, 'APROVADO');
  // (1b) O livro NORMALIZA `files` ao registrar (dedupe/ordem/separador). Comparar o valor cru fazia
  // o gate recusar uma prova que o proprio livro aceitou — falso positivo de recusa, medido pela
  // revisao final. Aqui o indice tem `['a.txt']` e a prova tem o mesmo arquivo repetido.
  const repetido = JSON.parse(JSON.stringify(aprovado));
  const alvoRepetido = repetido.surfaceReviews.find(s => s.partId === partA.id);
  write(prova, { ...alvoRepetido, files: ['a.txt', 'a.txt'] });
  alvoRepetido.evidenceSha256 = hash(fs.readFileSync(prova));
  write(f.file, repetido);
  assert.deepEqual(read(f.file).surfaceReviews.find(s => s.partId === partA.id).files, ['a.txt'], 'o livro normaliza');
  assert.equal(JSON.parse(ok(gate(f)).out).verdict, 'APROVADO', 'prova normalizada pelo livro nao pode ser recusada pelo gate');
  write(f.file, aprovado);
  fs.writeFileSync(prova, provaOriginal);
  // (2) cobertura forjada no indice: a parte passa a "cobrir" a exigencia da outra.
  const cobertura = read(f.file);
  cobertura.surfaceReviews.find(s => s.partId === partA.id).checkedRequirements = ['REQ-1', 'REQ-2'];
  write(f.file, cobertura);
  refused(gate(f), /Registro da revisao da parte P-A diverge da prova: checkedRequirements/);
  // (3) snapshot forjado no indice: a prova pareceria cobrir a versao atual dos arquivos. Aqui a
  // propria frescura ja recusa (o snapshot do indice deixa de bater com o arquivo), e a conferencia
  // indice-vs-documento e a segunda linha de defesa.
  const snapshot = read(f.file);
  const registro = snapshot.surfaceReviews.find(s => s.partId === partA.id);
  registro.checkedRequirements = ['REQ-1'];
  registro.snapshot = { ...registro.snapshot, 'a.txt': 'forjado' };
  write(f.file, snapshot);
  refused(gate(f), /diverge da prova: snapshot|Revisao ausente\/desatualizada\/reprovada da parte/);
});

// (b) Mudanca pequena e indivisivel: UMA parte, UM revisor de parte, revisao final.
test('parte unica e indivisivel fecha com um so revisor de parte', () => {
  const f = indivisible();
  // O livro de uma exigencia preserva o ID da entrega do spec (`D1`), entao a exigencia e `D1`.
  const only = { id: 'P-1', title: 'Mudanca indivisivel', files: ['work.txt'], requirements: ['D1'], status: 'stable' };
  parts(f, [only]);
  partReview(f, only, ['D1']);
  approve(f, { reviewer: 'revisor-final' }); // uma parte nao exige consolidateSurfaces nem connections
  const book = read(f.file);
  assert.equal(book.surfaceReviews.filter(s => s.partId === 'P-1').length, 1, 'a parte tem um unico revisor registrado');
  assert.notEqual(book.surfaceReviews[0].reviewer, book.author);
  const result = JSON.parse(ok(gate(f)).out);
  assert.deepEqual(result.parts, [{ id: 'P-1', files: ['work.txt'], reviewer: 'revisor-P-1' }]);
});
// (c) Falta de revisao impede o fechamento — e uma revisao ampla REGISTRADA nao substitui a parte.
test('parte declarada sem revisao impede o fechamento; revisao ampla nao substitui', () => {
  // Declaradas as duas partes e revisada so a A, o livro recusa registrar a revisao ampla final.
  const f = divisible();
  parts(f, [partA, partB]);
  partReview(f, partA, ['REQ-1']);
  const broad = candidateReview(f, { reviewer: 'revisor-amplo', consolidateSurfaces: true, connections: ['liga as duas partes'] });
  refused(call('ledger', 'review', '--file', f.file, '--evidence', broad),
    /parte sem revisao registrada \(P-B\); uma revisao ampla nao substitui a revisao da parte/);
  assert.equal(read(f.file).review, null, 'a revisao ampla nao entrou no livro');

  // Com a revisao ampla JA REGISTRADA (parte unica cobrindo as duas exigencias) e a declaracao
  // depois dividida — a parte antiga fica com REQ-1 e a parte nova nasce sem revisao — o gate
  // continua recusando: a revisao ampla nao substitui a revisao da parte que falta.
  const g = divisible();
  parts(g, [whole]);
  partReview(g, whole, ['REQ-1', 'REQ-2']);
  approve(g, { reviewer: 'revisor-amplo', consolidateSurfaces: true, connections: ['o pedido completo em uma parte'] });
  const registered = read(g.file).review;
  assert.deepEqual(registered.checkedRequirements, ['REQ-1', 'REQ-2'], 'a revisao ampla cobre todas as exigencias');
  assert.deepEqual(registered.snapshot, snapshot(read(g.file)), 'e esta fresca');
  parts(g, [{ ...whole, files: ['a.txt'], requirements: ['REQ-1'] },
    { id: 'P-C', title: 'Parte B', files: ['b.txt'], requirements: ['REQ-2'], status: 'stable' }]);
  refused(gate(g), /Parte sem revisao independente: P-C; uma revisao ampla nao substitui a revisao da parte/);
  // Revisada so a parte nova, o mesmo livro fecha: o que faltava era a revisao dela.
  partReview(g, { id: 'P-C', files: ['b.txt'], requirements: ['REQ-2'] }, ['REQ-2']);
  assert.equal(JSON.parse(ok(gate(g)).out).verdict, 'APROVADO');
});
// (d) Prova antiga de uma parte impede o fechamento e o gate cita a parte afetada.
test('prova antiga de uma parte impede o fechamento e cita a parte afetada', () => {
  const f = divisible();
  parts(f, [partA, partB]);
  partReview(f, partA, ['REQ-1'], { startedAt: '2026-10-15T10:00:00.000Z', finishedAt: '2026-10-15T10:10:00.000Z' });
  partReview(f, partB, ['REQ-2'], { startedAt: '2026-10-15T10:00:00.000Z', finishedAt: '2026-10-15T10:10:00.000Z' });
  approve(f, { reviewer: 'revisor-final', consolidateSurfaces: true, connections: ['ligacao entre as partes'] });
  assert.equal(JSON.parse(ok(gate(f)).out).verdict, 'APROVADO', 'linha de base verde antes da alteracao');

  // b.txt muda: a prova de B deixa de descrever a superficie da parte (e o GREEN do teste que
  // observa os dois arquivos tambem fica velho, entao ele e refeito, como no fluxo real).
  write(path.join(f.repo, 'b.txt'), '44\n'); ok(git(f, 'add', '--', 'b.txt'));
  ok(watch(f, probe(f, '42\n', '44\n'), ['--test', 'result']));
  const candidate = candidateReview(f, { reviewer: 'revisor-final-2', consolidateSurfaces: true, connections: ['ligacao entre as partes'] });
  refused(call('ledger', 'review', '--file', f.file, '--evidence', candidate),
    /reprovada da parte \(P-B\); repita so a parte afetada/);
  refused(gate(f), /Revisao de outro pedido|desatualizada/);

  // Refazendo SO B no conteudo novo e voltando b.txt ao conteudo que a revisao final aprovou, a
  // prova de B passa a descrever uma superficie que nao existe mais: o gate recusa citando B.
  partReview(f, partB, ['REQ-2'], { startedAt: '2026-10-15T10:40:00.000Z', finishedAt: '2026-10-15T10:50:00.000Z' });
  write(path.join(f.repo, 'b.txt'), '43\n'); ok(git(f, 'add', '--', 'b.txt'));
  ok(watch(f, proofOfBoth(f), ['--test', 'result']));
  refused(gate(f), /Revisao ausente\/desatualizada\/reprovada da parte: P-B; repita so a parte afetada/);

  // Repetida a parte B no conteudo atual, o fechamento volta a ser aceito sem tocar na prova de A.
  const keptA = read(f.file).surfaceReviews.find(s => s.partId === 'P-A');
  partReview(f, partB, ['REQ-2']);
  const afterA = read(f.file).surfaceReviews.find(s => s.partId === 'P-A');
  assert.deepEqual(afterA, keptA, 'a prova de A nao precisa ser refeita');
  assert.equal(JSON.parse(ok(gate(f)).out).verdict, 'APROVADO');
});
// (d2) Prova REPROVADA de uma parte tambem impede o fechamento, citando a parte.
test('revisao reprovada de uma parte impede o fechamento e cita a parte', () => {
  const f = divisible();
  parts(f, [partA, partB]);
  partReview(f, partA, ['REQ-1']); partReview(f, partB, ['REQ-2']);
  approve(f, { reviewer: 'revisor-final', consolidateSurfaces: true, connections: ['ligacao entre as partes'] });
  assert.equal(JSON.parse(ok(gate(f)).out).verdict, 'APROVADO');
  partReview(f, partB, ['REQ-2'], { verdict: 'REPROVADA', blockers: ['b.txt nao prova a exigencia REQ-2'] });
  refused(gate(f), /Revisao ausente\/desatualizada\/reprovada da parte: P-B; repita so a parte afetada/);
  partReview(f, partB, ['REQ-2']);
  assert.equal(JSON.parse(ok(gate(f)).out).verdict, 'APROVADO');
});
// (e) Revisor autor: a prova de parte assinada pelo autor do livro e recusada ao registrar.
test('prova de parte assinada pelo autor do livro e recusada ao registrar', () => {
  const f = divisible();
  parts(f, [partA, partB]);
  partReview(f, partA, ['REQ-1']);
  const evidence = path.join(f.root, 'surface-P-A.json'), proof = read(evidence);
  proof.reviewer = read(f.file).author; write(evidence, proof);
  refused(call('ledger', 'review-surface', '--file', f.file, '--part', 'P-A', '--evidence', evidence), /independente/);
  assert.equal(read(f.file).surfaceReviews.some(s => s.reviewer === 'fixture-author'), false, 'a prova do autor nao entrou');
  assert.equal(read(f.file).surfaceReviews.find(s => s.partId === 'P-A').reviewer, 'revisor-P-A', 'a prova valida anterior permanece');
});
// (f) Cobertura incompleta: exigencia de OUTRA parte na prova de parte, e a revisao final que nao
// cobre todas as exigencias.
test('prova de parte que responde por exigencia de outra parte e recusada', () => {
  const f = divisible();
  parts(f, [partA, partB]);
  partReview(f, partA, ['REQ-1']);
  const evidence = path.join(f.root, 'surface-P-A.json'), proof = read(evidence);
  proof.checkedRequirements = ['REQ-1', 'REQ-2']; write(evidence, proof);
  refused(call('ledger', 'review-surface', '--file', f.file, '--part', 'P-A', '--evidence', evidence),
    /Parte P-A nao responde pela exigencia REQ-2/);
  assert.deepEqual(read(f.file).surfaceReviews.find(s => s.partId === 'P-A').checkedRequirements, ['REQ-1']);
});
test('revisao final que nao cobre todas as exigencias e recusada pelo gate', () => {
  const f = divisible();
  parts(f, [whole]);
  partReview(f, whole, ['REQ-1', 'REQ-2']);
  approve(f, { reviewer: 'revisor-final', checkedRequirements: ['REQ-1'] }); // esquece REQ-2
  assert.deepEqual(read(f.file).review.checkedRequirements, ['REQ-1']);
  refused(gate(f), /Revisao nao cobre todas as exigencias originais/);
});
// (g) Uma alteracao posterior exige repetir APENAS a parte afetada.
test('alteracao posterior exige repetir apenas a parte afetada', () => {
  const f = divisible();
  parts(f, [partA, partB]);
  partReview(f, partA, ['REQ-1'], { startedAt: '2026-10-15T10:00:00.000Z', finishedAt: '2026-10-15T10:10:00.000Z' });
  partReview(f, partB, ['REQ-2'], { startedAt: '2026-10-15T10:00:00.000Z', finishedAt: '2026-10-15T10:10:00.000Z' });
  approve(f, { reviewer: 'revisor-final', consolidateSurfaces: true, connections: ['ligacao entre as partes'] });
  assert.deepEqual(JSON.parse(ok(gate(f)).out).parts.map(p => p.id), ['P-A', 'P-B']);
  const keptA = read(f.file).surfaceReviews.find(s => s.partId === 'P-A');

  write(path.join(f.repo, 'b.txt'), '44\n'); ok(git(f, 'add', '--', 'b.txt'));
  ok(watch(f, probe(f, '42\n', '44\n'), ['--test', 'result']));
  const plan = JSON.parse(ok(call('ledger', 'review-plan', '--file', f.file)).out);
  assert.deepEqual(plan.reassign, ['P-B'], 'so a parte alterada precisa de revisao nova');
  assert.deepEqual(plan.dispatch, ['P-B']);
  assert.deepEqual(plan.reviewed, ['P-A'], 'a parte A continua revisada');
  refused(gate(f), /Revisao de outro pedido|desatualizada/);

  partReview(f, partB, ['REQ-2']); // refaz SO a parte B
  assert.deepEqual(read(f.file).surfaceReviews.find(s => s.partId === 'P-A'), keptA, 'a prova de A nao foi refeita');
  const afterPlan = JSON.parse(ok(call('ledger', 'review-plan', '--file', f.file)).out);
  assert.deepEqual(afterPlan.reassign, []);
  assert.deepEqual(afterPlan.reviewed, ['P-A', 'P-B']);
  approve(f, { reviewer: 'revisor-final', consolidateSurfaces: true, connections: ['ligacao entre as partes'] });
  assert.equal(JSON.parse(ok(gate(f)).out).verdict, 'APROVADO');
});
// (h) Estrutura invalida: exigencia ou arquivo sem parte, e exigencia em duas partes.
test('estrutura de partes invalida impede o fechamento', () => {
  // Duas exigencias e NENHUMA parte declarada.
  const f = divisible();
  refused(gate(f), /2 exigencias independentes e nenhuma parte de revisao declarada/);

  // A mesma exigencia em duas partes: `wf-ledger parts` recusa e nao declara nada.
  const clash = path.join(f.root, 'parts-clash.json');
  write(clash, [partA, { ...partB, requirements: ['REQ-1'] }]);
  refused(call('ledger', 'parts', '--file', f.file, '--parts', clash), /Exigencia REQ-1 em duas partes \(P-A, P-B\)/);
  assert.equal(read(f.file).parts, undefined);

  // Arquivo do escopo sem parte: recusado ao declarar as partes e no fechamento.
  const g = divisible();
  write(path.join(g.repo, 'notes.txt'), 'fora das partes\n');
  const paths = path.join(g.root, 'scope.json'); write(paths, ['a.txt', 'b.txt', 'notes.txt']);
  ok(call('ledger', 'scope', '--file', g.file, '--paths', paths));
  const skipped = path.join(g.root, 'parts-skips-notes.json'); write(skipped, [partA, partB]);
  refused(call('ledger', 'parts', '--file', g.file, '--parts', skipped),
    /Arquivo do escopo sem parte de revisao: notes\.txt/);
  assert.equal(read(g.file).parts, undefined);

  const h = divisible();
  parts(h, [partA, partB]);
  partReview(h, partA, ['REQ-1']); partReview(h, partB, ['REQ-2']);
  approve(h, { reviewer: 'revisor-final', consolidateSurfaces: true, connections: ['ligacao entre as partes'] });
  assert.equal(JSON.parse(ok(gate(h)).out).verdict, 'APROVADO');
  write(path.join(h.repo, 'notes.txt'), 'arquivo novo sem parte\n');
  const grown = path.join(h.root, 'scope-grown.json'); write(grown, ['a.txt', 'b.txt', 'notes.txt']);
  ok(call('ledger', 'scope', '--file', h.file, '--paths', grown));
  refused(gate(h), /Arquivo do escopo sem parte de revisao: notes\.txt/);
});
// Ligacoes: sem `connections` a revisao final nao fecha um livro com mais de uma parte.
test('revisao final sem connections nao fecha com mais de uma parte', () => {
  const f = divisible();
  parts(f, [whole]);
  partReview(f, whole, ['REQ-1', 'REQ-2']);
  approve(f, { reviewer: 'revisor-final' }); // uma parte: connections nao e exigido
  parts(f, [partA, partB]);
  partReview(f, partA, ['REQ-1']); partReview(f, partB, ['REQ-2']);
  refused(gate(f), /Revisao final nao conferiu as ligacoes entre as partes \(connections\)/);
});
// Independencia: o revisor final nao pode ser o mesmo de uma parte revisada.
test('revisor final igual ao revisor de uma parte nao fecha', () => {
  const f = divisible();
  parts(f, [whole]);
  partReview(f, whole, ['REQ-1', 'REQ-2']);
  approve(f, { reviewer: 'revisor-P-A', consolidateSurfaces: true, connections: ['ligacao entre as partes'] });
  parts(f, [partA, partB]);
  partReview(f, partA, ['REQ-1']); // mesmo revisor da revisao final
  partReview(f, partB, ['REQ-2']);
  refused(gate(f), /Revisor final precisa ser distinto do revisor de parte: revisor-P-A/);
});
