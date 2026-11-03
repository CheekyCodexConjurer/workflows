export const name = "dsh-workflow-parallel-guard";

/**
 * Parallelism is advisory: a workflow that awaits independent agents one after
 * another still runs, and the guard only leaves a diagnostic behind.
 */
export const ADVISORY_CODE = "SEQUENTIAL_IN_PARALLEL_PLAN";

/** Recent advisories kept per context; old ones are dropped so a long session stays bounded. */
const MAX_ADVISORIES = 50;

const STATE_SYMBOL = Symbol.for("dsh-workflow-parallel-guard.state");

const STATE_WEAKMAP = new WeakMap();

/** Ledger used when inspection runs without a plugin context. */
let fallbackState = null;

/**
 * Wording a workflow author uses when the plan promises concurrent work.
 * Matched against the meta description and every phase title/detail.
 */
const PARALLEL_INTENT = /paralel|parallel|simult[âa]ne|simultan|concorrente|concurrent/i;

/**
 * A script that actually dispatches agents together. `parallel` and
 * `pipeline` are the workflow tool's own combinators; Promise.all is the
 * plain JavaScript equivalent. Checked against comment/string-stripped code.
 */
const PARALLEL_COMPOSITION = /\bparallel\s*\(|\bpipeline\s*\(|Promise\s*\.\s*all\s*\(/;

/** Any `await agent(...)` expression in executable code. */
const AWAIT_AGENT_GLOBAL = /\bawait\s+agent\s*\(/g;

/** A loop header whose body awaits `agent(...)` in executable code. */
const LOOP_WITH_AWAITED_AGENT = /\b(?:for|while|do)\b[\s\S]{0,800}?\bawait\s+agent\s*\(/;

function metaText(value) {
  return typeof value === "string" ? value : "";
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeWorkflowArgs(rawArgs) {
  if (typeof rawArgs === "string") {
    try {
      const parsed = JSON.parse(rawArgs);
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }
  return rawArgs && typeof rawArgs === "object" ? rawArgs : {};
}

/**
 * Replace comments and string/template literal text with spaces while preserving
 * line breaks (\n) and template interpolation expressions (${...}) at their
 * exact character offsets.
 */
export function stripCommentsAndStrings(source) {
  const out = Array.from(source);
  const len = source.length;
  let i = 0;
  const templateStack = [];

  const blank = (idx) => {
    if (out[idx] !== "\n" && out[idx] !== "\r") {
      out[idx] = " ";
    }
  };

  const scanTemplateString = () => {
    while (i < len) {
      const ch = source[i];
      if (ch === "\\") {
        blank(i);
        if (i + 1 < len) blank(i + 1);
        i += 2;
        continue;
      }
      if (ch === "`") {
        blank(i);
        i += 1;
        return;
      }
      if (ch === "$" && source[i + 1] === "{") {
        blank(i);
        out[i + 1] = "(";
        i += 2;
        templateStack.push(1);
        return;
      }
      blank(i);
      i += 1;
    }
  };

  while (i < len) {
    const ch = source[i];
    const next = source[i + 1];

    if (ch === "/" && next === "/") {
      blank(i);
      blank(i + 1);
      i += 2;
      while (i < len && source[i] !== "\n") {
        blank(i);
        i += 1;
      }
      continue;
    }

    if (ch === "/" && next === "*") {
      blank(i);
      blank(i + 1);
      i += 2;
      while (i < len && !(source[i] === "*" && source[i + 1] === "/")) {
        blank(i);
        i += 1;
      }
      if (i < len) {
        blank(i);
        if (i + 1 < len) blank(i + 1);
        i += 2;
      }
      continue;
    }

    if (ch === "'" || ch === "\"") {
      const quote = ch;
      blank(i);
      i += 1;
      while (i < len) {
        if (source[i] === "\\") {
          blank(i);
          if (i + 1 < len) blank(i + 1);
          i += 2;
          continue;
        }
        if (source[i] === quote) {
          blank(i);
          i += 1;
          break;
        }
        blank(i);
        i += 1;
      }
      continue;
    }

    if (ch === "`") {
      blank(i);
      i += 1;
      scanTemplateString();
      continue;
    }

    if (templateStack.length > 0) {
      if (ch === "{") {
        templateStack[templateStack.length - 1] += 1;
      } else if (ch === "}") {
        templateStack[templateStack.length - 1] -= 1;
        if (templateStack[templateStack.length - 1] === 0) {
          templateStack.pop();
          out[i] = ")";
          i += 1;
          scanTemplateString();
          continue;
        }
      }
    }

    i += 1;
  }

  return out.join("");
}

/**
 * Collect the plan wording that claims concurrency.
 * @param meta - workflow meta object carrying description and phases.
 * @returns the phrases that announced parallel work.
 */
function parallelClaims(meta) {
  if (meta === null || typeof meta !== "object") return [];
  const claims = [];
  const description = metaText(meta.description);
  if (PARALLEL_INTENT.test(description)) claims.push("description: " + description.trim());
  const phases = Array.isArray(meta.phases) ? meta.phases : [];
  for (const phase of phases) {
    if (phase === null || typeof phase !== "object") continue;
    const text = (metaText(phase.title) + " " + metaText(phase.detail)).trim();
    if (text && PARALLEL_INTENT.test(text)) claims.push('phase "' + metaText(phase.title) + '": ' + text);
  }
  return claims;
}

function findMatchingParenEnd(stripped, openParenIndex) {
  let depth = 0;
  for (let i = openParenIndex; i < stripped.length; i += 1) {
    const ch = stripped[i];
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
  }
  return stripped.length;
}

/**
 * Blank the argument span of every parallel(...), pipeline(...) and Promise.all(...)
 * call. Agents awaited inside those spans belong to concurrent thunks, so they are
 * not sequential dispatches. Line breaks are preserved to keep indices and lines.
 */
function blankConcurrentArgumentSpans(stripped) {
  const out = Array.from(stripped);
  const callPattern = /\b(?:parallel|pipeline)\s*\(|Promise\s*\.\s*all\s*\(/g;
  let match;
  while ((match = callPattern.exec(stripped)) !== null) {
    const openParenIndex = match.index + match[0].length - 1;
    const callEnd = findMatchingParenEnd(stripped, openParenIndex);
    for (let i = openParenIndex; i < callEnd; i += 1) {
      if (out[i] !== "\n" && out[i] !== "\r") out[i] = " ";
    }
    callPattern.lastIndex = callEnd;
  }
  return out.join("");
}

function extractBoundVariables(strippedPrefix) {
  const tail = strippedPrefix.slice(Math.max(0, strippedPrefix.length - 240));
  const simpleMatch = tail.match(/(?:\b(?:const|let|var)\s+)([A-Za-z_$][\w$]*)\s*=\s*$/);
  if (simpleMatch) {
    return [simpleMatch[1]];
  }
  const destructMatch = tail.match(/(?:\b(?:const|let|var)\s+)(\{[^=;{}]+\}|\[[^=;[\]]+\])\s*=\s*$/);
  if (!destructMatch) return [];
  const pattern = destructMatch[1];
  const inner = pattern.slice(1, -1);
  const vars = [];
  for (const rawPart of inner.split(",")) {
    const part = rawPart.trim().replace(/^\.\.\./, "").split("=")[0].trim();
    if (!part) continue;
    const colonParts = part.split(":");
    const target = colonParts[colonParts.length - 1].trim();
    if (/^[A-Za-z_$][\w$]*$/.test(target)) {
      vars.push(target);
    }
  }
  return vars;
}

/**
 * Report every `await agent(...)` dispatch in executable code, along with its
 * line number, bound variable identifiers, and call span.
 */
function sequentialAwaits(script, stripped) {
  const found = [];
  const rawLines = script.split("\n");
  AWAIT_AGENT_GLOBAL.lastIndex = 0;
  let match;
  while ((match = AWAIT_AGENT_GLOBAL.exec(stripped)) !== null) {
    const startIndex = match.index;
    const openParenIndex = startIndex + match[0].length - 1;
    const callEnd = findMatchingParenEnd(stripped, openParenIndex);
    const line = stripped.slice(0, startIndex).split("\n").length;
    const code = (rawLines[line - 1] ?? "").trim().slice(0, 120);
    const boundVars = extractBoundVariables(stripped.slice(0, startIndex));
    found.push({
      line,
      code,
      startIndex,
      callEnd,
      boundVars,
    });
  }
  return found;
}

function hasIndependentSequentialAwaitPair(awaits, stripped) {
  if (awaits.length < 2) return false;
  for (let i = 0; i < awaits.length - 1; i += 1) {
    const current = awaits[i];
    const next = awaits[i + 1];
    if (!current.boundVars || current.boundVars.length === 0) {
      return true;
    }
    const betweenAndNextArgs = stripped.slice(current.callEnd, next.callEnd);
    const isReferenced = current.boundVars.some((varName) =>
      new RegExp("\\b" + escapeRegExp(varName) + "\\b").test(betweenAndNextArgs)
    );
    if (!isReferenced) {
      return true;
    }
  }
  return false;
}

/**
 * Decide whether a workflow call runs independent agents sequentially.
 *
 * Pure analysis: the verdict never blocks anything by itself. Callers decide
 * what to do with `violation`; this plugin records an advisory and continues.
 *
 * @param rawArgs - the workflow tool arguments ({ meta, script }) as object or JSON string.
 * @returns a verdict; `violation` is true when sequential agent awaits are detected.
 */
export function inspectWorkflow(rawArgs = {}) {
  const args = normalizeWorkflowArgs(rawArgs);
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

  const stripped = stripCommentsAndStrings(script);
  const dispatchCode = blankConcurrentArgumentSpans(stripped);
  verdict.claims = parallelClaims(args?.meta);
  verdict.declaredParallel = verdict.claims.length > 0;
  verdict.composesParallel = PARALLEL_COMPOSITION.test(stripped);
  const detailedAwaits = sequentialAwaits(script, dispatchCode);
  verdict.awaits = detailedAwaits.map(({ line, code }) => ({ line, code }));

  const loopSequential = LOOP_WITH_AWAITED_AGENT.test(dispatchCode);
  const independentPair = hasIndependentSequentialAwaitPair(detailedAwaits, dispatchCode);
  const parallelPlanViolated = verdict.declaredParallel && detailedAwaits.length >= 2;

  if (!loopSequential && !parallelPlanViolated && !independentPair) {
    return verdict;
  }

  const where = detailedAwaits.length >= 2
    ? "lines " + detailedAwaits.map((entry) => entry.line).join(", ") + " await agent() one after another"
    : "a loop awaits agent() once per iteration";

  const claimContext = verdict.claims.length > 0
    ? "The plan says (" + verdict.claims.join(" | ") + "), yet " + where + "."
    : "The workflow script dispatches multiple independent agents sequentially (" + where + ").";

  verdict.violation = true;
  verdict.reason = [
    "Advisory from dsh-workflow-parallel-guard: independent agents are awaited sequentially instead of running in parallel. The call is allowed to proceed.",
    claimContext,
    "Nothing runs concurrently when each agent is awaited before the next one starts.",
    "Dispatch independent agents together: parallel([() => agent(promptA), () => agent(promptB)]), pipeline(items, (item) => agent(item.prompt)), or await Promise.all([agent(promptA), agent(promptB)]).",
    "Keep sequential awaits only for stages that genuinely consume a previous agent's result, and do not claim parallel execution for sequential stages.",
  ].join(" ");
  return verdict;
}

/**
 * Returns the advisory ledger attached to `ctx`, creating it on first use.
 *
 * The ledger is created lazily, so the allow path of a workflow without a
 * finding never allocates: only a finding touches it.
 *
 * @param ctx - plugin context; when missing/not an object a module-level
 *   fallback ledger is returned so inspection stays possible without a context.
 * @returns {{ advisories: Array<object> }}
 */
export function getParallelGuardState(ctx) {
  if (!ctx || (typeof ctx !== "object" && typeof ctx !== "function")) {
    if (!fallbackState) fallbackState = createState();
    return fallbackState;
  }
  if (ctx[STATE_SYMBOL]) return ctx[STATE_SYMBOL];
  if (STATE_WEAKMAP.has(ctx)) return STATE_WEAKMAP.get(ctx);
  const state = createState();
  STATE_WEAKMAP.set(ctx, state);
  try {
    Object.defineProperty(ctx, STATE_SYMBOL, {
      value: state,
      enumerable: false,
      configurable: true,
    });
    ctx.parallelGuardState = state;
  } catch {
    // Ignore if ctx is frozen: the WeakMap entry still serves the same ctx.
  }
  return state;
}

function createState() {
  return { advisories: [] };
}

/**
 * Record one advisory on the ledger, keeping the most recent MAX_ADVISORIES.
 * @returns the recorded entry.
 */
function recordAdvisory(ctx, advisory) {
  const state = getParallelGuardState(ctx);
  state.advisories.push(advisory);
  if (state.advisories.length > MAX_ADVISORIES) {
    state.advisories.splice(0, state.advisories.length - MAX_ADVISORIES);
  }
  return advisory;
}

/**
 * Cordis plugin entrypoint: report, never block, a workflow whose script awaits
 * independent agents sequentially. The call proceeds through `next()` and one
 * diagnostic is stored (plus an optional `onAdvisory` callback runs).
 *
 * @param ctx - plugin context exposing the event bus.
 * @param config - optional { onAdvisory(advisory) } hook.
 */
export function apply(ctx, config = {}) {
  if (typeof ctx?.on !== "function") return;

  ctx.on("tools/pre-execute", async (exec = {}, next) => {
    const toolName = String(
      exec?.name ?? exec?.toolName ?? exec?.tool?.name ?? exec?.call?.name ?? ""
    );
    const continueChain = async () => {
      if (typeof next !== "function") return { kind: "allow" };
      const result = await next();
      return result === undefined ? { kind: "allow" } : result;
    };
    if (toolName !== "workflow") return continueChain();
    const rawArgs =
      exec?.arguments ??
      exec?.args ??
      exec?.input ??
      exec?.call?.arguments ??
      exec?.params ??
      {};
    const verdict = inspectWorkflow(rawArgs);
    if (verdict.violation) {
      const advisory = {
        code: ADVISORY_CODE,
        tool: "workflow",
        reason: verdict.reason,
        awaits: verdict.awaits,
        claims: verdict.claims,
        declaredParallel: verdict.declaredParallel,
        composesParallel: verdict.composesParallel,
        at: new Date().toISOString(),
      };
      recordAdvisory(ctx, advisory);
      if (typeof config?.onAdvisory === "function") {
        try {
          config.onAdvisory(advisory);
        } catch {
          // A diagnostics sink must never break the tool call it observes.
        }
      }
    }
    return continueChain();
  });
}

export default {
  name,
  stripCommentsAndStrings,
  inspectWorkflow,
  getParallelGuardState,
  apply,
};
