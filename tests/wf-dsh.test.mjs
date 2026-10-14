import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { fixture, init, call, ok, refused, read, write } from './wf-helpers.mjs';
import { snapshot } from '../.agents/skills/workflows/scripts/state.mjs';
import { detectModeChange, evaluateToolExecution, apply, verifyGuardReady } from '../.agents/skills/workflows/scripts/dsh-plugin.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test('dsh-plugin verificacao inicial e deteccao de modos', () => {
  assert.equal(verifyGuardReady(), true);
  assert.equal(detectModeChange('').mode, 'ALINHAMENTO');
  assert.equal(detectModeChange('$workflows mode=DELIVER').mode, 'DELIVER');
  assert.equal(detectModeChange('/workflows mode=RESEARCH.DEEP').mode, 'RESEARCH.DEEP');
  assert.equal(detectModeChange('$workflows mode=BRAIN').mode, 'BRAIN');
  assert.throws(() => detectModeChange('$workflows mode=INVALIDO'), /Modo workflows desconhecido/);
});

test('dsh-plugin permanencia do modo BRAIN contra verbs e modos concorrentes', () => {
  let state = detectModeChange('$workflows mode=BRAIN');
  assert.equal(state.mode, 'BRAIN');
  state = detectModeChange('Implemente agora o modulo X $workflows mode=DELIVER', 'BRAIN');
  assert.equal(state.mode, 'BRAIN');
  assert.equal(state.ignoredInBrain, 'DELIVER');
  state = detectModeChange('Por favor sair do brain', 'BRAIN');
  assert.equal(state.mode, 'ALINHAMENTO');
  assert.equal(state.exitedBrain, true);
});

test('dsh-plugin bloqueia subagentes e delegacao em BRAIN e ALINHAMENTO', () => {
  for (const mode of ['ALINHAMENTO', 'BRAIN']) {
    for (const tool of ['subagent', 'subagent_fork', 'workflow', 'spawn_teammate', 'send_message', 'ralph']) {
      const res = evaluateToolExecution({ mode, toolName: tool, repo: root });
      assert.equal(res.allow, false);
      assert.match(res.reason, /subagentes e delegacao sao estritamente proibidos/);
    }
    const ptcForbidden = evaluateToolExecution({
      mode, toolName: 'run_code', args: { code: 'const res = await subagent({ prompt: "x" });' }, repo: root
    });
    assert.equal(ptcForbidden.allow, false);
    assert.match(ptcForbidden.reason, /delegacao indireta via PTC/);

    const ptcSafe = evaluateToolExecution({
      mode, toolName: 'run_code', args: { code: 'console.log(1 + 1);' }, repo: root
    });
    assert.equal(ptcSafe.allow, true);
  }
});

test('dsh-plugin bloqueia escrita e git mutante em modos somente-leitura', () => {
  const f = fixture();
  const fileInsideRepo = path.join(f.repo, 'work.txt');
  const fileInsideScratch = path.join(f.scratch, 'diag.txt');
  const fileInsideCodegraph = path.join(f.repo, '.codegraph', 'index.db');
  fs.mkdirSync(path.join(f.repo, '.codegraph'), { recursive: true });

  for (const mode of ['ALINHAMENTO', 'BRAIN', 'RESEARCH.DEEP', 'REVIEW', 'BUG.INV']) {
    const writeRepo = evaluateToolExecution({ mode, toolName: 'write', args: { file_path: fileInsideRepo }, repo: f.repo, scratch: f.scratch });
    assert.equal(writeRepo.allow, false);
    assert.match(writeRepo.reason, /escrita fora do scratch/);

    const writeScratch = evaluateToolExecution({ mode, toolName: 'write', args: { file_path: fileInsideScratch }, repo: f.repo, scratch: f.scratch });
    assert.equal(writeScratch.allow, true);

    const writeCg = evaluateToolExecution({ mode, toolName: 'write', args: { file_path: fileInsideCodegraph }, repo: f.repo, scratch: f.scratch });
    assert.equal(writeCg.allow, true);

    const gitMutant = evaluateToolExecution({ mode, toolName: 'pwsh', args: { command: 'git commit -m x' }, repo: f.repo, scratch: f.scratch });
    assert.equal(gitMutant.allow, false);
    assert.match(gitMutant.reason, /git mutante recusado/);

    const gitRead = evaluateToolExecution({ mode, toolName: 'pwsh', args: { command: 'git status' }, repo: f.repo, scratch: f.scratch });
    assert.equal(gitRead.allow, true);

    const gitCgUntrack = evaluateToolExecution({ mode, toolName: 'pwsh', args: { command: 'git rm -r --cached .codegraph' }, repo: f.repo, scratch: f.scratch });
    assert.equal(gitCgUntrack.allow, true);

    const cgCli = evaluateToolExecution({ mode, toolName: 'pwsh', args: { command: 'codegraph sync' }, repo: f.repo, scratch: f.scratch });
    assert.equal(cgCli.allow, true);
    assert.equal(cgCli.kind, 'codegraph-cli');

    const cgMcp = evaluateToolExecution({ mode, toolName: 'mcp__codegraph__codegraph_explore', repo: f.repo, scratch: f.scratch });
    assert.equal(cgMcp.allow, true);
  }
});

test('dsh-plugin reviewer e bloqueado em terminal e escrita', () => {
  const f = fixture();
  const resShell = evaluateToolExecution({ mode: 'DELIVER', role: 'reviewer', toolName: 'pwsh', args: { command: 'git status' }, repo: f.repo, scratch: f.scratch });
  assert.equal(resShell.allow, false);
  assert.match(resShell.reason, /Revisor somente-leitura/);

  const resWrite = evaluateToolExecution({ mode: 'DELIVER', role: 'reviewer', toolName: 'write', args: { file_path: 'a.txt' }, repo: f.repo, scratch: f.scratch });
  assert.equal(resWrite.allow, false);

  const resRead = evaluateToolExecution({ mode: 'DELIVER', role: 'reviewer', toolName: 'read', repo: f.repo, scratch: f.scratch });
  assert.equal(resRead.allow, true);
});

test('dsh-plugin montagem no contexto Cordis', () => {
  const handlers = {};
  const mockCtx = {
    on(event, handler) { handlers[event] = handler; },
    tools: { guard(fn) { handlers['tools.guard'] = fn; } },
    skills: { get(name) { return { name, content: '# Workflows skill' }; } }
  };
  const plugin = apply(mockCtx, { repo: root });
  assert.equal(plugin.name, 'workflows-guard');

  let reminder = '';
  handlers['agent/pre-step']({ sessionId: 's1', userText: '$workflows mode=DELIVER', injectReminder(r) { reminder = r; } });
  assert.equal(plugin.getSessionState('s1').mode, 'DELIVER');
  assert.match(reminder, /<skill_content name="workflows">/);

  let deniedReason = '';
  handlers['tools/pre-execute']({ sessionId: 's1', toolName: 'pwsh', args: { command: 'git reset --hard' }, cwd: root, deny(r) { deniedReason = r; } });
  assert.match(deniedReason, /Git destrutivo bloqueado/);

  assert.throws(() => handlers['tools.guard']('pwsh', { command: 'git reset --hard' }, { sessionId: 's1', cwd: root }), /RECUSADO/);
});

test('revisao objetiva sem notas numéricas e revisao de superficie paralela', () => {
  const f = fixture();
  init(f);
  const bookBefore = read(f.file);
  const currentSnap = snapshot(bookBefore);
  const surfaceProof = {
    reviewer: 'outro-agente-revisor',
    verdict: 'APROVADA',
    surfaceId: 'surface-docs',
    requestSha256: bookBefore.requestSha256,
    requirementsSha256: bookBefore.requirementsSha256,
    files: ['work.txt'],
    checkedRequirements: ['REQ-1'],
    blockers: [],
    snapshot: currentSnap
  };
  const surfaceEvidenceFile = path.join(f.scratch, 'surface-evidence.json');
  write(surfaceEvidenceFile, surfaceProof);

  ok(call('ledger', 'review-surface', '--file', f.file, '--evidence', surfaceEvidenceFile));
  const bookWithSurface = read(f.file);
  assert.equal(bookWithSurface.surfaceReviews?.length, 1);
  assert.equal(bookWithSurface.surfaceReviews[0].surfaceId, 'surface-docs');

  const finalProof = {
    reviewer: 'revisor-consolidado',
    verdict: 'APROVADA',
    requestSha256: bookBefore.requestSha256,
    requirementsSha256: bookBefore.requirementsSha256,
    checkedRequirements: [],
    consolidateSurfaces: true,
    blockers: [],
    snapshot: currentSnap
  };
  const finalEvidenceFile = path.join(f.scratch, 'final-evidence.json');
  write(finalEvidenceFile, finalProof);

  ok(call('ledger', 'review', '--file', f.file, '--evidence', finalEvidenceFile));
  const bookFinal = read(f.file);
  assert.equal(bookFinal.review.verdict, 'APROVADA');
  assert.deepEqual(bookFinal.review.checkedRequirements, ['REQ-1']);
});
