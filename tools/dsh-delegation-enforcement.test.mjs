import test from "node:test";
import assert from "node:assert/strict";
import {
  name,
  CLOSED_SET_REASONS,
  WORKFLOWS_MODES,
  DEFAULT_WORKER_PROVIDERS,
  shouldUseWorkerPool,
  selectWorkerRoute,
  isRuleFilePath,
  parseTopologyReceipts,
  detectWorkflowsContext,
  inspectWorkflow,
  getEnforcementState,
  apply,
} from "../plugins/dsh-delegation-enforcement/index.mjs";
// Namespace import on purpose: the cooldown window helpers are asserted when
// present, but a missing optional export must never break this whole file.
import * as enforcement from "../plugins/dsh-delegation-enforcement/index.mjs";

function createMockCtx(overrides = {}) {
  const listeners = new Map();
  const services = new Map();

  if (overrides.subagents) {
    services.set("subagents", overrides.subagents);
  }
  if (overrides.agents) {
    services.set("agents", overrides.agents);
  }

  return {
    listeners,
    services,
    ...(overrides.sessionProjections
      ? { sessionProjections: overrides.sessionProjections }
      : {}),
    on(eventName, handler) {
      if (!listeners.has(eventName)) {
        listeners.set(eventName, []);
      }
      listeners.get(eventName).push(handler);
      return () => {
        const arr = listeners.get(eventName) || [];
        const idx = arr.indexOf(handler);
        if (idx >= 0) arr.splice(idx, 1);
      };
    },
    get(serviceName) {
      return services.get(serviceName);
    },
    async emit(eventName, payload, next) {
      const arr = listeners.get(eventName) || [];
      let lastResult;
      for (const fn of arr) {
        lastResult = await fn(payload, next);
      }
      return lastResult;
    },
  };
}

test("1. Eligibility detection: parses $workflows headers, delegation headers, coordinator/multi-front cues, and depth=0..4 roles", () => {
  assert.equal(name, "dsh-delegation-enforcement");
  assert.deepEqual(CLOSED_SET_REASONS, [
    "unica",
    "dependente",
    "escrita_compartilhada",
    "sequenciada",
    "capacidade",
    "limite_profundidade",
    "instrucao_usuario",
  ]);
  assert.equal(CLOSED_SET_REASONS.includes("budget=0"), false);
  assert.deepEqual(WORKFLOWS_MODES, [
    "PLANNING",
    "DELIVER",
    "DEBUG",
    "RESEARCH",
  ]);

  const rootCtx = detectWorkflowsContext([
    {
      role: "user",
      content:
        "$workflows mode=DELIVER\nImplement two independent fronts:\n- Front 1: parser\n- Front 2: validator",
    },
  ]);
  assert.equal(rootCtx.mode, "DELIVER");
  assert.equal(rootCtx.depth, 0);
  assert.equal(rootCtx.isWorkflows, true);
  assert.equal(rootCtx.isMultiFront, true);
  assert.equal(rootCtx.isCoordinator, true);
  assert.equal(rootCtx.readOnly, false);
  assert.equal(rootCtx.role, "principal");

  const depth1Ctx = detectWorkflowsContext(
    "mode=DELIVER depth=1\nRole: Stage Coordinator for multiple independent fronts (frentes=core,tests)"
  );
  assert.equal(depth1Ctx.mode, "DELIVER");
  assert.equal(depth1Ctx.depth, 1);
  assert.equal(depth1Ctx.hasDelegationHeader, true);
  assert.equal(depth1Ctx.isWorkflows, true);
  assert.equal(depth1Ctx.isMultiFront, true);
  assert.equal(depth1Ctx.isCoordinator, true);
  assert.equal(depth1Ctx.role, "coordinator");

  const depth2ExecCtx = detectWorkflowsContext(
    "mode=DELIVER depth=2\nRole: Executor for Front plugin_core_and_tests"
  );
  assert.equal(depth2ExecCtx.mode, "DELIVER");
  assert.equal(depth2ExecCtx.depth, 2);
  assert.equal(depth2ExecCtx.hasDelegationHeader, true);
  assert.equal(depth2ExecCtx.isMultiFront, false);
  assert.equal(depth2ExecCtx.isCoordinator, false);
  assert.equal(depth2ExecCtx.role, "executor");

  const depth4Ctx = detectWorkflowsContext(
    "mode=DEBUG depth=4\nRole: Terminal Executor"
  );
  assert.equal(depth4Ctx.mode, "DEBUG");
  assert.equal(depth4Ctx.depth, 4);
  assert.equal(depth4Ctx.hasDelegationHeader, true);
  assert.equal(depth4Ctx.isCoordinator, false);
  assert.equal(depth4Ctx.role, "terminal_executor");

  // Legacy headers that still carry budget fields keep matching; no budget state is kept.
  const legacyBudgetCtx = detectWorkflowsContext(
    "mode=DELIVER depth=1 budget=3 extra_budget=2\nRole: Executor for Front legacy_budget"
  );
  assert.equal(legacyBudgetCtx.depth, 1);
  assert.equal(legacyBudgetCtx.hasDelegationHeader, true);
  assert.equal(legacyBudgetCtx.role, "executor");
  assert.equal("budget" in legacyBudgetCtx, false);
  assert.equal("extraBudget" in legacyBudgetCtx, false);
});

test("2. Actual runtime delegation tracking: subagent/start, subagent/end, active children, peakConcurrency, and maxObservedSubtreeDepth up to depth=4", async () => {
  const ctx = createMockCtx();
  apply(ctx);
  const state = getEnforcementState(ctx);

  await ctx.emit("agent/created", {
    agent: {
      id: "root-0",
      depth: 0,
      session: {
        header: { delegationDepth: 0 },
        messages: [{ role: "user", content: "$workflows mode=DELIVER" }],
      },
    },
  });

  // Root spawns two depth=1 children concurrently
  await ctx.emit("subagent/start", {
    runId: "run-1a",
    parentId: "root-0",
    childId: "coord-1a",
    depth: 1,
    provider: "deepseek",
  });
  await ctx.emit("subagent/start", {
    runId: "run-1b",
    parentId: "root-0",
    childId: "coord-1b",
    depth: 1,
    provider: "agy",
    model: "gemini-4-argon-high",
  });

  assert.equal(state.activeSubagentCount, 2);
  assert.equal(state.peakConcurrency, 2);
  assert.equal(state.activeChildIdsByParent.get("root-0").size, 2);

  // Depth 1 -> Depth 2 -> Depth 3 -> Depth 4 chain
  await ctx.emit("subagent/start", {
    runId: "run-2",
    parentId: "coord-1a",
    childId: "exec-2",
    depth: 2,
  });
  await ctx.emit("subagent/start", {
    runId: "run-3",
    parentId: "exec-2",
    childId: "exec-3",
    depth: 3,
  });
  await ctx.emit("subagent/start", {
    runId: "run-4",
    parentId: "exec-3",
    childId: "term-4",
    depth: 4,
  });

  assert.equal(state.activeSubagentCount, 5);
  assert.equal(state.peakConcurrency, 5);
  assert.equal(state.agents.get("root-0").actualDispatchedInStage, 2);
  assert.equal(state.agents.get("root-0").maxObservedSubtreeDepth, 4);
  assert.equal(state.agents.get("coord-1a").maxObservedSubtreeDepth, 4);
  assert.equal(state.agents.get("exec-3").maxObservedSubtreeDepth, 4);

  // End all children
  for (const childId of ["term-4", "exec-3", "exec-2", "coord-1b", "coord-1a"]) {
    await ctx.emit("subagent/end", {
      childId,
      stopReason: "completed",
    });
  }

  assert.equal(state.activeSubagentCount, 0);
  assert.equal(state.peakConcurrency, 5);
  assert.equal(state.activeChildIdsByParent.get("root-0").size, 0);
  assert.equal(
    state.delegations.every((d) => d.status === "completed"),
    true
  );
});

test("3. Coordinator vs terminal executor distinction: depth=0..3 multi-front coordinators enforced, depth=4 and atomic single-front tasks exempted", async () => {
  const ctx = createMockCtx();
  apply(ctx);
  const state = getEnforcementState(ctx);

  // Case A: depth=4 terminal executor completes without delegation -> NOT steered
  const termSteers = [];
  const termAgent = {
    id: "term-agent-4",
    depth: 4,
    session: {
      header: { delegationDepth: 4 },
      messages: [
        {
          role: "user",
          content:
            "mode=DELIVER depth=4\nRole: Terminal Executor",
        },
      ],
    },
    steer(payload) {
      termSteers.push(payload);
    },
  };

  await ctx.emit("agent/created", { agent: termAgent });
  await ctx.emit("agent/pre-step", { agent: termAgent, step: 0 });
  await ctx.emit("agent/turn-stopping", {
    agent: termAgent,
    turn: {
      text: "topologia etapa=2 frentes=leaf paralelas=1 despachados=0 profundidade=4 nao_divididas=leaf:limite_profundidade",
    },
  });
  assert.equal(termSteers.length, 0);

  // Case B: depth=2 single-front executor with valid closed-set reason -> NOT steered
  const singleSteers = [];
  const singleAgent = {
    id: "single-agent-2",
    depth: 2,
    session: {
      header: { delegationDepth: 2 },
      messages: [
        {
          role: "user",
          content:
            "mode=DELIVER depth=2\nRole: Executor for Front plugin_core_and_tests",
        },
      ],
    },
    steer(payload) {
      singleSteers.push(payload);
    },
  };

  await ctx.emit("agent/created", { agent: singleAgent });
  await ctx.emit("agent/pre-step", { agent: singleAgent, step: 0 });
  await ctx.emit("agent/turn-stopping", {
    agent: singleAgent,
    turn: {
      text: "topologia etapa=2 frentes=plugin_core_and_tests paralelas=1 despachados=0 profundidade=2 nao_divididas=plugin_core_and_tests:escrita_compartilhada",
    },
  });
  assert.equal(singleSteers.length, 0);

  // Case C: depth=1 multi-front coordinator with 0 delegations -> STEERED
  const coordSteers = [];
  const coordAgent = {
    id: "coord-agent-1",
    depth: 1,
    session: {
      header: { delegationDepth: 1 },
      messages: [
        {
          role: "user",
          content:
            "mode=DELIVER depth=1\nRole: Mission Coordinator for multiple independent fronts:\n- Front 1: rules\n- Front 2: plugin",
        },
      ],
    },
    steer(payload) {
      coordSteers.push(payload);
    },
  };

  await ctx.emit("agent/created", { agent: coordAgent });
  await ctx.emit("agent/pre-step", { agent: coordAgent, step: 0 });
  await ctx.emit("agent/turn-stopping", {
    agent: coordAgent,
    turn: {
      text: "I did everything myself without delegating.",
    },
  });
  assert.equal(coordSteers.length, 1);
  assert.equal(coordSteers[0].source.code, "OMITTED_MANDATORY_DELEGATION");
  assert.equal(state.steers.length, 1);
});

test("4. Fabricated despachados detection: catches receipt claiming despachados > actual runtime subagent/start count", async () => {
  const ctx = createMockCtx();
  apply(ctx);
  const state = getEnforcementState(ctx);

  const steers = [];
  const agent = {
    id: "fabricator-1",
    depth: 1,
    session: {
      header: { delegationDepth: 1 },
      messages: [
        {
          role: "user",
          content:
            "mode=DELIVER depth=1\nRole: Coordinator for Front A and Front B",
        },
      ],
    },
    steer(payload) {
      steers.push(payload);
    },
  };

  await ctx.emit("agent/created", { agent });
  await ctx.emit("agent/pre-step", { agent, step: 0 });

  // Agent claims despachados=2 when 0 subagent/start events happened
  await ctx.emit("agent/turn-stopping", {
    agent,
    turn: {
      text: "topologia etapa=2 frentes=front_a,front_b paralelas=2 despachados=2 profundidade=2 nao_divididas=nenhuma",
    },
  });

  assert.equal(steers.length, 1);
  assert.equal(steers[0].source.code, "FABRICATED_RECEIPT_DESPACHADOS");
  assert.match(steers[0].content[0].text, /FABRICATED_RECEIPT_DESPACHADOS/);
  assert.equal(state.steers.at(-1).code, "FABRICATED_RECEIPT_DESPACHADOS");
});

test("5. Premature completion steering via agent.steer() with structured correction payload and invalid nao_divididas detection", async () => {
  const ctx = createMockCtx();
  apply(ctx);

  const steers = [];
  const agent = {
    id: "premature-root",
    depth: 0,
    session: {
      messages: [
        {
          role: "user",
          content:
            "$workflows mode=DELIVER\nCoordinate three independent fronts: Front 1 (ui), Front 2 (api), Front 3 (db).",
        },
      ],
    },
    steer(payload) {
      steers.push(payload);
    },
  };

  await ctx.emit("agent/created", { agent });
  await ctx.emit("agent/pre-step", { agent, step: 0 });
  await ctx.emit("agent/turn-stopping", {
    agent,
    turn: {
      text: "topologia etapa=2 frentes=ui,api,db paralelas=1 despachados=0 profundidade=0 nao_divididas=ui:preguica",
    },
  });

  assert.equal(steers.length, 1);
  assert.equal(steers[0].source.kind, "delegation-enforcement");
  assert.equal(steers[0].source.form, "correction");
  assert.equal(steers[0].source.code, "INVALID_NAO_DIVIDIDAS_REASON");
  assert.equal(steers[0].source.retry, 1);

  const parsed = parseTopologyReceipts(
    "topologia etapa=2 frentes=ui,api,db paralelas=1 despachados=0 profundidade=0 nao_divididas=ui:preguica"
  );
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].validReasons, false);
  assert.deepEqual(parsed[0].invalidReasons, ["preguica"]);
});

test("6. Bounded retry limit without infinite loop: stops steering after maxCorrectionsPerTurn (2) and records POLICY_VIOLATION_MAX_RETRIES", async () => {
  const ctx = createMockCtx();
  apply(ctx, { maxCorrectionsPerTurn: 2 });
  const state = getEnforcementState(ctx);

  const steers = [];
  const agent = {
    id: "stubborn-coord",
    depth: 1,
    session: {
      header: { delegationDepth: 1 },
      events: [],
      messages: [
        {
          role: "user",
          content:
            "mode=DELIVER depth=1\nRole: Coordinator for multiple independent fronts (Front 1 and Front 2).",
        },
      ],
    },
    steer(payload) {
      steers.push(payload);
    },
  };

  await ctx.emit("agent/created", { agent });
  await ctx.emit("agent/pre-step", { agent, step: 0 });

  // Attempt 1 -> Steer 1
  await ctx.emit("agent/turn-stopping", {
    agent,
    turn: { text: "Attempt 1 without delegating." },
  });
  assert.equal(steers.length, 1);
  assert.equal(state.violations.length, 0);

  // Steered continuation pre-step -> Attempt 2 -> Steer 2
  await ctx.emit("agent/pre-step", { agent, step: 0 });
  await ctx.emit("agent/turn-stopping", {
    agent,
    turn: { text: "Attempt 2 still without delegating." },
  });
  assert.equal(steers.length, 2);
  assert.equal(state.violations.length, 0);

  // Steered continuation pre-step -> Attempt 3 -> NO steer, records blocker violation
  await ctx.emit("agent/pre-step", { agent, step: 0 });
  await ctx.emit("agent/turn-stopping", {
    agent,
    turn: { text: "Attempt 3 still refusing to delegate." },
  });
  assert.equal(steers.length, 2);
  assert.equal(state.violations.length, 1);
  assert.equal(state.violations[0].code, "POLICY_VIOLATION_MAX_RETRIES");
  assert.equal(
    state.violations[0].violationCode,
    "OMITTED_MANDATORY_DELEGATION"
  );
});

test("7. Non-blocking when children are still running: does not steer or record violations when waiting for active subagents", async () => {
  const runningList = [{ id: "service-child-1", status: "running" }];
  const ctx = createMockCtx({
    subagents: {
      listChildren(parentId) {
        return parentId === "parent-svc" ? runningList : [];
      },
    },
  });
  apply(ctx);
  const state = getEnforcementState(ctx);

  // Case A: Active child via subagent/start event
  const steersA = [];
  const parentA = {
    id: "parent-events",
    depth: 0,
    session: {
      messages: [
        {
          role: "user",
          content:
            "$workflows mode=DELIVER\nCoordinate Front 1 and Front 2 in parallel.",
        },
      ],
    },
    steer(p) {
      steersA.push(p);
    },
  };

  await ctx.emit("agent/created", { agent: parentA });
  await ctx.emit("agent/pre-step", { agent: parentA, step: 0 });
  await ctx.emit("subagent/start", {
    parentId: "parent-events",
    childId: "child-running-1",
    depth: 1,
  });

  // Even if turn text has no receipt yet because parent is yielding to wait for child notification
  await ctx.emit("agent/turn-stopping", {
    agent: parentA,
    turn: { text: "Dispatched subagent; ending turn to await completion." },
  });

  assert.equal(steersA.length, 0);
  assert.equal(state.violations.length, 0);
  assert.equal(state.agents.get("parent-events").waitingForChildren, true);

  // Case B: Active child reported by ctx.get("subagents").listChildren(id)
  const steersB = [];
  const parentB = {
    id: "parent-svc",
    depth: 1,
    session: {
      messages: [
        {
          role: "user",
          content:
            "mode=DELIVER depth=1\nRole: Coordinator for Front 1 and Front 2",
        },
      ],
    },
    steer(p) {
      steersB.push(p);
    },
  };

  await ctx.emit("agent/created", { agent: parentB });
  await ctx.emit("agent/turn-stopping", {
    agent: parentB,
    turn: { text: "Waiting for running child from subagents service." },
  });

  assert.equal(steersB.length, 0);
  assert.equal(state.violations.length, 0);
  assert.equal(state.agents.get("parent-svc").waitingForChildren, true);
});

test("8. PLANNING and RESEARCH mode permission enforcement: blocks subagent in PLANNING, blocks write/edit and sandbox_permissions escalation in read-only modes", async () => {
  const ctx = createMockCtx();
  apply(ctx);
  const state = getEnforcementState(ctx);

  const planningAgent = {
    id: "plan-agent",
    depth: 0,
    session: {
      messages: [{ role: "user", content: "$workflows mode=PLANNING\nPlan X" }],
    },
  };
  await ctx.emit("agent/created", { agent: planningAgent });

  const denySubagent = await ctx.emit("tools/pre-execute", {
    agent: planningAgent,
    name: "subagent",
    arguments: { description: "try delegate", prompt: "do work" },
  });
  assert.equal(denySubagent?.kind, "deny");
  assert.equal(denySubagent?.info?.code, "PLANNING_NO_DELEGATION");

  const denyFork = await ctx.emit("tools/pre-execute", {
    agent: planningAgent,
    name: "subagent_fork",
    arguments: { description: "try fork", prompt: "do work" },
  });
  assert.equal(denyFork?.kind, "deny");
  assert.equal(denyFork?.info?.code, "PLANNING_NO_DELEGATION");

  const denyPlanWrite = await ctx.emit("tools/pre-execute", {
    agent: planningAgent,
    name: "write",
    arguments: { file_path: "src/app.js", content: "hello" },
  });
  assert.equal(denyPlanWrite?.kind, "deny");
  assert.equal(denyPlanWrite?.info?.code, "READ_ONLY_VIOLATION");

  const researchAgent = {
    id: "research-agent",
    depth: 1,
    session: {
      messages: [
        {
          role: "user",
          content: "mode=RESEARCH depth=1\nResearch Y",
        },
      ],
    },
  };
  await ctx.emit("agent/created", { agent: researchAgent });

  // RESEARCH allows subagent delegation (for read-only research subagents) and read tools
  let nextCalled = false;
  const allowResearchSubagent = await ctx.emit(
    "tools/pre-execute",
    {
      agent: researchAgent,
      name: "subagent",
      arguments: { description: "research child", prompt: "mode=RESEARCH..." },
    },
    async () => {
      nextCalled = true;
      return { kind: "allow" };
    }
  );
  assert.equal(nextCalled, true);
  assert.equal(allowResearchSubagent?.kind, "allow");

  const denyResearchEdit = await ctx.emit("tools/pre-execute", {
    agent: researchAgent,
    name: "edit",
    arguments: { file_path: "src/app.js", old_string: "a", new_string: "b" },
  });
  assert.equal(denyResearchEdit?.kind, "deny");
  assert.equal(denyResearchEdit?.info?.code, "READ_ONLY_VIOLATION");

  const denyEscalation = await ctx.emit("tools/pre-execute", {
    agent: researchAgent,
    name: "pwsh",
    arguments: {
      description: "escalate",
      command: "echo hi",
      sandbox_permissions: "danger-full-access",
    },
  });
  assert.equal(denyEscalation?.kind, "deny");
  assert.equal(denyEscalation?.info?.code, "ESCALATION_DENIED");
  assert.equal(state.toolBlocks.length, 5);
});

test("9. depth=4 cutoff: denies subagent and subagent_fork with DEPTH_LIMIT_REACHED while allowing terminal read/write/pwsh tools", async () => {
  const ctx = createMockCtx();
  apply(ctx);
  const state = getEnforcementState(ctx);

  const depth4Agent = {
    id: "leaf-4",
    depth: 4,
    session: {
      header: { delegationDepth: 4 },
      messages: [
        {
          role: "user",
          content:
            "mode=DELIVER depth=4\nTerminal task",
        },
      ],
    },
  };
  await ctx.emit("agent/created", { agent: depth4Agent });

  const denySub = await ctx.emit("tools/pre-execute", {
    agent: depth4Agent,
    name: "subagent",
    arguments: { description: "depth 5", prompt: "illegal" },
  });
  assert.equal(denySub?.kind, "deny");
  assert.equal(denySub?.info?.name, "SubagentDepthError");
  assert.equal(denySub?.info?.code, "DEPTH_LIMIT_REACHED");

  const denyFork = await ctx.emit("tools/pre-execute", {
    agent: depth4Agent,
    name: "subagent_fork",
    arguments: { description: "depth 5 fork", prompt: "illegal" },
  });
  assert.equal(denyFork?.kind, "deny");
  assert.equal(denyFork?.info?.code, "DEPTH_LIMIT_REACHED");

  // Terminal tools (read, write, pwsh) are allowed at depth=4 in DELIVER mode
  for (const toolName of ["read", "write", "pwsh"]) {
    let executed = false;
    await ctx.emit(
      "tools/pre-execute",
      {
        agent: depth4Agent,
        name: toolName,
        arguments: { file_path: "src/leaf.js", command: "node -v" },
      },
      async () => {
        executed = true;
      }
    );
    assert.equal(executed, true);
  }
  assert.equal(state.toolBlocks.length, 2);
});

test("10. Sequential execution & >3 pre-delegation product reads detection (exempting rule files)", async () => {
  const ctx = createMockCtx();
  apply(ctx);
  const state = getEnforcementState(ctx);

  // Verify rule file identification
  assert.equal(isRuleFilePath("E:\\Repositories\\workflows\\AGENTS.md"), true);
  assert.equal(isRuleFilePath("C:\\Users\\mathe\\.dsh\\AGENTS.md"), true);
  assert.equal(isRuleFilePath("RULES-delegate.md"), true);
  assert.equal(isRuleFilePath("src/index.mjs"), false);

  const steers = [];
  const coordinator = {
    id: "over-reader",
    depth: 1,
    session: {
      header: { delegationDepth: 1 },
      messages: [
        {
          role: "user",
          content: "mode=DELIVER depth=1\nImplement feature",
        },
      ],
    },
    steer(p) {
      steers.push(p);
    },
  };

  await ctx.emit("agent/created", { agent: coordinator });
  await ctx.emit("agent/pre-step", { agent: coordinator, step: 0 });

  // Reading 4 rule files should NOT count toward product reads
  for (const rulePath of [
    "AGENTS.md",
    "C:\\Users\\mathe\\.dsh\\AGENTS.md",
    "RULES-delegate.md",
    "RULES-code.md",
  ]) {
    await ctx.emit("tools/pre-execute", {
      agent: coordinator,
      name: "read",
      arguments: { file_path: rulePath },
    });
  }
  assert.equal(state.agents.get("over-reader").preDelegationProductReads, 0);

  // Reading 4 product files before delegating exceeds the cap of 3
  for (const prodPath of [
    "src/a.js",
    "src/b.js",
    "src/c.js",
    "src/d.js",
  ]) {
    await ctx.emit("tools/pre-execute", {
      agent: coordinator,
      name: "read",
      arguments: { file_path: prodPath },
    });
  }

  const agentState = state.agents.get("over-reader");
  assert.equal(agentState.preDelegationProductReads, 4);
  assert.equal(agentState.preDelegationReadCapExceeded, true);

  await ctx.emit("agent/turn-stopping", {
    agent: coordinator,
    turn: { text: "Finished reading and doing work without delegating." },
  });

  assert.equal(steers.length, 1);
  assert.equal(steers[0].source.code, "PRE_DELEGATION_READ_CAP_EXCEEDED");

  // Also test sequential multi-front writes detection
  const seqSteers = [];
  const seqCoordinator = {
    id: "seq-writer",
    depth: 1,
    session: {
      header: { delegationDepth: 1 },
      messages: [
        {
          role: "user",
          content: "mode=DELIVER depth=1\nUpdate modules",
        },
      ],
    },
    steer(p) {
      seqSteers.push(p);
    },
  };

  await ctx.emit("agent/created", { agent: seqCoordinator });
  await ctx.emit("agent/pre-step", { agent: seqCoordinator, step: 0 });

  await ctx.emit("tools/pre-execute", {
    agent: seqCoordinator,
    name: "write",
    arguments: { file_path: "packages/front-a/index.js", content: "a" },
  });
  await ctx.emit("tools/pre-execute", {
    agent: seqCoordinator,
    name: "write",
    arguments: { file_path: "packages/front-b/index.js", content: "b" },
  });

  assert.equal(
    state.agents.get("seq-writer").unjustifiedSequentialExecution,
    true
  );

  await ctx.emit("agent/turn-stopping", {
    agent: seqCoordinator,
    turn: { text: "Wrote both front-a and front-b sequentially." },
  });

  assert.equal(seqSteers.length, 1);
  assert.equal(seqSteers[0].source.code, "SEQUENTIAL_EXECUTION_VIOLATION");
});

test("11. Workflow parallelism enforcement: blocks sequential await agent() in workflow tool, resists prompt-text bypasses, and enforces PLANNING/depth=4 on workflow", async () => {
  const ctx = createMockCtx();
  apply(ctx);
  const state = getEnforcementState(ctx);

  // A. Parallel plan with sequential await agent(...) calls (even when prompt text mentions parallel( / Promise.all() ) -> DENIED
  const sneakyPromptScript = [
    "phase('revisao');",
    "const common = 'Do not use parallel( or Promise.all( inside your report.';",
    "const a = await agent(`${common}\\nFront A`, { label: 'rev-a', phase: 'revisao' });",
    "const b = await agent(`${common}\\nFront B`, { label: 'rev-b', phase: 'revisao' });",
    "return { a, b };",
  ].join("\n");

  const verdictSneaky = inspectWorkflow({
    meta: {
      name: "aera-fixes-review",
      description: "Revisao independente em paralelo",
      phases: [{ title: "revisao", detail: "Quatro revisores em paralelo" }],
    },
    script: sneakyPromptScript,
  });
  assert.equal(verdictSneaky.violation, true);
  assert.equal(verdictSneaky.awaits.length, 2);

  // B. Neutral meta (no "parallel" keyword in meta) with >= 2 independent sequential await agent() calls -> DENIED
  const neutralMetaVerdict = inspectWorkflow({
    meta: {
      name: "neutral-review",
      description: "Revisao independente das frentes",
      phases: [{ title: "revisao", detail: "Revisores read-only" }],
    },
    script: [
      "const first = await agent('Review front 1');",
      "const second = await agent('Review front 2');",
      "return { first, second };",
    ].join("\n"),
  });
  assert.equal(neutralMetaVerdict.violation, true);

  // C. Multiline / object-literal / destructuring sequential await agent() calls -> DENIED
  const objectLiteralVerdict = inspectWorkflow({
    meta: { name: "obj-seq", description: "Run two agents" },
    script: "return { a: await\n  agent('front 1'), b: await agent('front 2') };",
  });
  assert.equal(objectLiteralVerdict.violation, true);

  // D. Genuine data-dependent sequential chain without parallel claim -> ALLOWED
  const dependentVerdict = inspectWorkflow({
    meta: { name: "dep-chain", description: "Two dependent stages" },
    script: [
      "const plan = await agent('Produce plan');",
      "const impl = await agent(`Execute plan: ${plan}`);",
      "return impl;",
    ].join("\n"),
  });
  assert.equal(dependentVerdict.violation, false);

  // E. Proper parallel([...]) composition (even when prompt text mentions `await agent(`) -> ALLOWED
  const validParallelVerdict = inspectWorkflow({
    meta: {
      name: "valid-parallel",
      description: "Quatro revisores em paralelo",
      phases: [{ title: "revisao", detail: "Execucao paralela" }],
    },
    script: [
      "phase('revisao');",
      "const [a, b] = await parallel([",
      "  () => agent('Check if await agent( is blocked'),",
      "  () => agent('Check second front'),",
      "]);",
      "return { a, b };",
    ].join("\n"),
  });
  assert.equal(validParallelVerdict.violation, false);

  // F. Runtime tools/pre-execute blocks sequential workflow, blocks workflow in PLANNING and at depth=4, and returns { kind: 'allow' } when next is omitted
  const deliverAgent = {
    id: "wf-deliver-1",
    depth: 1,
    session: {
      header: { delegationDepth: 1 },
      messages: [
        { role: "user", content: "mode=DELIVER depth=1" },
      ],
    },
  };
  await ctx.emit("agent/created", { agent: deliverAgent });

  const denySeqWf = await ctx.emit("tools/pre-execute", {
    agent: deliverAgent,
    name: "workflow",
    arguments: JSON.stringify({
      meta: { name: "seq-wf", description: "Revisao em paralelo" },
      script: sneakyPromptScript,
    }),
  });
  assert.equal(denySeqWf?.kind, "deny");
  assert.equal(denySeqWf?.info?.code, "SEQUENTIAL_IN_PARALLEL_PLAN");

  const allowParallelWf = await ctx.emit("tools/pre-execute", {
    agent: deliverAgent,
    name: "workflow",
    arguments: {
      meta: { name: "par-wf", description: "Revisao em paralelo" },
      script: "return await parallel([() => agent('a'), () => agent('b')]);",
    },
  });
  assert.equal(allowParallelWf?.kind, "allow");
  assert.equal(state.agents.get("wf-deliver-1").turnDelegations, 1);

  const planAgent = {
    id: "wf-plan-0",
    depth: 0,
    session: {
      messages: [{ role: "user", content: "$workflows mode=PLANNING" }],
    },
  };
  await ctx.emit("agent/created", { agent: planAgent });
  const denyPlanWf = await ctx.emit("tools/pre-execute", {
    agent: planAgent,
    name: "workflow",
    arguments: {
      meta: { name: "plan-wf", description: "test" },
      script: "return await parallel([() => agent('a'), () => agent('b')]);",
    },
  });
  assert.equal(denyPlanWf?.kind, "deny");
  assert.equal(denyPlanWf?.info?.code, "PLANNING_NO_DELEGATION");

  const depth4Agent = {
    id: "wf-leaf-4",
    depth: 4,
    session: {
      header: { delegationDepth: 4 },
      messages: [
        { role: "user", content: "mode=DELIVER depth=4" },
      ],
    },
  };
  await ctx.emit("agent/created", { agent: depth4Agent });
  const denyDepth4Wf = await ctx.emit("tools/pre-execute", {
    agent: depth4Agent,
    name: "workflow",
    arguments: {
      meta: { name: "d4-wf", description: "test" },
      script: "return await parallel([() => agent('a'), () => agent('b')]);",
    },
  });
  assert.equal(denyDepth4Wf?.kind, "deny");
  assert.equal(denyDepth4Wf?.info?.code, "DEPTH_LIMIT_REACHED");
});

test("12. Subagent fork & 1-based step lifecycle: clears preDelegationReadCapExceeded after delegation, resolves parentSession from agent header on bare subagent/start, and sets id/role on steered messages", async () => {
  const agentsMap = new Map();
  const ctx = createMockCtx({ agents: agentsMap });
  apply(ctx);
  const state = getEnforcementState(ctx);

  const steers = [];
  const parentAgent = {
    id: "reviewer-d1",
    depth: 1,
    status: "running",
    session: {
      header: { id: "reviewer-d1", delegationDepth: 1 },
      messages: [
        {
          role: "user",
          content: "mode=DELIVER depth=1\nReview front",
        },
      ],
    },
    steer(payload) {
      steers.push(payload);
    },
  };
  agentsMap.set(parentAgent.id, parentAgent);

  await ctx.emit("agent/created", { agent: parentAgent });
  // Real DSH uses 1-based step numbering (step: 1)
  await ctx.emit("agent/pre-step", { agent: parentAgent, step: 1 });

  for (const f of ["src/f1.ts", "src/f2.ts", "src/f3.ts", "src/f4.ts"]) {
    const decision = await ctx.emit("tools/pre-execute", {
      agent: parentAgent,
      name: "read",
      arguments: { file_path: f },
    });
    assert.equal(decision?.kind, "allow");
  }

  // First turn-stopping triggers PRE_DELEGATION_READ_CAP_EXCEEDED steer with valid id and role='user'
  await ctx.emit("agent/turn-stopping", {
    agent: parentAgent,
    turn: { text: "Read 4 files before delegating." },
  });
  assert.equal(steers.length, 1);
  assert.equal(steers[0].source.code, "PRE_DELEGATION_READ_CAP_EXCEEDED");
  assert.equal(steers[0].role, "user");
  assert.equal(typeof steers[0].id, "string");
  assert.ok(steers[0].id.length > 0);

  // Continuation step (step: 2 in same turn): agent complies by calling subagent_fork twice
  await ctx.emit("agent/pre-step", { agent: parentAgent, step: 2 });
  await ctx.emit("tools/pre-execute", {
    agent: parentAgent,
    name: "subagent_fork",
    arguments: { description: "Audit 1", prompt: "mode=DELIVER depth=2" },
  });
  await ctx.emit("tools/pre-execute", {
    agent: parentAgent,
    name: "subagent_fork",
    arguments: { description: "Audit 2", prompt: "mode=DELIVER depth=2" },
  });

  // Simulate bare DSH subagent/start event { runId, provider, id, local } without parentId
  const child1 = {
    id: "fork-child-1",
    status: "running",
    session: {
      header: {
        id: "fork-child-1",
        parentSession: "reviewer-d1",
        delegationDepth: 2,
      },
    },
  };
  agentsMap.set(child1.id, child1);
  await ctx.emit("subagent/start", {
    runId: "run-fork-1",
    provider: "deepseek",
    id: "fork-child-1",
    local: true,
  });

  const parentState = state.agents.get("reviewer-d1");
  assert.equal(parentState.preDelegationReadCapExceeded, false);
  assert.ok(parentState.actualDispatchedInStage >= 1);
  assert.equal(state.activeChildIdsByParent.get("reviewer-d1")?.has("fork-child-1"), true);

  // End child1 and finish turn at step 3 -> must NOT fire a duplicate PRE_DELEGATION_READ_CAP_EXCEEDED steer
  child1.status = "inactive";
  await ctx.emit("subagent/end", {
    runId: "run-fork-1",
    id: "fork-child-1",
    status: "completed",
  });

  await ctx.emit("agent/pre-step", { agent: parentAgent, step: 3 });
  await ctx.emit("agent/turn-stopping", {
    agent: parentAgent,
    turn: {
      text: "topologia etapa=3 frentes=audit_1,audit_2 paralelas=2 despachados=2 profundidade=2 nao_divididas=nenhuma",
    },
  });
  assert.equal(steers.length, 1, "Must not emit a duplicate steer after subagent_fork compliance");
});

test("13. Workflow concurrent thunks: awaited agents inside parallel()/pipeline()/Promise.all() are not sequential", () => {
  const parallelThunks = inspectWorkflow({
    meta: { name: "thunks", description: "Quatro revisores em paralelo" },
    script:
      "return await parallel([async () => await agent('a'), async () => await agent('b')]);",
  });
  assert.equal(parallelThunks.violation, false);

  const promiseAllThunks = inspectWorkflow({
    meta: { name: "promise-all", description: "Run the fronts" },
    script: [
      "const [a, b] = await Promise.all([",
      "  (async () => await agent('a'))(),",
      "  (async () => await agent('b'))(),",
      "]);",
      "return { a, b };",
    ].join("\n"),
  });
  assert.equal(promiseAllThunks.violation, false);

  const pipelineThunks = inspectWorkflow({
    meta: { name: "pipeline", description: "Map items" },
    script: "return await pipeline(items, async (item) => await agent(item.prompt));",
  });
  assert.equal(pipelineThunks.violation, false);

  // Sequential stack outside the concurrent span stays blocked, even when parallel() follows.
  const stackThenParallel = inspectWorkflow({
    meta: { name: "stack", description: "Review the fronts" },
    script: [
      "const a = await agent('1');",
      "const b = await agent('2');",
      "const pair = await parallel([async () => await agent('3'), async () => await agent('4')]);",
      "return { a, b, pair };",
    ].join("\n"),
  });
  assert.equal(stackThenParallel.violation, true);
  assert.equal(stackThenParallel.awaits.length, 2);

  const loopAwait = inspectWorkflow({
    meta: { name: "loop", description: "Run the items" },
    script: "for (const item of items) { await agent(item); }",
  });
  assert.equal(loopAwait.violation, true);
});

test("14. Forked child briefs decide the role: inherited multi-front history and topology receipts do not leak", async () => {
  const inherited = detectWorkflowsContext([
    {
      role: "user",
      content:
        "$workflows mode=DELIVER\nImplement two independent fronts:\n- Front 1: parser\n- Front 2: validator",
    },
    {
      role: "user",
      content:
        "topologia etapa=2 frentes=parser,validator paralelas=2 despachados=2 profundidade=1 nao_divididas=nenhuma",
    },
    {
      role: "user",
      content:
        "mode=DELIVER depth=2\nYOUR FRONT: review_parser\nRead-only verification of the frozen diff.",
    },
  ]);
  assert.equal(inherited.depth, 2);
  assert.equal(inherited.isMultiFront, false);
  assert.equal(inherited.isCoordinator, false);

  const receiptOnly = detectWorkflowsContext(
    "topologia etapa=3 frentes=alpha,beta paralelas=2 despachados=2 profundidade=1 nao_divididas=nenhuma"
  );
  assert.equal(receiptOnly.isMultiFront, false);
  assert.equal(receiptOnly.isCoordinator, false);

  const genuineMultiFront = detectWorkflowsContext(
    "mode=DELIVER depth=1\nCoordinate duas frentes independentes."
  );
  assert.equal(genuineMultiFront.isMultiFront, true);
  assert.equal(genuineMultiFront.isCoordinator, true);

  // Live reproduction: a coordinator that already dispatched through subagent_fork is never
  // counted as "0 subagents dispatched".
  const forkCtx = createMockCtx();
  apply(forkCtx);
  const forkSteers = [];
  const forkCoordinator = {
    id: "fork-live-1",
    depth: 1,
    session: {
      header: { delegationDepth: 1 },
      messages: [
        {
          role: "user",
          content:
            "mode=DELIVER depth=1\nRole: Mission Coordinator for multiple independent fronts",
        },
      ],
    },
    steer(p) {
      forkSteers.push(p);
    },
  };
  await forkCtx.emit("agent/created", { agent: forkCoordinator });
  await forkCtx.emit("agent/pre-step", { agent: forkCoordinator, step: 1 });
  await forkCtx.emit("tools/pre-execute", {
    agent: forkCoordinator,
    name: "subagent_fork",
    arguments: {
      description: "audit",
      prompt: "mode=DELIVER depth=2",
    },
  });
  await forkCtx.emit("agent/turn-stopping", {
    agent: forkCoordinator,
    turn: { text: "Dispatched one auditor." },
  });
  assert.equal(forkSteers.length, 0);
});

const WORKER_ROUTES = [
  {
    provider: "opencode-go",
    model: "deepseek-v4.1-flash",
    reasoningEffort: "max",
  },
  {
    provider: "command-code",
    model: "deepseek/deepseek-v4.1-flash-fast",
    reasoningEffort: "max",
  },
  {
    provider: "open-design",
    model: "deepseek-v4.1-flash",
    reasoningEffort: "max",
  },
  {
    provider: "openai-codex",
    model: "gpt-6-luna",
    reasoningEffort: "max",
  },
];

function createRouteState() {
  const state = {
    config: {
      workerProviders: DEFAULT_WORKER_PROVIDERS,
      providerCooldownMs: 600_000,
    },
    providerHealth: new Map(),
    rotations: [],
  };
  for (const route of DEFAULT_WORKER_PROVIDERS) {
    state.providerHealth.set(route.provider, {
      ...route,
      status: "available",
      cooldownUntil: 0,
      failures: 0,
      lastError: null,
    });
  }
  return state;
}

function createWorkerAgent(id, depth, overrides = {}) {
  return {
    id,
    depth,
    session: {
      header: { id, delegationDepth: depth },
      messages: [
        {
          role: "user",
          content: `mode=DELIVER depth=${depth}\nRole: Executor for Front ${id}`,
        },
      ],
    },
    ...overrides,
  };
}

async function requestRoute(ctx, agent) {
  return ctx.emit(
    "agent/request",
    { agent, turn: 1, step: 1 },
    async () => ({ provider: "deepseek", model: "deepseek-v4.1" })
  );
}

async function failProvider(ctx, agent, provider, failure = {}) {
  return ctx.emit("agent/request-error", {
    agent,
    turn: 1,
    step: 1,
    provider,
    failure: { message: "quota exceeded", code: "QUOTA_EXCEEDED", ...failure },
    signal: new AbortController().signal,
  });
}

/**
 * Double of the real `AgentRegistry` (a Cordis Service): `list()`/`get()` and a
 * `store` Map, no `.values()`, and an internal field that throws when probed as
 * if it were an agent.
 */
class AgentRegistry {
  constructor() {
    this.store = new Map();
    this.factory = undefined;
    this.initiators = {};
  }

  get ctx() {
    throw new Error("Cordis context probed as an agent");
  }

  register(agent) {
    this.store.set(agent.id, agent);
    return agent;
  }

  get(id) {
    return this.store.get(id);
  }

  list() {
    return [...this.store.values()];
  }
}

test("15. Brain vs Worker routing decision (depth only) and the frozen sequential Flash provider pool", () => {
  assert.deepEqual(DEFAULT_WORKER_PROVIDERS, WORKER_ROUTES);
  assert.equal(Object.isFrozen(DEFAULT_WORKER_PROVIDERS), true);

  // depth=0 and depth=1 are always Brains, whatever the role cues say
  for (const depth of [0, 1, -1, "1"]) {
    assert.equal(shouldUseWorkerPool(depth), false);
    assert.equal(shouldUseWorkerPool(depth, true, true), false);
    assert.equal(shouldUseWorkerPool(depth, false, false), false);
  }

  // depth=2..4 are always Workers, even while coordinating sub-fronts
  for (const depth of [2, 3, 4, "2"]) {
    assert.equal(shouldUseWorkerPool(depth), true);
    assert.equal(shouldUseWorkerPool(depth, true, true), true);
    assert.equal(shouldUseWorkerPool(depth, false, false), true);
  }

  const state = createRouteState();
  assert.deepEqual(selectWorkerRoute(state), WORKER_ROUTES[0]);

  state.providerHealth.get("opencode-go").status = "cooldown";
  state.providerHealth.get("opencode-go").cooldownUntil = Date.now() + 60_000;
  assert.deepEqual(selectWorkerRoute(state), WORKER_ROUTES[1]);
  assert.deepEqual(
    selectWorkerRoute(state, { excludeProviders: new Set(["command-code"]) }),
    WORKER_ROUTES[2]
  );
  assert.deepEqual(
    selectWorkerRoute(state, {
      excludeProviders: new Set(["opencode-go", "command-code", "open-design"]),
    }),
    WORKER_ROUTES[3]
  );
  assert.equal(
    selectWorkerRoute(state, {
      excludeProviders: new Set(DEFAULT_WORKER_PROVIDERS.map((r) => r.provider)),
    }),
    null
  );
});

test("16. agent/request routes Brain vs Worker by depth: depth=0 captures the brain route, depth=1 (coordinator, executor, reviewer) inherits it, depth>=2 workers run on Flash", async () => {
  const agentsMap = new Map();
  const ctx = createMockCtx({ agents: agentsMap });
  apply(ctx);
  const state = getEnforcementState(ctx);

  // depth=0 Brain: keeps its own route and records it for depth=1 coordinators
  const brainAgent = {
    id: "brain-0",
    depth: 0,
    options: { provider: "deepseek", model: "deepseek-v4.1" },
    session: { messages: [{ role: "user", content: "$workflows mode=DELIVER" }] },
  };
  agentsMap.set(brainAgent.id, brainAgent);
  const brainResolved = await ctx.emit(
    "agent/request",
    { agent: brainAgent, turn: 1, step: 1 },
    async () => ({
      provider: "deepseek",
      model: "deepseek-v4.1",
      temperature: 0.2,
    })
  );
  assert.equal(brainResolved.provider, "deepseek");
  assert.equal(brainResolved.model, "deepseek-v4.1");
  assert.equal(brainResolved.temperature, 0.2);
  assert.deepEqual(state.rootBrainRoute, {
    provider: "deepseek",
    model: "deepseek-v4.1",
  });

  // depth=1 mission coordinator: Brain, inherits the depth=0 route
  const coordinator = {
    id: "coord-1",
    depth: 1,
    session: {
      header: { delegationDepth: 1 },
      messages: [
        {
          role: "user",
          content:
            "mode=DELIVER depth=1\nRole: Mission Coordinator for multiple independent fronts:\n- Front 1: parser\n- Front 2: validator",
        },
      ],
    },
  };
  const coordinatorResolved = await requestRoute(ctx, coordinator);
  assert.equal(coordinatorResolved.provider, "deepseek");
  assert.equal(coordinatorResolved.model, "deepseek-v4.1");

  // Without a captured brain route the coordinator keeps its own config
  const freshCtx = createMockCtx();
  apply(freshCtx);
  const freshCoordinator = {
    id: "coord-1-fresh",
    depth: 1,
    session: {
      header: { delegationDepth: 1 },
      messages: [
        {
          role: "user",
          content:
            "mode=DELIVER depth=1\nRole: Mission Coordinator for two independent fronts",
        },
      ],
    },
  };
  const freshResolved = await freshCtx.emit(
    "agent/request",
    { agent: freshCoordinator },
    async () => ({ provider: "acme", model: "acme-1" })
  );
  assert.equal(freshResolved.provider, "acme");
  assert.equal(freshResolved.model, "acme-1");

  // depth=1 direct executor: also a Brain, inherits the depth=0 route
  const executor = createWorkerAgent("exec-1", 1);
  const executorResolved = await requestRoute(ctx, executor);
  assert.equal(executorResolved.provider, "deepseek");
  assert.equal(executorResolved.model, "deepseek-v4.1");
  assert.equal(shouldUseWorkerPool(1), false);

  // depth=1 direct reviewer: also a Brain
  const reviewer = {
    id: "reviewer-1",
    depth: 1,
    session: {
      header: { delegationDepth: 1 },
      messages: [
        {
          role: "user",
          content:
            "mode=DELIVER depth=1\nRole: Independent Reviewer\nread-only reviewer of the frozen diff",
        },
      ],
    },
  };
  const reviewerResolved = await requestRoute(ctx, reviewer);
  assert.equal(reviewerResolved.provider, "deepseek");
  assert.equal(reviewerResolved.model, "deepseek-v4.1");

  // depth=2 front coordinator with multi-front cues: Worker -> opencode-go / Flash / max
  const frontCoordinator = {
    id: "front-coord-2",
    depth: 2,
    session: {
      header: { delegationDepth: 2 },
      messages: [
        {
          role: "user",
          content:
            "mode=DELIVER depth=2\nRole: Front Coordinator for multiple independent fronts:\n- Front 1: parser\n- Front 2: validator",
        },
      ],
    },
  };
  const frontResolved = await requestRoute(ctx, frontCoordinator);
  assert.equal(frontResolved.provider, "opencode-go");
  assert.equal(frontResolved.model, "deepseek-v4.1-flash");
  assert.equal(frontResolved.reasoningEffort, "max");
  assert.equal(state.agents.get("front-coord-2").currentProvider, "opencode-go");
  assert.equal(state.agents.get("front-coord-2").isMultiFront, true);
  assert.equal(state.agents.get("front-coord-2").isCoordinator, true);

  // depth=3 sub-coordinator: still a Worker
  const subCoordinator = {
    id: "sub-coord-3",
    depth: 3,
    session: {
      header: { delegationDepth: 3 },
      messages: [
        {
          role: "user",
          content:
            "mode=DELIVER depth=3\nRole: Sub-coordinator for duas frentes independentes",
        },
      ],
    },
  };
  const subResolved = await requestRoute(ctx, subCoordinator);
  assert.equal(subResolved.provider, "opencode-go");
  assert.equal(subResolved.model, "deepseek-v4.1-flash");

  // depth=4 terminal executor: Worker
  const terminal = createWorkerAgent("term-4", 4);
  const terminalResolved = await requestRoute(ctx, terminal);
  assert.equal(terminalResolved.provider, "opencode-go");
  assert.equal(terminalResolved.model, "deepseek-v4.1-flash");
});

test("17. Sequential provider rotation on request errors: opencode-go -> command-code -> open-design -> openai-codex with { kind: 'retry' }, then total exhaustion stops workers and steers depth=0", async () => {
  const registry = new AgentRegistry();
  const cancelCalls = [];
  const interruptByParentCalls = [];
  const ctx = createMockCtx({
    agents: registry,
    subagents: {
      interruptByParent(childSessionId, parentSessionId, mode) {
        interruptByParentCalls.push([childSessionId, parentSessionId, mode]);
        return Promise.resolve({ accepted: true });
      },
    },
  });
  apply(ctx);
  const state = getEnforcementState(ctx);
  assert.equal(typeof state.handlers["agent/request"], "function");
  assert.equal(typeof state.handlers["agent/request-error"], "function");

  const rootSteers = [];
  const rootAgent = {
    id: "root-0",
    depth: 0,
    session: { messages: [{ role: "user", content: "$workflows mode=DELIVER" }] },
    steer(payload) {
      rootSteers.push(payload);
    },
  };
  registry.register(rootAgent);
  await requestRoute(ctx, rootAgent);
  assert.equal(state.rootBrainRoute.provider, "deepseek");

  const interrupted = [];
  const worker = createWorkerAgent("exec-2", 2, {
    parentId: rootAgent.id,
    interrupt() {
      interrupted.push("exec-2");
    },
    cancel(cause, options) {
      cancelCalls.push([cause, options]);
    },
  });
  registry.register(worker);

  assert.equal((await requestRoute(ctx, worker)).provider, "opencode-go");

  // An aborted turn never rotates: the failure is delegated downstream
  const abortedController = new AbortController();
  abortedController.abort();
  let delegatedDownstream = false;
  const abortedOutcome = await ctx.emit(
    "agent/request-error",
    {
      agent: worker,
      turn: 1,
      step: 1,
      provider: "opencode-go",
      failure: { message: "cancelled", code: "ABORTED" },
      signal: abortedController.signal,
    },
    async () => {
      delegatedDownstream = true;
      return { kind: "fail" };
    }
  );
  assert.deepEqual(abortedOutcome, { kind: "fail" });
  assert.equal(delegatedDownstream, true);
  assert.equal(state.rotations.length, 0);
  assert.equal(state.providerHealth.get("opencode-go").failures, 0);

  // Failure 1: opencode-go -> command-code
  const retryOne = await failProvider(ctx, worker, "opencode-go");
  assert.deepEqual(retryOne, { kind: "retry" });
  assert.equal(state.agents.get("exec-2").currentProvider, "command-code");
  assert.equal(
    state.agents.get("exec-2").currentModel,
    "deepseek/deepseek-v4.1-flash-fast"
  );
  assert.equal(state.rotations.length, 1);
  assert.equal(state.rotations[0].fromProvider, "opencode-go");
  assert.equal(state.rotations[0].toProvider, "command-code");
  assert.equal(
    state.rotations[0].model,
    "deepseek/deepseek-v4.1-flash-fast"
  );
  assert.equal(state.rotations[0].reasoningEffort, "max");
  assert.equal(state.rotations[0].code, "QUOTA_EXCEEDED");
  assert.equal(state.rotations[0].depth, 2);
  assert.equal(state.providerHealth.get("opencode-go").status, "cooldown");
  assert.equal(state.providerHealth.get("opencode-go").failures, 1);
  assert.match(
    state.providerHealth.get("opencode-go").lastError,
    /quota exceeded/
  );
  assert.equal((await requestRoute(ctx, worker)).provider, "command-code");
  assert.equal(interrupted.length, 0);

  // subagent/start records the LLM route, never the spawn mechanism "local"
  const localStart = await ctx.emit("subagent/start", {
    runId: "run-local-1",
    parentId: "exec-2",
    childId: "exec-3-local",
    depth: 3,
    provider: "local",
  });
  assert.equal(localStart.provider, "command-code");
  assert.equal(localStart.model, "deepseek/deepseek-v4.1-flash-fast");
  await ctx.emit("subagent/end", {
    childId: "exec-3-local",
    stopReason: "completed",
  });

  // Failure 2: command-code -> open-design
  const retryTwo = await failProvider(ctx, worker, "command-code");
  assert.deepEqual(retryTwo, { kind: "retry" });
  assert.equal(state.agents.get("exec-2").currentProvider, "open-design");
  assert.equal(state.rotations.length, 2);
  assert.equal(state.rotations[1].fromProvider, "command-code");
  assert.equal(state.rotations[1].toProvider, "open-design");
  assert.equal((await requestRoute(ctx, worker)).provider, "open-design");

  // Failure 3: open-design -> openai-codex
  const retryThree = await failProvider(ctx, worker, "open-design");
  assert.deepEqual(retryThree, { kind: "retry" });
  assert.equal(state.agents.get("exec-2").currentProvider, "openai-codex");
  assert.equal(state.agents.get("exec-2").currentModel, "gpt-6-luna");
  assert.equal(state.rotations.length, 3);
  assert.equal(state.rotations[2].fromProvider, "open-design");
  assert.equal(state.rotations[2].toProvider, "openai-codex");
  assert.equal(state.rotations[2].model, "gpt-6-luna");
  assert.equal(state.rotations[2].reasoningEffort, "max");
  const codexResolved = await requestRoute(ctx, worker);
  assert.equal(codexResolved.provider, "openai-codex");
  assert.equal(codexResolved.model, "gpt-6-luna");
  assert.equal(codexResolved.reasoningEffort, "max");

  // Failure 4: all four are gone -> stop every worker, steer depth=0, no retry
  const exhausted = await failProvider(ctx, worker, "openai-codex");
  assert.equal(exhausted, undefined);
  assert.equal(state.allWorkersExhausted, true);
  assert.match(state.exhaustedReason, /out of quota or unavailable/);
  assert.equal(state.rotations.length, 3);
  assert.equal(interrupted.length, 1);
  assert.deepEqual(cancelCalls, [
    [{ kind: "parent" }, { keepInbox: false }],
  ]);
  assert.deepEqual(interruptByParentCalls, [
    ["exec-2", "root-0", "continuable"],
  ]);
  assert.equal(rootSteers.length, 1);
  assert.equal(
    rootSteers[0].source.code,
    "ALL_WORKER_PROVIDERS_EXHAUSTED"
  );
  assert.match(
    rootSteers[0].content[0].text,
    /ALL_WORKER_PROVIDERS_EXHAUSTED: All worker providers/
  );
  assert.match(rootSteers[0].content[0].text, /stop delegation/);
  assert.equal(state.steers.at(-1).code, "ALL_WORKER_PROVIDERS_EXHAUSTED");

  // A later worker failure cannot steer the root twice
  await failProvider(ctx, worker, "openai-codex");
  assert.equal(rootSteers.length, 1);

  // agent/request for a worker now throws ALL_WORKER_PROVIDERS_EXHAUSTED
  await assert.rejects(
    () => requestRoute(ctx, worker),
    (error) => error?.code === "ALL_WORKER_PROVIDERS_EXHAUSTED"
  );
});

test("18. Cooldown recovery: an expired provider cooldown becomes available again and is selected first", async () => {
  const state = createRouteState();
  state.providerHealth.get("opencode-go").status = "cooldown";
  state.providerHealth.get("opencode-go").cooldownUntil = 1_000;
  state.providerHealth.get("opencode-go").failures = 1;

  assert.equal(selectWorkerRoute(state, { now: 500 }).provider, "command-code");
  assert.equal(
    selectWorkerRoute(state, { now: 1_000 }).provider,
    "opencode-go"
  );
  assert.equal(state.providerHealth.get("opencode-go").status, "available");
  assert.equal(state.providerHealth.get("opencode-go").cooldownUntil, 0);

  // Integration: with providerCooldownMs=0 the pool recovers and delegation resumes
  const ctx = createMockCtx();
  apply(ctx, { providerCooldownMs: 0 });
  const liveState = getEnforcementState(ctx);
  assert.equal(liveState.config.providerCooldownMs, 0);

  const worker = createWorkerAgent("exec-2", 2);
  await requestRoute(ctx, worker);
  for (const provider of [
    "opencode-go",
    "command-code",
    "open-design",
    "openai-codex",
  ]) {
    await failProvider(ctx, worker, provider);
  }
  assert.equal(liveState.allWorkersExhausted, true);

  const spawner = createWorkerAgent("exec-1", 1);
  const decision = await ctx.emit(
    "tools/pre-execute",
    {
      agent: spawner,
      name: "subagent_fork",
      arguments: { description: "recovered child", prompt: "mode=DELIVER depth=2" },
    },
    async () => ({ kind: "allow" })
  );
  assert.equal(decision.kind, "allow");
  assert.equal(liveState.allWorkersExhausted, false);
  assert.equal(liveState.exhaustedReason, null);
  assert.equal(
    liveState.providerHealth.get("opencode-go").status,
    "available"
  );
});

test("19. tools/pre-execute routing and total-exhaustion block: worker children get the Flash route, depth=1 coordinators inherit the brain route, and new subagent calls are denied with ALL_WORKER_PROVIDERS_EXHAUSTED", async () => {
  const ctx = createMockCtx();
  apply(ctx);
  const state = getEnforcementState(ctx);

  const brain = {
    id: "brain-0",
    depth: 0,
    session: { messages: [{ role: "user", content: "$workflows mode=DELIVER" }] },
  };
  const workerExec = {
    agent: brain,
    name: "subagent",
    arguments: { description: "front", prompt: "mode=DELIVER depth=1" },
  };
  const workerDecision = await ctx.emit("tools/pre-execute", workerExec, async () => ({
    kind: "allow",
  }));
  assert.equal(workerDecision.kind, "allow");
  // depth=1 is a Brain: with no recorded depth=0 route nothing is overridden
  assert.equal(workerExec.arguments.provider, undefined);
  assert.equal(workerExec.arguments.model, undefined);

  // Frozen argument objects cannot be mutated, so the exec container is replaced
  const depth1Spawner = createWorkerAgent("spawner-1", 1);
  const frozenArgs = Object.freeze({
    description: "frozen front",
    prompt: "mode=DELIVER depth=2",
  });
  const frozenExec = { agent: depth1Spawner, name: "subagent", arguments: frozenArgs };
  await ctx.emit("tools/pre-execute", frozenExec, async () => ({ kind: "allow" }));
  assert.equal(frozenArgs.provider, undefined);
  assert.equal(frozenExec.arguments.provider, "opencode-go");
  assert.equal(frozenExec.arguments.model, "deepseek-v4.1-flash");

  // depth=1 is a Brain and inherits the recorded depth=0 route
  state.rootBrainRoute = {
    provider: "deepseek",
    model: "deepseek-v4.1",
    reasoningEffort: "high",
  };
  const coordinatorExec = {
    agent: brain,
    name: "subagent_fork",
    arguments: {
      description: "mission",
      prompt:
        "mode=DELIVER depth=1\nRole: Mission Coordinator for multiple independent fronts",
    },
  };
  await ctx.emit("tools/pre-execute", coordinatorExec, async () => ({
    kind: "allow",
  }));
  assert.equal(coordinatorExec.arguments.provider, "deepseek");
  assert.equal(coordinatorExec.arguments.model, "deepseek-v4.1");
  assert.equal(coordinatorExec.arguments.reasoning_effort, "high");

  // A depth=1 direct executor is also a Brain and inherits the same route
  const executorExec = {
    agent: brain,
    name: "subagent",
    arguments: {
      description: "executor child",
      prompt: "mode=DELIVER depth=1\nRole: Executor for Front alpha",
    },
  };
  await ctx.emit("tools/pre-execute", executorExec, async () => ({ kind: "allow" }));
  assert.equal(executorExec.arguments.provider, "deepseek");
  assert.equal(executorExec.arguments.model, "deepseek-v4.1");

  // Both delegation tools route a childDepth>=2 worker to the same active Flash
  // provider, so parent and child share the provider prefix cache.
  for (const toolName of ["subagent", "subagent_fork"]) {
    const nestedExec = {
      agent: depth1Spawner,
      name: toolName,
      arguments: {
        description: `${toolName} child`,
        prompt: "mode=DELIVER depth=2\nRole: Executor for Front cache_child",
      },
    };
    const nestedDecision = await ctx.emit(
      "tools/pre-execute",
      nestedExec,
      async () => ({ kind: "allow" })
    );
    assert.equal(nestedDecision.kind, "allow");
    assert.equal(nestedExec.arguments.provider, "opencode-go");
    assert.equal(nestedExec.arguments.model, "deepseek-v4.1-flash");
    assert.equal(nestedExec.arguments.reasoning_effort, "max");
  }

  // subagent_fork keeps the parent's active provider (prefix-cache reuse);
  // plain subagent still uses sequential selection
  const forkParent = createWorkerAgent("fork-parent-2", 2);
  await requestRoute(ctx, forkParent);
  state.agents.get("fork-parent-2").currentProvider = "open-design";
  const forkAffinityExec = {
    agent: forkParent,
    name: "subagent_fork",
    arguments: { description: "fork child", prompt: "mode=DELIVER depth=3" },
  };
  await ctx.emit("tools/pre-execute", forkAffinityExec, async () => ({
    kind: "allow",
  }));
  assert.equal(forkAffinityExec.arguments.provider, "open-design");
  assert.equal(forkAffinityExec.arguments.model, "deepseek-v4.1-flash");
  const plainChildExec = {
    agent: forkParent,
    name: "subagent",
    arguments: { description: "plain child", prompt: "mode=DELIVER depth=3" },
  };
  await ctx.emit("tools/pre-execute", plainChildExec, async () => ({
    kind: "allow",
  }));
  assert.equal(plainChildExec.arguments.provider, "opencode-go");

  // Non-delegation tools are never blocked by the exhausted pool
  state.allWorkersExhausted = true;
  for (const health of state.providerHealth.values()) {
    health.status = "cooldown";
    health.cooldownUntil = Date.now() + 600_000;
  }
  const allowRead = await ctx.emit(
    "tools/pre-execute",
    { agent: brain, name: "read", arguments: { file_path: "src/a.js" } },
    async () => ({ kind: "allow" })
  );
  assert.equal(allowRead.kind, "allow");

  const blocked = await ctx.emit("tools/pre-execute", {
    agent: brain,
    name: "subagent",
    arguments: { description: "after exhaustion", prompt: "mode=DELIVER depth=1" },
  });
  assert.equal(blocked.kind, "deny");
  assert.equal(blocked.info.name, "WorkerQuotaExhaustedError");
  assert.equal(blocked.info.code, "ALL_WORKER_PROVIDERS_EXHAUSTED");
  assert.match(blocked.reason, /Returning control to depth=0/);
  assert.equal(
    state.toolBlocks.at(-1).code,
    "ALL_WORKER_PROVIDERS_EXHAUSTED"
  );

  const blockedWorkflow = await ctx.emit("tools/pre-execute", {
    agent: brain,
    name: "workflow",
    arguments: {
      meta: { name: "wf", description: "fronts" },
      script: "return await parallel([() => agent('a'), () => agent('b')]);",
    },
  });
  assert.equal(blockedWorkflow.info.code, "ALL_WORKER_PROVIDERS_EXHAUSTED");
});

test("20. Automatic recursive division guidance at depth=0..3, split Brain/Worker routes enforced by the session model-selection allowlist", async () => {
  const selectionPolicy = [{ provider: "deepseek", model: "deepseek-v4.1" }];
  const projections = {
    stateOf(session, key) {
      if (key !== "subagentModelSelectionPolicy") return undefined;
      return session?.id === "session-allowlist" ? selectionPolicy : undefined;
    },
  };
  const ctx = createMockCtx({ sessionProjections: projections });
  apply(ctx);
  const state = getEnforcementState(ctx);

  const guidanceFor = async (agent, step = 0) => {
    const captured = [];
    await ctx.emit("agent/pre-step", {
      agent,
      step,
      deferContext: (text) => captured.push(text),
    });
    return captured.join("\n");
  };

  const depth1 = createWorkerAgent("guid-1", 1);
  const guidance1 = await guidanceFor(depth1);
  assert.match(guidance1, /MANDATORY RECURSIVE DIVISION/);
  assert.match(guidance1, /delegate them in parallel to depth=2 \(up to depth=4\)/);
  assert.match(guidance1, /Emit one topologia receipt per stage/);

  const depth2 = {
    id: "guid-2",
    depth: 2,
    session: {
      header: { delegationDepth: 2 },
      messages: [
        {
          role: "user",
          content:
            "mode=DELIVER depth=2\nRole: Front Coordinator for two independent fronts:\n- Front 1: parser\n- Front 2: validator",
        },
      ],
    },
  };
  const guidance2 = await guidanceFor(depth2);
  assert.match(guidance2, /to depth=3 \(up to depth=4\)/);
  assert.equal(state.agents.get("guid-2").isMultiFront, true);
  assert.equal(state.agents.get("guid-2").isCoordinator, true);

  const depth3 = {
    id: "guid-3",
    depth: 3,
    session: {
      header: { delegationDepth: 3 },
      messages: [
        {
          role: "user",
          content:
            "mode=DELIVER depth=3\nRole: Sub-coordinator for Front 1 and Front 2",
        },
      ],
    },
  };
  const guidance3 = await guidanceFor(depth3);
  assert.match(guidance3, /to depth=4 \(up to depth=4\)/);

  const depth4 = createWorkerAgent("guid-4", 4);
  const guidance4 = await guidanceFor(depth4);
  assert.doesNotMatch(guidance4, /MANDATORY RECURSIVE DIVISION/);

  const planningAgent = {
    id: "guid-plan-1",
    depth: 1,
    session: {
      header: { delegationDepth: 1 },
      messages: [
        { role: "user", content: "mode=PLANNING depth=1\nRole: Executor" },
      ],
    },
  };
  const planningGuidance = await guidanceFor(planningAgent);
  assert.doesNotMatch(planningGuidance, /MANDATORY RECURSIVE DIVISION/);

  // failedProvidersInStep is cleared whenever a new step starts
  const resetAgent = createWorkerAgent("guid-reset-1", 1);
  await guidanceFor(resetAgent);
  state.agents.get("guid-reset-1").failedProvidersInStep = new Set([
    "opencode-go",
  ]);
  await guidanceFor(resetAgent, 1);
  assert.equal(state.agents.get("guid-reset-1").failedProvidersInStep.size, 0);

  // Allowlist session: args stay clean so dsh-tool-subagent lets the child spawn
  const allowlistBrain = {
    id: "brain-allowlist",
    depth: 0,
    session: {
      id: "session-allowlist",
      messages: [{ role: "user", content: "$workflows mode=DELIVER" }],
    },
  };
  // depth=1 spawner in an allowlist session: args stay clean for childDepth=2
  // so dsh-tool-subagent lets the child spawn
  const allowlistSpawner = {
    id: "allowlist-spawner-1",
    depth: 1,
    session: {
      id: "session-allowlist",
      header: { id: "allowlist-spawner-1", delegationDepth: 1 },
      messages: [
        {
          role: "user",
          content: "mode=DELIVER depth=1\nRole: Executor for Front alpha",
        },
      ],
    },
  };
  const restrictedExec = {
    agent: allowlistSpawner,
    name: "subagent",
    arguments: { description: "restricted", prompt: "mode=DELIVER depth=2" },
  };
  const restrictedDecision = await ctx.emit(
    "tools/pre-execute",
    restrictedExec,
    async () => ({ kind: "allow" })
  );
  assert.equal(restrictedDecision.kind, "allow");
  assert.equal(restrictedExec.arguments.provider, undefined);
  assert.equal(restrictedExec.arguments.model, undefined);
  assert.equal(restrictedExec.arguments.reasoning_effort, undefined);

  // agent/request still applies the exact worker route on the first call
  const restrictedChild = {
    id: "restricted-exec-2",
    depth: 2,
    parentId: "brain-allowlist",
    session: {
      header: { delegationDepth: 2, parentSession: "brain-allowlist" },
      messages: [{ role: "user", content: "mode=DELIVER depth=2" }],
    },
  };
  const restrictedRoute = await requestRoute(ctx, restrictedChild);
  assert.equal(restrictedRoute.provider, "opencode-go");
  assert.equal(restrictedRoute.model, "deepseek-v4.1-flash");
  assert.equal(restrictedRoute.reasoningEffort, "max");

  // When the allowlist lists the worker route, args carry it directly
  selectionPolicy.splice(0, selectionPolicy.length, {
    provider: "opencode-go",
    model: "deepseek-v4.1-flash",
  });
  const allowedExec = {
    agent: allowlistSpawner,
    name: "subagent",
    arguments: { description: "allowed", prompt: "mode=DELIVER depth=2" },
  };
  await ctx.emit("tools/pre-execute", allowedExec, async () => ({
    kind: "allow",
  }));
  assert.equal(allowedExec.arguments.provider, "opencode-go");
  assert.equal(allowedExec.arguments.model, "deepseek-v4.1-flash");
});

test("21. depth=2 and depth=3 workers keep coordinator enforcement: >=2 fronts with 0 dispatches steers OMITTED_MANDATORY_DELEGATION, dispatching to depth=3/depth=4 clears it", async () => {
  const ctx = createMockCtx();
  apply(ctx);
  const state = getEnforcementState(ctx);

  // depth=2 front coordinator (Worker for model routing) is still enforced
  const steers2 = [];
  const front2 = {
    id: "front-2",
    depth: 2,
    session: {
      header: { delegationDepth: 2 },
      messages: [
        {
          role: "user",
          content:
            "mode=DELIVER depth=2\nRole: Front Coordinator for multiple independent fronts:\n- Front 1: parser\n- Front 2: validator",
        },
      ],
    },
    steer(payload) {
      steers2.push(payload);
    },
  };
  await ctx.emit("agent/created", { agent: front2 });
  await ctx.emit("agent/pre-step", { agent: front2, step: 0 });
  await ctx.emit("agent/turn-stopping", {
    agent: front2,
    turn: { text: "Executed both fronts locally." },
  });
  assert.equal(steers2.length, 1);
  assert.equal(steers2[0].source.code, "OMITTED_MANDATORY_DELEGATION");
  assert.equal(state.agents.get("front-2").isMultiFront, true);
  assert.equal(state.agents.get("front-2").isCoordinator, true);

  // Dispatching two depth=3 children clears the violation and routes them
  await ctx.emit("agent/pre-step", { agent: front2, step: 0 });
  for (const frontName of ["parser", "validator"]) {
    const forkExec = {
      agent: front2,
      name: "subagent_fork",
      arguments: {
        description: `child ${frontName}`,
        prompt: `mode=DELIVER depth=3\nRole: Executor for Front ${frontName}`,
      },
    };
    const decision = await ctx.emit("tools/pre-execute", forkExec, async () => ({
      kind: "allow",
    }));
    assert.equal(decision.kind, "allow");
    assert.equal(forkExec.arguments.provider, "opencode-go");
    assert.equal(forkExec.arguments.model, "deepseek-v4.1-flash");
    await ctx.emit("subagent/start", {
      parentId: "front-2",
      childId: `front-3-${frontName}`,
      depth: 3,
    });
  }
  for (const frontName of ["parser", "validator"]) {
    await ctx.emit("subagent/end", {
      childId: `front-3-${frontName}`,
      stopReason: "completed",
    });
  }
  await ctx.emit("agent/turn-stopping", {
    agent: front2,
    turn: {
      text: "topologia etapa=2 frentes=parser,validator paralelas=2 despachados=2 profundidade=3 nao_divididas=nenhuma",
    },
  });
  assert.equal(steers2.length, 1);

  // depth=3 sub-coordinator with 2 fronts and 0 dispatches is also enforced
  const steers3 = [];
  const sub3 = {
    id: "sub-3",
    depth: 3,
    session: {
      header: { delegationDepth: 3 },
      messages: [
        {
          role: "user",
          content:
            "mode=DELIVER depth=3\nRole: Sub-coordinator for multiple independent fronts:\n- Front 1: alpha\n- Front 2: beta",
        },
      ],
    },
    steer(payload) {
      steers3.push(payload);
    },
  };
  await ctx.emit("agent/created", { agent: sub3 });
  await ctx.emit("agent/pre-step", { agent: sub3, step: 0 });
  await ctx.emit("agent/turn-stopping", {
    agent: sub3,
    turn: { text: "Did alpha and beta myself." },
  });
  assert.equal(steers3.length, 1);
  assert.equal(steers3[0].source.code, "OMITTED_MANDATORY_DELEGATION");

  // Its children go to depth=4 and it becomes compliant
  await ctx.emit("agent/pre-step", { agent: sub3, step: 0 });
  for (const frontName of ["alpha", "beta"]) {
    const forkExec = {
      agent: sub3,
      name: "subagent",
      arguments: {
        description: `leaf ${frontName}`,
        prompt: `mode=DELIVER depth=4\nRole: Terminal Executor`,
      },
    };
    const decision = await ctx.emit("tools/pre-execute", forkExec, async () => ({
      kind: "allow",
    }));
    assert.equal(decision.kind, "allow");
    assert.equal(forkExec.arguments.provider, "opencode-go");
    await ctx.emit("subagent/start", {
      parentId: "sub-3",
      childId: `leaf-4-${frontName}`,
      depth: 4,
    });
    await ctx.emit("subagent/end", {
      childId: `leaf-4-${frontName}`,
      stopReason: "completed",
    });
  }
  await ctx.emit("agent/turn-stopping", {
    agent: sub3,
    turn: {
      text: "topologia etapa=2 frentes=alpha,beta paralelas=2 despachados=2 profundidade=4 nao_divididas=nenhuma",
    },
  });
  assert.equal(steers3.length, 1);
});

test("22. Real host contracts: AgentRegistry.list(), agent.cancel(), positional interruptByParent(), fabricated profundidade detection, and a single depth=0 exhaustion steer", async () => {
  const registry = new AgentRegistry();
  const interruptCalls = [];
  const ctx = createMockCtx({
    agents: registry,
    subagents: {
      interruptByParent(childSessionId, parentSessionId, mode) {
        interruptCalls.push([childSessionId, parentSessionId, mode]);
        return Promise.resolve({ accepted: true });
      },
    },
  });
  apply(ctx);
  const state = getEnforcementState(ctx);

  const rootSteers = [];
  const root = {
    id: "svc-root",
    depth: 0,
    session: { messages: [{ role: "user", content: "$workflows mode=DELIVER" }] },
    steer(payload) {
      rootSteers.push(payload);
    },
  };
  registry.register(root);
  await requestRoute(ctx, root);

  const worker = {
    id: "svc-worker",
    depth: 2,
    parentId: "svc-root",
    session: {
      header: { delegationDepth: 2, parentSession: "svc-root" },
      messages: [{ role: "user", content: "mode=DELIVER depth=2" }],
    },
  };
  registry.register(worker);
  await requestRoute(ctx, worker);

  for (const provider of [
    "opencode-go",
    "command-code",
    "open-design",
    "openai-codex",
  ]) {
    await failProvider(ctx, worker, provider);
  }

  assert.equal(state.allWorkersExhausted, true);
  assert.equal(interruptCalls.length, 1);
  assert.deepEqual(interruptCalls[0], ["svc-worker", "svc-root", "continuable"]);
  assert.equal(rootSteers.length, 1);
  assert.match(
    rootSteers[0].content[0].text,
    /ALL_WORKER_PROVIDERS_EXHAUSTED/
  );

  // Fabricated profundidade: receipt claims depth 4, runtime observed only 2
  const fabricatedSteers = [];
  const fabricator = {
    id: "depth-fabricator-2",
    depth: 2,
    session: {
      header: { delegationDepth: 2 },
      messages: [
        {
          role: "user",
          content: "mode=DELIVER depth=2\nRole: Executor for Front alpha",
        },
      ],
    },
    steer(payload) {
      fabricatedSteers.push(payload);
    },
  };
  registry.register(fabricator);
  await ctx.emit("agent/created", { agent: fabricator });
  await ctx.emit("agent/pre-step", { agent: fabricator, step: 0 });
  await ctx.emit("agent/turn-stopping", {
    agent: fabricator,
    turn: {
      text: "topologia etapa=2 frentes=alpha paralelas=1 despachados=0 profundidade=4 nao_divididas=alpha:unica",
    },
  });
  assert.equal(fabricatedSteers.length, 1);
  assert.equal(
    fabricatedSteers[0].source.code,
    "FABRICATED_RECEIPT_PROFUNDIDADE"
  );
  assert.match(
    fabricatedSteers[0].content[0].text,
    /FABRICATED_RECEIPT_PROFUNDIDADE/
  );
  assert.match(
    fabricatedSteers[0].content[0].text,
    /profundidade=4.*max subtree depth 2/
  );
});

test("23. Prefix-cache stability: guidance goes to turn context, never dirties payload.systemPrompt, and its text is deterministic per (depth, maxDepth, mode)", async () => {
  const ctx = createMockCtx();
  apply(ctx);

  const capture = async (agent, payloadExtras = {}) => {
    const deferred = [];
    const appended = [];
    const systemPrompt = "[system] stable prefix";
    const messages = [];
    const payload = {
      agent,
      step: 0,
      deferContext: (text) => deferred.push(text),
      appendSystemPrompt: (text) => appended.push(text),
      systemPrompt,
      messages,
      ...payloadExtras,
    };
    await ctx.emit("agent/pre-step", payload);
    return { deferred, appended, systemPrompt, messages, payload };
  };

  const workerA = createWorkerAgent("cache-a-1", 1);
  const first = await capture(workerA);
  assert.equal(first.deferred.length, 1);
  assert.match(first.deferred[0], /\[dsh-delegation-enforcement\] depth=1\/4/);
  assert.match(first.deferred[0], /MANDATORY RECURSIVE DIVISION/);
  assert.equal(first.systemPrompt, "[system] stable prefix");
  assert.equal(first.payload.systemPrompt, "[system] stable prefix");
  assert.equal(first.appended.length, 0);
  assert.equal(first.messages.length, 0);

  // Deterministic text for the same (depth, maxDepth, mode), across agents
  const workerB = createWorkerAgent("cache-b-1", 1);
  const second = await capture(workerB);
  assert.equal(second.deferred[0], first.deferred[0]);
  assert.doesNotMatch(first.deferred[0], /\d{13}/);
  assert.doesNotMatch(first.deferred[0], /\d{4}-\d{2}-\d{2}T/);

  const frontCoordinatorA = {
    id: "cache-coord-a-2",
    depth: 2,
    session: {
      header: { delegationDepth: 2 },
      messages: [
        {
          role: "user",
          content:
            "mode=DELIVER depth=2\nRole: Front Coordinator for two independent fronts",
        },
      ],
    },
  };
  const frontCoordinatorB = {
    id: "cache-coord-b-2",
    depth: 2,
    session: {
      header: { delegationDepth: 2 },
      messages: [
        {
          role: "user",
          content:
            "mode=DELIVER depth=2\nRole: Front Coordinator for two independent fronts",
        },
      ],
    },
  };
  const coordFirst = await capture(frontCoordinatorA);
  const coordSecond = await capture(frontCoordinatorB);
  assert.equal(coordFirst.deferred[0], coordSecond.deferred[0]);
  assert.match(coordFirst.deferred[0], /to depth=3 \(up to depth=4\)/);

  // Legacy payload without deferContext: messages is the preferred sink and the
  // system prompt still stays untouched.
  const messagesOnly = await capture(createWorkerAgent("cache-msg-1", 1), {
    deferContext: undefined,
  });
  assert.equal(messagesOnly.deferred.length, 0);
  assert.equal(messagesOnly.payload.systemPrompt, "[system] stable prefix");
  assert.equal(messagesOnly.messages.length, 1);
  assert.match(
    messagesOnly.messages[0].content[0].text,
    /MANDATORY RECURSIVE DIVISION/
  );

  // Last-resort legacy payload: no deferContext and no messages array
  const legacyPayload = {
    agent: createWorkerAgent("cache-legacy-1", 1),
    step: 0,
    systemPrompt: "[system] stable prefix",
  };
  await ctx.emit("agent/pre-step", legacyPayload);
  assert.match(legacyPayload.systemPrompt, /\[dsh-delegation-enforcement\]/);
  // Re-running the same payload never appends the guidance twice
  await ctx.emit("agent/pre-step", legacyPayload);
  assert.equal(
    legacyPayload.systemPrompt.match(/\[dsh-delegation-enforcement\]/g).length,
    1
  );
});

test("24. Model-selection disabled sessions (null projection / fixed-route tool schema) and Brain routes without reasoningEffort", async () => {
  const projections = {
    stateOf(session, key) {
      if (key !== "subagentModelSelectionPolicy") return undefined;
      if (session?.id === "session-disabled") return null;
      return undefined;
    },
  };
  const toolsSvc = {
    get(name) {
      if (name === "subagent_fork") {
        return {
          name: "subagent_fork",
          parameters: {
            type: "object",
            properties: {
              description: { type: "string" },
              prompt: { type: "string" },
            },
          },
        };
      }
      return undefined;
    },
  };
  const ctx = createMockCtx({ sessionProjections: projections });
  ctx.services.set("sessionProjections", projections);
  ctx.services.set("tools", toolsSvc);
  apply(ctx);
  const state = getEnforcementState(ctx);
  state.rootBrainRoute = {
    provider: "agy",
    model: "gemini-4-argon-high",
  };

  // 1. In a resumed session where subagentModelSelectionPolicy is null,
  // tools/pre-execute must NOT inject provider/model/reasoning_effort (and strips
  // any caller-supplied ones) so dsh-tool-subagent does not throw
  // "child model selection is disabled for this tool instance".
  const resumedBrain = {
    id: "resumed-brain-0",
    depth: 0,
    session: {
      id: "session-disabled",
      messages: [{ role: "user", content: "$workflows mode=DELIVER" }],
    },
  };
  const subagentExec = {
    agent: resumedBrain,
    name: "subagent",
    arguments: {
      description: "Mapear estrutura",
      prompt: "mode=DELIVER depth=1",
      provider: "opencode-go",
      model: "deepseek-v4.1-flash",
      reasoning_effort: "max",
    },
  };
  const decision = await ctx.emit(
    "tools/pre-execute",
    subagentExec,
    async () => ({ kind: "allow" })
  );
  assert.equal(decision.kind, "allow");
  assert.equal(subagentExec.arguments.provider, undefined);
  assert.equal(subagentExec.arguments.model, undefined);
  assert.equal(subagentExec.arguments.reasoning_effort, undefined);

  // 2. When subagent_fork has a fixed-route schema without `provider`,
  // tools/pre-execute keeps arguments clean even when sessionProjections is undefined.
  const depth2Parent = createWorkerAgent("fork-parent-2", 2);
  await requestRoute(ctx, depth2Parent);
  state.agents.get("fork-parent-2").currentProvider = "open-design";
  const forkExec = {
    agent: depth2Parent,
    name: "subagent_fork",
    arguments: {
      description: "fork worker",
      prompt: "mode=DELIVER depth=3",
    },
  };
  await ctx.emit("tools/pre-execute", forkExec, async () => ({
    kind: "allow",
  }));
  assert.equal(forkExec.arguments.provider, undefined);
  assert.equal(forkExec.arguments.model, undefined);
  assert.equal(forkExec.arguments.reasoning_effort, undefined);

  // And onAgentRequest routes the seeded forked child at depth=3 to the parent's
  // active healthy provider (open-design).
  const forkedChild = {
    id: "forked-child-3",
    depth: 3,
    parentId: "fork-parent-2",
    session: {
      header: {
        id: "forked-child-3",
        parentSession: "fork-parent-2",
        delegationDepth: 3,
        isSeeded: true,
      },
      messages: [{ role: "user", content: "mode=DELIVER depth=3" }],
    },
  };
  const forkedRoute = await requestRoute(ctx, forkedChild);
  assert.equal(forkedRoute.provider, "open-design");
  assert.equal(forkedRoute.model, "deepseek-v4.1-flash");
  assert.equal(forkedRoute.reasoningEffort, "max");

  // 3. When depth=1 inherits a rootBrainRoute without reasoningEffort (e.g. agy),
  // any stale reasoningEffort="max" in seedConfig is stripped in agent/request.
  const resumedDepth1 = createWorkerAgent("resumed-d1", 1);
  const d1Resolved = await ctx.emit(
    "agent/request",
    { agent: resumedDepth1, turn: 2, step: 1 },
    async () => ({
      provider: "opencode-go",
      model: "deepseek-v4.1-flash",
      reasoningEffort: "max",
    })
  );
  assert.equal(d1Resolved.provider, "agy");
  assert.equal(d1Resolved.model, "gemini-4-argon-high");
  assert.equal(d1Resolved.reasoningEffort, undefined);

  // 4. Multi-chat isolation: when Chat A (gemini-4-argon-high) and Chat B
  // (claude-opus-5-5-high) both run at depth=0 in the same process, Chat A's
  // depth=1 child stays on Chat A's model and is never hijacked by Chat B.
  const chatA = {
    id: "chat-a-root",
    depth: 0,
    options: { provider: "agy", model: "gemini-4-argon-high" },
    session: { header: { id: "chat-a-root", delegationDepth: 0 } },
  };
  const chatB = {
    id: "chat-b-root",
    depth: 0,
    options: { provider: "agy", model: "claude-opus-5-5-high" },
    session: { header: { id: "chat-b-root", delegationDepth: 0 } },
  };
  await ctx.emit(
    "agent/request",
    { agent: chatA, turn: 1, step: 1 },
    async () => ({ provider: "agy", model: "gemini-4-argon-high" })
  );
  await ctx.emit(
    "agent/request",
    { agent: chatB, turn: 1, step: 1 },
    async () => ({ provider: "agy", model: "claude-opus-5-5-high" })
  );
  const chatAChildD1 = {
    id: "chat-a-child-1",
    depth: 1,
    parentId: "chat-a-root",
    session: {
      header: {
        id: "chat-a-child-1",
        parentSession: "chat-a-root",
        delegationDepth: 1,
      },
      messages: [{ role: "user", content: "mode=DELIVER depth=1" }],
    },
  };
  const chatAChildResolved = await ctx.emit(
    "agent/request",
    { agent: chatAChildD1, turn: 1, step: 2 },
    async () => ({
      provider: "agy",
      model: "gemini-4-argon-high",
      reasoningEffort: "high",
    })
  );
  assert.equal(chatAChildResolved.provider, "agy");
  assert.equal(chatAChildResolved.model, "gemini-4-argon-high");
  assert.equal(chatAChildResolved.reasoningEffort, undefined);

  // 5. onAgentCreated returns undefined (never bails Cordis ctx.serial("agent/created"))
  const createdReturn = await ctx.emit("agent/created", {
    agent: chatA,
    source: "create",
  });
  assert.equal(createdReturn, undefined);

  // 6. Child relay messages ("Agent <id> sent a message: mode=RESEARCH depth=2")
  // and background subagent settlement notices never hijack parent depth or mode.
  const rootWithChildRelays = {
    id: "root-with-relays",
    options: { provider: "agy", model: "gemini-4-argon-high" },
    session: {
      header: {
        type: "session",
        version: 4,
        id: "root-with-relays",
        cwd: "E:\\Repositories\\aera",
      },
      messages: [
        { role: "user", content: "$workflows mode=DELIVER\nCoordinate fronts" },
        {
          role: "user",
          source: {
            kind: "agent-message",
            form: "relay",
            senderSessionId: "child-2",
          },
          content: [
            { type: "text", text: "Agent child-2 sent a message: " },
            {
              type: "text",
              text: "mode=RESEARCH depth=2\nEtapa=4 fechada.\ntopologia etapa=4 frentes=frente_a paralelas=1 despachados=0 profundidade=2 nao_divididas=frente_a:unica",
            },
          ],
        },
        {
          role: "user",
          source: {
            kind: "subagent-settled",
            form: "notice",
            senderSessionId: "child-2",
          },
          content: [
            {
              type: "text",
              text: "Background subagent child-2 finished and will do no further work unless you send it more.",
            },
            { type: "text", text: "Its closing message:" },
            { type: "text", text: "mode=RESEARCH depth=2\nDone." },
          ],
        },
      ],
    },
  };
  await ctx.emit("agent/pre-step", {
    agent: rootWithChildRelays,
    step: 1,
    messages: rootWithChildRelays.session.messages.slice(1),
  });
  const rootRelayState = state.agents.get("root-with-relays");
  assert.equal(rootRelayState.depth, 0);
  assert.equal(rootRelayState.mode, "DELIVER");
  const rootRelayRoute = await ctx.emit(
    "agent/request",
    { agent: rootWithChildRelays, turn: 2, step: 1 },
    async () => ({ provider: "agy", model: "gemini-4-argon-high" })
  );
  assert.equal(rootRelayRoute.provider, "agy");
  assert.equal(rootRelayRoute.model, "gemini-4-argon-high");
});

// --- Provider cooldown windows, transient 5xx retry, and per-chat blast radius ---
// The three tests below pin the false `ALL_WORKER_PROVIDERS_EXHAUSTED` regression:
// a 16-second capacity refusal became a 600-second ban, the first transient 503
// evicted the last healthy provider, and an exhaustion in one chat also stopped
// every other chat tree in the same process.

/** A 429 capacity refusal that tells the caller to retry in 16 seconds. */
const CAPACITY_REFUSAL_16S =
  '429: {"type":"server_error","message":"Upstream request failed: [ttft_admission_refused] the cell is at capacity; retry shortly (after 16 s)"}';

/** A single transient 503 from the upstream billing-scope lookup. */
const TRANSIENT_BILLING_503 =
  '503: {"code":"workspace_billing_scope_unavailable","message":"[code=workspace_billing_scope_unavailable] resolve Billing Scope: Get \\"https://amr-api.open-design.ai/api/internal/billing/scope/svz\\": context deadline exceeded (Client.Timeout exceeded while awaiting headers)","type":"workspace_billing_scope_unavailable"}';

/**
 * `failProvider` with an extra top-level `providerRetryAfterMs`, so a provider
 * that reports its own wait time is visible whether the plugin reads it from the
 * failure payload or from the event envelope.
 */
async function emitProviderFailure(ctx, agent, provider, failure = {}) {
  return ctx.emit("agent/request-error", {
    agent,
    turn: 1,
    step: 1,
    provider,
    failure,
    providerRetryAfterMs: failure.providerRetryAfterMs,
    signal: new AbortController().signal,
  });
}

function coolProvider(state, provider, ms = 600_000) {
  const health = state.providerHealth.get(provider);
  health.status = "cooldown";
  health.cooldownUntil = Date.now() + ms;
  return health;
}

function makeSpyRoot(id) {
  const steers = [];
  return {
    steers,
    root: {
      id,
      options: { provider: "agy", model: "gemini-4-argon-high" },
      session: {
        header: { id, delegationDepth: 0 },
        messages: [{ role: "user", content: "$workflows mode=DELIVER\nCoordinate the fronts." }],
      },
      steer(payload) {
        steers.push(payload);
      },
    },
  };
}

function makeSpyWorker(id, parentId) {
  const cancels = [];
  return {
    cancels,
    worker: createWorkerAgent(id, 2, {
      parentId,
      session: {
        header: { id, delegationDepth: 2, parentSession: parentId },
        messages: [{ role: "user", content: "mode=DELIVER depth=2\nRole: Executor" }],
      },
      cancel(payload) {
        cancels.push(payload);
      },
    }),
  };
}

test("25. Provider cooldown honors the provider's own retry-after instead of a flat 600s ban", async () => {
  const ctx = createMockCtx();
  apply(ctx);
  const state = getEnforcementState(ctx);

  const worker = createWorkerAgent("cooldown-worker-2", 2);
  await requestRoute(ctx, worker);

  const startedAt = Date.now();
  const decision = await emitProviderFailure(ctx, worker, "opencode-go", {
    message: CAPACITY_REFUSAL_16S,
    code: "RATE_LIMIT",
  });
  assert.deepEqual(decision, { kind: "retry" });

  const health = state.providerHealth.get("opencode-go");
  assert.equal(health.status, "cooldown");
  const capacityWindowMs = health.cooldownUntil - startedAt;
  assert.ok(
    capacityWindowMs >= 14_000 && capacityWindowMs <= 18_000,
    `a "retry shortly (after 16 s)" refusal must cool the provider for ~16 s, got ${capacityWindowMs} ms`
  );

  // Still cooling one second later...
  assert.notEqual(
    selectWorkerRoute(state, { now: Date.now() + 1_000 }).provider,
    "opencode-go"
  );
  // ...and back in rotation well before the flat 600 s window would expire.
  assert.equal(
    selectWorkerRoute(state, { now: Date.now() + 17_000 }).provider,
    "opencode-go"
  );

  // An explicit providerRetryAfterMs wins over any default window.
  const explicitCtx = createMockCtx();
  apply(explicitCtx);
  const explicitState = getEnforcementState(explicitCtx);
  const explicitWorker = createWorkerAgent("cooldown-worker-2b", 2);
  await requestRoute(explicitCtx, explicitWorker);
  const explicitStartedAt = Date.now();
  await emitProviderFailure(explicitCtx, explicitWorker, "opencode-go", {
    message: "429 rate limited",
    code: "RATE_LIMIT",
    providerRetryAfterMs: 5_000,
  });
  const explicitWindowMs =
    explicitState.providerHealth.get("opencode-go").cooldownUntil -
    explicitStartedAt;
  assert.ok(
    explicitWindowMs >= 4_000 && explicitWindowMs <= 6_000,
    `an explicit providerRetryAfterMs of 5000 must win, got ${explicitWindowMs} ms`
  );

  // The short transient-5xx window is exported so the intent is inspectable.
  assert.equal(
    typeof enforcement.DEFAULT_TRANSIENT_PROVIDER_COOLDOWN_MS,
    "number",
    "DEFAULT_TRANSIENT_PROVIDER_COOLDOWN_MS must be exported (removing it must fail, not skip)"
  );
  assert.equal(enforcement.DEFAULT_TRANSIENT_PROVIDER_COOLDOWN_MS, 15_000);

  // Signature: (failure, failureMessage, configuredCooldownMs).
  assert.equal(
    typeof enforcement.resolveProviderCooldownMs,
    "function",
    "resolveProviderCooldownMs must be exported (removing it must fail, not skip)"
  );
  assert.equal(
    enforcement.resolveProviderCooldownMs(
      { message: CAPACITY_REFUSAL_16S, code: "RATE_LIMIT" },
      CAPACITY_REFUSAL_16S
    ),
    16_000,
    "resolveProviderCooldownMs must parse the provider's own 16 s retry-after hint"
  );

  // The camel-case alias must be honoured exactly like the primary field.
  assert.equal(
    enforcement.resolveProviderCooldownMs(
      { code: "SERVER", message: "upstream blip", retryAfterMs: 7_000 },
      "upstream blip"
    ),
    7_000,
    "the retryAfterMs alias must be honoured like providerRetryAfterMs"
  );
});

test("28. Hard quota and dead credentials never become transient because the message mentions a 5xx number", async () => {
  const ctx = createMockCtx();
  apply(ctx);
  const state = getEnforcementState(ctx);

  const worker = createWorkerAgent("adversarial-worker-2", 2);
  await requestRoute(ctx, worker);

  // Every other provider is already cooling, so a misclassification would let this
  // hard failure look like a blippable blip and retry the dead account in place.
  coolProvider(state, "opencode-go");
  coolProvider(state, "command-code");
  coolProvider(state, "openai-codex");

  const startedAt = Date.now();
  const decision = await emitProviderFailure(ctx, worker, "open-design", {
    message: "quota exhausted for 500 requests today",
    code: "QUOTA_EXCEEDED",
  });
  // A hard quota wall is a real outage: no in-place retry, straight to exhaustion.
  assert.equal(
    decision,
    undefined,
    "an exhausted quota whose message mentions 500 requests must not retry in place"
  );
  assert.equal(state.allWorkersExhausted, true);

  const cooled = state.providerHealth.get("open-design");
  assert.equal(cooled.status, "cooldown");
  const windowMs = cooled.cooldownUntil - startedAt;
  assert.ok(
    windowMs >= 590_000,
    `a genuine quota exhaustion must keep the full ~600 s window, got ${windowMs} ms`
  );

  // Same trap for an expired credential that happens to mention 502 days.
  const authCtx = createMockCtx();
  apply(authCtx);
  const authState = getEnforcementState(authCtx);
  const authWorker = createWorkerAgent("auth-worker-2", 2);
  await requestRoute(authCtx, authWorker);
  coolProvider(authState, "opencode-go");
  coolProvider(authState, "command-code");
  coolProvider(authState, "openai-codex");

  const authStartedAt = Date.now();
  await emitProviderFailure(authCtx, authWorker, "open-design", {
    message: "401: API key expired after 502 days",
    code: "AUTH",
  });
  const authWindowMs =
    authState.providerHealth.get("open-design").cooldownUntil - authStartedAt;
  assert.ok(
    authWindowMs >= 590_000,
    `an expired credential must keep the full ~600 s window, got ${authWindowMs} ms`
  );

  // The real upstream transient shapes must still be transient.
  assert.equal(
    enforcement.isTransientProviderFailure(
      { code: "SERVER", message: TRANSIENT_BILLING_503 },
      TRANSIENT_BILLING_503
    ),
    true,
    "the real workspace_billing_scope_unavailable 503 must stay transient"
  );
  assert.equal(
    enforcement.isTransientProviderFailure(
      { code: "RATE_LIMIT", message: CAPACITY_REFUSAL_16S },
      CAPACITY_REFUSAL_16S
    ),
    true,
    "the real ttft_admission_refused refusal must stay transient"
  );
});

test("26. A single transient 5xx on the last healthy provider retries in place instead of exhausting every provider", async () => {
  const ctx = createMockCtx();
  apply(ctx);
  const state = getEnforcementState(ctx);

  const chat = makeSpyRoot("retry-root-0");
  const worker = makeSpyWorker("retry-worker-2", "retry-root-0");
  await ctx.emit("agent/created", { agent: chat.root });
  await ctx.emit("agent/created", { agent: worker.worker });
  await requestRoute(ctx, worker.worker);

  // Three providers are already cooling, so this worker only has open-design left.
  coolProvider(state, "opencode-go");
  coolProvider(state, "command-code");
  coolProvider(state, "openai-codex");

  const first = await emitProviderFailure(ctx, worker.worker, "open-design", {
    message: TRANSIENT_BILLING_503,
    code: "SERVER",
  });
  assert.deepEqual(
    first,
    { kind: "retry" },
    "the first transient SERVER failure must retry the same provider in place"
  );
  assert.notEqual(
    state.allWorkersExhausted,
    true,
    "one transient 5xx must not be reported as total worker exhaustion"
  );
  assert.equal(
    state.providerHealth.get("open-design").status,
    "available",
    "one transient 5xx must not evict the last healthy provider"
  );
  assert.equal(chat.steers.length, 0);

  // A second consecutive failure in the same step is a real outage.
  const secondStartedAt = Date.now();
  const second = await emitProviderFailure(ctx, worker.worker, "open-design", {
    message: TRANSIENT_BILLING_503,
    code: "SERVER",
  });
  assert.equal(second, undefined);
  assert.equal(state.allWorkersExhausted, true);

  const cooled = state.providerHealth.get("open-design");
  assert.equal(cooled.status, "cooldown");
  const transientWindowMs = cooled.cooldownUntil - secondStartedAt;
  assert.ok(
    transientWindowMs >= 13_000 && transientWindowMs <= 17_000,
    `a transient 5xx must cool for the short ~15 s window, got ${transientWindowMs} ms`
  );

  assert.equal(chat.steers.length, 1);
  assert.equal(chat.steers[0].source.code, "ALL_WORKER_PROVIDERS_EXHAUSTED");
});

test("27. Worker exhaustion from one chat never steers or interrupts a sibling chat tree", async () => {
  const registry = new AgentRegistry();
  const interruptCalls = [];
  const subagents = {
    async interrupt(childId) {
      interruptCalls.push(String(childId));
    },
    async interruptByParent(childId) {
      interruptCalls.push(String(childId));
    },
  };
  const ctx = createMockCtx({ agents: registry, subagents });
  apply(ctx);
  const state = getEnforcementState(ctx);

  const chatA = makeSpyRoot("chat-a-root");
  const workerA = makeSpyWorker("chat-a-worker", "chat-a-root");
  const chatB = makeSpyRoot("chat-b-root");
  const workerB = makeSpyWorker("chat-b-worker", "chat-b-root");
  for (const agent of [
    chatA.root,
    workerA.worker,
    chatB.root,
    workerB.worker,
  ]) {
    registry.register(agent);
    await ctx.emit("agent/created", { agent });
  }

  // Chat B walks its whole provider roster and is the tree that runs dry.
  assert.deepEqual(
    await failProvider(ctx, workerB.worker, "opencode-go", {
      message: "quota exceeded",
      code: "QUOTA_EXCEEDED",
    }),
    { kind: "retry" }
  );
  assert.deepEqual(
    await failProvider(ctx, workerB.worker, "command-code", {
      message: "quota exceeded",
      code: "QUOTA_EXCEEDED",
    }),
    { kind: "retry" }
  );
  assert.deepEqual(
    await failProvider(ctx, workerB.worker, "open-design", {
      message: "quota exceeded",
      code: "QUOTA_EXCEEDED",
    }),
    { kind: "retry" }
  );
  assert.equal(
    await failProvider(ctx, workerB.worker, "openai-codex", {
      message: "quota exceeded",
      code: "QUOTA_EXCEEDED",
    }),
    undefined
  );
  assert.equal(state.allWorkersExhausted, true);

  // The failing tree is stopped exactly once...
  assert.equal(chatB.steers.length, 1);
  assert.equal(
    chatB.steers[0].source.code,
    "ALL_WORKER_PROVIDERS_EXHAUSTED"
  );

  // ...and the unrelated tree is untouched.
  assert.equal(
    chatA.steers.length,
    0,
    "a different chat tree must never receive the exhaustion steer"
  );
  const touchedChatA =
    interruptCalls.some((childId) => childId.startsWith("chat-a-")) ||
    workerA.cancels.length > 0;
  assert.equal(
    touchedChatA,
    false,
    `an unrelated chat tree must not be interrupted, got ${JSON.stringify(interruptCalls)}`
  );
  const touchedChatB =
    interruptCalls.some((childId) => childId.startsWith("chat-b-worker")) ||
    workerB.cancels.length > 0;
  assert.equal(
    touchedChatB,
    true,
    "the failing chat's own worker must be interrupted"
  );
});

test("29. 10-concurrent per-provider cap overflows the 11th worker to the next provider and returns to the primary once < 10", async () => {
  assert.equal(enforcement.DEFAULT_MAX_CONCURRENT_PER_PROVIDER, 10);

  const ctx = createMockCtx();
  apply(ctx);
  const state = getEnforcementState(ctx);

  const primaryWorkers = [];
  for (let i = 1; i <= 10; i += 1) {
    const w = createWorkerAgent(`w-${i}`, 2, {
      parentId: "root-0",
      status: "running",
    });
    primaryWorkers.push(w);
    const route = await requestRoute(ctx, w);
    await ctx.emit("subagent/start", {
      parentId: "root-0",
      childId: w.id,
      child: w,
      depth: 2,
    });
    assert.equal(route.provider, "opencode-go");
    assert.equal(route.model, "deepseek-v4.1-flash");
    assert.equal(route.reasoningEffort, "max");
  }

  // While 10 workers are active on opencode-go, the 11th worker overflows to command-code
  const w11 = createWorkerAgent("w-11", 2, {
    parentId: "root-0",
    status: "running",
  });
  const route11 = await requestRoute(ctx, w11);
  await ctx.emit("subagent/start", {
    parentId: "root-0",
    childId: w11.id,
    child: w11,
    depth: 2,
  });
  assert.equal(route11.provider, "command-code");
  assert.equal(route11.model, "deepseek/deepseek-v4.1-flash-fast");
  assert.equal(route11.reasoningEffort, "max");
  assert.equal(state.providerHealth.get("opencode-go").status, "available");

  // When command-code and open-design are cooling while opencode-go has 10 active,
  // the next worker overflows to openai-codex (gpt-6-luna) while opencode-go stays available
  coolProvider(state, "command-code");
  coolProvider(state, "open-design");
  const w11Codex = createWorkerAgent("w-11-codex", 2, {
    parentId: "root-0",
    status: "running",
  });
  const routeCodex = await requestRoute(ctx, w11Codex);
  await ctx.emit("subagent/start", {
    parentId: "root-0",
    childId: w11Codex.id,
    child: w11Codex,
    depth: 2,
  });
  assert.equal(routeCodex.provider, "openai-codex");
  assert.equal(routeCodex.model, "gpt-6-luna");
  assert.equal(routeCodex.reasoningEffort, "max");
  assert.equal(state.providerHealth.get("opencode-go").status, "available");

  // Finish one of the 10 workers on opencode-go: active count drops to 9,
  // and the next worker (w-12) immediately routes back to opencode-go
  primaryWorkers[0].status = "completed";
  await ctx.emit("subagent/end", {
    parentId: "root-0",
    childId: "w-1",
    child: primaryWorkers[0],
    stopReason: "completed",
  });
  await ctx.emit("agent/turn-stopping", {
    agent: primaryWorkers[0],
    turn: {
      text: "topologia etapa=2 frentes=w1 paralelas=1 despachados=0 profundidade=2 nao_divididas=w1:unica",
    },
  });

  const w12 = createWorkerAgent("w-12", 2, {
    parentId: "root-0",
    status: "running",
  });
  const route12 = await requestRoute(ctx, w12);
  await ctx.emit("subagent/start", {
    parentId: "root-0",
    childId: w12.id,
    child: w12,
    depth: 2,
  });
  assert.equal(route12.provider, "opencode-go");
  assert.equal(route12.model, "deepseek-v4.1-flash");
  assert.equal(route12.reasoningEffort, "max");
});

test("30. Upstream tier_limit_exceeded / concurrency limit exceeded (11/10) rotates immediately without a 600s ban", async () => {
  const ctx = createMockCtx();
  apply(ctx);
  const state = getEnforcementState(ctx);

  coolProvider(state, "opencode-go");
  coolProvider(state, "command-code");

  const worker = createWorkerAgent("tier-limit-worker-2", 2);
  const initialRoute = await requestRoute(ctx, worker);
  assert.equal(initialRoute.provider, "open-design");

  const tierLimitMessage =
    '400: {"code":"tier_limit_exceeded","message":"[code=tier_limit_exceeded] membership concurrency limit exceeded: 11/10 resets 2026-10-29T13:03:30Z"}';
  const decision = await emitProviderFailure(ctx, worker, "open-design", {
    message: tierLimitMessage,
    code: "INVALID_REQUEST",
  });
  assert.deepEqual(decision, { kind: "retry" });
  assert.equal(state.agents.get("tier-limit-worker-2").currentProvider, "openai-codex");
  assert.equal(state.agents.get("tier-limit-worker-2").currentModel, "gpt-6-luna");
  assert.equal(state.rotations.at(-1).fromProvider, "open-design");
  assert.equal(state.rotations.at(-1).toProvider, "openai-codex");
  assert.equal(state.rotations.at(-1).model, "gpt-6-luna");

  const openDesignHealth = state.providerHealth.get("open-design");
  assert.ok(
    openDesignHealth.status === "available" ||
      openDesignHealth.cooldownUntil === 0,
    `open-design must not be locked in a 600s cooldown, got status=${openDesignHealth.status} cooldownUntil=${openDesignHealth.cooldownUntil}`
  );

  const rotatedRoute = await requestRoute(ctx, worker);
  assert.equal(rotatedRoute.provider, "openai-codex");
  assert.equal(rotatedRoute.model, "gpt-6-luna");
  assert.equal(rotatedRoute.reasoningEffort, "max");
});

test("31. Forked root chat with delegationDepth: 0 and parentSession keeps its own Brain model, stays depth=0, and isolates exhaustion to itself", async () => {
  const registry = new AgentRegistry();
  const ctx = createMockCtx({ agents: registry });
  apply(ctx);
  const state = getEnforcementState(ctx);

  const oldRootSteers = [];
  const oldRoot = {
    id: "old-root",
    depth: 0,
    options: { provider: "opencode-go", model: "deepseek-v4.1-flash" },
    session: {
      header: { id: "old-root", delegationDepth: 0 },
      messages: [{ role: "user", content: "$workflows mode=DELIVER" }],
    },
    steer(payload) {
      oldRootSteers.push(payload);
    },
  };
  registry.register(oldRoot);
  await ctx.emit("agent/created", { agent: oldRoot });
  await ctx.emit(
    "agent/request",
    { agent: oldRoot, turn: 1, step: 1 },
    async () => ({ provider: "opencode-go", model: "deepseek-v4.1-flash" })
  );

  const otherRootSteers = [];
  const otherRoot = {
    id: "other-root",
    depth: 0,
    options: { provider: "agy", model: "claude-opus-5-5-high" },
    session: {
      header: { id: "other-root", delegationDepth: 0 },
      messages: [{ role: "user", content: "$workflows mode=DELIVER" }],
    },
    steer(payload) {
      otherRootSteers.push(payload);
    },
  };
  registry.register(otherRoot);
  await ctx.emit("agent/created", { agent: otherRoot });

  const forkedRootSteers = [];
  const forkedRoot = {
    id: "forked-root",
    options: { provider: "agy", model: "gemini-4-argon-high" },
    session: {
      header: {
        id: "forked-root",
        delegationDepth: 0,
        isSeeded: true,
        parentSession: "old-root",
      },
      messages: [
        {
          role: "user",
          content:
            "$workflows mode=DELIVER\nTranscript history mentioning mode=DELIVER depth=4",
        },
      ],
    },
    steer(payload) {
      forkedRootSteers.push(payload);
    },
  };
  registry.register(forkedRoot);
  await ctx.emit("agent/created", { agent: forkedRoot });
  await ctx.emit("agent/pre-step", {
    agent: forkedRoot,
    step: 0,
    messages: forkedRoot.session.messages,
  });
  assert.equal(state.agents.get("forked-root").depth, 0);

  const forkedRootRoute = await ctx.emit(
    "agent/request",
    { agent: forkedRoot, turn: 1, step: 1 },
    async () => ({ provider: "agy", model: "gemini-4-argon-high" })
  );
  assert.equal(forkedRootRoute.provider, "agy");
  assert.equal(forkedRootRoute.model, "gemini-4-argon-high");

  const forkedChildD1 = {
    id: "forked-child-1",
    depth: 1,
    parentId: "forked-root",
    session: {
      header: {
        id: "forked-child-1",
        delegationDepth: 1,
        parentSession: "forked-root",
      },
      messages: [{ role: "user", content: "mode=DELIVER depth=1" }],
    },
  };
  registry.register(forkedChildD1);
  await ctx.emit("agent/created", { agent: forkedChildD1 });
  const childD1Route = await ctx.emit(
    "agent/request",
    { agent: forkedChildD1, turn: 1, step: 1 },
    async () => ({ provider: "opencode-go", model: "deepseek-v4.1-flash" })
  );
  assert.equal(childD1Route.provider, "agy");
  assert.equal(childD1Route.model, "gemini-4-argon-high");

  const forkedWorkerD2 = createWorkerAgent("forked-worker-2", 2, {
    parentId: "forked-child-1",
    session: {
      header: {
        id: "forked-worker-2",
        delegationDepth: 2,
        parentSession: "forked-child-1",
      },
      messages: [{ role: "user", content: "mode=DELIVER depth=2\nRole: Executor" }],
    },
  });
  registry.register(forkedWorkerD2);
  await ctx.emit("agent/created", { agent: forkedWorkerD2 });
  await requestRoute(ctx, forkedWorkerD2);

  for (const provider of [
    "opencode-go",
    "command-code",
    "open-design",
    "openai-codex",
  ]) {
    await failProvider(ctx, forkedWorkerD2, provider);
  }

  assert.equal(state.allWorkersExhausted, true);
  assert.equal(forkedRootSteers.length, 1);
  assert.equal(
    forkedRootSteers[0].source.code,
    "ALL_WORKER_PROVIDERS_EXHAUSTED"
  );
  assert.equal(otherRootSteers.length, 0);
  assert.equal(oldRootSteers.length, 0);
});




