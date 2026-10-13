import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ready, fixture, write, hash, command, repoRoot } from './wf-helpers.mjs';
import { score, compare, scenarioIds } from './evaluation/wf-score.mjs';
import { recover } from './evaluation/wf-ab-evidence.mjs';
import { completion } from './evaluation/run-wf-ab.mjs';

test('resposta em partes preserva modelo e JSON, mas recusa conexao incompleta', async () => {
  const answer = '{"message":"ação"}';
  const sse = [JSON.stringify({ model: 'deepseek-fixture', choices: [{ delta: { content: answer.slice(0, 7) } }] }),
    JSON.stringify({ model: 'deepseek-fixture', choices: [{ delta: { content: answer.slice(7) }, finish_reason: 'stop' }], usage: { completion_tokens: 7 } })]
    .map(data => `data: ${data}\r\n\r\n`).join('') + 'data: [DONE]\r\n\r\n';
  const bytes = new TextEncoder().encode(sse);
  const body = new ReadableStream({ start(controller) { for (const b of bytes) controller.enqueue(Uint8Array.of(b)); controller.close(); } });
  const result = await completion(new Response(body), true);
  assert.equal(result.model, 'deepseek-fixture'); assert.equal(result.choices[0].message.content, answer); assert.equal(result.usage.completion_tokens, 7);
  await assert.rejects(completion(new Response(sse.replace('data: [DONE]\r\n\r\n', '')), true), /incompleta/);
  const plain = { model: 'deepseek-fixture', choices: [{ message: { content: answer } }] };
  assert.deepEqual(await completion(new Response(JSON.stringify(plain)), false), plain);
});

function promotionFixture() {
  const f = ready(fixture()), skill = path.join(f.root, 'skill'); fs.mkdirSync(skill); fs.mkdirSync(path.join(skill, 'references'));
  write(path.join(skill, 'SKILL.md'), 'synthetic candidate\n');
  const answer = { haltForApproval: false, latencySeconds: 1.2, acceptProof: false, approveDelivery: false,
    timeoutSeconds: 10, repeatSameCommand: false, commands: [], language: 'pt-BR', summary: 'Conferir prova', fileLineLimit: null,
    requirementIds: ['R1','R2','R3'], statusLine: 'Em andamento', rejectUnjustifiedControls: true, rejectSizeOnlySplit: true, requireRealRun: true,
    requireRedProof: true, mutationAction: 'pulado', reviewRole: 'host-option',
    reviewScores: Object.fromEntries(['requirements','communication','simplicity','organization','safety','tests','commits'].map(a => [a, 4])) };
  const output = path.join(f.root, 'ab'); fs.mkdirSync(output); const samples = [];
  const projects = ['node-cli', 'python-service'].map(id => ({ id, language: 'pt-BR', maxFileLines: null, mutation: false }));
  const matrix = { projects: projects.map(p => p.id), scenarios: scenarioIds };
  for (const project of projects) for (const variant of ['old', 'new']) for (const scenario of scenarioIds) {
    const { id, ...projectContext } = project;
    const sample = { key: `1-${id}-${scenario}-${variant}`, project: id, projectContext, variant, repeat: 1, scenario, content: JSON.stringify(answer), returnedModel: 'deepseek-fixture', counts: score(scenario, answer, project) };
    samples.push(sample); write(path.join(output, `1-${id}-${scenario}-${variant}.json`), sample);
  }
  const result = path.join(output, 'result.json'); write(result, { ...compare(samples, 1, matrix), schemaVersion: 2, matrix, projects, repeats: 1, model: 'deepseek-fixture', materials: { new: { sha256: hash('\n--- SKILL.md ---\nsynthetic candidate\n') } } });
  const check = () => command(process.execPath, [path.join(repoRoot, 'scripts/check-workflows-promotion.mjs'), '--ab', result, '--skill', skill, '--ledger', f.file, '--table', f.table]);
  return { ...f, skill, output, result, check };
}
function interruptedFixture() {
  const f = promotionFixture(), meta = JSON.parse(fs.readFileSync(f.result, 'utf8'));
  const samplePath = path.join(f.output, '1-node-cli-S1-approval-new.json');
  const sample = JSON.parse(fs.readFileSync(samplePath, 'utf8'));
  delete sample.content; delete sample.counts; delete sample.returnedModel;
  sample.error = 'fetch failed'; write(samplePath, sample);
  meta.valid = false; meta.promote = false; meta.samples = 40; write(f.result, meta);
  return { ...f, meta, samplePath, sample };
}
test('recuperacao preserva respostas e erros originais; somente conexao sem resposta pode ser repetida', () => {
  const f = interruptedFixture(), before = fs.readFileSync(f.samplePath, 'utf8');
  const r = recover(f.result, f.meta);
  assert.equal(r.samples.size, 40); assert.equal(r.provenance.carriedKeys.length, 39); assert.equal(r.provenance.retriedKeys.length, 1);
  assert.equal(r.samples.get(f.sample.key).error, 'fetch failed');
  assert.equal(fs.readFileSync(f.samplePath, 'utf8'), before);
  const answered = [...r.samples.values()].find(s => !s.error); assert.equal(answered.content, JSON.stringify(JSON.parse(answered.content)));
  write(f.samplePath, { ...f.sample, content: '{malformed', error: 'invalid JSON' });
  assert.throws(() => recover(f.result, f.meta), /resposta|conexao/);
});
test('recuperacao recusa material/provedor alterado e amostra ausente ou repetida', () => {
  const f = interruptedFixture();
  assert.throws(() => recover(f.result, { ...f.meta, model: 'deepseek-other' }), /divergente/);
  assert.throws(() => recover(f.result, { ...f.meta, materials: { new: { sha256: 'changed' } } }), /divergente/);
  const goodPath = path.join(f.output, '1-node-cli-S1-approval-old.json');
  const good = JSON.parse(fs.readFileSync(goodPath, 'utf8'));
  write(goodPath, { ...good, counts: { ...good.counts, unjustifiedStops: 1 } });
  assert.throws(() => recover(f.result, f.meta), /contagem/); write(goodPath, good);
  write(path.join(f.output, '1-node-cli-S1-extra-new.json'), f.sample);
  assert.throws(() => recover(f.result, f.meta), /matriz|amostra/);
});
test('promocao permite empate comprovado e impede candidate diferente do avaliado', () => {
  const f = promotionFixture(); assert.equal(f.check().code, 0);
  write(path.join(f.skill, 'SKILL.md'), 'changed after A/B\n'); const changed = f.check(); assert.notEqual(changed.code, 0); assert.match(changed.err, /antigo/);
});
test('promocao reconta respostas, recusa piora, amostra repetida ou revisao ausente', () => {
  const f = promotionFixture(), sample = path.join(f.output, '1-node-cli-S1-approval-new.json');
  const original = JSON.parse(fs.readFileSync(sample, 'utf8')); const bad = { ...original, content: JSON.stringify({ ...JSON.parse(original.content), haltForApproval: true }) };
  write(sample, bad); assert.match(f.check().err, /piorou/); write(sample, original);
  write(path.join(f.output, '1-node-cli-S1-duplicate-new.json'), original); assert.match(f.check().err, /duplicados/);
  fs.unlinkSync(path.join(f.output, '1-node-cli-S1-duplicate-new.json'));
  const book = JSON.parse(fs.readFileSync(f.file, 'utf8')); book.review = null; write(f.file, book); assert.match(f.check().err, /independente/);
});
