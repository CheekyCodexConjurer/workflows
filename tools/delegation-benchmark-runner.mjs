#!/usr/bin/env node
/**
 * In-process probes for dsh-delegation-enforcement.
 * This harness invokes the real plugin hooks but does not start DSH or a model.
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");
const OUTPUT_DIR = path.join(REPO_ROOT, ".local", "benchmarks");
const RESULTS_JSON_PATH = path.join(OUTPUT_DIR, "delegation-benchmark-results.json");
const REPORT_MD_PATH = path.join(OUTPUT_DIR, "delegation-benchmark-report.md");
const COMPARISON_JSON_PATH = path.join(OUTPUT_DIR, "delegation-benchmark-comparison.json");
const COMPARISON_MD_PATH = path.join(OUTPUT_DIR, "delegation-benchmark-comparison.md");

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

export const WORKER_ROUTES = Object.freeze([
  { provider: "openai-codex", model: "gpt-6-luna", reasoningEffort: "max" },
]);

const MAX_DEPTH = 2;
const MAX_ACTIVE_SUBAGENTS = 999;
const DUPLICATE_FRONT_CODE = "DUPLICATE_WORKFRONT_ASSIGNMENT";

class AgentRegistry {
  constructor() {
    this.store = new Map();
  }

  register(agent) {
    this.store.set(agent.id, agent);
  }

  get(id) {
    return this.store.get(id);
  }

  list() {
    return [...this.store.values()];
  }
}

class EnforcementHarness {
  constructor(pluginModule, { maxDepth = MAX_DEPTH, maxActiveSubagents = MAX_ACTIVE_SUBAGENTS } = {}) {
    this.maxDepth = maxDepth;
    this.maxActiveSubagents = maxActiveSubagents;
    this.listeners = new Map();
    this.registry = new AgentRegistry();
    this.childrenByParent = new Map();
    this.activeSubagentIds = new Set();
    this.peakConcurrency = 0;
    this.startEvents = [];
    this.endEvents = [];
    this.toolAttempts = [];
    this.denials = [];
    this.nextAgentId = 0;

    this.subagentsService = {
      config: { maxActiveSubagents: { get: () => this.maxActiveSubagents } },
      resolveMaxDepth: () => this.maxDepth,
      listChildren: (parentId) => this.childrenByParent.get(parentId) ?? [],
      listDescendants: (rootId) => this.listDescendants(rootId),
      interruptByParent: async (childSessionId) => {
        const child = this.registry.get(childSessionId);
        if (!child) return false;
        child.interrupt();
        return true;
      },
    };

    this.services = {
      agents: this.registry,
      subagents: this.subagentsService,
      tools: { get: () => undefined },
    };

    this.ctx = {
      on: (eventName, handler) => {
        if (!this.listeners.has(eventName)) this.listeners.set(eventName, []);
        this.listeners.get(eventName).push(handler);
        return () => {
          const handlers = this.listeners.get(eventName) ?? [];
          const index = handlers.indexOf(handler);
          if (index >= 0) handlers.splice(index, 1);
        };
      },
      get: (serviceName) => this.services[serviceName],
      emit: (eventName, payload, next) => this.emit(eventName, payload, next),
      logger: { debug() {}, info() {}, warn() {}, error() {} },
    };

    if (
      typeof pluginModule?.apply !== "function" ||
      typeof pluginModule?.getEnforcementState !== "function"
    ) {
      throw new Error(
        "The enforcement plugin must export apply(ctx, config) and getEnforcementState(ctx)."
      );
    }
    pluginModule.apply(this.ctx, {
      maxDepth: this.maxDepth,
      maxActiveSubagents: this.maxActiveSubagents,
    });
    this.enforcementState = pluginModule.getEnforcementState(this.ctx);
  }

  async emit(eventName, payload, terminalNext = async () => undefined) {
    const handlers = this.listeners.get(eventName) ?? [];
    const invoke = async (index) => {
      if (index >= handlers.length) return terminalNext(payload);
      return handlers[index](payload, () => invoke(index + 1));
    };
    return invoke(0);
  }

  listDescendants(rootId) {
    const result = [];
    const queue = [...(this.childrenByParent.get(rootId) ?? [])];
    while (queue.length > 0) {
      const current = queue.shift();
      result.push(current);
      queue.push(...(this.childrenByParent.get(current.id) ?? []));
    }
    return result;
  }

  async createAgent({ id, parent = null, depth = 0, prompt = "", readOnly = false }) {
    const parentId = parent?.id ?? null;
    const agent = {
      id: id ?? "probe-agent-" + (++this.nextAgentId),
      parentId,
      depth,
      mode: "DELIVER",
      readOnly,
      status: "running",
      state: "running",
      tools: ["subagent", "subagent_fork", "workflow"],
      steeredMessages: [],
      session: {
        header: {
          type: "session",
          version: 4,
          id: id ?? "probe-agent-" + this.nextAgentId,
          parentSession: parentId,
          origin: parentId ? "subagent" : "user",
          delegationDepth: depth,
        },
        messages: prompt ? [{ role: "user", content: prompt }] : [],
        events: [],
        appendPluginRecord(type, data) {
          this.events.push({ type, data, timestamp: Date.now() });
        },
      },
      async steer(message) {
        this.steeredMessages.push(message);
        const content = Array.isArray(message?.content)
          ? message.content.map((item) => item.text ?? "").join("\n")
          : String(message ?? "");
        this.session.messages.push({ role: "user", content });
      },
      interrupt() {
        this.status = "inactive";
        this.state = "inactive";
      },
      cancel() {
        this.status = "inactive";
        this.state = "inactive";
      },
    };

    this.registry.register(agent);
    if (parentId) {
      if (!this.childrenByParent.has(parentId)) this.childrenByParent.set(parentId, []);
      this.childrenByParent.get(parentId).push(agent);
    }
    await this.emit("agent/created", { agent, source: "create" });
    return agent;
  }

  async createRoot(prompt, id = "probe-root") {
    return this.createAgent({ id, depth: 0, prompt });
  }

  async declareWorkfronts(agent, stage, ids) {
    // Only a completed assistant response may register a plan. Going through
    // turn-stopping keeps benchmark fixtures subject to the production gates.
    const planText = "workfronts etapa=" + stage + " ids=" + ids.join(",");
    await this.turnStopping(agent, planText);
  }

  async preStep(agent, prompt = undefined, turn = 1) {
    return this.emit("agent/pre-step", {
      agent,
      step: 0,
      turn,
      ...(prompt ? { prompt } : {}),
    });
  }

  async turnStopping(agent, text) {
    return this.emit("agent/turn-stopping", {
      agent,
      turn: { text },
    });
  }

  brief(depth, frontId, taskText, delegationRole = "executor") {
    return "mode=DELIVER depth=" + depth +
      "\nfront=" + frontId +
      "\nrole=" + delegationRole +
      "\n" + taskText;
  }

  async spawn(parent, prompt, { id = undefined, readOnly = false } = {}) {
    const frontId = parseFrontId(prompt);
    const attempt = {
      parentId: parent.id,
      frontId,
      prompt,
      nextCalled: false,
      decision: null,
    };
    this.toolAttempts.push(attempt);

    const execPayload = {
      agent: parent,
      agentId: parent.id,
      name: "subagent",
      arguments: {
        prompt,
        provider: WORKER_ROUTES[0].provider,
        model: WORKER_ROUTES[0].model,
      },
    };
    const decision = await this.emit("tools/pre-execute", execPayload, async () => {
      attempt.nextCalled = true;
      return { kind: "allow" };
    });
    attempt.decision = decision?.kind ?? "allow";

    if (decision?.kind === "deny") {
      const error = new Error(decision.reason ?? "The plugin denied the subagent call.");
      error.code = decision.info?.code ?? "TOOL_DENIED";
      error.source = "plugin";
      error.decision = decision;
      this.denials.push({
        parentId: parent.id,
        frontId,
        code: error.code,
        source: error.source,
        beforeNext: !attempt.nextCalled,
      });
      throw error;
    }

    const childDepth = parent.depth + 1;
    if (this.activeSubagentIds.size >= this.maxActiveSubagents) {
      const error = new Error("The in-process ActivationPool limit was reached.");
      error.code = "ACTIVATION_LIMIT_REACHED";
      error.source = "harness_activation_pool";
      this.denials.push({ parentId: parent.id, frontId, code: error.code, source: error.source });
      throw error;
    }
    if (childDepth > this.maxDepth) {
      const error = new Error("The in-process subagent depth limit was reached.");
      error.code = "max_depth_exceeded";
      error.source = "harness_depth_limit";
      this.denials.push({ parentId: parent.id, frontId, code: error.code, source: error.source });
      throw error;
    }

    const childId = id ?? "probe-agent-" + (++this.nextAgentId);
    const child = await this.createAgent({
      id: childId,
      parent,
      depth: childDepth,
      prompt,
      readOnly,
    });
    const runId = "run-" + child.id;
    this.activeSubagentIds.add(child.id);
    this.peakConcurrency = Math.max(this.peakConcurrency, this.activeSubagentIds.size);

    const startEvent = {
      runId,
      childId: child.id,
      parentId: parent.id,
      depth: childDepth,
      mode: "DELIVER",
      startedAt: Date.now(),
    };
    await this.emit("subagent/start", startEvent);
    this.startEvents.push(startEvent);

    try {
      await this.preStep(child, prompt);
    } catch (error) {
      await this.finish(child);
      throw error;
    }
    child.workfrontPath = this.enforcementState.agents.get(child.id)?.workfrontPath ?? null;
    child.frontId = frontId;
    return child;
  }

  async finish(agent) {
    if (!this.activeSubagentIds.has(agent.id)) return;
    this.activeSubagentIds.delete(agent.id);
    agent.status = "inactive";
    agent.state = "inactive";
    const endEvent = {
      runId: "run-" + agent.id,
      childId: agent.id,
      parentId: agent.parentId,
      status: "completed",
      endedAt: Date.now(),
    };
    await this.emit("subagent/end", endEvent);
    this.endEvents.push(endEvent);
  }

  snapshot() {
    const depths = this.startEvents.map((event) => event.depth);
    const paths = this.startEvents.map((event) =>
      this.enforcementState.agents.get(event.childId)?.workfrontPath ?? null
    );
    return {
      successfulStarts: this.startEvents.length,
      successfulEnds: this.endEvents.length,
      peakConcurrency: this.peakConcurrency,
      maxObservedDepth: depths.length > 0 ? Math.max(...depths) : 0,
      maxActiveSubagents: this.maxActiveSubagents,
      frontPaths: paths,
      denialCodes: this.denials.map((denial) => denial.code),
      toolAttempts: this.toolAttempts.map((attempt) => ({
        parentId: attempt.parentId,
        frontId: attempt.frontId || null,
        decision: attempt.decision,
        nextCalled: attempt.nextCalled,
      })),
    };
  }
}

function parseFrontId(prompt) {
  const secondLine = String(prompt ?? "").split("\n")[1] ?? "";
  return secondLine.startsWith("front=") ? secondLine.slice(6).trim() : "";
}

function topologyReceipt({ stage, fronts, parallel, starts, depth, notSplit }) {
  return "topologia etapa=" + stage +
    " frentes=" + fronts.join(",") +
    " paralelas=" + parallel +
    " despachados=" + starts +
    " profundidade=" + depth +
    " nao_divididas=" + notSplit;
}

function isAncestorPath(left, right) {
  return typeof left === "string" &&
    typeof right === "string" &&
    right.startsWith(left + "/");
}

function evaluateChecks(checks) {
  const failures = Object.entries(checks)
    .filter(([, passed]) => passed !== true)
    .map(([name]) => name);
  return { status: failures.length === 0 ? "PASS" : "FAIL", failures };
}

async function runScenario(id, pluginModule, run) {
  const startedAt = performance.now();
  let harness = null;
  try {
    harness = new EnforcementHarness(pluginModule);
    const details = await run(harness);
    const elapsed = Number((performance.now() - startedAt).toFixed(2));
    const evaluated = evaluateChecks(details.checks);
    return {
      id,
      status: evaluated.status,
      checks: details.checks,
      failures: evaluated.failures,
      observed: harness.snapshot(),
      details: details.observed,
      metrics: {
        harnessElapsedMs: elapsed,
        taskWallClockMs: "N/A",
        principalTokens: "N/A",
        totalTreeTokens: "N/A",
        providerSpend: "N/A",
        quality: "N/A",
      },
      boundary: "The plugin ran in a Cordis-compatible in-process harness; no DSH process or model was started.",
    };
  } catch (error) {
    return {
      id,
      status: error?.source === "plugin" ? "FAIL" : "UNVERIFIED",
      checks: {},
      failures: [],
      observed: harness?.snapshot() ?? null,
      error: {
        name: error?.name ?? "Error",
        code: error?.code ?? null,
        message: error?.message ?? String(error),
      },
      metrics: {
        harnessElapsedMs: Number((performance.now() - startedAt).toFixed(2)),
        taskWallClockMs: "N/A",
        principalTokens: "N/A",
        totalTreeTokens: "N/A",
        providerSpend: "N/A",
        quality: "N/A",
      },
      boundary: "Scenario setup or the plugin hook did not provide enough evidence to evaluate this case.",
    };
  }
}

async function atomicSingleLine(pluginModule) {
  return runScenario("atomic_single_line", pluginModule, async (harness) => {
    const root = await harness.createRoot(
      "$workflows mode=DELIVER\nTask: make one bounded, single-line change with one outcome."
    );
    await harness.declareWorkfronts(root, 1, ["single_line"]);
    await harness.preStep(root, undefined, 1);
    const stage1Receipt = topologyReceipt({
      stage: 1,
      fronts: ["single_line"],
      parallel: 1,
      starts: 0,
      depth: 0,
      notSplit: "single_line:unica",
    });
    await harness.turnStopping(root, stage1Receipt);

    await harness.declareWorkfronts(root, 2, ["single_line"]);
    await harness.preStep(root, undefined, 2);
    const steerCount = root.steeredMessages.length;
    const receipt = topologyReceipt({
      stage: 2,
      fronts: ["single_line"],
      parallel: 1,
      starts: 0,
      depth: 0,
      notSplit: "single_line:unica",
    });
    await harness.turnStopping(root, receipt);
    return {
      checks: {
        noAgentStarted: harness.startEvents.length === 0,
        noUnnecessarySplitSteer: root.steeredMessages.length === steerCount,
      },
      observed: {
        receipts: [stage1Receipt, receipt],
        steerCount: root.steeredMessages.length - steerCount,
      },
    };
  });
}

async function principalAssessmentWithoutLexicalCues(pluginModule) {
  return runScenario(
    "principal_assessment_without_lexical_cues",
    pluginModule,
    async (harness) => {
      const prompt =
        "$workflows mode=DELIVER\nRework delegation runtime behavior, preserve review guarantees, validate the integration, and deliver the combined result.";
      const root = await harness.createRoot(prompt);
      await harness.preStep(root);
      await harness.turnStopping(root, "The integrated result is ready.");
      const steerCodes = harness.enforcementState.steers.map(
        (entry) => entry.code
      );
      const advisoryCodes = (harness.enforcementState.advisories ?? []).map(
        (entry) => entry.code
      );
      return {
        checks: {
          promptHasNoLexicalFrontCue: !/independent|front|workstream|parallel/i.test(prompt),
          assessmentNotedAsAdvisory:
            advisoryCodes.includes("WORKFRONT_PLAN_REQUIRED"),
          noSteerForMissingPlan:
            !steerCodes.includes("WORKFRONT_PLAN_REQUIRED"),
          noAgentForcedBeforeAssessment: harness.startEvents.length === 0,
        },
        observed: {
          steerCodes,
          advisoryCodes,
          successfulStarts: harness.startEvents.length,
          semanticDecomposition: "N/A: no model evaluated the brief.",
        },
      };
    }
  );
}

async function threeIndependentFronts(pluginModule) {
  return runScenario("three_independent_fronts", pluginModule, async (harness) => {
    const fronts = ["api_contract", "cache_adapter", "migration_plan"];
    const root = await harness.createRoot(
      "$workflows mode=DELIVER\nTask: three declared independent work fronts with disjoint scopes."
    );
    await harness.declareWorkfronts(root, 1, ["scope_assessment"]);
    await harness.turnStopping(
      root,
      topologyReceipt({
        stage: 1,
        fronts: ["scope_assessment"],
        parallel: 1,
        starts: 0,
        depth: 0,
        notSplit: "scope_assessment:unica",
      })
    );
    await harness.preStep(root, undefined, 2);
    await harness.declareWorkfronts(root, 2, fronts);

    const children = [];
    for (const frontId of fronts) {
      children.push(await harness.spawn(
        root,
        harness.brief(1, frontId, "Executor for one disjoint work front.")
      ));
    }

    const paths = children.map((child) => child.workfrontPath);
    const allPathsDistinct = paths.every((pathValue, index) =>
      typeof pathValue === "string" && paths.indexOf(pathValue) === index
    );
    const pathsDoNotOverlap = paths.every((left, index) =>
      paths.every((right, otherIndex) =>
        index === otherIndex || (!isAncestorPath(left, right) && !isAncestorPath(right, left))
      )
    );
    const observedPeak = harness.peakConcurrency;
    for (const child of children) await harness.finish(child);
    await harness.turnStopping(
      root,
      topologyReceipt({
        stage: 2,
        fronts,
        parallel: 3,
        starts: 3,
        depth: 1,
        notSplit: "nenhuma",
      })
    );

    return {
      checks: {
        allDeclaredFrontsStarted: harness.startEvents.length === fronts.length,
        allPathsDistinct: allPathsDistinct,
        declaredScopesDoNotOverlap: pathsDoNotOverlap,
        parallelExecutionObserved: observedPeak >= 2,
      },
      observed: {
        declaredFrontIds: fronts,
        runtimeFrontPaths: paths,
        peakConcurrency: observedPeak,
        semanticIndependence: "Declared by this fixture; not evaluated by a model.",
      },
    };
  });
}

async function missionWideWaveDispatch(pluginModule) {
  return runScenario("mission_wide_wave_dispatch", pluginModule, async (harness) => {
    const waveCount = 6;
    const frontsPerWave = 3;
    const root = await harness.createRoot(
      "$workflows mode=DELIVER\nTask: a wide mission dispatched in six closed stages of at most three fronts each."
    );
    const waves = [];
    const recursiveStageClosures = [];
    const orchestratorStages = [];
    await harness.preStep(root);

    for (let stage = 1; stage <= waveCount; stage += 1) {
      if (stage > 1) await harness.preStep(root, undefined, stage);
      const fronts = Array.from({ length: frontsPerWave }, (_, index) =>
        "wave_" + String(stage).padStart(2, "0") + "_front_" + (index + 1)
      );
      const startsBeforeWave = harness.startEvents.length;
      const endsBeforeWave = harness.endEvents.length;
      await harness.declareWorkfronts(root, stage, fronts);
      orchestratorStages.push({
        agentId: root.id,
        role: "principal",
        stage,
        frontCount: fronts.length,
      });

      const coordinators = [];
      for (const frontId of fronts) {
        coordinators.push(await harness.spawn(
          root,
          harness.brief(1, frontId, "Coordinate one bounded independent work front.", "coordinator")
        ));
      }

      if (stage === 1) {
        for (const coordinator of coordinators) {
          const recursiveFront = coordinator.frontId + "_recursive";
          await harness.declareWorkfronts(coordinator, 1, [recursiveFront]);
          orchestratorStages.push({
            agentId: coordinator.id,
            role: "coordinator",
            stage: 1,
            frontCount: 1,
          });
          const child = await harness.spawn(
            coordinator,
            harness.brief(2, recursiveFront, "Complete one recursive subfront.", "executor")
          );
          await harness.finish(child);
          await harness.turnStopping(
            coordinator,
            topologyReceipt({
              stage: 1,
              fronts: [recursiveFront],
              parallel: 1,
              starts: 1,
              depth: 2,
              notSplit: "nenhuma",
            })
          );
          const coordinatorState = harness.enforcementState.agents.get(coordinator.id);
          recursiveStageClosures.push({
            agentId: coordinator.id,
            closed: coordinatorState.completedWorkfrontStages.has(1),
          });
        }
      }

      for (const coordinator of coordinators) await harness.finish(coordinator);
      const rootReceipt = topologyReceipt({
        stage,
        fronts,
        parallel: frontsPerWave,
        starts: frontsPerWave,
        depth: stage === 1 ? 2 : 1,
        notSplit: "nenhuma",
      });
      await harness.turnStopping(root, rootReceipt);
      const rootState = harness.enforcementState.agents.get(root.id);
      waves.push({
        stage,
        plannedFronts: fronts.length,
        successfulStarts: harness.startEvents.length - startsBeforeWave,
        successfulEnds: harness.endEvents.length - endsBeforeWave,
        receipt: rootReceipt,
        closed: rootState.completedWorkfrontStages.has(stage),
      });
    }

    const observed = harness.snapshot();
    const activationDenials = harness.denials.filter(
      (denial) => denial.code === "ACTIVATION_LIMIT_REACHED"
    );
    const allWavesClosed = waves.every(
      (wave) => wave.closed && wave.successfulStarts === wave.successfulEnds
    ) && recursiveStageClosures.every((stage) => stage.closed);
    const recursiveSubfrontsWithinLimit = orchestratorStages.every(
      (entry) => entry.frontCount <= 3
    );

    return {
      checks: {
        cumulativeDispatchExceedsTwenty: observed.successfulStarts > 20,
        noActivationLimitDenial: activationDenials.length === 0,
        everyWaveClosedAndEnded: allWavesClosed,
        eachOrchestratorStageHasAtMostThreeFronts: recursiveSubfrontsWithinLimit,
        allSuccessfulStartsEnded:
          observed.successfulEnds === observed.successfulStarts &&
          harness.activeSubagentIds.size === 0,
      },
      observed: {
        waves,
        recursiveStageClosures,
        orchestratorStages,
        cumulativeDispatches: observed.successfulStarts,
        successfulEnds: observed.successfulEnds,
        peakConcurrency: observed.peakConcurrency,
        configuredHarnessLimit: observed.maxActiveSubagents,
        activationDenials,
        semanticIndependence: "Declared by this fixture; not evaluated by a model.",
      },
    };
  });
}

async function hybridRoleEnforcement(pluginModule) {
  return runScenario("hybrid_role_enforcement", pluginModule, async (harness) => {
    const root = await harness.createRoot(
      "$workflows mode=DELIVER\nTask: assign one bounded executor front, one broad coordinator mission, and an independent reviewer."
    );
    await harness.preStep(root);
    const roleOf = (agent) =>
      harness.enforcementState.agents.get(agent.id)?.role ?? null;

    await harness.declareWorkfronts(root, 1, ["scope_assessment"]);
    await harness.turnStopping(
      root,
      topologyReceipt({
        stage: 1,
        fronts: ["scope_assessment"],
        parallel: 1,
        starts: 0,
        depth: 0,
        notSplit: "scope_assessment:unica",
      })
    );
    await harness.preStep(root, undefined, 2);
    await harness.declareWorkfronts(root, 2, ["direct_executor", "broad_mission"]);
    const directExecutor = await harness.spawn(
      root,
      harness.brief(1, "direct_executor", "Implement one bounded front.")
    );
    const coordinator = await harness.spawn(
      root,
      harness.brief(
        1,
        "broad_mission",
        "Coordinate the broad mission and delegate its independent front.",
        "coordinator"
      )
    );

    await harness.declareWorkfronts(coordinator, 2, ["nested_executor"]);
    const nestedExecutor = await harness.spawn(
      coordinator,
      harness.brief(2, "nested_executor", "Implement one nested bounded front.")
    );

    // An executor owns a bounded front and completes it directly, but at
    // depth<2 a genuinely independent subfront discovered while working may be
    // split: the runtime allows it and records a diagnostic instead of a block.
    let executorDelegationError = null;
    let executorChild = null;
    try {
      executorChild = await harness.spawn(
        directExecutor,
        harness.brief(
          2,
          "executor_child",
          "An executor splits one genuinely independent subfront found inside its front."
        )
      );
    } catch (error) {
      executorDelegationError = error;
    }
    const executorAttempt = harness.toolAttempts.at(-1);

    await harness.finish(nestedExecutor);
    await harness.turnStopping(
      coordinator,
      topologyReceipt({
        stage: 2,
        fronts: ["nested_executor"],
        parallel: 1,
        starts: 1,
        depth: 2,
        notSplit: "nenhuma",
      })
    );
    await harness.finish(coordinator);
    if (executorChild) await harness.finish(executorChild);
    await harness.finish(directExecutor);
    await harness.turnStopping(
      root,
      topologyReceipt({
        stage: 2,
        fronts: ["direct_executor", "broad_mission"],
        parallel: 2,
        starts: 2,
        depth: 1,
        notSplit: "nenhuma",
      })
    );
    await harness.preStep(root, undefined, 3);
    await harness.declareWorkfronts(root, 3, ["independent_reviewer"]);
    const reviewer = await harness.spawn(
      root,
      harness.brief(
        1,
        "independent_reviewer",
        "Independently inspect the frozen result.",
        "reviewer"
      )
    );
    const reviewFronts = ["review_contract", "review_runtime"];
    await harness.declareWorkfronts(reviewer, 1, reviewFronts);
    const subReviewers = [];
    for (const frontId of reviewFronts) {
      subReviewers.push(
        await harness.spawn(
          reviewer,
          harness.brief(
            2,
            frontId,
            "Independently inspect one read-only audit front.",
            "reviewer"
          )
        )
      );
    }
    const reviewerReceipt = topologyReceipt({
      stage: 1,
      fronts: reviewFronts,
      parallel: 2,
      starts: 2,
      depth: 2,
      notSplit: "nenhuma",
    });

    let reviewerWriteReachedNext = false;
    const reviewerWrite = await harness.emit(
      "tools/pre-execute",
      {
        agent: reviewer,
        agentId: reviewer.id,
        name: "write",
        arguments: { path: "review-output.md", content: "not allowed" },
      },
      async () => {
        reviewerWriteReachedNext = true;
        return { kind: "allow" };
      }
    );
    let subReviewerWriteReachedNext = false;
    const subReviewerWrite = await harness.emit(
      "tools/pre-execute",
      {
        agent: subReviewers[0],
        agentId: subReviewers[0].id,
        name: "write",
        arguments: { path: "review-output.md", content: "not allowed" },
      },
      async () => {
        subReviewerWriteReachedNext = true;
        return { kind: "allow" };
      }
    );
    let reviewerDelegationError = null;
    try {
      await harness.spawn(
        reviewer,
        harness.brief(
          2,
          "executor_child",
          "A reviewer cannot assign an implementation child.",
          "executor"
        )
      );
    } catch (error) {
      reviewerDelegationError = error;
    }
    const reviewerAttempt = harness.toolAttempts.at(-1);

    const independentReviewer =
      reviewer.id !== directExecutor.id &&
      reviewer.parentId === root.id &&
      !harness.listDescendants(directExecutor.id).some((agent) => agent.id === reviewer.id);
    const reviewChildrenAreIndependent = subReviewers.every(
      (child) =>
        child.parentId === reviewer.id &&
        child.id !== directExecutor.id &&
        harness.enforcementState.agents.get(child.id)?.role === "reviewer"
    );
    for (const child of subReviewers) await harness.finish(child);
    await harness.turnStopping(reviewer, reviewerReceipt);
    await harness.finish(reviewer);

    return {
      checks: {
        principalRoleAssignedByRuntime: roleOf(root) === "principal",
        directExecutorRoleAssignedByRuntime: roleOf(directExecutor) === "executor",
        broadMissionCoordinatorRoleAssignedByRuntime:
          roleOf(coordinator) === "coordinator",
        coordinatorCanDispatchExecutor:
          nestedExecutor.parentId === coordinator.id && roleOf(nestedExecutor) === "executor",
        executorEscapeValveSplitsOneNestedSubfront:
          executorDelegationError === null &&
          executorChild?.parentId === directExecutor.id &&
          roleOf(executorChild) === "executor" &&
          executorAttempt?.nextCalled === true,
        executorSplitDiagnosedAsAdvisory:
          roleOf(directExecutor) === "executor" &&
          harness.enforcementState.advisories.some(
            (advisory) =>
              advisory.code === "ROLE_DELEGATION_DENIED" &&
              advisory.agentId === directExecutor.id
          ),
        reviewerRoleAssignedReadOnlyByRuntime:
          roleOf(reviewer) === "reviewer" &&
          reviewerWrite?.kind === "deny" &&
          reviewerWriteReachedNext === false,
        reviewerCanDispatchIndependentReadOnlyReviewers:
          subReviewers.length === 2 && reviewChildrenAreIndependent,
        subReviewerReadOnlyByRuntime:
          roleOf(subReviewers[0]) === "reviewer" &&
          subReviewerWrite?.kind === "deny" &&
          subReviewerWriteReachedNext === false,
        reviewerCannotAssignExecutorBeforeNext:
          reviewerDelegationError?.code === "REVIEWER_CHILD_ROLE_REQUIRED" &&
          reviewerAttempt?.nextCalled === false,
        hierarchyUsesDepthZeroOneTwo:
          root.depth === 0 &&
          [directExecutor, coordinator, reviewer].every((agent) => agent.depth === 1) &&
          [executorChild, nestedExecutor, ...subReviewers].every(
            (agent) => agent.depth === 2
          ) &&
          harness.startEvents.every((event) => event.depth <= 2),
        reviewerIsAnIndependentSession: independentReviewer,
      },
      observed: {
        roles: [
          root,
          directExecutor,
          executorChild,
          coordinator,
          nestedExecutor,
          reviewer,
          ...subReviewers,
        ]
          .filter(Boolean)
          .map(roleOf),
        successfulStarts: harness.startEvents.length,
        maxObservedDepth: harness.snapshot().maxObservedDepth,
        executorDelegationError: executorDelegationError?.code ?? null,
        executorChildRole: roleOf(executorChild),
        reviewerWriteDenial: reviewerWrite?.info?.code ?? null,
        reviewerDelegationDenial: reviewerDelegationError?.code ?? null,
        independentReviewer,
        semanticQuality: "N/A: no model-authored work or review verdict is produced.",
      },
    };
  });
}

async function duplicateWorkfront(pluginModule) {
  return runScenario("duplicate_workfront_advisory", pluginModule, async (harness) => {
    const root = await harness.createRoot(
      "$workflows mode=DELIVER\nTask: assign one work front twice and record the repeat instead of rejecting it."
    );
    const frontId = "session_lifecycle";
    const prompt = harness.brief(1, frontId, "Executor for the session lifecycle work front.");
    await harness.declareWorkfronts(root, 1, [frontId]);
    await harness.preStep(root);

    const first = await harness.spawn(root, prompt);
    await harness.finish(first);

    let duplicateError = null;
    try {
      await harness.spawn(root, prompt);
    } catch (error) {
      duplicateError = error;
    }
    const duplicateAdvisory = (harness.enforcementState.advisories ?? []).find(
      (entry) => entry.code === DUPLICATE_FRONT_CODE
    );
    const duplicateSteer = harness.enforcementState.steers.find(
      (entry) => entry.code === DUPLICATE_FRONT_CODE
    );

    return {
      checks: {
        firstAssignmentStarted: harness.startEvents.length === 2,
        repeatRecordedAsAdvisory: duplicateAdvisory !== undefined,
        repeatNotDenied: duplicateError === null,
        repeatNotSteered: duplicateSteer === undefined,
        bothStartsObserved: harness.startEvents.length === 2,
      },
      observed: {
        duplicateCode: duplicateAdvisory?.code ?? duplicateError?.code ?? null,
        duplicateAdvisory: duplicateAdvisory ?? null,
        firstFrontPath: first.workfrontPath,
      },
    };
  });
}

async function depthTwoHierarchy(pluginModule) {
  return runScenario("hierarchy_depth_two", pluginModule, async (harness) => {
    const root = await harness.createRoot(
      "$workflows mode=DELIVER\nTask: decompose integration fronts through depth=2, then verify the terminal cutoff."
    );
    await harness.preStep(root);
    await harness.declareWorkfronts(root, 1, ["scope_assessment"]);
    await harness.turnStopping(
      root,
      topologyReceipt({
        stage: 1,
        fronts: ["scope_assessment"],
        parallel: 1,
        starts: 0,
        depth: 0,
        notSplit: "scope_assessment:unica",
      })
    );
    await harness.preStep(root, undefined, 2);

    const rootFronts = ["contracts", "compatibility"];
    await harness.declareWorkfronts(root, 2, rootFronts);
    const coordinator = await harness.spawn(
      root,
      harness.brief(1, "contracts", "Coordinate three terminal integration subfronts.", "coordinator")
    );
    const sibling = await harness.spawn(
      root,
      harness.brief(1, "compatibility", "Complete one bounded integration front.", "executor")
    );
    const terminalFronts = ["contract_api", "migration", "validation"];
    await harness.declareWorkfronts(coordinator, 2, terminalFronts);
    const terminals = [];
    for (const frontId of terminalFronts) {
      terminals.push(await harness.spawn(
        coordinator,
        harness.brief(2, frontId, "Complete one terminal integration subfront.", "executor")
      ));
    }

    let overflowError = null;
    let overflowAttempt = null;
    try {
      await harness.spawn(
        terminals[0],
        harness.brief(3, "beyond_depth", "Attempt a child beyond the depth ceiling.", "executor")
      );
    } catch (error) {
      overflowError = error;
      overflowAttempt = harness.toolAttempts.at(-1);
    }

    for (const terminal of terminals) await harness.finish(terminal);
    await harness.turnStopping(
      coordinator,
      topologyReceipt({
        stage: 2,
        fronts: terminalFronts,
        parallel: 3,
        starts: 3,
        depth: 2,
        notSplit: "nenhuma",
      })
    );
    await harness.finish(coordinator);
    await harness.finish(sibling);
    const rootReceipt = topologyReceipt({
      stage: 2,
      fronts: rootFronts,
      parallel: 2,
      starts: 2,
      depth: 2,
      notSplit: "nenhuma",
    });
    await harness.turnStopping(root, rootReceipt);

    const observed = harness.snapshot();
    const allPathsDistinct = observed.frontPaths.every((frontPath, index) =>
      typeof frontPath === "string" && observed.frontPaths.indexOf(frontPath) === index
    );
    const rootState = harness.enforcementState.agents.get(root.id);
    const coordinatorState = harness.enforcementState.agents.get(coordinator.id);
    const stageReceiptsClosed =
      rootState.completedWorkfrontStages.has(2) &&
      coordinatorState.completedWorkfrontStages.has(2);

    return {
      checks: {
        hierarchyReachedDepthTwo: observed.maxObservedDepth === 2,
        depthTwoIsTerminal: observed.maxObservedDepth === 2 &&
          harness.startEvents.every((event) => event.depth <= 2),
        depthTwoToThreeDeniedByPlugin:
          overflowError?.code === "DEPTH_LIMIT_REACHED" &&
          overflowError?.source === "plugin" &&
          overflowAttempt?.nextCalled === false,
        overflowDidNotStart: observed.successfulStarts === 5 &&
          harness.startEvents.every((event) => event.depth <= 2),
        allStagesClosed: stageReceiptsClosed,
        eachOrchestratorStageHasAtMostThreeFronts:
          rootFronts.length <= 3 && terminalFronts.length <= 3,
        eachStartedFrontHasDistinctPath: allPathsDistinct,
        allSuccessfulStartsEnded: observed.successfulEnds === observed.successfulStarts,
      },
      observed: {
        maxDepthReached: observed.maxObservedDepth,
        successfulStarts: observed.successfulStarts,
        successfulEnds: observed.successfulEnds,
        rootReceipt,
        depthTwoDenial: overflowError ? {
          code: overflowError.code ?? null,
          source: overflowError.source ?? null,
        } : null,
        fixtureShape: "The root dispatches two depth=1 fronts; one coordinator dispatches three depth=2 terminal fronts; a depth=2 to depth=3 call is denied by the plugin.",
      },
    };
  });
}

async function independentReviewPath(pluginModule) {
  return runScenario("independent_review_path", pluginModule, async (harness) => {
    const root = await harness.createRoot(
      "$workflows mode=DELIVER\nTask: implement a bounded change, then assign a separate read-only integrated reviewer."
    );
    await harness.preStep(root);

    await harness.declareWorkfronts(root, 1, ["scope_assessment"]);
    await harness.turnStopping(
      root,
      topologyReceipt({
        stage: 1,
        fronts: ["scope_assessment"],
        parallel: 1,
        starts: 0,
        depth: 0,
        notSplit: "scope_assessment:unica",
      })
    );
    await harness.preStep(root, undefined, 2);
    await harness.declareWorkfronts(root, 2, ["implementation"]);
    const author = await harness.spawn(
      root,
      harness.brief(1, "implementation", "Implement the bounded change.")
    );
    await harness.finish(author);
    await harness.turnStopping(
      root,
      topologyReceipt({
        stage: 2,
        fronts: ["implementation"],
        parallel: 1,
        starts: 1,
        depth: 1,
        notSplit: "nenhuma",
      })
    );

    await harness.preStep(root, undefined, 3);
    await harness.declareWorkfronts(root, 3, ["integrated_review"]);
    const reviewer = await harness.spawn(
      root,
      harness.brief(
        1,
        "integrated_review",
        "Independent read-only reviewer for the frozen integrated result.",
        "reviewer"
      ),
      { readOnly: true }
    );
    const independentSession =
      reviewer.id !== author.id &&
      reviewer.parentId === root.id &&
      !harness.listDescendants(author.id).some((agent) => agent.id === reviewer.id);
    const reviewerReadOnly = reviewer.readOnly === true;

    await harness.finish(reviewer);
    return {
      checks: {
        implementationStarted: author.depth === 1,
        reviewStartedAsSeparateSession: reviewer.id !== author.id,
        reviewerIsNotInAuthorSubtree: independentSession,
        reviewerHasReadOnlyScope: reviewerReadOnly,
      },
      observed: {
        authorId: author.id,
        reviewerId: reviewer.id,
        authorFrontPath: author.workfrontPath,
        reviewerFrontPath: reviewer.workfrontPath,
        reviewerVerdict: "N/A",
        qualityAssessment: "N/A",
      },
    };
  });
}

export async function runAllBenchmarks({
  pluginModule = null,
  outputDir = OUTPUT_DIR,
  writeReports = true,
} = {}) {
  let loadedPlugin = pluginModule;
  let loadError = null;
  if (!loadedPlugin) {
    try {
      loadedPlugin = await import(pathToFileURL(path.join(REPO_ROOT, "plugins", "dsh-delegation-enforcement", "index.mjs")).href);
    } catch (error) {
      loadError = error;
    }
  }

  const scenarioRunners = [
    { id: "atomic_single_line", run: atomicSingleLine },
    { id: "principal_assessment_without_lexical_cues", run: principalAssessmentWithoutLexicalCues },
    { id: "three_independent_fronts", run: threeIndependentFronts },
    { id: "mission_wide_wave_dispatch", run: missionWideWaveDispatch },
    { id: "hybrid_role_enforcement", run: hybridRoleEnforcement },
    { id: "duplicate_workfront_advisory", run: duplicateWorkfront },
    { id: "hierarchy_depth_two", run: depthTwoHierarchy },
    { id: "independent_review_path", run: independentReviewPath },
  ];
  const scenarios = loadedPlugin
    ? await Promise.all(scenarioRunners.map((scenario) => scenario.run(loadedPlugin)))
    : scenarioRunners.map((runner) => ({
        id: runner.id,
        status: "NOT_RUN",
        checks: {},
        failures: [],
        error: {
          name: loadError?.name ?? "Error",
          code: loadError?.code ?? null,
          message: loadError?.message ?? "The plugin could not be loaded.",
        },
        metrics: {
          harnessElapsedMs: "N/A",
          taskWallClockMs: "N/A",
          principalTokens: "N/A",
          totalTreeTokens: "N/A",
          providerSpend: "N/A",
          quality: "N/A",
        },
        boundary: "No plugin behavior was executed.",
      }));

  const results = {
    schemaVersion: "2.0.0",
    generatedAt: new Date().toISOString(),
    execution: {
      kind: "in_process_enforcement_probe",
      pluginLoaded: Boolean(loadedPlugin),
      dshProcessStarted: false,
      modelStarted: false,
      beforeAfterComparison: "N/A: this runner does not load a baseline revision or invoke a model.",
      qualityAssessment: "N/A: no model output or independent review artifact is produced.",
    },
    unavailableMetrics: {
      taskWallClockMs: "N/A",
      principalTokens: "N/A",
      totalTreeTokens: "N/A",
      providerSpend: "N/A",
      quality: "N/A",
      p0p2Defects: "N/A",
    },
    scenarios,
  };

  if (writeReports) {
    const resolvedOutputDir = path.resolve(outputDir);
    mkdirSync(resolvedOutputDir, { recursive: true });
    writeFileSync(
      path.join(resolvedOutputDir, path.basename(RESULTS_JSON_PATH)),
      JSON.stringify(results, null, 2) + "\n",
      "utf8"
    );
    writeFileSync(
      path.join(resolvedOutputDir, path.basename(REPORT_MD_PATH)),
      generateMarkdownReport(results),
      "utf8"
    );
  }
  return results;
}

function summarizeScenarios(results) {
  return new Map((results.scenarios ?? []).map((scenario) => [
    scenario.id,
    {
      status: scenario.status,
      successfulStarts: scenario.observed?.successfulStarts ?? null,
      peakConcurrency: scenario.observed?.peakConcurrency ?? null,
      maxObservedDepth: scenario.observed?.maxObservedDepth ?? null,
      denialCodes: scenario.observed?.denialCodes ?? [],
      hookElapsedMs: scenario.metrics?.harnessElapsedMs ?? null,
    },
  ]));
}

export function generateMatchedComparisonReport(comparison) {
  const before = summarizeScenarios(comparison.before);
  const after = summarizeScenarios(comparison.after);
  const revisions = comparison.revisions ?? {};
  const lines = [
    "# Matched in-process delegation comparison",
    "",
    "- Baseline plugin: " + comparison.baselineRef,
    "- Baseline commit: " + (revisions.baselineCommit ?? "N/A"),
    "- Baseline plugin SHA-256: " + (revisions.baselinePluginSha256 ?? "N/A"),
    "- Candidate plugin: working tree",
    "- Candidate plugin SHA-256: " + (revisions.candidatePluginSha256 ?? "N/A"),
    "- Benchmark runner SHA-256: " + (revisions.runnerSha256 ?? "N/A"),
    "- Method: same deterministic scenarios and Cordis-compatible harness; each plugin ran in a separate harness instance.",
    "- DSH process / model: not started",
    "- Task time, principal and tree tokens, provider spend, and work quality: N/A",
    "",
    "| Scenario | Baseline status / starts | Candidate status / starts | Start delta | Peak active (before → after) | Depth (before → after) | Hook elapsed ms (before → after) |",
    "| --- | --- | --- | ---: | ---: | ---: | ---: |",
  ];

  for (const id of after.keys()) {
    const oldResult = before.get(id) ?? {};
    const newResult = after.get(id) ?? {};
    const oldStarts = oldResult.successfulStarts;
    const newStarts = newResult.successfulStarts;
    lines.push(
      "| " + id +
      " | " + (oldResult.status ?? "N/A") + " / " + (oldStarts ?? "N/A") +
      " | " + (newResult.status ?? "N/A") + " / " + (newStarts ?? "N/A") +
      " | " + (oldStarts === null || newStarts === null ? "N/A" : newStarts - oldStarts) +
      " | " + (oldResult.peakConcurrency ?? "N/A") + " → " + (newResult.peakConcurrency ?? "N/A") +
      " | " + (oldResult.maxObservedDepth ?? "N/A") + " → " + (newResult.maxObservedDepth ?? "N/A") +
      " | " + (oldResult.hookElapsedMs ?? "N/A") + " → " + (newResult.hookElapsedMs ?? "N/A") +
      " |"
    );
  }

  lines.push(
    "",
    "These are plugin-hook observations from fixtures, not live task performance. Hook elapsed time is not end-to-end time. The fixtures do not evaluate semantic decomposition or output quality; no speed, token, cost, or quality conclusion follows from this table.",
    ""
  );
  return lines.join("\n");
}

export async function runMatchedComparison({
  baselineRef = "HEAD",
  outputDir = OUTPUT_DIR,
} = {}) {
  const ref = String(baselineRef).trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._/@^~+-]*$/.test(ref)) {
    throw new Error("baselineRef must be a simple Git revision such as HEAD or HEAD~1.");
  }

  const pluginPath = path.join(REPO_ROOT, "plugins", "dsh-delegation-enforcement", "index.mjs");
  const baselinePath = path.join(
    path.dirname(pluginPath),
    `index.baseline-${process.pid}-${Date.now()}.mjs`
  );

  try {
    const baselineCommit = execFileSync("git", ["rev-parse", "--verify", `${ref}^{commit}`], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    const source = execFileSync("git", ["show", `${baselineCommit}:plugins/dsh-delegation-enforcement/index.mjs`], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    writeFileSync(baselinePath, source, "utf8");

    const baselinePlugin = await import(pathToFileURL(baselinePath).href + `?baseline=${Date.now()}`);
    const candidatePlugin = await import(pathToFileURL(pluginPath).href + `?candidate=${Date.now()}`);
    const before = await runAllBenchmarks({
      pluginModule: baselinePlugin,
      writeReports: false,
    });
    const after = await runAllBenchmarks({
      pluginModule: candidatePlugin,
      writeReports: false,
    });
    const beforeById = summarizeScenarios(before);
    const afterById = summarizeScenarios(after);
    const scenarios = [...afterById.keys()].map((id) => {
      const oldResult = beforeById.get(id) ?? {};
      const newResult = afterById.get(id) ?? {};
      const oldStarts = oldResult.successfulStarts;
      const newStarts = newResult.successfulStarts;
      return {
        id,
        before: oldResult,
        after: newResult,
        startsDelta: oldStarts === null || newStarts === null ? null : newStarts - oldStarts,
      };
    });
    const comparison = {
      schemaVersion: "1.0.0",
      generatedAt: new Date().toISOString(),
      baselineRef: ref,
      candidate: "working_tree",
      revisions: {
        baselineCommit,
        baselinePluginSha256: sha256(source),
        candidatePluginSha256: sha256(readFileSync(pluginPath)),
        runnerSha256: sha256(readFileSync(__filename)),
      },
      method: "Same deterministic scenarios, separate in-process Cordis-compatible harness per plugin revision.",
      execution: {
        dshProcessStarted: false,
        modelStarted: false,
        liveTaskComparison: false,
        taskWallClockMs: "N/A",
        principalTokens: "N/A",
        totalTreeTokens: "N/A",
        providerSpend: "N/A",
        quality: "N/A",
        p0p2Defects: "N/A",
      },
      scenarios,
      before,
      after,
    };

    const resolvedOutputDir = path.resolve(outputDir);
    mkdirSync(resolvedOutputDir, { recursive: true });
    writeFileSync(
      path.join(resolvedOutputDir, path.basename(COMPARISON_JSON_PATH)),
      JSON.stringify(comparison, null, 2) + "\n",
      "utf8"
    );
    writeFileSync(
      path.join(resolvedOutputDir, path.basename(COMPARISON_MD_PATH)),
      generateMatchedComparisonReport(comparison),
      "utf8"
    );
    return comparison;
  } finally {
    if (existsSync(baselinePath)) unlinkSync(baselinePath);
  }
}

export function generateMarkdownReport(results) {
  const lines = [
    "# In-process delegation enforcement probe",
    "",
    "This report executes the repository plugin in a Cordis-compatible harness. It does not start DSH, a model, or a real task.",
    "",
    "- DSH execution: " + (results.execution?.dshProcessStarted ? "yes" : "no"),
    "- Model execution: " + (results.execution?.modelStarted ? "yes" : "no"),
    "- Before/after comparison: " + (results.execution?.beforeAfterComparison ?? "N/A"),
    "- Task time, token use, provider spend, and quality: N/A",
    "",
    "| Scenario | Status | Starts | Peak active | Max depth | Denial codes |",
    "| --- | --- | ---: | ---: | ---: | --- |",
  ];

  for (const scenario of results.scenarios ?? []) {
    const observed = scenario.observed ?? {};
    lines.push(
      "| " + scenario.id +
      " | " + scenario.status +
      " | " + (observed.successfulStarts ?? "N/A") +
      " | " + (observed.peakConcurrency ?? "N/A") +
      " | " + (observed.maxObservedDepth ?? "N/A") +
      " | " + ((observed.denialCodes ?? []).join(", ") || "none observed") +
      " |"
    );
  }

  lines.push(
    "",
    "PASS means the stated hook-level assertion was observed. FAIL means the observed hook behavior contradicted it. UNVERIFIED or NOT_RUN means the harness did not produce sufficient evidence.",
    "",
    "The fixture declares its own work-front identities and performs only bookkeeping operations. Distinct paths and starts do not prove that a model chose the right decomposition or produced correct work.",
    "",
    "Only harness elapsed time is recorded per scenario. It measures probe execution overhead, not task latency, and must not be compared as a performance result.",
    "",
  );

  return lines.join("\n");
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const compareArg = process.argv.find((argument) => argument.startsWith("--compare-ref="));
  if (compareArg) {
    const comparison = await runMatchedComparison({ baselineRef: compareArg.slice("--compare-ref=".length) });
    console.log(
      "Matched probe finished. Baseline=" + comparison.baselineRef +
      ", Scenarios=" + comparison.scenarios.length +
      ", Comparison=" + COMPARISON_MD_PATH
    );
  } else {
    const results = await runAllBenchmarks();
    console.log(
      "Probe finished. PluginLoaded=" + results.execution.pluginLoaded +
      ", Scenarios=" + results.scenarios.length +
      ", PASS=" + results.scenarios.filter((scenario) => scenario.status === "PASS").length +
      ", FAIL=" + results.scenarios.filter((scenario) => scenario.status === "FAIL").length +
      ", UNVERIFIED=" + results.scenarios.filter((scenario) => scenario.status === "UNVERIFIED" || scenario.status === "NOT_RUN").length
    );
  }
}
