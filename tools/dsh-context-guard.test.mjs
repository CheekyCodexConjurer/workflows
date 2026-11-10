import test from "node:test";
import assert from "node:assert/strict";

import plugin, {
  name,
  DEFAULT_CONFIG,
  resolveConfig,
  resolveRouteConfig,
  parseItemLimit,
  countRequestItems,
  surfaceBalance,
  selectCompactionSegments,
  apply,
} from "../plugins/dsh-context-guard/index.mjs";

// ---------------------------------------------------------------------------
// Fakes: a session, a compaction service and a plugin context, so the whole
// plugin runs without a DSH process.
// ---------------------------------------------------------------------------

/**
 * Build one surface event from a compact descriptor. Only the shapes the
 * shipped `deriveEventMessage` distinguishes are needed.
 */
function makeEvent(descriptor, seq) {
  switch (descriptor.kind) {
    case "system":
      return {
        type: "system/message",
        seq,
        data: {
          role: "system",
          message: { role: "system", content: [{ type: "text", text: descriptor.text ?? "sys" }] },
        },
      };
    case "user":
      return {
        type: "user/message",
        seq,
        data: { role: "user", content: [{ type: "text", text: descriptor.text ?? "u" }] },
      };
    case "assistant": {
      const content = [];
      if (descriptor.text !== false) content.push({ type: "text", text: descriptor.text ?? "a" });
      for (let call = 0; call < (descriptor.calls ?? 0); call += 1) {
        content.push({ type: "tool-call", toolCallId: `c${seq}-${call}`, toolName: "probe", arguments: {} });
      }
      return {
        type: "assistant/message",
        seq,
        data: { message: { role: "assistant", content } },
      };
    }
    case "toolResult":
      return {
        type: "tool/result",
        seq,
        data: {
          message: {
            role: "user",
            isError: false,
            content: [{ type: "tool-result", toolCallId: descriptor.toolCallId ?? "c0", content: [] }],
          },
        },
      };
    case "emptyAssistant":
      return {
        type: "assistant/message",
        seq,
        data: { message: { role: "assistant", content: [] } },
      };
    case "turnStart":
      return { type: "turn/start", seq, data: { turn: 1 } };
    default:
      throw new Error(`unknown descriptor kind ${descriptor.kind}`);
  }
}

/** The shipped `deriveEventMessage` rules, for sessions without the method. */
function deriveFromPayload(event) {
  switch (event.type) {
    case "user/message":
      return event.data;
    case "system/message":
    case "developer/message":
    case "assistant/message": {
      const message = event.data?.message;
      if (message === undefined) return null;
      return Array.isArray(message.content) && message.content.length === 0 ? null : message;
    }
    case "tool/result":
      return event.data?.message ?? null;
    default:
      return null;
  }
}

/**
 * Fake session with the duck-typed surface API the plugin reads:
 * `surface.nodes`, `eventAt`, `seq`, `requestHeader`, `deriveEventMessage`.
 */
function createFakeSession(descriptors, options = {}) {
  const events = new Map();
  const nodes = [];
  let nextSeq = 0;
  const withDerive = options.withDerive !== false;

  const session = {
    surface: { nodes },
    get seq() {
      return nextSeq;
    },
    eventAt(seq) {
      return events.get(seq);
    },
    requestHeader() {
      const header = {};
      if (options.tools !== undefined) header.tools = options.tools;
      if (options.route !== undefined) header.config = options.route;
      return options.tools === undefined && options.route === undefined ? undefined : header;
    },
    appendEvent(descriptor) {
      const event = makeEvent(descriptor, nextSeq);
      events.set(nextSeq, event);
      nextSeq += 1;
      nodes.push(event.seq);
      return event;
    },
    /**
     * Replace a span with checkpoint messages, like the backend. `replacementCount`
     * defaults to one; a value above one simulates a backend that barely shrinks.
     */
    replaceSpanWithCheckpoint(start, end, replacementCount = 1) {
      const startIdx = nodes.indexOf(start);
      const endIdx = nodes.indexOf(end);
      assert.notEqual(startIdx, -1, `span start ${start} must be on the surface`);
      assert.notEqual(endIdx, -1, `span end ${end} must be on the surface`);
      assert.ok(startIdx <= endIdx, "span start must precede span end");
      const replacements = [];
      for (let index = 0; index < replacementCount; index += 1) {
        const event = {
          type: "user/message",
          seq: nextSeq,
          data: { role: "user", content: [{ type: "text", text: `[compacted ${index}]` }] },
        };
        events.set(nextSeq, event);
        replacements.push(nextSeq);
        nextSeq += 1;
      }
      nodes.splice(startIdx, endIdx - startIdx + 1, ...replacements);
      return replacements;
    },
  };
  if (withDerive) {
    session.deriveEventMessage = (event) => deriveFromPayload(event);
  }
  for (const descriptor of descriptors) session.appendEvent(descriptor);
  return session;
}

/**
 * Fake compaction service: records every call and mutates the calling agent's
 * surface, the way `compactRegion` does.
 */
function createFakeCompaction(options = {}) {
  const calls = [];
  return {
    calls,
    async compactRegion(start, end, agent, signal) {
      const session = agent.session;
      const nodes = session.surface.nodes;
      const startIdx = nodes.indexOf(start);
      const endIdx = nodes.indexOf(end);
      // Snapshot the invariants at call time: the surface changes afterwards.
      const balance = startIdx === -1 || endIdx === -1 ? [] : surfaceBalance(session);
      calls.push({
        start,
        end,
        agent,
        signal,
        startIdx,
        endIdx,
        width: startIdx === -1 || endIdx === -1 ? 0 : endIdx - startIdx + 1,
        startBalanced: balance[startIdx] === true,
        endBalanced: balance[endIdx + 1] === true,
        includesHead: startIdx <= 0 && endIdx >= 0,
      });
      if (options.mutate === false) return { startSeq: start, endSeq: end };
      const spanLength = endIdx - startIdx + 1;
      const replacementCount = options.replacementCount ?? 1;
      if (replacementCount >= spanLength) {
        throw new Error("fake compaction cannot grow the surface");
      }
      session.replaceSpanWithCheckpoint(start, end, replacementCount);
      return { startSeq: start, endSeq: end };
    },
  };
}

/** Fake Cordis context: captures listeners, logs, and resolves services. */
function createFakeCtx(services = {}) {
  const entries = new Map();
  const logs = { info: [], warn: [] };
  const ctx = {
    logs,
    logger: {
      info: (message) => logs.info.push(message),
      warn: (message) => logs.warn.push(message),
    },
    on(event, callback, options) {
      const list = entries.get(event) ?? [];
      if (options?.prepend) list.unshift({ callback, options });
      else list.push({ callback, options });
      entries.set(event, list);
      return () => {};
    },
    get(serviceName) {
      return services[serviceName];
    },
    listeners(event) {
      return (entries.get(event) ?? []).map((entry) => entry.callback);
    },
  };
  return ctx;
}

/**
 * Run a waterfall the way Cordis does: outermost listener first, each receiving
 * `next`, with the innermost fallback last.
 */
function dispatchWaterfall(ctx, event, payload, inner = async () => undefined) {
  const chain = ctx.listeners(event);
  const step = (index) => {
    if (index >= chain.length) return inner();
    return chain[index](payload, () => step(index + 1));
  };
  return step(0);
}

function indexOfSeq(session, seq) {
  return session.surface.nodes.indexOf(seq);
}

/** Assert every selected span is balanced on both edges and within the width cap. */
function assertSegmentsSafe(session, spans, maxSpanItems) {
  const balance = surfaceBalance(session);
  for (const span of spans) {
    const startIdx = indexOfSeq(session, span.start);
    const endIdx = indexOfSeq(session, span.end);
    assert.notEqual(startIdx, -1, "span start is on the surface");
    assert.notEqual(endIdx, -1, "span end is on the surface");
    assert.ok(endIdx >= startIdx, "span start precedes span end");
    assert.ok(
      endIdx - startIdx + 1 <= maxSpanItems,
      `span ${span.start}-${span.end} is ${endIdx - startIdx + 1} nodes wide, cap ${maxSpanItems}`
    );
    assert.equal(balance[startIdx], true, `span start ${span.start} is a balanced cut`);
    assert.equal(balance[endIdx + 1], true, `span end ${span.end} is a balanced cut`);
  }
}

const ITEM_LIMIT_FAILURE = {
  code: "CONTEXT_WINDOW_EXCEEDED",
  message:
    "400 [code=context_length_exceeded] Input is too long: conversation history exceeds the allowed input item limit (1002 > 1000 items). Compact the conversation and retry.",
};

// ---------------------------------------------------------------------------
// Public contract
// ---------------------------------------------------------------------------

test("exports the frozen public contract", () => {
  assert.equal(name, "dsh-context-guard");
  assert.deepEqual(DEFAULT_CONFIG, {
    thresholdItems: 750,
    targetItems: 450,
    maxSpanItems: 400,
    maxSegments: 6,
    auto: true,
    safetyMargin: 100,
    modelPolicies: [],
  });
  assert.ok(Object.isFrozen(DEFAULT_CONFIG));
  assert.ok(Object.isFrozen(DEFAULT_CONFIG.modelPolicies));
  for (const fn of [
    resolveConfig,
    resolveRouteConfig,
    parseItemLimit,
    countRequestItems,
    surfaceBalance,
    selectCompactionSegments,
    apply,
  ]) {
    assert.equal(typeof fn, "function");
  }
  assert.equal(plugin.name, name);
  assert.equal(plugin.DEFAULT_CONFIG, DEFAULT_CONFIG);
  assert.equal(plugin.resolveConfig, resolveConfig);
  assert.equal(plugin.resolveRouteConfig, resolveRouteConfig);
  assert.equal(plugin.parseItemLimit, parseItemLimit);
  assert.equal(plugin.countRequestItems, countRequestItems);
  assert.equal(plugin.surfaceBalance, surfaceBalance);
  assert.equal(plugin.selectCompactionSegments, selectCompactionSegments);
  assert.equal(plugin.apply, apply);
});

test("resolveConfig fills defaults and freezes the result", () => {
  const resolved = resolveConfig({});
  assert.deepEqual(resolved, DEFAULT_CONFIG);
  assert.ok(Object.isFrozen(resolved));

  const custom = resolveConfig({
    thresholdItems: 20,
    targetItems: 12,
    maxSpanItems: 8,
    maxSegments: 3,
    auto: false,
    safetyMargin: 7,
    modelPolicies: [{ provider: "p", model: "m", thresholdItems: 18 }],
  });
  assert.equal(custom.thresholdItems, 20);
  assert.equal(custom.targetItems, 12);
  assert.equal(custom.maxSpanItems, 8);
  assert.equal(custom.maxSegments, 3);
  assert.equal(custom.auto, false);
  assert.equal(custom.safetyMargin, 7);
  assert.deepEqual(custom.modelPolicies, [{ provider: "p", model: "m", thresholdItems: 18 }]);
  assert.ok(Object.isFrozen(custom.modelPolicies[0]));
});

test("resolveConfig rejects unknown keys, bad numbers and bad policies", () => {
  assert.throws(() => resolveConfig({ unknownKey: 1 }), /unknown config key/i);
  assert.throws(() => resolveConfig({ thresholdItems: 0 }), /positive integer/i);
  assert.throws(() => resolveConfig({ thresholdItems: -5 }), /positive integer/i);
  assert.throws(() => resolveConfig({ targetItems: 1.5 }), /positive integer/i);
  assert.throws(() => resolveConfig({ maxSpanItems: "400" }), /positive integer/i);
  assert.throws(() => resolveConfig({ maxSegments: 0 }), /positive integer/i);
  assert.throws(() => resolveConfig({ safetyMargin: 0 }), /positive integer/i);
  assert.throws(() => resolveConfig({ auto: "yes" }), /auto must be a boolean/i);
  assert.throws(() => resolveConfig([]), /plain object/i);
  assert.throws(() => resolveConfig({ modelPolicies: {} }), /must be an array/i);
  assert.throws(() => resolveConfig({ modelPolicies: [{ model: "m" }] }), /provider must be a non-empty string/i);
  assert.throws(() => resolveConfig({ modelPolicies: [{ provider: "p", model: "" }] }), /model must be a non-empty string/i);
  assert.throws(
    () => resolveConfig({ modelPolicies: [{ provider: "p", model: "m", nope: 1 }] }),
    /unknown key/i
  );
  assert.throws(
    () => resolveConfig({ modelPolicies: [{ provider: "p", model: "m", targetItems: -1 }] }),
    /positive integer/i
  );
  assert.throws(
    () =>
      resolveConfig({
        modelPolicies: [
          { provider: "p", model: "m" },
          { provider: "p", model: "m" },
        ],
      }),
    /duplicate modelPolicies/i
  );
});

test("resolveRouteConfig merges a matching override and falls back otherwise", () => {
  const config = resolveConfig({
    thresholdItems: 800,
    targetItems: 500,
    safetyMargin: 90,
    modelPolicies: [
      { provider: "gw", model: "small", thresholdItems: 300, targetItems: 200 },
      { provider: "gw", model: "wide", maxSpanItems: 40, safetyMargin: 10 },
    ],
  });

  const small = resolveRouteConfig(config, "gw", "small");
  assert.equal(small.thresholdItems, 300);
  assert.equal(small.targetItems, 200);
  assert.equal(small.maxSpanItems, 400, "unset fields inherit the defaults");
  assert.equal(small.safetyMargin, 90);

  const wide = resolveRouteConfig(config, "gw", "wide");
  assert.equal(wide.thresholdItems, 800);
  assert.equal(wide.maxSpanItems, 40);
  assert.equal(wide.safetyMargin, 10);

  const unknown = resolveRouteConfig(config, "other", "model");
  assert.equal(unknown.thresholdItems, 800);
  assert.equal(unknown.targetItems, 500);
  assert.equal(unknown.maxSpanItems, 400);

  // Raw (unvalidated) config is validated on the way in.
  const fromRaw = resolveRouteConfig({ modelPolicies: [{ provider: "a", model: "b", targetItems: 9 }] }, "a", "b");
  assert.equal(fromRaw.targetItems, 9);
  assert.equal(resolveRouteConfig(undefined, "a", "b").thresholdItems, 750);
});

test("parseItemLimit extracts the gateway numbers", () => {
  assert.deepEqual(
    parseItemLimit("Input is too long: conversation history exceeds the allowed input item limit (1002 > 1000 items)."),
    { observed: 1002, limit: 1000 }
  );
  assert.deepEqual(parseItemLimit("limit is 512 items"), { observed: null, limit: 512 });
  assert.equal(parseItemLimit("429 too many requests"), null);
  assert.equal(parseItemLimit(""), null);
  assert.equal(parseItemLimit({ message: "input item limit (10 > 8 items)" }), null, "only strings carry the numbers");
});

// ---------------------------------------------------------------------------
// Item counting
// ---------------------------------------------------------------------------

test("countRequestItems counts message nodes plus tool schemas", () => {
  const session = createFakeSession([
    { kind: "system" },
    { kind: "user" },
    { kind: "assistant", calls: 1 },
    { kind: "toolResult" },
    { kind: "user" },
  ]);
  assert.equal(countRequestItems(session), 5);

  const withTools = createFakeSession([{ kind: "system" }, { kind: "user" }], {
    tools: [{ name: "a" }, { name: "b" }, { name: "c" }],
  });
  assert.equal(countRequestItems(withTools), 5);
});

test("countRequestItems skips nodes that derive to null", () => {
  const session = createFakeSession([
    { kind: "system" },
    { kind: "emptyAssistant" },
    { kind: "turnStart" },
    { kind: "user" },
    { kind: "emptyAssistant" },
    { kind: "assistant", calls: 1 },
    { kind: "toolResult" },
  ]);
  assert.equal(countRequestItems(session), 4);
});

test("countRequestItems falls back to the payload when deriveEventMessage is absent", () => {
  const session = createFakeSession(
    [
      { kind: "system" },
      { kind: "user" },
      { kind: "emptyAssistant" },
      { kind: "assistant", calls: 1 },
      { kind: "toolResult" },
    ],
    { withDerive: false }
  );
  assert.equal(countRequestItems(session), 4);
});

test("countRequestItems tolerates a missing surface", () => {
  assert.equal(countRequestItems({}), 0);
  assert.equal(countRequestItems(undefined), 0);
});

test("countRequestItems spans below, at and above the default threshold", () => {
  const below = createFakeSession(Array.from({ length: 749 }, () => ({ kind: "user" })));
  const at = createFakeSession(Array.from({ length: 750 }, () => ({ kind: "user" })));
  const above = createFakeSession(Array.from({ length: 900 }, () => ({ kind: "user" })));
  assert.ok(countRequestItems(below) < 750);
  assert.equal(countRequestItems(at), 750);
  assert.ok(countRequestItems(above) > 750);
});

// ---------------------------------------------------------------------------
// Pairing balance
// ---------------------------------------------------------------------------

test("surfaceBalance marks the cuts that do not split a tool pair", () => {
  const session = createFakeSession([
    { kind: "system" }, // 0
    { kind: "user" }, // 1
    { kind: "assistant", calls: 2 }, // 2 opens two calls
    { kind: "toolResult" }, // 3
    { kind: "toolResult" }, // 4 closes the pair
    { kind: "user" }, // 5
    { kind: "assistant", calls: 1 }, // 6 opens one call
    { kind: "toolResult" }, // 7 closes it
  ]);
  assert.deepEqual(surfaceBalance(session), [
    true, // before the system head
    true,
    true,
    false, // inside the first pair
    false,
    true, // after the second result
    true,
    false, // inside the second pair
    true,
  ]);
});

test("surfaceBalance returns one cut per node plus the final cut", () => {
  const session = createFakeSession([{ kind: "user" }, { kind: "user" }]);
  assert.equal(surfaceBalance(session).length, session.surface.nodes.length + 1);
  assert.equal(surfaceBalance(createFakeSession([])).length, 1);
});

// ---------------------------------------------------------------------------
// Selection
// ---------------------------------------------------------------------------

test("selectCompactionSegments returns nothing when the count is at or below the target", () => {
  const session = createFakeSession(Array.from({ length: 40 }, () => ({ kind: "user" })));
  assert.deepEqual(selectCompactionSegments(session, { targetItems: 40, maxSpanItems: 10, maxSegments: 4 }), []);
  assert.deepEqual(selectCompactionSegments(session, { targetItems: 60, maxSpanItems: 10, maxSegments: 4 }), []);
});

test("selectCompactionSegments never includes the system head at node 0", () => {
  const session = createFakeSession([
    { kind: "system" },
    ...Array.from({ length: 60 }, () => ({ kind: "user" })),
  ]);
  const headSeq = session.surface.nodes[0];
  const spans = selectCompactionSegments(session, { targetItems: 20, maxSpanItems: 12, maxSegments: 6 });
  assert.ok(spans.length > 0);
  for (const span of spans) {
    const startIdx = indexOfSeq(session, span.start);
    const endIdx = indexOfSeq(session, span.end);
    assert.ok(startIdx >= 1, "no span starts at the system head");
    assert.ok(endIdx >= 1, "no span ends at the system head");
    assert.notEqual(span.start, headSeq);
  }
});

test("selectCompactionSegments bounds width, respects maxSegments and reaches the target", () => {
  const session = createFakeSession([
    { kind: "system" },
    ...Array.from({ length: 900 }, () => ({ kind: "user" })),
  ]);
  const config = resolveConfig({});
  const spans = selectCompactionSegments(session, config);
  assert.ok(spans.length > 0);
  assert.ok(spans.length <= config.maxSegments);
  assertSegmentsSafe(session, spans, config.maxSpanItems);

  for (const span of spans) session.replaceSpanWithCheckpoint(span.start, span.end);
  const items = countRequestItems(session);
  assert.ok(items <= config.targetItems, `expected ${items} <= ${config.targetItems}`);
});

test("selectCompactionSegments keeps tool pairs intact", () => {
  const descriptors = [{ kind: "system" }];
  for (let group = 0; group < 120; group += 1) {
    descriptors.push({ kind: "assistant", calls: 2 });
    descriptors.push({ kind: "toolResult" });
    descriptors.push({ kind: "toolResult" });
  }
  const session = createFakeSession(descriptors);
  const spans = selectCompactionSegments(session, { targetItems: 100, maxSpanItems: 40, maxSegments: 6 });
  assert.ok(spans.length > 0);
  assertSegmentsSafe(session, spans, 40);
});

test("selectCompactionSegments returns nothing for a session with no safe span", () => {
  const session = createFakeSession([{ kind: "system" }, { kind: "assistant", calls: 1 }]);
  assert.deepEqual(selectCompactionSegments(session, { targetItems: 1, maxSpanItems: 10, maxSegments: 2 }), []);
});

// ---------------------------------------------------------------------------
// Preventive trigger
// ---------------------------------------------------------------------------

test("pre-step does not compact below the threshold", async () => {
  const session = createFakeSession(Array.from({ length: 9 }, () => ({ kind: "user" })));
  const compaction = createFakeCompaction();
  const ctx = createFakeCtx({ compaction });
  apply(ctx, { thresholdItems: 10, targetItems: 6, maxSpanItems: 3, maxSegments: 4 });

  const signal = new AbortController().signal;
  const decision = await dispatchWaterfall(
    ctx,
    "agent/pre-step",
    { agent: { session, options: {} }, signal },
    async () => ({ kind: "enter", messages: [] })
  );
  assert.deepEqual(decision, { kind: "enter", messages: [] });
  assert.equal(compaction.calls.length, 0);
});

test("pre-step compacts at the threshold and stops at the target", async () => {
  const session = createFakeSession(Array.from({ length: 10 }, () => ({ kind: "user" })));
  const compaction = createFakeCompaction();
  const ctx = createFakeCtx({ compaction });
  apply(ctx, { thresholdItems: 10, targetItems: 6, maxSpanItems: 3, maxSegments: 4 });

  const signal = new AbortController().signal;
  await dispatchWaterfall(
    ctx,
    "agent/pre-step",
    { agent: { session, options: {} }, signal },
    async () => ({ kind: "enter", messages: [] })
  );
  assert.ok(compaction.calls.length > 0, "compaction fires at the threshold");
  assert.ok(compaction.calls.length <= 4, "segments are bounded by maxSegments");
  assert.ok(countRequestItems(session) <= 6, `stopped at the target: ${countRequestItems(session)}`);
  assert.match(ctx.logs.info.join("\n"), /item budget compaction \(pre-step\)/);
});

test("pre-step segments are pairing-balanced, width-bounded and never cover the system head", async () => {
  const descriptors = [{ kind: "system" }];
  for (let group = 0; group < 400; group += 1) {
    descriptors.push({ kind: "assistant", calls: 1 });
    descriptors.push({ kind: "toolResult" });
    descriptors.push({ kind: "user" });
  }
  const session = createFakeSession(descriptors);
  const headSeq = session.surface.nodes[0];
  const compaction = createFakeCompaction();
  const ctx = createFakeCtx({ compaction });
  apply(ctx, { thresholdItems: 700, targetItems: 450, maxSpanItems: 200, maxSegments: 6 });

  const signal = new AbortController().signal;
  await dispatchWaterfall(
    ctx,
    "agent/pre-step",
    { agent: { session, options: {} }, signal },
    async () => ({ kind: "enter", messages: [] })
  );

  assert.ok(compaction.calls.length > 0);
  assert.ok(compaction.calls.length <= 6);
  let previousEnd = -1;
  for (const call of compaction.calls) {
    assert.notEqual(call.startIdx, -1, "span start is on the surface when called");
    assert.notEqual(call.endIdx, -1, "span end is on the surface when called");
    assert.ok(call.endIdx >= call.startIdx);
    assert.ok(call.width <= 200, `span width ${call.width} exceeds 200`);
    // Surface indexes shift as earlier spans are replaced, but sequence numbers
    // only grow, so sequence order is what proves the spans are disjoint.
    assert.ok(call.start > previousEnd, "spans advance oldest-first without overlap");
    assert.equal(call.startBalanced, true, `start ${call.start} is a balanced cut`);
    assert.equal(call.endBalanced, true, `end ${call.end} is a balanced cut`);
    assert.notEqual(call.start, headSeq, "the system head is never inside a span");
    assert.notEqual(call.end, headSeq, "the system head is never inside a span");
    assert.equal(call.includesHead, false, "the system head is never inside a span");
    previousEnd = call.end;
  }
  assert.ok(countRequestItems(session) <= 450, `stopped at the target: ${countRequestItems(session)}`);
});

test("a large volume of tool results compacts correctly", async () => {
  const descriptors = [{ kind: "system" }];
  for (let group = 0; group < 250; group += 1) {
    descriptors.push({ kind: "assistant", calls: 2 });
    descriptors.push({ kind: "toolResult" });
    descriptors.push({ kind: "toolResult" });
  }
  const session = createFakeSession(descriptors);
  const compaction = createFakeCompaction();
  const ctx = createFakeCtx({ compaction });
  apply(ctx, {});

  assert.ok(countRequestItems(session) >= DEFAULT_CONFIG.thresholdItems);
  const signal = new AbortController().signal;
  await dispatchWaterfall(
    ctx,
    "agent/pre-step",
    { agent: { session, options: { provider: "gw", model: "m" } }, signal },
    async () => ({ kind: "enter", messages: [] })
  );
  assert.ok(compaction.calls.length > 0);
  assert.ok(compaction.calls.length <= DEFAULT_CONFIG.maxSegments);
  assert.ok(countRequestItems(session) <= DEFAULT_CONFIG.targetItems);
  assert.match(ctx.logs.info.join("\n"), /provider=gw model=m/);
});

test("the same fingerprint is not compacted twice in a row", async () => {
  const session = createFakeSession(Array.from({ length: 900 }, () => ({ kind: "user" })));
  // A service that succeeds but does not change the surface: the second pass
  // must refuse instead of looping.
  const compaction = createFakeCompaction({ mutate: false });
  const ctx = createFakeCtx({ compaction });
  apply(ctx, {});
  const signal = new AbortController().signal;
  const payload = { agent: { session, options: {} }, signal };

  await dispatchWaterfall(ctx, "agent/pre-step", payload, async () => ({ kind: "enter", messages: [] }));
  const callsAfterFirst = compaction.calls.length;
  assert.ok(callsAfterFirst > 0);

  await dispatchWaterfall(ctx, "agent/pre-step", payload, async () => ({ kind: "enter", messages: [] }));
  assert.equal(compaction.calls.length, callsAfterFirst, "the unchanged history is not compacted again");
  assert.match(ctx.logs.warn.join("\n"), /refused/i);
});

// ---------------------------------------------------------------------------
// Recovery
// ---------------------------------------------------------------------------

test("an item-limit rejection retries exactly once and then passes the error through", async () => {
  const session = createFakeSession(Array.from({ length: 900 }, () => ({ kind: "user" })));
  const compaction = createFakeCompaction();
  const ctx = createFakeCtx({ compaction });
  apply(ctx, {});
  const agent = { session, options: { provider: "gw", model: "m" } };
  const signal = new AbortController().signal;

  const first = await dispatchWaterfall(
    ctx,
    "agent/request-error",
    { agent, failure: ITEM_LIMIT_FAILURE, signal, provider: "gw" },
    async () => undefined
  );
  assert.deepEqual(first, { kind: "retry" });
  assert.ok(compaction.calls.length > 0);
  assert.ok(countRequestItems(session) <= DEFAULT_CONFIG.targetItems);
  assert.match(ctx.logs.info.join("\n"), /request-error/);

  const second = await dispatchWaterfall(
    ctx,
    "agent/request-error",
    { agent, failure: ITEM_LIMIT_FAILURE, signal, provider: "gw" },
    async () => undefined
  );
  assert.equal(second, undefined, "the single retry must not repeat");
  assert.match(ctx.logs.warn.join("\n"), /already spent/i);
});

test("a non-item-limit error passes straight through untouched", async () => {
  const session = createFakeSession(Array.from({ length: 900 }, () => ({ kind: "user" })));
  const compaction = createFakeCompaction();
  const ctx = createFakeCtx({ compaction });
  apply(ctx, {});
  const signal = new AbortController().signal;

  let innerCalls = 0;
  const result = await dispatchWaterfall(
    ctx,
    "agent/request-error",
    { agent: { session, options: {} }, failure: { code: "RATE_LIMIT", message: "429 too many requests" }, signal },
    async () => {
      innerCalls += 1;
      return undefined;
    }
  );
  assert.equal(result, undefined);
  assert.equal(innerCalls, 1);
  assert.equal(compaction.calls.length, 0);

  const tokenOverflow = await dispatchWaterfall(
    ctx,
    "agent/request-error",
    {
      agent: { session, options: {} },
      failure: { code: "CONTEXT_WINDOW_EXCEEDED", message: "maximum context length is 128000 tokens" },
      signal,
    },
    async () => undefined
  );
  assert.equal(tokenOverflow, undefined);
  assert.equal(compaction.calls.length, 0, "the token-based backend keeps ownership of token overflows");
});

test("recovery gives up when it cannot get back under the limit", async () => {
  const session = createFakeSession(Array.from({ length: 900 }, () => ({ kind: "user" })));
  // A backend that only shrinks each span by one node keeps the count above the
  // threshold, so the plugin must surface the original error instead of looping.
  const compaction = {
    calls: [],
    async compactRegion(start, end, agent) {
      this.calls.push({ start, end, agent });
      const nodes = agent.session.surface.nodes;
      const spanLength = nodes.indexOf(end) - nodes.indexOf(start) + 1;
      agent.session.replaceSpanWithCheckpoint(start, end, spanLength - 1);
      return { startSeq: start, endSeq: end };
    },
  };
  const ctx = createFakeCtx({ compaction });
  apply(ctx, {});
  const signal = new AbortController().signal;

  const result = await dispatchWaterfall(
    ctx,
    "agent/request-error",
    { agent: { session, options: {} }, failure: ITEM_LIMIT_FAILURE, signal },
    async () => undefined
  );
  assert.equal(result, undefined, "the original error surfaces instead of looping");
  assert.match(ctx.logs.warn.join("\n"), /could not get under/i);
  assert.ok(compaction.calls.length <= DEFAULT_CONFIG.maxSegments);
});

test("a learned item limit clamps that route only", async () => {
  const routeA = { provider: "routeA", model: "modelA" };
  const routeB = { provider: "routeB", model: "modelB" };
  const sessionA = createFakeSession(Array.from({ length: 900 }, () => ({ kind: "user" })), { route: routeA });
  const compaction = createFakeCompaction();
  const ctx = createFakeCtx({ compaction });
  // 950 sits above the learned ceiling after the rejection below (1000 - 100).
  apply(ctx, { thresholdItems: 950, targetItems: 450 });
  const signal = new AbortController().signal;

  await dispatchWaterfall(
    ctx,
    "agent/request-error",
    { agent: { session: sessionA, options: {} }, failure: ITEM_LIMIT_FAILURE, signal },
    async () => undefined
  );
  const logs = ctx.logs.info.join("\n");
  assert.match(logs, /learned item limit 1000 for routeA\/modelA/);

  // Route A now trips at 900 (1000 - safetyMargin 100); route B still trips at 950.
  const sessionA2 = createFakeSession(Array.from({ length: 910 }, () => ({ kind: "user" })), { route: routeA });
  const sessionB = createFakeSession(Array.from({ length: 910 }, () => ({ kind: "user" })), { route: routeB });
  const before = compaction.calls.length;
  await dispatchWaterfall(
    ctx,
    "agent/pre-step",
    { agent: { session: sessionA2, options: {} }, signal },
    async () => ({ kind: "enter", messages: [] })
  );
  const afterA = compaction.calls.length;
  assert.ok(afterA > before, "route A compacts at its learned threshold");
  assert.match(ctx.logs.info.join("\n"), /using learned item limit for routeA\/modelA: threshold 950 -> 900/);
  assert.ok(countRequestItems(sessionA2) <= 450);

  await dispatchWaterfall(
    ctx,
    "agent/pre-step",
    { agent: { session: sessionB, options: {} }, signal },
    async () => ({ kind: "enter", messages: [] })
  );
  assert.equal(compaction.calls.length, afterA, "route B keeps the configured 950 threshold");
  assert.equal(countRequestItems(sessionB), 910);
});

// ---------------------------------------------------------------------------
// Graceful absence and isolation
// ---------------------------------------------------------------------------

test("absent compaction service logs once and does nothing without throwing", async () => {
  const session = createFakeSession(Array.from({ length: 900 }, () => ({ kind: "user" })));
  const ctx = createFakeCtx({});
  assert.doesNotThrow(() => apply(ctx, {}));

  const signal = new AbortController().signal;
  const payload = { agent: { session, options: {} }, signal };
  const decision = await dispatchWaterfall(ctx, "agent/pre-step", payload, async () => ({
    kind: "enter",
    messages: [],
  }));
  assert.deepEqual(decision, { kind: "enter", messages: [] });

  const failure = await dispatchWaterfall(
    ctx,
    "agent/request-error",
    { agent: { session, options: {} }, failure: ITEM_LIMIT_FAILURE, signal },
    async () => undefined
  );
  assert.equal(failure, undefined);
  assert.equal(countRequestItems(session), 900, "the surface is untouched");

  const warnings = ctx.logs.warn.filter((line) => /compaction service/i.test(line));
  assert.equal(warnings.length, 1, "the missing service is warned exactly once");
});

test("a compaction service without compactRegion is treated as absent", async () => {
  const session = createFakeSession(Array.from({ length: 900 }, () => ({ kind: "user" })));
  const ctx = createFakeCtx({ compaction: { measure() {} } });
  apply(ctx, {});
  const signal = new AbortController().signal;
  const decision = await dispatchWaterfall(
    ctx,
    "agent/pre-step",
    { agent: { session, options: {} }, signal },
    async () => ({ kind: "enter", messages: [] })
  );
  assert.deepEqual(decision, { kind: "enter", messages: [] });
  assert.equal(countRequestItems(session), 900);
  assert.match(ctx.logs.warn.join("\n"), /no compactRegion/i);
});

test("auto:false leaves the agent loop untouched", async () => {
  const session = createFakeSession(Array.from({ length: 900 }, () => ({ kind: "user" })));
  const compaction = createFakeCompaction();
  const ctx = createFakeCtx({ compaction });
  apply(ctx, { auto: false });
  const signal = new AbortController().signal;
  const decision = await dispatchWaterfall(
    ctx,
    "agent/pre-step",
    { agent: { session, options: {} }, signal },
    async () => ({ kind: "enter", messages: [] })
  );
  assert.deepEqual(decision, { kind: "enter", messages: [] });
  assert.equal(compaction.calls.length, 0);
  assert.equal(ctx.listeners("agent/pre-step").length + ctx.listeners("agent/request-error").length, 0);
});

test("per-agent state is isolated between two sessions", async () => {
  const routeA = { provider: "iso-a", model: "m" };
  const routeB = { provider: "iso-b", model: "m" };
  const firstSession = createFakeSession(Array.from({ length: 900 }, () => ({ kind: "user" })), { route: routeA });
  const secondSession = createFakeSession(Array.from({ length: 900 }, () => ({ kind: "user" })), { route: routeB });
  const compaction = createFakeCompaction();
  const ctx = createFakeCtx({ compaction });
  apply(ctx, {});
  const signal = new AbortController().signal;

  const firstAgent = { session: firstSession, options: {} };
  const secondAgent = { session: secondSession, options: {} };

  const first = await dispatchWaterfall(
    ctx,
    "agent/request-error",
    { agent: firstAgent, failure: ITEM_LIMIT_FAILURE, signal },
    async () => undefined
  );
  assert.deepEqual(first, { kind: "retry" });
  const callsAfterFirst = compaction.calls.length;
  assert.ok(callsAfterFirst > 0);
  assert.ok(compaction.calls.every((call) => call.agent === firstAgent));

  const second = await dispatchWaterfall(
    ctx,
    "agent/request-error",
    { agent: secondAgent, failure: ITEM_LIMIT_FAILURE, signal },
    async () => undefined
  );
  assert.deepEqual(second, { kind: "retry" }, "a different agent keeps its own retry budget");
  assert.ok(compaction.calls.length > callsAfterFirst, "the second session compacts too");
  assert.ok(
    compaction.calls.slice(callsAfterFirst).every((call) => call.agent === secondAgent),
    "each agent only compacts its own session"
  );

  // The first agent's budget stays spent, so a repeat for it does not retry.
  assert.equal(
    await dispatchWaterfall(ctx, "agent/request-error", { agent: firstAgent, failure: ITEM_LIMIT_FAILURE, signal }, async () => undefined),
    undefined
  );
});

test("a new assistant message resets the retry budget", async () => {
  const session = createFakeSession(Array.from({ length: 900 }, () => ({ kind: "user" })));
  const compaction = createFakeCompaction();
  const ctx = createFakeCtx({ compaction });
  apply(ctx, {});
  const agent = { session, options: {} };
  const signal = new AbortController().signal;

  const payload = { agent, failure: ITEM_LIMIT_FAILURE, signal };
  assert.deepEqual(
    await dispatchWaterfall(ctx, "agent/request-error", payload, async () => undefined),
    { kind: "retry" }
  );
  assert.equal(await dispatchWaterfall(ctx, "agent/request-error", payload, async () => undefined), undefined);

  for (const listener of ctx.listeners("session/event")) {
    listener(session, { type: "assistant/message", seq: 1 });
  }
  // Grow the surface so the new history has its own fingerprint.
  for (let index = 0; index < 400; index += 1) session.appendEvent({ kind: "user" });
  assert.deepEqual(
    await dispatchWaterfall(ctx, "agent/request-error", payload, async () => undefined),
    { kind: "retry" },
    "the retry budget resets after a new assistant message"
  );
});
