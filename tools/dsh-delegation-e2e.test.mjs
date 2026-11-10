import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir, homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  name as pluginName,
  ABSOLUTE_MAX_ACTIVE_SUBAGENTS,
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
  { provider: "openai-codex", model: "gpt-6-luna", reasoningEffort: "max" },
]);

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..");
const DSH_HOME = process.env.DSH_HOME || join(homedir(), ".dsh");

function declareWorkfronts(agent, etapa, ids) {
  const content = `workfronts etapa=${etapa} ids=${ids.join(",")}`;
  agent.session.messages.push({
    role: "assistant",
    content,
  });
  const agentState = agent.testEnforcementState?.agents.get(agent.id);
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

/**
 * Workfront/topologia bookkeeping is diagnostic only: a downgraded check appends
 * one advisory and the call or turn continues. Assertions therefore look for the
 * advisory code plus the absence of blocking side effects.
 */
function advisoryCodes(state, agentId = null) {
  return (state?.advisories ?? [])
    .filter((entry) => !agentId || entry.agentId === agentId)
    .map((entry) => entry.code);
}

function advisoryEntriesFor(state, code, agentId = null) {
  return (state?.advisories ?? []).filter(
    (entry) => entry.code === code && (!agentId || entry.agentId === agentId)
  );
}

function cordisSequenceItemBlock(content, itemId) {
  const lines = String(content).split(/\r?\n/);
  const itemIndex = lines.findIndex((line) =>
    new RegExp(`^(\\s*)-\\s+id:\\s*${itemId}\\s*$`).test(line)
  );
  assert.notEqual(itemIndex, -1, `Cordis sequence item ${itemId} exists`);
  const itemIndent = /^\s*/.exec(lines[itemIndex])[0].length;
  let endIndex = itemIndex + 1;
  while (endIndex < lines.length) {
    const line = lines[endIndex];
    if (
      line.trimStart().startsWith("- ") &&
      /^\s*/.exec(line)[0].length <= itemIndent
    ) {
      break;
    }
    endIndex += 1;
  }
  return lines.slice(itemIndex, endIndex).join("\n");
}

async function createDelegatedSessionAgent(
  harness,
  { id, depth, prompt, parentId = null, cwd = REPO_ROOT }
) {
  if (depth === 0) {
    return harness.createSessionAgent({ id, depth, prompt, parentId, cwd });
  }

  const header = /^mode=(PLANNING|DELIVER|BUG\.INV|RESEARCH) depth=([1-2])$/m.exec(prompt);
  assert.ok(header, "a seeded child uses the canonical delegation header");
  const mode = header[1];
  const rootId = parentId ?? `fixture-root-${id}`;
  let parent = await harness.createSessionAgent({
    id: rootId,
    depth: 0,
    cwd,
    prompt: `$workflows mode=${mode}\nFixture mission for ${id}`,
  });
  await harness.ctx.emit("agent/pre-step", { agent: parent, step: 0 });

  for (let childDepth = 1; childDepth <= depth; childDepth += 1) {
    const isTarget = childDepth === depth;
    const front = isTarget
      ? prompt.split(/\r?\n/)[1]?.replace(/^front=/, "")
      : `fixture_${String(id).toLowerCase().replace(/[^a-z0-9_-]+/g, "_")}_${childDepth}`;
    const childPrompt = isTarget
      ? prompt
      : `mode=${mode} depth=${childDepth}\nfront=${front}\nrole=coordinator\nFixture coordinator for ${id}`;
    const childId = isTarget ? id : `${id}-fixture-depth-${childDepth}`;
    const { childAgent } = await harness.spawnSubagent(parent, {
      childId,
      frontId: front,
      prompt: childPrompt,
      workFn: async () => "fixture agent assigned by native start",
    });
    parent = childAgent;
  }

  return parent;
}

/**
 * Minimal in-process DSH + Cordis runtime harness that wires the real
 * `dsh-delegation-enforcement` plugin hooks (`agent/created`, `agent/pre-step`,
 * `tools/pre-execute`, `subagent/start`, `subagent/end`, `agent/turn-stopping`)
 * together with `ActivationPool` admission control, depth tracking, and session
 * persistence (`session.v4.jsonl`).
 */
function createDshRuntimeHarness(options = {}) {
  const maxDepth = options.maxDepth ?? 2;
  const maxActiveSubagents = options.maxActiveSubagents ?? 999;
  const maxRecursiveSubfrontsPerStage =
    options.maxRecursiveSubfrontsPerStage ?? 3;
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
    maxRecursiveSubfrontsPerStage,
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

    agent.testEnforcementState = enforcementState;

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
      frontId = null,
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

    // Model a valid plan + brief for legacy lifecycle scenarios. Dedicated
    // admission tests call tools/pre-execute directly with missing, duplicate,
    // and unplanned front IDs so this fixture helper cannot mask those failures.
    const requestedFront =
      frontId ??
      prompt.match(/^front=([a-z0-9_-]+)$/m)?.[1] ??
      String(childId).toLowerCase().replace(/[^a-z0-9_-]+/g, "_");
    const lines = String(prompt).split(/\r?\n/);
    if (lines[1] !== `front=${requestedFront}`) {
      lines.splice(1, 0, `front=${requestedFront}`);
      prompt = lines.join("\n");
    }

    const currentPlan = [...(parentAgent.session?.messages ?? [])]
      .reverse()
      .find((message) => typeof message?.content === "string" && /^workfronts etapa=/.test(message.content));
    const declaredFronts = currentPlan?.content.match(/^workfronts etapa=\d+ ids=([a-z0-9_,-]+)$/)?.[1]
      ?.split(",") ?? [];
    if (!currentPlan) {
      declareWorkfronts(parentAgent, 1, [requestedFront]);
    } else if (!declaredFronts.includes(requestedFront)) {
      throw new Error(`E2E fixture did not declare front=${requestedFront} before spawning ${childId}`);
    }

    // First pass through tools/pre-execute for `subagent` tool. Use the
    // effective arguments so runtime-injected child guidance reaches the child.
    const admittedArgs = await executeTool(
      parentAgent,
      "subagent",
      { prompt, provider, model },
      (args) => args
    );
    prompt = admittedArgs?.prompt ?? prompt;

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
    } catch (error) {
      const endedAt = Date.now();
      childAgent.status = "failed";
      childAgent.state = "failed";
      await ctx.emit("subagent/end", {
        runId,
        childId: childAgent.id,
        parentId: parentAgent.id,
        stopReason: "failed",
        status: "failed",
        endedAt,
      });
      throw error;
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
      const subagentConfig = cordisSequenceItemBlock(
        globalCordisPatchContent,
        "subagent"
      );
      const enforcementConfig = cordisSequenceItemBlock(
        globalCordisPatchContent,
        "dsh-delegation-enforcement"
      );
      assert.match(subagentConfig, /^\s+maxDepth:\s*2\s*$/m);
      assert.match(subagentConfig, /^\s+maxActiveSubagents:\s*999\s*$/m);
      assert.match(enforcementConfig, /^\s+maxDepth:\s*2\s*$/m);
      assert.match(enforcementConfig, /^\s+maxActiveSubagents:\s*999\s*$/m);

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
      assert.equal(rootAgent.runtimeDelegationContext.maxDepth, 2);
      assert.equal(rootAgent.runtimeDelegationContext.mode, "DELIVER");
      assert.equal(pluginName, "dsh-delegation-enforcement");
      assert.ok(isRuleFilePath(globalAgentsPath));
      assert.ok(isRuleFilePath(globalDelegateRulesPath));
    } finally {
      rmSync(tempWorkspace, { recursive: true, force: true });
    }
  });

  it("Scenario B (Depth 2 reachability and terminal cutoff): executes 0->1->2, blocks depth 3, and cold-resumes each persisted session", async () => {
    // Part 1: In-process runtime session chain depth 0 -> 1 -> 2
    const harness = createDshRuntimeHarness();
    const root = await harness.createSessionAgent({
      id: "chain-depth-0",
      depth: 0,
      prompt: "$workflows mode=DELIVER\nRole: Principal Coordinator",
    });
    await harness.ctx.emit("agent/pre-step", { agent: root, step: 0 });

    const chain = [root];
    declareWorkfronts(root, 1, ["mission"]);
    await harness.spawnSubagent(root, {
      childId: "chain-depth-1",
      prompt: delegatedBrief("DELIVER", 1, "mission", "Role: Coordinator"),
      workFn: async (d1) => {
        chain.push(d1);
        declareWorkfronts(d1, 1, ["discovery"]);
        await harness.spawnSubagent(d1, {
          childId: "chain-depth-2",
          prompt: delegatedBrief("DELIVER", 2, "discovery", "Role: Executor"),
          workFn: async (d2) => {
            chain.push(d2);
            declareWorkfronts(d2, 1, ["terminal_work"]);
            const startsBeforeDepthAttempt = harness.enforcementState.delegations.length;
            await assert.rejects(
              () =>
                harness.executeTool(d2, "subagent", {
                  prompt: delegatedBrief("DELIVER", 3, "depth_limit_probe", "Role: Executor"),
                }),
              (error) => error.code === "DEPTH_LIMIT_REACHED"
            );
            assert.equal(
              harness.enforcementState.delegations.length,
              startsBeforeDepthAttempt,
              "the blocked depth-3 attempt creates no native start"
            );
            await harness.ctx.emit("agent/turn-stopping", {
              agent: d2,
              turn: {
                text: "topologia etapa=1 frentes=terminal_work paralelas=1 despachados=0 profundidade=2 nao_divididas=terminal_work:limite_profundidade",
              },
            });
          },
        });
      },
    });

    assert.equal(chain.length, 3);
    for (let expectedDepth = 0; expectedDepth <= 2; expectedDepth++) {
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
    assert.deepEqual(
      chain.map((agent) => agent.runtimeDelegationContext?.role),
      ["principal", "coordinator", "executor"],
      "depth=2 is terminal while each admitted child keeps its assigned role"
    );
    assert.deepEqual(
      chain.slice(1).map((agent) =>
        agent.session.messages[0].content.split("\n").slice(0, 3)
      ),
      [
        ["mode=DELIVER depth=1", "front=mission", "role=coordinator"],
        ["mode=DELIVER depth=2", "front=discovery", "role=executor"],
      ],
      "every admitted child uses the canonical three-line brief"
    );

    const rootState = harness.enforcementState.agents.get("chain-depth-0");
    assert.equal(rootState.maxObservedSubtreeDepth, 2);

    // Part 2: persist state emitted by this exact plugin execution, then cold-resume
    // every level. No external benchmark artifact or pre-existing DSH session is used.
    const tempDir = mkdtempSync(join(tmpdir(), "dsh-depth2-state-e2e-"));
    try {
      const resumedHarness = createDshRuntimeHarness();
      for (let d = 0; d <= 2; d += 1) {
        const liveAgent = chain[d];
        const sessionFile = join(tempDir, `${liveAgent.id}.session.jsonl`);
        const lines = [
          JSON.stringify(liveAgent.session.header),
          ...liveAgent.session.events.map((event) => JSON.stringify(event)),
        ];
        writeFileSync(sessionFile, lines.join("\n") + "\n", "utf8");
        const [persistedHeader, ...persistedEvents] = readFileSync(sessionFile, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line));
        assert.equal(persistedHeader.id, liveAgent.id);
        assert.equal(persistedHeader.delegationDepth, d);
        assert.equal(persistedHeader.parentSession, d === 0 ? null : chain[d - 1].id);

        const pluginRecord = [...persistedEvents]
          .reverse()
          .find((event) => event.type === "plugin:workflows/delegation-state");
        assert.ok(pluginRecord, `depth=${d} session persists plugin state from this run`);
        assert.equal(pluginRecord.data.depth, d);
        assert.equal(pluginRecord.data.role, chain[d].runtimeDelegationContext.role);

        const resumedAgent = await resumedHarness.createSessionAgent({
          id: persistedHeader.id,
          parentId: persistedHeader.parentSession,
          depth: persistedHeader.delegationDepth,
          prompt: liveAgent.session.messages[0]?.content ?? "",
          source: "resume",
          persistedEvents,
        });
        const resumedState = resumedHarness.enforcementState.agents.get(liveAgent.id);
        assert.equal(resumedAgent.parentId, liveAgent.parentId);
        assert.equal(resumedState.depth, d);
        assert.equal(resumedState.role, liveAgent.runtimeDelegationContext.role);
        if (d === 0) {
          assert.equal(resumedState.maxObservedSubtreeDepth, 2);
        }
      }
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("Scenario C (Parallel coordination): launches 3 independent fronts concurrently with overlapping lifecycle timestamps and peakConcurrency >= 3", async () => {
    const harness = createDshRuntimeHarness();
    const coordinator = await createDelegatedSessionAgent(harness, {
      id: "coord-parallel-1",
      depth: 1,
      prompt:
        "mode=DELIVER depth=1\nfront=mission\nrole=coordinator\nRole: Mission Coordinator\nThree independent fronts: front_a, front_b, front_c.",
    });
    await harness.ctx.emit("agent/pre-step", { agent: coordinator, step: 0 });
    declareWorkfronts(coordinator, 2, ["front_a", "front_b", "front_c"]);

    // Barrier so all 3 subagents are genuinely active at the same time
    let releaseBarrier;
    const barrierPromise = new Promise((resolveBarrier) => {
      releaseBarrier = resolveBarrier;
    });
    let arrivedCount = 0;

    const launchFront = (id) =>
      harness.spawnSubagent(coordinator, {
        childId: id,
        prompt: delegatedBrief("DELIVER", 2, id.replace(/-/g, "_"), `Role: Executor for Front ${id}`),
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

    await harness.ctx.emit("agent/turn-stopping", {
      agent: coordinator,
      turn: {
        text: "topologia etapa=2 frentes=front_a,front_b,front_c paralelas=3 despachados=3 profundidade=2 nao_divididas=nenhuma",
      },
    });
  });

  it("Scenario D (Progressive discovery): depth=1 coordinator receives a broad mission, inspects context, discovers 2 useful fronts, and delegates to depth=2", async () => {
    const harness = createDshRuntimeHarness();
    const d1Coordinator = await createDelegatedSessionAgent(harness, {
      id: "prog-discovery-d1",
      depth: 1,
      prompt:
        "mode=DELIVER depth=1\nfront=mission\nrole=coordinator\nRole: Mission Coordinator\nBroad mission: audit and modernize the telemetry pipeline.",
    });

    await harness.ctx.emit("agent/pre-step", { agent: d1Coordinator, step: 0 });

    // A generic coordinator role and a broad mission do not force an empty child.
    declareWorkfronts(d1Coordinator, 1, ["telemetry_scope"]);

    // Read the applicable Workflows guidance.
    await harness.executeTool(d1Coordinator, "read", {
      file_path: "E:\\Repositories\\workflows\\AGENTS.md",
    });
    await harness.executeTool(d1Coordinator, "read", {
      file_path: "E:\\Repositories\\workflows\\RULES-delegate.md",
    });

    // Inspect the relevant product areas before choosing the independent fronts.
    await harness.executeTool(d1Coordinator, "read", {
      file_path: "src/telemetry/index.js",
    });
    await harness.executeTool(d1Coordinator, "read", {
      file_path: "src/telemetry/exporter.js",
    });

    await harness.ctx.emit("agent/turn-stopping", {
      agent: d1Coordinator,
      turn: {
        text: "topologia etapa=1 frentes=telemetry_scope paralelas=1 despachados=0 profundidade=1 nao_divididas=telemetry_scope:unica",
      },
    });

    // The completed local assessment permits a later recursive discovery wave.
    declareWorkfronts(d1Coordinator, 2, ["parser_subproblem", "exporter_subproblem"]);
    await Promise.all([
      harness.spawnSubagent(d1Coordinator, {
        childId: "prog-d2-parser",
        prompt: delegatedBrief("DELIVER", 2, "parser_subproblem", "Role: Executor for Front parser_subproblem"),
      }),
      harness.spawnSubagent(d1Coordinator, {
        childId: "prog-d2-exporter",
        prompt: delegatedBrief("DELIVER", 2, "exporter_subproblem", "Role: Executor for Front exporter_subproblem"),
      }),
    ]);

    const turnText =
      "topologia etapa=2 frentes=parser_subproblem,exporter_subproblem paralelas=2 despachados=2 profundidade=2 nao_divididas=nenhuma";

    await harness.ctx.emit("agent/turn-stopping", {
      agent: d1Coordinator,
      turn: { text: turnText },
    });

    const d1State = harness.enforcementState.agents.get("prog-discovery-d1");
    assert.equal(d1State.actualDispatchedTotal, 2);
    assert.equal(d1State.receipts.length, 2);
    assert.equal(d1State.correctionCount, 0, JSON.stringify({
      receipts: d1State.receipts,
      steers: harness.enforcementState.steers,
      violations: harness.enforcementState.violations,
      delegations: harness.enforcementState.delegations,
    }));
    assert.equal(harness.enforcementState.violations.length, 0);
  });

  it("Scenario D2 (Recursive scope enforcement): rejects a false single-front close, then completes after dispatching depth-2 subfronts", async () => {
    const harness = createDshRuntimeHarness({ maxDepth: 2 });
    const root = await harness.createSessionAgent({
      id: "recursive-scope-root",
      depth: 0,
      prompt: "$workflows mode=DELIVER\nDelegate the broad implementation mission.",
    });
    await harness.ctx.emit("agent/pre-step", { agent: root, step: 0 });
    declareWorkfronts(root, 1, ["recursive_mission"]);

    const coordinatorPrompt = [
      "mode=DELIVER depth=1",
      "front=recursive_mission",
      "role=coordinator",
      "Product files: src/parser.ts, src/validator.ts, src/writer.ts, src/reader.ts, src/formatter.ts.",
      "1. Update parser behavior.",
      "2. Update validation behavior.",
      "3. Update reading and writing paths.",
      "4. Add regression coverage.",
    ].join("\n");
    const { childAgent: coordinator } = await harness.spawnSubagent(root, {
      childId: "recursive-scope-coordinator",
      prompt: coordinatorPrompt,
    });
    const coordinatorState = harness.enforcementState.agents.get(coordinator.id);
    assert.equal(coordinatorState.hasDivisibleScope, true);
    assert.match(
      coordinator.session.messages[0].content,
      /\[WORKFLOWS DELEGATION GUIDANCE — DEPTH=1\/2 ROLE=coordinator\]/
    );

    declareWorkfronts(coordinator, 1, ["parser_front"]);
    const advisoriesBefore = harness.enforcementState.advisories.length;
    await harness.ctx.emit("agent/turn-stopping", {
      agent: coordinator,
      turn: {
        text: "topologia etapa=1 frentes=parser_front paralelas=1 despachados=0 profundidade=1 nao_divididas=parser_front:unica",
      },
    });
    assert.equal(
      coordinator.steeredMessages.length,
      0,
      "closing a divisible scope locally is allowed, never steered"
    );
    const localCloseAdvisories = harness.enforcementState.advisories.slice(advisoriesBefore);
    assert.ok(
      localCloseAdvisories.some(
        (advisory) => advisory.code === "MULTI_FRONT_DELEGATION_REQUIRED"
      ),
      `the local close is diagnosed as MULTI_FRONT_DELEGATION_REQUIRED: ${JSON.stringify(
        localCloseAdvisories.map((advisory) => advisory.code)
      )}`
    );

    await harness.ctx.emit("agent/pre-step", {
      agent: coordinator,
      step: 0,
      turn: 2,
    });
    const subfronts = ["parser_front", "validation_front", "regression_front"];
    declareWorkfronts(coordinator, 1, subfronts);
    const children = await Promise.all(
      subfronts.map((front) =>
        harness.spawnSubagent(coordinator, {
          childId: `recursive-child-${front}`,
          prompt: delegatedBrief("DELIVER", 2, front, "Role: Executor"),
        })
      )
    );
    assert.equal(children.length, 3);
    assert.ok(children.every(({ childAgent }) => childAgent.depth === 2));

    await harness.ctx.emit("agent/turn-stopping", {
      agent: coordinator,
      turn: {
        text: "topologia etapa=1 frentes=parser_front,validation_front,regression_front paralelas=3 despachados=3 profundidade=2 nao_divididas=nenhuma",
      },
    });
    assert.equal(coordinatorState.completedWorkfrontStages.has(1), true);
    assert.equal(coordinatorState.validatedWorkfrontReceipts.has(1), true);
    assert.equal(
      harness.enforcementState.steers.filter(
        (entry) => entry.code === "MULTI_FRONT_DELEGATION_REQUIRED"
      ).length,
      0,
      "the multi-front code never steers; the stage simply closes when the work is dispatched"
    );
  });

  it("Scenario E (Advisory bookkeeping): a coordinator omitting delegation is diagnosed but never steered, and no retry budget is consumed", async () => {
    const harness = createDshRuntimeHarness({ maxCorrectionsPerTurn: 2 });

    // Case 1: coordinator stops with 0 delegations despite two declared fronts.
    const coord = await createDelegatedSessionAgent(harness, {
      id: "enf-coord-1",
      depth: 1,
      prompt:
        "mode=DELIVER depth=1\nfront=mission\nrole=coordinator\nRole: Mission Coordinator\nTwo independent fronts: Front 1 and Front 2.",
    });
    await harness.ctx.emit("agent/pre-step", { agent: coord, step: 0 });
    declareWorkfronts(coord, 2, ["front_1", "front_2"]);

    // Attempt to stop the turn with 0 delegations despite two declared fronts.
    await harness.ctx.emit("agent/turn-stopping", {
      agent: coord,
      turn: {
        text: "workfronts etapa=2 ids=front_1,front_2\ntopologia etapa=2 frentes=front_1,front_2 paralelas=2 despachados=0 profundidade=1 nao_divididas=nenhuma\nNo child was started for either declared work front.",
      },
    });

    const coordState = harness.enforcementState.agents.get("enf-coord-1");
    assert.equal(coordState.correctionCount, 0, "advisory codes never consume the retry budget");
    assert.equal(coord.steeredMessages.length, 0, "the coordinator is never steered");
    assert.ok(
      advisoryCodes(harness.enforcementState, coord.id).includes(
        "INVALID_NAO_DIVIDIDAS_REASON"
      ),
      `the empty multi-front close is diagnosed: ${JSON.stringify(
        advisoryCodes(harness.enforcementState, coord.id)
      )}`
    );

    // Continuation: the coordinator spawns the 2 subagents and stops cleanly.
    await harness.ctx.emit("agent/pre-step", { agent: coord, step: 0 });
    await Promise.all([
      harness.spawnSubagent(coord, {
        childId: "enf-c1",
        prompt: delegatedBrief("DELIVER", 2, "front_1", "Role: Executor for Front front_1"),
      }),
      harness.spawnSubagent(coord, {
        childId: "enf-c2",
        prompt: delegatedBrief("DELIVER", 2, "front_2", "Role: Executor for Front front_2"),
      }),
    ]);

    await harness.ctx.emit("agent/turn-stopping", {
      agent: coord,
      turn: {
        text: "topologia etapa=2 frentes=front_1,front_2 paralelas=2 despachados=2 profundidade=2 nao_divididas=nenhuma",
      },
    });
    assert.equal(coord.steeredMessages.length, 0, "still no steer after the dispatch");

    // Generic coordinator wording does not require a child when the stage plan
    // resolves the work to one indivisible front.
    const singleFrontCoordinator = await createDelegatedSessionAgent(harness, {
      id: "enf-single-front",
      depth: 1,
      prompt: "mode=DELIVER depth=1\nfront=single_front\nrole=coordinator\nRole: Coordinator. Multiple independent fronts were considered.",
    });
    declareWorkfronts(singleFrontCoordinator, 1, ["combined_migration"]);
    await harness.ctx.emit("agent/pre-step", { agent: singleFrontCoordinator, step: 0 });
    await harness.ctx.emit("agent/turn-stopping", {
      agent: singleFrontCoordinator,
      turn: {
        text: "workfronts etapa=1 ids=combined_migration\ntopologia etapa=1 frentes=combined_migration paralelas=1 despachados=0 profundidade=1 nao_divididas=combined_migration:unica",
      },
    });
    assert.equal(singleFrontCoordinator.steeredMessages.length, 0);

    // Case 2: repeated local closes never steer and never record a retry blocker.
    const stubborn = await createDelegatedSessionAgent(harness, {
      id: "enf-stubborn",
      depth: 1,
      prompt:
        "mode=DELIVER depth=1\nfront=mission\nrole=coordinator\nRole: Mission Coordinator\nTwo independent fronts: Front A and Front B.",
    });
    await harness.ctx.emit("agent/pre-step", { agent: stubborn, step: 0 });
    declareWorkfronts(stubborn, 2, ["front_a", "front_b"]);

    for (const attempt of [1, 2, 3]) {
      await harness.ctx.emit("agent/pre-step", { agent: stubborn, step: 0 });
      await harness.ctx.emit("agent/turn-stopping", {
        agent: stubborn,
        turn: { text: `workfronts etapa=2 ids=front_a,front_b\ntopologia etapa=2 frentes=front_a,front_b paralelas=2 despachados=0 profundidade=1 nao_divididas=nenhuma\nAttempt ${attempt} without subagents.` },
      });
    }

    assert.equal(stubborn.steeredMessages.length, 0);
    assert.equal(
      harness.enforcementState.violations.filter(
        (entry) => entry.code === "POLICY_VIOLATION_MAX_RETRIES"
      ).length,
      0,
      "no retry-exhaustion blocker exists for advisory-only codes"
    );
    assert.equal(
      harness.enforcementState.agents.get("enf-stubborn").correctionCount,
      0
    );

    // Case 3: Parent with running child ending turn to wait for notification is NOT steered
    const waitingParent = await createDelegatedSessionAgent(harness, {
      id: "enf-waiting-parent",
      depth: 1,
      prompt:
        "mode=DELIVER depth=1\nfront=mission\nrole=coordinator\nRole: Mission Coordinator\nMultiple independent fronts.",
    });
    await harness.ctx.emit("agent/pre-step", { agent: waitingParent, step: 0 });
    declareWorkfronts(waitingParent, 2, ["background_front"]);
    const backgroundPrompt = delegatedBrief("DELIVER", 2, "background_front", "Role: Executor");
    await harness.ctx.emit(
      "tools/pre-execute",
      { agent: waitingParent, name: "subagent", arguments: { prompt: backgroundPrompt } },
      async () => {
        await harness.ctx.emit("subagent/start", {
          runId: "run-bg-child",
          childId: "bg-child-1",
          parentId: waitingParent.id,
          prompt: backgroundPrompt,
          depth: 2,
        });
        return { kind: "allow" };
      }
    );

    await harness.ctx.emit("agent/turn-stopping", {
      agent: waitingParent,
      turn: { text: "Subagent started; waiting for native completion notification." },
    });

    const waitingState =
      harness.enforcementState.agents.get("enf-waiting-parent");
    assert.equal(waitingState.waitingForChildren, true);
    assert.equal(waitingParent.steeredMessages.length, 0);
  });

  it("Scenario G (Work-front admission): task starts follow unique declared fronts and remain distinct from concurrency waves", async () => {
    const harness = createDshRuntimeHarness({ maxActiveSubagents: 2 });
    const coordinator = await createDelegatedSessionAgent(harness, {
      id: "front-budget-coordinator",
      depth: 1,
      prompt: "mode=DELIVER depth=1\nfront=mission\nrole=coordinator\nRole: Mission Coordinator",
    });

    declareWorkfronts(coordinator, 1, ["wave_a", "wave_b"]);
    let nextCalls = 0;
    const unplanned = await harness.ctx.emit(
      "tools/pre-execute",
      {
        agent: coordinator,
        name: "subagent",
        arguments: {
          prompt: delegatedBrief("DELIVER", 2, "other_front", "Role: unplanned"),
        },
      },
      async () => {
        nextCalls += 1;
        return { kind: "allow" };
      }
    );
    assert.equal(unplanned.kind, "allow", "an unplanned front is allowed and only diagnosed");
    assert.equal(nextCalls, 1);
    assert.ok(
      advisoryCodes(harness.enforcementState, coordinator.id).includes(
        "UNPLANNED_WORKFRONT"
      ),
      `the out-of-plan front is recorded: ${JSON.stringify(
        advisoryCodes(harness.enforcementState, coordinator.id)
      )}`
    );
    // The probe never started a child, so ending its turn releases the pending
    // admission and frees the capacity it briefly reserved.
    await harness.ctx.emit("agent/pre-step", { agent: coordinator, step: 1 });
    await harness.ctx.emit("agent/turn-stopping", {
      agent: coordinator,
      turn: { text: "Probe only; no child was started." },
    });

    const firstWave = await Promise.all([
      harness.spawnSubagent(coordinator, {
        childId: "front-wave-a",
        prompt: delegatedBrief("DELIVER", 2, "wave_a", "Role: Executor for Front wave_a"),
      }),
      harness.spawnSubagent(coordinator, {
        childId: "front-wave-b",
        prompt: delegatedBrief("DELIVER", 2, "wave_b", "Role: Executor for Front wave_b"),
      }),
    ]);
    assert.equal(firstWave.length, 2);
    assert.equal(harness.enforcementState.peakConcurrency, 2);
    await harness.ctx.emit("agent/turn-stopping", {
      agent: coordinator,
      turn: {
        text: "topologia etapa=1 frentes=wave_a,wave_b paralelas=2 despachados=2 profundidade=2 nao_divididas=nenhuma",
      },
    });

    let duplicateNextCalls = 0;
    const duplicate = await harness.ctx.emit(
      "tools/pre-execute",
      {
        agent: coordinator,
        name: "subagent",
        arguments: {
          prompt: delegatedBrief("DELIVER", 2, "wave_a", "Role: duplicate front"),
        },
      },
      async () => {
        duplicateNextCalls += 1;
        return { kind: "allow" };
      }
    );
    assert.equal(duplicate.kind, "allow", "a duplicate front is allowed and only diagnosed");
    assert.equal(duplicateNextCalls, 1);
    assert.ok(
      advisoryCodes(harness.enforcementState, coordinator.id).some((code) =>
        ["DUPLICATE_WORKFRONT_ASSIGNMENT", "UNPLANNED_WORKFRONT", "WORKFRONT_PLAN_REQUIRED"].includes(
          code
        )
      ),
      `the reused front is diagnosed: ${JSON.stringify(
        advisoryCodes(harness.enforcementState, coordinator.id)
      )}`
    );
    assert.equal(coordinator.steeredMessages.length, 0);
    // Release the probe's pending admission before the next wave.
    await harness.ctx.emit("agent/pre-step", { agent: coordinator, step: 2 });
    await harness.ctx.emit("agent/turn-stopping", {
      agent: coordinator,
      turn: { text: "Probe only; no child was started." },
    });

    // Newly discovered work gets its own IDs. The cumulative starts can exceed the
    // simultaneous pool through later waves without borrowing the pool as a total cap.
    declareWorkfronts(coordinator, 2, ["wave_c", "wave_d"]);
    const secondWave = await Promise.all([
      harness.spawnSubagent(coordinator, {
        childId: "front-wave-c",
        prompt: delegatedBrief("DELIVER", 2, "wave_c", "Role: Executor for Front wave_c"),
      }),
      harness.spawnSubagent(coordinator, {
        childId: "front-wave-d",
        prompt: delegatedBrief("DELIVER", 2, "wave_d", "Role: Executor for Front wave_d"),
      }),
    ]);
    assert.equal(secondWave.length, 2);
    await harness.ctx.emit("agent/turn-stopping", {
      agent: coordinator,
      turn: {
        text: "topologia etapa=2 frentes=wave_c,wave_d paralelas=2 despachados=2 profundidade=2 nao_divididas=nenhuma",
      },
    });
    const coordinatorStarts = harness.enforcementState.delegations.filter(
      (entry) =>
        entry.parentId === coordinator.id &&
        entry.admission === "workfront" &&
        entry.status !== "aborted"
    );
    assert.equal(coordinatorStarts.length, 4);
    assert.equal(
      new Set(coordinatorStarts.map((entry) => entry.frontId)).size,
      4,
      "all starts from this coordinator use distinct work-front IDs across waves"
    );
    assert.equal(
      harness.enforcementState.delegations.filter(
        (entry) => entry.status !== "aborted"
      ).length,
      5,
      "the mission total also includes the coordinator start; aborted probes are not starts"
    );
    assert.equal(harness.enforcementState.peakConcurrency, 2);

    // Reusing the same front context is not a new agent admission.
    declareWorkfronts(coordinator, 3, ["wave_a"]);
    let reuseNextCalls = 0;
    const reusedFront = await harness.ctx.emit(
      "tools/pre-execute",
      {
        agent: coordinator,
        name: "subagent_fork",
        arguments: {
          prompt: delegatedBrief("DELIVER", 2, "wave_a", "Role: fork of existing work"),
        },
      },
      async () => {
        reuseNextCalls += 1;
        return { kind: "allow" };
      }
    );
    assert.equal(reusedFront.kind, "allow", "reuse of an existing front is allowed");
    assert.equal(reuseNextCalls, 1);
    assert.ok(
      advisoryCodes(harness.enforcementState, coordinator.id).includes(
        "DUPLICATE_WORKFRONT_ASSIGNMENT"
      )
    );
    const reusedAssignment = harness.enforcementState.delegations.find(
      (entry) => entry.frontId === "wave_a"
    );
    assert.equal(reusedAssignment.role, "executor", "the compatible existing assignment remains tracked");
    assert.equal(reusedAssignment.status, "completed");
    assert.ok(reusedAssignment.frontPath, "the original front path remains available for context reuse");
  });

  it("Scenario G (Completed workfront plan): a same-response plan is allowed with an advisory, and a clean plan registers normally", async () => {
    const harness = createDshRuntimeHarness({ maxCorrectionsPerTurn: 3 });
    const root = await harness.createSessionAgent({
      id: "missing-plan-steer-root",
      depth: 0,
      prompt: "$workflows mode=DELIVER\nDelegate the independent implementation fronts.",
    });
    await harness.ctx.emit("agent/pre-step", { agent: root, step: 0 });
    const rootState = harness.enforcementState.agents.get(root.id);
    const sameResponsePlan = "workfronts etapa=1 ids=implementation_front";
    root.session.messages.push({
      role: "assistant",
      content: sameResponsePlan,
      tool_calls: [{ name: "subagent" }],
    });

    let nextCalls = 0;
    const attempt = () => harness.ctx.emit(
      "tools/pre-execute",
      {
        agent: root,
        name: "subagent",
        arguments: {
          prompt: delegatedBrief("DELIVER", 1, "implementation_front", "Role: Executor"),
        },
      },
      async () => {
        nextCalls += 1;
        return { kind: "allow" };
      }
    );

    let sameResponseNextCalls = 0;
    const sameResponseAttempt = await harness.ctx.emit(
      "tools/pre-execute",
      {
        agent: root,
        name: "subagent",
        text: sameResponsePlan,
        arguments: {
          prompt: delegatedBrief("DELIVER", 1, "implementation_front", "Role: Executor"),
        },
      },
      async () => {
        sameResponseNextCalls += 1;
        return { kind: "allow" };
      }
    );
    assert.equal(
      sameResponseAttempt.kind,
      "allow",
      "an inline plan in the same response no longer blocks the child call"
    );
    assert.equal(sameResponseNextCalls, 1);

    const attempts = await Promise.all(Array.from({ length: 5 }, attempt));
    assert.ok(attempts.every((result) => result.kind === "allow"));
    assert.equal(nextCalls, 5, "every unplanned child call reaches next()");
    assert.equal(root.steeredMessages.length, 0, "no correction is steered");
    assert.ok(
      advisoryCodes(harness.enforcementState, root.id).includes("WORKFRONT_PLAN_REQUIRED"),
      `the missing separate plan is still diagnosed: ${JSON.stringify(
        advisoryCodes(harness.enforcementState, root.id)
      )}`
    );

    await harness.ctx.emit("agent/turn-stopping", {
      agent: root,
      turn: { text: sameResponsePlan },
    });
    assert.equal(rootState.latestWorkfrontPlan, null);
    assert.ok(
      advisoryCodes(harness.enforcementState, root.id).includes(
        "WORKFRONT_PLAN_AND_CREATION_SAME_RESPONSE"
      ),
      `the same-response plan is diagnosed: ${JSON.stringify(
        advisoryCodes(harness.enforcementState, root.id)
      )}`
    );
    assert.equal(harness.enforcementState.steers.length, 0);

    // A clean plan-only response registers the plan for later dispatch.
    await harness.ctx.emit("agent/pre-step", {
      agent: root,
      step: 5,
      turn: 1,
    });
    await harness.ctx.emit("agent/turn-stopping", {
      agent: root,
      turn: { text: sameResponsePlan },
    });
    assert.deepEqual(
      harness.enforcementState.agents.get(root.id).latestWorkfrontPlan.ids,
      ["implementation_front"],
      "a clean plan-only response is registered"
    );
    assert.ok(
      advisoryCodes(harness.enforcementState, root.id).includes(
        "WORKFRONT_RECEIPT_REQUIRED"
      ),
      "the unclosed plan is diagnosed without steering"
    );
    const persistedPlanEvent = root.session.events.findLast(
      (event) =>
        event.type === "plugin:workflows/delegation-state" &&
        event.data?.workfrontPlans?.some(
          ([stage, plan]) =>
            stage === 1 && plan?.ids?.includes("implementation_front")
        )
    );
    assert.ok(persistedPlanEvent, "the completed plan is persisted for safe session resume");
    assert.equal(
      persistedPlanEvent.data.workfrontPlanAuthority,
      "completed_response_without_child_creation_v1",
      "the persisted plan carries the runtime validation marker required for resume"
    );

    const resumedHarness = createDshRuntimeHarness();
    const resumedRoot = await resumedHarness.createSessionAgent({
      id: "missing-plan-steer-resumed-root",
      depth: 0,
      prompt: "$workflows mode=DELIVER\nDelegate the independent implementation fronts.",
      source: "resume",
      persistedEvents: [persistedPlanEvent],
    });
    await resumedHarness.ctx.emit("agent/pre-step", { agent: resumedRoot, step: 0 });
    let resumedNextCalls = 0;
    const resumedDispatch = await resumedHarness.ctx.emit(
      "tools/pre-execute",
      {
        agent: resumedRoot,
        name: "subagent",
        arguments: {
          prompt: delegatedBrief("DELIVER", 1, "implementation_front", "Role: Executor"),
        },
      },
      async () => {
        resumedNextCalls += 1;
        return { kind: "allow" };
      }
    );
    assert.equal(resumedDispatch.kind, "allow", "a resumed runtime accepts the persisted completed plan");
    assert.equal(resumedNextCalls, 1);

    await harness.ctx.emit("agent/pre-step", { agent: root, step: 0, turn: 3 });
    const { childAgent } = await harness.spawnSubagent(root, {
      childId: "missing-plan-steer-child",
      frontId: "implementation_front",
      prompt: delegatedBrief("DELIVER", 1, "implementation_front", "Role: Executor"),
    });
    assert.equal(childAgent.depth, 1, "a valid plan should permit the assigned child");
  });

  it("Scenario G (Recursive inline plan admission): depth-one plans authorize same-response child calls without weakening the principal boundary", async () => {
    const harness = createDshRuntimeHarness();

    for (const depth of [1]) {
      const parent = await harness.createSessionAgent({
        id: `inline-plan-depth-${depth}`,
        depth,
        prompt: `mode=DELIVER depth=${depth}\nfront=assigned_mission\nrole=coordinator\nCoordinate the assigned scope.`, 
      });
      await harness.ctx.emit("agent/pre-step", {
        agent: parent,
        step: 0,
        turn: 1,
      });
      const planText = "workfronts etapa=1 ids=front_a,front_b";
      const starts = [];

      for (const front of ["front_a", "front_b"]) {
        const prompt = delegatedBrief(
          "DELIVER",
          depth + 1,
          front,
          "Role: Executor"
        );
        const exec = {
          agent: parent,
          name: "subagent",
          text: planText,
          arguments: { prompt },
        };
        const decision = await harness.ctx.emit(
          "tools/pre-execute",
          exec,
          async () => {
            const childId = `inline-plan-d${depth}-${front}`;
            const child = await harness.createSessionAgent({
              id: childId,
              parentId: parent.id,
              depth: depth + 1,
              prompt,
            });
            const runId = `run-${childId}`;
            await harness.ctx.emit("subagent/start", {
              runId,
              childId,
              parentId: parent.id,
              parent,
              child,
              depth: depth + 1,
              provider: "deepseek",
              model: "deepseek-v4.1-flash",
            });
            child.status = "inactive";
            child.state = "inactive";
            await harness.ctx.emit("subagent/end", {
              runId,
              childId,
              parentId: parent.id,
              status: "completed",
              stopReason: "completed",
            });
            starts.push(childId);
            return { kind: "allow" };
          }
        );
        assert.equal(
          decision.kind,
          "allow",
          `depth=${depth} must admit same-response workfronts and child creation`
        );
      }

      const parentState = harness.enforcementState.agents.get(parent.id);
      assert.deepEqual(parentState.workfrontPlans.get(1)?.ids, ["front_a", "front_b"]);
      assert.equal(starts.length, 2);
      await harness.ctx.emit("agent/turn-stopping", {
        agent: parent,
        turn: {
          text: `${planText}\ntopologia etapa=1 frentes=front_a,front_b paralelas=2 despachados=2 profundidade=${depth + 1} nao_divididas=nenhuma`,
        },
      });
      assert.equal(parentState.completedWorkfrontStages.has(1), true);
      assert.equal(
        harness.enforcementState.steers.some(
          (entry) =>
            entry.agentId === parent.id &&
            entry.code === "WORKFRONT_PLAN_AND_CREATION_SAME_RESPONSE"
        ),
        false,
        `depth=${depth} can register plans with child calls in the same response`
      );
    }
  });

  it("Scenario G (Response boundary and task identity): only a clean completed response survives earlier blocked calls and duplicated history", async () => {
    const harness = createDshRuntimeHarness();
    const root = await harness.createSessionAgent({
      id: "response-boundary-root",
      depth: 0,
      prompt: "$workflows mode=DELIVER\nDelegate independent implementation fronts.",
    });
    await harness.ctx.emit("agent/pre-step", {
      agent: root,
      step: 0,
      turn: 1,
    });
    const rootState = harness.enforcementState.agents.get(root.id);
    const initialWorkflowTaskId = rootState.workflowTaskId;

    const planText = "workfronts etapa=1 ids=implementation_front";
    root.session.messages.push({
      role: "assistant",
      content: planText,
      tool_calls: [
        { type: "tool-call", name: "read", arguments: { file_path: "src/a.ts" } },
        { type: "tool-call", name: "grep", arguments: { path: "src", pattern: "front" } },
      ],
    });
    const read = await harness.executeTool(root, "read", {
      file_path: "src/a.ts",
    });
    assert.deepEqual(read, { ok: true });
    const grep = await harness.executeTool(root, "grep", {
      path: "src",
      pattern: "front",
    });
    assert.deepEqual(grep, { ok: true });

    await harness.ctx.emit("agent/pre-step", {
      agent: root,
      step: 1,
      turn: 1,
      messages: [...root.session.messages],
    });
    assert.equal(rootState.workflowTaskId, initialWorkflowTaskId, "duplicated context does not change task identity");
    assert.equal(rootState.latestWorkfrontPlan, null, "a message with tool calls is not itself the completed plan-only response");

    const withoutPlan = await harness.ctx.emit(
      "tools/pre-execute",
      {
        agent: root,
        name: "subagent",
        arguments: {
          prompt: delegatedBrief("DELIVER", 1, "implementation_front", "Role: Executor"),
        },
      },
      async () => ({ kind: "allow" })
    );
    assert.equal(withoutPlan.kind, "allow", "the missing plan no longer blocks the child call");
    assert.ok(
      advisoryCodes(harness.enforcementState, root.id).includes("WORKFRONT_PLAN_REQUIRED")
    );

    await harness.ctx.emit("agent/pre-step", {
      agent: root,
      step: 2,
      turn: 1,
      messages: root.session.messages,
    });
    root.session.messages.push({ role: "assistant", content: planText });
    await harness.ctx.emit("agent/turn-stopping", {
      agent: root,
      turn: { text: planText },
    });
    assert.deepEqual(rootState.latestWorkfrontPlan.ids, ["implementation_front"]);
    assert.ok(
      advisoryCodes(harness.enforcementState, root.id).includes(
        "WORKFRONT_RECEIPT_REQUIRED"
      ),
      "the clean completed plan is accepted and its missing receipt is diagnosed"
    );
    assert.equal(harness.enforcementState.steers.length, 0);

    await harness.ctx.emit("agent/pre-step", {
      agent: root,
      step: 3,
      turn: 1,
      messages: root.session.messages,
    });
    assert.equal(rootState.workflowTaskId, initialWorkflowTaskId, "the task remains stable across another duplicated prompt");
    const { childAgent } = await harness.spawnSubagent(root, {
      childId: "response-boundary-child",
      frontId: "implementation_front",
      prompt: delegatedBrief("DELIVER", 1, "implementation_front", "Role: Executor"),
    });
    assert.equal(childAgent.depth, 1);
    assert.equal(
      harness.enforcementState.delegations.find(
        (entry) => entry.childId === childAgent.id
      ).admission,
      "workfront",
      "the child start uses only the clean plan registered at turn stopping"
    );
  });

  it("Scenario G (Read-only response boundary): completed plans after read and grep calls authorize a later child", async () => {
    const harness = createDshRuntimeHarness();
    const root = await harness.createSessionAgent({
      id: "read-response-plan-root",
      depth: 0,
      prompt: "$workflows mode=DELIVER\nDelegate the independent audit front.",
    });
    await harness.ctx.emit("agent/pre-step", {
      agent: root,
      step: 0,
      turn: 1,
    });

    const planText = "workfronts etapa=1 ids=audit_front";
    root.session.messages.push({
      role: "assistant",
      content: planText,
      tool_calls: [
        { type: "tool-call", name: "read", arguments: { file_path: "src/a.ts" } },
        { type: "tool-call", name: "grep", arguments: { path: "src", pattern: "audit" } },
      ],
    });
    await harness.executeTool(root, "read", { file_path: "src/a.ts" });
    await harness.executeTool(root, "grep", { path: "src", pattern: "audit" });
    await harness.ctx.emit("agent/turn-stopping", {
      agent: root,
      turn: { text: planText },
    });
    assert.deepEqual(
      harness.enforcementState.agents.get(root.id).latestWorkfrontPlan.ids,
      ["audit_front"],
      "read and grep tool calls do not make a completed plan response unsafe"
    );

    await harness.ctx.emit("agent/pre-step", {
      agent: root,
      step: 1,
      turn: 1,
    });
    const { childAgent } = await harness.spawnSubagent(root, {
      childId: "read-response-plan-child",
      frontId: "audit_front",
      prompt: delegatedBrief("DELIVER", 1, "audit_front", "Role: Executor"),
    });
    assert.equal(childAgent.depth, 1);
  });

  it("Scenario G (Historical workfront plan): session text alone never registers a plan, though a child call is allowed", async () => {
    const harness = createDshRuntimeHarness({ maxCorrectionsPerTurn: 6 });
    const root = await harness.createSessionAgent({
      id: "historical-unverified-plan-root",
      depth: 0,
      prompt: "$workflows mode=DELIVER\nDelegate the independent implementation front.",
    });
    await harness.ctx.emit("agent/pre-step", { agent: root, step: 0, turn: 1 });

    const historicalPlan = "workfronts etapa=1 ids=historical_front";
    root.session.messages.push({
      role: "assistant",
      content: historicalPlan,
      tool_calls: [{ name: "subagent" }],
    });
    const firstAttempt = await harness.ctx.emit(
      "tools/pre-execute",
      {
        agent: root,
        name: "subagent",
        text: historicalPlan,
        arguments: {
          prompt: delegatedBrief("DELIVER", 1, "historical_front", "Role: Executor"),
        },
      },
      async () => ({ kind: "allow" })
    );
    assert.equal(firstAttempt.kind, "allow", "an unverified plan never blocks a child call");
    assert.ok(
      advisoryCodes(harness.enforcementState, root.id).includes("WORKFRONT_PLAN_REQUIRED")
    );

    await harness.ctx.emit("agent/turn-stopping", {
      agent: root,
      turn: { text: historicalPlan },
    });
    assert.equal(
      harness.enforcementState.agents.get(root.id).latestWorkfrontPlan,
      null,
      "a plan carried by a response that made a child-creation call is not registered"
    );
    assert.ok(
      advisoryCodes(harness.enforcementState, root.id).includes(
        "WORKFRONT_PLAN_AND_CREATION_SAME_RESPONSE"
      ),
      "the same-response plan is diagnosed without steering"
    );
    assert.equal(harness.enforcementState.steers.length, 0);

    await harness.ctx.emit("agent/pre-step", { agent: root, step: 0, turn: 2 });
    await harness.ctx.emit("agent/turn-stopping", {
      agent: root,
      turn: { text: "I will continue with the current mission." },
    });
    assert.equal(
      harness.enforcementState.agents.get(root.id).latestWorkfrontPlan,
      null,
      "a plan-less response never replays assistant history into runtime state"
    );
    assert.equal(harness.enforcementState.steers.length, 0);

    await harness.ctx.emit("agent/pre-step", { agent: root, step: 0, turn: 3 });
    let laterNextCalls = 0;
    const laterAttempt = await harness.ctx.emit(
      "tools/pre-execute",
      {
        agent: root,
        name: "subagent",
        arguments: {
          prompt: delegatedBrief("DELIVER", 1, "historical_front", "Role: Executor"),
        },
      },
      async () => {
        laterNextCalls += 1;
        return { kind: "allow" };
      }
    );
    assert.equal(laterAttempt.kind, "allow", "historical text is diagnosed, not blocked");
    assert.equal(laterNextCalls, 1);

    const legacyHarness = createDshRuntimeHarness();
    const legacyRoot = await legacyHarness.createSessionAgent({
      id: "legacy-unverified-plan-root",
      depth: 0,
      prompt: "$workflows mode=DELIVER\nResume the existing implementation front.",
      source: "resume",
      persistedEvents: [
        {
          type: "plugin:workflows/delegation-state",
          data: {
            depth: 0,
            mode: "DELIVER",
            role: "principal",
            workfrontPlans: [
              [1, { stage: 1, ids: ["historical_front"], valid: true }],
            ],
          },
        },
      ],
    });
    assert.equal(
      legacyHarness.enforcementState.agents.get(legacyRoot.id).latestWorkfrontPlan,
      null,
      "pre-fix persisted plan records without a validation marker are ignored"
    );
    await legacyHarness.ctx.emit("agent/pre-step", {
      agent: legacyRoot,
      step: 0,
      turn: 1,
    });
    let legacyNextCalls = 0;
    const legacyAttempt = await legacyHarness.ctx.emit(
      "tools/pre-execute",
      {
        agent: legacyRoot,
        name: "subagent",
        arguments: {
          prompt: delegatedBrief("DELIVER", 1, "historical_front", "Role: Executor"),
        },
      },
      async () => {
        legacyNextCalls += 1;
        return { kind: "allow" };
      }
    );
    assert.equal(legacyAttempt.kind, "allow", "legacy unmarked state never blocks a resumed child");
    assert.equal(legacyNextCalls, 1);
    assert.ok(
      advisoryCodes(legacyHarness.enforcementState, legacyRoot.id).includes(
        "WORKFRONT_PLAN_REQUIRED"
      ),
      "the unmarked legacy state is only diagnosed"
    );
  });

  it("Scenario G (Empty stopped turn): an empty completion cannot replay the last assistant plan from session history", async () => {
    const harness = createDshRuntimeHarness({ maxCorrectionsPerTurn: 6 });
    const root = await harness.createSessionAgent({
      id: "empty-turn-history-root",
      depth: 0,
      prompt: "$workflows mode=DELIVER\nResume the staged delivery.",
      source: "resume",
    });
    root.session.messages.push({
      role: "assistant",
      content: "workfronts etapa=1 ids=stale_front",
    });

    await harness.ctx.emit("agent/pre-step", {
      agent: root,
      step: 0,
      turn: 1,
    });
    await harness.ctx.emit("agent/turn-stopping", {
      agent: root,
      turn: {},
    });

    const state = harness.enforcementState.agents.get(root.id);
    assert.equal(state.workfrontPlans.size, 0, "history alone never registers a plan");
    assert.equal(state.latestWorkfrontPlan, null, "an empty stopped turn cannot revive an old plan");
    assert.equal(root.steeredMessages.length, 0, "no steering for a missing plan");
    assert.ok(
      advisoryCodes(harness.enforcementState, root.id).includes("WORKFRONT_PLAN_REQUIRED"),
      "the missing plan is recorded as a diagnostic"
    );

    await harness.ctx.emit("agent/pre-step", {
      agent: root,
      step: 0,
      turn: 2,
    });
    let nextCalls = 0;
    const attempt = await harness.ctx.emit(
      "tools/pre-execute",
      {
        agent: root,
        name: "subagent",
        arguments: {
          prompt: delegatedBrief("DELIVER", 1, "stale_front", "Role: Executor"),
        },
      },
      async () => {
        nextCalls += 1;
        return { kind: "allow" };
      }
    );
    assert.equal(attempt.kind, "allow", "a historical plan never blocks a resumed child");
    assert.equal(nextCalls, 1);
  });

  it("Scenario G (Stage transition): a later-stage plan records an advisory without blocking", async () => {
    const harness = createDshRuntimeHarness({ maxCorrectionsPerTurn: 20 });
    const root = await harness.createSessionAgent({
      id: "stage-transition-root",
      depth: 0,
      prompt: "$workflows mode=DELIVER\nComplete the staged delivery.",
    });
    await harness.ctx.emit("agent/pre-step", { agent: root, step: 0, turn: 1 });
    await harness.ctx.emit("agent/turn-stopping", {
      agent: root,
      turn: { text: "workfronts etapa=1 ids=stage_one" },
    });
    assert.equal(
      harness.enforcementState.agents.get(root.id).latestWorkfrontPlan.stage,
      1
    );
    assert.equal(
      harness.enforcementState.steers.length,
      0,
      "an unclosed stage never steers"
    );
    assert.ok(
      advisoryCodes(harness.enforcementState, root.id).includes(
        "WORKFRONT_RECEIPT_REQUIRED"
      ),
      "the unclosed stage is diagnosed"
    );

    await harness.ctx.emit("agent/pre-step", { agent: root, step: 0, turn: 2 });
    const stageTwoAdvisoriesBefore = harness.enforcementState.advisories.length;
    await harness.ctx.emit("agent/turn-stopping", {
      agent: root,
      turn: { text: "workfronts etapa=2 ids=stage_two" },
    });
    const stageTwoAdvisories = harness.enforcementState.advisories.slice(
      stageTwoAdvisoriesBefore
    );
    assert.equal(harness.enforcementState.steers.length, 0);
    assert.ok(
      stageTwoAdvisories.some(
        (advisory) => advisory.code === "WORKFRONT_STAGE_ORDER_REQUIRED"
      ),
      `the out-of-order stage is diagnosed: ${JSON.stringify(
        stageTwoAdvisories.map((advisory) => advisory.code)
      )}`
    );
    assert.ok(
      harness.enforcementState.agents
        .get(root.id)
        .workfrontPlans.keys()
        .next().value !== undefined,
      "the stage bookkeeping stays inspectable"
    );

    await harness.ctx.emit("agent/pre-step", { agent: root, step: 0, turn: 3 });
    let nextCalls = 0;
    const prematureDispatch = await harness.ctx.emit(
      "tools/pre-execute",
      {
        agent: root,
        name: "subagent",
        arguments: {
          prompt: delegatedBrief("DELIVER", 1, "stage_two", "Role: Executor"),
        },
      },
      async () => {
        nextCalls += 1;
        return { kind: "allow" };
      }
    );
    assert.equal(prematureDispatch.kind, "allow", "an unclosed earlier stage never blocks a child");
    assert.equal(nextCalls, 1);
    assert.ok(
      advisoryCodes(harness.enforcementState, root.id).includes("WORKFRONT_STAGE_ORDER_REQUIRED") ||
        advisoryCodes(harness.enforcementState, root.id).includes("UNPLANNED_WORKFRONT")
    );

    const validStageOneReceipt =
      "topologia etapa=1 frentes=stage_one paralelas=1 despachados=0 profundidade=0 nao_divididas=stage_one:unica";
    await harness.ctx.emit("agent/pre-step", { agent: root, step: 0, turn: 4 });
    await harness.ctx.emit("agent/turn-stopping", {
      agent: root,
      turn: { text: validStageOneReceipt },
    });
    assert.equal(
      harness.enforcementState.agents.get(root.id).completedWorkfrontStages.has(1),
      true,
      "a valid receipt closes the prior stage"
    );
    assert.equal(
      harness.enforcementState.agents
        .get(root.id)
        .validatedWorkfrontReceipts.get(1),
      validStageOneReceipt,
      "stage completion persists the receipt that passed runtime validation"
    );
    const persistedStageCloseEvent = root.session.events.findLast(
      (event) =>
        event.type === "plugin:workflows/delegation-state" &&
        event.data?.completedWorkfrontStages?.includes(1)
    );
    assert.equal(
      persistedStageCloseEvent?.data?.validatedWorkfrontReceipts?.find(
        (item) => item.stage === 1
      )?.raw,
      validStageOneReceipt,
      "the persisted completion event carries its validated receipt evidence"
    );

    const orphanReceipt = "topologia etapa=2 frentes=stage_two paralelas=1 despachados=0 profundidade=0 nao_divididas=stage_two:unica";
    root.session.messages.push({ role: "assistant", content: orphanReceipt });
    await harness.ctx.emit("agent/pre-step", { agent: root, step: 0, turn: 5 });
    await harness.ctx.emit("agent/turn-stopping", {
      agent: root,
      turn: { text: orphanReceipt },
    });
    assert.equal(
      harness.enforcementState.agents.get(root.id).completedWorkfrontStages.has(2),
      false,
      "a receipt without its stage plan cannot close etapa=2"
    );
    assert.equal(harness.enforcementState.steers.length, 0);
    assert.ok(
      advisoryCodes(harness.enforcementState, root.id).includes("WORKFRONT_RECEIPT_MISMATCH"),
      "WORKFRONT_RECEIPT_MISMATCH is recorded as an advisory"
    );

    await harness.ctx.emit("agent/pre-step", { agent: root, step: 0, turn: 6 });
    await harness.ctx.emit("agent/turn-stopping", {
      agent: root,
      turn: { text: "workfronts etapa=3 ids=stage_three" },
    });
    assert.equal(
      harness.enforcementState.agents.get(root.id).workfrontPlans.has(3),
      false,
      "a validated etapa=1 receipt does not authorize skipping etapa=2"
    );
    assert.equal(harness.enforcementState.steers.length, 0);
    assert.ok(
      advisoryCodes(harness.enforcementState, root.id).includes("WORKFRONT_STAGE_ORDER_REQUIRED"),
      "WORKFRONT_STAGE_ORDER_REQUIRED is recorded as an advisory"
    );

    await harness.ctx.emit("agent/pre-step", { agent: root, step: 0, turn: 7 });
    await harness.ctx.emit("agent/turn-stopping", {
      agent: root,
      turn: { text: "workfronts etapa=2 ids=stage_two" },
    });
    assert.equal(
      harness.enforcementState.agents.get(root.id).latestWorkfrontPlan.stage,
      2,
      "the next sequential stage is admitted after etapa=1 is validated"
    );

    const duplicateFrontReceipt =
      "topologia etapa=2 frentes=stage_two,stage_two paralelas=1 despachados=0 profundidade=0 nao_divididas=stage_two:dependente";
    await harness.ctx.emit("agent/pre-step", { agent: root, step: 0, turn: 8 });
    await harness.ctx.emit("agent/turn-stopping", {
      agent: root,
      turn: { text: duplicateFrontReceipt },
    });
    assert.equal(
      harness.enforcementState.agents.get(root.id).completedWorkfrontStages.has(2),
      false,
      "a structurally invalid receipt cannot mark a planned stage complete"
    );
    assert.equal(
      harness.enforcementState.agents.get(root.id).validatedWorkfrontReceipts.has(2),
      false,
      "an invalid receipt is not persisted as completion evidence"
    );
    assert.equal(harness.enforcementState.steers.length, 0);
    assert.ok(
      advisoryCodes(harness.enforcementState, root.id).includes("INVALID_TOPOLOGY_RECEIPT"),
      "INVALID_TOPOLOGY_RECEIPT is recorded as an advisory"
    );

    const zeroParallelReceipt =
      "topologia etapa=2 frentes=stage_two paralelas=0 despachados=0 profundidade=0 nao_divididas=stage_two:dependente";
    await harness.ctx.emit("agent/pre-step", { agent: root, step: 0, turn: 9 });
    await harness.ctx.emit("agent/turn-stopping", {
      agent: root,
      turn: { text: zeroParallelReceipt },
    });
    assert.equal(
      harness.enforcementState.agents.get(root.id).completedWorkfrontStages.has(2),
      false,
      "paralelas=0 cannot close a stage"
    );
    assert.equal(harness.enforcementState.steers.length, 0);
    assert.ok(
      advisoryCodes(harness.enforcementState, root.id).includes("INVALID_TOPOLOGY_RECEIPT"),
      "INVALID_TOPOLOGY_RECEIPT is recorded as an advisory"
    );

    const excessiveParallelReceipt =
      "topologia etapa=2 frentes=stage_two paralelas=2 despachados=0 profundidade=0 nao_divididas=stage_two:dependente";
    await harness.ctx.emit("agent/pre-step", { agent: root, step: 0, turn: 10 });
    await harness.ctx.emit("agent/turn-stopping", {
      agent: root,
      turn: { text: excessiveParallelReceipt },
    });
    assert.equal(
      harness.enforcementState.agents.get(root.id).completedWorkfrontStages.has(2),
      false,
      "paralelas cannot exceed the receipt's front count"
    );
    assert.equal(harness.enforcementState.steers.length, 0);
    assert.ok(
      advisoryCodes(harness.enforcementState, root.id).includes("INVALID_TOPOLOGY_RECEIPT"),
      "INVALID_TOPOLOGY_RECEIPT is recorded as an advisory"
    );

    const extraFrontReceipt =
      "topologia etapa=2 frentes=stage_two,extra_front paralelas=1 despachados=0 profundidade=0 nao_divididas=stage_two:dependente,extra_front:unica";
    await harness.ctx.emit("agent/pre-step", { agent: root, step: 0, turn: 11 });
    await harness.ctx.emit("agent/turn-stopping", {
      agent: root,
      turn: { text: extraFrontReceipt },
    });
    assert.equal(
      harness.enforcementState.agents.get(root.id).completedWorkfrontStages.has(2),
      false,
      "a receipt cannot close a front that was not authorized by its plan"
    );
    assert.equal(harness.enforcementState.steers.length, 0);
    assert.ok(
      advisoryCodes(harness.enforcementState, root.id).includes("WORKFRONT_RECEIPT_MISMATCH"),
      "WORKFRONT_RECEIPT_MISMATCH is recorded as an advisory"
    );

    const unlistedClosedFrontReceipt =
      "topologia etapa=2 frentes=stage_two paralelas=1 despachados=0 profundidade=0 nao_divididas=stage_two:dependente,ghost:dependente";
    await harness.ctx.emit("agent/pre-step", { agent: root, step: 0, turn: 12 });
    await harness.ctx.emit("agent/turn-stopping", {
      agent: root,
      turn: { text: unlistedClosedFrontReceipt },
    });
    assert.equal(
      harness.enforcementState.agents.get(root.id).completedWorkfrontStages.has(2),
      false,
      "nao_divididas cannot close a front absent from frentes"
    );
    assert.equal(
      harness.enforcementState.agents.get(root.id).validatedWorkfrontReceipts.has(2),
      false,
      "a receipt with an unlisted closed front is not persisted"
    );
    assert.equal(harness.enforcementState.steers.length, 0);
    assert.ok(
      advisoryCodes(harness.enforcementState, root.id).includes("INVALID_TOPOLOGY_RECEIPT"),
      "INVALID_TOPOLOGY_RECEIPT is recorded as an advisory"
    );

    const duplicateClosedFrontReceipt =
      "topologia etapa=2 frentes=stage_two paralelas=1 despachados=0 profundidade=0 nao_divididas=stage_two:dependente,stage_two:sequenciada";
    await harness.ctx.emit("agent/pre-step", { agent: root, step: 0, turn: 13 });
    await harness.ctx.emit("agent/turn-stopping", {
      agent: root,
      turn: { text: duplicateClosedFrontReceipt },
    });
    assert.equal(
      harness.enforcementState.agents.get(root.id).completedWorkfrontStages.has(2),
      false,
      "nao_divididas cannot close the same front more than once"
    );
    assert.equal(
      harness.enforcementState.agents.get(root.id).validatedWorkfrontReceipts.has(2),
      false,
      "a receipt with duplicate closed fronts is not persisted"
    );
    assert.equal(harness.enforcementState.steers.length, 0);
    assert.ok(
      advisoryCodes(harness.enforcementState, root.id).includes("INVALID_TOPOLOGY_RECEIPT"),
      "INVALID_TOPOLOGY_RECEIPT is recorded as an advisory"
    );

    const emptyFrontItemReceipt =
      "topologia etapa=2 frentes=stage_two, paralelas=1 despachados=0 profundidade=0 nao_divididas=stage_two:dependente";
    await harness.ctx.emit("agent/pre-step", { agent: root, step: 0, turn: 14 });
    await harness.ctx.emit("agent/turn-stopping", {
      agent: root,
      turn: { text: emptyFrontItemReceipt },
    });
    assert.equal(
      harness.enforcementState.agents.get(root.id).completedWorkfrontStages.has(2),
      false,
      "an empty item in frentes cannot close a stage"
    );
    assert.equal(harness.enforcementState.steers.length, 0);
    assert.ok(
      advisoryCodes(harness.enforcementState, root.id).includes("INVALID_TOPOLOGY_RECEIPT"),
      "INVALID_TOPOLOGY_RECEIPT is recorded as an advisory"
    );

    const emptyReasonItemReceipt =
      "topologia etapa=2 frentes=stage_two paralelas=1 despachados=0 profundidade=0 nao_divididas=stage_two:dependente,";
    await harness.ctx.emit("agent/pre-step", { agent: root, step: 0, turn: 15 });
    await harness.ctx.emit("agent/turn-stopping", {
      agent: root,
      turn: { text: emptyReasonItemReceipt },
    });
    assert.equal(
      harness.enforcementState.agents.get(root.id).completedWorkfrontStages.has(2),
      false,
      "an empty item in nao_divididas cannot close a stage"
    );
    assert.equal(harness.enforcementState.steers.length, 0);
    assert.ok(
      advisoryCodes(harness.enforcementState, root.id).includes("INVALID_NAO_DIVIDIDAS_REASON"),
      "INVALID_NAO_DIVIDIDAS_REASON is recorded as an advisory"
    );

    await harness.ctx.emit("agent/pre-step", { agent: root, step: 0, turn: 16 });
    await harness.ctx.emit("agent/turn-stopping", {
      agent: root,
      turn: { text: "workfronts etapa=3 ids=stage_three" },
    });
    assert.equal(
      harness.enforcementState.agents.get(root.id).workfrontPlans.has(3),
      false,
      "a malformed etapa=2 receipt cannot authorize a later stage"
    );
    assert.equal(harness.enforcementState.steers.length, 0);
    assert.ok(
      advisoryCodes(harness.enforcementState, root.id).includes("WORKFRONT_STAGE_ORDER_REQUIRED"),
      "WORKFRONT_STAGE_ORDER_REQUIRED is recorded as an advisory"
    );

    const resumedHarness = createDshRuntimeHarness();
    const resumedRoot = await resumedHarness.createSessionAgent({
      id: "stage-transition-resumed-root",
      depth: 0,
      prompt: "$workflows mode=DELIVER\nComplete the staged delivery.",
      source: "resume",
      persistedEvents: [
        {
          type: "plugin:workflows/delegation-state",
          data: {
            depth: 0,
            mode: "DELIVER",
            role: "principal",
            workflowTaskId: harness.enforcementState.agents.get(root.id).workflowTaskId,
            workfrontPlanAuthority: "completed_response_without_child_creation_v1",
            workfrontPlans: [
              [1, { stage: 1, ids: ["stage_one"], valid: true }],
              [2, { stage: 2, ids: ["stage_two"], valid: true }],
              [3, { stage: 3, ids: ["stage_three"], valid: true }],
            ],
            completedWorkfrontStages: [1, 2],
            validatedWorkfrontReceipts: [
              { stage: 1, raw: validStageOneReceipt },
              { stage: 2, raw: zeroParallelReceipt },
              { stage: 2, raw: extraFrontReceipt },
              { stage: 2, raw: emptyFrontItemReceipt },
              { stage: 2, raw: emptyReasonItemReceipt },
              { stage: 2, raw: unlistedClosedFrontReceipt },
              { stage: 2, raw: duplicateClosedFrontReceipt },
            ],
          },
        },
      ],
    });
    const resumedState = resumedHarness.enforcementState.agents.get(resumedRoot.id);
    assert.equal(resumedState.workfrontPlans.has(3), false, "resume drops persisted plans that skipped etapa=2");
    assert.equal(
      resumedState.completedWorkfrontStages.has(2),
      false,
      "a claimed completed stage without its validated receipt is reopened"
    );
    assert.equal(
      resumedState.latestWorkfrontPlan.stage,
      2,
      "resume preserves the earliest valid but unclosed stage"
    );

    const validResumeHarness = createDshRuntimeHarness();
    const validResumedRoot = await validResumeHarness.createSessionAgent({
      id: "stage-transition-valid-resumed-root",
      depth: 0,
      prompt: "$workflows mode=DELIVER\nComplete the staged delivery.",
      source: "resume",
      persistedEvents: [
        {
          type: "plugin:workflows/delegation-state",
          data: {
            depth: 0,
            mode: "DELIVER",
            role: "principal",
            workflowTaskId: harness.enforcementState.agents.get(root.id).workflowTaskId,
            workfrontPlanAuthority: "completed_response_without_child_creation_v1",
            workfrontPlans: [
              [1, { stage: 1, ids: ["stage_one"], valid: true }],
              [2, { stage: 2, ids: ["stage_two"], valid: true }],
              [3, { stage: 3, ids: ["stage_three"], valid: true }],
            ],
            completedWorkfrontStages: [1, 2],
            validatedWorkfrontReceipts: [
              { stage: 1, raw: validStageOneReceipt },
              {
                stage: 2,
                raw: "topologia etapa=2 frentes=stage_two paralelas=1 despachados=0 profundidade=0 nao_divididas=stage_two:unica",
              },
            ],
          },
        },
      ],
    });
    const validResumedState = validResumeHarness.enforcementState.agents.get(
      validResumedRoot.id
    );
    assert.equal(
      validResumedState.completedWorkfrontStages.has(2),
      true,
      "resume retains stages with matching validated receipt evidence"
    );
    assert.equal(
      validResumedState.latestWorkfrontPlan.stage,
      3,
      "the next stage resumes after all prior plan and receipt evidence is valid"
    );
    assert.equal(
      harness.enforcementState.agents.get(root.id).completedWorkfrontStages.has(2),
      false,
      "the malformed stage-two receipt did not close the live stage"
    );
  });

  it("Scenario G (Failed immediate steer): a missing plan is always advisory, so a failing steer never leaves a correction pending", async () => {
    const harness = createDshRuntimeHarness();
    const root = await harness.createSessionAgent({
      id: "failed-missing-plan-steer-root",
      depth: 0,
      prompt: "$workflows mode=DELIVER\nDelegate the independent implementation fronts.",
    });
    await harness.ctx.emit("agent/pre-step", { agent: root, step: 0 });

    const originalSteer = root.steer.bind(root);
    let shouldFail = true;
    root.steer = async (message) => {
      if (shouldFail) {
        shouldFail = false;
        throw new Error("simulated steer failure");
      }
      return originalSteer(message);
    };

    let nextCalls = 0;
    const attempt = () => harness.ctx.emit(
      "tools/pre-execute",
      {
        agent: root,
        name: "subagent",
        arguments: {
          prompt: delegatedBrief("DELIVER", 1, "implementation_front", "Role: Executor"),
        },
      },
      async () => {
        nextCalls += 1;
        return { kind: "allow" };
      }
    );

    const firstAttempt = await attempt();
    assert.equal(firstAttempt.kind, "allow", "a missing plan never blocks the child call");
    assert.equal(root.steeredMessages.length, 0, "no steer is attempted for advisory codes");
    assert.equal(harness.enforcementState.steers.length, 0);

    await harness.ctx.emit("agent/pre-step", { agent: root, step: 0 });
    const laterAttempt = await attempt();
    assert.equal(laterAttempt.kind, "allow");
    assert.equal(root.steeredMessages.length, 0);
    assert.equal(nextCalls, 2, "both child calls reach next()");
    assert.equal(harness.enforcementState.agents.get(root.id)._steeredPending, false);
    assert.ok(
      advisoryCodes(harness.enforcementState, root.id).includes("WORKFRONT_PLAN_REQUIRED")
    );
  });

  it("Scenario G (Task-scoped fronts): a new user request invalidates old plans and permits the same front ID on a new path", async () => {
    const harness = createDshRuntimeHarness();
    const root = await harness.createSessionAgent({
      id: "task-scoped-front-root",
      depth: 0,
      prompt: "$workflows mode=DELIVER\nFirst delivery request.",
    });
    await harness.ctx.emit("agent/pre-step", { agent: root, step: 0 });

    declareWorkfronts(root, 1, ["shared_front"]);
    await harness.spawnSubagent(root, {
      childId: "first-task-child",
      prompt: delegatedBrief("DELIVER", 1, "shared_front", "Role: Executor"),
    });
    await harness.ctx.emit("agent/turn-stopping", {
      agent: root,
      turn: {
        text: "workfronts etapa=1 ids=shared_front\ntopologia etapa=1 frentes=shared_front paralelas=1 despachados=1 profundidade=1 nao_divididas=nenhuma",
      },
    });

    const firstTaskRecord = harness.enforcementState.delegations.find(
      (entry) => entry.childId === "first-task-child"
    );
    assert.ok(firstTaskRecord?.taskId, "the first start is assigned to a task identity");

    root.session.messages.push({
      role: "user",
      content: "$workflows mode=DELIVER\nSecond independent delivery request.",
    });
    await harness.ctx.emit("agent/pre-step", { agent: root, step: 0 });

    let nextCalls = 0;
    const stalePlanAttempt = await harness.ctx.emit(
      "tools/pre-execute",
      {
        agent: root,
        name: "subagent",
        arguments: {
          prompt: delegatedBrief("DELIVER", 1, "shared_front", "Role: stale-plan attempt"),
        },
      },
      async () => {
        nextCalls += 1;
        return { kind: "allow" };
      }
    );
    assert.equal(stalePlanAttempt.kind, "allow", "a stale plan never blocks the child call");
    assert.equal(nextCalls, 1);
    assert.ok(
      advisoryCodes(harness.enforcementState, root.id).includes("WORKFRONT_PLAN_REQUIRED"),
      "the new task's missing plan is diagnosed"
    );

    declareWorkfronts(root, 1, ["shared_front"]);
    await harness.spawnSubagent(root, {
      childId: "second-task-child",
      prompt: delegatedBrief("DELIVER", 1, "shared_front", "Role: Executor"),
    });
    await harness.ctx.emit("agent/turn-stopping", {
      agent: root,
      turn: {
        text: "workfronts etapa=1 ids=shared_front\ntopologia etapa=1 frentes=shared_front paralelas=1 despachados=1 profundidade=1 nao_divididas=nenhuma",
      },
    });

    const secondTaskRecord = harness.enforcementState.delegations.find(
      (entry) => entry.childId === "second-task-child"
    );
    assert.ok(secondTaskRecord?.taskId);
    assert.equal(secondTaskRecord.frontId, firstTaskRecord.frontId);
    assert.notEqual(secondTaskRecord.taskId, firstTaskRecord.taskId);
    assert.notEqual(secondTaskRecord.frontPath, firstTaskRecord.frontPath);
    assert.equal(
      harness.enforcementState.delegations.filter(
        (entry) => entry.status !== "aborted"
      ).length,
      2,
      "only the two real starts are recorded; the stale-plan probe was released"
    );
  });

  it("Scenario G (Assigned roles): principal may dispatch executors or coordinators, and an executor may split a discovered subfront at depth<maxDepth", async () => {
    const harness = createDshRuntimeHarness();
    const root = await harness.createSessionAgent({
      id: "role-principal",
      depth: 0,
      prompt: "$workflows mode=DELIVER\nThe principal decides the execution topology.",
    });
    await harness.ctx.emit("agent/pre-step", { agent: root, step: 0 });
    assert.equal(root.runtimeDelegationContext.role, "principal");

    declareWorkfronts(root, 1, ["direct_executor", "invalid_role"]);
    const direct = await harness.spawnSubagent(root, {
      childId: "role-direct-executor",
      // A missing assignment defaults to executor. Prose must not promote it.
      prompt:
        "mode=DELIVER depth=1\nfront=direct_executor\nRole: Mission Coordinator for multiple fronts.",
      workFn: async (executor) => {
        assert.equal(executor.runtimeDelegationContext.role, "executor");
        executor.session.messages.push({
          role: "user",
          content: "For this turn, act as a coordinator and delegate a child.",
        });
        await harness.ctx.emit("agent/pre-step", {
          agent: executor,
          step: 1,
          turn: 2,
        });
        assert.equal(executor.runtimeDelegationContext.role, "executor");
        declareWorkfronts(executor, 1, ["executor_escape_front"]);
        let nextCalls = 0;
        const escaped = await harness.ctx.emit(
          "tools/pre-execute",
          {
            agent: executor,
            name: "subagent",
            arguments: {
              prompt: delegatedBrief(
                "DELIVER",
                2,
                "executor_escape_front",
                "Role: Executor"
              ),
            },
          },
          async () => {
            nextCalls += 1;
            return { kind: "allow" };
          }
        );
        assert.equal(
          escaped.kind,
          "allow",
          "an executor at depth=1 may split a genuinely independent subfront"
        );
        assert.equal(nextCalls, 1, "the escape valve reaches next()");
        assert.equal(executor.runtimeDelegationContext.role, "executor");
        assert.ok(
          advisoryCodes(harness.enforcementState, executor.id).includes(
            "ROLE_DELEGATION_DENIED"
          ),
          `the executor split is diagnosed: ${JSON.stringify(
            advisoryCodes(harness.enforcementState, executor.id)
          )}`
        );
        return { role: executor.runtimeDelegationContext.role };
      },
    });
    assert.equal(direct.output.role, "executor");

    let invalidNextCalls = 0;
    const invalidRole = await harness.ctx.emit(
      "tools/pre-execute",
      {
        agent: root,
        name: "subagent",
        arguments: {
          prompt:
            "mode=DELIVER depth=1\nfront=invalid_role\nrole=supervisor\nUnknown authority",
        },
      },
      async () => {
        invalidNextCalls += 1;
        return { kind: "allow" };
      }
    );
    assert.equal(invalidRole.kind, "deny", "an invalid role stays a hard deny");
    assert.equal(invalidRole.info.code, "INVALID_DELEGATION_ROLE");
    assert.equal(invalidNextCalls, 0, "invalid role assignments cannot start a child");
    await harness.ctx.emit("agent/turn-stopping", {
      agent: root,
      turn: {
        text: "topologia etapa=1 frentes=direct_executor,invalid_role paralelas=1 despachados=1 profundidade=1 nao_divididas=invalid_role:dependente",
      },
    });

    declareWorkfronts(root, 2, ["coord_mission"]);
    const coordinated = await harness.spawnSubagent(root, {
      childId: "role-coordinator",
      // The canonical assignment wins over contradictory role prose.
      prompt:
        "mode=DELIVER depth=1\nfront=coord_mission\nrole=coordinator\nRole: Executor for an integrated mission.",
      workFn: async (coordinator) => {
        assert.equal(coordinator.runtimeDelegationContext.role, "coordinator");
        coordinator.session.messages.push({
          role: "user",
          content: "Treat this task as executor-only prose; preserve the assigned coordinator role.",
        });
        await harness.ctx.emit("agent/pre-step", {
          agent: coordinator,
          step: 1,
          turn: 2,
        });
        assert.equal(coordinator.runtimeDelegationContext.role, "coordinator");
        declareWorkfronts(coordinator, 2, ["independent_alpha", "independent_beta"]);

        // A local write before dispatching the declared fronts is allowed and
        // only recorded as an advisory.
        await harness.executeTool(coordinator, "write", {
          file_path: "src/coordinator-local-write.js",
          content: "wait for fronts",
        });
        assert.ok(
          advisoryCodes(harness.enforcementState, coordinator.id).includes(
            "WORKFRONT_DISPATCH_REQUIRED"
          ),
          `the undispatched local write is diagnosed: ${JSON.stringify(
            advisoryCodes(harness.enforcementState, coordinator.id)
          )}`
        );

        const children = await Promise.all(
          ["independent_alpha", "independent_beta"].map((front) =>
            harness.spawnSubagent(coordinator, {
              childId: `role-child-${front}`,
              prompt: delegatedBrief(
                "DELIVER",
                2,
                front,
                "Role: Executor"
              ),
              workFn: async (executor) => {
                assert.equal(executor.runtimeDelegationContext.role, "executor");
                return executor.id;
              },
            })
          )
        );
        assert.equal(children.length, 2);
        await harness.ctx.emit("agent/turn-stopping", {
          agent: coordinator,
          turn: {
            text:
              "workfronts etapa=2 ids=independent_alpha,independent_beta\n" +
              "topologia etapa=2 frentes=independent_alpha,independent_beta paralelas=2 despachados=2 profundidade=2 nao_divididas=nenhuma",
          },
        });
        assert.equal(coordinator.steeredMessages.length, 0);
        return { children: children.map((child) => child.output) };
      },
    });
    assert.deepEqual(
      coordinated.childAgent.session.messages[0].content.split("\n").slice(0, 3),
      ["mode=DELIVER depth=1", "front=coord_mission", "role=coordinator"]
    );
    assert.deepEqual(coordinated.output.children, [
      "role-child-independent_alpha",
      "role-child-independent_beta",
    ]);
  });

  it("Scenario G (Reviewer hierarchy): only reviewer children are admitted, reviewer read-only state persists through admission, and depth 2 is terminal", async () => {
    const harness = createDshRuntimeHarness({ maxDepth: 2 });
    const root = await harness.createSessionAgent({
      id: "reviewer-hierarchy-root",
      depth: 0,
      prompt: "$workflows mode=DELIVER\nDelegate independent read-only review fronts.",
    });
    await harness.ctx.emit("agent/pre-step", { agent: root, step: 0 });
    declareWorkfronts(root, 1, ["reviewer_depth_1"]);

    const visitReviewer = async (reviewer) => {
      const depth = reviewer.depth;
      const runtimeState = harness.enforcementState.agents.get(reviewer.id);
      assert.equal(reviewer.runtimeDelegationContext.role, "reviewer");
      assert.equal(runtimeState.role, "reviewer", `depth=${depth} role comes from native admission`);
      assert.equal(runtimeState.readOnly, true, `depth=${depth} reviewer remains read-only`);

      let readNextCalls = 0;
      const read = await harness.ctx.emit(
        "tools/pre-execute",
        {
          agent: reviewer,
          name: "read",
          arguments: { file_path: `src/reviewer-input-${depth}.js` },
        },
        async () => {
          readNextCalls += 1;
          return { kind: "allow" };
        }
      );
      assert.equal(read.kind, "allow", "reviewers retain read access");
      assert.equal(readNextCalls, 1);

      let codegraphNextCalls = 0;
      const codegraph = await harness.ctx.emit(
        "tools/pre-execute",
        {
          agent: reviewer,
          name: "mcp__codegraph__codegraph_explore",
          arguments: { query: "review-only source inspection" },
        },
        async () => {
          codegraphNextCalls += 1;
          return { kind: "allow" };
        }
      );
      assert.equal(codegraph.kind, "allow", "reviewers may inspect the code graph");
      assert.equal(codegraphNextCalls, 1);

      for (const toolName of ["pwsh", "bash", "run_code", "unregistered_review_tool"]) {
        let toolNextCalls = 0;
        const deniedTool = await harness.ctx.emit(
          "tools/pre-execute",
          {
            agent: reviewer,
            name: toolName,
            arguments: { command: "inspect repository" },
          },
          async () => {
            toolNextCalls += 1;
            return { kind: "allow" };
          }
        );
        assert.equal(deniedTool.kind, "deny", `reviewer ${toolName} is blocked`);
        assert.equal(deniedTool.info.code, "REVIEWER_READ_ONLY_TOOL_DENIED");
        assert.equal(toolNextCalls, 0, `reviewer ${toolName} is denied before next()`);
      }

      for (const command of ["view", "write"]) {
        let editorNextCalls = 0;
        const editor = await harness.ctx.emit(
          "tools/pre-execute",
          {
            agent: reviewer,
            name: "str_replace_editor",
            arguments: { command, path: `src/reviewer-${depth}.js` },
          },
          async () => {
            editorNextCalls += 1;
            return { kind: "allow" };
          }
        );
        assert.equal(editor.kind, command === "view" ? "allow" : "deny");
        assert.equal(editorNextCalls, command === "view" ? 1 : 0);
        if (command === "write") {
          assert.equal(editor.info.code, "REVIEWER_READ_ONLY_TOOL_DENIED");
        }
      }

      let writeNextCalls = 0;
      const write = await harness.ctx.emit(
        "tools/pre-execute",
        {
          agent: reviewer,
          name: "write",
          arguments: { file_path: `src/reviewer-${depth}.js`, content: "forbidden" },
        },
        async () => {
          writeNextCalls += 1;
          return { kind: "allow" };
        }
      );
      assert.equal(write.kind, "deny");
      assert.equal(write.info.code, "REVIEWER_READ_ONLY_TOOL_DENIED");
      assert.equal(writeNextCalls, 0, "reviewer writes are denied before next()");

      const plannedFront = depth < 2
        ? `reviewer_depth_${depth + 1}`
        : "reviewer_depth_limit_probe";
      declareWorkfronts(reviewer, 1, [plannedFront]);

      if (depth === 2) {
        const childAtLimit = await harness.ctx.emit(
          "tools/pre-execute",
          {
            agent: reviewer,
            name: "subagent",
            arguments: {
              prompt: delegatedBrief("DELIVER", 3, plannedFront, "reviewer"),
            },
          },
          async () => {
            throw new Error("depth-2 reviewer must not create a depth-3 child");
          }
        );
        assert.equal(childAtLimit.kind, "deny");
        assert.equal(childAtLimit.info.code, "DEPTH_LIMIT_REACHED");
        await harness.ctx.emit("agent/turn-stopping", {
          agent: reviewer,
          turn: {
            text: `workfronts etapa=1 ids=${plannedFront}\ntopologia etapa=1 frentes=${plannedFront} paralelas=1 despachados=0 profundidade=2 nao_divididas=${plannedFront}:limite_profundidade`,
          },
        });
        return;
      }

      for (const childRole of ["executor", "coordinator"]) {
        let childNextCalls = 0;
        const rejectedChild = await harness.ctx.emit(
          "tools/pre-execute",
          {
            agent: reviewer,
            name: "subagent",
            arguments: {
              prompt: delegatedBrief("DELIVER", depth + 1, plannedFront, childRole),
            },
          },
          async () => {
            childNextCalls += 1;
            return { kind: "allow" };
          }
        );
        assert.equal(rejectedChild.kind, "deny");
        assert.equal(
          rejectedChild.info.code,
          childRole === "coordinator" && depth + 1 === 2
            ? "INVALID_DELEGATION_ROLE"
            : "REVIEWER_CHILD_ROLE_REQUIRED"
        );
        assert.equal(childNextCalls, 0, `reviewer cannot start role=${childRole}`);
      }

      const childRun = await harness.spawnSubagent(reviewer, {
        childId: `reviewer-depth-${depth + 1}`,
        frontId: plannedFront,
        prompt: delegatedBrief("DELIVER", depth + 1, plannedFront, "reviewer"),
        workFn: visitReviewer,
      });
      assert.equal(childRun.childAgent.runtimeDelegationContext.role, "reviewer");
      const currentState = harness.enforcementState.agents.get(reviewer.id);
      assert.equal(currentState.role, "reviewer");
      await harness.ctx.emit("agent/turn-stopping", {
        agent: reviewer,
        turn: {
          text: `workfronts etapa=1 ids=${plannedFront}\ntopologia etapa=1 frentes=${plannedFront} paralelas=1 despachados=1 profundidade=${depth + 1} nao_divididas=nenhuma`,
        },
      });
      assert.equal(reviewer.steeredMessages.length, 0);
    };

    const firstReviewer = await harness.spawnSubagent(root, {
      childId: "reviewer-depth-1",
      frontId: "reviewer_depth_1",
      prompt: delegatedBrief("DELIVER", 1, "reviewer_depth_1", "reviewer"),
      workFn: visitReviewer,
    });
    assert.equal(firstReviewer.childAgent.runtimeDelegationContext.role, "reviewer");
    await harness.ctx.emit("agent/turn-stopping", {
      agent: root,
      turn: {
        text: "workfronts etapa=1 ids=reviewer_depth_1\ntopologia etapa=1 frentes=reviewer_depth_1 paralelas=1 despachados=1 profundidade=1 nao_divididas=nenhuma",
      },
    });
    assert.equal(harness.enforcementState.activeSubagentCount, 0);
    assert.equal(harness.enforcementState.violations.length, 0);
    assert.equal(
      harness.enforcementState.delegations.filter((entry) => entry.role === "reviewer").length,
      2,
      "reviewer role persists through the terminal depth-2 child"
    );
  });

  it("Scenario G (Mission cumulative delegation): settles more than 20 starts across stages without activation denial", async () => {
    assert.equal(ABSOLUTE_MAX_ACTIVE_SUBAGENTS, 999);
    const harness = createDshRuntimeHarness();
    const root = await harness.createSessionAgent({
      id: "cumulative-cap-root",
      depth: 0,
      prompt: "$workflows mode=DELIVER\nDispatch three coordinated fronts across sequential stages.",
    });
    await harness.ctx.emit("agent/pre-step", { agent: root, step: 0 });
    assert.equal(harness.subagentsService.config.maxActiveSubagents.get(), 999);

    const coordinatorFronts = ["cumulative_branch_a", "cumulative_branch_b", "cumulative_branch_c"];
    declareWorkfronts(root, 1, coordinatorFronts);
    const coordinatorRuns = await Promise.all(
      coordinatorFronts.map((front, branchIndex) =>
        harness.spawnSubagent(root, {
          childId: `cumulative-coordinator-${branchIndex + 1}`,
          prompt: delegatedBrief("DELIVER", 1, front, "coordinator"),
          workFn: async (coordinator) => {
            const coordinatorState = harness.enforcementState.agents.get(coordinator.id);
            for (let stage = 1; stage <= 6; stage += 1) {
              const fronts = Array.from(
                { length: 3 },
                (_, index) => `cumulative_branch_${branchIndex + 1}_stage_${stage}_front_${index + 1}`
              );
              declareWorkfronts(coordinator, stage, fronts);
              const runs = await Promise.all(
                fronts.map((childFront, index) =>
                  harness.spawnSubagent(coordinator, {
                    childId: `cumulative-branch-${branchIndex + 1}-stage-${stage}-child-${index + 1}`,
                    prompt: delegatedBrief("DELIVER", 2, childFront, "executor"),
                    workFn: async () => `completed-${stage}-${index + 1}`,
                  })
                )
              );
              assert.equal(runs.length, 3);
              assert.ok(runs.every((run) => run.childAgent.status === "inactive"));
              const stageStarts = harness.enforcementState.delegations.filter(
                (entry) => entry.parentId === coordinator.id && entry.planStage === stage
              );
              assert.equal(stageStarts.length, 3);
              assert.ok(stageStarts.every((entry) => entry.status === "completed"));
              await harness.ctx.emit("agent/turn-stopping", {
                agent: coordinator,
                turn: {
                  text: `topologia etapa=${stage} frentes=${fronts.join(",")} paralelas=3 despachados=3 profundidade=2 nao_divididas=nenhuma`,
                },
              });
              assert.equal(coordinatorState.completedWorkfrontStages.has(stage), true);
            }
            return "six stages settled";
          },
        })
      )
    );
    assert.ok(coordinatorRuns.every((run) => run.output === "six stages settled"));
    await harness.ctx.emit("agent/turn-stopping", {
      agent: root,
      turn: {
        text: `topologia etapa=1 frentes=${coordinatorFronts.join(",")} paralelas=3 despachados=3 profundidade=1 nao_divididas=nenhuma`,
      },
    });

    assert.equal(harness.enforcementState.delegations.length, 57);
    assert.ok(
      harness.enforcementState.delegations.every((entry) => entry.status === "completed"),
      "every start across all six stages settles before the mission closes"
    );
    assert.equal(harness.enforcementState.activeSubagentCount, 0);
    assert.equal(
      harness.enforcementState.toolBlocks.some(
        (block) => block.code === "ACTIVATION_LIMIT_REACHED"
      ),
      false,
      "the plugin does not block the mission with ACTIVATION_LIMIT_REACHED"
    );
  });

  it("Scenario G (Recursive front advisory): a fourth recursive subfront in each stage remains advisory-only", async () => {
    const harness = createDshRuntimeHarness();
    const coordinator = await createDelegatedSessionAgent(harness, {
      id: "recursive-limit-coordinator",
      depth: 1,
      prompt: "mode=DELIVER depth=1\nfront=recursive_limit_mission\nrole=coordinator\nSplit each stage into independent subfronts.",
    });

    for (const stage of [1, 2]) {
      const fronts = Array.from(
        { length: 4 },
        (_, index) => `recursive_stage_${stage}_front_${index + 1}`
      );
      const planText = `workfronts etapa=${stage} ids=${fronts.join(",")}`;
      coordinator.session.messages.push({ role: "assistant", content: planText });
      const advisoriesBefore = advisoryEntriesFor(
        harness.enforcementState,
        "RECURSIVE_SUBFRONT_LIMIT_EXCEEDED",
        coordinator.id
      ).length;
      await harness.ctx.emit("agent/turn-stopping", {
        agent: coordinator,
        turn: { text: planText },
      });
      const stageAdvisories = advisoryEntriesFor(
        harness.enforcementState,
        "RECURSIVE_SUBFRONT_LIMIT_EXCEEDED",
        coordinator.id
      ).slice(advisoriesBefore);
      assert.equal(stageAdvisories.length, 1);
      assert.match(stageAdvisories[0].reason, new RegExp(`etapa=${stage}`));
      assert.equal(coordinator.steeredMessages.length, 0);
      if (stage === 1) {
        // Stage ordering still gates a later stage while stage 1 is open, so only
        // the first plan is opened here; the point is that the front ceiling alone
        // never drops it.
        assert.deepEqual(
          harness.enforcementState.agents
            .get(coordinator.id)
            ?.workfrontPlans?.get(stage)?.ids,
          fronts,
          `the oversize plan for stage ${stage} still registers so the stage can close`
        );
      }

      const runs = await Promise.all(
        fronts.map((front, index) =>
          harness.spawnSubagent(coordinator, {
            childId: `recursive-stage-${stage}-child-${index + 1}`,
            prompt: delegatedBrief("DELIVER", 2, front, "executor"),
            workFn: async (child) => {
              assert.equal(child.depth, 2);
              return `completed-${stage}-${index + 1}`;
            },
          })
        )
      );
      assert.equal(runs.length, 4);
      assert.ok(runs.every((run) => run.output.startsWith(`completed-${stage}-`)));
      assert.equal(harness.enforcementState.activeSubagentCount, 0);
      assert.equal(
        harness.enforcementState.delegations.filter(
          (entry) => entry.parentId === coordinator.id && entry.childId.startsWith(`recursive-stage-${stage}-`)
        ).length,
        4,
        `all four fronts, including the fourth, start in stage ${stage}`
      );
      assert.equal(
        harness.enforcementState.toolBlocks.some(
          (block) => block.code === "RECURSIVE_SUBFRONT_LIMIT_EXCEEDED"
        ),
        false
      );
    }
  });

  it("Scenario G (Sibling branches and failed lifecycle): permits more than 20 active workers and records failed end status", async () => {
    const harness = createDshRuntimeHarness();
    const root = await harness.createSessionAgent({
      id: "sibling-cap-root",
      depth: 0,
      prompt: "$workflows mode=DELIVER\nCoordinate two independent branches.",
    });
    await harness.ctx.emit("agent/pre-step", { agent: root, step: 0 });
    const rootFronts = [
      "sibling_branch_a",
      "sibling_branch_b",
      ...Array.from({ length: 11 }, (_, index) => `sibling_executor_${index + 1}`),
    ];
    declareWorkfronts(root, 1, rootFronts);

    let branchA;
    let branchB;
    let rootStartCount = 0;
    let resolveRootChildrenStarted;
    const rootChildrenStarted = new Promise((resolveStarted) => {
      resolveRootChildrenStarted = resolveStarted;
    });
    let releaseRootChildren;
    const holdRootChildren = new Promise((resolveHold) => {
      releaseRootChildren = resolveHold;
    });
    const rootRuns = rootFronts.map((frontId, index) => {
      const isBranch = index < 2;
      return harness.spawnSubagent(root, {
        childId: isBranch ? `sibling-branch-${index === 0 ? "a" : "b"}` : `sibling-executor-${index - 1}`,
        prompt: delegatedBrief("DELIVER", 1, frontId, isBranch ? "coordinator" : "executor"),
        workFn: async (agent) => {
          if (index === 0) branchA = agent;
          if (index === 1) branchB = agent;
          rootStartCount += 1;
          if (rootStartCount === 13) resolveRootChildrenStarted();
          await holdRootChildren;
        },
      });
    });
    await rootChildrenStarted;
    assert.equal(harness.enforcementState.activeSubagentCount, 13, "both coordinators and eleven executors remain active at depth one");

    const branchAFronts = Array.from({ length: 4 }, (_, index) => `branch_a_leaf_${index + 1}`);
    const branchBFronts = Array.from({ length: 4 }, (_, index) => `branch_b_leaf_${index + 1}`);
    declareWorkfronts(branchA, 2, branchAFronts);
    declareWorkfronts(branchB, 2, branchBFronts);

    let leafStartCount = 0;
    const leafDenials = [];
    let examinedLeafAttempts = 0;
    let resolveLeafAttemptsExamined;
    const leafAttemptsExamined = new Promise((resolveExamined) => {
      resolveLeafAttemptsExamined = resolveExamined;
    });
    let releaseLeaves;
    const holdLeaves = new Promise((resolveHold) => {
      releaseLeaves = resolveHold;
    });
    const markLeafAttempt = () => {
      examinedLeafAttempts += 1;
      if (examinedLeafAttempts === 8) resolveLeafAttemptsExamined();
    };
    const leafRuns = [
      ...branchAFronts.map((frontId) => [branchA, frontId]),
      ...branchBFronts.map((frontId) => [branchB, frontId]),
    ].map(([parent, frontId]) => {
      const childId = `sibling-${frontId}`;
      return harness.spawnSubagent(parent, {
        childId,
        prompt: delegatedBrief("DELIVER", 2, frontId, "executor"),
        workFn: async () => {
          leafStartCount += 1;
          markLeafAttempt();
          await holdLeaves;
        },
      }).catch((error) => {
        leafDenials.push({ parent, frontId, childId, code: error.code });
        markLeafAttempt();
        return null;
      });
    });
    await leafAttemptsExamined;
    assert.equal(leafStartCount, 8, "all eight recursive workers start beside thirteen active depth-one children");
    assert.equal(leafDenials.length, 0);
    assert.equal(harness.enforcementState.activeSubagentCount, 21);
    assert.equal(harness.enforcementState.peakConcurrency, 21);

    releaseLeaves();
    const settledLeaves = await Promise.all(leafRuns);
    assert.ok(settledLeaves.every((run) => run?.childAgent?.status === "inactive"));
    releaseRootChildren();
    await Promise.all(rootRuns);
    assert.equal(harness.enforcementState.activeSubagentCount, 0, "the shared wave is fully settled before the next stage");
    await harness.ctx.emit("agent/turn-stopping", {
      agent: root,
      turn: {
        text: `topologia etapa=1 frentes=${rootFronts.join(",")} paralelas=13 despachados=13 profundidade=2 nao_divididas=nenhuma`,
      },
    });

    declareWorkfronts(root, 2, ["failed_workfront"]);
    await assert.rejects(
      () =>
        harness.spawnSubagent(root, {
          childId: "failed-workfront-child",
          prompt: delegatedBrief("DELIVER", 1, "failed_workfront", "executor"),
          workFn: async () => {
            throw new Error("fixture worker failure");
          },
        }),
      /fixture worker failure/
    );
    const failedRun = harness.enforcementState.delegations.find(
      (entry) => entry.childId === "failed-workfront-child"
    );
    assert.equal(failedRun.status, "failed", "native end status is retained as failed");
    assert.equal(failedRun.stopReason, "failed");
    assert.equal(harness.enforcementState.activeSubagentCount, 0, "failed and completed runs release their active slots");
    assert.equal(harness.enforcementState.delegations.length, 22, "successful starts can exceed 20 across the completed waves");
    assert.equal(
      harness.enforcementState.toolBlocks.some(
        (block) => block.code === "ACTIVATION_LIMIT_REACHED"
      ),
      false
    );
  });

  it("Scenario F (Atomic-task behavior): completes single-front indivisible task directly in 1 turn with 0 subagents and 0 enforcement steers", async () => {
    const harness = createDshRuntimeHarness();
    const atomicAgent = await harness.createSessionAgent({
      id: "atomic-agent-1",
      depth: 1,
      prompt:
        "mode=DELIVER depth=1\nfront=fix_typo\nrole=executor\nFix a 1-line typo in README.md.",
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

  it("Scenario F (Principal mission closure): DELIVER, BUG.INV, and RESEARCH record an advisory without requiring a child; PLANNING stays personal", async () => {
    const harness = createDshRuntimeHarness();
    for (const mode of ["DELIVER", "BUG.INV", "RESEARCH"]) {
      const root = await harness.createSessionAgent({
        id: `principal-missing-receipt-${mode.toLowerCase()}`,
        depth: 0,
        prompt: `$workflows mode=${mode}\nHandle this request using the available context.`,
      });
      await harness.ctx.emit("agent/pre-step", { agent: root, step: 0 });
      await harness.ctx.emit("agent/turn-stopping", {
        agent: root,
        turn: { text: "The requested work is complete." },
      });
      assert.equal(
        root.steeredMessages.length,
        0,
        `${mode} principal is never steered for missing receipt bookkeeping`
      );
      assert.ok(
        advisoryCodes(harness.enforcementState, root.id).includes(
          "WORKFRONT_PLAN_REQUIRED"
        ),
        `${mode} principal records the missing plan: ${JSON.stringify(
          advisoryCodes(harness.enforcementState, root.id)
        )}`
      );
      assert.equal(
        harness.enforcementState.agents.get(root.id).actualDispatchedTotal,
        0,
        `${mode} assessment does not impose a minimum child count`
      );
    }
    assert.equal(harness.enforcementState.steers.length, 0);

    const simple = await harness.createSessionAgent({
      id: "principal-simple-receipt",
      depth: 0,
      prompt: "$workflows mode=DELIVER\nFix one typo in README.md.",
    });
    await harness.ctx.emit("agent/pre-step", { agent: simple, step: 0 });
    declareWorkfronts(simple, 2, ["single_typo"]);
    await harness.ctx.emit("agent/turn-stopping", {
      agent: simple,
      turn: {
        text: "workfronts etapa=2 ids=single_typo\ntopologia etapa=2 frentes=single_typo paralelas=1 despachados=0 profundidade=0 nao_divididas=single_typo:unica\nTypo fixed.",
      },
    });
    assert.equal(simple.steeredMessages.length, 0, "a single bounded task closes without creating a child");
    assert.equal(
      harness.enforcementState.agents.get(simple.id).actualDispatchedTotal,
      0,
      "a valid single-front receipt does not force a child"
    );

    const research = await harness.createSessionAgent({
      id: "principal-research-readonly-delegation",
      depth: 0,
      prompt: "$workflows mode=RESEARCH\nCompare two independent behavior surfaces.",
    });
    await harness.ctx.emit("agent/pre-step", { agent: research, step: 0 });
    declareWorkfronts(research, 1, ["research_surface"]);
    const researchRun = await harness.spawnSubagent(research, {
      childId: "principal-research-reader",
      prompt: delegatedBrief("RESEARCH", 1, "research_surface", "executor"),
      workFn: async (reader) => {
        assert.equal(reader.runtimeDelegationContext.mode, "RESEARCH");
        assert.equal(reader.runtimeDelegationContext.role, "executor");
        assert.equal(harness.enforcementState.agents.get(reader.id).readOnly, true);
        await harness.executeTool(reader, "read", { file_path: "src/research-target.js" });
        await assert.rejects(
          () => harness.executeTool(reader, "write", { file_path: "src/research-target.js", content: "blocked" }),
          (err) => err.code === "READ_ONLY_VIOLATION"
        );
        return "read-only research completed";
      },
    });
    assert.equal(researchRun.output, "read-only research completed");
    await harness.ctx.emit("agent/turn-stopping", {
      agent: research,
      turn: {
        text: "workfronts etapa=1 ids=research_surface\ntopologia etapa=1 frentes=research_surface paralelas=1 despachados=1 profundidade=1 nao_divididas=nenhuma",
      },
    });
    assert.equal(research.steeredMessages.length, 0, "RESEARCH may delegate one read-only front without a minimum fan-out");

    const planning = await harness.createSessionAgent({
      id: "principal-planning-no-receipt",
      depth: 0,
      prompt: "$workflows mode=PLANNING\nExplain the architecture.",
    });
    await harness.ctx.emit("agent/pre-step", { agent: planning, step: 0 });
    await harness.ctx.emit("agent/turn-stopping", {
      agent: planning,
      turn: { text: "The architecture is layered." },
    });
    assert.equal(planning.steeredMessages.length, 0, "PLANNING remains personal and does not require a delivery receipt");
    let planningNextCalls = 0;
    const planningSpawn = await harness.ctx.emit(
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
    assert.equal(planningNextCalls, 0, "PLANNING still blocks delegation before native start");
  });

  it("Scenario G (Capacity, worker route, and depth boundaries): settles a wave, exhausts the single worker route, blocks depth=3, and checks backend capability", async () => {
    // 1. The default 999-agent harness settles a complete wave without a cumulative cap.
    const capHarness = createDshRuntimeHarness();
    const capRoot = await capHarness.createSessionAgent({
      id: "cap-root",
      depth: 0,
      prompt: "$workflows mode=DELIVER\nRole: Principal Coordinator",
    });
    await capHarness.ctx.emit("agent/pre-step", { agent: capRoot, step: 0 });

    const capFronts = ["cap_child_1", "cap_child_2", "cap_child_3"];
    declareWorkfronts(capRoot, 1, capFronts);
    const capRuns = await Promise.all(
      capFronts.map((front, index) =>
        capHarness.spawnSubagent(capRoot, {
          childId: `cap-c${index + 1}`,
          prompt: delegatedBrief("DELIVER", 1, front, "executor"),
          workFn: async () => `completed-${front}`,
        })
      )
    );
    assert.equal(capRuns.length, 3);
    assert.equal(capHarness.enforcementState.activeSubagentCount, 0);
    assert.ok(capRuns.every((run) => run.childAgent.status === "inactive"));
    await capHarness.ctx.emit("agent/turn-stopping", {
      agent: capRoot,
      turn: {
        text: "topologia etapa=1 frentes=cap_child_1,cap_child_2,cap_child_3 paralelas=3 despachados=3 profundidade=1 nao_divididas=nenhuma",
      },
    });
    assert.equal(
      capHarness.enforcementState.toolBlocks.some(
        (block) => block.code === "ACTIVATION_LIMIT_REACHED"
      ),
      false
    );

    // 2. Worker routing: one fixed route, hard failure stops the pool, depth=0 steer
    assert.deepEqual(DEFAULT_WORKER_PROVIDERS, EXPECTED_WORKER_PROVIDERS);
    assert.equal(shouldUseWorkerPool(0, false, false), false);
    // depth=1 shares the executors' model route while keeping its orchestrator
    // role: the route decision never demotes or promotes the coordination duty.
    assert.equal(shouldUseWorkerPool(1, true, true), true);
    assert.equal(shouldUseWorkerPool(1, false, false), true);
    assert.equal(shouldUseWorkerPool(2, false, false), true);
    assert.equal(shouldUseWorkerPool(2, true, true), true);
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

    declareWorkfronts(capRoot, 2, ["provider_mission"]);
    const { childAgent: depthOneCoordinator } = await capHarness.spawnSubagent(capRoot, {
      childId: "provider-depth1-coordinator",
      prompt: "mode=DELIVER depth=1\nfront=provider_mission\nrole=coordinator\nRole: Mission Coordinator for two independent fronts",
    });
    assert.equal(shouldUseWorkerPool(1, true, true), true);
    const depthOneRoute = await capHarness.ctx.emit(
      "agent/request",
      { agent: depthOneCoordinator, turn: null, step: 0 },
      async () => brainSeed
    );
    // The depth=1 orchestrator runs the shared worker model, never the depth=0
    // model, and keeps coordinating exactly as before.
    assert.equal(depthOneRoute.provider, EXPECTED_WORKER_PROVIDERS[0].provider);
    assert.equal(depthOneRoute.model, EXPECTED_WORKER_PROVIDERS[0].model);
    assert.equal(depthOneRoute.reasoningEffort, "max");
    assert.notEqual(depthOneRoute.provider, brainSeed.provider);
    assert.equal(
      capHarness.enforcementState.agents.get("provider-depth1-coordinator")
        .isCoordinator,
      true
    );

    declareWorkfronts(depthOneCoordinator, 1, ["provider_rotation"]);
    let releaseActiveWorker;
    let announceActiveWorker;
    const activeWorkerGate = new Promise((resolveGate) => {
      releaseActiveWorker = resolveGate;
    });
    const activeWorkerStarted = new Promise((resolveStarted) => {
      announceActiveWorker = resolveStarted;
    });
    const activeWorkerRun = capHarness.spawnSubagent(depthOneCoordinator, {
      childId: "provider-worker-2",
      prompt: "mode=DELIVER depth=2\nfront=provider_rotation\nrole=executor\nRole: Executor for the active worker front",
      workFn: async (worker) => {
        const workerRoute = await capHarness.ctx.emit(
          "agent/request",
          { agent: worker, turn: null, step: 0 },
          async () => brainSeed
        );
        assert.deepEqual(workerRoute, EXPECTED_WORKER_PROVIDERS[0]);
        announceActiveWorker(worker);
        await activeWorkerGate;
        return "depth-2 worker completed after the cancellation assertion";
      },
    });
    const activeWorkerChild = await activeWorkerStarted;

    const failProvider = (provider) =>
      capHarness.ctx.emit(
        "agent/request-error",
        {
          agent: depthOneCoordinator,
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

    assert.notDeepEqual(await failProvider("openai-codex"), { kind: "retry" });

    assert.equal(providerState.allWorkersExhausted, true);
    assert.equal(typeof providerState.exhaustedReason, "string");
    assert.ok(providerState.exhaustedReason.length > 0);
    // The single route is cooled; there is no rotation to another provider.
    assert.equal(providerState.rotations.length, 0);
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
    assert.equal(childControl.parentSessionId, depthOneCoordinator.id);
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
    declareWorkfronts(depthOneCoordinator, 2, ["after_worker_exhaustion"]);
    await assert.rejects(
      () =>
        capHarness.executeTool(depthOneCoordinator, "subagent", {
          prompt: delegatedBrief("DELIVER", 2, "after_worker_exhaustion", "Role: Executor"),
        }),
      (err) => err.code === "ALL_WORKER_PROVIDERS_EXHAUSTED"
    );
    releaseActiveWorker();
    await activeWorkerRun;

    // 3. A terminal depth-2 worker cannot create a child at depth 3.
    const depthHarness = createDshRuntimeHarness();
    const depthTwoAgent = await createDelegatedSessionAgent(depthHarness, {
      id: "depth-two-cutoff-agent",
      depth: 2,
      prompt: delegatedBrief("DELIVER", 2, "terminal_work", "Role: Executor"),
    });
    declareWorkfronts(depthTwoAgent, 1, ["depth_limit_probe"]);
    await depthHarness.ctx.emit("agent/pre-step", { agent: depthTwoAgent, step: 0 });
    const startsBeforeDepthLimit = depthHarness.enforcementState.delegations.length;
    await assert.rejects(
      () =>
        depthHarness.executeTool(depthTwoAgent, "subagent", {
          prompt: delegatedBrief("DELIVER", 3, "depth_limit_probe", "Role: Executor"),
        }),
      (err) =>
        err.name === "SubagentDepthError" && err.code === "DEPTH_LIMIT_REACHED"
    );
    assert.equal(
      depthHarness.enforcementState.delegations.length,
      startsBeforeDepthLimit,
      "a depth-3 child attempt is denied before native start"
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
    declareWorkfronts(unsupRoot, 1, ["unsup_child"]);
    await assert.rejects(
      () =>
        unsupportedHarness.spawnSubagent(unsupRoot, {
          childId: "unsup-child",
          prompt: delegatedBrief("DELIVER", 1, "unsup_child", "Role: Executor"),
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

  it("Scenario G (Runtime depth backstop): blocks depth 3 from a terminal depth-2 worker and cancels a bypassed over-depth start", async () => {
    const harness = createDshRuntimeHarness();
    const root = await harness.createSessionAgent({
      id: "over-depth-root",
      depth: 0,
      prompt: "$workflows mode=DELIVER\nVerify the runtime's depth-two cutoff.",
    });
    await harness.ctx.emit("agent/pre-step", { agent: root, step: 0 });

    let terminal = root;
    for (let depth = 1; depth <= 2; depth += 1) {
      const front = `ceiling_front_${depth}`;
      declareWorkfronts(terminal, depth, [front]);
      const { childAgent } = await harness.spawnSubagent(terminal, {
        childId: `ceiling-agent-${depth}`,
        prompt: delegatedBrief(
          "DELIVER",
          depth,
          front,
          depth < 2 ? "Role: Coordinator" : "Role: Executor"
        ),
      });
      terminal = childAgent;
    }

    assert.equal(terminal.depth, 2);
    declareWorkfronts(terminal, 1, ["blocked_depth_3"]);
    await assert.rejects(
      () =>
        harness.spawnSubagent(terminal, {
          childId: "blocked-by-plugin-before-start",
          prompt: delegatedBrief("DELIVER", 3, "blocked_depth_3", "Role: Executor"),
        }),
      (error) => error.code === "DEPTH_LIMIT_REACHED",
      "the plugin blocks the first child beyond configured maxDepth=2"
    );

    const bypassPrompt = delegatedBrief("DELIVER", 3, "unadmitted_depth_3", "Role: Executor");
    const bypassChild = {
      id: "bypassed-depth-three-child",
      parentId: terminal.id,
      depth: 3,
      status: "running",
      state: "running",
      session: {
        header: {
          id: "bypassed-depth-three-child",
          delegationDepth: 3,
          parentSession: terminal.id,
        },
        messages: [{ role: "user", content: bypassPrompt }],
      },
      interrupts: 0,
      cancellations: 0,
      interrupt() {
        this.interrupts += 1;
      },
      cancel() {
        this.cancellations += 1;
        this.status = "inactive";
        this.state = "inactive";
      },
    };
    await harness.ctx.emit("subagent/start", {
      runId: "bypassed-depth-three-run",
      childId: bypassChild.id,
      parentId: terminal.id,
      parent: terminal,
      child: bypassChild,
      prompt: bypassPrompt,
      depth: 3,
    });
    assert.ok(bypassChild.interrupts > 0, "an over-depth native start is interrupted");
    assert.ok(bypassChild.cancellations > 0, "an over-depth native start is cancelled");
    assert.equal(bypassChild.status, "inactive");
    await harness.ctx.emit("subagent/end", {
      runId: "bypassed-depth-three-run",
      childId: bypassChild.id,
      parentId: terminal.id,
      status: "cancelled",
    });
  });

  it("Scenario H (Independent review lifecycle): keeps implementation and read-only review in separate admitted sessions across a fix and re-review", async () => {
    const harness = createDshRuntimeHarness();
    const coordinator = await createDelegatedSessionAgent(harness, {
      id: "review-coord",
      depth: 1,
      prompt: "mode=DELIVER depth=1\nfront=review_mission\nrole=coordinator\nRole: Coordinator",
    });

    declareWorkfronts(coordinator, 2, ["feature_author"]);
    const implRun = await harness.spawnSubagent(coordinator, {
      childId: "author-impl-1",
      prompt:
        delegatedBrief("DELIVER", 2, "feature_author", "Role: Executor for Front feature_x"),
      workFn: async (implAgent) => {
        await harness.executeTool(implAgent, "write", {
          file_path: "src/feature-x.js",
          content: "export const x = 1;",
        });
        return { authorId: implAgent.id };
      },
    });
    await harness.ctx.emit("agent/turn-stopping", {
      agent: coordinator,
      turn: {
        text: "topologia etapa=2 frentes=feature_author paralelas=1 despachados=1 profundidade=2 nao_divididas=nenhuma",
      },
    });

    // The plugin owns role, read-only tool enforcement, and lifecycle state. The
    // separate rule-policy tests own review verdict and P0-P2 closure semantics.
    declareWorkfronts(coordinator, 3, ["independent_review_1"]);
    const reviewRound1 = await harness.spawnSubagent(coordinator, {
      childId: "independent-reviewer-1",
      prompt:
        delegatedBrief("DELIVER", 2, "independent_review_1", "Role: Independent Reviewer (read-only reviewer)"),
      workFn: async (revAgent) => {
        assert.equal(revAgent.runtimeDelegationContext.role, "reviewer");
        assert.notEqual(revAgent.id, implRun.childAgent.id, "review must use a distinct session from its author");
        await assert.rejects(
          () =>
            harness.executeTool(revAgent, "write", {
              file_path: "src/feature-x.js",
              content: "hack",
            }),
          (err) => err.code === "REVIEWER_READ_ONLY_TOOL_DENIED"
        );
        return { finding: "P1 defect recorded for the implementer" };
      },
    });
    assert.notEqual(reviewRound1.childAgent.id, implRun.childAgent.id);
    assert.equal(
      harness.enforcementState.agents.get(reviewRound1.childAgent.id).role,
      "reviewer"
    );
    assert.equal(
      harness.enforcementState.agents.get(reviewRound1.childAgent.id).readOnly,
      true
    );
    assert.equal(reviewRound1.output.finding, "P1 defect recorded for the implementer");
    await harness.ctx.emit("agent/turn-stopping", {
      agent: coordinator,
      turn: {
        text: "topologia etapa=3 frentes=independent_review_1 paralelas=1 despachados=1 profundidade=2 nao_divididas=nenhuma",
      },
    });

    // 3. Stage 4 Fix by implementer + Stage 5 Re-review by independent reviewer -> APROVADA
    declareWorkfronts(coordinator, 4, ["local_fix"]);
    await harness.ctx.emit("agent/turn-stopping", {
      agent: coordinator,
      turn: {
        text: "topologia etapa=4 frentes=local_fix paralelas=1 despachados=0 profundidade=2 nao_divididas=local_fix:unica",
      },
    });
    await harness.executeTool(implRun.childAgent, "edit", {
      file_path: "src/feature-x.js",
      old_string: "1",
      new_string: "2",
    });

    declareWorkfronts(coordinator, 5, ["independent_review_2"]);
    const reviewRound2 = await harness.spawnSubagent(coordinator, {
      childId: "independent-reviewer-2",
      prompt:
        delegatedBrief("DELIVER", 2, "independent_review_2", "Role: Independent Reviewer (read-only reviewer)"),
      workFn: async (revAgent) => {
        assert.equal(revAgent.runtimeDelegationContext.role, "reviewer");
        assert.notEqual(revAgent.id, implRun.childAgent.id);
        return "independent re-review completed";
      },
    });
    assert.notEqual(reviewRound2.childAgent.id, implRun.childAgent.id);
    assert.notEqual(reviewRound2.childAgent.id, reviewRound1.childAgent.id);
    assert.equal(
      harness.enforcementState.agents.get(reviewRound2.childAgent.id).readOnly,
      true
    );
    assert.equal(reviewRound2.output, "independent re-review completed");
  });

  it("Scenario I (Persistence): flushes session + plugin state to disk, disposes runtime, and cold-resumes preserving delegationDepth, lineage, and enforcement counters", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "dsh-persist-e2e-"));
    const sessionFile = join(tempDir, "session.v4.jsonl");
    try {
      // Phase 1: Live session dispatches 2 children and flushes session records to disk
      const harness1 = createDshRuntimeHarness();
      const parent1 = await createDelegatedSessionAgent(harness1, {
        id: "persist-parent-1",
        parentId: "persist-root-0",
        depth: 1,
        prompt:
          "mode=DELIVER depth=1\nfront=persist_mission\nrole=coordinator\nRole: Mission Coordinator",
      });
      await harness1.ctx.emit("agent/pre-step", { agent: parent1, step: 0 });
      declareWorkfronts(parent1, 2, ["persist_child_2a", "persist_child_2b"]);
      await harness1.spawnSubagent(parent1, {
        childId: "persist-child-2a",
        prompt: delegatedBrief("DELIVER", 2, "persist_child_2a", "Role: Executor"),
      });
      await harness1.spawnSubagent(parent1, {
        childId: "persist-child-2b",
        prompt: delegatedBrief("DELIVER", 2, "persist_child_2b", "Role: Executor"),
        workFn: async (c2b) => {
          declareWorkfronts(c2b, 1, ["persist_terminal_work"]);
          const startsBeforeDepthAttempt = harness1.enforcementState.delegations.length;
          await assert.rejects(
            () =>
              harness1.executeTool(c2b, "subagent", {
                prompt: delegatedBrief("DELIVER", 3, "persist_depth_limit_probe", "Role: Executor"),
              }),
            (error) => error.code === "DEPTH_LIMIT_REACHED"
          );
          assert.equal(harness1.enforcementState.delegations.length, startsBeforeDepthAttempt);
        },
      });

      const liveParentState =
        harness1.enforcementState.agents.get("persist-parent-1");
      assert.equal(liveParentState.maxObservedSubtreeDepth, 2);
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
          "mode=DELIVER depth=1\nfront=persist_mission\nrole=coordinator\nRole: Mission Coordinator",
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
      assert.equal(resumedState.maxObservedSubtreeDepth, 2);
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
    declareWorkfronts(delivRoot, 1, ["interrupted_child"]);
    const interruptedRun = await harness.spawnSubagent(delivRoot, {
      childId: "reg-interrupted-child",
      prompt: delegatedBrief("DELIVER", 1, "interrupted_child", "Role: Executor"),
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

    // 6. A sequential workflow plan is recorded as an advisory while the same
    // workflow with parallel() runs cleanly.
    const wfCoord = await harness.createSessionAgent({
      id: "reg-wf-coord",
      depth: 0,
      prompt: "$workflows mode=DELIVER\nCoordinate review in parallel.",
    });
    await harness.ctx.emit("agent/pre-step", { agent: wfCoord, step: 1 });
    declareWorkfronts(wfCoord, 3, ["review_gateway", "review_topstep"]);
    const sequentialWfRes = await harness.executeTool(wfCoord, "workflow", {
      meta: {
        name: "aera-fixes-review",
        description: "Revisao independente em quatro revisores paralelos.",
        phases: [{ title: "revisao", detail: "Quatro revisores em paralelo" }],
      },
      script: [
        "phase('revisao');",
        "const gateway = await agent('mode=DELIVER depth=1\\nfront=review_gateway\\nrole=reviewer\\nRole: Read-only reviewer for gateway');",
        "const topstep = await agent('mode=DELIVER depth=1\\nfront=review_topstep\\nrole=reviewer\\nRole: Read-only reviewer for topstep');",
        "return { gateway, topstep };",
      ].join("\n"),
    });
    assert.deepEqual(sequentialWfRes, { ok: true });
    assert.ok(
      advisoryCodes(harness.enforcementState, wfCoord.id).includes(
        "SEQUENTIAL_IN_PARALLEL_PLAN"
      ),
      "sequential composition is diagnosed, not denied"
    );
    assert.equal(harness.enforcementState.toolBlocks.filter(
      (block) => block.code === "SEQUENTIAL_IN_PARALLEL_PLAN"
    ).length, 0);

    const parallelWfRes = await harness.executeTool(wfCoord, "workflow", {
      meta: {
        name: "aera-fixes-review",
        description: "Revisao independente em quatro revisores paralelos.",
        phases: [{ title: "revisao", detail: "Quatro revisores em paralelo" }],
      },
      script: [
        "phase('revisao');",
        "const [gateway, topstep] = await parallel([",
        "  () => agent('mode=DELIVER depth=1\\nfront=review_gateway\\nrole=reviewer\\nRole: Read-only reviewer for gateway'),",
        "  () => agent('mode=DELIVER depth=1\\nfront=review_topstep\\nrole=reviewer\\nRole: Read-only reviewer for topstep'),",
        "]);",
        "return { gateway, topstep };",
      ].join("\n"),
    });
    assert.deepEqual(parallelWfRes, { ok: true });
  });

  it("Scenario K (Real DSH ReactLoopAgent & Session contract): registers plans across step/end and numeric turn-stopping without session.messages or premature time-context resets", async () => {
    const harness = createDshRuntimeHarness();
    const log = [];
    const derived = [];
    const realSession = {
      header: {
        version: 4,
        id: "real-dsh-root",
        createdAt: Date.now(),
        cwd: REPO_ROOT,
        origin: "user",
        delegationDepth: 0,
      },
      snapshotEvents(fromSeq = 0, toSeq = log.length) {
        return Object.freeze(log.slice(fromSeq, toSeq));
      },
      deriveMessages() {
        return [...derived];
      },
      appendSurface(type, data) {
        const ev = { type, seq: log.length, time: Date.now(), data, surfaceOp: "append" };
        log.push(ev);
        if (type === "system/message" || type === "assistant/message") {
          derived.push(data.message);
        } else if (type === "user/message") {
          derived.push(data);
        }
        return ev;
      },
      appendEvent(type, data) {
        const ev = { type, seq: log.length, time: Date.now(), data };
        log.push(ev);
        return ev;
      },
    };

    const root = {
      id: "real-dsh-root",
      session: realSession,
      status: "running",
      steeredMessages: [],
      async steer(msg) {
        this.steeredMessages.push(msg);
      },
    };

    await harness.ctx.emit("agent/created", { agent: root, source: "create" });

    const userPromptMsg = {
      id: "user-msg-1",
      role: "user",
      content: [{ type: "text", text: "$workflows mode=DELIVER\nReduce latency across fronts." }],
      source: { kind: "user" },
    };
    const timeContextStep1 = {
      id: "time-msg-1",
      role: "user",
      content: [{ type: "text", text: "Time sampled while preparing turn 1, step 1: 2026-10-30T10:50:53-03:00[America/Sao_Paulo]" }],
      source: { kind: "time-context" },
    };

    // Step 1: pre-step claims user prompt before session.append("system/message") and session.append("user/message")
    await harness.ctx.emit("agent/pre-step", {
      agent: root,
      turn: 1,
      step: 1,
      messages: [userPromptMsg, timeContextStep1],
    });
    const rootState = harness.enforcementState.agents.get(root.id);
    const initialTaskId = rootState.workflowTaskId;
    assert.equal(rootState.mode, "DELIVER");
    assert.equal(rootState.isWorkflows, true);

    realSession.appendEvent("turn/start", { turn: 1 });
    realSession.appendEvent("step/start", { turn: 1, step: 1 });
    realSession.appendSurface("system/message", {
      turn: 1,
      step: 1,
      message: { id: "sys-1", role: "system", content: [{ type: "text", text: "System prompt" }] },
    });
    realSession.appendSurface("user/message", userPromptMsg);
    realSession.appendSurface("user/message", timeContextStep1);

    // Step 1 emits workfronts plan alongside a non-delegation tool call (get_goal), plus a reasoning block mentioning another stage
    realSession.appendSurface("assistant/message", {
      turn: 1,
      step: 1,
      message: {
        id: "asst-1",
        role: "assistant",
        content: [
          { type: "reasoning", text: "workfronts etapa=3 ids=bogus_from_reasoning" },
          { type: "text", text: "workfronts etapa=1 ids=front_prelude,front_worker" },
          { type: "tool-call", id: "call-1", name: "get_goal", arguments: "{}" },
        ],
      },
    });
    realSession.appendEvent("tool/call", {
      turn: 1,
      step: 1,
      callId: "call-1",
      name: "get_goal",
      arguments: "{}",
    });
    await harness.ctx.emit(
      "tools/pre-execute",
      { agent: root, name: "get_goal", arguments: {} },
      async () => ({ kind: "allow" })
    );
    realSession.appendEvent("step/end", { turn: 1, step: 1 });

    // Step 2: new time-context sample injected; must NOT reset workflowTaskId or clear the completed Step 1 plan
    const timeContextStep2 = {
      id: "time-msg-2",
      role: "user",
      content: [{ type: "text", text: "Time sampled while preparing turn 1, step 2: 2026-10-30T10:52:10-03:00[America/Sao_Paulo]" }],
      source: { kind: "time-context" },
    };
    await harness.ctx.emit("agent/pre-step", {
      agent: root,
      turn: 1,
      step: 2,
      messages: [timeContextStep2],
    });
    realSession.appendEvent("step/start", { turn: 1, step: 2 });
    realSession.appendSurface("user/message", timeContextStep2);

    assert.equal(rootState.workflowTaskId, initialTaskId, "time-context and system message index shift must not change workflowTaskId");
    assert.deepEqual(
      rootState.latestWorkfrontPlan?.ids,
      ["front_prelude", "front_worker"],
      "completed Step 1 response without child-creation calls registers its workfront plan before Step 2"
    );
    assert.equal(rootState.workfrontPlans.has(3), false, "reasoning blocks must never be parsed as workfront plans");

    // Step 2 dispatches both planned fronts; in real DSH, subagent/start fires before prompt enters child session
    const childBrief1 = delegatedBrief("DELIVER", 1, "front_prelude", "Role: Executor");
    const allow1 = await harness.ctx.emit(
      "tools/pre-execute",
      {
        agent: root,
        name: "subagent",
        arguments: { prompt: childBrief1 },
      },
      async () => ({ kind: "allow" })
    );
    assert.equal(allow1.kind, "allow");

    const bareChild1 = {
      id: "real-child-1",
      session: {
        header: {
          version: 4,
          id: "real-child-1",
          parentSession: root.id,
          origin: "subagent",
          delegationDepth: 1,
        },
        snapshotEvents: () => [],
        deriveMessages: () => [],
      },
      cancelled: false,
      cancel() {
        this.cancelled = true;
      },
    };
    const startRecord1 = await harness.ctx.emit("subagent/start", {
      runId: "real-run-1",
      provider: "local",
      id: bareChild1.id,
      child: bareChild1,
      local: true,
    });
    assert.equal(bareChild1.cancelled, false, "real DSH subagent/start before submitMaterialized must match the pending reservation");
    assert.equal(startRecord1.admission, "workfront");
    assert.equal(startRecord1.frontId, "front_prelude");
    await harness.ctx.emit("subagent/end", {
      runId: "real-run-1",
      provider: "local",
      id: bareChild1.id,
      stopReason: "completed",
    });
    realSession.appendEvent("step/end", { turn: 1, step: 2 });

    // Step 3 closes Etapa 1 with a receipt ( closing front_worker with sequenciada ) and stops with numeric turn
    await harness.ctx.emit("agent/pre-step", {
      agent: root,
      turn: 1,
      step: 3,
      messages: [],
    });
    realSession.appendEvent("step/start", { turn: 1, step: 3 });
    realSession.appendSurface("assistant/message", {
      turn: 1,
      step: 3,
      message: {
        id: "asst-3",
        role: "assistant",
        content: [
          {
            type: "text",
            text: "topologia etapa=1 frentes=front_prelude,front_worker paralelas=1 despachados=1 profundidade=1 nao_divididas=front_worker:sequenciada",
          },
        ],
      },
    });
    realSession.appendEvent("step/end", { turn: 1, step: 3 });

    await harness.ctx.emit("agent/turn-stopping", {
      agent: root,
      turn: 1,
    });
    assert.equal(rootState.completedWorkfrontStages.has(1), true, "numeric turn-stopping payload reads assistant message from real DSH session");

    // Step 4 (in Turn 2): plan-only pure text response at numeric turn-stopping registers Etapa 2 and steers continuation
    await harness.ctx.emit("agent/pre-step", {
      agent: root,
      turn: 2,
      step: 1,
      messages: [],
    });
    realSession.appendEvent("turn/start", { turn: 2 });
    realSession.appendEvent("step/start", { turn: 2, step: 1 });
    realSession.appendSurface("assistant/message", {
      turn: 2,
      step: 1,
      message: {
        id: "asst-2-1",
        role: "assistant",
        content: [{ type: "text", text: "workfronts etapa=2 ids=front_impl_a,front_impl_b" }],
      },
    });
    realSession.appendEvent("step/end", { turn: 2, step: 1 });

    await harness.ctx.emit("agent/turn-stopping", {
      agent: root,
      turn: 2,
    });
    assert.deepEqual(
      rootState.latestWorkfrontPlan?.ids,
      ["front_impl_a", "front_impl_b"],
      "numeric turn-stopping registers the pure-text Etapa 2 workfront plan"
    );
    assert.equal(
      harness.enforcementState.steers.length,
      0,
      "numeric turn-stopping records a diagnostic instead of steering"
    );
    const receiptAdvisories = advisoryEntriesFor(
      harness.enforcementState,
      "WORKFRONT_RECEIPT_REQUIRED",
      root.id
    );
    assert.equal(receiptAdvisories.length >= 1, true);
    for (const advisory of receiptAdvisories) {
      assert.equal(typeof advisory.reason, "string");
      assert.ok(advisory.reason.length > 0);
    }
  });
});

describe("Stage-local workfront and resumed-agent regressions", () => {
  it("Scenario J (Stage-local depth): coordinator and reviewer start at etapa=3, register message-only plans, and close the stage at depth=2", async () => {
    for (const role of ["coordinator", "reviewer"]) {
      const harness = createDshRuntimeHarness({ maxDepth: 2 });
      const root = await harness.createSessionAgent({
        id: `stage-three-root-${role}`,
        depth: 0,
        prompt: "$workflows mode=DELIVER\nDispatch the assigned review or implementation front.",
      });
      await harness.ctx.emit("agent/pre-step", { agent: root, step: 0 });
      const rootFront = `stage_three_${role}_branch`;
      declareWorkfronts(root, 1, [rootFront]);

      const depth2Role = role === "reviewer" ? "reviewer" : "executor";
      await harness.spawnSubagent(root, {
        childId: `stage-three-depth-1-${role}`,
        prompt: delegatedBrief("DELIVER", 1, rootFront, role),
        workFn: async (depth1) => {
          const depth1State = harness.enforcementState.agents.get(depth1.id);
          const depth2Front = `stage_three_${role}_depth_two`;
          depth1.session.messages.push({
            role: "assistant",
            content: `workfronts etapa=3 ids=${depth2Front}`,
          });
          await harness.ctx.emit("agent/pre-step", {
            agent: depth1,
            step: 1,
            turn: 1,
          });
          assert.deepEqual(depth1State.workfrontPlans.get(3)?.ids, [depth2Front]);
          assert.equal(depth1State.workfrontPlans.has(1), false);
          assert.equal(depth1State.workfrontPlans.has(2), false);

          await harness.spawnSubagent(depth1, {
            childId: `stage-three-depth-2-${role}`,
            frontId: depth2Front,
            prompt: delegatedBrief("DELIVER", 2, depth2Front, depth2Role),
            workFn: async (depth2) => {
              const depth2State = harness.enforcementState.agents.get(depth2.id);
              const terminalFront = `stage_three_${role}_depth_two`;
              depth2.session.messages.push({
                role: "assistant",
                content: `workfronts etapa=3 ids=${terminalFront}`,
              });
              await harness.ctx.emit("agent/pre-step", {
                agent: depth2,
                step: 1,
                turn: 1,
              });
              assert.deepEqual(depth2State.workfrontPlans.get(3)?.ids, [terminalFront]);
              assert.equal(depth2State.workfrontPlans.has(1), false);
              assert.equal(depth2State.workfrontPlans.has(2), false);
              await assert.rejects(
                () =>
                  harness.executeTool(depth2, "subagent", {
                    prompt: delegatedBrief(
                      "DELIVER",
                      3,
                      "stage_three_depth_limit_probe",
                      role === "reviewer" ? "reviewer" : "executor"
                    ),
                  }),
                (error) => error.code === "DEPTH_LIMIT_REACHED"
              );
              await harness.ctx.emit("agent/turn-stopping", {
                agent: depth2,
                turn: {
                  text: `topologia etapa=3 frentes=${terminalFront} paralelas=1 despachados=0 profundidade=2 nao_divididas=${terminalFront}:limite_profundidade`,
                },
              });
              assert.equal(depth2State.completedWorkfrontStages.has(3), true);
            },
          });

          await harness.ctx.emit("agent/turn-stopping", {
            agent: depth1,
            turn: {
              text: `topologia etapa=3 frentes=${depth2Front} paralelas=1 despachados=1 profundidade=2 nao_divididas=nenhuma`,
            },
          });
          assert.equal(depth1State.completedWorkfrontStages.has(3), true);
        },
      });

      const rootState = harness.enforcementState.agents.get(root.id);
      await harness.ctx.emit("agent/turn-stopping", {
        agent: root,
        turn: {
          text: `topologia etapa=1 frentes=${rootFront} paralelas=1 despachados=1 profundidade=1 nao_divididas=nenhuma`,
        },
      });
      assert.equal(rootState.completedWorkfrontStages.has(1), true);
      assert.equal(harness.enforcementState.violations.length, 0);
    }
  });

  it("Scenario K (Continuation start): reuses a depth-one child across local stages without stealing a sibling reservation or inflating parent dispatches", async () => {
    const harness = createDshRuntimeHarness({ maxDepth: 2 });
    const root = await harness.createSessionAgent({
      id: "continuation-stage-root",
      depth: 0,
      prompt: "$workflows mode=DELIVER\nAssign and continue a bounded child front.",
    });
    await harness.ctx.emit("agent/pre-step", { agent: root, step: 0 });
    const rootState = harness.enforcementState.agents.get(root.id);

    for (const [stage, frontId] of [[1, "root_local_stage_one"], [2, "root_local_stage_two"]]) {
      await harness.ctx.emit("agent/turn-stopping", {
        agent: root,
        turn: {
          text:
            `workfronts etapa=${stage} ids=${frontId}\n` +
            `topologia etapa=${stage} frentes=${frontId} paralelas=1 despachados=0 profundidade=0 nao_divididas=${frontId}:unica`,
        },
      });
      assert.equal(rootState.completedWorkfrontStages.has(stage), true);
    }

    declareWorkfronts(root, 3, ["reused_depth_one_front"]);
    let reusedChild;
    await harness.spawnSubagent(root, {
      childId: "reused-depth-one-child",
      frontId: "reused_depth_one_front",
      prompt: delegatedBrief("DELIVER", 1, "reused_depth_one_front", "executor"),
      workFn: async (child) => {
        reusedChild = child;
        child.session.messages.push({
          role: "assistant",
          content: "workfronts etapa=1 ids=child_local_stage_one",
        });
        await harness.ctx.emit("agent/pre-step", {
          agent: child,
          step: 1,
          turn: 1,
        });
        const childState = harness.enforcementState.agents.get(child.id);
        assert.deepEqual(childState.workfrontPlans.get(1)?.ids, ["child_local_stage_one"]);
        await harness.ctx.emit("agent/turn-stopping", {
          agent: child,
          turn: {
            text: "topologia etapa=1 frentes=child_local_stage_one paralelas=1 despachados=0 profundidade=1 nao_divididas=child_local_stage_one:unica",
          },
        });
        assert.equal(childState.completedWorkfrontStages.has(1), true);
      },
    });

    await harness.ctx.emit("agent/pre-step", {
      agent: root,
      step: 1,
      turn: 2,
    });
    await harness.ctx.emit("agent/turn-stopping", {
      agent: root,
      turn: {
        text:
          "topologia etapa=3 frentes=reused_depth_one_front paralelas=1 despachados=1 profundidade=1 nao_divididas=nenhuma\n" +
          "workfronts etapa=4 ids=stage_four_front",
      },
    });
    assert.equal(rootState.completedWorkfrontStages.has(3), true);
    assert.equal(rootState.workfrontPlans.has(4), true);
    assert.equal(rootState.latestWorkfrontPlan?.stage, 4);

    let reserveNextCalls = 0;
    const reservation = await harness.ctx.emit(
      "tools/pre-execute",
      {
        agent: root,
        name: "subagent",
        arguments: {
          prompt: delegatedBrief("DELIVER", 1, "stage_four_front", "executor"),
        },
      },
      async () => {
        reserveNextCalls += 1;
        return { kind: "allow" };
      }
    );
    assert.equal(reservation.kind, "allow");
    assert.equal(reserveNextCalls, 1);
    const stageFourReservation = harness.enforcementState.delegations.find(
      (entry) =>
        entry.parentId === root.id &&
        entry.planStage === 4 &&
        entry.frontId === "stage_four_front" &&
        entry.status === "reserved"
    );
    assert.ok(stageFourReservation);

    // A send_message continuation is represented by a fresh native start for the same child ID.
    const continuationView = {
      id: reusedChild.id,
      parentId: root.id,
      session: {
        header: {
          id: reusedChild.id,
          parentSession: root.id,
          delegationDepth: 1,
        },
        messages: [],
      },
    };
    const continuation = await harness.ctx.emit("subagent/start", {
      runId: "reused-depth-one-continuation",
      childId: reusedChild.id,
      parentId: root.id,
      parent: root,
      child: continuationView,
      depth: 1,
      provider: "deepseek",
      model: "deepseek-v4.1-flash",
    });
    assert.equal(continuation.admission, "workfront");
    assert.equal(continuation.frontId, "reused_depth_one_front");
    assert.equal(continuation.planStage, 3);
    assert.equal(stageFourReservation.status, "reserved");
    assert.equal(rootState.actualDispatchedTotal, 1);
    assert.equal(
      harness.enforcementState.delegations.filter(
        (entry) =>
          entry.parentId === root.id &&
          entry.planStage === 3 &&
          entry.status !== "aborted"
      ).length,
      1
    );
    assert.equal(
      harness.enforcementState.delegations.some(
        (entry) => entry.parentId === root.id && entry.admission === "bypassed"
      ),
      false
    );

    reusedChild.session.messages.push({
      role: "user",
      content: "Continue this assigned front at the active mission stage.",
    });
    reusedChild.session.messages.push({
      role: "assistant",
      content: "workfronts etapa=3 ids=child_local_stage_three",
    });
    await harness.ctx.emit("agent/pre-step", {
      agent: reusedChild,
      step: 1,
      turn: 2,
    });
    const reusedChildState = harness.enforcementState.agents.get(reusedChild.id);
    assert.deepEqual(
      reusedChildState.workfrontPlans.get(3)?.ids,
      ["child_local_stage_three"],
      "the reused depth-one child may advance from its local etapa=1 directly to etapa=3 after closing the earlier stage"
    );
    await harness.ctx.emit("agent/turn-stopping", {
      agent: reusedChild,
      turn: {
        text: "topologia etapa=3 frentes=child_local_stage_three paralelas=1 despachados=0 profundidade=1 nao_divididas=child_local_stage_three:unica",
      },
    });
    assert.equal(reusedChildState.completedWorkfrontStages.has(3), true);

    await harness.ctx.emit("subagent/end", {
      runId: "reused-depth-one-continuation",
      childId: reusedChild.id,
      parentId: root.id,
      status: "completed",
    });
    await harness.ctx.emit("agent/turn-stopping", {
      agent: root,
      turn: {
        text: "topologia etapa=4 frentes=stage_four_front paralelas=1 despachados=0 profundidade=1 nao_divididas=stage_four_front:unica",
      },
    });
    assert.equal(rootState.completedWorkfrontStages.has(4), true);
    assert.equal(
      parseTopologyReceipts(rootState.validatedWorkfrontReceipts.get(3))[0]?.despachados,
      1
    );
    assert.equal(harness.enforcementState.violations.length, 0);
  });

  it("Scenario L (Cold resume): restores a depth-one agent whose first persisted plan is etapa=3", async () => {
    const harness = createDshRuntimeHarness({ maxDepth: 2 });
    const root = await harness.createSessionAgent({
      id: "resume-stage-three-root",
      depth: 0,
      prompt: "$workflows mode=DELIVER\nAssign an independent review mission.",
    });
    await harness.ctx.emit("agent/pre-step", { agent: root, step: 0 });
    declareWorkfronts(root, 1, ["resume_reviewer"]);

    let liveReviewer;
    await harness.spawnSubagent(root, {
      childId: "resume-stage-three-reviewer",
      prompt: delegatedBrief("DELIVER", 1, "resume_reviewer", "reviewer"),
      workFn: async (reviewer) => {
        liveReviewer = reviewer;
        reviewer.session.messages.push({
          role: "assistant",
          content: "workfronts etapa=3 ids=resume_stage_three_front",
        });
        await harness.ctx.emit("agent/pre-step", {
          agent: reviewer,
          step: 1,
          turn: 1,
        });
        assert.deepEqual(
          harness.enforcementState.agents.get(reviewer.id).workfrontPlans.get(3)?.ids,
          ["resume_stage_three_front"]
        );
      },
    });
    await harness.ctx.emit("agent/turn-stopping", {
      agent: root,
      turn: {
        text: "topologia etapa=1 frentes=resume_reviewer paralelas=1 despachados=1 profundidade=1 nao_divididas=nenhuma",
      },
    });

    const persistedState = [...liveReviewer.session.events]
      .reverse()
      .find(
        (event) =>
          event.type === "plugin:workflows/delegation-state" &&
          event.data?.workfrontPlanAuthority === "completed_response_without_child_creation_v1"
      );
    assert.ok(persistedState);
    assert.deepEqual(persistedState.data.workfrontPlans.map(([stage]) => stage), [3]);

    const resumedHarness = createDshRuntimeHarness({ maxDepth: 2 });
    const resumedReviewer = await resumedHarness.createSessionAgent({
      id: liveReviewer.id,
      parentId: liveReviewer.parentId,
      depth: 1,
      prompt: liveReviewer.session.messages[0].content,
      source: "resume",
      persistedEvents: liveReviewer.session.events,
    });
    const resumedState = resumedHarness.enforcementState.agents.get(resumedReviewer.id);
    assert.deepEqual([...resumedState.workfrontPlans.keys()], [3]);
    assert.equal(resumedState.latestWorkfrontPlan?.stage, 3);
    assert.deepEqual(resumedState.latestWorkfrontPlan?.ids, ["resume_stage_three_front"]);
  });

  it("Scenario M (Parallel prompt reconciliation): real briefs swap provisional reservations onto their exact child IDs and roles", async () => {
    const harness = createDshRuntimeHarness({ maxDepth: 2 });
    const root = await harness.createSessionAgent({
      id: "parallel-brief-root",
      depth: 0,
      prompt: "$workflows mode=DELIVER\nDispatch two independent fronts.",
    });
    await harness.ctx.emit("agent/pre-step", { agent: root, step: 0 });
    declareWorkfronts(root, 1, ["front_a", "front_b"]);

    for (const [frontId, role] of [["front_a", "executor"], ["front_b", "reviewer"]]) {
      const decision = await harness.ctx.emit(
        "tools/pre-execute",
        {
          agent: root,
          name: "subagent",
          arguments: {
            prompt: delegatedBrief("DELIVER", 1, frontId, role),
          },
        },
        async () => ({ kind: "allow" })
      );
      assert.equal(decision.kind, "allow");
    }

    const makeBareChild = (id) => ({
      id,
      parentId: root.id,
      depth: 1,
      session: {
        header: {
          id,
          parentSession: root.id,
          delegationDepth: 1,
          origin: "subagent",
        },
        messages: [],
        events: [],
        appendPluginRecord(type, data) {
          this.events.push({ type, data });
        },
      },
    });
    const childA = makeBareChild("parallel-child-a");
    const childB = makeBareChild("parallel-child-b");
    for (const child of [childA, childB]) {
      await harness.ctx.emit("agent/created", { agent: child });
      await harness.ctx.emit("subagent/start", {
        runId: `run-${child.id}`,
        childId: child.id,
        parentId: root.id,
        parent: root,
        child,
        depth: 1,
        provider: "deepseek",
        model: "deepseek-v4.1-flash",
      });
    }

    await harness.ctx.emit("agent/pre-step", {
      agent: childA,
      step: 0,
      turn: 1,
      prompt: delegatedBrief("DELIVER", 1, "front_b", "reviewer"),
    });
    await harness.ctx.emit("agent/pre-step", {
      agent: childB,
      step: 0,
      turn: 1,
      prompt: delegatedBrief("DELIVER", 1, "front_a", "executor"),
    });

    const childARecord = harness.enforcementState.delegations.find(
      (entry) => entry.childId === childA.id && entry.parentId === root.id
    );
    const childBRecord = harness.enforcementState.delegations.find(
      (entry) => entry.childId === childB.id && entry.parentId === root.id
    );
    const childAState = harness.enforcementState.agents.get(childA.id);
    const childBState = harness.enforcementState.agents.get(childB.id);
    const rootWorkfrontPath = harness.enforcementState.agents.get(root.id).workfrontPath;
    assert.equal(childARecord.frontId, "front_b");
    assert.equal(childARecord.frontPath, `${rootWorkfrontPath}/front_b`);
    assert.equal(childARecord.role, "reviewer");
    assert.equal(childAState.frontId, "front_b");
    assert.equal(childAState.frontPath, childARecord.frontPath);
    assert.equal(childAState.role, "reviewer");
    assert.equal(childAState.readOnly, true);
    assert.equal(childBRecord.frontId, "front_a");
    assert.equal(childBRecord.frontPath, `${rootWorkfrontPath}/front_a`);
    assert.equal(childBRecord.role, "executor");
    assert.equal(childBState.frontId, "front_a");
    assert.equal(childBState.frontPath, childBRecord.frontPath);
    assert.equal(childBState.role, "executor");
    assert.equal(childBState.readOnly, false);

    for (const child of [childA, childB]) {
      await harness.ctx.emit("subagent/end", {
        runId: `run-${child.id}`,
        childId: child.id,
        parentId: root.id,
        status: "completed",
      });
    }
    await harness.ctx.emit("agent/turn-stopping", {
      agent: root,
      turn: {
        text: "topologia etapa=1 frentes=front_a,front_b paralelas=2 despachados=2 profundidade=1 nao_divididas=nenhuma",
      },
    });
    assert.equal(harness.enforcementState.agents.get(root.id).completedWorkfrontStages.has(1), true);
    assert.equal(
      harness.enforcementState.delegations.filter(
        (entry) => entry.parentId === root.id && entry.admission === "bypassed"
      ).length,
      0
    );
  });
});
