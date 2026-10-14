import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { inside, plainPath, writeModes, noWriteModes, ledger } from './state.mjs';
import { projectConfig } from './project-config.mjs';
import { inspect } from './wf-guard.mjs';

export const name = 'workflows-guard';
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

export function apply(ctx, pluginConfig = {}) {
  verifyGuardReady();
  const stateBySession = new Map();
  const getSessionState = sessionId => {
    const key = sessionId || 'default';
    if (!stateBySession.has(key)) stateBySession.set(key, { mode: pluginConfig.defaultMode || 'ALINHAMENTO', role: 'executor' });
    return stateBySession.get(key);
  };

  if (typeof ctx?.on === 'function') {
    ctx.on('agent/pre-step', event => {
      const session = getSessionState(event?.sessionId);
      const lastUserText = event?.userText || event?.prompt || event?.message?.content || '';
      if (lastUserText) {
        const next = detectModeChange(lastUserText, session.mode);
        session.mode = next.mode;
        if (next.skillTriggered && typeof ctx?.skills?.get === 'function') {
          const skill = ctx.skills.get('workflows');
          if (skill?.content && typeof event?.injectReminder === 'function') {
            event.injectReminder(`<skill_content name="workflows">\n${skill.content}\n</skill_content>`);
          }
        }
      }
    });

    ctx.on('tools/pre-execute', event => {
      const session = getSessionState(event?.sessionId);
      const repo = event?.cwd || pluginConfig.repo || process.cwd();
      const book = pluginConfig.ledgerFile && fs.existsSync(pluginConfig.ledgerFile) ? ledger(pluginConfig.ledgerFile) : undefined;
      const res = evaluateToolExecution({
        mode: session.mode, role: event?.role || session.role,
        toolName: event?.toolName || event?.name, args: event?.args || event?.input || {},
        repo, scratch: pluginConfig.scratch, book
      });
      if (!res.allow) {
        if (typeof event?.deny === 'function') return event.deny(res.reason);
        throw new Error(`RECUSADO: ${res.reason}`);
      }
    });
  }

  if (typeof ctx?.tools?.guard === 'function') {
    ctx.tools.guard((toolName, args, meta = {}) => {
      const session = getSessionState(meta?.sessionId);
      const repo = meta?.cwd || pluginConfig.repo || process.cwd();
      const res = evaluateToolExecution({
        mode: meta?.mode || session.mode, role: meta?.role || session.role,
        toolName, args, repo, scratch: pluginConfig.scratch
      });
      if (!res.allow) throw new Error(`RECUSADO: ${res.reason}`);
      return true;
    });
  }

  return { name, getSessionState, evaluateToolExecution, detectModeChange };
}
export default { name, apply, evaluateToolExecution, detectModeChange, verifyGuardReady };
