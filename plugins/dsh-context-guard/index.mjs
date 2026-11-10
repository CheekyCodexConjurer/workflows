/**
 * dsh-context-guard: an item-budget trigger and a segmented recovery path for
 * providers that cap the number of ITEMS per request (serialized messages plus
 * tool schemas), independently of the token-based compaction backend.
 *
 * The shipped `dsh-compaction-basic` engine only reacts to tokens, so a session
 * can be rejected while far below the model's token window. This plugin adds a
 * second, item-count trigger and a recovery that never hands the summarizer a
 * span larger than `maxSpanItems` surface nodes.
 *
 * Design constraints:
 * - No `@deepseek-ai/*` imports. The plugin is installed outside the Harness
 *   package tree, where those specifiers do not resolve. Everything it needs
 *   from a session is duck-typed.
 * - The only service method it calls is
 *   `compaction.compactRegion(start, end, agent, signal)`.
 * - It never throws into the agent loop: every handler contains its failure and
 *   continues the waterfall.
 */

export const name = "dsh-context-guard";

/** Validated plugin defaults; also the accepted top-level configuration key set. */
export const DEFAULT_CONFIG = Object.freeze({
  thresholdItems: 750,
  targetItems: 450,
  maxSpanItems: 400,
  maxSegments: 6,
  auto: true,
  safetyMargin: 100,
  modelPolicies: Object.freeze([]),
});

const CONFIG_KEYS = new Set(Object.keys(DEFAULT_CONFIG));

/** Numeric fields an exact provider/model override may set. */
const POLICY_NUMERIC_KEYS = new Set([
  "thresholdItems",
  "targetItems",
  "maxSpanItems",
  "maxSegments",
  "safetyMargin",
]);

/** Provider-neutral failure class for a request rejected by its context window. */
const CONTEXT_WINDOW_EXCEEDED_CODE = "CONTEXT_WINDOW_EXCEEDED";

/**
 * Wording that identifies an ITEM cap rather than a token cap. The measured
 * gateway text is "Input is too long: conversation history exceeds the allowed
 * input item limit (1002 > 1000 items)."
 */
const ITEM_LIMIT_TEXT =
  /exceeds?\s+the\s+allowed\s+input\s+item\s+limit|\binput\s+item\s+limit\b|\bitem\s+limit\b|\btoo\s+many\s+(?:input\s+)?items\b|\bmaximum\s+(?:number\s+of\s+)?(?:input\s+)?items\b|\bnumber\s+of\s+(?:input\s+)?items\b/i;

/** Reported and allowed item counts inside the rejection text, e.g. "1002 > 1000 items". */
const ITEM_LIMIT_NUMBERS = /(\d+)\s*>\s*(\d+)\s*items?\b/i;

/** A bare "limit is N items" phrasing used by some gateways. */
const ITEM_LIMIT_CAP = /\blimit(?:ed)?\s+(?:is\s+|to\s+)?(\d+)\s*items?\b/i;

/**
 * Learned provider ceilings, keyed by `provider\u0000model`, for the life of
 * this process only. A gateway's documented limit can change between DSH
 * restarts, so the value is deliberately never persisted: each process starts
 * from the configured thresholds and learns again from a real rejection.
 */
const learnedItemLimits = new Map();

/** Cache of already-validated configs, so per-request route resolution stays cheap. */
const resolvedConfigs = new WeakSet();

/** Read an untrusted numeric option, treating anything unusable as absent. */
function positiveIntegerOr(value, fallback) {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : fallback;
}

/** Reject one config value the same way the other local plugins do. */
function requirePositiveInteger(key, value) {
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    throw new Error(
      `dsh-context-guard: ${key} must be a positive integer (got ${JSON.stringify(value)})`
    );
  }
  return value;
}

/** Validate one exact provider/model override and freeze it. */
function resolveModelPolicy(entry, index, seen) {
  const subject = `modelPolicies[${index}]`;
  if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
    throw new Error(`dsh-context-guard: ${subject} must be a plain object`);
  }
  const provider = entry.provider;
  const model = entry.model;
  if (typeof provider !== "string" || provider.length === 0) {
    throw new Error(`dsh-context-guard: ${subject}.provider must be a non-empty string`);
  }
  if (typeof model !== "string" || model.length === 0) {
    throw new Error(`dsh-context-guard: ${subject}.model must be a non-empty string`);
  }
  const key = `${provider}\u0000${model}`;
  if (seen.has(key)) {
    throw new Error(
      `dsh-context-guard: duplicate modelPolicies entry for ${provider}/${model}`
    );
  }
  seen.add(key);
  const policy = { provider, model };
  for (const field of Object.keys(entry)) {
    if (field === "provider" || field === "model") continue;
    if (!POLICY_NUMERIC_KEYS.has(field)) {
      throw new Error(`dsh-context-guard: ${subject} has unknown key "${field}"`);
    }
    policy[field] = requirePositiveInteger(`${subject}.${field}`, entry[field]);
  }
  return Object.freeze(policy);
}

/**
 * Validate an untrusted plugin configuration.
 *
 * @param config - value from the Cordis patch row; `{}` when absent.
 * @returns a frozen, fully populated configuration.
 * @throws when the config is not a plain object, names an unknown key, supplies
 *   a non-positive / non-integer number or a non-boolean `auto`, or a
 *   `modelPolicies` entry is malformed or duplicated.
 */
export function resolveConfig(config = {}) {
  const source = config ?? {};
  if (typeof source !== "object" || Array.isArray(source)) {
    throw new Error("dsh-context-guard: config must be a plain object");
  }
  for (const key of Object.keys(source)) {
    if (!CONFIG_KEYS.has(key)) {
      throw new Error(`dsh-context-guard: unknown config key "${key}"`);
    }
  }
  const thresholdItems = requirePositiveInteger(
    "thresholdItems",
    source.thresholdItems ?? DEFAULT_CONFIG.thresholdItems
  );
  const targetItems = requirePositiveInteger(
    "targetItems",
    source.targetItems ?? DEFAULT_CONFIG.targetItems
  );
  const maxSpanItems = requirePositiveInteger(
    "maxSpanItems",
    source.maxSpanItems ?? DEFAULT_CONFIG.maxSpanItems
  );
  const maxSegments = requirePositiveInteger(
    "maxSegments",
    source.maxSegments ?? DEFAULT_CONFIG.maxSegments
  );
  const safetyMargin = requirePositiveInteger(
    "safetyMargin",
    source.safetyMargin ?? DEFAULT_CONFIG.safetyMargin
  );
  const auto = source.auto ?? DEFAULT_CONFIG.auto;
  if (typeof auto !== "boolean") {
    throw new Error(`dsh-context-guard: auto must be a boolean (got ${JSON.stringify(auto)})`);
  }
  const rawPolicies = source.modelPolicies ?? DEFAULT_CONFIG.modelPolicies;
  if (!Array.isArray(rawPolicies)) {
    throw new Error("dsh-context-guard: modelPolicies must be an array");
  }
  const seen = new Set();
  const modelPolicies = Object.freeze(
    rawPolicies.map((entry, index) => resolveModelPolicy(entry, index, seen))
  );
  const resolved = Object.freeze({
    thresholdItems,
    targetItems,
    maxSpanItems,
    maxSegments,
    auto,
    safetyMargin,
    modelPolicies,
  });
  resolvedConfigs.add(resolved);
  return resolved;
}

/**
 * Effective configuration for one concrete route: the validated defaults with
 * the matching `modelPolicies` entry merged over them.
 *
 * @param config - validated or raw configuration; raw input is validated first.
 * @param provider - routed provider id.
 * @param model - routed model id.
 * @returns a frozen config; an unknown route yields the defaults unchanged.
 */
export function resolveRouteConfig(config, provider, model) {
  const base =
    config !== null && typeof config === "object" && resolvedConfigs.has(config)
      ? config
      : resolveConfig(config ?? {});
  if (base.modelPolicies.length === 0) return base;
  const match = base.modelPolicies.find(
    (policy) => policy.provider === provider && policy.model === model
  );
  if (match === undefined) return base;
  return Object.freeze({
    thresholdItems: match.thresholdItems ?? base.thresholdItems,
    targetItems: match.targetItems ?? base.targetItems,
    maxSpanItems: match.maxSpanItems ?? base.maxSpanItems,
    maxSegments: match.maxSegments ?? base.maxSegments,
    auto: base.auto,
    safetyMargin: match.safetyMargin ?? base.safetyMargin,
    modelPolicies: base.modelPolicies,
  });
}

/**
 * Extract the gateway's own item numbers from an item-limit message.
 *
 * @param text - provider message (a thrown value is rendered when it is not a string).
 * @returns `{ observed, limit }`, or `null` when the text carries no item cap.
 *   `observed` is `null` for a bare "limit is N items" phrasing.
 */
export function parseItemLimit(text) {
  if (typeof text !== "string") return null;
  const message = text;
  const pair = message.match(ITEM_LIMIT_NUMBERS);
  if (pair !== null) {
    const observed = Number(pair[1]);
    const limit = Number(pair[2]);
    if (Number.isSafeInteger(observed) && Number.isSafeInteger(limit) && limit > 0) {
      return { observed, limit };
    }
  }
  const cap = message.match(ITEM_LIMIT_CAP);
  if (cap !== null) {
    const limit = Number(cap[1]);
    if (Number.isSafeInteger(limit) && limit > 0) return { observed: null, limit };
  }
  return null;
}

/** Current surface sequences in model-visible order (never throws). */
function surfaceNodes(session) {
  const nodes = session?.surface?.nodes;
  return Array.isArray(nodes) ? nodes : [];
}

/** Read one session event by sequence (never throws). */
function eventAt(session, seq) {
  if (typeof session?.eventAt !== "function") return undefined;
  try {
    return session.eventAt(seq);
  } catch {
    return undefined;
  }
}

/**
 * Project one event into the message it derives to, or `null` when it produces
 * none. Mirrors the shipped `deriveEventMessage` when the session exposes that
 * method, and otherwise reproduces its per-type rules from the event payload.
 *
 * @param session - session whose live projections apply.
 * @param event - surface event.
 * @returns the derived message, or `null`.
 */
function deriveMessage(session, event) {
  if (event === undefined || event === null) return null;
  if (typeof session?.deriveEventMessage === "function") {
    try {
      const message = session.deriveEventMessage(event);
      return message === undefined ? null : message;
    } catch {
      // Fall through to the payload shape rather than failing the count.
    }
  }
  const data = event.data;
  switch (event.type) {
    case "user/message":
      return data ?? null;
    case "system/message":
    case "developer/message":
    case "assistant/message": {
      const message = data?.message ?? null;
      if (message === null) return null;
      const content = message.content;
      return Array.isArray(content) && content.length === 0 ? null : message;
    }
    case "tool/result":
      return data?.message ?? null;
    default:
      return null;
  }
}

/** Whether one surface node projects to a model-visible message. */
function isMessageNode(session, seq) {
  return deriveMessage(session, eventAt(session, seq)) !== null;
}

/** Declared tool-schema count of the last logged request header. */
function toolSchemaCount(session) {
  if (typeof session?.requestHeader !== "function") return 0;
  try {
    const header = session.requestHeader();
    const tools = header?.tools;
    return Array.isArray(tools) ? tools.length : 0;
  } catch {
    return 0;
  }
}

/**
 * Items the request would carry: every current surface node that projects to a
 * message, plus the declared tool-schema count.
 *
 * Nodes that project to nothing are skipped, matching the shipped request
 * derivation. This is the estimate the gateway's own count is compared against;
 * measured error is a small over-count, absorbed by `safetyMargin`.
 *
 * @param session - live session; only read.
 * @returns the item count (a non-negative integer).
 */
export function countRequestItems(session) {
  let messages = 0;
  for (const seq of surfaceNodes(session)) {
    if (isMessageNode(session, seq)) messages += 1;
  }
  return messages + toolSchemaCount(session);
}

/** How many tool calls one surface event opens or closes. */
function toolDelta(event) {
  if (event?.type === "tool/result") return -1;
  if (event?.type !== "assistant/message") return 0;
  const content = event.data?.message?.content;
  if (!Array.isArray(content)) return 0;
  let calls = 0;
  for (const block of content) {
    if (block?.type === "tool-call") calls += 1;
  }
  return calls;
}

/**
 * Pairing balance over the current surface.
 *
 * Entry `i` is the cut immediately BEFORE surface node `i`; the final entry is
 * the cut after the last node. A cut is balanced when no assistant tool-call is
 * left unanswered across it, which is exactly the boundary `compactRegion`
 * requires. A corrupt surface (a `tool/result` with no open call) marks every
 * later cut unbalanced instead of throwing, so selection degrades to "compact
 * nothing" rather than failing the agent loop.
 *
 * @param session - live session; only read.
 * @returns boolean[] of length `nodes.length + 1`.
 */
export function surfaceBalance(session) {
  const nodes = surfaceNodes(session);
  const cuts = new Array(nodes.length + 1).fill(false);
  cuts[0] = true;
  let openCalls = 0;
  let corrupt = false;
  for (let index = 0; index < nodes.length; index += 1) {
    openCalls += toolDelta(eventAt(session, nodes[index]));
    if (openCalls < 0) {
      openCalls = 0;
      corrupt = true;
    }
    cuts[index + 1] = !corrupt && openCalls === 0;
  }
  return cuts;
}

/** Index at which a compactable range may start: 1 behind a system head, else 0. */
function firstCompactableIndex(session, nodes) {
  if (nodes.length === 0) return 0;
  const head = eventAt(session, nodes[0]);
  return head?.type === "system/message" ? 1 : 0;
}

/**
 * Ordered, disjoint, tool-pairing-balanced spans that reduce the item count
 * toward `targetItems`.
 *
 * Each span is `{ start, end }` with inclusive surface-node seqs, oldest first,
 * at most `maxSpanItems` nodes wide, and bounded by balance cuts on both edges.
 * The `system/message` at surface index 0 is never inside a span.
 *
 * The retained tail keeps the newest nodes verbatim, leaving room for the head
 * and for the one surrogate message each permitted segment appends, so the
 * post-compaction request lands at or below `targetItems`:
 * `keep = targetItems - headItems - maxSegments`. Declared tool schemas are not
 * charged against the tail, because they are not compactable: a route whose
 * schemas alone approach the target would otherwise compact its entire recent
 * history to pay for them.
 *
 * @param session - live session; only read.
 * @param options - `{ targetItems, maxSpanItems, maxSegments }`; missing or
 *   unusable values fall back to {@link DEFAULT_CONFIG}.
 * @returns spans; `[]` when nothing safe or useful can be selected.
 */
export function selectCompactionSegments(session, options = {}) {
  const source = options ?? {};
  const targetItems = positiveIntegerOr(source.targetItems, DEFAULT_CONFIG.targetItems);
  const maxSpanItems = positiveIntegerOr(source.maxSpanItems, DEFAULT_CONFIG.maxSpanItems);
  const maxSegments = positiveIntegerOr(source.maxSegments, DEFAULT_CONFIG.maxSegments);

  const nodes = surfaceNodes(session);
  if (nodes.length < 2) return [];

  const tools = toolSchemaCount(session);
  const mask = nodes.map((seq) => isMessageNode(session, seq));
  let messageCount = 0;
  for (const derived of mask) if (derived) messageCount += 1;
  if (messageCount + tools <= targetItems) return [];

  const firstIdx = firstCompactableIndex(session, nodes);
  const headItems = firstIdx === 1 ? 1 : 0;

  // Retain the newest nodes verbatim, minus the head, the tool schemas the
  // request always carries, and one surrogate summary per possible segment.
  // `targetItems` counts the whole request, so leaving the schemas out of this
  // subtraction makes the target arithmetically unreachable: with 82 schemas and
  // a 450 target, keeping 443 nodes would already be 525 items and every later
  // selection would stop on a one-node span.
  const keep = Math.max(1, targetItems - tools - headItems - maxSegments);
  let tailStart = nodes.length;
  let kept = 0;
  for (let index = nodes.length - 1; index >= firstIdx; index -= 1) {
    if (kept + 1 > keep) break;
    kept += 1;
    tailStart = index;
  }
  const lastCompactableIdx = tailStart - 1;
  if (lastCompactableIdx < firstIdx) return [];

  // Every skipped node costs one of the summaries the target already reserved;
  // aim slightly high so the last span still lands under the target.
  const needed = Math.max(0, messageCount + tools + maxSegments - targetItems);
  if (needed === 0) return [];

  const balance = surfaceBalance(session);
  const spans = [];
  let removed = 0;
  let cursor = firstIdx;
  while (spans.length < maxSegments && removed < needed && cursor <= lastCompactableIdx) {
    while (cursor <= lastCompactableIdx && !balance[cursor]) cursor += 1;
    if (cursor > lastCompactableIdx) break;
    const widestEnd = Math.min(lastCompactableIdx, cursor + maxSpanItems - 1);
    let end = widestEnd;
    while (end >= cursor && !balance[end + 1]) end -= 1;
    if (end < cursor) {
      cursor += 1;
      continue;
    }
    spans.push({ start: nodes[cursor], end: nodes[end] });
    for (let index = cursor; index <= end; index += 1) {
      if (mask[index]) removed += 1;
    }
    cursor = end + 1;
  }
  return spans;
}

/**
 * Stable identity of the history a compaction would consume: last surface seq,
 * node count, item count, and the first/last surface seqs. A refusal against the
 * same fingerprint is what stops a compaction loop.
 */
function fingerprintSurface(session) {
  const nodes = surfaceNodes(session);
  const items = countRequestItems(session);
  const head = nodes.slice(0, 3).join(".");
  const tail = nodes.slice(-3).join(".");
  const raw = `${nodes.length}|${items}|${head}|${tail}|${nodes[nodes.length - 1] ?? -1}`;
  let hash = 2166136261;
  for (let index = 0; index < raw.length; index += 1) {
    hash ^= raw.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `${nodes.length}:${items}:${(hash >>> 0).toString(36)}`;
}

/** Resolve the provider/model route the last request was routed to. */
function routeOf(session, agent) {
  let header;
  try {
    header = typeof session?.requestHeader === "function" ? session.requestHeader() : undefined;
  } catch {
    header = undefined;
  }
  const config = header?.config;
  const options = agent?.options;
  const provider =
    typeof config?.provider === "string" && config.provider.length > 0
      ? config.provider
      : typeof options?.provider === "string"
        ? options.provider
        : "";
  const model =
    typeof config?.model === "string" && config.model.length > 0
      ? config.model
      : typeof options?.model === "string"
        ? options.model
        : "";
  return { provider, model };
}

function routeKey(route) {
  return `${route.provider}\u0000${route.model}`;
}

function routeLabel(route) {
  return `${route.provider || "unknown"}/${route.model || "unknown"}`;
}

/** Failure text, tolerating a thrown value instead of an error object. */
function messageOf(value) {
  if (typeof value === "string") return value;
  if (value !== null && typeof value === "object" && typeof value.message === "string") {
    return value.message;
  }
  try {
    return String(value);
  } catch {
    return "<unrenderable value>";
  }
}

/**
 * Whether one request failure is the provider's item-cap rejection. The item
 * wording is the primary signal; a bare `CONTEXT_WINDOW_EXCEEDED` code is not
 * enough, because the token-based backend owns that case and both backends must
 * coexist without compacting twice for the same failure.
 */
function isItemLimitFailure(failure) {
  if (failure === undefined || failure === null) return false;
  const message = messageOf(failure);
  if (ITEM_LIMIT_TEXT.test(message)) return true;
  const code = typeof failure?.code === "string" ? failure.code : "";
  return code === CONTEXT_WINDOW_EXCEEDED_CODE && /\bitems?\b/i.test(message);
}

/** Resolve an optional service without requiring a Cordis `inject` list. */
function safeGetService(ctx, serviceName) {
  if (!ctx || (typeof ctx !== "object" && typeof ctx !== "function")) return null;
  if (typeof ctx.get === "function") {
    try {
      const active = ctx.get(serviceName);
      if (active !== undefined && active !== null) return active;
    } catch {
      // Ignore strict lookup failures and try the unstrict form.
    }
    try {
      const unstrict = ctx.get(serviceName, false);
      if (unstrict !== undefined && unstrict !== null) return unstrict;
    } catch {
      // Absent service: the caller logs once and no-ops.
    }
    return null;
  }
  try {
    return ctx[serviceName] ?? null;
  } catch {
    return null;
  }
}

/** Logger facade that can never throw into the agent loop. */
function createLogger(ctx) {
  const logger = ctx?.logger;
  const write = (level, message) => {
    try {
      const emit = logger?.[level];
      if (typeof emit === "function") emit.call(logger, message);
    } catch {
      // Diagnostics must never break the call they observe.
    }
  };
  return {
    info: (message) => write("info", message),
    warn: (message) => write("warn", message),
  };
}

/**
 * Effective budget for one route: the route's validated policy, clamped below a
 * limit this process already saw the provider enforce.
 */
function effectiveBudget(config, route, logger, noticed) {
  const routeConfig = resolveRouteConfig(config, route.provider, route.model);
  const learned = learnedItemLimits.get(routeKey(route));
  if (learned === undefined) return routeConfig;
  const clampedThreshold = Math.max(1, learned - routeConfig.safetyMargin);
  if (clampedThreshold >= routeConfig.thresholdItems) return routeConfig;
  const thresholdItems = clampedThreshold;
  const targetItems = Math.min(routeConfig.targetItems, Math.max(1, thresholdItems - 1));
  const key = routeKey(route);
  if (!noticed.has(key)) {
    noticed.add(key);
    logger.info(
      `dsh-context-guard: using learned item limit for ${routeLabel(route)}: threshold ${routeConfig.thresholdItems} -> ${thresholdItems} (provider limit ${learned}, safety margin ${routeConfig.safetyMargin})`
    );
  }
  return Object.freeze({ ...routeConfig, thresholdItems, targetItems });
}

/** Remember the provider's real ceiling for one route and tighten its budget. */
function rememberObservedLimit(config, route, parsed, logger) {
  const key = routeKey(route);
  const previous = learnedItemLimits.get(key);
  const limit = previous === undefined ? parsed.limit : Math.min(previous, parsed.limit);
  learnedItemLimits.set(key, limit);
  const routeConfig = resolveRouteConfig(config, route.provider, route.model);
  const clamped = Math.max(1, limit - routeConfig.safetyMargin);
  if (clamped < routeConfig.thresholdItems) {
    logger.info(
      `dsh-context-guard: learned item limit ${limit} for ${routeLabel(route)} (provider reported ${parsed.observed ?? "an unstated count"}); threshold ${routeConfig.thresholdItems} -> ${clamped}`
    );
  } else {
    logger.info(
      `dsh-context-guard: learned item limit ${limit} for ${routeLabel(route)}; the configured threshold ${routeConfig.thresholdItems} stays below it`
    );
  }
}

/**
 * Run the bounded, oldest-first segmentation until the count reaches
 * `goalItems`, a span fails, or `maxSegments` runs out.
 *
 * Every iteration reselects against the post-replacement surface, so spans stay
 * valid while the surface changes under them.
 */
async function runItemCompaction({
  trigger,
  agent,
  session,
  signal,
  compaction,
  config,
  state,
  logger,
  goalItems,
}) {
  const route = routeOf(session, agent);
  const before = countRequestItems(session);
  const fingerprint = fingerprintSurface(session);
  if (state.lastFingerprint.get(session) === fingerprint) {
    logger.warn(
      `item budget compaction (${trigger}) refused: the current history (${before} items) was already compacted and did not change since`
    );
    return { compacted: false, refused: true, before, after: before, segments: 0, spans: [] };
  }

  const spans = [];
  let segments = 0;
  let current = before;
  while (current > goalItems && segments < config.maxSegments) {
    if (signal?.aborted) break;
    const span = selectCompactionSegments(session, config)[0];
    if (span === undefined) {
      logger.warn(
        `item budget compaction (${trigger}) stopped at ${current} items: no pairing-balanced span is available`
      );
      break;
    }
    try {
      await compaction.compactRegion(span.start, span.end, agent, signal);
    } catch (error) {
      logger.warn(
        `item budget compaction (${trigger}) segment ${span.start}-${span.end} failed: ${messageOf(error)}; stopping`
      );
      break;
    }
    segments += 1;
    spans.push(span);
    const next = countRequestItems(session);
    if (!(next < current)) {
      logger.warn(
        `item budget compaction (${trigger}) segment ${span.start}-${span.end} did not reduce the item count (${current}); stopping`
      );
      current = next;
      break;
    }
    current = next;
  }

  const after = countRequestItems(session);
  if (segments > 0) state.lastFingerprint.set(session, fingerprintSurface(session));
  logger.info(
    `item budget compaction (${trigger}) provider=${route.provider || "unknown"} model=${route.model || "unknown"} items ${before}->${after} target=${goalItems} segments=${segments} spans=${spans.map((span) => `${span.start}-${span.end}`).join(",") || "none"}`
  );
  return { compacted: segments > 0, refused: false, before, after, segments, spans };
}

/**
 * Cordis plugin entrypoint.
 *
 * Registers an item-budget `agent/pre-step` trigger plus an `agent/request-error`
 * recovery that runs before the token-based backend. Both operate on whatever
 * `agent.session` the event carries, so principal and subagent sessions behave
 * identically and share no mutable per-session state: the only cross-session
 * values are the read-only config, the per-agent retry WeakMap, and the
 * process-lifetime learned-limit table.
 *
 * @param ctx - plugin context; needs `on` and optionally `logger`/`get`.
 * @param config - untrusted plugin configuration.
 */
export function apply(ctx, config = {}) {
  if (typeof ctx?.on !== "function") return;
  const resolved = resolveConfig(config);
  const logger = createLogger(ctx);
  if (resolved.auto === false) {
    logger.info("dsh-context-guard: auto=false; the item-budget trigger is disabled");
    return;
  }

  const state = {
    retries: new WeakMap(),
    lastFingerprint: new WeakMap(),
    sessionAgents: new WeakMap(),
    noticedClampedRoutes: new Set(),
    warnedCompactionMissing: false,
  };

  /** Resolve the compaction service lazily; a missing one is warned once. */
  const compactionService = () => {
    const service = safeGetService(ctx, "compaction");
    if (service !== null && typeof service.compactRegion === "function") return service;
    if (!state.warnedCompactionMissing) {
      state.warnedCompactionMissing = true;
      logger.warn(
        'dsh-context-guard: the compaction service (ctx.get("compaction")) is unavailable or has no compactRegion(); the item-budget trigger stays inactive'
      );
    }
    return null;
  };

  ctx.on("agent/pre-step", async (payload = {}, next) => {
    try {
      const agent = payload?.agent;
      const session = agent?.session;
      if (session !== undefined && payload?.signal?.aborted !== true) {
        const compaction = compactionService();
        if (compaction !== null) {
          const route = routeOf(session, agent);
          const budget = effectiveBudget(resolved, route, logger, state.noticedClampedRoutes);
          const before = countRequestItems(session);
          if (before >= budget.thresholdItems) {
            await runItemCompaction({
              trigger: "pre-step",
              agent,
              session,
              signal: payload?.signal,
              compaction,
              config: budget,
              state,
              logger,
              goalItems: budget.targetItems,
            });
          }
        }
      }
    } catch (error) {
      logger.warn(
        `item budget pre-step check failed: ${messageOf(error)}; continuing the turn`
      );
    }
    return typeof next === "function" ? next() : undefined;
  });

  ctx.on(
    "agent/request-error",
    async (payload = {}, next) => {
      const delegate = () => (typeof next === "function" ? next() : undefined);
      try {
        const agent = payload?.agent;
        const session = agent?.session;
        const failure = payload?.failure;
        if (payload?.signal?.aborted === true || session === undefined) return await delegate();
        if (!isItemLimitFailure(failure)) return await delegate();

        const compaction = compactionService();
        if (compaction === null) return await delegate();

        const retries = state.retries.get(agent) ?? 0;
        if (retries >= 1) {
          logger.warn(
            "item budget recovery (request-error) skipped: the single retry for this agent is already spent; preserving the original request error"
          );
          return await delegate();
        }

        const route = routeOf(session, agent);
        const parsed = parseItemLimit(messageOf(failure));
        if (parsed !== null) rememberObservedLimit(resolved, route, parsed, logger);
        state.sessionAgents.set(session, agent);

        const budget = effectiveBudget(resolved, route, logger, state.noticedClampedRoutes);
        const result = await runItemCompaction({
          trigger: "request-error",
          agent,
          session,
          signal: payload?.signal,
          compaction,
          config: budget,
          state,
          logger,
          goalItems: budget.targetItems,
        });
        if (!result.compacted || !(result.after < result.before)) return await delegate();
        if (result.after <= budget.thresholdItems) {
          state.retries.set(agent, retries + 1);
          return { kind: "retry" };
        }
        logger.warn(
          `item budget recovery (request-error) could not get under ${budget.thresholdItems} items (still ${result.after}); preserving the original request error`
        );
        return await delegate();
      } catch (error) {
        logger.warn(
          `item budget recovery (request-error) failed: ${messageOf(error)}; preserving the original request error`
        );
        return await delegate();
      }
    },
    { prepend: true }
  );

  ctx.on("agent/status", ({ agent, status } = {}) => {
    if (status === "idle" && agent !== undefined) state.retries.delete(agent);
  });

  ctx.on("session/event", (session, event) => {
    if (event?.type !== "assistant/message") return;
    const agent = state.sessionAgents.get(session);
    if (agent !== undefined) state.retries.delete(agent);
  });

  logger.info(
    `dsh-context-guard: item-budget trigger active (threshold ${resolved.thresholdItems}, target ${resolved.targetItems}, maxSpan ${resolved.maxSpanItems}, maxSegments ${resolved.maxSegments}, safetyMargin ${resolved.safetyMargin}, routes ${resolved.modelPolicies.length})`
  );
}

export default {
  name,
  DEFAULT_CONFIG,
  resolveConfig,
  resolveRouteConfig,
  parseItemLimit,
  countRequestItems,
  surfaceBalance,
  selectCompactionSegments,
  apply,
};

