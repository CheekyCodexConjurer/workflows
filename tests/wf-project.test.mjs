import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fixture, init, ready, approve, gate, call, ok, refused, read, write, watch, assertion, git, command, scripts, scores } from './wf-helpers.mjs';

const config = (f, value) => write(path.join(f.repo, '.workflows.json'), { version: 1, ...value });
const resultRun = f => ok(watch(f, assertion(f), ['--test', 'result']));

test('exigencias literais sao numeradas, congeladas; resumo do spec nao reduz pedido', () => {
  const f = fixture(); write(f.request, '1. Entregar valor 42.\n2. Não apagar dados.\n3. Explicar reversão.\n'); init(f);
  const before = read(f.file); assert.equal(before.requirements.length, 3);
  assert.deepEqual(before.requirements.map(r => r.literal), ['1. Entregar valor 42.', '2. Não apagar dados.', '3. Explicar reversão.']);
  assert.deepEqual(before.requirements.map(r => r.number), [1, 2, 3]);
  refused(call('ledger', 'freeze', '--file', f.file), /ja congeladas/);
  const add = path.join(f.root, 'extra.txt'); write(add, '4. Responder em português.'); ok(call('ledger', 'add-request', '--file', f.file, '--source', add));
  assert.deepEqual(read(f.file).requirements.slice(0, 3), before.requirements);
  assert.equal(read(f.file).requirements[3].literal, '4. Responder em português.');
});
test('item retirado nao some da tabela e gate recusa adulteracao/omissao', () => {
  const f = ready(fixture()), book = read(f.file); book.deliveries = []; write(f.file, book);
  ok(call('ledger', 'table', '--file', f.file, '--output', f.table));
  assert.match(fs.readFileSync(f.table, 'utf8'), /Entregue valor 42.*nao feito/);
  refused(gate(f), /Exigencia 1 faltando/);
  book.requirements = []; write(f.file, book); refused(gate(f), /congelada/);
});
test('sem configuracao tamanho so alerta; mutacao pulada e desligados claros', () => {
  const f = ready(fixture()); write(path.join(f.repo, 'work.txt'), '42\n'.repeat(301)); ok(git(f, 'add', '--', 'work.txt'));
  ok(watch(f, [process.execPath, '-e', "require('assert/strict').equal(require('fs').readFileSync('work.txt','utf8').trim().split('\\n').length,301)"], ['--test', 'result']));
  approve(f); const result = ok(gate(f)); assert.match(result.err, /so|tamanho nao bloqueia/);
  assert.match(result.err, /desligado:.*mutacao/); assert.equal(JSON.parse(result.out).mutation, 'pulado');
});
test('dois projetos usam limites, pastas, idioma e comandos diferentes', () => {
  for (const [limit, language, scratch] of [[2, 'pt-BR', 'draft-a'], [400, 'en-US', 'draft-b']]) {
    const f = fixture(); config(f, { maxFileLines: limit, userLanguage: language, scratch,
      tests: { result: { command: assertion(f), timeoutSeconds: 8 } } }); init(f); ok(git(f, 'init')); ok(git(f, 'add', '--', 'work.txt'));
    assert.equal(read(f.file).language, language); assert.equal(read(f.file).scratch, path.join(f.repo, scratch));
    ok(call('watch', '--ledger', f.file, '--project-test', 'result'));
    assert.deepEqual(read(f.file).runs[0].argv, assertion(f));
    refused(call('watch', '--ledger', f.file, '--project-test', 'missing'), /nao declarado/);
    refused(call('watch', '--ledger', f.file, '--project-test', 'result', '--command-json', '["node"]'), /alternativo/);
  }
});
test('configuracao invalida nao vira fallback silencioso', () => {
  for (const bad of [{ maxFileLines: 0 }, { scratch: '..' }, { protectedPaths: ['../data'] }, { liveSurfaces: [{ id: 'x', paths: ['src'], test: 'fake' }] },
    { mutation: { command: ['node'], timeoutSeconds: 5 } }, { userLanguage: 'x\nEnglish' }, { typo: true }]) {
    const f = fixture(); config(f, bad); refused(call('ledger', 'init', '--file', f.file, '--spec', f.spec)); assert.equal(fs.existsSync(f.file), false);
  }
});
test('pastas protegidas prevalecem sobre scratch, hook e escopo de commit', () => {
  const f = fixture(); config(f, { protectedPaths: ['.local/workflows/scratch/keep', 'work.txt'] }); init(f);
  const scratch = read(f.file).scratch; fs.mkdirSync(path.join(scratch, 'keep'), { recursive: true });
  refused(call('guard', '--repo', f.repo, '--scratch', scratch, '--command-json', JSON.stringify(['rm', '-rf', path.join(scratch, 'keep')])), /protegida/);
  refused(call('guard', '--repo', f.repo, '--scratch', scratch, '--command-json', JSON.stringify(['touch', path.join(f.repo, 'work.txt')])), /protegida/);
  const hook = command(process.execPath, [path.join(scripts, 'wf-hook.mjs'), '--host', 'codex', '--event', 'guard', '--ledger', f.file], undefined,
    JSON.stringify({ tool_name: 'Write', tool_input: { file_path: path.join(f.repo, 'work.txt') } }));
  assert.equal(JSON.parse(hook.out).hookSpecificOutput.permissionDecision, 'deny');
  ok(git(f, 'init')); ok(git(f, 'add', '--', 'work.txt')); f.table = path.join(f.root, 'table.md'); ok(call('ledger', 'table', '--file', f.file, '--output', f.table));
  refused(gate(f), /protegida/);
});
test('configuracao modificada invalida recibos e idioma nao deriva apos retomada', () => {
  const f = ready(fixture()); config(f, { userLanguage: 'pt-BR' }); refused(gate(f), /antigo/);
  config(f, { userLanguage: 'en-US' }); refused(call('ledger', 'show', '--file', f.file), /Idioma.*travado/);
  assert.equal(read(f.file).language, 'pt-BR');
});
test('superficie declarada exige comando configurado e execucao real alem do simulado', () => {
  const source = fixture(); config(source, { tests: { result: { command: assertion(source), timeoutSeconds: 8, kind: 'live' } },
    liveSurfaces: [{ id: 'persistent-result', paths: ['work.txt'], test: 'result' }] });
  const f = ready(source); refused(gate(f), /execucao real/);
  ok(call('watch', '--ledger', f.file, '--project-test', 'result')); approve(f); ok(gate(f));
});
test('mutacao declarada recebe diff real das linhas alteradas; faltante/antiga recusa', () => {
  const source = fixture(); const mutation = [process.execPath, '-e',
    "const fs=require('fs'),a=require('assert/strict');const diff=fs.readFileSync(process.argv[1],'utf8');a.match(diff,/\\+42/);a.equal(Number(fs.readFileSync('work.txt','utf8')),42);a.throws(()=>a.equal(43,42));console.log('mutante 42->43 morto')", '{diff}'];
  config(source, { mutation: { command: mutation, timeoutSeconds: 8 } }); const f = ready(source);
  refused(gate(f), /mutation nao executado/); ok(call('watch', '--ledger', f.file, '--mutation')); approve(f);
  assert.equal(JSON.parse(ok(gate(f)).out).mutation, 'executado');
  const book = read(f.file); const run = book.runs.find(r => r.kind === 'mutation'); write(run.diffFile, 'adulterado'); refused(gate(f), /linhas alteradas/);
});
test('flags/env novas aparecem; sem justificativa ou conferencia independente gate recusa', () => {
  const f = ready(fixture()); write(path.join(f.repo, 'work.txt'), '42\nprocess.env.USE_CACHE\n--enable-cache\n'); ok(git(f, 'add', '--', 'work.txt'));
  ok(watch(f, [process.execPath, '-e', "require('assert/strict').match(require('fs').readFileSync('work.txt','utf8'),/USE_CACHE/)"], ['--test', 'result']));
  approve(f); const controls = JSON.parse(ok(call('gate', '--ledger', f.file, '--inspect')).out).controls;
  assert.deepEqual(controls, ['env:USE_CACHE', 'flag:--enable-cache']); refused(gate(f), /sem justificativa/);
  for (const control of controls) ok(call('ledger', 'justify', '--file', f.file, '--name', control, '--reason', 'Controle sintético isolado para testar recusa, não adicionado ao produto'));
  refused(gate(f), /nao conferiu/); approve(f, { checkedControls: controls }); ok(gate(f));
});
test('sete notas obrigatorias e historico preserva reprovacao e aprovacao', () => {
  const f = ready(fixture()), review = read(f.review); delete review.scores.tests; write(f.review, review);
  refused(call('ledger', 'review', '--file', f.file, '--evidence', f.review), /sete notas/);
  review.scores = { ...scores, simplicity: 1 }; review.verdict = 'REPROVADA'; review.blockers = ['Camada sem justificativa']; write(f.review, review);
  ok(call('ledger', 'review', '--file', f.file, '--evidence', f.review)); assert.equal(read(f.file).review, null);
  approve(f); const history = read(f.file).reviewHistory; assert.equal(history.at(-2).scores.simplicity, 1); assert.equal(history.at(-1).scores.simplicity, 4);
  assert.equal(history.at(-2).verdict, 'REPROVADA'); assert.equal(history.at(-1).verdict, 'APROVADA');
});
