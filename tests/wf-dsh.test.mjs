import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { fixture, init, call, ok, refused, read, write, scripts } from './wf-helpers.mjs';
import { snapshot } from '../.agents/skills/workflows/scripts/state.mjs';

const pluginUrl = pathToFileURL(path.join(scripts, 'dsh-plugin.mjs')).href;
const pluginModule = await import(pluginUrl);
const { detectModeChange, evaluateToolExecution, apply, verifyGuardReady, inject } = pluginModule;

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test('dsh-plugin verificacao inicial e deteccao de modos', () => {
  assert.equal(verifyGuardReady(), true);
  assert.deepEqual(inject, ['tools', 'skills']);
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

test('dsh-plugin assinaturas reais Cordis (agent/pre-step, tools/pre-execute, tools.guard e ReflectService get)', async () => {
  const handlers = {};
  const services = {
    tools: { guard(fn) { handlers['tools.guard'] = fn; return () => {}; } },
    skills: {
      async get(name) {
        return { name, description: 'Workflows skill', provider: 'filesystem', source: 'user', content: '# Workflows skill contract' };
      }
    }
  };
  const cordisCtx = new Proxy({
    on(event, handler) { handlers[event] = handler; return () => {}; },
    get(serviceName) { return services[serviceName]; }
  }, {
    get(target, prop, receiver) {
      if (prop in target) return Reflect.get(target, prop, receiver);
      if (prop === 'tools' || prop === 'skills') throw new Error(`cannot get property "${String(prop)}" without inject`);
      return undefined;
    }
  });

  const plugin = apply(cordisCtx, { repo: root });
  assert.equal(plugin.name, 'workflows-guard');

  const agent = { id: 'agent-main', session: { header: { id: 's1', cwd: root } } };
  const userMessage = { id: 'msg-1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Inicie $workflows mode=DELIVER agora' }] };
  const preStepDecision = await handlers['agent/pre-step'](
    { agent, messages: [userMessage], turn: 1, step: 1 },
    async () => ({ kind: 'enter', messages: [userMessage], startsRequestSeries: true })
  );
  assert.equal(plugin.getSessionState('s1').mode, 'DELIVER');
  assert.equal(preStepDecision.kind, 'enter');
  assert.equal(preStepDecision.startsRequestSeries, true);
  assert.equal(preStepDecision.messages.length, 2);
  assert.match(preStepDecision.messages[1].content[0].text, /<skill_content name="workflows">/);

  let nextCalled = false;
  const deniedDecision = await handlers['tools/pre-execute'](
    { name: 'pwsh', arguments: { command: 'git reset --hard' }, agent },
    async () => { nextCalled = true; return { kind: 'allow' }; }
  );
  assert.equal(nextCalled, false);
  assert.equal(deniedDecision.kind, 'deny');
  assert.match(deniedDecision.reason, /RECUSADO:.*Git destrutivo bloqueado/);

  const allowedDecision = await handlers['tools/pre-execute'](
    { name: 'pwsh', arguments: { command: 'git status' }, agent },
    async () => { nextCalled = true; return { kind: 'allow' }; }
  );
  assert.equal(nextCalled, true);
  assert.equal(allowedDecision.kind, 'allow');

  const guardDenied = handlers['tools.guard']({ name: 'pwsh', arguments: { command: 'git reset --hard' }, agent });
  assert.equal(typeof guardDenied, 'string');
  assert.match(guardDenied, /RECUSADO:.*Git destrutivo bloqueado/);
  assert.equal(handlers['tools.guard']({ name: 'pwsh', arguments: { command: 'git status' }, agent }), undefined);

  const childAgent = { id: 'agent-child-1', session: { header: { id: 's-child-1', parentSession: 's1', cwd: root } } };
  assert.equal(plugin.getSessionState({ agent: childAgent }).mode, 'DELIVER');
  const sendMessageDecision = await handlers['tools/pre-execute'](
    { name: 'send_message', arguments: { agent_id: 'agent-child-1', message: 'Continue' }, agent },
    async () => ({ kind: 'allow' })
  );
  assert.equal(sendMessageDecision.kind, 'allow');

  const reviewerAgent = { id: 'agent-rev-1', session: { header: { id: 's-rev-1', parentSession: 's1', cwd: root } } };
  const revMsg = { id: 'msg-rev', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Atue como revisor independente somente-leitura desta superficie.' }] };
  await handlers['agent/pre-step']({ agent: reviewerAgent, messages: [revMsg], turn: 1, step: 1 }, async () => ({ kind: 'enter', messages: [revMsg] }));
  assert.equal(plugin.getSessionState('s-rev-1').role, 'reviewer');
  const revShellDenied = await handlers['tools/pre-execute']({ name: 'pwsh', arguments: { command: 'git status' }, agent: reviewerAgent }, async () => ({ kind: 'allow' }));
  assert.equal(revShellDenied.kind, 'deny');
  assert.match(revShellDenied.reason, /Revisor somente-leitura/);
});

test('dsh-plugin valida permissoes dos 9 modos + ALINHAMENTO (escrita, git, delegacao e bloqueios destrutivos)', () => {
  const f = fixture();
  const repoFile = path.join(f.repo, 'work.txt');
  const scratchFile = path.join(f.scratch, 'diag.txt');
  const allModes = ['ALINHAMENTO', 'BRAIN', 'RESEARCH.DEEP', 'REVIEW', 'BUG.INV', 'DELIVER', 'BUG.FIX', 'DEBUG', 'AUDIT.FIX', 'COMMIT'];
  const writeAllowedModes = new Set(['DELIVER', 'BUG.FIX', 'DEBUG', 'AUDIT.FIX']);
  const gitCommitAllowedModes = new Set(['DELIVER', 'BUG.FIX', 'DEBUG', 'AUDIT.FIX', 'COMMIT']);
  const subagentForbiddenModes = new Set(['ALINHAMENTO', 'BRAIN']);

  for (const mode of allModes) {
    assert.equal(evaluateToolExecution({ mode, toolName: 'write', args: { file_path: repoFile }, repo: f.repo, scratch: f.scratch }).allow, writeAllowedModes.has(mode));
    assert.equal(evaluateToolExecution({ mode, toolName: 'write', args: { file_path: scratchFile }, repo: f.repo, scratch: f.scratch }).allow, mode !== 'COMMIT');
    assert.equal(evaluateToolExecution({ mode, toolName: 'pwsh', args: { command: 'git commit -m "ok"' }, repo: f.repo, scratch: f.scratch }).allow, gitCommitAllowedModes.has(mode));
    assert.equal(evaluateToolExecution({ mode, toolName: 'subagent', args: { prompt: 'check' }, repo: f.repo, scratch: f.scratch }).allow, !subagentForbiddenModes.has(mode));
    assert.equal(evaluateToolExecution({ mode, toolName: 'send_message', args: { agent_id: 'a1', message: 'next' }, repo: f.repo, scratch: f.scratch }).allow, !subagentForbiddenModes.has(mode));
    assert.equal(evaluateToolExecution({ mode, toolName: 'pwsh', args: { command: 'git push origin main' }, repo: f.repo, scratch: f.scratch }).allow, false);
  }
});

test('integracao real no runtime do DeepSeek Harness instalado (Cordis, ToolRuntime, SkillRegistry, MCP CodeGraph e open-design)', { skip: !fs.existsSync('E:\\Users\\mathe\\AppData\\Local\\Programs\\DeepSeek Harness\\DeepSeek Harness.exe') }, async () => {
  const { spawnSync } = await import('node:child_process');
  const dshExe = 'E:\\Users\\mathe\\AppData\\Local\\Programs\\DeepSeek Harness\\DeepSeek Harness.exe';
  const script = `
    import assert from "node:assert/strict";
    import { boot, loadProfile } from "file:///E:/Users/mathe/AppData/Local/Programs/DeepSeek%20Harness/resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js";
    const anchor = "E:\\\\Users\\\\mathe\\\\AppData\\\\Local\\\\Programs\\\\DeepSeek Harness\\\\resources\\\\app.asar\\\\dsh\\\\node_modules\\\\@deepseek-ai\\\\dsh-app-boot\\\\package.json";
    const base = "file:///E:/Users/mathe/AppData/Local/Programs/DeepSeek%20Harness/resources/app.asar/dsh/package.json";
    const prof = loadProfile("dsh-test", "workflows", anchor);
    const allPatches = [...prof.layers[0].patches, ...prof.patches];
    const ctx = await boot("dsh-test", prof.dir + "\\\\cordis.yml", allPatches, undefined, base);
    try {
      const tools = ctx.get("tools"), skills = ctx.get("skills"), llm = ctx.get("llm"), sessions = ctx.get("sessions");
      assert.equal(tools.schemas().some(s => s.name === "mcp__codegraph__codegraph_explore"), true);
      assert.equal((await skills.get("workflows", { cwd: process.cwd() }))?.name, "workflows");
      const modelInfo = await llm.resolveModelInfo("open-design", "deepseek-v4.1-flash");
      assert.equal(modelInfo.name, "DeepSeek V4.1 Flash");
      assert.equal(Array.isArray(modelInfo.reasoning?.efforts) && modelInfo.reasoning.efforts.length >= 3, true);
      const signal = new AbortController().signal;
      const agent = { id: "a1", session: sessions.create("s-real-1", { meta: { cwd: process.cwd() } }), inbox: { nextStep: [] } };
      const blockedSubagent = await tools.execute({ id: "t1", name: "subagent", arguments: { prompt: "x" }, signal, agent });
      assert.equal(blockedSubagent.isError, true);
      assert.match(blockedSubagent.error.message, /RECUSADO: Modo ALINHAMENTO: subagentes e delegacao sao estritamente proibidos/);
      const userMsg = { id: "m1", role: "user", source: { kind: "user" }, content: [{ type: "text", text: "$workflows mode=BRAIN" }] };
      const stepRes = await ctx.waterfall("agent/pre-step", { agent, messages: [userMsg], turn: 1, step: 1, signal }, async () => ({ kind: "enter", messages: [userMsg] }));
      const wfSkillMsgs = stepRes.messages.filter(m => m?.source?.kind === "skill-invocation" && m?.source?.name === "workflows");
      assert.equal(wfSkillMsgs.length, 1);
      assert.match(wfSkillMsgs[0].content[0].text, /<skill_content name="workflows">/);
      const blockedBrainWrite = await tools.execute({ id: "t2", name: "write", arguments: { file_path: "README.md", content: "x" }, signal, agent });
      assert.equal(blockedBrainWrite.isError, true);
      assert.match(blockedBrainWrite.error.message, /RECUSADO: Modo BRAIN somente-leitura/);
      console.log("DSH_RUNTIME_OK");
    } finally {
      await ctx.fiber.dispose();
    }
  `;
  const res = spawnSync(dshExe, ['--input-type=module', '-'], {
    cwd: root, input: script, encoding: 'utf8', timeout: 25000, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
  });
  assert.equal(res.status, 0, `DSH runtime failed: ${res.stderr || res.stdout}`);
  assert.match(res.stdout, /DSH_RUNTIME_OK/);
});

test('revisao objetiva sem notas numéricas e revisao de superficie paralela', () => {
  const f = fixture();
  init(f);
  const bookBefore = read(f.file);
  const currentSnap = snapshot(bookBefore);
  const surfaceEvidenceFile = path.join(f.scratch, 'surface-evidence.json');
  write(surfaceEvidenceFile, {
    reviewer: 'outro-agente-revisor', verdict: 'APROVADA', surfaceId: 'surface-docs',
    requestSha256: bookBefore.requestSha256, requirementsSha256: bookBefore.requirementsSha256,
    files: ['work.txt'], checkedRequirements: ['REQ-1'], blockers: [], snapshot: currentSnap
  });
  ok(call('ledger', 'review-surface', '--file', f.file, '--evidence', surfaceEvidenceFile));
  assert.equal(read(f.file).surfaceReviews?.[0]?.surfaceId, 'surface-docs');

  const finalEvidenceFile = path.join(f.scratch, 'final-evidence.json');
  write(finalEvidenceFile, {
    reviewer: 'revisor-consolidado', verdict: 'APROVADA',
    requestSha256: bookBefore.requestSha256, requirementsSha256: bookBefore.requirementsSha256,
    checkedRequirements: [], consolidateSurfaces: true, blockers: [], snapshot: currentSnap
  });
  ok(call('ledger', 'review', '--file', f.file, '--evidence', finalEvidenceFile));
  const bookFinal = read(f.file);
  assert.equal(bookFinal.review.verdict, 'APROVADA');
  assert.deepEqual(bookFinal.review.checkedRequirements, ['REQ-1']);
});
