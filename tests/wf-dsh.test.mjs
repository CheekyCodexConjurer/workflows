import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { fixture, init, call, ok, refused, read, write, scripts } from './wf-helpers.mjs';
import { snapshot } from '../.agents/skills/workflows/scripts/state.mjs';

const pluginUrl = pathToFileURL(path.join(scripts, 'dsh-plugin.mjs')).href;
const pluginModule = await import(pluginUrl);
const { detectModeChange, evaluateToolExecution, apply, verifyGuardReady, inject, resolveRole, codegraphInvocation, activeBook } = pluginModule;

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

// The harness may live on any drive: the user profile is not where it is installed. Resolve it
// from the environment, the registry uninstall entry, then the usual per-user location, so the
// real-runtime test actually runs instead of silently looking like a pass.
function findDshRuntime() {
  const fromRegistry = () => {
    const keys = [
      'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
      'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
    ];
    for (const key of keys) {
      let out = '';
      try {
        out = spawnSync('reg.exe', ['query', key, '/s', '/f', 'DeepSeek Harness'], { encoding: 'utf8', windowsHide: true, timeout: 20000 }).stdout || '';
      } catch { continue; }
      for (const line of out.split(/\r?\n/)) {
        const match = /DisplayIcon\s+REG_SZ\s+(.+\.exe)/i.exec(line.trim());
        if (match && fs.existsSync(match[1].trim())) return match[1].trim();
      }
      for (const line of out.split(/\r?\n/)) {
        const match = /InstallLocation\s+REG_SZ\s+(.+)/i.exec(line.trim());
        if (!match) continue;
        const candidate = path.join(match[1].trim(), 'DeepSeek Harness.exe');
        if (fs.existsSync(candidate)) return candidate;
      }
    }
    return undefined;
  };
  // An explicit override is authoritative: a broken DSH_RUNTIME_EXE must be a loud absence, not
  // something silently papered over by rediscovering another install.
  if (process.env.DSH_RUNTIME_EXE) {
    const pinned = process.env.DSH_RUNTIME_EXE;
    return { exe: fs.existsSync(pinned) ? pinned : undefined, candidates: [pinned] };
  }
  const bases = [process.env.LOCALAPPDATA, process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean);
  const candidates = [
    ...bases.map(base => path.join(base, 'Programs', 'DeepSeek Harness', 'DeepSeek Harness.exe')),
    ...bases.map(base => path.join(base, 'DeepSeek Harness', 'DeepSeek Harness.exe')),
    path.join(os.homedir(), 'AppData', 'Local', 'Programs', 'DeepSeek Harness', 'DeepSeek Harness.exe')
  ].filter(Boolean);
  const found = candidates.find(candidate => fs.existsSync(candidate));
  if (found) return { exe: found, candidates };
  try {
    const reg = process.platform === 'win32' ? fromRegistry() : undefined;
    if (reg) return { exe: reg, candidates };
  } catch { /* registry lookup is best effort */ }
  return { exe: undefined, candidates };
}

test('integracao real no runtime do DeepSeek Harness instalado (Cordis, ToolRuntime, SkillRegistry, MCP CodeGraph e open-design)', async t => {
  const discovered = findDshRuntime();
  const dshExe = discovered.exe;
  // An absent runtime is a SKIP, never a silent pass: the runner counts it in `skipped` and the
  // reason names every path tried. WF_REQUIRE_DSH_RUNTIME=1 turns that absence into a failure.
  if (!dshExe) {
    assert.notEqual(process.env.WF_REQUIRE_DSH_RUNTIME, '1',
      `Runtime do DSH nao encontrado; testado: ${discovered.candidates.join(', ')}. Defina DSH_RUNTIME_EXE ou WF_REQUIRE_DSH_RUNTIME=0 para dispensar.`);
    t.skip(`runtime do DSH ausente em ${discovered.candidates.join(', ')}`);
    return;
  }
  // Paths inside the asar come from the discovered install, so a relocated harness works.
  // `app.asar` is an Electron-only virtual filesystem: plain Node cannot stat inside it, so only
  // the archive itself is checked here and the inner bootstrap is verified by the child process.
  const asarArchive = path.join(path.dirname(dshExe), 'resources', 'app.asar');
  assert.equal(fs.existsSync(asarArchive), true, `Arquivo app.asar ausente: ${asarArchive}`);
  const asarRoot = path.join(asarArchive, 'dsh');
  const bootEntry = path.join(asarRoot, 'node_modules', '@deepseek-ai', 'dsh-app-boot', 'lib', 'index.js');
  const asUrl = value => pathToFileURL(value).href;
  // The profile on disk names whatever the INSTALLER copied into the user profile, so booting it
  // as-is would validate that copy instead of the code being delivered. The guard entry is
  // therefore replaced by this checkout's plugin, and the session repo is a fixture with its own
  // pinned book, so task scope is proven on the real runtime for the exact file under test.
  const guardModule = path.join(scripts, 'dsh-plugin.mjs');
  assert.equal(fs.existsSync(guardModule), true, `Plugin sob teste ausente: ${guardModule}`);
  const f = fixture();
  init(f);
  const absentBook = path.join(os.tmpdir(), `wf-dsh-livro-ausente-${Date.now()}-${Math.floor(Math.random() * 1e9)}.json`);
  const script = `
    import assert from "node:assert/strict";
    import fs from "node:fs";
    import { boot, loadProfile } from ${JSON.stringify(asUrl(bootEntry))};
    const GUARD = ${JSON.stringify(guardModule.replaceAll('\\', '/'))};
    const BOOK = ${JSON.stringify(f.file)};
    const ABSENT = ${JSON.stringify(absentBook)};
    const REPO = ${JSON.stringify(f.repo)};
    const SCRATCH = ${JSON.stringify(f.scratch)};
    const anchor = ${JSON.stringify(path.join(asarRoot, 'node_modules', '@deepseek-ai', 'dsh-app-boot', 'package.json'))};
    const base = ${JSON.stringify(asUrl(path.join(asarRoot, 'package.json')))};
    assert.equal(fs.existsSync(GUARD), true, "plugin sob teste ausente: " + GUARD);
    // Boot one profile with the guard entry -- and only that entry -- replaced by the plugin under
    // test, carrying the given config. Nothing else of the profile is touched.
    const withGuard = async (name, config, body) => {
      const prof = loadProfile(name, "workflows", anchor);
      const kept = [];
      for (const patch of [...prof.layers[0].patches, ...prof.patches]) {
        if (!patch || !Array.isArray(patch.insert)) { kept.push(patch); continue; }
        const insert = patch.insert.filter(entry => entry.id !== "workflows-guard");
        if (insert.length) kept.push({ ...patch, insert });
      }
      kept.push({ insert: [{ id: "workflows-guard", name: GUARD, config }] });
      const ctx = await boot(name, prof.dir + "\\\\cordis.yml", kept, undefined, base);
      try { return await body(ctx); } finally { await ctx.fiber.dispose(); }
    };

    // 1. A configured book that cannot be read must fail closed. The reason quotes the exact path
    //    this test generated, which only the config of THIS boot can contain: it proves the runtime
    //    loaded the plugin this checkout points at, not the copy installed in the user profile.
    await withGuard("dsh-rt-closed", { enforced: true, repo: REPO, ledgerFile: ABSENT }, async ctx => {
      const sessions = ctx.get("sessions"), signal = new AbortController().signal;
      const agent = { id: "a-closed", session: sessions.create("s-closed", { meta: { cwd: REPO } }), inbox: { nextStep: [] } };
      const message = { id: "c0", role: "user", source: { kind: "user" }, content: [{ type: "text", text: "$workflows mode=BUG.FIX" }] };
      await ctx.waterfall("agent/pre-step", { agent, messages: [message], turn: 1, step: 1, signal }, async () => ({ kind: "enter", messages: [] }));
      const write = await ctx.get("tools").execute({ id: "c1", name: "write", arguments: { file_path: REPO + "\\\\work.txt", content: "x" }, signal, agent });
      assert.equal(write.isError, true, "escrita deveria falhar fechado sem livro: " + JSON.stringify(write).slice(0, 300));
      assert.match(write.error.message, /RECUSADO: Escopo por tarefa indisponivel: livro configurado ausente/);
      assert.equal(write.error.message.includes(ABSENT), true, "o runtime nao usou o config deste teste: " + write.error.message);
    });

    // 2. The real restrictions of the deliverable, exercised through Cordis and ToolRuntime.
    await withGuard("dsh-rt-scope", { enforced: true, repo: REPO, ledgerFile: BOOK }, async ctx => {
      const tools = ctx.get("tools"), skills = ctx.get("skills"), llm = ctx.get("llm"), sessions = ctx.get("sessions");
      assert.equal(tools.schemas().some(s => s.name === "mcp__codegraph__codegraph_explore"), true);
      assert.equal((await skills.get("workflows", { cwd: REPO }))?.name, "workflows");
      const modelInfo = await llm.resolveModelInfo("open-design", "deepseek-v4.1-flash");
      assert.equal(modelInfo.name, "DeepSeek V4.1 Flash");
      assert.equal(Array.isArray(modelInfo.reasoning?.efforts) && modelInfo.reasoning.efforts.length >= 3, true);
      const signal = new AbortController().signal;
      const agent = { id: "a-scope", session: sessions.create("s-scope", { meta: { cwd: REPO } }), inbox: { nextStep: [] } };
      const callTool = (id, name, args) => tools.execute({ id, name, arguments: args, signal, agent });
      const enterMode = (text, step) => {
        const message = { id: "m" + step, role: "user", source: { kind: "user" }, content: [{ type: "text", text }] };
        return ctx.waterfall("agent/pre-step", { agent, messages: [message], turn: step, step, signal }, async () => ({ kind: "enter", messages: [message] }));
      };
      const denied = await callTool("b0", "subagent", { prompt: "x" });
      assert.equal(denied.isError, true);
      assert.match(denied.error.message, /RECUSADO: Modo ALINHAMENTO: subagentes e delegacao sao estritamente proibidos/);
      // P1 escopo: o livro fixado fiscaliza a escrita no runtime real. A ordem importa: BRAIN e
      // permanente por contrato e ignora troca de modo, entao ele so entra no fim.
      const entered = await enterMode("$workflows mode=BUG.FIX", 1);
      const injected = entered.messages.filter(m => m?.source?.kind === "skill-invocation" && m?.source?.name === "workflows");
      assert.equal(injected.length, 1);
      assert.match(injected[0].content[0].text, /<skill_content name="workflows">/);
      const outside = await callTool("b1", "write", { file_path: REPO + "\\\\outro-modulo\\\\invasor.txt", content: "x" });
      assert.equal(outside.isError, true, "escrita fora do escopo deveria ser recusada: " + JSON.stringify(outside).slice(0, 300));
      assert.match(outside.error.message, /RECUSADO: Fora da tarefa: outro-modulo\\/invasor\\.txt/);
      // Escrita no scratch da tarefa nao e recusada pelo guard (o host pode ainda restringir).
      const scratchWrite = await callTool("b2", "write", { file_path: SCRATCH + "\\\\diag.txt", content: "x" });
      assert.equal(/^RECUSADO: /.test(scratchWrite.error?.message || ""), false,
        "escrita no scratch foi recusada pelo guard: " + (scratchWrite.error?.message || ""));
      // P1 codegraph: comando encadeado nao herda a autorizacao de preparo.
      const chained = await callTool("b3", "pwsh", { command: "codegraph sync; git reset --hard" });
      assert.equal(chained.isError, true);
      assert.match(chained.error.message, /RECUSADO: /);
      assert.equal(/codegraph-cli/.test(chained.error.message), false);
      // P2 papel: REVIEW trava o terminal; sair para um modo executor libera de novo.
      await enterMode("$workflows mode=REVIEW", 2);
      const inReview = await callTool("b4", "pwsh", { command: "git status" });
      assert.equal(inReview.isError, true);
      assert.match(inReview.error.message, /RECUSADO: Revisor somente-leitura/);
      await enterMode("$workflows mode=BUG.FIX", 3);
      const afterReview = await callTool("b5", "pwsh", { command: "git status" });
      assert.equal(/^RECUSADO: Revisor somente-leitura/.test(afterReview.error?.message || ""), false,
        "papel reviewer continuou ativo depois de sair de REVIEW: " + (afterReview.error?.message || ""));
      // BRAIN (permanente) por ultimo: injecao de skill e escrita recusada.
      await enterMode("$workflows mode=BRAIN", 4);
      const brainWrite = await callTool("b6", "write", { file_path: "README.md", content: "x" });
      assert.equal(brainWrite.isError, true);
      assert.match(brainWrite.error.message, /RECUSADO: Modo BRAIN somente-leitura/);
      console.log("DSH_RUNTIME_OK");
    });
  `;
  const res = spawnSync(dshExe, ['--input-type=module', '-'], {
    cwd: root, input: script, encoding: 'utf8', timeout: 60000, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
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

test('dsh-plugin P1: codegraph so passa literal; encadeado cai no guard de comandos', () => {
  const f = fixture();
  const chained = [
    'codegraph sync; git reset --hard',
    'codegraph sync && git reset --hard',
    'codegraph sync | Out-Null; git reset --hard',
    'codegraph init; git clean -fdx',
    'codegraph index && rm -rf src',
    'codegraph serve; git push origin main',
    'codegraph status & git checkout -- .',
    'codegraph sync;echo x',
    'codegraph sync $(rm -rf src)'
  ];
  for (const mode of ['BUG.FIX', 'DELIVER', 'REVIEW', 'BRAIN', 'ALINHAMENTO', 'COMMIT']) {
    for (const command of chained) {
      const res = evaluateToolExecution({ mode, toolName: 'pwsh', args: { command }, repo: f.repo, scratch: f.scratch });
      assert.equal(res.allow, false, `${mode} deveria recusar: ${command}`);
      assert.notEqual(res.kind, 'codegraph-cli', `${mode} nao pode herdar a autorizacao codegraph: ${command}`);
    }
  }

  const literalModes = ['ALINHAMENTO', 'BRAIN', 'RESEARCH.DEEP', 'REVIEW', 'BUG.INV', 'DELIVER', 'BUG.FIX', 'DEBUG', 'AUDIT.FIX', 'COMMIT'];
  for (const mode of literalModes) {
    for (const command of ['codegraph sync', 'codegraph init', 'codegraph status', 'codegraph index', 'codegraph serve']) {
      const res = evaluateToolExecution({ mode, toolName: 'pwsh', args: { command }, repo: f.repo, scratch: f.scratch });
      assert.equal(res.allow, true, `${mode} deveria permitir a forma literal: ${command} (${res.reason || ''})`);
      assert.equal(res.kind, 'codegraph-cli', `${mode} deveria classificar como codegraph-cli: ${command}`);
    }
  }

  assert.ok(codegraphInvocation(['codegraph', 'sync']));
  assert.equal(codegraphInvocation(['codegraph', 'sync;', 'git', 'reset', '--hard']), null);
  assert.equal(codegraphInvocation(['node', '-e', 'x']), null);
});

// These two shapes were real bypasses of the first fix, found by adversarial stress: a stray
// positional token survives shell parsing and a NUL is not in the shell set, so both reached
// the CodeGraph authorization carrying a second command. The invariant that matters is that
// neither inherits the PRE-AUTHORIZED `codegraph-cli` form; the composed ones are refused
// outright by the command guard's composition check.
test('dsh-plugin P1: contrabando por token posicional extra ou caractere de controle nao herda codegraph', () => {
  const f = fixture();
  // Real separators (`\n`, `\r`) and NUL are refused outright; a bare control character that no
  // shell treats as a separator (BEL) is only disqualified from the CodeGraph authorization.
  const refused = [
    'codegraph sync \u0000git reset --hard',
    'codegraph sync\ngit reset --hard',
    'codegraph sync\r\ngit reset --hard'
  ];
  const notAuthorized = [...refused, 'codegraph sync \u0007git reset --hard',
    'codegraph sync git reset --hard', 'codegraph index --force git clean -fdx'];
  for (const mode of ['BUG.FIX', 'DELIVER', 'BRAIN', 'ALINHAMENTO', 'REVIEW', 'COMMIT']) {
    for (const command of notAuthorized) {
      const res = evaluateToolExecution({ mode, toolName: 'pwsh', args: { command }, repo: f.repo, scratch: f.scratch });
      assert.notEqual(res.kind, 'codegraph-cli', `${mode} nao pode herdar codegraph: ${JSON.stringify(command)}`);
    }
    for (const command of refused) {
      const res = evaluateToolExecution({ mode, toolName: 'pwsh', args: { command }, repo: f.repo, scratch: f.scratch });
      assert.equal(res.allow, false, `${mode} deveria recusar comando composto: ${JSON.stringify(command)}`);
    }
  }
  // Flags are legitimate preparation and must stay authorized; only positionals disqualify it.
  for (const command of ['codegraph sync', 'codegraph index --force', 'codegraph init --yes', 'codegraph status --json', 'codegraph serve --mcp']) {
    const res = evaluateToolExecution({ mode: 'BRAIN', toolName: 'pwsh', args: { command }, repo: f.repo, scratch: f.scratch });
    assert.equal(res.kind, 'codegraph-cli', `flags nao podem desqualificar o preparo: ${command}`);
  }
  assert.equal(codegraphInvocation(['codegraph', 'sync', 'git', 'reset', '--hard']), null);
  assert.equal(codegraphInvocation(['codegraph', 'sync', '\u0000git']), null);
  assert.ok(codegraphInvocation(['codegraph', 'index', '--force']));
});

test('dsh-plugin P1: pasta protegida vale no caminho da ferramenta, nao so no terminal', () => {
  const f = fixture();
  init(f);
  const book = read(f.file);
  // `.git` is protected even without a `.workflows.json`; the extra path proves the project list
  // is honoured on the tool path too.
  const config = { present: false, protectedPaths: ['.git', '.local/protegido'], scratch: f.scratch };
  const targets = ['.git/hooks/pre-commit', '.git/config', '.local/protegido/invasor.txt'];
  for (const mode of ['BUG.FIX', 'DELIVER', 'BRAIN', 'ALINHAMENTO', 'REVIEW']) {
    for (const target of targets) {
      const res = evaluateToolExecution({ mode, toolName: 'write', args: { file_path: path.join(f.repo, target) }, repo: f.repo, scratch: f.scratch, config, book });
      assert.equal(res.allow, false, `${mode} deveria recusar pasta protegida: ${target}`);
      assert.match(res.reason, /pasta protegida|somente-leitura/);
    }
  }
  // Without a usable book the protected path was the fail-open case that was measured.
  for (const args of [{ file_path: path.join(f.repo, '.git/hooks/pre-commit') }, { path: path.join(f.repo, '.git/config') }]) {
    const res = evaluateToolExecution({ mode: 'BUG.FIX', toolName: 'edit', args, repo: f.repo, scratch: f.scratch, config });
    assert.equal(res.allow, false, `sem livro a pasta protegida continua protegida: ${JSON.stringify(args)}`);
    assert.match(res.reason, /pasta protegida/);
  }
});

test('dsh-plugin P1: alvo de escrita com link/junction vira recusa com motivo, nao excecao', () => {
  const f = fixture();
  init(f);
  const book = read(f.file);
  const linked = path.join(f.root, 'link-scratch');
  let created = false;
  try { fs.symlinkSync(f.scratch, linked, 'junction'); created = true; } catch { /* sem privilegio: nada a provar aqui */ }
  if (!created) return;
  const res = evaluateToolExecution({ mode: 'BUG.FIX', toolName: 'write', args: { file_path: path.join(linked, 'diag.txt') }, repo: f.repo, scratch: f.scratch, book });
  assert.equal(res.allow, false);
  assert.match(res.reason, /Alvo de escrita recusado/);
});

test('dsh-plugin P2: livro sem data utilizavel nao vence a escolha do livro ativo', () => {
  const f = fixture();
  init(f);
  const book = read(f.file);
  const dir = path.join(f.repo, '.local', 'workflows');
  fs.mkdirSync(dir, { recursive: true });
  const dated = path.join(dir, 'com-data.json');
  write(dated, { ...book, updatedAt: '2020-01-01T00:00:00.000Z' });
  write(path.join(dir, 'sem-data.json'), { ...book, updatedAt: undefined });
  write(path.join(dir, 'data-booleana.json'), { ...book, updatedAt: true });
  const found = activeBook(f.repo);
  assert.equal(found.file, dated, 'livro sem data ISO nao pode vencer um livro datado');
  assert.ok(found.book.scope.includes('work.txt'));
});

test('dsh-plugin P2: ferramentas de escrita do runtime entram no conjunto de escrita', () => {
  const f = fixture();
  init(f);
  const book = read(f.file);
  const inScope = evaluateToolExecution({ mode: 'BUG.FIX', toolName: 'str_replace_editor', args: { path: path.join(f.repo, 'work.txt') }, repo: f.repo, scratch: f.scratch, book });
  assert.equal(inScope.allow, true);
  const outScope = evaluateToolExecution({ mode: 'BUG.FIX', toolName: 'str_replace_editor', args: { path: path.join(f.repo, 'outro-modulo', 'invasor.txt') }, repo: f.repo, scratch: f.scratch, book });
  assert.equal(outScope.allow, false);
  assert.match(outScope.reason, /Fora da tarefa/);
  for (const mode of ['BRAIN', 'ALINHAMENTO']) {
    const res = evaluateToolExecution({ mode, toolName: 'str_replace_editor', args: { path: path.join(f.repo, 'work.txt') }, repo: f.repo, scratch: f.scratch, book });
    assert.equal(res.allow, false, `${mode} nao pode escrever com str_replace_editor`);
  }
  assert.equal(evaluateToolExecution({ mode: 'BUG.FIX', role: 'reviewer', toolName: 'str_replace_editor', args: { path: path.join(f.repo, 'work.txt') }, repo: f.repo, scratch: f.scratch, book }).allow, false);
});

test('dsh-plugin P0: command e argv juntos sao ambiguos e nao validam nada', () => {
  const f = fixture();
  init(f);
  const book = read(f.file);
  const base = { mode: 'BUG.FIX', toolName: 'pwsh', repo: f.repo, scratch: f.scratch, book };
  // The host runs `command`; validating `argv` instead validated nothing. Measured bypass:
  // { command: 'git reset --hard', argv: ['codegraph', 'sync'] } was allowed as codegraph-cli.
  const ambiguous = [
    { command: 'git reset --hard', argv: ['codegraph', 'sync'] },
    { command: 'codegraph sync; git reset --hard', argv: ['codegraph', 'sync'] },
    { command: 'codegraph sync', argv: ['git', 'reset', '--hard'] },
    { command: 'Set-Content outro-modulo/invasor.txt -Value x', argv: ['Get-Date'] },
    { command: 'git status', cmd: 'git clean -fdx' },
    { command: 'git status', script: 'git reset --hard' }
  ];
  for (const args of ambiguous) {
    const res = evaluateToolExecution({ ...base, args });
    assert.equal(res.allow, false, `forma ambigua deveria ser recusada: ${JSON.stringify(args)}`);
    assert.match(res.reason, /Comando ambiguo/);
    assert.notEqual(res.kind, 'codegraph-cli');
  }
  // One shape alone keeps working exactly as before.
  assert.equal(evaluateToolExecution({ ...base, args: { command: 'codegraph sync' } }).kind, 'codegraph-cli');
  assert.equal(evaluateToolExecution({ ...base, args: { argv: ['codegraph', 'sync'] } }).kind, 'codegraph-cli');
  assert.equal(evaluateToolExecution({ ...base, args: { command: 'git status' } }).allow, true);
  // An empty argv is absence, not a second shape; a field present without literal text is refused
  // rather than ignored, because ignoring it is how the executed command escapes validation.
  assert.equal(evaluateToolExecution({ ...base, args: { command: 'git status', argv: [] } }).allow, true);
  for (const args of [{ command: { toString: () => 'codegraph sync' } }, { command: 7 }, { command: '   ' }, { command: 'git status', script: 5 }]) {
    const res = evaluateToolExecution({ ...base, args });
    assert.equal(res.allow, false, `comando sem texto literal deveria ser recusado: ${JSON.stringify(args)}`);
    assert.match(res.reason, /Comando invalido/);
  }
});


test('dsh-plugin P1: escopo por tarefa e fiscalizado com livro resolvido e falha fechado sem livro utilizavel', () => {
  const f = fixture();
  init(f);
  const book = read(f.file);

  const inScope = evaluateToolExecution({ mode: 'BUG.FIX', toolName: 'write', args: { file_path: path.join(f.repo, 'work.txt') }, repo: f.repo, scratch: f.scratch, book });
  assert.equal(inScope.allow, true);

  const outScope = evaluateToolExecution({ mode: 'BUG.FIX', toolName: 'write', args: { file_path: path.join(f.repo, 'outro-modulo', 'invasor.txt') }, repo: f.repo, scratch: f.scratch, book });
  assert.equal(outScope.allow, false);
  assert.match(outScope.reason, /Fora da tarefa/);

  const scratchWrite = evaluateToolExecution({ mode: 'BUG.FIX', toolName: 'write', args: { file_path: path.join(f.scratch, 'diag.txt') }, repo: f.repo, scratch: f.scratch, book });
  assert.equal(scratchWrite.allow, true);

  // A write whose target cannot be read is not checkable against the scope, so it fails closed
  // instead of slipping through the `book.scope` check.
  for (const args of [{}, { file_path: '' }, { path: 0 }]) {
    const noTarget = evaluateToolExecution({ mode: 'BUG.FIX', toolName: 'write', args, repo: f.repo, scratch: f.scratch, book });
    assert.equal(noTarget.allow, false, `escrita sem caminho conferivel deveria ser recusada: ${JSON.stringify(args)}`);
    assert.match(noTarget.reason, /sem caminho conferivel/);
  }

  for (const mode of ['BUG.FIX', 'DELIVER', 'DEBUG', 'AUDIT.FIX']) {
    const bookError = `livro configurado ausente: ${path.join(f.root, 'ausente.json')}`;
    const writeFail = evaluateToolExecution({ mode, toolName: 'write', args: { file_path: path.join(f.repo, 'work.txt') }, repo: f.repo, scratch: f.scratch, bookError });
    assert.equal(writeFail.allow, false);
    assert.match(writeFail.reason, /Escopo por tarefa indisponivel/);

    const shellFail = evaluateToolExecution({ mode, toolName: 'pwsh', args: { command: 'git status' }, repo: f.repo, scratch: f.scratch, bookError });
    assert.equal(shellFail.allow, false);
    assert.match(shellFail.reason, /Escopo por tarefa indisponivel/);

    const readOnly = evaluateToolExecution({ mode, toolName: 'read', args: { file_path: path.join(f.repo, 'work.txt') }, repo: f.repo, scratch: f.scratch, bookError });
    assert.equal(readOnly.allow, true);
  }

  const pinned = activeBook(f.repo, f.file);
  assert.ok(pinned.book);
  assert.equal(pinned.file, f.file);
  assert.ok(pinned.book.scope.includes('work.txt'));

  const missing = activeBook(f.repo, path.join(f.root, 'inexistente.json'));
  assert.equal(typeof missing.error, 'string');
  assert.ok(missing.error.length > 0);

  // The fixture has no `.local/workflows`, so without a pin no book governs the session yet:
  // the implementation returns {} (no error) instead of inventing one.
  assert.deepEqual(activeBook(f.repo), {});

  const activeDir = path.join(f.repo, '.local', 'workflows');
  fs.mkdirSync(activeDir, { recursive: true });
  const activeFile = path.join(activeDir, 'active.json');
  write(activeFile, { ...book, updatedAt: '2030-01-01T00:00:00.000Z' });
  const discovered = activeBook(f.repo);
  assert.ok(discovered.book);
  assert.equal(discovered.file, activeFile);
  assert.ok(discovered.book.scope.includes('work.txt'));

  const foreign = fixture();
  fs.mkdirSync(path.join(foreign.repo, '.local', 'workflows'), { recursive: true });
  write(path.join(foreign.repo, '.local', 'workflows', 'foreign.json'), { ...book, repo: foreign.repo, updatedAt: '2040-01-01T00:00:00.000Z' });
  assert.equal(activeBook(foreign.repo).file, path.join(foreign.repo, '.local', 'workflows', 'foreign.json'));
  assert.equal(activeBook(f.repo).file, activeFile);
});

test('dsh-plugin P2: sair de REVIEW limpa o papel reviewer e nao trava o modo executor', async () => {
  const f = fixture();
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
  const plugin = apply(cordisCtx, { repo: f.repo });
  const agent = { id: 'agent-main', session: { header: { id: 's1', cwd: f.repo } } };
  let messageSeq = 0;
  const userMessage = text => ({ id: `msg-${++messageSeq}`, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] });

  const reviewMessage = userMessage('$workflows mode=REVIEW');
  await handlers['agent/pre-step']({ agent, messages: [reviewMessage], turn: 1, step: 1 }, async () => ({ kind: 'enter', messages: [reviewMessage] }));
  assert.equal(plugin.getSessionState('s1').mode, 'REVIEW');
  assert.equal(plugin.getSessionState('s1').role, 'reviewer');
  const reviewShell = await handlers['tools/pre-execute']({ name: 'pwsh', arguments: { command: 'git status' }, agent }, async () => ({ kind: 'allow' }));
  assert.equal(reviewShell.kind, 'deny');
  assert.match(reviewShell.reason, /Revisor somente-leitura/);
  const fixMessage = userMessage('$workflows mode=BUG.FIX');
  await handlers['agent/pre-step']({ agent, messages: [fixMessage], turn: 1, step: 2 }, async () => ({ kind: 'enter', messages: [fixMessage] }));
  assert.equal(plugin.getSessionState('s1').mode, 'BUG.FIX');
  assert.equal(plugin.getSessionState('s1').role, 'executor');
  const executorWrite = await handlers['tools/pre-execute']({ name: 'write', arguments: { file_path: path.join(f.repo, 'work.txt'), content: 'x' }, agent }, async () => ({ kind: 'allow' }));
  assert.equal(executorWrite.kind, 'allow');
  const executorShell = await handlers['tools/pre-execute']({ name: 'pwsh', arguments: { command: 'git status' }, agent }, async () => ({ kind: 'allow' }));
  assert.equal(executorShell.kind, 'allow');

  // A deliberately designated reviewer stays read-only in every mode...
  assert.equal(resolveRole('REVIEW', 'reviewer'), 'reviewer');
  assert.equal(resolveRole('BUG.FIX', 'reviewer'), 'reviewer');
  for (const mode of ['ALINHAMENTO', 'BRAIN', 'RESEARCH.DEEP', 'REVIEW', 'BUG.INV', 'DELIVER', 'BUG.FIX', 'DEBUG', 'AUDIT.FIX', 'COMMIT']) {
    assert.equal(resolveRole(mode, 'reviewer', 'designated'), 'reviewer', `${mode} deve preservar o revisor designado`);
  }
  // ...but the role REVIEW itself implied belongs to the review activity: it survives only while
  // REVIEW is the active mode. Keeping it in COMMIT, RESEARCH.DEEP or BUG.INV would leave terminal,
  // delegation and run_code locked with no way back.
  assert.equal(resolveRole('REVIEW', 'reviewer', 'mode'), 'reviewer');
  for (const mode of ['ALINHAMENTO', 'BRAIN', 'RESEARCH.DEEP', 'BUG.INV', 'COMMIT', 'DELIVER', 'BUG.FIX', 'DEBUG', 'AUDIT.FIX']) {
    assert.equal(resolveRole(mode, 'reviewer', 'mode'), 'executor', `${mode} deve limpar o papel implicado por REVIEW`);
  }
  assert.equal(resolveRole('executor', 'executor', 'mode'), 'executor');

  // Measured through the handlers: REVIEW -> COMMIT must not leave the terminal refused, because
  // COMMIT is git-only work that cannot be done without it.
  const committer = { id: 'agent-commit', session: { header: { id: 's-commit', cwd: f.repo } } };
  await handlers['agent/pre-step']({ agent: committer, messages: [userMessage('$workflows mode=REVIEW')], turn: 1, step: 1 }, async () => ({ kind: 'enter', messages: [] }));
  await handlers['agent/pre-step']({ agent: committer, messages: [userMessage('$workflows mode=COMMIT')], turn: 1, step: 2 }, async () => ({ kind: 'enter', messages: [] }));
  assert.equal(plugin.getSessionState('s-commit').mode, 'COMMIT');
  assert.equal(plugin.getSessionState('s-commit').role, 'executor');
  const commitShell = await handlers['tools/pre-execute']({ name: 'pwsh', arguments: { command: 'git status' }, agent: committer }, async () => ({ kind: 'allow' }));
  assert.equal(commitShell.kind, 'allow', 'COMMIT depois de REVIEW precisa do terminal liberado');

  const reviewerAgent = { id: 'agent-rev-1', session: { header: { id: 's-rev-1', cwd: f.repo } } };
  const reviewerMessage = userMessage('Atue como revisor independente somente-leitura. $workflows mode=REVIEW');
  await handlers['agent/pre-step']({ agent: reviewerAgent, messages: [reviewerMessage], turn: 1, step: 1 }, async () => ({ kind: 'enter', messages: [reviewerMessage] }));
  assert.equal(plugin.getSessionState('s-rev-1').mode, 'REVIEW');
  assert.equal(plugin.getSessionState('s-rev-1').role, 'reviewer');
  const reviewerShell = await handlers['tools/pre-execute']({ name: 'pwsh', arguments: { command: 'git status' }, agent: reviewerAgent }, async () => ({ kind: 'allow' }));
  assert.equal(reviewerShell.kind, 'deny');
  assert.match(reviewerShell.reason, /Revisor somente-leitura/);

  // A session that ran REVIEW and then moved to an executor mode must keep a carrier that
  // explicitly designates the reviewer role read-only: only the MODE-implied role is cleared,
  // never a caller's explicit designation.
  const designated = { id: 'agent-rev-2', session: { header: { id: 's-rev-2', cwd: f.repo } } };
  await handlers['agent/pre-step']({ agent: designated, messages: [userMessage('$workflows mode=REVIEW')], turn: 1, step: 1 }, async () => ({ kind: 'enter', messages: [] }));
  await handlers['agent/pre-step']({ agent: designated, messages: [userMessage('$workflows mode=BUG.FIX')], turn: 1, step: 2 }, async () => ({ kind: 'enter', messages: [] }));
  assert.equal(plugin.getSessionState('s-rev-2').role, 'executor');
  const explicitReviewer = await handlers['tools/pre-execute'](
    { name: 'pwsh', arguments: { command: 'git status' }, agent: designated, role: 'reviewer' },
    async () => ({ kind: 'allow' })
  );
  assert.equal(explicitReviewer.kind, 'deny', 'revisor designado explicitamente deve continuar somente-leitura');
  assert.match(explicitReviewer.reason, /Revisor somente-leitura/);
  const reviewerAgentRole = await handlers['tools/pre-execute'](
    { name: 'write', arguments: { file_path: path.join(f.repo, 'work.txt') }, agent: { id: 'a-r', role: 'reviewer', session: { header: { id: 's-rev-3', cwd: f.repo } } } },
    async () => ({ kind: 'allow' })
  );
  assert.equal(reviewerAgentRole.kind, 'deny', 'agent.role=reviewer deve continuar somente-leitura');

  // The designation is sticky, so a user message must be able to release it: without an escape a
  // quoted phrase tripping the pattern would lock writing and the terminal for good. While REVIEW
  // is the active mode the reviewer role is implied by the mode itself, so the release is only
  // observable once the session leaves REVIEW.
  const released = { id: 'agent-rev-3', session: { header: { id: 's-rev-4', cwd: f.repo } } };
  await handlers['agent/pre-step']({ agent: released, messages: [userMessage('Atue como revisor somente-leitura. $workflows mode=REVIEW')], turn: 1, step: 1 }, async () => ({ kind: 'enter', messages: [] }));
  assert.equal(plugin.getSessionState('s-rev-4').role, 'reviewer');
  await handlers['agent/pre-step']({ agent: released, messages: [userMessage('role=executor, mas siga em REVIEW')], turn: 1, step: 2 }, async () => ({ kind: 'enter', messages: [] }));
  assert.equal(plugin.getSessionState('s-rev-4').role, 'reviewer', 'REVIEW continua implicando o papel');
  await handlers['agent/pre-step']({ agent: released, messages: [userMessage('role=executor $workflows mode=BUG.FIX')], turn: 1, step: 3 }, async () => ({ kind: 'enter', messages: [] }));
  assert.equal(plugin.getSessionState('s-rev-4').role, 'executor', 'role=executor do usuario precisa liberar a designacao');
  const afterRelease = await handlers['tools/pre-execute']({ name: 'pwsh', arguments: { command: 'git status' }, agent: released }, async () => ({ kind: 'allow' }));
  assert.equal(afterRelease.kind, 'allow');
});

test('dsh-plugin nao usa APIs inexistentes do Cordis (sem exec.deny e sem injectReminder)', async () => {
  const source = fs.readFileSync(path.join(scripts, 'dsh-plugin.mjs'), 'utf8');
  assert.doesNotMatch(source, /exec\??\.deny\s*\(/);
  assert.equal(source.includes('injectReminder'), false);

  const f = fixture();
  init(f);
  const handlers = {};
  const services = {
    tools: { guard(fn) { handlers['tools.guard'] = fn; return () => {}; } },
    skills: { async get(name) { return { name, content: '# Workflows skill contract' }; } }
  };
  const cordisCtx = new Proxy({
    on(event, handler) { handlers[event] = handler; return () => {}; },
    get(serviceName) { return services[serviceName]; }
  }, {
    get(target, prop, receiver) {
      if (prop in target) return Reflect.get(target, prop, receiver);
      return undefined;
    }
  });
  apply(cordisCtx, { repo: f.repo });
  const agent = { id: 'agent-main', session: { header: { id: 's1', cwd: f.repo } } };

  const hostile = { name: 'pwsh', arguments: { command: 'git reset --hard' }, agent };
  assert.equal(typeof hostile.deny, 'undefined');
  let nextCalled = false;
  const decision = await handlers['tools/pre-execute'](hostile, async () => { nextCalled = true; return { kind: 'allow' }; });
  assert.equal(nextCalled, false);
  assert.equal(decision.kind, 'deny');
  // Deny by RETURNING the decision: the exec record has no deny() method. The exact reason is
  // the guard's own text, so assert it is a guard refusal rather than one specific phrasing.
  assert.match(decision.reason, /^RECUSADO: /);

  const guardDenied = handlers['tools.guard']({ name: 'pwsh', arguments: { command: 'git reset --hard' }, agent });
  assert.equal(typeof guardDenied, 'string');
  assert.match(guardDenied, /^RECUSADO: /);
  assert.equal(handlers['tools.guard']({ name: 'pwsh', arguments: { command: 'git status' }, agent }), undefined);
});
