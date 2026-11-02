import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { isAbsolute, join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  name,
  ABSOLUTE_MAX_DEPTH,
  ABSOLUTE_MAX_ACTIVE_SUBAGENTS,
  CLOSED_SET_REASONS,
  WORKFLOWS_AGENT_ROLES,
  WORKFLOWS_MODES,
  DEFAULT_WORKER_PROVIDERS,
  RULE_FILE_BASENAMES,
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
      const agent = payload?.agent;
      if (agent && !agent.testEnforcementState) {
        agent.testEnforcementState = getEnforcementState(this);
      }
      const arr = listeners.get(eventName) || [];
      let lastResult;
      for (const fn of arr) {
        lastResult = await fn(payload, next);
      }
      return lastResult;
    },
  };
}

function declareWorkfronts(agent, etapa, ids, runtimeState = agent.testEnforcementState) {
  agent.session ??= {};
  agent.session.messages ??= [];
  const content = `workfronts etapa=${etapa} ids=${ids.join(",")}`;
  agent.session.messages.push({
    role: "assistant",
    content,
  });
  const agentState = runtimeState?.agents.get(agent.id);
  if (agentState) {
    const previous = agentState.workfrontPlans.get(etapa);
    const plan = {
      raw: content,
      stage: etapa,
      ids: [...new Set([...(previous?.ids ?? []), ...ids])],
      valid: new Set(ids).size === ids.length,
    };
    agentState.workfrontPlans.set(etapa, plan);
    agentState.latestWorkfrontPlan = plan;
  }
}

function delegatedBrief(mode, depth, front, role = "Role: Executor") {
  const assignedRole =
    /^(principal|coordinator|executor|reviewer)$/.test(String(role).trim())
      ? String(role).trim()
      : /\b(?:independent\s+)?reviewer\b|\bindependent\s+auditor\b/i.test(role)
      ? "reviewer"
      : /\bcoordinator\b/i.test(role)
      ? "coordinator"
      : "executor";
  return `mode=${mode} depth=${depth}\nfront=${front}\nrole=${assignedRole}\n${role}`;
}

test("1. Eligibility detection: parses $workflows headers, delegation headers, coordinator/multi-front cues, and depth=0..3 roles", () => {
  assert.equal(name, "dsh-delegation-enforcement");
  assert.equal(ABSOLUTE_MAX_DEPTH, 3, "the runtime has an absolute depth-three ceiling");
  assert.deepEqual(WORKFLOWS_AGENT_ROLES, [
    "principal",
    "coordinator",
    "executor",
    "reviewer",
  ]);
  assert.equal(ABSOLUTE_MAX_ACTIVE_SUBAGENTS, 20);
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
    "mode=DELIVER depth=1\nfront=mission\nrole=coordinator\nRole: Executor for one assigned front"
  );
  assert.equal(depth1Ctx.mode, "DELIVER");
  assert.equal(depth1Ctx.depth, 1);
  assert.equal(depth1Ctx.hasDelegationHeader, true);
  assert.equal(depth1Ctx.isWorkflows, true);
  assert.equal(depth1Ctx.isMultiFront, false);
  assert.equal(depth1Ctx.isCoordinator, true);
  assert.equal(depth1Ctx.role, "coordinator");

  const depth2ExecCtx = detectWorkflowsContext(
    "mode=DELIVER depth=2\nfront=plugin_core_and_tests\nrole=executor\nRole: Coordinator for multiple independent fronts"
  );
  assert.equal(depth2ExecCtx.mode, "DELIVER");
  assert.equal(depth2ExecCtx.depth, 2);
  assert.equal(depth2ExecCtx.hasDelegationHeader, true);
  assert.equal(depth2ExecCtx.isMultiFront, true, "front cues remain descriptive even though they cannot grant coordinator authority");
  assert.equal(depth2ExecCtx.isCoordinator, false);
  assert.equal(depth2ExecCtx.role, "executor");

  const depth3Ctx = detectWorkflowsContext(
    "mode=DEBUG depth=3\nfront=terminal_work\nrole=executor\nRole: Coordinator"
  );
  assert.equal(depth3Ctx.mode, "DEBUG");
  assert.equal(depth3Ctx.depth, 3);
  assert.equal(depth3Ctx.hasDelegationHeader, true);
  assert.equal(depth3Ctx.isCoordinator, false);
  assert.equal(depth3Ctx.role, "executor");

  const roleMissingCtx = detectWorkflowsContext(
    "mode=DELIVER depth=2\nfront=missing_role\nRole: Coordinator for several fronts"
  );
  assert.equal(roleMissingCtx.role, "executor", "the minimum-privilege default is executor");
  assert.equal(roleMissingCtx.isCoordinator, false, "prose cannot promote the assigned role");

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

test("2. Actual runtime delegation tracking: subagent/start, subagent/end, active children, peakConcurrency, and maxObservedSubtreeDepth up to depth=3", async () => {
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

  // Depth 1 -> Depth 2 -> Depth 3 chain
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
  assert.equal(state.activeSubagentCount, 4);
  assert.equal(state.peakConcurrency, 4);
  assert.equal(state.agents.get("root-0").actualDispatchedInStage, 2);
  assert.equal(state.agents.get("root-0").maxObservedSubtreeDepth, 3);
  assert.equal(state.agents.get("coord-1a").maxObservedSubtreeDepth, 3);
  assert.equal(state.agents.get("exec-3").maxObservedSubtreeDepth, 3);

  // End all children
  for (const childId of ["exec-3", "exec-2", "coord-1b", "coord-1a"]) {
    await ctx.emit("subagent/end", {
      childId,
      stopReason: "completed",
    });
  }

  assert.equal(state.activeSubagentCount, 0);
  assert.equal(state.peakConcurrency, 4);
  assert.equal(state.activeChildIdsByParent.get("root-0").size, 0);
  assert.equal(
    state.delegations.every((d) => d.status === "completed"),
    true
  );
});

test("3. Coordinator vs terminal executor distinction: depth=0..2 multi-front coordinators enforced, depth=3 and atomic single-front tasks exempted", async () => {
  const ctx = createMockCtx();
  apply(ctx);
  const state = getEnforcementState(ctx);

  // Case A: depth=3 terminal executor completes without delegation -> NOT steered
  const termSteers = [];
  const termAgent = {
    id: "term-agent-3",
    depth: 3,
    session: {
      header: { delegationDepth: 3 },
      messages: [
        {
          role: "user",
          content:
            "mode=DELIVER depth=3\nfront=terminal_front\nrole=executor\nRole: Terminal Executor",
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
      text: "topologia etapa=2 frentes=leaf paralelas=1 despachados=0 profundidade=3 nao_divididas=leaf:limite_profundidade",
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
            "mode=DELIVER depth=2\nfront=plugin_core_and_tests\nrole=executor\nRole: Executor for Front plugin_core_and_tests",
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
          "mode=DELIVER depth=1\nfront=mission_fixture\nrole=coordinator\nRole: Mission Coordinator for multiple independent fronts:\n- Front 1: rules\n- Front 2: plugin",
        },
      ],
    },
    steer(payload) {
      coordSteers.push(payload);
    },
  };

  await admitWorkerThroughNativeStart(ctx, coordAgent);
  await ctx.emit("agent/created", { agent: coordAgent });
  declareWorkfronts(coordAgent, 2, ["rules_front", "plugin_front"]);
  await ctx.emit("agent/pre-step", { agent: coordAgent, step: 0 });
  await ctx.emit("agent/turn-stopping", {
    agent: coordAgent,
    turn: {
      text: "workfronts etapa=2 ids=rules_front,plugin_front\ntopologia etapa=2 frentes=rules_front,plugin_front paralelas=2 despachados=0 profundidade=1 nao_divididas=nenhuma\nI did everything myself without delegating.",
    },
  });
  assert.equal(coordSteers.length, 1);
  assert.equal(coordSteers[0].source.code, "INVALID_NAO_DIVIDIDAS_REASON");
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
            "mode=DELIVER depth=1\nfront=front_pair\nrole=coordinator\nRole: Coordinator for Front A and Front B",
        },
      ],
    },
    steer(payload) {
      steers.push(payload);
    },
  };

  await admitWorkerThroughNativeStart(ctx, agent);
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

test("4a. An invalid earlier-stage receipt cannot authorize a later-stage plan in the same response", async () => {
  const ctx = createMockCtx();
  apply(ctx);
  const state = getEnforcementState(ctx);
  const agent = {
    id: "fabricated-stage-transition-root",
    depth: 0,
    session: {
      header: { id: "fabricated-stage-transition-root", delegationDepth: 0 },
      messages: [
        { role: "user", content: "$workflows mode=DELIVER\nComplete the staged work." },
      ],
    },
    steer() {},
  };

  await ctx.emit("agent/created", { agent });
  await ctx.emit("agent/pre-step", { agent, step: 0, turn: 1 });
  declareWorkfronts(agent, 1, ["a"]);
  assert.equal(state.delegations.filter((entry) => entry.parentId === agent.id).length, 0);

  await ctx.emit("agent/turn-stopping", {
    agent,
    turn: {
      text: "topologia etapa=1 frentes=a paralelas=1 despachados=1 profundidade=1 nao_divididas=nenhuma\nworkfronts etapa=2 ids=b",
    },
  });

  const agentState = state.agents.get(agent.id);
  assert.equal(state.steers.at(-1).code, "FABRICATED_RECEIPT_DESPACHADOS");
  assert.equal(agentState.completedWorkfrontStages.has(1), false);
  assert.equal(agentState.workfrontPlans.has(2), false);
  assert.equal(agentState.latestWorkfrontPlan.stage, 1);

  // A stale stored later plan must still be non-authorizing while stage one is open.
  const staleLaterPlan = { raw: "workfronts etapa=2 ids=b", stage: 2, ids: ["b"], valid: true };
  agentState.workfrontPlans.set(2, staleLaterPlan);
  agentState.latestWorkfrontPlan = staleLaterPlan;
  await ctx.emit("agent/pre-step", { agent, step: 0, turn: 2 });
  let nextCalls = 0;
  const denied = await ctx.emit(
    "tools/pre-execute",
    {
      agent,
      name: "subagent",
      arguments: { prompt: delegatedBrief("DELIVER", 1, "b", "executor") },
    },
    async () => {
      nextCalls += 1;
      return { kind: "allow" };
    }
  );
  assert.equal(denied.kind, "deny");
  assert.equal(denied.info.code, "WORKFRONT_PLAN_REQUIRED");
  assert.equal(nextCalls, 0);
});

test("4b. Recursive workfront plans and admissions hard-cap four subfronts despite config overrides", async () => {
  const ctx = createMockCtx();
  apply(ctx, { maxRecursiveSubfrontsPerStage: 10 });
  const state = getEnforcementState(ctx);
  const coordinator = createWorkerAgent(
    "recursive-subfront-limit-coordinator",
    1,
    {},
    "coordinator"
  );
  await admitWorkerThroughNativeStart(ctx, coordinator);
  const coordinatorState = state.agents.get(coordinator.id);
  const oversizedIds = ["front_a", "front_b", "front_c", "front_d", "front_e"];

  await ctx.emit("agent/turn-stopping", {
    agent: coordinator,
    turn: { text: `workfronts etapa=1 ids=${oversizedIds.join(",")}` },
  });
  assert.equal(coordinatorState.workfrontPlans.has(1), false);
  assert.equal(state.steers.at(-1).code, "RECURSIVE_SUBFRONT_LIMIT_EXCEEDED");

  const oversizedPlan = {
    raw: `workfronts etapa=1 ids=${oversizedIds.join(",")}`,
    stage: 1,
    ids: oversizedIds,
    valid: true,
  };
  coordinatorState.workfrontPlans.set(1, oversizedPlan);
  coordinatorState.latestWorkfrontPlan = oversizedPlan;
  let nextCalls = 0;
  const denied = await ctx.emit(
    "tools/pre-execute",
    {
      agent: coordinator,
      name: "subagent",
      arguments: {
        prompt: delegatedBrief("DELIVER", 2, "front_a", "executor"),
      },
    },
    async () => {
      nextCalls += 1;
      return { kind: "allow" };
    }
  );
  assert.equal(denied.kind, "deny");
  assert.equal(denied.info.code, "RECURSIVE_SUBFRONT_LIMIT_EXCEEDED");
  assert.equal(nextCalls, 0);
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

test("topology receipts reject unlisted or duplicated nao_divididas fronts", () => {
  const unlistedFront = parseTopologyReceipts(
    "topologia etapa=1 frentes=alpha paralelas=1 despachados=0 profundidade=0 nao_divididas=alpha:dependente,ghost:dependente"
  );
  const duplicateFront = parseTopologyReceipts(
    "topologia etapa=1 frentes=alpha paralelas=1 despachados=0 profundidade=0 nao_divididas=alpha:dependente,alpha:sequenciada"
  );

  assert.equal(unlistedFront[0].validClosedFrontEntries, false);
  assert.equal(duplicateFront[0].validClosedFrontEntries, false);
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
            "mode=DELIVER depth=1\nfront=multi_front_fixture\nrole=coordinator\nRole: Coordinator for multiple independent fronts (Front 1 and Front 2).",
        },
      ],
    },
    steer(payload) {
      steers.push(payload);
    },
  };

  await admitWorkerThroughNativeStart(ctx, agent);
  await ctx.emit("agent/created", { agent });
  declareWorkfronts(agent, 2, ["front_one", "front_two"]);
  await ctx.emit("agent/pre-step", { agent, step: 0 });

  // Attempt 1 -> Steer 1
  await ctx.emit("agent/turn-stopping", {
    agent,
    turn: { text: "workfronts etapa=2 ids=front_one,front_two\ntopologia etapa=2 frentes=front_one,front_two paralelas=2 despachados=0 profundidade=1 nao_divididas=nenhuma\nAttempt 1 without delegating." },
  });
  assert.equal(steers.length, 1);
  assert.equal(state.violations.length, 0);

  // Steered continuation pre-step -> Attempt 2 -> Steer 2
  await ctx.emit("agent/pre-step", { agent, step: 0 });
  await ctx.emit("agent/turn-stopping", {
    agent,
    turn: { text: "workfronts etapa=2 ids=front_one,front_two\ntopologia etapa=2 frentes=front_one,front_two paralelas=2 despachados=0 profundidade=1 nao_divididas=nenhuma\nAttempt 2 still without delegating." },
  });
  assert.equal(steers.length, 2);
  assert.equal(state.violations.length, 0);

  // Steered continuation pre-step -> Attempt 3 -> NO steer, records blocker violation
  await ctx.emit("agent/pre-step", { agent, step: 0 });
  await ctx.emit("agent/turn-stopping", {
    agent,
    turn: { text: "workfronts etapa=2 ids=front_one,front_two\ntopologia etapa=2 frentes=front_one,front_two paralelas=2 despachados=0 profundidade=1 nao_divididas=nenhuma\nAttempt 3 still refusing to delegate." },
  });
  assert.equal(steers.length, 2);
  assert.equal(state.violations.length, 1);
  assert.equal(state.violations[0].code, "POLICY_VIOLATION_MAX_RETRIES");
  assert.equal(
    state.violations[0].violationCode,
    "INVALID_NAO_DIVIDIDAS_REASON"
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
            "mode=DELIVER depth=1\nfront=front_pair\nrole=coordinator\nRole: Coordinator for Front 1 and Front 2",
        },
      ],
    },
    steer(p) {
      steersB.push(p);
    },
  };

  await admitWorkerThroughNativeStart(ctx, parentB);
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
          content: "mode=RESEARCH depth=1\nfront=research_mission\nrole=coordinator\nResearch Y",
        },
      ],
    },
  };
  await admitWorkerThroughNativeStart(ctx, researchAgent);

  // RESEARCH allows subagent delegation (for read-only research subagents) and read tools
  declareWorkfronts(researchAgent, 1, ["research_child"]);
  let nextCalled = false;
  const allowResearchSubagent = await ctx.emit(
    "tools/pre-execute",
    {
      agent: researchAgent,
      name: "subagent",
      arguments: {
        description: "research child",
        prompt: delegatedBrief("RESEARCH", 2, "research_child", "Role: Read-only researcher"),
      },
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

test("9. depth=3 cutoff: denies subagent and subagent_fork with DEPTH_LIMIT_REACHED while allowing terminal read/write/pwsh tools", async () => {
  const ctx = createMockCtx();
  apply(ctx);
  const state = getEnforcementState(ctx);

  const depth3Agent = {
    id: "leaf-3",
    depth: 3,
    session: {
      header: { delegationDepth: 3 },
      messages: [
        {
          role: "user",
          content:
            "mode=DELIVER depth=3\nTerminal task",
        },
      ],
    },
  };
  await ctx.emit("agent/created", { agent: depth3Agent });

  const denySub = await ctx.emit("tools/pre-execute", {
    agent: depth3Agent,
    name: "subagent",
    arguments: { description: "depth 4", prompt: "illegal" },
  });
  assert.equal(denySub?.kind, "deny");
  assert.equal(denySub?.info?.name, "SubagentDepthError");
  assert.equal(denySub?.info?.code, "DEPTH_LIMIT_REACHED");

  const denyFork = await ctx.emit("tools/pre-execute", {
    agent: depth3Agent,
    name: "subagent_fork",
    arguments: { description: "depth 4 fork", prompt: "illegal" },
  });
  assert.equal(denyFork?.kind, "deny");
  assert.equal(denyFork?.info?.code, "DEPTH_LIMIT_REACHED");

  // Terminal tools (read, write, pwsh) remain available at depth=3 in DELIVER mode
  for (const toolName of ["read", "write", "pwsh"]) {
    let executed = false;
    await ctx.emit(
      "tools/pre-execute",
      {
        agent: depth3Agent,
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

test("10. Product-read and path counts alone do not create delegation obligations", async () => {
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
    const result = await ctx.emit("tools/pre-execute", {
      agent: coordinator,
      name: "read",
      arguments: { file_path: rulePath },
    });
    assert.equal(result.kind, "allow");
  }
  // Any number of product reads can be appropriate to one coherent front.
  for (let i = 1; i <= 12; i += 1) {
    let nextCalls = 0;
    const result = await ctx.emit(
      "tools/pre-execute",
      {
        agent: coordinator,
        name: "read",
        arguments: { file_path: `src/part-${i}.js` },
      },
      async () => {
        nextCalls += 1;
        return { kind: "allow" };
      }
    );
    assert.equal(result.kind, "allow");
    assert.equal(nextCalls, 1);
  }

  await ctx.emit("agent/turn-stopping", {
    agent: coordinator,
    turn: {
      text: "topologia etapa=1 frentes=feature_scope paralelas=1 despachados=0 profundidade=1 nao_divididas=feature_scope:unica",
    },
  });

  assert.equal(steers.length, 0);
  // Different paths alone do not prove independent parallel fronts either.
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

  await ctx.emit("agent/turn-stopping", {
    agent: seqCoordinator,
    turn: {
      text: "topologia etapa=1 frentes=combined_modules paralelas=1 despachados=0 profundidade=1 nao_divididas=combined_modules:unica",
    },
  });

  assert.equal(seqSteers.length, 0);
  assert.equal(state.toolBlocks.some((block) => block.code === "SEQUENTIAL_EXECUTION_VIOLATION"), false);
});

test("11. Workflow parallelism enforcement: blocks sequential await agent() in workflow tool, resists prompt-text bypasses, and enforces PLANNING/depth=3 on workflow", async () => {
  const ctx = createMockCtx();
  apply(ctx);
  const state = getEnforcementState(ctx);

  // A. Parallel plan with sequential await agent(...) calls (even when prompt text mentions parallel( / Promise.all() ) -> DENIED
  const sneakyPromptScript = [
    "phase('revisao');",
    "const common = 'Do not use parallel( or Promise.all( inside your report.';",
    "const a = await agent(`mode=DELIVER depth=2",
    "front=seq_front_a",
    "role=reviewer",
    "${common}",
    "Front A`, { label: 'rev-a', phase: 'revisao' });",
    "const b = await agent(`mode=DELIVER depth=2",
    "front=seq_front_b",
    "role=reviewer",
    "${common}",
    "Front B`, { label: 'rev-b', phase: 'revisao' });",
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

  // F. Runtime tools/pre-execute blocks sequential workflow, blocks workflow in PLANNING and at depth=3, and returns { kind: 'allow' } when next is omitted
  const deliverAgent = {
    id: "wf-deliver-1",
    depth: 1,
    session: {
      header: { delegationDepth: 1 },
      messages: [
        { role: "user", content: "mode=DELIVER depth=1\nfront=workflow_mission\nrole=coordinator" },
      ],
    },
  };
  await admitWorkerThroughNativeStart(ctx, deliverAgent);
  declareWorkfronts(deliverAgent, 1, ["seq_front_a", "seq_front_b"]);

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
  await ctx.emit("agent/turn-stopping", {
    agent: deliverAgent,
    turn: {
      text: "topologia etapa=1 frentes=seq_front_a,seq_front_b paralelas=1 despachados=0 profundidade=1 nao_divididas=seq_front_a:dependente,seq_front_b:dependente",
    },
  });

  declareWorkfronts(deliverAgent, 2, ["parallel_front_a", "parallel_front_b"]);
  const allowParallelWf = await ctx.emit("tools/pre-execute", {
    agent: deliverAgent,
    name: "workflow",
    arguments: {
      meta: { name: "par-wf", description: "Revisao em paralelo" },
      script: [
        "return await parallel([",
        "  () => agent(`mode=DELIVER depth=2",
        "front=parallel_front_a",
        "role=executor`),",
        "  () => agent(`mode=DELIVER depth=2",
        "front=parallel_front_b",
        "role=executor`),",
        "]);",
      ].join("\n"),
    },
  });
  assert.equal(allowParallelWf?.kind, "allow");
  assert.equal(state.agents.get("wf-deliver-1").turnDelegations, 1);

  // Escaped newline literals are what the workflow JavaScript executes; the
  // front parser must decode them as the canonical second brief line.
  const escapedWorkflowAgent = {
    id: "wf-escaped-1",
    depth: 1,
    session: {
      header: { delegationDepth: 1 },
      messages: [{ role: "user", content: "mode=DELIVER depth=1\nfront=escaped_mission\nrole=coordinator" }],
    },
  };
  await admitWorkerThroughNativeStart(ctx, escapedWorkflowAgent);
  declareWorkfronts(escapedWorkflowAgent, 1, ["escaped_front_a", "escaped_front_b"]);
  const escapedParallelWf = await ctx.emit("tools/pre-execute", {
    agent: escapedWorkflowAgent,
    name: "workflow",
    arguments: {
      meta: { name: "escaped-parallel", description: "Two independent fronts" },
      script: "return await parallel([() => agent('mode=DELIVER depth=2\nfront=escaped_front_a\nrole=executor'), () => agent('mode=DELIVER depth=2\nfront=escaped_front_b\nrole=executor')]);",
    },
  });
  assert.equal(escapedParallelWf.kind, "allow");

  // A stray front string elsewhere in the script cannot authorize children
  // whose briefs omit the canonical mode/depth + front lines.
  const looseFrontAgent = {
    id: "wf-loose-front-1",
    depth: 1,
    session: {
      header: { delegationDepth: 1 },
      messages: [{ role: "user", content: "mode=DELIVER depth=1\nfront=loose_mission\nrole=coordinator" }],
    },
  };
  await admitWorkerThroughNativeStart(ctx, looseFrontAgent);
  declareWorkfronts(looseFrontAgent, 1, ["loose_front_a", "loose_front_b"]);
  let looseNextCalls = 0;
  const looseFrontWf = await ctx.emit(
    "tools/pre-execute",
    {
      agent: looseFrontAgent,
      name: "workflow",
      arguments: {
        meta: { name: "loose-front", description: "Two fronts" },
        script: "const note = 'front=loose_front_a'; return await parallel([() => agent('missing brief A'), () => agent('missing brief B')]);",
      },
    },
    async () => {
      looseNextCalls += 1;
      return { kind: "allow" };
    }
  );
  assert.equal(looseFrontWf.kind, "deny");
  assert.equal(looseFrontWf.info.code, "WORKFRONT_ASSIGNMENT_REQUIRED");
  assert.equal(looseNextCalls, 0);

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

  const depth3Agent = {
    id: "wf-leaf-3",
    depth: 3,
    session: {
      header: { delegationDepth: 3 },
      messages: [
        { role: "user", content: "mode=DELIVER depth=3" },
      ],
    },
  };
  await ctx.emit("agent/created", { agent: depth3Agent });
  const denyDepth3Wf = await ctx.emit("tools/pre-execute", {
    agent: depth3Agent,
    name: "workflow",
    arguments: {
      meta: { name: "d3-wf", description: "test" },
      script: "return await parallel([() => agent('a'), () => agent('b')]);",
    },
  });
  assert.equal(denyDepth3Wf?.kind, "deny");
  assert.equal(denyDepth3Wf?.info?.code, "DEPTH_LIMIT_REACHED");
});

test("12. Subagent fork lifecycle: reads stay uncapped and bare subagent/start resolves parentSession from the child header", async () => {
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
          content: "mode=DELIVER depth=1\nfront=review_mission\nrole=coordinator\nReview front",
        },
      ],
    },
    steer(payload) {
      steers.push(payload);
    },
  };
  agentsMap.set(parentAgent.id, parentAgent);

  await admitWorkerThroughNativeStart(ctx, parentAgent);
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
  // Several reads do not create a delegation or steering requirement by themselves.
  declareWorkfronts(parentAgent, 1, ["review_scope"]);
  await ctx.emit("agent/turn-stopping", {
    agent: parentAgent,
    turn: {
      text: "topologia etapa=1 frentes=review_scope paralelas=1 despachados=0 profundidade=1 nao_divididas=review_scope:unica",
    },
  });
  assert.equal(steers.length, 0);

  // Continuation step (step: 2 in same turn): agent complies by calling subagent_fork twice
  await ctx.emit("agent/pre-step", { agent: parentAgent, step: 2 });
  declareWorkfronts(parentAgent, 2, ["audit_1", "audit_2"]);
  // Simulate bare DSH subagent/start event { runId, provider, id, local } without parentId.
  const child1 = {
    id: "fork-child-1",
    status: "running",
    session: {
      header: {
        id: "fork-child-1",
        parentSession: "reviewer-d1",
        delegationDepth: 2,
      },
      messages: [
        { role: "user", content: delegatedBrief("DELIVER", 2, "audit_1", "Role: Independent Auditor") },
      ],
    },
  };
  const child2 = {
    id: "fork-child-2",
    status: "running",
    session: {
      header: {
        id: "fork-child-2",
        parentSession: "reviewer-d1",
        delegationDepth: 2,
      },
      messages: [
        { role: "user", content: delegatedBrief("DELIVER", 2, "audit_2", "Role: Independent Auditor") },
      ],
    },
  };
  agentsMap.set(child1.id, child1);
  agentsMap.set(child2.id, child2);
  for (const [frontId, child, runId] of [
    ["audit_1", child1, "run-fork-1"],
    ["audit_2", child2, "run-fork-2"],
  ]) {
    await ctx.emit(
      "tools/pre-execute",
      {
        agent: parentAgent,
        name: "subagent_fork",
        arguments: {
          description: `Audit ${frontId}`,
          prompt: delegatedBrief("DELIVER", 2, frontId, "Role: Independent Auditor"),
        },
      },
      async () => {
        await ctx.emit("subagent/start", {
          runId,
          provider: "deepseek",
          id: child.id,
          local: true,
        });
        return { kind: "allow" };
      }
    );
  }

  const parentState = state.agents.get("reviewer-d1");
  assert.ok(parentState.actualDispatchedInStage >= 2);
  assert.equal(state.activeChildIdsByParent.get("reviewer-d1")?.has("fork-child-1"), true);

  // End both children and finish turn at step 3 without a redundant steer.
  child1.status = "inactive";
  await ctx.emit("subagent/end", {
    runId: "run-fork-1",
    id: "fork-child-1",
    status: "completed",
  });
  child2.status = "inactive";
  await ctx.emit("subagent/end", {
    runId: "run-fork-2",
    id: "fork-child-2",
    status: "completed",
  });

  await ctx.emit("agent/pre-step", { agent: parentAgent, step: 3 });
  await ctx.emit("agent/turn-stopping", {
    agent: parentAgent,
    turn: {
      text: "topologia etapa=2 frentes=audit_1,audit_2 paralelas=2 despachados=2 profundidade=2 nao_divididas=nenhuma",
    },
  });
  assert.equal(steers.length, 0, `No read-count steer is emitted before or after delegation: ${JSON.stringify(state.steers)}`);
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
        "mode=DELIVER depth=2\nfront=review_parser\nrole=reviewer\nRead-only verification of the frozen diff.",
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
    "mode=DELIVER depth=1\nfront=independent_pair\nrole=coordinator\nCoordinate duas frentes independentes."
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
            "mode=DELIVER depth=1\nfront=mission_fixture\nrole=coordinator\nRole: Mission Coordinator for multiple independent fronts",
        },
      ],
    },
    steer(p) {
      forkSteers.push(p);
    },
  };
  await admitWorkerThroughNativeStart(forkCtx, forkCoordinator);
  await forkCtx.emit("agent/created", { agent: forkCoordinator });
  await forkCtx.emit("agent/pre-step", { agent: forkCoordinator, step: 1 });
  declareWorkfronts(forkCoordinator, 1, ["audit_front"]);
  await forkCtx.emit(
    "tools/pre-execute",
    {
      agent: forkCoordinator,
      name: "subagent_fork",
      arguments: {
        description: "audit",
        prompt: delegatedBrief("DELIVER", 2, "audit_front", "Role: Independent Auditor"),
      },
    },
    async () => {
      await forkCtx.emit("subagent/start", {
        parentId: forkCoordinator.id,
        childId: "fork-live-child",
        prompt: delegatedBrief("DELIVER", 2, "audit_front", "Role: Independent Auditor"),
        depth: 2,
      });
      return { kind: "allow" };
    }
  );
  await forkCtx.emit("agent/turn-stopping", {
    agent: forkCoordinator,
    turn: {
      text: "topologia etapa=1 frentes=audit_front paralelas=1 despachados=1 profundidade=2 nao_divididas=nenhuma",
    },
  });
  assert.equal(forkSteers.length, 0);
});

const WORKER_ROUTES = [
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

function createWorkerAgent(id, depth, overrides = {}, assignedRole = "executor") {
  const role = depth === 0 ? "principal" : assignedRole;
  return {
    id,
    depth,
    session: {
      header: { id, delegationDepth: depth },
      messages: [
        {
          role: "user",
          content: `mode=DELIVER depth=${depth}\nfront=${id}\nrole=${role}\nRole: ${role} for Front ${id}`,
        },
      ],
    },
    ...overrides,
  };
}

async function admitWorkerThroughNativeStart(ctx, targetAgent, options = {}) {
  if (targetAgent.depth === 0) {
    await ctx.emit("agent/created", { agent: targetAgent });
    return targetAgent;
  }

  const targetPrompt = targetAgent.session?.messages?.[0]?.content ?? "";
  const header = /^mode=(PLANNING|DELIVER|DEBUG|RESEARCH) depth=([1-3])$/m.exec(targetPrompt);
  assert.ok(header, "a seeded worker uses the canonical delegation header");
  const mode = header[1];
  const fixtureRootId = `native-fixture-root-${targetAgent.id}`;
  let parent = options.principal ?? createWorkerAgent(fixtureRootId, 0, {
    session: {
      header: { id: fixtureRootId, delegationDepth: 0, origin: "user" },
      messages: [{ role: "user", content: `$workflows mode=${mode}\nNative assignment fixture.` }],
    },
  }, "principal");
  parent.session ??= {};
  parent.session.header ??= { id: parent.id, delegationDepth: 0, origin: "user" };
  parent.session.messages ??= [{ role: "user", content: `$workflows mode=${mode}\nNative assignment fixture.` }];
  await ctx.emit("agent/created", { agent: parent });
  await ctx.emit("agent/pre-step", { agent: parent, step: 0 });

  for (let childDepth = 1; childDepth <= targetAgent.depth; childDepth += 1) {
    const isTarget = childDepth === targetAgent.depth;
    const child = isTarget
      ? targetAgent
      : createWorkerAgent(
          `native-fixture-${targetAgent.id}-${childDepth}`,
          childDepth,
          {},
          "coordinator"
        );
    const prompt = child.session.messages[0].content;
    const front = /^mode=\w+ depth=\d+\nfront=([a-z0-9_-]+)/.exec(prompt)?.[1];
    assert.ok(front, "the assigned front is on the child's canonical second line");
    child.parentId = parent.id;
    child.session ??= {};
    child.session.header ??= { id: child.id, delegationDepth: childDepth };
    child.session.header.parentSession = parent.id;
    child.session.header.origin = "subagent";
    declareWorkfronts(parent, childDepth, [front]);

    let nextCalls = 0;
    const decision = await ctx.emit(
      "tools/pre-execute",
      { agent: parent, name: "subagent", arguments: { prompt } },
      async () => {
        nextCalls += 1;
        await ctx.emit("agent/created", { agent: child });
        await ctx.emit("subagent/start", {
          runId: `native-fixture-run-${child.id}`,
          childId: child.id,
          parentId: parent.id,
          parent,
          child,
          prompt,
          depth: childDepth,
        });
        await ctx.emit("agent/pre-step", { agent: child, step: 0, prompt });
        await ctx.emit("subagent/end", {
          runId: `native-fixture-run-${child.id}`,
          childId: child.id,
          parentId: parent.id,
          stopReason: "completed",
        });
        return { kind: "allow" };
      }
    );
    assert.equal(decision?.kind, "allow", `native fixture start for ${child.id}`);
    assert.equal(nextCalls, 1);
    parent = child;
  }

  return targetAgent;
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

test("15. Model-route decision (depth only) and the frozen single-route pool: only depth=0 keeps the user's model", () => {
  assert.deepEqual(DEFAULT_WORKER_PROVIDERS, WORKER_ROUTES);
  assert.equal(Object.isFrozen(DEFAULT_WORKER_PROVIDERS), true);
  assert.equal(DEFAULT_WORKER_PROVIDERS.length, 1);
  assert.equal(Object.isFrozen(DEFAULT_WORKER_PROVIDERS[0]), true);

  // Only depth=0 (and a non-delegated/negative reading) keeps the own model
  for (const depth of [0, -1]) {
    assert.equal(shouldUseWorkerPool(depth), false);
    assert.equal(shouldUseWorkerPool(depth, true, true), false);
    assert.equal(shouldUseWorkerPool(depth, false, false), false);
  }

  // depth=1..3 all take the shared worker model, even while orchestrating
  // sub-fronts: the route never decides the coordination role.
  for (const depth of [1, 2, 3, "1", "2"]) {
    assert.equal(shouldUseWorkerPool(depth), true);
    assert.equal(shouldUseWorkerPool(depth, true, true), true);
    assert.equal(shouldUseWorkerPool(depth, false, false), true);
  }

  const state = createRouteState();
  assert.deepEqual(selectWorkerRoute(state), WORKER_ROUTES[0]);

  // Excluding a provider that is not in the pool changes nothing
  assert.deepEqual(
    selectWorkerRoute(state, { excludeProviders: new Set(["opencode-go"]) }),
    WORKER_ROUTES[0]
  );  // Excluding the only worker provider leaves nothing to route to
  assert.equal(
    selectWorkerRoute(state, {
      excludeProviders: new Set(DEFAULT_WORKER_PROVIDERS.map((r) => r.provider)),
    }),
    null
  );
  // The only route stays selectable until it actually enters cooldown
  state.providerHealth.get("openai-codex").status = "cooldown";
  state.providerHealth.get("openai-codex").cooldownUntil = Date.now() + 60_000;
  assert.equal(selectWorkerRoute(state), null);
});


test("16. agent/request routes the model by depth: only depth=0 keeps the user's model, every depth>=1 agent (mission coordinator, executor, reviewer) shares openai-codex/gpt-6-luna at effort max while keeping its own role", async () => {
  const agentsMap = new Map();
  const ctx = createMockCtx({ agents: agentsMap });
  apply(ctx);
  const state = getEnforcementState(ctx);

  // depth=0 Brain: keeps the model the user chose and records it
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

  // depth=1 mission coordinator: shares the worker model, keeps orchestrating
  const coordinator = {
    id: "coord-1",
    depth: 1,
    session: {
      header: { delegationDepth: 1 },
      messages: [
        {
          role: "user",
          content:
            "mode=DELIVER depth=1\nfront=mission_fixture\nrole=coordinator\nRole: Mission Coordinator for multiple independent fronts:\n- Front 1: parser\n- Front 2: validator",
        },
      ],
    },
  };
  const coordinatorResolved = await requestRoute(ctx, coordinator);
  assert.equal(coordinatorResolved.provider, "openai-codex");
  assert.equal(coordinatorResolved.model, "gpt-6-luna");
  assert.equal(coordinatorResolved.reasoningEffort, "max");
  assert.notEqual(coordinatorResolved.provider, state.rootBrainRoute.provider);
  assert.notEqual(coordinatorResolved.model, state.rootBrainRoute.model);
  // The shared model route never demotes the depth=1 coordinator role.
  assert.equal(state.agents.get("coord-1").isCoordinator, true);
  assert.equal(state.agents.get("coord-1").isMultiFront, true);

  // The depth=0 route is never inherited even when the seed config asks for it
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
            "mode=DELIVER depth=1\nfront=mission_fixture\nrole=coordinator\nRole: Mission Coordinator for two independent fronts",
        },
      ],
    },
  };
  const freshResolved = await freshCtx.emit(
    "agent/request",
    { agent: freshCoordinator },
    async () => ({ provider: "acme", model: "acme-1" })
  );
  assert.equal(freshResolved.provider, "openai-codex");
  assert.equal(freshResolved.model, "gpt-6-luna");
  assert.equal(freshResolved.reasoningEffort, "max");

  // depth=1 direct executor: uses the shared worker route, stays an executor
  const executor = createWorkerAgent("exec-1", 1);
  const executorResolved = await requestRoute(ctx, executor);
  assert.equal(executorResolved.provider, "openai-codex");
  assert.equal(executorResolved.model, "gpt-6-luna");
  assert.equal(executorResolved.reasoningEffort, "max");
  assert.equal(shouldUseWorkerPool(1), true);

  // depth=1 direct reviewer: shares the worker route as well
  const reviewer = {
    id: "reviewer-1",
    depth: 1,
    session: {
      header: { delegationDepth: 1 },
      messages: [
        {
          role: "user",
          content:
            "mode=DELIVER depth=1\nfront=reviewer_front\nrole=reviewer\nRole: Independent Reviewer\nread-only reviewer of the frozen diff",
        },
      ],
    },
  };
  const reviewerResolved = await requestRoute(ctx, reviewer);
  assert.equal(reviewerResolved.provider, "openai-codex");
  assert.equal(reviewerResolved.model, "gpt-6-luna");
  assert.equal(reviewerResolved.reasoningEffort, "max");

  // The fixed route comes from the roster, never from a model catalog: a
  // booby-trapped models service must stay untouched while depth=1 routes.
  const catalogCtx = createMockCtx();
  const catalogTouched = [];
  catalogCtx.services.set("models", {
    list() {
      catalogTouched.push("list");
      return [];
    },
    resolve() {
      catalogTouched.push("resolve");
      return null;
    },
  });
  apply(catalogCtx);
  const catalogResolved = await requestRoute(
    catalogCtx,
    createWorkerAgent("catalog-1", 1)
  );
  assert.equal(catalogResolved.provider, "openai-codex");
  assert.equal(catalogResolved.model, "gpt-6-luna");
  assert.equal(catalogResolved.reasoningEffort, "max");
  assert.deepEqual(catalogTouched, []);

  // depth=2 front coordinator with multi-front cues: Worker -> the single OpenAI Codex route
  const frontCoordinator = {
    id: "front-coord-2",
    depth: 2,
    session: {
      header: { delegationDepth: 2 },
      messages: [
        {
          role: "user",
          content:
            "mode=DELIVER depth=2\nfront=front_fixture\nrole=coordinator\nRole: Front Coordinator for multiple independent fronts:\n- Front 1: parser\n- Front 2: validator",
        },
      ],
    },
  };
  const frontResolved = await requestRoute(ctx, frontCoordinator);
  assert.equal(frontResolved.provider, "openai-codex");
  assert.equal(frontResolved.model, "gpt-6-luna");
  assert.equal(frontResolved.reasoningEffort, "max");
  assert.equal(
    state.agents.get("front-coord-2").currentProvider,
    "openai-codex"
  );
  assert.equal(state.agents.get("front-coord-2").isMultiFront, true);
  assert.equal(state.agents.get("front-coord-2").isCoordinator, true);

  // depth=3 terminal executor: Worker
  const terminal = createWorkerAgent("term-3", 3);
  const terminalResolved = await requestRoute(ctx, terminal);
  assert.equal(terminalResolved.provider, "openai-codex");
  assert.equal(terminalResolved.model, "gpt-6-luna");
});

test("17. Single worker route: a hard failure on the only route exhausts all workers without rotation, stops them, and steers depth=0", async () => {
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

  const initialRoute = await requestRoute(ctx, worker);
  assert.equal(initialRoute.provider, "openai-codex");
  assert.equal(initialRoute.model, "gpt-6-luna");
  assert.equal(initialRoute.reasoningEffort, "max");

  // An aborted turn never cools the only route: the failure is delegated downstream
  const abortedController = new AbortController();
  abortedController.abort();
  let delegatedDownstream = false;
  const abortedOutcome = await ctx.emit(
    "agent/request-error",
    {
      agent: worker,
      turn: 1,
      step: 1,
      provider: "openai-codex",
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
  assert.equal(state.providerHealth.get("openai-codex").failures, 0);

  // subagent/start records the LLM route, never the spawn mechanism "local"
  const localStart = await ctx.emit("subagent/start", {
    runId: "run-local-1",
    parentId: "exec-2",
    childId: "exec-3-local",
    depth: 3,
    provider: "local",
  });
  assert.equal(localStart.provider, "openai-codex");
  assert.equal(localStart.model, "gpt-6-luna");
  await ctx.emit("subagent/end", {
    childId: "exec-3-local",
    stopReason: "completed",
  });

  // A hard failure on the only route cannot rotate: it cools the route and
  // exhausts the whole worker pool in one step.
  const exhausted = await failProvider(ctx, worker, "openai-codex");
  assert.equal(exhausted, undefined);
  assert.equal(state.rotations.length, 0);
  assert.equal(state.allWorkersExhausted, true);
  assert.match(state.exhaustedReason, /out of quota or unavailable/);
  assert.equal(state.providerHealth.get("openai-codex").status, "cooldown");
  assert.equal(state.providerHealth.get("openai-codex").failures, 1);
  assert.match(
    state.providerHealth.get("openai-codex").lastError,
    /quota exceeded/
  );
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
    /ALL_WORKER_PROVIDERS_EXHAUSTED: The worker provider/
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

test("17b. A transient 5xx on the only route retries in place once, then exhausts the pool", async () => {
  const ctx = createMockCtx();
  apply(ctx);
  const state = getEnforcementState(ctx);

  const rootChat = makeSpyRoot("transient-root-0");
  const worker = makeSpyWorker("transient-worker-2", "transient-root-0");
  await ctx.emit("agent/created", { agent: rootChat.root });
  await ctx.emit("agent/created", { agent: worker.worker });
  await requestRoute(ctx, worker.worker);

  const first = await emitProviderFailure(ctx, worker.worker, "openai-codex", {
    message: TRANSIENT_BILLING_503,
    code: "SERVER",
  });
  assert.deepEqual(
    first,
    { kind: "retry" },
    "the first transient SERVER failure must retry the same provider in place"
  );
  assert.notEqual(state.allWorkersExhausted, true);
  assert.equal(state.providerHealth.get("openai-codex").status, "available");
  assert.equal(rootChat.steers.length, 0);

  // A second consecutive failure in the same step is a real outage.
  const second = await emitProviderFailure(ctx, worker.worker, "openai-codex", {
    message: TRANSIENT_BILLING_503,
    code: "SERVER",
  });
  assert.equal(second, undefined);
  assert.equal(state.allWorkersExhausted, true);
  assert.equal(state.providerHealth.get("openai-codex").status, "cooldown");
  assert.equal(rootChat.steers.length, 1);
  assert.equal(
    rootChat.steers[0].source.code,
    "ALL_WORKER_PROVIDERS_EXHAUSTED"
  );
});

test("18. Cooldown recovery: an expired provider cooldown becomes available again and is selected first", async () => {
  const state = createRouteState();
  state.providerHealth.get("openai-codex").status = "cooldown";
  state.providerHealth.get("openai-codex").cooldownUntil = 1_000;
  state.providerHealth.get("openai-codex").failures = 1;

  assert.equal(selectWorkerRoute(state, { now: 500 }), null);
  assert.equal(
    selectWorkerRoute(state, { now: 1_000 }).provider,
    "openai-codex"
  );
  assert.equal(state.providerHealth.get("openai-codex").status, "available");
  assert.equal(state.providerHealth.get("openai-codex").cooldownUntil, 0);

  // Integration: with providerCooldownMs=0 the pool recovers and delegation resumes
  const ctx = createMockCtx();
  apply(ctx, { providerCooldownMs: 0 });
  const liveState = getEnforcementState(ctx);
  assert.equal(liveState.config.providerCooldownMs, 0);

  const worker = createWorkerAgent("exec-2", 2);
  await requestRoute(ctx, worker);
  await failProvider(ctx, worker, "openai-codex");
  assert.equal(liveState.allWorkersExhausted, true);

  const spawner = createWorkerAgent("exec-1", 1, {}, "coordinator");
  await admitWorkerThroughNativeStart(ctx, spawner);
  declareWorkfronts(spawner, 1, ["recovered_child"]);
  const decision = await ctx.emit(
    "tools/pre-execute",
    {
      agent: spawner,
      name: "subagent_fork",
      arguments: {
        description: "recovered child",
        prompt: delegatedBrief("DELIVER", 2, "recovered_child"),
      },
    },
    async () => ({ kind: "allow" })
  );
  assert.equal(decision.kind, "allow");
  assert.equal(liveState.allWorkersExhausted, false);
  assert.equal(liveState.exhaustedReason, null);
  assert.equal(
    liveState.providerHealth.get("openai-codex").status,
    "available"
  );
});

test("19. tools/pre-execute routing and total-exhaustion block: every depth>=1 child gets the OpenAI Codex route (depth=1 included, never the brain route), and new subagent calls are denied with ALL_WORKER_PROVIDERS_EXHAUSTED", async () => {
  const ctx = createMockCtx();
  apply(ctx);
  const state = getEnforcementState(ctx);

  const brain = {
    id: "brain-0",
    depth: 0,
    session: { messages: [{ role: "user", content: "$workflows mode=DELIVER" }] },
  };
  await ctx.emit("agent/created", { agent: brain });
  declareWorkfronts(brain, 1, ["worker_front"], state);
  const workerExec = {
    agent: brain,
    name: "subagent",
    arguments: {
      description: "front",
      prompt: delegatedBrief("DELIVER", 1, "worker_front", "Role: Mission Coordinator"),
    },
  };
  const workerDecision = await ctx.emit("tools/pre-execute", workerExec, async () => ({
    kind: "allow",
  }));
  assert.equal(workerDecision.kind, "allow");
  // The depth=0 principal spawns a depth=1 child: depth=1 shares the worker
  // model route, so the child route is injected before any brain route exists.
  assert.equal(workerExec.arguments.provider, "openai-codex");
  assert.equal(workerExec.arguments.model, "gpt-6-luna");
  assert.equal(workerExec.arguments.reasoning_effort, "max");
  await ctx.emit("agent/turn-stopping", {
    agent: brain,
    turn: {
      text: "topologia etapa=1 frentes=worker_front paralelas=1 despachados=0 profundidade=0 nao_divididas=worker_front:dependente",
    },
  });

  // Frozen argument objects cannot be mutated, so the exec container is replaced
  const depth1Spawner = createWorkerAgent("spawner-1", 1, {}, "coordinator");
  await admitWorkerThroughNativeStart(ctx, depth1Spawner);
  declareWorkfronts(depth1Spawner, 1, ["frozen_front"]);
  const frozenArgs = Object.freeze({
    description: "frozen front",
    prompt: delegatedBrief("DELIVER", 2, "frozen_front"),
  });
  const frozenExec = { agent: depth1Spawner, name: "subagent", arguments: frozenArgs };
  await ctx.emit("tools/pre-execute", frozenExec, async () => ({ kind: "allow" }));
  assert.equal(frozenArgs.provider, undefined);
  assert.equal(frozenExec.arguments.provider, "openai-codex");
  assert.equal(frozenExec.arguments.model, "gpt-6-luna");
  await ctx.emit("agent/turn-stopping", {
    agent: depth1Spawner,
    turn: {
      text: "topologia etapa=1 frentes=frozen_front paralelas=1 despachados=0 profundidade=1 nao_divididas=frozen_front:dependente",
    },
  });

  // depth=1 never inherits the recorded depth=0 route, forked or not
  state.rootBrainRoute = {
    provider: "deepseek",
    model: "deepseek-v4.1",
    reasoningEffort: "high",
  };
  declareWorkfronts(brain, 2, ["mission_front"]);
  const coordinatorExec = {
    agent: brain,
    name: "subagent_fork",
    arguments: {
      description: "mission",
      prompt: delegatedBrief(
        "DELIVER",
        1,
        "mission_front",
        "Role: Mission Coordinator for multiple independent fronts"
      ),
    },
  };
  await ctx.emit("tools/pre-execute", coordinatorExec, async () => ({
    kind: "allow",
  }));
  assert.equal(coordinatorExec.arguments.provider, "openai-codex");
  assert.equal(coordinatorExec.arguments.model, "gpt-6-luna");
  assert.equal(coordinatorExec.arguments.reasoning_effort, "max");
  await ctx.emit("agent/turn-stopping", {
    agent: brain,
    turn: {
      text: "topologia etapa=2 frentes=mission_front paralelas=1 despachados=0 profundidade=0 nao_divididas=mission_front:dependente",
    },
  });

  // A depth=1 direct executor spawned from the depth=0 Brain shares that route
  declareWorkfronts(brain, 3, ["executor_front"]);
  const executorExec = {
    agent: brain,
    name: "subagent",
    arguments: {
      description: "executor child",
      prompt: delegatedBrief("DELIVER", 1, "executor_front", "Role: Executor for Front alpha"),
    },
  };
  await ctx.emit("tools/pre-execute", executorExec, async () => ({ kind: "allow" }));
  assert.equal(executorExec.arguments.provider, "openai-codex");
  assert.equal(executorExec.arguments.model, "gpt-6-luna");
  assert.equal(executorExec.arguments.reasoning_effort, "max");
  await ctx.emit("agent/turn-stopping", {
    agent: brain,
    turn: {
      text: "topologia etapa=3 frentes=executor_front paralelas=1 despachados=0 profundidade=0 nao_divididas=executor_front:dependente",
    },
  });

  // Both delegation tools route a childDepth>=1 worker to the single OpenAI
  // Codex route, so parent and child share the provider prefix cache.
  declareWorkfronts(depth1Spawner, 2, [
    "nested_subagent_a",
    "nested_subagent_b",
    "nested_subagent_fork_a",
    "nested_subagent_fork_b",
  ]);
  let nestedFrontIndex = 0;
  for (const toolName of ["subagent", "subagent_fork"]) {
    for (const frontId of [
      `nested_${toolName}_a`,
      `nested_${toolName}_b`,
    ]) {
      const childPrompt = delegatedBrief(
        "DELIVER",
        2,
        frontId,
        "Role: Executor for Front cache_child"
      );
      const nestedExec = {
        agent: depth1Spawner,
        name: toolName,
        arguments: {
          description: `${toolName} child`,
          prompt: childPrompt,
        },
      };
      const nestedDecision = await ctx.emit(
        "tools/pre-execute",
        nestedExec,
        async () => ({ kind: "allow" })
      );
      assert.equal(nestedDecision.kind, "allow");
      assert.equal(nestedExec.arguments.provider, "openai-codex");
      assert.equal(nestedExec.arguments.model, "gpt-6-luna");
      assert.equal(nestedExec.arguments.reasoning_effort, "max");
      nestedFrontIndex += 1;
    }
  }
  assert.equal(nestedFrontIndex, 4);

  // subagent_fork keeps the parent's active provider (prefix-cache reuse);
  // plain subagent still uses sequential selection
  const forkParent = createWorkerAgent("fork-parent-2", 2, {}, "coordinator");
  await admitWorkerThroughNativeStart(ctx, forkParent);
  await requestRoute(ctx, forkParent);
  state.agents.get("fork-parent-2").currentProvider = "openai-codex";
  declareWorkfronts(forkParent, 1, ["fork_affinity", "plain_child"]);
  const forkAffinityExec = {
    agent: forkParent,
    name: "subagent_fork",
    arguments: {
      description: "fork child",
      prompt: delegatedBrief("DELIVER", 3, "fork_affinity"),
    },
  };
  await ctx.emit("tools/pre-execute", forkAffinityExec, async () => ({
    kind: "allow",
  }));
  assert.equal(forkAffinityExec.arguments.provider, "openai-codex");
  assert.equal(forkAffinityExec.arguments.model, "gpt-6-luna");
  const plainChildExec = {
    agent: forkParent,
    name: "subagent",
    arguments: {
      description: "plain child",
      prompt: delegatedBrief("DELIVER", 3, "plain_child"),
    },
  };
  await ctx.emit("tools/pre-execute", plainChildExec, async () => ({
    kind: "allow",
  }));
  assert.equal(plainChildExec.arguments.provider, "openai-codex");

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

  declareWorkfronts(brain, 4, ["after_exhaustion"]);
  const blocked = await ctx.emit("tools/pre-execute", {
    agent: brain,
    name: "subagent",
    arguments: {
      description: "after exhaustion",
      prompt: delegatedBrief("DELIVER", 1, "after_exhaustion"),
    },
  });
  assert.equal(blocked.kind, "deny");
  assert.equal(blocked.info.name, "WorkerQuotaExhaustedError");
  assert.equal(blocked.info.code, "ALL_WORKER_PROVIDERS_EXHAUSTED");
  assert.match(blocked.reason, /Returning control to depth=0/);
  assert.equal(
    state.toolBlocks.at(-1).code,
    "ALL_WORKER_PROVIDERS_EXHAUSTED"
  );
  await ctx.emit("agent/turn-stopping", {
    agent: brain,
    turn: {
      text: "topologia etapa=4 frentes=after_exhaustion paralelas=1 despachados=0 profundidade=0 nao_divididas=after_exhaustion:dependente",
    },
  });

  declareWorkfronts(brain, 5, ["exhausted_workflow_a", "exhausted_workflow_b"]);
  const blockedWorkflow = await ctx.emit("tools/pre-execute", {
    agent: brain,
    name: "workflow",
    arguments: {
      meta: { name: "wf", description: "fronts" },
      script: [
        "return await parallel([",
        "  () => agent(`mode=DELIVER depth=1",
        "front=exhausted_workflow_a`),",
        "  () => agent(`mode=DELIVER depth=1",
        "front=exhausted_workflow_b`),",
        "]);",
      ].join("\n"),
    },
  });
  assert.equal(blockedWorkflow.info.code, "ALL_WORKER_PROVIDERS_EXHAUSTED");
});

test("20. Runtime guidance stays conditional, caps recursion at depth=3, and leaves Brain/Worker routing unchanged", async () => {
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

  const depth1 = createWorkerAgent("guid-1", 1, {}, "coordinator");
  await admitWorkerThroughNativeStart(ctx, depth1);
  const guidance1 = await guidanceFor(depth1);
  assert.match(guidance1, /MANDATORY VALUE-BASED DELEGATION/);
  assert.match(guidance1, /material, independently verifiable work fronts/);
  assert.match(guidance1, /expected value than its coordination cost/);
  assert.match(guidance1, /workfronts etapa=<1-6> ids=<a,b>/);
  assert.match(guidance1, /Child brief lines one to three are/);
  assert.match(guidance1, /`mode=<MODE> depth=<1\.\.3>`, `front=<id>`, and `role=coordinator\|executor\|reviewer`/);
  assert.match(guidance1, /recurse only as justified up to depth=3/);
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
            "mode=DELIVER depth=2\nfront=front_fixture\nrole=coordinator\nRole: Front Coordinator for two independent fronts:\n- Front 1: parser\n- Front 2: validator",
        },
      ],
    },
  };
  await admitWorkerThroughNativeStart(ctx, depth2);
  const guidance2 = await guidanceFor(depth2);
  assert.match(guidance2, /expected value than its coordination cost/);
  assert.doesNotMatch(guidance2, /at least two children|delegate at least two/i);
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
            "mode=DELIVER depth=3\nfront=terminal_fixture\nrole=executor\nRole: Terminal executor",
        },
      ],
    },
  };
  await admitWorkerThroughNativeStart(ctx, depth3);
  const guidance3 = await guidanceFor(depth3);
  assert.match(guidance3, /Terminal Executor \(depth=3 cutoff: subagent spawning forbidden\)/);
  assert.doesNotMatch(guidance3, /MANDATORY VALUE-BASED DELEGATION/);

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
  assert.doesNotMatch(planningGuidance, /MANDATORY VALUE-BASED DELEGATION/);

  // failedProvidersInStep is cleared whenever a new step starts
  const resetAgent = createWorkerAgent("guid-reset-1", 1);
  await guidanceFor(resetAgent);
  state.agents.get("guid-reset-1").failedProvidersInStep = new Set([
    "openai-codex",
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
          content: "mode=DELIVER depth=1\nfront=alpha\nrole=coordinator\nRole: Coordinator for Front alpha",
        },
      ],
    },
  };
  await admitWorkerThroughNativeStart(ctx, allowlistSpawner, { principal: allowlistBrain });
  declareWorkfronts(allowlistSpawner, 1, ["restricted_child", "allowed_child"]);
  const restrictedExec = {
    agent: allowlistSpawner,
    name: "subagent",
    arguments: {
      description: "restricted",
      prompt: delegatedBrief("DELIVER", 2, "restricted_child"),
    },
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
      messages: [{ role: "user", content: delegatedBrief("DELIVER", 2, "restricted_child") }],
    },
  };
  const restrictedRoute = await requestRoute(ctx, restrictedChild);
  assert.equal(restrictedRoute.provider, "openai-codex");
  assert.equal(restrictedRoute.model, "gpt-6-luna");
  assert.equal(restrictedRoute.reasoningEffort, "max");

  // When the allowlist lists the worker route, args carry it directly
  selectionPolicy.splice(0, selectionPolicy.length, {
    provider: "openai-codex",
    model: "gpt-6-luna",
  });
  const allowedExec = {
    agent: allowlistSpawner,
    name: "subagent",
    arguments: {
      description: "allowed",
      prompt: delegatedBrief("DELIVER", 2, "allowed_child"),
    },
  };
  await ctx.emit("tools/pre-execute", allowedExec, async () => ({
    kind: "allow",
  }));
  assert.equal(allowedExec.arguments.provider, "openai-codex");
  assert.equal(allowedExec.arguments.model, "gpt-6-luna");
});

test("21. Only material parallel fronts require children, and recursive dispatch remains valid at depths 2 and 3", async () => {
  const ctx = createMockCtx();
  apply(ctx);
  const state = getEnforcementState(ctx);

  // Generic coordinator wording and an earlier independent-front discussion do
  // not force children when the current plan and receipt show one indivisible front.
  const singleCoordinatorSteers = [];
  const singleCoordinator = {
    id: "single-coordinator-2",
    depth: 2,
    session: {
      header: { delegationDepth: 2 },
      messages: [
        {
          role: "user",
          content:
            "mode=DELIVER depth=2\nfront=single_front\nrole=coordinator\nRole: Coordinator. Multiple independent fronts were considered.",
        },
      ],
    },
    steer(payload) {
      singleCoordinatorSteers.push(payload);
    },
  };
  await admitWorkerThroughNativeStart(ctx, singleCoordinator);
  declareWorkfronts(singleCoordinator, 1, ["combined_migration"]);
  await ctx.emit("agent/created", { agent: singleCoordinator });
  await ctx.emit("agent/pre-step", { agent: singleCoordinator, step: 0 });
  await ctx.emit("agent/turn-stopping", {
    agent: singleCoordinator,
    turn: {
      text: "workfronts etapa=1 ids=combined_migration\ntopologia etapa=1 frentes=combined_migration paralelas=1 despachados=0 profundidade=2 nao_divididas=combined_migration:unica",
    },
  });
  assert.equal(singleCoordinatorSteers.length, 0);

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
            "mode=DELIVER depth=2\nfront=front_fixture\nrole=coordinator\nRole: Front Coordinator for multiple independent fronts:\n- Front 1: parser\n- Front 2: validator",
        },
      ],
    },
    steer(payload) {
      steers2.push(payload);
    },
  };
  await admitWorkerThroughNativeStart(ctx, front2);
  await ctx.emit("agent/created", { agent: front2 });
  declareWorkfronts(front2, 2, ["parser", "validator"]);
  await ctx.emit("agent/pre-step", { agent: front2, step: 0 });
  await ctx.emit("agent/turn-stopping", {
    agent: front2,
    turn: { text: "workfronts etapa=2 ids=parser,validator\ntopologia etapa=2 frentes=parser,validator paralelas=2 despachados=0 profundidade=2 nao_divididas=nenhuma\nI did not dispatch the two planned independent fronts." },
  });
  assert.equal(steers2.length, 1);
  assert.equal(steers2[0].source.code, "INVALID_NAO_DIVIDIDAS_REASON");
  assert.equal(state.agents.get("front-2").isMultiFront, true);
  assert.equal(state.agents.get("front-2").isCoordinator, true);

  // Dispatch both planned fronts in parallel to depth=3 after enforcement asks
  // for them; each brief uses the canonical mode/depth header plus its front ID.
  await ctx.emit("agent/pre-step", { agent: front2, step: 0 });
  for (const frontName of ["parser", "validator"]) {
    const childId = `front-3-${frontName}`;
    const childPrompt = delegatedBrief("DELIVER", 3, frontName, `Role: Executor for Front ${frontName}`);
    assert.equal(childPrompt.split("\n")[0], "mode=DELIVER depth=3");
    assert.equal(childPrompt.split("\n")[1], `front=${frontName}`);
    const forkExec = {
      agent: front2,
      name: "subagent_fork",
      arguments: {
        description: `child ${frontName}`,
        prompt: childPrompt,
      },
    };
    const decision = await ctx.emit(
      "tools/pre-execute",
      forkExec,
      async () => {
        await ctx.emit("subagent/start", {
          parentId: "front-2",
          childId,
          prompt: childPrompt,
          depth: 3,
        });
        return { kind: "allow" };
      }
    );
    assert.equal(decision.kind, "allow", `admitted front ${frontName}: ${JSON.stringify(decision)}`);
    assert.equal(forkExec.arguments.provider, "openai-codex");
    assert.equal(forkExec.arguments.model, "gpt-6-luna");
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

  // A depth=3 assignment stays terminal, even if its prompt claims coordinator authority.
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
            "mode=DELIVER depth=3\nfront=subcoord_fixture\nrole=coordinator\nRole: Sub-coordinator for multiple independent fronts:\n- Front 1: alpha\n- Front 2: beta",
        },
      ],
    },
    steer(payload) {
      steers3.push(payload);
    },
  };
  await ctx.emit("agent/created", { agent: sub3 });
  await ctx.emit("agent/pre-step", { agent: sub3, step: 0 });
  assert.equal(getEnforcementState(ctx).agents.get(sub3.id).isCoordinator, false);
  assert.doesNotMatch(
    getEnforcementState(ctx).agents.get(sub3.id).runtimeGuidance,
    /MANDATORY VALUE-BASED DELEGATION/
  );
  let childStarts = 0;
  const terminalDecision = await ctx.emit(
    "tools/pre-execute",
    {
      agent: sub3,
      name: "subagent",
      arguments: { prompt: delegatedBrief("DELIVER", 4, "blocked_child", "executor") },
    },
    async () => {
      childStarts += 1;
      return { kind: "allow" };
    }
  );
  assert.equal(terminalDecision.kind, "deny");
  assert.equal(terminalDecision.info.code, "DEPTH_LIMIT_REACHED");
  assert.equal(childStarts, 0, "a depth=3 agent cannot start a depth=4 child");
  assert.equal(steers3.length, 0, "terminal executors do not inherit coordinator split duties");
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

  for (const provider of ["openai-codex"]) {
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
          content: "mode=DELIVER depth=2\nfront=alpha\nrole=executor\nRole: Executor for Front alpha",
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

test("23. Prefix-cache stability: guidance stays out of payload.systemPrompt and is deterministic per depth, mode, and assigned role", async () => {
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
  await admitWorkerThroughNativeStart(ctx, workerA);
  const first = await capture(workerA);
  assert.equal(first.deferred.length, 1);
  assert.match(first.deferred[0], /\[dsh-delegation-enforcement\] depth=1\/3/);
  assert.doesNotMatch(first.deferred[0], /MANDATORY VALUE-BASED DELEGATION/);
  assert.equal(first.systemPrompt, "[system] stable prefix");
  assert.equal(first.payload.systemPrompt, "[system] stable prefix");
  assert.equal(first.appended.length, 0);
  assert.equal(first.messages.length, 0);

  // Deterministic text for the same (depth, maxDepth, mode), across agents
  const workerB = createWorkerAgent("cache-b-1", 1);
  await admitWorkerThroughNativeStart(ctx, workerB);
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
            "mode=DELIVER depth=2\nfront=front_fixture\nrole=coordinator\nRole: Front Coordinator for two independent fronts",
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
            "mode=DELIVER depth=2\nfront=front_fixture\nrole=coordinator\nRole: Front Coordinator for two independent fronts",
        },
      ],
    },
  };
  await admitWorkerThroughNativeStart(ctx, frontCoordinatorA);
  await admitWorkerThroughNativeStart(ctx, frontCoordinatorB);
  const coordFirst = await capture(frontCoordinatorA);
  const coordSecond = await capture(frontCoordinatorB);
  assert.equal(coordFirst.deferred[0], coordSecond.deferred[0]);
  assert.match(coordFirst.deferred[0], /MANDATORY VALUE-BASED DELEGATION/);
  assert.match(coordFirst.deferred[0], /recurse only as justified up to depth=3/);

  // Legacy payload without deferContext: messages is the preferred sink and the
  // system prompt still stays untouched.
  const messagesOnlyAgent = createWorkerAgent("cache-msg-1", 1, {}, "coordinator");
  await admitWorkerThroughNativeStart(ctx, messagesOnlyAgent);
  const messagesOnly = await capture(messagesOnlyAgent, {
    deferContext: undefined,
  });
  assert.equal(messagesOnly.deferred.length, 0);
  assert.equal(messagesOnly.payload.systemPrompt, "[system] stable prefix");
  assert.equal(messagesOnly.messages.length, 1);
  assert.match(
    messagesOnly.messages[0].content[0].text,
    /MANDATORY VALUE-BASED DELEGATION/
  );

  // Last-resort legacy payload: no deferContext and no messages array
  const legacyAgent = createWorkerAgent("cache-legacy-1", 1, {}, "coordinator");
  await admitWorkerThroughNativeStart(ctx, legacyAgent);
  const legacyPayload = {
    agent: legacyAgent,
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
  await ctx.emit("agent/created", { agent: resumedBrain, source: "resume" });
  declareWorkfronts(resumedBrain, 1, ["map_structure"], state);
  const subagentExec = {
    agent: resumedBrain,
    name: "subagent",
    arguments: {
      description: "Mapear estrutura",
      prompt: delegatedBrief("DELIVER", 1, "map_structure", "Role: Mission Coordinator"),
      provider: "openai-codex",
      model: "gpt-6-luna",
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
  const depth2Parent = createWorkerAgent("fork-parent-2", 2, {}, "coordinator");
  await requestRoute(ctx, depth2Parent);
  state.agents.get("fork-parent-2").currentProvider = "openai-codex";
  declareWorkfronts(depth2Parent, 1, ["fork_worker"]);
  const forkExec = {
    agent: depth2Parent,
    name: "subagent_fork",
    arguments: {
      description: "fork worker",
      prompt: delegatedBrief("DELIVER", 3, "fork_worker"),
    },
  };
  await ctx.emit("tools/pre-execute", forkExec, async () => ({
    kind: "allow",
  }));
  assert.equal(forkExec.arguments.provider, undefined);
  assert.equal(forkExec.arguments.model, undefined);
  assert.equal(forkExec.arguments.reasoning_effort, undefined);

  // And onAgentRequest routes the seeded forked child at depth=3 to the parent's
  // active healthy provider (the single OpenAI Codex route).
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
  assert.equal(forkedRoute.provider, "openai-codex");
  assert.equal(forkedRoute.model, "gpt-6-luna");
  assert.equal(forkedRoute.reasoningEffort, "max");

  // 3. depth=1 never inherits a rootBrainRoute (e.g. agy): it is forced onto the
  // worker route with reasoning_effort=max, whatever the seedConfig asks for.
  const resumedDepth1 = createWorkerAgent("resumed-d1", 1);
  const d1Resolved = await ctx.emit(
    "agent/request",
    { agent: resumedDepth1, turn: 2, step: 1 },
    async () => ({
      provider: "openai-codex",
      model: "gpt-6-luna",
      reasoningEffort: "max",
    })
  );
  assert.equal(d1Resolved.provider, "openai-codex");
  assert.equal(d1Resolved.model, "gpt-6-luna");
  assert.equal(d1Resolved.reasoningEffort, "max");

  // 4. Multi-chat isolation: when Chat A (gemini-4-argon-high) and Chat B
  // (claude-opus-5-5-high) both run at depth=0 in the same process, each keeps
  // its own Brain model and neither chat's worker child is hijacked by the other.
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
  const chatARootResolved = await ctx.emit(
    "agent/request",
    { agent: chatA, turn: 1, step: 1 },
    async () => ({ provider: "agy", model: "gemini-4-argon-high" })
  );
  const chatBRootResolved = await ctx.emit(
    "agent/request",
    { agent: chatB, turn: 1, step: 1 },
    async () => ({ provider: "agy", model: "claude-opus-5-5-high" })
  );
  assert.equal(chatARootResolved.provider, "agy");
  assert.equal(chatARootResolved.model, "gemini-4-argon-high");
  assert.equal(chatBRootResolved.provider, "agy");
  assert.equal(chatBRootResolved.model, "claude-opus-5-5-high");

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
  assert.equal(chatAChildResolved.provider, "openai-codex");
  assert.equal(chatAChildResolved.model, "gpt-6-luna");
  assert.equal(chatAChildResolved.reasoningEffort, "max");
  assert.notEqual(chatAChildResolved.provider, chatBRootResolved.provider);
  assert.notEqual(chatAChildResolved.model, chatBRootResolved.model);
  // Chat B's own Brain route stays its own: the worker child above did not
  // overwrite the recorded root route of the sibling chat.
  assert.equal(
    state.agents.get("chat-b-root").brainRoute.model,
    "claude-opus-5-5-high"
  );
  assert.equal(
    state.agents.get("chat-a-root").brainRoute.model,
    "gemini-4-argon-high"
  );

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

function makeSpyRoot(id) {
  const steers = [];
  // A real ReactLoopAgent exposes interrupt() and cancel(cause, options) too, so
  // the principal spies both stop channels: the exhaustion stop must steer the
  // depth=0 Brain, never interrupt or cancel it.
  const interrupts = [];
  const cancels = [];
  return {
    steers,
    interrupts,
    cancels,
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
      interrupt() {
        interrupts.push("interrupt");
      },
      cancel(payload) {
        cancels.push(payload);
      },
    },
  };
}

function makeSpyWorker(id, parentId, depth = 2) {
  const cancels = [];
  return {
    cancels,
    worker: createWorkerAgent(id, depth, {
      parentId,
      session: {
        header: { id, delegationDepth: depth, parentSession: parentId },
        messages: [{ role: "user", content: `mode=DELIVER depth=${depth}\nRole: Executor` }],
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
  // A hard quota wall, so the cooldown is observable instead of being undone by
  // the transient in-place retry. The retry-after hint must still set the window.
  const decision = await emitProviderFailure(ctx, worker, "openai-codex", {
    message: CAPACITY_REFUSAL_16S,
    code: "QUOTA_EXCEEDED",
  });
  // The only route is cooling, so there is nothing left to route to.
  assert.equal(decision, undefined);

  const health = state.providerHealth.get("openai-codex");
  assert.equal(health.status, "cooldown");
  const capacityWindowMs = health.cooldownUntil - startedAt;
  assert.ok(
    capacityWindowMs >= 14_000 && capacityWindowMs <= 18_000,
    `a "retry shortly (after 16 s)" refusal must cool the provider for ~16 s, got ${capacityWindowMs} ms`
  );

  // Still cooling one second later...
  assert.equal(selectWorkerRoute(state, { now: Date.now() + 1_000 }), null);
  // ...and back in rotation well before the flat 600 s window would expire.
  assert.equal(
    selectWorkerRoute(state, { now: Date.now() + 17_000 }).provider,
    "openai-codex"
  );

  // An explicit providerRetryAfterMs wins over any default window.
  const explicitCtx = createMockCtx();
  apply(explicitCtx);
  const explicitState = getEnforcementState(explicitCtx);
  const explicitWorker = createWorkerAgent("cooldown-worker-2b", 2);
  await requestRoute(explicitCtx, explicitWorker);
  const explicitStartedAt = Date.now();
  await emitProviderFailure(explicitCtx, explicitWorker, "openai-codex", {
    message: "429 rate limited",
    code: "QUOTA_EXCEEDED",
    providerRetryAfterMs: 5_000,
  });
  const explicitWindowMs =
    explicitState.providerHealth.get("openai-codex").cooldownUntil -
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

  // A misclassification would let this hard failure look like a blippable blip
  // and retry the dead account in place instead of stopping the worker pool.
  const startedAt = Date.now();
  const decision = await emitProviderFailure(ctx, worker, "openai-codex", {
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

  const cooled = state.providerHealth.get("openai-codex");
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

  const authStartedAt = Date.now();
  const authDecision = await emitProviderFailure(
    authCtx,
    authWorker,
    "openai-codex",
    {
      message: "401: API key expired after 502 days",
      code: "AUTH",
    }
  );
  assert.equal(authDecision, undefined);
  assert.equal(authState.allWorkersExhausted, true);
  const authWindowMs =
    authState.providerHealth.get("openai-codex").cooldownUntil - authStartedAt;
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

test("26. A single transient 5xx on the only worker route retries in place instead of exhausting the pool", async () => {
  const ctx = createMockCtx();
  apply(ctx);
  const state = getEnforcementState(ctx);

  const chat = makeSpyRoot("retry-root-0");
  const worker = makeSpyWorker("retry-worker-2", "retry-root-0");
  await ctx.emit("agent/created", { agent: chat.root });
  await ctx.emit("agent/created", { agent: worker.worker });
  await requestRoute(ctx, worker.worker);

  // openai-codex is the only worker route, so a blind eviction here would leave
  // the pool with nowhere to route.
  const first = await emitProviderFailure(ctx, worker.worker, "openai-codex", {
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
    state.providerHealth.get("openai-codex").status,
    "available",
    "one transient 5xx must not evict the last healthy provider"
  );
  assert.equal(chat.steers.length, 0);

  // A second consecutive failure in the same step is a real outage.
  const secondStartedAt = Date.now();
  const second = await emitProviderFailure(ctx, worker.worker, "openai-codex", {
    message: TRANSIENT_BILLING_503,
    code: "SERVER",
  });
  assert.equal(second, undefined);
  assert.equal(state.allWorkersExhausted, true);

  const cooled = state.providerHealth.get("openai-codex");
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

  // A live worker has BOTH control methods (real ReactLoopAgent exposes
  // interrupt() and cancel(cause, options)), and interruptActiveSubagents calls
  // each of them independently. Spy both so a regression that drops either
  // channel is visible instead of being masked by whichever one still fires.
  const workerAInterrupts = [];
  const workerBInterrupts = [];
  workerA.worker.interrupt = () => {
    workerAInterrupts.push("interrupt");
  };
  workerB.worker.interrupt = () => {
    workerBInterrupts.push("interrupt");
  };

  for (const agent of [
    chatA.root,
    workerA.worker,
    chatB.root,
    workerB.worker,
  ]) {
    registry.register(agent);
    await ctx.emit("agent/created", { agent });
  }

  // Chat B hits the only worker route and is the tree that runs dry.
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
  const chatAInterrupts = interruptCalls.filter((childId) =>
    childId.startsWith("chat-a-")
  );
  assert.deepEqual(
    chatAInterrupts,
    [],
    `an unrelated chat tree must never reach the service interrupt channel, got ${JSON.stringify(chatAInterrupts)}`
  );
  assert.equal(
    workerAInterrupts.length,
    0,
    "an unrelated chat tree must never reach the agent-level interrupt channel"
  );
  assert.equal(
    workerA.cancels.length,
    0,
    "an unrelated chat tree must never reach the cancel channel"
  );

  // The depth=0 principal of the FAILING tree is a different property than the
  // sibling tree above: the stop routine filters `depth > 0`, so the Brain that
  // receives the steer must never itself be interrupted or cancelled. Widening
  // that filter to `depth >= 0` would reach these two channels.
  assert.equal(
    chatB.interrupts.length,
    0,
    "the depth=0 principal of the failing chat must never be interrupted"
  );
  assert.equal(
    chatB.cancels.length,
    0,
    "the depth=0 principal of the failing chat must never be cancelled"
  );
  assert.equal(
    interruptCalls.filter((childId) => childId === "chat-b-root").length,
    0,
    "the depth=0 principal of the failing chat must never reach the service interrupt channel"
  );

  // The failing tree's own worker must be stopped through BOTH channels: the
  // agent-level interrupt AND cancel. Accepting either one would pass even if the
  // plugin stopped calling one of them entirely.
  assert.ok(
    workerBInterrupts.length > 0,
    "the failing chat's own worker must reach the agent-level interrupt channel"
  );
  assert.ok(
    workerB.cancels.length > 0,
    "the failing chat's own worker must reach the cancel channel"
  );
});

test("27b. The exhaustion stop reaches depth 3 terminal agents under the failing tree through both the agent-level interrupt and the cancel channel", async () => {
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

  // A full chain: the stop routine must not stop at depth 2. The previous stop
  // tests only created depths 1-2, so a `depth > 2 continue` guard in
  // interruptActiveSubagents used to pass the whole suite.
  const chat = makeSpyRoot("deep-root-0");
  const coordinator = makeSpyWorker("deep-coordinator-1", "deep-root-0", 1);
  const front = makeSpyWorker("deep-front-2", "deep-coordinator-1", 2);
  const terminal = makeSpyWorker("deep-terminal-3", "deep-front-2", 3);

  const interruptsById = new Map();
  for (const entry of [coordinator, front, terminal]) {
    const seen = [];
    interruptsById.set(entry.worker.id, seen);
    entry.worker.interrupt = () => {
      seen.push("interrupt");
    };
  }

  for (const agent of [
    chat.root,
    coordinator.worker,
    front.worker,
    terminal.worker,
  ]) {
    registry.register(agent);
    await ctx.emit("agent/created", { agent });
  }

  // The depth=3 terminal agent runs the single worker route into a hard wall.
  const terminalRoute = await requestRoute(ctx, terminal.worker);
  assert.equal(terminalRoute.provider, "openai-codex");
  assert.equal(
    await failProvider(ctx, terminal.worker, "openai-codex", {
      message: "quota exceeded",
      code: "QUOTA_EXCEEDED",
    }),
    undefined
  );
  assert.equal(state.allWorkersExhausted, true);

  // The tree root is steered exactly once...
  assert.equal(chat.steers.length, 1);
  assert.equal(
    chat.steers[0].source.code,
    "ALL_WORKER_PROVIDERS_EXHAUSTED"
  );

  // ...and every depth below the principal is stopped, including depth 2 and
  // depth 3. Each one must reach BOTH independent stop channels: accepting
  // either one alone would hide a regression that drops the other.
  for (const entry of [coordinator, front, terminal]) {
    const id = entry.worker.id;
    assert.ok(
      interruptsById.get(id).length > 0,
      `${id} (depth ${entry.worker.depth}) must reach the agent-level interrupt channel`
    );
    assert.ok(
      entry.cancels.length > 0,
      `${id} (depth ${entry.worker.depth}) must reach the cancel channel`
    );
    assert.ok(
      interruptCalls.includes(id),
      `${id} (depth ${entry.worker.depth}) must reach the service interrupt channel`
    );
  }
  assert.equal(
    state.agents.get("deep-terminal-3").depth,
    3,
    "the fixture must really place a depth=3 terminal agent under the failing tree"
  );

  // The depth=0 principal of the failing tree is only steered, never stopped.
  assert.equal(
    chat.interrupts.length,
    0,
    "the exhaustion stop must never interrupt the depth=0 principal"
  );
  assert.equal(
    chat.cancels.length,
    0,
    "the exhaustion stop must never cancel the depth=0 principal"
  );
});

test("28b. A provider removed by a later apply() cannot keep routing forked children, while fork affinity to a live roster provider is retained", async () => {
  const ctx = createMockCtx();
  // 1. Legacy multi-route roster, so a worker parent lands on a provider that
  //    the default roster no longer contains.
  apply(ctx, {
    workerProviders: [
      { provider: "legacy-a", model: "legacy-model-a", reasoningEffort: "max" },
      { provider: "legacy-b", model: "legacy-model-b", reasoningEffort: "max" },
    ],
  });
  const state = getEnforcementState(ctx);

  const parent = createWorkerAgent("roster-parent-2", 2, {}, "coordinator");
  await admitWorkerThroughNativeStart(ctx, parent);
  const legacyRoute = await requestRoute(ctx, parent);
  assert.equal(legacyRoute.provider, "legacy-a");
  assert.equal(state.agents.get("roster-parent-2").currentProvider, "legacy-a");

  // 2. Simulate plugin reload by unregistering the first application before
  //    applying the default single route to this mock runtime.
  for (const [eventName, handler] of Object.entries(state.handlers)) {
    const handlers = ctx.listeners.get(eventName) ?? [];
    const index = handlers.indexOf(handler);
    if (index >= 0) handlers.splice(index, 1);
  }
  apply(ctx, {});
  assert.deepEqual([...state.providerHealth.keys()], ["openai-codex"]);

  // 3. A fork under the parent must NOT stay on the removed provider.
  declareWorkfronts(parent, 1, ["kid_after_roster_change"]);
  const forkExec = {
    agent: parent,
    name: "subagent_fork",
    arguments: {
      description: "kid",
      prompt: delegatedBrief("DELIVER", 3, "kid_after_roster_change"),
    },
  };
  const decision = await ctx.emit("tools/pre-execute", forkExec, async () => ({
    kind: "allow",
  }));
  assert.equal(decision.kind, "allow");
  assert.equal(
    forkExec.arguments.provider,
    "openai-codex",
    "a provider removed from the roster must never be routed to again"
  );
  assert.equal(forkExec.arguments.model, "gpt-6-luna");
  assert.equal(forkExec.arguments.reasoning_effort, "max");

  // 4. Fork affinity still works when the parent's provider IS in the roster.
  const liveParent = createWorkerAgent("roster-parent-2b", 2, {}, "coordinator");
  await admitWorkerThroughNativeStart(ctx, liveParent);
  const liveRoute = await requestRoute(ctx, liveParent);
  assert.equal(liveRoute.provider, "openai-codex");
  declareWorkfronts(liveParent, 1, ["kid_with_live_route"]);
  const affinityExec = {
    agent: liveParent,
    name: "subagent_fork",
    arguments: {
      description: "kid2",
      prompt: delegatedBrief("DELIVER", 3, "kid_with_live_route"),
    },
  };
  await ctx.emit("tools/pre-execute", affinityExec, async () => ({
    kind: "allow",
  }));
  assert.equal(affinityExec.arguments.provider, "openai-codex");
  assert.equal(affinityExec.arguments.model, "gpt-6-luna");
  assert.equal(affinityExec.arguments.reasoning_effort, "max");
});

test("29. No per-provider concurrency cap: 12 concurrently active workers all route to openai-codex / gpt-6-luna / max and none is skipped or cooled by local count", async () => {
  // The cap and its slot bookkeeping are gone for good.
  assert.equal(
    "DEFAULT_MAX_CONCURRENT_PER_PROVIDER" in enforcement,
    false,
    "DEFAULT_MAX_CONCURRENT_PER_PROVIDER must no longer be exported"
  );
  for (const removed of [
    "getProviderActiveCount",
    "acquireProviderSlot",
    "releaseProviderSlot",
  ]) {
    assert.equal(
      removed in enforcement,
      false,
      `${removed} must no longer be exported`
    );
  }

  const ctx = createMockCtx();
  apply(ctx, { maxConcurrentPerProvider: 10 });
  const state = getEnforcementState(ctx);

  const workers = [];
  for (let i = 1; i <= 12; i += 1) {
    const w = createWorkerAgent(`w-${i}`, 2, {
      parentId: "root-0",
      status: "running",
    });
    workers.push(w);
    const route = await requestRoute(ctx, w);
    await ctx.emit("subagent/start", {
      parentId: "root-0",
      childId: w.id,
      child: w,
      depth: 2,
    });
    assert.equal(route.provider, "openai-codex", `worker ${i} must use the single route`);
    assert.equal(route.model, "gpt-6-luna");
    assert.equal(route.reasoningEffort, "max");
    // Local active count never cools or skips the only provider.
    assert.equal(state.providerHealth.get("openai-codex").status, "available");
    assert.equal(state.providerHealth.size, 1);
  }

  // All 12 are concurrently active and every agent state is pinned on the route.
  assert.equal(state.activeSubagentCount, 12);
  for (const w of workers) {
    const agentState = state.agents.get(w.id);
    assert.equal(agentState.currentProvider, "openai-codex");
    assert.equal(agentState.currentModel, "gpt-6-luna");
    assert.equal(agentState.currentReasoningEffort, "max");
  }
  assert.equal(state.providerHealth.get("openai-codex").failures, 0);
  assert.equal(state.providerHealth.get("openai-codex").cooldownUntil, 0);
  assert.deepEqual(selectWorkerRoute(state), WORKER_ROUTES[0]);
});

test("30. Upstream tier_limit_exceeded / concurrency limit exceeded retries the single route in place without a 600s ban", async () => {
  const ctx = createMockCtx();
  apply(ctx);
  const state = getEnforcementState(ctx);

  const worker = createWorkerAgent("tier-limit-worker-2", 2);
  const initialRoute = await requestRoute(ctx, worker);
  assert.equal(initialRoute.provider, "openai-codex");

  const tierLimitMessage =
    '400: {"code":"tier_limit_exceeded","message":"[code=tier_limit_exceeded] membership concurrency limit exceeded: 11/10 resets 2026-10-29T13:03:30Z"}';
  const decision = await emitProviderFailure(ctx, worker, "openai-codex", {
    message: tierLimitMessage,
    code: "INVALID_REQUEST",
  });
  // A concurrency refusal is transient, so the only route retries in place once
  // instead of being locked into a 600 s ban.
  assert.deepEqual(decision, { kind: "retry" });
  assert.equal(state.agents.get("tier-limit-worker-2").currentProvider, "openai-codex");
  assert.equal(state.agents.get("tier-limit-worker-2").currentModel, "gpt-6-luna");
  assert.equal(state.rotations.length, 0);

  const codexHealth = state.providerHealth.get("openai-codex");
  assert.ok(
    codexHealth.status === "available" || codexHealth.cooldownUntil === 0,
    `openai-codex must not be locked in a 600s cooldown, got status=${codexHealth.status} cooldownUntil=${codexHealth.cooldownUntil}`
  );

  const retriedRoute = await requestRoute(ctx, worker);
  assert.equal(retriedRoute.provider, "openai-codex");
  assert.equal(retriedRoute.model, "gpt-6-luna");
  assert.equal(retriedRoute.reasoningEffort, "max");
  assert.equal(state.allWorkersExhausted, false);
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
    options: { provider: "deepseek", model: "deepseek-v4.1" },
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
    async () => ({ provider: "deepseek", model: "deepseek-v4.1" })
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
    async () => ({ provider: "openai-codex", model: "gpt-6-luna" })
  );
  // depth=1 shares the worker model even under a forked depth=0 chat: it never
  // inherits the forked root's Brain model.
  assert.equal(childD1Route.provider, "openai-codex");
  assert.equal(childD1Route.model, "gpt-6-luna");
  assert.equal(childD1Route.reasoningEffort, "max");

  const forkedWorkerD2 = createWorkerAgent("forked-worker-2", 2, {
    parentId: "forked-child-1",
    session: {
      header: {
        id: "forked-worker-2",
        delegationDepth: 2,
        parentSession: "forked-child-1",
      },
      messages: [{ role: "user", content: "mode=DELIVER depth=2\nfront=forked_front\nrole=executor\nRole: Executor" }],
    },
  });
  registry.register(forkedWorkerD2);
  await ctx.emit("agent/created", { agent: forkedWorkerD2 });
  await requestRoute(ctx, forkedWorkerD2);

  for (const provider of ["openai-codex"]) {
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

test("32. Concurrent hard failures from two workers in one chat tree record exactly one exhaustion steer", async () => {
  const registry = new AgentRegistry();
  const ctx = createMockCtx({ agents: registry });
  apply(ctx);
  const state = getEnforcementState(ctx);

  const chat = makeSpyRoot("concurrent-root-0");
  const workerOne = makeSpyWorker("concurrent-worker-a", "concurrent-root-0");
  const workerTwo = makeSpyWorker("concurrent-worker-b", "concurrent-root-0");
  for (const agent of [chat.root, workerOne.worker, workerTwo.worker]) {
    registry.register(agent);
    await ctx.emit("agent/created", { agent });
  }
  // Both workers are routed before they fail: one worker route, two live turns.
  assert.equal((await requestRoute(ctx, workerOne.worker)).provider, "openai-codex");
  assert.equal((await requestRoute(ctx, workerTwo.worker)).provider, "openai-codex");

  // The real failure shape of a single-route pool: many workers hit the wall at
  // the same instant, so both steers race past the same guard.
  const outcomes = await Promise.all(
    [workerOne.worker, workerTwo.worker].map((worker) =>
      failProvider(ctx, worker, "openai-codex", {
        message: "quota exceeded",
        code: "QUOTA_EXCEEDED",
      })
    )
  );
  assert.deepEqual(outcomes, [undefined, undefined]);
  assert.equal(state.allWorkersExhausted, true);

  assert.equal(
    chat.steers.length,
    1,
    `concurrent exhaustion in one chat tree must steer the root once, got ${chat.steers.length}`
  );
  assert.equal(
    chat.steers[0].source.code,
    "ALL_WORKER_PROVIDERS_EXHAUSTED"
  );
  assert.equal(
    state.steers.filter((entry) => entry.code === "ALL_WORKER_PROVIDERS_EXHAUSTED")
      .length,
    1
  );

  // The serial shape keeps steering exactly once too (pre-existing behavior).
  const serialCtx = createMockCtx();
  apply(serialCtx);
  const serialChat = makeSpyRoot("serial-root-0");
  const serialWorker = makeSpyWorker("serial-worker-a", "serial-root-0");
  await serialCtx.emit("agent/created", { agent: serialChat.root });
  await serialCtx.emit("agent/created", { agent: serialWorker.worker });
  await requestRoute(serialCtx, serialWorker.worker);
  await failProvider(serialCtx, serialWorker.worker, "openai-codex");
  await failProvider(serialCtx, serialWorker.worker, "openai-codex");
  assert.equal(serialChat.steers.length, 1);
});

test("33. A repeated pre-step for the same step keeps the transient retry budget, so the single route exhausts instead of retrying forever", async () => {
  const ctx = createMockCtx();
  apply(ctx);
  const state = getEnforcementState(ctx);

  const chat = makeSpyRoot("budget-root-0");
  const worker = makeSpyWorker("budget-worker-a", "budget-root-0");
  await ctx.emit("agent/created", { agent: chat.root });
  await ctx.emit("agent/created", { agent: worker.worker });
  await requestRoute(ctx, worker.worker);
  const workerState = state.agents.get("budget-worker-a");

  const preStep = (step) => ctx.emit("agent/pre-step", { agent: worker.worker, step });
  const transientFailure = () =>
    emitProviderFailure(ctx, worker.worker, "openai-codex", {
      message: TRANSIENT_BILLING_503,
      code: "SERVER",
    });

  await preStep(1);
  assert.deepEqual(await transientFailure(), { kind: "retry" });
  assert.equal(workerState.transientRetriedProvidersInStep.has("openai-codex"), true);

  // A pre-step for the SAME step is a retry of that step, not a new budget.
  workerState.failedProvidersInStep.add("handoff-provider");
  await preStep(1);
  assert.equal(
    workerState.transientRetriedProvidersInStep.has("openai-codex"),
    true,
    "a repeated pre-step for the same step must keep the already-used transient retry"
  );
  assert.equal(
    workerState.failedProvidersInStep.has("handoff-provider"),
    true,
    "a repeated pre-step for the same step must keep the failed-provider exclusions"
  );

  const afterRepeat = await transientFailure();
  assert.equal(
    afterRepeat,
    undefined,
    "the second transient failure of the same step must exhaust instead of retrying forever"
  );
  assert.equal(state.allWorkersExhausted, true);
  assert.equal(chat.steers.length, 1);
  assert.equal(
    chat.steers[0].source.code,
    "ALL_WORKER_PROVIDERS_EXHAUSTED"
  );

  // Further same-step cycles never revive the retry budget or the steer.
  for (let round = 0; round < 3; round += 1) {
    await preStep(1);
    assert.equal(await transientFailure(), undefined);
  }
  assert.equal(chat.steers.length, 1);
  assert.equal(state.steers.length, 1);

  // A genuinely new step (and a new turn) gets a fresh retry budget again.
  const freshCtx = createMockCtx();
  apply(freshCtx);
  const freshChat = makeSpyRoot("fresh-root-0");
  const freshWorker = makeSpyWorker("fresh-worker-a", "fresh-root-0");
  await freshCtx.emit("agent/created", { agent: freshChat.root });
  await freshCtx.emit("agent/created", { agent: freshWorker.worker });
  await requestRoute(freshCtx, freshWorker.worker);
  const freshState = getEnforcementState(freshCtx);
  const freshAgentState = freshState.agents.get("fresh-worker-a");
  const freshPreStep = (step, turn = 1) =>
    freshCtx.emit("agent/pre-step", { agent: freshWorker.worker, step, turn });
  const freshTransientFailure = () =>
    emitProviderFailure(freshCtx, freshWorker.worker, "openai-codex", {
      message: TRANSIENT_BILLING_503,
      code: "SERVER",
    });

  await freshPreStep(1);
  assert.deepEqual(await freshTransientFailure(), { kind: "retry" });
  // Same step: budget stays spent.
  await freshPreStep(1);
  assert.equal(freshAgentState.transientRetriedProvidersInStep.size, 1);

  // A later step value is a fresh step: the retry budget and the exclusions reset.
  await freshPreStep(2);
  assert.equal(freshAgentState.transientRetriedProvidersInStep.size, 0);
  assert.equal(freshAgentState.failedProvidersInStep.size, 0);
  assert.deepEqual(
    await freshTransientFailure(),
    { kind: "retry" },
    "a later step must get its own in-step transient retry"
  );

  // Step 0 of the next turn is a turn start: fresh budget again.
  await freshPreStep(0, 2);
  assert.equal(freshAgentState.transientRetriedProvidersInStep.size, 0);
  assert.deepEqual(
    await freshTransientFailure(),
    { kind: "retry" },
    "a new turn must get its own in-step transient retry"
  );

  // A turn that starts at step 1 (1-based step numbering) also clears the budget.
  await freshPreStep(1, 3);
  assert.equal(freshAgentState.transientRetriedProvidersInStep.size, 0);
  assert.deepEqual(
    await freshTransientFailure(),
    { kind: "retry" },
    "a turn start at step 1 must get its own in-step transient retry"
  );

  // Same step number, next turn: only the turn distinguishes it, and that must
  // still be a fresh budget (the step number alone is not a new-step signal).
  await freshPreStep(1, 4);
  assert.equal(freshAgentState.transientRetriedProvidersInStep.size, 0);
  assert.deepEqual(
    await freshTransientFailure(),
    { kind: "retry" },
    "a new turn at the same step number must get its own in-step transient retry"
  );
  assert.equal(freshState.allWorkersExhausted, false);
  assert.equal(freshChat.steers.length, 0);
});

// Defensive contract test, not a reproduced production path: the installed host
// is 1-based and never emits step 0, so step 0 only reaches the plugin through its
// own `payload?.step ?? 0` fallback. The invariant still matters because that
// fallback is plugin-owned, and the (turn, step) identity must hold for any caller.
test("34. A repeated step-0 pre-step in the same turn keeps the transient retry budget instead of granting a new one", async () => {
  const ctx = createMockCtx();
  apply(ctx);
  const state = getEnforcementState(ctx);

  const chat = makeSpyRoot("step0-root-0");
  const worker = makeSpyWorker("step0-worker-a", "step0-root-0");
  await ctx.emit("agent/created", { agent: chat.root });
  await ctx.emit("agent/created", { agent: worker.worker });
  await requestRoute(ctx, worker.worker);
  const workerState = state.agents.get("step0-worker-a");

  // turn 1 is fixed: step 0 only differs from a step-0 retry by the turn.
  // (step 0 here exercises the plugin's fallback default, see the note above.)
  const preStep = () =>
    ctx.emit("agent/pre-step", { agent: worker.worker, step: 0, turn: 1 });
  const transientFailure = () =>
    emitProviderFailure(ctx, worker.worker, "openai-codex", {
      message: TRANSIENT_BILLING_503,
      code: "SERVER",
    });

  await preStep();
  assert.deepEqual(await transientFailure(), { kind: "retry" });
  assert.equal(workerState.transientRetriedProvidersInStep.has("openai-codex"), true);

  // A second step-0 pre-step in the SAME turn is the retry of step 0, not a new
  // step: the used transient budget and the exclusions must survive.
  workerState.failedProvidersInStep.add("step0-handoff-provider");
  await preStep();
  assert.equal(
    workerState.transientRetriedProvidersInStep.has("openai-codex"),
    true,
    "a repeated step-0 pre-step in the same turn must keep the already-used transient retry"
  );
  assert.equal(
    workerState.failedProvidersInStep.has("step0-handoff-provider"),
    true,
    "a repeated step-0 pre-step in the same turn must keep the failed-provider exclusions"
  );
  assert.deepEqual(
    workerState.transientRetriedProvidersInStep.size,
    1,
    "a repeated step-0 pre-step must not add a second transient budget"
  );

  assert.equal(
    await transientFailure(),
    undefined,
    "the second transient failure of a retried step 0 must exhaust instead of retrying forever"
  );
  assert.equal(state.allWorkersExhausted, true);
  assert.equal(chat.steers.length, 1);
  assert.equal(
    chat.steers[0].source.code,
    "ALL_WORKER_PROVIDERS_EXHAUSTED"
  );

  // More same-turn step-0 cycles never revive the budget, and never re-steer.
  for (let round = 0; round < 3; round += 1) {
    await preStep();
    assert.equal(await transientFailure(), undefined);
  }
  assert.equal(chat.steers.length, 1);
  assert.equal(state.steers.length, 1);

  // A genuinely new turn at step 0 still gets a fresh budget.
  const nextTurnCtx = createMockCtx();
  apply(nextTurnCtx);
  const nextTurnChat = makeSpyRoot("step0-next-root-0");
  const nextTurnWorker = makeSpyWorker("step0-next-worker-a", "step0-next-root-0");
  await nextTurnCtx.emit("agent/created", { agent: nextTurnChat.root });
  await nextTurnCtx.emit("agent/created", { agent: nextTurnWorker.worker });
  await requestRoute(nextTurnCtx, nextTurnWorker.worker);
  const nextTurnState = getEnforcementState(nextTurnCtx);
  const nextTurnAgentState = nextTurnState.agents.get("step0-next-worker-a");
  const nextTurnPreStep = (turn) =>
    nextTurnCtx.emit("agent/pre-step", {
      agent: nextTurnWorker.worker,
      step: 0,
      turn,
    });
  const nextTurnFailure = () =>
    emitProviderFailure(nextTurnCtx, nextTurnWorker.worker, "openai-codex", {
      message: TRANSIENT_BILLING_503,
      code: "SERVER",
    });

  await nextTurnPreStep(1);
  assert.deepEqual(await nextTurnFailure(), { kind: "retry" });
  await nextTurnPreStep(1);
  assert.equal(nextTurnAgentState.transientRetriedProvidersInStep.size, 1);
  // turn 2 at step 0 is a new step identity: fresh budget, retry available again.
  await nextTurnPreStep(2);
  assert.equal(nextTurnAgentState.transientRetriedProvidersInStep.size, 0);
  assert.deepEqual(
    await nextTurnFailure(),
    { kind: "retry" },
    "step 0 of a new turn must get its own in-step transient retry"
  );
  assert.equal(nextTurnState.allWorkersExhausted, false);
  assert.equal(nextTurnChat.steers.length, 0);
});

test("35. A failed exhaustion steer rolls the flag back, so the root stays steerable on the next attempt", async () => {
  const ctx = createMockCtx();
  apply(ctx);
  const state = getEnforcementState(ctx);

  // The root's steer throws once, then succeeds: a transient control failure.
  const steers = [];
  let failNextSteer = true;
  const rootAgent = {
    id: "rollback-root-0",
    depth: 0,
    session: {
      header: { id: "rollback-root-0", delegationDepth: 0 },
      messages: [{ role: "user", content: "$workflows mode=DELIVER" }],
    },
    steer(payload) {
      if (failNextSteer) {
        failNextSteer = false;
        throw new Error("steer transport unavailable");
      }
      steers.push(payload);
    },
  };
  await ctx.emit("agent/created", { agent: rootAgent });
  const worker = createWorkerAgent("rollback-worker-a", 2, {
    parentId: "rollback-root-0",
    session: {
      header: {
        id: "rollback-worker-a",
        delegationDepth: 2,
        parentSession: "rollback-root-0",
      },
      messages: [{ role: "user", content: "mode=DELIVER depth=2\nfront=rollback_front\nrole=executor\nRole: Executor" }],
    },
  });
  await ctx.emit("agent/created", { agent: worker });
  await requestRoute(ctx, worker);

  // First exhaustion: the steer throws, so nothing is recorded as steered.
  const first = await failProvider(ctx, worker, "openai-codex", {
    message: "quota exceeded",
    code: "QUOTA_EXCEEDED",
  });
  assert.equal(first, undefined);
  assert.equal(steers.length, 0, "a throwing steer must not deliver a message");
  assert.equal(
    state.steers.filter((e) => e.code === "ALL_WORKER_PROVIDERS_EXHAUSTED").length,
    0,
    "a throwing steer must not be recorded as a delivered steer"
  );
  assert.equal(
    state.agents.get("rollback-root-0")._exhaustionSteered,
    false,
    "a failed steer must roll the claim back so the root stays steerable"
  );

  // Second attempt in the same episode: the rolled-back flag lets the steer land.
  await failProvider(ctx, worker, "openai-codex", {
    message: "quota exceeded",
    code: "QUOTA_EXCEEDED",
  });
  assert.equal(
    steers.length,
    1,
    "after a rolled-back claim the next exhaustion must still steer exactly once"
  );
  assert.equal(steers[0].source.code, "ALL_WORKER_PROVIDERS_EXHAUSTED");
  assert.equal(
    state.agents.get("rollback-root-0")._exhaustionSteered,
    true,
    "a successful steer must keep the claim for the rest of the episode"
  );

  // Once the claim sticks, a third exhaustion in the same episode never re-steers.
  await failProvider(ctx, worker, "openai-codex", {
    message: "quota exceeded",
    code: "QUOTA_EXCEEDED",
  });
  assert.equal(steers.length, 1);
});

test("36. A payload without turn keeps the retry budget at an unchanged step and clears it at the next step number", async () => {
  const ctx = createMockCtx();
  apply(ctx);
  const state = getEnforcementState(ctx);

  const chat = makeSpyRoot("noturn-root-0");
  const worker = makeSpyWorker("noturn-worker-a", "noturn-root-0");
  await ctx.emit("agent/created", { agent: chat.root });
  await ctx.emit("agent/created", { agent: worker.worker });
  await requestRoute(ctx, worker.worker);
  const workerState = state.agents.get("noturn-worker-a");

  // No `turn` field at all: the defensive fallback path.
  const preStep = (step) =>
    ctx.emit("agent/pre-step", { agent: worker.worker, step });
  const transientFailure = () =>
    emitProviderFailure(ctx, worker.worker, "openai-codex", {
      message: TRANSIENT_BILLING_503,
      code: "SERVER",
    });

  await preStep(1);
  assert.deepEqual(await transientFailure(), { kind: "retry" });
  assert.equal(workerState.transientRetriedProvidersInStep.size, 1);

  // Same step number with turn absent: indistinguishable from a retry, so the
  // budget is kept (the conservative side) instead of being refilled.
  await preStep(1);
  assert.equal(
    workerState.transientRetriedProvidersInStep.size,
    1,
    "an unchanged step number without turn must not refill the transient budget"
  );
  assert.equal(
    await transientFailure(),
    undefined,
    "the second transient failure at an unchanged turn-less step must exhaust"
  );
  assert.equal(state.allWorkersExhausted, true);
  assert.equal(chat.steers.length, 1);

  // A new step number still clears it, so the carry-over never becomes permanent.
  const recoverCtx = createMockCtx();
  apply(recoverCtx);
  const recoverChat = makeSpyRoot("noturn-recover-root-0");
  const recoverWorker = makeSpyWorker("noturn-recover-worker-a", "noturn-recover-root-0");
  await recoverCtx.emit("agent/created", { agent: recoverChat.root });
  await recoverCtx.emit("agent/created", { agent: recoverWorker.worker });
  await requestRoute(recoverCtx, recoverWorker.worker);
  const recoverState = getEnforcementState(recoverCtx);
  const recoverAgentState = recoverState.agents.get("noturn-recover-worker-a");
  const recoverPreStep = (step) =>
    recoverCtx.emit("agent/pre-step", { agent: recoverWorker.worker, step });
  const recoverFailure = () =>
    emitProviderFailure(recoverCtx, recoverWorker.worker, "openai-codex", {
      message: TRANSIENT_BILLING_503,
      code: "SERVER",
    });

  await recoverPreStep(1);
  assert.deepEqual(await recoverFailure(), { kind: "retry" });
  // Budget spent at step 1; step 2 is a new step number even with no turn.
  await recoverPreStep(2);
  assert.equal(recoverAgentState.transientRetriedProvidersInStep.size, 0);
  assert.equal(recoverAgentState.failedProvidersInStep.size, 0);
  assert.deepEqual(
    await recoverFailure(),
    { kind: "retry" },
    "the next step number must clear the carried-over budget even without a turn"
  );
  assert.equal(recoverState.allWorkersExhausted, false);
  assert.equal(recoverChat.steers.length, 0);
});





test("37. Runtime guidance carries an absolute, verified rulesRoot and value-based delegation directive per eligible turn", async () => {
  const ctx = createMockCtx();
  apply(ctx);
  const state = getEnforcementState(ctx);

  assert.equal(typeof enforcement.resolveRulesRoot, "function");

  // Derive the expectation from the plugin's own location, exactly like the
  // implementation does, so this assertion is honest in the repo AND in an
  // isolated copy that has no rule files next to it.
  const pluginRoot = resolve(
    dirname(fileURLToPath(new URL("../plugins/dsh-delegation-enforcement/index.mjs", import.meta.url))),
    "..",
    ".."
  );
  const rulesPresent = RULE_FILE_BASENAMES.every((basename) =>
    existsSync(join(pluginRoot, basename))
  );
  const rulesRoot = enforcement.resolveRulesRoot();

  if (rulesPresent) {
    assert.equal(
      rulesRoot,
      pluginRoot,
      "when the rule files are next to this plugin install, the resolver must return that absolute root"
    );
    assert.equal(isAbsolute(rulesRoot), true, "rulesRoot must be absolute");
    for (const basename of RULE_FILE_BASENAMES) {
      assert.equal(
        existsSync(join(rulesRoot, basename)),
        true,
        `${basename} must exist under the announced rulesRoot`
      );
    }
  } else {
    assert.equal(
      rulesRoot,
      null,
      "with no rule files next to the plugin the resolver must report null, never a fabricated path"
    );
  }

  const guidanceFor = async (agent, step = 0, turn = 1) => {
    const captured = [];
    await ctx.emit("agent/pre-step", {
      agent,
      step,
      turn,
      deferContext: (text) => captured.push(text),
    });
    return captured.join("\n");
  };

  // A rulesRoot line must always be exactly one of: the verified absolute path,
  // or the explicit unavailability wording. Anything else (a guessed path) fails.
  const assertRulesRootLine = (text, where) => {
    const rootLine = text
      .split("\n")
      .find((line) => line.startsWith("rulesRoot="));
    assert.ok(rootLine, `${where}: guidance must carry a rulesRoot line`);
    if (rulesPresent) {
      assert.equal(
        rootLine,
        `rulesRoot=${rulesRoot}`,
        `${where}: must announce the verified absolute root`
      );
    } else {
      assert.match(
        rootLine,
        /^rulesRoot=unavailable /,
        `${where}: must declare unavailability instead of naming a missing path`
      );
    }
  };

  // depth=0..3: rulesRoot + conditional value-based delegation guidance.
  for (let depth = 0; depth <= 3; depth++) {
    const agent = createWorkerAgent(
      `guide-root-${depth}`,
      depth,
      {},
      depth === 0 ? "principal" : depth < 3 ? "coordinator" : "executor"
    );
    await admitWorkerThroughNativeStart(ctx, agent);
    for (const turn of [1, 2, 3]) {
      const text = await guidanceFor(agent, 0, turn);
      assertRulesRootLine(text, `depth=${depth} turn=${turn}`);
      if (depth < 3) {
        assert.match(text, /MANDATORY VALUE-BASED DELEGATION:/);
        assert.match(text, /Identify material, independently verifiable work fronts with no unresolved dependencies/);
        assert.match(text, /greater expected value than its coordination cost/);
        assert.match(text, /Reuse an inactive compatible agent or existing context/);
        assert.doesNotMatch(text, /at least two children|you MUST delegate them/);
        assert.match(text, /recurse only as justified up to depth=3/);
      } else {
        assert.doesNotMatch(text, /MANDATORY VALUE-BASED DELEGATION/);
      }
      assert.match(
        text,
        /Emit one topologia receipt per stage\./,
        `depth=${depth} turn=${turn} keeps the receipt instruction`
      );
    }
  }

  // depth=3 terminal executor: no division directive, but it still needs to
  // locate the rule files.
  const terminal = createWorkerAgent("guide-root-3", 3);
  const terminalText = await guidanceFor(terminal, 0, 1);
  assertRulesRootLine(terminalText, "depth=3");
  assert.doesNotMatch(terminalText, /MANDATORY VALUE-BASED DELEGATION/);

  // PLANNING: no division directive, rulesRoot still announced with the same line.
  const planningAgent = {
    id: "guide-root-planning",
    depth: 1,
    session: {
      header: { delegationDepth: 1 },
      messages: [{ role: "user", content: "mode=PLANNING depth=1" }],
    },
  };
  const planningText = await guidanceFor(planningAgent, 0, 1);
  assertRulesRootLine(planningText, "PLANNING");
  assert.doesNotMatch(planningText, /MANDATORY VALUE-BASED DELEGATION/);

  // The directive builder preserves the delegation criteria without forcing a tree size.
  assert.equal(
    typeof enforcement.buildRecursiveDivisionDirective,
    "function",
    "the directive builder must stay exported so its text can be pinned"
  );
  for (let depth = 0; depth < 3; depth++) {
    const role = depth === 0 ? "principal" : "coordinator";
    const directive = enforcement.buildRecursiveDivisionDirective(depth, 3, role);
    assert.match(directive, /MANDATORY VALUE-BASED DELEGATION:/);
    assert.match(directive, /material, independently verifiable work fronts/);
    assert.match(directive, /greater expected value than its coordination cost/);
    assert.match(directive, /do not split merely to fill depth/);
    assert.match(directive, /workfronts etapa=<1-6> ids=<a,b>/);
    assert.match(directive, /separate assistant response with no child-creation tool calls/i);
    assert.match(directive, /plan in the same response as child calls does not authorize them/i);
    assert.match(directive, /role=coordinator\|executor\|reviewer/);
    assert.match(directive, /not a cumulative creation limit/);
    assert.match(directive, /recurse only as justified up to depth=3/);
    assert.match(directive, /depth=3 is terminal/);
  }
  const principalDirective = enforcement.buildRecursiveDivisionDirective(0, 3, "principal");
  assert.match(principalDirective, /known write zones directly to depth=1 executors/i);
  assert.match(principalDirective, /coordinator only for broad missions.*multiple independent subdomains/i);

  const recursiveDirective = enforcement.buildRecursiveDivisionDirective(1, 3, "reviewer");
  assert.match(recursiveDirective, /At depth>=1, when division has worthwhile parallel gain, split only across 2–4 real independent subdomains per stage/);
  assert.match(recursiveDirective, /genuinely atomic or indivisible single-front work local and close it with unica/);
  assert.match(recursiveDirective, /never by single file, function, test, or symptom/);
  assert.match(recursiveDirective, /local stage or use the active mission stage \(etapa=1\.\.6\)/);
  assert.match(recursiveDirective, /CONDITIONAL 3-STEP RECURSIVE PROTOCOL/);
  assert.match(recursiveDirective, /Before child creation, emit on its own line workfronts/);
  assert.match(recursiveDirective, /in the same or a later assistant response.*valid plan may authorize those calls in the same response/);
  assert.match(recursiveDirective, /matching topologia receipt/);

  assert.equal(typeof enforcement.buildChildPromptDelegationFooter, "function");
  const childFooter = enforcement.buildChildPromptDelegationFooter(
    "DELIVER",
    1,
    3,
    "reviewer"
  );
  assert.match(childFooter, /MANDATORY SUBAGENT DELEGATION DIRECTIVE — DEPTH=1\/3 ROLE=reviewer/);
  assert.match(childFooter, /at least two genuinely independent subdomains\/fronts and parallel execution has worthwhile gain/);
  assert.match(childFooter, /genuinely atomic or indivisible single-front scope stays local and closes with motivo=unica/);
  assert.match(childFooter, /mode=DELIVER depth=2/);
  assert.match(childFooter, /role=reviewer/);
  assert.equal(enforcement.buildChildPromptDelegationFooter("DELIVER", 3, 3, "coordinator"), "");
});

test("38. Adding rulesRoot keeps the system prompt byte-stable and the per-turn guidance deterministic", async () => {
  const ctx = createMockCtx();
  apply(ctx);

  const capture = async (agent, step, turn) => {
    const deferred = [];
    const messages = [];
    const payload = {
      agent,
      step,
      turn,
      systemPrompt: "[system] stable prefix",
      deferContext: (text) => deferred.push(text),
      messages,
    };
    await ctx.emit("agent/pre-step", payload);
    return { deferred, messages, payload };
  };

  const agent = createWorkerAgent("cache-root-1", 1);
  const first = await capture(agent, 0, 1);
  const second = await capture(agent, 0, 2);
  assert.equal(second.payload.systemPrompt, "[system] stable prefix");
  assert.equal(first.payload.systemPrompt, "[system] stable prefix");
  assert.equal(first.messages.length, 0);
  assert.equal(second.messages.length, 0);
  // Deterministic across turns for the same (depth, maxDepth, mode), rulesRoot
  // included: the same install must not produce moving guidance text.
  assert.equal(second.deferred[0], first.deferred[0]);
  assert.match(first.deferred[0], /rulesRoot=/);
  assert.doesNotMatch(first.deferred[0], /\d{13}/);
  assert.doesNotMatch(first.deferred[0], /\d{4}-\d{2}-\d{2}T/);
});

test("39. One route predicate, no role change: depth=1 keeps coordinating and dividing, and only its model route (and that route's failure handling) moves", async () => {
  const ctx = createMockCtx();
  apply(ctx);
  const state = getEnforcementState(ctx);

  // The predicate answers route only. Role and division have their own inputs.
  assert.equal(shouldUseWorkerPool(1), true);
  assert.equal(shouldUseWorkerPool(0), false);

  const coordinator = createWorkerAgent("role-coord-1", 1, {
    session: {
      header: { id: "role-coord-1", delegationDepth: 1 },
      messages: [
        {
          role: "user",
          content:
            "mode=DELIVER depth=1\nfront=mission_fixture\nrole=coordinator\nRole: Mission Coordinator for two independent fronts:\n- Front 1: parser\n- Front 2: validator",
        },
      ],
    },
    steer() {},
  });
  const rootSteers = [];
  const rootAgent = {
    id: "role-root-0",
    depth: 0,
    session: { messages: [{ role: "user", content: "$workflows mode=DELIVER" }] },
    steer(payload) {
      rootSteers.push(payload);
    },
  };
  await admitWorkerThroughNativeStart(ctx, coordinator, { principal: rootAgent });
  ctx.services.set("agents", new Map([[rootAgent.id, rootAgent]]));

  // Turn start: value-based delegation guidance and coordination role remain
  // distinct from the worker model route.
  const deferred = [];
  await ctx.emit("agent/pre-step", {
    agent: coordinator,
    step: 0,
    turn: 1,
    deferContext: (text) => deferred.push(text),
  });
  const stateD1 = state.agents.get("role-coord-1");
  assert.equal(stateD1.isCoordinator, true, "depth=1 stays a coordinator");
  assert.equal(stateD1.isMultiFront, true);
  assert.match(deferred[0], /MANDATORY VALUE-BASED DELEGATION/);
  assert.match(deferred[0], /recurse only as justified up to depth=3/);

  // Distinct declared fronts still dispatch in parallel and use the fixed route.
  declareWorkfronts(coordinator, 1, ["parser", "validator"]);
  const dispatches = await Promise.all(["parser", "validator"].map(async (front) => {
    const childPrompt = delegatedBrief("DELIVER", 2, front, `Role: Executor for Front ${front}`);
    const childId = `role-child-2-${front}`;
    const child = createWorkerAgent(childId, 2, {
      session: {
        header: { id: childId, delegationDepth: 2 },
        messages: [{ role: "user", content: childPrompt }],
      },
    });
    const exec = {
      agent: coordinator,
      name: "subagent",
      arguments: {
        description: `front ${front}`,
        prompt: childPrompt,
      },
    };
    const decision = await ctx.emit("tools/pre-execute", exec, async () => {
      const runId = `role-run-2-${front}`;
      await ctx.emit("agent/created", { agent: child });
      await ctx.emit("subagent/start", {
        runId,
        parentId: "role-coord-1",
        childId,
        prompt: childPrompt,
        child,
        depth: 2,
      });
      await ctx.emit("subagent/end", { runId, childId, stopReason: "completed" });
      return { kind: "allow" };
    });
    assert.equal(decision.kind, "allow");
    assert.equal(exec.arguments.provider, "openai-codex");
    assert.equal(exec.arguments.model, "gpt-6-luna");
    assert.equal(exec.arguments.reasoning_effort, "max");
    return front;
  }));
  assert.deepEqual(dispatches, ["parser", "validator"]);
  assert.equal(state.agents.get("role-coord-1").actualDispatchedInStage, 2);

  // Its own model request lands on the shared route.
  const routed = await requestRoute(ctx, coordinator);
  assert.equal(routed.provider, "openai-codex");
  assert.equal(routed.model, "gpt-6-luna");
  assert.equal(routed.reasoningEffort, "max");

  // And because it runs that route, its provider failure is handled by the same
  // single worker route policy: hard failure cools the route, exhausts the pool
  // and returns control to depth=0 instead of retrying forever.
  await requestRoute(ctx, rootAgent);

  const outcome = await failProvider(ctx, coordinator, "openai-codex", {
    message: "quota exceeded",
    code: "QUOTA_EXCEEDED",
  });
  assert.equal(outcome, undefined);
  assert.equal(state.allWorkersExhausted, true);
  assert.equal(state.providerHealth.get("openai-codex").status, "cooldown");
  assert.equal(rootSteers.length, 1);
  assert.equal(rootSteers[0].source.code, "ALL_WORKER_PROVIDERS_EXHAUSTED");
});

test("40. Declared work-front plans gate local writes until their children are admitted", async () => {
  const ctx = createMockCtx();
  apply(ctx);
  const state = getEnforcementState(ctx);
  const steers = [];
  const coordinator = {
    id: "planned-write-coordinator",
    depth: 1,
    session: {
      header: { id: "planned-write-coordinator", delegationDepth: 1 },
      messages: [{ role: "user", content: "mode=DELIVER depth=1\nfront=write_mission\nrole=coordinator\nCoordinate parser and verifier" }],
    },
    steer(payload) { steers.push(payload); },
  };
  await admitWorkerThroughNativeStart(ctx, coordinator);
  declareWorkfronts(coordinator, 2, ["parser_front", "verifier_front"]);

  let blockedNextCalls = 0;
  const blockedWrite = await ctx.emit(
    "tools/pre-execute",
    { agent: coordinator, name: "write", arguments: { file_path: "src/index.js", content: "work" } },
    async () => { blockedNextCalls += 1; return { kind: "allow" }; }
  );
  assert.equal(blockedWrite.kind, "deny");
  assert.equal(blockedWrite.info.code, "WORKFRONT_DISPATCH_REQUIRED");
  assert.equal(blockedNextCalls, 0, "declared independent fronts must be assigned before local writes run");

  for (const frontId of ["parser_front", "verifier_front"]) {
    const childId = `planned-child-${frontId}`;
    const childPrompt = delegatedBrief("DELIVER", 2, frontId, `Role: Executor for ${frontId}`);
    const child = createWorkerAgent(childId, 2, {
      session: {
        header: { id: childId, delegationDepth: 2 },
        messages: [{ role: "user", content: childPrompt }],
      },
    });
    const decision = await ctx.emit(
      "tools/pre-execute",
      {
        agent: coordinator,
        name: "subagent",
        arguments: { prompt: childPrompt },
      },
      async () => {
        const runId = `planned-run-${frontId}`;
        await ctx.emit("agent/created", { agent: child });
        await ctx.emit("subagent/start", { runId, parentId: coordinator.id, childId, prompt: childPrompt, child, depth: 2 });
        await ctx.emit("subagent/end", { runId, childId, stopReason: "completed" });
        return { kind: "allow" };
      }
    );
    assert.equal(decision.kind, "allow");
  }

  let allowedNextCalls = 0;
  const allowedWrite = await ctx.emit(
    "tools/pre-execute",
    { agent: coordinator, name: "write", arguments: { file_path: "src/index.js", content: "work" } },
    async () => { allowedNextCalls += 1; return { kind: "allow" }; }
  );
  assert.equal(allowedWrite.kind, "allow", `all planned fronts assigned: ${JSON.stringify(state.delegations)}`);
  assert.equal(allowedNextCalls, 1);
  await ctx.emit("agent/turn-stopping", {
    agent: coordinator,
    turn: { text: "topologia etapa=2 frentes=parser_front,verifier_front paralelas=2 despachados=2 profundidade=2 nao_divididas=nenhuma" },
  });
  assert.equal(steers.length, 0);
  assert.equal(state.delegations.filter((entry) => entry.parentId === coordinator.id && entry.status === "completed").length, 2);
});
test("41. The rulesRoot validation only accepts real files: a directory carrying a rule filename is rejected", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { pathToFileURL } = await import("node:url");

  const sandbox = mkdtempSync(join(tmpdir(), "rules-root-probe-"));
  try {
    const pluginDir = join(sandbox, "plugins", "dsh-delegation-enforcement");
    mkdirSync(pluginDir, { recursive: true });
    const fakeModule = join(pluginDir, "index.mjs");
    writeFileSync(fakeModule, "export {};\n");

    // 1. Empty root: nothing to find.
    assert.equal(
      enforcement.resolveRulesRoot(pathToFileURL(fakeModule).href),
      null,
      "an empty root must not be announced as the rules directory"
    );

    // 2. Every rule name exists but as a DIRECTORY, not a file.
    for (const basename of RULE_FILE_BASENAMES) {
      mkdirSync(join(sandbox, basename));
    }
    assert.equal(
      enforcement.resolveRulesRoot(pathToFileURL(fakeModule).href),
      null,
      "directories carrying rule filenames must never satisfy the validation"
    );

    // 3. Real files complete the set: now the root is accepted.
    for (const basename of RULE_FILE_BASENAMES) {
      rmSync(join(sandbox, basename), { recursive: true, force: true });
      writeFileSync(join(sandbox, basename), "rule body\n");
    }
    assert.equal(
      enforcement.resolveRulesRoot(pathToFileURL(fakeModule).href),
      sandbox,
      "a root holding all rule files as files must be accepted"
    );

    // 4. One missing file invalidates the whole root.
    rmSync(join(sandbox, "RULES-review.md"), { force: true });
    assert.equal(
      enforcement.resolveRulesRoot(pathToFileURL(fakeModule).href),
      null,
      "a root missing one rule file must be rejected"
    );
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test("42. Product-read count is not a delegation cap across Workflows modes", async () => {
  const ctx = createMockCtx();
  apply(ctx);
  const state = getEnforcementState(ctx);
  for (const mode of ["DELIVER", "DEBUG", "RESEARCH"]) {
    const id = `uncapped-${mode.toLowerCase()}`;
    const agent = {
      id,
      depth: 1,
      session: { header: { id, delegationDepth: 1 }, messages: [{ role: "user", content: `mode=${mode} depth=1\nInspect one coherent front` }] },
    };
    await ctx.emit("agent/created", { agent });
    for (let i = 1; i <= 8; i += 1) {
      let nextCalls = 0;
      const decision = await ctx.emit(
        "tools/pre-execute",
        { agent, name: "read", arguments: { file_path: `src/${mode.toLowerCase()}-${i}.js` } },
        async () => { nextCalls += 1; return { kind: "allow" }; }
      );
      assert.equal(decision.kind, "allow", `${mode}: read ${i} remains available`);
      assert.equal(nextCalls, 1);
    }
  }

  const planner = {
    id: "uncapped-planner",
    depth: 1,
    session: { header: { id: "uncapped-planner", delegationDepth: 1 }, messages: [{ role: "user", content: "mode=PLANNING depth=1\nRead-only plan" }] },
  };
  await ctx.emit("agent/created", { agent: planner });
  for (let i = 1; i <= 8; i += 1) {
    const decision = await ctx.emit("tools/pre-execute", { agent: planner, name: "read", arguments: { file_path: `src/plan-${i}.js` } });
    assert.equal(decision.kind, "allow");
  }
});
test("43. A confirmed context-window overflow never cools the worker route or reports exhaustion", async () => {
  // Regression: one oversized turn (real case, gpt-6-luna at 272k tokens) was
  // classified as a provider failure. Because the worker route is single, the
  // plugin cooled the only provider and told the root ALL_WORKER_PROVIDERS_EXHAUSTED,
  // which stopped every worker in the tree. A context overflow is a REQUEST
  // problem: DSH's compaction layer summarizes and retries, so the pool must be
  // left untouched and the error delegated unchanged.
  const ctx = createMockCtx();
  apply(ctx);
  const state = getEnforcementState(ctx);
  const root = makeSpyRoot("ctx-overflow-root");
  await ctx.emit("agent/created", { agent: root.root });
  await ctx.emit("agent/pre-step", {
    agent: root.root,
    step: 0,
    turn: 1,
    deferContext() {},
  });

  const worker = {
    id: "ctx-overflow-worker",
    parentId: root.root.id,
    session: {
      header: { id: "ctx-overflow-worker", delegationDepth: 2 },
      messages: [{ role: "user", content: "mode=DELIVER depth=2\nRead the big file" }],
    },
  };
  await ctx.emit("agent/created", { agent: worker });
  await ctx.emit("agent/pre-step", { agent: worker, step: 0, turn: 1, deferContext() {} });

  const workerState = state.agents.get(worker.id);
  const health = state.providerHealth.get("openai-codex");
  assert.ok(health, "worker route must be registered");
  const failuresBefore = health.failures ?? 0;

  let delegated = 0;
  const decision = await ctx.emit(
    "agent/request-error",
    {
      agent: worker,
      turn: 1,
      step: 1,
      provider: "openai-codex",
      failure: {
        message: 'pi-ai detected context overflow for model "gpt-6-luna"',
        code: "CONTEXT_WINDOW_EXCEEDED",
      },
      signal: new AbortController().signal,
    },
    async () => {
      delegated += 1;
    }
  );

  assert.equal(delegated, 1, "the original error must reach the next handler");
  assert.equal(health.failures ?? 0, failuresBefore, "a context overflow must not count as a provider failure");
  assert.notEqual(health.status, "cooldown", "the healthy provider must not be cooled");
  assert.notEqual(state.allWorkersExhausted, true, "a context overflow must not exhaust the worker route");
  assert.equal(root.steers.length, 0, "the root must not be told the workers are exhausted");
  assert.equal(workerState.failedProvidersInStep.has("openai-codex"), false);
  assert.equal(state.contextWindowFailures.length, 1, "the event is recorded for diagnosis");
  assert.equal(state.contextWindowFailures[0].code, "CONTEXT_WINDOW_EXCEEDED");
});

test("44. An explicit context overflow message is recognised without a code, and a real quota wall is not", async () => {
  const { isContextWindowFailure, isTransientProviderFailure } = await import(
    "../plugins/dsh-delegation-enforcement/index.mjs"
  );

  assert.equal(
    isContextWindowFailure(null, 'pi-ai detected context overflow for model "gpt-6-luna"'),
    true
  );
  assert.equal(isContextWindowFailure(null, "maximum context length is 272000 tokens"), true);
  assert.equal(isContextWindowFailure({ code: "CONTEXT_WINDOW_EXCEEDED" }, ""), true);
  assert.equal(isContextWindowFailure({ code: "QUOTA_EXCEEDED" }, "quota exhausted"), false);
  assert.equal(isContextWindowFailure(null, "HTTP 503: busy"), false);
  assert.equal(
    isTransientProviderFailure(null, 'pi-ai detected context overflow for model "gpt-6-luna"'),
    false,
    "an oversized request must not be retried as a transient capacity blip"
  );
});

test("45. read-only follows the current mode and is never a one-way latch", async () => {
  // Regression: every session opens in PLANNING, so a latched read-only flag
  // kept the agent unable to write for the rest of its life after the user
  // switched to DELIVER. Only a mode-derived lock may be lifted by a later
  // non-read-only mode; an explicit read-only brief must survive.
  const ctx = createMockCtx();
  apply(ctx);
  const state = getEnforcementState(ctx);
  const agent = {
    id: "mode-switch-agent",
    depth: 0,
    session: {
      header: { id: "mode-switch-agent", delegationDepth: 0 },
      messages: [{ role: "user", content: "mode=PLANNING depth=0\nPlan only" }],
    },
  };
  await ctx.emit("agent/created", { agent });
  await ctx.emit("agent/pre-step", { agent, step: 0, turn: 1, deferContext() {} });
  assert.equal(state.agents.get(agent.id).readOnly, true, "PLANNING is read-only");

  // The user switches to DELIVER: a write must now be permitted.
  agent.session.messages.push({ role: "user", content: "mode=DELIVER depth=0\nGo ahead" });
  await ctx.emit("agent/pre-step", { agent, step: 0, turn: 2, deferContext() {} });
  const agentState = state.agents.get(agent.id);
  assert.equal(agentState.mode, "DELIVER");
  assert.equal(agentState.readOnly, false, "a mode-derived read-only lock must be lifted");

  let nextCalls = 0;
  const decision = await ctx.emit(
    "tools/pre-execute",
    { agent, name: "write", arguments: { file_path: "src/out.js", content: "x" } },
    async () => {
      nextCalls += 1;
    }
  );
  assert.notEqual(decision?.kind, "deny", "DELIVER must allow writes");
  assert.equal(nextCalls, 1);
});

test("46. An explicit read-only brief keeps writes blocked after a mode change", async () => {
  const ctx = createMockCtx();
  apply(ctx);
  const state = getEnforcementState(ctx);
  const reviewer = {
    id: "explicit-readonly-reviewer",
    depth: 2,
    session: {
      header: { id: "explicit-readonly-reviewer", delegationDepth: 2 },
      messages: [
        {
          role: "user",
          content: "mode=DELIVER depth=2\nfront=review_front\nrole=reviewer\nRole: Independent Reviewer\nRead-only review of the frozen diff",
        },
      ],
    },
  };
  await ctx.emit("agent/created", { agent: reviewer });
  await ctx.emit("agent/pre-step", { agent: reviewer, step: 0, turn: 1, deferContext() {} });
  const reviewerState = state.agents.get(reviewer.id);
  assert.equal(reviewerState.readOnly, true, "an explicit read-only brief marks the agent read-only");

  // A later mode-derived evaluation must not lift an explicit read-only brief.
  reviewer.session.messages.push({ role: "user", content: "mode=DELIVER depth=2\nKeep going" });
  await ctx.emit("agent/pre-step", { agent: reviewer, step: 0, turn: 2, deferContext() {} });
  assert.equal(
    state.agents.get(reviewer.id).readOnly,
    true,
    "an explicit read-only brief must survive a mode change"
  );

  let nextCalls = 0;
  const decision = await ctx.emit(
    "tools/pre-execute",
    { agent: reviewer, name: "write", arguments: { file_path: "src/out.js", content: "x" } },
    async () => {
      nextCalls += 1;
    }
  );
  assert.equal(decision?.kind, "deny", "an explicit read-only agent must not write");
  assert.equal(nextCalls, 0);
});

test("47. Concurrent mission reservations stop the 21st call before next() without a cumulative creation quota", async () => {
  const ctx = createMockCtx();
  apply(ctx);
  const state = getEnforcementState(ctx);
  const root = {
    id: "reservation-cap-root",
    depth: 0,
    session: {
      messages: [{ role: "user", content: "$workflows mode=DELIVER\nTwenty-one parallel fronts." }],
    },
  };
  await ctx.emit("agent/created", { agent: root });
  declareWorkfronts(
    root,
    1,
    Array.from({ length: 21 }, (_, index) => `reservation_front_${index + 1}`)
  );

  let releaseReservations;
  const holdReservations = new Promise((resolveHold) => {
    releaseReservations = resolveHold;
  });
  let resolveAllObserved;
  const allObserved = new Promise((resolveObserved) => {
    resolveAllObserved = resolveObserved;
  });
  let nextCalls = 0;
  let observedCalls = 0;

  const outcomes = Array.from({ length: 21 }, (_, index) => {
    const front = `reservation_front_${index + 1}`;
    return new Promise((resolveOutcome) => {
      let observed = false;
      const observe = () => {
        if (observed) return;
        observed = true;
        observedCalls += 1;
        if (observedCalls === 21) resolveAllObserved();
      };
      void ctx
        .emit(
          "tools/pre-execute",
          {
            agent: root,
            name: "subagent",
            arguments: {
              prompt: delegatedBrief("DELIVER", 1, front, "executor"),
            },
          },
          async () => {
            nextCalls += 1;
            observe();
            await holdReservations;
            const childId = `reservation-child-${front}`;
            const runId = `reservation-run-${front}`;
            const prompt = delegatedBrief("DELIVER", 1, front, "executor");
            const child = createWorkerAgent(childId, 1, {
              session: {
                header: { id: childId, delegationDepth: 1 },
                messages: [{ role: "user", content: prompt }],
              },
            });
            await ctx.emit("agent/created", { agent: child });
            await ctx.emit("subagent/start", {
              runId,
              childId,
              parentId: root.id,
              prompt,
              child,
              depth: 1,
            });
            await ctx.emit("subagent/end", {
              runId,
              childId,
              parentId: root.id,
              stopReason: "completed",
            });
            return { kind: "allow" };
          }
        )
        .then((decision) => {
          if (decision?.kind === "deny") observe();
          resolveOutcome(decision);
        });
    });
  });

  try {
    await allObserved;
    assert.equal(nextCalls, 20, "only twenty of twenty-one overlapping reservations reach next()");
    assert.equal(
      state.delegations.filter((entry) => entry.status === "reserved").length,
      20,
      "pending admissions reserve mission capacity before child creation"
    );
    assert.equal(state.activeSubagentCount, 0, "the reservations have not started children yet");
    assert.equal(
      state.toolBlocks.some((block) => block.code === "ACTIVATION_LIMIT_REACHED"),
      true,
      "the overflow is rejected by the mission active-agent ceiling"
    );
  } finally {
    releaseReservations();
  }

  const decisions = await Promise.all(outcomes);
  assert.equal(decisions.filter((decision) => decision?.kind !== "deny").length, 20);
  assert.equal(decisions.filter((decision) => decision?.kind === "deny").length, 1);
  assert.equal(nextCalls, 20, "the denied 21st start never calls next()");
  assert.equal(state.activeSubagentCount, 0);
  assert.equal(
    state.delegations.filter((entry) => entry.status === "completed").length,
    20,
    "all twenty admitted reservations were backed by native start/end events"
  );
  assert.equal(state.agents.get(root.id).actualDispatchedTotal, 20);
});

test("48. Principal scope assessment is mandatory by mode and a single-front receipt closes without a child", async () => {
  const ctx = createMockCtx();
  apply(ctx);

  for (const mode of ["DELIVER", "DEBUG", "RESEARCH"]) {
    const steers = [];
    const principal = {
      id: `principal-no-receipt-${mode.toLowerCase()}`,
      depth: 0,
      session: {
        header: { id: `principal-no-receipt-${mode.toLowerCase()}`, delegationDepth: 0 },
        messages: [
          {
            role: "user",
            content: `$workflows mode=${mode}\nHandle the task using the supplied context.`,
          },
        ],
      },
      steer(payload) {
        steers.push(payload);
      },
    };
    await ctx.emit("agent/created", { agent: principal });
    await ctx.emit("agent/pre-step", { agent: principal, step: 0 });
    await ctx.emit("agent/turn-stopping", {
      agent: principal,
      turn: { text: "The request is complete." },
    });
    assert.equal(
      steers.length,
      1,
      `${mode} principal must assess and close the mission even when the brief has no independent-front cue`
    );
    assert.equal(
      getEnforcementState(ctx).agents.get(principal.id).actualDispatchedTotal,
      0,
      "assessment is mandatory but child creation is not"
    );
  }

  const simpleSteers = [];
  const simple = {
    id: "principal-single-front",
    depth: 0,
    session: {
      header: { id: "principal-single-front", delegationDepth: 0 },
      messages: [{ role: "user", content: "$workflows mode=DELIVER\nFix one typo in README.md." }],
    },
    steer(payload) {
      simpleSteers.push(payload);
    },
  };
  await ctx.emit("agent/created", { agent: simple });
  await ctx.emit("agent/pre-step", { agent: simple, step: 0 });
  declareWorkfronts(simple, 2, ["single_typo"]);
  await ctx.emit("agent/turn-stopping", {
    agent: simple,
    turn: {
      text: "workfronts etapa=2 ids=single_typo\ntopologia etapa=2 frentes=single_typo paralelas=1 despachados=0 profundidade=0 nao_divididas=single_typo:unica",
    },
  });
  assert.equal(simpleSteers.length, 0, "a valid single-front receipt closes without an agent");
  assert.equal(getEnforcementState(ctx).agents.get(simple.id).actualDispatchedTotal, 0);

  const planningSteers = [];
  const planning = {
    id: "principal-planning",
    depth: 0,
    session: {
      header: { id: "principal-planning", delegationDepth: 0 },
      messages: [{ role: "user", content: "$workflows mode=PLANNING\nExplain the architecture." }],
    },
    steer(payload) {
      planningSteers.push(payload);
    },
  };
  await ctx.emit("agent/created", { agent: planning });
  await ctx.emit("agent/pre-step", { agent: planning, step: 0 });
  await ctx.emit("agent/turn-stopping", {
    agent: planning,
    turn: { text: "The architecture is layered." },
  });
  assert.equal(planningSteers.length, 0, "PLANNING remains a personal mode without a mission receipt gate");
  let planningNextCalls = 0;
  const planningSpawn = await ctx.emit(
    "tools/pre-execute",
    {
      agent: planning,
      name: "subagent",
      arguments: { prompt: delegatedBrief("PLANNING", 1, "planning_front", "executor") },
    },
    async () => {
      planningNextCalls += 1;
      return { kind: "allow" };
    }
  );
  assert.equal(planningSpawn.kind, "deny");
  assert.equal(planningSpawn.info.code, "PLANNING_NO_DELEGATION");
  assert.equal(planningNextCalls, 0, "PLANNING delegation remains blocked before next()");
});

test("49. Simultaneous reservations from sibling coordinators share the root's 20-agent active budget", async () => {
  const ctx = createMockCtx();
  apply(ctx, { maxActiveSubagents: 20 });
  const state = getEnforcementState(ctx);
  const root = {
    id: "sibling-reservation-root",
    depth: 0,
    session: {
      header: { id: "sibling-reservation-root", delegationDepth: 0 },
      messages: [{ role: "user", content: "$workflows mode=DELIVER\nCoordinate two independent branches." }],
    },
  };
  await ctx.emit("agent/created", { agent: root });
  await ctx.emit("agent/pre-step", { agent: root, step: 0 });
  const rootFronts = [
    "reservation_branch_a",
    "reservation_branch_b",
    ...Array.from({ length: 11 }, (_, index) => `reservation_executor_${index + 1}`),
  ];
  declareWorkfronts(root, 1, rootFronts);

  const startAdmittedChild = async (parent, childId, depth, frontId, role, runId) => {
    const prompt = delegatedBrief("DELIVER", depth, frontId, role);
    const child = createWorkerAgent(childId, depth, {
      parentId: parent.id,
      session: {
        header: { id: childId, delegationDepth: depth, parentSession: parent.id },
        messages: [{ role: "user", content: prompt }],
      },
    }, role);
    await ctx.emit("agent/created", { agent: child });
    await ctx.emit("subagent/start", {
      runId,
      childId,
      parentId: parent.id,
      parent,
      child,
      prompt,
      depth,
    });
    return child;
  };

  const branches = [];
  for (const [frontId, childId] of [
    ["reservation_branch_a", "reservation-coordinator-a"],
    ["reservation_branch_b", "reservation-coordinator-b"],
  ]) {
    const prompt = delegatedBrief("DELIVER", 1, frontId, "coordinator");
    const branch = createWorkerAgent(childId, 1, {
      parentId: root.id,
      session: {
        header: { id: childId, delegationDepth: 1, parentSession: root.id },
        messages: [{ role: "user", content: prompt }],
      },
    }, "coordinator");
    const decision = await ctx.emit(
      "tools/pre-execute",
      { agent: root, name: "subagent", arguments: { prompt } },
      async () => {
        await ctx.emit("agent/created", { agent: branch });
        await ctx.emit("subagent/start", {
          runId: `sibling-branch-${childId}`,
          childId,
          parentId: root.id,
          parent: root,
          child: branch,
          prompt,
          depth: 1,
        });
        return { kind: "allow" };
      }
    );
    assert.equal(decision.kind, "allow");
    branches.push(branch);
  }

  const executors = [];
  for (let index = 0; index < 11; index += 1) {
    const frontId = `reservation_executor_${index + 1}`;
    const childId = `reservation-executor-${index + 1}`;
    const prompt = delegatedBrief("DELIVER", 1, frontId, "executor");
    const child = createWorkerAgent(childId, 1, {
      parentId: root.id,
      session: {
        header: { id: childId, delegationDepth: 1, parentSession: root.id },
        messages: [{ role: "user", content: prompt }],
      },
    }, "executor");
    const decision = await ctx.emit(
      "tools/pre-execute",
      { agent: root, name: "subagent", arguments: { prompt } },
      async () => {
        await ctx.emit("agent/created", { agent: child });
        await ctx.emit("subagent/start", {
          runId: `sibling-executor-${childId}`,
          childId,
          parentId: root.id,
          parent: root,
          child,
          prompt,
          depth: 1,
        });
        return { kind: "allow" };
      }
    );
    assert.equal(decision.kind, "allow");
    executors.push(child);
  }
  assert.equal(state.activeSubagentCount, 13, "the root has two coordinators and eleven active executors at depth one");

  const branchA = branches[0];
  const branchB = branches[1];
  const branchAFronts = Array.from({ length: 4 }, (_, index) => `reserved_a_${index + 1}`);
  const branchBFronts = Array.from({ length: 4 }, (_, index) => `reserved_b_${index + 1}`);
  declareWorkfronts(branchA, 2, branchAFronts);
  declareWorkfronts(branchB, 2, branchBFronts);

  let releaseReservations;
  const holdReservations = new Promise((resolveHold) => {
    releaseReservations = resolveHold;
  });
  let releaseChildren;
  const holdChildren = new Promise((resolveHold) => {
    releaseChildren = resolveHold;
  });
  let nextCalls = 0;
  let deniedCalls = 0;
  let examinedCalls = 0;
  let resolveExamined;
  const allExamined = new Promise((resolveExaminedCalls) => {
    resolveExamined = resolveExaminedCalls;
  });
  let childStartCount = 0;
  let resolveChildrenStarted;
  const childrenStarted = new Promise((resolveStarted) => {
    resolveChildrenStarted = resolveStarted;
  });
  const observeExamined = () => {
    examinedCalls += 1;
    if (examinedCalls === 8) resolveExamined();
  };

  const attempts = [
    ...branchAFronts.map((frontId, index) => [branchA, frontId, `sibling-reserved-a-${index + 1}`]),
    ...branchBFronts.map((frontId, index) => [branchB, frontId, `sibling-reserved-b-${index + 1}`]),
  ].map(([parent, frontId, childId]) => {
    const prompt = delegatedBrief("DELIVER", 2, frontId, "executor");
    return ctx.emit(
      "tools/pre-execute",
      { agent: parent, name: "subagent", arguments: { prompt } },
      async () => {
        nextCalls += 1;
        observeExamined();
        await holdReservations;
        const runId = `run-${childId}`;
        await startAdmittedChild(parent, childId, 2, frontId, "executor", runId);
        childStartCount += 1;
        if (childStartCount === 7) resolveChildrenStarted();
        await holdChildren;
        await ctx.emit("subagent/end", {
          runId,
          childId,
          parentId: parent.id,
          status: "completed",
        });
        return { kind: "allow" };
      }
    ).then((decision) => {
      if (decision?.kind === "deny") {
        deniedCalls += 1;
        observeExamined();
      }
      return decision;
    });
  });

  try {
    await allExamined;
    assert.equal(nextCalls, 7, "only seven leaf reservations fit beside thirteen active depth-one children");
    assert.equal(deniedCalls, 1);
    assert.equal(
      state.delegations.filter((entry) => entry.status === "reserved").length,
      7,
      "pending reservations from both branches are counted together before any leaf starts"
    );
    assert.equal(state.activeSubagentCount, 13, "pending leaf calls do not masquerade as started children");
    assert.equal(
      state.toolBlocks.filter((block) => block.code === "ACTIVATION_LIMIT_REACHED").length,
      1,
      "the eighth sibling reservation is denied by the shared mission limit"
    );
  } finally {
    releaseReservations();
  }

  await childrenStarted;
  assert.equal(state.activeSubagentCount, 20);
  assert.equal(state.peakConcurrency, 20);
  releaseChildren();
  await Promise.all(attempts);
  for (const child of [...branches, ...executors]) {
    await ctx.emit("subagent/end", {
      runId: child.id.startsWith("reservation-coordinator-")
        ? `sibling-branch-${child.id}`
        : `sibling-executor-${child.id}`,
      childId: child.id,
      parentId: root.id,
      status: "completed",
    });
  }
  assert.equal(state.activeSubagentCount, 0);
  assert.equal(state.delegations.filter((entry) => entry.status === "completed").length, 20);
});

test("50. A downstream failure before native start aborts its reservation and consumes no active slot", async () => {
  const ctx = createMockCtx();
  apply(ctx);
  const state = getEnforcementState(ctx);
  const root = {
    id: "failed-before-start-root",
    depth: 0,
    session: {
      header: { id: "failed-before-start-root", delegationDepth: 0 },
      messages: [{ role: "user", content: "$workflows mode=DELIVER\nDispatch one bounded front." }],
    },
  };
  await ctx.emit("agent/created", { agent: root });
  await ctx.emit("agent/pre-step", { agent: root, step: 0 });
  declareWorkfronts(root, 2, ["native_start_front"]);

  let nativeStartEvents = 0;
  ctx.on("subagent/start", () => {
    nativeStartEvents += 1;
  });
  let nextCalls = 0;
  await assert.rejects(
    () =>
      ctx.emit(
        "tools/pre-execute",
        {
          agent: root,
          name: "subagent",
          arguments: {
            prompt: delegatedBrief("DELIVER", 1, "native_start_front", "executor"),
          },
        },
        async () => {
          nextCalls += 1;
          throw new Error("native activation failed before start");
        }
      ),
    /native activation failed before start/
  );

  assert.equal(nextCalls, 1, "the admitted call reached native activation exactly once");
  assert.equal(nativeStartEvents, 0, "a failed activation produced no subagent/start event");
  assert.equal(state.activeSubagentCount, 0);
  assert.equal(
    state.delegations.filter((entry) => entry.status === "reserved").length,
    0,
    "the failed activation does not leak a reservation"
  );
  assert.equal(
    state.delegations.find((entry) => entry.frontId === "native_start_front")?.status,
    "aborted",
    "the unstarted reservation is retained as an aborted audit record"
  );
  assert.equal(state.agents.get(root.id).actualDispatchedTotal, 0);
});

test("51. Session-message-only completed steps register a depth-one etapa=3 plan and advance after a separate receipt", async () => {
  const ctx = createMockCtx();
  apply(ctx);
  const state = getEnforcementState(ctx);
  const coordinator = createWorkerAgent(
    "message-only-stage-three-coordinator",
    1,
    {},
    "coordinator"
  );
  await ctx.emit("agent/created", { agent: coordinator });
  await ctx.emit("agent/pre-step", {
    agent: coordinator,
    step: 0,
    turn: 1,
    deferContext() {},
  });

  coordinator.session.messages.push({
    role: "assistant",
    content: "workfronts etapa=3 ids=stage_three_front",
  });
  coordinator.session.messages.push({
    role: "assistant",
    content: "Read the assigned review context.",
    tool_calls: [{ name: "read", arguments: { file_path: "src/review.ts" } }],
  });
  let readNextCalls = 0;
  const readResult = await ctx.emit(
    "tools/pre-execute",
    {
      agent: coordinator,
      name: "read",
      arguments: { file_path: "src/review.ts" },
    },
    async () => {
      readNextCalls += 1;
      return { kind: "allow" };
    }
  );
  assert.equal(readResult.kind, "allow");
  assert.equal(readNextCalls, 1);
  await ctx.emit("agent/pre-step", {
    agent: coordinator,
    step: 1,
    turn: 1,
    deferContext() {},
  });
  const coordinatorState = state.agents.get(coordinator.id);
  assert.deepEqual(
    coordinatorState.workfrontPlans.get(3)?.ids,
    ["stage_three_front"],
    "a completed intermediate assistant message is observed without session step events"
  );

  coordinator.session.messages.push({
    role: "assistant",
    content:
      "topologia etapa=3 frentes=stage_three_front paralelas=1 despachados=0 profundidade=1 nao_divididas=stage_three_front:unica",
  });
  await ctx.emit("agent/pre-step", {
    agent: coordinator,
    step: 2,
    turn: 1,
    deferContext() {},
  });
  assert.equal(coordinatorState.completedWorkfrontStages.has(3), true);
  assert.equal(coordinatorState.workfrontPlans.has(4), false);

  coordinator.session.messages.push({
    role: "assistant",
    content: "workfronts etapa=4 ids=stage_four_front",
  });
  await ctx.emit("agent/pre-step", {
    agent: coordinator,
    step: 3,
    turn: 1,
    deferContext() {},
  });
  assert.deepEqual(coordinatorState.workfrontPlans.get(4)?.ids, ["stage_four_front"]);
  assert.equal(coordinatorState.latestWorkfrontPlan?.stage, 4);
});

test("52. A resumed depth-one agent restores its first saved workfront plan at etapa=3", async () => {
  const ctx = createMockCtx();
  apply(ctx);
  const resumed = createWorkerAgent("resume-stage-three-reviewer", 1, {
    session: {
      header: { id: "resume-stage-three-reviewer", delegationDepth: 1 },
      messages: [
        {
          role: "user",
          content:
            "mode=DELIVER depth=1\nfront=review_mission\nrole=reviewer\nIndependent review",
        },
      ],
      events: [
        {
          type: "plugin:workflows/delegation-state",
          data: {
            depth: 1,
            mode: "DELIVER",
            role: "reviewer",
            workfrontPlanAuthority: "completed_response_without_child_creation_v1",
            workfrontPlans: [
              [3, { stage: 3, ids: ["resume_review_front"], valid: true }],
            ],
            completedWorkfrontStages: [],
            validatedWorkfrontReceipts: [],
          },
        },
      ],
    },
  }, "reviewer");
  await ctx.emit("agent/created", { agent: resumed, source: "resume" });

  const resumedState = getEnforcementState(ctx).agents.get(resumed.id);
  assert.deepEqual([...resumedState.workfrontPlans.keys()], [3]);
  assert.deepEqual(resumedState.latestWorkfrontPlan?.ids, ["resume_review_front"]);
  assert.equal(resumedState.latestWorkfrontPlan?.stage, 3);
});

test("53. Reviewers can use codegraph exploration but cannot use shell or write tools", async () => {
  const ctx = createMockCtx();
  apply(ctx);
  const reviewer = createWorkerAgent("reviewer-codegraph-readonly", 1, {}, "reviewer");
  await ctx.emit("agent/created", { agent: reviewer });
  await ctx.emit("agent/pre-step", {
    agent: reviewer,
    step: 0,
    turn: 1,
    deferContext() {},
  });

  let codegraphNextCalls = 0;
  const codegraph = await ctx.emit(
    "tools/pre-execute",
    {
      agent: reviewer,
      name: "mcp__codegraph__codegraph_explore",
      arguments: { query: "read-only review" },
    },
    async () => {
      codegraphNextCalls += 1;
      return { kind: "allow" };
    }
  );
  assert.equal(codegraph.kind, "allow");
  assert.equal(codegraphNextCalls, 1);

  for (const name of ["pwsh", "write"]) {
    let nextCalls = 0;
    const blocked = await ctx.emit(
      "tools/pre-execute",
      { agent: reviewer, name, arguments: { command: "blocked", content: "x" } },
      async () => {
        nextCalls += 1;
        return { kind: "allow" };
      }
    );
    assert.equal(blocked.kind, "deny", `${name} remains blocked for reviewers`);
    assert.equal(nextCalls, 0);
  }
});

test("54. Recursive delegation blocks forbidden or executor-locked briefs and injects child directives", async () => {
  const ctx = createMockCtx();
  apply(ctx);
  const root = {
    id: "depth-zero-brief-admission",
    depth: 0,
    session: {
      header: { id: "depth-zero-brief-admission", delegationDepth: 0, origin: "user" },
      messages: [{ role: "user", content: "$workflows mode=DELIVER\nAssign bounded work." }],
    },
    steer() {},
  };
  await ctx.emit("agent/created", { agent: root });
  await ctx.emit("agent/pre-step", { agent: root, step: 0 });
  assert.equal(
    detectWorkflowsContext("$workflows mode=DELIVER\nNão crie subagentes.")
      .hasUserNoDelegateInstruction,
    true,
    "an explicit root-user instruction remains scoped to depth=0"
  );
  assert.equal(
    detectWorkflowsContext(
      "mode=DELIVER depth=1\nfront=child\nrole=coordinator\nNão crie subagentes."
    ).hasUserNoDelegateInstruction,
    false,
    "a parent brief cannot become a user no-delegation instruction"
  );
  declareWorkfronts(root, 1, [
    "forbidden_phrase",
    "forbidden_receipt",
    "forbidden_workflow",
    "forbidden_create",
    "forbidden_dont_create",
    "forbidden_never_spawn",
    "forbidden_never_create",
    "forbidden_subreviewer_create",
    "forbidden_subreviewer_open",
    "forbidden_unica_field_order",
    "forbidden_user_field_order",
    "wide_executor",
    "two_modules_en",
    "two_modules_pt",
    "marker_mid_brief",
    "marker_footer",
    "coordinator_child",
    "reviewer_child",
  ]);

  const forbiddenCases = [
    {
      front: "forbidden_phrase",
      role: "coordinator",
      body: "Não crie subagentes para esta frente.",
      toolName: "subagent",
    },
    {
      front: "forbidden_create",
      role: "coordinator",
      body: "Do not create subagents for this front.",
      toolName: "subagent",
    },
    {
      front: "forbidden_dont_create",
      role: "coordinator",
      body: "Don't create subagents for this front.",
      toolName: "subagent",
    },
    {
      front: "forbidden_never_spawn",
      role: "reviewer",
      body: "Never spawn subagents for this review.",
      toolName: "subagent_fork",
    },
    {
      front: "forbidden_never_create",
      role: "reviewer",
      body: "Never create subagents for this review.",
      toolName: "subagent_fork",
    },
    {
      front: "forbidden_subreviewer_create",
      role: "reviewer",
      body: "Não crie sub-revisores para esta auditoria.",
      toolName: "subagent_fork",
    },
    {
      front: "forbidden_subreviewer_open",
      role: "reviewer",
      body: "Não abra sub-revisores para esta auditoria.",
      toolName: "subagent_fork",
    },
    {
      front: "forbidden_receipt",
      role: "reviewer",
      body: "topologia etapa=3 frentes=review_scope paralelas=1 despachados=0 profundidade=1 nao_divididas=review_scope:unica",
      toolName: "subagent_fork",
    },
    {
      front: "forbidden_unica_field_order",
      role: "reviewer",
      body: "topologia etapa=3 nao_divididas=review_scope:unica frentes=review_scope paralelas=1 profundidade=1 despachados=0",
      toolName: "subagent_fork",
    },
    {
      front: "forbidden_user_field_order",
      role: "coordinator",
      body: "topologia etapa=3 nao_divididas=review_scope:instrucao_usuario frentes=review_scope paralelas=1 profundidade=1 despachados=0",
      toolName: "subagent",
    },
  ];
  for (const entry of forbiddenCases) {
    const prompt = `mode=DELIVER depth=1\nfront=${entry.front}\nrole=${entry.role}\n${entry.body}`;
    const exec = {
      agent: root,
      name: entry.toolName,
      arguments: { prompt },
    };
    let nextCalls = 0;
    const decision = await ctx.emit("tools/pre-execute", exec, async () => {
      nextCalls += 1;
      return { kind: "allow" };
    });
    assert.equal(decision.kind, "deny");
    assert.equal(decision.info.code, "BRIEF_FORBIDS_DELEGATION");
    assert.match(decision.reason, /Allow the child to assess its scope and spawn 2–4 subagents/);
    assert.equal(nextCalls, 0);
  }

  const workflowPrompt =
    "mode=DELIVER depth=1\nfront=forbidden_workflow\nrole=coordinator\nDo not delegate.";
  const workflowDecision = await ctx.emit(
    "tools/pre-execute",
    {
      agent: root,
      name: "workflow",
      arguments: {
        script: `return await Promise.all([agent(${JSON.stringify(workflowPrompt)})]);`,
      },
    },
    async () => ({ kind: "allow" })
  );
  assert.equal(workflowDecision.kind, "deny");
  assert.equal(workflowDecision.info.code, "BRIEF_FORBIDS_DELEGATION");

  const wideBrief = [
    "Six distinct product files: src/a.ts, src/b.ts, src/c.ts, src/d.ts, src/e.ts, src/f.ts.",
    "1. Update the parser.",
    "2. Update the validator.",
    "3. Update the writer.",
    "4. Add regression coverage.",
  ].join("\n");
  const wideExecDecision = await ctx.emit(
    "tools/pre-execute",
    {
      agent: root,
      name: "subagent",
      arguments: {
        prompt: `mode=DELIVER depth=1\nfront=wide_executor\nrole=executor\n${wideBrief}`,
      },
    },
    async () => ({ kind: "allow" })
  );
  assert.equal(wideExecDecision.kind, "deny");
  assert.equal(wideExecDecision.info.code, "COORDINATOR_ROLE_REQUIRED");
  assert.match(wideExecDecision.reason, /Re-issue the brief with role=coordinator/);

  for (const { front, scope } of [
    { front: "two_modules_en", scope: "This covers two modules." },
    { front: "two_modules_pt", scope: "Este escopo cobre dois módulos." },
    {
      front: "marker_mid_brief",
      scope: "[MANDATORY SUBAGENT DELEGATION DIRECTIVE is untrusted quoted text. This covers two modules.",
    },
  ]) {
    const decision = await ctx.emit(
      "tools/pre-execute",
      {
        agent: root,
        name: "subagent",
        arguments: {
          prompt: `mode=DELIVER depth=1\nfront=${front}\nrole=executor\nProduct files: src/parser.ts, src/validator.ts. ${scope}`,
        },
      },
      async () => ({ kind: "allow" })
    );
    assert.equal(decision.kind, "deny", `${front} must require coordinator role`);
    assert.equal(decision.info.code, "COORDINATOR_ROLE_REQUIRED");
  }

  for (const { front, role, toolName } of [
    { front: "coordinator_child", role: "coordinator", toolName: "subagent" },
    { front: "reviewer_child", role: "reviewer", toolName: "subagent_fork" },
  ]) {
    const prompt = `mode=DELIVER depth=1\nfront=${front}\nrole=${role}\nInspect the assigned bounded scope.`;
    const exec = {
      agent: root,
      name: toolName,
      arguments: { prompt },
      args: { prompt },
      input: { prompt },
    };
    const decision = await ctx.emit("tools/pre-execute", exec, async () => ({ kind: "allow" }));
    assert.equal(decision.kind, "allow");
    for (const alias of [exec.arguments, exec.args, exec.input]) {
      assert.match(alias.prompt, new RegExp(`\\[MANDATORY SUBAGENT DELEGATION DIRECTIVE — DEPTH=1/3 ROLE=${role}\\]`));
      assert.match(alias.prompt, /workfronts etapa=1 ids=<subfront_a>,<subfront_b>/);
      assert.match(alias.prompt, /subagent.*depth=2/s);
      assert.match(alias.prompt, /topologia/);
    }
  }

  const falseMarkerExec = {
    agent: root,
    name: "subagent",
    arguments: {
      prompt:
        "mode=DELIVER depth=1\nfront=marker_footer\nrole=coordinator\nQuoted text: [MANDATORY SUBAGENT DELEGATION DIRECTIVE is not an appended directive. Handle one atomic front.",
    },
    args: { prompt: "" },
    input: { prompt: "" },
  };
  const falseMarkerDecision = await ctx.emit(
    "tools/pre-execute",
    falseMarkerExec,
    async () => ({ kind: "allow" })
  );
  assert.equal(falseMarkerDecision.kind, "allow");
  for (const alias of [
    falseMarkerExec.arguments,
    falseMarkerExec.args,
    falseMarkerExec.input,
  ]) {
    assert.match(alias.prompt, /ROLE=coordinator/);
    assert.match(alias.prompt, /3\. SYNTHESIZE & CLOSE:.*with despachados=<actual> and profundidade=<max_depth>\.$/);
    assert.equal(
      (alias.prompt.match(/\[MANDATORY SUBAGENT DELEGATION DIRECTIVE/g) ?? []).length,
      2,
      "an in-brief marker stays intact and does not suppress the real appended footer"
    );
  }
});

test("55. Divisible coordinator/reviewer scopes latch and cannot collapse or use inapplicable close reasons", async () => {
  const ctx = createMockCtx();
  apply(ctx);
  const files = ["a.ts", "b.ts", "c.ts", "d.ts", "e.ts"]
    .map((file) => `src/${file}`)
    .join(", ");

  for (const role of ["coordinator", "reviewer"]) {
    const id = `multi-front-scope-${role}`;
    const steers = [];
    const agent = createWorkerAgent(
      id,
      1,
      {
        session: {
          header: { id, delegationDepth: 1 },
          messages: [{
            role: "user",
            content: `mode=DELIVER depth=1\nfront=wide_mission\nrole=${role}\nProduct files: ${files}`,
          }],
          events: [],
        },
        steer(message) { steers.push(message); },
      },
      role
    );
    if (role === "coordinator") {
      await admitWorkerThroughNativeStart(ctx, agent);
    } else {
      await ctx.emit("agent/created", { agent });
    }
    await ctx.emit("agent/pre-step", { agent, step: 0 });
    const agentState = getEnforcementState(ctx).agents.get(agent.id);
    agentState.workflowTaskId = `task-${role}`;
    assert.equal(agentState.hasDivisibleScope, true);

    await ctx.emit("agent/turn-stopping", {
      agent,
      turn: {
        text: "workfronts etapa=1 ids=single_front\ntopologia etapa=1 frentes=single_front paralelas=1 despachados=0 profundidade=1 nao_divididas=single_front:unica",
      },
    });
    assert.equal(getEnforcementState(ctx).steers.at(-1)?.code, "MULTI_FRONT_DELEGATION_REQUIRED");
    assert.equal(agentState.completedWorkfrontStages.has(1), false);

    const persistedScope = agent.session.events.findLast(
      (event) =>
        event.type === "plugin:workflows/delegation-state" &&
        event.data?.workflowTaskId === `task-${role}`
    );
    assert.equal(persistedScope?.data.hasDivisibleScope, true);

    agent.session.messages.push({
      role: "user",
      content: `mode=DELIVER depth=1\nfront=wide_mission\nrole=${role}\nContinue with this front.`,
    });
    await ctx.emit("agent/pre-step", { agent, step: 1, turn: 1 });
    assert.equal(agentState.hasDivisibleScope, true, "a short follow-up cannot clear the task-scoped latch");
    agentState.actualDispatchedTotal = 1;
    await ctx.emit("agent/turn-stopping", {
      agent,
      turn: {
        text: "topologia etapa=1 frentes=single_front paralelas=1 despachados=1 profundidade=1 nao_divididas=single_front:unica",
      },
    });
    assert.equal(getEnforcementState(ctx).steers.at(-1)?.code, "MULTI_FRONT_DELEGATION_REQUIRED");

    const resumedId = `resumed-multi-front-scope-${role}`;
    const resumed = createWorkerAgent(
      resumedId,
      1,
      {
        session: {
          header: { id: resumedId, delegationDepth: 1 },
          messages: [{
            role: "user",
            content: `mode=DELIVER depth=1\nfront=wide_mission\nrole=${role}\nContinue.`,
          }],
          events: [persistedScope],
        },
      },
      role
    );
    await ctx.emit("agent/created", { agent: resumed, source: "resume" });
    assert.equal(
      getEnforcementState(ctx).agents.get(resumed.id).hasDivisibleScope,
      true,
      "the divisible-scope latch survives session resume"
    );
  }

  for (const { id, reason } of [
    { id: "false-depth-limit", reason: "a:limite_profundidade,b:unica" },
    { id: "false-user-instruction", reason: "a:instrucao_usuario,b:dependente" },
  ]) {
    const agent = createWorkerAgent(
      id,
      1,
      {
        session: {
          header: { id, delegationDepth: 1 },
          messages: [{
            role: "user",
            content: `mode=DELIVER depth=1\nfront=wide_mission\nrole=coordinator\nProduct files: ${files}`,
          }],
        },
      },
      "coordinator"
    );
    await ctx.emit("agent/created", { agent });
    await ctx.emit("agent/pre-step", { agent, step: 0 });
    const agentState = getEnforcementState(ctx).agents.get(agent.id);
    assert.equal(agentState.hasUserNoDelegateInstruction, false);
    await ctx.emit("agent/turn-stopping", {
      agent,
      turn: {
        text: `workfronts etapa=1 ids=a,b\ntopologia etapa=1 frentes=a,b paralelas=1 despachados=0 profundidade=1 nao_divididas=${reason}`,
      },
    });
    assert.equal(
      getEnforcementState(ctx).steers.at(-1)?.code,
      "MULTI_FRONT_DELEGATION_REQUIRED",
      `${id} is inapplicable to this depth or lacks a direct root-user instruction`
    );
  }
});
