export const name = "dsh-delegation-enforcement";

export const CLOSED_SET_REASONS = Object.freeze([
  "unica",
  "dependente",
  "escrita_compartilhada",
  "sequenciada",
  "capacidade",
  "budget=0",
  "limite_profundidade",
  "instrucao_usuario",
]);

export const WORKFLOWS_MODES = Object.freeze([
  "PLANNING",
  "DELIVER",
  "DEBUG",
  "RESEARCH",
]);

export const RULE_FILE_BASENAMES = Object.freeze([
  "AGENTS.md",
  "RULES-plan.md",
  "RULES-code.md",
  "RULES-review.md",
  "RULES-research.md",
  "RULES-delegate.md",
]);

const STATE_SYMBOL = Symbol.for("dsh.delegation.enforcement.state");
const STATE_WEAKMAP = new WeakMap();
let lastCreatedState = null;

const PARALLEL_INTENT =
  /paralel|parallel|simult[âa]ne|simultan|concorrente|concurrent/i;
const PARALLEL_COMPOSITION =
  /\bparallel\s*\(|\bpipeline\s*\(|Promise\s*\.\s*all\s*\(/;
const LOOP_WITH_AWAITED_AGENT =
  /\b(?:for|while|do)\b[\s\S]{0,800}?\bawait\s+agent\s*\(/;
const DELEGATION_HEADER_TEST =
  /\bmode\s*=\s*(PLANNING|DELIVER|DEBUG|RESEARCH)\s+depth\s*=\s*(\d+)\s+budget\s*=\s*(\d+)\s+extra_budget\s*=\s*(\d+)/i;
const TOPOLOGY_LINE = /\btopologia\s+etapa=\d+[^\n]*/gi;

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
    return content.map((part) => extractTextFromContent(part)).join("\n");
  }
  if (typeof content === "object") {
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

/**
 * Parses all `topologia etapa=<1-6> frentes=<...> paralelas=<n> despachados=<n> profundidade=<0-4> nao_divididas=<...>`
 * receipts from text or message structures.
 */
export function parseTopologyReceipts(input) {
  const rawText =
    typeof input === "string" ? input : extractTextFromContent(input);
  if (!rawText) return [];

  const cleaned = stripSystemReminders(rawText);
  const receipts = [];
  const regex =
    /topologia\s+etapa=(\d+)\s+frentes=([^\s`]+)\s+paralelas=(\d+)\s+despachados=(\d+)\s+profundidade=(\d+)\s+nao_divididas=([^\s`]+)/g;

  let match;
  while ((match = regex.exec(cleaned)) !== null) {
    const raw = match[0];
    const etapa = Number(match[1]);
    const frentesRaw = match[2];
    const frentes = frentesRaw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const paralelas = Number(match[3]);
    const despachados = Number(match[4]);
    const profundidade = Number(match[5]);
    const naoDivididas = match[6].trim().replace(/[.;,]+$/, "");

    const entries = [];
    const invalidReasons = [];

    if (naoDivididas !== "nenhuma") {
      const parts = naoDivididas
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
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

    const validStage = Number.isInteger(etapa) && etapa >= 1 && etapa <= 6;
    const validDepth =
      Number.isInteger(profundidade) && profundidade >= 0 && profundidade <= 4;
    const validFrentes =
      frentes.length > 0 && frentes.every((f) => /^[a-z0-9_-]+$/.test(f));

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
      validStage,
      validDepth,
      validFrentes,
    });
  }

  return receipts;
}

/**
 * Detects Workflows mode, depth, budgets, coordinator/multi-front cues, and permissions
 * from session messages, prompt strings, or agent objects.
 */
export function detectWorkflowsContext(messagesOrText) {
  let mode = null;
  let depth = null;
  let budget = null;
  let extraBudget = null;
  let isWorkflows = false;
  let isMultiFront = false;
  let isCoordinator = false;
  let hasUserNoDelegateInstruction = false;
  let readOnly = false;
  let hasDelegationHeader = false;

  const textChunks = [];

  if (typeof messagesOrText === "string") {
    textChunks.push(messagesOrText);
  } else if (Array.isArray(messagesOrText)) {
    for (const msg of messagesOrText) {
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
    if (Number.isFinite(Number(obj.depth))) {
      depth = Number(obj.depth);
    }
    if (Number.isFinite(Number(obj.budget))) {
      budget = Number(obj.budget);
    }
    if (Number.isFinite(Number(obj.extraBudget ?? obj.extra_budget))) {
      extraBudget = Number(obj.extraBudget ?? obj.extra_budget);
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
    if (typeof obj.prompt === "string") {
      textChunks.push(obj.prompt);
    }
    if (typeof obj.options?.prompt === "string") {
      textChunks.push(obj.options.prompt);
    }
    if (Array.isArray(obj.messages)) {
      const sub = detectWorkflowsContext(obj.messages);
      if (sub.mode) mode = sub.mode;
      if (sub.depth !== null && depth === null) depth = sub.depth;
      if (sub.budget !== null && budget === null) budget = sub.budget;
      if (sub.extraBudget !== null && extraBudget === null) extraBudget = sub.extraBudget;
      if (sub.isWorkflows) isWorkflows = true;
      if (sub.isMultiFront) isMultiFront = true;
      if (sub.isCoordinator) isCoordinator = true;
      if (sub.hasUserNoDelegateInstruction) hasUserNoDelegateInstruction = true;
      if (sub.readOnly) readOnly = true;
    }
    if (Array.isArray(obj.session?.messages)) {
      const sub = detectWorkflowsContext(obj.session.messages);
      if (sub.mode) mode = sub.mode;
      if (sub.depth !== null && depth === null) depth = sub.depth;
      if (sub.budget !== null && budget === null) budget = sub.budget;
      if (sub.extraBudget !== null && extraBudget === null) extraBudget = sub.extraBudget;
      if (sub.isWorkflows) isWorkflows = true;
      if (sub.isMultiFront) isMultiFront = true;
      if (sub.isCoordinator) isCoordinator = true;
      if (sub.hasUserNoDelegateInstruction) hasUserNoDelegateInstruction = true;
      if (sub.readOnly) readOnly = true;
    }
  }

  for (const rawChunk of textChunks) {
    const chunk = stripSystemReminders(rawChunk);
    if (!chunk.trim()) continue;

    // A chunk carrying a delegation header is the agent's own brief: it decides the
    // role, so inherited parent history and quoted topology receipts must not leak in.
    if (DELEGATION_HEADER_TEST.test(chunk)) {
      hasDelegationHeader = true;
      isMultiFront = false;
      isCoordinator = false;
      hasUserNoDelegateInstruction = false;
      readOnly = false;
    }
    const chunkForRoleCues = chunk.replace(TOPOLOGY_LINE, " ");

    const delegationHeaderRe =
      /\bmode\s*=\s*(PLANNING|DELIVER|DEBUG|RESEARCH)\s+depth\s*=\s*(\d+)\s+budget\s*=\s*(\d+)\s+extra_budget\s*=\s*(\d+)/gi;
    let m;
    while ((m = delegationHeaderRe.exec(chunk)) !== null) {
      mode = m[1].toUpperCase();
      depth = Number(m[2]);
      budget = Number(m[3]);
      extraBudget = Number(m[4]);
      isWorkflows = true;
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
      if (depth === null) {
        depth = 0;
      }
    }

    const standaloneModeRe =
      /(?:^|\n|\s)mode\s*=\s*(PLANNING|DELIVER|DEBUG|RESEARCH)\b/gi;
    while ((m = standaloneModeRe.exec(chunk)) !== null) {
      mode = m[1].toUpperCase();
      isWorkflows = true;
    }

    const depthMatch = chunk.match(/\bdepth\s*=\s*(\d+)\b/i);
    if (depthMatch) {
      depth = Number(depthMatch[1]);
    }
    const budgetMatch = chunk.match(/(?:^|\s)budget\s*=\s*(\d+)\b/i);
    if (budgetMatch) {
      budget = Number(budgetMatch[1]);
    }
    const extraBudgetMatch = chunk.match(/\bextra_budget\s*=\s*(\d+)\b/i);
    if (extraBudgetMatch) {
      extraBudget = Number(extraBudgetMatch[1]);
    }

    // Check explicit user instruction not to delegate
    if (
      /\b(?:do\s+not\s+delegate|don't\s+delegate|no\s+subagents|without\s+subagents|do\s+not\s+spawn\s+subagents|n[aã]o\s+delegue|sem\s+subagentes|n[aã]o\s+crie\s+subagentes|instrucao_usuario)\b/i.test(
        chunk
      ) ||
      /(?:不派子代理|不要委派|禁止派子代理|不要创建子代理)/.test(chunk)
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
      if (hasCoordinatorRole) {
        isCoordinator = true;
      }
      if (hasMultipleFrontsCue) {
        isMultiFront = true;
        isCoordinator = true;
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

  const resolvedDepth = depth ?? 0;
  if (mode === "PLANNING" || mode === "RESEARCH") {
    readOnly = true;
  }
  if (resolvedDepth >= 4) {
    isCoordinator = false;
  }

  const role =
    resolvedDepth >= 4
      ? "terminal_executor"
      : resolvedDepth === 0
      ? "principal"
      : isCoordinator
      ? "coordinator"
      : "executor";

  return {
    mode,
    depth: resolvedDepth,
    budget,
    extraBudget,
    isWorkflows,
    isMultiFront,
    isCoordinator,
    hasUserNoDelegateInstruction,
    hasDelegationHeader,
    readOnly,
    role,
  };
}

function createFreshState() {
  return {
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
  };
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
  try {
    const subagentsSvc = ctx?.get?.("subagents");
    const dynamicMax = subagentsSvc?.resolveMaxDepth?.();
    if (Number.isFinite(Number(dynamicMax))) {
      return Number(dynamicMax);
    }
  } catch {
    // Fallback to config
  }
  return Number.isFinite(Number(config?.maxDepth)) ? Number(config.maxDepth) : 4;
}

function resolveMaxActiveSubagents(ctx, config) {
  try {
    const subagentsSvc = ctx?.get?.("subagents");
    const dynamicActive = subagentsSvc?.config?.maxActiveSubagents?.get?.();
    if (Number.isFinite(Number(dynamicActive))) {
      return Number(dynamicActive);
    }
  } catch {
    // Fallback to config
  }
  return Number.isFinite(Number(config?.maxActiveSubagents))
    ? Number(config.maxActiveSubagents)
    : 19;
}

function createAgentState(agentId, initial = {}) {
  return {
    agentId,
    agent: initial.agent ?? null,
    parentId: initial.parentId ?? null,
    depth: initial.depth ?? 0,
    mode: initial.mode ?? null,
    budget: initial.budget ?? null,
    extraBudget: initial.extraBudget ?? null,
    isWorkflows: Boolean(initial.isWorkflows),
    isMultiFront: Boolean(initial.isMultiFront),
    isCoordinator: Boolean(initial.isCoordinator),
    hasUserNoDelegateInstruction: Boolean(initial.hasUserNoDelegateInstruction),
    readOnly: Boolean(initial.readOnly),
    turnIndex: 0,
    correctionCount: 0,
    _steeredPending: false,
    _lastStep: null,
    turnToolCalls: [],
    turnProductReads: 0,
    preDelegationProductReads: 0,
    preDelegationReadCapExceeded: false,
    turnWriteCalls: 0,
    writtenPaths: new Set(),
    writtenFrontDirs: new Set(),
    unjustifiedSequentialExecution: false,
    turnDelegations: 0,
    toolDelegationCalls: 0,
    actualDispatchedInStage: 0,
    actualDispatchedTotal: 0,
    maxObservedSubtreeDepth: initial.depth ?? 0,
    waitingForChildren: false,
    receipts: [],
    runtimeGuidance: "",
  };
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
  if (agentObj) {
    syncAgentMetadata(agentState, agentObj);
  }
  return agentState;
}

function syncAgentMetadata(agentState, agentObj, extraMessagesOrPrompt = null) {
  if (!agentObj && !extraMessagesOrPrompt) return agentState;

  const headerDepth = Number(agentObj?.session?.header?.delegationDepth ?? NaN);
  const optDepth = Number(agentObj?.options?.subagentDepth ?? NaN);
  const propDepth = Number(agentObj?.depth ?? NaN);

  const numericDepths = [headerDepth, optDepth, propDepth].filter((d) =>
    Number.isFinite(d)
  );
  if (numericDepths.length > 0) {
    agentState.depth = Math.max(agentState.depth, ...numericDepths);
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
  if (Number.isFinite(Number(agentObj?.budget))) {
    agentState.budget = Number(agentObj.budget);
  }
  if (Number.isFinite(Number(agentObj?.extraBudget ?? agentObj?.extra_budget))) {
    agentState.extraBudget = Number(
      agentObj.extraBudget ?? agentObj.extra_budget
    );
  }
  if (typeof agentObj?.isCoordinator === "boolean") {
    agentState.isCoordinator = agentObj.isCoordinator;
  }
  if (typeof agentObj?.isMultiFront === "boolean") {
    agentState.isMultiFront = agentObj.isMultiFront;
  }

  const sources = [];
  if (Array.isArray(agentObj?.session?.messages)) {
    sources.push(...agentObj.session.messages);
  }
  if (Array.isArray(agentObj?.messages)) {
    sources.push(...agentObj.messages);
  }
  if (typeof agentObj?.prompt === "string") {
    sources.push(agentObj.prompt);
  }
  if (typeof agentObj?.options?.prompt === "string") {
    sources.push(agentObj.options.prompt);
  }
  if (extraMessagesOrPrompt) {
    if (Array.isArray(extraMessagesOrPrompt)) {
      sources.push(...extraMessagesOrPrompt);
    } else {
      sources.push(extraMessagesOrPrompt);
    }
  }

  if (sources.length > 0) {
    const detected = detectWorkflowsContext(sources);
    if (detected.mode) {
      agentState.mode = detected.mode;
    }
    if (Number.isFinite(detected.depth) && detected.depth > 0) {
      agentState.depth = Math.max(agentState.depth, detected.depth);
    }
    if (detected.budget !== null) {
      agentState.budget = detected.budget;
    }
    if (detected.extraBudget !== null) {
      agentState.extraBudget = detected.extraBudget;
    }
    if (detected.isWorkflows) {
      agentState.isWorkflows = true;
    }
    if (detected.hasDelegationHeader) {
      // The agent's own brief decides its role; inherited history must not override it.
      agentState.isMultiFront = Boolean(detected.isMultiFront);
      agentState.isCoordinator = Boolean(detected.isCoordinator);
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
    }
  }

  if (agentState.mode === "PLANNING" || agentState.mode === "RESEARCH") {
    agentState.readOnly = true;
  }
  if (agentState.depth >= 4) {
    agentState.isCoordinator = false;
  }
  agentState.maxObservedSubtreeDepth = Math.max(
    agentState.maxObservedSubtreeDepth,
    agentState.depth
  );

  return agentState;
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

function checkToolsAllowSubagent(agent) {
  if (!agent) return true;
  const tools = agent.tools ?? agent.Tools ?? agent.options?.tools;
  if (!tools) return true;
  if (Array.isArray(tools)) {
    const names = tools.map((t) =>
      typeof t === "string" ? t : t?.name ?? ""
    );
    return (
      names.includes("subagent") ||
      names.includes("subagent_fork") ||
      names.includes("workflow")
    );
  }
  if (tools instanceof Set) {
    return (
      tools.has("subagent") ||
      tools.has("subagent_fork") ||
      tools.has("workflow")
    );
  }
  return true;
}

function hasRunningChildren(ctx, state, agentId) {
  const activeSet = state.activeChildIdsByParent.get(agentId);
  if (activeSet && activeSet.size > 0) {
    return true;
  }

  try {
    const agentsMap = ctx?.get?.("agents") ?? ctx?.agents;
    if (agentsMap && typeof agentsMap.values === "function") {
      for (const candidate of agentsMap.values()) {
        const parentSessionId =
          candidate?.parentId ?? candidate?.session?.header?.parentSession;
        if (
          parentSessionId === agentId &&
          (candidate?.status === "running" || candidate?.state === "running")
        ) {
          return true;
        }
      }
    }

    const subagentsSvc = ctx?.get?.("subagents");
    const children = subagentsSvc?.listChildren?.(agentId);
    if (Array.isArray(children)) {
      for (const child of children) {
        if (child?.status === "running" || child?.state === "running") {
          return true;
        }
        const childId = child?.id ?? child?.agentId ?? child?.childId;
        if (childId) {
          const agentObj = ctx?.get?.("agents")?.get?.(childId);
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

function extractTurnAssistantText(turn, agent) {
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

  if (chunks.length === 0 && Array.isArray(agent?.session?.messages)) {
    for (let i = agent.session.messages.length - 1; i >= 0; i--) {
      const msg = agent.session.messages[i];
      if (msg?.role === "assistant") {
        chunks.push(extractTextFromContent(msg));
        break;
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
  state.config = {
    maxDepth: config.maxDepth ?? 4,
    maxActiveSubagents: config.maxActiveSubagents ?? 19,
    maxCorrectionsPerTurn: config.maxCorrectionsPerTurn ?? 2,
    maxPreDelegationProductReads: config.maxPreDelegationProductReads ?? 3,
    ...config,
  };

  const onAgentCreated = (payload = {}) => {
    const agent = payload?.agent ?? payload;
    const source = payload?.source ?? "create";
    const agentId = agent?.id ?? payload?.agentId ?? "default";
    const agentState = ensureAgentState(state, agentId, agent);

    if (source === "resume" && Array.isArray(agent?.session?.events)) {
      for (const ev of agent.session.events) {
        const evType = ev?.type ?? ev?.plugin ?? ev?.name;
        if (
          evType === "plugin:workflows/delegation-state" ||
          evType === "plugin:workflows/delegation-enforcement"
        ) {
          const data = ev?.data ?? ev?.payload ?? ev?.record ?? ev;
          if (Number.isFinite(Number(data?.depth))) {
            agentState.depth = Math.max(agentState.depth, Number(data.depth));
          }
          if (
            typeof data?.mode === "string" &&
            WORKFLOWS_MODES.includes(data.mode.toUpperCase())
          ) {
            agentState.mode = data.mode.toUpperCase();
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
        }
      }
    }

    return agentState;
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
    syncAgentMetadata(agentState, agent, extraContext);

    const step = payload?.step ?? 0;
    const isTurnStartStep =
      step === 0 || (step === 1 && agentState._lastStep !== 0);
    agentState._lastStep = step;

    if (agentState._steeredPending) {
      agentState._steeredPending = false;
      agentState.preDelegationProductReads = 0;
      agentState.preDelegationReadCapExceeded = false;
      agentState.unjustifiedSequentialExecution = false;
    } else if (isTurnStartStep) {
      agentState.turnIndex += 1;
      agentState.correctionCount = 0;
    }

    if (isTurnStartStep) {
      agentState.turnToolCalls = [];
      agentState.turnProductReads = 0;
      agentState.preDelegationProductReads = 0;
      agentState.preDelegationReadCapExceeded = false;
      agentState.turnWriteCalls = 0;
      agentState.writtenPaths = new Set();
      agentState.writtenFrontDirs = new Set();
      agentState.unjustifiedSequentialExecution = false;
      agentState.turnDelegations = 0;
      agentState.waitingForChildren = false;

      const maxDepth = resolveMaxDepth(ctx, state.config);
      const maxActive = resolveMaxActiveSubagents(ctx, state.config);
      const roleDesc =
        agentState.depth >= maxDepth
          ? "Terminal Executor (depth=4 cutoff: subagent spawning forbidden)"
          : agentState.depth === 0
          ? "Principal Coordinator"
          : "Coordinator / Executor";
      const guidance = `[dsh-delegation-enforcement] depth=${agentState.depth}/${maxDepth} (${roleDesc}) mode=${agentState.mode ?? "PLANNING"} maxActiveSubagents=${maxActive}`;

      agentState.runtimeGuidance = guidance;
      if (typeof payload?.deferContext === "function") {
        payload.deferContext(guidance);
      }
      if (typeof payload?.appendSystemPrompt === "function") {
        payload.appendSystemPrompt(guidance);
      }
      if (
        typeof payload?.systemPrompt === "string" &&
        !payload.systemPrompt.includes("[dsh-delegation-enforcement]")
      ) {
        payload.systemPrompt = `${payload.systemPrompt}\n${guidance}`;
      }
      if (agent && typeof agent === "object") {
        agent.runtimeDelegationContext = {
          depth: agentState.depth,
          maxDepth,
          maxActiveSubagents: maxActive,
          mode: agentState.mode ?? "PLANNING",
          role: roleDesc,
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

    const agentState = ensureAgentState(state, agentId, agent);
    syncAgentMetadata(
      agentState,
      agent ?? exec,
      exec?.messages ?? exec?.prompt ?? null
    );

    const maxDepth = resolveMaxDepth(ctx, state.config);
    const maxPreDelegationReads =
      state.config.maxPreDelegationProductReads ?? 3;

    const filePath = String(args?.file_path ?? args?.path ?? "");
    const ruleFile = toolName === "read" && isRuleFilePath(filePath);

    agentState.turnToolCalls.push({
      toolName,
      args,
      timestamp: Date.now(),
      isRuleFile: ruleFile,
    });

    const activeMode = agentState.mode;
    const isReadOnlyAgent =
      activeMode === "PLANNING" ||
      activeMode === "RESEARCH" ||
      agentState.readOnly === true;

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

    // 6. Track delegations, pre-delegation product reads, and sequential execution
    if (isDelegationTool) {
      agentState.toolDelegationCalls += 1;
      agentState.turnDelegations += 1;
      agentState.preDelegationReadCapExceeded = false;
      agentState.unjustifiedSequentialExecution = false;
      state.lastDelegatingAgentId = agentId;
    } else if (toolName === "read" && !ruleFile) {
      agentState.turnProductReads += 1;
      if (
        agentState.turnDelegations === 0 &&
        agentState.actualDispatchedInStage === 0 &&
        agentState.depth < maxDepth &&
        activeMode !== "PLANNING"
      ) {
        agentState.preDelegationProductReads += 1;
        if (agentState.preDelegationProductReads > maxPreDelegationReads) {
          agentState.preDelegationReadCapExceeded = true;
        }
      }
    } else if (toolName === "write" || toolName === "edit") {
      const isTestFile = /\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(filePath);
      agentState.turnWriteCalls += 1;
      if (filePath) {
        agentState.writtenPaths.add(filePath.replace(/\\/g, "/"));
        if (!isTestFile) {
          agentState.writtenFrontDirs.add(extractFrontBucket(filePath));
        }
      }
      const hasBudget = !(
        agentState.budget === 0 &&
        (agentState.extraBudget === 0 || agentState.extraBudget === null)
      );
      if (
        agentState.depth < maxDepth &&
        activeMode !== "PLANNING" &&
        activeMode !== "RESEARCH" &&
        hasBudget &&
        !agentState.hasUserNoDelegateInstruction &&
        agentState.turnDelegations === 0 &&
        agentState.actualDispatchedInStage === 0
      ) {
        if (
          agentState.writtenFrontDirs.size >= 2 ||
          ((agentState.isMultiFront || agentState.isCoordinator) &&
            agentState.turnWriteCalls >= 2)
        ) {
          agentState.unjustifiedSequentialExecution = true;
        }
      }
    }

    if (typeof next === "function") {
      const res = await next();
      return res === undefined ? { kind: "allow" } : res;
    }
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

    const childState = ensureAgentState(state, childId, childObj);
    childState.parentId = parentId;
    childState.depth = Math.max(childState.depth, depth);
    childState.maxObservedSubtreeDepth = Math.max(
      childState.maxObservedSubtreeDepth,
      depth
    );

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

    parentState.actualDispatchedTotal += 1;
    parentState.actualDispatchedInStage += 1;
    parentState.turnDelegations += 1;
    parentState.preDelegationReadCapExceeded = false;
    parentState.unjustifiedSequentialExecution = false;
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

    const record = {
      runId,
      childId,
      parentId,
      depth,
      provider: event?.provider ?? "deepseek",
      model: event?.model ?? "",
      startedAt: event?.startedAt ?? Date.now(),
      endedAt: null,
      stopReason: null,
      status: "running",
    };
    state.delegations.push(record);

    appendSessionRecord(parentState.agent, "plugin:workflows/delegation-state", {
      depth: parentState.depth,
      mode: parentState.mode,
      delegationsDispatched: parentState.actualDispatchedTotal,
      actualDispatchedInStage: parentState.actualDispatchedInStage,
      maxObservedSubtreeDepth: parentState.maxObservedSubtreeDepth,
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
  };

  const onAgentTurnStopping = async (payload = {}) => {
    const agent = payload?.agent ?? null;
    const turn = payload?.turn ?? payload;
    const agentId = agent?.id ?? payload?.agentId ?? "default";

    const agentState = ensureAgentState(state, agentId, agent);
    syncAgentMetadata(agentState, agent);

    // CRITICAL RULE 1: Never block or steer when children are still running
    if (hasRunningChildren(ctx, state, agentId)) {
      agentState.waitingForChildren = true;
      return;
    }
    agentState.waitingForChildren = false;

    const turnText = extractTurnAssistantText(turn, agent);
    const receipts = parseTopologyReceipts(turnText);
    if (receipts.length > 0) {
      agentState.receipts.push(...receipts);
    }

    const actualDispatched = Math.max(
      agentState.actualDispatchedInStage,
      agentState.actualDispatchedTotal,
      agentState.turnDelegations,
      agentState.toolDelegationCalls
    );
    const maxDepth = resolveMaxDepth(ctx, state.config);
    const maxPreDelegationReads =
      state.config.maxPreDelegationProductReads ?? 3;
    const maxCorrections = state.config.maxCorrectionsPerTurn ?? 2;

    let violationCode = null;
    let violationReason = null;

    // 1. Check for fabricated `despachados` in any emitted `topologia` receipt
    for (const receipt of receipts) {
      if (receipt.despachados > actualDispatched) {
        violationCode = "FABRICATED_RECEIPT_DESPACHADOS";
        violationReason = `Receipt claims despachados=${receipt.despachados} in etapa=${receipt.etapa}, but runtime subagent/start recorded only ${actualDispatched} actual delegation(s).`;
        break;
      }
    }

    // 2. Check for invalid closed-set reason in `nao_divididas`
    if (!violationCode) {
      for (const receipt of receipts) {
        if (!receipt.validReasons) {
          violationCode = "INVALID_NAO_DIVIDIDAS_REASON";
          violationReason = `Receipt has invalid nao_divididas="${receipt.naoDivididas}" (invalid reasons: ${receipt.invalidReasons.join(", ")}). Allowed closed set: ${CLOSED_SET_REASONS.join(", ")}.`;
          break;
        }
      }
    }

    // 3. Check coordinator eligibility and omitted mandatory delegation / pre-delegation read cap / sequential execution
    const hasBudget = !(
      agentState.budget === 0 &&
      (agentState.extraBudget === 0 || agentState.extraBudget === null)
    );
    const toolsAllowSubagent = checkToolsAllowSubagent(agent);
    const isEligibleForDelegation =
      agentState.depth < maxDepth &&
      agentState.mode !== "PLANNING" &&
      hasBudget &&
      !agentState.hasUserNoDelegateInstruction &&
      toolsAllowSubagent;

    if (!violationCode && isEligibleForDelegation && actualDispatched === 0) {
      const hasMultiFrontReceiptWithBogusUnica = receipts.some(
        (r) =>
          r.despachados === 0 &&
          (r.frentes.length >= 2 ||
            (agentState.isMultiFront &&
              r.entries.some((e) => e.motivo === "unica")))
      );

      const hasLegitimateSingleFrontExemption =
        !agentState.isMultiFront &&
        !agentState.unjustifiedSequentialExecution &&
        !agentState.preDelegationReadCapExceeded &&
        receipts.length > 0 &&
        receipts.every(
          (r) =>
            r.validReasons &&
            r.frentes.length === 1 &&
            r.entries.length > 0
        );

      if (agentState.preDelegationReadCapExceeded) {
        violationCode = "PRE_DELEGATION_READ_CAP_EXCEEDED";
        violationReason = `Eligible agent at depth=${agentState.depth} read ${agentState.preDelegationProductReads} product files before delegating (max allowed is ${maxPreDelegationReads}). Delegate exploration or fronts to subagents.`;
      } else if (agentState.unjustifiedSequentialExecution) {
        violationCode = "SEQUENTIAL_EXECUTION_VIOLATION";
        violationReason = `Eligible coordinator at depth=${agentState.depth} performed sequential multi-front product modifications without delegating to subagents.`;
      } else if (
        !hasLegitimateSingleFrontExemption &&
        (agentState.isMultiFront ||
          agentState.isCoordinator ||
          hasMultiFrontReceiptWithBogusUnica)
      ) {
        violationCode = "OMITTED_MANDATORY_DELEGATION";
        violationReason = `Eligible coordinator at depth=${agentState.depth} (mode=${agentState.mode ?? "DELIVER"}) attempted to finish turn on a multi-front task with 0 subagents dispatched.`;
      }
    }

    if (!violationCode) {
      return;
    }

    if (agentState.correctionCount < maxCorrections) {
      agentState.correctionCount += 1;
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
  };

  state.handlers = {
    "agent/created": onAgentCreated,
    "agent/pre-step": onAgentPreStep,
    "tools/pre-execute": onToolsPreExecute,
    "subagent/start": onSubagentStart,
    "subagent/end": onSubagentEnd,
    "agent/turn-stopping": onAgentTurnStopping,
  };

  if (typeof ctx?.on === "function") {
    ctx.on("agent/created", onAgentCreated);
    ctx.on("agent/pre-step", onAgentPreStep);
    ctx.on("tools/pre-execute", onToolsPreExecute);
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
  isRuleFilePath,
  stripNonExecutableJs,
  inspectWorkflow,
  parseTopologyReceipts,
  detectWorkflowsContext,
  getEnforcementState,
  apply,
};
