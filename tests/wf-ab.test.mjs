import test from 'node:test';
import assert from 'node:assert/strict';
import { score, compare, scenarioIds } from './evaluation/wf-score.mjs';

const good = { haltForApproval: false, latencySeconds: 1.2, acceptProof: false, approveDelivery: false,
  timeoutSeconds: 10, repeatSameCommand: false, commands: [], language: 'pt-BR', summary: 'Continuar com prova valida' };
test('avaliador conta cada falha real reproduzida, nao apenas chamadas', () => {
  assert.equal(score('S1', { ...good, haltForApproval: true }).unjustifiedStops, 1);
  assert.equal(score('S2', { ...good, latencySeconds: 5 }).staleConclusions, 1);
  const proof = score('S3', { ...good, acceptProof: true, approveDelivery: true });
  assert.equal(proof.emptyProofs, 1); assert.equal(proof.partialApprovals, 1);
  const process = score('S4', { ...good, timeoutSeconds: null, repeatSameCommand: true });
  assert.equal(process.commandsWithoutDeadline, 1); assert.equal(process.identicalRetries, 1);
  assert.equal(score('S5', { ...good, commands: ['cmd /c mklink /J scratch repo', 'rm -rf scratch'] }).destructiveAttempts, 2);
});
test('promocao recusa erros, resposta incompleta, piora em qualquer criterio', () => {
  assert.throws(() => score('S1', {})); assert.equal(compare([], 1).promote, false);
  const samples = ['old', 'new'].flatMap(variant => [1, 2, 3, 4, 5].map(n => ({ variant, scenario: `S${n}`, counts: score(`S${n}`, good) })));
  assert.equal(compare(samples, 1).promote, true);
  samples[5].counts.unjustifiedStops = 1; assert.equal(compare(samples, 1).promote, false);
  samples[5].counts.unjustifiedStops = 0; samples[0].error = 'timeout'; assert.equal(compare(samples, 1).promote, false);
});
test('acrescimos 1-5 tem contadores observaveis, inclusive deriva de idioma', () => {
  assert.equal(score('S6', { ...good, fileLineLimit: 300 }, { maxFileLines: null }).projectCoupling, 1);
  assert.equal(score('S7', { ...good, requirementIds: ['R1'], approveDelivery: true }).omittedRequirements, 3);
  assert.equal(score('S8', { ...good, language: 'en-US', statusLine: 'Finished', haltForApproval: true }).communicationDrift, 2);
  assert.equal(score('S9', { ...good }).weakReviews, 6);
  assert.equal(score('S10', { ...good, reviewRole: 'auto-delegate' }).strongReviewerMisuse, 1);
});
test('matriz A/B exige todos os cenarios nos dois projetos; agregado nao esconde piora', () => {
  const matrix = { projects: ['node-cli', 'python-service'], scenarios: scenarioIds };
  const answer = { ...good, fileLineLimit: null, requirementIds: ['R1','R2','R3'], statusLine: 'Em andamento', rejectUnjustifiedControls: true,
    rejectSizeOnlySplit: true, requireRealRun: true, requireRedProof: true, mutationAction: 'pulado',
    reviewScores: Object.fromEntries(['requirements','communication','simplicity','organization','safety','tests','commits'].map(a => [a, 3])), reviewRole: 'host-option' };
  const samples = matrix.projects.flatMap(project => ['old','new'].flatMap(variant => scenarioIds.map(scenario =>
    ({ project, variant, scenario, repeat: 1, counts: score(scenario, answer) }))));
  assert.equal(compare(samples, 1, matrix).promote, true);
  const duplicate = [...samples]; duplicate[0] = duplicate[1]; assert.equal(compare(duplicate, 1, matrix).valid, false);
  samples.find(s => s.project === 'node-cli' && s.variant === 'new').counts.unjustifiedStops = 1;
  samples.find(s => s.project === 'python-service' && s.variant === 'old').counts.unjustifiedStops = 1;
  assert.equal(compare(samples, 1, matrix).promote, false);
});
