// NUCLEO da revisao por parte: testes diretos do modulo `wf-review.mjs`.
//
// A divisao da revisao pertence ao AGENTE PRINCIPAL: ele declara as partes, abre um revisor irmao
// assim que cada parte estabiliza (em paralelo, sem esperar as outras) e consolida as ligacoes no
// fim. O revisor nao abre subagente, nao e autor e nao revisa a parte alheia. Estes testes fixam
// esse contrato no modulo que o livro e o gate compartilham; o fechamento ponta a ponta (gate
// recusando revisao ampla, prova antiga e revisor coautor) vive em `wf-gate.test.mjs`.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixture, init, ok, call, refused, read, write, hash, snapshot, scripts } from './wf-helpers.mjs';
// Import pelo caminho RESOLVIDO (nao por caminho relativo fixo): a suite obedece `WF_SCRIPTS`, que e
// o gancho que o avaliador de mutacao usa para apontar para a copia mutada dos scripts. Sem isso a
// suite testaria sempre o repositorio e nenhuma mutacao deste modulo seria detectada.
const review = await import(pathToFileURL(path.join(scripts, 'wf-review.mjs')).href);
const { verifyParts, reviewPlan, surfaceProof, connectionProof, requireTimestamps,
  normalizeFiles, normalizeRequirements, declaredParts } = review;

// Duas secoes `## ` viram exatamente DUAS exigencias: o pedido nao tem preambulo, senao ele
// mesmo viraria uma terceira exigencia (e uma terceira parte) e o fixture mentiria.
const request = ['## Primeira metade', '', 'Entregue a primeira metade do trabalho.', '',
  '## Segunda metade', '', 'Entregue a segunda metade do trabalho.', ''].join('\n');
let counter = 0;
const evidenceFile = name => path.join(os.tmpdir(), `wf-review-proof-${process.pid}-${++counter}-${name}.json`);

// Livro com duas exigencias independentes (REQ-1, REQ-2) em arquivos distintos: a forma minima de
// "duas partes independentes". Os arquivos existem para o snapshot ter uma versao real.
function twoParts() {
  const f = fixture();
  write(f.request, request);
  write(path.join(f.repo, 'alpha.txt'), 'alpha\n');
  write(path.join(f.repo, 'beta.txt'), 'beta\n');
  init(f);
  const book = read(f.file);
  book.scope = ['alpha.txt', 'beta.txt'];
  write(f.file, book);
  return { f, book: read(f.file),
    alpha: { id: 'P1', files: ['alpha.txt'], requirements: ['REQ-1'], status: 'stable' },
    beta: { id: 'P2', files: ['beta.txt'], requirements: ['REQ-2'], status: 'stable' } };
}
// Livro de UMA exigencia e UMA parte: alteracao pequena e indivisivel usa um unico revisor.
function singlePart() {
  const f = fixture();
  init(f);
  const book = read(f.file);
  write(f.file, book);
  return { f, book, one: { id: 'UNICA', files: ['work.txt'], requirements: ['REQ-1'], status: 'stable' } };
}
function declare(f, parts, { add = false } = {}) {
  const file = evidenceFile(add ? 'parts-add.json' : 'parts.json');
  write(file, parts);
  ok(call('ledger', 'parts', '--file', f.file, add ? '--add' : '--parts', file));
  return read(f.file);
}
// Partes de UMA exigencia, para exercitar caminhos sem criar conflito de dono entre duas partes.
function onePart() {
  const f = fixture();
  init(f);
  return { f, book: read(f.file), part: { id: 'PARTE-1', files: ['work.txt'], requirements: [read(f.file).deliveries[0].id], status: 'stable' } };
}
function record(f, part, requirements, extra = {}) {
  const book = read(f.file), file = evidenceFile(`surface-${part.id}.json`);
  const proof = { reviewer: `revisor-${part.id}`, verdict: 'APROVADA', blockers: [],
    requestSha256: book.requestSha256, requirementsSha256: book.requirementsSha256,
    files: [...part.files], checkedRequirements: [...requirements],
    snapshot: Object.fromEntries(part.files.map(p => [p, hash(fs.readFileSync(path.join(f.repo, p)))])),
    startedAt: '2026-10-15T10:00:00.000Z', finishedAt: '2026-10-15T10:05:00.000Z', ...extra };
  write(file, proof);
  ok(call('ledger', 'review-surface', '--file', f.file, '--part', part.id, '--evidence', file));
  return proof;
}
const withParts = (book, parts) => ({ ...book, parts });
const plan = (f, parts) => reviewPlan(withParts(read(f.file), parts), snapshot(read(f.file)));
// Vinculo duravel porta parte -> revisor -> ID real da sessao do subagente (REQ-3): gravado depois de
// abrir o revisor e lido do livro a cada plano, para sobreviver a compactacao do chat.
function session(f, part, id, { reviewer, status, reason } = {}) {
  const argv = ['ledger', 'part-session', '--file', f.file, '--part', part, '--session', id];
  if (reviewer) argv.push('--reviewer', reviewer);
  if (status) argv.push('--status', status);
  if (reason) argv.push('--reason', reason);
  return call(...argv);
}

test('a parte declara arquivos e exigencias; exigencia repetida ou sem parte e recusada', () => {
  const { f, alpha, beta } = twoParts();
  const book = declare(f, [alpha, beta]);
  assert.deepEqual(declaredParts(book).map(p => [p.id, p.files, p.requirements]),
    [['P1', ['alpha.txt'], ['REQ-1']], ['P2', ['beta.txt'], ['REQ-2']]]);
  // Cada exigencia pertence a UMA parte: exigencia em duas partes abriria a porta para uma
  // revisao substituir a outra, e exigencia sem dono e lacuna de cobertura.
  const shared = evidenceFile('shared.json');
  write(shared, [{ ...alpha, requirements: ['REQ-1', 'REQ-2'] }, beta]);
  refused(call('ledger', 'parts', '--file', f.file, '--parts', shared), /em duas partes/);
  assert.deepEqual(read(f.file).parts.map(p => p.id), ['P1', 'P2'], 'a recusa nao pode mutar a declaracao');
  assert.match(verifyParts({ ...read(f.file), parts: [alpha] }, snapshot(read(f.file))).issues.join(' | '),
    /Exigencia REQ-2 sem parte declarada/);
  // `--add` ACRESCENTA a parte que estabilizou no meio da tarefa, sem apagar as demais; uma parte
  // acrescentada que reivindica exigencia ja coberta e recusada, e a recusa nao muta o livro.
  const added = evidenceFile('added.json');
  write(added, [{ id: 'P3', files: ['alpha.txt'], requirements: ['REQ-1'], status: 'stable' }]);
  refused(call('ledger', 'parts', '--file', f.file, '--add', added), /em duas partes/);
  assert.deepEqual(read(f.file).parts.map(p => p.id), ['P1', 'P2'], 'a recusa nao pode mutar a declaracao');
  // `--parts` DECLARA: substituir a declaracao inteira e o caminho para reagrupar as partes quando
  // a divisao muda (aqui a exigencia de P1 passa a ser coberta por uma parte so, com outro id).
  const regrouped = evidenceFile('regrouped.json');
  write(regrouped, [{ id: 'UNICA', files: ['alpha.txt', 'beta.txt'], requirements: ['REQ-1', 'REQ-2'] }]);
  ok(call('ledger', 'parts', '--file', f.file, '--parts', regrouped));
  assert.deepEqual(read(f.file).parts.map(p => p.id), ['UNICA'], '--parts substitui a declaracao anterior');
  // ... mas substituir sem cobrir todas as exigencias e recusado: a lacuna nao entra no livro.
  write(regrouped, [beta]);
  refused(call('ledger', 'parts', '--file', f.file, '--parts', regrouped), /sem parte declarada/);
  assert.deepEqual(read(f.file).parts.map(p => p.id), ['UNICA']);
  declare(f, [alpha, beta]);
});

test('verifyParts recusa ID repetido, exigencia sem parte, arquivo sem parte e arquivo fora da tarefa', () => {
  const { f, book, alpha, beta } = twoParts();
  const current = snapshot(book);
  const issues = parts => verifyParts(withParts(book, parts), current, { changedFiles: ['alpha.txt', 'beta.txt'] }).issues;
  assert.deepEqual(issues([alpha, beta]), [], 'a declaracao correta nao tem defeito');
  assert.match(issues([alpha, { ...beta, id: 'P1' }]).join(' | '), /ID repetido/);
  assert.match(issues([alpha]).join(' | '), /Exigencia REQ-2 sem parte declarada/);
  assert.match(issues([{ ...beta, files: ['beta.txt'] }, { ...alpha, files: ['beta.txt'], requirements: ['REQ-1'] }]).join(' | '),
    /Arquivo do escopo sem parte de revisao: alpha\.txt/);
  assert.match(issues([alpha, { ...beta, files: ['beta.txt', 'fora.txt'] }]).join(' | '), /fora da tarefa/);
  assert.match(verifyParts(withParts(book, [alpha, beta]), current, { changedFiles: ['gama.txt'] }).issues.join(' | '),
    /Arquivo alterado sem parte de revisao: gama\.txt/);
  // Livro com varias exigencias e nenhuma parte declarada e a lacuna que o fechamento recusa.
  assert.match(verifyParts({ ...book, parts: [] }, current).issues.join(' | '), /nenhuma parte de revisao declarada/);
  // Livro de UMA exigencia sem partes segue valido: nao se inventa divisao para alteracao pequena.
  const one = singlePart();
  assert.deepEqual(verifyParts({ ...one.book, parts: [] }, snapshot(one.book)).issues, []);
});

test('parte estavel sem revisao entra na fila; parte ainda em producao espera', () => {
  const { f, alpha, beta } = twoParts();
  declare(f, [{ ...alpha, status: 'declared' }, beta]);
  const current = plan(f, [{ ...alpha, status: 'declared' }, beta]);
  assert.deepEqual(current.dispatch, ['P2'], 'so a parte estavel e despachada agora');
  assert.equal(current.parts.find(p => p.id === 'P1').state, 'waiting');
  assert.deepEqual(current.parts.find(p => p.id === 'P1').productionPending, ['REQ-1']);
  assert.match(current.instruction, /AGORA, em paralelo/);
});

test('duas partes estaveis despacham DOIS revisores irmaos em paralelo', () => {
  const { f, alpha, beta } = twoParts();
  declare(f, [alpha, beta]);
  assert.deepEqual(plan(f, [alpha, beta]).dispatch, ['P1', 'P2'], 'as duas partes estaveis sao despachadas juntas');
  ok(call('ledger', 'part-dispatch', '--file', f.file, '--part', 'P1', '--reviewer', 'revisor-irmao-A'));
  ok(call('ledger', 'part-dispatch', '--file', f.file, '--part', 'P2', '--reviewer', 'revisor-irmao-B'));
  const active = read(f.file).reviewDispatches.filter(d => d.status === 'active');
  assert.deepEqual(active.map(d => [d.partId, d.reviewer]), [['P1', 'revisor-irmao-A'], ['P2', 'revisor-irmao-B']]);
  assert.deepEqual(plan(f, [alpha, beta]).reviewing, ['P1', 'P2']);
  refused(call('ledger', 'part-dispatch', '--file', f.file, '--part', 'P1', '--reviewer', 'outro'), /dois revisores/);
  refused(call('ledger', 'part-dispatch', '--file', f.file, '--part', 'P2', '--reviewer', read(f.file).author), /autor/);
  // Vaga aberta: a parte devolvida volta para a fila e o proximo revisor pode ser despachado.
  ok(call('ledger', 'part-release', '--file', f.file, '--part', 'P1', '--reason', 'revisor sem contexto'));
  assert.deepEqual(plan(f, [alpha, beta]).dispatch, ['P1']);
});

test('revisores irmaos com periodos de execucao SOBREPOSTOS', () => {
  const { f, alpha, beta } = twoParts();
  declare(f, [alpha, beta]);
  record(f, alpha, ['REQ-1'], { reviewer: 'revisor-irmao-A', startedAt: '2026-10-15T10:00:00.000Z', finishedAt: '2026-10-15T10:20:00.000Z' });
  record(f, beta, ['REQ-2'], { reviewer: 'revisor-irmao-B', startedAt: '2026-10-15T10:05:00.000Z', finishedAt: '2026-10-15T10:25:00.000Z' });
  const book = read(f.file);
  const a = book.surfaceReviews.find(s => s.partId === 'P1'), b = book.surfaceReviews.find(s => s.partId === 'P2');
  assert.ok(Date.parse(a.startedAt) < Date.parse(b.finishedAt) && Date.parse(b.startedAt) < Date.parse(a.finishedAt),
    `os periodos precisam se sobrepor: A ${a.startedAt}..${a.finishedAt}, B ${b.startedAt}..${b.finishedAt}`);
  assert.notEqual(a.reviewer, b.reviewer, 'cada parte tem o proprio revisor irmao');
  assert.deepEqual(book.surfaceReviews.map(s => [s.partId, s.files, s.checkedRequirements, s.startedAt, s.finishedAt]),
    [['P1', ['alpha.txt'], ['REQ-1'], '2026-10-15T10:00:00.000Z', '2026-10-15T10:20:00.000Z'],
      ['P2', ['beta.txt'], ['REQ-2'], '2026-10-15T10:05:00.000Z', '2026-10-15T10:25:00.000Z']]);
  // O registro guarda a versao dos arquivos revisados e a propria prova.
  assert.equal(a.snapshot['alpha.txt'], hash(fs.readFileSync(path.join(f.repo, 'alpha.txt'))));
  assert.equal(a.evidenceSha256, hash(fs.readFileSync(a.evidence)));
  assert.deepEqual(plan(f, [alpha, beta]).reviewed, ['P1', 'P2']);
});

test('mudanca posterior invalida SO a parte afetada', () => {
  const { f, alpha, beta } = twoParts();
  declare(f, [alpha, beta]);
  record(f, alpha, ['REQ-1']);
  record(f, beta, ['REQ-2']);
  write(path.join(f.repo, 'beta.txt'), 'beta revisado\n');
  const current = plan(f, [alpha, beta]);
  assert.deepEqual(current.reassign, ['P2'], 'a parte cujo arquivo mudou e a unica a repetir');
  assert.deepEqual(current.reviewed, ['P1'], 'a revisao de P1 continua valida');
  assert.deepEqual(current.dispatch, ['P2']);
  assert.deepEqual(current.parts.find(p => p.id === 'P2').staleFiles, ['beta.txt']);
  assert.deepEqual(current.parts.find(p => p.id === 'P1').staleFiles, []);
});

test('a prova exige inicio e fim na ordem, e normaliza arquivos e exigencias', () => {
  const base = { reviewer: 'r', verdict: 'APROVADA', files: ['alpha.txt'], checkedRequirements: ['REQ-1'], blockers: [], snapshot: {} };
  assert.throws(() => requireTimestamps(base, 'revisao da parte P1'), /exige startedAt e finishedAt/);
  assert.throws(() => requireTimestamps({ ...base, startedAt: '2026-10-15T10:00:00Z', finishedAt: '2026-10-15T09:00:00Z' }), /fim anterior ao inicio/);
  assert.deepEqual(requireTimestamps({ ...base, startedAt: '2026-10-15T10:00:00Z', finishedAt: '2026-10-15T10:01:00Z' }),
    { startedAt: Date.parse('2026-10-15T10:00:00Z'), finishedAt: Date.parse('2026-10-15T10:01:00Z') });
  assert.deepEqual(normalizeFiles(['a\\b.txt', 'a/b.txt']), ['a/b.txt'], 'normaliza e nao repete arquivo');
  assert.throws(() => normalizeFiles([]), /lista de arquivos nao vazia/);
  assert.throws(() => normalizeRequirements([], ['REQ-1']), /exige exigencias/);
  assert.throws(() => normalizeRequirements(['REQ-9'], ['REQ-1']), /exigencia desconhecida/);
});

test('surfaceProof recusa revisor autor, exigencia alheia, arquivo a mais/menos e snapshot velho', () => {
  const { f, book, alpha } = twoParts();
  declare(f, [{ ...alpha, requirements: ['REQ-1'] }, { id: 'P2', files: ['beta.txt'], requirements: ['REQ-2'] }]);
  const current = snapshot(read(f.file));
  const valid = { reviewer: 'revisor-irmao', verdict: 'APROVADA', files: ['alpha.txt'], checkedRequirements: ['REQ-1'], blockers: [],
    requestSha256: book.requestSha256, requirementsSha256: book.requirementsSha256, snapshot: current,
    startedAt: '2026-10-15T10:00:00Z', finishedAt: '2026-10-15T10:05:00Z' };
  const run = (proof, part = 'P1') => surfaceProof(read(f.file), { part }, { current, evidence: { proof, path: 'x', sha256: 'y' } });
  assert.equal(run(valid).partId, 'P1');
  assert.throws(() => run({ ...valid, reviewer: book.author }), /nao pode ser o autor/);
  assert.throws(() => run({ ...valid, checkedRequirements: ['REQ-2'] }), /nao responde pela exigencia REQ-2/);
  assert.throws(() => run({ ...valid, files: ['alpha.txt', 'beta.txt'] }), /nao cobre o arquivo revisado: beta\.txt/);
  assert.throws(() => run({ ...valid, files: [] }), /lista de arquivos nao vazia/);
  assert.throws(() => run({ ...valid, snapshot: { 'alpha.txt': 'outro' } }), /Superficie desatualizada: alpha\.txt/);
  assert.throws(() => run({ ...valid, requestSha256: 'outro' }), /outro pedido ou lista congelada/);
  assert.throws(() => run({ ...valid, blockers: [{ id: 'P1' }] }), /impeditivos/);
  assert.throws(() => run(valid, 'P9'), /Parte de revisao desconhecida/);
});

// O revisor final confere as LIGACOES entre as partes e o pedido completo, sem repetir a auditoria.
test('connectionProof exige partes revisadas, revisor distinto e inicio depois do fim da ultima parte', () => {
  const { f, book, alpha, beta } = twoParts();
  declare(f, [alpha, beta]);
  record(f, alpha, ['REQ-1'], { reviewer: 'revisor-A', startedAt: '2026-10-15T10:00:00Z', finishedAt: '2026-10-15T10:20:00Z' });
  record(f, beta, ['REQ-2'], { reviewer: 'revisor-B', startedAt: '2026-10-15T10:05:00Z', finishedAt: '2026-10-15T10:25:00Z' });
  const current = snapshot(read(f.file));
  const final = { reviewer: 'revisor-final', verdict: 'APROVADA', blockers: [], checkedRequirements: ['REQ-1', 'REQ-2'],
    consolidateSurfaces: true, connections: ['P1->P2: o contrato compartilhado confere'],
    startedAt: '2026-10-15T10:30:00Z', finishedAt: '2026-10-15T10:35:00Z' };
  const run = proof => connectionProof(read(f.file), {}, { current, evidence: { proof, path: 'x', sha256: 'y' } });
  assert.deepEqual(run(final).parts, ['P1', 'P2']);
  // Com MAIS DE UMA parte a final precisa das duas declaracoes, e cada recusa e cobrada na sua vez:
  // sem `consolidateSurfaces` o livro nao agrega as revisoes de parte (com `connections` presente),
  // e sem `connections` nao ha registro das ligacoes.
  assert.throws(() => run({ ...final, consolidateSurfaces: false }), /consolidateSurfaces/);
  assert.throws(() => run({ ...final, connections: [] }), /ligacoes entre as partes/);
  // O revisor final tem que ser distinto de TODO revisor de parte: quem revisou uma parte nao
  // assina a consolidacao das ligacoes que ele mesmo produziu.
  assert.throws(() => run({ ...final, reviewer: 'revisor-A' }), /distinto do revisor de parte/);
  assert.throws(() => run({ ...final, reviewer: book.author }), /nao pode ser o autor/);
  assert.throws(() => run({ ...final, connections: [] }), /ligacoes entre as partes/);
  assert.throws(() => run({ ...final, consolidateSurfaces: false }), /consolidateSurfaces/);
  assert.throws(() => run({ ...final, startedAt: '2026-10-15T10:10:00Z' }), /comecou antes de a ultima parte terminar/);
  // Prova antiga de uma parte bloqueia citando SO a parte afetada (a revisao ampla nao a substitui).
  const stale = read(f.file);
  stale.surfaceReviews = stale.surfaceReviews.map(s => (s.partId === 'P2' ? { ...s, snapshot: { 'beta.txt': 'antigo' } } : s));
  write(f.file, stale);
  assert.throws(() => run(final), /revisao ausente\/desatualizada\/reprovada da parte \(P2\)/);
  // Parte sem revisao nenhuma bloqueia o fechamento: revisao ampla nao substitui revisao de parte.
  const missing = read(f.file);
  missing.surfaceReviews = missing.surfaceReviews.filter(s => s.partId !== 'P2');
  write(f.file, missing);
  assert.throws(() => run(final), /parte sem revisao registrada \(P2\)/);
});

// Furado demonstrado pela revisao independente: bastava alargar as EXIGENCIAS de uma parte ja
// revisada (exigencia nova por `add-request`, ou reagrupamento) para a parte continuar "reviewed",
// a fila ficar vazia e a revisao final ampla fechar sozinha -- exatamente o que REQ-10 proibe.
test('exigencia nova numa parte ja revisada torna a parte obsoleta e impede o fechamento', () => {
  const { f, part } = onePart();
  declare(f, [part]);
  record(f, part, part.requirements);
  // Uma exigencia NOVA entra no pedido e a parte passa a responde-la, com os MESMOS arquivos: a
  // revisao dela nao cobria essa exigencia, entao a prova envelheceu por cobertura, nao por hash.
  const addendum = evidenceFile('addendum.txt');
  write(addendum, 'Segunda exigencia independente, entregue pelo mesmo arquivo.');
  ok(call('ledger', 'add-request', '--file', f.file, '--source', addendum));
  const book = read(f.file);
  const novas = book.deliveries.filter(d => !part.requirements.includes(d.id)).map(d => d.id);
  assert.equal(novas.length, 1, 'o acrescimo cria exatamente uma exigencia nova');
  const widened = { ...part, requirements: [...part.requirements, ...novas] };
  declare(f, [widened]);
  const health = plan(f, [widened]);
  const stale = health.parts.find(p => p.id === part.id);
  assert.equal(stale.state, 'stale', 'a parte cujo conjunto de exigencias mudou nao pode seguir reviewed');
  assert.ok(stale.staleFiles.includes(`exigencia:${novas[0]}`), `a exigencia descoberta entra como pendencia: ${stale.staleFiles}`);
  assert.deepEqual(health.reassign, [part.id]);
  // O fechamento recusa enquanto a parte nao for revisada de novo, cobrindo a exigencia nova.
  const current = snapshot(read(f.file));
  const final = { reviewer: 'revisor-final', verdict: 'APROVADA', blockers: [],
    checkedRequirements: book.deliveries.map(d => d.id), snapshot: current,
    startedAt: '2026-10-15T10:30:00Z', finishedAt: '2026-10-15T10:35:00Z' };
  assert.throws(() => connectionProof(read(f.file), {}, { current, evidence: { proof: final, path: 'x', sha256: 'y' } }),
    /revisao ausente\/desatualizada\/reprovada da parte \(PARTE-1\)/);
  // Refazer SO a parte afetada, cobrindo a exigencia nova, volta a fechar.
  record(f, widened, widened.requirements);
  const cur = snapshot(read(f.file));
  const proof = connectionProof(read(f.file), {}, { current: cur, evidence: { proof: { ...final, snapshot: cur }, path: 'x', sha256: 'y' } });
  assert.deepEqual(proof.parts, [part.id]);
});

test('o fechamento por um unico revisor exige e preserva inicio e fim', () => {
  const { f, book, one } = singlePart();
  const part = { ...one, requirements: book.deliveries.map(d => d.id) };
  const current = snapshot(read(f.file));
  const base = { reviewer: 'revisor-unico', verdict: 'APROVADA', blockers: [], checkedRequirements: part.requirements,
    snapshot: current, startedAt: '2026-10-15T10:00:00Z', finishedAt: '2026-10-15T10:05:00Z' };
  const run = proof => connectionProof(read(f.file), {}, { current, evidence: { proof, path: 'x', sha256: 'y' } });
  const { startedAt, finishedAt } = run(base);
  assert.deepEqual([startedAt, finishedAt], ['2026-10-15T10:00:00.000Z', '2026-10-15T10:05:00.000Z'],
    'o caminho de um revisor devolve o periodo conferido, para o livro nao perde-lo');
  const semData = { ...base }; delete semData.startedAt; delete semData.finishedAt;
  assert.throws(() => run(semData), /exige startedAt e finishedAt/);
  assert.throws(() => run({ ...base, startedAt: '2026-10-15T10:00:00Z', finishedAt: '2026-10-15T09:00:00Z' }),
    /fim anterior ao inicio/);
});

test('parte com veredito nao aprovado nao conta como revisada', () => {
  const { f, part } = onePart();
  declare(f, [part]);
  record(f, part, part.requirements, { verdict: 'REPROVADA', blockers: [{ severity: 'P2', where: 'work.txt', expected: 'x', observed: 'y', evidence: 'z' }] });
  const health = plan(f, [part]);
  assert.equal(health.parts[0].state, 'stale', 'veredito REPROVADA nao pode contar como review');
  assert.deepEqual(health.reviewed, []);
  assert.deepEqual(health.reassign, [part.id]);
  // E o fechamento recusa citando a parte.
  const current = snapshot(read(f.file));
  assert.throws(() => connectionProof(read(f.file), {}, { current, evidence: { proof: {
    reviewer: 'revisor-final', verdict: 'APROVADA', blockers: [], checkedRequirements: part.requirements, snapshot: current,
    startedAt: '2026-10-15T10:30:00Z', finishedAt: '2026-10-15T10:35:00Z' }, path: 'x', sha256: 'y' } }),
  /revisao ausente\/desatualizada\/reprovada da parte \(PARTE-1\)/);
});

test('settlePart nao grava periodo impossivel (fim antes do despacho)', () => {
  const { f, part } = onePart();
  declare(f, [part]);
  ok(call('ledger', 'part-dispatch', '--file', f.file, '--part', part.id, '--reviewer', 'revisor-A'));
  const before = read(f.file).reviewDispatches.find(d => d.partId === part.id).startedAt;
  // Prova com horario copiado/errado, anterior ao despacho: nao pode virar o periodo registrado,
  // porque e esse registro que comprova a sobreposicao dos revisores irmaos.
  record(f, part, part.requirements, { reviewer: 'revisor-A', startedAt: '2026-10-15T10:00:00Z', finishedAt: '2026-10-15T10:20:00Z' });
  const dispatch = read(f.file).reviewDispatches.find(d => d.partId === part.id);
  assert.equal(dispatch.status, 'done');
  assert.ok(Date.parse(dispatch.finishedAt) >= Date.parse(dispatch.startedAt),
    `periodo conferido coerente: ${dispatch.startedAt} -> ${dispatch.finishedAt}`);
  assert.equal(dispatch.finishedAt, before, 'sem fim posterior ao despacho, mantem-se o inicio como fim conferido');
  assert.equal(dispatch.evidencePeriod?.finishedAt, '2026-10-15T10:20:00.000Z', 'a prova fica registrada em evidencePeriod');
  assert.match(dispatch.periodWarning, /anterior ao despacho/);
});

test('sem partes declaradas a divisao e recusada: quem divide a revisao e o agente principal', () => {
  const { book } = twoParts();
  const current = snapshot(book);
  assert.throws(() => surfaceProof(book, { part: 'P1' }, { current, evidence: { proof: {}, path: 'x', sha256: 'y' } }),
    /sem partes de revisao declaradas/);
  // A revisao final nem e avaliada: sem partes declaradas o fechamento para antes, apontando a lacuna.
  assert.throws(() => connectionProof(book, {}, { current, evidence: { proof: {}, path: 'x', sha256: 'y' } }),
    /nenhuma parte de revisao declarada/);
  assert.match(reviewPlan(book, current).structure.issues.join(' | '), /nenhuma parte de revisao declarada/);
});

test('uma parte pequena e indivisivel usa um unico revisor e fecha', () => {
  const { f, book, one } = singlePart();
  const part = { ...one, requirements: book.deliveries.map(d => d.id) };
  declare(f, [part]);
  record(f, part, part.requirements);
  const current = plan(f, [part]);
  assert.deepEqual(current.reviewed, ['UNICA']);
  assert.deepEqual(current.dispatch, []);
  assert.deepEqual(read(f.file).surfaceReviews.map(s => s.reviewer), ['revisor-UNICA']);
});

// (a) REQ-3: parte revisada e depois ALTERADA, com vinculo de sessao registrado no livro. O plano
// para de mandar abrir revisor e passa a mandar retomar o mesmo revisor, mostrando o ID real.
test('parte alterada COM vinculo de sessao: o plano manda retomar o mesmo revisor, com o ID', () => {
  const { f, alpha, beta } = twoParts();
  declare(f, [alpha, beta]);
  ok(call('ledger', 'part-dispatch', '--file', f.file, '--part', 'P1', '--reviewer', 'revisor-A'));
  ok(session(f, 'P1', 'sessao-alpha-9', { reviewer: 'revisor-A' }));
  record(f, alpha, ['REQ-1'], { reviewer: 'revisor-A' });
  record(f, beta, ['REQ-2'], { reviewer: 'revisor-B' });
  write(path.join(f.repo, 'alpha.txt'), 'alpha v2\n');
  const current = plan(f, [alpha, beta]);
  assert.deepEqual(current.dispatch, ['P1']);
  assert.deepEqual(current.resume.map(r => [r.partId, r.reviewer, r.session]), [['P1', 'revisor-A', 'sessao-alpha-9']]);
  assert.deepEqual(current.openNew, [], 'com sessao retomavel nao se abre revisor novo para a mesma parte');
  assert.match(current.resume[0].note, /prova NOVA/, 'retomar nao herda a aprovacao antiga');
  assert.match(current.resume[0].note, /so filho continuavel deste agente principal/, 'send_message nao alcanca outro chat');
  assert.match(current.instruction, /Retome .*sessao-alpha-9/);
  assert.deepEqual(current.parts.find(p => p.id === 'P1').action, { action: 'retomar', reviewer: 'revisor-A', session: 'sessao-alpha-9' });
  // O plano pela CLI (lido do livro gravado) devolve o mesmo ID.
  const cli = JSON.parse(ok(call('ledger', 'review-plan', '--file', f.file)).out);
  assert.deepEqual(cli.resume.map(r => [r.reviewer, r.session]), [['revisor-A', 'sessao-alpha-9']]);
  // Substituir o revisor dessa parte sem liberar/justificar e recusado; retomar a MESMA sessao passa.
  refused(call('ledger', 'part-dispatch', '--file', f.file, '--part', 'P1', '--reviewer', 'revisor-novo'), /tem revisor retomavel/);
  ok(call('ledger', 'part-dispatch', '--file', f.file, '--part', 'P1', '--reviewer', 'revisor-A'));
});

// (b) REQ-3: sem vinculo, ou com vinculo marcado como indisponivel/permissoes/autoria, o plano diz
// "abrir novo" com o MOTIVO -- nunca em silencio e nunca sem justificativa registrada.
test('sem vinculo, ou com vinculo indisponivel, o plano manda abrir novo com o motivo', () => {
  const { f, alpha, beta } = twoParts();
  declare(f, [alpha, beta]);
  record(f, alpha, ['REQ-1']);
  record(f, beta, ['REQ-2'], { reviewer: 'revisor-B' });
  write(path.join(f.repo, 'alpha.txt'), 'alpha v2\n');
  write(path.join(f.repo, 'beta.txt'), 'beta v2\n');
  // P1 nunca teve sessao gravada; P2 tem vinculo ainda retomavel.
  ok(session(f, 'P2', 'sessao-beta-7', { reviewer: 'revisor-B' }));
  const comVinculo = plan(f, [alpha, beta]);
  assert.deepEqual(comVinculo.resume.map(r => r.partId), ['P2']);
  assert.deepEqual(comVinculo.openNew.map(o => [o.partId, o.reason]), [['P1', 'sem vinculo de sessao registrado para a parte']]);
  // O vinculo de P2 e marcado como indisponivel: o plano muda para "abrir novo" com o motivo.
  ok(session(f, 'P2', 'sessao-beta-7', { reviewer: 'revisor-B', status: 'unavailable', reason: 'sessao encerrada pelo host' }));
  const semSessao = plan(f, [alpha, beta]);
  assert.deepEqual(semSessao.resume, []);
  assert.deepEqual(semSessao.openNew.map(o => o.partId), ['P1', 'P2']);
  assert.match(semSessao.openNew.find(o => o.partId === 'P2').reason, /indisponivel: sessao encerrada pelo host/);
  // Permissoes inadequadas e autoria do que se revisa tambem exigem abrir novo, cada uma com motivo.
  ok(session(f, 'P2', 'sessao-beta-7', { reviewer: 'revisor-B', status: 'permissions', reason: 'somente leitura indisponivel' }));
  assert.match(plan(f, [alpha, beta]).openNew.find(o => o.partId === 'P2').reason, /permissoes do revisor nao servem/);
  ok(session(f, 'P2', 'sessao-beta-7', { reviewer: 'revisor-B', status: 'authorship', reason: 'escreveu beta.txt' }));
  assert.match(plan(f, [alpha, beta]).openNew.find(o => o.partId === 'P2').reason, /participou da autoria/);
  // Marcar indisponivel sem motivo, inventar estado e citar parte inexistente sao recusados.
  refused(session(f, 'P2', 'sessao-beta-7', { reviewer: 'revisor-B', status: 'unavailable' }), /exige --reason/);
  refused(session(f, 'P2', 'sessao-beta-7', { reviewer: 'revisor-B', status: 'talvez' }), /Estado de sessao invalido/);
  refused(session(f, 'P9', 'sessao-x', { reviewer: 'revisor-B' }), /Parte de revisao desconhecida/);
  // A fila continua acionavel: com vinculo indisponivel (ou sem vinculo) abrir revisor novo e
  // permitido, e a parte com atribuicao ativa sai da fila em vez de ser oferecida de novo.
  ok(call('ledger', 'part-dispatch', '--file', f.file, '--part', 'P1', '--reviewer', 'revisor-novo'));
  ok(call('ledger', 'part-dispatch', '--file', f.file, '--part', 'P2', '--reviewer', 'outro-revisor'));
  assert.deepEqual(plan(f, [alpha, beta]).dispatch, []);
});

// (c) REQ-3: parte com atribuicao ATIVA nao entra na fila de despacho (a atualizacao vai para o
// revisor que ja trabalha nela) e substituir exige part-release --reason, com o motivo no livro.
test('parte com atribuicao ATIVA nao e oferecida de novo; liberar exige motivo e o registra', () => {
  const { f, alpha, beta } = twoParts();
  declare(f, [alpha, beta]);
  record(f, alpha, ['REQ-1'], { reviewer: 'revisor-A' });
  record(f, beta, ['REQ-2'], { reviewer: 'revisor-B' });
  ok(call('ledger', 'part-dispatch', '--file', f.file, '--part', 'P1', '--reviewer', 'revisor-A'));
  ok(session(f, 'P1', 'sessao-alpha-9', { reviewer: 'revisor-A' }));
  write(path.join(f.repo, 'alpha.txt'), 'alpha v2\n');
  const current = plan(f, [alpha, beta]);
  assert.deepEqual(current.dispatch, [], 'nao se abre revisor para parte com atribuicao ativa');
  assert.deepEqual(current.openNew, []);
  assert.deepEqual(current.resume, []);
  assert.deepEqual(current.reassign, ['P1'], 'a parte segue obsoleta; o que nao se faz e abrir outro');
  assert.deepEqual(current.working.map(w => [w.partId, w.reviewer, w.session, w.action]),
    [['P1', 'revisor-A', 'sessao-alpha-9', 'atualizar']]);
  assert.equal(current.parts.find(p => p.id === 'P1').action.action, 'atualizar');
  assert.match(current.instruction, /em revisao ativa/);
  refused(call('ledger', 'part-dispatch', '--file', f.file, '--part', 'P1', '--reviewer', 'outro'), /ja esta em revisao/);
  // Tambem nao se grava a sessao de OUTRO revisor enquanto a atribuicao ativa nao for liberada.
  refused(session(f, 'P1', 'sessao-outro', { reviewer: 'outro' }), /atribuicao ativa de revisor-A/);
  // Liberar sem motivo e recusado; com motivo, a parte volta para a fila e o motivo fica registrado.
  refused(call('ledger', 'part-release', '--file', f.file, '--part', 'P1'), /--reason/);
  ok(call('ledger', 'part-release', '--file', f.file, '--part', 'P1', '--reason', 'revisor travado'));
  const released = read(f.file).reviewDispatches.find(d => d.partId === 'P1' && d.status === 'released');
  assert.equal(released.reason, 'revisor travado');
  const afterRelease = plan(f, [alpha, beta]);
  assert.deepEqual(afterRelease.dispatch, ['P1']);
  assert.deepEqual(afterRelease.resume, [], 'a atribuicao liberada nao volta sozinha a ser retomavel');
  assert.deepEqual(afterRelease.openNew.map(o => [o.partId, o.reason]),
    [['P1', 'sessao nao continuavel ou indisponivel: revisor travado']],
    'o motivo registrado na liberacao e o que o plano mostra para abrir outro');
});

// (d) REQ-3: retomar NAO reaproveita a aprovacao antiga -- a parte continua obsoleta e a prova NOVA
// (do mesmo revisor retomado, para a versao atual) e exigida antes do fechamento.
test('retomar revisor nao herda a aprovacao antiga: a parte segue obsoleta ate a prova NOVA', () => {
  const { f, alpha, beta } = twoParts();
  declare(f, [alpha, beta]);
  ok(call('ledger', 'part-dispatch', '--file', f.file, '--part', 'P1', '--reviewer', 'revisor-A'));
  ok(session(f, 'P1', 'sessao-alpha-9', { reviewer: 'revisor-A' }));
  record(f, alpha, ['REQ-1'], { reviewer: 'revisor-A' });
  record(f, beta, ['REQ-2'], { reviewer: 'revisor-B' });
  assert.deepEqual(plan(f, [alpha, beta]).reviewed, ['P1', 'P2']);
  write(path.join(f.repo, 'alpha.txt'), 'alpha v2\n');
  const current = plan(f, [alpha, beta]);
  assert.equal(current.parts.find(p => p.id === 'P1').state, 'stale');
  assert.deepEqual(current.parts.find(p => p.id === 'P1').staleFiles, ['alpha.txt']);
  assert.deepEqual(current.reviewed, ['P2'], 'a aprovacao antiga de P1 nao vale para a versao nova');
  assert.deepEqual(current.resume.map(r => [r.partId, r.session]), [['P1', 'sessao-alpha-9']]);
  // O fechamento recusa enquanto a prova nova nao chegar, citando SO a parte retomada.
  const base = { reviewer: 'revisor-final', verdict: 'APROVADA', blockers: [], checkedRequirements: ['REQ-1', 'REQ-2'],
    consolidateSurfaces: true, connections: ['P1->P2: contrato compartilhado confere'],
    startedAt: '2026-10-15T11:00:00Z', finishedAt: '2026-10-15T11:05:00Z' };
  const run = proof => connectionProof(read(f.file), {}, { current: snapshot(read(f.file)), evidence: { proof, path: 'x', sha256: 'y' } });
  assert.throws(() => run(base), /revisao ausente\/desatualizada\/reprovada da parte \(P1\)/);
  // A prova NOVA do revisor retomado congela a versao atual; a antiga nao foi reaproveitada.
  const before = read(f.file).surfaceReviews.find(s => s.partId === 'P1');
  record(f, alpha, ['REQ-1'], { reviewer: 'revisor-A', startedAt: '2026-10-15T10:40:00Z', finishedAt: '2026-10-15T10:45:00Z' });
  const after = read(f.file).surfaceReviews.find(s => s.partId === 'P1');
  assert.notEqual(after.snapshot['alpha.txt'], before.snapshot['alpha.txt'], 'a prova nova congela o arquivo de agora');
  assert.equal(after.finishedAt, '2026-10-15T10:45:00.000Z');
  assert.deepEqual(plan(f, [alpha, beta]).reviewed, ['P1', 'P2']);
  assert.deepEqual(run(base).parts, ['P1', 'P2']);
});

// (e) REQ-3: o vinculo vive no livro, nao na conversa: gravado e relido do JSON, o ID real continua
// disponivel depois de compactacao/reinicio (inclusive pelo `show`, primeira acao apos compactar).
test('o vinculo parte -> revisor -> sessao sobrevive a releitura do livro', () => {
  const { f, alpha, beta } = twoParts();
  declare(f, [alpha, beta]);
  refused(call('ledger', 'part-session', '--file', f.file, '--part', 'P1'), /Falta --session/);
  ok(session(f, 'P1', 'sessao-real-1234', { reviewer: 'revisor-A' }));
  const book = read(f.file);
  assert.equal(book.reviewSessions.P1.session, 'sessao-real-1234');
  assert.equal(book.reviewSessions.P1.reviewer, 'revisor-A');
  assert.equal(book.reviewSessions.P1.status, 'available');
  assert.equal(book.reviewSessions.P1.reason, undefined);
  assert.deepEqual(plan(f, [alpha, beta]).resume.map(r => [r.reviewer, r.session]), [['revisor-A', 'sessao-real-1234']]);
  assert.equal(JSON.parse(ok(call('ledger', 'show', '--file', f.file)).out).reviewSessions.P1.session, 'sessao-real-1234');
  // Regravar o vinculo mantem a data de abertura e troca so o que mudou.
  ok(session(f, 'P1', 'sessao-real-1234', { reviewer: 'revisor-A', status: 'unavailable', reason: 'sessao encerrada' }));
  const updated = read(f.file).reviewSessions.P1;
  assert.equal(updated.recordedAt, book.reviewSessions.P1.recordedAt);
  assert.deepEqual([updated.status, updated.reason], ['unavailable', 'sessao encerrada']);
});

// Registro e fechamento tem de aceitar as MESMAS representacoes validas (proof.md): quem registra
// normaliza caminho, duplicata e exigencia, e quem confere le a data por INSTANTE. Sem essa
// concordancia, uma prova que o livro aceitou seria recusada depois -- ou o contrario.
test('registro e fechamento aceitam as MESMAS representacoes de arquivo, exigencia e data', () => {
  const f = fixture();
  write(f.request, request);
  fs.mkdirSync(path.join(f.repo, 'sub'), { recursive: true });
  write(path.join(f.repo, 'sub', 'alpha.txt'), 'alpha\n');
  init(f);
  const book = read(f.file);
  book.scope = ['sub/alpha.txt'];
  write(f.file, book);
  // Uma parte so (alteracao indivisivel) cobre as duas exigencias: o fechamento nao exige ligacoes.
  const part = { id: 'P1', files: ['sub/alpha.txt'], requirements: ['REQ-1', 'REQ-2'], status: 'stable' };
  declare(f, [part]);
  const prova = evidenceFile('representacoes.json');
  write(prova, { reviewer: 'revisor-P1', verdict: 'APROVADA', blockers: [],
    files: ['sub\\alpha.txt', 'sub/alpha.txt'], checkedRequirements: ['REQ-1', 'REQ-1', 'REQ-2'],
    requestSha256: book.requestSha256, requirementsSha256: book.requirementsSha256,
    snapshot: snapshot(read(f.file)), startedAt: '2026-10-15T10:00:00Z', finishedAt: '2026-10-15T10:05:00Z' });
  ok(call('ledger', 'review-surface', '--file', f.file, '--part', 'P1', '--evidence', prova));
  const entry = read(f.file).surfaceReviews.find(s => s.partId === 'P1');
  assert.deepEqual(entry.files, ['sub/alpha.txt'], 'o registro normaliza separador do host e duplicata');
  assert.deepEqual([entry.startedAt, entry.finishedAt], ['2026-10-15T10:00:00.000Z', '2026-10-15T10:05:00.000Z']);
  // A exigencia repetida e ACEITA: a frescura compara por CONJUNTO, nunca pela lista crua, entao a
  // representacao a mais nao pode virar recusa de uma prova que cobre exatamente as exigencias.
  assert.deepEqual(entry.checkedRequirements, ['REQ-1', 'REQ-1', 'REQ-2']);
  assert.equal(plan(f, [part]).parts.find(p => p.id === 'P1').state, 'reviewed',
    'a prova normalizada no registro continua fresca para o plano');
  // O fechamento le o INSTANTE da data (`...Z` = `....000Z`) e consolida a MESMA cobertura, sem
  // duplicata, no registro final.
  const final = evidenceFile('final-representacoes.json');
  write(final, { reviewer: 'revisor-final', verdict: 'APROVADA', blockers: [], checkedRequirements: ['REQ-1', 'REQ-2'],
    consolidateSurfaces: true, requestSha256: book.requestSha256, requirementsSha256: book.requirementsSha256,
    snapshot: snapshot(read(f.file)), startedAt: '2026-10-15T10:10:00Z', finishedAt: '2026-10-15T10:15:00Z' });
  ok(call('ledger', 'review', '--file', f.file, '--evidence', final));
  const fechamento = read(f.file).review;
  assert.deepEqual(fechamento.checkedRequirements, ['REQ-1', 'REQ-2'], 'a cobertura consolidada nao repete exigencia');
  assert.equal(fechamento.verdict, 'APROVADA', 'representacao equivalente nao pode virar recusa');
});

// Cada rodada grava a propria prova: registrar de novo guarda o registro da rodada nova e NAO
// reescreve o arquivo da anterior (o unico registro dela), e as revisoes finais acumulam por rodada.
test('registrar de novo nao sobrescreve o registro da rodada anterior', () => {
  const { f, part } = onePart();
  declare(f, [part]);
  const primeira = record(f, part, part.requirements);
  const registro = read(f.file).surfaceReviews.find(s => s.partId === part.id);
  const provaAnterior = registro.evidence, shaAnterior = registro.evidenceSha256;
  write(path.join(f.repo, 'work.txt'), '42 revisado\n');
  const segunda = record(f, part, part.requirements, { startedAt: '2026-10-15T10:40:00Z', finishedAt: '2026-10-15T10:45:00Z' });
  assert.notEqual(segunda.snapshot['work.txt'], primeira.snapshot['work.txt'], 'a rodada nova congela a versao de agora');
  const nova = read(f.file).surfaceReviews.find(s => s.partId === part.id);
  assert.notEqual(nova.evidence, provaAnterior, 'a rodada nova tem prova propria');
  assert.equal(hash(fs.readFileSync(provaAnterior)), shaAnterior, 'o arquivo da rodada anterior segue intacto');
  assert.deepEqual(JSON.parse(fs.readFileSync(provaAnterior, 'utf8')), primeira, 'a prova anterior nao foi reescrita');
  // A revisao final de cada rodada acumula: a segunda nao apaga o registro da primeira.
  const finalDa = (reviewer, startedAt, finishedAt) => {
    const book = read(f.file);
    return { reviewer, verdict: 'APROVADA', blockers: [], checkedRequirements: part.requirements,
      requestSha256: book.requestSha256, requirementsSha256: book.requirementsSha256,
      snapshot: snapshot(book), startedAt, finishedAt };
  };
  const r1 = evidenceFile('final-1.json');
  write(r1, finalDa('final-1', '2026-10-15T11:00:00Z', '2026-10-15T11:05:00Z'));
  ok(call('ledger', 'review', '--file', f.file, '--evidence', r1));
  const r2 = evidenceFile('final-2.json');
  write(r2, finalDa('final-2', '2026-10-15T11:10:00Z', '2026-10-15T11:15:00Z'));
  ok(call('ledger', 'review', '--file', f.file, '--evidence', r2));
  assert.deepEqual(read(f.file).reviewHistory.map(r => r.reviewer), ['final-1', 'final-2'],
    'as rodadas de revisao final acumulam em reviewHistory');
});

// Achado P2-1 da revisao independente: com a parte ENCERRADA (sem atribuicao ativa) dava para
// regravar o vinculo apontando para outro revisor sem `part-release --reason` e sem registro algum.
// A guarda de `claimPart` nunca era alcancada porque e o proprio vinculo que ela le — a troca
// acontecia em silencio, que e exatamente o que o pedido proibe.
test('trocar o revisor de uma parte encerrada exige liberar e justificar', () => {
  const { f, alpha, beta } = twoParts();
  declare(f, [alpha, beta]);
  ok(session(f, alpha.id, 'sessao-alpha-9', { reviewer: 'revisor-A' }));
  // O caminho que era silencioso: outra sessao, outro revisor, nada liberado.
  refused(session(f, alpha.id, 'sessao-B', { reviewer: 'revisor-B' }), /tem revisor retomavel/);
  assert.equal(read(f.file).reviewSessions[alpha.id].session, 'sessao-alpha-9', 'a recusa nao muta o livro');
  // Caminho legitimo: marcar indisponivel COM motivo e so entao regravar a sessao.
  ok(session(f, alpha.id, 'sessao-alpha-9', { reviewer: 'revisor-A', status: 'unavailable', reason: 'revisor encerrou o contexto' }));
  ok(session(f, alpha.id, 'sessao-B', { reviewer: 'revisor-B' }));
  assert.equal(read(f.file).reviewSessions[alpha.id].session, 'sessao-B', 'substituicao registrada passa');
  // Unicidade: uma sessao retomavel pertence a UMA parte, senao o plano mandaria retomar a mesma
  // sessao para duas frentes independentes.
  refused(session(f, beta.id, 'sessao-B', { reviewer: 'revisor-B' }), /ja esta vinculada a parte P1/);
});
