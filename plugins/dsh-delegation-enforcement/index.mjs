import { statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const name = "dsh-delegation-enforcement";

export const CLOSED_SET_REASONS = Object.freeze([
  "unica",
  "dependente",
  "escrita_compartilhada",
  "sequenciada",
  "capacidade",
  "limite_profundidade",
  "instrucao_usuario",
]);

export const WORKFLOWS_MODES = Object.freeze([
  "PLANNING",
  "DELIVER",
  "DEBUG",
  "RESEARCH",
]);

export const WORKFLOWS_AGENT_ROLES = Object.freeze([
  "principal",
  "coordinator",
  "executor",
  "reviewer",
]);

export const ABSOLUTE_MAX_ACTIVE_SUBAGENTS = 20;
export const ABSOLUTE_MAX_DEPTH = 3;
export const MAX_RECURSIVE_SUBFRONTS_PER_STAGE = 4;

const REVIEWER_READ_ONLY_TOOL_NAMES = new Set([
  "read",
  "read_image",
  "glob",
  "grep",
  "cordis_inspect_list",
  "cordis_inspect_query",
  "list_mcp_resource_templates",
  "list_mcp_resources",
  "read_mcp_resource",
  "mcp__codegraph__codegraph_explore",
  "session_event_read",
  "session_event_search",
  "session_event_trace",
  "session_search",
  "session_trace",
  "web_fetch",
  "web_search",
  "list_agents",
  "send_message",
]);

function isReviewerReadOnlyToolCall(toolName, args) {
  if (REVIEWER_READ_ONLY_TOOL_NAMES.has(toolName)) return true;
  if (toolName === "subagent" || toolName === "subagent_fork") return true;
  return toolName === "str_replace_editor" && args?.command === "view";
}

export const RULE_FILE_BASENAMES = Object.freeze([
  "AGENTS.md",
  "RULES-plan.md",
  "RULES-code.md",
  "RULES-review.md",
  "RULES-research.md",
  "RULES-delegate.md",
]);

/**
 * Absolute directory that holds the rule files, derived from this module's own
 * location so it is correct both in the repo and in an installed plugin. The
 * module lives at `<rulesRoot>/plugins/dsh-delegation-enforcement/index.mjs`,
 * so two levels up is the root. One candidate only: no glob and no fallback
 * chain. Returns null when that root does not actually contain the rule files,
 * so the guidance can say so instead of naming a path that does not exist.
 */
export function resolveRulesRoot(moduleUrl = import.meta.url) {
  try {
    const moduleDir = dirname(fileURLToPath(moduleUrl));
    const candidate = resolve(moduleDir, "..", "..");
    // isFile(), not existsSync(): a directory that happens to carry a rule file
    // name must not satisfy the check, or the announced root would be a lie.
    const hasRules = RULE_FILE_BASENAMES.every((basename) => {
      try {
        return statSync(join(candidate, basename)).isFile();
      } catch {
        return false;
      }
    });
    return hasRules ? candidate : null;
  } catch {
    return null;
  }
}

/**
 * One line that tells every agent, including the terminal executor,
 * where the rule files are. Empty when the directory cannot be verified.
 */
function buildRulesRootLine(rulesRoot) {
  return rulesRoot
    ? `rulesRoot=${rulesRoot}`
    : "rulesRoot=unavailable (rule files not found next to this plugin install)";
}

/**
 * Resolved once per process: the install path does not change at runtime, and
 * re-stat-ing six files on every turn would be pure waste.
 */
let cachedRulesRoot;
function getRulesRoot() {
  if (cachedRulesRoot === undefined) {
    cachedRulesRoot = resolveRulesRoot();
  }
  return cachedRulesRoot;
}

/**
 * Fixed worker route pool. Every agent at depth>=1 runs on the OpenAI Codex
 * subscription (gpt-6-luna) at max reasoning effort, and there is no fallback
 * provider: only the depth=0 Brain keeps its own route. Route only: the depth=1
 * agent keeps its coordinator duties.
 */
export const DEFAULT_WORKER_PROVIDERS = Object.freeze([
  Object.freeze({
    provider: "openai-codex",
    model: "gpt-6-luna",
    reasoningEffort: "max",
  }),
]);

const DEFAULT_PROVIDER_COOLDOWN_MS = 600_000;
export const DEFAULT_TRANSIENT_PROVIDER_COOLDOWN_MS = 15_000;
const DEFAULT_WORKER_REASONING_EFFORT = "max";

const TRANSIENT_PROVIDER_ERROR_CODES = new Set([
  "SERVER",
  "TIMEOUT",
  "TRANSPORT",
  // A rate limit is a temporary capacity condition, not a dead account, so it
  // earns the short window even when the message carries no retry hint.
  "RATE_LIMIT",
]);

/**
 * Hard failure codes: an exhausted quota or a dead credential only gets worse
 * by retrying early. These outrank the message text, so a stray status-looking
 * number inside the upstream message can never reclassify them as transient.
 */
const HARD_PROVIDER_ERROR_CODES = new Set([
  "QUOTA_EXCEEDED",
  "AUTH",
  "INVALID_CREDENTIAL",
  "UNAUTHORIZED",
  "PERMISSION_DENIED",
]);

/**
 * The route is healthy and the account still has quota; the REQUEST is simply
 * larger than this model's window. DSH's compaction layer owns that recovery
 * (it summarizes the conversation and retries), so the pool must neither cool
 * the provider nor declare the tree exhausted: doing that turns one oversized
 * turn into a false "quota exhausted" that stops every worker in the tree.
 */
export const CONTEXT_WINDOW_ERROR_CODES = new Set([
  "CONTEXT_WINDOW_EXCEEDED",
  "CONTEXT_LENGTH_EXCEEDED",
]);

const CONTEXT_WINDOW_MESSAGE_RE =
  /context[_\s-]*(?:window|length)[_\s-]*(?:exceeded|overflow)|detected context overflow|maximum context length|too many tokens/i;

/**
 * Returns true when a provider failure reports that the request exceeded the
 * model's context window. That is a request-size problem, not a provider
 * capacity or credential problem, and it must not consume the worker route.
 */
export function isContextWindowFailure(failure, failureMessage = "") {
  const actualFailure =
    failure &&
    typeof failure === "object" &&
    "failure" in failure &&
    failure.failure !== undefined
      ? failure.failure
      : failure;
  const code =
    typeof actualFailure?.code === "string"
      ? actualFailure.code.trim().toUpperCase()
      : "";
  if (code && CONTEXT_WINDOW_ERROR_CODES.has(code)) {
    return true;
  }
  const message =
    typeof failureMessage === "string" && failureMessage.length > 0
      ? failureMessage
      : typeof actualFailure?.message === "string"
      ? actualFailure.message
      : typeof failure?.message === "string"
      ? failure.message
      : "";
  return CONTEXT_WINDOW_MESSAGE_RE.test(message);
}

/**
 * Message signals for a transient blip. The numeric form is deliberately
 * STATUS-SHAPED (a leading `503:`, `HTTP 502`, `status=500`, `code: 504`) and
 * never a bare `50[0-4]`, because incidental numbers such as "quota exhausted
 * for 500 requests today" or "key expired after 502 days" must not turn a hard
 * failure into a retryable one.
 */
const TRANSIENT_PROVIDER_MESSAGE_RE =
  /^(?:HTTP\s*)?50[0234]\b\s*[:{]|\bHTTP\s+50[0234]\b|HTTP\/[\d.]+\s+50[0234]\b|\b(?:status|code|error|http_code|response_code)[\s:="']*50[0234]\b|workspace_billing_scope_unavailable|ttft_admission_refused|context deadline exceeded|Client\.Timeout|ECONNRESET|ETIMEDOUT/i;

const CONCURRENCY_LIMIT_MESSAGE_RE =
  /\btier_limit_exceeded\b|\bconcurrency[_\s]+limit[_\s]+exceeded\b|\bmembership\s+concurrency\s+limit\b|\btoo[_\s]+many[_\s]+concurrent\b/i;

const RETRY_AFTER_HINT_RE =
  /retry(?:\s+shortly)?\s*(?:\(\s*)?(?:after|in)\s+(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|sec|seconds?|m|min|minutes?)\b/i;

/**
 * Returns true when a provider error is a transient server/timeout/capacity blip
 * rather than a hard quota or authentication failure.
 */
export function isTransientProviderFailure(failure, failureMessage = "") {
  const actualFailure =
    failure &&
    typeof failure === "object" &&
    "failure" in failure &&
    failure.failure !== undefined
      ? failure.failure
      : failure;
  const code =
    typeof actualFailure?.code === "string"
      ? actualFailure.code.trim().toUpperCase()
      : "";
  // A hard code wins over everything the message might look like. Quota walls
  // and dead credentials must never inherit the short transient window just
  // because the upstream text happens to contain a 3-digit status number.
  if (code && HARD_PROVIDER_ERROR_CODES.has(code)) {
    return false;
  }
  if (
    code === "TIER_LIMIT_EXCEEDED" ||
    (code && TRANSIENT_PROVIDER_ERROR_CODES.has(code))
  ) {
    return true;
  }
  const msg =
    typeof failureMessage === "string" && failureMessage.length > 0
      ? failureMessage
      : typeof actualFailure?.message === "string"
      ? actualFailure.message
      : typeof failure?.message === "string"
      ? failure.message
      : typeof actualFailure === "string"
      ? actualFailure
      : "";
  return (
    TRANSIENT_PROVIDER_MESSAGE_RE.test(msg) ||
    CONCURRENCY_LIMIT_MESSAGE_RE.test(msg)
  );
}

/**
 * Resolves the cooldown duration in milliseconds for a failed worker provider,
 * honoring explicit retry-after hints and using a short window for transient blips.
 */
export function resolveProviderCooldownMs(
  failure,
  failureMessage = "",
  configuredCooldownMs = undefined
) {
  const actualFailure =
    failure &&
    typeof failure === "object" &&
    "failure" in failure &&
    failure.failure !== undefined
      ? failure.failure
      : failure;
  const effectiveConfigured =
    configuredCooldownMs !== undefined
      ? configuredCooldownMs
      : failure &&
        typeof failure === "object" &&
        "providerCooldownMs" in failure
      ? failure.providerCooldownMs
      : undefined;

  if (
    effectiveConfigured !== undefined &&
    Number.isFinite(Number(effectiveConfigured)) &&
    Number(effectiveConfigured) === 0
  ) {
    return 0;
  }

  const rawRetry =
    actualFailure?.providerRetryAfterMs ??
    actualFailure?.retryAfterMs ??
    failure?.providerRetryAfterMs ??
    failure?.retryAfterMs;
  if (
    typeof rawRetry === "number" &&
    Number.isFinite(rawRetry) &&
    rawRetry > 0
  ) {
    return Math.max(
      1_000,
      Math.min(Math.ceil(rawRetry), DEFAULT_PROVIDER_COOLDOWN_MS)
    );
  }

  const msg =
    typeof failureMessage === "string" && failureMessage.length > 0
      ? failureMessage
      : typeof actualFailure?.message === "string"
      ? actualFailure.message
      : typeof failure?.message === "string"
      ? failure.message
      : typeof actualFailure === "string"
      ? actualFailure
      : "";
  const retryMatch = msg.match(RETRY_AFTER_HINT_RE);
  if (retryMatch) {
    const amount = Number(retryMatch[1]);
    const unit = retryMatch[2].toLowerCase();
    if (Number.isFinite(amount) && amount > 0) {
      const multiplier =
        unit.startsWith("ms") || unit.startsWith("millisecond")
          ? 1
          : unit.startsWith("m")
          ? 60_000
          : 1_000;
      const parsedMs = amount * multiplier;
      return Math.max(
        1_000,
        Math.min(Math.ceil(parsedMs), DEFAULT_PROVIDER_COOLDOWN_MS)
      );
    }
  }

  if (
    effectiveConfigured !== undefined &&
    Number.isFinite(Number(effectiveConfigured)) &&
    Number(effectiveConfigured) >= 0
  ) {
    return Number(effectiveConfigured);
  }

  if (isTransientProviderFailure(actualFailure, msg)) {
    return DEFAULT_TRANSIENT_PROVIDER_COOLDOWN_MS;
  }

  return DEFAULT_PROVIDER_COOLDOWN_MS;
}

const WORKER_EXHAUSTED_MESSAGE =
  "The worker provider (openai-codex / gpt-6-luna) is out of quota or unavailable.";
const WORKER_EXHAUSTED_RETURN_REASON =
  "The worker provider (openai-codex / gpt-6-luna) is out of quota or unavailable. Returning control to depth=0.";
const WORKER_EXHAUSTED_STEER_MESSAGE = `[DSH Delegation Enforcement] ALL_WORKER_PROVIDERS_EXHAUSTED: ${WORKER_EXHAUSTED_MESSAGE} All active workers have been stopped; stop delegation and report to the user that the worker provider is out of quota.`;

/**
 * Model-route selection only, never a role decision. Only depth=0 keeps the
 * model the user chose; depth>=1 runs on the single fixed worker route with
 * reasoningEffort "max". A depth=1 agent stays a coordinator/orchestrator with
 * the exact same coordination, division, integration and tool duties as before:
 * only its model route is shared with the executors below it.
 *
 * This predicate deliberately answers one question, "which route does this agent
 * run on", and its four call sites are all about that route: the route injected
 * into a child's tool arguments, the route recorded for telemetry, the route a
 * request is served on, and the failure handling of that same route. Nothing
 * else consults it. Role and division keep their own predicates
 * (isCoordinator/isMultiFront, depth<maxDepth plus mode, resolveAgentDepth>0),
 * so widening the route threshold cannot promote a depth=1 orchestrator into a
 * Worker role. The one intended consequence is that a depth=1 orchestrator's
 * provider failure now follows the single worker route: cooldown, one in-place
 * transient retry, and on exhaustion it stops with the tree and returns control
 * to depth=0. That is the model-route policy, not a role change.
 */
export function shouldUseWorkerPool(depth) {
  const numericDepth = Number(depth);
  return Number.isFinite(numericDepth) && numericDepth >= 1;
}

/**
 * Sequential provider selection with cooldown recovery. Expired cooldowns flip
 * back to "available" in place and the first usable provider wins.
 */
export function selectWorkerRoute(
  state,
  { now = Date.now(), excludeProviders = null } = {}
) {
  if (!state || typeof state !== "object") return null;
  const configured = state.config?.workerProviders ?? DEFAULT_WORKER_PROVIDERS;
  const roster = Array.isArray(configured) ? configured : DEFAULT_WORKER_PROVIDERS;
  const healthMap =
    state.providerHealth instanceof Map ? state.providerHealth : null;
  const excluded = excludeProviders instanceof Set ? excludeProviders : null;

  for (const route of roster) {
    if (!route || typeof route.provider !== "string") continue;

    const health = healthMap?.get(route.provider) ?? null;
    if (health) {
      if (health.status === "cooldown" && now >= health.cooldownUntil) {
        health.status = "available";
        health.cooldownUntil = 0;
      }
      if (health.status === "exhausted") continue;
      if (health.status === "cooldown" && now < health.cooldownUntil) continue;
    }
    if (excluded && excluded.has(route.provider)) continue;

    return {
      provider: route.provider,
      model: route.model,
      reasoningEffort: route.reasoningEffort ?? DEFAULT_WORKER_REASONING_EFFORT,
    };
  }

  return null;
}

/**
 * Seeds the provider health registry from the active worker pool without
 * discarding cooldowns already observed by a previous apply(). Providers that
 * left the roster are dropped so no stale entry can keep routing children to a
 * provider that is no longer configured.
 */
function initProviderHealth(state, workerProviders) {
  const healthMap =
    state.providerHealth instanceof Map ? state.providerHealth : new Map();
  const roster = Array.isArray(workerProviders)
    ? workerProviders
    : DEFAULT_WORKER_PROVIDERS;
  const rosterProviders = new Set(
    roster
      .filter((route) => route && typeof route.provider === "string")
      .map((route) => route.provider)
  );
  for (const provider of [...healthMap.keys()]) {
    if (!rosterProviders.has(provider)) {
      healthMap.delete(provider);
    }
  }
  for (const route of roster) {
    if (!route || typeof route.provider !== "string") continue;
    const prior = healthMap.get(route.provider) ?? {};
    healthMap.set(route.provider, {
      provider: route.provider,
      model: route.model ?? prior.model ?? "",
      reasoningEffort:
        route.reasoningEffort ??
        prior.reasoningEffort ??
        DEFAULT_WORKER_REASONING_EFFORT,
      status: prior.status ?? "available",
      cooldownUntil: prior.cooldownUntil ?? 0,
      failures: prior.failures ?? 0,
      lastError: prior.lastError ?? null,
    });
  }
  state.providerHealth = healthMap;
  return healthMap;
}

/**
 * The mandatory value-based delegation directive for principals and
 * coordinators. Exported so runtime policy can be pinned by tests.
 */
export function buildRecursiveDivisionDirective(
  depth,
  maxDepth,
  role = Number(depth) === 0 ? "principal" : "coordinator"
) {
  const assignment =
    role === "principal"
      ? "As the principal, use role=executor at depth=1 only for atomic or small tasks (<5 files with no multiple subdomains); any broad mapping, multi-module diagnosis, implementation with multiple deliverables, or scope of >=5 files MUST use role=coordinator at depth=1 (and role=reviewer for reviews). Never prohibit subagents or prefill :unica. Assign bounded fronts directly to executors (role=executor) and broad missions to coordinators (role=coordinator); dispatch bounded fronts with known write zones directly to depth=1 executors (role=executor), and use a coordinator only for broad missions that still require discovery and decomposition across multiple independent subdomains (or a reviewer for independent reviews with distinct subdomains). Choose the smallest structure that preserves useful parallel work. Evaluate the topology in every eligible turn and close it with a matching workfront plan and receipt, even when one local front needs no agent. "
      : role === "reviewer"
      ? "As an independent reviewer, stay read-only and delegate materially independent audit fronts only to reviewer children; retain responsibility for the integrated review. Number workfronts etapa=1 for a local stage or use the active mission stage (etapa=1..6). "
      : "As a coordinator, assess your assigned mission and delegate every materially independent front whose parallel value exceeds coordination cost. Executors complete their assigned front without creating child trees. Number workfronts etapa=1 for a local stage or use the active mission stage (etapa=1..6). ";
  const waveGuidance =
    Number(depth) === 0
      ? "There is no minimum number of agents. A useful wave is often 5–10 only when the work supports it; expand when additional independent fronts still produce a material parallel gain. Reuse an inactive compatible agent or existing context for assigned work. "
      : "There is no minimum number of agents. At depth>=1, when division has worthwhile parallel gain, split only across 2–4 real independent subdomains per stage (never by single file, function, test, or symptom); keep genuinely atomic or indivisible single-front work local and close it with unica. Reuse an inactive compatible agent or existing context for assigned work. ";
  const recursiveProtocol =
    Number(depth) >= 1 &&
    Number(depth) < Number(maxDepth) &&
    (role === "coordinator" || role === "reviewer")
      ? `CONDITIONAL 3-STEP RECURSIVE PROTOCOL: Apply the 2–4 child protocol only when the assigned scope contains at least two genuinely independent subdomains/fronts and parallel execution has worthwhile gain. For that divisible scope: 1. Before child creation, emit on its own line workfronts etapa=<1-6> ids=<subfront_a,subfront_b> (2–4 unique lowercase IDs). 2. Dispatch 2–4 subagents in parallel for those IDs at depth=${Number(depth) + 1} in the same or a later assistant response (never more than 4 per stage); a valid plan may authorize those calls in the same response. Reviewer children must use role=reviewer, and coordinators choose role=executor or role=coordinator by scope. 3. Integrate the child results and close with a matching topologia receipt using actual despachados and deepest observed profundidade. A genuinely atomic/indivisible single-front scope stays local and closes with motivo=unica. `
      : "";
  return (
    "MANDATORY VALUE-BASED DELEGATION: " +
    assignment +
    "Identify material, independently verifiable work fronts with no unresolved dependencies. " +
    "Delegate every front whose parallel execution has greater expected value than its coordination cost; merge small or overlapping work into one front and do not split merely to fill depth. " +
    waveGuidance +
    recursiveProtocol +
    `Emit \`workfronts etapa=<1-6> ids=<a,b>\` and a matching \`topologia\` receipt for each assessment; a single local front closes with \`unica\`, and an explicit user instruction against subagents closes with \`instrucao_usuario\`. This assessment is not a minimum agent count. The principal at depth=0 must emit the workfront plan in a separate assistant response with no child-creation tool calls; a plan in the same response as child calls does not authorize them. ${Number(depth) >= 1 ? "At depth>=1, a valid current-step workfront plan may authorize child-creation calls in that same response. " : ""}Use one unique id per assigned front. Child brief lines one to three are \`mode=<MODE> depth=<1..${maxDepth}>\`, \`front=<id>\`, and \`role=coordinator|executor|reviewer\`; a missing role safely defaults to executor. Reviewers are read-only and independent. ` +
    "The runtime atomically reserves active plus starting agents across the mission tree, up to the lesser of configured capacity and the absolute ceiling 20; this is not a cumulative creation limit. " +
    `Keep worthwhile independent fronts parallel and recurse only as justified up to depth=${maxDepth}; depth=${maxDepth} is terminal. Emit one topologia receipt per stage.`
  );
}

export function buildChildPromptDelegationFooter(mode, childDepth, maxDepth, role) {
  const depth = Number(childDepth);
  const depthLimit = Number(maxDepth);
  if (
    (role !== "coordinator" && role !== "reviewer") ||
    !Number.isFinite(depth) ||
    !Number.isFinite(depthLimit) ||
    depth >= depthLimit
  ) {
    return "";
  }
  const nextDepth = depth + 1;
  const modeName = String(mode ?? "DELIVER").toUpperCase();
  const childRole = role === "reviewer" ? "reviewer" : "executor";
  const childRoleGuidance =
    role === "reviewer"
      ? "Reviewer children must remain role=reviewer."
      : "Use role=executor for bounded fronts and role=coordinator only for a broad front that still needs decomposition.";
  return [
    `[MANDATORY SUBAGENT DELEGATION DIRECTIVE — DEPTH=${depth}/${depthLimit} ROLE=${role}]`,
    `Apply this 2–4 child protocol only when the assigned scope contains at least two genuinely independent subdomains/fronts and parallel execution has worthwhile gain. A genuinely atomic or indivisible single-front scope stays local and closes with motivo=unica; do not create children just to fill depth.`,
    `1. PLAN: When that division condition is met, emit this on its own line before child creation (alongside any initial read/grep/glob calls):`,
    "   workfronts etapa=1 ids=<subfront_a>,<subfront_b>",
    "   (listing 2 to 4 unique lowercase subfront IDs).",
    `2. DISPATCH: In the same or a later assistant response, call subagent in parallel for each planned ID using this exact 3-line header at the top of each prompt; a valid plan may authorize same-response calls at depth=${depth}:`,
    `   mode=${modeName} depth=${nextDepth}`,
    "   front=<id>",
    `   role=${childRole}`,
    childRoleGuidance,
    `3. SYNTHESIZE & CLOSE: After your depth=${nextDepth} subagents finish, integrate their findings and emit your matching topologia receipt with despachados=<actual> and profundidade=<max_depth>.`,
  ].join("\n");
}

const STATE_SYMBOL = Symbol.for("dsh.delegation.enforcement.state");
const STATE_WEAKMAP = new WeakMap();
let lastCreatedState = null;
const WORKFRONT_PLAN_AUTHORITY_MARKER =
  "completed_response_without_child_creation_v1";

const PARALLEL_INTENT =
  /paralel|parallel|simult[âa]ne|simultan|concorrente|concurrent/i;
const PARALLEL_COMPOSITION =
  /\bparallel\s*\(|\bpipeline\s*\(|Promise\s*\.\s*all\s*\(/;
const LOOP_WITH_AWAITED_AGENT =
  /\b(?:for|while|do)\b[\s\S]{0,800}?\bawait\s+agent\s*\(/;
const DELEGATION_HEADER_TEST =
  /\bmode\s*=\s*(PLANNING|DELIVER|DEBUG|RESEARCH)\s+depth\s*=\s*(\d+)(?:\s+budget\s*=\s*\d+)?(?:\s+extra_budget\s*=\s*\d+)?/i;
const TOPOLOGY_LINE = /\btopologia\s+etapa=\d+[^\n]*/gi;
const WORKFRONT_PLAN_LINE =
  /^\s*workfronts\s+etapa=([1-6])\s+ids=([a-z0-9_-]+(?:,[a-z0-9_-]+)*)\s*$/gim;

/**
 * Build a durable identity for an injected user message.
 */
function newInjectedMessageId() {
  const cryptoApi = globalThis.crypto;
  if (typeof cryptoApi?.randomUUID === "function") {
    return cryptoApi.randomUUID();
  }
  return `${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 10)}`;
}

function normalizeToolArgs(rawArgs) {
  if (!rawArgs) return {};
  if (typeof rawArgs === "string") {
    try {
      const parsed = JSON.parse(rawArgs);
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }
  return typeof rawArgs === "object" ? rawArgs : {};
}

/**
 * Replaces JS comments and string/template literal text with spaces (preserving
 * newlines and `${...}` template interpolation expressions) so regex checks only
 * inspect executable script tokens.
 */
export function stripNonExecutableJs(source) {
  if (typeof source !== "string" || !source) return "";
  const out = [];
  const len = source.length;
  let i = 0;

  const pushSpaceOrNewline = (ch) => {
    out.push(ch === "\n" || ch === "\r" ? ch : " ");
  };

  const scanTemplateLiteral = () => {
    out.push(" ");
    i += 1;
    while (i < len) {
      const ch = source[i];
      if (ch === "\\") {
        pushSpaceOrNewline(source[i]);
        if (i + 1 < len) pushSpaceOrNewline(source[i + 1]);
        i += 2;
        continue;
      }
      if (ch === "`") {
        out.push(" ");
        i += 1;
        return;
      }
      if (ch === "$" && source[i + 1] === "{") {
        out.push(" ", " ");
        i += 2;
        scanCode(1);
        continue;
      }
      pushSpaceOrNewline(ch);
      i += 1;
    }
  };

  const scanQuotedString = (quote) => {
    out.push(" ");
    i += 1;
    while (i < len) {
      const ch = source[i];
      if (ch === "\\") {
        pushSpaceOrNewline(source[i]);
        if (i + 1 < len) pushSpaceOrNewline(source[i + 1]);
        i += 2;
        continue;
      }
      if (ch === quote) {
        out.push(" ");
        i += 1;
        return;
      }
      pushSpaceOrNewline(ch);
      i += 1;
    }
  };

  const scanCode = (stopAtBraceDepth = 0) => {
    let braceDepth = stopAtBraceDepth;
    while (i < len) {
      const ch = source[i];
      const next = source[i + 1];

      if (ch === "/" && next === "/") {
        out.push(" ", " ");
        i += 2;
        while (i < len && source[i] !== "\n") {
          pushSpaceOrNewline(source[i]);
          i += 1;
        }
        continue;
      }
      if (ch === "/" && next === "*") {
        out.push(" ", " ");
        i += 2;
        while (i < len && !(source[i] === "*" && source[i + 1] === "/")) {
          pushSpaceOrNewline(source[i]);
          i += 1;
        }
        if (i < len) {
          out.push(" ", " ");
          i += 2;
        }
        continue;
      }
      if (ch === "'" || ch === '"') {
        scanQuotedString(ch);
        continue;
      }
      if (ch === "`") {
        scanTemplateLiteral();
        continue;
      }
      if (stopAtBraceDepth > 0) {
        if (ch === "{") {
          braceDepth += 1;
        } else if (ch === "}") {
          braceDepth -= 1;
          if (braceDepth === 0) {
            out.push(" ");
            i += 1;
            return;
          }
        }
      }
      out.push(ch);
      i += 1;
    }
  };

  scanCode(0);
  return out.join("");
}

function metaText(value) {
  return typeof value === "string" ? value : "";
}

function parallelClaims(meta) {
  if (meta === null || typeof meta !== "object") return [];
  const claims = [];
  const description = metaText(meta.description);
  if (PARALLEL_INTENT.test(description)) {
    claims.push("description: " + description.trim());
  }
  const phases = Array.isArray(meta.phases) ? meta.phases : [];
  for (const phase of phases) {
    if (phase === null || typeof phase !== "object") continue;
    const text = (metaText(phase.title) + " " + metaText(phase.detail)).trim();
    if (text && PARALLEL_INTENT.test(text)) {
      claims.push('phase "' + metaText(phase.title) + '": ' + text);
    }
  }
  return claims;
}

function findMatchingCloseParen(code, openParenIdx) {
  let depth = 0;
  for (let i = openParenIdx; i < code.length; i += 1) {
    if (code[i] === "(") depth += 1;
    else if (code[i] === ")") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return code.length - 1;
}

/**
 * Blank the argument span of every parallel(...), pipeline(...) and Promise.all(...)
 * call. Agents awaited inside those spans belong to concurrent thunks, so they are
 * not sequential dispatches. Line breaks are preserved to keep indices and lines.
 */
function blankConcurrentArgumentSpans(executableScript) {
  const out = Array.from(executableScript);
  const callPattern = /\b(?:parallel|pipeline)\s*\(|Promise\s*\.\s*all\s*\(/g;
  let match;
  while ((match = callPattern.exec(executableScript)) !== null) {
    const openParenIdx = match.index + match[0].length - 1;
    const closeParenIdx = findMatchingCloseParen(executableScript, openParenIdx);
    for (let i = openParenIdx; i <= closeParenIdx; i += 1) {
      if (out[i] !== "\n" && out[i] !== "\r") out[i] = " ";
    }
    callPattern.lastIndex = closeParenIdx + 1;
  }
  return out.join("");
}

function extractBoundVarsBeforeAwait(executableScript, awaitIdx) {
  const windowStart = Math.max(0, awaitIdx - 240);
  const prefix = executableScript.slice(windowStart, awaitIdx);
  const simpleMatch = prefix.match(
    /(?:(?:const|let|var)\s+)?([A-Za-z_$][\w$]*)\s*=\s*$/
  );
  if (simpleMatch) {
    return [simpleMatch[1]];
  }
  const destructMatch = prefix.match(
    /(?:(?:const|let|var)\s+)?([{[][^=;&]+?[}\]])\s*=\s*$/
  );
  if (destructMatch) {
    const vars = destructMatch[1].match(/[A-Za-z_$][\w$]*/g) ?? [];
    return vars.filter(
      (v) => !["const", "let", "var", "await", "agent"].includes(v)
    );
  }
  return [];
}

function analyzeExecutableAwaits(rawScript, executableScript) {
  const rawLines = rawScript.split("\n");
  const awaits = [];
  const re = /\bawait\s+agent\s*\(/g;
  let match;
  while ((match = re.exec(executableScript)) !== null) {
    const startIdx = match.index;
    const openParenIdx = startIdx + match[0].length - 1;
    const closeParenIdx = findMatchingCloseParen(executableScript, openParenIdx);
    const line = executableScript.slice(0, startIdx).split("\n").length;
    const code = (rawLines[line - 1] ?? "").trim().slice(0, 120);
    const boundVars = extractBoundVarsBeforeAwait(executableScript, startIdx);
    awaits.push({
      line,
      code,
      startIdx,
      closeParenIdx,
      boundVars,
    });
  }

  let independentCount = awaits.length > 0 ? 1 : 0;
  for (let i = 1; i < awaits.length; i += 1) {
    const curr = awaits[i];
    let dependsOnEarlier = false;
    for (let j = 0; j < i; j += 1) {
      const prev = awaits[j];
      if (prev.boundVars.length === 0) continue;
      const between = executableScript.slice(
        prev.closeParenIdx + 1,
        curr.closeParenIdx + 1
      );
      if (
        prev.boundVars.some((v) =>
          new RegExp(`\\b${v.replace(/\$/g, "\\$")}\\b`).test(between)
        )
      ) {
        dependsOnEarlier = true;
        break;
      }
    }
    if (!dependsOnEarlier) {
      independentCount += 1;
    }
  }

  return { awaits, independentCount };
}

/**
 * Inspects a `workflow` tool call for sequential `await agent(...)` execution
 * when parallel execution is required or independent agents are stacked sequentially.
 */
export function inspectWorkflow(rawArgs = {}) {
  const args = normalizeToolArgs(rawArgs);
  const script = typeof args?.script === "string" ? args.script : "";
  const verdict = {
    violation: false,
    declaredParallel: false,
    composesParallel: false,
    awaits: [],
    claims: [],
    reason: null,
  };
  if (!script.trim()) return verdict;

  const executableScript = stripNonExecutableJs(script);
  const dispatchCode = blankConcurrentArgumentSpans(executableScript);
  verdict.claims = parallelClaims(args?.meta);
  verdict.declaredParallel = verdict.claims.length > 0;
  verdict.composesParallel = PARALLEL_COMPOSITION.test(executableScript);

  const { awaits, independentCount } = analyzeExecutableAwaits(
    script,
    dispatchCode
  );
  verdict.awaits = awaits.map(({ line, code }) => ({ line, code }));

  const loopSequential =
    verdict.awaits.length < 2 && LOOP_WITH_AWAITED_AGENT.test(dispatchCode);

  const hasParallelPlanViolation =
    verdict.declaredParallel &&
    (independentCount >= 2 ||
      (!verdict.composesParallel &&
        (verdict.awaits.length >= 2 || loopSequential)));

  const hasUndeclaredIndependentSequentialViolation =
    !verdict.declaredParallel && (independentCount >= 2 || loopSequential);

  if (!hasParallelPlanViolation && !hasUndeclaredIndependentSequentialViolation) {
    return verdict;
  }

  const where = verdict.awaits.length
    ? "lines " +
      verdict.awaits.map((entry) => entry.line).join(", ") +
      " await agent() one after another"
    : "a loop awaits agent() once per iteration";

  const claimDetail =
    verdict.claims.length > 0
      ? "The plan says (" + verdict.claims.join(" | ") + "), yet " + where + "."
      : "Multiple independent agents are dispatched sequentially (" + where + ").";

  verdict.violation = true;
  verdict.reason = [
    "Workflow blocked by dsh-workflow-parallel-guard: the plan promises parallel work but the script runs agents sequentially.",
    claimDetail,
    "Nothing runs concurrently: each agent finishes before the next one starts.",
    "Dispatch the independent agents together: parallel([() => agent(promptA), () => agent(promptB)]), pipeline(items, (item) => agent(item.prompt)), or await Promise.all([agent(promptA), agent(promptB)]).",
    "Keep sequential awaits only for work that genuinely depends on a previous agent's result, and then remove the parallel claim from the plan.",
  ].join(" ");
  return verdict;
}

/**
 * Checks whether a file path refers to one of the Workflows rule files
 * (which are exempt from the 3-read pre-delegation product file cap).
 */
export function isRuleFilePath(filePath) {
  if (typeof filePath !== "string" || !filePath.trim()) {
    return false;
  }
  const normalized = filePath.trim().replace(/\\/g, "/");
  const base = normalized.split("/").pop() ?? "";
  return RULE_FILE_BASENAMES.some(
    (ruleName) => ruleName.toLowerCase() === base.toLowerCase()
  );
}

/**
 * Strip <system-reminder>...</system-reminder> blocks so static instructions
 * inside reminders do not trigger false mode/header detections.
 */
function stripSystemReminders(text) {
  if (typeof text !== "string") return "";
  return text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, "");
}

/**
 * Converts a string, content array, message object, or array of messages into text.
 */
function extractTextFromContent(content) {
  if (!content) return "";
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => extractTextFromContent(part))
      .filter(Boolean)
      .join("\n");
  }
  if (typeof content === "object") {
    if (
      content.type === "reasoning" ||
      content.type === "thinking" ||
      content.type === "tool-call" ||
      content.type === "tool_use"
    ) {
      return "";
    }
    if (typeof content.text === "string") return content.text;
    if (typeof content.content === "string") return content.content;
    if (Array.isArray(content.content)) {
      return extractTextFromContent(content.content);
    }
    if (typeof content.message === "object" && content.message !== null) {
      return extractTextFromContent(content.message);
    }
  }
  return "";
}

function getSessionMessages(agentOrSession) {
  const session = agentOrSession?.session ?? agentOrSession;
  if (Array.isArray(session?.messages)) {
    return session.messages;
  }
  if (typeof session?.deriveMessages === "function") {
    try {
      const derived = session.deriveMessages();
      if (Array.isArray(derived)) return derived;
    } catch {
      // Ignore derivation errors on detached or mock sessions
    }
  }
  if (Array.isArray(agentOrSession?.messages)) {
    return agentOrSession.messages;
  }
  return [];
}

function getSessionEvents(agentOrSession) {
  const session = agentOrSession?.session ?? agentOrSession;
  if (Array.isArray(session?.events)) {
    return session.events;
  }
  if (typeof session?.snapshotEvents === "function") {
    try {
      const events = session.snapshotEvents();
      if (Array.isArray(events)) return events;
    } catch {
      // Ignore snapshot errors on detached or mock sessions
    }
  }
  return [];
}

/**
 * Parses all `topologia etapa=<1-6> frentes=<...> paralelas=<n> despachados=<n> profundidade=<0-3> nao_divididas=<...>`
 * receipts from text or message structures.
 */
export function parseTopologyReceipts(input) {
  const rawText =
    typeof input === "string" ? input : extractTextFromContent(input);
  if (!rawText) return [];

  const cleaned = stripSystemReminders(rawText);
  const receipts = [];
  const regex =
    /^\s*topologia\s+etapa=(\d+)\s+frentes=([^\s`]+)\s+paralelas=(\d+)\s+despachados=(\d+)\s+profundidade=(\d+)\s+nao_divididas=([^\s`]+)\s*$/gm;

  let match;
  while ((match = regex.exec(cleaned)) !== null) {
    const raw = match[0].trim();
    const etapa = Number(match[1]);
    const frentesRaw = match[2];
    const frentes = frentesRaw
      .split(",")
      .map((s) => s.trim());
    const paralelas = Number(match[3]);
    const despachados = Number(match[4]);
    const profundidade = Number(match[5]);
    const rawNaoDivididas = match[6].trim();
    const naoDivididas = rawNaoDivididas.replace(/[.;]+$/, "");

    const entries = [];
    const invalidReasons = [];

    if (naoDivididas !== "nenhuma") {
      const parts = naoDivididas
        .split(",")
        .map((s) => s.trim());
      if (parts.length === 0) {
        invalidReasons.push(naoDivididas);
      }
      for (const part of parts) {
        const colonIdx = part.indexOf(":");
        if (colonIdx <= 0 || colonIdx === part.length - 1) {
          entries.push({
            frente: "",
            motivo: part,
            raw: part,
            hasFrentePrefix: false,
          });
          invalidReasons.push(part);
        } else {
          const frente = part.slice(0, colonIdx).trim();
          const motivo = part.slice(colonIdx + 1).trim();
          const isValidFrontName = /^[a-z0-9_-]+$/.test(frente);
          const isAllowedReason = CLOSED_SET_REASONS.includes(motivo);
          entries.push({
            frente,
            motivo,
            raw: part,
            hasFrentePrefix: true,
          });
          if (!isValidFrontName || !isAllowedReason) {
            invalidReasons.push(motivo || part);
          }
        }
      }
    } else if (despachados === 0 && frentes.length > 0 && paralelas >= 1) {
      invalidReasons.push("nenhuma");
    }

    const closedFrontIds = entries.map((entry) => entry.frente);
    const validClosedFrontEntries =
      entries.every(
        (entry) =>
          entry.hasFrentePrefix &&
          /^[a-z0-9_-]+$/.test(entry.frente) &&
          frentes.includes(entry.frente)
      ) && new Set(closedFrontIds).size === closedFrontIds.length;

    const validStage = Number.isInteger(etapa) && etapa >= 1 && etapa <= 6;
    const validDepth =
      Number.isInteger(profundidade) &&
      profundidade >= 0 &&
      profundidade <= ABSOLUTE_MAX_DEPTH;
    const validFrentes =
      frentes.length > 0 &&
      frentes.every((f) => /^[a-z0-9_-]+$/.test(f)) &&
      new Set(frentes).size === frentes.length;
    const validParallelism =
      Number.isInteger(paralelas) &&
      paralelas >= 1 &&
      paralelas <= frentes.length;

    receipts.push({
      raw,
      etapa,
      frentes,
      paralelas,
      despachados,
      profundidade,
      naoDivididas,
      nao_divididas: naoDivididas,
      entries,
      validReasons: invalidReasons.length === 0,
      invalidReasons,
      validClosedFrontEntries,
      validStage,
      validDepth,
      validFrentes,
      validParallelism,
    });
  }

  return receipts;
}

/**
 * Parses the parent's pre-dispatch work-front plan. Each ID authorizes at most
 * one new child on its tree path; unresolved IDs must be started or closed in
 * the matching topology receipt. The runtime imposes no fixed tree-size cap.
 */
export function parseWorkfrontPlans(input) {
  const rawText =
    typeof input === "string" ? input : extractTextFromContent(input);
  if (!rawText) return [];

  const cleaned = stripSystemReminders(rawText);
  const plans = [];
  let match;
  while ((match = WORKFRONT_PLAN_LINE.exec(cleaned)) !== null) {
    const ids = match[2]
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean);
    plans.push({
      raw: match[0],
      stage: Number(match[1]),
      ids,
      valid: ids.length > 0 && new Set(ids).size === ids.length,
    });
  }
  WORKFRONT_PLAN_LINE.lastIndex = 0;
  return plans;
}

function parseAssignedFrontId(prompt, expectedMode = null, expectedDepth = null) {
  return parseAssignedBrief(prompt, expectedMode, expectedDepth)?.frontId ?? null;
}

function parseAssignedBrief(prompt, expectedMode = null, expectedDepth = null) {
  if (typeof prompt !== "string") return null;
  const lines = prompt.split(/\r?\n/);
  const header =
    /^mode=(PLANNING|DELIVER|DEBUG|RESEARCH) depth=([1-3])$/.exec(
      (lines[0] ?? "").trim()
    );
  if (!header) return null;
  if (expectedMode && header[1] !== String(expectedMode).toUpperCase()) {
    return null;
  }
  if (expectedDepth !== null && expectedDepth !== undefined && Number(header[2]) !== Number(expectedDepth)) {
    return null;
  }
  const front = /^front=([a-z0-9_-]+)$/.exec((lines[1] ?? "").trim());
  if (!front) return null;

  const roleLine = (lines[2] ?? "").trim();
  const explicitRole = roleLine.startsWith("role=");
  const role = explicitRole ? roleLine.slice("role=".length) : "executor";
  const validRole =
    WORKFLOWS_AGENT_ROLES.includes(role) && role !== "principal";
  const validDepthForRole =
    role !== "coordinator" || Number(header[2]) < ABSOLUTE_MAX_DEPTH;

  return {
    frontId: front[1],
    role: validRole ? role : "executor",
    explicitRole,
    validRole: validRole && validDepthForRole,
  };
}

function stripAppendedChildDelegationFooter(prompt) {
  const text = String(prompt ?? "");
  const marker = "[MANDATORY SUBAGENT DELEGATION DIRECTIVE ";
  const markerIndex = text.lastIndexOf(marker);
  if (markerIndex < 0) return text;

  const footer = text.slice(markerIndex);
  const header =
    /^\[MANDATORY SUBAGENT DELEGATION DIRECTIVE — DEPTH=(\d+)\/(\d+) ROLE=(coordinator|reviewer)\]/.exec(
      footer
    );
  const mode = /\n\s+mode=(PLANNING|DELIVER|DEBUG|RESEARCH) depth=(\d+)\r?\n/.exec(
    footer
  );
  if (!header || !mode || Number(mode[2]) !== Number(header[1])) return text;
  if (
    footer !==
    buildChildPromptDelegationFooter(
      mode[1],
      Number(header[1]),
      Number(header[2]),
      header[3]
    )
  ) {
    return text;
  }

  const separator = /(?:\r?\n)+$/.exec(text.slice(0, markerIndex));
  if (!separator) return text;
  return text.slice(0, markerIndex - separator[0].length);
}

function inspectDelegationBriefScope(prompt) {
  const brief = stripAppendedChildDelegationFooter(prompt);
  const forbidsDelegation =
    /\b(?:do\s+not\s+delegate|don't\s+delegate|no\s+subagents|without\s+subagents|do\s+not\s+(?:spawn|create)\s+subagents|don't\s+create\s+subagents|never\s+(?:spawn|create)\s+subagents|n[aã]o\s+delegue|sem\s+(?:criar\s+|abrir\s+)?subagentes|n[aã]o\s+(?:crie|abra)\s+subagentes|n[aã]o\s+(?:crie|abra)\s+sub-revisores|sem\s+abrir\s+(?:sub-revisores|netos))\b/i.test(
      brief
    ) ||
    /(?:不派子代理|不要委派|禁止派子代理|不要创建子代理)/.test(brief) ||
    brief.split(/\r?\n/).some(
      (line) =>
        /\btopologia\b/i.test(line) &&
        /\bdespachados\s*=\s*0\b/i.test(line) &&
        /\b[a-z0-9_-]+:(?:unica|instrucao_usuario)\b/i.test(line)
    );

  const productPaths = new Set();
  const productPathPattern =
    /\b(?:[A-Za-z0-9_.-]+[\\/])+[A-Za-z0-9_.-]+\.[A-Za-z0-9]{1,6}\b/g;
  for (const match of brief.matchAll(productPathPattern)) {
    const normalized = match[0].replace(/\\/g, "/");
    if (isRuleFilePath(normalized) || /(?:^|\/)tmp\//i.test(normalized)) {
      continue;
    }
    productPaths.add(normalized.toLowerCase());
  }

  const scopeItemCount = [
    ...brief.matchAll(/(?:^|\n)\s*(?:\d+[.)]|[-*])\s+\S+/g),
  ].length;
  const explicitlyMultipleFronts =
    /\b(?:Front|Frente|Subfront|Subfrente|Mudan[cç]a|Tarefa)\s*(?:1|1A|2A|3A|A|alpha)\b[\s\S]*?\b(?:Front|Frente|Subfront|Subfrente|Mudan[cç]a|Tarefa)\s*(?:2|1B|2B|3B|B|beta)\b/i.test(
      brief
    ) ||
    /\b(?:two|three|four|duas|tr[eê]s|quatro)\s+independent\s+(?:fronts|subfronts)\s*:/i.test(
      brief
    );
  const explicitlyMultipleModules =
    /\b(?:two|three|four|multiple|both|dois|duas|tr[eê]s|quatro|m[uú]ltiplos|m[uú]ltiplas)\s+(?:independent\s+)?(?:modules|subdomains|deliverables|subsystems|m[oó]dulos|subdom[ií]nios|entreg[aá]veis|subsistemas)\b/i.test(
      brief
    ) || /(?:两个|三个|多个)(?:独立)?(?:模块|子域|交付物)/.test(brief);
  const productPathCount = productPaths.size;

  return {
    forbidsDelegation,
    hasDivisibleScope:
      explicitlyMultipleFronts ||
      productPathCount >= 5 ||
      (productPathCount >= 3 && scopeItemCount >= 3) ||
      (productPathCount >= 2 && explicitlyMultipleModules),
  };
}

function decodeWorkflowStringLiteral(raw) {
  return raw.replace(
    /\\(u[0-9a-f]{4}|x[0-9a-f]{2}|n|r|t|b|f|v|0|\\|'|"|`)/gi,
    (whole, escape) => {
      if (/^u/i.test(escape)) return String.fromCharCode(parseInt(escape.slice(1), 16));
      if (/^x/i.test(escape)) return String.fromCharCode(parseInt(escape.slice(1), 16));
      return (
        {
          n: "\n",
          r: "\r",
          t: "\t",
          b: "\b",
          f: "\f",
          v: "\v",
          0: "\0",
          "\\": "\\",
          "'": "'",
          '"': '"',
          "`": "`",
        }[escape] ?? whole
      );
    }
  );
}

function readWorkflowStringLiteral(script, start) {
  const quote = script[start];
  if (quote !== "'" && quote !== '"' && quote !== "`") return null;
  let end = start + 1;
  for (; end < script.length; end += 1) {
    if (script[end] === "\\") {
      end += 1;
      continue;
    }
    if (script[end] === quote) break;
  }
  if (end >= script.length) return null;
  return decodeWorkflowStringLiteral(script.slice(start + 1, end));
}

function extractWorkflowAssignments(script, expectedMode, expectedDepth) {
  if (typeof script !== "string") return [];
  const executable = stripNonExecutableJs(script);
  const calls = [...executable.matchAll(/\bagent\s*\(/g)];
  if (calls.length === 0) return [];

  const assignments = [];
  for (const call of calls) {
    let cursor = call.index + call[0].length;
    while (/\s/.test(script[cursor] ?? "")) cursor += 1;
    const prompt = readWorkflowStringLiteral(script, cursor);
    const assignment = parseAssignedBrief(
      prompt,
      expectedMode,
      expectedDepth
    );
    if (!assignment) return [];
    assignments.push({ ...assignment, prompt });
  }
  return assignments;
}

function latestWorkfrontPlan(agent, exec, agentState) {
  const inlineText =
    extractTurnAssistantText(exec) ||
    extractCurrentStepAssistantText(agent, agentState);
  const currentPlans = parseWorkfrontPlans(inlineText);
  if (currentPlans.length > 0) {
    for (let index = currentPlans.length - 1; index >= 0; index -= 1) {
      const candidate = currentPlans[index];
      if (!agentState?.completedWorkfrontStages?.has?.(candidate.stage)) {
        return candidate;
      }
    }
  }
  const stored = agentState?.latestWorkfrontPlan ?? null;
  return stored && !agentState?.completedWorkfrontStages?.has?.(stored.stage)
    ? stored
    : null;
}

export function resolveMaxRecursiveSubfrontsPerStage(config) {
  const configured = Number(config?.maxRecursiveSubfrontsPerStage);
  return Number.isInteger(configured) && configured >= 2
    ? Math.min(configured, MAX_RECURSIVE_SUBFRONTS_PER_STAGE)
    : MAX_RECURSIVE_SUBFRONTS_PER_STAGE;
}

function isWorkfrontPlanWithinRecursiveLimit(agentState, plan, config) {
  if (Number(agentState?.depth ?? 0) < 1) return true;
  return (
    Array.isArray(plan?.ids) &&
    plan.ids.length <= resolveMaxRecursiveSubfrontsPerStage(config)
  );
}

function isForbiddenMultiFrontClose(agentState, receipt, maxDepth) {
  if (
    agentState?.isWorkflows !== true ||
    Number(agentState.depth) < 1 ||
    Number(agentState.depth) >= Number(maxDepth) ||
    (agentState.role !== "coordinator" && agentState.role !== "reviewer") ||
    agentState.hasDivisibleScope !== true ||
    agentState.hasUserNoDelegateInstruction
  ) {
    return false;
  }

  const plan = agentState.workfrontPlans?.get?.(receipt?.etapa);
  const fewerThanTwoFronts =
    !Array.isArray(receipt?.frentes) ||
    receipt.frentes.length < 2 ||
    !Array.isArray(plan?.ids) ||
    plan.ids.length < 2;
  const reasons = Array.isArray(receipt?.entries)
    ? receipt.entries.map((entry) => entry?.motivo)
    : [];
  return (
    fewerThanTwoFronts ||
    (receipt?.despachados === 0 && reasons.includes("unica")) ||
    (Number(agentState.depth) < Number(maxDepth) &&
      reasons.includes("limite_profundidade")) ||
    (!agentState.hasUserNoDelegateInstruction &&
      reasons.includes("instrucao_usuario"))
  );
}

function isReceiptValidForStage(
  state,
  agentState,
  receipt,
  maxDepth = agentState?.maxDepth ?? state?.config?.maxDepth ?? ABSOLUTE_MAX_DEPTH
) {
  if (!state || !agentState || !receipt || typeof receipt !== "object") {
    return false;
  }
  if (isForbiddenMultiFrontClose(agentState, receipt, maxDepth)) return false;
  const plan = agentState.workfrontPlans?.get?.(receipt.etapa);
  if (
    !plan?.valid ||
    !Array.isArray(plan.ids) ||
    plan.ids.length === 0 ||
    !isWorkfrontPlanWithinRecursiveLimit(agentState, plan, state.config) ||
    !receipt.validStage ||
    !receipt.validDepth ||
    !receipt.validFrentes ||
    !receipt.validParallelism ||
    !receipt.validClosedFrontEntries ||
    !receipt.validReasons ||
    !Array.isArray(receipt.frentes) ||
    !Array.isArray(receipt.entries)
  ) {
    return false;
  }
  if (receipt.despachados > agentState.actualDispatchedTotal) return false;
  const maxObservedDepth = Math.max(
    Number(agentState.depth) || 0,
    Number(agentState.maxObservedSubtreeDepth) || 0
  );
  if (receipt.profundidade > maxObservedDepth) return false;

  const stageStarts = (state.delegations ?? []).filter(
    (entry) =>
      entry.parentId === agentState.agentId &&
      entry.taskId === agentState.workflowTaskId &&
      entry.planStage === receipt.etapa &&
      entry.status !== "reserved" &&
      entry.status !== "aborted"
  );
  if (stageStarts.some((entry) => entry.admission === "bypassed")) {
    return false;
  }
  const assignedStartEntries = stageStarts.filter(
    (entry) => entry.admission === "workfront" && entry.frontId
  );
  const assignedFrontIds = assignedStartEntries.map((entry) => entry.frontId);
  const assignedFronts = new Set(assignedFrontIds);
  if (assignedFronts.size !== assignedFrontIds.length) return false;

  const closedFrontIds = receipt.entries.map((entry) => entry.frente).filter(Boolean);
  const closedFronts = new Set(closedFrontIds);
  if (closedFronts.size !== closedFrontIds.length) return false;
  if (
    assignedFrontIds.some((frontId) => !receipt.frentes.includes(frontId)) ||
    closedFrontIds.some((frontId) => !receipt.frentes.includes(frontId)) ||
    receipt.frentes.some(
      (frontId) =>
        Number(assignedFronts.has(frontId)) + Number(closedFronts.has(frontId)) !==
        1
    )
  ) {
    return false;
  }
  if (
    plan.ids.length !== receipt.frentes.length ||
    plan.ids.some((frontId) => !receipt.frentes.includes(frontId)) ||
    receipt.frentes.some((frontId) => !plan.ids.includes(frontId))
  ) {
    return false;
  }
  if (
    receipt.entries.some((entry) => entry.motivo === "unica") &&
    (plan.ids.length > 1 || receipt.frentes.length > 1)
  ) {
    return false;
  }
  if (receipt.despachados !== stageStarts.length) return false;
  return true;
}

function latestCompletedWorkfrontPlan(agentState) {
  // A plan becomes authorizing only when turn-stopping records it. Session
  // history is not enough: some hosts persist the active assistant response
  // before tools/pre-execute, which would let that response authorize itself.
  const stored = agentState?.latestWorkfrontPlan ?? null;
  if (!stored || agentState?.completedWorkfrontStages?.has?.(stored.stage)) {
    return null;
  }
  for (const stage of agentState?.workfrontPlans?.keys?.() ?? []) {
    if (
      stage < stored.stage &&
      !agentState?.completedWorkfrontStages?.has?.(stage)
    ) {
      return null;
    }
  }
  return stored;
}

function workfrontPathFor(parentState, frontId, rootId) {
  const parentPath = String(parentState?.workfrontPath ?? "").trim();
  const rootPath = String(rootId ?? parentState?.agentId ?? "task").trim();
  return parentPath ? `${parentPath}/${frontId}` : `${rootPath}/${frontId}`;
}

function applyAssignedChildRole(childState, record, role, explicitReadOnly = false) {
  if (!childState || !record) return;
  childState.frontId = record.frontId ?? null;
  childState.frontPath = record.frontPath ?? null;
  childState.planStage = record.planStage ?? null;
  childState.workfrontPath = record.frontPath ?? childState.workfrontPath;
  childState.role = role;
  childState.isCoordinator = role === "coordinator";
  const modeIsReadOnly =
    childState.mode === "PLANNING" || childState.mode === "RESEARCH";
  childState.readOnly =
    role === "reviewer" || explicitReadOnly || modeIsReadOnly;
  childState.readOnlyFromModeOnly =
    modeIsReadOnly && role !== "reviewer" && !explicitReadOnly;
}

function reconcileChildWorkfrontAssignment(
  state,
  agentState,
  assignedBrief,
  explicitReadOnly = false
) {
  if (
    !state ||
    agentState.depth <= 0 ||
    !agentState.parentId ||
    !assignedBrief?.validRole
  ) {
    return false;
  }
  const current = state.delegations.findLast(
    (entry) =>
      entry.parentId === agentState.parentId &&
      entry.childId === agentState.agentId &&
      entry.admission === "workfront" &&
      entry.status !== "aborted"
  );
  if (!current) return false;

  const parentState = state.agents.get(agentState.parentId);
  const requestedFrontId = assignedBrief.frontId;
  const oldFrontId = current.frontId;
  const sibling =
    oldFrontId !== requestedFrontId
      ? state.delegations.findLast(
          (entry) =>
            entry !== current &&
            entry.parentId === current.parentId &&
            entry.taskId === current.taskId &&
            entry.planStage === current.planStage &&
            entry.frontId === requestedFrontId &&
            entry.admission === "workfront" &&
            entry.status !== "aborted"
        ) ?? null
      : null;
  if (oldFrontId !== requestedFrontId && !sibling) return false;

  const oldFrontPath = current.frontPath;
  const oldRole = current.role;
  const oldSiblingPath = sibling?.frontPath ?? null;
  const oldSiblingRole = sibling?.role ?? null;
  current.frontId = requestedFrontId;
  current.frontPath = workfrontPathFor(
    parentState,
    requestedFrontId,
    current.rootId
  );
  current.role = assignedBrief.role;
  applyAssignedChildRole(
    agentState,
    current,
    assignedBrief.role,
    explicitReadOnly
  );

  if (sibling) {
    sibling.frontId = oldFrontId;
    sibling.frontPath = workfrontPathFor(parentState, oldFrontId, sibling.rootId);
    sibling.role = oldRole;
    const siblingState = sibling.childId
      ? state.agents.get(String(sibling.childId))
      : null;
    applyAssignedChildRole(siblingState, sibling, oldRole ?? "executor");
  }

  if (parentState?.workfrontAssignments instanceof Set) {
    if (oldFrontPath) parentState.workfrontAssignments.delete(oldFrontPath);
    if (oldSiblingPath) parentState.workfrontAssignments.delete(oldSiblingPath);
    if (current.frontPath) parentState.workfrontAssignments.add(current.frontPath);
    if (sibling?.frontPath) parentState.workfrontAssignments.add(sibling.frontPath);
  }
  return true;
}

function hasAssignedWorkfront(state, rootId, frontPath) {
  return (
    state.delegations.some(
      (entry) =>
        entry.rootId === rootId &&
        entry.frontPath === frontPath &&
        entry.status !== "aborted"
    ) ||
    [...state.agents.values()].some((agentState) =>
      agentState.workfrontAssignments?.has?.(frontPath)
    )
  );
}

function activeMissionAgentCount(state, rootId, taskId = null) {
  return state.delegations.filter(
    (entry) =>
      entry.rootId === rootId &&
      (!taskId || !entry.taskId || entry.taskId === taskId) &&
      (entry.status === "reserved" || entry.status === "running")
  ).length;
}

function releaseUnstartedReservations(state, reservations) {
  for (const reservation of reservations) {
    if (reservation.status === "reserved") {
      reservation.status = "aborted";
      reservation.endedAt = Date.now();
      reservation.stopReason = "tool call completed without subagent/start";
    }
  }
}

const NON_USER_MESSAGE_SOURCE_KINDS = new Set([
  "agent-message",
  "subagent-settled",
  "delegation-enforcement",
  "runtime-context",
  "model-selection",
  "time-context",
  "repeat-tool-reminder",
  "system-reminder",
  "compaction",
  "tool",
]);

const RELAY_OR_SYSTEM_TEXT_PREFIX =
  /^\s*(?:Agent\s+\S+\s+sent a message:|Background subagent\s+\S+\s+(?:finished|was stopped|ran out of room|declined|failed|ended abnormally)|\[dsh-delegation-enforcement\]|\[DSH Delegation Enforcement\]|MANDATORY (?:RECURSIVE DIVISION|VALUE-BASED DELEGATION):|\[model changed:|Current runtime context\.|Time sampled while preparing turn\s+\d+)/i;

const RELAY_OR_SYSTEM_SEGMENT_TAIL =
  /(?:^|\n)\s*(?:Agent\s+\S+\s+sent a message:|Background subagent\s+\S+\s+(?:finished|was stopped|ran out of room|declined|failed|ended abnormally)|\[dsh-delegation-enforcement\]|\[DSH Delegation Enforcement\]|MANDATORY (?:RECURSIVE DIVISION|VALUE-BASED DELEGATION):|\[model changed:|Current runtime context\.|Time sampled while preparing turn\s+\d+)[\s\S]*$/i;

/**
 * Returns true when a message or text chunk is a subagent relay (`send_message`),
 * a background subagent settlement notice, or an internal runtime/enforcement notice
 * rather than the agent's own user prompt or delegation brief.
 */
function isChildRelayOrSystemMessage(msgOrText) {
  if (!msgOrText) return false;
  if (typeof msgOrText === "object") {
    const sourceKind = msgOrText?.source?.kind;
    if (typeof sourceKind === "string") {
      if (NON_USER_MESSAGE_SOURCE_KINDS.has(sourceKind)) {
        return true;
      }
      const role = msgOrText?.role ?? msgOrText?.author;
      if (role === "user" && sourceKind !== "user") {
        return true;
      }
    }
  }
  const rawText =
    typeof msgOrText === "string"
      ? msgOrText
      : extractTextFromContent(
          msgOrText?.content ?? msgOrText?.text ?? msgOrText
        );
  const cleaned = stripSystemReminders(rawText);
  return RELAY_OR_SYSTEM_TEXT_PREFIX.test(cleaned);
}

function stripChildRelayAndSystemSegments(rawText) {
  const cleaned = stripSystemReminders(rawText);
  if (!cleaned.trim()) return "";
  if (RELAY_OR_SYSTEM_TEXT_PREFIX.test(cleaned)) return "";
  return cleaned.replace(RELAY_OR_SYSTEM_SEGMENT_TAIL, " ");
}

function authoritativeHeaderDepth(agentObj) {
  if (!agentObj || typeof agentObj !== "object") return null;
  const header = agentObj?.session?.header;
  const headerDepth = Number(header?.delegationDepth ?? NaN);
  if (Number.isFinite(headerDepth) && headerDepth >= 0) {
    return headerDepth;
  }
  const optDepth = Number(agentObj?.options?.subagentDepth ?? NaN);
  if (Number.isFinite(optDepth) && optDepth >= 0) {
    return optDepth;
  }
  const propDepth = Number(agentObj?.depth ?? NaN);
  if (Number.isFinite(propDepth) && propDepth >= 0) {
    return propDepth;
  }
  if (
    header &&
    typeof header === "object" &&
    (header.origin === "user" ||
      ("type" in header &&
        header.origin !== "subagent" &&
        !header.parentSession))
  ) {
    return 0;
  }
  return null;
}

/**
 * Detects Workflows mode, depth, coordinator/multi-front cues, and permissions
 * from session messages, prompt strings, or agent objects.
 */
export function detectWorkflowsContext(messagesOrText) {
  let mode = null;
  let depth = null;
  let isWorkflows = false;
  let isMultiFront = false;
  let isCoordinator = false;
  let hasUserNoDelegateInstruction = false;
  let readOnly = false;
  let hasDelegationHeader = false;
  let assignedRole = null;
  let delegationBrief = "";

  const textChunks = [];

  if (typeof messagesOrText === "string") {
    if (!isChildRelayOrSystemMessage(messagesOrText)) {
      textChunks.push(messagesOrText);
    }
  } else if (Array.isArray(messagesOrText)) {
    for (const msg of messagesOrText) {
      if (isChildRelayOrSystemMessage(msg)) continue;
      if (typeof msg === "string") {
        textChunks.push(msg);
      } else if (msg && typeof msg === "object") {
        const role = msg.role ?? msg.author ?? "user";
        if (role !== "assistant" && role !== "tool") {
          textChunks.push(extractTextFromContent(msg.content ?? msg.text ?? msg));
        }
      }
    }
  } else if (messagesOrText && typeof messagesOrText === "object") {
    const obj = messagesOrText;
    if (typeof obj.mode === "string" && WORKFLOWS_MODES.includes(obj.mode.toUpperCase())) {
      mode = obj.mode.toUpperCase();
      isWorkflows = true;
    }
    const authObjDepth = authoritativeHeaderDepth(obj);
    if (authObjDepth !== null) {
      depth = authObjDepth;
    }
    if (typeof obj.readOnly === "boolean") {
      readOnly = obj.readOnly;
    }
    if (typeof obj.isCoordinator === "boolean") {
      isCoordinator = obj.isCoordinator;
    }
    if (typeof obj.isMultiFront === "boolean") {
      isMultiFront = obj.isMultiFront;
    }
    if (typeof obj.prompt === "string" && !isChildRelayOrSystemMessage(obj.prompt)) {
      textChunks.push(obj.prompt);
    }
    if (
      typeof obj.options?.prompt === "string" &&
      !isChildRelayOrSystemMessage(obj.options.prompt)
    ) {
      textChunks.push(obj.options.prompt);
    }
    if (Array.isArray(obj.messages)) {
      const sub = detectWorkflowsContext(obj.messages);
      if (sub.mode) mode = sub.mode;
      if (sub.depth !== null && depth === null) depth = sub.depth;
      if (sub.isWorkflows) isWorkflows = true;
      if (sub.isMultiFront) isMultiFront = true;
      if (sub.isCoordinator) isCoordinator = true;
      if (sub.hasUserNoDelegateInstruction) hasUserNoDelegateInstruction = true;
      if (sub.readOnly) readOnly = true;
    }
    const sessionMessages = getSessionMessages(obj);
    if (sessionMessages.length > 0 && sessionMessages !== obj.messages) {
      const sub = detectWorkflowsContext(sessionMessages);
      if (sub.mode) mode = sub.mode;
      if (sub.depth !== null && depth === null) depth = sub.depth;
      if (sub.isWorkflows) isWorkflows = true;
      if (sub.isMultiFront) isMultiFront = true;
      if (sub.isCoordinator) isCoordinator = true;
      if (sub.hasUserNoDelegateInstruction) hasUserNoDelegateInstruction = true;
      if (sub.readOnly) readOnly = true;
    }
  }

  for (const rawChunk of textChunks) {
    const chunk = stripChildRelayAndSystemSegments(rawChunk);
    if (!chunk.trim()) continue;
    const assignedBrief = parseAssignedBrief(chunk);
    if (assignedBrief) assignedRole = assignedBrief.role;

    const isRootTriggerChunk = /^\s*\$workflows\b/i.test(chunk);

    // A chunk carrying a delegation header is the agent's own brief: it decides the
    // role, so inherited parent history and quoted topology receipts must not leak in.
    if (!isRootTriggerChunk && DELEGATION_HEADER_TEST.test(chunk)) {
      hasDelegationHeader = true;
      delegationBrief = chunk;
      isMultiFront = false;
      isCoordinator = false;
      hasUserNoDelegateInstruction = false;
      readOnly = false;
    }
    const chunkForRoleCues = chunk.replace(TOPOLOGY_LINE, " ");

    let m;
    if (!isRootTriggerChunk) {
      const delegationHeaderRe =
        /\bmode\s*=\s*(PLANNING|DELIVER|DEBUG|RESEARCH)\s+depth\s*=\s*(\d+)(?:\s+budget\s*=\s*\d+)?(?:\s+extra_budget\s*=\s*\d+)?/gi;
      while ((m = delegationHeaderRe.exec(chunk)) !== null) {
        mode = m[1].toUpperCase();
        depth = Number(m[2]);
        isWorkflows = true;
      }
    }

    const workflowsTriggerRe =
      /\$workflows(?:\s+mode\s*=\s*(PLANNING|DELIVER|DEBUG|RESEARCH))?/gi;
    while ((m = workflowsTriggerRe.exec(chunk)) !== null) {
      isWorkflows = true;
      if (m[1]) {
        mode = m[1].toUpperCase();
      } else if (!mode) {
        mode = "PLANNING";
      }
      if (depth === null || isRootTriggerChunk) {
        depth = 0;
      }
    }

    const standaloneModeRe =
      /(?:^|\n|\s)mode\s*=\s*(PLANNING|DELIVER|DEBUG|RESEARCH)\b/gi;
    while ((m = standaloneModeRe.exec(chunk)) !== null) {
      mode = m[1].toUpperCase();
      isWorkflows = true;
    }

    if (!isRootTriggerChunk) {
      const depthMatch = chunk.match(/\bdepth\s*=\s*(\d+)\b/i);
      if (depthMatch) {
        depth = Number(depthMatch[1]);
      }
    }

    // Check explicit user instruction not to delegate
    if (
      !hasDelegationHeader &&
      (/\b(?:do\s+not\s+delegate|don't\s+delegate|no\s+subagents|without\s+subagents|do\s+not\s+(?:spawn|create)\s+subagents|don't\s+(?:spawn|create)\s+subagents|never\s+(?:spawn|create)\s+subagents|n[aã]o\s+delegue|sem\s+subagentes|n[aã]o\s+(?:crie|abra)\s+(?:subagentes|sub-revisores)|instrucao_usuario)\b/i.test(
        chunk
      ) ||
        /(?:不派子代理|不要委派|禁止派子代理|不要创建子代理)/.test(chunk))
    ) {
      hasUserNoDelegateInstruction = true;
    }

    // Check explicit single-front / terminal executor cues
    const isExplicitSingleExecutor =
      /\bRole:\s*Executor\s+for\s+Front\b/i.test(chunkForRoleCues) ||
      /\bRole:\s*Terminal\s+Executor\b/i.test(chunkForRoleCues) ||
      /\bsingle-front\b/i.test(chunkForRoleCues) ||
      /\bfrente\s+[uú]nica\b/i.test(chunkForRoleCues) ||
      /\b(?:YOUR\s+FRONT|Front)\s*:\s*[A-Za-z0-9_-]+/i.test(chunkForRoleCues);

    // Check multi-front / coordinator cues
    const hasCoordinatorRole =
      /\bRole:\s*(?:Mission\s+|Stage\s+|Front\s+| Root\s+)?Coordinator\b/i.test(
        chunkForRoleCues
      ) ||
      /\bcoordinator\b/i.test(chunkForRoleCues) ||
      /\bcoordenador\b/i.test(chunkForRoleCues) ||
      /(?:协调者|总协调者)/.test(chunkForRoleCues);

    const hasMultipleFrontsCue =
      /\b(?:multi-front|multiple\s+(?:independent\s+)?fronts|independent\s+(?:parallel\s+)?fronts|parallel\s+fronts|two\s+independent\s+fronts|three\s+independent\s+fronts|duas\s+frentes|tr[eê]s\s+frentes|m[uú]ltiplas\s+frentes)\b/i.test(
        chunkForRoleCues
      ) ||
      /(?:多条独立战线|两条独立战线|三条独立战线|并行战线)/.test(chunkForRoleCues) ||
      /\bFront\s+(?:1|A|alpha)\b[\s\S]*?\bFront\s+(?:2|B|beta)\b/i.test(
        chunkForRoleCues
      ) ||
      /\bFrente\s+(?:1|A|alpha)\b[\s\S]*?\bFrente\s+(?:2|B|beta)\b/i.test(
        chunkForRoleCues
      );

    if (!isExplicitSingleExecutor) {
      if (hasCoordinatorRole && !assignedBrief) {
        isCoordinator = true;
      }
      if (hasMultipleFrontsCue) {
        isMultiFront = true;
        if (!assignedBrief) isCoordinator = true;
      }
    }

    if (
      /\bread-only\s+(?:inspector|reviewer|agent|subagent|mode|exploration)\b/i.test(
        chunkForRoleCues
      ) ||
      /\bRole:\s*(?:Independent\s+)?Reviewer\b/i.test(chunkForRoleCues)
    ) {
      readOnly = true;
    }
  }

  // A canonical child brief owns its assigned role. Scope prose in later turns
  // must not promote a default executor to coordinator (or demote a coordinator).
  if (assignedRole !== null) {
    isCoordinator = assignedRole === "coordinator";
    if (assignedRole === "reviewer") readOnly = true;
  }

  const resolvedDepth = depth ?? 0;
  if (mode === "PLANNING" || mode === "RESEARCH") {
    readOnly = true;
  }
  if (resolvedDepth >= 4) {
    isCoordinator = false;
  }

  const role =
    resolvedDepth === 0
      ? "principal"
      : assignedRole === "reviewer"
      ? "reviewer"
      : isCoordinator
      ? "coordinator"
      : "executor";
  const hasDivisibleScope =
    hasDelegationHeader &&
    (role === "coordinator" || role === "reviewer") &&
    inspectDelegationBriefScope(delegationBrief).hasDivisibleScope;

  return {
    mode,
    depth: resolvedDepth,
    isWorkflows,
    isMultiFront,
    isCoordinator,
    hasUserNoDelegateInstruction:
      resolvedDepth === 0 && !hasDelegationHeader && hasUserNoDelegateInstruction,
    hasDelegationHeader,
    hasDivisibleScope,
    readOnly,
    role,
  };
}

function createFreshState() {
  const state = {
    agents: new Map(),
    delegations: [],
    activeChildIdsByParent: new Map(),
    activeSubagentCount: 0,
    peakConcurrency: 0,
    lastDelegatingAgentId: null,
    steers: [],
    violations: [],
    toolBlocks: [],
    handlers: {},
    providerHealth: new Map(),
    rotations: [],
    allWorkersExhausted: false,
    exhaustedReason: null,
    rootBrainRoute: null,
  };
  initProviderHealth(state, DEFAULT_WORKER_PROVIDERS);
  return state;
}

/**
 * Returns the inspectable telemetry/enforcement state registry attached to `ctx`.
 */
export function getEnforcementState(ctx) {
  if (!ctx || (typeof ctx !== "object" && typeof ctx !== "function")) {
    if (!lastCreatedState) {
      lastCreatedState = createFreshState();
    }
    return lastCreatedState;
  }
  if (ctx[STATE_SYMBOL]) {
    return ctx[STATE_SYMBOL];
  }
  if (STATE_WEAKMAP.has(ctx)) {
    return STATE_WEAKMAP.get(ctx);
  }
  const state = createFreshState();
  STATE_WEAKMAP.set(ctx, state);
  try {
    Object.defineProperty(ctx, STATE_SYMBOL, {
      value: state,
      enumerable: false,
      configurable: true,
    });
    ctx.delegationEnforcementState = state;
  } catch {
    // Ignore if ctx is frozen
  }
  lastCreatedState = state;
  return state;
}

function resolveMaxDepth(ctx, config) {
  const clamp = (value) =>
    Math.max(0, Math.min(ABSOLUTE_MAX_DEPTH, Math.floor(Number(value))));
  const limits = [];
  try {
    const subagentsSvc = ctx?.get?.("subagents");
    const dynamicMax = subagentsSvc?.resolveMaxDepth?.();
    if (Number.isFinite(Number(dynamicMax))) {
      limits.push(clamp(dynamicMax));
    }
  } catch {
    // Fallback to config
  }
  if (Number.isFinite(Number(config?.maxDepth))) {
    limits.push(clamp(config.maxDepth));
  }
  return limits.length > 0 ? Math.min(...limits) : ABSOLUTE_MAX_DEPTH;
}

function resolveMaxActiveSubagents(ctx, config) {
  const clamp = (value) =>
    Math.max(0, Math.min(ABSOLUTE_MAX_ACTIVE_SUBAGENTS, Math.floor(Number(value))));
  const limits = [];
  try {
    const subagentsSvc = ctx?.get?.("subagents");
    const dynamicActive = subagentsSvc?.config?.maxActiveSubagents?.get?.();
    if (Number.isFinite(Number(dynamicActive))) {
      limits.push(clamp(dynamicActive));
    }
  } catch {
    // Fallback to config
  }
  if (Number.isFinite(Number(config?.maxActiveSubagents))) {
    limits.push(clamp(config.maxActiveSubagents));
  }
  return limits.length > 0
    ? Math.min(...limits)
    : ABSOLUTE_MAX_ACTIVE_SUBAGENTS;
}

function createAgentState(agentId, initial = {}) {
  return {
    agentId,
    agent: initial.agent ?? null,
    parentId: initial.parentId ?? null,
    depth: initial.depth ?? 0,
    workflowTaskId: initial.workflowTaskId ?? null,
    sessionMessageCursor: initial.sessionMessageCursor ?? null,
    _ignoreInitialSessionMessages: Boolean(initial._ignoreInitialSessionMessages),
    frontId: initial.frontId ?? null,
    frontPath: initial.frontPath ?? null,
    planStage: initial.planStage ?? null,
    workfrontPath: initial.workfrontPath ?? "",
    mode: initial.mode ?? null,
    role: initial.role ?? (Number(initial.depth ?? 0) === 0 ? "principal" : "executor"),
    isWorkflows: Boolean(initial.isWorkflows),
    isMultiFront: Boolean(initial.isMultiFront),
    isCoordinator: Boolean(initial.isCoordinator),
    hasUserNoDelegateInstruction: Boolean(initial.hasUserNoDelegateInstruction),
    hasDivisibleScope: Boolean(initial.hasDivisibleScope),
    maxDepth: initial.maxDepth ?? ABSOLUTE_MAX_DEPTH,
    readOnly: Boolean(initial.readOnly),
    turnIndex: 0,
    correctionCount: 0,
    _steeredPending: false,
    _lastStep: null,
    _lastTurn: null,
    turnToolCalls: [],
    responseToolCalls: [],
    turnProductReads: 0,
    turnWriteCalls: 0,
    writtenPaths: new Set(),
    turnDelegations: 0,
    toolDelegationCalls: 0,
    actualDispatchedInStage: 0,
    actualDispatchedTotal: 0,
    latestWorkfrontPlan: null,
    workfrontPlans: new Map(),
    completedWorkfrontStages: new Set(),
    validatedWorkfrontReceipts: new Map(),
    processedCompletedSteps: new Set(),
    workfrontAssignments: new Set(),
    unadmittedFrontStarts: 0,
    maxObservedSubtreeDepth: initial.depth ?? 0,
    waitingForChildren: false,
    receipts: [],
    runtimeGuidance: "",
    failedProvidersInStep: new Set(),
    transientRetriedProvidersInStep: new Set(),
    currentProvider: null,
    currentModel: null,
    currentReasoningEffort: null,
    brainRoute: null,
    _exhaustionSteered: false,
  };
}

function isAuthoritativeRootAgent(agentObj) {
  if (!agentObj || typeof agentObj !== "object") return false;
  const header = agentObj?.session?.header;
  const headerDepth = Number(header?.delegationDepth ?? NaN);
  if (headerDepth === 0) return true;
  if (Number.isFinite(headerDepth) && headerDepth > 0) return false;
  const propDepth = Number(
    agentObj?.options?.subagentDepth ?? agentObj?.depth ?? NaN
  );
  if (Number.isFinite(propDepth) && propDepth > 0) return false;
  if (header?.origin === "user") return true;
  return false;
}

function ensureAgentState(state, agentId, agentObj = null) {
  const id = String(agentId || agentObj?.id || "default");
  let agentState = state.agents.get(id);
  if (!agentState) {
    agentState = createAgentState(id, { agent: agentObj });
    state.agents.set(id, agentState);
  } else if (agentObj && !agentState.agent) {
    agentState.agent = agentObj;
  }
  if (!(agentState.validatedWorkfrontReceipts instanceof Map)) {
    agentState.validatedWorkfrontReceipts = new Map();
  }
  if (!(agentState.processedCompletedSteps instanceof Set)) {
    agentState.processedCompletedSteps = new Set();
  }
  if (!Number.isInteger(agentState.sessionMessageCursor)) {
    agentState.sessionMessageCursor = null;
  }
  if (isAuthoritativeRootAgent(agentObj)) {
    agentState.depth = 0;
    agentState.role = "principal";
    agentState._hasAuthoritativeDepth = true;
    agentState.parentId = null;
  }
  if (agentObj) {
    syncAgentMetadata(agentState, agentObj, null, state);
  }
  return agentState;
}

function stripEmbeddedWorkflowRules(value) {
  return String(value ?? "").replace(
    /<!--\s*WORKFLOWS_START\s*-->[\s\S]*?<!--\s*WORKFLOWS_END\s*-->/gi,
    " "
  );
}

function currentUserTaskMarker(agentObj, extraMessagesOrPrompt = null) {
  const sessionMessages = getSessionMessages(agentObj);
  const extraMessages = Array.isArray(extraMessagesOrPrompt)
    ? extraMessagesOrPrompt
    : [];
  const latestTaskUser = (messages) => {
    let ordinal = 0;
    let latest = null;
    for (let index = 0; index < messages.length; index += 1) {
      const message = messages[index];
      if ((message?.role ?? message?.author) !== "user") continue;
      if (isChildRelayOrSystemMessage(message)) continue;
      const content = stripEmbeddedWorkflowRules(
        extractTextFromContent(message?.content ?? message?.text ?? message)
      ).trim();
      if (!content) continue;
      ordinal += 1;
      latest = { index, ordinal, message, content };
    }
    return latest;
  };
  const sessionTask = latestTaskUser(sessionMessages);
  const extraTask = latestTaskUser(extraMessages);
  let task = sessionTask ?? extraTask;
  if (sessionTask && extraTask) {
    const sessionId = String(
      sessionTask.message?.id ?? sessionTask.message?.messageId ?? ""
    );
    const extraId = String(
      extraTask.message?.id ?? extraTask.message?.messageId ?? ""
    );
    const sameTask =
      sessionId && extraId
        ? sessionId === extraId
        : sessionTask.content === extraTask.content;
    if (!sameTask) {
      task = {
        ...extraTask,
        ordinal: sessionTask.ordinal + extraTask.ordinal,
      };
    }
  }
  if (task) {
    let hash = 2166136261;
    for (let charIndex = 0; charIndex < task.content.length; charIndex += 1) {
      hash ^= task.content.charCodeAt(charIndex);
      hash = Math.imul(hash, 16777619);
    }
    return `u${task.ordinal - 1}-${(hash >>> 0).toString(36)}`;
  }

  const prompt =
    (typeof extraMessagesOrPrompt === "string" && extraMessagesOrPrompt) ||
    agentObj?.prompt ||
    agentObj?.options?.prompt ||
    agentObj?.initialPrompt;
  if (typeof prompt !== "string" || !prompt.trim()) return null;
  let hash = 2166136261;
  for (let index = 0; index < prompt.length; index += 1) {
    hash ^= prompt.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `p-${(hash >>> 0).toString(36)}`;
}

function latestUserSessionMessageIndex(agentObj) {
  const messages = getSessionMessages(agentObj);
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if ((message?.role ?? message?.author) !== "user") continue;
    if (isChildRelayOrSystemMessage(message)) continue;
    if (!extractTextFromContent(message?.content ?? message?.text ?? message).trim()) {
      continue;
    }
    return index;
  }
  return -1;
}

function syncAgentMetadata(
  agentState,
  agentObj,
  extraMessagesOrPrompt = null,
  enforcementState = null
) {
  if (!agentObj && !extraMessagesOrPrompt) return agentState;

  if (isAuthoritativeRootAgent(agentObj)) {
    agentState.depth = 0;
    agentState._hasAuthoritativeDepth = true;
    agentState.parentId = null;
  } else {
    const authDepth = authoritativeHeaderDepth(agentObj);
    if (authDepth !== null) {
      agentState.depth = authDepth;
      agentState._hasAuthoritativeDepth = true;
      if (authDepth === 0) {
        agentState.parentId = null;
      }
    }
  }

  if (
    agentState.depth === 0 &&
    !isChildAgent(agentObj, agentState)
  ) {
    const taskMarker = currentUserTaskMarker(agentObj, extraMessagesOrPrompt);
    if (taskMarker && taskMarker !== agentState.workflowTaskId) {
      agentState.workflowTaskId = taskMarker;
      agentState.workfrontPath = `${agentState.agentId}/${taskMarker}`;
      agentState.hasDivisibleScope = false;
      agentState.hasUserNoDelegateInstruction = false;
      agentState.latestWorkfrontPlan = null;
      agentState.workfrontPlans.clear();
      agentState.completedWorkfrontStages.clear();
      agentState.validatedWorkfrontReceipts.clear();
      agentState.processedCompletedSteps.clear();
      agentState.workfrontAssignments.clear();
      agentState.unadmittedFrontStarts = 0;
      const latestUserIndex = latestUserSessionMessageIndex(agentObj);
      if (latestUserIndex >= 0) {
        agentState.sessionMessageCursor = latestUserIndex + 1;
      }
    }
  }

  if (
    typeof agentObj?.mode === "string" &&
    WORKFLOWS_MODES.includes(agentObj.mode.toUpperCase())
  ) {
    agentState.mode = agentObj.mode.toUpperCase();
    agentState.isWorkflows = true;
  }
  if (typeof agentObj?.readOnly === "boolean") {
    agentState.readOnly = agentObj.readOnly;
  }
  if (typeof agentObj?.isCoordinator === "boolean") {
    agentState.isCoordinator = agentObj.isCoordinator;
  }
  if (typeof agentObj?.isMultiFront === "boolean") {
    agentState.isMultiFront = agentObj.isMultiFront;
  }

  const sources = [];
  const sessionMessages = getSessionMessages(agentObj);
  if (sessionMessages.length > 0) {
    sources.push(
      ...sessionMessages.filter(
        (m) => !isChildRelayOrSystemMessage(m)
      )
    );
  }
  if (Array.isArray(agentObj?.messages) && agentObj.messages !== sessionMessages) {
    sources.push(
      ...agentObj.messages.filter((m) => !isChildRelayOrSystemMessage(m))
    );
  }
  if (
    typeof agentObj?.prompt === "string" &&
    !isChildRelayOrSystemMessage(agentObj.prompt)
  ) {
    sources.push(agentObj.prompt);
  }
  if (
    typeof agentObj?.options?.prompt === "string" &&
    !isChildRelayOrSystemMessage(agentObj.options.prompt)
  ) {
    sources.push(agentObj.options.prompt);
  }
  if (extraMessagesOrPrompt) {
    if (Array.isArray(extraMessagesOrPrompt)) {
      sources.push(
        ...extraMessagesOrPrompt.filter(
          (m) => !isChildRelayOrSystemMessage(m)
        )
      );
    } else if (!isChildRelayOrSystemMessage(extraMessagesOrPrompt)) {
      sources.push(extraMessagesOrPrompt);
    }
  }

  let detected = null;
  let assignedBrief = null;
  for (const source of [...sources].reverse()) {
    const brief = parseAssignedBrief(
      extractTextFromContent(source),
      null,
      agentState.depth
    );
    if (brief) {
      assignedBrief = brief;
      break;
    }
  }

  if (sources.length > 0) {
    detected = detectWorkflowsContext(sources);
    if (detected.mode) {
      agentState.mode = detected.mode;
    }
    if (
      !agentState._hasAuthoritativeDepth &&
      Number.isFinite(detected.depth) &&
      detected.depth > 0
    ) {
      agentState.depth = Math.max(agentState.depth, detected.depth);
    } else if (
      !agentState._hasAuthoritativeDepth &&
      agentObj &&
      !isChildAgent(agentObj, agentState) &&
      agentState.depth === 0
    ) {
      agentState._hasAuthoritativeDepth = true;
    }
    if (detected.isWorkflows) {
      agentState.isWorkflows = true;
    }
    if (detected.hasDelegationHeader) {
      // The agent's own brief decides its role; inherited history must not override it.
      agentState.isMultiFront = Boolean(detected.isMultiFront);
      agentState.isCoordinator = Boolean(detected.isCoordinator);
      if (
        agentState.depth > 0 &&
        detected.role &&
        detected.role !== "principal"
      ) {
        agentState.role = detected.role;
      }
      if (
        (agentState.role === "coordinator" || agentState.role === "reviewer") &&
        detected.hasDivisibleScope
      ) {
        agentState.hasDivisibleScope = true;
      }
    } else {
      if (detected.isMultiFront) {
        agentState.isMultiFront = true;
      }
      if (detected.isCoordinator) {
        agentState.isCoordinator = true;
      }
    }
    if (detected.hasUserNoDelegateInstruction) {
      agentState.hasUserNoDelegateInstruction = true;
    }
    if (detected.readOnly) {
      agentState.readOnly = true;
      // An explicit read-only brief outlives a mode change, so it clears the
      // mode-derived marker: only a mode-derived lock may be lifted by a later
      // non-read-only mode.
      agentState.readOnlyFromModeOnly = false;
    }
  } else if (
    !agentState._hasAuthoritativeDepth &&
    agentObj &&
    !isChildAgent(agentObj, agentState) &&
    agentState.depth === 0
  ) {
    agentState._hasAuthoritativeDepth = true;
  }

  // read-only follows the CURRENT mode plus explicit brief cues; it is never a
  // one-way latch. Every session opens in PLANNING, so a latch left the agent
  // read-only for the rest of its life after the user switched to DELIVER and
  // made every write impossible, even where the user had authorised it.
  const modeIsReadOnly =
    agentState.mode === "PLANNING" || agentState.mode === "RESEARCH";
  if (modeIsReadOnly) {
    agentState.readOnly = true;
    agentState.readOnlyFromModeOnly = true;
  } else if (agentState.readOnlyFromModeOnly) {
    agentState.readOnly = false;
    agentState.readOnlyFromModeOnly = false;
  }
  if (assignedBrief?.validRole) {
    reconcileChildWorkfrontAssignment(
      enforcementState,
      agentState,
      assignedBrief,
      Boolean(detected?.readOnly)
    );
  }
  if (agentState.depth >= ABSOLUTE_MAX_DEPTH) {
    agentState.isCoordinator = false;
  }
  agentState.maxObservedSubtreeDepth = Math.max(
    agentState.maxObservedSubtreeDepth,
    agentState.depth
  );

  return agentState;
}

function isAgentLike(candidate) {
  if (!candidate || typeof candidate !== "object") return false;
  try {
    const id = candidate.id ?? candidate.session?.header?.id;
    return typeof id === "string" && id.length > 0;
  } catch {
    return false;
  }
}

/**
 * Collects live agent objects from the real `AgentRegistry` (`list()`), from
 * Map/iterable registries, and from tracked agent states. Only real agent-like
 * objects are returned: the registry is a Cordis `Service`, so probing its
 * internal fields as agents must never happen.
 */
function listLiveAgents(ctx, state = null) {
  const agents = [];
  const seen = new Set();

  const push = (candidate) => {
    try {
      if (!isAgentLike(candidate)) return;
      const id = String(candidate.id ?? candidate.session.header.id ?? "");
      if (!id || seen.has(id)) return;
      seen.add(id);
      agents.push(candidate);
    } catch {
      // Ignore hostile or half-constructed registry entries
    }
  };

  try {
    const agentsSvc = ctx?.get?.("agents") ?? ctx?.agents ?? null;
    let rawList = null;
    if (typeof agentsSvc?.list === "function") {
      rawList = agentsSvc.list();
    } else if (
      agentsSvc instanceof Map ||
      typeof agentsSvc?.values === "function"
    ) {
      rawList = Array.from(agentsSvc.values());
    } else if (Array.isArray(agentsSvc)) {
      rawList = agentsSvc;
    } else if (
      agentsSvc &&
      typeof agentsSvc === "object" &&
      agentsSvc.constructor === Object
    ) {
      // Plain objects only: class instances (Cordis services) are never agents.
      rawList = Object.values(agentsSvc);
    }
    if (Array.isArray(rawList)) {
      for (const candidate of rawList) push(candidate);
    }
  } catch {
    // Ignore AgentRegistry/context lookup failures
  }

  if (state?.agents instanceof Map) {
    for (const entry of state.agents.values()) {
      try {
        push(entry?.agent ?? null);
      } catch {
        // Ignore one malformed tracked entry
      }
    }
  }

  return agents;
}

function resolveAgentDepth(agent, agentState = null) {
  const readers = [
    () => agentState?.depth,
    () => agent?.session?.header?.delegationDepth,
    () => agent?.options?.subagentDepth,
    () => agent?.depth,
  ];
  for (const read of readers) {
    try {
      const numericValue = Number(read());
      if (Number.isFinite(numericValue)) return numericValue;
    } catch {
      // Ignore hostile getters on non-agent objects
    }
  }
  return 0;
}

/**
 * Whether the agent sits below the depth=0 Brain (so a missing depth reading
 * must never promote a child into the Brain route).
 */
function isChildAgent(agent, agentState = null) {
  try {
    const effAgent = agent ?? agentState?.agent ?? null;
    if (isAuthoritativeRootAgent(effAgent)) {
      return false;
    }
    const header = effAgent?.session?.header;
    if (
      agentState?._hasAuthoritativeDepth &&
      Number(agentState.depth) === 0 &&
      !agentState.parentId
    ) {
      return false;
    }
    if (agentState?.parentId) return true;
    return Boolean(
      effAgent?.parentId ??
        effAgent?.parentSessionId ??
        header?.parentSession ??
        effAgent?.options?.parentSessionId
    );
  } catch {
    return false;
  }
}

/**
 * Effective routing depth: a child whose depth was not detected still counts as
 * depth>=1 so it can never masquerade as the Brain.
 */
function effectiveAgentDepth(agent, agentState) {
  const depth = resolveAgentDepth(agent, agentState);
  return isChildAgent(agent, agentState) ? Math.max(depth, 1) : depth;
}

/**
 * Walks an agent's parent chain up to its depth=0 root session id so exhaustion
 * steers and worker interruptions stay isolated to the affected chat tree.
 */
function resolveRootAgentIdForLineage(
  ctx,
  state,
  originAgent,
  originAgentState = null
) {
  if (!originAgent && !originAgentState) return null;
  const originState =
    originAgentState ??
    (originAgent?.id && state?.agents instanceof Map
      ? state.agents.get(String(originAgent.id)) ?? null
      : null);

  if (
    (originAgent || originState) &&
    !isChildAgent(originAgent, originState) &&
    resolveAgentDepth(originAgent, originState) === 0
  ) {
    const ownId = String(originAgent?.id ?? originState?.agentId ?? "");
    return ownId || null;
  }

  const visited = new Set();
  const startId = String(originAgent?.id ?? originState?.agentId ?? "");
  if (startId) visited.add(startId);

  let cursorId =
    originState?.parentId ??
    originAgent?.parentId ??
    originAgent?.parentSessionId ??
    originAgent?.session?.header?.parentSession ??
    originAgent?.options?.parentSessionId ??
    null;
  let lastSeenId = cursorId ? String(cursorId) : null;

  while (cursorId && !visited.has(String(cursorId))) {
    const idStr = String(cursorId);
    visited.add(idStr);
    lastSeenId = idStr;

    const parentState =
      state?.agents instanceof Map ? state.agents.get(idStr) ?? null : null;
    let parentObj = parentState?.agent ?? null;
    if (!parentObj) {
      try {
        const agentsSvc = ctx?.get?.("agents") ?? ctx?.agents;
        if (typeof agentsSvc?.get === "function") {
          parentObj = agentsSvc.get(idStr);
        } else if (agentsSvc instanceof Map) {
          parentObj = agentsSvc.get(idStr);
        }
      } catch {
        parentObj = null;
      }
    }

    if (
      (parentObj || parentState) &&
      !isChildAgent(parentObj, parentState) &&
      resolveAgentDepth(parentObj, parentState) === 0
    ) {
      return idStr;
    }

    const nextParentId =
      parentState?.parentId ??
      parentObj?.parentId ??
      parentObj?.parentSessionId ??
      parentObj?.session?.header?.parentSession ??
      parentObj?.options?.parentSessionId ??
      null;
    if (!nextParentId) {
      return idStr;
    }
    cursorId = nextParentId;
  }

  return lastSeenId;
}

/**
 * Stops every live worker under depth 0 (scoped to the origin chat tree when
 * lineage is known). Best effort only: it can never throw into
 * `agent/request-error` or `tools/pre-execute`.
 */
async function interruptActiveSubagents(ctx, state, originAgent = null) {
  const interrupted = [];
  try {
    let subagentsSvc = null;
    try {
      subagentsSvc = ctx?.get?.("subagents") ?? ctx?.subagents ?? null;
    } catch {
      subagentsSvc = null;
    }

    const originRootId = resolveRootAgentIdForLineage(ctx, state, originAgent);

    for (const candidate of listLiveAgents(ctx, state)) {
      try {
        const candidateState =
          state.agents.get(String(candidate?.id ?? "")) ?? null;
        if (!(resolveAgentDepth(candidate, candidateState) > 0)) continue;

        if (originRootId) {
          const candidateRootId = resolveRootAgentIdForLineage(
            ctx,
            state,
            candidate,
            candidateState
          );
          if (candidateRootId && candidateRootId !== originRootId) {
            continue;
          }
        }

        const childId = String(
          candidate.id ?? candidateState?.agentId ?? ""
        );
        const parentSessionId =
          candidateState?.parentId ??
          candidate?.parentId ??
          candidate?.session?.header?.parentSession ??
          null;

        if (typeof candidate.interrupt === "function") {
          try {
            candidate.interrupt();
            interrupted.push(childId);
          } catch {
            // Ignore one agent-level interrupt failure
          }
        }
        if (typeof candidate.cancel === "function") {
          try {
            // Real ReactLoopAgent.cancel(cause, options)
            candidate.cancel({ kind: "parent" }, { keepInbox: false });
            if (!interrupted.includes(childId)) interrupted.push(childId);
          } catch {
            // Ignore one agent-level cancel failure
          }
        }

        if (subagentsSvc && childId && parentSessionId) {
          const interruptByParent = subagentsSvc.interruptByParent;
          if (typeof interruptByParent === "function") {
            try {
              // Real SubagentRuntime.interruptByParent(childSessionId, parentSessionId, mode)
              await interruptByParent.call(
                subagentsSvc,
                childId,
                parentSessionId,
                "continuable"
              );
            } catch {
              // Ignore one service-level interrupt failure
            }
          }
        }
        if (subagentsSvc && childId) {
          const interruptOne = subagentsSvc.interrupt;
          if (typeof interruptOne === "function") {
            try {
              await interruptOne.call(subagentsSvc, childId, {
                kind: "user",
                parentSessionId,
              });
            } catch {
              // Ignore one service-level interrupt failure
            }
          }
        }
      } catch {
        // Ignore one candidate's control failure
      }
    }
  } catch {
    // Never let worker interruption break enforcement
  }
  return interrupted;
}

/**
 * A recovered pool starts a new exhaustion episode, so the root can be steered
 * again if every provider goes down later in the same session.
 */
function clearExhaustionSteerFlags(state) {
  for (const agentState of state.agents.values()) {
    agentState._exhaustionSteered = false;
  }
}

/**
 * Steers the depth=0 agent of the affected chat tree (or the first available
 * depth=0 candidate when lineage is unlinked) at most once per exhaustion episode.
 */
async function steerRootOnExhaustion(
  ctx,
  state,
  reason = state.exhaustedReason ?? WORKER_EXHAUSTED_MESSAGE,
  originAgent = null
) {
  const candidates = [];
  const seen = new Set();
  const consider = (agent) => {
    try {
      if (!agent || typeof agent !== "object" || seen.has(agent)) return;
      seen.add(agent);
      const agentState = state.agents.get(String(agent.id ?? "")) ?? null;
      if (isChildAgent(agent, agentState)) return;
      if (resolveAgentDepth(agent, agentState) !== 0) return;
      if (typeof agent.steer !== "function") return;
      candidates.push({ agent, agentState });
    } catch {
      // Ignore one unusable candidate
    }
  };

  for (const candidate of listLiveAgents(ctx, state)) consider(candidate);
  for (const entry of state.agents.values()) consider(entry?.agent ?? null);

  const originRootId = resolveRootAgentIdForLineage(ctx, state, originAgent);
  const matchingCandidates = originRootId
    ? candidates.filter(
        ({ agent: c, agentState: cs }) =>
          String(c?.id ?? cs?.agentId ?? "") === originRootId
      )
    : [];
  const targetCandidates =
    matchingCandidates.length > 0 ? matchingCandidates : candidates;

  for (const { agent: rootAgent, agentState } of targetCandidates) {
    const rootState =
      agentState ??
      ensureAgentState(
        state,
        String(rootAgent.id ?? "default"),
        rootAgent
      );
    if (rootState._exhaustionSteered) continue;
    // Claim the flag before awaiting: concurrent failures in the same chat tree
    // both pass the guard while the first steer is still pending, and the single
    // worker route makes simultaneous failures the normal failure shape.
    rootState._exhaustionSteered = true;
    try {
      await rootAgent.steer({
        id: newInjectedMessageId(),
        role: "user",
        content: [{ type: "text", text: WORKER_EXHAUSTED_STEER_MESSAGE }],
        source: {
          kind: "delegation-enforcement",
          form: "correction",
          code: "ALL_WORKER_PROVIDERS_EXHAUSTED",
        },
      });
    } catch {
      // A failed steer must leave the root steerable again.
      rootState._exhaustionSteered = false;
      continue;
    }
    state.steers.push({
      agentId: String(rootAgent.id ?? "default"),
      turnIndex: rootState.turnIndex,
      correctionCount: rootState.correctionCount,
      reason,
      code: "ALL_WORKER_PROVIDERS_EXHAUSTED",
      timestamp: Date.now(),
      message: WORKER_EXHAUSTED_STEER_MESSAGE,
    });
    return true;
  }

  return false;
}

/**
 * Forked children stay on the parent's active provider to reuse its prefix
 * cache when that provider is healthy; every other delegation uses sequential
 * provider selection. Affinity only applies to workers (depth>=1), because a
 * depth=0 Brain runs a route that is not in the worker roster.
 */
function resolveWorkerRouteForChild(
  state,
  agentState,
  toolName,
  { excludeProviders = null } = {}
) {
  const excluded = excludeProviders instanceof Set ? excludeProviders : null;

  if (toolName === "subagent_fork" && agentState?.depth >= 1) {
    const preferredProvider = agentState.currentProvider;
    const isExcluded = Boolean(
      preferredProvider && excluded?.has(preferredProvider)
    );
    const health =
      preferredProvider && !isExcluded
        ? state.providerHealth instanceof Map
          ? state.providerHealth.get(preferredProvider)
          : null
        : null;
    if (
      health &&
      health.status === "cooldown" &&
      Date.now() >= health.cooldownUntil
    ) {
      health.status = "available";
      health.cooldownUntil = 0;
    }
    // Prefix-cache affinity only applies while the preferred provider is still
    // in the configured roster: after a later apply() drops a provider, its
    // stale health entry must not keep routing forked children to it.
    const roster = state.config?.workerProviders ?? DEFAULT_WORKER_PROVIDERS;
    const preferredRoute =
      preferredProvider && Array.isArray(roster)
        ? roster.find((route) => route?.provider === preferredProvider) ?? null
        : null;
    if (health?.status === "available" && preferredRoute) {
      const model = preferredRoute.model ?? health.model;
      if (model) {
        return {
          provider: preferredProvider,
          model,
          reasoningEffort:
            preferredRoute.reasoningEffort ??
            health.reasoningEffort ??
            DEFAULT_WORKER_REASONING_EFFORT,
        };
      }
    }
  }
  return selectWorkerRoute(state, { excludeProviders });
}

/**
 * Resolves the Brain route for an agent by walking its own parent lineage up to
 * its depth=0 root session, isolating multiple concurrent chats so one chat's
 * model never hijacks another chat's tree. Only depth=0 agents consume the Brain
 * route now; it survives as the depth=0 recording fallback for subagent/start.
 */
function resolveBrainRouteForAgent(ctx, state, agent, agentState) {
  if (agentState?.brainRoute?.provider && agentState?.brainRoute?.model) {
    return agentState.brainRoute;
  }

  const visited = new Set();
  if (agentState?.id) visited.add(agentState.id);
  let cursorId =
    agentState?.parentId ??
    agent?.parentId ??
    agent?.session?.header?.parentSession ??
    null;

  while (cursorId && !visited.has(cursorId)) {
    visited.add(cursorId);
    const parentState = state.agents.get(cursorId);
    if (parentState?.brainRoute?.provider && parentState?.brainRoute?.model) {
      return parentState.brainRoute;
    }
    let parentObj = parentState?.agent ?? null;
    if (!parentObj) {
      try {
        const agentsSvc = ctx?.get?.("agents") ?? ctx?.agents;
        if (typeof agentsSvc?.get === "function") {
          parentObj = agentsSvc.get(cursorId);
        }
      } catch {
        parentObj = null;
      }
    }
    if (parentObj) {
      let reqCfg = null;
      try {
        reqCfg = parentObj?.session?.requestHeader?.()?.config ?? null;
      } catch {
        reqCfg = null;
      }
      const p = reqCfg?.provider ?? parentObj?.options?.provider;
      const m = reqCfg?.model ?? parentObj?.options?.model;
      const e = reqCfg?.reasoningEffort ?? parentObj?.options?.reasoningEffort;
      if (effectiveAgentDepth(parentObj, parentState) === 0) {
        if (p && m) {
          const resolvedParentRoute = {
            provider: p,
            model: m,
            ...(e ? { reasoningEffort: e } : {}),
          };
          if (parentState) {
            parentState.brainRoute = resolvedParentRoute;
          }
          return resolvedParentRoute;
        }
        break;
      }
    }
    cursorId =
      parentState?.parentId ??
      parentObj?.parentId ??
      parentObj?.session?.header?.parentSession ??
      null;
  }

  return state.rootBrainRoute ?? null;
}

/**
 * Applies a resolved route to the tool call arguments, replacing frozen or
 * read-only argument containers on the exec object when they cannot be mutated.
 */
function applyChildPromptFooterToToolArguments(exec, args, rawArgs, prompt) {
  const merged = { ...(args && typeof args === "object" ? args : {}), prompt };
  const tryAssign = (target) => {
    if (!target || typeof target !== "object") return;
    try {
      Object.assign(target, { prompt });
    } catch {
      // Frozen or non-writable argument containers use the exec replacements below.
    }
  };

  tryAssign(args);
  if (rawArgs !== args) tryAssign(rawArgs);
  try {
    if (exec && typeof exec === "object") {
      for (const key of ["arguments", "args", "input"]) {
        if (exec[key] !== undefined) exec[key] = { ...merged };
      }
      if (exec.call?.arguments !== undefined) {
        exec.call.arguments = { ...merged };
      }
    }
  } catch {
    // Frozen exec payloads retain any mutable argument update above.
  }
}

function applyRouteToToolArguments(exec, args, rawArgs, route) {
  if (!route || !route.provider || !route.model) return;
  const hasEffort =
    typeof route.reasoningEffort === "string" &&
    route.reasoningEffort.length > 0;
  const fields = {
    provider: route.provider,
    model: route.model,
    ...(hasEffort ? { reasoning_effort: route.reasoningEffort } : {}),
  };

  const tryAssign = (target) => {
    if (!target || typeof target !== "object") return;
    try {
      if (!hasEffort && "reasoning_effort" in target) {
        delete target.reasoning_effort;
      }
      Object.assign(target, fields);
    } catch {
      // Frozen or non-writable target: the exec replacement below carries the route
    }
  };

  tryAssign(args);
  if (rawArgs !== args) {
    tryAssign(rawArgs);
  }

  const { reasoning_effort: _oldEffort, ...argsWithoutEffort } =
    args && typeof args === "object" ? args : {};
  const merged = { ...(hasEffort ? args : argsWithoutEffort), ...fields };
  try {
    if (exec && typeof exec === "object") {
      if (exec.arguments !== undefined) {
        exec.arguments = { ...merged };
      }
      if (exec.args !== undefined) {
        exec.args = { ...merged };
      }
    }
  } catch {
    // Frozen exec: the mutated args object still carries the route
  }
}

function stripRouteFromToolArguments(exec, args, rawArgs) {
  const tryStrip = (target) => {
    if (!target || typeof target !== "object") return;
    try {
      delete target.provider;
      delete target.model;
      delete target.reasoning_effort;
    } catch {
      // Frozen or non-writable target
    }
  };

  tryStrip(args);
  if (rawArgs !== args) {
    tryStrip(rawArgs);
  }

  if (args && typeof args === "object") {
    const {
      provider: _p,
      model: _m,
      reasoning_effort: _r,
      ...cleaned
    } = args;
    try {
      if (exec && typeof exec === "object") {
        if (exec.arguments !== undefined) {
          exec.arguments = { ...cleaned };
        }
        if (exec.args !== undefined) {
          exec.args = { ...cleaned };
        }
      }
    } catch {
      // Ignore frozen exec
    }
  }
}

/**
 * Reads the durable `subagentModelSelectionPolicy` projection for a session.
 * Returns `null` when model selection is disabled for the session, `Array` when
 * enabled with an allowlist, or `undefined` when no projection service exists.
 */
function readSubagentModelSelectionPolicy(ctx, agent) {
  try {
    const projections =
      ctx?.get?.("sessionProjections") ?? ctx?.sessionProjections;
    const session = agent?.session;
    if (
      !projections ||
      typeof projections.stateOf !== "function" ||
      !session
    ) {
      return undefined;
    }
    const routes = projections.stateOf(session, "subagentModelSelectionPolicy");
    if (routes === null) return null;
    return Array.isArray(routes) ? routes : undefined;
  } catch {
    return undefined;
  }
}

/**
 * `dsh-tool-subagent` rejects a spawn when model selection is disabled for that
 * tool instance (`subagentModelSelectionPolicy === null` or tool schema lacks
 * `provider`) or when explicit provider/model is outside the session's allowlist.
 * When that happens, tool arguments stay clean and `agent/request` applies the
 * exact Brain/Worker route on the first LLM request.
 */
function routeAllowedByModelSelectionPolicy(
  ctx,
  agent,
  route,
  toolName = "subagent"
) {
  if (!route?.provider || !route?.model) return false;
  try {
    const toolsSvc = ctx?.get?.("tools") ?? ctx?.tools;
    if (toolsSvc && typeof toolsSvc.get === "function") {
      const toolDef = toolsSvc.get(toolName, agent);
      const params = toolDef?.parameters?.properties ?? toolDef?.parameters;
      if (params && typeof params === "object" && !("provider" in params)) {
        return false;
      }
    }
  } catch {
    // Ignore tool lookup errors
  }
  const policy = readSubagentModelSelectionPolicy(ctx, agent);
  if (policy === null) return false;
  if (!policy) return true;
  return policy.some((entry) => {
    if (!entry) return false;
    if (typeof entry === "string") {
      return (
        entry === route.provider ||
        entry === route.model ||
        entry === `${route.provider}/${route.model}`
      );
    }
    return entry.provider === route.provider && entry.model === route.model;
  });
}

function appendSessionRecord(agent, recordType, data) {
  if (!agent?.session) return;
  try {
    if (typeof agent.session.appendPluginRecord === "function") {
      agent.session.appendPluginRecord(recordType, data);
      return;
    }
    if (Array.isArray(agent.session.events)) {
      agent.session.events.push({
        type: recordType,
        data,
        timestamp: Date.now(),
      });
    }
  } catch {
    // Ignore session persistence errors in read-only or mock sessions
  }
}

function extractFrontBucket(filePath) {
  if (typeof filePath !== "string" || !filePath.trim()) return "root";
  const normalized = filePath
    .trim()
    .replace(/\\/g, "/")
    .replace(/^[A-Za-z]:\/+/i, "")
    .replace(/^\/+/, "");
  const parts = normalized.split("/").filter(Boolean);
  if (parts.length <= 1) return "root";
  // Use the last 2 directory components or top component + subdir to distinguish fronts
  return parts.slice(0, -1).join("/");
}

async function hasRunningChildren(ctx, state, agentId) {
  const activeSet = state.activeChildIdsByParent.get(agentId);
  if (activeSet && activeSet.size > 0) {
    return true;
  }

  try {
    const agentsSvc = ctx?.get?.("agents") ?? ctx?.agents;
    let liveAgents = [];
    if (typeof agentsSvc?.list === "function") {
      liveAgents = agentsSvc.list() ?? [];
    } else if (typeof agentsSvc?.values === "function") {
      liveAgents = Array.from(agentsSvc.values());
    }
    if (Array.isArray(liveAgents)) {
      for (const candidate of liveAgents) {
        let parentSessionId = null;
        try {
          parentSessionId =
            candidate?.parentId ?? candidate?.session?.header?.parentSession;
        } catch {
          parentSessionId = null;
        }
        if (
          parentSessionId === agentId &&
          (candidate?.status === "running" || candidate?.state === "running")
        ) {
          return true;
        }
      }
    }

    const subagentsSvc = ctx?.get?.("subagents") ?? ctx?.subagents;
    const listing = subagentsSvc?.listChildren?.(agentId);
    const children =
      listing && typeof listing.then === "function"
        ? await Promise.resolve(listing).catch(() => null)
        : listing;
    if (Array.isArray(children)) {
      for (const child of children) {
        if (child?.status === "running" || child?.state === "running") {
          return true;
        }
        const childId = child?.id ?? child?.agentId ?? child?.childId;
        if (childId) {
          let agentObj = null;
          try {
            agentObj = agentsSvc?.get?.(childId) ?? null;
          } catch {
            agentObj = null;
          }
          if (agentObj?.status === "running" || agentObj?.state === "running") {
            return true;
          }
        }
      }
    }
  } catch {
    // Ignore service lookup errors
  }

  return false;
}

function extractCurrentTaskAssistantHistory(agent) {
  const messages = getSessionMessages(agent);
  if (!Array.isArray(messages) || messages.length === 0) return "";
  let latestUserIndex = -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (
      (message?.role ?? message?.author) === "user" &&
      !isChildRelayOrSystemMessage(message)
    ) {
      latestUserIndex = index;
      break;
    }
  }
  return messages
    .slice(latestUserIndex + 1)
    .filter(
      (message) =>
        (message?.role ?? message?.author) === "assistant" &&
        !isChildRelayOrSystemMessage(message)
    )
    .map((message) =>
      extractTextFromContent(message?.content ?? message?.text ?? message)
    )
    .filter(Boolean)
    .join("\n");
}

function isChildCreationToolCall(toolName, rawArgs) {
  const name = String(toolName ?? "");
  if (name === "subagent" || name === "subagent_fork") return true;
  if (name === "workflow") {
    const args = normalizeToolArgs(rawArgs);
    const calls =
      stripNonExecutableJs(String(args?.script ?? "")).match(/\bagent\s*\(/g) ??
      [];
    return calls.length > 0;
  }
  return false;
}

function hashTaskUserContent(content) {
  let hash = 2166136261;
  for (let charIndex = 0; charIndex < content.length; charIndex += 1) {
    hash ^= content.charCodeAt(charIndex);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function findLatestTaskUserEventIndex(events, agentState = null) {
  let latestUserIndex = -1;
  let ordinal = 0;
  let latestContent = "";
  for (let index = 0; index < events.length; index += 1) {
    const ev = events[index];
    if (ev?.type !== "user/message") continue;
    const msg = ev.data?.message ?? ev.data;
    if (isChildRelayOrSystemMessage(msg)) continue;
    const content = stripEmbeddedWorkflowRules(
      extractTextFromContent(msg?.content ?? msg?.text ?? msg)
    ).trim();
    if (!content) continue;
    ordinal += 1;
    latestUserIndex = index;
    latestContent = content;
  }
  const expectedTaskId =
    agentState &&
    agentState.depth === 0 &&
    !isChildAgent(agentState.agent, agentState) &&
    typeof agentState.workflowTaskId === "string" &&
    agentState.workflowTaskId.startsWith("u")
      ? agentState.workflowTaskId
      : null;
  if (expectedTaskId) {
    if (latestUserIndex === -1) {
      if (!expectedTaskId.startsWith("u0-")) {
        return events.length;
      }
    } else {
      const committedMarker = `u${ordinal - 1}-${hashTaskUserContent(latestContent)}`;
      if (committedMarker !== expectedTaskId) {
        return events.length;
      }
    }
  }
  return latestUserIndex;
}

function extractCurrentStepAssistantText(agent, agentState) {
  const events = getSessionEvents(agent);
  if (!Array.isArray(events) || events.length === 0) return "";
  const latestUserIndex = findLatestTaskUserEventIndex(events, agentState);
  const targetTurn = Number(agentState?._lastTurn);
  const targetStep = Number(agentState?._lastStep);
  const relevant = [];
  for (let index = latestUserIndex + 1; index < events.length; index += 1) {
    const ev = events[index];
    if (ev?.type !== "assistant/message") continue;
    if (
      Number.isFinite(targetTurn) &&
      Number.isFinite(targetStep) &&
      targetStep > 0 &&
      (Number(ev.data?.turn) !== targetTurn ||
        Number(ev.data?.step) !== targetStep)
    ) {
      continue;
    }
    const text = extractTextFromContent(ev.data?.message ?? ev.data);
    if (text) relevant.push(text);
  }
  return relevant.join("\n");
}

function syncCompletedSessionSteps(
  state,
  agent,
  agentState,
  { excludeTurnStep = null, allowSessionMessageFallback = false } = {}
) {
  if (!agentState) return false;
  let events = getSessionEvents(agent);
  if (!Array.isArray(events)) return false;
  let sessionMessageFallback = false;
  if (!events.some((ev) => ev?.type === "step/end")) {
    if (!allowSessionMessageFallback) return false;
    const sessionMessages = getSessionMessages(agent);
    if (!Array.isArray(sessionMessages) || sessionMessages.length === 0) {
      return false;
    }
    const cursor = Number.isInteger(agentState.sessionMessageCursor)
      ? Math.max(0, Math.min(agentState.sessionMessageCursor, sessionMessages.length))
      : Math.max(0, latestUserSessionMessageIndex(agent) + 1);
    sessionMessageFallback = true;
    events = [];
    for (let index = cursor; index < sessionMessages.length; index += 1) {
      const message = sessionMessages[index];
      if (isChildRelayOrSystemMessage(message)) continue;
      const role = message?.role ?? message?.author;
      if (role !== "assistant") continue;
      const contentBlocks = Array.isArray(message?.content)
        ? message.content
        : [];
      if (
        (Array.isArray(message?.tool_calls) && message.tool_calls.length > 0) ||
        contentBlocks.some(
          (block) => block?.type === "tool-call" || block?.type === "tool_use"
        )
      ) {
        continue;
      }
      events.push({
        type: "assistant/message",
        data: { turn: 0, step: index, message },
      });
      events.push({ type: "step/end", data: { turn: 0, step: index } });
    }
    agentState.sessionMessageCursor = sessionMessages.length;
    if (!events.some((ev) => ev?.type === "step/end")) return false;
  }
  const latestUserIndex = sessionMessageFallback
    ? -1
    : findLatestTaskUserEventIndex(events, agentState);
  if (latestUserIndex >= events.length) {
    return false;
  }
  const agentId = agentState.agentId;
  let changed = false;

  const tryCloseStepReceipts = (stepReceipts) => {
    for (const receipt of stepReceipts) {
      if (agentState.completedWorkfrontStages.has(receipt.etapa)) continue;
      if (!isReceiptValidForStage(state, agentState, receipt)) continue;
      agentState.completedWorkfrontStages.add(receipt.etapa);
      agentState.validatedWorkfrontReceipts.set(receipt.etapa, receipt.raw);
      if (agentState.latestWorkfrontPlan?.stage === receipt.etapa) {
        agentState.latestWorkfrontPlan = null;
      }
      changed = true;
    }
  };

  for (let index = latestUserIndex + 1; index < events.length; index += 1) {
    const endEv = events[index];
    if (endEv?.type !== "step/end") continue;
    const turn = Number(endEv.data?.turn);
    const step = Number(endEv.data?.step);
    if (!Number.isFinite(turn) || !Number.isFinite(step)) continue;
    const stepKey = `${turn}:${step}`;
    const taskStepKey = `${agentState.workflowTaskId ?? "task"}:${turn}:${step}`;
    if (
      excludeTurnStep === stepKey ||
      agentState.processedCompletedSteps.has(taskStepKey)
    ) {
      continue;
    }
    agentState.processedCompletedSteps.add(taskStepKey);

    const stepTextChunks = [];
    let stepHadChildCreationCall = false;
    for (
      let scanIdx = latestUserIndex + 1;
      scanIdx <= index;
      scanIdx += 1
    ) {
      const ev = events[scanIdx];
      if (
        Number(ev?.data?.turn) !== turn ||
        Number(ev?.data?.step) !== step
      ) {
        continue;
      }
      if (ev?.type === "assistant/message") {
        const msg = ev.data?.message ?? ev.data;
        const text = extractTextFromContent(msg);
        if (text) stepTextChunks.push(text);
        const contentBlocks = Array.isArray(msg?.content) ? msg.content : [];
        for (const block of contentBlocks) {
          if (
            (block?.type === "tool-call" || block?.type === "tool_use") &&
            isChildCreationToolCall(
              block.name,
              block.arguments ?? block.input
            )
          ) {
            stepHadChildCreationCall = true;
          }
        }
      } else if (
        ev?.type === "tool/call" &&
        isChildCreationToolCall(ev.data?.name, ev.data?.arguments)
      ) {
        stepHadChildCreationCall = true;
      }
    }

    const stepText = stepTextChunks.join("\n");
    if (!stepText.trim()) continue;
    const stepReceipts = parseTopologyReceipts(stepText);
    const stepPlans = parseWorkfrontPlans(stepText);

    tryCloseStepReceipts(stepReceipts);

    if (
      (!stepHadChildCreationCall || agentState.depth >= 1) &&
      stepPlans.length > 0
    ) {
      for (const plan of stepPlans) {
        if (!plan.valid) break;
        const previousPlan = agentState.workfrontPlans.get(plan.stage);
        const knownStages = [...agentState.workfrontPlans.keys()];
        const canCloseEarlierStageInThisResponse = (stage) => {
          const stagePlan = agentState.workfrontPlans.get(stage);
          if (!stagePlan?.valid) return false;
          const matchingReceipt = stepReceipts.find(
            (receipt) => receipt.etapa === stage
          );
          if (
            !matchingReceipt ||
            !isReceiptValidForStage(state, agentState, matchingReceipt)
          ) {
            return false;
          }
          return (
            stagePlan.ids.every((id) => matchingReceipt.frentes.includes(id)) &&
            matchingReceipt.frentes.every((id) => stagePlan.ids.includes(id))
          );
        };
        const earlierOpenStage = knownStages
          .filter(
            (stage) =>
              stage < plan.stage &&
              !agentState.completedWorkfrontStages.has(stage) &&
              !canCloseEarlierStageInThisResponse(stage)
          )
          .sort((left, right) => left - right)[0];
        const highestKnownStage = Math.max(0, ...knownStages);
        const missingNextStage =
          agentState.depth === 0 &&
          !previousPlan &&
          plan.stage > highestKnownStage + 1
            ? highestKnownStage + 1
            : null;
        if (earlierOpenStage !== undefined || missingNextStage !== null) {
          continue;
        }
        if (
          previousPlan &&
          previousPlan.ids.some((id) => !plan.ids.includes(id))
        ) {
          break;
        }
        const mergedIds = previousPlan
          ? [...new Set([...previousPlan.ids, ...plan.ids])]
          : plan.ids;
        const nextPlan = { ...plan, ids: mergedIds };
        if (!isWorkfrontPlanWithinRecursiveLimit(agentState, nextPlan, state.config)) {
          continue;
        }
        const planChanged =
          !previousPlan ||
          previousPlan.stage !== nextPlan.stage ||
          previousPlan.ids.length !== nextPlan.ids.length ||
          previousPlan.ids.some((id, idx) => id !== nextPlan.ids[idx]);
        agentState.workfrontPlans.set(nextPlan.stage, nextPlan);
        agentState.latestWorkfrontPlan = nextPlan;
        if (planChanged) changed = true;
        tryCloseStepReceipts(stepReceipts);
      }
    }

    tryCloseStepReceipts(stepReceipts);
  }

  if (changed) {
    appendSessionRecord(agent, "plugin:workflows/delegation-state", {
      depth: agentState.depth,
      mode: agentState.mode,
      role: agentState.role,
      hasDivisibleScope: agentState.hasDivisibleScope,
      parentId: agentState.parentId,
      workflowTaskId: agentState.workflowTaskId,
      delegationsDispatched: agentState.actualDispatchedTotal,
      actualDispatchedInStage: agentState.actualDispatchedInStage,
      maxObservedSubtreeDepth: agentState.maxObservedSubtreeDepth,
      workfrontPath: agentState.workfrontPath,
      workfrontPlanAuthority: WORKFRONT_PLAN_AUTHORITY_MARKER,
      workfrontPlans: [...agentState.workfrontPlans.entries()],
      workfrontAssignments: [...agentState.workfrontAssignments],
      completedWorkfrontStages: [...agentState.completedWorkfrontStages],
      validatedWorkfrontReceipts: [
        ...agentState.validatedWorkfrontReceipts,
      ].map(([stage, raw]) => ({ stage, raw })),
      unadmittedFrontStarts: agentState.unadmittedFrontStarts,
      delegations: state.delegations
        .filter((entry) => entry.parentId === agentId)
        .map((entry) => ({ ...entry })),
    });
  }

  return changed;
}

function extractTurnAssistantText(turn) {
  const chunks = [];
  if (turn) {
    if (typeof turn === "string") {
      chunks.push(turn);
    } else if (typeof turn === "object") {
      if (typeof turn.text === "string") chunks.push(turn.text);
      if (typeof turn.content === "string") chunks.push(turn.content);
      if (Array.isArray(turn.content)) {
        chunks.push(extractTextFromContent(turn.content));
      }
      if (turn.message) {
        chunks.push(extractTextFromContent(turn.message));
      }
      if (Array.isArray(turn.messages)) {
        for (const msg of turn.messages) {
          if (!msg?.role || msg.role === "assistant") {
            chunks.push(extractTextFromContent(msg));
          }
        }
      }
    }
  }

  return chunks.join("\n");
}

/**
 * Cordis plugin entrypoint for DeepSeek Harness (`dsh-delegation-enforcement`).
 */
export function apply(ctx, config = {}) {
  const state = getEnforcementState(ctx);
  const workerProviders =
    Array.isArray(config.workerProviders) && config.workerProviders.length > 0
      ? config.workerProviders
      : DEFAULT_WORKER_PROVIDERS;
  state.config = {
    maxDepth: config.maxDepth ?? ABSOLUTE_MAX_DEPTH,
    maxActiveSubagents: config.maxActiveSubagents ?? ABSOLUTE_MAX_ACTIVE_SUBAGENTS,
    maxCorrectionsPerTurn: config.maxCorrectionsPerTurn ?? 2,
    ...config,
    maxRecursiveSubfrontsPerStage:
      resolveMaxRecursiveSubfrontsPerStage(config),
    workerProviders,
    providerCooldownMs: Number.isFinite(Number(config.providerCooldownMs))
      ? Number(config.providerCooldownMs)
      : DEFAULT_PROVIDER_COOLDOWN_MS,
    hasExplicitProviderCooldownMs: Number.isFinite(
      Number(config.providerCooldownMs)
    ),
  };
  initProviderHealth(state, workerProviders);

  const onAgentCreated = (payload = {}) => {
    const agent = payload?.agent ?? payload;
    const source = payload?.source ?? "create";
    const agentId = agent?.id ?? payload?.agentId ?? "default";
    const hadAgentState = state.agents.has(String(agentId));
    const agentState = ensureAgentState(state, agentId, agent);
    agentState.maxDepth = resolveMaxDepth(ctx, state.config);
    if (!hadAgentState) {
      agentState.sessionMessageCursor = getSessionMessages(agent).length;
      agentState._ignoreInitialSessionMessages = source === "resume";
    }

    if (agentState.depth === 0 && !agentState.workfrontPath) {
      agentState.workfrontPath = String(agentId);
    }

    const sessionEvents = getSessionEvents(agent);
    if (source === "resume" && sessionEvents.length > 0) {
      for (const ev of sessionEvents) {
        const evType = ev?.type ?? ev?.plugin ?? ev?.name;
        if (
          evType === "plugin:workflows/delegation-state" ||
          evType === "plugin:workflows/delegation-enforcement"
        ) {
          const data = ev?.data ?? ev?.payload ?? ev?.record ?? ev;
          if (
            !agentState._hasAuthoritativeDepth &&
            Number.isFinite(Number(data?.depth))
          ) {
            agentState.depth = Math.max(agentState.depth, Number(data.depth));
          }
          if (
            typeof data?.mode === "string" &&
            WORKFLOWS_MODES.includes(data.mode.toUpperCase())
          ) {
            agentState.mode = data.mode.toUpperCase();
          }
          if (
            agentState.depth === 0
              ? data?.role === "principal"
              : WORKFLOWS_AGENT_ROLES.includes(data?.role) &&
                data.role !== "principal"
          ) {
            agentState.role = data.role;
            if (data.role === "reviewer") agentState.readOnly = true;
          }
          if (Number.isFinite(Number(data?.delegationsDispatched))) {
            agentState.actualDispatchedTotal = Math.max(
              agentState.actualDispatchedTotal,
              Number(data.delegationsDispatched)
            );
          }
          if (Number.isFinite(Number(data?.actualDispatchedInStage))) {
            agentState.actualDispatchedInStage = Math.max(
              agentState.actualDispatchedInStage,
              Number(data.actualDispatchedInStage)
            );
          }
          if (Number.isFinite(Number(data?.correctionCount))) {
            agentState.correctionCount = Number(data.correctionCount);
          }
          if (Number.isFinite(Number(data?.maxObservedSubtreeDepth))) {
            agentState.maxObservedSubtreeDepth = Math.max(
              agentState.maxObservedSubtreeDepth,
              Number(data.maxObservedSubtreeDepth)
            );
          }
          if (Number.isFinite(Number(data?.unadmittedFrontStarts))) {
            agentState.unadmittedFrontStarts = Math.max(
              agentState.unadmittedFrontStarts,
              Number(data.unadmittedFrontStarts)
            );
          }
          if (Array.isArray(data?.delegations)) {
            for (const entry of data.delegations) {
              if (!entry || typeof entry !== "object" || !entry.runId) continue;
              const alreadyRestored = state.delegations.some(
                (existing) =>
                  existing.parentId === entry.parentId &&
                  existing.runId === entry.runId
              );
              if (!alreadyRestored) state.delegations.push({ ...entry });
            }
          }
          if (typeof data?.workfrontPath === "string") {
            agentState.workfrontPath = data.workfrontPath;
          }
          if (typeof data?.workflowTaskId === "string") {
            if (agentState.workflowTaskId !== data.workflowTaskId) {
              agentState.hasDivisibleScope = false;
            }
            agentState.workflowTaskId = data.workflowTaskId;
          }
          if (data?.hasDivisibleScope === true) {
             agentState.hasDivisibleScope = true;
           }
           if (typeof data?.parentId === "string") {
            agentState.parentId = data.parentId;
          }
          if (
            data?.workfrontPlanAuthority === WORKFRONT_PLAN_AUTHORITY_MARKER &&
            Array.isArray(data?.workfrontPlans)
          ) {
            const savedCompletedStages = new Set(
              (Array.isArray(data.completedWorkfrontStages)
                ? data.completedWorkfrontStages
                : []
              )
                .map(Number)
                .filter(
                  (stage) => Number.isInteger(stage) && stage >= 1 && stage <= 6
                )
            );
            const savedPlans = [...data.workfrontPlans].sort(
              ([left], [right]) => Number(left) - Number(right)
            );
            const isValidSavedPlan = (stage, plan) =>
              Number.isInteger(stage) &&
              stage >= 1 &&
              stage <= 6 &&
              Number(plan?.stage) === stage &&
              plan?.valid === true &&
              Array.isArray(plan.ids) &&
              plan.ids.length > 0 &&
              plan.ids.every(
                (id) => typeof id === "string" && /^[a-z0-9_-]+$/.test(id)
              ) &&
              new Set(plan.ids).size === plan.ids.length &&
              isWorkfrontPlanWithinRecursiveLimit(
                agentState,
                plan,
                state.config
              );
            const validSavedPlans = new Map(
              savedPlans
                .filter(([stage, plan]) => isValidSavedPlan(Number(stage), plan))
                .map(([stage, plan]) => [Number(stage), plan])
            );
            const validatedReceipts = new Map();
            for (const savedReceipt of Array.isArray(
              data.validatedWorkfrontReceipts
            )
              ? data.validatedWorkfrontReceipts
              : []) {
              const stage = Number(savedReceipt?.stage);
              const raw = savedReceipt?.raw;
              const [receipt] =
                typeof raw === "string" ? parseTopologyReceipts(raw) : [];
              const plan = validSavedPlans.get(stage);
              if (
                !Number.isInteger(stage) ||
                !receipt ||
                parseTopologyReceipts(raw).length !== 1 ||
                receipt.raw !== raw.trim() ||
                receipt.etapa !== stage ||
                !receipt.validStage ||
                !receipt.validDepth ||
                !receipt.validFrentes ||
                !receipt.validParallelism ||
                !receipt.validClosedFrontEntries ||
                !receipt.validReasons ||
                !plan ||
                receipt.frentes.length !== plan.ids.length ||
                plan.ids.some((id) => !receipt.frentes.includes(id))
              ) {
                continue;
              }
              validatedReceipts.set(stage, receipt.raw);
            }

            const restoreSavedPlan = (stage, plan) => {
              if (!plan) return false;
              agentState.workfrontPlans.set(stage, plan);
              const hasValidatedCompletion =
                savedCompletedStages.has(stage) &&
                validatedReceipts.has(stage);
              if (hasValidatedCompletion) {
                agentState.completedWorkfrontStages.add(stage);
                agentState.validatedWorkfrontReceipts.set(
                  stage,
                  validatedReceipts.get(stage)
                );
                return true;
              }
              agentState.latestWorkfrontPlan = plan;
              return false;
            };
            if (agentState.depth === 0) {
              for (let stage = 1; stage <= 6; stage += 1) {
                if (!restoreSavedPlan(stage, validSavedPlans.get(stage))) break;
              }
            } else {
              for (const [stage, plan] of [...validSavedPlans.entries()].sort(
                ([left], [right]) => left - right
              )) {
                if (!restoreSavedPlan(stage, plan)) break;
              }
            }
          }
          if (Array.isArray(data?.workfrontAssignments)) {
            for (const frontPath of data.workfrontAssignments) {
              if (typeof frontPath === "string" && frontPath) {
                agentState.workfrontAssignments.add(frontPath);
              }
            }
          }
        }
      }
      syncAgentMetadata(agentState, agent, null, state);
      syncCompletedSessionSteps(state, agent, agentState);
    }

    // Must return undefined so Cordis `ctx.serial("agent/created")` never bails
    // and skips downstream listeners (such as dsh-tool-subagent's installScoped).
    return undefined;
  };

  const onAgentPreStep = async (payload = {}, next) => {
    const agent = payload?.agent ?? null;
    const agentId = agent?.id ?? payload?.agentId ?? "default";
    const extraContext = [];
    if (Array.isArray(payload?.messages)) {
      extraContext.push(...payload.messages);
    }
    if (typeof payload?.prompt === "string") {
      extraContext.push(payload.prompt);
    }

    const agentState = ensureAgentState(state, agentId, agent);
    agentState.maxDepth = resolveMaxDepth(ctx, state.config);
    syncAgentMetadata(agentState, agent, extraContext, state);

    const step = payload?.step ?? 0;
    const turn = payload?.turn ?? null;
    const isTurnStartStep =
      step === 0 || (step === 1 && agentState._lastStep !== 0);
    // A retried step keeps its failed-provider exclusions; a fresh step resets
    // them. The identity of a step is its (turn, step) pair: a repeated pre-step
    // for the same pair is the retry of that step, so clearing there would hand
    // the single worker route a brand-new transient budget on every retry. The
    // first pre-step of a session is fresh because `_lastStep` starts at null.
    // A payload without a turn cannot distinguish a new turn from a retry, so at
    // an unchanged step number the whole budget, exclusions included, carries
    // over: the excluded provider stays unselectable and agent/request can refuse
    // routing at that step rather than retry. That is deliberately the
    // conservative side, and it is bounded: the refusal is idempotent (the steer
    // flag keeps it to one report) and the next step number clears it, whereas
    // clearing would reopen unbounded retries on the single route.
    const isFreshStep =
      agentState._lastStep !== step || agentState._lastTurn !== turn;
    if (agentState._ignoreInitialSessionMessages) {
      agentState.sessionMessageCursor = getSessionMessages(agent).length;
      agentState._ignoreInitialSessionMessages = false;
    }
    if (isFreshStep) {
      syncCompletedSessionSteps(state, agent, agentState, {
        allowSessionMessageFallback: true,
      });
      agentState.responseToolCalls = [];
    }
    agentState._lastStep = step;
    agentState._lastTurn = turn;
    if (isFreshStep) {
      agentState.failedProvidersInStep = new Set();
      agentState.transientRetriedProvidersInStep = new Set();
    }

    if (agentState._steeredPending) {
      agentState._steeredPending = false;
    } else if (isTurnStartStep) {
      agentState.turnIndex += 1;
      agentState.correctionCount = 0;
    }

    if (isTurnStartStep) {
      agentState.turnToolCalls = [];
      agentState.turnProductReads = 0;
      agentState.turnWriteCalls = 0;
      agentState.writtenPaths = new Set();
      agentState.turnDelegations = 0;
      agentState.waitingForChildren = false;

      const maxDepth = agentState.maxDepth;
      const maxActive = resolveMaxActiveSubagents(ctx, state.config);
      const rulesRoot = getRulesRoot();
      if (agentState.depth === 0) agentState.role = "principal";
      if (
        agentState.depth === 0
          ? agentState.role !== "principal"
          : !WORKFLOWS_AGENT_ROLES.includes(agentState.role) ||
            agentState.role === "principal"
      ) {
        agentState.role = agentState.depth === 0 ? "principal" : "executor";
      }
      if (agentState.depth >= maxDepth && agentState.role === "coordinator") {
        agentState.role = "executor";
      }
      if (agentState.role === "reviewer") agentState.readOnly = true;
      const roleDesc =
        agentState.role === "principal"
          ? "Principal (hybrid dispatcher)"
          : agentState.role === "coordinator"
          ? "Coordinator (delegates worthwhile independent fronts)"
          : agentState.role === "reviewer"
          ? "Independent Reviewer (read-only; may delegate independent audit fronts to reviewers)"
          : agentState.depth >= maxDepth
          ? `Terminal Executor (depth=${maxDepth} cutoff: subagent spawning forbidden)`
          : "Executor (assigned scope; child spawning forbidden)";
      const terminalReceiptGuidance =
        agentState.isWorkflows &&
        ["DELIVER", "DEBUG", "RESEARCH"].includes(agentState.mode) &&
        agentState.depth >= maxDepth
          ? "\nEmit one topologia receipt per stage. At the terminal depth, close undispatched work with `limite_profundidade`."
          : "";
      const baseGuidance = `[dsh-delegation-enforcement] depth=${agentState.depth}/${maxDepth} (${roleDesc}) mode=${agentState.mode ?? "PLANNING"} maxActiveSubagents=${maxActive}\n${buildRulesRootLine(rulesRoot)}${terminalReceiptGuidance}`;
      const needsRecursiveDivision =
        agentState.depth < maxDepth &&
        (agentState.role === "principal" ||
          agentState.role === "coordinator" ||
          agentState.role === "reviewer") &&
        (agentState.mode ?? "PLANNING") !== "PLANNING";
      const guidance = needsRecursiveDivision
        ? `${baseGuidance}\n${buildRecursiveDivisionDirective(
            agentState.depth,
            maxDepth,
            agentState.role
          )}`
        : baseGuidance;

      agentState.runtimeGuidance = guidance;

      // Keep the system prompt byte-stable so the provider prefix cache survives.
      // Guidance travels in turn context first; system-prompt sinks are only a
      // legacy fallback for payloads without deferContext and without messages.
      const hasDeferContext = typeof payload?.deferContext === "function";
      const hasMessageSink = Array.isArray(payload?.messages);
      if (hasDeferContext) {
        payload.deferContext(guidance);
      } else if (hasMessageSink) {
        payload.messages.push({
          id: newInjectedMessageId(),
          role: "user",
          content: [{ type: "text", text: guidance }],
          source: { kind: "delegation-enforcement", form: "guidance" },
        });
      } else {
        if (typeof payload?.appendSystemPrompt === "function") {
          payload.appendSystemPrompt(guidance);
        }
        if (
          typeof payload?.systemPrompt === "string" &&
          !payload.systemPrompt.includes("[dsh-delegation-enforcement]")
        ) {
          payload.systemPrompt = `${payload.systemPrompt}\n${guidance}`;
        }
      }
      if (agent && typeof agent === "object") {
        agent.runtimeDelegationContext = {
          depth: agentState.depth,
          maxDepth,
          maxActiveSubagents: maxActive,
          mode: agentState.mode ?? "PLANNING",
          role: agentState.role,
          guidance,
        };
      }
    }

    if (typeof next === "function") {
      return await next();
    }
    return undefined;
  };

  const onToolsPreExecute = async (exec = {}, next) => {
    const agent = exec?.agent ?? null;
    const agentId =
      exec?.agentId ?? agent?.id ?? exec?.session?.agentId ?? "default";
    const toolName = String(
      exec?.name ?? exec?.toolName ?? exec?.tool?.name ?? exec?.call?.name ?? ""
    );
    const rawArgs =
      exec?.arguments ??
      exec?.args ??
      exec?.input ??
      exec?.call?.arguments ??
      exec?.params ??
      {};
    const args = normalizeToolArgs(rawArgs);
    const isDelegationTool =
      toolName === "subagent" ||
      toolName === "subagent_fork" ||
      toolName === "workflow";
    const workflowAgentCalls =
      toolName === "workflow"
        ? (stripNonExecutableJs(String(args?.script ?? "")).match(
            /\bagent\s*\(/g
          ) ?? []).length
        : 0;
    const createsChildAgents =
      isDelegationTool &&
      (toolName !== "workflow" || workflowAgentCalls > 0);
    const workfrontReservations = [];

    const agentState = ensureAgentState(state, agentId, agent);
    syncAgentMetadata(
      agentState,
      agent ?? exec,
      exec?.messages ?? exec?.prompt ?? null,
      state
    );

    const maxDepth = resolveMaxDepth(ctx, state.config);
    agentState.maxDepth = maxDepth;

    const filePath = String(args?.file_path ?? args?.path ?? "");
    const ruleFile = toolName === "read" && isRuleFilePath(filePath);

    agentState.turnToolCalls.push({
      toolName,
      args,
      timestamp: Date.now(),
      isRuleFile: ruleFile,
      createsChildAgents,
    });
    agentState.responseToolCalls.push({
      toolName,
      args,
      timestamp: Date.now(),
      createsChildAgents,
    });

    const activeMode = agentState.mode;
    const isReadOnlyAgent =
      activeMode === "PLANNING" ||
      activeMode === "RESEARCH" ||
      agentState.readOnly === true ||
      (agentState.isWorkflows && agentState.role === "reviewer");

    if (
      agentState.isWorkflows &&
      agentState.role === "reviewer" &&
      !isReviewerReadOnlyToolCall(toolName, args)
    ) {
      const reason =
        `Read-only reviewer blocked tool=${toolName || "<unknown>"}: only runtime-approved read tools and reviewer-child delegation are permitted.`;
      state.toolBlocks.push({
        agentId,
        toolName,
        code: "REVIEWER_READ_ONLY_TOOL_DENIED",
        reason,
        timestamp: Date.now(),
      });
      return {
        kind: "deny",
        reason,
        info: {
          name: "DelegationPolicyError",
          code: "REVIEWER_READ_ONLY_TOOL_DENIED",
        },
      };
    }

    // 1. Enforce PLANNING mode restrictions
    if (activeMode === "PLANNING") {
      if (isDelegationTool) {
        const reason =
          "Delegation blocked by dsh-delegation-enforcement: PLANNING mode is strictly personal read-only and forbids spawning subagents.";
        state.toolBlocks.push({
          agentId,
          toolName,
          code: "PLANNING_NO_DELEGATION",
          reason,
          timestamp: Date.now(),
        });
        return {
          kind: "deny",
          reason,
          info: {
            name: "DelegationPolicyError",
            code: "PLANNING_NO_DELEGATION",
          },
        };
      }
    }

    // 2. Prevent sandbox_permissions escalation by read-only modes/agents
    if (
      isReadOnlyAgent &&
      (args?.sandbox_permissions === "workspace-write" ||
        args?.sandbox_permissions === "danger-full-access")
    ) {
      const reason =
        "Permission escalation blocked by dsh-delegation-enforcement: read-only agent cannot escalate sandbox_permissions.";
      state.toolBlocks.push({
        agentId,
        toolName,
        code: "ESCALATION_DENIED",
        reason,
        timestamp: Date.now(),
      });
      return {
        kind: "deny",
        reason,
        info: {
          name: "DelegationPolicyError",
          code: "ESCALATION_DENIED",
        },
      };
    }

    // 3. Enforce read-only file modification block in PLANNING / RESEARCH / readOnly agents
    if (isReadOnlyAgent && (toolName === "write" || toolName === "edit")) {
      const reason =
        activeMode === "PLANNING"
          ? "Permission blocked by dsh-delegation-enforcement: PLANNING mode is strictly read-only and cannot modify files."
          : "Permission blocked by dsh-delegation-enforcement: read-only mode/agent cannot modify files.";
      state.toolBlocks.push({
        agentId,
        toolName,
        code: "READ_ONLY_VIOLATION",
        reason,
        timestamp: Date.now(),
      });
      return {
        kind: "deny",
        reason,
        info: {
          name: "DelegationPolicyError",
          code: "READ_ONLY_VIOLATION",
        },
      };
    }

    // 4. Enforce depth >= maxDepth cutoff on subagent/workflow tools
    if (agentState.depth >= maxDepth && isDelegationTool) {
      const reason = `Delegation depth limit reached (depth=${agentState.depth}, maxDepth=${maxDepth}). Carry out terminal work directly or report remaining work.`;
      state.toolBlocks.push({
        agentId,
        toolName,
        code: "DEPTH_LIMIT_REACHED",
        reason,
        timestamp: Date.now(),
      });
      return {
        kind: "deny",
        reason,
        info: {
          name: "SubagentDepthError",
          code: "DEPTH_LIMIT_REACHED",
        },
      };
    }

    if (
      createsChildAgents &&
      agentState.isWorkflows &&
      activeMode !== "PLANNING"
    ) {
      if (agentState.depth === 0) agentState.role = "principal";
      if (
        agentState.depth === 0
          ? agentState.role !== "principal"
          : !WORKFLOWS_AGENT_ROLES.includes(agentState.role) ||
            agentState.role === "principal"
      ) {
        agentState.role = "executor";
      }
      if (
        agentState.role !== "principal" &&
        agentState.role !== "coordinator" &&
        agentState.role !== "reviewer"
      ) {
        const reason =
          `Delegation blocked by dsh-delegation-enforcement: role=${agentState.role} cannot create child agents. Executors complete their assigned front without creating child trees.`;
        state.toolBlocks.push({
          agentId,
          toolName,
          code: "ROLE_DELEGATION_DENIED",
          reason,
          timestamp: Date.now(),
        });
        return {
          kind: "deny",
          reason,
          info: { name: "DelegationRoleError", code: "ROLE_DELEGATION_DENIED" },
        };
      }
    }

    // Workflows delegation is admitted against a concrete per-parent, per-stage
    // front plan. Task-scoped unique paths prevent repeated work; a separate
    // per-mission reservation count bounds active plus concurrently starting agents.
    if (
      isDelegationTool &&
      agentState.isWorkflows &&
      activeMode !== "PLANNING" &&
      (toolName !== "workflow" || workflowAgentCalls > 0)
    ) {
      syncCompletedSessionSteps(state, agent, agentState);
      let plan = latestCompletedWorkfrontPlan(agentState);
      if (agentState.depth >= 1) {
        const inlineText =
          extractTurnAssistantText(exec) ||
          extractCurrentStepAssistantText(agent, agentState);
        const inlinePlans = parseWorkfrontPlans(inlineText);
        const proposedPlan = inlinePlans.findLast(
          (candidate) =>
            !agentState.completedWorkfrontStages.has(candidate.stage)
        );
        if (proposedPlan) {
          const currentPlan = latestWorkfrontPlan(agent, exec, agentState);
          const previousPlan = agentState.workfrontPlans.get(
            proposedPlan.stage
          );
          const earlierStageOpen = [...agentState.workfrontPlans.keys()].some(
            (stage) =>
              stage < proposedPlan.stage &&
              !agentState.completedWorkfrontStages.has(stage)
          );
          const shrinksPreviousPlan =
            previousPlan?.ids.some((id) => !proposedPlan.ids.includes(id)) ??
            false;
          const mergedPlan = previousPlan
            ? {
                ...proposedPlan,
                ids: [...new Set([...previousPlan.ids, ...proposedPlan.ids])],
              }
            : proposedPlan;
          if (
            currentPlan?.valid &&
            !earlierStageOpen &&
            !shrinksPreviousPlan &&
            isWorkfrontPlanWithinRecursiveLimit(
              agentState,
              mergedPlan,
              state.config
            )
          ) {
            agentState.workfrontPlans.set(mergedPlan.stage, mergedPlan);
            agentState.latestWorkfrontPlan = mergedPlan;
            plan = mergedPlan;
          }
        }
      }
      const assignedChildPrompt = String(args?.prompt ?? "");
      const assignments =
        toolName === "workflow"
          ? extractWorkflowAssignments(
              String(args?.script ?? ""),
              activeMode,
              agentState.depth + 1
            )
          : [
              parseAssignedBrief(
                assignedChildPrompt,
                activeMode,
                agentState.depth + 1
              ),
            ]
              .filter(Boolean)
              .map((assignment) => ({ ...assignment, prompt: assignedChildPrompt }));
      const frontIds = assignments.map((assignment) => assignment.frontId);
      const steerMissingWorkfrontPlan = async (reason) => {
        const alreadySteered = state.steers.some(
          (entry) =>
            entry.agentId === agentId &&
            entry.turnIndex === agentState.turnIndex &&
            entry.code === "WORKFRONT_PLAN_REQUIRED"
        );
        const maxCorrections = state.config.maxCorrectionsPerTurn ?? 2;
        if (alreadySteered || agentState.correctionCount >= maxCorrections) {
          return;
        }

        agentState.correctionCount += 1;
        agentState._steeredPending = true;
        const planOrderInstruction =
          agentState.depth === 0
            ? "First emit `workfronts etapa=<1-6> ids=<a,b>` for concrete independent fronts in a separate assistant response with no child-creation tool calls; let that response complete, then create children only for listed fronts in a later response. A plan in the same response as child calls does not authorize them. "
            : `Emit a valid workfronts etapa=<1-6> ids=<a,b> plan before child creation; at depth=${agentState.depth}, the plan may be in the same assistant response as the child calls. `;
        const steerMessage =
          `[DSH Delegation Enforcement] Violation (WORKFRONT_PLAN_REQUIRED): ${reason} Stop further child-creation attempts. ${planOrderInstruction}If no split has worthwhile parallel value, keep the work local and close with motivo=unica. Retry ${agentState.correctionCount}/${maxCorrections}.`;
        const steerRecord = {
          agentId,
          turnIndex: agentState.turnIndex,
          correctionCount: agentState.correctionCount,
          reason,
          code: "WORKFRONT_PLAN_REQUIRED",
          timestamp: Date.now(),
          message: steerMessage,
        };

        // Claim the one-per-turn steer before awaiting so concurrent child
        // creation attempts cannot fan out duplicate corrective messages.
        state.steers.push(steerRecord);
        appendSessionRecord(
          agent,
          "plugin:workflows/delegation-enforcement",
          {
            kind: "steer",
            ...steerRecord,
            depth: agentState.depth,
            mode: agentState.mode,
            delegationsDispatched: agentState.actualDispatchedTotal,
          }
        );

        if (typeof agent?.steer === "function") {
          try {
            await agent.steer({
              id: newInjectedMessageId(),
              role: "user",
              content: [{ type: "text", text: steerMessage }],
              source: {
                kind: "delegation-enforcement",
                form: "correction",
                code: "WORKFRONT_PLAN_REQUIRED",
                retry: agentState.correctionCount,
              },
            });
          } catch (error) {
            agentState._steeredPending = false;
            steerRecord.steerError = String(error?.message ?? error);
            appendSessionRecord(
              agent,
              "plugin:workflows/delegation-enforcement",
              {
                kind: "steer_failed",
                agentId,
                turnIndex: agentState.turnIndex,
                code: "WORKFRONT_PLAN_REQUIRED",
                reason: steerRecord.steerError,
                timestamp: Date.now(),
              }
            );
          }
        } else {
          agentState._steeredPending = false;
        }
      };

      const denyWorkfrontAdmission = async (code, reason) => {
        state.toolBlocks.push({
          agentId,
          toolName,
          code,
          reason,
          timestamp: Date.now(),
        });
        if (code === "WORKFRONT_PLAN_REQUIRED") {
          await steerMissingWorkfrontPlan(reason);
        }
        return {
          kind: "deny",
          reason,
          info: { name: "WorkfrontBudgetError", code },
        };
      };

      if (!plan || !plan.valid) {
        return denyWorkfrontAdmission(
          "WORKFRONT_PLAN_REQUIRED",
          agentState.depth === 0
            ? "Delegation blocked: no completed separate assistant response contains a valid workfront plan `workfronts etapa=<1-6> ids=<a,b>`. A plan in the same response as child-creation calls cannot authorize those calls; emit the plan-only response first, let it complete, then create children in a later response."
            : "Delegation blocked: no valid workfront plan `workfronts etapa=<1-6> ids=<a,b>` is available from an earlier response or this step. At depth>=1, a valid plan on its own line in this response may authorize the child calls."
        );
      }
      if (!isWorkfrontPlanWithinRecursiveLimit(agentState, plan, state.config)) {
        return denyWorkfrontAdmission(
          "RECURSIVE_SUBFRONT_LIMIT_EXCEEDED",
          `Delegation blocked: etapa=${plan.stage} has ${plan.ids.length} planned fronts, exceeding the configured recursive limit of ${resolveMaxRecursiveSubfrontsPerStage(state.config)} for depth>=1.`
        );
      }
      if (frontIds.length === 0) {
        return denyWorkfrontAdmission(
          "WORKFRONT_ASSIGNMENT_REQUIRED",
          "Delegation blocked: every child brief must declare `front=<id>` on line two and may declare `role=coordinator|executor|reviewer` on line three; the front ID must come from the parent's current workfront plan."
        );
      }
      if (assignments.some((assignment) => !assignment.validRole)) {
        return denyWorkfrontAdmission(
          "INVALID_DELEGATION_ROLE",
          `Delegation blocked: child role must be coordinator, executor, or reviewer; coordinators cannot be assigned at depth=${maxDepth}. The principal role belongs to the depth=0 agent.`
        );
      }
      if (
        agentState.role === "reviewer" &&
        assignments.some((assignment) => assignment.role !== "reviewer")
      ) {
        return denyWorkfrontAdmission(
          "REVIEWER_CHILD_ROLE_REQUIRED",
          "Delegation blocked: independent reviewers may delegate audit fronts only to role=reviewer children, which remain read-only and independent."
        );
      }
      if (agentState.depth + 1 < maxDepth) {
        for (const assignment of assignments) {
          const briefScope = inspectDelegationBriefScope(assignment.prompt);
          if (
            (assignment.role === "coordinator" ||
              assignment.role === "reviewer") &&
            briefScope.forbidsDelegation
          ) {
            return denyWorkfrontAdmission(
              "BRIEF_FORBIDS_DELEGATION",
              `Delegation blocked: parent brief for role=${assignment.role} at depth<3 cannot forbid child delegation or preset despachados=0/:unica (RULES-delegate.md brief constraint). Allow the child to assess its scope and spawn 2–4 subagents at depth=2..3.`
            );
          }
          if (
            assignment.role === "executor" &&
            briefScope.hasDivisibleScope
          ) {
            return denyWorkfrontAdmission(
              "COORDINATOR_ROLE_REQUIRED",
              "Delegation blocked: this brief spans multiple independent deliverables/files and cannot be locked to role=executor (which forbids depth=2..3 subagents). Re-issue the brief with role=coordinator on line 3 so the child can decompose the work into 2–4 parallel subagents."
            );
          }
        }
      }
      if (new Set(frontIds).size !== frontIds.length) {
        return denyWorkfrontAdmission(
          "DUPLICATE_WORKFRONT_ASSIGNMENT",
          "Delegation blocked: a workflow cannot start more than one new child for the same workfront ID. Reuse the existing agent/context for that front."
        );
      }

      const previousPlan = agentState.workfrontPlans.get(plan.stage);
      if (
        previousPlan &&
        previousPlan.ids.some((id) => !plan.ids.includes(id))
      ) {
        return denyWorkfrontAdmission(
          "WORKFRONT_PLAN_SHRANK",
          `Delegation blocked: workfront plan for etapa=${plan.stage} cannot drop previously declared IDs.`
        );
      }
      const mergedPlanIds = previousPlan
        ? [...new Set([...previousPlan.ids, ...plan.ids])]
        : plan.ids;
      if (
        !isWorkfrontPlanWithinRecursiveLimit(agentState, {
          ...plan,
          ids: mergedPlanIds,
        }, state.config)
      ) {
        return denyWorkfrontAdmission(
          "RECURSIVE_SUBFRONT_LIMIT_EXCEEDED",
          `Delegation blocked: etapa=${plan.stage} has ${mergedPlanIds.length} planned fronts, exceeding the configured recursive limit of ${resolveMaxRecursiveSubfrontsPerStage(state.config)} for depth>=1.`
        );
      }
      plan.ids = mergedPlanIds;
      agentState.workfrontPlans.set(plan.stage, plan);
      agentState.latestWorkfrontPlan = plan;

      const rootId =
        resolveRootAgentIdForLineage(ctx, state, agent, agentState) ?? agentId;
      for (const assignment of assignments) {
        const { frontId } = assignment;
        if (!plan.ids.includes(frontId)) {
          return denyWorkfrontAdmission(
            "UNPLANNED_WORKFRONT",
            `Delegation blocked: front=${frontId} is not in the parent's etapa=${plan.stage} workfront plan.`
          );
        }
        const frontPath = workfrontPathFor(agentState, frontId, rootId);
        if (hasAssignedWorkfront(state, rootId, frontPath)) {
          return denyWorkfrontAdmission(
            "DUPLICATE_WORKFRONT_ASSIGNMENT",
            `Delegation blocked: front=${frontId} was already assigned in this task tree. Reuse its existing agent/context or define a genuinely new front.`
          );
        }
        workfrontReservations.push({
          runId: `reservation-${newInjectedMessageId()}`,
          childId: null,
          parentId: agentId,
          rootId,
          taskId: agentState.workflowTaskId,
          role: assignment.role,
          frontId,
          frontPath,
          planStage: plan.stage,
          status: "reserved",
          startedAt: null,
          endedAt: null,
          stopReason: null,
        });
      }
      const maxActive = resolveMaxActiveSubagents(ctx, state.config);
      const activeForMission = activeMissionAgentCount(
        state,
        rootId,
        agentState.workflowTaskId
      );
      if (activeForMission + workfrontReservations.length > maxActive) {
        return denyWorkfrontAdmission(
          "ACTIVATION_LIMIT_REACHED",
          `Delegation blocked: this mission has ${activeForMission} active or reserved subagent(s), and the configured mission limit is ${maxActive} (absolute ceiling ${ABSOLUTE_MAX_ACTIVE_SUBAGENTS}). Reuse an inactive compatible agent or dispatch after capacity frees; no cumulative creation limit applies.`
        );
      }
    }

    // 5. Enforce workflow parallel composition guard on workflow tool calls
    if (toolName === "workflow") {
      const verdict = inspectWorkflow(args);
      if (verdict.violation) {
        state.toolBlocks.push({
          agentId,
          toolName,
          code: "SEQUENTIAL_IN_PARALLEL_PLAN",
          reason: verdict.reason,
          timestamp: Date.now(),
        });
        return {
          kind: "deny",
          reason: verdict.reason,
          info: {
            name: "WorkflowParallelismError",
            code: "SEQUENTIAL_IN_PARALLEL_PLAN",
          },
        };
      }
    }

    // 6. Worker brain routing: block exhausted pools, then route the child model
    if (isDelegationTool) {
      if (state.allWorkersExhausted) {
        const recoveredRoute = selectWorkerRoute(state);
        if (!recoveredRoute) {
          state.toolBlocks.push({
            agentId,
            toolName,
            code: "ALL_WORKER_PROVIDERS_EXHAUSTED",
            reason: WORKER_EXHAUSTED_RETURN_REASON,
            timestamp: Date.now(),
          });
          return {
            kind: "deny",
            reason: WORKER_EXHAUSTED_RETURN_REASON,
            info: {
              name: "WorkerQuotaExhaustedError",
              code: "ALL_WORKER_PROVIDERS_EXHAUSTED",
            },
          };
        }
        state.allWorkersExhausted = false;
        state.exhaustedReason = null;
        clearExhaustionSteerFlags(state);
      }

      if (toolName === "subagent" || toolName === "subagent_fork") {
        const childDepth = agentState.depth + 1;
        // Route selection only: a depth=1 child coordinates exactly as before,
        // it just runs on the shared worker model.
        const childIsWorker = shouldUseWorkerPool(childDepth);

        if (childIsWorker) {
          const route = resolveWorkerRouteForChild(state, agentState, toolName);
          if (!route) {
            state.allWorkersExhausted = true;
            state.exhaustedReason = WORKER_EXHAUSTED_MESSAGE;
            await interruptActiveSubagents(ctx, state, agent);
            await steerRootOnExhaustion(
              ctx,
              state,
              WORKER_EXHAUSTED_MESSAGE,
              agent
            );
            state.toolBlocks.push({
              agentId,
              toolName,
              code: "ALL_WORKER_PROVIDERS_EXHAUSTED",
              reason: WORKER_EXHAUSTED_RETURN_REASON,
              timestamp: Date.now(),
            });
            return {
              kind: "deny",
              reason: WORKER_EXHAUSTED_RETURN_REASON,
              info: {
                name: "WorkerQuotaExhaustedError",
                code: "ALL_WORKER_PROVIDERS_EXHAUSTED",
              },
            };
          }
          if (routeAllowedByModelSelectionPolicy(ctx, agent, route, toolName)) {
            applyRouteToToolArguments(exec, args, rawArgs, route);
          } else {
            stripRouteFromToolArguments(exec, args, rawArgs);
          }
        } else {
          // Fallback for a spawner whose own depth is not a finite number: with
          // only depth=0 as Brain there is no Brain route to pass down, so the
          // arguments stay clean and agent/request forces the worker route.
          stripRouteFromToolArguments(exec, args, rawArgs);
        }

        const assignment = parseAssignedBrief(
          String(args?.prompt ?? ""),
          activeMode,
          childDepth
        );
        if (
          assignment?.validRole &&
          childDepth < maxDepth &&
          (assignment.role === "coordinator" || assignment.role === "reviewer")
        ) {
          const childPrompt = String(args.prompt ?? "");
          if (stripAppendedChildDelegationFooter(childPrompt) === childPrompt) {
            const footer = buildChildPromptDelegationFooter(
              activeMode,
              childDepth,
              maxDepth,
              assignment.role
            );
            if (footer) {
              const separator = childPrompt.endsWith("\n") ? "\n" : "\n\n";
              applyChildPromptFooterToToolArguments(
                exec,
                args,
                rawArgs,
                `${childPrompt}${separator}${footer}`
              );
            }
          }
        }
      }

      agentState.toolDelegationCalls += 1;
      agentState.turnDelegations += 1;
      state.lastDelegatingAgentId = agentId;
    } else if (toolName === "read" && !ruleFile) {
      agentState.turnProductReads += 1;
    } else if (toolName === "write" || toolName === "edit") {
      syncCompletedSessionSteps(state, agent, agentState);
      const workfrontPlan = latestWorkfrontPlan(agent, exec, agentState);
      const receiptSourceText =
        extractTurnAssistantText(exec) ||
        extractCurrentStepAssistantText(agent, agentState);
      const currentStageReceipt = workfrontPlan
        ? parseTopologyReceipts(receiptSourceText).findLast(
            (receipt) => receipt.etapa === workfrontPlan.stage
          )
        : null;
      const closedFronts = new Set(
        currentStageReceipt?.entries
          .map((entry) => entry.frente)
          .filter(Boolean) ?? []
      );
      if (
        agentState.isWorkflows &&
        activeMode !== "PLANNING" &&
        workfrontPlan?.valid &&
        workfrontPlan.ids.some(
          (frontId) =>
            !closedFronts.has(frontId) &&
            !state.delegations.some(
              (entry) =>
                entry.parentId === agentId &&
                entry.planStage === workfrontPlan.stage &&
                entry.frontId === frontId &&
                entry.status !== "aborted"
            )
        )
      ) {
        const reason =
          "Local writes are blocked until every front in the current Workflows plan has been assigned to its own child. Dispatch the remaining unique fronts first.";
        state.toolBlocks.push({
          agentId,
          toolName,
          code: "WORKFRONT_DISPATCH_REQUIRED",
          reason,
          timestamp: Date.now(),
        });
        return {
          kind: "deny",
          reason,
          info: {
            name: "WorkfrontBudgetError",
            code: "WORKFRONT_DISPATCH_REQUIRED",
          },
        };
      }

      agentState.turnWriteCalls += 1;
      if (filePath) {
        agentState.writtenPaths.add(filePath.replace(/\\/g, "/"));
      }
    }

    if (workfrontReservations.length > 0) {
      state.delegations.push(...workfrontReservations);
    }
    if (typeof next === "function") {
      try {
        const res = await next();
        if (res?.kind === "deny") {
          releaseUnstartedReservations(state, workfrontReservations);
        }
        return res === undefined ? { kind: "allow" } : res;
      } catch (error) {
        releaseUnstartedReservations(state, workfrontReservations);
        throw error;
      }
    }
    releaseUnstartedReservations(state, workfrontReservations);
    return { kind: "allow" };
  };

  const onSubagentStart = (event = {}) => {
    const runId =
      event?.runId ??
      event?.id ??
      `run-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const childId =
      event?.childId ?? event?.agentId ?? event?.child?.id ?? event?.id ?? runId;
    const childObj =
      event?.child ??
      ctx?.get?.("agents")?.get?.(childId) ??
      ctx?.agents?.get?.(childId) ??
      null;
    const headerParentId =
      childObj?.parentId ?? childObj?.session?.header?.parentSession ?? null;

    const parentId =
      event?.parentId ??
      event?.parentAgentId ??
      event?.parent?.id ??
      headerParentId ??
      state.lastDelegatingAgentId ??
      "default";
    const parentObj =
      event?.parent ??
      ctx?.get?.("agents")?.get?.(parentId) ??
      ctx?.agents?.get?.(parentId) ??
      null;
    const parentState = ensureAgentState(state, parentId, parentObj);

    const headerChildDepth = Number(
      childObj?.session?.header?.delegationDepth ?? childObj?.depth ?? NaN
    );
    const depth = Number.isFinite(Number(event?.depth))
      ? Number(event.depth)
      : Number.isFinite(headerChildDepth)
      ? headerChildDepth
      : parentState.depth + 1;
    const maxDepth = resolveMaxDepth(ctx, state.config);
    const overDepth = depth > maxDepth;

    const childState = ensureAgentState(state, childId, childObj);
    childState.parentId = parentId;
    childState.depth = Math.max(childState.depth, depth);
    childState.maxObservedSubtreeDepth = Math.max(
      childState.maxObservedSubtreeDepth,
      depth
    );

    const childSessionMessages = getSessionMessages(childObj);
    const firstChildUserMessage = childSessionMessages.find(
      (msg) =>
        (msg?.role ?? msg?.author) === "user" &&
        !isChildRelayOrSystemMessage(msg)
    );
    const childPrompt =
      extractTextFromContent(
        firstChildUserMessage?.content ??
          firstChildUserMessage ??
          childSessionMessages?.[0]?.content ??
          childSessionMessages?.[0]
      ) ||
      String(childObj?.prompt ?? event?.prompt ?? event?.args?.prompt ?? "");
    const explicitEventFrontId =
      typeof event?.frontId === "string" && event.frontId.trim()
        ? event.frontId.trim()
        : null;
    const childBriefScope = inspectDelegationBriefScope(childPrompt);
    const childFrontId =
      parseAssignedFrontId(childPrompt, parentState.mode, depth) ??
      explicitEventFrontId;
    const existingDelegation = childId
      ? state.delegations.findLast(
          (entry) =>
            entry.parentId === parentId &&
            entry.childId === childId &&
            entry.admission === "workfront" &&
            entry.status !== "aborted"
        ) ?? null
      : null;
    const pendingFrontReservations = existingDelegation
      ? []
      : state.delegations.filter(
          (entry) =>
            entry.status === "reserved" &&
            entry.parentId === parentId &&
            (childFrontId
              ? entry.frontId === childFrontId
              : !childPrompt.trim())
        );
    const frontReservation = existingDelegation
      ? null
      : childFrontId
      ? pendingFrontReservations.length === 1
        ? pendingFrontReservations[0]
        : null
      : pendingFrontReservations[0] ?? null;
    const isContinuationStart = Boolean(existingDelegation);
    const requiresWorkfrontAdmission =
      parentState.isWorkflows && parentState.mode !== "PLANNING";
    const role = requiresWorkfrontAdmission
      ? frontReservation?.role ??
        existingDelegation?.role ??
        childState.role ??
        "executor"
      : childState.role ?? "executor";
    childState.role =
      WORKFLOWS_AGENT_ROLES.includes(role) && role !== "principal"
        ? role
        : "executor";
    if (childState.role === "reviewer") childState.readOnly = true;
    if (depth >= maxDepth && childState.role === "coordinator") {
      childState.role = "executor";
    }

    const rootId =
      frontReservation?.rootId ??
      existingDelegation?.rootId ??
      resolveRootAgentIdForLineage(ctx, state, parentObj, parentState) ??
      parentId;
    const maxActive = resolveMaxActiveSubagents(ctx, state.config);
    const activeForMission = activeMissionAgentCount(
      state,
      rootId,
      parentState.workflowTaskId
    );
    const overMissionLimit =
      parentState.isWorkflows &&
      (frontReservation
        ? activeForMission > maxActive
        : activeForMission >= maxActive);

    let activeChildren = state.activeChildIdsByParent.get(parentId);
    if (!activeChildren) {
      activeChildren = new Set();
      state.activeChildIdsByParent.set(parentId, activeChildren);
    }
    activeChildren.add(childId);

    state.activeSubagentCount += 1;
    state.peakConcurrency = Math.max(
      state.peakConcurrency,
      state.activeSubagentCount
    );

    if (!isContinuationStart) {
      parentState.actualDispatchedTotal += 1;
      parentState.actualDispatchedInStage += 1;
      parentState.turnDelegations += 1;
    }
    parentState.maxObservedSubtreeDepth = Math.max(
      parentState.maxObservedSubtreeDepth,
      depth
    );

    // Propagate maxObservedSubtreeDepth up ancestor chain
    let ancestorId = parentState.parentId;
    const visited = new Set([parentId, childId]);
    while (ancestorId && !visited.has(ancestorId)) {
      visited.add(ancestorId);
      const ancestorState = state.agents.get(ancestorId);
      if (!ancestorState) break;
      ancestorState.maxObservedSubtreeDepth = Math.max(
        ancestorState.maxObservedSubtreeDepth,
        depth
      );
      ancestorId = ancestorState.parentId;
    }

    // Record the LLM route, never the spawn mechanism ("local"/"fork").
    const eventProvider = event?.provider;
    const needsResolvedRoute =
      eventProvider === undefined ||
      eventProvider === null ||
      eventProvider === "local" ||
      eventProvider === "fork";
    let routeForRecord = null;
    const resolveRecordedRoute = () => {
      if (routeForRecord === null) {
        const isSeededFork = Boolean(
          childObj?.session?.header?.isSeeded || eventProvider === "fork"
        );
        routeForRecord =
          depth >= 1
            ? isSeededFork &&
              parentState.depth >= 1 &&
              parentState.currentProvider
              ? resolveWorkerRouteForChild(state, parentState, "subagent_fork")
              : selectWorkerRoute(state)
            : // Depth 0 has no worker route: keep the inherited Brain fallback.
              resolveBrainRouteForAgent(ctx, state, childObj, childState);
      }
      return routeForRecord;
    };
    const candidateOptProvider = childObj?.options?.provider ?? null;
    const canUseOptProvider =
      candidateOptProvider &&
      (depth < 1 ||
        state.providerHealth?.get(candidateOptProvider)?.status === "available");
    const recordProvider = needsResolvedRoute
      ? (canUseOptProvider ? candidateOptProvider : null) ??
        childState.currentProvider ??
        resolveRecordedRoute()?.provider ??
        "deepseek"
      : eventProvider;
    const recordModel = needsResolvedRoute
      ? (canUseOptProvider ? childObj?.options?.model : null) ??
        childState.currentModel ??
        resolveRecordedRoute()?.model ??
        ""
      : event?.model ?? "";

    if (
      shouldUseWorkerPool(depth) &&
      state.providerHealth instanceof Map &&
      state.providerHealth.has(recordProvider)
    ) {
      childState.currentProvider = recordProvider;
      if (recordModel) {
        childState.currentModel = recordModel;
      }
    }

    let record = frontReservation ?? existingDelegation;
    if (!record) {
      if (requiresWorkfrontAdmission) {
        parentState.unadmittedFrontStarts += 1;
      }
      record = {
        runId,
        childId,
        parentId,
        rootId,
        taskId: parentState.workflowTaskId,
        role: childState.role,
        depth,
        provider: recordProvider,
        model: recordModel,
        frontId: childFrontId,
        frontPath: null,
        planStage: parentState.latestWorkfrontPlan?.stage ?? null,
        admission: requiresWorkfrontAdmission ? "bypassed" : "not_required",
        startedAt: event?.startedAt ?? Date.now(),
        endedAt: null,
        stopReason: null,
        status: "running",
      };
      state.delegations.push(record);
      if (requiresWorkfrontAdmission) {
        try {
          childObj?.interrupt?.();
          Promise.resolve(
            childObj?.cancel?.(
              { kind: "parent", code: "WORKFRONT_ADMISSION_REQUIRED" },
              { keepInbox: false }
            )
          ).catch(() => {});
        } catch {
          // Best effort: the turn-stopping gate also rejects bypassed starts.
        }
      }
    } else if (isContinuationStart) {
      record.runId = runId;
      record.depth = depth;
      record.provider = recordProvider;
      record.model = recordModel;
      record.endedAt = null;
      record.stopReason = null;
      record.status = "running";
      if (!childState.mode && parentState.mode) {
        childState.mode = parentState.mode;
      }
      if (parentState.isWorkflows) {
        childState.isWorkflows = true;
      }
      childState.workfrontPath = record.frontPath;
      if (childState.workflowTaskId !== record.taskId) {
        childState.hasDivisibleScope = false;
      }
      childState.workflowTaskId = record.taskId;
    } else {
      record.runId = runId;
      record.childId = childId;
      record.depth = depth;
      record.provider = recordProvider;
      record.model = recordModel;
      record.startedAt = event?.startedAt ?? Date.now();
      record.taskId = parentState.workflowTaskId;
      record.admission = "workfront";
      record.status = "running";
      if (!childState.mode && parentState.mode) {
        childState.mode = parentState.mode;
      }
      if (parentState.isWorkflows) {
        childState.isWorkflows = true;
      }
      if (childState.workflowTaskId !== record.taskId) {
        childState.workfrontPlans.clear();
        childState.completedWorkfrontStages.clear();
        childState.validatedWorkfrontReceipts.clear();
        childState.processedCompletedSteps.clear();
        childState.workfrontAssignments.clear();
        childState.latestWorkfrontPlan = null;
        childState.unadmittedFrontStarts = 0;
        childState.hasDivisibleScope = false;
      }
      childState.workfrontPath = record.frontPath;
      childState.workflowTaskId = record.taskId;
      parentState.workfrontAssignments.add(record.frontPath);
    }

    if (record.admission === "workfront") {
      applyAssignedChildRole(
        childState,
        record,
        record.role ?? childState.role
      );
    }
    if (
      (childState.role === "coordinator" || childState.role === "reviewer") &&
      childBriefScope.hasDivisibleScope
    ) {
      childState.hasDivisibleScope = true;
    }

    if (
      overDepth ||
      overMissionLimit ||
      (requiresWorkfrontAdmission && !frontReservation && !isContinuationStart)
    ) {
      try {
        childObj?.interrupt?.();
        Promise.resolve(
          childObj?.cancel?.(
            {
              kind: "parent",
              code: overDepth
                ? "DEPTH_LIMIT_REACHED"
                : overMissionLimit
                ? "ACTIVATION_LIMIT_REACHED"
                : "WORKFRONT_ADMISSION_REQUIRED",
            },
            { keepInbox: false }
          )
        ).catch(() => {});
      } catch {
        // Capacity/admission is also enforced before creation; cancel this start as a backstop.
      }
    }

    appendSessionRecord(childState.agent, "plugin:workflows/delegation-state", {
      depth: childState.depth,
      mode: childState.mode,
      role: childState.role,
      hasDivisibleScope: childState.hasDivisibleScope,
      parentId,
      workflowTaskId: childState.workflowTaskId,
      workfrontPath: childState.workfrontPath,
    });

    appendSessionRecord(parentState.agent, "plugin:workflows/delegation-state", {
      depth: parentState.depth,
      mode: parentState.mode,
      role: parentState.role,
      hasDivisibleScope: parentState.hasDivisibleScope,
      delegationsDispatched: parentState.actualDispatchedTotal,
      actualDispatchedInStage: parentState.actualDispatchedInStage,
      maxObservedSubtreeDepth: parentState.maxObservedSubtreeDepth,
      workflowTaskId: parentState.workflowTaskId,
      workfrontPath: parentState.workfrontPath,
      workfrontPlanAuthority: WORKFRONT_PLAN_AUTHORITY_MARKER,
      workfrontPlans: [...parentState.workfrontPlans.entries()],
      workfrontAssignments: [...parentState.workfrontAssignments],
      completedWorkfrontStages: [...parentState.completedWorkfrontStages],
      validatedWorkfrontReceipts: [...parentState.validatedWorkfrontReceipts]
        .map(([stage, raw]) => ({ stage, raw })),
      unadmittedFrontStarts: parentState.unadmittedFrontStarts,
      delegations: state.delegations
        .filter((entry) => entry.parentId === parentId)
        .map((entry) => ({ ...entry })),
    });

    return record;
  };

  const onSubagentEnd = (event = {}) => {
    const childId =
      event?.childId ?? event?.agentId ?? event?.child?.id ?? event?.id;
    const childState = childId ? state.agents.get(childId) : null;
    const childObj =
      event?.child ??
      (childId
        ? ctx?.get?.("agents")?.get?.(childId) ?? ctx?.agents?.get?.(childId)
        : null);
    const headerParentId =
      childObj?.parentId ?? childObj?.session?.header?.parentSession ?? null;
    const parentId =
      event?.parentId ??
      event?.parentAgentId ??
      event?.parent?.id ??
      childState?.parentId ??
      headerParentId ??
      "default";
    const stopReason =
      event?.stopReason ?? event?.reason ?? event?.status ?? "completed";
    const endedAt = event?.endedAt ?? Date.now();

    const activeChildren = state.activeChildIdsByParent.get(parentId);
    if (activeChildren && childId) {
      activeChildren.delete(childId);
    }

    state.activeSubagentCount = Math.max(0, state.activeSubagentCount - 1);

    for (let i = state.delegations.length - 1; i >= 0; i--) {
      const entry = state.delegations[i];
      if (
        entry.status === "running" &&
        ((event?.runId && entry.runId === event.runId) ||
          (childId && entry.childId === childId))
      ) {
        entry.endedAt = endedAt;
        entry.stopReason = stopReason;
        entry.status = event?.status ?? "completed";
        break;
      }
    }

    const parentState = state.agents.get(parentId);
    if (parentState?.agent) {
      appendSessionRecord(
        parentState.agent,
        "plugin:workflows/delegation-state",
        {
          depth: parentState.depth,
          mode: parentState.mode,
          role: parentState.role,
          hasDivisibleScope: parentState.hasDivisibleScope,
          parentId,
          workflowTaskId: parentState.workflowTaskId,
          delegationsDispatched: parentState.actualDispatchedTotal,
          actualDispatchedInStage: parentState.actualDispatchedInStage,
          maxObservedSubtreeDepth: parentState.maxObservedSubtreeDepth,
          workfrontPath: parentState.workfrontPath,
          workfrontPlanAuthority: WORKFRONT_PLAN_AUTHORITY_MARKER,
          workfrontPlans: [...parentState.workfrontPlans.entries()],
          workfrontAssignments: [...parentState.workfrontAssignments],
          completedWorkfrontStages: [
            ...parentState.completedWorkfrontStages,
          ],
          validatedWorkfrontReceipts: [
            ...parentState.validatedWorkfrontReceipts,
          ].map(([stage, raw]) => ({ stage, raw })),
          unadmittedFrontStarts: parentState.unadmittedFrontStarts,
          delegations: state.delegations
            .filter((entry) => entry.parentId === parentId)
            .map((entry) => ({ ...entry })),
        }
      );
    }
  };

  async function onAgentTurnStopping(payload = {}) {
    const agent = payload?.agent ?? null;
    const turn = payload?.turn ?? payload;
    const agentId = agent?.id ?? payload?.agentId ?? "default";

    const agentState = ensureAgentState(state, agentId, agent);
    syncAgentMetadata(agentState, agent, null, state);
    const maxDepth = resolveMaxDepth(ctx, state.config);
    agentState.maxDepth = maxDepth;

    // CRITICAL RULE 1: Never block or steer when children are still running
    if (await hasRunningChildren(ctx, state, agentId)) {
      agentState.waitingForChildren = true;
      return;
    }
    agentState.waitingForChildren = false;
    releaseUnstartedReservations(
      state,
      state.delegations.filter(
        (entry) => entry.parentId === agentId && entry.status === "reserved"
      )
    );

    let turnText = extractTurnAssistantText(turn);
    let sessionStepHadChildCreationCall = false;
    if (!turnText && typeof payload?.turn === "number") {
      const events = getSessionEvents(agent);
      const latestUserIndex = findLatestTaskUserEventIndex(events, agentState);
      const turnNumber = Number(payload.turn);
      let stoppingStep = null;
      for (let index = latestUserIndex + 1; index < events.length; index += 1) {
        const ev = events[index];
        if (Number(ev?.data?.turn) !== turnNumber) continue;
        if (ev?.type === "step/end" || ev?.type === "assistant/message") {
          const stepNum = Number(ev.data?.step);
          if (Number.isFinite(stepNum)) {
            stoppingStep = stepNum;
          }
        }
      }
      const stoppingStepKey =
        stoppingStep !== null ? `${turnNumber}:${stoppingStep}` : null;
      const stoppingTaskStepKey =
        stoppingStep !== null
          ? `${agentState.workflowTaskId ?? "task"}:${turnNumber}:${stoppingStep}`
          : null;
      syncCompletedSessionSteps(state, agent, agentState, {
        excludeTurnStep: stoppingStepKey,
        allowSessionMessageFallback: true,
      });
      if (stoppingTaskStepKey) {
        agentState.processedCompletedSteps.add(stoppingTaskStepKey);
      }
      const stepChunks = [];
      for (let index = latestUserIndex + 1; index < events.length; index += 1) {
        const ev = events[index];
        if (Number(ev?.data?.turn) !== turnNumber) continue;
        if (
          stoppingStep !== null &&
          Number(ev?.data?.step) !== stoppingStep
        ) {
          continue;
        }
        if (ev?.type === "assistant/message") {
          const msg = ev.data?.message ?? ev.data;
          const text = extractTextFromContent(msg);
          if (text) stepChunks.push(text);
          const contentBlocks = Array.isArray(msg?.content) ? msg.content : [];
          for (const block of contentBlocks) {
            if (
              (block?.type === "tool-call" || block?.type === "tool_use") &&
              isChildCreationToolCall(
                block.name,
                block.arguments ?? block.input
              )
            ) {
              sessionStepHadChildCreationCall = true;
            }
          }
        } else if (
          ev?.type === "tool/call" &&
          isChildCreationToolCall(ev.data?.name, ev.data?.arguments)
        ) {
          sessionStepHadChildCreationCall = true;
        }
      }
      turnText = stepChunks.join("\n");
    } else {
      syncCompletedSessionSteps(state, agent, agentState, {
        allowSessionMessageFallback: true,
      });
    }

    const receipts = parseTopologyReceipts(turnText);
    const currentTurnPlans = parseWorkfrontPlans(turnText);
    const responseHadChildCreationCall =
      sessionStepHadChildCreationCall ||
      agentState.responseToolCalls.some(
        (call) => call.createsChildAgents === true
      );
    let violationCode = null;
    let violationReason = null;
    let stageTransitionViolation = null;
    let workfrontPlansChanged = false;
    let currentTurnPlanRegistered = false;

    for (const plan of currentTurnPlans) {
      if (!plan.valid) {
        violationCode = "INVALID_WORKFRONT_PLAN";
        violationReason = `Workfront plan for etapa=${plan.stage} must contain unique lowercase IDs.`;
        break;
      }
      if (!isWorkfrontPlanWithinRecursiveLimit(agentState, plan, state.config)) {
        violationCode = "RECURSIVE_SUBFRONT_LIMIT_EXCEEDED";
        violationReason = `The etapa=${plan.stage} plan has ${plan.ids.length} fronts, exceeding the configured recursive limit of ${resolveMaxRecursiveSubfrontsPerStage(state.config)} for depth>=1.`;
        break;
      }
      const previousPlan = agentState.workfrontPlans.get(plan.stage);
      if (
        (agentState.depth === 0 && responseHadChildCreationCall) &&
        (!previousPlan ||
          plan.ids.some((id) => !previousPlan.ids.includes(id)))
      ) {
        violationCode = "WORKFRONT_PLAN_AND_CREATION_SAME_RESPONSE";
        violationReason =
          `The etapa=${plan.stage} plan was not registered because this completed assistant response also contained a child-creation call. Emit the valid workfront plan in a separate response with no child-creation calls, let it complete, then dispatch in a later response.`;
        continue;
      }
      const knownStages = [...agentState.workfrontPlans.keys()];
      const canCloseEarlierStageInThisResponse = (stage) => {
        const stagePlan = agentState.workfrontPlans.get(stage);
        if (!stagePlan?.valid) return false;
        const matchingReceipt = receipts.find((r) => r.etapa === stage);
        if (
          !matchingReceipt ||
          !isReceiptValidForStage(state, agentState, matchingReceipt)
        ) {
          return false;
        }
        return (
          stagePlan.ids.every((id) => matchingReceipt.frentes.includes(id)) &&
          matchingReceipt.frentes.every((id) => stagePlan.ids.includes(id))
        );
      };
      const earlierOpenStage = knownStages
        .filter(
          (stage) =>
            stage < plan.stage &&
            !agentState.completedWorkfrontStages.has(stage) &&
            !canCloseEarlierStageInThisResponse(stage)
        )
        .sort((left, right) => left - right)[0];
      const highestKnownStage = Math.max(0, ...knownStages);
      const missingNextStage =
        agentState.depth === 0 &&
        !previousPlan &&
        plan.stage > highestKnownStage + 1
          ? highestKnownStage + 1
          : null;
      if (earlierOpenStage !== undefined || missingNextStage !== null) {
        stageTransitionViolation ??= {
          code: "WORKFRONT_STAGE_ORDER_REQUIRED",
          reason:
            earlierOpenStage !== undefined
              ? `The etapa=${plan.stage} plan was not registered because etapa=${earlierOpenStage} has no previously validated topology receipt. Complete that stage in a response first, then declare the later-stage plan in a subsequent response.`
              : `The etapa=${plan.stage} plan was not registered because the required etapa=${missingNextStage} is missing. Complete stages in order and validate the previous topology receipt before advancing.`,
        };
        continue;
      }
      if (
        previousPlan &&
        previousPlan.ids.some((id) => !plan.ids.includes(id))
      ) {
        violationCode = "WORKFRONT_PLAN_SHRANK";
        violationReason = `Workfront plan for etapa=${plan.stage} cannot drop previously declared IDs.`;
        break;
      }
      if (previousPlan) {
        plan.ids = [...new Set([...previousPlan.ids, ...plan.ids])];
      }
      if (!isWorkfrontPlanWithinRecursiveLimit(agentState, plan, state.config)) {
        violationCode = "RECURSIVE_SUBFRONT_LIMIT_EXCEEDED";
        violationReason = `The etapa=${plan.stage} plan has ${plan.ids.length} fronts, exceeding the configured recursive limit of ${resolveMaxRecursiveSubfrontsPerStage(state.config)} for depth>=1.`;
        break;
      }
      const planChanged =
        !previousPlan ||
        previousPlan.stage !== plan.stage ||
        previousPlan.ids.length !== plan.ids.length ||
        previousPlan.ids.some((id, index) => id !== plan.ids[index]);
      if (planChanged) {
        workfrontPlansChanged = true;
      }
      agentState.workfrontPlans.set(plan.stage, plan);
      agentState.latestWorkfrontPlan = plan;
      if (planChanged) currentTurnPlanRegistered = true;
    }

    if (workfrontPlansChanged) {
      // Persist registered plans for session resume. Depth=0 still requires a
      // plan-only response; recursive agents may register an inline plan at admission.
      appendSessionRecord(agent, "plugin:workflows/delegation-state", {
        depth: agentState.depth,
        mode: agentState.mode,
        role: agentState.role,
        hasDivisibleScope: agentState.hasDivisibleScope,
        parentId: agentState.parentId,
        workflowTaskId: agentState.workflowTaskId,
        delegationsDispatched: agentState.actualDispatchedTotal,
        actualDispatchedInStage: agentState.actualDispatchedInStage,
        maxObservedSubtreeDepth: agentState.maxObservedSubtreeDepth,
        workfrontPath: agentState.workfrontPath,
        workfrontPlanAuthority: WORKFRONT_PLAN_AUTHORITY_MARKER,
        workfrontPlans: [...agentState.workfrontPlans.entries()],
        workfrontAssignments: [...agentState.workfrontAssignments],
        completedWorkfrontStages: [
          ...agentState.completedWorkfrontStages,
        ],
        validatedWorkfrontReceipts: [
          ...agentState.validatedWorkfrontReceipts,
        ].map(([stage, raw]) => ({ stage, raw })),
        unadmittedFrontStarts: agentState.unadmittedFrontStarts,
        delegations: state.delegations
          .filter((entry) => entry.parentId === agentId)
          .map((entry) => ({ ...entry })),
      });
    }

    if (receipts.length > 0) {
      agentState.receipts.push(...receipts);
    }

    const actualDispatched = agentState.actualDispatchedTotal;
    const maxCorrections = state.config.maxCorrectionsPerTurn ?? 2;
    const forbiddenMultiFrontReceipt = receipts.find((receipt) =>
      isForbiddenMultiFrontClose(agentState, receipt, maxDepth)
    );
    if (forbiddenMultiFrontReceipt) {
      violationCode = "MULTI_FRONT_DELEGATION_REQUIRED";
      violationReason =
        "A depth=" +
        agentState.depth +
        " " +
        agentState.role +
        " with a multi-file or multi-deliverable scope cannot close with despachados=0 and motivo=unica. Declare 2–4 independent subfronts in `workfronts etapa=<1-6> ids=<a,b>` in a response without child-creation calls, then dispatch depth=" +
        (agentState.depth + 1) +
        " subagents in the next response.";
    }

    // 1. Check for fabricated `despachados` in any emitted `topologia` receipt
    for (const receipt of receipts) {
      if (receipt.despachados > actualDispatched) {
        violationCode = "FABRICATED_RECEIPT_DESPACHADOS";
        violationReason = `Receipt claims despachados=${receipt.despachados} in etapa=${receipt.etapa}, but runtime subagent/start recorded only ${actualDispatched} actual delegation(s).`;
        break;
      }
    }

    // 2. Check for a fabricated `profundidade` in any emitted `topologia` receipt
    if (!violationCode) {
      const maxObservedDepth = Math.max(
        agentState.depth,
        agentState.maxObservedSubtreeDepth
      );
      for (const receipt of receipts) {
        if (receipt.profundidade > maxObservedDepth) {
          violationCode = "FABRICATED_RECEIPT_PROFUNDIDADE";
          violationReason = `Receipt claims profundidade=${receipt.profundidade} in etapa=${receipt.etapa}, but runtime observed max subtree depth ${maxObservedDepth}.`;
          break;
        }
      }
    }

    // 3. Check for invalid closed-set reason in `nao_divididas`
    if (!violationCode) {
      for (const receipt of receipts) {
        if (!receipt.validReasons) {
          violationCode = "INVALID_NAO_DIVIDIDAS_REASON";
          violationReason = `Receipt has invalid nao_divididas="${receipt.naoDivididas}" (invalid reasons: ${receipt.invalidReasons.join(", ")}). Allowed closed set: ${CLOSED_SET_REASONS.join(", ")}.`;
          break;
        }
      }
    }

    if (!violationCode) {
      for (const receipt of receipts) {
        if (
          !receipt.validStage ||
          !receipt.validDepth ||
          !receipt.validFrentes ||
          !receipt.validParallelism ||
          !receipt.validClosedFrontEntries
        ) {
          violationCode = "INVALID_TOPOLOGY_RECEIPT";
          violationReason = `Etapa=${receipt.etapa} topology receipt is malformed and cannot close a workfront stage.`;
          break;
        }
      }
    }

    // 4. Every delegated workfront plan must be closed by a matching receipt,
    // and every receipt front must either have one admitted child or a closed
    // reason. This ties cumulative task effort to unique, task-scoped paths,
    // rather than a coordinator label, file count, or concurrency setting.
    if (!violationCode && agentState.isWorkflows) {
      if (agentState.unadmittedFrontStarts > 0) {
        violationCode = "WORKFRONT_ADMISSION_REQUIRED";
        violationReason = `Runtime observed ${agentState.unadmittedFrontStarts} subagent start(s) without an admitted unique front. Resume through the workfront plan or reuse its existing agent/context.`;
      }

      const closedStages = [];
      for (const receipt of receipts) {
        const plan = agentState.workfrontPlans.get(receipt.etapa);
        if (
          plan?.valid &&
          !isWorkfrontPlanWithinRecursiveLimit(agentState, plan, state.config)
        ) {
          violationCode = "RECURSIVE_SUBFRONT_LIMIT_EXCEEDED";
          violationReason = `The etapa=${receipt.etapa} plan has ${plan.ids.length} fronts, exceeding the configured recursive limit of ${resolveMaxRecursiveSubfrontsPerStage(state.config)} for depth>=1.`;
          break;
        }
        if (!plan?.valid) {
          if (
            agentState.role === "principal" ||
            agentState.role === "coordinator" ||
            agentState.role === "reviewer"
          ) {
            violationCode = "WORKFRONT_RECEIPT_MISMATCH";
            violationReason = `Etapa=${receipt.etapa} has no previously registered workfront plan and cannot be closed by a topology receipt.`;
            break;
          }
          // Executors receive an already-authorized front from their parent.
          // Their local receipt cannot authorize children or close the parent's
          // stage, so do not require a second local plan for terminal work.
          continue;
        }
        const stageStarts = state.delegations.filter(
          (entry) =>
            entry.parentId === agentId &&
            entry.taskId === agentState.workflowTaskId &&
            entry.planStage === receipt.etapa &&
            entry.status !== "reserved" &&
            entry.status !== "aborted"
        );
        const bypassedStarts = stageStarts.filter(
          (entry) => entry.admission === "bypassed"
        );
        const assignedFronts = new Set(
          stageStarts
            .filter(
              (entry) =>
                entry.admission === "workfront" && entry.frontId
            )
            .map((entry) => entry.frontId)
        );
        const closedFronts = new Set(
          receipt.entries.map((entry) => entry.frente).filter(Boolean)
        );
        const orphanAssignedFronts = [...assignedFronts].filter(
          (frontId) => !receipt.frentes.includes(frontId)
        );
        const assignedAndClosedFronts = [...assignedFronts].filter((frontId) =>
          closedFronts.has(frontId)
        );
        const unresolvedFronts = receipt.frentes.filter(
          (frontId) =>
            !assignedFronts.has(frontId) && !closedFronts.has(frontId)
        );
        const missingPlanFronts = (plan?.ids ?? []).filter(
          (frontId) => !receipt.frentes.includes(frontId)
        );
        const unplannedReceiptFronts = receipt.frentes.filter(
          (frontId) => !plan.ids.includes(frontId)
        );

        if (missingPlanFronts.length > 0) {
          violationCode = "WORKFRONT_RECEIPT_MISMATCH";
          violationReason = `Etapa=${receipt.etapa} receipt omits planned workfronts: ${missingPlanFronts.join(", ")}.`;
          break;
        }
        if (unplannedReceiptFronts.length > 0) {
          violationCode = "WORKFRONT_RECEIPT_MISMATCH";
          violationReason = `Etapa=${receipt.etapa} receipt includes unauthorized workfronts: ${unplannedReceiptFronts.join(", ")}.`;
          break;
        }
        if (
          receipt.entries.some((entry) => entry.motivo === "unica") &&
          (plan?.ids.length > 1 || receipt.frentes.length > 1)
        ) {
          violationCode = "INVALID_NAO_DIVIDIDAS_REASON";
          violationReason = `Etapa=${receipt.etapa} cannot close multiple planned fronts with motivo=unica; close each front with its actual dependency, sequencing, capacity, depth, or instruction reason.`;
          break;
        }
        if (orphanAssignedFronts.length > 0 || assignedAndClosedFronts.length > 0) {
          violationCode = "WORKFRONT_RECEIPT_MISMATCH";
          violationReason = `Etapa=${receipt.etapa} receipt conflicts with admitted starts: omitted=${orphanAssignedFronts.join(",") || "none"}, both_started_and_closed=${assignedAndClosedFronts.join(",") || "none"}.`;
          break;
        }
        if (bypassedStarts.length > 0) {
          violationCode = "WORKFRONT_ADMISSION_REQUIRED";
          violationReason = `Etapa=${receipt.etapa} contains ${bypassedStarts.length} child start(s) that bypassed workfront admission.`;
          break;
        }
        if (receipt.despachados !== stageStarts.length) {
          violationCode = "WORKFRONT_START_COUNT_MISMATCH";
          violationReason = `Etapa=${receipt.etapa} claims despachados=${receipt.despachados}, but runtime recorded ${stageStarts.length} successful starts for this stage.`;
          break;
        }
        if (unresolvedFronts.length > 0) {
          violationCode = "WORKFRONT_ASSIGNMENT_INCOMPLETE";
          violationReason = `Etapa=${receipt.etapa} leaves workfronts without one admitted start or a closed-set reason: ${unresolvedFronts.join(", ")}.`;
          break;
        }
        closedStages.push(receipt.etapa);
      }

      if (!violationCode && closedStages.length > 0) {
        for (const stage of closedStages) {
          agentState.completedWorkfrontStages.add(stage);
          const receipt = receipts.find((item) => item.etapa === stage);
          if (receipt) {
            agentState.validatedWorkfrontReceipts.set(stage, receipt.raw);
          }
        }
        if (
          agentState.latestWorkfrontPlan &&
          agentState.completedWorkfrontStages.has(
            agentState.latestWorkfrontPlan.stage
          )
        ) {
          agentState.latestWorkfrontPlan = null;
        }
        appendSessionRecord(
          agent,
          "plugin:workflows/delegation-state",
          {
            depth: agentState.depth,
            mode: agentState.mode,
            role: agentState.role,
            hasDivisibleScope: agentState.hasDivisibleScope,
            parentId: agentState.parentId,
            workflowTaskId: agentState.workflowTaskId,
            workfrontPath: agentState.workfrontPath,
            workfrontPlanAuthority: WORKFRONT_PLAN_AUTHORITY_MARKER,
            workfrontPlans: [...agentState.workfrontPlans.entries()],
            workfrontAssignments: [...agentState.workfrontAssignments],
            completedWorkfrontStages: [
              ...agentState.completedWorkfrontStages,
            ],
            validatedWorkfrontReceipts: [
              ...agentState.validatedWorkfrontReceipts,
            ].map(([stage, raw]) => ({ stage, raw })),
            unadmittedFrontStarts: agentState.unadmittedFrontStarts,
            delegations: state.delegations
              .filter((entry) => entry.parentId === agentId)
              .map((entry) => ({ ...entry })),
          }
        );
      }

      if (!violationCode && !stageTransitionViolation) {
        for (const [stage, plan] of agentState.workfrontPlans) {
          if (
            agentState.completedWorkfrontStages.has(stage) ||
            closedStages.includes(stage)
          ) {
            continue;
          }
          if (state.allWorkersExhausted) continue;
          violationCode = "WORKFRONT_RECEIPT_REQUIRED";
          violationReason = `Etapa=${stage} workfront plan (${plan.ids.join(", ")}) has no matching topology receipt; a delegated plan cannot be left unaccounted.`;
          break;
        }
      }
    }

    if (!violationCode && stageTransitionViolation) {
      violationCode = stageTransitionViolation.code;
      violationReason = stageTransitionViolation.reason;
    }

    const needsTopologyAssessment =
      agentState.isWorkflows &&
      Boolean(agentState.mode) &&
      agentState.mode !== "PLANNING" &&
      (agentState.role === "principal" ||
        agentState.role === "coordinator" ||
        agentState.role === "reviewer");
    const registeredWorkfrontPlans = [...agentState.workfrontPlans.values()];
    const hasPairedAssessment = registeredWorkfrontPlans.some(
      (plan) =>
        plan.valid &&
        (agentState.completedWorkfrontStages.has(plan.stage) ||
          receipts.some(
            (receipt) =>
              receipt.etapa === plan.stage &&
              receipt.validStage &&
              receipt.validDepth &&
              receipt.validFrentes &&
              receipt.validClosedFrontEntries &&
              receipt.validReasons
          ))
    );

    if (!violationCode && needsTopologyAssessment && !hasPairedAssessment) {
      const hasValidPlan = registeredWorkfrontPlans.some(
        (plan) => plan.valid
      );
      violationCode = hasValidPlan
        ? "WORKFRONT_RECEIPT_REQUIRED"
        : "WORKFRONT_PLAN_REQUIRED";
      violationReason =
        agentState.role === "reviewer"
          ? "An independent reviewer must assess its review scope with a matching workfront plan and topology receipt before ending the turn. Dispatch materially independent audit fronts only to read-only reviewer children when parallel value exceeds coordination cost; retain the integrated review."
          : agentState.role === "coordinator"
          ? "A coordinator must assess its assigned mission with a matching workfront plan and topology receipt before ending the turn. Dispatch each materially independent front whose parallel value exceeds coordination cost; keep a single bounded front local."
          : "The principal must assess the mission with a matching workfront plan and topology receipt before ending the turn. Assign bounded fronts directly to executors and broad missions to coordinators; a single local front requires no agent and closes with motivo=unica.";
    }

    const isPlanRegistrationContinuation =
      violationCode === "WORKFRONT_RECEIPT_REQUIRED" &&
      currentTurnPlanRegistered &&
      currentTurnPlans.some((plan) => plan.valid) &&
      receipts.length === 0;
    if (isPlanRegistrationContinuation) {
      violationReason +=
        " The plan from this completed assistant response is now registered. Continue in a later assistant response by dispatching worthwhile listed fronts, then emit a truthful matching topology receipt.";
    }

    if (!violationCode) {
      return;
    }

    if (
      isPlanRegistrationContinuation ||
      agentState.correctionCount < maxCorrections
    ) {
      if (!isPlanRegistrationContinuation) {
        agentState.correctionCount += 1;
      }
      agentState._steeredPending = true;

      const steerMessage = `[DSH Delegation Enforcement] Violation (${violationCode}): ${violationReason} Retry ${agentState.correctionCount}/${maxCorrections}: Comply with Workflows delegation policy by dispatching eligible subagents or correcting your topologia receipt.`;

      const steerRecord = {
        agentId,
        turnIndex: agentState.turnIndex,
        correctionCount: agentState.correctionCount,
        reason: violationReason,
        code: violationCode,
        timestamp: Date.now(),
        message: steerMessage,
      };
      state.steers.push(steerRecord);

      appendSessionRecord(
        agent,
        "plugin:workflows/delegation-enforcement",
        {
          kind: "steer",
          ...steerRecord,
          depth: agentState.depth,
          mode: agentState.mode,
          delegationsDispatched: actualDispatched,
        }
      );

      if (typeof agent?.steer === "function") {
        await agent.steer({
          id: newInjectedMessageId(),
          role: "user",
          content: [{ type: "text", text: steerMessage }],
          source: {
            kind: "delegation-enforcement",
            form: "correction",
            code: violationCode,
            retry: agentState.correctionCount,
          },
        });
      }
    } else {
      const blockerRecord = {
        agentId,
        turnIndex: agentState.turnIndex,
        code: "POLICY_VIOLATION_MAX_RETRIES",
        violationCode,
        reason: `Exceeded maxCorrectionsPerTurn (${maxCorrections}) for ${violationCode}: ${violationReason}`,
        timestamp: Date.now(),
        details: {
          originalCode: violationCode,
          originalReason: violationReason,
          correctionCount: agentState.correctionCount,
          maxCorrectionsPerTurn: maxCorrections,
          actualDispatched,
          depth: agentState.depth,
          mode: agentState.mode,
        },
      };
      state.violations.push(blockerRecord);

      appendSessionRecord(
        agent,
        "plugin:workflows/delegation-enforcement",
        {
          kind: "violation",
          ...blockerRecord,
        }
      );
    }
  }

  const onAgentRequest = async (payload = {}, next) => {
    const resolved =
      typeof next === "function" ? (await next()) ?? {} : payload?.config ?? {};
    const agent = payload?.agent ?? null;
    const agentId = agent?.id ?? payload?.agentId ?? "default";
    const agentState = ensureAgentState(state, agentId, agent);
    syncAgentMetadata(agentState, agent, null, state);

    if (effectiveAgentDepth(agent, agentState) === 0) {
      const provider = resolved?.provider ?? agent?.options?.provider;
      const model = resolved?.model ?? agent?.options?.model;
      if (provider && model) {
        const reasoningEffort =
          resolved?.reasoningEffort ?? agent?.options?.reasoningEffort;
        const route = {
          provider,
          model,
          ...(reasoningEffort ? { reasoningEffort } : {}),
        };
        agentState.brainRoute = route;
        state.rootBrainRoute = route;
      }
      return resolved;
    }

    // Route selection only; the agent's coordination role is decided elsewhere.
    const isWorker = shouldUseWorkerPool(
      effectiveAgentDepth(agent, agentState)
    );

    if (!isWorker) {
      // Defensive fallback only: depth=0 returned above and every child agent
      // resolves to depth>=1, so no agent reaches this branch in practice.
      return resolved;
    }

    const parentId =
      agentState.parentId ??
      agent?.parentId ??
      agent?.session?.header?.parentSession ??
      null;
    const parentState = parentId ? state.agents.get(parentId) : null;
    const isSeededFork = Boolean(agent?.session?.header?.isSeeded);
    const route =
      isSeededFork &&
      parentState &&
      parentState.depth >= 1 &&
      parentState.currentProvider &&
      !agentState.failedProvidersInStep?.has(parentState.currentProvider)
        ? resolveWorkerRouteForChild(state, parentState, "subagent_fork", {
            excludeProviders: agentState.failedProvidersInStep,
          })
        : selectWorkerRoute(state, {
            excludeProviders: agentState.failedProvidersInStep,
          });
    if (!route) {
      state.allWorkersExhausted = true;
      state.exhaustedReason = WORKER_EXHAUSTED_MESSAGE;
      await interruptActiveSubagents(ctx, state, agent);
      await steerRootOnExhaustion(ctx, state, WORKER_EXHAUSTED_MESSAGE, agent);
      const error = new Error(WORKER_EXHAUSTED_MESSAGE);
      error.code = "ALL_WORKER_PROVIDERS_EXHAUSTED";
      throw error;
    }

    if (state.allWorkersExhausted) {
      state.allWorkersExhausted = false;
      state.exhaustedReason = null;
      clearExhaustionSteerFlags(state);
    }
    agentState.currentProvider = route.provider;
    agentState.currentModel = route.model;
    agentState.currentReasoningEffort = route.reasoningEffort;

    return {
      ...resolved,
      provider: route.provider,
      model: route.model,
      reasoningEffort: route.reasoningEffort,
    };
  };

  const onAgentRequestError = async (payload = {}, next) => {
    const delegate = () =>
      typeof next === "function" ? next() : undefined;

    if (payload?.signal?.aborted) {
      return await delegate();
    }

    const agent = payload?.agent ?? null;
    const agentId = agent?.id ?? payload?.agentId ?? "default";
    const agentState = ensureAgentState(state, agentId, agent);
    syncAgentMetadata(agentState, agent, null, state);

    const isWorker = shouldUseWorkerPool(
      effectiveAgentDepth(agent, agentState)
    );
    if (!isWorker) {
      return await delegate();
    }

    const failedProvider =
      payload?.provider ??
      agentState.currentProvider ??
      state.config?.workerProviders?.[0]?.provider ??
      null;
    if (!(agentState.failedProvidersInStep instanceof Set)) {
      agentState.failedProvidersInStep = new Set();
    }
    if (!(agentState.transientRetriedProvidersInStep instanceof Set)) {
      agentState.transientRetriedProvidersInStep = new Set();
    }
    if (failedProvider) {
      agentState.failedProvidersInStep.add(failedProvider);
    }

    const failureMessage =
      payload?.failure?.message ??
      String(payload?.failure ?? "unknown error");
    // A context-window overflow is NOT a provider failure: the route and the
    // account are fine and only the request is too large. Leave recovery to
    // DSH's compaction layer (it summarizes and retries) and keep the pool
    // untouched, so one oversized turn cannot cool the single worker route and
    // falsely report ALL_WORKER_PROVIDERS_EXHAUSTED.
    if (isContextWindowFailure(payload?.failure, failureMessage)) {
      if (!Array.isArray(state.contextWindowFailures)) {
        state.contextWindowFailures = [];
      }
      state.contextWindowFailures.push({
        agentId,
        depth: agentState.depth,
        code: payload?.failure?.code ?? "CONTEXT_WINDOW_EXCEEDED",
        message: failureMessage,
        timestamp: Date.now(),
      });
      agentState.failedProvidersInStep.delete(failedProvider);
      return await delegate();
    }

    const isConcurrencyRefusal =
      CONCURRENCY_LIMIT_MESSAGE_RE.test(failureMessage) ||
      String(payload?.failure?.code ?? "").toLowerCase() ===
        "tier_limit_exceeded";
    const configuredCooldownMs = state.config?.hasExplicitProviderCooldownMs
      ? state.config?.providerCooldownMs
      : undefined;
    const cooldownMs = resolveProviderCooldownMs(
      payload?.failure,
      failureMessage,
      configuredCooldownMs
    );
    const health = failedProvider
      ? state.providerHealth instanceof Map
        ? state.providerHealth.get(failedProvider)
        : null
      : null;

    const nextRoute = selectWorkerRoute(state, {
      excludeProviders: agentState.failedProvidersInStep,
    });

    if (health) {
      health.failures = (health.failures ?? 0) + 1;
      health.lastError = failureMessage;
      if (isConcurrencyRefusal && nextRoute) {
        health.status = "available";
        health.cooldownUntil = 0;
      } else {
        health.status = "cooldown";
        health.cooldownUntil = Date.now() + cooldownMs;
      }
    }

    if (nextRoute) {
      state.rotations.push({
        agentId,
        depth: agentState.depth,
        turn: payload?.turn ?? agentState.turnIndex,
        step: payload?.step ?? 0,
        fromProvider: failedProvider,
        toProvider: nextRoute.provider,
        model: nextRoute.model,
        reasoningEffort: nextRoute.reasoningEffort,
        code: payload?.failure?.code ?? "ERROR",
        reason: health?.lastError ?? failureMessage,
        timestamp: Date.now(),
      });
      agentState.currentProvider = nextRoute.provider;
      agentState.currentModel = nextRoute.model;
      agentState.currentReasoningEffort = nextRoute.reasoningEffort;
      // Retry the same step immediately; agent/request then routes it to nextRoute.
      return { kind: "retry" };
    }

    // If the last available provider hit a transient server/timeout/capacity blip,
    // retry it once in-step before declaring all worker providers exhausted.
    if (
      failedProvider &&
      isTransientProviderFailure(payload?.failure, failureMessage) &&
      !agentState.transientRetriedProvidersInStep.has(failedProvider)
    ) {
      agentState.transientRetriedProvidersInStep.add(failedProvider);
      agentState.failedProvidersInStep.delete(failedProvider);
      if (health) {
        health.status = "available";
        health.cooldownUntil = 0;
      }
      const inPlaceRetryRoute = selectWorkerRoute(state, {
        excludeProviders: agentState.failedProvidersInStep,
      });
      if (inPlaceRetryRoute) {
        agentState.currentProvider = inPlaceRetryRoute.provider;
        agentState.currentModel = inPlaceRetryRoute.model;
        agentState.currentReasoningEffort = inPlaceRetryRoute.reasoningEffort;
        return { kind: "retry" };
      }
    }

    state.allWorkersExhausted = true;
    state.exhaustedReason = WORKER_EXHAUSTED_MESSAGE;
    await interruptActiveSubagents(ctx, state, agent);
    await steerRootOnExhaustion(ctx, state, WORKER_EXHAUSTED_MESSAGE, agent);
    return undefined;
  };

  state.handlers = {
    "agent/created": onAgentCreated,
    "agent/pre-step": onAgentPreStep,
    "tools/pre-execute": onToolsPreExecute,
    "agent/request": onAgentRequest,
    "agent/request-error": onAgentRequestError,
    "subagent/start": onSubagentStart,
    "subagent/end": onSubagentEnd,
    "agent/turn-stopping": onAgentTurnStopping,
  };

  if (typeof ctx?.on === "function") {
    ctx.on("agent/created", onAgentCreated);
    ctx.on("agent/pre-step", onAgentPreStep);
    ctx.on("tools/pre-execute", onToolsPreExecute);
    ctx.on("agent/request", onAgentRequest);
    ctx.on("agent/request-error", onAgentRequestError, { prepend: true });
    ctx.on("subagent/start", onSubagentStart);
    ctx.on("subagent/end", onSubagentEnd);
    ctx.on("agent/turn-stopping", onAgentTurnStopping);
  }

  return state;
}

export default {
  name,
  CLOSED_SET_REASONS,
  WORKFLOWS_MODES,
  RULE_FILE_BASENAMES,
  DEFAULT_WORKER_PROVIDERS,
  DEFAULT_TRANSIENT_PROVIDER_COOLDOWN_MS,
  resolveRulesRoot,
  buildRecursiveDivisionDirective,
  shouldUseWorkerPool,
  selectWorkerRoute,
  isTransientProviderFailure,
  resolveProviderCooldownMs,
  isRuleFilePath,
  isContextWindowFailure,
  CONTEXT_WINDOW_ERROR_CODES,
  stripNonExecutableJs,
  inspectWorkflow,
  parseTopologyReceipts,
  detectWorkflowsContext,
  getEnforcementState,
  apply,
};
