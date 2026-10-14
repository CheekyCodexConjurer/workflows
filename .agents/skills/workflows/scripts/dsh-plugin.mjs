import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { inside, plainPath, writeModes, noWriteModes, ledger } from './state.mjs';
import { projectConfig, protectedPath } from './project-config.mjs';
import { inspect, words } from './wf-guard.mjs';
import { attachFailureLearning } from './wf-failures.mjs';

export const name = 'workflows-guard';
export const inject = ['tools', 'skills'];
export const validModes = new Set([...writeModes, ...noWriteModes, 'COMMIT']);
export const subagentTools = new Set([
  'subagent', 'subagent_fork', 'workflow', 'send_message', 'interrupt_agent', 'list_agents',
  'spawn_teammate', 'team_task_create', 'team_task_list', 'team_task_get', 'team_task_update',
  'ralph', 'subagent_codex', 'subagent_claude_code'
]);
const shellTools = new Set(['pwsh', 'powershell', 'bash', 'sh', 'cmd', 'persistent-pwsh', 'persistent-bash', 'terminal', 'run_command']);
const writeTools = new Set(['write', 'edit', 'apply_patch', 'notebook_edit', 'str_replace_editor']);
const cancelBrainPattern = /\b(?:cancel(?:ar)?\s+brain|sair\s+do\s+brain|encerrar\s+brain|exit\s+brain|stop\s+brain)\b/i;
const modePattern = /(?:^|\s)(?:\$workflows|\/workflows)\s+mode=([A-Za-z.]+)\b/i;
// Naming the reviewer ROLE is a designation; merely mentioning it is not. The cue verb has to sit
// in the same sentence as the role wording, because a delegated child that only QUOTES this guard's
// own refusal message used to be pinned read-only with no way back: it cannot produce the user
// message `role=executor` that releases the designation, and shell, writes and delegation are all
// refused by that very role. Measured: a child whose task text quoted
// "Revisor somente-leitura: ferramenta de execucao/escrita/delegacao recusada" could neither edit
// nor run a test nor report back.
const reviewerRolePattern = /\brole\s*=\s*reviewer\b/i;
const reviewerCuePattern = /(?:\batue\b|\batua\b|\batuar\b|\baja\b|\bagir\b|\bassuma\b|\bseja\b|\bvoc[eê]\s+[eé]\b|\byou\s+are\b|\bact\s+as\b|\bassume\b|\bpapel\s*:|\brole\s*:)[^.!?]{0,120}?\b(?:revisor|reviewer)\b[^.!?]{0,120}?\b(?:somente-leitura|read-only)\b/i;
// `read-only independent reviewer` is the English wording the previous pattern accepted: it must keep
// designating, or a session told in English to review without writing would stay free to write.
const reviewerEnglishPattern = /\bread-only\s+(?:independent\s+)?reviewer\b/i;
export function isReviewerDesignation(text) {
  const input = String(text || '');
  return reviewerRolePattern.test(input) || reviewerCuePattern.test(input) || reviewerEnglishPattern.test(input);
}
// The designation is deliberately sticky, so it needs a way back: only a user message can carry
// it, and an agent cannot forge one, so an explicit release is safe and avoids a session that can
// never write or use the terminal again because a quoted phrase tripped the pattern above.
const releaseRolePattern = /\brole\s*=\s*executor\b/i;
// CodeGraph preparation is the one subcommand family authorized in every mode.
const codegraphSubcommands = new Set(['init', 'index', 'sync', 'status', 'serve']);
// Shell composition is what makes a concatenated command a different command. `words()`
// refuses it in text form; the token form is checked too, so the CodeGraph authorization
// can never be a prefix that carries another command along.
const shellComposition = /[\r\n;$`|&<>]/;
// Control characters (including NUL) are never part of a literal path or subcommand and are
// exactly what a host may treat as a command separator.
const controlCharacters = /[\u0000-\u001f\u007f]/;

export function verifyGuardReady() {
  if (typeof inspect !== 'function' || typeof projectConfig !== 'function' || typeof words !== 'function' || !Array.isArray(writeModes)) {
    throw new Error('Falha ao ativar workflows-guard: validadores indisponiveis');
  }
  return true;
}

// Returns the tokens only for ONE literal `codegraph <init|index|sync|status|serve>` invocation.
// `codegraph sync; git reset --hard` is not that, so it falls through to the command guard
// instead of inheriting the CodeGraph authorization. Preparation needs nothing beyond the
// subcommand and its flags, so any extra positional token (which could carry a stray command)
// also disqualifies the form.
export function codegraphInvocation(tokens) {
  if (!Array.isArray(tokens) || tokens.length < 2) return null;
  if (tokens.some(token => typeof token !== 'string' || controlCharacters.test(token) || shellComposition.test(token))) return null;
  const exe = path.basename(String(tokens[0])).toLowerCase().replace(/\.(exe|cmd|bat)$/, '');
  if (exe !== 'codegraph') return null;
  if (!codegraphSubcommands.has(String(tokens[1]).toLowerCase())) return null;
  if (tokens.slice(2).some(token => !token.startsWith('-'))) return null;
  return tokens;
}

// Same repo, compared the way the platform compares paths (Windows is case-insensitive).
function sameRepo(a, b) {
  const left = path.resolve(String(a || '')), right = path.resolve(String(b || ''));
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}

export function readBook(file, repo) {
  const full = path.isAbsolute(file) ? file : path.resolve(repo, file);
  if (!fs.existsSync(full)) return { error: `livro configurado ausente: ${full}` };
  try { return { book: ledger(full), file: full }; }
  catch (e) { return { error: `livro configurado invalido (${full}): ${e.message}` }; }
}

// Which book governs this session. A single DSH profile serves many tasks, so the active
// book of the session repo is resolved per task; an explicit `ledgerFile` pins one book for
// deployments that dedicate a profile to a task. Without either, task scope cannot be
// checked and every write in an executor mode would pass unfiltered.
export function activeBook(repo, configured) {
  if (configured) {
    const resolved = readBook(configured, repo);
    // A pin only governs the repo it was recorded for; another task's repo falls back to
    // that repo's own active book instead of being judged against a foreign scope.
    if (resolved.error || sameRepo(resolved.book.repo, repo)) return resolved;
  }
  const dir = path.join(path.resolve(repo), '.local', 'workflows');
  if (!fs.existsSync(dir)) return {};
  let best;
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.json')) continue;
    const full = path.join(dir, name);
    let book;
    try { book = ledger(full); } catch { continue; }
    // A book without a usable date cannot be ordered; taking it because "undefined" sorts high
    // would silently hand the session a foreign scope.
    if (typeof book.updatedAt !== 'string' || !writeModes.includes(book.mode) || !sameRepo(book.repo, repo)) continue;
    if (!best || String(book.updatedAt) > String(best.book.updatedAt)) best = { book, file: full };
  }
  return best || {};
}

export function detectModeChange(text, currentMode = 'ALINHAMENTO') {
  const input = String(text || '');
  if (currentMode === 'BRAIN') {
    if (cancelBrainPattern.test(input)) return { mode: 'ALINHAMENTO', changed: true, exitedBrain: true };
    const attempted = input.match(modePattern);
    if (attempted && attempted[1].toUpperCase() !== 'BRAIN') {
      return { mode: 'BRAIN', changed: false, ignoredInBrain: attempted[1].toUpperCase() };
    }
    return { mode: 'BRAIN', changed: false };
  }
  const match = input.match(modePattern);
  if (!match) return { mode: currentMode || 'ALINHAMENTO', changed: false };
  const requested = match[1].toUpperCase();
  if (!validModes.has(requested)) throw new Error(`Modo workflows desconhecido: ${match[1]}`);
  return { mode: requested, changed: requested !== currentMode, skillTriggered: input.includes('$workflows') };
}

// `full` is resolved by the caller, so a link/junction refusal becomes a deny with a reason
// instead of an exception escaping the guard.
function isAllowedNoWritePath(full, repo, scratch) {
  const repoRoot = path.resolve(repo);
  const codegraphDir = path.join(repoRoot, '.codegraph');
  if (inside(full, repoRoot, true)) {
    return inside(full, scratch, true) || inside(full, codegraphDir, true);
  }
  return inside(full, scratch, true) || inside(full, os.tmpdir(), true);
}

// A reviewer that a caller/agent DELIBERATELY designated stays read-only in every mode: reviews
// run in parallel with executor work (`review.md`). What must not survive is the reviewer role
// the REVIEW mode itself implied. The role belongs to the review activity, so leaving REVIEW for
// ANY other mode drops it: keeping it would lock terminal, delegation and `run_code` with no way
// back (measured: after REVIEW, `git status` stayed refused in BUG.FIX and COMMIT).
export function resolveRole(mode, role, source = 'designated') {
  if (role !== 'reviewer') return role;
  if (source !== 'mode') return 'reviewer';
  return mode === 'REVIEW' ? 'reviewer' : 'executor';
}

export function evaluateToolExecution({ mode = 'ALINHAMENTO', role = 'executor', roleSource = 'designated', toolName, args = {}, repo = process.cwd(), scratch, config, book, bookError, authorized = [] }) {
  verifyGuardReady();
  const activeMode = mode || book?.mode || 'ALINHAMENTO';
  if (!validModes.has(activeMode)) return { allow: false, reason: `Modo workflows desconhecido: ${activeMode}` };
  const tool = String(toolName || '').trim();
  const cfg = config || projectConfig(repo);
  const activeScratch = scratch || book?.scratch || cfg.scratch;

  if (role === 'reviewer') {
    // A DESIGNATED reviewer is pinned read-only and never delegates: a child of it would not carry
    // that pin. The role REVIEW implies is a different thing. REVIEW is a no-write mode, so the
    // fronts it dispatches inherit REVIEW (or fall back to a no-write default) and stay read-only
    // themselves (`resolveRole`); that is what lets review parallelise read-only investigation
    // without widening a single permission. Shell and writes stay refused for both.
    const delegation = roleSource === 'mode' && subagentTools.has(tool);
    if (shellTools.has(tool) || writeTools.has(tool) || tool === 'run_code' || (subagentTools.has(tool) && !delegation)) {
      return { allow: false, reason: 'Revisor somente-leitura: ferramenta de execucao/escrita/delegacao recusada' };
    }
    return { allow: true, mode: activeMode };
  }

  // A configured book that cannot be read means task scope is unenforceable. Failing closed
  // keeps the declared control real instead of degrading to "allow when the book is broken".
  if (bookError && writeModes.includes(activeMode) && (writeTools.has(tool) || shellTools.has(tool))) {
    return { allow: false, reason: `Escopo por tarefa indisponivel: ${bookError}` };
  }

  if (activeMode === 'BRAIN' || activeMode === 'ALINHAMENTO') {
    if (subagentTools.has(tool)) {
      return { allow: false, reason: `Modo ${activeMode}: subagentes e delegacao sao estritamente proibidos` };
    }
    if (tool === 'run_code') {
      const code = String(args?.code || args?.script || '');
      for (const forbidden of subagentTools) {
        if (new RegExp(`\\b${forbidden}\\b`).test(code)) {
          return { allow: false, reason: `Modo ${activeMode}: delegacao indireta via PTC (${forbidden}) recusada` };
        }
      }
    }
  }

  if (tool.startsWith('mcp__codegraph__') || tool === 'codegraph_explore') {
    return { allow: true, mode: activeMode, kind: 'codegraph' };
  }

  if (writeTools.has(tool)) {
    const rawTarget = args?.file_path || args?.path || args?.target_file || args?.notebook_path || '';
    if (activeMode === 'COMMIT') {
      return { allow: false, reason: 'Modo COMMIT (git-only): edicao de arquivos do produto recusada' };
    }
    let full;
    if (rawTarget) {
      try { full = plainPath(path.resolve(repo, rawTarget)); }
      catch (e) { return { allow: false, reason: `Alvo de escrita recusado: ${e.message}` }; }
      // The protected-path contract holds on every write path, tool or shell. `.git` writable
      // through a tool means a hook that the next git command of that repo executes.
      if (protectedPath(repo, full, cfg)) return { allow: false, reason: `Escrita em pasta protegida: ${rawTarget}` };
    }
    if (noWriteModes.includes(activeMode)) {
      if (!full || !isAllowedNoWritePath(full, repo, activeScratch)) {
        return { allow: false, reason: `Modo ${activeMode} somente-leitura: escrita fora do scratch/.codegraph recusada` };
      }
      return { allow: true, mode: activeMode, kind: 'isolated-write' };
    }
    if (book?.scope) {
      // A write tool whose target cannot be read cannot be checked against the task scope:
      // allowing it would leave the declared scope unenforced, so it fails closed.
      if (!full) return { allow: false, reason: 'Ferramenta de escrita sem caminho conferivel para o escopo da tarefa' };
      if (!inside(full, activeScratch, true) && inside(full, repo)) {
        const rel = path.relative(repo, full).replaceAll('\\', '/');
        if (!book.scope.includes(rel)) return { allow: false, reason: `Fora da tarefa: ${rel}` };
      }
    }
    return { allow: true, mode: activeMode };
  }

  if (shellTools.has(tool)) {
    // Several command shapes at once are ambiguous: the host runs exactly one of them, so a guard
    // that validates the other validates nothing. Measured: `{ command: 'git reset --hard',
    // argv: ['codegraph', 'sync'] }` was allowed as the CodeGraph preparation while the host ran
    // the destructive command, reopening the chaining bypass through a field the host ignores.
    // A field that is present but carries no literal text is refused instead of being ignored:
    // ignoring it is exactly how the executed command escapes validation.
    const fields = [['command', args?.command], ['cmd', args?.cmd], ['script', args?.script], ['CommandLine', args?.CommandLine]];
    const malformed = fields.filter(([, value]) => value !== undefined && value !== null && (typeof value !== 'string' || !value.trim()));
    if (malformed.length) {
      return { allow: false, reason: `Comando invalido: ${malformed.map(([field]) => field).join(', ')} sem texto literal` };
    }
    const shapes = fields.filter(([, value]) => typeof value === 'string' && value.trim());
    // An empty `argv` carries no command, so it is absence rather than a second shape.
    const argv = Array.isArray(args?.argv) && args.argv.length ? args.argv : undefined;
    const names = [...shapes.map(([field]) => field), ...(argv ? ['argv'] : [])];
    if (names.length > 1) {
      return { allow: false, reason: `Comando ambiguo: ${names.join(' e ')} juntos; o host executa apenas um deles` };
    }
    const cwd = args?.cwd || args?.workdir || args?.Cwd || repo;
    const text = shapes.length ? shapes[0][1].trim() : (argv ? argv.join(' ') : '');
    // Tokenize only what could be one literal command; `words()` refuses composition, and a
    // refusal here simply means "not the authorized form", not an error to surface.
    let tokens = argv || null;
    if (!tokens && !shellComposition.test(text)) {
      try { tokens = words(text); } catch { tokens = null; }
    }
    if (codegraphInvocation(tokens)) return { allow: true, mode: activeMode, kind: 'codegraph-cli' };
    try {
      const verdict = inspect({
        repo, scratch: activeScratch, cwd, command: argv ? undefined : text, argv,
        role, config: cfg, scope: book?.scope, book, mode: activeMode,
        authorized: [...(book?.authorizations || []).map(a => a.item), ...authorized]
      });
      return { allow: true, mode: activeMode, verdict };
    } catch (e) {
      return { allow: false, reason: e.message };
    }
  }

  return { allow: true, mode: activeMode };
}

function getService(targetCtx, serviceName) {
  if (!targetCtx) return undefined;
  if (typeof targetCtx.get === 'function') return targetCtx.get(serviceName);
  try {
    return targetCtx[serviceName];
  } catch {
    return undefined;
  }
}

function extractMessagesText(payload) {
  if (Array.isArray(payload?.messages)) {
    const chunks = [];
    for (const msg of payload.messages) {
      if (msg?.source?.kind && msg.source.kind !== 'user') continue;
      if (typeof msg?.content === 'string') chunks.push(msg.content);
      else if (Array.isArray(msg?.content)) {
        for (const block of msg.content) {
          if (block?.type === 'text' && typeof block.text === 'string') chunks.push(block.text);
        }
      }
    }
    if (chunks.length > 0) return chunks.join('\n');
  }
  return String(payload?.userText || payload?.prompt || payload?.message?.content || '');
}

function renderSkillBlock(skill) {
  const basePath = skill?.resourceBase?.kind === 'directory' ? skill.resourceBase.path : undefined;
  const resourceLines = basePath
    ? [`Base directory for this skill: ${basePath}`, 'Resolve relative paths mentioned by this skill against the base directory before using them. Load referenced resources only as needed.']
    : [`Resources for this skill are managed by provider "${skill?.provider || 'filesystem'}".`, 'Load referenced resources only as needed.'];
  return [
    `<skill_content name="${skill?.name || 'workflows'}">`,
    '<skill_resources>',
    ...resourceLines,
    '</skill_resources>',
    '',
    '<skill_instructions>',
    skill.content,
    '</skill_instructions>',
    '</skill_content>'
  ].join('\n');
}

function createSkillMessage(skillName, text) {
  const content = Object.freeze([Object.freeze({ type: 'text', text })]);
  const source = Object.freeze({ kind: 'skill-invocation', name: skillName, form: 'instructions' });
  return Object.freeze({ id: crypto.randomUUID(), role: 'user', content, source });
}

export function apply(ctx, pluginConfig = {}) {
  verifyGuardReady();
  const stateBySession = new Map();
  // Aprendizado de falhas: observa `tools/result` e devolve as licoes JA VALIDADAS deste projeto.
  // Nao participa de nenhuma decisao de permissao: o guard continua sendo a unica autoridade.
  // BRAIN veda artefato persistente e o revisor e somente-leitura por contrato, entao nenhum dos
  // dois grava registro; a decisao usa o MESMO estado de sessao que o guard ja mantem.
  const learning = attachFailureLearning(ctx, {
    defaultRepo: pluginConfig.repo || process.cwd(), shellTools,
    recordingAllowed: carrier => {
      const session = getSessionState(carrier);
      return session.mode !== 'BRAIN' && resolveRole(session.mode, session.role, session.roleSource) !== 'reviewer';
    }
  });
  const resolveSessionKey = carrier => carrier?.agent?.session?.id || carrier?.agent?.session?.header?.id || carrier?.session?.id || carrier?.session?.header?.id || carrier?.sessionId || carrier?.agent?.id || 'default';
  const getSessionState = (sessionIdOrCarrier = 'default') => {
    const isObj = typeof sessionIdOrCarrier === 'object' && sessionIdOrCarrier !== null;
    const key = isObj ? resolveSessionKey(sessionIdOrCarrier) : (sessionIdOrCarrier || 'default');
    if (!stateBySession.has(key)) {
      const parentKey = isObj ? sessionIdOrCarrier?.agent?.session?.header?.parentSession : undefined;
      const inheritedMode = parentKey && stateBySession.has(parentKey) ? stateBySession.get(parentKey).mode : (pluginConfig.defaultMode || 'ALINHAMENTO');
      stateBySession.set(key, { mode: inheritedMode, role: 'executor', roleSource: 'designated', book: undefined, bookError: undefined });
    }
    return stateBySession.get(key);
  };

  // The book is re-resolved per step because one profile can serve many tasks, and the
  // tool guard may run before the first pre-step; never judge a write without trying.
  const resolveBook = (session, repo) => {
    if (session.book || session.bookError) return session;
    const resolved = activeBook(repo, pluginConfig.ledgerFile);
    session.book = resolved.book;
    session.bookError = resolved.error;
    return session;
  };

  const evaluateCarrier = carrier => {
    const session = getSessionState(carrier);
    const repo = carrier?.agent?.session?.header?.cwd || carrier?.cwd || pluginConfig.repo || process.cwd();
    resolveBook(session, repo);
    // A carrier that names the reviewer role is designating it, so it must never be downgraded
    // by a `mode` role source left over from an earlier REVIEW.
    const carrierRole = carrier?.role || carrier?.agent?.role;
    const role = carrierRole === 'reviewer' ? 'reviewer' : resolveRole(session.mode, session.role, session.roleSource);
    // The source travels with the role: a reviewer the user designated never delegates, while the
    // reviewer REVIEW implies may open read-only fronts (`evaluateToolExecution`).
    const roleSource = carrierRole === 'reviewer' ? 'designated' : session.roleSource;
    // A missing or invalid configured book is a real control loss, not a reason to allow
    // everything: task scope cannot be enforced without it, so it fails closed.
    return evaluateToolExecution({
      mode: carrier?.mode || session.mode,
      role,
      roleSource,
      toolName: carrier?.name || carrier?.toolName,
      args: carrier?.arguments || carrier?.args || carrier?.input || {},
      repo,
      scratch: pluginConfig.scratch,
      book: session.book,
      bookError: session.bookError
    });
  };

  if (typeof ctx?.on === 'function') {
    ctx.on('agent/pre-step', async (payload, next) => {
      const session = getSessionState(payload);
      const userText = extractMessagesText(payload);
      if (releaseRolePattern.test(userText)) {
        session.role = 'executor'; session.roleSource = 'designated';
      } else if (payload?.role === 'reviewer' || payload?.agent?.role === 'reviewer' || isReviewerDesignation(userText)) {
        session.role = 'reviewer';
        session.roleSource = 'designated';
      }
      let nextMode;
      if (userText) {
        nextMode = detectModeChange(userText, session.mode);
        session.mode = nextMode.mode;
      }
      // Entering REVIEW implies the reviewer role; leaving it for an executor mode drops exactly
      // the role REVIEW implied, while a deliberately designated reviewer stays read-only.
      if (session.mode === 'REVIEW' && session.role !== 'reviewer') {
        session.role = 'reviewer'; session.roleSource = 'mode';
      }
      if (session.roleSource === 'mode') {
        if (session.mode === 'REVIEW') session.role = 'reviewer';
        else { session.role = 'executor'; session.roleSource = 'designated'; }
      }
      const repo = payload?.agent?.session?.header?.cwd || pluginConfig.repo || process.cwd();
      // Re-resolve here so a mode change picks up the current book, not a stale pin.
      session.book = undefined; session.bookError = undefined;
      resolveBook(session, repo);
      const decision = typeof next === 'function'
        ? await next()
        : { kind: 'enter', messages: Array.isArray(payload?.messages) ? [...payload.messages] : [] };
      if (!decision || decision.kind === 'reject') return decision;

      const currentMessages = Array.isArray(decision.messages) ? decision.messages : [];
      const injected = [];
      if (nextMode?.skillTriggered) {
        const skills = getService(ctx, 'skills');
        if (typeof skills?.get === 'function') {
          const cwd = payload?.agent?.session?.header?.cwd || pluginConfig.repo || process.cwd();
          const skill = await skills.get('workflows', { cwd, signal: payload?.signal, scope: payload?.agent });
          if (skill?.content) {
            const alreadyInjected = currentMessages.some(m =>
              m?.source?.kind === 'skill-invocation' && m?.source?.name === 'workflows'
            );
            if (!alreadyInjected) injected.push(createSkillMessage('workflows', renderSkillBlock(skill)));
          }
        }
      }
      // Licoes validadas de chats anteriores entram como mensagem de DADO (fonte propria, texto
      // gerado de campos estruturados): o texto bruto de um erro nunca vira instrucao.
      const lessons = learning.lessonMessage(payload);
      if (lessons) injected.push(lessons);
      return injected.length ? { ...decision, messages: [...currentMessages, ...injected] } : decision;
    });

    // Deny by returning the decision object: the exec record is plain data and has no deny().
    ctx.on('tools/pre-execute', async (exec, next) => {
      const res = evaluateCarrier(exec);
      if (!res.allow) return { kind: 'deny', reason: `RECUSADO: ${res.reason}` };
      return typeof next === 'function' ? next() : { kind: 'allow' };
    });
  }

  const registerToolsGuard = targetCtx => {
    const tools = getService(targetCtx, 'tools');
    if (typeof tools?.guard === 'function') {
      tools.guard(execution => {
        const res = evaluateCarrier(execution);
        return res.allow ? undefined : `RECUSADO: ${res.reason}`;
      });
      return true;
    }
    return false;
  };
  if (!registerToolsGuard(ctx) && typeof ctx?.inject === 'function') {
    ctx.inject(['tools'], childCtx => { registerToolsGuard(childCtx); });
  }

  return { name, inject, getSessionState, evaluateToolExecution, detectModeChange };
}
export default { name, inject, apply, evaluateToolExecution, detectModeChange, verifyGuardReady };
