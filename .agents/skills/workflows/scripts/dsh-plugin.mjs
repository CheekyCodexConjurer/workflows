import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { inside, plainPath, writeModes, noWriteModes, ledger } from './state.mjs';
import { projectConfig } from './project-config.mjs';
import { inspect } from './wf-guard.mjs';

export const name = 'workflows-guard';
export const inject = ['tools', 'skills'];
export const validModes = new Set([...writeModes, ...noWriteModes, 'COMMIT']);
export const subagentTools = new Set([
  'subagent', 'subagent_fork', 'workflow', 'send_message', 'interrupt_agent', 'list_agents',
  'spawn_teammate', 'team_task_create', 'team_task_list', 'team_task_get', 'team_task_update',
  'ralph', 'subagent_codex', 'subagent_claude_code'
]);
const shellTools = new Set(['pwsh', 'powershell', 'bash', 'sh', 'cmd', 'persistent-pwsh', 'persistent-bash', 'terminal', 'run_command']);
const writeTools = new Set(['write', 'edit', 'apply_patch', 'notebook_edit']);
const cancelBrainPattern = /\b(?:cancel(?:ar)?\s+brain|sair\s+do\s+brain|encerrar\s+brain|exit\s+brain|stop\s+brain)\b/i;
const modePattern = /(?:^|\s)(?:\$workflows|\/workflows)\s+mode=([A-Za-z.]+)\b/i;
const reviewerPromptPattern = /\b(?:role\s*=\s*reviewer|revisor\s+independente\s+somente-leitura|revisor\s+somente-leitura|read-only\s+independent\s+reviewer)\b/i;

export function verifyGuardReady() {
  if (typeof inspect !== 'function' || typeof projectConfig !== 'function' || !Array.isArray(writeModes)) {
    throw new Error('Falha ao ativar workflows-guard: validadores indisponiveis');
  }
  return true;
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

function isAllowedNoWritePath(candidate, repo, scratch) {
  const full = plainPath(path.resolve(repo, candidate));
  const repoRoot = path.resolve(repo);
  const codegraphDir = path.join(repoRoot, '.codegraph');
  if (inside(full, repoRoot, true)) {
    return inside(full, scratch, true) || inside(full, codegraphDir, true);
  }
  return inside(full, scratch, true) || inside(full, os.tmpdir(), true);
}

export function evaluateToolExecution({ mode = 'ALINHAMENTO', role = 'executor', toolName, args = {}, repo = process.cwd(), scratch, config, book, authorized = [] }) {
  verifyGuardReady();
  const activeMode = mode || book?.mode || 'ALINHAMENTO';
  if (!validModes.has(activeMode)) return { allow: false, reason: `Modo workflows desconhecido: ${activeMode}` };
  const tool = String(toolName || '').trim();
  const cfg = config || projectConfig(repo);
  const activeScratch = scratch || book?.scratch || cfg.scratch;

  if (role === 'reviewer') {
    if (shellTools.has(tool) || writeTools.has(tool) || subagentTools.has(tool) || tool === 'run_code') {
      return { allow: false, reason: 'Revisor somente-leitura: ferramenta de execucao/escrita/delegacao recusada' };
    }
    return { allow: true, mode: activeMode };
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
    if (noWriteModes.includes(activeMode)) {
      if (!rawTarget || !isAllowedNoWritePath(rawTarget, repo, activeScratch)) {
        return { allow: false, reason: `Modo ${activeMode} somente-leitura: escrita fora do scratch/.codegraph recusada` };
      }
      return { allow: true, mode: activeMode, kind: 'isolated-write' };
    }
    if (book?.scope && rawTarget) {
      const full = plainPath(path.resolve(repo, rawTarget));
      if (!inside(full, activeScratch, true) && inside(full, repo)) {
        const rel = path.relative(repo, full).replaceAll('\\', '/');
        if (!book.scope.includes(rel)) return { allow: false, reason: `Fora da tarefa: ${rel}` };
      }
    }
    return { allow: true, mode: activeMode };
  }

  if (shellTools.has(tool)) {
    const command = args?.command || args?.cmd || args?.script || args?.CommandLine || '';
    const argv = Array.isArray(args?.argv) ? args.argv : undefined;
    const cwd = args?.cwd || args?.workdir || args?.Cwd || repo;
    const text = String(command || (argv ? argv.join(' ') : '')).trim();
    if (/^codegraph(?:\.exe|\.cmd)?\s+(?:init|index|sync|status|serve)\b/i.test(text)) {
      return { allow: true, mode: activeMode, kind: 'codegraph-cli' };
    }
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
  const resolveSessionKey = carrier => carrier?.agent?.session?.id || carrier?.agent?.session?.header?.id || carrier?.session?.id || carrier?.session?.header?.id || carrier?.sessionId || carrier?.agent?.id || 'default';
  const getSessionState = (sessionIdOrCarrier = 'default') => {
    const isObj = typeof sessionIdOrCarrier === 'object' && sessionIdOrCarrier !== null;
    const key = isObj ? resolveSessionKey(sessionIdOrCarrier) : (sessionIdOrCarrier || 'default');
    if (!stateBySession.has(key)) {
      const parentKey = isObj ? sessionIdOrCarrier?.agent?.session?.header?.parentSession : undefined;
      const inheritedMode = parentKey && stateBySession.has(parentKey) ? stateBySession.get(parentKey).mode : (pluginConfig.defaultMode || 'ALINHAMENTO');
      stateBySession.set(key, { mode: inheritedMode, role: 'executor' });
    }
    return stateBySession.get(key);
  };

  const evaluateCarrier = carrier => {
    const session = getSessionState(carrier);
    const repo = carrier?.agent?.session?.header?.cwd || carrier?.cwd || pluginConfig.repo || process.cwd();
    const book = pluginConfig.ledgerFile && fs.existsSync(pluginConfig.ledgerFile) ? ledger(pluginConfig.ledgerFile) : undefined;
    return evaluateToolExecution({
      mode: carrier?.mode || session.mode,
      role: carrier?.role || carrier?.agent?.role || session.role,
      toolName: carrier?.name || carrier?.toolName,
      args: carrier?.arguments || carrier?.args || carrier?.input || {},
      repo,
      scratch: pluginConfig.scratch,
      book
    });
  };

  if (typeof ctx?.on === 'function') {
    ctx.on('agent/pre-step', async (payload, next) => {
      const session = getSessionState(payload);
      const userText = extractMessagesText(payload);
      if (payload?.role === 'reviewer' || payload?.agent?.role === 'reviewer' || reviewerPromptPattern.test(userText)) {
        session.role = 'reviewer';
      }
      let nextMode;
      if (userText) {
        nextMode = detectModeChange(userText, session.mode);
        session.mode = nextMode.mode;
        if (nextMode.mode === 'REVIEW') session.role = 'reviewer';
      }
      const decision = typeof next === 'function'
        ? await next()
        : { kind: 'enter', messages: Array.isArray(payload?.messages) ? [...payload.messages] : [] };
      if (!decision || decision.kind === 'reject') return decision;

      if (nextMode?.skillTriggered) {
        const skills = getService(ctx, 'skills');
        if (typeof skills?.get === 'function') {
          const cwd = payload?.agent?.session?.header?.cwd || pluginConfig.repo || process.cwd();
          const skill = await skills.get('workflows', { cwd, signal: payload?.signal, scope: payload?.agent });
          if (skill?.content) {
            const rendered = renderSkillBlock(skill);
            if (typeof payload?.injectReminder === 'function') payload.injectReminder(rendered);
            const currentMessages = Array.isArray(decision.messages) ? decision.messages : [];
            const alreadyInjected = currentMessages.some(m =>
              m?.source?.kind === 'skill-invocation' && m?.source?.name === 'workflows'
            );
            if (!alreadyInjected) {
              return { ...decision, messages: [...currentMessages, createSkillMessage('workflows', rendered)] };
            }
          }
        }
      }
      return decision;
    });

    ctx.on('tools/pre-execute', async (exec, next) => {
      const res = evaluateCarrier(exec);
      if (!res.allow) {
        const reason = `RECUSADO: ${res.reason}`;
        if (typeof exec?.deny === 'function') exec.deny(reason);
        return { kind: 'deny', reason };
      }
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
