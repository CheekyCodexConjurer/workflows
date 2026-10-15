import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fixture, init, call, ok, refused, read, write, hash } from './wf-helpers.mjs';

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
// `requirements.extract` (structured request, `##` sections) and `requirements.consolidate` (legacy
// book) had no execution in any suite: every other case reaches `extractLiteral`. The frozen list
// asserted below is written by hand, not read from the implementation: one requirement per section
// plus the preamble, each kept verbatim from the request (heading included).
const sectionedRequest = ['Entregue o valor 42 sem inventar comportamento.', '',
  '## Prova observavel', '', 'O teste le work.txt e confere 42.', '',
  '## Registro', '', 'O livro guarda a exigencia consolidada.', ''].join('\n');
const sectionedLiterals = ['Entregue o valor 42 sem inventar comportamento.',
  '## Prova observavel\n\nO teste le work.txt e confere 42.',
  '## Registro\n\nO livro guarda a exigencia consolidada.'];
test('init consolida pedido com secoes ## em uma exigencia por secao, espelhada na tabela', () => {
  const f = fixture(); write(f.request, sectionedRequest); init(f);
  const book = read(f.file);
  assert.deepEqual(book.requirements.map(r => r.literal), sectionedLiterals);
  assert.deepEqual(book.requirements.map(r => r.number), [1, 2, 3]);
  assert.deepEqual(book.requirements.map(r => r.source), ['original', 'original', 'original']);
  assert.deepEqual(book.requirements.map(r => r.sha256), sectionedLiterals.map(hash));
  assert.equal(book.requirementsSha256, hash(JSON.stringify(book.requirements)));
  assert.deepEqual(book.deliveries.map(d => [d.id, d.requirementNumber, d.requirement]),
    sectionedLiterals.map((literal, i) => [`REQ-${i + 1}`, i + 1, literal]));
  assert.deepEqual(book.deliveries.map(d => d.status), ['pending', 'pending', 'pending']);
});
test('consolidate migra livro legado fragmentado por paragrafo para exigencias por secao', () => {
  const f = fixture(); write(f.request, sectionedRequest); init(f);
  // The same request file, frozen the way a legacy release did it: one requirement per paragraph
  // with the `##` heading dropped. This is the artifact `consolidate` exists to migrate, so the
  // requirements really change (body alone -> heading + body) instead of being rewritten in place.
  const legacyLiterals = ['Entregue o valor 42 sem inventar comportamento.',
    'O teste le work.txt e confere 42.', 'O livro guarda a exigencia consolidada.'];
  const book = read(f.file);
  book.requirements = legacyLiterals.map((literal, i) => ({ number: i + 1, literal, source: 'original', sha256: hash(literal) }));
  book.requirementsSha256 = hash(JSON.stringify(book.requirements));
  book.deliveries = book.requirements.map((req, i) => ({ id: `REQ-${req.number}`, requirementNumber: req.number,
    requirement: req.literal, status: i ? 'complete' : 'pending', where: i ? ['work.txt'] : [], tests: i ? ['result'] : [] }));
  delete book.legacyDeliveries; // a legacy book predates the field that records the old plan.
  write(f.file, book);

  ok(call('ledger', 'consolidate', '--file', f.file));
  const after = read(f.file);
  assert.deepEqual(after.requirements.map(r => r.literal), sectionedLiterals, 'consolidate reconstroi a lista por secao');
  assert.equal(after.requirementsSha256, hash(JSON.stringify(after.requirements)));
  assert.deepEqual(after.legacyRequirements, book.requirements, 'a lista antiga fica em legacyRequirements');
  assert.deepEqual(after.legacyDeliveries, book.deliveries, 'as entregas antigas ficam em legacyDeliveries');
  assert.deepEqual(after.deliveries.map(d => [d.id, d.requirementNumber, d.requirement, d.status]),
    sectionedLiterals.map((literal, i) => [`REQ-${i + 1}`, i + 1, literal, 'pending']));
});
// Boundary of the case above, measured: `consolidate` runs `verifyFrozen` first, so it only migrates a
// legacy book whose table already mirrors the frozen list (requirementNumber + literal). A legacy book
// whose deliveries have no `requirementNumber` is refused, not migrated; that shape is the book with
// NO frozen list, which `freeze` (not `consolidate`) rebuilds.
test('consolidate recusa livro legado cuja tabela nao espelha a lista congelada', () => {
  const f = fixture(); write(f.request, sectionedRequest); init(f);
  const book = read(f.file);
  for (const row of book.deliveries) delete row.requirementNumber;
  write(f.file, book);
  const before = fs.readFileSync(f.file);
  refused(call('ledger', 'consolidate', '--file', f.file), /Exigencia 1 faltando\/alterada na tabela/);
  assert.deepEqual(fs.readFileSync(f.file), before, 'a recusa nao pode mutar o livro');
});
