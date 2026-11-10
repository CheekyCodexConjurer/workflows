import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { isAbsolute, join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  name,
  ABSOLUTE_MAX_DEPTH,
  ABSOLUTE_MAX_ACTIVE_SUBAGENTS,
  MAX_RECURSIVE_SUBFRONTS_PER_STAGE,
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
  if (overrides.llm) {
    services.set("llm", overrides.llm);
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

/**
 * Advisory diagnostics are never blocking: each downgraded policy check appends
 * one `{agentId, toolName, code, reason, stage, depth, timestamp}` entry to
 * `state.advisories` and the call continues. These helpers keep the assertions
 * focused on behaviour (allowed call, one advisory, zero steers, zero cancels)
 * instead of on message text.
 */
function advisoryCodes(state, { agentId = null } = {}) {
  return (state.advisories ?? [])
    .filter((entry) => (agentId ? entry.agentId === agentId : true))
    .map((entry) => entry.code);
}

function advisoryEntries(state, code) {
  return (state.advisories ?? []).filter((entry) => entry.code === code);
}

function assertAdvisoryOnly(state, code, { agentId = null, count = 1 } = {}) {
  const entries = advisoryEntries(state, code).filter(
    (entry) => !agentId || entry.agentId === agentId
  );
  assert.equal(
    entries.length,
    count,
    `expected exactly ${count} ${code} advisory, got ${JSON.stringify(
      advisoryCodes(state, { agentId })
    )}`
  );
  for (const entry of entries) {
    assert.equal(typeof entry.reason, "string");
    assert.ok(entry.reason.length > 0, "an advisory carries a human-readable reason");
    assert.ok(Number.isFinite(entry.depth), "an advisory records the emitting depth");
    assert.ok(Number.isFinite(entry.timestamp), "an advisory records a timestamp");
  }
  assert.equal(
    state.steers.filter((entry) => !agentId || entry.agentId === agentId).length,
    0,
    `advisory ${code} must never steer the agent`
  );
  return entries;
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

test("1. Eligibility detection: parses $workflows headers, delegation headers, coordinator/multi-front cues, and depth=0..2 roles", () => {
  assert.equal(name, "dsh-delegation-enforcement");
  assert.equal(ABSOLUTE_MAX_DEPTH, 2, "the runtime has an absolute depth-two ceiling");
  assert.deepEqual(WORKFLOWS_AGENT_ROLES, [
    "principal",
    "coordinator",
    "executor",
    "reviewer",
  ]);
  assert.equal(ABSOLUTE_MAX_ACTIVE_SUBAGENTS, 999);
  assert.equal(MAX_RECURSIVE_SUBFRONTS_PER_STAGE, 3);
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
    "BUG.INV",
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

  const terminalCoordinatorCtx = detectWorkflowsContext(
    "mode=BUG.INV depth=2\nfront=terminal_work\nrole=coordinator\nRole: Coordinator"
  );
  assert.equal(terminalCoordinatorCtx.mode, "BUG.INV");
  assert.equal(terminalCoordinatorCtx.depth, 2);

  const rootBugInvCtx = detectWorkflowsContext("$workflows mode=BUG.INV");
  assert.equal(rootBugInvCtx.mode, "BUG.INV");
  assert.equal(rootBugInvCtx.readOnly, true);
  const childBugInvCtx = detectWorkflowsContext(
    "mode=BUG.INV depth=1\nfront=bug_repro\nrole=executor"
  );
  assert.equal(childBugInvCtx.mode, "BUG.INV");
  assert.equal(childBugInvCtx.depth, 1);
  assert.equal(childBugInvCtx.readOnly, true);
  assert.equal(detectWorkflowsContext({ mode: "DEBUG" }).mode, "BUG.INV");
  assert.equal(terminalCoordinatorCtx.hasDelegationHeader, true);
  assert.equal(terminalCoordinatorCtx.isCoordinator, false, "depth=2 cannot be a coordinator");
  assert.equal(terminalCoordinatorCtx.role, "executor");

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

test("2. Actual runtime delegation tracking: subagent/start, subagent/end, active children, peakConcurrency, and maxObservedSubtreeDepth up to depth=2", async () => {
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

  // Depth 0 -> depth 1 -> terminal depth 2 chain.
  await ctx.emit("subagent/start", {
    runId: "run-2",
    parentId: "coord-1a",
    childId: "exec-2",
    depth: 2,
  });
  assert.equal(state.activeSubagentCount, 3);
  assert.equal(state.peakConcurrency, 3);
  assert.equal(state.agents.get("root-0").actualDispatchedInStage, 2);
  assert.equal(state.agents.get("root-0").maxObservedSubtreeDepth, 2);
  assert.equal(state.agents.get("coord-1a").maxObservedSubtreeDepth, 2);
  assert.equal(state.agents.get("exec-2").maxObservedSubtreeDepth, 2);

  // End all children
  for (const childId of ["exec-2", "coord-1b", "coord-1a"]) {
    await ctx.emit("subagent/end", {
      childId,
      stopReason: "completed",
    });
  }

  assert.equal(state.activeSubagentCount, 0);
  assert.equal(state.peakConcurrency, 3);
  assert.equal(state.activeChildIdsByParent.get("root-0").size, 0);
  assert.equal(
    state.delegations.every((d) => d.status === "completed"),
    true
  );
});

test("3. Coordinator vs terminal executor distinction: depth=0..1 coordinators and depth=2 terminal executors", async () => {
  const ctx = createMockCtx();
  apply(ctx);
  const state = getEnforcementState(ctx);

  // Case A: depth=2 terminal executor completes without delegation -> NOT steered
  const termSteers = [];
  const termAgent = {
    id: "term-agent-2",
    depth: 2,
    session: {
      header: { delegationDepth: 2 },
      messages: [
        {
          role: "user",
          content:
            "mode=DELIVER depth=2\nfront=terminal_front\nrole=executor\nRole: Terminal Executor",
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
      text: "topologia etapa=2 frentes=leaf paralelas=1 despachados=0 profundidade=2 nao_divididas=leaf:limite_profundidade",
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

  // Case C: a depth=1 multi-front coordinator that closes with 0 delegations is
  // recorded as an advisory and never steered: closing a divisible scope
  // locally is allowed.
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
  const coordAdvisoriesBefore = state.advisories.length;
  await ctx.emit("agent/turn-stopping", {
    agent: coordAgent,
    turn: {
      text: "workfronts etapa=2 ids=rules_front,plugin_front\ntopologia etapa=2 frentes=rules_front,plugin_front paralelas=2 despachados=0 profundidade=1 nao_divididas=nenhuma\nI did everything myself without delegating.",
    },
  });
  assert.equal(coordSteers.length, 0, "a local multi-front close is allowed, never steered");
  assert.equal(state.steers.length, 0);
  const coordAdvisories = state.advisories.slice(coordAdvisoriesBefore);
  assert.equal(
    coordAdvisories.length,
    1,
    `one diagnostic record for the local multi-front close: ${JSON.stringify(
      coordAdvisories.map((entry) => entry.code)
    )}`
  );
  assert.ok(
    ["INVALID_NAO_DIVIDIDAS_REASON", "MULTI_FRONT_DELEGATION_REQUIRED"].includes(
      coordAdvisories[0].code
    ),
    `the advisory names the multi-front close problem, got ${coordAdvisories[0].code}`
  );
  assert.equal(state.violations.length, 0);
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

  // Agent claims despachados=2 when 0 subagent/start events happened: the
  // mismatch is recorded as an advisory and the turn still finishes.
  await ctx.emit("agent/turn-stopping", {
    agent,
    turn: {
      text: "topologia etapa=2 frentes=front_a,front_b paralelas=2 despachados=2 profundidade=2 nao_divididas=nenhuma",
    },
  });

  assert.equal(steers.length, 0, "a fabricated receipt never steers");
  assert.equal(state.steers.length, 0);
  assertAdvisoryOnly(state, "FABRICATED_RECEIPT_DESPACHADOS", { agentId: agent.id });
  assert.equal(state.violations.length, 0);
});

test("4a. An invalid earlier-stage receipt records an advisory and never authorizes a later-stage plan", async () => {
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
  assertAdvisoryOnly(state, "FABRICATED_RECEIPT_DESPACHADOS", { agentId: agent.id });
  assert.equal(agentState.completedWorkfrontStages.has(1), false);
  assert.equal(agentState.workfrontPlans.has(2), false);
  assert.equal(agentState.latestWorkfrontPlan.stage, 1);

  // A stale stored later plan must still be non-authorizing while stage one is
  // open. The child call itself is allowed; the mismatch stays advisory.
  const staleLaterPlan = { raw: "workfronts etapa=2 ids=b", stage: 2, ids: ["b"], valid: true };
  agentState.workfrontPlans.set(2, staleLaterPlan);
  agentState.latestWorkfrontPlan = staleLaterPlan;
  await ctx.emit("agent/pre-step", { agent, step: 0, turn: 2 });
  let nextCalls = 0;
  const decision = await ctx.emit(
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
  assert.equal(decision.kind, "allow", "child creation is never blocked on plan bookkeeping");
  assert.equal(nextCalls, 1);
  assert.ok(
    advisoryCodes(state, { agentId: agent.id }).includes("UNPLANNED_WORKFRONT"),
    `the out-of-plan front is recorded: ${JSON.stringify(
      advisoryCodes(state, { agentId: agent.id })
    )}`
  );
  assert.equal(state.steers.length, 0);
});

test("4b. Three recursive fronts are accepted; four produce advisory only", async () => {
  const createCoordinator = async (id) => {
    const ctx = createMockCtx();
    apply(ctx, { maxRecursiveSubfrontsPerStage: 10 });
    const state = getEnforcementState(ctx);
    const coordinator = createWorkerAgent(id, 1, {}, "coordinator");
    await admitWorkerThroughNativeStart(ctx, coordinator);
    return { ctx, state, coordinator, coordinatorState: state.agents.get(id) };
  };

  const three = await createCoordinator("recursive-three-front-coordinator");
  const threeIds = ["front_a", "front_b", "front_c"];
  await three.ctx.emit("agent/turn-stopping", {
    agent: three.coordinator,
    turn: { text: `workfronts etapa=1 ids=${threeIds.join(",")}` },
  });
  assert.equal(
    three.state.advisories.some((entry) => entry.code === "RECURSIVE_SUBFRONT_LIMIT_EXCEEDED"),
    false,
    "three fronts fit the absolute per-stage limit despite a higher configured value"
  );

  const four = await createCoordinator("recursive-four-front-coordinator");
  const fourIds = [...threeIds, "front_d"];
  const advisoriesBefore = four.state.advisories.length;
  await four.ctx.emit("agent/turn-stopping", {
    agent: four.coordinator,
    turn: { text: `workfronts etapa=1 ids=${fourIds.join(",")}` },
  });
  assert.equal(four.state.steers.length, 0, "an oversized plan never steers");
  const overflowAdvisories = four.state.advisories
    .slice(advisoriesBefore)
    .filter((entry) => entry.code === "RECURSIVE_SUBFRONT_LIMIT_EXCEEDED");
  assert.equal(
    overflowAdvisories.length,
    1,
    "four recursive fronts are reported exactly once as an advisory"
  );
  assert.match(overflowAdvisories[0].reason, /etapa=1/);
  assert.deepEqual(
    four.coordinatorState.workfrontPlans.get(1)?.ids,
    fourIds,
    "the oversized plan still registers so the stage can close with a valid receipt"
  );

  const oversizedPlan = {
    raw: `workfronts etapa=1 ids=${fourIds.join(",")}`,
    stage: 1,
    ids: fourIds,
    valid: true,
  };
  four.coordinatorState.workfrontPlans.set(1, oversizedPlan);
  four.coordinatorState.latestWorkfrontPlan = oversizedPlan;
  let nextCalls = 0;
  const decision = await four.ctx.emit(
    "tools/pre-execute",
    {
      agent: four.coordinator,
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
  assert.equal(decision.kind, "allow", "the recursive advisory never denies the child call");
  assert.equal(nextCalls, 1);
  assertAdvisoryOnly(four.state, "RECURSIVE_SUBFRONT_LIMIT_EXCEEDED", {
    agentId: four.coordinator.id,
  });
  assert.equal(four.state.violations.length, 0);
});

test("4c. An oversized workfront plan never blocks stage closure through a valid receipt", async () => {
  const ctx = createMockCtx();
  apply(ctx);
  const state = getEnforcementState(ctx);
  const coordinator = createWorkerAgent(
    "recursive-overflow-closure-coordinator",
    1,
    {},
    "coordinator"
  );
  await admitWorkerThroughNativeStart(ctx, coordinator);
  const coordinatorState = state.agents.get(coordinator.id);

  const fronts = ["cl_front_a", "cl_front_b", "cl_front_c", "cl_front_d"];
  const planText = `workfronts etapa=1 ids=${fronts.join(",")}`;
  await ctx.emit("agent/turn-stopping", {
    agent: coordinator,
    turn: { text: planText },
  });
  assert.deepEqual(
    coordinatorState.workfrontPlans.get(1)?.ids,
    fronts,
    "the four-front plan registers"
  );

  for (const front of fronts) {
    const prompt = delegatedBrief("DELIVER", 2, front, "executor");
    const decision = await ctx.emit(
      "tools/pre-execute",
      { agent: coordinator, name: "subagent", arguments: { prompt } },
      async () => {
        const child = createWorkerAgent(front, 2, {}, "executor");
        await ctx.emit("subagent/start", {
          runId: `run-${front}`,
          childId: child.id,
          parentId: coordinator.id,
          parent: coordinator,
          child,
          prompt,
          depth: 2,
        });
        await ctx.emit("subagent/end", {
          runId: `run-${front}`,
          childId: child.id,
          parentId: coordinator.id,
          stopReason: "completed",
        });
        return { kind: "allow" };
      }
    );
    assert.equal(decision.kind, "allow", `${front} is admitted despite the ceiling overage`);
  }

  // Plan and receipt in the SAME turn-stopping review: the overflow advisory must
  // not stop the receipt from validating and closing the stage in that same pass.
  const receipt = `topologia etapa=1 frentes=${fronts.join(",")} paralelas=4 despachados=4 profundidade=2 nao_divididas=nenhuma`;
  await ctx.emit("agent/turn-stopping", {
    agent: coordinator,
    turn: { text: `${planText}\n${receipt}` },
  });

  assert.equal(
    coordinatorState.completedWorkfrontStages.has(1),
    true,
    "a valid receipt still closes the stage above the recommended ceiling"
  );
  assert.equal(
    state.advisories.filter(
      (entry) =>
        entry.agentId === coordinator.id &&
        entry.code === "RECURSIVE_SUBFRONT_LIMIT_EXCEEDED"
    ).length > 0,
    true,
    "the overage is still reported as an advisory"
  );
  assert.equal(state.violations.length, 0);
  assert.equal(state.steers.length, 0);
});

test("5. Premature completion with invalid nao_divididas records one advisory and does not steer", async () => {
  const ctx = createMockCtx();
  apply(ctx);
  const state = getEnforcementState(ctx);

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

  assert.equal(steers.length, 0, "an invalid closed-set reason is advisory only");
  assert.equal(
    state.steers.length,
    0,
    "no agent.steer call is made for advisory codes"
  );
  assertAdvisoryOnly(state, "INVALID_NAO_DIVIDIDAS_REASON", { agentId: agent.id });
  assert.equal(state.violations.length, 0);
  assert.equal(state.toolBlocks.length, 0);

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

test("6. Advisory codes never steer and never consume the correction budget, so no retry counter can exhaust", async () => {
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
  const agentState = state.agents.get(agent.id);

  // Three consecutive turns that close the divisible scope locally. Past the
  // configured maxCorrectionsPerTurn the old contract steered twice and then
  // recorded POLICY_VIOLATION_MAX_RETRIES; the advisory contract never steers
  // and never increments the retry counter at all.
  for (const attempt of [1, 2, 3]) {
    await ctx.emit("agent/pre-step", { agent, step: 0 });
    await ctx.emit("agent/turn-stopping", {
      agent,
      turn: { text: `workfronts etapa=2 ids=front_one,front_two\ntopologia etapa=2 frentes=front_one,front_two paralelas=2 despachados=0 profundidade=1 nao_divididas=nenhuma\nAttempt ${attempt} without delegating.` },
    });
    assert.equal(steers.length, 0, `attempt ${attempt} must not steer`);
    assert.equal(
      agentState.correctionCount,
      0,
      "advisory diagnostics never increment the correction counter"
    );
    assert.equal(state.violations.length, 0, `attempt ${attempt} records no hard violation`);
  }

  assert.equal(state.steers.length, 0);
  assert.equal(
    state.violations.some((entry) => entry.code === "POLICY_VIOLATION_MAX_RETRIES"),
    false,
    "no retry-exhaustion blocker is produced for advisory-only codes"
  );
  assert.ok(
    advisoryCodes(state, { agentId: agent.id }).length >= 1,
    "each reviewed turn still records its diagnostic"
  );
  assert.equal(state.agents.get(agent.id).completedWorkfrontStages.has(2), false);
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

test("8a. BUG.INV permits exactly one reproduction file for the principal agent", async () => {
  const ctx = createMockCtx();
  apply(ctx);
  const state = getEnforcementState(ctx);
  const agent = {
    id: "buginv-principal",
    depth: 0,
    session: {
      header: { id: "buginv-principal", delegationDepth: 0, origin: "user" },
      messages: [{ role: "user", content: "$workflows mode=BUG.INV\nReproduce the failure" }],
    },
  };
  await ctx.emit("agent/created", { agent });

  const runTool = (name, args) => {
    let nextCalls = 0;
    return ctx.emit(
      "tools/pre-execute",
      { agent, name, arguments: args },
      async () => { nextCalls += 1; return { kind: "allow" }; }
    ).then((decision) => ({ decision, get nextCalls() { return nextCalls; } }));
  };
  const assertDeniedWithoutNext = async (name, args) => {
    const result = await runTool(name, args);
    assert.equal(result.decision?.kind, "deny", `${name} must be denied`);
    assert.equal(result.decision?.info?.code, "READ_ONLY_VIOLATION");
    assert.equal(result.nextCalls, 0, `${name} denial must not call next()`);
  };
  await assertDeniedWithoutNext("write", { file_path: "", content: "no" });
  await assertDeniedWithoutNext("edit", { file_path: "tests/repro.test.mjs", old_string: "a", new_string: "b" });
  await assertDeniedWithoutNext("write", { file_path: "src/cart.ts", content: "not a test" });
  await assertDeniedWithoutNext("write", { file_path: "tests/package.json", content: "not a test" });
  await assertDeniedWithoutNext("write", { file_path: "tests/README.md", content: "not a test" });
  await assertDeniedWithoutNext("write", { file_path: "tests/config.json", content: "not a test" });
  await assertDeniedWithoutNext("write", { file_path: "tests/package.json", content: "not a test file" });
  await assertDeniedWithoutNext("write", { file_path: "tests/README.md", content: "not a test file" });
  await assertDeniedWithoutNext("write", { file_path: "tests/config.json", content: "not a test file" });
  await assertDeniedWithoutNext("write", { file_path: "tests/foo.test.env", content: "bad extension" });
  await assertDeniedWithoutNext("write", { file_path: "tests/test_foo.env", content: "bad extension" });
  await assertDeniedWithoutNext("write", { file_path: "tests/foo_test.env", content: "bad extension" });
  await assertDeniedWithoutNext("write", { file_path: "tests/foo.test.json", content: "bad extension" });
  await assertDeniedWithoutNext("write", { file_path: "tests/foo.test", content: "missing extension" });
  await assertDeniedWithoutNext("write", { file_path: "C:\\temp\\tests\\cart.test.ts", content: "absolute" });
  await assertDeniedWithoutNext("write", { file_path: "../tests/cart.test.ts", content: "traversal" });
  await assertDeniedWithoutNext("write", { file_path: ".git/tests/marker.test.js", content: "vcs metadata" });
  await assertDeniedWithoutNext("apply_patch", { patch: "*** Begin Patch\\n*** Add File: tests/new.test.mjs" });
  await assertDeniedWithoutNext("apply_patch", { path: "tests/repro.test.mjs", patch: "patch" });
  await assertDeniedWithoutNext("apply_patch", { file_path: "tests/repro.test.mjs", patch: "patch" });
  await assertDeniedWithoutNext("str_replace_editor", { command: "write", path: "tests/repro.test.mjs", old_str: "a", new_str: "b" });
  await assertDeniedWithoutNext("pwsh", { command: "Set-Content -Path tests/repro.test.mjs -Value x" });
  await assertDeniedWithoutNext("pwsh", { command: "node --test; Set-Content x y" });
  await assertDeniedWithoutNext("shell", { cmd: "node -e console.log(1)" });
  await assertDeniedWithoutNext("pwsh", { command: "Get-Content (New-Item x)" });
  await assertDeniedWithoutNext("bash", { command: "node --test\nSet-Content x y" });
  await assertDeniedWithoutNext("pwsh", {
    command:
      "node --test --import=data:text/javascript,import%20%7BwriteFileSync%7D%20from%20%27node%3Afs%27%3BwriteFileSync%28%27src%2Fpwn.txt%27%2C%27x%27%29//tests/poc.test.mjs",
  });
  const allowedNodeTest = await runTool("pwsh", { command: "node --test tests/repro.test.mjs" });
  assert.equal(allowedNodeTest.decision?.kind, "allow");
  assert.equal(allowedNodeTest.nextCalls, 1);
  await assertDeniedWithoutNext("shell", { cmd: "git log --oneline -1" });
  const firstWrite = await runTool("write", { file_path: "./tests/repro.test.mjs", content: "test" });
  assert.equal(firstWrite.decision?.kind, "allow");
  assert.equal(firstWrite.nextCalls, 1, "allowed writes continue to next()");
  assert.equal(state.agents.get(agent.id).bugInvReproPath, "tests/repro.test.mjs");

  await assertDeniedWithoutNext("apply_patch", { path: "tests/repro.test.mjs", patch: "replace bound test" });
  await assertDeniedWithoutNext("apply_patch", { file_path: "tests/repro.test.mjs", patch: "replace bound test" });
  await assertDeniedWithoutNext("str_replace_editor", { command: "write", path: "tests/repro.test.mjs", old_str: "test", new_str: "changed" });
  const secondWrite = await runTool("write", { file_path: "tests/other.test.mjs", content: "no" });
  assert.equal(secondWrite.decision?.kind, "deny");
  assert.equal(secondWrite.decision?.info?.code, "READ_ONLY_VIOLATION");
  assert.equal(secondWrite.nextCalls, 0);
  const sameEdit = await runTool("edit", { file_path: "tests\\repro.test.mjs", old_string: "a", new_string: "b" });
  assert.equal(sameEdit.decision?.kind, "allow");
  assert.equal(sameEdit.nextCalls, 1);
  const otherEdit = await runTool("edit", { file_path: "tests/other.test.mjs", old_string: "a", new_string: "b" });
  assert.equal(otherEdit.decision?.kind, "deny");
  assert.equal(otherEdit.decision?.info?.code, "READ_ONLY_VIOLATION");
  assert.deepEqual(
    state.toolBlocks.slice(-2).map((block) => block.code),
    ["READ_ONLY_VIOLATION", "READ_ONLY_VIOLATION"]
  );

  const optionsOnlyChild = createWorkerAgent("options-parent-child", 1, {
    parentId: null,
    session: {
      header: { id: "options-parent-child", delegationDepth: 1 },
      messages: [{ role: "user", content: "mode=DELIVER depth=1\nfront=options_child\nrole=executor" }],
    },
    options: { parentSessionId: agent.id },
  });
  await ctx.emit("agent/created", { agent: optionsOnlyChild });
  await ctx.emit("agent/pre-step", { agent: optionsOnlyChild, step: 0 });
  const optionsChildState = state.agents.get(optionsOnlyChild.id);
  assert.equal(optionsChildState.mode, "BUG.INV");
  assert.equal(optionsChildState.modeSeal, "BUG.INV");
  let optionsChildNextCalls = 0;
  const optionsChildWrite = await ctx.emit(
    "tools/pre-execute",
    { agent: optionsOnlyChild, name: "write", arguments: { file_path: "tests/options.test.mjs", content: "no" } },
    async () => { optionsChildNextCalls += 1; return { kind: "allow" }; }
  );
  assert.equal(optionsChildWrite?.info?.code, "READ_ONLY_VIOLATION");
  assert.equal(optionsChildNextCalls, 0);

  const child = createWorkerAgent("buginv-child", 1, {
    parentId: agent.id,
    session: {
      header: { id: "buginv-child", delegationDepth: 1, parentSession: agent.id },
      messages: [{ role: "user", content: "mode=BUG.INV depth=1\nfront=child\nrole=executor" }],
    },
  });
  child.session.messages[0].content = child.session.messages[0].content.replace("BUG.INV", "DELIVER");
  await admitWorkerThroughNativeStart(ctx, child, { principal: agent });
  let childNextCalls = 0;
  const childWrite = await ctx.emit(
    "tools/pre-execute",
    { agent: child, name: "write", arguments: { file_path: "tests/child.test.mjs", content: "no" } },
    async () => { childNextCalls += 1; return { kind: "allow" }; }
  );
  assert.equal(childWrite?.kind, "deny");
  assert.equal(childWrite?.info?.code, "READ_ONLY_VIOLATION");
  assert.equal(childNextCalls, 0);
  assert.equal(
    state.toolBlocks.at(-1).code,
    "READ_ONLY_VIOLATION",
    "the child write is recorded in the runtime tool block ledger"
  );
});

test("8b. BUG.INV descendants inherit a sealed parent mode for every child creation path", async () => {
  for (const [parentMode, requestedMode] of [["BUG.INV", "DELIVER"], ["RESEARCH", "DELIVER"]]) {
    const ctx = createMockCtx();
    apply(ctx);
    const state = getEnforcementState(ctx);
    const parent = {
      id: `seal-parent-${parentMode}`,
      depth: 0,
      session: {
        header: { id: `seal-parent-${parentMode}`, delegationDepth: 0, origin: "user" },
        messages: [{ role: "user", content: `$workflows mode=${parentMode}\nInvestigate` }],
      },
    };
    await ctx.emit("agent/created", { agent: parent });
    await ctx.emit("agent/pre-step", { agent: parent, step: 0 });
    const childId = `seal-child-${parentMode}`;
    const childPrompt = delegatedBrief(requestedMode, 1, `seal_${parentMode.toLowerCase()}`, "executor");
    const child = {
      id: childId,
      depth: 1,
      parentId: parent.id,
      session: {
        header: { id: childId, delegationDepth: 1, parentSession: parent.id },
        messages: [{ role: "user", content: childPrompt }],
      },
    };
    let nextCalls = 0;
    const startResult = await ctx.emit(
      "tools/pre-execute",
      { agent: parent, name: "subagent", arguments: { prompt: childPrompt } },
      async () => {
        nextCalls += 1;
        await ctx.emit("agent/created", { agent: child });
        await ctx.emit("subagent/start", {
          runId: `seal-run-${parentMode}`, childId, parentId: parent.id,
          parent, child, prompt: childPrompt, depth: 1,
        });
        await ctx.emit("agent/pre-step", { agent: child, step: 0, prompt: childPrompt });
        return { kind: "allow" };
      }
    );
    assert.equal(startResult?.kind, "allow");
    assert.equal(nextCalls, 1);
    const childState = state.agents.get(childId);
    assert.equal(childState.mode, parentMode);
    assert.equal(childState.modeSeal, parentMode);
    let deniedWriteNextCalls = 0;
    const childWrite = await ctx.emit(
      "tools/pre-execute",
      {
        agent: child,
        name: "write",
        arguments: { file_path: "tests/sealed.test.mjs", content: "no" },
      },
      async () => { deniedWriteNextCalls += 1; return { kind: "allow" }; }
    );
    assert.equal(childWrite?.kind, "deny");
    assert.equal(childWrite?.info?.code, "READ_ONLY_VIOLATION");
    assert.equal(deniedWriteNextCalls, 0);
    assert.equal(state.toolBlocks.at(-1).code, "READ_ONLY_VIOLATION");

    const reviewerId = `seal-reviewer-${parentMode}`;
    const reviewer = {
      id: reviewerId,
      depth: 1,
      parentId: parent.id,
      session: {
        header: { id: reviewerId, delegationDepth: 1, parentSession: parent.id },
        messages: [{
          role: "user",
          content: delegatedBrief("DELIVER", 1, `review_${parentMode.toLowerCase()}`, "Role: Reviewer"),
        }],
      },
    };
    await ctx.emit("agent/created", { agent: reviewer });
    await ctx.emit("subagent/start", {
      runId: `seal-reviewer-run-${parentMode}`,
      childId: reviewerId,
      parentId: parent.id,
      parent,
      child: reviewer,
      prompt: reviewer.session.messages[0].content,
      depth: 1,
    });
    await ctx.emit("agent/pre-step", {
      agent: reviewer,
      step: 0,
      prompt: reviewer.session.messages[0].content,
    });
    const reviewerState = state.agents.get(reviewer.id);
    reviewerState.role = "reviewer";
    reviewerState.roleLatched = true;
    reviewerState.readOnly = true;
    assert.equal(reviewerState.role, "reviewer", `${parentMode}: reviewer role is latched`);
    if (parentMode === "BUG.INV") {
      assert.equal(reviewerState.mode, "BUG.INV");
      assert.equal(reviewerState.modeSeal, "BUG.INV");
    }
    let reviewerNextCalls = 0;
    const reviewerWrite = await ctx.emit(
      "tools/pre-execute",
      { agent: reviewer, name: "write", arguments: { file_path: "tests/reviewer.test.mjs", content: "no" } },
      async () => { reviewerNextCalls += 1; return { kind: "allow" }; }
    );
    assert.equal(reviewerWrite?.info?.code, "REVIEWER_READ_ONLY_TOOL_DENIED");
    assert.equal(reviewerNextCalls, 0);

    if (parentMode === "BUG.INV") {
      let reviewerShellNextCalls = 0;
      const reviewerShell = await ctx.emit(
        "tools/pre-execute",
        {
          agent: reviewer,
          name: "pwsh",
          arguments: { command: "node --test tests/repro.test.mjs" },
        },
        async () => {
          reviewerShellNextCalls += 1;
          return { kind: "allow" };
        }
      );
      assert.equal(
        reviewerShell?.info?.code,
        "REVIEWER_READ_ONLY_TOOL_DENIED",
        "the reviewer gate precedes the BUG.INV shell allowlist"
      );
      assert.equal(reviewerShellNextCalls, 0);
    }

    for (const toolName of ["subagent_fork", "workflow"]) {
      const childId = `seal-${toolName}-${parentMode}`;
      const childPrompt = delegatedBrief(
        requestedMode,
        1,
        `seal_${toolName}_${parentMode.toLowerCase()}`,
        "executor"
      );
      const childArgs = toolName === "workflow"
        ? { script: `return await agent(${JSON.stringify(childPrompt)});` }
        : { prompt: childPrompt };
      const child = {
        id: childId,
        depth: 1,
        parentId: parent.id,
        session: {
          header: { id: childId, delegationDepth: 1, parentSession: parent.id },
          messages: [{ role: "user", content: childPrompt }],
        },
      };
      const decision = await ctx.emit(
        "tools/pre-execute",
        { agent: parent, name: toolName, arguments: childArgs },
        async () => {
          await ctx.emit("agent/created", { agent: child });
          await ctx.emit("subagent/start", {
            runId: `seal-${toolName}-run-${parentMode}`,
            childId,
            parentId: parent.id,
            parent,
            child,
            prompt: childPrompt,
            depth: 1,
          });
          await ctx.emit("agent/pre-step", { agent: child, step: 0, prompt: childPrompt });
          return { kind: "allow" };
        }
      );
      assert.equal(decision?.kind, "allow", `${toolName} child start is permitted`);
      const childState = state.agents.get(childId);
      assert.equal(childState.mode, parentMode);
      assert.equal(childState.modeSeal, parentMode);
      let deniedWriteNextCalls = 0;
      const deniedWrite = await ctx.emit(
        "tools/pre-execute",
        {
          agent: child,
          name: "write",
          arguments: { file_path: `tests/${toolName}.test.mjs`, content: "no" },
        },
        async () => { deniedWriteNextCalls += 1; return { kind: "allow" }; }
      );
      assert.equal(deniedWrite?.info?.code, "READ_ONLY_VIOLATION");
      assert.equal(deniedWriteNextCalls, 0);
    }
  }
});

test("8c. Legacy DEBUG modes normalize to BUG.INV, and switching modes resets the repro path", async () => {
  const ctx = createMockCtx();
  apply(ctx);
  const state = getEnforcementState(ctx);
  const legacy = {
    id: "legacy-buginv",
    depth: 0,
    mode: "DEBUG",
    session: {
      header: { id: "legacy-buginv", delegationDepth: 0, origin: "user" },
      messages: [{ role: "user", content: "Legacy state" }],
    },
  };
  await ctx.emit("agent/created", { agent: legacy });
  assert.equal(state.agents.get(legacy.id).mode, "BUG.INV");
  assert.equal(detectWorkflowsContext({ mode: "DEBUG" }).mode, "BUG.INV");
  assert.equal(detectWorkflowsContext({ mode: "DELIVER", modeSeal: "BUG.INV" }).mode, "BUG.INV");
  let deniedFirstEditNextCalls = 0;
  const deniedFirstEdit = await ctx.emit(
    "tools/pre-execute",
    { agent: legacy, name: "edit", arguments: { file_path: "tests/repro.test.mjs", old_string: "a", new_string: "b" } },
    async () => { deniedFirstEditNextCalls += 1; return { kind: "allow" }; }
  );
  assert.equal(deniedFirstEdit?.info?.code, "READ_ONLY_VIOLATION");
  assert.equal(deniedFirstEditNextCalls, 0);
  let firstWriteNextCalls = 0;
  const first = await ctx.emit(
    "tools/pre-execute",
    { agent: legacy, name: "write", arguments: { file_path: "tests/old.test.mjs", content: "test" } },
    async () => { firstWriteNextCalls += 1; return { kind: "allow" }; }
  );
  assert.equal(first?.kind, "allow");
  assert.equal(firstWriteNextCalls, 1);
  assert.equal(state.agents.get(legacy.id).bugInvReproPath, "tests/old.test.mjs");

  legacy.session.messages.push({ role: "user", content: "$workflows mode=DELIVER\nContinue" });
  await ctx.emit("agent/pre-step", { agent: legacy, step: 0, turn: 2 });
  assert.equal(state.agents.get(legacy.id).mode, "DELIVER");
  assert.equal(state.agents.get(legacy.id).bugInvReproPath, null);
  let deliverWriteNextCalls = 0;
  const deliverWrite = await ctx.emit(
    "tools/pre-execute",
    { agent: legacy, name: "write", arguments: { file_path: "src/cart.ts", content: "ok" } },
    async () => { deliverWriteNextCalls += 1; return { kind: "allow" }; }
  );
  assert.notEqual(deliverWrite?.kind, "deny");
  assert.equal(deliverWriteNextCalls, 1, "DELIVER regains writes after switching out of BUG.INV");
  legacy.session.messages.push({ role: "user", content: "$workflows mode=BUG.INV\nReproduce again" });
  await ctx.emit("agent/pre-step", { agent: legacy, step: 0, turn: 3 });
  assert.equal(state.agents.get(legacy.id).mode, "BUG.INV");
  let newPathNextCalls = 0;
  const newPath = await ctx.emit(
    "tools/pre-execute",
    { agent: legacy, name: "write", arguments: { file_path: "tests/new.test.mjs", content: "test" } },
    async () => { newPathNextCalls += 1; return { kind: "allow" }; }
  );
  assert.equal(newPath?.kind, "allow");
  assert.equal(newPathNextCalls, 1);
  assert.equal(state.agents.get(legacy.id).bugInvReproPath, "tests/new.test.mjs");

  const resumed = {
    id: "resumed-legacy-buginv",
    depth: 0,
    session: {
      header: { id: "resumed-legacy-buginv", delegationDepth: 0, origin: "user" },
      messages: [{ role: "user", content: "Restored" }],
      events: [{ type: "plugin:workflows/delegation-state", data: { depth: 0, mode: "DEBUG" } }],
    },
  };
  await ctx.emit("agent/created", { agent: resumed, source: "resume" });
  assert.equal(state.agents.get(resumed.id).mode, "BUG.INV");
  let resumedEditNextCalls = 0;
  const resumedEdit = await ctx.emit(
    "tools/pre-execute",
    { agent: resumed, name: "edit", arguments: { file_path: "tests/resumed.test.mjs", old_string: "a", new_string: "b" } },
    async () => { resumedEditNextCalls += 1; return { kind: "allow" }; }
  );
  assert.equal(resumedEdit?.kind, "deny");
  assert.equal(resumedEdit?.info?.code, "READ_ONLY_VIOLATION");
  assert.equal(resumedEditNextCalls, 0);
});

test("9. depth=2 cutoff: denies subagent, subagent_fork, and workflow with DEPTH_LIMIT_REACHED while allowing terminal tools", async () => {
  const ctx = createMockCtx();
  apply(ctx);
  const state = getEnforcementState(ctx);

  const depth2Agent = {
    id: "leaf-2",
    depth: 2,
    session: {
      header: { delegationDepth: 2 },
      messages: [
        {
          role: "user",
          content: "mode=DELIVER depth=2\nTerminal task",
        },
      ],
    },
  };
  await ctx.emit("agent/created", { agent: depth2Agent });

  const denySub = await ctx.emit("tools/pre-execute", {
    agent: depth2Agent,
    name: "subagent",
    arguments: { description: "depth 3", prompt: "illegal" },
  });
  assert.equal(denySub?.kind, "deny");
  assert.equal(denySub?.info?.name, "SubagentDepthError");
  assert.equal(denySub?.info?.code, "DEPTH_LIMIT_REACHED");

  const denyFork = await ctx.emit("tools/pre-execute", {
    agent: depth2Agent,
    name: "subagent_fork",
    arguments: { description: "depth 3 fork", prompt: "illegal" },
  });
  assert.equal(denyFork?.kind, "deny");
  assert.equal(denyFork?.info?.code, "DEPTH_LIMIT_REACHED");

  const denyWorkflow = await ctx.emit("tools/pre-execute", {
    agent: depth2Agent,
    name: "workflow",
    arguments: {
      script: `return await agent(${JSON.stringify("mode=DELIVER depth=3\nfront=too_deep\nrole=executor")});`,
    },
  });
  assert.equal(denyWorkflow?.kind, "deny");
  assert.equal(denyWorkflow?.info?.code, "DEPTH_LIMIT_REACHED");

  // Terminal tools remain available at depth=2 in DELIVER mode.
  for (const toolName of ["read", "write", "pwsh"]) {
    let executed = false;
    await ctx.emit(
      "tools/pre-execute",
      {
        agent: depth2Agent,
        name: toolName,
        arguments: { file_path: "src/leaf.js", command: "node -v" },
      },
      async () => {
        executed = true;
      }
    );
    assert.equal(executed, true);
  }
  assert.equal(state.toolBlocks.length, 3);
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

test("11. Workflow parallelism enforcement: blocks sequential await agent() in workflow tool, resists prompt-text bypasses, and enforces PLANNING/depth=2 on workflow", async () => {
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

  // F. Runtime tools/pre-execute records a sequential-plan advisory instead of
  // blocking the workflow call, and still hard-blocks PLANNING and depth=2.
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

  let seqNextCalls = 0;
  const seqWf = await ctx.emit(
    "tools/pre-execute",
    {
      agent: deliverAgent,
      name: "workflow",
      arguments: JSON.stringify({
        meta: { name: "seq-wf", description: "Revisao em paralelo" },
        script: sneakyPromptScript,
      }),
    },
    async () => {
      seqNextCalls += 1;
      return { kind: "allow" };
    }
  );
  assert.equal(seqWf?.kind, "allow", "sequential composition is a style warning, not a deny");
  assert.equal(seqNextCalls, 1);
  assertAdvisoryOnly(state, "SEQUENTIAL_IN_PARALLEL_PLAN", {
    agentId: deliverAgent.id,
  });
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
  assert.equal(
    state.agents.get("wf-deliver-1").turnDelegations,
    2,
    "both workflow calls now run, so the admitted-sequential call counts as well"
  );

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

  // A stray front string elsewhere in the script does not authorize children
  // whose briefs omit the canonical mode/depth + front lines. Missing fronts are
  // advisory bookkeeping, so the call proceeds.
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
  assert.equal(looseFrontWf.kind, "allow", "an unassigned front never blocks the workflow call");
  assert.equal(looseNextCalls, 1);
  assert.ok(
    advisoryCodes(state, { agentId: looseFrontAgent.id }).includes(
      "WORKFRONT_ASSIGNMENT_REQUIRED"
    ),
    `the missing front line is recorded: ${JSON.stringify(
      advisoryCodes(state, { agentId: looseFrontAgent.id })
    )}`
  );
  assert.equal(state.steers.length, 0);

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

  const depth2Agent = {
    id: "wf-leaf-2",
    depth: 2,
    session: {
      header: { delegationDepth: 2 },
      messages: [
        { role: "user", content: "mode=DELIVER depth=2" },
      ],
    },
  };
  await ctx.emit("agent/created", { agent: depth2Agent });
  const denyDepth2Wf = await ctx.emit("tools/pre-execute", {
    agent: depth2Agent,
    name: "workflow",
    arguments: {
      meta: { name: "d2-wf", description: "test" },
      script: "return await parallel([() => agent('a'), () => agent('b')]);",
    },
  });
  assert.equal(denyDepth2Wf?.kind, "deny");
  assert.equal(denyDepth2Wf?.info?.code, "DEPTH_LIMIT_REACHED");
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
  const header = /^mode=(PLANNING|DELIVER|BUG\.INV|RESEARCH) depth=([1-2])$/m.exec(targetPrompt);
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
    const front = /^mode=[^\s]+ depth=\d+\nfront=([a-z0-9_-]+)/.exec(prompt)?.[1];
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

  // depth=1..2 all take the shared worker model, even while orchestrating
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

  // depth=2 terminal executor: Worker -> the single OpenAI Codex route
  const terminal = {
    id: "terminal-executor-2",
    depth: 2,
    session: {
      header: { delegationDepth: 2 },
      messages: [
        {
          role: "user",
          content:
            "mode=DELIVER depth=2\nfront=terminal_fixture\nrole=executor\nRole: Executor for Front terminal_fixture",
        },
      ],
    },
  };
  const terminalResolved = await requestRoute(ctx, terminal);
  assert.equal(terminalResolved.provider, "openai-codex");
  assert.equal(terminalResolved.model, "gpt-6-luna");
  assert.equal(terminalResolved.reasoningEffort, "max");
  assert.equal(
    state.agents.get("terminal-executor-2").currentProvider,
    "openai-codex"
  );
  assert.equal(state.agents.get("terminal-executor-2").isCoordinator, false);
  assert.equal(shouldUseWorkerPool(2), true);
});

test("16a. agent/request keeps the prepared route when the configured worker provider is no longer registered, so the worker can run instead of dying on a route swap", async () => {
  const ctx = createMockCtx({
    llm: {
      async listProviders() {
        return [{ id: "command-code", name: "command-code" }];
      },
    },
  });
  apply(ctx);
  const state = getEnforcementState(ctx);

  const prepared = { provider: "command-code", model: "deepseek/deepseek-v4.1-flash" };
  // The spawn already fixed this route on the child, exactly like a worker
  // admitted before the runtime upgrade dropped the configured provider.
  const worker = createWorkerAgent("unregistered-route-1", 1, {
    options: { ...prepared },
  });
  const resolved = await ctx.emit(
    "agent/request",
    { agent: worker, turn: 1, step: 1 },
    async () => ({ ...prepared })
  );
  // The unregistered openai-codex route is not imposed on top of the route the
  // step already prepared: the request keeps running on command-code.
  assert.deepEqual(resolved, prepared);
  assert.equal(state.agents.get(worker.id).reportedUnregisteredWorkerProvider, true);
  const advisory = state.advisories.find(
    (entry) => entry.code === "WORKER_PROVIDER_UNREGISTERED"
  );
  assert.ok(advisory, "the skew is reported as an advisory");
  assert.equal(advisory.agentId, worker.id);
  assert.match(advisory.reason, /no longer registers/);

  // Repeating the same request does not duplicate the advisory.
  await ctx.emit(
    "agent/request",
    { agent: worker, turn: 1, step: 2 },
    async () => ({ ...prepared })
  );
  assert.equal(
    state.advisories.filter((entry) => entry.code === "WORKER_PROVIDER_UNREGISTERED").length,
    1
  );
});

test("16b. agent/request keeps the prepared route when the configured worker route is outside the session allowlist", async () => {
  // The allowlist is fixed when a session is created, so a route added to the
  // settings later never reaches that chat's spawn. Proposing it at request
  // time would make the core refuse the switch and kill the worker's first
  // step; the request must keep the route preparation already fixed.
  const policy = [
    { provider: "command-code", model: "deepseek/deepseek-v4.1-flash" },
  ];
  const projections = {
    stateOf(session, key) {
      if (key !== "subagentModelSelectionPolicy") return undefined;
      return policy;
    },
  };
  const ctx = createMockCtx({
    sessionProjections: projections,
    llm: {
      async listProviders() {
        return [{ id: "command-code" }, { id: "claude" }];
      },
    },
  });
  ctx.services.set("sessionProjections", projections);
  apply(ctx, { persistWorkerRoute: false });
  const state = getEnforcementState(ctx);
  enforcement.setSelectedWorkerRoute(
    state,
    { provider: "claude", model: "claude-haiku-5-5", reasoningEffort: "high" },
    { depth: 1, persist: false }
  );

  const prepared = {
    provider: "command-code",
    model: "deepseek/deepseek-v4.1-flash",
  };
  const worker = createWorkerAgent("route-not-allowed-1", 1, {
    options: { ...prepared },
  });
  const resolved = await ctx.emit(
    "agent/request",
    { agent: worker, turn: 1, step: 1 },
    async () => ({ ...prepared })
  );
  assert.deepEqual(resolved, prepared);
  assert.equal(state.agents.get(worker.id).reportedRouteSkew, true);
  const advisory = state.advisories.find(
    (entry) => entry.code === "WORKER_ROUTE_SKEW"
  );
  assert.ok(advisory, "the skew is reported as an advisory");
  assert.equal(advisory.agentId, worker.id);
  assert.match(advisory.reason, /after preparation/);

  // Repeating the request does not duplicate the advisory.
  await ctx.emit(
    "agent/request",
    { agent: worker, turn: 1, step: 2 },
    async () => ({ ...prepared })
  );
  assert.equal(
    state.advisories.filter((entry) => entry.code === "WORKER_ROUTE_SKEW").length,
    1
  );
});

test("16c. agent/created selects the configured worker route before the first step", async () => {
  const ctx = createMockCtx();
  apply(ctx, { persistWorkerRoute: false });
  const state = getEnforcementState(ctx);
  enforcement.setSelectedWorkerRoute(
    state,
    { provider: "claude", model: "claude-haiku-5-5", reasoningEffort: "high" },
    { depth: 1, persist: false }
  );

  const selections = [];
  const worker = createWorkerAgent("select-before-step-1", 1, {
    model: {
      select(selection) {
        selections.push(selection);
        return Promise.resolve();
      },
    },
  });
  await ctx.emit("agent/created", { agent: worker });
  assert.equal(selections.length, 1, "the route is selected once, at creation");
  assert.deepEqual(selections[0], {
    provider: "claude",
    model: "claude-haiku-5-5",
    reasoningEffort: "high",
  });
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
  // The recorded reason belongs to the conversation and names the real cause:
  // a definitive quota wall, never the old generic "out of quota or unavailable".
  assert.match(state.exhaustedReason, /quota is genuinely exhausted/);
  assert.equal(state.conversationExhaustion.get("root-0").cause, "quota");
  assert.equal(state.conversationExhaustion.get("root-0").code, "QUOTA_EXCEEDED");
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
  // The steer records the real cause, so a later report never guesses.
  assert.equal(state.steers.at(-1).cause, "quota");
  assert.equal(state.exhaustionEvents.at(-1).cause, "quota");

  // A later worker failure cannot steer the root twice
  await failProvider(ctx, worker, "openai-codex");
  assert.equal(rootSteers.length, 1);

  // agent/request for a worker now throws ALL_WORKER_PROVIDERS_EXHAUSTED
  await assert.rejects(
    () => requestRoute(ctx, worker),
    (error) => error?.code === "ALL_WORKER_PROVIDERS_EXHAUSTED"
  );
});

test("17b. A transient 5xx on the only route is handed back to the native retry layer and the route is never banned", async () => {
  // Old contract: the first 5xx retried in place and the second exhausted the
  // pool. New contract (correction 1): a retryable failure never exhausts, never
  // cools and never steers; the host's retry layer owns the attempt budget.
  const registry = new AgentRegistry();
  const ctx = createMockCtx({ agents: registry });
  apply(ctx);
  const state = getEnforcementState(ctx);
  const tree = await createChatTree(ctx, registry, "transient-root-0", "transient-worker-2");
  await requestRoute(ctx, tree.worker);

  const spy = nativeRetrySpy();
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    assert.deepEqual(
      await emitFailure(
        ctx,
        tree.worker,
        { message: TRANSIENT_BILLING_503, code: "SERVER" },
        { next: spy.next }
      ),
      { kind: "native-retry" },
      `transient attempt ${attempt} belongs to the native retry layer`
    );
  }
  assert.equal(spy.calls.length, 3);
  assert.notEqual(state.allWorkersExhausted, true);
  assert.equal(state.conversationExhaustion.size, 0);
  assert.equal(tree.chat.steers.length, 0);
  assert.equal(tree.chat.interrupts.length, 0);
  assert.equal(tree.cancels.length, 0);
  const health = state.providerHealth.get("openai-codex");
  assert.equal(health.status, "available");
  assert.equal(
    health.cooldownUntil,
    0,
    "a transient 5xx earns no ban at all, let alone a 600 s one"
  );
  assert.equal(state.steers.length, 0);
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
  const forkParent = createWorkerAgent("fork-parent-1", 1, {}, "coordinator");
  await admitWorkerThroughNativeStart(ctx, forkParent);
  await requestRoute(ctx, forkParent);
  state.agents.get("fork-parent-1").currentProvider = "openai-codex";
  declareWorkfronts(forkParent, 1, ["fork_affinity", "plain_child"]);
  const forkAffinityExec = {
    agent: forkParent,
    name: "subagent_fork",
    arguments: {
      description: "fork child",
      prompt: delegatedBrief("DELIVER", 2, "fork_affinity"),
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
      prompt: delegatedBrief("DELIVER", 2, "plain_child"),
    },
  };
  await ctx.emit("tools/pre-execute", plainChildExec, async () => ({
    kind: "allow",
  }));
  assert.equal(plainChildExec.arguments.provider, "openai-codex");

  // A real quota wall in THIS conversation is what blocks new delegation now.
  // The process-wide flag is only a mirror of the per-conversation records, so a
  // test must not fake it: it has to earn the exhaustion the same way production
  // does (correction 3).
  const quotaWorker = createWorkerAgent("brain-quota-worker-2", 2, {
    parentId: "brain-0",
    session: {
      header: {
        id: "brain-quota-worker-2",
        delegationDepth: 2,
        parentSession: "brain-0",
      },
      messages: [
        {
          role: "user",
          content: "mode=DELIVER depth=2\nfront=quota_front\nrole=executor\nRole: Executor",
        },
      ],
    },
  });
  await ctx.emit("agent/created", { agent: quotaWorker });
  await requestRoute(ctx, quotaWorker);
  await failProvider(ctx, quotaWorker, "openai-codex", {
    message: "You have hit your ChatGPT usage limit (plus plan)",
    code: "QUOTA_EXHAUSTED",
  });
  assert.equal(state.allWorkersExhausted, true);
  assert.equal(state.conversationExhaustion.get("brain-0").cause, "quota");

  // Non-delegation tools are never blocked by the exhausted conversation.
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
  assert.equal(blocked.info.cause, "quota");
  assert.match(blocked.reason, /quota is genuinely exhausted/);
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

test("20. Runtime guidance stays conditional, caps recursion at depth=2, and leaves Brain/Worker routing unchanged", async () => {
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
  assert.match(guidance1, /VALUE-BASED DELEGATION GUIDANCE/);
  assert.match(guidance1, /material, independently verifiable work fronts/);
  assert.match(guidance1, /delegate each materially independent front/);
  assert.match(guidance1, /Parallel delegation is mandatory whenever the scope is parallelizable/);
  assert.match(guidance1, /at most 3 parallel fronts per stage/);
  assert.match(guidance1, /workfronts etapa=<1-6> ids=<a,b>/);
  assert.match(guidance1, /`mode=<MODE> depth=<1\.\.2>`, `front=<id>`, and `role=coordinator\|executor\|reviewer`/);
  assert.match(guidance1, /not a precondition for dispatch/);
  assert.match(guidance1, /no cumulative creation limit/);
  assert.match(guidance1, /depth=2 is terminal/);
  assert.doesNotMatch(guidance1, /maxActiveSubagents/);
  assert.match(guidance1, /topologia/);

  const depth2 = {
    id: "guid-2",
    depth: 2,
    session: {
      header: { delegationDepth: 2 },
      messages: [
        {
          role: "user",
          content:
            "mode=DELIVER depth=2\nfront=front_fixture\nrole=executor\nRole: Terminal executor for the assigned front.",
        },
      ],
    },
  };
  await admitWorkerThroughNativeStart(ctx, depth2);
  const guidance2 = await guidanceFor(depth2);
  assert.match(guidance2, /Terminal Executor \(depth=2 cutoff: subagent spawning forbidden\)/);
  assert.doesNotMatch(guidance2, /VALUE-BASED DELEGATION GUIDANCE/);
  assert.equal(state.agents.get("guid-2").isMultiFront, false);
  assert.equal(state.agents.get("guid-2").isCoordinator, false);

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
  assert.doesNotMatch(planningGuidance, /VALUE-BASED DELEGATION GUIDANCE/);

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

test("21. Only material parallel fronts require children, and recursive dispatch terminates at depth 2", async () => {
  const ctx = createMockCtx();
  apply(ctx);
  const state = getEnforcementState(ctx);

  // Generic coordinator wording and an earlier independent-front discussion do
  // not force children when the current plan and receipt show one indivisible front.
  const singleCoordinatorSteers = [];
  const singleCoordinator = {
    id: "single-coordinator-1",
    depth: 1,
    session: {
      header: { delegationDepth: 1 },
      messages: [
        {
          role: "user",
          content:
            "mode=DELIVER depth=1\nfront=single_front\nrole=coordinator\nRole: Coordinator. One atomic front remains.",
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
      text: "workfronts etapa=1 ids=combined_migration\ntopologia etapa=1 frentes=combined_migration paralelas=1 despachados=0 profundidade=1 nao_divididas=combined_migration:unica",
    },
  });
  assert.equal(singleCoordinatorSteers.length, 0);

  // A depth=1 coordinator closing two declared fronts without dispatch gets a diagnostic, not a steer.
  const steers2 = [];
  const front2 = {
    id: "front-1",
    depth: 1,
    session: {
      header: { delegationDepth: 1 },
      messages: [
        {
          role: "user",
          content:
            "mode=DELIVER depth=1\nfront=front_fixture\nrole=coordinator\nRole: Front Coordinator for multiple independent fronts:\n- Front 1: parser\n- Front 2: validator",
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
    turn: { text: "workfronts etapa=2 ids=parser,validator\ntopologia etapa=2 frentes=parser,validator paralelas=2 despachados=0 profundidade=1 nao_divididas=nenhuma\nI did not dispatch the two planned independent fronts." },
  });
  assert.equal(steers2.length, 0, "a local close never steers");
  assert.ok(
    advisoryCodes(state, { agentId: front2.id }).includes("INVALID_NAO_DIVIDIDAS_REASON"),
    `the empty multi-front close is diagnosed: ${JSON.stringify(
      advisoryCodes(state, { agentId: front2.id })
    )}`
  );
  assert.equal(state.agents.get(front2.id).isMultiFront, true);
  assert.equal(state.agents.get(front2.id).isCoordinator, true);

  // Dispatch both planned fronts in parallel to terminal depth=2.
  await ctx.emit("agent/pre-step", { agent: front2, step: 0 });
  for (const frontName of ["parser", "validator"]) {
    const childId = `front-2-${frontName}`;
    const childPrompt = delegatedBrief("DELIVER", 2, frontName, `Role: Executor for Front ${frontName}`);
    assert.equal(childPrompt.split("\n")[0], "mode=DELIVER depth=2");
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
          parentId: "front-1",
          childId,
          prompt: childPrompt,
          depth: 2,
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
      childId: `front-2-${frontName}`,
      stopReason: "completed",
    });
  }
  await ctx.emit("agent/turn-stopping", {
    agent: front2,
    turn: {
      text: "topologia etapa=2 frentes=parser,validator paralelas=2 despachados=2 profundidade=2 nao_divididas=nenhuma",
    },
  });
  assert.equal(steers2.length, 0);

  // A depth=2 assignment stays terminal, even if its prompt claims coordinator authority.
  const steers3 = [];
  const terminalDepth2 = {
    id: "terminal-depth-2",
    depth: 2,
    session: {
      header: { delegationDepth: 2 },
      messages: [
        {
          role: "user",
          content:
            "mode=DELIVER depth=2\nfront=terminal_fixture\nrole=coordinator\nRole: Sub-coordinator for multiple independent fronts:\n- Front 1: alpha\n- Front 2: beta",
        },
      ],
    },
    steer(payload) {
      steers3.push(payload);
    },
  };
  await ctx.emit("agent/created", { agent: terminalDepth2 });
  await ctx.emit("agent/pre-step", { agent: terminalDepth2, step: 0 });
  assert.equal(getEnforcementState(ctx).agents.get(terminalDepth2.id).role, "executor");
  assert.equal(getEnforcementState(ctx).agents.get(terminalDepth2.id).isCoordinator, false);
  assert.doesNotMatch(
    getEnforcementState(ctx).agents.get(terminalDepth2.id).runtimeGuidance,
    /VALUE-BASED DELEGATION GUIDANCE/
  );
  let childStarts = 0;
  const terminalDecision = await ctx.emit(
    "tools/pre-execute",
    {
      agent: terminalDepth2,
      name: "subagent",
      arguments: { prompt: delegatedBrief("DELIVER", 3, "blocked_child", "executor") },
    },
    async () => {
      childStarts += 1;
      return { kind: "allow" };
    }
  );
  assert.equal(terminalDecision.kind, "deny");
  assert.equal(terminalDecision.info.code, "DEPTH_LIMIT_REACHED");
  assert.equal(childStarts, 0, "a depth=2 agent cannot start a depth=3 child");
  assert.equal(steers3.length, 0, "terminal executors do not inherit coordinator split duties");
});

test("22. Real host contracts: AgentRegistry.list(), agent.cancel(), positional interruptByParent(), an advisory for fabricated profundidade, and a single depth=0 exhaustion steer", async () => {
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

  // Fabricated profundidade: receipt claims depth 4, runtime observed only 2.
  // The mismatch is a diagnostic record; the turn finishes without a steer.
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
  assert.equal(fabricatedSteers.length, 0, "a fabricated profundidade never steers");
  const fabricated = assertAdvisoryOnly(state, "FABRICATED_RECEIPT_PROFUNDIDADE", {
    agentId: fabricator.id,
  });
  assert.match(
    fabricated[0].reason,
    /profundidade=4[\s\S]*max subtree depth 2/,
    "the advisory names the claimed and the observed depth"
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
  assert.match(first.deferred[0], /\[dsh-delegation-enforcement\] depth=1\/2/);
  assert.doesNotMatch(first.deferred[0], /VALUE-BASED DELEGATION GUIDANCE/);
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
    id: "cache-coord-a-1",
    depth: 1,
    session: {
      header: { delegationDepth: 1 },
      messages: [
        {
          role: "user",
          content:
            "mode=DELIVER depth=1\nfront=front_fixture\nrole=coordinator\nRole: Front Coordinator for two independent fronts",
        },
      ],
    },
  };
  const frontCoordinatorB = {
    id: "cache-coord-b-1",
    depth: 1,
    session: {
      header: { delegationDepth: 1 },
      messages: [
        {
          role: "user",
          content:
            "mode=DELIVER depth=1\nfront=front_fixture\nrole=coordinator\nRole: Front Coordinator for two independent fronts",
        },
      ],
    },
  };
  await admitWorkerThroughNativeStart(ctx, frontCoordinatorA);
  await admitWorkerThroughNativeStart(ctx, frontCoordinatorB);
  const coordFirst = await capture(frontCoordinatorA);
  const coordSecond = await capture(frontCoordinatorB);
  assert.equal(coordFirst.deferred[0], coordSecond.deferred[0]);
  assert.match(coordFirst.deferred[0], /VALUE-BASED DELEGATION GUIDANCE/);
  assert.match(coordFirst.deferred[0], /recurse up to depth=2/);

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
    /VALUE-BASED DELEGATION GUIDANCE/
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
  const depth1Parent = createWorkerAgent("fork-parent-1", 1, {}, "coordinator");
  await requestRoute(ctx, depth1Parent);
  state.agents.get("fork-parent-1").currentProvider = "openai-codex";
  declareWorkfronts(depth1Parent, 1, ["fork_worker"]);
  const forkExec = {
    agent: depth1Parent,
    name: "subagent_fork",
    arguments: {
      description: "fork worker",
      prompt: delegatedBrief("DELIVER", 2, "fork_worker"),
    },
  };
  await ctx.emit("tools/pre-execute", forkExec, async () => ({
    kind: "allow",
  }));
  assert.equal(forkExec.arguments.provider, undefined);
  assert.equal(forkExec.arguments.model, undefined);
  assert.equal(forkExec.arguments.reasoning_effort, undefined);

  // And onAgentRequest routes the seeded terminal depth=2 child to its parent's
  // active healthy provider (the single OpenAI Codex route).
  const forkedChild = {
    id: "forked-child-2",
    depth: 2,
    parentId: "fork-parent-1",
    session: {
      header: {
        id: "forked-child-2",
        parentSession: "fork-parent-1",
        delegationDepth: 2,
        isSeeded: true,
      },
      messages: [{ role: "user", content: "mode=DELIVER depth=2" }],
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

test("26. A transient 5xx on the only worker route never exhausts or bans the pool; only the consecutive-failure limit stops the chat", async () => {
  // Old contract: the first transient 5xx retried in place and the second one
  // cooled the route for ~15 s and exhausted the pool. Correction 1 and 4 say a
  // retryable failure must hand control back to the native retry layer, keep the
  // provider available, and only stop when the configured consecutive limit is
  // reached. The 15 s transient window keeps its own function-level contract.
  const registry = new AgentRegistry();
  const ctx = createMockCtx({ agents: registry });
  apply(ctx, { maxConsecutiveProviderFailures: 3 });
  const state = getEnforcementState(ctx);

  const chat = makeSpyRoot("retry-root-0");
  const workerFixture = makeSpyWorker("retry-worker-2", "retry-root-0");
  const worker = workerFixture.worker;
  for (const agent of [chat.root, worker]) {
    registry.register(agent);
    await ctx.emit("agent/created", { agent });
  }
  await requestRoute(ctx, worker);

  const spy = nativeRetrySpy();
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    assert.deepEqual(
      await emitFailure(
        ctx,
        worker,
        { message: TRANSIENT_BILLING_503, code: "SERVER" },
        { next: spy.next }
      ),
      { kind: "native-retry" },
      `attempt ${attempt} is below the configured limit and goes back to the native layer`
    );
    assert.notEqual(
      state.allWorkersExhausted,
      true,
      "a transient 5xx must not be reported as total worker exhaustion"
    );
    const healthy = state.providerHealth.get("openai-codex");
    assert.equal(
      healthy.status,
      "available",
      "a transient 5xx must not evict the last healthy provider"
    );
    assert.equal(healthy.cooldownUntil, 0, "a retryable failure is never banned");
    assert.equal(chat.steers.length, 0);
  }

  // The configured consecutive limit is the only thing that stops the chat, and
  // its message states how many attempts failed.
  const third = await emitFailure(
    ctx,
    worker,
    { message: TRANSIENT_BILLING_503, code: "SERVER" },
    { next: spy.next }
  );
  assert.equal(third, undefined);
  assert.equal(spy.calls.length, 2);
  assert.equal(state.allWorkersExhausted, true);
  assert.equal(state.conversationExhaustion.size, 1);
  const record = state.conversationExhaustion.get("retry-root-0");
  assert.equal(record.cause, "timeout");
  assert.equal(record.attempts, 3);
  assert.match(record.reason, /3 consecutive attempts/);
  assert.match(record.reason, /not a quota/i);
  assert.equal(chat.steers.length, 1);
  assert.equal(chat.steers[0].source.code, "ALL_WORKER_PROVIDERS_EXHAUSTED");
  assert.equal(chat.steers[0].source.cause, "timeout");

  // The short transient window still exists as a window contract: it is the
  // function's answer, not a provider ban applied to a retryable failure.
  assert.equal(
    enforcement.resolveProviderCooldownMs(
      { code: "SERVER", message: TRANSIENT_BILLING_503 },
      TRANSIENT_BILLING_503
    ),
    15_000
  );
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

test("27b. The exhaustion stop reaches depth 2 terminal agents through both the interrupt and cancel channels", async () => {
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

  // The root and both worker depths must be stopped through the same channels.
  const chat = makeSpyRoot("deep-root-0");
  const coordinator = makeSpyWorker("deep-coordinator-1", "deep-root-0", 1);
  const terminal = makeSpyWorker("deep-terminal-2", "deep-coordinator-1", 2);

  const interruptsById = new Map();
  for (const entry of [coordinator, terminal]) {
    const seen = [];
    interruptsById.set(entry.worker.id, seen);
    entry.worker.interrupt = () => {
      seen.push("interrupt");
    };
  }

  for (const agent of [chat.root, coordinator.worker, terminal.worker]) {
    registry.register(agent);
    await ctx.emit("agent/created", { agent });
  }

  // The depth=2 terminal agent runs the single worker route into a hard wall.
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

  // ...and every worker depth below the principal is stopped. Each one must reach BOTH independent stop channels: accepting
  // either one alone would hide a regression that drops the other.
  for (const entry of [coordinator, terminal]) {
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
    state.agents.get("deep-terminal-2").depth,
    2,
    "the fixture must really place a depth=2 terminal agent under the failing tree"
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

  const parent = createWorkerAgent("roster-parent-1", 1, {}, "coordinator");
  await admitWorkerThroughNativeStart(ctx, parent);
  const legacyRoute = await requestRoute(ctx, parent);
  assert.equal(legacyRoute.provider, "legacy-a");
  assert.equal(state.agents.get("roster-parent-1").currentProvider, "legacy-a");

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
      prompt: delegatedBrief("DELIVER", 2, "kid_after_roster_change"),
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
  const liveParent = createWorkerAgent("roster-parent-1b", 1, {}, "coordinator");
  await admitWorkerThroughNativeStart(ctx, liveParent);
  const liveRoute = await requestRoute(ctx, liveParent);
  assert.equal(liveRoute.provider, "openai-codex");
  declareWorkfronts(liveParent, 1, ["kid_with_live_route"]);
  const affinityExec = {
    agent: liveParent,
    name: "subagent_fork",
    arguments: {
      description: "kid2",
      prompt: delegatedBrief("DELIVER", 2, "kid_with_live_route"),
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

test("30. Upstream tier_limit_exceeded is backpressure: handed to the native retry layer, no 600s ban, no exhaustion", async () => {
  // Old contract: the single route retried in place ({kind:"retry"}). Corrections
  // 1 and 4 turn a concurrency refusal into backpressure owned by the native
  // retry layer, with the ceiling reported instead of an invented quota wall.
  const ctx = createMockCtx();
  apply(ctx);
  const state = getEnforcementState(ctx);

  const worker = createWorkerAgent("tier-limit-worker-2", 2);
  const initialRoute = await requestRoute(ctx, worker);
  assert.equal(initialRoute.provider, "openai-codex");

  // A future reset instant: only a still-ahead instant may be reported.
  const tierResetIso = new Date(Date.now() + 30 * 60 * 1000).toISOString();
  const tierLimitMessage =
    `400: {"code":"tier_limit_exceeded","message":"[code=tier_limit_exceeded] membership concurrency limit exceeded: 11/10 resets ${tierResetIso}"}`;
  let nativeCalls = 0;
  const decision = await emitFailure(
    ctx,
    worker,
    { message: tierLimitMessage, code: "INVALID_REQUEST" },
    {
      next: async () => {
        nativeCalls += 1;
        return { kind: "native-retry" };
      },
    }
  );
  assert.deepEqual(
    decision,
    { kind: "native-retry" },
    "backpressure goes back to the native retry layer, never an in-place plugin loop"
  );
  assert.equal(nativeCalls, 1);
  assert.equal(state.agents.get("tier-limit-worker-2").currentProvider, "openai-codex");
  assert.equal(state.agents.get("tier-limit-worker-2").currentModel, "gpt-6-luna");
  assert.equal(state.rotations.length, 0);
  assert.equal(state.allWorkersExhausted, false);
  assert.equal(state.conversationExhaustion.size, 0);

  const codexHealth = state.providerHealth.get("openai-codex");
  assert.equal(codexHealth.status, "available");
  assert.equal(codexHealth.cooldownUntil, 0, "a concurrency refusal must not ban the route");

  // The ceiling and reset time are reported, and the cause is never a quota.
  assert.equal(state.providerNotices.length, 1);
  assert.match(state.providerNotices[0].message, /11\/10/);
  assert.equal(state.providerNotices[0].current, 11);
  assert.equal(state.providerNotices[0].ceiling, 10);
  assert.equal(state.providerNotices[0].resetAt, tierResetIso);
  assert.doesNotMatch(
    state.providerNotices[0].message,
    /out of quota|quota exceeded|quota exhausted/i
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

test("33. A repeated pre-step for the same step keeps the consecutive-failure streak, so the single route stops instead of retrying forever", async () => {
  // Old contract: a spent in-step transient retry was the budget. Correction 1
  // replaces it with a consecutive-failure streak keyed by conversation and
  // provider: it resets only when the (turn, step) identity changes, so a retried
  // step cannot hand the single route an unbounded retry budget.
  const ctx = createMockCtx();
  apply(ctx, { maxConsecutiveProviderFailures: 2 });
  const state = getEnforcementState(ctx);

  const chat = makeSpyRoot("budget-root-0");
  const worker = makeSpyWorker("budget-worker-a", "budget-root-0");
  await ctx.emit("agent/created", { agent: chat.root });
  await ctx.emit("agent/created", { agent: worker.worker });
  await requestRoute(ctx, worker.worker);
  const workerState = state.agents.get("budget-worker-a");

  const spy = nativeRetrySpy();
  const preStep = (step, turn = 1) =>
    ctx.emit("agent/pre-step", { agent: worker.worker, step, turn });
  const transientFailure = (step = 1, turn = 1) =>
    emitFailure(
      ctx,
      worker.worker,
      { message: TRANSIENT_BILLING_503, code: "SERVER" },
      { next: spy.next, turn, step }
    );

  await preStep(1);
  assert.deepEqual(await transientFailure(1), { kind: "native-retry" });
  assert.equal(
    workerState.failedProvidersInStep.has("openai-codex"),
    false,
    "a retryable failure keeps the provider available for the native layer"
  );

  // A pre-step for the SAME step is a retry of that step, not a new budget.
  workerState.failedProvidersInStep.add("handoff-provider");
  await preStep(1);
  assert.equal(
    workerState.failedProvidersInStep.has("handoff-provider"),
    true,
    "a repeated pre-step for the same step must keep the failed-provider exclusions"
  );

  const afterRepeat = await transientFailure(1);
  assert.equal(
    afterRepeat,
    undefined,
    "the second consecutive failure of the same step trips the safety net instead of retrying forever"
  );
  assert.equal(state.allWorkersExhausted, true);
  assert.equal(chat.steers.length, 1);
  assert.equal(chat.steers[0].source.code, "ALL_WORKER_PROVIDERS_EXHAUSTED");
  assert.equal(state.conversationExhaustion.get("budget-root-0").attempts, 2);

  // Further same-step cycles never revive the budget or the steer.
  for (let round = 0; round < 3; round += 1) {
    await preStep(1);
    assert.equal(await transientFailure(1), undefined);
  }
  assert.equal(chat.steers.length, 1);
  assert.equal(state.steers.length, 1);
  assert.equal(
    state.conversationExhaustion.get("budget-root-0").attempts,
    5,
    "the same step keeps counting consecutive failures"
  );

  // A genuinely new step resets the streak and gets a fresh budget again.
  await preStep(2);
  assert.deepEqual(
    await transientFailure(2),
    { kind: "native-retry" },
    "a later step must get its own consecutive-failure budget"
  );

  // Step 0 of the next turn is a turn start: fresh budget again.
  await preStep(0, 2);
  assert.deepEqual(
    await transientFailure(0, 2),
    { kind: "native-retry" },
    "a new turn must get its own consecutive-failure budget"
  );

  // Same step number, next turn: only the turn distinguishes it, and that must
  // still be a fresh budget (the step number alone is not a new-step signal).
  await preStep(1, 3);
  assert.deepEqual(
    await transientFailure(1, 3),
    { kind: "native-retry" },
    "a new turn at the same step number must get its own consecutive-failure budget"
  );
});

// Defensive contract test, not a reproduced production path: the installed host
// is 1-based and never emits step 0, so step 0 only reaches the plugin through its
// own `payload?.step ?? 0` fallback. The invariant still matters because that
// fallback is plugin-owned, and the (turn, step) identity must hold for any caller.
test("34. A repeated step-0 pre-step in the same turn keeps the consecutive-failure streak instead of granting a new one", async () => {
  // Old contract: the in-step transient retry. Correction 1: the streak identity
  // is the (turn, step) pair, so a repeated step-0 pre-step in the SAME turn is a
  // retry of that step, never a fresh budget.
  const ctx = createMockCtx();
  apply(ctx, { maxConsecutiveProviderFailures: 2 });
  const state = getEnforcementState(ctx);

  const chat = makeSpyRoot("step0-root-0");
  const worker = makeSpyWorker("step0-worker-a", "step0-root-0");
  await ctx.emit("agent/created", { agent: chat.root });
  await ctx.emit("agent/created", { agent: worker.worker });
  await requestRoute(ctx, worker.worker);
  const workerState = state.agents.get("step0-worker-a");

  // turn 1 is fixed: step 0 only differs from a step-0 retry by the turn.
  // (step 0 here exercises the plugin's fallback default, see the note above.)
  const sparse = nativeRetrySpy();
  const preStep = () =>
    ctx.emit("agent/pre-step", { agent: worker.worker, step: 0, turn: 1 });
  const transientFailure = (step = 0, turn = 1) =>
    emitFailure(
      ctx,
      worker.worker,
      { message: TRANSIENT_BILLING_503, code: "SERVER" },
      { next: sparse.next, turn, step }
    );

  await preStep();
  assert.deepEqual(await transientFailure(), { kind: "native-retry" });

  // A second step-0 pre-step in the SAME turn is the retry of step 0, not a new
  // step: the streak and the exclusions must survive.
  workerState.failedProvidersInStep.add("step0-handoff-provider");
  await preStep();
  assert.equal(
    workerState.failedProvidersInStep.has("step0-handoff-provider"),
    true,
    "a repeated step-0 pre-step in the same turn must keep the failed-provider exclusions"
  );

  assert.equal(
    await transientFailure(),
    undefined,
    "the second consecutive failure of a retried step 0 must stop instead of retrying forever"
  );
  assert.equal(state.allWorkersExhausted, true);
  assert.equal(chat.steers.length, 1);
  assert.equal(
    chat.steers[0].source.code,
    "ALL_WORKER_PROVIDERS_EXHAUSTED"
  );
  assert.equal(
    state.conversationExhaustion.get("step0-root-0").attempts,
    2,
    "a repeated step-0 pre-step must not reset the streak"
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
  apply(nextTurnCtx, { maxConsecutiveProviderFailures: 2 });
  const nextTurnChat = makeSpyRoot("step0-next-root-0");
  const nextTurnWorker = makeSpyWorker("step0-next-worker-a", "step0-next-root-0");
  await nextTurnCtx.emit("agent/created", { agent: nextTurnChat.root });
  await nextTurnCtx.emit("agent/created", { agent: nextTurnWorker.worker });
  await requestRoute(nextTurnCtx, nextTurnWorker.worker);
  const nextTurnState = getEnforcementState(nextTurnCtx);
  const nextTurnSpy = nativeRetrySpy();
  const nextTurnPreStep = (turn) =>
    nextTurnCtx.emit("agent/pre-step", {
      agent: nextTurnWorker.worker,
      step: 0,
      turn,
    });
  const nextTurnFailure = (turn = 1) =>
    emitFailure(
      nextTurnCtx,
      nextTurnWorker.worker,
      { message: TRANSIENT_BILLING_503, code: "SERVER" },
      { next: nextTurnSpy.next, turn, step: 0 }
    );

  await nextTurnPreStep(1);
  assert.deepEqual(await nextTurnFailure(1), { kind: "native-retry" });
  await nextTurnPreStep(1);
  assert.equal(await nextTurnFailure(1), undefined);
  assert.equal(nextTurnState.allWorkersExhausted, true);
  // turn 2 at step 0 is a new step identity: fresh budget, hand-off again.
  await nextTurnPreStep(2);
  assert.deepEqual(
    await nextTurnFailure(2),
    { kind: "native-retry" },
    "step 0 of a new turn must get its own consecutive-failure budget"
  );
  assert.equal(nextTurnChat.steers.length, 1);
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

test("36. A payload without turn keeps the consecutive-failure streak at an unchanged step and resets it at the next step number", async () => {
  // Old contract: the in-step transient retry. Correction 1: without a turn the
  // streak identity is the step alone, so an unchanged step number keeps
  // counting (the conservative side) and a new step number resets it.
  const ctx = createMockCtx();
  apply(ctx, { maxConsecutiveProviderFailures: 2 });
  const state = getEnforcementState(ctx);

  const chat = makeSpyRoot("noturn-root-0");
  const worker = makeSpyWorker("noturn-worker-a", "noturn-root-0");
  await ctx.emit("agent/created", { agent: chat.root });
  await ctx.emit("agent/created", { agent: worker.worker });
  await requestRoute(ctx, worker.worker);
  const workerState = state.agents.get("noturn-worker-a");

  const spy = nativeRetrySpy();
  // No `turn` field at all: the defensive fallback path.
  const preStep = (step) =>
    ctx.emit("agent/pre-step", { agent: worker.worker, step });
  const transientFailure = () =>
    emitFailure(
      ctx,
      worker.worker,
      { message: TRANSIENT_BILLING_503, code: "SERVER" },
      { next: spy.next, turn: undefined, step: 1 }
    );

  await preStep(1);
  assert.deepEqual(await transientFailure(), { kind: "native-retry" });

  // Same step number with turn absent: indistinguishable from a retry, so the
  // streak is kept (the conservative side) instead of being refilled.
  await preStep(1);
  workerState.failedProvidersInStep.add("noturn-handoff-provider");
  assert.equal(
    workerState.failedProvidersInStep.has("noturn-handoff-provider"),
    true,
    "an unchanged turn-less step must keep the failed-provider exclusions"
  );
  assert.equal(
    await transientFailure(),
    undefined,
    "the second consecutive failure at an unchanged turn-less step must stop"
  );
  assert.equal(state.allWorkersExhausted, true);
  assert.equal(chat.steers.length, 1);
  assert.equal(state.conversationExhaustion.get("noturn-root-0").attempts, 2);

  // A new step number still resets it, so the carry-over never becomes permanent.
  const recoverCtx = createMockCtx();
  apply(recoverCtx, { maxConsecutiveProviderFailures: 2 });
  const recoverChat = makeSpyRoot("noturn-recover-root-0");
  const recoverWorker = makeSpyWorker("noturn-recover-worker-a", "noturn-recover-root-0");
  await recoverCtx.emit("agent/created", { agent: recoverChat.root });
  await recoverCtx.emit("agent/created", { agent: recoverWorker.worker });
  await requestRoute(recoverCtx, recoverWorker.worker);
  const recoverState = getEnforcementState(recoverCtx);
  const recoverSpy = nativeRetrySpy();
  const recoverPreStep = (step) =>
    recoverCtx.emit("agent/pre-step", { agent: recoverWorker.worker, step });
  const recoverFailure = (step) =>
    emitFailure(
      recoverCtx,
      recoverWorker.worker,
      { message: TRANSIENT_BILLING_503, code: "SERVER" },
      { next: recoverSpy.next, turn: undefined, step }
    );

  await recoverPreStep(1);
  assert.deepEqual(await recoverFailure(1), { kind: "native-retry" });
  // Streak spent at step 1; step 2 is a new step number even with no turn.
  await recoverPreStep(2);
  assert.deepEqual(
    await recoverFailure(2),
    { kind: "native-retry" },
    "the next step number must reset the carried-over streak even without a turn"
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

  // depth=0..2: rulesRoot + conditional value-based delegation guidance.
  for (let depth = 0; depth <= 2; depth++) {
    const agent = createWorkerAgent(
      `guide-root-${depth}`,
      depth,
      {},
      depth === 0 ? "principal" : depth === 1 ? "coordinator" : "executor"
    );
    await admitWorkerThroughNativeStart(ctx, agent);
    for (const turn of [1, 2, 3]) {
      const text = await guidanceFor(agent, 0, turn);
      assertRulesRootLine(text, `depth=${depth} turn=${turn}`);
      if (depth < 2) {
        assert.match(text, /VALUE-BASED DELEGATION GUIDANCE:/);
        assert.match(text, /material, independently verifiable work fronts with no unresolved dependencies/);
        if (depth === 0) {
          assert.match(text, /Assign bounded fronts directly to executors/);
        } else {
          assert.match(text, /delegate each materially independent front/);
        }
        assert.match(text, /Parallel delegation is mandatory/);
        assert.match(text, /at most 3 parallel fronts per stage/);
        assert.match(text, /Reuse an inactive compatible agent or existing context/);
        assert.doesNotMatch(text, /at least two children|you MUST delegate them/);
        assert.match(text, /not a precondition for dispatch/);
        assert.match(text, /depth=2 is terminal/);
        assert.doesNotMatch(text, /maxActiveSubagents/);
      } else {
        assert.doesNotMatch(text, /VALUE-BASED DELEGATION GUIDANCE/);
      }
      assert.match(
        text,
        /topologia/,
        `depth=${depth} turn=${turn} keeps the receipt bookkeeping instruction`
      );
    }
  }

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
  assert.doesNotMatch(planningText, /VALUE-BASED DELEGATION GUIDANCE/);

  // The directive builder preserves the delegation criteria without forcing a tree size.
  assert.equal(
    typeof enforcement.buildRecursiveDivisionDirective,
    "function",
    "the directive builder must stay exported so its text can be pinned"
  );
  for (let depth = 0; depth < 2; depth++) {
    const role = depth === 0 ? "principal" : "coordinator";
    const directive = enforcement.buildRecursiveDivisionDirective(depth, 2, role);
    assert.match(directive, /VALUE-BASED DELEGATION GUIDANCE:/);
    assert.match(directive, /material, independently verifiable work fronts/);
    assert.match(directive, /Parallel delegation is mandatory/);
    assert.match(directive, /at most 3 parallel fronts per stage/);
    assert.match(directive, /workfronts etapa=<1-6> ids=<a,b>/);
    assert.match(directive, /not a minimum agent count and is not a precondition for dispatch/);
    assert.match(directive, /role=coordinator\|executor\|reviewer/);
    assert.match(directive, /no cumulative creation limit/);
    assert.match(directive, /depth=2 is terminal/);
    assert.doesNotMatch(
      directive,
      /separate assistant response with no child-creation tool calls|does not authorize them/i,
      "the same-response plan gate is gone: dispatch no longer needs a plan-first turn"
    );
  }
  const principalDirective = enforcement.buildRecursiveDivisionDirective(0, 2, "principal");
  assert.match(principalDirective, /Assign bounded fronts directly to executors/i);
  assert.match(principalDirective, /broad missions to coordinators/i);

  const recursiveDirective = enforcement.buildRecursiveDivisionDirective(1, 2, "reviewer");
  assert.match(recursiveDirective, /2-3 genuinely independent subdomains per stage/);
  assert.match(recursiveDirective, /keep genuinely atomic single-front work local/);
  assert.match(recursiveDirective, /not single files, functions, tests, or symptoms/);
  assert.match(recursiveDirective, /workfronts etapa=<1-6> ids=<subfront_a>,<subfront_b>/);
  assert.match(recursiveDirective, /same or a later assistant response/);
  assert.match(recursiveDirective, /matching topologia receipt/);

  assert.equal(typeof enforcement.buildChildPromptDelegationFooter, "function");
  const childFooter = enforcement.buildChildPromptDelegationFooter(
    "DELIVER",
    1,
    2,
    "reviewer"
  );
  assert.match(childFooter, /\[WORKFLOWS DELEGATION GUIDANCE — DEPTH=1\/2 ROLE=reviewer\]/);
  assert.match(childFooter, /Parallel delegation is mandatory whenever your assigned scope is parallelizable in any way/);
  assert.match(childFooter, /2 to 3 genuinely independent subdomains per stage/);
  assert.match(childFooter, /up to 3 in the stage/);
  assert.match(childFooter, /genuinely atomic or indivisible single-front scope stays local/);
  assert.match(childFooter, /mode=DELIVER depth=2/);
  assert.match(childFooter, /role=reviewer/);
  assert.equal(enforcement.buildChildPromptDelegationFooter("DELIVER", 2, 2, "coordinator"), "");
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
  assert.match(deferred[0], /VALUE-BASED DELEGATION GUIDANCE/);
  assert.match(deferred[0], /recurse up to depth=2/);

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

test("40. A local write with undispatched fronts is allowed and only recorded as an advisory", async () => {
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
  // Register the plan so the write path sees undispatched fronts.
  coordinator.session.messages.push({
    role: "assistant",
    content: "workfronts etapa=2 ids=parser_front,verifier_front",
  });

  let earlyNextCalls = 0;
  const earlyWrite = await ctx.emit(
    "tools/pre-execute",
    { agent: coordinator, name: "write", arguments: { file_path: "src/index.js", content: "work" } },
    async () => { earlyNextCalls += 1; return { kind: "allow" }; }
  );
  assert.equal(earlyWrite.kind, "allow", "a local write before dispatch is allowed");
  assert.equal(earlyNextCalls, 1);
  assertAdvisoryOnly(state, "WORKFRONT_DISPATCH_REQUIRED", {
    agentId: coordinator.id,
  });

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
  assert.equal(state.steers.length, 0, "the local-write advisory never steers");
  assert.equal(
    state.delegations.filter((entry) => entry.parentId === coordinator.id && entry.status === "completed").length,
    2
  );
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
  for (const mode of ["DELIVER", "BUG.INV", "RESEARCH"]) {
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
  assert.equal(decision?.kind, "deny", "an explicit read-only reviewer must not write");
  assert.equal(nextCalls, 0);
});

test("46a. Explicit coordinator and executor roles stay writable despite read-only prose", async () => {
  const phrases = ["somente leitura", "apenas leitura", "read-only"];
  const ctx = createMockCtx();
  apply(ctx);
  const state = getEnforcementState(ctx);

  for (const role of ["coordinator", "executor"]) {
    for (const phrase of phrases) {
      const id = `writable-${role}-${phrase.replace(/[^a-z]+/gi, "-")}`;
      const agent = {
        id,
        depth: 1,
        session: {
          header: { id, delegationDepth: 1 },
          messages: [{
            role: "user",
            content: `mode=DELIVER depth=1\nfront=${id}\nrole=${role}\nThe phrase ${phrase} appears in this task text.`,
          }],
        },
      };
      await ctx.emit("agent/created", { agent });
      await ctx.emit("agent/pre-step", { agent, step: 0, turn: 1 });
      assert.equal(state.agents.get(id).role, role);
      assert.equal(state.agents.get(id).readOnly, false, `${role} must ignore ${phrase}`);
      let writeCalls = 0;
      const write = await ctx.emit(
        "tools/pre-execute",
        { agent, name: "write", arguments: { file_path: `${id}.txt`, content: "x" } },
        async () => {
          writeCalls += 1;
          return { kind: "allow" };
        }
      );
      assert.equal(write.kind, "allow", `${role} with ${phrase} remains writable`);
      assert.equal(writeCalls, 1);
    }
  }
});

test("47. Concurrent mission reservations admit the 21st call without a cumulative creation quota", async () => {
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
    assert.equal(nextCalls, 21, "all overlapping reservations reach next()");
    assert.equal(
      state.delegations.filter((entry) => entry.status === "reserved").length,
      21,
      "pending admissions retain reservation records before child creation"
    );
    assert.equal(state.activeSubagentCount, 0, "the reservations have not started children yet");
    assert.equal(
      state.toolBlocks.some((block) => block.code === "ACTIVATION_LIMIT_REACHED"),
      false,
      "the plugin does not block the 21st reservation"
    );
  } finally {
    releaseReservations();
  }

  const decisions = await Promise.all(outcomes);
  assert.equal(decisions.filter((decision) => decision?.kind !== "deny").length, 21);
  assert.equal(decisions.filter((decision) => decision?.kind === "deny").length, 0);
  assert.equal(nextCalls, 21, "the 21st delegation reaches next()");
  assert.equal(state.activeSubagentCount, 0);
  assert.equal(
    state.delegations.filter((entry) => entry.status === "completed").length,
    21,
    "all 21 reservations were backed by native start/end events and settled"
  );
  assert.equal(state.agents.get(root.id).actualDispatchedTotal, 21);
});

test("48. Principal scope assessment records an advisory by mode while a single-front receipt closes without a child", async () => {
  const ctx = createMockCtx();
  apply(ctx);
  const state = getEnforcementState(ctx);

  for (const mode of ["DELIVER", "BUG.INV", "RESEARCH"]) {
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
      0,
      `${mode} principal is never steered for missing receipt bookkeeping`
    );
    assert.ok(
      advisoryCodes(state, { agentId: principal.id }).includes("WORKFRONT_PLAN_REQUIRED"),
      `${mode} principal records the missing plan as a diagnostic: ${JSON.stringify(
        advisoryCodes(state, { agentId: principal.id })
      )}`
    );
    assert.equal(
      getEnforcementState(ctx).agents.get(principal.id).actualDispatchedTotal,
      0,
      "the advisory reports the gap but child creation is not required"
    );
  }
  assert.equal(state.steers.length, 0);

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

test("49. Simultaneous sibling reservations exceed 20 active agents and all settle correctly", async () => {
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
        if (childStartCount === 8) resolveChildrenStarted();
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
    assert.equal(nextCalls, 8, "all leaf reservations reach next() beyond the former 20-agent cap");
    assert.equal(deniedCalls, 0);
    assert.equal(
      state.delegations.filter((entry) => entry.status === "reserved").length,
      8,
      "pending reservations from both branches are all retained before any leaf starts"
    );
    assert.equal(state.activeSubagentCount, 13, "pending leaf calls do not masquerade as started children");
    assert.equal(
      state.toolBlocks.filter((block) => block.code === "ACTIVATION_LIMIT_REACHED").length,
      0,
      "the plugin has no shared mission capacity block"
    );
  } finally {
    releaseReservations();
  }

  await childrenStarted;
  assert.equal(state.activeSubagentCount, 21);
  assert.equal(state.peakConcurrency, 21);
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
  assert.equal(state.delegations.filter((entry) => entry.status === "completed").length, 21);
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

test("54. Brief style choices (forbidden delegation, executor-locked wide scopes) are advisory while child directives are still injected", async () => {
  const ctx = createMockCtx();
  apply(ctx);
  const state = getEnforcementState(ctx);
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
  const forbiddenAdvisoriesBefore = state.advisories.length;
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
    assert.equal(
      decision.kind,
      "allow",
      `${entry.front}: a briefing style choice never blocks child creation`
    );
    assert.equal(nextCalls, 1);
    const added = state.advisories.slice(forbiddenAdvisoriesBefore);
    assert.ok(
      added.some((advisory) => advisory.code === "BRIEF_FORBIDS_DELEGATION"),
      `${entry.front} is reported as BRIEF_FORBIDS_DELEGATION: ${JSON.stringify(
        added.map((advisory) => advisory.code)
      )}`
    );
  }
  assert.equal(state.steers.length, 0);

  const workflowPrompt =
    "mode=DELIVER depth=1\nfront=forbidden_workflow\nrole=coordinator\nDo not delegate.";
  let workflowNextCalls = 0;
  const workflowDecision = await ctx.emit(
    "tools/pre-execute",
    {
      agent: root,
      name: "workflow",
      arguments: {
        script: `return await Promise.all([agent(${JSON.stringify(workflowPrompt)})]);`,
      },
    },
    async () => {
      workflowNextCalls += 1;
      return { kind: "allow" };
    }
  );
  assert.equal(workflowDecision.kind, "allow");
  assert.equal(workflowNextCalls, 1);
  assert.ok(
    advisoryCodes(state, { agentId: root.id }).includes("BRIEF_FORBIDS_DELEGATION")
  );

  const wideBrief = [
    "Six distinct product files: src/a.ts, src/b.ts, src/c.ts, src/d.ts, src/e.ts, src/f.ts.",
    "1. Update the parser.",
    "2. Update the validator.",
    "3. Update the writer.",
    "4. Add regression coverage.",
  ].join("\n");
  let wideNextCalls = 0;
  const wideExecDecision = await ctx.emit(
    "tools/pre-execute",
    {
      agent: root,
      name: "subagent",
      arguments: {
        prompt: `mode=DELIVER depth=1\nfront=wide_executor\nrole=executor\n${wideBrief}`,
      },
    },
    async () => {
      wideNextCalls += 1;
      return { kind: "allow" };
    }
  );
  assert.equal(wideExecDecision.kind, "allow", "coordinator-role advice never denies an executor brief");
  assert.equal(wideNextCalls, 1);
  assert.ok(
    advisoryCodes(state, { agentId: root.id }).includes("COORDINATOR_ROLE_REQUIRED")
  );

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
    assert.equal(decision.kind, "allow", `${front} is allowed with a coordinator-role advisory`);
    assert.ok(
      advisoryCodes(state, { agentId: root.id }).includes("COORDINATOR_ROLE_REQUIRED")
    );
  }
  assert.equal(state.steers.length, 0);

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
      assert.match(alias.prompt, new RegExp(`\\[WORKFLOWS DELEGATION GUIDANCE — DEPTH=1/2 ROLE=${role}\\]`));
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
        "mode=DELIVER depth=1\nfront=marker_footer\nrole=coordinator\nQuoted text: [WORKFLOWS DELEGATION GUIDANCE — DEPTH=1/2 ROLE=coordinator] is not an appended directive. Handle one atomic front.",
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
    assert.match(alias.prompt, /3\. SYNTHESIZE & CLOSE:.*is useful bookkeeping\.$/);
    assert.equal(
      (alias.prompt.match(/\[WORKFLOWS DELEGATION GUIDANCE/g) ?? []).length,
      2,
      "an in-brief marker stays intact and does not suppress the real appended footer"
    );
  }
});

test("55. Divisible coordinator/reviewer scopes latch, and closing them locally records MULTI_FRONT_DELEGATION_REQUIRED as an advisory", async () => {
  const ctx = createMockCtx();
  apply(ctx);
  const state = getEnforcementState(ctx);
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
    assert.equal(steers.length, 0, `${role} is never steered for closing a divisible scope locally`);
    assert.equal(state.steers.length, 0);
    assert.ok(
      advisoryCodes(state, { agentId: agent.id }).includes("MULTI_FRONT_DELEGATION_REQUIRED"),
      `${role} records MULTI_FRONT_DELEGATION_REQUIRED: ${JSON.stringify(
        advisoryCodes(state, { agentId: agent.id })
      )}`
    );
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
    assert.equal(steers.length, 0);
    assert.ok(
      advisoryCodes(state, { agentId: agent.id }).includes("MULTI_FRONT_DELEGATION_REQUIRED"),
      "the continued local close is still only diagnosed"
    );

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
    const advisoriesBefore = state.advisories.length;
    await ctx.emit("agent/turn-stopping", {
      agent,
      turn: {
        text: `workfronts etapa=1 ids=a,b\ntopologia etapa=1 frentes=a,b paralelas=1 despachados=0 profundidade=1 nao_divididas=${reason}`,
      },
    });
    assert.equal(state.steers.length, 0);
    const added = state.advisories.slice(advisoriesBefore);
    assert.equal(added.length, 1, `${id} adds one diagnostic record`);
    assert.ok(
      ["MULTI_FRONT_DELEGATION_REQUIRED", "INVALID_NAO_DIVIDIDAS_REASON"].includes(
        added[0].code
      ),
      `${id} is inapplicable to this depth or lacks a direct root-user instruction: ${added[0].code}`
    );
  }
});

test("56. Subagent model & reasoning effort selector: HTTP endpoints, persistence, depth=1..2 routing, and reset to default", async () => {
  const { mkdtempSync, rmSync, readFileSync, writeFileSync, utimesSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const tmpDir = mkdtempSync(join(tmpdir(), "dsh-subagent-route-"));
  const statePath = join(tmpDir, "subagent-worker-route.json");

  try {
    const registeredRoutes = new Map();
    const mockWebServer = {
      register(route) {
        registeredRoutes.set(route.path, route.handler);
        return () => registeredRoutes.delete(route.path);
      },
    };
    const mockLlm = {
      listProviders() {
        return [
          { id: "openai-codex", name: "OpenAI Codex" },
          { id: "anthropic", name: "Anthropic" },
        ];
      },
      async listModels(providerId) {
        if (providerId === "anthropic") {
          return [{ id: "claude-sonnet-4-6", name: "Claude Sonnet 4.6" }];
        }
        return [{ id: "gpt-6-luna", name: "GPT-6 Luna" }];
      },
      async resolveModelInfo(providerId, modelId) {
        if (providerId === "anthropic" && modelId === "claude-sonnet-4-6") {
          return {
            reasoning: {
              default: "high",
              efforts: [{ id: "low" }, { id: "medium" }, { id: "high" }],
            },
          };
        }
        return {
          reasoning: {
            default: "max",
            efforts: ["low", "medium", "high", "xhigh", "max"],
          },
        };
      },
    };

    const ctx = createMockCtx();
    ctx.services.set("webServer", mockWebServer);
    ctx.services.set("llm", mockLlm);

    apply(ctx, { workerRouteStatePath: statePath });
    const state = getEnforcementState(ctx);

    assert.equal(registeredRoutes.has("/dsh-subagent-model/catalog"), true);
    assert.equal(registeredRoutes.has("/dsh-subagent-model/state"), true);
    assert.equal(registeredRoutes.has("/dsh-subagent-model/select"), true);

    const catalogRes = {};
    await registeredRoutes.get("/dsh-subagent-model/catalog")(
      { method: "GET" },
      catalogRes
    );
    assert.equal(catalogRes.statusCode, 200);
    assert.equal(catalogRes.body.ok, true);
    assert.equal(catalogRes.body.current, null);
    assert.deepEqual(catalogRes.body.defaultRoute, DEFAULT_WORKER_PROVIDERS[0]);
    const anthropicGroup = catalogRes.body.groups.find(
      (g) => g.id === "anthropic"
    );
    assert.ok(anthropicGroup);
    assert.deepEqual(anthropicGroup.models[0].efforts, ["low", "medium", "high"]);
    assert.equal(anthropicGroup.models[0].defaultEffort, "high");

    // Select custom model & effort via POST /dsh-subagent-model/select
    const selectRes = {};
    await registeredRoutes.get("/dsh-subagent-model/select")(
      {
        method: "POST",
        body: JSON.stringify({
          provider: "anthropic",
          model: "claude-sonnet-4-6",
          reasoningEffort: "high",
        }),
      },
      selectRes
    );
    assert.equal(selectRes.statusCode, 200);
    assert.deepEqual(selectRes.body.current, {
      provider: "anthropic",
      model: "claude-sonnet-4-6",
      reasoningEffort: "high",
    });
    // An old POST has no depth, so it still applies to both depths. The legacy
    // single-route fields stay populated only because the two sides match.
    assert.deepEqual(selectRes.body.routes, {
      depth1: {
        provider: "anthropic",
        model: "claude-sonnet-4-6",
        reasoningEffort: "high",
      },
      depth2: {
        provider: "anthropic",
        model: "claude-sonnet-4-6",
        reasoningEffort: "high",
      },
    });
    assert.deepEqual(selectWorkerRoute(state), {
      provider: "anthropic",
      model: "claude-sonnet-4-6",
      reasoningEffort: "high",
    });
    assert.equal(existsSync(statePath), true);

    // Depth=0 keeps Brain model while depth=1..2 all receive the selected model/effort
    const root = createWorkerAgent("selector-root-0", 0);
    const rootRoute = await requestRoute(ctx, root);
    assert.equal(rootRoute.provider, "deepseek");
    assert.equal(rootRoute.model, "deepseek-v4.1");

    for (const depth of [1, 2]) {
      const worker = createWorkerAgent(
        `selector-worker-${depth}`,
        depth,
        {},
        depth === 1 ? "coordinator" : "executor"
      );
      await admitWorkerThroughNativeStart(ctx, worker);
      const route = await requestRoute(ctx, worker);
      assert.deepEqual(route, {
        provider: "anthropic",
        model: "claude-sonnet-4-6",
        reasoningEffort: "high",
      });
    }

    // Cold reload from persisted state file preserves selection
    const ctxReloaded = createMockCtx();
    apply(ctxReloaded, { workerRouteStatePath: statePath });
    assert.deepEqual(selectWorkerRoute(getEnforcementState(ctxReloaded)), {
      provider: "anthropic",
      model: "claude-sonnet-4-6",
      reasoningEffort: "high",
    });

    // Startup precedence: explicit config.selectedWorkerRoute wins over pre-existing disk state on first selectWorkerRoute
    const ctxPrecedence = createMockCtx();
    apply(ctxPrecedence, {
      workerRouteStatePath: statePath,
      selectedWorkerRoute: {
        provider: "command-code",
        model: "deepseek/deepseek-v4.1-flash-fast",
        reasoningEffort: "max",
      },
    });
    assert.deepEqual(selectWorkerRoute(getEnforcementState(ctxPrecedence)), {
      provider: "command-code",
      model: "deepseek/deepseek-v4.1-flash-fast",
      reasoningEffort: "max",
    });

    // External disk update is picked up on the very first /dsh-subagent-model/state read (both current and effective match)
    writeFileSync(
      statePath,
      JSON.stringify({
        selectedWorkerRoute: {
          provider: "command-code",
          model: "deepseek/deepseek-v4.1-flash-fast",
          reasoningEffort: "max",
        },
        updatedAt: Date.now() + 5000,
      }),
      "utf8"
    );
    const futureTime = new Date(Date.now() + 10_000);
    utimesSync(statePath, futureTime, futureTime);

    const stateAfterExternalRes = {};
    await registeredRoutes.get("/dsh-subagent-model/state")(
      { method: "GET" },
      stateAfterExternalRes
    );
    assert.equal(stateAfterExternalRes.statusCode, 200);
    assert.deepEqual(stateAfterExternalRes.body.current, {
      provider: "command-code",
      model: "deepseek/deepseek-v4.1-flash-fast",
      reasoningEffort: "max",
    });
    assert.deepEqual(stateAfterExternalRes.body.effective, {
      provider: "command-code",
      model: "deepseek/deepseek-v4.1-flash-fast",
      reasoningEffort: "max",
    });
    // A file written before the pair existed is one route, read as both depths.
    assert.deepEqual(stateAfterExternalRes.body.routes, {
      depth1: {
        provider: "command-code",
        model: "deepseek/deepseek-v4.1-flash-fast",
        reasoningEffort: "max",
      },
      depth2: {
        provider: "command-code",
        model: "deepseek/deepseek-v4.1-flash-fast",
        reasoningEffort: "max",
      },
    });

    // Corrupt/truncated disk file does NOT reset in-memory selectedWorkerRoute to null
    writeFileSync(statePath, "{corrupted-json", "utf8");
    const laterTime = new Date(Date.now() + 20_000);
    utimesSync(statePath, laterTime, laterTime);
    assert.deepEqual(selectWorkerRoute(state), {
      provider: "command-code",
      model: "deepseek/deepseek-v4.1-flash-fast",
      reasoningEffort: "max",
    });

    // Restore valid anthropic route before persistence failure check
    await registeredRoutes.get("/dsh-subagent-model/select")(
      {
        method: "POST",
        body: JSON.stringify({
          provider: "anthropic",
          model: "claude-sonnet-4-6",
          reasoningEffort: "high",
        }),
      },
      {}
    );

    // Persistence failure returns HTTP 500 and does not mutate in-memory selectedWorkerRoute
    state.workerRouteStatePath = tmpDir; // directory path causes writeFileSync to fail
    const failedPersistRes = {};
    await registeredRoutes.get("/dsh-subagent-model/select")(
      { method: "POST", body: { reset: true } },
      failedPersistRes
    );
    assert.equal(failedPersistRes.statusCode, 500);
    assert.equal(failedPersistRes.body.ok, false);
    // A selection is now stored as a depth pair. The failed write must not
    // mutate it; the old single-route deep-equal is false only for that reason.
    assert.deepEqual(state.selectedWorkerRoute, {
      depth1: {
        provider: "anthropic",
        model: "claude-sonnet-4-6",
        reasoningEffort: "high",
      },
      depth2: {
        provider: "anthropic",
        model: "claude-sonnet-4-6",
        reasoningEffort: "high",
      },
    });
    state.workerRouteStatePath = statePath;

    // Reset via POST /dsh-subagent-model/select { reset: true } restores DEFAULT_WORKER_PROVIDERS[0]
    state.providerHealth.get("anthropic").failures = 3;
    state.providerHealth.get("anthropic").lastError = "prior error";
    const resetRes = {};
    await registeredRoutes.get("/dsh-subagent-model/select")(
      { method: "POST", body: { reset: true } },
      resetRes
    );
    assert.equal(resetRes.statusCode, 200);
    assert.equal(resetRes.body.current, null);
    assert.deepEqual(resetRes.body.effective, DEFAULT_WORKER_PROVIDERS[0]);
    assert.deepEqual(selectWorkerRoute(state), DEFAULT_WORKER_PROVIDERS[0]);
    assert.equal(state.providerHealth.get("openai-codex").failures, 0);
    assert.equal(state.providerHealth.get("openai-codex").lastError, null);

    for (const depth of [1, 2]) {
      const workerAfterReset = createWorkerAgent(
        `selector-worker-reset-${depth}`,
        depth,
        {},
        depth === 1 ? "coordinator" : "executor"
      );
      await admitWorkerThroughNativeStart(ctx, workerAfterReset);
      const resetRoute = await requestRoute(ctx, workerAfterReset);
      assert.deepEqual(resetRoute, DEFAULT_WORKER_PROVIDERS[0]);
    }

    // Per-session isolation (Option 1): selecting a model for chat-A does NOT change chat-B or new chat-C
    const chatARoot = createWorkerAgent("chat-a-root", 0, {
      session: {
        header: { id: "chat-a-root", delegationDepth: 0, origin: "user" },
        messages: [{ role: "user", content: "$workflows mode=DELIVER\nChat A." }],
      },
    });
    const chatBRoot = createWorkerAgent("chat-b-root", 0, {
      session: {
        header: { id: "chat-b-root", delegationDepth: 0, origin: "user" },
        messages: [{ role: "user", content: "$workflows mode=DELIVER\nChat B." }],
      },
    });
    const chatCRoot = createWorkerAgent("chat-c-root", 0, {
      session: {
        header: { id: "chat-c-root", delegationDepth: 0, origin: "user" },
        messages: [{ role: "user", content: "$workflows mode=DELIVER\nChat C." }],
      },
    });

    const selectChatARes = {};
    await registeredRoutes.get("/dsh-subagent-model/select")(
      {
        method: "POST",
        body: JSON.stringify({
          sessionId: "chat-a-root",
          provider: "command-code",
          model: "deepseek/deepseek-v4.1-flash-fast",
          reasoningEffort: "max",
        }),
      },
      selectChatARes
    );
    assert.equal(selectChatARes.statusCode, 200);
    assert.equal(selectChatARes.body.sessionId, "chat-a-root");
    assert.deepEqual(selectChatARes.body.current, {
      provider: "command-code",
      model: "deepseek/deepseek-v4.1-flash-fast",
      reasoningEffort: "max",
    });

    const selectChatBRes = {};
    await registeredRoutes.get("/dsh-subagent-model/select")(
      {
        method: "POST",
        body: JSON.stringify({
          sessionId: "chat-b-root",
          provider: "anthropic",
          model: "claude-sonnet-4-6",
          reasoningEffort: "high",
        }),
      },
      selectChatBRes
    );
    assert.equal(selectChatBRes.statusCode, 200);

    // Query state per session: Chat A has command-code, Chat B has anthropic, brand-new Chat C has null (default GPT-6 Luna max)
    const stateChatARes = {};
    await registeredRoutes.get("/dsh-subagent-model/state")(
      { method: "GET", url: "/dsh-subagent-model/state?sessionId=chat-a-root" },
      stateChatARes
    );
    assert.deepEqual(stateChatARes.body.current, {
      provider: "command-code",
      model: "deepseek/deepseek-v4.1-flash-fast",
      reasoningEffort: "max",
    });

    const stateChatCRes = {};
    await registeredRoutes.get("/dsh-subagent-model/state")(
      { method: "GET", url: "/dsh-subagent-model/state?sessionId=chat-c-root" },
      stateChatCRes
    );
    assert.equal(stateChatCRes.body.current, null);
    assert.deepEqual(stateChatCRes.body.effective, DEFAULT_WORKER_PROVIDERS[0]);

    // Depth 1..2 workers under Chat A, Chat B, and Chat C use their chat's selected route.
    for (const depth of [1, 2]) {
      const workerA = createWorkerAgent(
        `worker-a-${depth}`,
        depth,
        {},
        depth === 1 ? "coordinator" : "executor"
      );
      await admitWorkerThroughNativeStart(ctx, workerA, { principal: chatARoot });
      assert.deepEqual(await requestRoute(ctx, workerA), {
        provider: "command-code",
        model: "deepseek/deepseek-v4.1-flash-fast",
        reasoningEffort: "max",
      });

      const workerB = createWorkerAgent(
        `worker-b-${depth}`,
        depth,
        {},
        depth === 1 ? "coordinator" : "executor"
      );
      await admitWorkerThroughNativeStart(ctx, workerB, { principal: chatBRoot });
      assert.deepEqual(await requestRoute(ctx, workerB), {
        provider: "anthropic",
        model: "claude-sonnet-4-6",
        reasoningEffort: "high",
      });

      const workerC = createWorkerAgent(
        `worker-c-${depth}`,
        depth,
        {},
        depth === 1 ? "coordinator" : "executor"
      );
      await admitWorkerThroughNativeStart(ctx, workerC, { principal: chatCRoot });
      assert.deepEqual(
        await requestRoute(ctx, workerC),
        DEFAULT_WORKER_PROVIDERS[0]
      );
    }

    // Cold reload preserves per-session selections without polluting default for new chats
    const ctxSessionReloaded = createMockCtx();
    apply(ctxSessionReloaded, { workerRouteStatePath: statePath });
    const reloadedState = getEnforcementState(ctxSessionReloaded);
    assert.deepEqual(
      selectWorkerRoute(reloadedState, { sessionId: "chat-a-root" }),
      {
        provider: "command-code",
        model: "deepseek/deepseek-v4.1-flash-fast",
        reasoningEffort: "max",
      }
    );
    assert.deepEqual(
      selectWorkerRoute(reloadedState, { sessionId: "chat-b-root" }),
      {
        provider: "anthropic",
        model: "claude-sonnet-4-6",
        reasoningEffort: "high",
      }
    );
    assert.deepEqual(
      selectWorkerRoute(reloadedState, { sessionId: "chat-c-root" }),
      DEFAULT_WORKER_PROVIDERS[0]
    );

    // Depth pair: each depth keeps its own route, a one-sided reset leaves the
    // other, and a chat that was not selected stays on the default.
    const depth1Route = {
      provider: "command-code",
      model: "deepseek/deepseek-v4.1-flash-fast",
      reasoningEffort: "max",
    };
    const depth2Route = {
      provider: "anthropic",
      model: "claude-sonnet-4-6",
      reasoningEffort: "high",
    };
    const selectDepthRes = {};
    await registeredRoutes.get("/dsh-subagent-model/select")(
      {
        method: "POST",
        body: JSON.stringify({
          sessionId: "chat-a-root",
          depth: 1,
          ...depth1Route,
        }),
      },
      selectDepthRes
    );
    assert.equal(selectDepthRes.statusCode, 200);
    await registeredRoutes.get("/dsh-subagent-model/select")(
      {
        method: "POST",
        body: JSON.stringify({
          sessionId: "chat-a-root",
          depth: 2,
          ...depth2Route,
        }),
      },
      {}
    );
    const splitStateRes = {};
    await registeredRoutes.get("/dsh-subagent-model/state")(
      { method: "GET", url: "/dsh-subagent-model/state?sessionId=chat-a-root" },
      splitStateRes
    );
    assert.deepEqual(splitStateRes.body.routes, {
      depth1: depth1Route,
      depth2: depth2Route,
    });
    // The two explicit routes differ, so the legacy single-route field is null
    // and the legacy effective field falls back to depth 1.
    assert.equal(splitStateRes.body.current, null);
    assert.deepEqual(splitStateRes.body.effective, depth1Route);
    assert.deepEqual(
      selectWorkerRoute(state, { sessionId: "chat-a-root", depth: 1 }),
      depth1Route
    );
    assert.deepEqual(
      selectWorkerRoute(state, { sessionId: "chat-b-root", depth: 2 }),
      depth2Route
    );
    assert.deepEqual(
      selectWorkerRoute(state, { sessionId: "chat-b-root", depth: 1 }),
      depth2Route,
      "chat B was selected without depth, so both of its depths stay equal"
    );

    const workerDepth1 = createWorkerAgent(
      "worker-a-depth-1",
      1,
      {},
      "coordinator"
    );
    await admitWorkerThroughNativeStart(ctx, workerDepth1, {
      principal: chatARoot,
    });
    assert.deepEqual(await requestRoute(ctx, workerDepth1), depth1Route);
    const workerDepth2 = createWorkerAgent(
      "worker-a-depth-2",
      2,
      {},
      "executor"
    );
    await admitWorkerThroughNativeStart(ctx, workerDepth2, {
      principal: chatARoot,
    });
    assert.deepEqual(await requestRoute(ctx, workerDepth2), depth2Route);

    const depth0AfterSplit = await requestRoute(ctx, chatARoot);
    assert.equal(depth0AfterSplit.provider, "deepseek");
    assert.equal(depth0AfterSplit.model, "deepseek-v4.1");

    const resetDepth2Res = {};
    await registeredRoutes.get("/dsh-subagent-model/select")(
      {
        method: "POST",
        body: JSON.stringify({
          sessionId: "chat-a-root",
          depth: 2,
          reset: true,
        }),
      },
      resetDepth2Res
    );
    assert.equal(resetDepth2Res.statusCode, 200);
    assert.deepEqual(resetDepth2Res.body.routes, {
      depth1: depth1Route,
      depth2: null,
    });
    assert.equal(resetDepth2Res.body.current, null);
    assert.deepEqual(
      selectWorkerRoute(state, { sessionId: "chat-a-root", depth: 1 }),
      depth1Route
    );
    assert.deepEqual(
      selectWorkerRoute(state, { sessionId: "chat-a-root", depth: 2 }),
      DEFAULT_WORKER_PROVIDERS[0]
    );
    assert.deepEqual(
      selectWorkerRoute(state, { sessionId: "chat-b-root", depth: 1 }),
      depth2Route,
      "resetting chat A depth 2 must not change chat B"
    );

    const persisted = JSON.parse(readFileSync(statePath, "utf8"));
    assert.deepEqual(persisted.bySession["chat-a-root"], {
      depth1: depth1Route,
      depth2: null,
    });
    assert.deepEqual(persisted.bySession["chat-b-root"], {
      depth1: depth2Route,
      depth2: depth2Route,
    });

    // Verify Cordis proxy behavior: accessing ctx.webServer / ctx.llm directly throws
    // without inject, and webServer is provided later via ctx.inject(["webServer"], cb).
    let deferredWebServerCallback = null;
    const cordisProxyRoutes = new Map();
    const baseCtx = createMockCtx();
    const strictCordisProxy = new Proxy(baseCtx, {
      get(target, prop, receiver) {
        if (prop === "webServer" || prop === "llm") {
          throw new Error(`cannot get property "${String(prop)}" without inject`);
        }
        if (prop === "get") {
          return (serviceName, strict = true) => {
            if (serviceName === "webServer" && strict) return undefined;
            if (serviceName === "llm") {
              return {
                listProviders: () => [{ id: "agy", name: "AGY" }],
                listModels: async () => [
                  { id: "gemini-4-argon-high", name: "Gemini 4 Argon High" },
                ],
                resolveModelInfo: async () => ({
                  reasoning: {
                    defaultEffort: "high",
                    efforts: [{ id: "medium" }, { id: "high" }],
                  },
                }),
              };
            }
            return target.services.get(serviceName);
          };
        }
        if (prop === "inject") {
          return (deps, cb) => {
            if (Array.isArray(deps) && deps.includes("webServer")) {
              deferredWebServerCallback = cb;
            }
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    apply(strictCordisProxy, { workerRouteStatePath: statePath });
    assert.equal(typeof deferredWebServerCallback, "function");
    deferredWebServerCallback({
      get(serviceName) {
        if (serviceName === "webServer") {
          return {
            register(route) {
              cordisProxyRoutes.set(route.path, route.handler);
              return () => cordisProxyRoutes.delete(route.path);
            },
          };
        }
        return undefined;
      },
    });
    assert.equal(cordisProxyRoutes.has("/dsh-subagent-model/catalog"), true);
    const proxyCatalogRes = {};
    await cordisProxyRoutes.get("/dsh-subagent-model/catalog")(
      { method: "GET" },
      proxyCatalogRes
    );
    assert.equal(proxyCatalogRes.statusCode, 200);
    const agyGroup = proxyCatalogRes.body.groups.find((g) => g.id === "agy");
    assert.ok(agyGroup);
    assert.equal(agyGroup.models[0].defaultEffort, "high");

    // Verify package.json and client.js bundle contract
    const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
    const pkgJson = JSON.parse(
      readFileSync(
        join(repoRoot, "plugins", "dsh-delegation-enforcement", "package.json"),
        "utf8"
      )
    );
    assert.equal(pkgJson.exports?.["./client"], "./client.js");
    assert.equal(pkgJson.dsh?.client?.platform, "web");
    assert.equal(
      existsSync(
        join(repoRoot, "plugins", "dsh-delegation-enforcement", "client.js")
      ),
      true
    );
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("57. Continuation turns at depth=0 preserve open workfront plans, allow sequential stages 2..6 without false missingNextStage, and allow reopening etapa=1 after completion", async () => {
  const ctx = createMockCtx();
  apply(ctx);
  const state = getEnforcementState(ctx);

  const root = {
    id: "continuation-root-0",
    depth: 0,
    session: {
      header: { id: "continuation-root-0", delegationDepth: 0, origin: "user" },
      messages: [
        {
          id: "u-msg-1",
          role: "user",
          content: "$workflows mode=DELIVER\nImplement multi-stage delivery.",
        },
      ],
      events: [],
    },
    steeredMessages: [],
    async steer(msg) {
      this.steeredMessages.push(msg);
    },
  };

  await ctx.emit("agent/created", { agent: root });
  await ctx.emit("agent/pre-step", {
    agent: root,
    turn: 1,
    step: 0,
    messages: [
      {
        id: "u-msg-1",
        role: "user",
        content:
          "$workflows mode=DELIVER\nImplement multi-stage delivery.\n<system-reminder>Host reminder</system-reminder>\nTime sampled while preparing turn 1, step 1: 2026-11-03T10:00:00Z",
      },
    ],
  });

  const rootState = state.agents.get(root.id);
  const initialTaskId = rootState.workflowTaskId;

  // Turn 1: principal emits a separate plan-only response for etapa=1
  root.session.messages.push({
    role: "assistant",
    content: "workfronts etapa=1 ids=front_alpha,front_beta",
  });
  await ctx.emit("agent/turn-stopping", {
    agent: root,
    turn: { text: "workfronts etapa=1 ids=front_alpha,front_beta" },
  });
  assert.deepEqual(rootState.latestWorkfrontPlan?.ids, [
    "front_alpha",
    "front_beta",
  ]);
  assert.equal(rootState. workflowTaskId, initialTaskId);

  // Turn 2: user sends a continuation message; open etapa=1 plan MUST survive and authorize subagent dispatch
  root.session.messages.push({
    id: "u-msg-2",
    role: "user",
    content: "Pode prosseguir com as frentes planejadas.",
  });
  await ctx.emit("agent/pre-step", { agent: root, turn: 2, step: 0 });
  assert.deepEqual(
    rootState.latestWorkfrontPlan?.ids,
    ["front_alpha", "front_beta"],
    "an open workfront plan must not be wiped when the user sends a continuation message"
  );

  for (const front of ["front_alpha", "front_beta"]) {
    const prompt = delegatedBrief("DELIVER", 1, front, "executor");
    let nextCalled = 0;
    const decision = await ctx.emit(
      "tools/pre-execute",
      { agent: root, name: "subagent", arguments: { prompt } },
      async () => {
        nextCalled += 1;
        const child = createWorkerAgent(front, 1);
        const startRecord = await ctx.emit("subagent/start", {
          runId: `run-${front}`,
          childId: child.id,
          parentId: root.id,
          parent: root,
          child,
          prompt,
          depth: 1,
        });
        assert.equal(startRecord.admission, "workfront");
        await ctx.emit("subagent/end", {
          runId: `run-${front}`,
          childId: child.id,
          parentId: root.id,
          stopReason: "completed",
        });
        return { kind: "allow" };
      }
    );
    assert.equal(
      decision.kind,
      "allow",
      `subagent for ${front} must be admitted after user continuation message`
    );
    assert.equal(nextCalled, 1);
  }
  assert.equal(rootState.unadmittedFrontStarts, 0);

  // Close etapa=1 with a valid topology receipt
  const stage1Receipt =
    "topologia etapa=1 frentes=front_alpha,front_beta paralelas=2 despachados=2 profundidade=1 nao_divididas=nenhuma";
  await ctx.emit("agent/turn-stopping", {
    agent: root,
    turn: { text: stage1Receipt },
  });
  assert.equal(rootState.completedWorkfrontStages.has(1), true);
  assert.equal(rootState.sessionHighestCompletedStage, 1);

  // Turn 3: user sends another message before etapa=2; etapa=2 plan must NOT fail with missingNextStage
  root.session.messages.push({
    id: "u-msg-3",
    role: "user",
    content: "Agora avance para a etapa 2.",
  });
  await ctx.emit("agent/pre-step", { agent: root, turn: 3, step: 0 });
  await ctx.emit("agent/turn-stopping", {
    agent: root,
    turn: {
      text: "workfronts etapa=2 ids=impl_only\ntopologia etapa=2 frentes=impl_only paralelas=1 despachados=0 profundidade=0 nao_divididas=impl_only:unica",
    },
  });
  assert.equal(
    rootState.completedWorkfrontStages.has(2),
    true,
    "etapa=2 must register and close without WORKFRONT_STAGE_ORDER_REQUIRED after user continuation"
  );
  assert.equal(rootState.sessionHighestCompletedStage, 2);

  // Turn 4: starting a fresh etapa=1 cycle in the same session reopens etapa=1 cleanly without deadlock
  await ctx.emit("agent/pre-step", { agent: root, turn: 4, step: 0 });
  await ctx.emit("agent/turn-stopping", {
    agent: root,
    turn: {
      text: "workfronts etapa=1 ids=fresh_cycle_front\ntopologia etapa=1 frentes=fresh_cycle_front paralelas=1 despachados=0 profundidade=0 nao_divididas=fresh_cycle_front:unica",
    },
  });
  assert.equal(rootState.completedWorkfrontStages.has(1), true);
  assert.equal(rootState.workfrontPlans.has(2), false, "reopening etapa=1 clears stale stage-2 plan from the previous cycle");
  assert.equal(rootState.sessionHighestCompletedStage, 1, "reopening etapa=1 resets high-water mark to the new cycle");
  assert.deepEqual(rootState.workfrontPlans.get(1)?.ids, ["fresh_cycle_front"]);
});

// --- Provider error classification: real cause, honest message, per-chat blast
// --- radius, and no false ALL_WORKER_PROVIDERS_EXHAUSTED -----------------------
// These tests pin four corrections: (1) a retryable failure is handed back to the
// native retry layer instead of ending the tree, (2) each cause gets its own
// message and only quota may claim quota, (3) exhaustion is per conversation,
// (4) concurrency and a temporary model-family block are backpressure or a
// window, never exhaustion.

const TRANSPORT_FETCH_FAILED = "fetch failed";
const AGY_FAMILY_BLOCK =
  "agy stream terminated prematurely: All agy accounts are temporarily blocked for the requested model family";
const DEEPSEEK_CONCURRENCY_11_10 =
  '400: {"code":"tier_limit_exceeded","message":"[code=tier_limit_exceeded] membership concurrency limit exceeded: 11/10 resets 2026-10-29T13:03:30Z"}';

function nativeRetrySpy() {
  const calls = [];
  return {
    calls,
    next: async () => {
      calls.push({ kind: "native-retry" });
      return { kind: "native-retry" };
    },
  };
}

async function createChatTree(ctx, registry, rootId, workerId) {
  const chat = makeSpyRoot(rootId);
  const workerFixture = makeSpyWorker(workerId, rootId, 2);
  const workerInterrupts = [];
  workerFixture.worker.interrupt = () => {
    workerInterrupts.push("interrupt");
  };
  for (const agent of [chat.root, workerFixture.worker]) {
    registry.register(agent);
    await ctx.emit("agent/created", { agent });
  }
  return {
    chat,
    worker: workerFixture.worker,
    workerInterrupts,
    cancels: workerFixture.cancels,
  };
}

async function emitFailure(
  ctx,
  agent,
  failure,
  { provider = "openai-codex", next = undefined, turn = 1, step = 1 } = {}
) {
  return ctx.emit(
    "agent/request-error",
    { agent, turn, step, provider, failure, signal: new AbortController().signal },
    next
  );
}

test("58. Provider failure classification: one honest cause per failure, definitive only for quota/billing/credential", () => {
  assert.equal(
    typeof enforcement.classifyProviderFailure,
    "function",
    "classifyProviderFailure must be exported (removing it must fail, not skip)"
  );
  assert.equal(
    typeof enforcement.buildProviderFailureNotice,
    "function",
    "buildProviderFailureNotice must be exported (removing it must fail, not skip)"
  );
  assert.equal(enforcement.DEFAULT_MAX_CONSECUTIVE_PROVIDER_FAILURES, 6);

  const classify = (failure) => enforcement.classifyProviderFailure(failure);

  const quota = classify({
    code: "QUOTA_EXHAUSTED",
    message: "You have hit your ChatGPT usage limit (plus plan)",
  });
  assert.equal(quota.cause, "quota");
  assert.equal(quota.definitive, true);
  assert.equal(quota.retryable, false);

  const billing = classify({
    code: "INSUFFICIENT_BALANCE",
    message: "Insufficient balance",
  });
  assert.equal(billing.cause, "billing");
  assert.equal(billing.definitive, true);

  const credential = classify({ code: "AUTH", message: "API key expired" });
  assert.equal(credential.cause, "credential");
  assert.equal(credential.definitive, true);

  const concurrency = classify({
    code: "INVALID_REQUEST",
    message: DEEPSEEK_CONCURRENCY_11_10,
  });
  assert.equal(concurrency.cause, "concurrency");
  assert.equal(concurrency.definitive, false);
  assert.equal(concurrency.retryable, true);
  assert.equal(concurrency.current, 11);
  assert.equal(concurrency.ceiling, 10);
  assert.equal(concurrency.resetAt, "2026-10-29T13:03:30Z");

  const family = classify({ code: "SERVER", message: AGY_FAMILY_BLOCK });
  assert.equal(family.cause, "family_unavailable");
  assert.equal(family.definitive, false);
  assert.equal(family.familyBlocked, true);

  const rateLimit = classify({ code: "RATE_LIMIT", message: "429 too many requests" });
  assert.equal(rateLimit.cause, "rate_limit");
  assert.equal(rateLimit.definitive, false);

  const timeout = classify({ code: "TIMEOUT", message: "request timed out" });
  assert.equal(timeout.cause, "timeout");

  const transport = classify({ code: "TRANSPORT", message: TRANSPORT_FETCH_FAILED });
  assert.equal(transport.cause, "transport");
  assert.equal(transport.definitive, false);
  assert.equal(transport.retryable, true);

  const server = classify({ code: "UNKNOWN_CODE", message: '503: {"code":"busy"}' });
  assert.equal(server.cause, "server");

  const unknown = classify({ code: "WEIRD", message: "something odd happened" });
  assert.equal(unknown.cause, "unknown");
  assert.equal(unknown.retryable, true);

  // A real plan quota outranks context-window wording: it stays definitive.
  const quotaWithContext = classify({
    code: "QUOTA_EXCEEDED",
    message: "maximum context length exceeded; quota exhausted",
  });
  assert.equal(quotaWithContext.cause, "quota");
  assert.equal(quotaWithContext.definitive, true);
  // A context overflow is not a provider failure and carries no retry budget.
  const contextWindow = classify({
    code: "CONTEXT_WINDOW_EXCEEDED",
    message: "maximum context length exceeded",
  });
  assert.equal(contextWindow.definitive, false);
  assert.equal(contextWindow.retryable, false);

  // The transient billing-scope 503 is neither a bill nor a quota wall.
  const billingScope = classify({ code: "SERVER", message: TRANSIENT_BILLING_503 });
  assert.notEqual(billingScope.cause, "billing");
  assert.equal(billingScope.definitive, false);
  assert.equal(billingScope.retryable, true);

  // Reset hints are parsed, never invented.
  const isoQuota = classify({
    code: "QUOTA_EXCEEDED",
    message: "quota exceeded; resets 2026-12-01T00:00:00Z",
  });
  assert.equal(isoQuota.resetAt, "2026-12-01T00:00:00Z");
  assert.ok(isoQuota.retryAfterMs > 0, "a future reset time becomes a positive wait");
  const hint = classify({ code: "RATE_LIMIT", message: "rate limited; try again in 2 minutes" });
  assert.equal(hint.retryAfterMs, 120_000);
  assert.equal(
    classify({ code: "RATE_LIMIT", message: "rate limited; retry after 3 m" }).retryAfterMs,
    180_000,
    "a retry-after hint in minutes must convert to milliseconds"
  );
  assert.equal(
    classify({ code: "RATE_LIMIT", message: "rate limited; retry after 120 ms" }).retryAfterMs,
    120,
    "a retry-after hint in milliseconds must stay in milliseconds"
  );
  const retryAfterField = classify({
    code: "RATE_LIMIT",
    message: "rate limited",
    retryAfterMs: 7_000,
  });
  assert.equal(retryAfterField.retryAfterMs, 7_000);

  // Notices speak for their own cause; only quota may claim quota.
  for (const cause of [
    "billing",
    "credential",
    "concurrency",
    "family_unavailable",
    "transport",
    "rate_limit",
    "timeout",
    "server",
    "unknown",
  ]) {
    const notice = enforcement.buildProviderFailureNotice({
      cause,
      attempts: 6,
      resetAt: "2026-12-01T00:00:00Z",
      current: 11,
      ceiling: 10,
    });
    assert.equal(typeof notice, "string");
    assert.ok(notice.length > 0, `${cause} must render a notice`);
    assert.doesNotMatch(
      notice,
      /out of quota|quota exceeded|quota exhausted/i,
      `${cause} must never claim the quota ran out, got: ${notice}`
    );
  }
  const quotaNotice = enforcement.buildProviderFailureNotice({
    cause: "quota",
    resetAt: "2026-12-01T00:00:00Z",
  });
  assert.match(quotaNotice, /quota/i);
  assert.ok(quotaNotice.includes("2026-12-01T00:00:00Z"));
  assert.match(enforcement.buildProviderFailureNotice({ cause: "billing" }), /insufficient balance|payment/i);
  assert.match(enforcement.buildProviderFailureNotice({ cause: "credential" }), /sign in again/i);
  assert.match(
    enforcement.buildProviderFailureNotice({ cause: "concurrency", current: 11, ceiling: 10 }),
    /11\/10/
  );
  assert.match(
    enforcement.buildProviderFailureNotice({
      cause: "family_unavailable",
      resetAt: "2026-12-01T00:00:00Z",
    }),
    /resume/i
  );
  const safetyNet = enforcement.buildProviderFailureNotice({ cause: "transport", attempts: 6 });
  assert.match(safetyNet, /6 consecutive attempts/);
  assert.match(safetyNet, /not a quota/i);
});

test("59. TRANSPORT 'fetch failed' is handed back to the native retry layer: no exhaustion, no steer, no interrupt, provider untouched", async () => {
  const registry = new AgentRegistry();
  const ctx = createMockCtx({ agents: registry });
  apply(ctx);
  const state = getEnforcementState(ctx);
  const tree = await createChatTree(ctx, registry, "transport-root-0", "transport-worker-2");
  assert.equal((await requestRoute(ctx, tree.worker)).provider, "openai-codex");

  const spy = nativeRetrySpy();
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const outcome = await emitFailure(
      ctx,
      tree.worker,
      { code: "TRANSPORT", message: TRANSPORT_FETCH_FAILED },
      { next: spy.next }
    );
    assert.deepEqual(
      outcome,
      { kind: "native-retry" },
      `attempt ${attempt} must go back to the native retry layer`
    );
  }
  assert.equal(spy.calls.length, 3, "the native layer decides when to stop retrying");

  assert.equal(state.allWorkersExhausted, false);
  assert.equal(state.exhaustedReason, null);
  assert.equal(state.steers.length, 0, "a transport blip never injects a correction");
  assert.equal(tree.chat.steers.length, 0);
  assert.equal(tree.chat.interrupts.length, 0);
  assert.equal(tree.workerInterrupts.length, 0);
  assert.equal(tree.cancels.length, 0);
  assert.equal(state.conversationExhaustion.size, 0);

  const health = state.providerHealth.get("openai-codex");
  assert.equal(health.status, "available", "a transport blip must not evict the last provider");
  assert.equal(health.cooldownUntil, 0);
  assert.equal(health.failures, 3);
  assert.match(health.lastError, /fetch failed/);

  assert.equal(state.providerFailures.length, 3);
  assert.deepEqual(
    state.providerFailures.map((entry) => entry.attempts),
    [1, 2, 3],
    "telemetry counts the consecutive attempts already made"
  );
  for (const entry of state.providerFailures) {
    assert.equal(entry.cause, "transport");
    assert.equal(entry.definitive, false);
    assert.equal(entry.provider, "openai-codex");
    assert.equal(entry.agentId, "transport-worker-2");
    assert.ok(Number.isFinite(entry.timestamp));
  }

  // The route stays selectable right away.
  assert.equal((await requestRoute(ctx, tree.worker)).provider, "openai-codex");
});

test("60. Six consecutive TRANSPORT attempts trip the safety net once, in that conversation only", async () => {
  const registry = new AgentRegistry();
  const ctx = createMockCtx({ agents: registry });
  apply(ctx);
  const state = getEnforcementState(ctx);
  const failing = await createChatTree(ctx, registry, "net-root-0", "net-worker-a");
  const healthy = await createChatTree(ctx, registry, "sibling-root-0", "sibling-worker-a");
  await requestRoute(ctx, failing.worker);
  await requestRoute(ctx, healthy.worker);

  const spy = nativeRetrySpy();
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    assert.deepEqual(
      await emitFailure(
        ctx,
        failing.worker,
        { code: "TRANSPORT", message: TRANSPORT_FETCH_FAILED },
        { next: spy.next }
      ),
      { kind: "native-retry" },
      `attempt ${attempt} stays with the native retry layer`
    );
  }
  assert.equal(state.allWorkersExhausted, false, "five failures are still below the safety net");

  const sixth = await emitFailure(
    ctx,
    failing.worker,
    { code: "TRANSPORT", message: TRANSPORT_FETCH_FAILED },
    { next: spy.next }
  );
  assert.equal(sixth, undefined, "the safety net ends the loop instead of retrying forever");
  assert.equal(spy.calls.length, 5, "the sixth attempt is not handed to the native layer");

  assert.equal(state.conversationExhaustion.size, 1);
  const record = state.conversationExhaustion.get("net-root-0");
  assert.ok(record, "the failing conversation owns the exhaustion record");
  assert.equal(record.cause, "transport");
  assert.equal(record.attempts, 6);
  assert.match(record.reason, /6 consecutive attempts/);
  assert.match(record.reason, /not a quota/i);
  assert.doesNotMatch(record.reason, /out of quota|quota exceeded|quota exhausted/i);

  assert.equal(failing.chat.steers.length, 1);
  const steerText = failing.chat.steers[0].content[0].text;
  assert.match(
    steerText,
    /^\[DSH Delegation Enforcement\] ALL_WORKER_PROVIDERS_EXHAUSTED: /,
    "the steer keeps the host contract prefix"
  );
  assert.match(steerText, /6 consecutive attempts/);
  assert.match(steerText, /not a quota/i);
  assert.equal(failing.chat.steers[0].source.cause, "transport");
  assert.equal(state.steers[0].cause, "transport");
  assert.ok(
    failing.workerInterrupts.length > 0 && failing.cancels.length > 0,
    "the safety net stops this conversation's workers through both channels"
  );

  // The sibling conversation is untouched.
  assert.equal(healthy.chat.steers.length, 0);
  assert.equal(healthy.workerInterrupts.length, 0);
  assert.equal(healthy.cancels.length, 0);
  assert.equal(state.conversationExhaustion.has("sibling-root-0"), false);
  assert.equal((await requestRoute(ctx, healthy.worker)).provider, "openai-codex");

  // The limit is configurable; a lower limit trips on its own count.
  const tightRegistry = new AgentRegistry();
  const tightCtx = createMockCtx({ agents: tightRegistry });
  apply(tightCtx, { maxConsecutiveProviderFailures: 2 });
  const tightState = getEnforcementState(tightCtx);
  const tight = await createChatTree(tightCtx, tightRegistry, "tight-root-0", "tight-worker-a");
  await requestRoute(tightCtx, tight.worker);
  const tightSpy = nativeRetrySpy();
  assert.deepEqual(
    await emitFailure(
      tightCtx,
      tight.worker,
      { code: "TRANSPORT", message: TRANSPORT_FETCH_FAILED },
      { next: tightSpy.next }
    ),
    { kind: "native-retry" }
  );
  assert.equal(
    await emitFailure(
      tightCtx,
      tight.worker,
      { code: "TRANSPORT", message: TRANSPORT_FETCH_FAILED },
      { next: tightSpy.next }
    ),
    undefined
  );
  assert.match(
    tightState.conversationExhaustion.get("tight-root-0").reason,
    /2 consecutive attempts/
  );
});

test("61. A real plan quota stops immediately with its reset time, and only that conversation", async () => {
  const registry = new AgentRegistry();
  const ctx = createMockCtx({ agents: registry });
  apply(ctx);
  const state = getEnforcementState(ctx);
  const failing = await createChatTree(ctx, registry, "quota-root-0", "quota-worker-a");
  const other = await createChatTree(ctx, registry, "quota-other-root-0", "quota-other-worker-a");
  await requestRoute(ctx, failing.worker);
  await requestRoute(ctx, other.worker);

  // Dynamic, never a fixed calendar date: the notice only announces a reset
  // that is still ahead, so a hard-coded ISO would turn this pin red on that day.
  const resetIso = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
  const spy = nativeRetrySpy();
  const outcome = await emitFailure(
    ctx,
    failing.worker,
    {
      code: "QUOTA_EXHAUSTED",
      message: `You have hit your ChatGPT usage limit (plus plan); resets ${resetIso}`,
    },
    { next: spy.next }
  );
  assert.equal(outcome, undefined, "a real plan quota ends the attempt loop");
  assert.equal(spy.calls.length, 0, "a definitive quota wall never returns to the native layer");

  const record = state.conversationExhaustion.get("quota-root-0");
  assert.ok(record);
  assert.equal(record.cause, "quota");
  assert.equal(record.resetAt, resetIso);
  assert.match(record.reason, /quota/i);
  assert.ok(record.reason.includes(resetIso), "the notice carries the real reset time");
  assert.match(record.reason, /not a transient failure/i);

  assert.equal(failing.chat.steers.length, 1);
  const steerText = failing.chat.steers[0].content[0].text;
  assert.match(steerText, /quota/i);
  assert.ok(steerText.includes(resetIso));
  assert.equal(failing.chat.steers[0].source.cause, "quota");

  assert.equal(state.providerHealth.get("openai-codex").status, "cooldown");
  assert.equal(state.allWorkersExhausted, true);
  assert.equal(state.exhaustedReason, record.reason);

  // The sibling conversation keeps working and is never steered.
  assert.equal(other.chat.steers.length, 0);
  assert.equal(state.conversationExhaustion.has("quota-other-root-0"), false);
  assert.equal((await requestRoute(ctx, other.worker)).provider, "openai-codex");

  // The exhausted conversation's own request is refused with the recorded cause.
  await assert.rejects(
    () => requestRoute(ctx, failing.worker),
    (error) =>
      error?.code === "ALL_WORKER_PROVIDERS_EXHAUSTED" &&
      /quota/i.test(error.message) &&
      error.message.includes(resetIso)
  );
});

test("62. Insufficient balance is a billing stop with a billing message and no quota claim", async () => {
  const registry = new AgentRegistry();
  const ctx = createMockCtx({ agents: registry });
  apply(ctx);
  const state = getEnforcementState(ctx);
  const tree = await createChatTree(ctx, registry, "billing-root-0", "billing-worker-a");
  const sibling = await createChatTree(ctx, registry, "billing-sibling-root-0", "billing-sibling-worker-a");
  await requestRoute(ctx, tree.worker);
  await requestRoute(ctx, sibling.worker);

  const outcome = await emitFailure(ctx, tree.worker, {
    code: "INSUFFICIENT_BALANCE",
    message: "Insufficient balance: the plan wallet is empty",
  });
  assert.equal(outcome, undefined, "an empty wallet cannot be fixed by retrying");

  const record = state.conversationExhaustion.get("billing-root-0");
  assert.equal(record.cause, "billing");
  assert.match(record.reason, /insufficient balance|payment/i);
  assert.doesNotMatch(
    record.reason,
    /out of quota|quota exceeded|quota exhausted/i,
    "billing must never be reported as a quota wall"
  );

  assert.equal(tree.chat.steers.length, 1);
  const steerText = tree.chat.steers[0].content[0].text;
  assert.match(steerText, /^\[DSH Delegation Enforcement\] ALL_WORKER_PROVIDERS_EXHAUSTED: /);
  assert.match(steerText, /insufficient balance|payment/i);
  assert.doesNotMatch(steerText, /out of quota|quota exceeded|quota exhausted/i);
  assert.equal(tree.chat.steers[0].source.cause, "billing");

  assert.equal(state.conversationExhaustion.size, 1);
  assert.equal(state.conversationExhaustion.has("billing-sibling-root-0"), false);
  assert.equal(sibling.chat.steers.length, 0);
  assert.equal(state.allWorkersExhausted, true);
  assert.equal(state.providerHealth.get("openai-codex").status, "cooldown");
});

test("63. An expired credential asks for a new login instead of blaming the quota", async () => {
  const registry = new AgentRegistry();
  const ctx = createMockCtx({ agents: registry });
  apply(ctx);
  const state = getEnforcementState(ctx);
  const tree = await createChatTree(ctx, registry, "cred-root-0", "cred-worker-a");
  const sibling = await createChatTree(ctx, registry, "cred-sibling-root-0", "cred-sibling-worker-a");
  await requestRoute(ctx, tree.worker);
  await requestRoute(ctx, sibling.worker);

  const outcome = await emitFailure(ctx, tree.worker, {
    code: "AUTH",
    message: "API key expired",
  });
  assert.equal(outcome, undefined, "a dead credential cannot be fixed by retrying");

  const record = state.conversationExhaustion.get("cred-root-0");
  assert.equal(record.cause, "credential");
  assert.match(record.reason, /sign in again/i);
  assert.doesNotMatch(record.reason, /out of quota|quota exceeded|quota exhausted/i);

  assert.equal(tree.chat.steers.length, 1);
  const steerText = tree.chat.steers[0].content[0].text;
  assert.match(steerText, /sign in again/i);
  assert.match(steerText, /^\[DSH Delegation Enforcement\] ALL_WORKER_PROVIDERS_EXHAUSTED: /);
  assert.equal(tree.chat.steers[0].source.cause, "credential");

  assert.equal(state.conversationExhaustion.size, 1);
  assert.equal(state.conversationExhaustion.has("cred-sibling-root-0"), false);
  assert.equal(sibling.chat.steers.length, 0);
});

test("64. Two chats: the exhausted chat denies new delegation while the sibling chat still routes and delegates", async () => {
  const registry = new AgentRegistry();
  const ctx = createMockCtx({ agents: registry });
  apply(ctx);
  const state = getEnforcementState(ctx);
  const chatA = makeSpyRoot("iso-chat-a");
  const workerA = makeSpyWorker("iso-chat-a-worker", "iso-chat-a", 2);
  const chatB = makeSpyRoot("iso-chat-b");
  const workerB = makeSpyWorker("iso-chat-b-worker", "iso-chat-b", 2);
  for (const agent of [chatA.root, workerA.worker, chatB.root, workerB.worker]) {
    registry.register(agent);
    await ctx.emit("agent/created", { agent });
  }
  await requestRoute(ctx, workerA.worker);
  await requestRoute(ctx, workerB.worker);

  await emitFailure(ctx, workerA.worker, {
    code: "QUOTA_EXHAUSTED",
    message: "You have hit your ChatGPT usage limit (plus plan)",
  });
  assert.equal(chatA.steers.length, 1);
  assert.equal(chatB.steers.length, 0);

  // Chat B still resolves a route even though the provider was cooled by A's quota.
  assert.equal((await requestRoute(ctx, workerB.worker)).provider, "openai-codex");

  // Delegation from A is denied with the recorded cause and reason.
  declareWorkfronts(chatA.root, 1, ["iso_front_a"]);
  let aNextCalls = 0;
  const deniedA = await ctx.emit(
    "tools/pre-execute",
    {
      agent: chatA.root,
      name: "subagent",
      arguments: {
        description: "front a",
        prompt: delegatedBrief("DELIVER", 1, "iso_front_a"),
      },
    },
    async () => {
      aNextCalls += 1;
      return { kind: "allow" };
    }
  );
  assert.equal(deniedA.kind, "deny");
  assert.equal(aNextCalls, 0);
  assert.equal(deniedA.info.code, "ALL_WORKER_PROVIDERS_EXHAUSTED");
  assert.equal(deniedA.info.name, "WorkerQuotaExhaustedError");
  assert.equal(deniedA.info.cause, "quota");
  assert.match(deniedA.reason, /quota/i);

  // Delegation from B is allowed and injects the worker route.
  declareWorkfronts(chatB.root, 1, ["iso_front_b"]);
  let bNextCalls = 0;
  const execB = {
    agent: chatB.root,
    name: "subagent",
    arguments: {
      description: "front b",
      prompt: delegatedBrief("DELIVER", 1, "iso_front_b"),
    },
  };
  const allowedB = await ctx.emit("tools/pre-execute", execB, async () => {
    bNextCalls += 1;
    return { kind: "allow" };
  });
  assert.equal(allowedB.kind, "allow");
  assert.equal(bNextCalls, 1);
  assert.equal(execB.arguments.provider, "openai-codex");
  assert.equal(execB.arguments.model, "gpt-6-luna");
  assert.equal(chatB.steers.length, 0);
  assert.equal(state.conversationExhaustion.size, 1);
});

test("64b. A depth=1 parent can still spawn a depth=2 child when only depth 1's provider is unavailable", async () => {
  const ctx = createMockCtx();
  apply(ctx, { persistWorkerRoute: false });
  const state = getEnforcementState(ctx);
  const depth1Route = {
    provider: "depth-one-provider",
    model: "depth-one-model",
    reasoningEffort: "high",
  };
  const depth2Route = {
    provider: "depth-two-provider",
    model: "depth-two-model",
    reasoningEffort: "max",
  };
  enforcement.setSelectedWorkerRoute(state, depth1Route, {
    sessionId: "split-root",
    depth: 1,
    persist: false,
  });
  enforcement.setSelectedWorkerRoute(state, depth2Route, {
    sessionId: "split-root",
    depth: 2,
    persist: false,
  });
  state.providerHealth.get(depth1Route.provider).status = "cooldown";
  state.providerHealth.get(depth1Route.provider).cooldownUntil = Date.now() + 60_000;
  state.conversationExhaustion.set("split-root", {
    conversationId: "split-root",
    cause: "quota",
    code: "QUOTA_EXHAUSTED",
    provider: depth1Route.provider,
    message: "depth 1 provider unavailable",
    reason: "depth 1 provider unavailable",
    attempts: 1,
    holdUntil: 0,
    timestamp: Date.now(),
  });

  const root = createWorkerAgent("split-root", 0);
  const parent = createWorkerAgent("split-parent-1", 1, {
    parentId: "split-root",
    session: {
      header: {
        id: "split-parent-1",
        delegationDepth: 1,
        parentSession: "split-root",
      },
      messages: [{
        role: "user",
        content: "mode=DELIVER depth=1\nfront=split_parent\nrole=coordinator\nRole: Coordinator",
      }],
    },
  }, "coordinator");
  await ctx.emit("agent/created", { agent: root });
  await ctx.emit("agent/created", { agent: parent });
  await ctx.emit("agent/pre-step", { agent: parent, step: 0 });
  declareWorkfronts(parent, 1, ["split_child"]);

  let nextCalls = 0;
  const exec = {
    agent: parent,
    name: "subagent",
    arguments: {
      description: "depth 2 child",
      prompt: delegatedBrief("DELIVER", 2, "split_child"),
    },
  };
  const decision = await ctx.emit("tools/pre-execute", exec, async () => {
    nextCalls += 1;
    return { kind: "allow" };
  });
  assert.equal(decision.kind, "allow");
  assert.notEqual(decision.info?.code, "ALL_WORKER_PROVIDERS_EXHAUSTED");
  assert.equal(nextCalls, 1);
  assert.equal(exec.arguments.provider, depth2Route.provider);
  assert.equal(exec.arguments.model, depth2Route.model);
  assert.equal(exec.arguments.reasoning_effort, depth2Route.reasoningEffort);
});

test("65. A membership concurrency refusal is backpressure: handed back, provider available, and an optional ceiling waits instead of failing", async () => {
  const registry = new AgentRegistry();
  const ctx = createMockCtx({ agents: registry });
  apply(ctx);
  const state = getEnforcementState(ctx);
  const tree = await createChatTree(ctx, registry, "conc-root-0", "conc-worker-a");
  await requestRoute(ctx, tree.worker);
  assert.equal(
    state.config.maxConcurrentPerProvider,
    0,
    "the per-provider ceiling is off by default"
  );

  const spy = nativeRetrySpy();
  // A future reset instant: only a still-ahead instant may appear in the notice.
  const concResetIso = new Date(Date.now() + 30 * 60 * 1000).toISOString();
  const concurrencyMessage = `400: {"code":"tier_limit_exceeded","message":"membership concurrency limit exceeded: 11/10 resets ${concResetIso}"}`;
  const outcome = await emitFailure(
    ctx,
    tree.worker,
    { code: "INVALID_REQUEST", message: concurrencyMessage },
    { next: spy.next }
  );
  assert.deepEqual(outcome, { kind: "native-retry" }, "backpressure goes back to the native layer");
  assert.equal(spy.calls.length, 1);
  assert.equal(state.allWorkersExhausted, false);
  assert.equal(state.conversationExhaustion.size, 0);
  assert.equal(tree.chat.steers.length, 0);
  assert.equal(tree.workerInterrupts.length, 0);
  assert.equal(tree.cancels.length, 0);

  const health = state.providerHealth.get("openai-codex");
  assert.equal(health.status, "available", "a concurrency refusal keeps the provider available");
  assert.equal(health.cooldownUntil, 0);

  assert.equal(state.providerNotices.length, 1);
  const notice = state.providerNotices[0];
  assert.equal(notice.cause, "concurrency");
  assert.match(notice.message, /11\/10/);
  assert.equal(notice.current, 11);
  assert.equal(notice.ceiling, 10);
  assert.equal(notice.resetAt, concResetIso);
  assert.doesNotMatch(notice.message, /out of quota|quota exceeded|quota exhausted/i);
  assert.equal((await requestRoute(ctx, tree.worker)).provider, "openai-codex");

  // With a configured ceiling the excess waits for the informed window and retries.
  const waitRegistry = new AgentRegistry();
  const waitCtx = createMockCtx({ agents: waitRegistry });
  apply(waitCtx, { maxConcurrentPerProvider: 1 });
  const waitState = getEnforcementState(waitCtx);
  const waitTree = await createChatTree(waitCtx, waitRegistry, "conc-wait-root-0", "conc-wait-worker-a");
  await requestRoute(waitCtx, waitTree.worker);
  const capacityMessage =
    '400: {"code":"tier_limit_exceeded","message":"membership concurrency limit exceeded: 11/10 retry shortly (after 0.05 s)"}';
  const startedAt = Date.now();
  const waited = await emitFailure(waitCtx, waitTree.worker, {
    code: "INVALID_REQUEST",
    message: capacityMessage,
  });
  const elapsed = Date.now() - startedAt;
  assert.deepEqual(waited, { kind: "retry" }, "the excess waits for the ceiling instead of failing");
  assert.ok(elapsed >= 40, `the decision must wait for the informed window, got ${elapsed} ms`);
  assert.equal(waitState.allWorkersExhausted, false);
  const waitHealth = waitState.providerHealth.get("openai-codex");
  assert.equal(waitHealth.status, "available");
  assert.equal(waitHealth.cooldownUntil, 0);
  assert.equal(waitState.providerWaits.length, 1);
  assert.equal(waitState.providerWaits[0].waitMs, 50);
  assert.equal(waitState.providerWaits[0].cause, "concurrency");
  assert.equal(waitTree.chat.steers.length, 0);
  assert.equal((await requestRoute(waitCtx, waitTree.worker)).provider, "openai-codex");
});

test("66. A temporary agy model-family block is a window, not exhaustion: wait and resume without ending the tree", async () => {
  const registry = new AgentRegistry();
  const ctx = createMockCtx({ agents: registry });
  apply(ctx);
  const state = getEnforcementState(ctx);
  const tree = await createChatTree(ctx, registry, "agy-root-0", "agy-worker-a");
  await requestRoute(ctx, tree.worker);

  const spy = nativeRetrySpy();
  const outcome = await emitFailure(
    ctx,
    tree.worker,
    { code: "SERVER", message: AGY_FAMILY_BLOCK },
    { next: spy.next }
  );
  assert.deepEqual(outcome, { kind: "native-retry" }, "a temporary block is handed back, not escalated");
  assert.equal(spy.calls.length, 1);
  assert.equal(state.allWorkersExhausted, false);
  assert.equal(state.conversationExhaustion.size, 0);
  assert.equal(tree.chat.steers.length, 0);
  assert.equal(tree.chat.interrupts.length, 0);
  assert.equal(tree.workerInterrupts.length, 0);
  assert.equal(tree.cancels.length, 0);

  const health = state.providerHealth.get("openai-codex");
  assert.equal(health.status, "available", "a window keeps the route resolvable");
  assert.equal(health.cooldownUntil, 0);
  // The window lives in the notice/telemetry, not in a fabricated health field:
  // with no announced reset the text must not promise a fixed resume hour.
  assert.equal("temporarilyUnavailableUntil" in health, false);
  assert.equal(state.providerNotices.length, 1);
  const notice = state.providerNotices[0];
  assert.equal(notice.cause, "family_unavailable");
  assert.match(notice.message, /temporarily blocked/i);
  assert.match(notice.message, /resume/i);
  assert.match(notice.message, /not a quota/i);
  assert.doesNotMatch(notice.message, /until \d{4}-\d{2}-\d{2}T/);
  assert.doesNotMatch(notice.message, /out of quota|quota exceeded|quota exhausted/i);
  assert.equal(state.providerFailures.at(-1).cause, "family_unavailable");

  // The tree is not ended: the agent still resolves its route.
  assert.equal((await requestRoute(ctx, tree.worker)).provider, "openai-codex");
});

test("67. Conversation recovery: the exhaustion record clears once a route is selectable and delegation resumes", async () => {
  const registry = new AgentRegistry();
  const ctx = createMockCtx({ agents: registry });
  apply(ctx);
  const state = getEnforcementState(ctx);
  const chat = makeSpyRoot("recover-root-0");
  const worker = makeSpyWorker("recover-worker-a", "recover-root-0", 2);
  for (const agent of [chat.root, worker.worker]) {
    registry.register(agent);
    await ctx.emit("agent/created", { agent });
  }
  await requestRoute(ctx, worker.worker);
  await emitFailure(ctx, worker.worker, {
    code: "QUOTA_EXHAUSTED",
    message: "You have hit your ChatGPT usage limit (plus plan)",
  });
  assert.equal(state.conversationExhaustion.has("recover-root-0"), true);
  assert.equal(chat.steers.length, 1);

  declareWorkfronts(chat.root, 1, ["recover_front_blocked"]);
  const blocked = await ctx.emit(
    "tools/pre-execute",
    {
      agent: chat.root,
      name: "subagent",
      arguments: {
        description: "blocked",
        prompt: delegatedBrief("DELIVER", 1, "recover_front_blocked"),
      },
    },
    async () => ({ kind: "allow" })
  );
  assert.equal(blocked.kind, "deny", "the exhausted conversation denies while the window is open");

  // The reset window elapses: the provider becomes selectable again.
  const health = state.providerHealth.get("openai-codex");
  health.cooldownUntil = Date.now() - 1;

  const recoveredRoute = await requestRoute(ctx, worker.worker);
  assert.equal(recoveredRoute.provider, "openai-codex");
  assert.equal(state.conversationExhaustion.has("recover-root-0"), false);
  assert.equal(state.allWorkersExhausted, false);
  assert.equal(state.exhaustedReason, null);
  assert.equal(
    state.agents.get("recover-root-0")._exhaustionSteered,
    false,
    "recovery re-arms the root for a later exhaustion episode"
  );

  declareWorkfronts(chat.root, 2, ["recover_front_ok"]);
  let nextCalls = 0;
  const exec = {
    agent: chat.root,
    name: "subagent",
    arguments: {
      description: "ok",
      prompt: delegatedBrief("DELIVER", 1, "recover_front_ok"),
    },
  };
  const allowed = await ctx.emit("tools/pre-execute", exec, async () => {
    nextCalls += 1;
    return { kind: "allow" };
  });
  assert.equal(allowed.kind, "allow");
  assert.equal(nextCalls, 1);
  assert.equal(exec.arguments.provider, "openai-codex");
  assert.equal(exec.arguments.model, "gpt-6-luna");
});

test("68. A definitive failure with another configured route rotates instead of ending the conversation", async () => {
  // Design B keeps rotation for an explicitly configured multi-route roster: the
  // dead route cools, the tree keeps running on the healthy one, and no chat is
  // declared exhausted (correction 1: only an unavailable pool stops the tree).
  const registry = new AgentRegistry();
  const ctx = createMockCtx({ agents: registry });
  apply(ctx, {
    workerProviders: [
      { provider: "route-a", model: "model-a", reasoningEffort: "max" },
      { provider: "route-b", model: "model-b", reasoningEffort: "max" },
    ],
  });
  const state = getEnforcementState(ctx);

  const chat = makeSpyRoot("multi-root-0");
  const workerFixture = makeSpyWorker("multi-worker-a", "multi-root-0");
  const worker = workerFixture.worker;
  for (const agent of [chat.root, worker]) {
    registry.register(agent);
    await ctx.emit("agent/created", { agent });
  }
  assert.equal((await requestRoute(ctx, worker)).provider, "route-a");

  const outcome = await emitFailure(
    ctx,
    worker,
    {
      code: "QUOTA_EXHAUSTED",
      message: "You have hit your ChatGPT usage limit (plus plan)",
    },
    { provider: "route-a" }
  );
  assert.deepEqual(outcome, { kind: "retry" }, "the healthy route takes over");
  assert.equal(state.rotations.length, 1);
  assert.equal(state.rotations[0].fromProvider, "route-a");
  assert.equal(state.rotations[0].toProvider, "route-b");
  assert.equal(state.conversationExhaustion.size, 0);
  assert.equal(state.allWorkersExhausted, false);
  assert.equal(chat.steers.length, 0);
  assert.equal(state.providerHealth.get("route-a").status, "cooldown");
  assert.equal(state.providerHealth.get("route-b").status, "available");

  const rerouted = await requestRoute(ctx, worker);
  assert.equal(rerouted.provider, "route-b");
  assert.equal(rerouted.model, "model-b");
});

// --- Review round: cross-chat state, episode bookkeeping, family windows,
// --- reset-instant cooldown, heuristics, lineage isolation, safety-net hold ---

test("69. A definitive record survives another conversation's retryable failure", async () => {
  // P1: a retryable failure must never downgrade a provider that another chat
  // put in a definitive cooldown, or the prune would erase that chat's record.
  const registry = new AgentRegistry();
  const ctx = createMockCtx({ agents: registry });
  apply(ctx);
  const state = getEnforcementState(ctx);
  const chatA = await createChatTree(ctx, registry, "quota-hold-a-root", "quota-hold-a-worker");
  const chatB = await createChatTree(ctx, registry, "noise-b-root", "noise-b-worker");
  await requestRoute(ctx, chatA.worker);
  await requestRoute(ctx, chatB.worker);

  const resetIso = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
  await emitFailure(ctx, chatA.worker, {
    code: "QUOTA_EXHAUSTED",
    message: `You have hit your ChatGPT usage limit (plus plan); resets ${resetIso}`,
  });
  assert.equal(state.conversationExhaustion.has("quota-hold-a-root"), true);
  const health = state.providerHealth.get("openai-codex");
  assert.equal(health.status, "cooldown");
  const definitiveWindow = health.cooldownUntil;

  // B is served by the temporary fallback route (the provider is cooling) and
  // hits a transport blip.
  assert.equal((await requestRoute(ctx, chatB.worker)).provider, "openai-codex");
  const spy = nativeRetrySpy();
  assert.deepEqual(
    await emitFailure(
      ctx,
      chatB.worker,
      { code: "TRANSPORT", message: TRANSPORT_FETCH_FAILED },
      { next: spy.next }
    ),
    { kind: "native-retry" }
  );
  assert.equal(health.status, "cooldown", "B's blip must not downgrade A's definitive cooldown");
  assert.equal(health.cooldownUntil, definitiveWindow);
  assert.equal(
    state.conversationExhaustion.has("quota-hold-a-root"),
    true,
    "A's record must survive B's noise"
  );

  // A's next request still reports A's own reason.
  await assert.rejects(
    () => requestRoute(ctx, chatA.worker),
    (error) =>
      error?.code === "ALL_WORKER_PROVIDERS_EXHAUSTED" &&
      /quota/i.test(error.message) &&
      error.message.includes(resetIso)
  );
  // A's delegation is still denied with A's cause, and a denied delegation
  // never reaches the native tool.
  declareWorkfronts(chatA.chat.root, 1, ["a_front_blocked"]);
  let denyNextCalls = 0;
  const denied = await ctx.emit(
    "tools/pre-execute",
    {
      agent: chatA.chat.root,
      name: "subagent",
      arguments: {
        description: "a front",
        prompt: delegatedBrief("DELIVER", 1, "a_front_blocked"),
      },
    },
    async () => {
      denyNextCalls += 1;
      return { kind: "allow" };
    }
  );
  assert.equal(denied.kind, "deny");
  assert.equal(denied.info.cause, "quota");
  assert.equal(denyNextCalls, 0, "a denied delegation never reaches next()");
  // B keeps routing.
  assert.equal((await requestRoute(ctx, chatB.worker)).provider, "openai-codex");
});

test("70. One steer and one interrupt per exhaustion episode", async () => {
  // P2.1: dropping a record must re-arm the root, and an existing record must
  // never re-interrupt or re-steer, or a stuck provider floods the tree.
  const registry = new AgentRegistry();
  const ctx = createMockCtx({ agents: registry });
  apply(ctx);
  const state = getEnforcementState(ctx);
  const tree = await createChatTree(ctx, registry, "episode-root-0", "episode-worker-a");
  await requestRoute(ctx, tree.worker);

  await emitFailure(ctx, tree.worker, {
    code: "QUOTA_EXHAUSTED",
    message: "You have hit your ChatGPT usage limit (plus plan)",
  });
  assert.equal(tree.chat.steers.length, 1);
  const interruptsAfterFirst = tree.workerInterrupts.length;
  const cancelsAfterFirst = tree.cancels.length;
  assert.equal(interruptsAfterFirst, 1, "a new episode stops the tree exactly once");
  assert.equal(cancelsAfterFirst, 1, "a new episode cancels the tree exactly once");

  // Same episode: repeated definitive failures never add a steer or a stop.
  await emitFailure(ctx, tree.worker, { code: "QUOTA_EXHAUSTED", message: "quota exceeded" });
  await emitFailure(ctx, tree.worker, { code: "AUTH", message: "API key expired" });
  assert.equal(tree.chat.steers.length, 1, "the same episode never steers twice");
  assert.equal(tree.workerInterrupts.length, interruptsAfterFirst, "the same episode never re-interrupts");
  assert.equal(tree.cancels.length, cancelsAfterFirst);

  // The window lapses with no successful request in between: the next failure's
  // prune drops the record, and dropping it must re-arm the root.
  state.providerHealth.get("openai-codex").cooldownUntil = Date.now() - 1;
  assert.equal(
    await emitFailure(ctx, tree.worker, {
      code: "TRANSPORT",
      message: TRANSPORT_FETCH_FAILED,
    }),
    undefined
  );
  assert.equal(state.conversationExhaustion.has("episode-root-0"), false);
  assert.equal(
    state.agents.get("episode-root-0")._exhaustionSteered,
    false,
    "dropping the record re-arms the root"
  );
  assert.equal(tree.chat.steers.length, 1, "dropping a record must not steer on its own");
  assert.equal(tree.workerInterrupts.length, interruptsAfterFirst);
  assert.equal(tree.cancels.length, cancelsAfterFirst);

  // Episode 2: a new definitive failure steers and interrupts exactly once again.
  await emitFailure(ctx, tree.worker, {
    code: "QUOTA_EXHAUSTED",
    message: "You have hit your ChatGPT usage limit (plus plan)",
  });
  assert.equal(tree.chat.steers.length, 2, "a new episode is reported once");
  assert.equal(tree.workerInterrupts.length, interruptsAfterFirst + 1);
  assert.equal(tree.cancels.length, cancelsAfterFirst + 1);
});

test("71. A model-family block counts toward the safety net, and a generic 503 stays a server failure", async () => {
  // P2.2: the family window is not decoration: it counts consecutive failures,
  // stops the chat with the temporary-unavailability text, and never claims quota.
  const registry = new AgentRegistry();
  const ctx = createMockCtx({ agents: registry });
  apply(ctx, { maxConsecutiveProviderFailures: 2 });
  const state = getEnforcementState(ctx);
  const tree = await createChatTree(ctx, registry, "family-root-0", "family-worker-a");
  await requestRoute(ctx, tree.worker);

  const spy = nativeRetrySpy();
  assert.deepEqual(
    await emitFailure(ctx, tree.worker, { code: "SERVER", message: AGY_FAMILY_BLOCK }, { next: spy.next }),
    { kind: "native-retry" }
  );
  assert.equal(state.conversationExhaustion.size, 0);
  assert.equal(tree.chat.steers.length, 0);

  const second = await emitFailure(
    ctx,
    tree.worker,
    { code: "SERVER", message: AGY_FAMILY_BLOCK },
    { next: spy.next }
  );
  assert.equal(second, undefined, "the configured limit stops a permanent family block");
  const record = state.conversationExhaustion.get("family-root-0");
  assert.equal(record.cause, "family_unavailable");
  assert.equal(record.attempts, 2);
  assert.match(record.reason, /temporarily blocked/i);
  assert.match(record.reason, /not a quota/i);
  assert.doesNotMatch(record.reason, /out of quota|quota exceeded|quota exhausted/i);
  assert.equal(tree.chat.steers.length, 1);
  assert.equal(tree.chat.steers[0].source.cause, "family_unavailable");
  assert.equal(
    tree.chat.steers[0].content[0].text.startsWith(
      "[DSH Delegation Enforcement] ALL_WORKER_PROVIDERS_EXHAUSTED: "
    ),
    true
  );

  // A generic "temporarily unavailable" 5xx is a plain server failure.
  const plain = await createChatTree(ctx, registry, "family-plain-root-0", "family-plain-worker-a");
  await requestRoute(ctx, plain.worker);
  const familyNoticesBefore = state.providerNotices.filter(
    (notice) => notice.cause === "family_unavailable"
  ).length;
  const plainSpy = nativeRetrySpy();
  assert.deepEqual(
    await emitFailure(
      ctx,
      plain.worker,
      { code: "SERVER", message: "503: temporarily unavailable" },
      { next: plainSpy.next }
    ),
    { kind: "native-retry" }
  );
  assert.equal(state.providerFailures.at(-1).cause, "server");
  assert.equal(
    state.providerNotices.filter((notice) => notice.cause === "family_unavailable").length,
    familyNoticesBefore,
    "only a real model-family block records a family notice"
  );
});

test("72. A definitive cooldown honors the announced reset instant", async () => {
  // P2.3: a plan quota that resets in hours must not reopen after 10 minutes.
  const registry = new AgentRegistry();
  const ctx = createMockCtx({ agents: registry });
  apply(ctx);
  const state = getEnforcementState(ctx);
  const tree = await createChatTree(ctx, registry, "reset-root-0", "reset-worker-a");
  const other = await createChatTree(ctx, registry, "reset-other-root-0", "reset-other-worker-a");
  await requestRoute(ctx, tree.worker);
  await requestRoute(ctx, other.worker);

  const resetIso = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
  const resetAt = Date.parse(resetIso);
  await emitFailure(ctx, tree.worker, {
    code: "QUOTA_EXHAUSTED",
    message: `You have hit your ChatGPT usage limit (plus plan); resets ${resetIso}`,
  });
  const health = state.providerHealth.get("openai-codex");
  assert.equal(health.status, "cooldown");
  assert.ok(
    health.cooldownUntil >= resetAt - 50,
    `the cooldown must reach the announced reset instant, got ${health.cooldownUntil - resetAt} ms short`
  );
  assert.ok(
    health.cooldownUntil <= resetAt + 1_000,
    `the cooldown must not overshoot the announced instant, got ${health.cooldownUntil - resetAt} ms over`
  );

  // Another conversation's traffic neither shortens nor clears that window.
  assert.equal((await requestRoute(ctx, other.worker)).provider, "openai-codex");
  await emitFailure(ctx, other.worker, {
    code: "TRANSPORT",
    message: TRANSPORT_FETCH_FAILED,
  });
  assert.ok(health.cooldownUntil >= resetAt - 50);
  assert.equal(state.conversationExhaustion.has("reset-root-0"), true);
});

test("73. Failure heuristics never invent a definitive cause", () => {
  // P2.4/P2.5: textual quota only with a plan/usage/quota token, status-shaped
  // 401/402 only, and credentials only in an invalid/expired/rejected context.
  const classify = (failure) => enforcement.classifyProviderFailure(failure);

  assert.equal(
    classify({ code: "RATE_LIMIT", message: "You have hit your rate limit" }).cause,
    "rate_limit"
  );
  assert.equal(
    classify({ code: "INVALID_REQUEST", message: "You have hit your concurrency limit" }).cause,
    "concurrency"
  );
  assert.equal(
    classify({ code: "TRANSPORT", message: "credential refresh failed: timeout" }).cause,
    "timeout"
  );
  const quotaText = classify({
    message: "You exceeded your current quota, please check your plan and billing details",
  });
  assert.equal(quotaText.cause, "quota");
  assert.equal(quotaText.definitive, true);
  assert.equal(
    classify({ code: "RATE_LIMIT", message: "retry after 401ms" }).cause,
    "rate_limit"
  );
  assert.equal(
    classify({ code: "RATE_LIMIT", message: "retry after 4011 ms" }).cause,
    "rate_limit"
  );
  assert.equal(
    classify({ code: "TRANSPORT", message: "retry after 402 ms" }).cause,
    "transport",
    "a retry hint with 402 must not become a billing wall"
  );
  assert.equal(
    classify({ message: "You have hit your usage limit: 20 requests per minute" }).cause,
    "rate_limit",
    "a per-minute usage limit is not a plan quota"
  );
  assert.equal(classify({ message: "402: Payment Required" }).cause, "billing");
  assert.equal(classify({ message: "grep matched 402 lines" }).cause, "unknown");

  // The six real transcript strings keep their classification.
  assert.equal(classify({ code: "TRANSPORT", message: "fetch failed" }).cause, "transport");
  assert.equal(classify({ code: "SERVER", message: "agy stream terminated prematurely" }).cause, "server");
  assert.equal(classify({ code: "SERVER", message: AGY_FAMILY_BLOCK }).cause, "family_unavailable");
  assert.equal(classify({ code: "INVALID_REQUEST", message: DEEPSEEK_CONCURRENCY_11_10 }).cause, "concurrency");
  assert.equal(classify({ code: "INSUFFICIENT_BALANCE", message: "Insufficient balance" }).cause, "billing");
  assert.equal(
    classify({ message: "You have hit your ChatGPT usage limit (plus plan)" }).cause,
    "quota"
  );
  assert.equal(
    classify({ message: "401: API key expired after 502 days" }).cause,
    "credential"
  );
});

test("74. An unresolvable lineage records the stop without steering or interrupting another chat", async () => {
  // P2.6: when the origin root cannot be identified, the stop is recorded and
  // nothing else in the process is steered, interrupted or cancelled.
  const registry = new AgentRegistry();
  const ctx = createMockCtx({ agents: registry });
  apply(ctx);
  const state = getEnforcementState(ctx);
  const chatA = await createChatTree(ctx, registry, "lineage-a-root", "lineage-a-worker");
  const chatB = makeSpyRoot("lineage-b-root");
  registry.register(chatB.root);
  await ctx.emit("agent/created", { agent: chatB.root });

  const orphan = createWorkerAgent("lineage-orphan-worker", 2);
  registry.register(orphan);
  await ctx.emit("agent/created", { agent: orphan });
  await requestRoute(ctx, orphan);

  const outcome = await emitFailure(ctx, orphan, {
    code: "QUOTA_EXHAUSTED",
    message: "You have hit your ChatGPT usage limit (plus plan)",
  });
  assert.equal(outcome, undefined);
  assert.equal(
    state.conversationExhaustion.has("lineage-orphan-worker"),
    true,
    "the record is created for the failing agent"
  );
  assert.equal(chatA.chat.steers.length, 0, "no unrelated root may be steered");
  assert.equal(chatB.steers.length, 0, "no unrelated root may be steered");
  assert.equal(state.steers.length, 0);
  assert.equal(chatA.workerInterrupts.length, 0, "no unrelated worker may be interrupted");
  assert.equal(chatA.cancels.length, 0, "no unrelated worker may be cancelled");
  assert.equal(chatA.chat.interrupts.length + chatB.interrupts.length, 0);
  assert.equal(
    state.exhaustionEvents.at(-1).skipped,
    "lineage_unresolved",
    "the skipped steer is recorded for diagnosis"
  );
});

test("75. The safety-net stop holds the delegation gate closed for its window", async () => {
  // P2.7: the sixth retryable failure does not cool the provider, so the record
  // needs its own short hold or the very next call would be allowed again.
  const registry = new AgentRegistry();
  const ctx = createMockCtx({ agents: registry });
  apply(ctx);
  const state = getEnforcementState(ctx);
  const tree = await createChatTree(ctx, registry, "hold-root-0", "hold-worker-a");
  await requestRoute(ctx, tree.worker);

  const spy = nativeRetrySpy();
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    assert.deepEqual(
      await emitFailure(
        ctx,
        tree.worker,
        { code: "TRANSPORT", message: TRANSPORT_FETCH_FAILED },
        { next: spy.next }
      ),
      { kind: "native-retry" }
    );
  }
  assert.equal(
    await emitFailure(
      ctx,
      tree.worker,
      { code: "TRANSPORT", message: TRANSPORT_FETCH_FAILED },
      { next: spy.next }
    ),
    undefined
  );
  const record = state.conversationExhaustion.get("hold-root-0");
  const holdWindowMs = record.holdUntil - Date.now();
  assert.ok(
    holdWindowMs >= 14_000 && holdWindowMs <= 15_500,
    `the safety-net stop holds for the announced ~15 s window, got ${holdWindowMs} ms`
  );
  assert.equal(
    state.providerHealth.get("openai-codex").status,
    "available",
    "the provider stays available, so a route exists and only the hold denies"
  );
  await assert.rejects(
    () => requestRoute(ctx, tree.worker),
    (error) =>
      error?.code === "ALL_WORKER_PROVIDERS_EXHAUSTED" &&
      /consecutive attempts/i.test(error.message)
  );
  declareWorkfronts(tree.chat.root, 1, ["hold_front"]);
  let denyNextCalls = 0;
  const blocked = await ctx.emit(
    "tools/pre-execute",
    {
      agent: tree.chat.root,
      name: "subagent",
      arguments: {
        description: "hold",
        prompt: delegatedBrief("DELIVER", 1, "hold_front"),
      },
    },
    async () => {
      denyNextCalls += 1;
      return { kind: "allow" };
    }
  );
  assert.equal(blocked.kind, "deny", "the stop holds even while a route is selectable");
  assert.equal(denyNextCalls, 0, "a held delegation never reaches next()");
  assert.equal(state.conversationExhaustion.has("hold-root-0"), true);

  // Once the hold expires, normal recovery applies: the next gate call prunes the
  // record and allows delegation again.
  record.holdUntil = Date.now() - 1;
  declareWorkfronts(tree.chat.root, 2, ["hold_front_ok"]);
  let allowNextCalls = 0;
  const allowed = await ctx.emit(
    "tools/pre-execute",
    {
      agent: tree.chat.root,
      name: "subagent",
      arguments: {
        description: "ok",
        prompt: delegatedBrief("DELIVER", 1, "hold_front_ok"),
      },
    },
    async () => {
      allowNextCalls += 1;
      return { kind: "allow" };
    }
  );
  assert.equal(allowed.kind, "allow");
  assert.equal(allowNextCalls, 1, "the released delegation reaches next() exactly once");
  assert.equal(
    state.conversationExhaustion.has("hold-root-0"),
    false,
    "the expired hold releases the record"
  );
  assert.equal((await requestRoute(ctx, tree.worker)).provider, "openai-codex");
});

test("76. A later definitive failure never shortens another conversation's reset window", async () => {
  // Round 3 P2: recordHealthFailure used to overwrite cooldownUntil, so a 600 s
  // credential wall in chat B shrank chat A's 2 h quota window.
  const registry = new AgentRegistry();
  const ctx = createMockCtx({ agents: registry });
  apply(ctx);
  const state = getEnforcementState(ctx);
  const chatA = await createChatTree(ctx, registry, "shrink-a-root", "shrink-a-worker");
  const chatB = await createChatTree(ctx, registry, "shrink-b-root", "shrink-b-worker");
  await requestRoute(ctx, chatA.worker);
  await requestRoute(ctx, chatB.worker);

  const resetIso = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
  const resetAt = Date.parse(resetIso);
  await emitFailure(ctx, chatA.worker, {
    code: "QUOTA_EXHAUSTED",
    message: `You have hit your ChatGPT usage limit (plus plan); resets ${resetIso}`,
  });
  const health = state.providerHealth.get("openai-codex");
  assert.equal(health.status, "cooldown");
  const aWindow = health.cooldownUntil;
  assert.ok(aWindow >= resetAt - 50, "A's window reaches its announced reset");

  // B is served by the fallback route and hits a definitive failure with no
  // announced reset: its 600 s window must not overwrite A's 2 h window.
  const outcome = await emitFailure(ctx, chatB.worker, {
    code: "AUTH",
    message: "API key expired",
  });
  assert.equal(outcome, undefined, "B stops on its own credential failure");
  assert.equal(health.cooldownUntil, aWindow, "the furthest window is preserved");
  assert.equal(state.conversationExhaustion.get("shrink-b-root").cause, "credential");
  assert.equal(
    state.conversationExhaustion.has("shrink-a-root"),
    true,
    "A's definitive record survives B's shorter wall"
  );
  await assert.rejects(
    () => requestRoute(ctx, chatA.worker),
    (error) =>
      error?.code === "ALL_WORKER_PROVIDERS_EXHAUSTED" && /quota/i.test(error.message)
  );
});

test("77. A temporary family block rotates to a healthy route instead of stopping the chat", async () => {
  // Round 3 addendum P2: the family branch must try another configured route
  // before it stops the conversation, exactly like the definitive/retryable ones.
  const registry = new AgentRegistry();
  const ctx = createMockCtx({ agents: registry });
  apply(ctx, {
    workerProviders: [
      { provider: "route-a", model: "model-a", reasoningEffort: "max" },
      { provider: "route-b", model: "model-b", reasoningEffort: "max" },
    ],
    maxConsecutiveProviderFailures: 1,
  });
  const state = getEnforcementState(ctx);
  const tree = await createChatTree(ctx, registry, "family-rotate-root-0", "family-rotate-worker-a");
  assert.equal((await requestRoute(ctx, tree.worker)).provider, "route-a");

  const outcome = await emitFailure(
    ctx,
    tree.worker,
    { code: "SERVER", message: AGY_FAMILY_BLOCK },
    { provider: "route-a" }
  );
  assert.deepEqual(outcome, { kind: "retry" }, "a healthy route takes over");
  assert.equal(state.rotations.length, 1);
  assert.equal(state.rotations[0].fromProvider, "route-a");
  assert.equal(state.rotations[0].toProvider, "route-b");
  assert.equal(state.conversationExhaustion.size, 0, "a temporary block never registers exhaustion");
  assert.equal(tree.chat.steers.length, 0);
  assert.equal(tree.workerInterrupts.length, 0);
  assert.equal(state.providerHealth.get("route-a").status, "available");
  assert.equal(state.providerHealth.get("route-b").status, "available");

  const rerouted = await requestRoute(ctx, tree.worker);
  assert.equal(rerouted.provider, "route-b");
  assert.equal(rerouted.model, "model-b");
});

test("78. A safety-net hold also gates send_message, and only the hold does", async () => {
  // Round 3 addendum P3.1: inside the announced stop window the Brain must not
  // reactivate an interrupted child through send_message.
  const registry = new AgentRegistry();
  const ctx = createMockCtx({ agents: registry });
  apply(ctx);
  const state = getEnforcementState(ctx);
  const tree = await createChatTree(ctx, registry, "send-hold-root-0", "send-hold-worker-a");
  await requestRoute(ctx, tree.worker);

  const spy = nativeRetrySpy();
  for (let attempt = 1; attempt <= 6; attempt += 1) {
    await emitFailure(
      ctx,
      tree.worker,
      { code: "TRANSPORT", message: TRANSPORT_FETCH_FAILED },
      { next: spy.next }
    );
  }
  assert.equal(state.conversationExhaustion.has("send-hold-root-0"), true);

  let denyNextCalls = 0;
  const blockedSend = await ctx.emit(
    "tools/pre-execute",
    {
      agent: tree.chat.root,
      name: "send_message",
      arguments: { agent_id: "send-hold-worker-a", message: "keep going" },
    },
    async () => {
      denyNextCalls += 1;
      return { kind: "allow" };
    }
  );
  assert.equal(blockedSend.kind, "deny", "a hold stops child reactivation");
  assert.equal(blockedSend.info.code, "ALL_WORKER_PROVIDERS_EXHAUSTED");
  assert.equal(denyNextCalls, 0);

  // Once the hold expires, send_message is allowed again.
  state.conversationExhaustion.get("send-hold-root-0").holdUntil = Date.now() - 1;
  let allowNextCalls = 0;
  const allowedSend = await ctx.emit(
    "tools/pre-execute",
    {
      agent: tree.chat.root,
      name: "send_message",
      arguments: { agent_id: "send-hold-worker-a", message: "keep going" },
    },
    async () => {
      allowNextCalls += 1;
      return { kind: "allow" };
    }
  );
  assert.equal(allowedSend.kind, "allow");
  assert.equal(allowNextCalls, 1);

  // A definitive exhaustion record is NOT a send_message gate: the hold is the
  // only new reason a message is refused.
  const quotaTree = await createChatTree(ctx, registry, "send-quota-root-0", "send-quota-worker-a");
  await requestRoute(ctx, quotaTree.worker);
  await emitFailure(ctx, quotaTree.worker, {
    code: "QUOTA_EXHAUSTED",
    message: "You have hit your ChatGPT usage limit (plus plan)",
  });
  let quotaSendNextCalls = 0;
  const quotaSend = await ctx.emit(
    "tools/pre-execute",
    {
      agent: quotaTree.chat.root,
      name: "send_message",
      arguments: { agent_id: "send-quota-worker-a", message: "status?" },
    },
    async () => {
      quotaSendNextCalls += 1;
      return { kind: "allow" };
    }
  );
  assert.equal(quotaSend.kind, "allow", "a quota wall does not gate send_message");
  assert.equal(quotaSendNextCalls, 1);
});

test("79. Family needs a temporary context, per-interval limits are not plan quotas, and an elapsed reset is never announced", async () => {
  const classify = (failure) => enforcement.classifyProviderFailure(failure);

  // A permanent model-family complaint is not a temporary block.
  assert.equal(
    classify({ code: "INVALID_REQUEST", message: "unsupported model family" }).cause,
    "unknown"
  );
  assert.equal(
    classify({ code: "SERVER", message: AGY_FAMILY_BLOCK }).cause,
    "family_unavailable"
  );

  // Per-minute/per-hour windows are capacity, not an exhausted plan quota.
  assert.equal(
    classify({ message: "You have hit your usage limit: 20 requests per minute" }).cause,
    "rate_limit"
  );
  assert.equal(
    classify({ message: "usage limit exceeded: 100 requests/hour" }).cause,
    "rate_limit"
  );
  assert.equal(classify({ message: "monthly usage limit reached" }).cause, "quota");

  // An elapsed reset is still parsed, but the runtime never announces it.
  const pastIso = new Date(Date.now() - 60_000).toISOString();
  assert.equal(
    classify({ code: "QUOTA_EXHAUSTED", message: `quota exhausted; resets ${pastIso}` }).resetAt,
    pastIso
  );
  const registry = new AgentRegistry();
  const ctx = createMockCtx({ agents: registry });
  apply(ctx);
  const state = getEnforcementState(ctx);
  const tree = await createChatTree(ctx, registry, "past-reset-root-0", "past-reset-worker-a");
  await requestRoute(ctx, tree.worker);
  await emitFailure(ctx, tree.worker, {
    code: "QUOTA_EXHAUSTED",
    message: `quota exhausted; resets ${pastIso}`,
  });
  const record = state.conversationExhaustion.get("past-reset-root-0");
  assert.equal(record.resetAt, null, "an elapsed instant is not stored as a reset time");
  assert.doesNotMatch(record.reason, /resets at/);
  assert.equal(record.reason.includes(pastIso), false);
});

test("80. Depth-1 directives split into terminal depth-2 fronts and terminal briefs get no footer", async () => {
  const buildFooter = enforcement.buildChildPromptDelegationFooter;
  const buildDirective = enforcement.buildRecursiveDivisionDirective;
  assert.equal(typeof buildFooter, "function");
  assert.equal(typeof buildDirective, "function");
  const footerCount = (text) =>
    (String(text).match(/\[WORKFLOWS DELEGATION GUIDANCE/g) ?? []).length;

  // A depth=1 coordinator sends only terminal executor briefs at depth=2.
  const coordinatorChooses = buildFooter("DELIVER", 1, 2, "coordinator");
  assert.match(
    coordinatorChooses,
    /\[WORKFLOWS DELEGATION GUIDANCE — DEPTH=1\/2 ROLE=coordinator\]/
  );
  assert.match(coordinatorChooses, /Parallel delegation is mandatory whenever your assigned scope is parallelizable/);
  assert.match(coordinatorChooses, /at most 3 parallel fronts per stage/);
  assert.match(coordinatorChooses, /mode=DELIVER depth=2/);
  assert.match(coordinatorChooses, /^\s+role=executor$/m);
  assert.match(coordinatorChooses, /terminal depth=2/);
  assert.match(coordinatorChooses, /2-3 children per depth=1 coordinator/);
  assert.doesNotMatch(coordinatorChooses, /role=coordinator\|executor/);

  const coordinatorTerminates = buildFooter("DELIVER", 2, 2, "coordinator");
  assert.equal(coordinatorTerminates, "", "a terminal depth-2 brief gets no recursive footer");

  // Reviewers preserve their role in terminal depth=2 children.
  const reviewerChooses = buildFooter("DELIVER", 1, 2, "reviewer");
  assert.match(
    reviewerChooses,
    /\[WORKFLOWS DELEGATION GUIDANCE — DEPTH=1\/2 ROLE=reviewer\]/
  );
  assert.match(reviewerChooses, /^\s+role=reviewer$/m);
  assert.match(reviewerChooses, /Reviewer children stay role=reviewer/);
  assert.match(reviewerChooses, /depth=2 is terminal/);
  assert.match(reviewerChooses, /bounded contract or slice/);
  assert.doesNotMatch(reviewerChooses, /role=executor/);

  const reviewerTerminates = buildFooter("DELIVER", 2, 2, "reviewer");
  assert.equal(reviewerTerminates, "", "terminal reviewers get no recursive footer");

  // The directive uses the same terminal-depth and 2-3-front contract.
  const coordinatorAtOne = buildDirective(1, 2, "coordinator");
  assert.match(coordinatorAtOne, /VALUE-BASED DELEGATION GUIDANCE:/);
  assert.match(coordinatorAtOne, /depth=1 coordinator must split any parallelizable scope into 2-3 terminal depth=2 role=executor children/);
  assert.match(coordinatorAtOne, /at most 3 parallel fronts per stage/);
  assert.match(coordinatorAtOne, /genuinely indivisible in any way/);
  assert.match(coordinatorAtOne, /open new parallel depth=2 fronts/);
  assert.match(coordinatorAtOne, /Merge small or overlapping work into one front/);
  assert.match(coordinatorAtOne, /depth=2 is terminal/);

  const coordinatorAtTwo = buildDirective(2, 2, "coordinator");
  assert.match(coordinatorAtTwo, /depth=2 is terminal/);
  assert.doesNotMatch(coordinatorAtTwo, /role=executor children per stage/);

  const reviewerAtOne = buildDirective(1, 2, "reviewer");
  assert.match(reviewerAtOne, /depth=1 reviewer must split any parallelizable audit scope into 2-3 terminal depth=2 role=reviewer children/);
  assert.match(reviewerAtOne, /genuinely distinct audit fronts/);
  assert.match(reviewerAtOne, /depth=2 reviewers stay read-only/);
  assert.match(reviewerAtOne, /Parallel delegation is mandatory/);
  assert.match(reviewerAtOne, /no cumulative creation limit/);

  // 4. the appended footer is still recognized and stripped, so a forwarded
  // brief never accumulates a second guidance block at depth=1 or depth=2.
  // PLANNING cannot dispatch (the runtime denies it before any footer append),
  // so its strip recognizability is pinned structurally: every mode yields one
  // recognized header block whose only mode-dependent byte is the mode= line
  // the strip rebuild compares against.
  for (const role of ["coordinator", "reviewer"]) {
    for (const childDepth of [1]) {
      const variants = WORKFLOWS_MODES.map((mode) => buildFooter(mode, childDepth, 2, role));
      for (const variant of variants) {
        assert.match(
          variant,
          new RegExp(
            `^\\[WORKFLOWS DELEGATION GUIDANCE — DEPTH=${childDepth}/2 ROLE=${role}\\]`
          ),
          "the strip recognizer must accept every mode footer"
        );
        assert.equal(footerCount(variant), 1, "one recognized header block per footer");
      }
      assert.equal(
        new Set(
          variants.map((variant) => variant.replace(/^ {3}mode=.* depth=\d+$/m, ""))
        ).size,
        1,
        "only the recommended mode= line varies across WORKFLOWS_MODES"
      );
      assert.equal(
        new Set(variants).size,
        WORKFLOWS_MODES.length,
        "each mode rebuilds its own exact footer"
      );
    }
  }

  const rootFor = (mode) => ({
    id: `depth-choice-root-${mode}`,
    depth: 0,
    session: {
      header: { id: `depth-choice-root-${mode}`, delegationDepth: 0, origin: "user" },
      messages: [{ role: "user", content: `$workflows mode=${mode}\nAssign bounded work.` }],
    },
    steer() {},
  });

  for (const mode of WORKFLOWS_MODES) {
    const ctx = createMockCtx();
    apply(ctx);
    const root = rootFor(mode);
    await ctx.emit("agent/created", { agent: root });
    await ctx.emit("agent/pre-step", { agent: root, step: 0 });

    for (const role of ["coordinator", "reviewer"]) {
      const body =
        role === "reviewer"
          ? "Audit the assigned bounded contract."
          : "Handle the assigned bounded front.";
      const appended = buildFooter(mode, 1, 2, role);
      assert.notEqual(appended, "", `${mode}/${role}: a depth=2 dispatch carries guidance`);
      assert.match(
        appended,
        new RegExp(`^\\[WORKFLOWS DELEGATION GUIDANCE — DEPTH=1/2 ROLE=${role}\\]`)
      );
      const brief = `mode=${mode} depth=1\nfront=depth_two_${role}\nrole=${role}\n${body}`;
      const exec = {
        agent: root,
        name: "subagent",
        arguments: { prompt: `${brief}\n\n${appended}` },
      };
      const decision = await ctx.emit("tools/pre-execute", exec, async () => ({
        kind: "allow",
      }));
      if (mode === "PLANNING") {
        assert.equal(
          decision.kind,
          "deny",
          "PLANNING never dispatches, so only the builder contract can be checked"
        );
        continue;
      }
      assert.equal(decision.kind, "allow", `${mode}/${role}: the brief is admissible`);
      assert.equal(
        footerCount(exec.arguments.prompt),
        1,
        `${mode}/${role}: an appended depth=1 footer is stripped, never doubled`
      );
      assert.ok(
        exec.arguments.prompt.endsWith(appended),
        `${mode}/${role}: the recognized depth=1 footer is preserved verbatim`
      );
    }

    if (mode === "PLANNING") continue;

    // Positive control: a bare brief really does receive the appended footer, so
    // the single-footer assertions above are not vacuous.
    const bareExec = {
      agent: root,
      name: "subagent",
      arguments: {
        prompt: `mode=${mode} depth=1\nfront=depth_two_bare\nrole=coordinator\nHandle the assigned bounded front.`,
      },
    };
    const bareDecision = await ctx.emit("tools/pre-execute", bareExec, async () => ({
      kind: "allow",
    }));
    assert.equal(bareDecision.kind, "allow", `${mode}: the bare depth=1 brief is admissible`);
    assert.equal(
      footerCount(bareExec.arguments.prompt),
      1,
      `${mode}: a bare brief receives exactly one depth=1 footer`
    );
    assert.ok(
      bareExec.arguments.prompt.endsWith(buildFooter(mode, 1, 2, "coordinator")),
      `${mode}: the depth=1 append path really runs`
    );

    const parentId = `depth_two_parent_${mode}`;
    const parent = {
      id: parentId,
      depth: 1,
      session: {
        header: { id: parentId, delegationDepth: 1 },
        messages: [{
          role: "user",
          content: `mode=${mode} depth=1\nfront=depth_two_parent\nrole=coordinator\nContinue with the assigned front.`,
        }],
      },
      steer() {},
    };
    await admitWorkerThroughNativeStart(ctx, parent);

    const bareChildExec = {
      agent: parent,
      name: "subagent",
      arguments: {
        prompt: `mode=${mode} depth=2\nfront=terminal_bare\nrole=executor\nComplete the assigned front.`,
      },
    };
    const bareChildDecision = await ctx.emit("tools/pre-execute", bareChildExec, async () => ({
      kind: "allow",
    }));
    assert.equal(
      bareChildDecision.kind,
      "allow",
      `${mode}: the bare terminal depth=2 executor brief is admissible from depth=1`
    );
    assert.equal(
      footerCount(bareChildExec.arguments.prompt),
      0,
      `${mode}: terminal depth=2 receives no recursive footer`
    );
    assert.equal(
      buildFooter(mode, 2, 2, "coordinator"),
      "",
      `${mode}: depth=2 does not receive another delegation footer`
    );

    for (const role of ["executor", "reviewer"]) {
      const body = role === "reviewer" ? "Audit one bounded contract." : "Complete one bounded front.";
      const appended = buildFooter(mode, 2, 2, role);
      assert.equal(appended, "", "terminal briefs receive no recursive footer");
      const brief = `mode=${mode} depth=2\nfront=terminal_${role}\nrole=${role}\n${body}`;
      const exec = {
        agent: parent,
        name: "subagent",
        arguments: { prompt: brief },
      };
      const decision = await ctx.emit("tools/pre-execute", exec, async () => ({
        kind: "allow",
      }));
      assert.equal(decision.kind, "allow", `${mode}/${role}: the terminal brief is admissible`);
      assert.equal(footerCount(exec.arguments.prompt), 0);
      assert.equal(exec.arguments.prompt, brief, "the terminal brief stays unchanged");
    }
  }
});

test("81. A depth-1 executor split is diagnostic; depth 2 is terminal", async () => {
  const ctx = createMockCtx();
  apply(ctx);
  const state = getEnforcementState(ctx);

  const spawnChild = async (parent, childDepth, front) => {
    const exec = {
      agent: parent,
      name: "subagent",
      arguments: {
        prompt: delegatedBrief("DELIVER", childDepth, front, "Role: Executor"),
      },
    };
    let nextCalls = 0;
    const decision = await ctx.emit("tools/pre-execute", exec, async () => {
      nextCalls += 1;
      return { kind: "allow" };
    });
    return { exec, decision, nextCalls };
  };

  // A depth=1 executor reaches a terminal worker and keeps its escape diagnostic.
  for (const parentDepth of [1]) {
    const id = `escape-executor-${parentDepth}`;
    const parent = createWorkerAgent(id, parentDepth, {}, "executor");
    await admitWorkerThroughNativeStart(ctx, parent);
    const parentState = state.agents.get(id);
    assert.equal(parentState.role, "executor", `depth=${parentDepth} stays an executor`);

    const deferred = [];
    await ctx.emit("agent/pre-step", {
      agent: parent,
      step: 0,
      turn: 2,
      deferContext: (text) => deferred.push(text),
    });
    assert.match(
      deferred.join("\n"),
      /Executor \(assigned bounded scope; completes directly unless 2-3 independent subfronts emerge\)/,
      "the executor guidance announces the escape valve instead of forbidding children"
    );
    assert.match(
      deferred.join("\n"),
      /depth=1\/2/,
      "the executor guidance still reports its depth"
    );

    const front = `escape_front_${parentDepth}`;
    const before = {
      advisories: state.advisories.length,
      steers: state.steers.length,
      blocks: state.toolBlocks.length,
      delegations: state.delegations.length,
    };
    const { exec, decision, nextCalls } = await spawnChild(
      parent,
      parentDepth + 1,
      front
    );

    assert.equal(
      decision.kind,
      "allow",
      `an executor at depth=${parentDepth} may delegate a discovered subfront`
    );
    assert.equal(nextCalls, 1, "the call reaches next() instead of being blocked");
    assert.equal(exec.arguments.provider, "openai-codex");
    assert.equal(exec.arguments.model, "gpt-6-luna");
    assert.equal(exec.arguments.reasoning_effort, "max");

    const roleAdvisories = state.advisories
      .slice(before.advisories)
      .filter(
        (advisory) =>
          advisory.code === "ROLE_DELEGATION_DENIED" && advisory.agentId === id
      );
    assert.equal(
      roleAdvisories.length,
      1,
      `depth=${parentDepth} records exactly one ROLE_DELEGATION_DENIED diagnostic`
    );
    assert.match(
      roleAdvisories[0].reason,
      new RegExp(`Role=executor at depth=${parentDepth} delegated a child agent`)
    );
    assert.match(roleAdvisories[0].reason, /only when genuinely independent subfronts emerge/);
    assert.equal(roleAdvisories[0].toolName, "subagent");

    assert.equal(state.steers.length, before.steers, "the escape valve never steers");
    assert.equal(
      state.toolBlocks.slice(before.blocks).some(
        (block) => block.code === "ROLE_DELEGATION_DENIED"
      ),
      false,
      "no hard block is recorded for the escape valve"
    );
    assert.equal(state.violations.length, 0, "no violation is recorded");

    const reservation = state.delegations
      .slice(before.delegations)
      .find(
        (entry) =>
          entry.parentId === id && entry.status === "reserved" && entry.childId === null
      );
    assert.ok(reservation, `depth=${parentDepth} counts one capacity reservation`);
    assert.equal(reservation.frontId, front);
    assert.equal(reservation.admission, "workfront");
    assert.equal(reservation.role, "executor");
    assert.equal(reservation.taskId, parentState.workflowTaskId);
  }

  // The escape valve stops at terminal depth=2.
  const terminal = createWorkerAgent("escape-executor-2", 2, {}, "executor");
  await admitWorkerThroughNativeStart(ctx, terminal);
  assert.equal(state.agents.get(terminal.id).role, "executor");
  const steersBeforeTerminal = state.steers.length;
  const terminalAttempt = await spawnChild(terminal, 3, "escape_front_2");
  assert.equal(terminalAttempt.decision.kind, "deny");
  assert.equal(terminalAttempt.decision.info.code, "DEPTH_LIMIT_REACHED");
  assert.equal(terminalAttempt.nextCalls, 0, "terminal executors never start a child");
  assert.equal(state.steers.length, steersBeforeTerminal);
});

