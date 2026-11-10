import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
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
  "BUG.INV",
  "RESEARCH",
]);

const WORKFLOWS_MODE_ALTERNATION = WORKFLOWS_MODES.map((mode) =>
  mode.replace(/[.*+?^${}()|[\\]\\]/g, "\\$&")
).join("|");

function normalizeAgentMode(mode) {
  if (typeof mode !== "string") return null;
  const normalized = mode.toUpperCase();
  return normalized === "DEBUG" ? "BUG.INV" : normalized;
}

function applyAgentMode(agentState, mode) {
  if (!agentState) return null;
  const normalized = normalizeAgentMode(mode);
  const sealedMode = normalizeAgentMode(agentState.modeSeal);
  if (!WORKFLOWS_MODES.includes(normalized)) {
    if (!WORKFLOWS_MODES.includes(sealedMode)) return null;
    if (agentState.mode !== sealedMode) agentState.bugInvReproPath = null;
    agentState.mode = sealedMode;
    return sealedMode;
  }
  const effectiveMode = WORKFLOWS_MODES.includes(sealedMode)
    ? sealedMode
    : normalized;
  if (agentState.mode !== effectiveMode) agentState.bugInvReproPath = null;
  agentState.mode = effectiveMode;
  return effectiveMode;
}

function sealAgentModeFromParent(state, agentState, agentObj = null) {
  if (!state || !agentState) return null;
  const parentId =
    agentState.parentId ??
    agentObj?.session?.header?.parentId ??
    agentObj?.session?.header?.parentSession ??
    agentObj?.parentId ??
    agentObj?.parentSessionId ??
    agentObj?.options?.parentSessionId ??
    state.delegations.findLast(
      (entry) =>
        entry.childId === agentState.agentId && entry.status !== "aborted"
    )?.parentId ??
    null;
  if (!parentId) return null;
  agentState.parentId = String(parentId);
  const parentState = state.agents.get(String(parentId));
  const parentObject = parentState?.agent;
  const parentMode = normalizeAgentMode(parentState?.mode ?? parentObject?.mode);
  if (!isReadOnlyMode(parentMode)) return null;
  agentState.modeSeal = parentMode;
  return applyAgentMode(agentState, agentState.modeSeal);
}

function isReadOnlyMode(mode) {
  return mode === "PLANNING" || mode === "RESEARCH" || mode === "BUG.INV";
}

function normalizeBugInvPath(value) {
  const path = String(value ?? "")
    .trim()
    .replace(/\\/g, "/");
  if (!path || /^(?:[A-Za-z]:|\/|\/\/|~(?:\/|$))/.test(path)) return "";
  const segments = path.replace(/^(?:\.\/)+/, "").split("/");
  if (segments.some((segment) => segment === "..")) return "";
  return segments.filter((segment) => segment && segment !== ".").join("/");
}

function isReproTestPath(path) {
  const normalized = normalizeBugInvPath(path);
  if (!normalized) return false;
  const segments = normalized.split("/");
  const filename = segments.at(-1);
  const testDirectory = /^(?:tests?|__tests__|specs?|e2e)$/i;
  const testFilename = /^(?:.+\.(?:test|spec)\..+|test_.+\..+|.+_test\..+)$/i;
  const extension = filename?.split(".").at(-1)?.toLowerCase();
  const allowedExtensions = new Set([
    "js", "mjs", "cjs", "jsx", "ts", "mts", "cts", "tsx", "py", "rb",
    "php", "go", "java", "cs", "kt", "kts", "swift", "scala", "rs",
    "ex", "exs", "dart", "lua", "pl", "r",
  ]);
  // A reproduction test must not live in a hidden or VCS metadata directory:
  // .git/tests/... would otherwise satisfy the test-path shape while changing
  // Git state.
  if (segments.some((segment) => segment.startsWith("."))) return false;
  return (
    testFilename.test(filename) &&
    allowedExtensions.has(extension) &&
    segments.some((segment) => testDirectory.test(segment))
  );
}

const BUG_INV_SHELL_TEST_COMMANDS = Object.freeze([
  "npm test", "npm run test", "pnpm test", "pnpm run test", "yarn test",
  "npx jest", "npx vitest run", "npx playwright test", "pytest",
  "python -m pytest", "go test ./...", "cargo test", "dotnet test",
  "mvn test", "gradle test",
]);

function bugInvShellCommandAllowed(args) {
  const command = String(args?.command ?? args?.cmd ?? "").trim();
  if (!command || /[()$`;&|><'"\r\n]/.test(command)) return false;
  const nodeTest = /^node --test ([^\s]+)$/i.exec(command);
  if (nodeTest) {
    // The single argument must be a path, never a Node option: an option such
    // as --import=... can preload code before test discovery and write outside
    // the allowed reproduction file.
    if (nodeTest[1].startsWith("-")) return false;
    return isReproTestPath(nodeTest[1]);
  }
  const normalized = command.toLowerCase();
  return BUG_INV_SHELL_TEST_COMMANDS.some(
    (prefix) => normalized === prefix.toLowerCase()
  );
}

export const WORKFLOWS_AGENT_ROLES = Object.freeze([
  "principal",
  "coordinator",
  "executor",
  "reviewer",
]);

export const ABSOLUTE_MAX_ACTIVE_SUBAGENTS = 999;
export const ABSOLUTE_MAX_DEPTH = 2;
export const MAX_RECURSIVE_SUBFRONTS_PER_STAGE = 3;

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
// A definitive failure rotates at most this many times inside one step. A dead
// credential whose route cannot be swapped (the core fixes the route while
// preparing the step) would otherwise retry the same failing call forever.
const MAX_ROTATIONS_PER_STEP = 3;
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
  // The E2E host contract reports an exhausted worker quota under this code.
  "QUOTA_EXHAUSTED",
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
  // A hard provider code outranks any context-length wording in the message: a
  // dead credential or an exhausted quota that happens to mention "maximum
  // context length" must still cool the route instead of being swallowed by the
  // compaction-recovery branch.
  if (code && HARD_PROVIDER_ERROR_CODES.has(code)) {
    return false;
  }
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
  /\btier_limit_exceeded\b|\bconcurrency[_\s]+limit[_\s]+exceeded\b|\bmembership\s+concurrency\s+limit\b|\btoo[_\s]+many[_\s]+concurrent\b|\bhit your [^.]*\bconcurrency\b[^.]*\blimit\b/i;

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

/**
 * Consecutive retryable failures that the plugin tolerates in one conversation
 * before it stops the tree as a safety net. Retryable failures (transport,
 * server, timeout, rate limit) belong to the native retry layer, so the plugin
 * must never declare exhaustion on the first blip: this limit only exists so a
 * permanently broken provider cannot retry forever, and the notice always says
 * how many attempts failed and names the cause.
 */
export const DEFAULT_MAX_CONSECUTIVE_PROVIDER_FAILURES = 6;

/** How long a concurrency refusal waits when the upstream gives no window. */
const DEFAULT_CONCURRENCY_WAIT_MS = 15_000;

/** Provider telemetry is diagnostic, never an audit log: newest entries win. */
const MAX_PROVIDER_TELEMETRY = 200;

const BILLING_FAILURE_CODES = new Set([
  "INSUFFICIENT_BALANCE",
  "INSUFFICIENT_FUNDS",
  "PAYMENT_REQUIRED",
  "CREDIT_EXHAUSTED",
  "BILLING_HARD_LIMIT",
]);

const QUOTA_FAILURE_CODES = new Set([
  "QUOTA_EXCEEDED",
  "QUOTA_EXHAUSTED",
  "INSUFFICIENT_QUOTA",
  "USAGE_LIMIT_EXCEEDED",
]);

const CREDENTIAL_FAILURE_CODES = new Set([
  "AUTH",
  "AUTHENTICATION",
  "INVALID_CREDENTIAL",
  "INVALID_API_KEY",
  "UNAUTHORIZED",
  "PERMISSION_DENIED",
]);

// Status-shaped 402, never an incidental number such as "402 lines".
const BILLING_STATUS_SHAPED_RE =
  /^(?:HTTP\s*)?402\b\s*[:{]|\bHTTP\s+402\b|\b(?:status|code|error)[\s:="']*402\b/i;
const BILLING_FAILURE_MESSAGE_RE =
  /insufficient[_\s-]*balance|insufficient funds|payment required|no credit|credit balance|wallet[^.]{0,30}(?:empty|no balance)|saldo/i;
// A textual quota claim needs a plan/usage/quota token: "hit your rate limit" or
// "hit your concurrency limit" must never be read as an exhausted plan quota.
const QUOTA_FAILURE_MESSAGE_RE =
  /quota\s*(?:exceeded|exhausted|reached)|out of quota|insufficient quota|(?:exceeded|reached) your (?:current\s+)?quota|quota has been exceeded|usage limit|hit your [^.]*\b(?:usage|plan|quota)\b[^.]*\blimit\b|plan\s+(?:quota|limit)|monthly limit/i;
// A status-shaped 401 only ("401: ...", "HTTP 401", "status=401"), never a bare
// number that can appear in a retry hint such as "retry after 401ms".
const CREDENTIAL_STATUS_SHAPED_RE =
  /^(?:HTTP\s*)?401\b\s*[:{]|\bHTTP\s+401\b|\bstatus[\s:="']*401\b|\bcode[\s:="']*401\b/i;
// "credential" counts only with an invalid/expired-style context: a message such
// as "credential refresh failed: timeout" is a timeout, not a dead credential.
const CREDENTIAL_FAILURE_MESSAGE_RE =
  /invalid\s+(?:api\s*)?key|unauthorized|api key\s+(?:expired|invalid)|(?:invalid|expired|rejected|missing|revoked|dead)\s+credential|credential[^.]{0,30}\b(?:invalid|expired|rejected|missing|revoked|dead)\b|sign in|not logged in/i;
// A real model-family block needs BOTH a family token and a temporary/blocked
// context: "unsupported model family" is a permanent complaint, not a window.
const FAMILY_TOKEN_MESSAGE_RE = /model family/i;
const FAMILY_BLOCK_MESSAGE_RE =
  /temporarily\s+(?:blocked|unavailable|unreachable)|accounts are temporarily/i;
const RATE_LIMIT_MESSAGE_RE =
  /rate limit|429|too many requests|ttft_admission_refused|at capacity/i;
// A per-minute/per-hour window is capacity, not an exhausted plan quota.
const PER_INTERVAL_LIMIT_RE =
  /per\s+minute|\/\s*(?:min|minute)\b|per\s+hour|\/\s*(?:h|hour)\b/i;
const PLAN_QUOTA_TOKEN_RE = /\bquotas?\b|\bplan\b|monthly|\bbilling\b/i;
const TIMEOUT_MESSAGE_RE = /timeout|timed out|deadline exceeded|ETIMEDOUT/i;
const TRANSPORT_MESSAGE_RE =
  /fetch failed|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|socket hang up|network|EPIPE|UND_ERR/i;
const ISO_RESET_MESSAGE_RE =
  /resets?\s*(?:at\s+)?(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))/i;
const TRY_AGAIN_IN_MESSAGE_RE =
  /try again in\s+(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|seconds?|secs?|m|minutes?|mins?|h|hours?|hrs?)/i;
const CONCURRENCY_PAIR_RE = /(\d+)\s*\/\s*(\d+)/;

const DEFINITIVE_FAILURE_CAUSES = new Set(["quota", "billing", "credential"]);

/** A temporary model-family block needs the family token AND a blocked context. */
function isFamilyUnavailabilityMessage(message) {
  return (
    FAMILY_TOKEN_MESSAGE_RE.test(message) &&
    FAMILY_BLOCK_MESSAGE_RE.test(message)
  );
}

/**
 * A per-minute/per-hour limit without any plan/quota/monthly token is capacity,
 * not a plan quota: such a message must never be reported as an exhausted plan.
 */
function isPerIntervalLimitMessage(message) {
  return (
    PER_INTERVAL_LIMIT_RE.test(message) &&
    !PLAN_QUOTA_TOKEN_RE.test(message)
  );
}

/** Unwraps the `{failure: {...}}` envelope the host may put around a failure. */
function unwrapProviderFailure(failure) {
  return failure &&
    typeof failure === "object" &&
    "failure" in failure &&
    failure.failure !== undefined
    ? failure.failure
    : failure;
}

function providerFailureMessageOf(failure, failureMessage = "") {
  const actualFailure = unwrapProviderFailure(failure);
  if (typeof failureMessage === "string" && failureMessage.length > 0) {
    return failureMessage;
  }
  if (typeof actualFailure?.message === "string") return actualFailure.message;
  if (typeof failure?.message === "string") return failure.message;
  return typeof actualFailure === "string" ? actualFailure : "";
}

function providerFailureCodeOf(failure) {
  const actualFailure = unwrapProviderFailure(failure);
  return typeof actualFailure?.code === "string"
    ? actualFailure.code.trim().toUpperCase()
    : "";
}

/**
 * Converts a provider failure into ONE honest cause plus the facts the caller
 * needs to decide: definitive failures (quota, billing, credential) end the
 * attempt loop, everything else is retryable and belongs to the native retry
 * layer, except a context-window overflow which is a request-size problem.
 *
 * `retryAfterMs` and `resetAt` are always parsed, never invented: an explicit
 * numeric field wins, then an ISO reset instant, then a retry/again-in hint.
 */
export function classifyProviderFailure(failure, failureMessage = "") {
  const code = providerFailureCodeOf(failure);
  const message = providerFailureMessageOf(failure, failureMessage);
  const actualFailure = unwrapProviderFailure(failure);

  let cause = "unknown";
  // A per-minute/per-hour window without a plan/quota token is capacity, so a
  // textual "usage limit" of that shape never counts as a plan quota.
  const perIntervalLimit = isPerIntervalLimitMessage(message);
  if (
    BILLING_FAILURE_CODES.has(code) ||
    BILLING_FAILURE_MESSAGE_RE.test(message) ||
    BILLING_STATUS_SHAPED_RE.test(message)
  ) {
    cause = "billing";
  } else if (
    QUOTA_FAILURE_CODES.has(code) ||
    (!perIntervalLimit && QUOTA_FAILURE_MESSAGE_RE.test(message))
  ) {
    cause = "quota";
  } else if (
    CREDENTIAL_FAILURE_CODES.has(code) ||
    CREDENTIAL_STATUS_SHAPED_RE.test(message) ||
    CREDENTIAL_FAILURE_MESSAGE_RE.test(message)
  ) {
    cause = "credential";
  } else if (
    code === "TIER_LIMIT_EXCEEDED" ||
    CONCURRENCY_LIMIT_MESSAGE_RE.test(message)
  ) {
    cause = "concurrency";
  } else if (isFamilyUnavailabilityMessage(message)) {
    cause = "family_unavailable";
  } else if (
    code === "RATE_LIMIT" ||
    RATE_LIMIT_MESSAGE_RE.test(message) ||
    perIntervalLimit
  ) {
    cause = "rate_limit";
  } else if (code === "TIMEOUT" || TIMEOUT_MESSAGE_RE.test(message)) {
    cause = "timeout";
  } else if (code === "TRANSPORT" || TRANSPORT_MESSAGE_RE.test(message)) {
    cause = "transport";
  } else if (code === "SERVER" || TRANSIENT_PROVIDER_MESSAGE_RE.test(message)) {
    cause = "server";
  }

  const definitive = DEFINITIVE_FAILURE_CAUSES.has(cause);
  let retryable = !definitive;
  if (!definitive && isContextWindowFailure(failure, message)) {
    cause = "context_window";
    retryable = false;
  }

  let retryAfterMs = null;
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
    retryAfterMs = Math.ceil(rawRetry);
  }

  let resetAt = null;
  const isoMatch = message.match(ISO_RESET_MESSAGE_RE);
  if (isoMatch) {
    const parsed = Date.parse(isoMatch[1]);
    if (Number.isFinite(parsed)) {
      resetAt = isoMatch[1];
      if (retryAfterMs === null) {
        retryAfterMs = Math.max(0, parsed - Date.now());
      }
    }
  }

  if (retryAfterMs === null) {
    const retryMatch = message.match(RETRY_AFTER_HINT_RE);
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
        retryAfterMs = Math.ceil(amount * multiplier);
      }
    }
  }

  if (retryAfterMs === null) {
    const againMatch = message.match(TRY_AGAIN_IN_MESSAGE_RE);
    if (againMatch) {
      const amount = Number(againMatch[1]);
      const unit = againMatch[2].toLowerCase();
      if (Number.isFinite(amount) && amount > 0) {
        const multiplier =
          unit.startsWith("ms") || unit.startsWith("millisecond")
            ? 1
            : unit.startsWith("h")
            ? 3_600_000
            : unit.startsWith("m")
            ? 60_000
            : 1_000;
        retryAfterMs = Math.ceil(amount * multiplier);
      }
    }
  }

  let current = null;
  let ceiling = null;
  if (cause === "concurrency") {
    const pair = message.match(CONCURRENCY_PAIR_RE);
    if (pair) {
      const parsedCurrent = Number(pair[1]);
      const parsedCeiling = Number(pair[2]);
      if (Number.isFinite(parsedCurrent) && Number.isFinite(parsedCeiling)) {
        current = parsedCurrent;
        ceiling = parsedCeiling;
      }
    }
  }

  return {
    cause,
    definitive,
    retryable,
    retryAfterMs,
    resetAt,
    ceiling,
    current,
    familyBlocked: cause === "family_unavailable",
  };
}

/**
 * Builds the human-facing notice for ONE classified cause. The rule is strict:
 * only a quota cause may state that the plan quota ran out; every other cause
 * says what actually happened and may explicitly deny being a quota failure.
 */
export function buildProviderFailureNotice({
  cause = "unknown",
  attempts = 1,
  resetAt = null,
  ceiling = null,
  current = null,
} = {}) {
  const attemptCount =
    Number.isFinite(Number(attempts)) && Number(attempts) > 0
      ? Math.floor(Number(attempts))
      : 1;
  // Only an announced instant may be quoted; the builder never invents one.
  const resetText = typeof resetAt === "string" && resetAt ? resetAt : null;
  const hasCeiling = Number.isFinite(Number(ceiling)) && Number(ceiling) > 0;
  const hasCurrent = Number.isFinite(Number(current)) && Number(current) >= 0;

  switch (cause) {
    case "quota":
      return (
        "The worker provider plan quota is genuinely exhausted" +
        (resetText ? ` and resets at ${resetText}` : "") +
        ". Wait for the plan quota to reset before delegating again; this is a real plan quota wall, not a transient failure."
      );
    case "billing":
      return "The worker provider account has insufficient balance or requires payment. Add funds or change the plan before delegating again; this is a billing condition, not a quota failure.";
    case "credential":
      return "The worker provider credential is invalid or expired. Sign in again to refresh the worker provider login; this is a credential condition, not a quota failure.";
    case "concurrency":
      return (
        "The worker provider refused the request on its membership concurrency limit" +
        (hasCeiling ? ` (${hasCurrent ? current : "?"}/${ceiling})` : "") +
        ". Use fewer parallel subagents to stay under the ceiling" +
        (resetText ? `, and the limit resets at ${resetText}` : "") +
        "; this is backpressure, not a quota failure."
      );
    case "family_unavailable":
      return (
        (attemptCount > 1
          ? `${attemptCount} consecutive attempts hit the same temporary block. `
          : "") +
        "The worker provider model family is temporarily blocked" +
        (resetText ? ` until ${resetText}` : "") +
        ". Wait for the window to pass and it resumes automatically; this is temporary unavailability, not a quota failure."
      );
    case "context_window":
      return "The request exceeded the model context window. Compaction owns that recovery; this is a request-size problem, not a provider quota failure.";
    default: {
      const causeLabel =
        cause === "transport"
          ? "transport/network"
          : cause === "timeout"
          ? "timeout"
          : cause === "rate_limit"
          ? "rate limit"
          : cause === "server"
          ? "upstream server error"
          : "unrecognized provider error";
      return `${attemptCount} consecutive attempts failed (${causeLabel}). This is network or upstream instability, not a quota problem; retry later.`;
    }
  }
}

function buildExhaustionSteerText(notice) {
  return `[DSH Delegation Enforcement] ALL_WORKER_PROVIDERS_EXHAUSTED: ${notice} All active workers in this chat were stopped; stop delegation in this chat and report the condition to the user.`;
}

const WORKER_EXHAUSTED_MESSAGE =
  "The worker provider is unavailable for this chat and no other route is configured.";
const WORKER_EXHAUSTED_RETURN_REASON =
  "The worker provider is unavailable for this chat. Returning control to depth=0.";

function pushCappedTelemetry(list, entry) {
  list.push(entry);
  while (list.length > MAX_PROVIDER_TELEMETRY) list.shift();
  return entry;
}

function recordProviderFailure(state, entry = {}) {
  if (!Array.isArray(state.providerFailures)) state.providerFailures = [];
  return pushCappedTelemetry(state.providerFailures, {
    agentId: entry.agentId ?? "default",
    provider: entry.provider ?? null,
    cause: entry.cause ?? "unknown",
    definitive: Boolean(entry.definitive),
    attempts: Number.isFinite(Number(entry.attempts)) ? Number(entry.attempts) : 1,
    message: String(entry.message ?? ""),
    resetAt: entry.resetAt ?? null,
    timestamp: Date.now(),
  });
}

function recordProviderNotice(state, entry = {}) {
  if (!Array.isArray(state.providerNotices)) state.providerNotices = [];
  return pushCappedTelemetry(state.providerNotices, {
    agentId: entry.agentId ?? "default",
    provider: entry.provider ?? null,
    cause: entry.cause ?? "unknown",
    message: String(entry.message ?? ""),
    resetAt: entry.resetAt ?? null,
    ceiling: entry.ceiling ?? null,
    current: entry.current ?? null,
    timestamp: Date.now(),
  });
}

function recordProviderWait(state, entry = {}) {
  if (!Array.isArray(state.providerWaits)) state.providerWaits = [];
  return pushCappedTelemetry(state.providerWaits, {
    provider: entry.provider ?? null,
    waitMs: Number.isFinite(Number(entry.waitMs)) ? Number(entry.waitMs) : 0,
    cause: entry.cause ?? "concurrency",
    agentId: entry.agentId ?? "default",
    timestamp: Date.now(),
  });
}

function recordExhaustionEvent(state, entry = {}) {
  if (!Array.isArray(state.exhaustionEvents)) state.exhaustionEvents = [];
  return pushCappedTelemetry(state.exhaustionEvents, {
    conversationId: entry.conversationId ?? null,
    agentId: entry.agentId ?? "default",
    provider: entry.provider ?? null,
    cause: entry.cause ?? "unknown",
    attempts: Number.isFinite(Number(entry.attempts)) ? Number(entry.attempts) : 1,
    resetAt: entry.resetAt ?? null,
    reason: String(entry.reason ?? ""),
    // Present only when a stop could not be delivered (for example an
    // unresolvable lineage), so the skip is diagnosable instead of silent.
    ...(entry.skipped ? { skipped: String(entry.skipped) } : {}),
    timestamp: Date.now(),
  });
}

/**
 * Exhaustion is a property of ONE conversation, never of the process. A quota
 * wall in one chat must not stop every other chat running on the same account,
 * so the record is keyed by the depth=0 root session id.
 */
function conversationExhaustionMap(state) {
  if (!(state.conversationExhaustion instanceof Map)) {
    state.conversationExhaustion = new Map();
  }
  return state.conversationExhaustion;
}

function getConversationExhaustion(state, conversationId) {
  if (!conversationId) return null;
  return conversationExhaustionMap(state).get(String(conversationId)) ?? null;
}

function isConversationExhausted(state, conversationId) {
  return Boolean(getConversationExhaustion(state, conversationId));
}

function syncExhaustionMirror(state) {
  const map = conversationExhaustionMap(state);
  if (map.size === 0) {
    state.allWorkersExhausted = false;
    state.exhaustedReason = null;
    return;
  }
  const newest = [...map.values()].sort(
    (left, right) => (right.timestamp ?? 0) - (left.timestamp ?? 0)
  )[0];
  state.allWorkersExhausted = true;
  state.exhaustedReason = newest?.reason ?? WORKER_EXHAUSTED_MESSAGE;
}

function setConversationExhaustion(state, conversationId, record = {}) {
  const map = conversationExhaustionMap(state);
  const key = String(conversationId);
  const entry = {
    conversationId: key,
    cause: record.cause ?? "unknown",
    code: record.code ?? "",
    provider: record.provider ?? null,
    message: String(record.message ?? ""),
    reason: String(record.reason ?? WORKER_EXHAUSTED_MESSAGE),
    attempts: Number.isFinite(Number(record.attempts))
      ? Number(record.attempts)
      : 1,
    resetAt: record.resetAt ?? null,
    ceiling: record.ceiling ?? null,
    current: record.current ?? null,
    // A safety-net stop does not cool the provider, so it needs its own short
    // hold: without it the very next call would find a selectable route and
    // clear the record, contradicting the steer that just told the chat to stop.
    holdUntil: Number.isFinite(Number(record.holdUntil))
      ? Number(record.holdUntil)
      : 0,
    timestamp: Date.now(),
  };
  map.set(key, entry);
  syncExhaustionMirror(state);
  recordExhaustionEvent(state, { ...entry, conversationId: key });
  return entry;
}

function isConversationHoldActive(record, now = Date.now()) {
  return Boolean(
    record && Number.isFinite(Number(record.holdUntil)) && now < Number(record.holdUntil)
  );
}

/**
 * Single removal path for a conversation's exhaustion record driven by staleness
 * or recovery: the mirror, the streaks and the root's steer flag all belong to
 * that record, so dropping it resets them together. Leaving the steer flag set
 * after a drop would let the next episode interrupt without ever steering.
 * An explicit operator route selection is a different thing: it intentionally
 * clears every conversation at once (see setSelectedWorkerRoute).
 */
function dropConversationExhaustionRecord(state, conversationId) {
  if (!conversationId) return false;
  const map = conversationExhaustionMap(state);
  const key = String(conversationId);
  const removed = map.delete(key);
  if (state.providerFailureStreaks instanceof Map) {
    const prefix = `${key}::`;
    for (const streakKey of [...state.providerFailureStreaks.keys()]) {
      if (String(streakKey).startsWith(prefix)) {
        state.providerFailureStreaks.delete(streakKey);
      }
    }
  }
  resetExhaustionSteerFlagForRoot(state, key);
  return removed;
}

function clearConversationExhaustion(state, conversationId) {
  if (!conversationId) return false;
  const cleared = dropConversationExhaustionRecord(state, conversationId);
  if (cleared) syncExhaustionMirror(state);
  return cleared;
}

function resetExhaustionSteerFlagForRoot(state, conversationId) {
  if (!conversationId || !(state.agents instanceof Map)) return;
  const rootState = state.agents.get(String(conversationId));
  if (rootState && typeof rootState === "object") {
    rootState._exhaustionSteered = false;
  }
}

/**
 * A record whose provider is selectable again no longer blocks anything: the
 * reset window elapsed, the safety-net hold expired, or the provider left the
 * roster. Dropping it keeps the mirror honest and lets a later delegation in
 * that chat proceed, and it re-arms that chat's root for a new episode.
 */
function pruneStaleConversationExhaustion(state, { now = Date.now() } = {}) {
  const map = conversationExhaustionMap(state);
  if (map.size === 0) {
    syncExhaustionMirror(state);
    return 0;
  }
  let removed = 0;
  for (const [key, record] of [...map.entries()]) {
    if (isConversationHoldActive(record, now)) continue;
    const health =
      record?.provider && state.providerHealth instanceof Map
        ? state.providerHealth.get(record.provider) ?? null
        : null;
    const stillBlocked = health
      ? health.status === "exhausted" ||
        (health.status === "cooldown" && now < health.cooldownUntil)
      : false;
    if (!stillBlocked) {
      dropConversationExhaustionRecord(state, key);
      removed += 1;
    }
  }
  if (removed > 0) syncExhaustionMirror(state);
  return removed;
}

/**
 * Consecutive-failure streak per conversation and provider. It resets when the
 * (turn, step) pair changes, so a new step or turn is a fresh budget, exactly
 * like a retried step is not.
 */
function bumpProviderFailureStreak(
  state,
  { conversationId, provider, turn = null, step = null } = {}
) {
  if (!(state.providerFailureStreaks instanceof Map)) {
    state.providerFailureStreaks = new Map();
  }
  const key = `${conversationId ?? "default"}::${provider ?? "unknown"}`;
  const previous = state.providerFailureStreaks.get(key) ?? null;
  const sameStep =
    previous !== null &&
    previous.turn === turn &&
    previous.step === step;
  const count = (sameStep ? Number(previous.count) || 0 : 0) + 1;
  state.providerFailureStreaks.set(key, {
    count,
    turn,
    step,
    provider: provider ?? null,
    conversationId: conversationId ?? null,
    timestamp: Date.now(),
  });
  if (state.providerFailureStreaks.size > MAX_PROVIDER_TELEMETRY) {
    const oldest = [...state.providerFailureStreaks.entries()].sort(
      (left, right) => (left[1].timestamp ?? 0) - (right[1].timestamp ?? 0)
    )[0];
    if (oldest) state.providerFailureStreaks.delete(oldest[0]);
  }
  return count;
}

function resolveMaxConsecutiveProviderFailures(config = {}) {
  const raw = Number(config?.maxConsecutiveProviderFailures);
  if (Number.isFinite(raw) && raw >= 1) return Math.floor(raw);
  return DEFAULT_MAX_CONSECUTIVE_PROVIDER_FAILURES;
}

function resolveMaxConcurrentPerProvider(config = {}) {
  const raw = Number(config?.maxConcurrentPerProvider);
  if (Number.isFinite(raw) && raw > 0) return Math.floor(raw);
  return 0;
}

/**
 * First roster entry, ignoring cooldown and exclusions. Used only when the
 * conversation is NOT exhausted, so a temporary cooldown cannot masquerade as an
 * exhausted pool: the request still gets the configured route while the health
 * layer recovers on its own.
 */
function resolveTemporaryFallbackWorkerRoute(state, sessionId = null, depth = null) {
  const roster = getActiveWorkerRoster(state, sessionId, depth);
  for (const route of roster) {
    if (!route || typeof route.provider !== "string" || !route.model) continue;
    return {
      provider: route.provider,
      model: route.model,
      reasoningEffort: route.reasoningEffort ?? DEFAULT_WORKER_REASONING_EFFORT,
    };
  }
  return null;
}

/**
 * Waits the announced window before the optional in-place concurrency retry.
 * An aborted turn resolves immediately: the wait must never outlive the request
 * it belongs to.
 */
function waitForProviderWindow(waitMs, signal = null) {
  const ms = Number.isFinite(Number(waitMs)) && Number(waitMs) > 0
    ? Math.floor(Number(waitMs))
    : 0;
  if (ms === 0 || signal?.aborted) return Promise.resolve();
  return new Promise((resolveWait) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      if (signal && typeof signal.removeEventListener === "function") {
        signal.removeEventListener("abort", onAbort);
      }
      resolveWait();
    };
    const onAbort = () => {
      clearTimeout(timer);
      finish();
    };
    const timer = setTimeout(finish, ms);
    if (signal && typeof signal.addEventListener === "function") {
      signal.addEventListener("abort", onAbort, { once: true });
      // An abort between the pre-check above and this listener would otherwise
      // be missed and the wait would run its full window.
      if (signal.aborted) onAbort();
    }
  });
}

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

export function normalizeWorkerRoute(candidate) {
  if (!candidate || typeof candidate !== "object") return null;
  const provider =
    typeof candidate.provider === "string" ? candidate.provider.trim() : "";
  const model =
    typeof candidate.model === "string" ? candidate.model.trim() : "";
  if (!provider || !model) return null;
  const rawEffort =
    typeof candidate.reasoningEffort === "string"
      ? candidate.reasoningEffort.trim()
      : typeof candidate.reasoning_effort === "string"
      ? candidate.reasoning_effort.trim()
      : "";
  return {
    provider,
    model,
    reasoningEffort: rawEffort || DEFAULT_WORKER_REASONING_EFFORT,
  };
}

const WORKER_ROUTE_DEPTHS = Object.freeze([1, 2]);

function cloneWorkerRoute(route) {
  const normalized = normalizeWorkerRoute(route);
  return normalized ? { ...normalized } : null;
}

function workerRoutesEqual(left, right) {
  const a = normalizeWorkerRoute(left);
  const b = normalizeWorkerRoute(right);
  if (!a || !b) return a === b;
  return (
    a.provider === b.provider &&
    a.model === b.model &&
    a.reasoningEffort === b.reasoningEffort
  );
}

/**
 * A stored choice is either the new pair or a legacy single route. A single
 * route applies to both depths; a missing side stays null ("use the default").
 */
export function normalizeDepthWorkerRoutes(candidate) {
  const empty = { depth1: null, depth2: null };
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    return empty;
  }
  if ("depth1" in candidate || "depth2" in candidate) {
    return {
      depth1: cloneWorkerRoute(candidate.depth1),
      depth2: cloneWorkerRoute(candidate.depth2),
    };
  }
  const legacy = cloneWorkerRoute(candidate);
  return legacy ? { depth1: legacy, depth2: cloneWorkerRoute(legacy) } : empty;
}

export function normalizeWorkerRouteDepth(depth) {
  const numeric = Number(depth);
  return numeric === 1 || numeric === 2 ? numeric : null;
}

export function getSelectedWorkerRoutesForSession(state, sessionId = null) {
  if (!state || typeof state !== "object") {
    return { depth1: null, depth2: null };
  }
  // A route chosen without a session id is the legacy global bucket: it applies
  // to every chat that has no per-session choice of its own. Per-session entries
  // always win over it, and it is kept for backward compatibility.
  if (typeof sessionId === "string" && sessionId.trim()) {
    const key = sessionId.trim();
    if (
      state.selectedWorkerRouteBySession instanceof Map &&
      state.selectedWorkerRouteBySession.has(key)
    ) {
      return normalizeDepthWorkerRoutes(
        state.selectedWorkerRouteBySession.get(key)
      );
    }
  }
  return normalizeDepthWorkerRoutes(state.selectedWorkerRoute);
}

/**
 * Explicit choice for one depth, or null when that depth should use the
 * default. Depth 0 is never a worker route. Callers that omit depth keep the
 * legacy single-route read: the shared route when both depths match, else the
 * depth-1 choice (the historical reader only ever saw one route).
 */
export function getSelectedWorkerRouteForSession(
  state,
  sessionId = null,
  depth = null
) {
  const routes = getSelectedWorkerRoutesForSession(state, sessionId);
  const numericDepth = normalizeWorkerRouteDepth(depth);
  if (numericDepth === 1) return routes.depth1;
  if (numericDepth === 2) return routes.depth2;
  if (workerRoutesEqual(routes.depth1, routes.depth2)) return routes.depth1;
  return routes.depth1;
}

export function getActiveWorkerRoster(state, sessionId = null, depth = null) {
  const custom = getSelectedWorkerRouteForSession(state, sessionId, depth);
  if (custom) {
    return [custom];
  }
  // A depth-specific read with no explicit choice uses the default, never the
  // other depth's route. An omitted depth keeps the historical fallback: when
  // the two explicit choices differ, depth 1 is the one the old reader sees.
  if (normalizeWorkerRouteDepth(depth) === null) {
    const routes = getSelectedWorkerRoutesForSession(state, sessionId);
    if (!workerRoutesEqual(routes.depth1, routes.depth2) && routes.depth1) {
      return [routes.depth1];
    }
  }
  const configured = state?.config?.workerProviders ?? DEFAULT_WORKER_PROVIDERS;
  return Array.isArray(configured) && configured.length > 0
    ? configured
    : DEFAULT_WORKER_PROVIDERS;
}

function pushDepthRoutes(routes, candidate) {
  const pair = normalizeDepthWorkerRoutes(candidate);
  if (pair.depth1) routes.push(pair.depth1);
  if (pair.depth2) routes.push(pair.depth2);
}

function getAllConfiguredAndSelectedWorkerRoutes(state) {
  const configured = state?.config?.workerProviders ?? DEFAULT_WORKER_PROVIDERS;
  const baseRoster =
    Array.isArray(configured) && configured.length > 0
      ? configured
      : DEFAULT_WORKER_PROVIDERS;
  const routes = [...baseRoster];
  pushDepthRoutes(routes, state?.selectedWorkerRoute);
  if (state?.selectedWorkerRouteBySession instanceof Map) {
    for (const sessionRoute of state.selectedWorkerRouteBySession.values()) {
      pushDepthRoutes(routes, sessionRoute);
    }
  }
  return routes;
}

function resolveWorkerRouteStatePath(config = {}) {
  if (
    typeof config?.workerRouteStatePath === "string" &&
    config.workerRouteStatePath.trim()
  ) {
    return resolve(config.workerRouteStatePath.trim());
  }
  if (
    config?.workerRouteStatePath === false ||
    config?.persistWorkerRoute === false
  ) {
    return null;
  }
  if (
    process.env.NODE_TEST_CONTEXT ||
    (Array.isArray(config?.workerProviders) &&
      config.workerProviders.length > 0)
  ) {
    return null;
  }
  const rulesRoot = getRulesRoot();
  const baseDir =
    rulesRoot && /[\\/]\.dsh$/i.test(rulesRoot)
      ? rulesRoot
      : join(homedir(), ".dsh");
  return join(baseDir, "state", "subagent-worker-route.json");
}

function persistedRouteHasChoice(candidate) {
  const pair = normalizeDepthWorkerRoutes(candidate);
  return Boolean(pair.depth1 || pair.depth2);
}

/**
 * Keep a legacy single route as a single route. Readers expand it to both
 * depths, and an existing deep-equal on the stored object must keep matching.
 * A pair is stored only when the file already carries depth1/depth2.
 */
function coerceStoredWorkerRoute(candidate) {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    return null;
  }
  if ("depth1" in candidate || "depth2" in candidate) {
    return persistedRouteHasChoice(candidate)
      ? normalizeDepthWorkerRoutes(candidate)
      : null;
  }
  return cloneWorkerRoute(candidate);
}

function parseBySessionWorkerRoutes(rawBySession) {
  const map = new Map();
  if (!rawBySession || typeof rawBySession !== "object" || Array.isArray(rawBySession)) {
    return map;
  }
  for (const [rawId, rawRoute] of Object.entries(rawBySession)) {
    const id = typeof rawId === "string" ? rawId.trim() : "";
    const stored = coerceStoredWorkerRoute(rawRoute);
    if (!id || !stored) continue;
    map.set(id, stored);
  }
  return map;
}

function readPersistedWorkerRouteResult(filePath) {
  if (!filePath || typeof filePath !== "string") {
    return { ok: false, route: null, bySession: new Map() };
  }
  try {
    if (!existsSync(filePath)) {
      return { ok: false, route: null, bySession: new Map() };
    }
    const st = statSync(filePath);
    if (!st.isFile()) return { ok: false, route: null, bySession: new Map() };
    const raw = readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") {
      return { ok: false, route: null, bySession: new Map() };
    }
    const bySession = parseBySessionWorkerRoutes(parsed.bySession);
    if ("selectedWorkerRoute" in parsed || "bySession" in parsed) {
      if (
        parsed.selectedWorkerRoute === null ||
        parsed.selectedWorkerRoute === undefined
      ) {
        return { ok: true, route: null, bySession, mtimeMs: st.mtimeMs };
      }
      const route = coerceStoredWorkerRoute(parsed.selectedWorkerRoute);
      return route
        ? { ok: true, route, bySession, mtimeMs: st.mtimeMs }
        : { ok: false, route: null, bySession: new Map() };
    }
    const route = coerceStoredWorkerRoute(parsed);
    return route
      ? { ok: true, route, bySession, mtimeMs: st.mtimeMs }
      : { ok: false, route: null, bySession: new Map() };
  } catch {
    return { ok: false, route: null, bySession: new Map() };
  }
}

function loadPersistedWorkerRoute(filePath) {
  const res = readPersistedWorkerRouteResult(filePath);
  return res.ok ? res.route : null;
}

function savePersistedWorkerRoute(filePath, routeOrNull, bySessionMap = null) {
  if (!filePath || typeof filePath !== "string") return false;
  let tmpPath = null;
  try {
    if (existsSync(filePath) && statSync(filePath).isDirectory()) {
      return false;
    }
    mkdirSync(dirname(filePath), { recursive: true });
    const normalized = routeOrNull
      ? normalizeDepthWorkerRoutes(routeOrNull)
      : null;
    const bySession = {};
    if (bySessionMap instanceof Map) {
      for (const [id, route] of bySessionMap.entries()) {
        const cleanId = typeof id === "string" ? id.trim() : "";
        if (cleanId && persistedRouteHasChoice(route)) {
          bySession[cleanId] = normalizeDepthWorkerRoutes(route);
        }
      }
    }
    const content = `${JSON.stringify(
      {
        selectedWorkerRoute: normalized,
        bySession,
        updatedAt: Date.now(),
      },
      null,
      2
    )}\n`;
    tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmpPath, content, "utf8");
    renameSync(tmpPath, filePath);
    return true;
  } catch {
    if (tmpPath) {
      try {
        rmSync(tmpPath, { force: true });
      } catch {
        // Ignore cleanup errors
      }
    }
    return false;
  }
}

function applyDepthRouteUpdate(current, routeOrNull, depth) {
  const numericDepth = normalizeWorkerRouteDepth(depth);
  if (numericDepth === null && routeOrNull && typeof routeOrNull === "object") {
    if ("depth1" in routeOrNull || "depth2" in routeOrNull) {
      return normalizeDepthWorkerRoutes(routeOrNull);
    }
  }
  const base = normalizeDepthWorkerRoutes(current);
  if (numericDepth === null) {
    if (!routeOrNull) return { depth1: null, depth2: null };
    const both = cloneWorkerRoute(routeOrNull);
    return { depth1: both, depth2: cloneWorkerRoute(both) };
  }
  const side = routeOrNull ? cloneWorkerRoute(routeOrNull) : null;
  return numericDepth === 1
    ? { depth1: side, depth2: base.depth2 }
    : { depth1: base.depth1, depth2: side };
}

export function setSelectedWorkerRoute(
  state,
  routeOrNull,
  { sessionId = null, persist = true, depth = null } = {}
) {
  if (!state || typeof state !== "object") return null;
  const cleanSessionId =
    typeof sessionId === "string" && sessionId.trim()
      ? sessionId.trim()
      : null;
  if (!(state.selectedWorkerRouteBySession instanceof Map)) {
    state.selectedWorkerRouteBySession = new Map();
  }
  const nextBySession = new Map(state.selectedWorkerRouteBySession);
  let nextGlobalRoute = state.selectedWorkerRoute ?? null;
  if (cleanSessionId) {
    const nextPair = applyDepthRouteUpdate(
      nextBySession.get(cleanSessionId),
      routeOrNull,
      depth
    );
    if (persistedRouteHasChoice(nextPair)) {
      nextBySession.set(cleanSessionId, nextPair);
    } else {
      nextBySession.delete(cleanSessionId);
    }
  } else {
    nextGlobalRoute = applyDepthRouteUpdate(nextGlobalRoute, routeOrNull, depth);
    if (!persistedRouteHasChoice(nextGlobalRoute)) nextGlobalRoute = null;
  }

  let persisted = true;
  if (persist && state.workerRouteStatePath) {
    persisted = savePersistedWorkerRoute(
      state.workerRouteStatePath,
      nextGlobalRoute,
      nextBySession
    );
    state.lastPersistOk = persisted;
    if (!persisted) {
      return getSelectedWorkerRouteForSession(state, cleanSessionId, depth);
    }
    try {
      state._lastLoadedRouteMtimeMs = statSync(
        state.workerRouteStatePath
      ).mtimeMs;
    } catch {
      // Ignore stat errors
    }
  } else {
    state.lastPersistOk = true;
  }

  state.selectedWorkerRouteBySession = nextBySession;
  state.selectedWorkerRoute = nextGlobalRoute;
  // An explicit route choice is an OPERATOR action that re-arms delegation for
  // every chat at once: each conversation's exhaustion record and streak belong
  // to the previous route. This whole-map clear is the one removal path that is
  // not driven by staleness or recovery.
  conversationExhaustionMap(state).clear();
  if (state.providerFailureStreaks instanceof Map) {
    state.providerFailureStreaks.clear();
  }
  state.allWorkersExhausted = false;
  state.exhaustedReason = null;
  if (state.agents instanceof Map) {
    for (const agentState of state.agents.values()) {
      if (agentState && typeof agentState === "object") {
        agentState._exhaustionSteered = false;
      }
    }
  }
  const activeRoster = getAllConfiguredAndSelectedWorkerRoutes(state);
  initProviderHealth(state, activeRoster);
  for (const workerDepth of WORKER_ROUTE_DEPTHS) {
    for (const route of getActiveWorkerRoster(state, cleanSessionId, workerDepth)) {
      if (!route?.provider) continue;
      const health = state.providerHealth.get(route.provider);
      if (health) {
        health.model = route.model;
        health.reasoningEffort =
          route.reasoningEffort ?? DEFAULT_WORKER_REASONING_EFFORT;
        health.status = "available";
        health.cooldownUntil = 0;
        health.failures = 0;
        health.lastError = null;
      }
    }
  }
  return getSelectedWorkerRouteForSession(state, cleanSessionId, depth);
}

function serializeWorkerRoutePair(candidate) {
  const pair = normalizeDepthWorkerRoutes(candidate);
  return JSON.stringify(pair);
}

function serializeBySessionMap(map) {
  if (!(map instanceof Map) || map.size === 0) return "";
  return JSON.stringify(
    [...map.entries()]
      .map(([id, route]) => [id, normalizeDepthWorkerRoutes(route)])
      .sort(([a], [b]) => a.localeCompare(b))
  );
}

function syncPersistedWorkerRouteFromDisk(state) {
  if (!state || typeof state !== "object" || !state.workerRouteStatePath) {
    return;
  }
  try {
    if (!existsSync(state.workerRouteStatePath)) return;
    const st = statSync(state.workerRouteStatePath);
    if (!st.isFile() || state._lastLoadedRouteMtimeMs === st.mtimeMs) return;
    const parsed = readPersistedWorkerRouteResult(state.workerRouteStatePath);
    if (!parsed.ok) return;
    state._lastLoadedRouteMtimeMs = parsed.mtimeMs ?? st.mtimeMs;
    const loaded = parsed.route;
    const globalChanged =
      serializeWorkerRoutePair(state.selectedWorkerRoute) !==
      serializeWorkerRoutePair(loaded);
    const sessionsChanged =
      serializeBySessionMap(state.selectedWorkerRouteBySession) !==
      serializeBySessionMap(parsed.bySession);
    if (globalChanged || sessionsChanged) {
      state.selectedWorkerRouteBySession = parsed.bySession;
      setSelectedWorkerRoute(state, loaded ?? { depth1: null, depth2: null }, {
        persist: false,
      });
    }
  } catch {
    // Ignore transient file read errors
  }
}

/**
 * Sequential provider selection with cooldown recovery. Expired cooldowns flip
 * back to "available" in place and the first usable provider wins.
 */
export function selectWorkerRoute(
  state,
  { now = Date.now(), excludeProviders = null, sessionId = null, depth = null } = {}
) {
  if (!state || typeof state !== "object") return null;
  syncPersistedWorkerRouteFromDisk(state);
  const roster = getActiveWorkerRoster(state, sessionId, depth);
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
 * The value-based delegation guidance for principals, coordinators and
 * reviewers. Advisory: it recommends workfront/topologia bookkeeping and a
 * three-line child brief without imposing a plan gate or a minimum fan-out.
 * Exported so runtime policy can be pinned by tests.
 */
export function buildRecursiveDivisionDirective(
  depth,
  maxDepth,
  role = Number(depth) === 0 ? "principal" : "coordinator"
) {
  const assignment =
    role === "principal"
      ? "As the principal, role=executor at depth=1 suits atomic or small scopes (<5 files, no multiple subdomains); a broad mapping, multi-module diagnosis, implementation with multiple deliverables, or a scope of >=5 files is usually better as role=coordinator at depth=1, and reviews as role=reviewer. Assign bounded fronts directly to executors and broad missions to coordinators; choose the smallest structure that preserves useful parallel work. "
      : role === "reviewer"
      ? "As an independent reviewer, stay read-only and delegate materially independent audit fronts only to reviewer children; retain responsibility for the integrated review. "
      : `As a coordinator, assess your assigned mission and delegate each materially independent front. Executors complete a bounded indivisible front directly, and at depth<${maxDepth} must split into 2-3 child fronts if they discover genuinely independent subfronts inside their assigned scope. `;
  const roleLadder =
    Number(depth) >= 1 && Number(depth) < Number(maxDepth)
      ? role === "coordinator"
        ? `The same rule bounds diagnosis, implementation, and fixes: a depth=1 coordinator must split any parallelizable scope into 2-3 terminal depth=${maxDepth} role=executor children per stage (at most 3 parallel fronts per stage; not single files, functions, tests, or symptoms), and completes work locally at depth=1 only when the assigned scope is genuinely indivisible in any way; if new independent parts emerge during execution, open new parallel depth=${maxDepth} fronts (up to 3 in the stage). `
        : role === "reviewer"
        ? `The same rule bounds audit fronts: a depth=1 reviewer must split any parallelizable audit scope into 2-3 terminal depth=${maxDepth} role=reviewer children per stage (at most 3 parallel fronts per stage) when genuinely distinct audit fronts exist, and audits locally at depth=1 only when the audit scope is genuinely indivisible; depth=${maxDepth} reviewers stay read-only and audit one bounded contract or slice. `
        : ""
      : "";
  const waveGuidance =
    Number(depth) === 0
      ? "Parallel delegation is mandatory whenever the task is parallelizable in any way: split divisible work into 2-3 genuinely independent fronts per stage (at most 3 parallel fronts per stage; 2 is fine when only 2 exist), and keep work local only when it is genuinely indivisible in any way (or fits the single-file <=20-line shortcut). When delegating, pass the parallel fronts in the brief and instruct the child to open new parallel fronts (up to 3 in the stage) if additional independent parts emerge during execution. Reuse an inactive compatible agent or existing context for assigned work. "
      : "Parallel delegation is mandatory whenever the scope is parallelizable in any way: prefer 2-3 genuinely independent subdomains per stage (at most 3 parallel fronts per stage, not single files, functions, tests, or symptoms); keep genuinely atomic single-front work local only when indivisible in any way. Reuse an inactive compatible agent or existing context. ";
  const recursiveProtocol =
    Number(depth) >= 1 &&
    Number(depth) < Number(maxDepth) &&
    (role === "coordinator" || role === "reviewer")
      ? `When the assigned scope does contain two or more genuinely independent fronts, this sequence applies: 1. Optionally emit on its own line workfronts etapa=<1-6> ids=<subfront_a>,<subfront_b> (2-3 unique lowercase ids, at most 3 per stage). 2. Dispatch subagents for those fronts at depth=${Number(depth) + 1} in the same or a later assistant response; reviewer children stay role=reviewer. 3. Integrate the child results and, as useful bookkeeping, close with a matching topologia receipt using the actual despachados and deepest observed profundidade. `
      : "";
  return (
    "VALUE-BASED DELEGATION GUIDANCE: " +
    assignment +
    roleLadder +
    "Look for material, independently verifiable work fronts with no unresolved dependencies. " +
    "Merge small or overlapping work into one front. " +
    waveGuidance +
    recursiveProtocol +
    `Optional bookkeeping: a \`workfronts etapa=<1-6> ids=<a,b>\` line plus a matching \`topologia\` receipt makes your topology legible, with \`unica\` for a single local front and \`instrucao_usuario\` for an explicit user instruction against subagents. This is not a minimum agent count and is not a precondition for dispatch. A child brief reads best with the header lines \`mode=<MODE> depth=<1..${maxDepth}>\`, \`front=<id>\`, and \`role=coordinator|executor|reviewer\`; a missing role defaults to executor. Reviewers are read-only and independent. Each orchestrator may open up to 3 parallel fronts per stage (for example up to 3 executors in implementation and up to 3 reviewers in review, or reuse inactive agents across stages), with no cumulative creation limit. Keep independent fronts parallel and recurse up to depth=${maxDepth}; depth=${maxDepth} is terminal. A \`topologia\` receipt per stage is worth emitting when it helps you and the parent follow the mission.`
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
  // The recommended child role follows the remaining depth, not the parent role:
  // a depth=1 front may still be a coordinator that reaches terminal depth=2
  // executors, while the terminal hop is always a bounded executor/reviewer.
  const atTerminalDepth = nextDepth >= depthLimit;
  let childRole;
  let childRoleGuidance;
  if (role === "reviewer") {
    childRole = "reviewer";
    childRoleGuidance = atTerminalDepth
      ? `Reviewer children stay role=reviewer; depth=${depthLimit} is terminal and audits one bounded contract or slice (2-3 children per depth=${depth} reviewer).`
      : `Reviewer children stay role=reviewer; a depth=${nextDepth} reviewer splits to 2-3 terminal depth=${depthLimit} reviewers only when its subdomain still has genuinely distinct audit fronts, and audits a bounded subdomain locally at depth=${nextDepth}.`;
  } else if (atTerminalDepth) {
    childRole = "executor";
    childRoleGuidance = `At terminal depth=${depthLimit}, children are role=executor for atomic diagnosis, implementation, or fix tasks (2-3 children per depth=${depth} coordinator).`;
  } else {
    childRole = "coordinator|executor";
    childRoleGuidance = `Choose role=coordinator at depth=${nextDepth} when a front (diagnosis, implementation, or fix) still spans 2-3 independent parts (e.g., store + route, state + UI) so it can delegate atomic tasks to depth=${depthLimit} executors; choose role=executor when the depth=${nextDepth} front is already a single bounded module or file.`;
  }
  return [
    `[WORKFLOWS DELEGATION GUIDANCE — DEPTH=${depth}/${depthLimit} ROLE=${role}]`,
    `Parallel delegation is mandatory whenever your assigned scope is parallelizable in any way: split divisible work into 2 to 3 genuinely independent subdomains per stage (at most 3 parallel fronts per stage), and if new parallelizable parts emerge during execution, open new parallel fronts at depth=${nextDepth} (up to 3 in the stage); a genuinely atomic or indivisible single-front scope stays local.`,
    `1. PLAN (optional): if you divide, a line like this makes the split legible:`,
    "   workfronts etapa=1 ids=<subfront_a>,<subfront_b>",
    "   (2 to 3 unique lowercase subfront IDs, at most 3 per stage).",
    `2. DISPATCH: in the same or a later assistant response, call subagent per chosen front. A recommended brief header at the top of each prompt:`,
    `   mode=${modeName} depth=${nextDepth}`,
    "   front=<id>",
    `   role=${childRole}`,
    childRoleGuidance,
    `3. SYNTHESIZE & CLOSE: after your depth=${nextDepth} subagents finish, integrate their findings; a matching topologia receipt with despachados=<actual> and profundidade=<max_depth> is useful bookkeeping.`,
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
const DELEGATION_HEADER_TEST = new RegExp(
  String.raw`\bmode\s*=\s*(${WORKFLOWS_MODE_ALTERNATION})\s+depth\s*=\s*(\d+)(?:\s+budget\s*=\s*\d+)?(?:\s+extra_budget\s*=\s*\d+)?`,
  "i"
);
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
      : "The workflow script dispatches multiple independent agents sequentially (" +
        where +
        ").";

  verdict.violation = true;
  verdict.reason = [
    "Advisory from dsh-workflow-parallel-guard: independent agents are awaited sequentially instead of running in parallel. The call is allowed to proceed.",
    claimDetail,
    "Nothing runs concurrently when each agent is awaited before the next one starts.",
    "Dispatch independent agents together: parallel([() => agent(promptA), () => agent(promptB)]), pipeline(items, (item) => agent(item.prompt)), or await Promise.all([agent(promptA), agent(promptB)]).",
    "Keep sequential awaits only for stages that genuinely consume a previous agent's result, and do not claim parallel execution for sequential stages.",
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
 * Parses all `topologia etapa=<1-6> frentes=<...> paralelas=<n> despachados=<n> profundidade=<0-2> nao_divididas=<...>`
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

const TOLERANT_ROLE_LINE = /^\s*role=(coordinator|executor|reviewer|principal)\s*$/i;

/**
 * Role tokens that can never be assigned to a child. `principal` belongs to the
 * depth=0 agent only, so a brief that declares it is an illegal child role rather
 * than a silent downgrade to executor.
 */
function isForbiddenChildRole(role) {
  return role === "principal";
}

/**
 * One declared role assignment on its own line, tolerating the decorations a
 * brief may carry: `role=reviewer`, `role = reviewer`, `**role=reviewer**`,
 * `- role: reviewer`. Only a whole line counts, so prose that merely mentions a
 * role never becomes a declaration.
 */
const ROLE_ASSIGNMENT_LINE =
  /^[\s>*_`~-]*(?:role\s*[=:]\s*)([A-Za-z_]+)[\s*_`~.]*$/i;

function parseRoleAssignmentLine(line) {
  const match = ROLE_ASSIGNMENT_LINE.exec(String(line ?? "").trim());
  if (!match) return null;
  return match[1].toLowerCase();
}

/** Tolerant role extraction: the first whole-line role declaration, else null. */
function findDeclaredRole(prompt) {
  if (typeof prompt !== "string") return null;
  const body = stripAppendedChildDelegationFooter(prompt);
  for (const line of body.split(/\r?\n/)) {
    const role = parseRoleAssignmentLine(line);
    if (!role) continue;
    if (isForbiddenChildRole(role)) return role;
    if (WORKFLOWS_AGENT_ROLES.includes(role)) return role;
    return role;
  }
  return null;
}

/**
 * Tolerant role extraction: line three of the canonical three-line header, or
 * any later whole-line `role=<x>` declaration. Defaults to executor. Used where
 * role enforcement must keep working without a `front=<id>` line. The appended
 * delegation footer is stripped first so its `role=` line cannot masquerade as
 * the brief's role.
 */
function parseAssignedRole(prompt) {
  const declared = findDeclaredRole(prompt);
  if (
    declared &&
    WORKFLOWS_AGENT_ROLES.includes(declared) &&
    !isForbiddenChildRole(declared)
  ) {
    return declared;
  }
  return "executor";
}

function parseAssignedBrief(prompt, expectedMode = null, expectedDepth = null) {
  if (typeof prompt !== "string") return null;
  const lines = prompt.split(/\r?\n/);
  const header = new RegExp(
    `^mode=(${WORKFLOWS_MODE_ALTERNATION}) depth=([1-2])$`
  ).exec((lines[0] ?? "").trim());
  if (!header) return null;
  if (
    expectedMode &&
    normalizeAgentMode(header[1]) !== normalizeAgentMode(expectedMode)
  ) {
    return null;
  }
  if (expectedDepth !== null && expectedDepth !== undefined && Number(header[2]) !== Number(expectedDepth)) {
    return null;
  }
  const front = /^front=([a-z0-9_-]+)$/.exec((lines[1] ?? "").trim());
  if (!front) return null;

  // Line three is the canonical slot, but a decorated line there or the
  // declaration on a later line still counts: a reviewer declaration must never
  // silently degrade to a writable executor. Only whole-line declarations are
  // read, so prose cannot claim a role.
  const lineThreeRole = parseRoleAssignmentLine(lines[2] ?? "");
  const declaredRole = lineThreeRole ?? findDeclaredRole(prompt);
  const explicitRole = declaredRole !== null;
  const role = declaredRole ?? "executor";
  const validRole =
    WORKFLOWS_AGENT_ROLES.includes(role) && !isForbiddenChildRole(role);
  const validDepthForRole =
    role !== "coordinator" || Number(header[2]) < ABSOLUTE_MAX_DEPTH;

  return {
    frontId: front[1],
    role: validRole ? role : "executor",
    explicitRole,
    validRole: validRole && validDepthForRole,
  };
}

/**
 * Removes a previously appended child delegation footer. The footer is rebuilt
 * for every plausible (mode, depth, maxDepth, role) combination and compared
 * exactly, so a stale or hand-written lookalike is never stripped.
 */
/**
 * Resolves the child role of one subagent brief for admission checks. The
 * canonical three-line header wins when present; otherwise the tolerant role
 * extraction applies, so `role=reviewer` / `role=executor` work without a
 * `front=<id>` line. Illegal roles come back as `{validRole: false}` so the
 * hard role gate can deny them.
 */
function resolveChildRoleAssignment(prompt, expectedMode = null, expectedDepth = null) {
  const brief = parseAssignedBrief(prompt, expectedMode, expectedDepth);
  if (brief) return brief;
  const text = String(prompt ?? "");
  const declared = [...text.matchAll(/\brole\s*=\s*([A-Za-z_]+)\b/gi)]
    .map((match) => match[1].toLowerCase())
    .filter(Boolean);
  // A standalone `Role: principal` line is also an explicit assignment, not
  // prose: it must be rejected as an illegal child role rather than silently
  // defaulting to executor.
  if (/^\s*Role:\s*principal\s*$/im.test(text)) {
    declared.push("principal");
  }
  const illegal = declared.find(
    (role) =>
      !WORKFLOWS_AGENT_ROLES.includes(role) || isForbiddenChildRole(role)
  );
  if (illegal) {
    return {
      frontId: null,
      role: "executor",
      explicitRole: true,
      validRole: false,
    };
  }
  const role = parseAssignedRole(text);
  const depth = Number(expectedDepth);
  const targetDepth = Number.isFinite(depth)
    ? depth
    : Number(String(text.match(/\bdepth\s*=\s*(\d+)\b/i)?.[1] ?? 1));
  return {
    frontId: null,
    role,
    explicitRole: declared.length > 0,
    validRole: !(role === "coordinator" && targetDepth >= ABSOLUTE_MAX_DEPTH),
  };
}

function stripAppendedChildDelegationFooter(prompt) {
  const text = String(prompt ?? "");
  for (const marker of [
    "[WORKFLOWS DELEGATION GUIDANCE ",
    "[MANDATORY SUBAGENT DELEGATION DIRECTIVE ",
  ]) {
    const markerIndex = text.lastIndexOf(marker);
    if (markerIndex < 0) continue;
    const footer = text.slice(markerIndex);
    const recognized =
      /^\[(?:WORKFLOWS DELEGATION GUIDANCE|MANDATORY SUBAGENT DELEGATION DIRECTIVE) — DEPTH=(\d+)\/(\d+) ROLE=(coordinator|reviewer)\]/.exec(
        footer
      );
    if (!recognized) continue;
    const depth = Number(recognized[1]);
    const maxDepth = Number(recognized[2]);
    const role = recognized[3];
    let matches = false;
    for (const mode of WORKFLOWS_MODES) {
      if (buildChildPromptDelegationFooter(mode, depth, maxDepth, role) === footer) {
        matches = true;
        break;
      }
    }
    if (!matches) continue;
    const separator = /(?:\r?\n)+$/.exec(text.slice(0, markerIndex));
    if (!separator) continue;
    return text.slice(0, markerIndex - separator[0].length);
  }
  return text;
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
  // The admission role is latched: once a child has been admitted, later session
  // text cannot promote or demote it. Only the very first application writes it.
  if (childState.roleLatched === true) return;
  // The record is the authority: a settled reviewer record keeps its role, so a
  // sanctioned swap (two provisional records) is expressed as the record's role,
  // never as a silent demotion of a latched child.
  const effectiveRole = role;
  childState.frontId = record.frontId ?? null;
  childState.frontPath = record.frontPath ?? null;
  childState.planStage = record.planStage ?? null;
  childState.workfrontPath = record.frontPath ?? childState.workfrontPath;
  childState.role = effectiveRole;
  childState.isCoordinator = effectiveRole === "coordinator";
  const modeIsReadOnly = isReadOnlyMode(childState.mode);
  childState.readOnly =
    effectiveRole === "reviewer" || explicitReadOnly || modeIsReadOnly;
  childState.readOnlyFromModeOnly =
    modeIsReadOnly && effectiveRole !== "reviewer" && !explicitReadOnly;
  // A provisional assignment was matched only for capacity; its identity is
  // settled by the child's first real brief, so it must stay reconcilable.
  childState.roleLatched = record.provisional !== true;
}

/**
 * The parent's first user brief for this child. Only user-role content counts:
 * the child's own assistant transcript must never feed its admission role.
 */
function firstParentUserBrief(agentObj, extraMessagesOrPrompt = null) {
  const candidates = [];
  for (const message of getSessionMessages(agentObj)) candidates.push(message);
  if (Array.isArray(extraMessagesOrPrompt)) {
    candidates.push(...extraMessagesOrPrompt);
  } else if (typeof extraMessagesOrPrompt === "string") {
    candidates.push(extraMessagesOrPrompt);
  }
  if (typeof agentObj?.prompt === "string") {
    candidates.push(agentObj.prompt);
  }
  for (const message of candidates) {
    const text =
      typeof message === "string"
        ? message
        : (message?.role ?? message?.author) !== "user"
        ? null
        : isChildRelayOrSystemMessage(message)
        ? null
        : extractTextFromContent(
            message?.content ?? message?.text ?? message
          );
    if (typeof text === "string" && text.trim()) return text;
  }
  return null;
}

/**
 * Settles a provisional admission onto the role its first real brief declares.
 * A provisional record was matched only for capacity (the host fired
 * subagent/start before the prompt existed), so its identity is unknown until
 * the brief materializes. Settlement happens exactly once: later session text
 * can never rewrite the role again.
 */
function settleProvisionalAssignment(
  state,
  agentState,
  briefText,
  explicitReadOnly = false
) {
  if (!state || !agentState || agentState.depth <= 0) return false;
  const record = state.delegations.findLast(
    (entry) =>
      entry.parentId === agentState.parentId &&
      entry.childId === agentState.agentId &&
      entry.admission === "workfront" &&
      entry.status !== "aborted"
  );
  if (!record?.provisional) return false;
  const declaredRole = parseAssignedRole(briefText);
  // FIFO may have handed this child a reservation admitted for another role.
  // When a sibling PROVISIONAL record can take the current role, swap so each
  // child keeps the role its parent actually admitted. A settled sibling is
  // never touched.
  if (declaredRole !== record.role) {
    const sibling = state.delegations.findLast(
      (entry) =>
        entry !== record &&
        entry.parentId === record.parentId &&
        entry.admission === "workfront" &&
        entry.provisional === true &&
        entry.status !== "aborted" &&
        entry.role === declaredRole &&
        (state.agents.get(String(entry.childId))?.roleLatched !== true)
    );
    if (sibling) {
      const swapped = record.role;
      record.role = sibling.role;
      sibling.role = swapped;
    } else if (record.role !== "reviewer") {
      // The brief is the parent's own declaration for this child, and this is the
      // one chance it gets to settle: adopt it. A reviewer admission is the
      // exception: its read-only consequence is never lifted by later text.
      record.role = declaredRole;
    }
  }
  // A reviewer admission is sticky: settlement never lifts its read-only
  // consequence, whatever the brief or later text claims.
  if (record.role === "reviewer") {
    record.provisional = false;
    record.role = "reviewer";
    applyAssignedChildRole(agentState, record, "reviewer", true);
    agentState.roleLatched = true;
    agentState.readOnly = true;
    agentState.readOnlyFromModeOnly = false;
    appendSessionRecord(agentState.agent, "plugin:workflows/delegation-state", {
      depth: agentState.depth,
      mode: agentState.mode,
      modeSeal: agentState.modeSeal,
      bugInvReproPath: agentState.bugInvReproPath,
      role: "reviewer",
      provisional: false,
      hasDivisibleScope: agentState.hasDivisibleScope,
      parentId: agentState.parentId,
      workflowTaskId: agentState.workflowTaskId,
      workfrontPath: agentState.workfrontPath,
    });
    return true;
  }
  record.provisional = false;
  const settledRole =
    WORKFLOWS_AGENT_ROLES.includes(record.role) && record.role !== "principal"
      ? record.role
      : "executor";
  record.role = settledRole;
  applyAssignedChildRole(
    agentState,
    record,
    settledRole,
    settledRole === "reviewer" || explicitReadOnly
  );
  agentState.roleLatched = true;
  if (settledRole === "reviewer") {
    agentState.readOnly = true;
    agentState.readOnlyFromModeOnly = false;
  }
  // Persist the settled role: a cold resume must not restore (and latch) the
  // provisional role it was started with.
  appendSessionRecord(agentState.agent, "plugin:workflows/delegation-state", {
    depth: agentState.depth,
    mode: agentState.mode,
    modeSeal: agentState.modeSeal,
    bugInvReproPath: agentState.bugInvReproPath,
    role: settledRole,
    provisional: false,
    hasDivisibleScope: agentState.hasDivisibleScope,
    parentId: agentState.parentId,
    workflowTaskId: agentState.workflowTaskId,
    workfrontPath: agentState.workfrontPath,
  });
  return true;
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
    !assignedBrief?.validRole ||
    // The admission role is authoritative. Once latched, session text may not
    // rewrite role, read-only or the assigned front, so a later same-front brief
    // cannot demote a reviewer (or promote an executor to coordinator). A
    // provisional record is the one exception: its identity was unknown at start
    // and the first real brief settles it.
    agentState.roleLatched === true &&
    state.delegations.findLast(
      (entry) =>
        entry.parentId === agentState.parentId &&
        entry.childId === agentState.agentId &&
        entry.admission === "workfront" &&
        entry.status !== "aborted"
    )?.provisional !== true
  ) {
    return "none";
  }
  const current = state.delegations.findLast(
    (entry) =>
      entry.parentId === agentState.parentId &&
      entry.childId === agentState.agentId &&
      entry.admission === "workfront" &&
      entry.status !== "aborted"
  );
  if (!current) return "none";

  const parentState = state.agents.get(agentState.parentId);
  const requestedFrontId = assignedBrief.frontId;
  const oldFrontId = current.frontId;
  // Only a still-provisional sibling may exchange places, and only while its own
  // child has not latched a role yet. A settled record belongs to its child: no
  // other child may take its front, its role or its read-only consequence.
  const sibling =
    requestedFrontId && oldFrontId !== requestedFrontId
      ? state.delegations.findLast(
          (entry) => {
            if (
              entry === current ||
              entry.parentId !== current.parentId ||
              entry.taskId !== current.taskId ||
              entry.planStage !== current.planStage ||
              entry.frontId !== requestedFrontId ||
              entry.admission !== "workfront" ||
              entry.status === "aborted" ||
              entry.provisional !== true
            ) {
              return false;
            }
            const siblingState = entry.childId
              ? state.agents.get(String(entry.childId))
              : null;
            return siblingState?.roleLatched !== true;
          }
        ) ?? null
      : null;
  if (requestedFrontId && oldFrontId !== requestedFrontId && !sibling) {
    // The front is already owned by another child. Record it; never steal it and
    // never blank this child's own assignment.
    recordAdvisory(state, agentState, {
      agentId: agentState.agentId,
      toolName: "agent/pre-step",
      code: "DUPLICATE_WORKFRONT_ASSIGNMENT",
      reason: `Front=${requestedFrontId} is already owned by another child's settled assignment; this child keeps its own front and role.`,
      stage: current.planStage,
      depth: agentState.depth,
    });
    return "duplicate";
  }
  if (!sibling) return "none";

  const oldFrontPath = current.frontPath;
  // The role always comes from the parent's admission records, never from the
  // child's own brief text: swapping two provisional assignments adopts each
  // front's admitted role.
  const targetRole = sibling.role;
  const oldRole = current.role;
  const oldSiblingPath = sibling.frontPath;
  current.frontId = requestedFrontId;
  current.frontPath = workfrontPathFor(
    parentState,
    requestedFrontId,
    current.rootId
  );
  current.role = targetRole;
  current.provisional = false;
  applyAssignedChildRole(
    agentState,
    current,
    targetRole,
    targetRole === "reviewer" || explicitReadOnly
  );

  sibling.frontId = oldFrontId;
  sibling.frontPath = workfrontPathFor(parentState, oldFrontId, sibling.rootId);
  sibling.role = oldRole;
  const siblingState = sibling.childId
    ? state.agents.get(String(sibling.childId))
    : null;
  if (siblingState) {
    // The sibling is still provisional and unlatched; give it the exchanged role
    // but leave it provisional so its own brief can settle it.
    applyAssignedChildRole(
      siblingState,
      sibling,
      oldRole ?? "executor",
      oldRole === "reviewer"
    );
    siblingState.roleLatched = false;
  }
  agentState.roleLatched = true;
  if (agentState.role === "reviewer") {
    agentState.readOnly = true;
    agentState.readOnlyFromModeOnly = false;
  }

  if (parentState?.workfrontAssignments instanceof Set) {
    if (oldFrontPath) parentState.workfrontAssignments.delete(oldFrontPath);
    if (oldSiblingPath) parentState.workfrontAssignments.delete(oldSiblingPath);
    if (current.frontPath) parentState.workfrontAssignments.add(current.frontPath);
    if (sibling?.frontPath) parentState.workfrontAssignments.add(sibling.frontPath);
  }
  return "swapped";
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

function activeMissionAgentCount(state, rootId) {
  // Capacity is a property of the chat tree, not of one task inside it: a new
  // user turn changes workflowTaskId while the previous children are still
  // running, and filtering by taskId would hand the same tree a fresh budget.
  return state.delegations.filter(
    (entry) =>
      entry.rootId === rootId &&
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

const STOPPED_AGENT_STATES = new Set([
  "inactive",
  "idle",
  "completed",
  "cancelled",
  "canceled",
  "failed",
  "stopped",
  "aborted",
  "ended",
]);

/**
 * Returns true only when a started child is provably no longer running. A cancel
 * request is not proof: the child may still be tearing down. Settlement therefore
 * happens on observation (the tracked agent reports a stopped state, or the live
 * registry no longer lists it), and stays idempotent so a late subagent/end never
 * double-counts the slot.
 */
function isChildProvablyStopped(ctx, state, record) {
  if (!record?.childId) return record?.status === "reserved";
  const childState = state.agents.get(String(record.childId)) ?? null;
  const childAgent = childState?.agent ?? null;
  const reported = String(
    childAgent?.status ?? childAgent?.state ?? childState?.status ?? ""
  ).toLowerCase();
  if (STOPPED_AGENT_STATES.has(reported)) return true;
  // A live registry that does not list the child is evidence it has gone. When no
  // registry is available, absence proves nothing, so the record stays running.
  let liveAgents = null;
  try {
    const agentsSvc = ctx?.get?.("agents") ?? ctx?.agents ?? null;
    liveAgents = typeof agentsSvc?.list === "function" ? agentsSvc.list() : null;
  } catch {
    liveAgents = null;
  }
  if (!Array.isArray(liveAgents)) return false;
  return !liveAgents.some(
    (agent) => String(agent?.id ?? "") === String(record.childId)
  );
}

/**
 * Cold-resume liveness reconciliation. Restored records claim slots from a
 * previous process; if the host never delivered their subagent/end, those slots
 * would stay reserved forever and repeated restarts could fill the tree. When a
 * restored child is provably gone it is settled here; when liveness cannot be
 * proven the record is kept (conservative), and the counters are not touched
 * because this process never incremented them.
 */
function reconcileRestoredLiveness(ctx, state, rootId) {
  let settled = 0;
  for (const record of state.delegations) {
    if (record.rootId !== rootId) continue;
    if (record.status !== "running" && record.status !== "reserved") continue;
    if (!isChildProvablyStopped(ctx, state, record)) continue;
    record.status = record.status === "reserved" ? "aborted" : "completed";
    record.endedAt = Date.now();
    record.stopReason =
      record.stopReason ?? "no-longer-live-after-resume";
    const activeChildren = state.activeChildIdsByParent.get(record.parentId);
    if (activeChildren && record.childId) activeChildren.delete(record.childId);
    settled += 1;
  }
  return settled;
}

/**
 * Settles records whose start was cancelled as a capacity/depth backstop but
 * whose subagent/end may never arrive. Runs only on positive evidence that the
 * child stopped, so a still-running child keeps its slot.
 */
function settleStoppedCancelledRecords(ctx, state, parentId) {
  let settled = 0;
  for (const record of state.delegations) {
    if (
      record.parentId !== parentId ||
      record.status !== "running" ||
      !record.cancelRequestedAt ||
      !isChildProvablyStopped(ctx, state, record)
    ) {
      continue;
    }
    record.status = "cancelled";
    record.endedAt = Date.now();
    record.stopReason = record.stopReason ?? "cancelled-before-end";
    state.activeSubagentCount = Math.max(0, state.activeSubagentCount - 1);
    const activeChildren = state.activeChildIdsByParent.get(parentId);
    if (activeChildren && record.childId) activeChildren.delete(record.childId);
    settled += 1;
  }
  return settled;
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

const READ_ONLY_DIRECTIVE_RE =
  /\byou(?:\s+must)?\s+(?:are|'re|stay|remain)\s+(?:a\s+|an\s+|strictly\s+|fully\s+)?read-?only\b|\b(?:do\s+not|don't|never)\s+(?:modify|change|edit|write|touch)\s+(?:any\s+)?files?\b|\bread-?only\s+(?:task|work|mode|assignment|brief|mission)\b|\bthis\s+(?:task|brief|mission|assignment|front)\s+is\s+read-?only\b|\bn[aã]o\s+(?:modifique|altere|edite|escreva)\b|\bsomente\s+leitura\b|\bapenas\s+leitura\b/i;

// A bare imperative on its own line ("Stay read-only.", "Remain strictly
// read-only") addresses the reader without needing a pronoun.
const READ_ONLY_IMPERATIVE_LINE_RE =
  /^[\s>*\-]*(?:stay|remain)\s+(?:strictly\s+|fully\s+)?read-?only\b/im;

const READ_ONLY_ROLE_LINE_RE =
  /\bRole:\s*(?:Independent\s+)?(?:Read-?only\s+)?(?:Reviewer|Inspector|Researcher)\b|\bRole:\s*Read-?only\s+\w+/i;

// A `Role: Reviewer` mention that describes somebody else ("the child agent has
// Role: Reviewer") is prose, not an assignment to the addressee.
const THIRD_PERSON_ROLE_DESCRIPTION_RE =
  /\b(?:the|a|an|each|every|other|another|its|their|his|her|child|children|agent|agents|subagent|subagents|reviewer|reviewers|auditor|auditors)\b[^.\n]{0,48}\bRole:\s*(?:Independent\s+)?(?:Read-?only\s+)?(?:Reviewer|Inspector|Researcher)\b/i;

/**
 * Whether a brief explicitly assigns THIS agent a read-only role, rather than
 * merely mentioning a read-only reviewer in passing. Prose like "the reviewer
 * must stay read-only", "reviewer-isolation", "a read-only reviewer reviews your
 * work", or "the child agent has Role: Reviewer" describes someone else, so it
 * must not lock the addressee out of writes.
 */
function isExplicitReadOnlyAssignment(text, assignedBrief = null) {
  if (assignedBrief?.role === "reviewer") return true;
  const source = String(text ?? "");
  if (!source.trim()) return false;

  const declaredRole = findDeclaredRole(source);
  if (
    assignedBrief?.role === "coordinator" ||
    assignedBrief?.role === "executor" ||
    declaredRole === "coordinator" ||
    declaredRole === "executor"
  ) {
    return false;
  }
  // A whole-line role declaration naming a read-only role is the strongest
  // signal, but only when it is not describing another agent.
  const describesAnotherAgent =
    THIRD_PERSON_ROLE_DESCRIPTION_RE.test(source) ||
    /\b(?:the|a|an|each|every|other|another|its|their|his|her|child|children|agent|agents|subagent|subagents)\b[^.\n]{0,40}\bread-?only\b|\bread-?only\b[^.\n]{0,40}\b(?:reviewer|reviewers|auditor|auditors|child|children|agent|agents|subagent|subagents)\b/i.test(
      source
    );
  if (declaredRole === "reviewer" && !describesAnotherAgent) return true;
  if (!describesAnotherAgent && READ_ONLY_ROLE_LINE_RE.test(source)) return true;

  // Explicit imperative/directive addressed at this brief's reader.
  return (
    READ_ONLY_DIRECTIVE_RE.test(source) ||
    READ_ONLY_IMPERATIVE_LINE_RE.test(source)
  );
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
  let explicitReadOnly = false;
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
    if (typeof obj.mode === "string") {
      const normalizedMode = normalizeAgentMode(obj.mode);
      if (WORKFLOWS_MODES.includes(normalizedMode)) {
        mode = normalizedMode;
        isWorkflows = true;
      }
    }
    if (typeof obj.modeSeal === "string") {
      const sealedMode = normalizeAgentMode(obj.modeSeal);
      if (WORKFLOWS_MODES.includes(sealedMode)) {
        mode = sealedMode;
        isWorkflows = true;
      }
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
      const delegationHeaderRe = new RegExp(
        String.raw`\bmode\s*=\s*(${WORKFLOWS_MODE_ALTERNATION})\s+depth\s*=\s*(\d+)(?:\s+budget\s*=\s*\d+)?(?:\s+extra_budget\s*=\s*\d+)?`,
        "gi"
      );
      while ((m = delegationHeaderRe.exec(chunk)) !== null) {
        mode = m[1].toUpperCase();
        depth = Number(m[2]);
        isWorkflows = true;
      }
    }

    const workflowsTriggerRe = new RegExp(
      `\\$workflows(?:\\s+mode\\s*=\\s*(${WORKFLOWS_MODE_ALTERNATION}))?`,
      "gi"
    );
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

    const standaloneModeRe = new RegExp(
      `(?:^|\\n|\\s)mode\\s*=\\s*(${WORKFLOWS_MODE_ALTERNATION})\\b`,
      "gi"
    );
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

    // Only an explicit assignment to this addressee locks read-only. A bare
    // `Role: Reviewer` mention is handled inside the helper, which filters
    // third-person descriptions of another agent.
    if (isExplicitReadOnlyAssignment(chunkForRoleCues, assignedBrief)) {
      readOnly = true;
      explicitReadOnly = true;
    }
    const modeMatch = new RegExp(
      `(?:^|\\n|\\s)mode\\s*=\\s*(${WORKFLOWS_MODE_ALTERNATION})\\b`,
      "i"
    ).exec(chunk);
    if (modeMatch && normalizeAgentMode(modeMatch[1]) === "BUG.INV") {
      readOnly = true;
      explicitReadOnly = false;
    }
  }

  // A canonical child brief owns its assigned role. Scope prose in later turns
  // must not promote a default executor to coordinator (or demote a coordinator).
  if (assignedRole !== null) {
    isCoordinator = assignedRole === "coordinator";
    if (assignedRole === "reviewer") {
      readOnly = true;
      explicitReadOnly = true;
    }
  }

  const resolvedDepth = depth ?? 0;
  if (isReadOnlyMode(mode)) {
    readOnly = true;
    if (mode === "BUG.INV") explicitReadOnly = false;
  }
  if (resolvedDepth >= ABSOLUTE_MAX_DEPTH) {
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
    explicitReadOnly,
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
    advisories: [],
    handlers: {},
    httpHandlers: {},
    providerHealth: new Map(),
    rotations: [],
    // Derived mirrors kept for the client and the existing state contract: the
    // source of truth is `conversationExhaustion`, keyed by depth=0 root session.
    allWorkersExhausted: false,
    exhaustedReason: null,
    conversationExhaustion: new Map(),
    providerFailureStreaks: new Map(),
    providerFailures: [],
    providerNotices: [],
    providerWaits: [],
    exhaustionEvents: [],
    rootBrainRoute: null,
    selectedWorkerRoute: null,
    selectedWorkerRouteBySession: new Map(),
    workerRouteStatePath: null,
  };
  initProviderHealth(state, DEFAULT_WORKER_PROVIDERS);
  return state;
}

/**
 * Codes that are diagnostic only. They never deny a tool call, never steer the
 * agent and never cancel a child; each downgraded path appends one advisory to
 * `state.advisories` and continues. `state.violations` and `state.toolBlocks`
 * stay hard-deny-only.
 */
const ADVISORY_CODES = new Set([
  "WORKFRONT_PLAN_REQUIRED",
  "WORKFRONT_PLAN_AND_CREATION_SAME_RESPONSE",
  "WORKFRONT_PLAN_SHRANK",
  "INVALID_WORKFRONT_PLAN",
  "RECURSIVE_SUBFRONT_LIMIT_EXCEEDED",
  "UNPLANNED_WORKFRONT",
  "DUPLICATE_WORKFRONT_ASSIGNMENT",
  "WORKFRONT_ASSIGNMENT_REQUIRED",
  "WORKFRONT_STAGE_ORDER_REQUIRED",
  "WORKFRONT_RECEIPT_REQUIRED",
  "WORKFRONT_RECEIPT_MISMATCH",
  "WORKFRONT_START_COUNT_MISMATCH",
  "WORKFRONT_ASSIGNMENT_INCOMPLETE",
  "FABRICATED_RECEIPT_DESPACHADOS",
  "FABRICATED_RECEIPT_PROFUNDIDADE",
  "INVALID_NAO_DIVIDIDAS_REASON",
  "INVALID_TOPOLOGY_RECEIPT",
  "MULTI_FRONT_DELEGATION_REQUIRED",
  "BRIEF_FORBIDS_DELEGATION",
  "COORDINATOR_ROLE_REQUIRED",
  "ROLE_DELEGATION_DENIED",
  "WORKFRONT_DISPATCH_REQUIRED",
  "WORKFRONT_ADMISSION_REQUIRED",
  "SEQUENTIAL_IN_PARALLEL_PLAN",
  "WORKER_PROVIDER_UNREGISTERED",
  "WORKER_ROUTE_SKEW",
]);

/**
 * Advisories are diagnostics, not an audit log: a long session must not grow
 * one array without bound. The newest entries win; older ones are dropped.
 */
const MAX_ADVISORIES = 200;

function recordAdvisory(state, agentState, entry = {}) {
  if (!state || typeof state !== "object") return null;
  if (!Array.isArray(state.advisories)) state.advisories = [];
  const advisory = {
    agentId: entry.agentId ?? agentState?.agentId ?? "default",
    toolName: entry.toolName ?? null,
    code: String(entry.code ?? "UNKNOWN"),
    reason: String(entry.reason ?? ""),
    stage: Number.isFinite(Number(entry.stage))
      ? Number(entry.stage)
      : agentState?.latestWorkfrontPlan?.stage ?? null,
    depth: Number.isFinite(Number(entry.depth))
      ? Number(entry.depth)
      : Number(agentState?.depth ?? 0),
    timestamp: Date.now(),
  };
  state.advisories.push(advisory);
  if (state.advisories.length > MAX_ADVISORIES) {
    state.advisories.splice(0, state.advisories.length - MAX_ADVISORIES);
  }
  return advisory;
}

function isAdvisoryCode(code) {
  return ADVISORY_CODES.has(String(code ?? ""));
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
    mode: normalizeAgentMode(initial.mode) ?? null,
    role: initial.role ?? (Number(initial.depth ?? 0) === 0 ? "principal" : "executor"),
    modeSeal: initial.modeSeal ?? null,
    bugInvReproPath: initial.bugInvReproPath ?? null,
    // Set once the role comes from the parent's admission (or a persisted
    // admission record). After that, session text may not change it.
    roleLatched: Boolean(initial.roleLatched),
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
    sessionHighestCompletedStage: 0,
    validatedWorkfrontReceipts: new Map(),
    processedCompletedSteps: new Set(),
    workfrontAssignments: new Set(),
    unadmittedFrontStarts: 0,
    maxObservedSubtreeDepth: initial.depth ?? 0,
    waitingForChildren: false,
    receipts: [],
    runtimeGuidance: "",
    failedProvidersInStep: new Set(),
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

function normalizeTaskUserText(value) {
  return stripChildRelayAndSystemSegments(
    stripEmbeddedWorkflowRules(String(value ?? ""))
  ).trim();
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
      const content = normalizeTaskUserText(
        extractTextFromContent(message?.content ?? message?.text ?? message)
      );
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
        : sessionTask.content === extraTask.content ||
          sessionTask.content.includes(extraTask.content) ||
          extraTask.content.includes(sessionTask.content);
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
      if (authDepth > 0) sealAgentModeFromParent(enforcementState, agentState, agentObj);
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
    const baseWorkflowTaskId = typeof agentState.workflowTaskId === "string" ? agentState.workflowTaskId.replace(/(?:-r[a-z0-9]+)+$/i, "") : null;
    if (taskMarker && taskMarker !== baseWorkflowTaskId) {
      const previousTaskId = agentState.workflowTaskId;
      const hasOpenWorkfrontPlan = Boolean(
        agentState.latestWorkfrontPlan?.valid &&
          !agentState.completedWorkfrontStages.has(
            agentState.latestWorkfrontPlan.stage
          )
      );
      if (agentState.completedWorkfrontStages.size > 0) {
        agentState.sessionHighestCompletedStage = Math.max(
          agentState.sessionHighestCompletedStage ?? 0,
          ...agentState.completedWorkfrontStages
        );
      }
      agentState.workflowTaskId = taskMarker;
      agentState.workfrontPath = `${agentState.agentId}/${taskMarker}`;
      agentState.hasDivisibleScope = false;
      agentState.hasUserNoDelegateInstruction = false;
      if (hasOpenWorkfrontPlan) {
        const openStage = agentState.latestWorkfrontPlan.stage;
        if (previousTaskId && Array.isArray(enforcementState?.delegations)) {
          for (const entry of enforcementState.delegations) {
            if (
              entry.parentId === agentState.agentId &&
              entry.taskId === previousTaskId &&
              entry.planStage === openStage
            ) {
              entry.taskId = taskMarker;
            }
          }
        }
      } else {
        agentState.latestWorkfrontPlan = null;
        agentState.workfrontPlans.clear();
        agentState.completedWorkfrontStages.clear();
        agentState.validatedWorkfrontReceipts.clear();
        agentState.processedCompletedSteps.clear();
        agentState.workfrontAssignments.clear();
        agentState.unadmittedFrontStarts = 0;
      }
      const latestUserIndex = latestUserSessionMessageIndex(agentObj);
      if (latestUserIndex >= 0) {
        agentState.sessionMessageCursor = latestUserIndex + 1;
      }
    }
  }

  if (typeof agentObj?.mode === "string") {
    if (applyAgentMode(agentState, agentObj.mode)) {
      agentState.isWorkflows = true;
    }
  }
  sealAgentModeFromParent(enforcementState, agentState, agentObj);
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
    // Only the parent's own user content may declare the child's role; an
    // assistant/tool message in the child transcript is self-authored text.
    if (
      source &&
      typeof source === "object" &&
      ((source.role ?? source.author) === "assistant" ||
        (source.role ?? source.author) === "tool")
    ) {
      continue;
    }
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

  // An admitted child's role comes from its delegation record (admission or
  // settlement), never from brief text on the side: a brief that claims another
  // front must not be able to rewrite the role either.
  const admissionRecord =
    agentState.depth > 0
      ? enforcementState?.delegations?.findLast?.(
          (entry) =>
            entry.parentId === agentState.parentId &&
            entry.childId === agentState.agentId &&
            entry.admission === "workfront" &&
            entry.status !== "aborted"
        ) ?? null
      : null;

  if (sources.length > 0) {
    detected = detectWorkflowsContext(sources);
    if (detected.mode) {
      applyAgentMode(agentState, detected.mode);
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
      // A role already latched at admission is authoritative: later session text
      // must not promote an executor or demote a reviewer.
      if (agentState.roleLatched !== true) {
        agentState.isMultiFront = Boolean(detected.isMultiFront);
        agentState.isCoordinator = Boolean(detected.isCoordinator);
        if (
          agentState.depth > 0 &&
          !admissionRecord &&
          detected.role &&
          detected.role !== "principal"
        ) {
          agentState.role = detected.role;
        }
      }
      if (
        (agentState.role === "coordinator" || agentState.role === "reviewer") &&
        detected.hasDivisibleScope
      ) {
        agentState.hasDivisibleScope = true;
      }
    } else if (agentState.roleLatched !== true) {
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
    if (detected.explicitReadOnly) {
      agentState.readOnly = true;
      // An explicit read-only brief outlives a mode change, so it clears the
      // mode-derived marker: only a mode-derived lock may be lifted by a later
      // non-read-only mode.
      agentState.readOnlyFromModeOnly = false;
    } else if (detected.mode === "BUG.INV") {
      agentState.readOnly = true;
      agentState.readOnlyFromModeOnly = true;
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
  const modeIsReadOnly = isReadOnlyMode(agentState.mode);
  if (modeIsReadOnly) {
    agentState.readOnly = true;
    agentState.readOnlyFromModeOnly = true;
  } else if (agentState.readOnlyFromModeOnly) {
    agentState.readOnly = false;
    agentState.readOnlyFromModeOnly = false;
  }
  // A reviewer admitted by its parent stays read-only for its whole life: a later
  // mode change or session text must never lift it.
  if (agentState.roleLatched === true && agentState.role === "reviewer") {
    agentState.readOnly = true;
    agentState.readOnlyFromModeOnly = false;
  }
  if (assignedBrief?.validRole) {
    const reconciled = reconcileChildWorkfrontAssignment(
      enforcementState,
      agentState,
      assignedBrief,
      Boolean(detected?.explicitReadOnly)
    );
    // A brief that claims another child's front is recorded, and it must not
    // settle this child's identity either: it waits for its own front.
    if (reconciled === "none") {
      settleProvisionalAssignment(
        enforcementState,
        agentState,
        firstParentUserBrief(agentObj, extraMessagesOrPrompt) ?? "",
        Boolean(detected?.explicitReadOnly)
      );
    }
  } else if (agentState.depth > 0) {
    // A legal brief does not have to carry the canonical three-line header: a
    // provisional admission still has to settle on its first real brief, or it
    // would keep borrowing another role (and a reviewer's slot would stay
    // read-only forever). Only the parent's first user brief counts: the child's
    // own transcript must never feed its own admission role.
    const parentBriefText = firstParentUserBrief(agentObj, extraMessagesOrPrompt);
    if (parentBriefText) {
      settleProvisionalAssignment(
        enforcementState,
        agentState,
        parentBriefText,
        Boolean(detected?.explicitReadOnly)
      );
    }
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

    const delegationEntry = Array.isArray(state?.delegations)
      ? state.delegations.findLast(
          (entry) =>
            entry?.childId === idStr &&
            entry?.status !== "aborted" &&
            (entry?.rootId || entry?.parentId)
        )
      : null;
    if (delegationEntry?.rootId && !visited.has(String(delegationEntry.rootId))) {
      return String(delegationEntry.rootId);
    }
    let sessionObj = null;
    if (!parentObj) {
      try {
        const sessionsSvc = safeGetService(ctx, "sessions");
        if (typeof sessionsSvc?.get === "function") {
          sessionObj = sessionsSvc.get(idStr);
        }
      } catch {
        sessionObj = null;
      }
    }

    const nextParentId =
      parentState?.parentId ??
      parentObj?.parentId ??
      parentObj?.parentSessionId ??
      parentObj?.session?.header?.parentSession ??
      parentObj?.options?.parentSessionId ??
      sessionObj?.header?.parentSession ??
      delegationEntry?.parentId ??
      null;
    if (!nextParentId) {
      return idStr;
    }
    cursorId = nextParentId;
  }

  return lastSeenId;
}

/**
 * Stops every live worker under depth 0 of the ORIGIN chat tree. Without an
 * identifiable origin root there is no tree to stop, and stopping every worker
 * of the process would let one chat kill the others; in that case nothing is
 * interrupted. Best effort only: it can never throw into `agent/request-error`
 * or `tools/pre-execute`.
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
    if (!originRootId) return interrupted;

    for (const candidate of listLiveAgents(ctx, state)) {
      try {
        const candidateState =
          state.agents.get(String(candidate?.id ?? "")) ?? null;
        if (!(resolveAgentDepth(candidate, candidateState) > 0)) continue;

        {
          const candidateRootId = resolveRootAgentIdForLineage(
            ctx,
            state,
            candidate,
            candidateState
          );
          // Only this tree. A candidate whose lineage cannot be tied to the
          // origin root might belong to another chat, so it is left alone.
          if (candidateRootId !== originRootId) {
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
 * Steers the depth=0 root of the affected chat tree at most once per exhaustion
 * episode. The reason is always the caller's: it must describe THIS conversation,
 * never another chat's newest record. When the origin root is not identifiable
 * (or has no steer surface) the correction is skipped and recorded, so no other
 * chat is ever steered.
 */
async function steerRootOnExhaustion(
  ctx,
  state,
  reason = WORKER_EXHAUSTED_MESSAGE,
  originAgent = null,
  { cause = null } = {}
) {
  const steerText = buildExhaustionSteerText(reason);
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
  if (!originRootId) {
    // Without a resolvable origin root, steering ANY root would inject the stop
    // into an unrelated chat. Record the skipped correction and stop there.
    recordExhaustionEvent(state, {
      conversationId: null,
      agentId: String(originAgent?.id ?? "default"),
      provider: null,
      cause: cause ?? "unknown",
      attempts: 1,
      resetAt: null,
      reason,
      skipped: "lineage_unresolved",
    });
    return false;
  }
  const targetCandidates = candidates.filter(
    ({ agent: c, agentState: cs }) =>
      String(c?.id ?? cs?.agentId ?? "") === originRootId
  );
  if (targetCandidates.length === 0) {
    // The root exists but exposes no steer surface (or is not a candidate), so
    // the interrupt ran and the correction could not be delivered. Record it.
    recordExhaustionEvent(state, {
      conversationId: originRootId,
      agentId: originRootId,
      provider: null,
      cause: cause ?? "unknown",
      attempts: 1,
      resetAt: null,
      reason,
      skipped: "root_not_steerable",
    });
    return false;
  }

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
        content: [{ type: "text", text: steerText }],
        source: {
          kind: "delegation-enforcement",
          form: "correction",
          code: "ALL_WORKER_PROVIDERS_EXHAUSTED",
          ...(cause ? { cause } : {}),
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
      cause: cause ?? "unknown",
      timestamp: Date.now(),
      message: steerText,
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
  { excludeProviders = null, sessionId = null, depth = null } = {}
) {
  syncPersistedWorkerRouteFromDisk(state);
  const excluded = excludeProviders instanceof Set ? excludeProviders : null;
  const childDepth = normalizeWorkerRouteDepth(depth);

  // Fork affinity stays inside the child's own depth: the preferred provider
  // only wins while it is still the route selected for that depth.
  if (
    toolName === "subagent_fork" &&
    agentState?.depth >= 1 &&
    childDepth !== null &&
    normalizeWorkerRouteDepth(agentState.depth) === childDepth
  ) {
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
    const roster = getActiveWorkerRoster(state, sessionId, childDepth);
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
  return selectWorkerRoute(state, { excludeProviders, sessionId, depth: childDepth });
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
    const content = normalizeTaskUserText(
      extractTextFromContent(msg?.content ?? msg?.text ?? msg)
    );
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
      const baseExpectedTaskId = expectedTaskId.replace(/(?:-r[a-z0-9]+)+$/i, "");
      if (committedMarker !== baseExpectedTaskId) {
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
      agentState.sessionHighestCompletedStage = Math.max(
        agentState.sessionHighestCompletedStage ?? 0,
        receipt.etapa
      );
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
        if (
          plan.stage === 1 &&
          (agentState.completedWorkfrontStages.size > 0 ||
            (agentState.sessionHighestCompletedStage ?? 0) >= 1) &&
          [...agentState.workfrontPlans.keys()].every((stage) =>
            agentState.completedWorkfrontStages.has(stage)
          )
        ) {
          agentState.workfrontPlans.clear();
          agentState.completedWorkfrontStages.clear();
          agentState.validatedWorkfrontReceipts.clear();
          agentState.workfrontAssignments.clear();
          agentState.latestWorkfrontPlan = null;
          agentState.sessionHighestCompletedStage = 0;
          agentState.workflowTaskId = `${agentState.workflowTaskId ?? "task"}-r${Date.now().toString(36)}`;
          agentState.workfrontPath = `${agentState.agentId}/${agentState.workflowTaskId}`;
        }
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
        const highestKnownStage = Math.max(
          0,
          agentState.sessionHighestCompletedStage ?? 0,
          ...knownStages
        );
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
        if (nextPlan.stage === 1 && knownStages.length === 0) {
          agentState.sessionHighestCompletedStage = 0;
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
      modeSeal: agentState.modeSeal,
      bugInvReproPath: agentState.bugInvReproPath,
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

async function readHttpJsonBody(req) {
  if (!req || typeof req !== "object") return {};
  if (req.body !== undefined) {
    if (typeof req.body === "string") {
      return req.body.trim() ? JSON.parse(req.body) : {};
    }
    if (req.body && typeof req.body === "object") {
      return req.body;
    }
  }
  if (typeof req.on === "function") {
    const chunks = [];
    for await (const chunk of req) {
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
    }
    const raw = Buffer.concat(chunks).toString("utf8").trim();
    return raw ? JSON.parse(raw) : {};
  }
  return {};
}

function sendHttpJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  if (typeof res?.writeHead === "function") {
    res.writeHead(statusCode, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(body);
    return payload;
  }
  if (typeof res?.status === "function" && typeof res?.json === "function") {
    res.status(statusCode).json(payload);
    return payload;
  }
  if (res && typeof res === "object") {
    res.statusCode = statusCode;
    if (typeof res.setHeader === "function") {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Cache-Control", "no-store");
    }
    if (typeof res.end === "function") {
      res.end(body);
    } else {
      res.body = payload;
    }
  }
  return payload;
}

function safeGetService(ctx, serviceName) {
  if (!ctx || (typeof ctx !== "object" && typeof ctx !== "function")) {
    return null;
  }
  if (typeof ctx.get === "function") {
    try {
      const active = ctx.get(serviceName);
      if (active !== undefined && active !== null) return active;
    } catch {
      // Ignore strict lookup errors
    }
    try {
      const unstrict = ctx.get(serviceName, false);
      if (unstrict !== undefined && unstrict !== null) return unstrict;
    } catch {
      // Ignore non-strict lookup errors
    }
    return null;
  }
  try {
    return ctx[serviceName] ?? null;
  } catch {
    return null;
  }
}

/**
 * Whether the runtime still registers this LLM provider. A persisted worker
 * route can outlive the plugin that served it: when a runtime upgrade disables
 * the incompatible plugin, the route keeps naming a provider nobody serves.
 * Imposing such a route violates the core rule that a request may not change the
 * route step preparation already fixed, and the worker dies before its first
 * model call. Unknown service state counts as registered so a missing `llm`
 * service never silently rewrites routing.
 */
async function isLlmProviderRegistered(ctx, providerId) {
  const id = typeof providerId === "string" ? providerId.trim() : "";
  if (!id) return true;
  const llm = safeGetService(ctx, "llm");
  if (!llm || typeof llm.listProviders !== "function") return true;
  let providers;
  try {
    providers = await Promise.resolve(llm.listProviders());
  } catch {
    return true;
  }
  if (!Array.isArray(providers) || providers.length === 0) return true;
  return providers.some(
    (entry) => (typeof entry === "string" ? entry : entry?.id) === id
  );
}

/**
 * Push the operator's worker route into the child Agent's own model selection
 * before its first step. This is the only supported moment: the core fixes the
 * route while preparing the step, and any later change is refused with
 * "use agent.model.select() before step preparation". A spawn whose tool
 * arguments were not rewritten (old chat, explicit caller model, or a frozen
 * argument object) would otherwise die on its first request. The options
 * mutation is a fallback for a host that exposes no selection service; both are
 * best-effort, and agent/request still refuses to trade a prepared route for a
 * different one.
 */
function applyWorkerSelectionBeforeStep(agent, route) {
  if (!route || !route.provider || !route.model) return false;
  const selection = {
    provider: route.provider,
    model: route.model,
    ...(route.reasoningEffort
      ? { reasoningEffort: route.reasoningEffort }
      : {}),
  };
  try {
    const model = agent?.model;
    if (model && typeof model.select === "function") {
      const pending = model.select(selection);
      if (pending && typeof pending.catch === "function") {
        pending.catch(() => {});
      }
      return true;
    }
  } catch {
    // Fall through to the writable-options fallback.
  }
  try {
    if (agent?.options && typeof agent.options === "object") {
      agent.options.provider = route.provider;
      agent.options.model = route.model;
      if (route.reasoningEffort) {
        agent.options.reasoningEffort = route.reasoningEffort;
      }
      return true;
    }
  } catch {
    // No writable selection surface: the request guard keeps the prepared route.
  }
  return false;
}

/**
 * Synchronous twin of {@link isLlmProviderRegistered} for the creation hooks,
 * which cannot await. Unknown or asynchronous service state counts as
 * registered so a missing listing never blocks a configured route.
 */
function isLlmProviderRegisteredSync(ctx, providerId) {
  const id = typeof providerId === "string" ? providerId.trim() : "";
  if (!id) return true;
  const llm = safeGetService(ctx, "llm");
  if (!llm || typeof llm.listProviders !== "function") return true;
  let providers;
  try {
    providers = llm.listProviders();
  } catch {
    return true;
  }
  if (!Array.isArray(providers) || providers.length === 0) return true;
  return providers.some(
    (entry) => (typeof entry === "string" ? entry : entry?.id) === id
  );
}

function extractRequestSessionId(req, body = null) {
  if (typeof body?.sessionId === "string" && body.sessionId.trim()) {
    return body.sessionId.trim();
  }
  if (typeof req?.query?.sessionId === "string" && req.query.sessionId.trim()) {
    return req.query.sessionId.trim();
  }
  if (typeof req?.url === "string" && req.url.includes("?")) {
    try {
      const parsedUrl = new URL(req.url, "http://localhost");
      const param = parsedUrl.searchParams.get("sessionId");
      if (typeof param === "string" && param.trim()) {
        return param.trim();
      }
    } catch {
      // Ignore malformed request URL
    }
  }
  return null;
}

function readRequestedWorkerDepth(body) {
  if (!body || typeof body !== "object" || !("depth" in body)) {
    return { ok: true, depth: null };
  }
  if (body.depth === undefined || body.depth === null || body.depth === "") {
    return { ok: true, depth: null };
  }
  const depth = normalizeWorkerRouteDepth(body.depth);
  return depth === null ? { ok: false, depth: null } : { ok: true, depth };
}

/**
 * Compatibility view for the old single-route reader. `current` is set only
 * when both depths carry the same explicit route. `effective` is that shared
 * effective route, or depth 1's effective route when the two differ.
 */
function buildWorkerRouteView(state, sessionId = null) {
  const defaultRoute = DEFAULT_WORKER_PROVIDERS[0];
  const effectiveFor = (depth) =>
    selectWorkerRoute(state, { sessionId, depth }) ??
    getSelectedWorkerRouteForSession(state, sessionId, depth) ??
    defaultRoute;
  // selectWorkerRoute syncs the persisted file before the snapshot is read.
  // When the two effective routes match, depth 1's route is that shared route;
  // when they differ, the legacy reader still receives depth 1's.
  const effectiveDepth1 = effectiveFor(1);
  effectiveFor(2);
  const routes = getSelectedWorkerRoutesForSession(state, sessionId);
  return {
    routes,
    current: workerRoutesEqual(routes.depth1, routes.depth2) ? routes.depth1 : null,
    effective: effectiveDepth1,
    defaultRoute,
  };
}

async function buildWorkerModelCatalog(ctx, state, sessionId = null) {
  const defaultRoute = DEFAULT_WORKER_PROVIDERS[0];
  const llm = safeGetService(ctx, "llm");
  const groups = [];

  if (llm && typeof llm.listProviders === "function") {
    let rawProviders = [];
    try {
      rawProviders = (await Promise.resolve(llm.listProviders())) ?? [];
    } catch {
      rawProviders = [];
    }
    for (const providerEntry of Array.isArray(rawProviders)
      ? rawProviders
      : []) {
      const providerId =
        typeof providerEntry?.id === "string" ? providerEntry.id.trim() : "";
      if (!providerId) continue;
      const providerName =
        typeof providerEntry?.name === "string" && providerEntry.name.trim()
          ? providerEntry.name.trim()
          : providerId;
      let rawModels = [];
      try {
        if (typeof llm.listModels === "function") {
          rawModels = (await Promise.resolve(llm.listModels(providerId))) ?? [];
        }
      } catch {
        rawModels = [];
      }
      const models = [];
      for (const modelEntry of Array.isArray(rawModels) ? rawModels : []) {
        const modelId =
          typeof modelEntry?.id === "string"
            ? modelEntry.id.trim()
            : typeof modelEntry === "string"
            ? modelEntry.trim()
            : "";
        if (!modelId) continue;
        const modelName =
          typeof modelEntry?.name === "string" && modelEntry.name.trim()
            ? modelEntry.name.trim()
            : modelId;
        let efforts = [];
        let defaultEffort = null;
        try {
          const info =
            typeof llm.resolveModelInfo === "function"
              ? await Promise.resolve(llm.resolveModelInfo(providerId, modelId))
              : modelEntry;
          const reasoning = info?.reasoning ?? modelEntry?.reasoning ?? null;
          if (Array.isArray(reasoning?.efforts)) {
            efforts = reasoning.efforts
              .map((entry) =>
                typeof entry === "string"
                  ? entry.trim()
                  : typeof entry?.id === "string"
                  ? entry.id.trim()
                  : ""
              )
              .filter(Boolean);
          }
          const rawDefaultEffort =
            reasoning?.defaultEffort ?? reasoning?.default ?? null;
          if (
            typeof rawDefaultEffort === "string" &&
            rawDefaultEffort.trim()
          ) {
            defaultEffort = rawDefaultEffort.trim();
          } else if (efforts.length > 0) {
            defaultEffort = efforts.at(-1);
          }
        } catch {
          efforts = [];
          defaultEffort = null;
        }
        models.push({
          id: modelId,
          name: modelName,
          efforts,
          defaultEffort,
        });
      }
      if (models.length > 0) {
        groups.push({
          id: providerId,
          name: providerName,
          models,
        });
      }
    }
  }

  let defaultGroup = groups.find((group) => group.id === defaultRoute.provider);
  if (!defaultGroup) {
    defaultGroup = {
      id: defaultRoute.provider,
      name: "OpenAI Codex",
      models: [],
    };
    groups.unshift(defaultGroup);
  }
  if (!defaultGroup.models.some((model) => model.id === defaultRoute.model)) {
    defaultGroup.models.unshift({
      id: defaultRoute.model,
      name: "GPT-6 Luna",
      efforts: ["low", "medium", "high", "xhigh", "max"],
      defaultEffort: defaultRoute.reasoningEffort,
    });
  }

  const view = buildWorkerRouteView(state, sessionId);
  return {
    ok: true,
    sessionId,
    groups,
    routes: view.routes,
    current: view.current,
    effective: view.effective,
    defaultRoute: view.defaultRoute,
  };
}

/**
 * Cordis plugin entrypoint for DeepSeek Harness (`dsh-delegation-enforcement`).
 */
export function apply(ctx, config = {}) {
  const state = getEnforcementState(ctx);
  const explicitWorkerProviders =
    Array.isArray(config.workerProviders) && config.workerProviders.length > 0
      ? config.workerProviders
      : null;
  if (explicitWorkerProviders) {
    // An explicitly configured roster must be honest: silently dropping an entry
    // with a missing model would route that provider to the host default model.
    explicitWorkerProviders.forEach((entry, index) => {
      if (!normalizeWorkerRoute(entry)) {
        throw new Error(
          `dsh-delegation-enforcement: invalid workerProviders entry at index ${index}: both provider and model must be non-empty strings.`
        );
      }
    });
  }
  const workerProviders = explicitWorkerProviders ?? DEFAULT_WORKER_PROVIDERS;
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
    // Safety net only: retryable failures belong to the native retry layer, so
    // this limit is high enough not to compete with it.
    maxConsecutiveProviderFailures: resolveMaxConsecutiveProviderFailures(config),
    // 0 = off. It is only a switch that enables waiting out an UPSTREAM
    // concurrency refusal; it is not a local counter and never gates routing by
    // the number of active subagents this process happens to have.
    maxConcurrentPerProvider: resolveMaxConcurrentPerProvider(config),
  };
  state.workerRouteStatePath = resolveWorkerRouteStatePath(config);
  const recordCurrentDiskMtime = () => {
    if (!state.workerRouteStatePath) return;
    try {
      if (existsSync(state.workerRouteStatePath)) {
        const st = statSync(state.workerRouteStatePath);
        if (st.isFile()) {
          state._lastLoadedRouteMtimeMs = st.mtimeMs;
        }
      }
    } catch {
      // Ignore stat errors
    }
  };
  if (!(state.selectedWorkerRouteBySession instanceof Map)) {
    state.selectedWorkerRouteBySession = new Map();
  }
  if (config.selectedWorkerRoute !== undefined) {
    // An explicit global route wins, but it must not discard per-chat choices
    // already persisted on disk: those other chats keep their own model.
    if (state.workerRouteStatePath) {
      const parsed = readPersistedWorkerRouteResult(state.workerRouteStatePath);
      if (parsed.ok) {
        state.selectedWorkerRouteBySession = parsed.bySession;
        state._lastLoadedRouteMtimeMs = parsed.mtimeMs;
      }
    }
    state.selectedWorkerRoute = coerceStoredWorkerRoute(config.selectedWorkerRoute);
    recordCurrentDiskMtime();
  } else if (
    Array.isArray(config.workerProviders) &&
    config.workerProviders.length > 0
  ) {
    state.selectedWorkerRoute = null;
    state.selectedWorkerRouteBySession.clear();
    recordCurrentDiskMtime();
  } else if (state.workerRouteStatePath) {
    const parsed = readPersistedWorkerRouteResult(state.workerRouteStatePath);
    if (parsed.ok) {
      state.selectedWorkerRoute = parsed.route;
      state.selectedWorkerRouteBySession = parsed.bySession;
      state._lastLoadedRouteMtimeMs = parsed.mtimeMs;
    } else {
      state.selectedWorkerRoute = null;
      state.selectedWorkerRouteBySession.clear();
    }
  } else if (config.resetSelectedWorkerRoute === true) {
    state.selectedWorkerRoute = null;
    state.selectedWorkerRouteBySession.clear();
  }
  initProviderHealth(state, getAllConfiguredAndSelectedWorkerRoutes(state));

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
          if (typeof data?.mode === "string") {
            applyAgentMode(agentState, data.mode);
          }
          if (
            agentState.depth === 0
              ? data?.role === "principal"
              : WORKFLOWS_AGENT_ROLES.includes(data?.role) &&
                data.role !== "principal"
          ) {
            agentState.role = data.role;
            // A persisted admission record is authoritative on cold resume, but a
            // provisional admission is not: it was only a capacity match and its
            // real brief still has to settle the role.
            if (agentState.depth > 0 && data?.provisional !== true) {
              agentState.roleLatched = true;
            }
            if (data.role === "reviewer" && data?.provisional !== true) {
              agentState.readOnly = true;
            }
          }
          if (data?.isWorkflows === true) {
            agentState.isWorkflows = true;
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
              const existing = state.delegations.find(
                (current) =>
                  current.parentId === entry.parentId &&
                  current.runId === entry.runId
              );
              if (existing) Object.assign(existing, entry);
              else state.delegations.push({ ...entry });
            }
          }
          if (typeof data?.modeSeal === "string") {
            const restoredSeal = normalizeAgentMode(data.modeSeal);
            if (WORKFLOWS_MODES.includes(restoredSeal)) {
              agentState.modeSeal = restoredSeal;
              applyAgentMode(agentState, restoredSeal);
            }
          }
          if (data?.parentId) agentState.parentId = String(data.parentId);
          if (typeof data?.bugInvReproPath === "string") {
            agentState.bugInvReproPath = normalizeBugInvPath(data.bugInvReproPath);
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
              new Set(plan.ids).size === plan.ids.length;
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
      // Restored slots must match reality: a record whose child no longer exists
      // (host never delivered its end, or the process restarted) is settled, so
      // repeated restarts cannot accumulate phantom reservations up to the cap.
      const restoredRootId =
        resolveRootAgentIdForLineage(ctx, state, agent, agentState) ??
        agentState.agentId ??
        agentId;
      reconcileRestoredLiveness(ctx, state, restoredRootId);
    }

    // The spawn's tool arguments are not a reliable route carrier: the core
    // fixes the child's model before its first step, and a route proposed later
    // by agent/request is refused ("use agent.model.select() before step
    // preparation"). Select the operator's worker route here, while the child
    // still has no prepared step. Depth 0 keeps the user's own model.
    if (agentState.depth >= 1 && agentState.depth <= agentState.maxDepth) {
      const rootId =
        resolveRootAgentIdForLineage(ctx, state, agent, agentState) ?? agentId;
      const selectionRoute = selectWorkerRoute(state, {
        sessionId: rootId,
        depth: agentState.depth,
      });
      // Selecting a route this runtime cannot serve would only move the failure
      // from the spawn to the first request, so keep the spawn's own route then.
      // The allowlist is a spawn-time gate, not a model-selection gate, so it is
      // deliberately not consulted here: its projection can still be empty while
      // the settings plugin appends it in its own creation listener.
      if (
        selectionRoute &&
        isLlmProviderRegisteredSync(ctx, selectionRoute.provider)
      ) {
        applyWorkerSelectionBeforeStep(agent, selectionRoute);
      }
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
    if (agentState.depth > 0) {
      const inheritedSeal = sealAgentModeFromParent(state, agentState, agent);
      if (inheritedSeal) {
        agentState.readOnlyFromModeOnly = true;
        agentState.readOnly = true;
      } else if (agentState.modeSeal) {
        applyAgentMode(agentState, agentState.modeSeal);
      }
    }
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
    }

    if (agentState._steeredPending) {
      agentState._steeredPending = false;
    } else if (isTurnStartStep) {
      agentState.turnIndex += 1;
      agentState.correctionCount = 0;
    }

    // Reclaim a slot from a cancelled start whose end never arrived, but only
    // once the child is provably stopped.
    if (isTurnStartStep || isFreshStep) {
      settleStoppedCancelledRecords(ctx, state, agentId);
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
          : "Executor (assigned bounded scope; completes directly unless 2-3 independent subfronts emerge)";
      const terminalReceiptGuidance =
        agentState.isWorkflows &&
        ["DELIVER", "BUG.INV", "RESEARCH"].includes(agentState.mode) &&
        agentState.depth >= maxDepth
          ? "\nA topologia receipt per stage is optional bookkeeping; it helps you and the parent follow the mission. At the terminal depth, closing undispatched work with `limite_profundidade` is optional."
          : "";
      const baseGuidance = `[dsh-delegation-enforcement] depth=${agentState.depth}/${maxDepth} (${roleDesc}) mode=${agentState.mode ?? "PLANNING"}\n${buildRulesRootLine(rulesRoot)}${terminalReceiptGuidance}`;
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
    const agentDepth = effectiveAgentDepth(agent, agentState);
    // A reviewer is read-only because of the role it was admitted with, not
    // because a Workflows marker happened to be restored on this turn: after a
    // cold resume the marker may be missing while the role is still reviewer.
    const isReviewerRole = agentState.role === "reviewer";
    const isReadOnlyAgent =
      isReadOnlyMode(activeMode) ||
      agentState.readOnly === true ||
      isReviewerRole;
    const bugInvWriteEligible =
      activeMode === "BUG.INV" && agentDepth === 0 && !isReviewerRole;
    const normalizedWritePath = normalizeBugInvPath(args?.file_path ?? args?.path);
    const isBugInvUnsupportedWriteTool =
      toolName === "apply_patch" ||
      (toolName === "str_replace_editor" && args?.command !== "view");
    const isFileModificationTool =
      toolName === "write" ||
      toolName === "edit" ||
      isBugInvUnsupportedWriteTool;
    const isBugInvShellTool = ["pwsh", "shell", "bash"].includes(toolName.toLowerCase());

    if (isReviewerRole && !isReviewerReadOnlyToolCall(toolName, args)) {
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

    if (
      activeMode === "BUG.INV" &&
      isBugInvUnsupportedWriteTool &&
      !isReviewerRole
    ) {
      const reason =
        "Permission blocked by dsh-delegation-enforcement: BUG.INV only allows the principal agent to write one reproduction test file.";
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

    if (
      activeMode === "BUG.INV" &&
      isBugInvShellTool &&
      (!bugInvWriteEligible || !bugInvShellCommandAllowed(args))
    ) {
      const reason =
        "Permission blocked by dsh-delegation-enforcement: BUG.INV shell is limited to read-only commands and test runners.";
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

    // 3. Enforce read-only file modification block in PLANNING / RESEARCH / readOnly agents
    if (
      isReadOnlyAgent &&
      (isFileModificationTool || (activeMode === "BUG.INV" && isBugInvShellTool))
    ) {
      let allowedBugInvWrite = false;
      let reason;
      if (activeMode === "BUG.INV") {
        if (isBugInvShellTool) {
          if (bugInvWriteEligible && bugInvShellCommandAllowed(args)) {
            allowedBugInvWrite = true;
          } else {
            reason =
              "Permission blocked by dsh-delegation-enforcement: BUG.INV shell is limited to read-only commands and test runners.";
          }
        } else if (isBugInvUnsupportedWriteTool || !bugInvWriteEligible) {
          reason =
            "Permission blocked by dsh-delegation-enforcement: BUG.INV only allows the principal agent to write one reproduction test file.";
        } else {
          const modificationPath = normalizedWritePath;
          if (isReproTestPath(modificationPath)) {
            if (!agentState.bugInvReproPath) {
              if (toolName === "write") {
                agentState.bugInvReproPath = modificationPath;
                allowedBugInvWrite = true;
              }
            } else if (modificationPath === agentState.bugInvReproPath) {
              allowedBugInvWrite = true;
            }
          }
          if (!allowedBugInvWrite) {
            reason =
              "Permission blocked by dsh-delegation-enforcement: BUG.INV only allows the principal agent to write one reproduction test file.";
          }
        }
      } else {
        reason =
          activeMode === "PLANNING"
            ? "Permission blocked by dsh-delegation-enforcement: PLANNING mode is strictly read-only and cannot modify files."
            : "Permission blocked by dsh-delegation-enforcement: read-only mode/agent cannot modify files.";
      }
      if (!allowedBugInvWrite) {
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
    }

    // Delegation bookkeeping: every child-creating call reserves before next(),
    // with or without a workfront plan. Workfront/topologia bookkeeping is
    // advisory; only role safety and depth deny here.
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
            !shrinksPreviousPlan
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
          : [resolveChildRoleAssignment(
              assignedChildPrompt,
              activeMode,
              agentState.depth + 1
            )].map((assignment) => ({
              ...assignment,
              prompt: assignedChildPrompt,
            }));
      const frontIds = assignments
        .map((assignment) => assignment.frontId)
        .filter(Boolean);
      const childDepth = agentState.depth + 1;
      const advise = (code, reason, extra = {}) =>
        recordAdvisory(state, agentState, {
          agentId,
          toolName,
          code,
          reason,
          stage: extra.stage ?? plan?.stage ?? null,
          depth: extra.depth ?? agentState.depth,
        });

      // Hard role safety. A brief that only carries role=reviewer|executor must
      // still be enforced, so the tolerant extraction feeds these checks.
      const invalidRole = assignments.find(
        (assignment) =>
          !assignment.validRole ||
          (assignment.role === "coordinator" && childDepth >= maxDepth)
      );
      if (invalidRole) {
        const reason = `Delegation blocked: child role must be coordinator, executor, or reviewer; coordinators cannot be assigned at depth=${maxDepth}. The principal role belongs to the depth=0 agent.`;
        state.toolBlocks.push({
          agentId,
          toolName,
          code: "INVALID_DELEGATION_ROLE",
          reason,
          timestamp: Date.now(),
        });
        return {
          kind: "deny",
          reason,
          info: { name: "DelegationRoleError", code: "INVALID_DELEGATION_ROLE" },
        };
      }
      if (
        agentState.role === "reviewer" &&
        assignments.some((assignment) => assignment.role !== "reviewer")
      ) {
        const reason =
          "Delegation blocked: independent reviewers may delegate audit fronts only to role=reviewer children, which remain read-only and independent.";
        state.toolBlocks.push({
          agentId,
          toolName,
          code: "REVIEWER_CHILD_ROLE_REQUIRED",
          reason,
          timestamp: Date.now(),
        });
        return {
          kind: "deny",
          reason,
          info: {
            name: "DelegationRoleError",
            code: "REVIEWER_CHILD_ROLE_REQUIRED",
          },
        };
      }

      // Advisory workfront-plan bookkeeping. None of these paths deny, steer or
      // cancel; each appends exactly one advisory and the call continues.
      const advisoryOnlyChecks = [];
      // Executors own a bounded front and normally complete it directly; the
      // escape valve keeps a discovered 2-3 subfront split legal while recording
      // the role deviation as a diagnostic, never as a block.
      if (
        agentState.role !== "principal" &&
        agentState.role !== "coordinator" &&
        agentState.role !== "reviewer"
      ) {
        advisoryOnlyChecks.push([
          "ROLE_DELEGATION_DENIED",
          `Role=${agentState.role} at depth=${agentState.depth} delegated a child agent; executors normally complete bounded fronts directly and split at depth<${maxDepth} only when genuinely independent subfronts emerge inside their scope.`,
        ]);
      }
      if (!plan || !plan.valid) {
        advisoryOnlyChecks.push([
          "WORKFRONT_PLAN_REQUIRED",
          agentState.depth === 0
            ? "No completed assistant response carries a valid `workfronts etapa=<1-6> ids=<a,b>` plan. Recording one before dispatch makes the split legible; it is optional."
            : "No valid `workfronts etapa=<1-6> ids=<a,b>` plan is available from an earlier response or this step. Recording one before dispatch is optional bookkeeping.",
        ]);
        // Without an authorizing plan, a declared front cannot belong to one; the
        // dispatch still proceeds, so this is recorded rather than enforced.
        const declaredFronts = [...new Set(frontIds)].filter(Boolean);
        if (declaredFronts.length > 0) {
          advisoryOnlyChecks.push([
            "UNPLANNED_WORKFRONT",
            `Front(s) ${declaredFronts.join(", ")} are declared without an authorizing workfront plan; the dispatch still proceeds.`,
          ]);
        }
      } else {
        const previousPlan = agentState.workfrontPlans.get(plan.stage);
        if (
          previousPlan &&
          previousPlan.ids.some((id) => !plan.ids.includes(id))
        ) {
          advisoryOnlyChecks.push([
            "WORKFRONT_PLAN_SHRANK",
            `Workfront plan for etapa=${plan.stage} dropped previously declared ids; the recorded plan keeps the union.`,
          ]);
        }
        if (frontIds.length === 0) {
          advisoryOnlyChecks.push([
            "WORKFRONT_ASSIGNMENT_REQUIRED",
            "The child brief carries no `front=<id>` line, so this dispatch is not tied to a recorded front. Declaring one is optional bookkeeping.",
          ]);
        }
        const duplicateFront = frontIds.find(
          (frontId, index) => frontIds.indexOf(frontId) !== index
        );
        if (duplicateFront) {
          advisoryOnlyChecks.push([
            "DUPLICATE_WORKFRONT_ASSIGNMENT",
            `Front=${duplicateFront} is started more than once in this call; reusing the existing agent/context for a front keeps its work unique.`,
          ]);
        }
        for (const assignment of assignments) {
          if (!assignment.frontId) continue;
          if (!plan.ids.includes(assignment.frontId)) {
            advisoryOnlyChecks.push([
              "UNPLANNED_WORKFRONT",
              `Front=${assignment.frontId} is not in the etapa=${plan.stage} plan; the dispatch still proceeds.`,
            ]);
          }
          const frontPath = workfrontPathFor(
            agentState,
            assignment.frontId,
            resolveRootAgentIdForLineage(ctx, state, agent, agentState) ??
              agentId
          );
          if (
            hasAssignedWorkfront(
              state,
              resolveRootAgentIdForLineage(ctx, state, agent, agentState) ??
                agentId,
              frontPath
            )
          ) {
            advisoryOnlyChecks.push([
              "DUPLICATE_WORKFRONT_ASSIGNMENT",
              `Front=${assignment.frontId} was already assigned in this task tree; reuse its agent/context or define a new front.`,
            ]);
          }
        }
        const mergedPlanIds = previousPlan
          ? [...new Set([...previousPlan.ids, ...plan.ids])]
          : plan.ids;
        plan.ids = mergedPlanIds;
        agentState.workfrontPlans.set(plan.stage, plan);
        agentState.latestWorkfrontPlan = plan;
      }
      if (childDepth < maxDepth) {
        for (const assignment of assignments) {
          const briefScope = inspectDelegationBriefScope(assignment.prompt ?? "");
          if (
            (assignment.role === "coordinator" ||
              assignment.role === "reviewer") &&
            briefScope.forbidsDelegation
          ) {
            advisoryOnlyChecks.push([
              "BRIEF_FORBIDS_DELEGATION",
              `The ${assignment.role} brief forbids child delegation or presets despachados=0/:unica, which limits the child's own room to divide its scope.`,
            ]);
          }
          if (
            assignment.role === "executor" &&
            briefScope.hasDivisibleScope
          ) {
            advisoryOnlyChecks.push([
              "COORDINATOR_ROLE_REQUIRED",
              "This brief spans multiple independent deliverables/files; role=coordinator on line 3 usually lets the child decompose them in parallel.",
            ]);
          }
        }
      }
      for (const [code, reason] of advisoryOnlyChecks) {
        advise(code, reason);
      }

      // Reservation bookkeeping for the whole tree: one reservation per child
      // this call will create, so each start can be matched to its front and
      // role. Capacity itself is unbounded (no activation ceiling).
      const rootId =
        resolveRootAgentIdForLineage(ctx, state, agent, agentState) ?? agentId;
      const reservationCount =
        toolName === "workflow"
          ? Math.max(1, workflowAgentCalls)
          : 1;
      const reservationAssignments =
        assignments.length > 0
          ? assignments
          : [{ frontId: null, role: agentState.role === "reviewer" ? "reviewer" : "executor" }];
      for (let index = 0; index < reservationCount; index += 1) {
        const assignment =
          reservationAssignments[index % reservationAssignments.length];
        const frontId =
          index < reservationAssignments.length
            ? assignment.frontId ?? null
            : null;
        const frontPath = frontId
          ? workfrontPathFor(agentState, frontId, rootId)
          : null;
        workfrontReservations.push({
          runId: `reservation-${newInjectedMessageId()}`,
          childId: null,
          parentId: agentId,
          rootId,
          taskId: agentState.workflowTaskId,
          role: assignment.role,
          frontId,
          frontPath,
          planStage: frontId ? plan?.stage ?? null : null,
          status: "reserved",
          startedAt: null,
          endedAt: null,
          stopReason: null,
          admission: "workfront",
        });
      }

    }

    // 5. Workflow parallel composition is advisory: awaiting independent agents
    // sequentially still runs correctly, so it is recorded, never denied.
    if (toolName === "workflow") {
      const verdict = inspectWorkflow(args);
      if (verdict.violation) {
        recordAdvisory(state, agentState, {
          agentId,
          toolName,
          code: "SEQUENTIAL_IN_PARALLEL_PLAN",
          reason: verdict.reason,
          depth: agentState.depth,
        });
      }
    }

    // 5b. A safety-net hold also covers send_message: inside the announced stop
    // window the Brain must not reactivate an interrupted child and bypass the
    // stop. A definitive exhaustion record is NOT a send_message gate; the hold
    // is the only reason added here.
    if (toolName === "send_message") {
      const sendConversationId =
        resolveRootAgentIdForLineage(ctx, state, agent, agentState) ?? agentId;
      pruneStaleConversationExhaustion(state, {});
      const holdRecord = getConversationExhaustion(state, sendConversationId);
      if (isConversationHoldActive(holdRecord)) {
        const holdReason = holdRecord?.reason ?? WORKER_EXHAUSTED_RETURN_REASON;
        state.toolBlocks.push({
          agentId,
          toolName,
          code: "ALL_WORKER_PROVIDERS_EXHAUSTED",
          cause: "safety_net_hold",
          reason: holdReason,
          timestamp: Date.now(),
        });
        return {
          kind: "deny",
          reason: holdReason,
          info: {
            name: "WorkerProviderUnavailableError",
            code: "ALL_WORKER_PROVIDERS_EXHAUSTED",
            cause: "safety_net_hold",
          },
        };
      }
    }

    // 6. Worker brain routing: a conversation-scoped exhaustion stops only its
    // own chat, and a temporary provider condition never denies delegation.
    if (isDelegationTool) {
      const sessionRootId =
        resolveRootAgentIdForLineage(ctx, state, agent, agentState) ?? agentId;
      pruneStaleConversationExhaustion(state, {});
      const conversationRecord = getConversationExhaustion(
        state,
        sessionRootId
      );
      if (conversationRecord) {
        // A safety-net hold denies even while a route is selectable: the chat was
        // just told to stop, so the gate must not reopen on the next call.
        const holdActive = isConversationHoldActive(conversationRecord);
        const recoveredRoute = holdActive
          ? null
          : selectWorkerRoute(state, {
              sessionId: sessionRootId,
              depth: agentState.depth + 1,
            });
        if (!recoveredRoute) {
          const blockedReason =
            conversationRecord.reason ?? WORKER_EXHAUSTED_RETURN_REASON;
          state.toolBlocks.push({
            agentId,
            toolName,
            code: "ALL_WORKER_PROVIDERS_EXHAUSTED",
            cause: conversationRecord.cause,
            reason: blockedReason,
            timestamp: Date.now(),
          });
          return {
            kind: "deny",
            reason: blockedReason,
            info: {
              name:
                conversationRecord.cause === "quota"
                  ? "WorkerQuotaExhaustedError"
                  : "WorkerProviderUnavailableError",
              code: "ALL_WORKER_PROVIDERS_EXHAUSTED",
              cause: conversationRecord.cause,
            },
          };
        }
        clearConversationExhaustion(state, sessionRootId);
      }

      if (toolName === "subagent" || toolName === "subagent_fork") {
        const childDepth = agentState.depth + 1;
        // Route selection only: a depth=1 child coordinates exactly as before,
        // it just runs on the shared worker model.
        const childIsWorker = shouldUseWorkerPool(childDepth);

        if (childIsWorker) {
          // A null here means the provider is temporarily cooling, not that the
          // pool is exhausted (that case denied above), so the configured route
          // is still injected and the health layer recovers on its own.
          const route =
            resolveWorkerRouteForChild(state, agentState, toolName, {
              sessionId: sessionRootId,
              depth: childDepth,
            }) ??
            resolveTemporaryFallbackWorkerRoute(
              state,
              sessionRootId,
              childDepth
            );
          if (!route) {
            state.toolBlocks.push({
              agentId,
              toolName,
              code: "ALL_WORKER_PROVIDERS_EXHAUSTED",
              cause: "no_route_configured",
              reason: WORKER_EXHAUSTED_RETURN_REASON,
              timestamp: Date.now(),
            });
            return {
              kind: "deny",
              reason: WORKER_EXHAUSTED_RETURN_REASON,
              info: {
                name: "WorkerProviderUnavailableError",
                code: "ALL_WORKER_PROVIDERS_EXHAUSTED",
                cause: "no_route_configured",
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

        const assignment = resolveChildRoleAssignment(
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
      if (activeMode === "BUG.INV" && bugInvWriteEligible) {
        appendSessionRecord(agent, "plugin:workflows/delegation-state", {
          depth: agentState.depth,
          mode: agentState.mode,
          bugInvReproPath: agentState.bugInvReproPath,
          parentId: agentState.parentId,
        });
      }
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
        recordAdvisory(state, agentState, {
          agentId,
          toolName,
          code: "WORKFRONT_DISPATCH_REQUIRED",
          reason:
            "A local write happened while some fronts of the current workfront plan were still undispatched. Writing locally first is allowed; dispatching the remaining fronts is optional bookkeeping.",
          stage: workfrontPlan.stage,
          depth: agentState.depth,
        });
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
      childObj?.parentId ??
      childObj?.session?.header?.parentSession ??
      childObj?.options?.parentSessionId ??
      null;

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
    const inheritedModeSeal = sealAgentModeFromParent(state, childState, childObj);
    if (!inheritedModeSeal && isReadOnlyMode(parentState.mode)) {
      childState.modeSeal = parentState.mode;
      applyAgentMode(childState, parentState.mode);
    }
    if (childState.modeSeal) {
      childState.readOnly = true;
      childState.readOnlyFromModeOnly = true;
    }
    childState.maxObservedSubtreeDepth = Math.max(
      childState.maxObservedSubtreeDepth,
      depth
    );

    // Second chance to fix the child's model before its first step: the spawn
    // tool may have recorded the caller's route after agent/created, and the
    // core refuses any change made once the step is prepared.
    if (childObj && depth >= 1 && depth <= maxDepth) {
      const startRootId =
        resolveRootAgentIdForLineage(ctx, state, childObj, childState) ?? parentId;
      const startRoute = selectWorkerRoute(state, {
        sessionId: startRootId,
        depth,
      });
      if (
        startRoute &&
        isLlmProviderRegisteredSync(ctx, startRoute.provider)
      ) {
        applyWorkerSelectionBeforeStep(childObj, startRoute);
      }
    }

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
    // Reservation recovery. A start must consume a reservation that matches what
    // the parent admitted, never merely the oldest free one:
    //  - a declared front matches only the same front;
    //  - an undeclared front matches only an undeclared reservation;
    //  - the roles must be compatible, so a reviewer start can never absorb an
    //    executor slot (or the reverse) and inherit that role;
    //  - ambiguity is fail-safe: no reservation is consumed, except for the
    //    brief-not-yet-materialized case below, which is provisional only.
    let provisionalAssignment = false;
    const briefRole = parseAssignedRole(childPrompt);
    const briefIsMaterialized =
      typeof childPrompt === "string" && childPrompt.trim().length > 0;
    const candidateRole = (entry) =>
      WORKFLOWS_AGENT_ROLES.includes(entry?.role) && entry.role !== "principal"
        ? entry.role
        : "executor";
    const roleCompatible = (entry) =>
      !briefIsMaterialized || candidateRole(entry) === briefRole;
    const reservedForParent = existingDelegation
      ? []
      : state.delegations.filter(
          (entry) => entry.status === "reserved" && entry.parentId === parentId
        );
    let frontReservation = null;
    if (!existingDelegation) {
      if (childFrontId) {
        // A declared front matches only that front, and only a compatible role.
        const exact = reservedForParent.filter(
          (entry) => entry.frontId === childFrontId && roleCompatible(entry)
        );
        frontReservation = exact.length >= 1 ? exact[0] : null;
      } else if (briefIsMaterialized) {
        // A brief that declares no front matches the oldest undeclared
        // reservation with a compatible role, preserving FIFO order.
        const undeclared = reservedForParent.filter(
          (entry) => !entry.frontId && roleCompatible(entry)
        );
        frontReservation = undeclared.length >= 1 ? undeclared[0] : null;
      } else if (reservedForParent.length >= 1) {
        // Real hosts fire subagent/start before the prompt reaches the child
        // session, so no brief exists yet and the identity is unknown. Consume
        // the oldest reservation only PROVISIONALLY: capacity accounting stays
        // exact, the role is not latched from it, and the child's first real
        // brief reconciles onto its exact front (and that front's admitted role).
        frontReservation = reservedForParent[0];
        provisionalAssignment = true;
      }
    }
    const isContinuationStart = Boolean(existingDelegation);
    const requiresWorkfrontAdmission =
      parentState.isWorkflows && parentState.mode !== "PLANNING";
    const role = requiresWorkfrontAdmission
      ? frontReservation?.role ??
        existingDelegation?.role ??
        (childState.role && childState.role !== "principal"
          ? childState.role
          : briefRole) ??
        "executor"
      : childState.role ?? briefRole;
    childState.role =
      WORKFLOWS_AGENT_ROLES.includes(role) && role !== "principal"
        ? role
        : briefRole;
    if (childState.role === "reviewer") childState.readOnly = true;
    if (depth >= maxDepth && childState.role === "coordinator") {
      childState.role = "executor";
    }

    const rootId =
      frontReservation?.rootId ??
      existingDelegation?.rootId ??
      resolveRootAgentIdForLineage(ctx, state, parentObj, parentState) ??
      parentId;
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
              ? resolveWorkerRouteForChild(state, parentState, "subagent_fork", {
                  sessionId: rootId,
                  depth,
                })
              : selectWorkerRoute(state, { sessionId: rootId, depth })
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
      // No reservation for this start: never cancel and never count it as a
      // blocking violation. `bypassed` stays only as a bookkeeping label.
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
        recordAdvisory(state, parentState, {
          agentId: parentId,
          toolName: "subagent/start",
          code: "WORKFRONT_ADMISSION_REQUIRED",
          reason:
            "A child start had no matching capacity reservation (no mode/depth header and/or no front=<id>). The start is allowed; declaring a front in the brief is optional bookkeeping.",
          stage: record.planStage,
          depth,
        });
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
        applyAgentMode(childState, parentState.mode);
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
        applyAgentMode(childState, parentState.mode);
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
      if (provisionalAssignment) record.provisional = true;
      applyAssignedChildRole(
        childState,
        record,
        record.role ?? childState.role
      );
    }
    if (isReadOnlyMode(parentState.mode)) {
      childState.modeSeal = parentState.mode;
      applyAgentMode(childState, parentState.mode);
    }
    if (childState.modeSeal) {
      childState.readOnly = true;
      childState.readOnlyFromModeOnly = true;
    }
    if (
      (childState.role === "coordinator" || childState.role === "reviewer") &&
      childBriefScope.hasDivisibleScope
    ) {
      childState.hasDivisibleScope = true;
    }
    // Latch the admitted role now that the record is attached: from here on the
    // role and its read-only consequence come only from this admission. A
    // provisional assignment (brief not yet materialized) does not latch: the
    // child's first real brief reconciles it onto the exact front and role.
    if (depth > 0 && !provisionalAssignment) {
      childState.roleLatched = true;
      if (childState.role === "reviewer") childState.readOnly = true;
    }

    // Hard safety backstop: cancel only a child that exceeds maxDepth.
    if (overDepth) {
      if (record) {
        record.cancelRequestedAt = Date.now();
        record.cancelRequestCode = "DEPTH_LIMIT_REACHED";
      }
      try {
        childObj?.interrupt?.();
        Promise.resolve(
          childObj?.cancel?.(
            { kind: "parent", code: "DEPTH_LIMIT_REACHED" },
            { keepInbox: false }
          )
        ).catch(() => {});
      } catch {
        // Depth is also enforced before creation; cancel this start as a backstop.
      }
    }

    appendSessionRecord(childState.agent, "plugin:workflows/delegation-state", {
      depth: childState.depth,
      mode: childState.mode,
      modeSeal: childState.modeSeal,
      bugInvReproPath: childState.bugInvReproPath,
      role: childState.role,
      // A provisional admission must not latch a role on cold resume: its real
      // brief settles the identity later.
      provisional: provisionalAssignment === true,
      isWorkflows: childState.isWorkflows,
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
    const wasTrackedActive = Boolean(
      activeChildren && childId && activeChildren.has(childId)
    );
    if (wasTrackedActive) {
      activeChildren.delete(childId);
    }

    let settledRecord = false;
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
        settledRecord = true;
        break;
      }
    }
    // A record already settled by the cancelled-start reconciliation must not be
    // counted twice; an end for an untracked child must not decrement anything.
    if (settledRecord || wasTrackedActive) {
      state.activeSubagentCount = Math.max(0, state.activeSubagentCount - 1);
    }

    const parentState = state.agents.get(parentId);
    if (parentState?.agent) {
      appendSessionRecord(
        parentState.agent,
        "plugin:workflows/delegation-state",
        {
          depth: parentState.depth,
          mode: parentState.mode,
          modeSeal: parentState.modeSeal,
          bugInvReproPath: parentState.bugInvReproPath,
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
    let recursiveOverflowPlan = null;
    let stageTransitionViolation = null;
    let workfrontPlansChanged = false;

    for (const plan of currentTurnPlans) {
      if (!plan.valid) {
        violationCode = "INVALID_WORKFRONT_PLAN";
        violationReason = `Workfront plan for etapa=${plan.stage} must contain unique lowercase IDs.`;
        break;
      }
      if (!isWorkfrontPlanWithinRecursiveLimit(agentState, plan, state.config)) {
        // Diagnostic only: it must never gate receipt validation or stage
        // closure, so it is tracked apart from `violationCode`.
        recursiveOverflowPlan ??= plan;
      }
      if (
        plan.stage === 1 &&
        (agentState.completedWorkfrontStages.size > 0 ||
          (agentState.sessionHighestCompletedStage ?? 0) >= 1) &&
        !(agentState.depth === 0 && responseHadChildCreationCall) &&
        [...agentState.workfrontPlans.keys()].every((stage) =>
          agentState.completedWorkfrontStages.has(stage)
        )
      ) {
        agentState.workfrontPlans.clear();
        agentState.completedWorkfrontStages.clear();
        agentState.validatedWorkfrontReceipts.clear();
        agentState.workfrontAssignments.clear();
        agentState.latestWorkfrontPlan = null;
        agentState.sessionHighestCompletedStage = 0;
        agentState.workflowTaskId = `${agentState.workflowTaskId ?? "task"}-r${Date.now().toString(36)}`;
        agentState.workfrontPath = `${agentState.agentId}/${agentState.workflowTaskId}`;
      }
      const previousPlan = agentState.workfrontPlans.get(plan.stage);
      if (
        (agentState.depth === 0 && responseHadChildCreationCall) &&
        (!previousPlan ||
          plan.ids.some((id) => !previousPlan.ids.includes(id)))
      ) {
        violationCode = "WORKFRONT_PLAN_AND_CREATION_SAME_RESPONSE";
        violationReason =
          `The etapa=${plan.stage} plan and a child-creation call arrived in the same assistant response. That is allowed; recording the plan in its own response is optional bookkeeping.`;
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
      const highestKnownStage = Math.max(
        0,
        agentState.sessionHighestCompletedStage ?? 0,
        ...knownStages
      );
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
        // Diagnostic only: it must never gate receipt validation or closure.
        recursiveOverflowPlan ??= plan;
      }
      if (plan.stage === 1 && knownStages.length === 0) {
        agentState.sessionHighestCompletedStage = 0;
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
    }

    if (workfrontPlansChanged) {
      // Persist registered plans for session resume. Depth=0 still requires a
      // plan-only response; recursive agents may register an inline plan at admission.
      appendSessionRecord(agent, "plugin:workflows/delegation-state", {
        depth: agentState.depth,
        mode: agentState.mode,
        modeSeal: agentState.modeSeal,
        bugInvReproPath: agentState.bugInvReproPath,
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
        " with a multi-file or multi-deliverable scope cannot close with despachados=0 and motivo=unica. Declare 2–3 independent subfronts (at most 3 parallel fronts per stage) in `workfronts etapa=<1-6> ids=<a,b>` in a response without child-creation calls, then dispatch depth=" +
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
          agentState.sessionHighestCompletedStage = Math.max(
            agentState.sessionHighestCompletedStage ?? 0,
            stage
          );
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
            modeSeal: agentState.modeSeal,
            bugInvReproPath: agentState.bugInvReproPath,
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
        const turnConversationId =
          resolveRootAgentIdForLineage(ctx, state, agent, agentState) ?? agentId;
        for (const [stage, plan] of agentState.workfrontPlans) {
          if (
            agentState.completedWorkfrontStages.has(stage) ||
            closedStages.includes(stage)
          ) {
            continue;
          }
          // An exhausted conversation is not asked to close a plan it cannot
          // dispatch: the stop is already reported to its own depth=0 root.
          if (isConversationExhausted(state, turnConversationId)) continue;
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

    // Advisory only: workfront/topologia bookkeeping never denies, never steers
    // and never triggers a correction retry. One entry per turn-stopping review.
    if (violationCode) {
      recordAdvisory(state, agentState, {
        agentId,
        toolName: null,
        code: violationCode,
        reason: violationReason,
        stage:
          currentTurnPlans.findLast((plan) => plan.valid)?.stage ??
          agentState.latestWorkfrontPlan?.stage ??
          null,
        depth: agentState.depth,
      });
      appendSessionRecord(
        agent,
        "plugin:workflows/delegation-enforcement",
        {
          kind: "advisory",
          agentId,
          turnIndex: agentState.turnIndex,
          code: violationCode,
          reason: violationReason,
          depth: agentState.depth,
          mode: agentState.mode,
          delegationsDispatched: actualDispatched,
          timestamp: Date.now(),
        }
      );
    }

    // A plan above the recommended per-stage ceiling is reported on its own,
    // after receipt validation and stage closure had their chance to run.
    if (recursiveOverflowPlan) {
      recordAdvisory(state, agentState, {
        agentId,
        toolName: null,
        code: "RECURSIVE_SUBFRONT_LIMIT_EXCEEDED",
        reason: `The etapa=${recursiveOverflowPlan.stage} plan has ${recursiveOverflowPlan.ids.length} fronts, above the recommended ceiling of ${resolveMaxRecursiveSubfrontsPerStage(state.config)} per stage for depth>=1; the plan is registered and the stage can still close.`,
        stage: recursiveOverflowPlan.stage,
        depth: agentState.depth,
      });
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
    const sessionRootId = resolveRootAgentIdForLineage(
      ctx,
      state,
      agent,
      agentState
    );
    const isSeededFork = Boolean(agent?.session?.header?.isSeeded);
    const conversationId = sessionRootId ?? agentId;
    const workerDepth = effectiveAgentDepth(agent, agentState);
    pruneStaleConversationExhaustion(state, {});
    const activeRecord = getConversationExhaustion(state, conversationId);
    const holdActive = isConversationHoldActive(activeRecord);
    const route =
      isSeededFork &&
      parentState &&
      parentState.depth >= 1 &&
      parentState.currentProvider &&
      !agentState.failedProvidersInStep?.has(parentState.currentProvider)
        ? resolveWorkerRouteForChild(state, parentState, "subagent_fork", {
            excludeProviders: agentState.failedProvidersInStep,
            sessionId: conversationId,
            depth: workerDepth,
          })
        : selectWorkerRoute(state, {
            excludeProviders: agentState.failedProvidersInStep,
            sessionId: conversationId,
            depth: workerDepth,
          });

    // The core fixes this step's route from `agent.model.current()` before the
    // request, so `next()` already carries what will run. Return that exact
    // route instead of a different one: a mismatch is refused by the core and
    // kills the turn before its first model call. The operator's selection is
    // applied earlier (agent/created and subagent/start); here it can only be
    // reported when it did not reach the step.
    const finalizedRoute = async (target) => {
      const preparedProviderValue = resolved?.provider ?? null;
      const preparedModelValue = resolved?.model ?? null;
      const preparedEffort = resolved?.reasoningEffort ?? null;
      // `next()` is the route the core prepared from `agent.model.current()`.
      // It is authoritative only when the Agent carries recorded spawn options:
      // without them (an injected store, a host that records no route) the
      // selection is still the plugin's own choice and must be applied.
      const hasRecordedRoute = Boolean(
        agent?.options && (agent.options.provider || agent.options.model)
      );
      const matches =
        !hasRecordedRoute ||
        (target !== null &&
          target !== undefined &&
          Boolean(target.provider) &&
          Boolean(target.model) &&
          target.provider === preparedProviderValue &&
          target.model === preparedModelValue &&
          (target.reasoningEffort ?? null) === preparedEffort);
      if (matches) {
        agentState.currentProvider = target.provider;
        agentState.currentModel = target.model;
        agentState.currentReasoningEffort = target.reasoningEffort;
        return {
          ...resolved,
          provider: target.provider,
          model: target.model,
          reasoningEffort: target.reasoningEffort,
        };
      }
      if (preparedProviderValue) {
        agentState.currentProvider = preparedProviderValue;
        agentState.currentModel = preparedModelValue;
        agentState.currentReasoningEffort =
          preparedEffort ?? agentState.currentReasoningEffort;
      }
      const providerGone =
        target &&
        target.provider &&
        !(await isLlmProviderRegistered(ctx, target.provider));
      if (providerGone) {
        if (!agentState.reportedUnregisteredWorkerProvider) {
          agentState.reportedUnregisteredWorkerProvider = true;
          recordAdvisory(state, agentState, {
            agentId,
            toolName: "agent/request",
            code: "WORKER_PROVIDER_UNREGISTERED",
            reason:
              `Configured worker route "${target.provider}/${target.model}" names an LLM provider this runtime no longer registers, so the request keeps the route step preparation already fixed. Check that the plugin serving "${target.provider}" is installed and compatible with the running dsh version, or choose a registered route.`,
            depth: workerDepth,
          });
        }
        return resolved;
      }
      if (!agentState.reportedRouteSkew) {
        agentState.reportedRouteSkew = true;
        recordAdvisory(state, agentState, {
          agentId,
          toolName: "agent/request",
          code: "WORKER_ROUTE_SKEW",
          reason:
            `Configured worker route "${target?.provider ?? "?"}/${target?.model ?? "?"}" is not the route this step prepared ("${preparedProviderValue ?? "?"}/${preparedModelValue ?? "?"}"), and a route cannot be changed after preparation. The worker keeps the prepared route. The selection reaches new workers before their first step; re-selecting the worker model in this conversation applies from the next step.`,
          depth: workerDepth,
        });
      }
      return resolved;
    };

    if (activeRecord && !holdActive && route) {
      // Recovery: a route is selectable again, so only this conversation's
      // exhaustion ends (dropping the record re-arms its root).
      clearConversationExhaustion(state, conversationId);
    }
    if (!route || holdActive) {
      const conversationRecord =
        activeRecord ?? getConversationExhaustion(state, conversationId);
      if (conversationRecord) {
        // A definitive wall or an unexpired safety-net hold in THIS conversation:
        // refuse with its own reason, even though a route exists.
        const error = new Error(conversationRecord.reason);
        error.code = "ALL_WORKER_PROVIDERS_EXHAUSTED";
        error.cause = conversationRecord.cause;
        throw error;
      }
      // Temporary unavailability (a cooldown or a provider window) is not
      // exhaustion: keep serving the configured route and never set the flag.
      const fallbackRoute = resolveTemporaryFallbackWorkerRoute(
        state,
        conversationId,
        workerDepth
      );
      if (!fallbackRoute) {
        const error = new Error(WORKER_EXHAUSTED_RETURN_REASON);
        error.code = "NO_WORKER_ROUTE_CONFIGURED";
        error.cause = "no_route_configured";
        throw error;
      }
      return await finalizedRoute(fallbackRoute);
    }

    return await finalizedRoute(route);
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

    const workerDepth = effectiveAgentDepth(agent, agentState);
    const isWorker = shouldUseWorkerPool(workerDepth);
    if (!isWorker) {
      return await delegate();
    }

    const sessionRootId = resolveRootAgentIdForLineage(
      ctx,
      state,
      agent,
      agentState
    );
    const failedProvider =
      payload?.provider ??
      agentState.currentProvider ??
      getActiveWorkerRoster(state, sessionRootId, workerDepth)?.[0]?.provider ??
      null;
    if (!(agentState.failedProvidersInStep instanceof Set)) {
      agentState.failedProvidersInStep = new Set();
    }
    if (failedProvider) {
      agentState.failedProvidersInStep.add(failedProvider);
    }

    const failureMessage =
      payload?.failure?.message ??
      String(payload?.failure ?? "unknown error");
    const conversationId = sessionRootId ?? agentId;
    const classification = classifyProviderFailure(
      payload?.failure,
      failureMessage
    );
    pruneStaleConversationExhaustion(state, {});

    // A context-window overflow is NOT a provider failure: the route and the
    // account are fine and only the request is too large. Leave recovery to
    // DSH's compaction layer (it summarizes and retries) and keep the pool
    // untouched, so one oversized turn cannot cool the single worker route and
    // falsely report ALL_WORKER_PROVIDERS_EXHAUSTED. A definitive cause outranks
    // context-length wording, which is why the classification runs first.
    if (classification.cause === "context_window") {
      if (!Array.isArray(state.contextWindowFailures)) {
        state.contextWindowFailures = [];
      }
      pushCappedTelemetry(state.contextWindowFailures, {
        agentId,
        depth: agentState.depth,
        code: payload?.failure?.code ?? "CONTEXT_WINDOW_EXCEEDED",
        message: failureMessage,
        timestamp: Date.now(),
      });
      agentState.failedProvidersInStep.delete(failedProvider);
      return await delegate();
    }

    const configuredCooldownMs = state.config?.hasExplicitProviderCooldownMs
      ? state.config?.providerCooldownMs
      : undefined;
    // A definitive cause also honors the announced reset instant: a plan quota
    // that resets in hours must not reopen after the default 600 s window.
    const announcedResetWaitMs =
      Number.isFinite(Number(classification.retryAfterMs)) &&
      Number(classification.retryAfterMs) > 0
        ? Number(classification.retryAfterMs)
        : 0;
    const cooldownMs = Math.max(
      resolveProviderCooldownMs(
        payload?.failure,
        failureMessage,
        configuredCooldownMs
      ),
      announcedResetWaitMs
    );
    // A single announced instant for the notice/record: only one that is still
    // ahead. An elapsed reset is parsed but never announced as a future fact.
    const announcedResetAt =
      classification.resetAt &&
      Number.isFinite(Date.parse(classification.resetAt)) &&
      Date.parse(classification.resetAt) > Date.now()
        ? classification.resetAt
        : null;
    const health = failedProvider
      ? state.providerHealth instanceof Map
        ? state.providerHealth.get(failedProvider)
        : null
      : null;
    const recordHealthFailure = ({ cool }) => {
      if (!health) return;
      health.failures = (health.failures ?? 0) + 1;
      health.lastError = failureMessage;
      if (!cool) {
        // Only definitive causes cool a provider now, so an active cooldown was
        // earned by a definitive record (possibly another conversation's). A
        // retryable blip must not downgrade it, or the staleness prune would
        // erase that other chat's record from a global health map.
        return;
      }
      health.status = "cooldown";
      // Keep the FURTHEST window: a 600 s credential wall must never shorten the
      // 2 h quota reset another conversation already announced.
      health.cooldownUntil = Math.max(
        Number(health.cooldownUntil) || 0,
        Date.now() + cooldownMs
      );
    };
    const rotateToRoute = (nextRoute, cause) => {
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
        cause,
        reason: health?.lastError ?? failureMessage,
        timestamp: Date.now(),
      });
      agentState.currentProvider = nextRoute.provider;
      agentState.currentModel = nextRoute.model;
      agentState.currentReasoningEffort = nextRoute.reasoningEffort;
      // The retry reuses the selection this step already fixed, so the rotated
      // route only governs later steps: select it, then let the bounded retry
      // prove whether the route works. A route that keeps failing ends in
      // stopConversation instead of replaying the same call forever.
      applyWorkerSelectionBeforeStep(agent, nextRoute);
      return { kind: "retry" };
    };
    const stopConversation = async ({
      cause,
      attempts,
      resetAt,
      ceiling,
      current,
      hold = false,
    }) => {
      const notice = buildProviderFailureNotice({
        cause,
        attempts,
        resetAt,
        ceiling,
        current,
      });
      const alreadyExhausted = Boolean(
        getConversationExhaustion(state, conversationId)
      );
      setConversationExhaustion(state, conversationId, {
        cause,
        code: payload?.failure?.code ?? "",
        provider: failedProvider,
        message: failureMessage,
        reason: notice,
        attempts,
        resetAt,
        ceiling,
        current,
        // A safety-net stop leaves the provider available, so only this hold
        // keeps the gate closed for the short window the steer announced.
        holdUntil: hold
          ? Date.now() + DEFAULT_TRANSIENT_PROVIDER_COOLDOWN_MS
          : 0,
      });
      // The tree is stopped once per episode: the steer flag keeps the
      // correction singular, and the interrupt only runs for a new episode.
      if (!alreadyExhausted) {
        await interruptActiveSubagents(ctx, state, agent);
      }
      await steerRootOnExhaustion(ctx, state, notice, agent, { cause });
      return undefined;
    };

    // 1. Definitive failures (quota, billing, credential) end immediately: no
    // amount of retrying can refill a plan quota, an empty wallet or a dead key.
    if (classification.definitive) {
      recordHealthFailure({ cool: true });
      recordProviderFailure(state, {
        agentId,
        provider: failedProvider,
        cause: classification.cause,
        definitive: true,
        attempts: 1,
        message: failureMessage,
        resetAt: announcedResetAt,
      });
      const nextRoute = selectWorkerRoute(state, {
        excludeProviders: agentState.failedProvidersInStep,
        sessionId: conversationId,
        depth: workerDepth,
      });
      // Bound the rotation loop: a route the step already fixed cannot be
      // swapped mid-step, so rotating to it again would replay the same failing
      // call forever. Rotate at most MAX_ROTATIONS_PER_STEP times, never onto the
      // provider that just failed, then stop the conversation honestly.
      const stepKey = `${payload?.turn ?? 0}:${payload?.step ?? 0}`;
      if (agentState.rotationStepKey !== stepKey) {
        agentState.rotationStepKey = stepKey;
        agentState.rotationCount = 0;
      }
      const rotationCount = Number(agentState.rotationCount) || 0;
      const canRotate =
        nextRoute !== null &&
        nextRoute !== undefined &&
        nextRoute.provider !== failedProvider &&
        rotationCount < MAX_ROTATIONS_PER_STEP;
      if (canRotate) {
        agentState.rotationCount = rotationCount + 1;
        return rotateToRoute(nextRoute, classification.cause);
      }
      return await stopConversation({
        cause: classification.cause,
        attempts: 1,
        resetAt: announcedResetAt,
        ceiling: classification.ceiling,
        current: classification.current,
      });
    }

    // 2. A concurrency refusal is backpressure, never exhaustion: the provider
    // stays available and the informed window is respected instead of failing.
    if (classification.cause === "concurrency") {
      recordHealthFailure({ cool: false });
      agentState.failedProvidersInStep.delete(failedProvider);
      const notice = buildProviderFailureNotice({
        cause: "concurrency",
        attempts: 1,
        resetAt: announcedResetAt,
        ceiling: classification.ceiling,
        current: classification.current,
      });
      recordProviderNotice(state, {
        agentId,
        provider: failedProvider,
        cause: "concurrency",
        message: notice,
        resetAt: announcedResetAt,
        ceiling: classification.ceiling,
        current: classification.current,
      });
      recordProviderFailure(state, {
        agentId,
        provider: failedProvider,
        cause: "concurrency",
        definitive: false,
        attempts: 1,
        message: failureMessage,
        resetAt: announcedResetAt,
      });
      // Only when the operator opted in: this switch enables waiting out the
      // UPSTREAM refusal. It is not a local concurrency counter and it never
      // refuses a route on its own.
      if ((state.config?.maxConcurrentPerProvider ?? 0) > 0) {
        const waitMs = Math.min(
          classification.retryAfterMs || DEFAULT_CONCURRENCY_WAIT_MS,
          state.config?.providerCooldownMs ?? DEFAULT_PROVIDER_COOLDOWN_MS
        );
        await waitForProviderWindow(waitMs, payload?.signal);
        if (payload?.signal?.aborted) {
          // The turn was cancelled while waiting: hand back to the caller
          // instead of retrying a request nobody wants any more.
          recordProviderWait(state, {
            agentId,
            provider: failedProvider,
            waitMs,
            cause: "concurrency",
          });
          return await delegate();
        }
        recordProviderWait(state, {
          agentId,
          provider: failedProvider,
          waitMs,
          cause: "concurrency",
        });
        const waitedRoute = selectWorkerRoute(state, {
          excludeProviders: agentState.failedProvidersInStep,
          sessionId: conversationId,
          depth: workerDepth,
        });
        if (waitedRoute) {
          // In-place retry of the same route after waiting: this is not a
          // provider rotation, the wait is the only thing that changed.
          agentState.currentProvider = waitedRoute.provider;
          agentState.currentModel = waitedRoute.model;
          agentState.currentReasoningEffort = waitedRoute.reasoningEffort;
          return { kind: "retry" };
        }
      }
      return await delegate();
    }

    // 3. A temporary model-family block is unavailability with a window: wait
    // and resume, without ending the tree or blaming the quota. A block that
    // never lifts still counts toward the safety net, so it cannot retry forever.
    if (classification.cause === "family_unavailable") {
      recordHealthFailure({ cool: false });
      // The provider stays selectable (health available), but the failed route is
      // kept out of THIS step's rotation so a rotation really redirects the retry.
      const attempts = bumpProviderFailureStreak(state, {
        conversationId,
        provider: failedProvider,
        turn: payload?.turn ?? null,
        step: payload?.step ?? null,
      });
      const notice = buildProviderFailureNotice({
        cause: "family_unavailable",
        attempts,
        resetAt: announcedResetAt,
        ceiling: classification.ceiling,
        current: classification.current,
      });
      recordProviderNotice(state, {
        agentId,
        provider: failedProvider,
        cause: "family_unavailable",
        message: notice,
        resetAt: announcedResetAt,
        ceiling: classification.ceiling,
        current: classification.current,
      });
      recordProviderFailure(state, {
        agentId,
        provider: failedProvider,
        cause: "family_unavailable",
        definitive: false,
        attempts,
        message: failureMessage,
        resetAt: announcedResetAt,
      });
      // Another route is worth switching to before the chat is stopped: a
      // temporary block on one route must not end work a healthy route can do.
      const familyExclusions = new Set(agentState.failedProvidersInStep);
      if (failedProvider) familyExclusions.add(failedProvider);
      const familyNextRoute = selectWorkerRoute(state, {
        excludeProviders: familyExclusions,
        sessionId: conversationId,
        depth: workerDepth,
      });
      if (familyNextRoute) {
        return rotateToRoute(familyNextRoute, "family_unavailable");
      }
      if (
        attempts >=
        resolveMaxConsecutiveProviderFailures(state.config ?? {})
      ) {
        return await stopConversation({
          cause: "family_unavailable",
          attempts,
          resetAt: announcedResetAt,
          ceiling: classification.ceiling,
          current: classification.current,
          hold: true,
        });
      }
      return await delegate();
    }

    // 4. Every other retryable failure (transport, server, timeout, rate limit,
    // unknown) belongs to the native retry layer. The provider is NOT evicted so
    // the host keeps its retry budget and the route stays resolvable.
    recordHealthFailure({ cool: false });
    agentState.failedProvidersInStep.delete(failedProvider);
    const attempts = bumpProviderFailureStreak(state, {
      conversationId,
      provider: failedProvider,
      turn: payload?.turn ?? null,
      step: payload?.step ?? null,
    });
    recordProviderFailure(state, {
      agentId,
      provider: failedProvider,
      cause: classification.cause,
      definitive: false,
      attempts,
      message: failureMessage,
      resetAt: announcedResetAt,
    });
    // Another route is worth switching to; the failed one stays selectable for
    // the native retry layer, so it is excluded only from THIS rotation.
    const rotationExclusions = new Set(agentState.failedProvidersInStep);
    if (failedProvider) rotationExclusions.add(failedProvider);
    const nextRoute = selectWorkerRoute(state, {
      excludeProviders: rotationExclusions,
      sessionId: conversationId,
      depth: workerDepth,
    });
    if (nextRoute) {
      return rotateToRoute(nextRoute, classification.cause);
    }
    const maxConsecutive = resolveMaxConsecutiveProviderFailures(
      state.config ?? {}
    );
    if (attempts >= maxConsecutive) {
      // Safety net only: the provider has failed this many consecutive times,
      // so the conversation stops and says exactly that, never "out of quota".
      return await stopConversation({
        cause: classification.cause,
        attempts,
        resetAt: announcedResetAt,
        ceiling: classification.ceiling,
        current: classification.current,
        hold: true,
      });
    }
    return await delegate();
  };

  const handleCatalogRequest = async (req, res) => {
    const sessionId = extractRequestSessionId(req);
    const payload = await buildWorkerModelCatalog(ctx, state, sessionId);
    return sendHttpJson(res, 200, payload);
  };

  const handleStateRequest = async (req, res) => {
    const sessionId = extractRequestSessionId(req);
    const view = buildWorkerRouteView(state, sessionId);
    return sendHttpJson(res, 200, {
      ok: true,
      sessionId,
      routes: view.routes,
      current: view.current,
      effective: view.effective,
      defaultRoute: view.defaultRoute,
    });
  };

  const handleSelectRequest = async (req, res) => {
    if (
      req?.method &&
      typeof req.method === "string" &&
      req.method.toUpperCase() !== "POST"
    ) {
      return sendHttpJson(res, 405, {
        ok: false,
        error: "Method not allowed; use POST.",
      });
    }
    let body = {};
    try {
      body = await readHttpJsonBody(req);
    } catch {
      return sendHttpJson(res, 400, {
        ok: false,
        error: "Invalid JSON body.",
      });
    }
    const sessionId = extractRequestSessionId(req, body);
    const requestedDepth = readRequestedWorkerDepth(body);
    if (!requestedDepth.ok) {
      return sendHttpJson(res, 400, {
        ok: false,
        error: "depth must be 1 or 2.",
      });
    }
    const depth = requestedDepth.depth;
    if (body?.reset === true || body?.route === null) {
      setSelectedWorkerRoute(state, null, { sessionId, persist: true, depth });
      if (state.workerRouteStatePath && state.lastPersistOk === false) {
        return sendHttpJson(res, 500, {
          ok: false,
          error: "Failed to persist worker route state.",
        });
      }
      const view = buildWorkerRouteView(state, sessionId);
      return sendHttpJson(res, 200, {
        ok: true,
        sessionId,
        persisted: Boolean(!state.workerRouteStatePath || state.lastPersistOk),
        routes: view.routes,
        current: view.current,
        effective: view.effective,
        defaultRoute: view.defaultRoute,
      });
    }
    const candidate = normalizeWorkerRoute(body?.route ?? body);
    if (!candidate) {
      return sendHttpJson(res, 400, {
        ok: false,
        error: "Both provider and model are required.",
      });
    }
    setSelectedWorkerRoute(state, candidate, { sessionId, persist: true, depth });
    if (state.workerRouteStatePath && state.lastPersistOk === false) {
      return sendHttpJson(res, 500, {
        ok: false,
        error: "Failed to persist worker route state.",
      });
    }
    const view = buildWorkerRouteView(state, sessionId);
    return sendHttpJson(res, 200, {
      ok: true,
      sessionId,
      persisted: Boolean(!state.workerRouteStatePath || state.lastPersistOk),
      routes: view.routes,
      current: view.current,
      effective: view.effective,
      defaultRoute: view.defaultRoute,
    });
  };

  state.httpHandlers = {
    catalog: handleCatalogRequest,
    state: handleStateRequest,
    select: handleSelectRequest,
  };

  const registeredWebServers = new WeakSet();
  const mountRoutesOnWebServer = (targetCtx, ws) => {
    if (!ws || typeof ws.register !== "function") return;
    if (registeredWebServers.has(ws)) return;
    registeredWebServers.add(ws);
    const routes = [
      {
        kind: "exact",
        path: "/dsh-subagent-model/catalog",
        handler: handleCatalogRequest,
      },
      {
        kind: "exact",
        path: "/dsh-subagent-model/state",
        handler: handleStateRequest,
      },
      {
        kind: "exact",
        path: "/dsh-subagent-model/select",
        handler: handleSelectRequest,
      },
    ];
    for (const route of routes) {
      const registerRoute = () => {
        try {
          const disposer = ws.register(route);
          return typeof disposer === "function"
            ? disposer
            : typeof disposer?.dispose === "function"
            ? () => disposer.dispose()
            : () => {};
        } catch {
          return () => {};
        }
      };
      if (typeof targetCtx?.effect === "function") {
        try {
          targetCtx.effect(registerRoute);
        } catch {
          registerRoute();
        }
      } else {
        registerRoute();
      }
    }
  };

  const immediateWebServer = safeGetService(ctx, "webServer");
  if (immediateWebServer) {
    mountRoutesOnWebServer(ctx, immediateWebServer);
  }
  if (typeof ctx?.inject === "function") {
    try {
      ctx.inject(["webServer"], (webCtx) => {
        const injectedWebServer =
          safeGetService(webCtx, "webServer") ?? safeGetService(ctx, "webServer");
        if (injectedWebServer) {
          mountRoutesOnWebServer(webCtx ?? ctx, injectedWebServer);
        }
      });
    } catch {
      // Ignore if inject is unsupported on mock context
    }
  }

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
  normalizeWorkerRoute,
  getSelectedWorkerRouteForSession,
  getActiveWorkerRoster,
  setSelectedWorkerRoute,
  selectWorkerRoute,
  isTransientProviderFailure,
  resolveProviderCooldownMs,
  classifyProviderFailure,
  buildProviderFailureNotice,
  DEFAULT_MAX_CONSECUTIVE_PROVIDER_FAILURES,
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
