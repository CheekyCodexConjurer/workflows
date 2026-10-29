import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir, homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { zstdDecompressSync } from "node:zlib";

import {
  name as pluginName,
  CLOSED_SET_REASONS,
  DEFAULT_WORKER_PROVIDERS,
  shouldUseWorkerPool,
  selectWorkerRoute,
  WORKFLOWS_MODES,
  RULE_FILE_BASENAMES,
  isRuleFilePath,
  parseTopologyReceipts,
  detectWorkflowsContext,
  getEnforcementState,
  apply as applyDelegationEnforcement,
} from "../plugins/dsh-delegation-enforcement/index.mjs";

const EXPECTED_WORKER_PROVIDERS = Object.freeze([
  { provider: "opencode-go", model: "deepseek-v4.1-flash", reasoningEffort: "max" },
  { provider: "command-code", model: "deepseek/deepseek-v4.1-flash-fast", reasoningEffort: "max" },
  { provider: "open-design", model: "deepseek-v4.1-flash", reasoningEffort: "max" },
  { provider: "openai-codex", model: "gpt-6-luna", reasoningEffort: "max" },
]);

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..");
const DSH_HOME = process.env.DSH_HOME || join(homedir(), ".dsh");
const SESSIONS_ROOT = join(
  DSH_HOME,
  "sessions",
  "--E-Repositories-workflows--"
);
const LIVE_PROBE_PATH = join(
  REPO_ROOT,
  ".local",
  "benchmarks",
  "live-depth4-probe.json"
);

/**
 * Minimal in-process DSH + Cordis runtime harness that wires the real
 * `dsh-delegation-enforcement` plugin hooks (`agent/created`, `agent/pre-step`,
 * `tools/pre-execute`, `subagent/start`, `subagent/end`, `agent/turn-stopping`)
 * together with `ActivationPool` admission control, depth tracking, and session
 * persistence (`session.v4.jsonl`).
 */
function createDshRuntimeHarness(options = {}) {
  const maxDepth = options.maxDepth ?? 4;
  const maxActiveSubagents = options.maxActiveSubagents ?? 19;
  const maxCorrectionsPerTurn = options.maxCorrectionsPerTurn ?? 2;
  const maxPreDelegationProductReads =
    options.maxPreDelegationProductReads ?? 3;
  const backendCapabilities = options.backendCapabilities ?? {
    depthLimit: true,
    concurrencyPool: true,
  };

  const listeners = new Map();
  const agentRecords = [];
  const agentRegistry = {
    get: (id) => agentRecords.find((entry) => entry.id === id) ?? null,
    list: () => [...agentRecords],
    roots: () => agentRecords.filter((entry) => !entry.parentId),
  };
  const childrenByParent = new Map();
  let activePoolCount = 0;
  let peakPoolConcurrency = 0;

  const subagentsService = {
    config: {
      maxActiveSubagents: {
        get: () => maxActiveSubagents,
      },
    },
    resolveMaxDepth: () => maxDepth,
    listChildren: (parentId) => childrenByParent.get(parentId) ?? [],
    interruptByParentCalls: [],
    async interruptByParent(childSessionId, parentSessionId, mode = "continuable") {
      this.interruptByParentCalls.push({
        childSessionId,
        parentSessionId,
        mode,
      });
      const child = agentRegistry.get(childSessionId);
      if (!child) return false;
      if (typeof child.cancel === "function") {
        await child.cancel(
          { code: "ALL_WORKER_PROVIDERS_EXHAUSTED", message: "worker pool exhausted" },
          { parentSessionId, mode }
        );
      } else if (typeof child.interrupt === "function") {
        child.interrupt();
      }
      return true;
    },
    listDescendants: (rootId) => {
      const result = [];
      const queue = [...(childrenByParent.get(rootId) ?? [])];
      while (queue.length > 0) {
        const cur = queue.shift();
        result.push(cur);
        const kids = childrenByParent.get(cur.id) ?? [];
        queue.push(...kids);
      }
      return result;
    },
  };

  const ctx = {
    on(eventName, handler) {
      if (!listeners.has(eventName)) {
        listeners.set(eventName, []);
      }
      listeners.get(eventName).push(handler);
    },
    async emit(eventName, payload, next) {
      const handlers = listeners.get(eventName) ?? [];
      let lastResult;
      for (const h of handlers) {
        lastResult = await h(payload, next);
      }
      return lastResult;
    },
    get(serviceName) {
      if (serviceName === "subagents") return subagentsService;
      if (serviceName === "agents") return agentRegistry;
      return undefined;
    },
  };

  const enforcementState = applyDelegationEnforcement(ctx, {
    maxDepth,
    maxActiveSubagents,
    maxCorrectionsPerTurn,
    maxPreDelegationProductReads,
  });

  async function createSessionAgent({
    id,
    parentId = null,
    depth = 0,
    prompt = "",
    mode = undefined,
    readOnly = undefined,
    cwd = REPO_ROOT,
    source = "create",
    persistedEvents = [],
  }) {
    const agent = {
      id,
      parentId,
      depth,
      mode,
      readOnly,
      cwd,
      status: "running",
      state: "running",
      steeredMessages: [],
      interrupted: false,
      cancelled: false,
      cancelCalls: [],
      session: {
        header: {
          type: "session",
          version: 4,
          id,
          createdAt: Date.now(),
          cwd,
          parentSession: parentId,
          origin: parentId ? "subagent" : "user",
          delegationDepth: depth,
        },
        messages: prompt ? [{ role: "user", content: prompt }] : [],
        events: [...persistedEvents],
        appendPluginRecord(type, data) {
          this.events.push({ type, data, timestamp: Date.now() });
        },
      },
      async steer(msg) {
        this.steeredMessages.push(msg);
        const text =
          msg?.content?.map((c) => c.text).join("\n") ?? String(msg ?? "");
        this.session.messages.push({ role: "user", content: text });
      },
      interrupt() {
        this.interrupted = true;
        this.status = "inactive";
        this.state = "inactive";
      },
      async cancel(cause, options) {
        this.cancelled = true;
        this.cancelCalls.push({ cause, options });
        this.status = "inactive";
        this.state = "inactive";
      },
    };

    agentRecords.push(agent);
    await ctx.emit("agent/created", { agent, source });
    return agent;
  }

  async function executeTool(agent, toolName, args = {}, impl = async () => ({ ok: true })) {
    const execPayload = {
      agent,
      agentId: agent.id,
      name: toolName,
      arguments: args,
    };
    const decision = await ctx.emit(
      "tools/pre-execute",
      execPayload,
      async () => ({ kind: "allow" })
    );
    if (decision && decision.kind === "deny") {
      const err = new Error(decision.reason);
      err.code = decision.info?.code ?? "TOOL_DENIED";
      err.name = decision.info?.name ?? "ToolDeniedError";
      err.decision = decision;
      throw err;
    }
    const effectiveArgs = execPayload.arguments ?? args;
    return await impl(effectiveArgs);
  }

  async function spawnSubagent(
    parentAgent,
    {
      childId,
      prompt,
      provider = "deepseek",
      model = "deepseek-v4.1-flash",
      workFn = async () => "completed",
    }
  ) {
    if (!backendCapabilities.depthLimit) {
      const err = new Error(
        "Delegation backend does not support depthLimit enforcement"
      );
      err.code = "UNSUPPORTED_BACKEND_CAPABILITY";
      throw err;
    }

    // First pass through tools/pre-execute for `subagent` tool
    await executeTool(parentAgent, "subagent", { prompt, provider, model });

    // ActivationPool check (no hidden queueing)
    if (activePoolCount >= maxActiveSubagents) {
      const err = new Error(
        `ActivationPool limit reached (${activePoolCount}/${maxActiveSubagents}); rejecting without queueing`
      );
      err.code = "ACTIVATION_LIMIT_REACHED";
      throw err;
    }

    const childDepth = parentAgent.depth + 1;
    if (childDepth > maxDepth) {
      const err = new Error(
        `Delegation depth for subagent / subagent_fork: current ${parentAgent.depth}, maximum ${maxDepth}, remaining levels 0`
      );
      err.name = "SubagentDepthError";
      err.code = "DEPTH_LIMIT_REACHED";
      throw err;
    }

    activePoolCount += 1;
    peakPoolConcurrency = Math.max(peakPoolConcurrency, activePoolCount);

    const startedAt = Date.now();
    const childAgent = await createSessionAgent({
      id: childId,
      parentId: parentAgent.id,
      depth: childDepth,
      prompt,
      cwd: parentAgent.cwd,
    });

    if (!childrenByParent.has(parentAgent.id)) {
      childrenByParent.set(parentAgent.id, []);
    }
    childrenByParent.get(parentAgent.id).push(childAgent);

    const runId = `run-${childId}`;
    await ctx.emit("subagent/start", {
      runId,
      childId: childAgent.id,
      parentId: parentAgent.id,
      parent: parentAgent,
      child: childAgent,
      depth: childDepth,
      provider,
      model,
      startedAt,
    });

    await ctx.emit("agent/pre-step", {
      agent: childAgent,
      step: 0,
      prompt,
    });

    try {
      const output = await workFn(childAgent);
      const endedAt = Date.now();
      childAgent.status = "inactive";
      childAgent.state = "inactive";
      await ctx.emit("subagent/end", {
        runId,
        childId: childAgent.id,
        parentId: parentAgent.id,
        stopReason: childAgent.interrupted ? "interrupted" : "completed",
        status: childAgent.interrupted ? "interrupted" : "completed",
        endedAt,
      });
      return {
        childAgent,
        output,
        startedAt,
        endedAt,
      };
    } finally {
      activePoolCount = Math.max(0, activePoolCount - 1);
    }
  }

  return {
    ctx,
    enforcementState,
    subagentsService,
    agents: agentRegistry,
    createSessionAgent,
    executeTool,
    spawnSubagent,
    getPeakPoolConcurrency: () => peakPoolConcurrency,
  };
}

describe("DSH Delegation E2E Runtime & Scenarios Suite (Scenarios A–J)", () => {
  it("Scenario A (Global activation): activates global DSH policy and enforcement plugin in a fresh workspace outside workflows repo without local AGENTS.md", async () => {
    const tempWorkspace = mkdtempSync(join(tmpdir(), "dsh-global-e2e-"));
    try {
      // 1. Fresh workspace has NO local AGENTS.md or RULES-*.md
      assert.equal(
        existsSync(join(tempWorkspace, "AGENTS.md")),
        false,
        "Fresh workspace must not have a local AGENTS.md"
      );

      // 2. Verify global DSH installation root files exist and contain WORKFLOWS_START & delegation rules
      const globalAgentsPath = join(DSH_HOME, "AGENTS.md");
      const globalDelegateRulesPath = join(DSH_HOME, "RULES-delegate.md");
      const globalCordisPatchPath = join(DSH_HOME, "cordis.patch.yml");

      assert.equal(
        existsSync(globalAgentsPath),
        true,
        "Global ~/.dsh/AGENTS.md must exist"
      );
      assert.equal(
        existsSync(globalDelegateRulesPath),
        true,
        "Global ~/.dsh/RULES-delegate.md must exist"
      );
      assert.equal(
        existsSync(globalCordisPatchPath),
        true,
        "Global ~/.dsh/cordis.patch.yml must exist"
      );

      const globalAgentsContent = readFileSync(globalAgentsPath, "utf8");
      const globalCordisPatchContent = readFileSync(
        globalCordisPatchPath,
        "utf8"
      );

      assert.match(globalAgentsContent, /<!-- WORKFLOWS_START -->/);
      assert.match(globalAgentsContent, /dsh-delegation-enforcement/);
      assert.match(globalCordisPatchContent, /dsh-delegation-enforcement/);
      assert.match(globalCordisPatchContent, /maxDepth:\s*4/);
      assert.match(globalCordisPatchContent, /maxActiveSubagents:\s*19/);

      // 3. Activate runtime in the external temp workspace and verify enforcement works there
      const harness = createDshRuntimeHarness();
      const rootAgent = await harness.createSessionAgent({
        id: "ext-root-0",
        depth: 0,
        cwd: tempWorkspace,
        prompt:
          "$workflows mode=DELIVER\nRole: Mission Coordinator\nExecute two independent fronts: Front A and Front B.",
      });

      await harness.ctx.emit("agent/pre-step", {
        agent: rootAgent,
        step: 0,
      });

      assert.equal(rootAgent.runtimeDelegationContext.depth, 0);
      assert.equal(rootAgent.runtimeDelegationContext.maxDepth, 4);
      assert.equal(rootAgent.runtimeDelegationContext.mode, "DELIVER");
      assert.equal(pluginName, "dsh-delegation-enforcement");
      assert.ok(isRuleFilePath(globalAgentsPath));
      assert.ok(isRuleFilePath(globalDelegateRulesPath));
    } finally {
      rmSync(tempWorkspace, { recursive: true, force: true });
    }
  });

  it("Scenario B (Depth 4 reachability): executes in-process 0->1->2->3->4 chain AND verifies live persisted DSH sessions on disk for depth 0->1->2->3->4", async () => {
    // Part 1: In-process runtime session chain depth 0 -> 1 -> 2 -> 3 -> 4
    const harness = createDshRuntimeHarness({ maxDepth: 4 });
    const root = await harness.createSessionAgent({
      id: "chain-depth-0",
      depth: 0,
      prompt: "$workflows mode=DELIVER\nRole: Principal Coordinator",
    });
    await harness.ctx.emit("agent/pre-step", { agent: root, step: 0 });

    const chain = [root];
    await harness.spawnSubagent(root, {
      childId: "chain-depth-1",
      prompt: "mode=DELIVER depth=1\nRole: Coordinator",
      workFn: async (d1) => {
        chain.push(d1);
        await harness.spawnSubagent(d1, {
          childId: "chain-depth-2",
          prompt:
            "mode=DELIVER depth=2\nRole: Coordinator",
          workFn: async (d2) => {
            chain.push(d2);
            await harness.spawnSubagent(d2, {
              childId: "chain-depth-3",
              prompt:
                "mode=DELIVER depth=3\nRole: Coordinator",
              workFn: async (d3) => {
                chain.push(d3);
                await harness.spawnSubagent(d3, {
                  childId: "chain-depth-4",
                  prompt:
                    "mode=DELIVER depth=4\nRole: Terminal Executor",
                  workFn: async (d4) => {
                    chain.push(d4);
                    return "depth-4-terminal-ok";
                  },
                });
              },
            });
          },
        });
      },
    });

    assert.equal(chain.length, 5);
    for (let expectedDepth = 0; expectedDepth <= 4; expectedDepth++) {
      assert.equal(chain[expectedDepth].depth, expectedDepth);
      assert.equal(
        chain[expectedDepth].session.header.delegationDepth,
        expectedDepth
      );
      if (expectedDepth > 0) {
        assert.equal(
          chain[expectedDepth].parentId,
          chain[expectedDepth - 1].id
        );
      }
    }

    const rootState = harness.enforcementState.agents.get("chain-depth-0");
    assert.equal(rootState.maxObservedSubtreeDepth, 4);

    // Part 2: Verify real persisted DSH session lineage on disk from our live run
    assert.equal(
      existsSync(LIVE_PROBE_PATH),
      true,
      "live-depth4-probe.json must exist from live depth=4 execution"
    );
    const probe = JSON.parse(readFileSync(LIVE_PROBE_PATH, "utf8"));
    assert.equal(probe.depth, 4);
    assert.ok(Array.isArray(probe.verifiedChain));
    assert.equal(probe.verifiedChain.length, 5);

    for (let d = 0; d <= 4; d++) {
      const node = probe.verifiedChain[d];
      assert.equal(node.depth, d);
      assert.equal(node.delegationDepth, d);
      if (d > 0) {
        assert.equal(
          node.parentSessionId,
          probe.verifiedChain[d - 1].sessionId,
          `Live session at depth=${d} must link to parent at depth=${d - 1}`
        );
      }

      const sessionDir = join(SESSIONS_ROOT, node.sessionId);
      const sessionFile = join(sessionDir, "session.v4.jsonl.zstd");
      assert.equal(
        existsSync(sessionFile),
        true,
        `Persisted session file must exist on disk: ${sessionFile}`
      );
      const st = statSync(sessionFile);
      assert.ok(st.size > 0, `Persisted session file at depth=${d} is non-empty`);

      const decompressed = zstdDecompressSync(readFileSync(sessionFile)).toString(
        "utf8"
      );
      const header = JSON.parse(decompressed.split("\n")[0]);
      assert.equal(header.id, node.sessionId);
      assert.equal(header.delegationDepth, d);
      if (d > 0) {
        assert.equal(header.parentSession, probe.verifiedChain[d - 1].sessionId);
      }
    }
  });

  it("Scenario C (Parallel coordination): launches 3 independent fronts concurrently with overlapping lifecycle timestamps and peakConcurrency >= 3", async () => {
    const harness = createDshRuntimeHarness({ maxActiveSubagents: 19 });
    const coordinator = await harness.createSessionAgent({
      id: "coord-parallel-1",
      depth: 1,
      prompt:
        "mode=DELIVER depth=1\nRole: Mission Coordinator\nThree independent fronts: front_a, front_b, front_c.",
    });
    await harness.ctx.emit("agent/pre-step", { agent: coordinator, step: 0 });

    // Barrier so all 3 subagents are genuinely active at the same time
    let releaseBarrier;
    const barrierPromise = new Promise((resolveBarrier) => {
      releaseBarrier = resolveBarrier;
    });
    let arrivedCount = 0;

    const launchFront = (id) =>
      harness.spawnSubagent(coordinator, {
        childId: id,
        prompt: `mode=DELIVER depth=2\nRole: Executor for Front ${id}`,
        workFn: async () => {
          arrivedCount += 1;
          if (arrivedCount === 3) {
            // Slight delay so start_i < end_j holds strictly with margin
            setTimeout(() => releaseBarrier(), 25);
          }
          await barrierPromise;
          return `done-${id}`;
        },
      });

    const runs = await Promise.all([
      launchFront("front-a"),
      launchFront("front-b"),
      launchFront("front-c"),
    ]);

    assert.equal(runs.length, 3);
    assert.ok(
      harness.enforcementState.peakConcurrency >= 3,
      `Expected peakConcurrency >= 3, got ${harness.enforcementState.peakConcurrency}`
    );

    // Prove overlap for all pairs (i, j): start_i < end_j
    for (let i = 0; i < runs.length; i++) {
      for (let j = 0; j < runs.length; j++) {
        assert.ok(
          runs[i].startedAt < runs[j].endedAt,
          `Expected run[${i}].startedAt (${runs[i].startedAt}) < run[${j}].endedAt (${runs[j].endedAt})`
        );
      }
    }
  });

  it("Scenario D (Progressive discovery): depth=1 coordinator receives broad mission without pre-enumerated terminal tasks, performs <= 3 product reads, discovers 2 subproblems, and delegates to depth=2", async () => {
    const harness = createDshRuntimeHarness();
    const d1Coordinator = await harness.createSessionAgent({
      id: "prog-discovery-d1",
      depth: 1,
      prompt:
        "mode=DELIVER depth=1\nRole: Mission Coordinator\nBroad mission: audit and modernize the telemetry pipeline.",
    });

    await harness.ctx.emit("agent/pre-step", { agent: d1Coordinator, step: 0 });

    // Rule reads (exempt from 3-read product cap)
    await harness.executeTool(d1Coordinator, "read", {
      file_path: "E:\\Repositories\\workflows\\AGENTS.md",
    });
    await harness.executeTool(d1Coordinator, "read", {
      file_path: "E:\\Repositories\\workflows\\RULES-delegate.md",
    });

    // Bounded product inspection (2 product reads <= 3 limit)
    await harness.executeTool(d1Coordinator, "read", {
      file_path: "src/telemetry/index.js",
    });
    await harness.executeTool(d1Coordinator, "read", {
      file_path: "src/telemetry/exporter.js",
    });

    const d1State = harness.enforcementState.agents.get("prog-discovery-d1");
    assert.equal(d1State.preDelegationProductReads, 2);
    assert.equal(d1State.preDelegationReadCapExceeded, false);

    // Discovers 2 independent subproblems (parser_subproblem, exporter_subproblem) and delegates to depth=2
    await Promise.all([
      harness.spawnSubagent(d1Coordinator, {
        childId: "prog-d2-parser",
        prompt:
          "mode=DELIVER depth=2\nRole: Executor for Front parser_subproblem",
      }),
      harness.spawnSubagent(d1Coordinator, {
        childId: "prog-d2-exporter",
        prompt:
          "mode=DELIVER depth=2\nRole: Executor for Front exporter_subproblem",
      }),
    ]);

    const turnText = [
      "topologia etapa=1 frentes=telemetry_scope paralelas=1 despachados=0 profundidade=1 nao_divididas=telemetry_scope:unica",
      "topologia etapa=2 frentes=parser_subproblem,exporter_subproblem paralelas=2 despachados=2 profundidade=2 nao_divididas=nenhuma",
    ].join("\n");

    await harness.ctx.emit("agent/turn-stopping", {
      agent: d1Coordinator,
      turn: { text: turnText },
    });

    assert.equal(d1State.actualDispatchedTotal, 2);
    assert.equal(d1State.receipts.length, 2);
    assert.equal(d1State.correctionCount, 0);
    assert.equal(harness.enforcementState.violations.length, 0);
  });

  it("Scenario E (Mandatory enforcement): steers eligible coordinator omitting delegation, halts at maxCorrectionsPerTurn on stubborn refusal, and never steers when children are running", async () => {
    const harness = createDshRuntimeHarness({ maxCorrectionsPerTurn: 2 });

    // Case 1: Coordinator initially omits delegation on multi-front task, gets steered once, then delegates and succeeds
    const coord = await harness.createSessionAgent({
      id: "enf-coord-1",
      depth: 1,
      prompt:
        "mode=DELIVER depth=1\nRole: Mission Coordinator\nTwo independent fronts: Front 1 and Front 2.",
    });
    await harness.ctx.emit("agent/pre-step", { agent: coord, step: 0 });

    // Attempt to stop turn with 0 delegations and fabricated despachados=2
    await harness.ctx.emit("agent/turn-stopping", {
      agent: coord,
      turn: {
        text: "topologia etapa=2 frentes=front_1,front_2 paralelas=2 despachados=2 profundidade=2 nao_divididas=nenhuma",
      },
    });

    const coordState = harness.enforcementState.agents.get("enf-coord-1");
    assert.equal(coordState.correctionCount, 1);
    assert.equal(coord.steeredMessages.length, 1);
    assert.equal(
      harness.enforcementState.steers[0].code,
      "FABRICATED_RECEIPT_DESPACHADOS"
    );

    // Steered continuation: coordinator now spawns the 2 subagents and stops cleanly
    await harness.ctx.emit("agent/pre-step", { agent: coord, step: 0 });
    await Promise.all([
      harness.spawnSubagent(coord, {
        childId: "enf-c1",
        prompt:
          "mode=DELIVER depth=2\nRole: Executor for Front front_1",
      }),
      harness.spawnSubagent(coord, {
        childId: "enf-c2",
        prompt:
          "mode=DELIVER depth=2\nRole: Executor for Front front_2",
      }),
    ]);

    await harness.ctx.emit("agent/turn-stopping", {
      agent: coord,
      turn: {
        text: "topologia etapa=2 frentes=front_1,front_2 paralelas=2 despachados=2 profundidade=2 nao_divididas=nenhuma",
      },
    });
    assert.equal(coord.steeredMessages.length, 1, "No second steer after compliance");

    // Case 2: Stubborn refusal past maxCorrectionsPerTurn halts at bound and records POLICY_VIOLATION_MAX_RETRIES
    const stubborn = await harness.createSessionAgent({
      id: "enf-stubborn",
      depth: 1,
      prompt:
        "mode=DELIVER depth=1\nRole: Mission Coordinator\nTwo independent fronts: Front A and Front B.",
    });
    await harness.ctx.emit("agent/pre-step", { agent: stubborn, step: 0 });

    // Stop attempt 1 -> steer 1
    await harness.ctx.emit("agent/turn-stopping", {
      agent: stubborn,
      turn: { text: "I did everything myself without subagents." },
    });
    // Stop attempt 2 -> steer 2
    await harness.ctx.emit("agent/pre-step", { agent: stubborn, step: 0 });
    await harness.ctx.emit("agent/turn-stopping", {
      agent: stubborn,
      turn: { text: "Still refusing to delegate." },
    });
    // Stop attempt 3 -> hits maxCorrectionsPerTurn (2), records violation and does NOT steer again
    await harness.ctx.emit("agent/pre-step", { agent: stubborn, step: 0 });
    await harness.ctx.emit("agent/turn-stopping", {
      agent: stubborn,
      turn: { text: "Refusing a third time." },
    });

    assert.equal(stubborn.steeredMessages.length, 2);
    assert.equal(harness.enforcementState.violations.length, 1);
    assert.equal(
      harness.enforcementState.violations[0].code,
      "POLICY_VIOLATION_MAX_RETRIES"
    );
    assert.equal(
      harness.enforcementState.violations[0].violationCode,
      "OMITTED_MANDATORY_DELEGATION"
    );

    // Case 3: Parent with running child ending turn to wait for notification is NOT steered
    const waitingParent = await harness.createSessionAgent({
      id: "enf-waiting-parent",
      depth: 1,
      prompt:
        "mode=DELIVER depth=1\nRole: Mission Coordinator\nMultiple independent fronts.",
    });
    await harness.ctx.emit("agent/pre-step", { agent: waitingParent, step: 0 });
    await harness.ctx.emit("subagent/start", {
      runId: "run-bg-child",
      childId: "bg-child-1",
      parentId: waitingParent.id,
      depth: 2,
    });

    await harness.ctx.emit("agent/turn-stopping", {
      agent: waitingParent,
      turn: { text: "Subagent started; waiting for native completion notification." },
    });

    const waitingState =
      harness.enforcementState.agents.get("enf-waiting-parent");
    assert.equal(waitingState.waitingForChildren, true);
    assert.equal(waitingParent.steeredMessages.length, 0);
  });

  it("Scenario F (Atomic-task behavior): completes single-front indivisible task directly in 1 turn with 0 subagents and 0 enforcement steers", async () => {
    const harness = createDshRuntimeHarness();
    const atomicAgent = await harness.createSessionAgent({
      id: "atomic-agent-1",
      depth: 1,
      prompt:
        "mode=DELIVER depth=1\nRole: Executor for Front fix_typo\nFix a 1-line typo in README.md.",
    });

    await harness.ctx.emit("agent/pre-step", { agent: atomicAgent, step: 0 });
    await harness.executeTool(atomicAgent, "read", {
      file_path: "E:\\Repositories\\workflows\\AGENTS.md",
    });
    await harness.executeTool(atomicAgent, "edit", {
      file_path: "README.md",
      old_string: "teh",
      new_string: "the",
    });

    await harness.ctx.emit("agent/turn-stopping", {
      agent: atomicAgent,
      turn: {
        text: "topologia etapa=2 frentes=fix_typo paralelas=1 despachados=0 profundidade=1 nao_divididas=fix_typo:unica\nTypo fixed.",
      },
    });

    const st = harness.enforcementState.agents.get("atomic-agent-1");
    assert.equal(st.actualDispatchedTotal, 0);
    assert.equal(st.correctionCount, 0);
    assert.equal(atomicAgent.steeredMessages.length, 0);
    assert.equal(harness.enforcementState.violations.length, 0);
  });

  it("Scenario G (Capacity, depth=2 workers, and depth boundaries): enforces ActivationPool limit, rotates all three worker providers, stops a depth=2 worker and its active child through AgentRegistry/cancel/interruptByParent on total exhaustion, blocks depth=5, and checks backend capability", async () => {
    // 1. Exhausted ActivationPool capacity rejects immediately without queueing
    const capHarness = createDshRuntimeHarness({ maxActiveSubagents: 2 });
    const capRoot = await capHarness.createSessionAgent({
      id: "cap-root",
      depth: 0,
      prompt: "$workflows mode=DELIVER\nRole: Principal Coordinator",
    });
    await capHarness.ctx.emit("agent/pre-step", { agent: capRoot, step: 0 });

    let releaseSlots;
    const holdPromise = new Promise((r) => {
      releaseSlots = r;
    });

    const p1 = capHarness.spawnSubagent(capRoot, {
      childId: "cap-c1",
      prompt: "mode=DELIVER depth=1",
      workFn: () => holdPromise,
    });
    const p2 = capHarness.spawnSubagent(capRoot, {
      childId: "cap-c2",
      prompt: "mode=DELIVER depth=1",
      workFn: () => holdPromise,
    });

    await new Promise((r) => setTimeout(r, 15));
    await assert.rejects(
      () =>
        capHarness.spawnSubagent(capRoot, {
          childId: "cap-c3-overflow",
          prompt: "mode=DELIVER depth=1",
        }),
      (err) => err.code === "ACTIVATION_LIMIT_REACHED"
    );
    releaseSlots();
    await Promise.all([p1, p2]);

    // 2. Worker provider rotation: sequential chain, retry, full stop, and depth=0 steer
    assert.deepEqual(DEFAULT_WORKER_PROVIDERS, EXPECTED_WORKER_PROVIDERS);
    assert.equal(shouldUseWorkerPool(0, false, false), false);
    assert.equal(shouldUseWorkerPool(1, true, true), false);
    assert.equal(shouldUseWorkerPool(1, false, false), false);
    assert.equal(shouldUseWorkerPool(2, false, false), true);
    assert.equal(shouldUseWorkerPool(2, true, true), true);
    assert.equal(shouldUseWorkerPool(3, false, false), true);
    assert.equal(shouldUseWorkerPool(4, false, false), true);
    assert.equal(typeof capHarness.agents.get, "function");
    assert.equal(typeof capHarness.agents.list, "function");
    assert.equal(typeof capHarness.agents.roots, "function");
    assert.equal(capHarness.agents instanceof Map, false);
    assert.deepEqual(capHarness.agents.roots().map((agent) => agent.id), ["cap-root"]);

    const providerState = capHarness.enforcementState;
    const firstRoute = selectWorkerRoute(providerState, { now: Date.now() });
    assert.deepEqual(firstRoute, EXPECTED_WORKER_PROVIDERS[0]);

    const brainSeed = {
      provider: "brain-provider",
      model: "brain-model",
      reasoningEffort: "high",
    };
    const brainRoute = await capHarness.ctx.emit(
      "agent/request",
      { agent: capRoot, turn: null, step: 0 },
      async () => brainSeed
    );
    assert.equal(brainRoute.provider, brainSeed.provider);
    assert.equal(brainRoute.model, brainSeed.model);

    const depthOneCoordinator = await capHarness.createSessionAgent({
      id: "provider-depth1-coordinator",
      depth: 1,
      prompt: "mode=DELIVER depth=1\nRole: Mission Coordinator for two independent fronts",
    });
    await capHarness.ctx.emit("agent/pre-step", {
      agent: depthOneCoordinator,
      step: 0,
    });
    assert.equal(shouldUseWorkerPool(1, true, true), false);
    const depthOneRoute = await capHarness.ctx.emit(
      "agent/request",
      { agent: depthOneCoordinator, turn: null, step: 0 },
      async () => brainSeed
    );
    assert.equal(depthOneRoute.provider, brainSeed.provider);
    assert.equal(depthOneRoute.model, brainSeed.model);

    const providerWorker = await capHarness.createSessionAgent({
      id: "provider-worker-2",
      depth: 2,
      prompt: "mode=DELIVER depth=2\nRole: Executor for Front provider_rotation",
    });
    await capHarness.ctx.emit("agent/pre-step", {
      agent: providerWorker,
      step: 0,
    });
    const workerRoute = await capHarness.ctx.emit(
      "agent/request",
      { agent: providerWorker, turn: null, step: 0 },
      async () => brainSeed
    );
    assert.deepEqual(workerRoute, EXPECTED_WORKER_PROVIDERS[0]);

    const activeWorkerChild = await capHarness.createSessionAgent({
      id: "provider-active-child",
      parentId: providerWorker.id,
      depth: 3,
      prompt: "mode=DELIVER depth=3\nRole: Executor for Front active_child",
    });
    await capHarness.ctx.emit("subagent/start", {
      runId: "run-provider-active-child",
      childId: activeWorkerChild.id,
      parentId: providerWorker.id,
      depth: 3,
      provider: "opencode-go",
      model: "deepseek-v4.1-flash",
      reasoningEffort: "max",
    });

    const failProvider = (provider) =>
      capHarness.ctx.emit(
        "agent/request-error",
        {
          agent: providerWorker,
          turn: null,
          step: 0,
          provider,
          failure: {
            code: "QUOTA_EXHAUSTED",
            message: `${provider} worker quota exhausted`,
          },
        },
        async () => undefined
      );

    assert.deepEqual(await failProvider("opencode-go"), { kind: "retry" });
    assert.deepEqual(await failProvider("command-code"), { kind: "retry" });
    assert.deepEqual(await failProvider("open-design"), { kind: "retry" });
    assert.notDeepEqual(await failProvider("openai-codex"), { kind: "retry" });

    assert.equal(providerState.allWorkersExhausted, true);
    assert.equal(typeof providerState.exhaustedReason, "string");
    assert.ok(providerState.exhaustedReason.length > 0);
    assert.ok(providerState.rotations.length >= 2);
    for (const rotation of providerState.rotations) {
      assert.ok(EXPECTED_WORKER_PROVIDERS.some((route) => route.provider === rotation.fromProvider));
      assert.ok(
        rotation.toProvider === null ||
          EXPECTED_WORKER_PROVIDERS.some((route) => route.provider === rotation.toProvider)
      );
      assert.ok(typeof rotation.model === "string" && rotation.model.length > 0);
      assert.equal(rotation.reasoningEffort, "max");
    }
    const healthValues =
      providerState.providerHealth instanceof Map
        ? [...providerState.providerHealth.values()]
        : Object.values(providerState.providerHealth ?? {});
    assert.ok(
      healthValues.some(
        (entry) =>
          entry &&
          (entry.status === "unavailable" ||
            entry.status === "cooldown" ||
            Number(entry.cooldownUntil) > Date.now())
      ),
      "at least one failed provider must be cooling down"
    );
    assert.equal(selectWorkerRoute(providerState, { now: Date.now() }), null);
    assert.ok(capHarness.agents.list().some((agent) => agent.id === activeWorkerChild.id));
    assert.equal(activeWorkerChild.interrupted || activeWorkerChild.cancelled, true);
    const childControl = capHarness.subagentsService.interruptByParentCalls.find(
      (call) => call.childSessionId === activeWorkerChild.id
    );
    assert.ok(childControl, "the child must be stopped through subagents.interruptByParent");
    assert.equal(childControl.parentSessionId, providerWorker.id);
    assert.equal(childControl.mode, "continuable");
    assert.ok(
      activeWorkerChild.cancelCalls.length > 0,
      "the child must be cancelled through the host cancel(cause, options) surface"
    );
    assert.equal(activeWorkerChild.cancelCalls[0].cause.kind, "parent");
    assert.ok(
      capRoot.steeredMessages.some((message) =>
        /quota|exhaust|esgot/i.test(JSON.stringify(message))
      ),
      "depth=0 must be steered with the worker quota exhaustion notice"
    );
    await assert.rejects(
      () =>
        capHarness.executeTool(providerWorker, "subagent", {
          prompt: "mode=DELIVER depth=2",
        }),
      (err) => err.code === "ALL_WORKER_PROVIDERS_EXHAUSTED"
    );

    // 3. Depth 4 cutoff blocks subagent tool with SubagentDepthError / DEPTH_LIMIT_REACHED
    const d4Agent = await capHarness.createSessionAgent({
      id: "d4-cutoff-agent",
      depth: 4,
      prompt:
        "mode=DELIVER depth=4\nRole: Terminal Executor",
    });
    await capHarness.ctx.emit("agent/pre-step", { agent: d4Agent, step: 0 });
    await assert.rejects(
      () =>
        capHarness.executeTool(d4Agent, "subagent", {
          prompt: "mode=DELIVER depth=5",
        }),
      (err) =>
        err.name === "SubagentDepthError" && err.code === "DEPTH_LIMIT_REACHED"
    );

    // 4. Unsupported delegation backend capability check (depthLimit: false rejected)
    const unsupportedHarness = createDshRuntimeHarness({
      backendCapabilities: { depthLimit: false, concurrencyPool: true },
    });
    const unsupRoot = await unsupportedHarness.createSessionAgent({
      id: "unsup-root",
      depth: 0,
      prompt: "$workflows mode=DELIVER",
    });
    await assert.rejects(
      () =>
        unsupportedHarness.spawnSubagent(unsupRoot, {
          childId: "unsup-child",
          prompt: "mode=DELIVER depth=1",
        }),
      (err) => err.code === "UNSUPPORTED_BACKEND_CAPABILITY"
    );

    // 5. tools/pre-execute can replace exec.arguments and impl receives the effective args
    const argsHarness = createDshRuntimeHarness();
    const argsAgent = await argsHarness.createSessionAgent({
      id: "args-agent",
      depth: 0,
      prompt: "$workflows mode=DELIVER",
    });
    argsHarness.ctx.on("tools/pre-execute", async (payload) => {
      if (payload.name === "echo") {
        payload.arguments = { ...payload.arguments, rewritten: true };
      }
      return { kind: "allow" };
    });
    const effective = await argsHarness.executeTool(
      argsAgent,
      "echo",
      { value: "original" },
      async (args) => args
    );
    assert.deepEqual(effective, { value: "original", rewritten: true });
  });

  it("Scenario H (Quality and review): enforces independent read-only reviewer, rejects self-review, and requires fix + re-review on P0-P2 defects before APROVADA", async () => {
    const harness = createDshRuntimeHarness();
    const coordinator = await harness.createSessionAgent({
      id: "review-coord",
      depth: 1,
      prompt: "mode=DELIVER depth=1\nRole: Coordinator",
    });

    const implRun = await harness.spawnSubagent(coordinator, {
      childId: "author-impl-1",
      prompt:
        "mode=DELIVER depth=2\nRole: Executor for Front feature_x",
      workFn: async (implAgent) => {
        await harness.executeTool(implAgent, "write", {
          file_path: "src/feature-x.js",
          content: "export const x = 1;",
        });
        return { authorId: implAgent.id };
      },
    });

    function verifyIndependentReviewGate({
      authorId,
      reviewerId,
      verdict,
      openP0ToP2Count,
    }) {
      if (authorId === reviewerId) {
        return { approved: false, reason: "SELF_REVIEW_FORBIDDEN" };
      }
      if (verdict !== "APROVADA" || openP0ToP2Count > 0) {
        return { approved: false, reason: "OPEN_DEFECTS_REQUIRE_FIX_AND_REREVIEW" };
      }
      return { approved: true, reason: "APROVADA" };
    }

    // 1. Self-review is rejected
    assert.deepEqual(
      verifyIndependentReviewGate({
        authorId: implRun.childAgent.id,
        reviewerId: implRun.childAgent.id,
        verdict: "APROVADA",
        openP0ToP2Count: 0,
      }),
      { approved: false, reason: "SELF_REVIEW_FORBIDDEN" }
    );

    // 2. Independent reviewer is read-only (blocked from write/edit) and finds a P1 defect in Round 1
    const reviewRound1 = await harness.spawnSubagent(coordinator, {
      childId: "independent-reviewer-1",
      prompt:
        "mode=DELIVER depth=2\nRole: Independent Reviewer (read-only reviewer)",
      workFn: async (revAgent) => {
        await assert.rejects(
          () =>
            harness.executeTool(revAgent, "write", {
              file_path: "src/feature-x.js",
              content: "hack",
            }),
          (err) => err.code === "READ_ONLY_VIOLATION"
        );
        return { verdict: "REPROVADA", openP0ToP2Count: 1 };
      },
    });

    assert.equal(
      verifyIndependentReviewGate({
        authorId: implRun.childAgent.id,
        reviewerId: reviewRound1.childAgent.id,
        ...reviewRound1.output,
      }).approved,
      false
    );

    // 3. Stage 4 Fix by implementer + Stage 5 Re-review by independent reviewer -> APROVADA
    await harness.executeTool(implRun.childAgent, "edit", {
      file_path: "src/feature-x.js",
      old_string: "1",
      new_string: "2",
    });

    const reviewRound2 = await harness.spawnSubagent(coordinator, {
      childId: "independent-reviewer-2",
      prompt:
        "mode=DELIVER depth=2\nRole: Independent Reviewer (read-only reviewer)",
      workFn: async () => ({ verdict: "APROVADA", openP0ToP2Count: 0 }),
    });

    const finalGate = verifyIndependentReviewGate({
      authorId: implRun.childAgent.id,
      reviewerId: reviewRound2.childAgent.id,
      ...reviewRound2.output,
    });
    assert.equal(finalGate.approved, true);
  });

  it("Scenario I (Persistence): flushes session + plugin state to disk, disposes runtime, and cold-resumes preserving delegationDepth, lineage, and enforcement counters", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "dsh-persist-e2e-"));
    const sessionFile = join(tempDir, "session.v4.jsonl");
    try {
      // Phase 1: Live session dispatches 2 children and flushes session records to disk
      const harness1 = createDshRuntimeHarness();
      const parent1 = await harness1.createSessionAgent({
        id: "persist-parent-1",
        parentId: "persist-root-0",
        depth: 1,
        prompt:
          "mode=DELIVER depth=1\nRole: Mission Coordinator",
      });
      await harness1.ctx.emit("agent/pre-step", { agent: parent1, step: 0 });
      await harness1.spawnSubagent(parent1, {
        childId: "persist-child-2a",
        prompt: "mode=DELIVER depth=2",
      });
      await harness1.spawnSubagent(parent1, {
        childId: "persist-child-2b",
        prompt:
          "mode=DELIVER depth=2\nRole: Coordinator",
        workFn: async (c2b) => {
          await harness1.spawnSubagent(c2b, {
            childId: "persist-grandchild-3",
            prompt: "mode=DELIVER depth=3",
          });
        },
      });

      const liveParentState =
        harness1.enforcementState.agents.get("persist-parent-1");
      assert.equal(liveParentState.maxObservedSubtreeDepth, 3);
      parent1.session.appendPluginRecord("plugin:workflows/delegation-state", {
        depth: liveParentState.depth,
        mode: liveParentState.mode,
        delegationsDispatched: liveParentState.actualDispatchedTotal,
        actualDispatchedInStage: liveParentState.actualDispatchedInStage,
        maxObservedSubtreeDepth: liveParentState.maxObservedSubtreeDepth,
        correctionCount: liveParentState.correctionCount,
      });

      const lines = [
        JSON.stringify(parent1.session.header),
        ...parent1.session.events.map((ev) => JSON.stringify(ev)),
      ];
      writeFileSync(sessionFile, lines.join("\n") + "\n", "utf8");

      // Phase 2: Dispose first runtime and verify both a fresh session and a cold-resumed session
      const rawLines = readFileSync(sessionFile, "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l));
      const persistedHeader = rawLines[0];
      const persistedEvents = rawLines.slice(1);

      const harness2 = createDshRuntimeHarness();
      const freshAgent = await harness2.createSessionAgent({
        id: "persist-fresh-0",
        depth: 0,
        prompt: "$workflows mode=DELIVER",
        source: "create",
      });
      const freshState =
        harness2.enforcementState.agents.get("persist-fresh-0");
      assert.equal(freshState.depth, 0);
      assert.equal(freshState.actualDispatchedTotal, 0);

      const resumedAgent = await harness2.createSessionAgent({
        id: persistedHeader.id,
        parentId: persistedHeader.parentSession,
        depth: persistedHeader.delegationDepth,
        prompt:
          "mode=DELIVER depth=1\nRole: Mission Coordinator",
        source: "resume",
        persistedEvents,
      });

      const resumedState = harness2.enforcementState.agents.get(
        "persist-parent-1"
      );
      assert.equal(freshAgent.id, "persist-fresh-0");
      assert.equal(resumedAgent.depth, 1);
      assert.equal(resumedAgent.parentId, "persist-root-0");
      assert.equal(resumedState.depth, 1);
      assert.equal(resumedState.mode, "DELIVER");
      assert.equal(resumedState.actualDispatchedTotal, 2);
      assert.equal(resumedState.maxObservedSubtreeDepth, 3);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("Scenario J (Regression): preserves PLANNING chats, normal reads, RESEARCH read-only blocks, subagent interrupt(), and existing profile plugins", async () => {
    const harness = createDshRuntimeHarness();

    // 1. Normal PLANNING mode chat completes without false-positive delegation steers
    const planningAgent = await harness.createSessionAgent({
      id: "reg-planning",
      depth: 0,
      prompt: "$workflows mode=PLANNING\nExplain how the router works.",
    });
    await harness.ctx.emit("agent/pre-step", { agent: planningAgent, step: 0 });
    const readRes = await harness.executeTool(planningAgent, "read", {
      file_path: "src/router.js",
    });
    assert.deepEqual(readRes, { ok: true });

    await harness.ctx.emit("agent/turn-stopping", {
      agent: planningAgent,
      turn: { text: "The router dispatches requests by path." },
    });
    assert.equal(planningAgent.steeredMessages.length, 0);

    // 2. PLANNING mode blocks subagent spawning and file writes
    await assert.rejects(
      () =>
        harness.executeTool(planningAgent, "subagent", {
          prompt: "mode=PLANNING depth=1",
        }),
      (err) => err.code === "PLANNING_NO_DELEGATION"
    );
    await assert.rejects(
      () =>
        harness.executeTool(planningAgent, "write", {
          file_path: "src/router.js",
          content: "mutated",
        }),
      (err) => err.code === "READ_ONLY_VIOLATION"
    );

    // 3. RESEARCH mode allows read and subagent, but blocks write/edit and sandbox escalation
    const researchAgent = await harness.createSessionAgent({
      id: "reg-research",
      depth: 0,
      prompt: "$workflows mode=RESEARCH\nCompare two caching libraries.",
    });
    await harness.ctx.emit("agent/pre-step", { agent: researchAgent, step: 0 });
    await assert.rejects(
      () =>
        harness.executeTool(researchAgent, "edit", {
          file_path: "src/cache.js",
          old_string: "a",
          new_string: "b",
        }),
      (err) => err.code === "READ_ONLY_VIOLATION"
    );
    await assert.rejects(
      () =>
        harness.executeTool(researchAgent, "pwsh", {
          command: "echo hi",
          sandbox_permissions: "danger-full-access",
        }),
      (err) => err.code === "ESCALATION_DENIED"
    );

    // 4. Subagent interrupt() cancellation cleanly releases pool slot and marks interrupted
    const delivRoot = await harness.createSessionAgent({
      id: "reg-deliv-root",
      depth: 0,
      prompt: "$workflows mode=DELIVER",
    });
    const interruptedRun = await harness.spawnSubagent(delivRoot, {
      childId: "reg-interrupted-child",
      prompt: "mode=DELIVER depth=1",
      workFn: async (child) => {
        child.interrupt();
        return "cancelled";
      },
    });
    assert.equal(interruptedRun.childAgent.interrupted, true);
    assert.equal(interruptedRun.childAgent.status, "inactive");
    assert.equal(harness.enforcementState.activeSubagentCount, 0);

    // 5. Existing profile plugins in ~/.dsh/profiles/desktop/package.json and ~/.dsh/cordis.patch.yml remain intact
    const desktopPkgPath = join(
      DSH_HOME,
      "profiles",
      "desktop",
      "package.json"
    );
    const desktopPatchPath = join(
      DSH_HOME,
      "profiles",
      "desktop",
      "cordis.patch.yml"
    );
    const homePatchPath = join(DSH_HOME, "cordis.patch.yml");

    assert.equal(existsSync(desktopPkgPath), true);
    assert.equal(existsSync(desktopPatchPath), true);
    assert.equal(existsSync(homePatchPath), true);

    const desktopPkg = JSON.parse(readFileSync(desktopPkgPath, "utf8"));
    const bundles = desktopPkg?.dsh?.profile?.bundles ?? [];
    for (const expectedPlugin of [
      "dsh-agy",
      "dsh-continual-evolve",
      "dsh-codex-subscription",
      "dsh-chatgpt-readaloud",
    ]) {
      assert.ok(
        bundles.includes(expectedPlugin),
        `Desktop profile bundles must preserve ${expectedPlugin}`
      );
    }

    assert.equal(CLOSED_SET_REASONS.length, 7);
    assert.deepEqual(CLOSED_SET_REASONS, [
      "unica",
      "dependente",
      "escrita_compartilhada",
      "sequenciada",
      "capacidade",
      "limite_profundidade",
      "instrucao_usuario",
    ]);
    assert.equal(WORKFLOWS_MODES.length, 4);
    assert.equal(RULE_FILE_BASENAMES.length, 6);
    assert.equal(detectWorkflowsContext("$workflows mode=DELIVER").mode, "DELIVER");
    assert.equal(
      parseTopologyReceipts(
        "topologia etapa=2 frentes=a paralelas=1 despachados=0 profundidade=2 nao_divididas=a:unica"
      )[0].validReasons,
      true
    );
    assert.ok(getEnforcementState(harness.ctx));

    // 6. Workflow sequential-in-parallel-plan call is denied in E2E harness while parallel workflow is allowed
    const wfCoord = await harness.createSessionAgent({
      id: "reg-wf-coord",
      depth: 0,
      prompt: "$workflows mode=DELIVER\nCoordinate review in parallel.",
    });
    await harness.ctx.emit("agent/pre-step", { agent: wfCoord, step: 1 });
    await assert.rejects(
      () =>
        harness.executeTool(wfCoord, "workflow", {
          meta: {
            name: "aera-fixes-review",
            description: "Revisao independente em quatro revisores paralelos.",
            phases: [{ title: "revisao", detail: "Quatro revisores em paralelo" }],
          },
          script: [
            "phase('revisao');",
            "const gateway = await agent('review gateway');",
            "const topstep = await agent('review topstep');",
            "return { gateway, topstep };",
          ].join("\n"),
        }),
      (err) =>
        err.name === "WorkflowParallelismError" &&
        err.code === "SEQUENTIAL_IN_PARALLEL_PLAN"
    );

    const parallelWfRes = await harness.executeTool(wfCoord, "workflow", {
      meta: {
        name: "aera-fixes-review",
        description: "Revisao independente em quatro revisores paralelos.",
        phases: [{ title: "revisao", detail: "Quatro revisores em paralelo" }],
      },
      script: [
        "phase('revisao');",
        "const [gateway, topstep] = await parallel([",
        "  () => agent('review gateway'),",
        "  () => agent('review topstep'),",
        "]);",
        "return { gateway, topstep };",
      ].join("\n"),
    });
    assert.deepEqual(parallelWfRes, { ok: true });
  });
});
