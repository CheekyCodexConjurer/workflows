import test from "node:test";
import assert from "node:assert/strict";
import {
  name,
  CLOSED_SET_REASONS,
  WORKFLOWS_MODES,
  isRuleFilePath,
  parseTopologyReceipts,
  detectWorkflowsContext,
  inspectWorkflow,
  getEnforcementState,
  apply,
} from "../plugins/dsh-delegation-enforcement/index.mjs";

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
    "budget=0",
    "limite_profundidade",
    "instrucao_usuario",
  ]);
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
    "mode=DELIVER depth=1 budget=3 extra_budget=3\nRole: Stage Coordinator for multiple independent fronts (frentes=core,tests)"
  );
  assert.equal(depth1Ctx.mode, "DELIVER");
  assert.equal(depth1Ctx.depth, 1);
  assert.equal(depth1Ctx.budget, 3);
  assert.equal(depth1Ctx.extraBudget, 3);
  assert.equal(depth1Ctx.isWorkflows, true);
  assert.equal(depth1Ctx.isMultiFront, true);
  assert.equal(depth1Ctx.isCoordinator, true);
  assert.equal(depth1Ctx.role, "coordinator");

  const depth2ExecCtx = detectWorkflowsContext(
    "mode=DELIVER depth=2 budget=1 extra_budget=1\nRole: Executor for Front plugin_core_and_tests"
  );
  assert.equal(depth2ExecCtx.mode, "DELIVER");
  assert.equal(depth2ExecCtx.depth, 2);
  assert.equal(depth2ExecCtx.budget, 1);
  assert.equal(depth2ExecCtx.extraBudget, 1);
  assert.equal(depth2ExecCtx.isMultiFront, false);
  assert.equal(depth2ExecCtx.isCoordinator, false);
  assert.equal(depth2ExecCtx.role, "executor");

  const depth4Ctx = detectWorkflowsContext(
    "mode=DEBUG depth=4 budget=0 extra_budget=0\nRole: Terminal Executor"
  );
  assert.equal(depth4Ctx.mode, "DEBUG");
  assert.equal(depth4Ctx.depth, 4);
  assert.equal(depth4Ctx.budget, 0);
  assert.equal(depth4Ctx.extraBudget, 0);
  assert.equal(depth4Ctx.isCoordinator, false);
  assert.equal(depth4Ctx.role, "terminal_executor");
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
            "mode=DELIVER depth=4 budget=0 extra_budget=0\nRole: Terminal Executor",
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
            "mode=DELIVER depth=2 budget=1 extra_budget=1\nRole: Executor for Front plugin_core_and_tests",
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
            "mode=DELIVER depth=1 budget=4 extra_budget=4\nRole: Mission Coordinator for multiple independent fronts:\n- Front 1: rules\n- Front 2: plugin",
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
            "mode=DELIVER depth=1 budget=3 extra_budget=3\nRole: Coordinator for Front A and Front B",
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
            "mode=DELIVER depth=1 budget=4 extra_budget=4\nRole: Coordinator for multiple independent fronts (Front 1 and Front 2).",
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
            "mode=DELIVER depth=1 budget=2 extra_budget=2\nRole: Coordinator for Front 1 and Front 2",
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
          content: "mode=RESEARCH depth=1 budget=2 extra_budget=2\nResearch Y",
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
            "mode=DELIVER depth=4 budget=1 extra_budget=1\nTerminal task",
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
          content: "mode=DELIVER depth=1 budget=3 extra_budget=3\nImplement feature",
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
          content: "mode=DELIVER depth=1 budget=2 extra_budget=2\nUpdate modules",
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
        { role: "user", content: "mode=DELIVER depth=1 budget=4 extra_budget=2" },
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
        { role: "user", content: "mode=DELIVER depth=4 budget=1 extra_budget=0" },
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
          content: "mode=DELIVER depth=1 budget=2 extra_budget=2\nReview front",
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
    arguments: { description: "Audit 1", prompt: "mode=DELIVER depth=2 budget=1 extra_budget=0" },
  });
  await ctx.emit("tools/pre-execute", {
    agent: parentAgent,
    name: "subagent_fork",
    arguments: { description: "Audit 2", prompt: "mode=DELIVER depth=2 budget=1 extra_budget=0" },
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
        "mode=DELIVER depth=2 budget=1 extra_budget=0\nYOUR FRONT: review_parser\nRead-only verification of the frozen diff.",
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
    "mode=DELIVER depth=1 budget=3 extra_budget=2\nCoordinate duas frentes independentes."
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
            "mode=DELIVER depth=1 budget=3 extra_budget=2\nRole: Mission Coordinator for multiple independent fronts",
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
      prompt: "mode=DELIVER depth=2 budget=1 extra_budget=0",
    },
  });
  await forkCtx.emit("agent/turn-stopping", {
    agent: forkCoordinator,
    turn: { text: "Dispatched one auditor." },
  });
  assert.equal(forkSteers.length, 0);
});
