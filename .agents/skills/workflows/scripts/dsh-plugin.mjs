import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { inside, plainPath, writeModes, noWriteModes, ledger } from './state.mjs';
import { projectConfig } from './project-config.mjs';
import { inspect, words, protectedAnywhere } from './wf-guard.mjs';
import { attachFailureLearning, mayRecordFailures } from './wf-failures.mjs';

export const name = 'workflows-guard';
export const inject = ['tools', 'skills'];
export const validModes = new Set([...writeModes, ...noWriteModes, 'COMMIT']);
export const subagentTools = new Set([
  'subagent', 'subagent_fork', 'workflow', 'send_message', 'interrupt_agent', 'list_agents',
  'spawn_teammate', 'team_task_create', 'team_task_list', 'team_task_get', 'team_task_update',
  'ralph', 'subagent_codex', 'subagent_claude_code',
  // A instancia read-only do revisor (`subagent_readonly`, emitida pelo install-dsh.ps1) e a MESMA
  // ferramenta com outro `toolName`: sem constar aqui, ela escapava das recusas de delegacao —
  // passava em BRAIN/ALINHAMENTO, passava na varredura do PTC e deixava um revisor designado delegar.
  // Medido por revisor independente. Uma instancia nova do host nao pode abrir um buraco na lista.
  'subagent_readonly'
]);
const shellTools = new Set(['pwsh', 'powershell', 'bash', 'sh', 'cmd', 'persistent-pwsh', 'persistent-bash', 'terminal', 'run_command']);
const writeTools = new Set(['write', 'edit', 'apply_patch', 'notebook_edit', 'str_replace_editor']);
const cancelBrainPattern = /\b(?:cancel(?:ar)?\s+brain|sair\s+do\s+brain|encerrar\s+brain|exit\s+brain|stop\s+brain)\b/i;
const modePattern = /(?:^|\s)(?:\$workflows|\/workflows)\s+mode=([A-Za-z.]+)\b/i;
// A invocacao do contrato e o TOKEN `$workflows` / `/workflows`. Uma substring de caminho
// (`E:/Repositories/workflows/...`) ou de URL nao e pedido de modo e nao injeta o contrato.
const skillInvocationPattern = /(?:\$workflows\b|(?:^|\s)\/workflows(?=\s|$))/i;
// Assinatura textual do bloco que `renderSkillBlock` monta. O contrato pode ja estar NA FRENTE do
// modelo sem carregar a fonte `skill-invocation`: o principal pode ter colado o bloco inline no
// prompt da delegacao. As duas formas contam como contrato presente, entao a deduplicacao checa as
// duas e nenhum passo recebe uma segunda copia.
const skillContentSignature = '<skill_content name="workflows">';
// Marcador de SUPRESSAO de variante isolada (`wf-isolation: ...`). Ele so pode SUPRIMIR a injecao
// automatica do contrato, NUNCA conceder permissao, designar papel ou liberar ferramenta — e a
// assimetria que garante a seguranca: texto de agente que carregue o marcador nao escala privilegio
// nenhum; o pior caso e a frente ficar sem o TEXTO do contrato, enquanto a permissao real continua
// vindo de `isHumanInstruction` e `evaluateToolExecution`, intocados. Uma avaliacao de variantes com
// este marcador mede o comportamento SEM o contrato empurrado, que e o objetivo do marcador.
const isolationMarkerPattern = /\bwf-isolation\b\s*:/i;

// QUEM pode carregar uma diretiva de permissao (modo ou papel). O host atribui a submissao do
// operador com `source.kind: 'user'` MAIS um `rpcId` cunhado pelo cliente: `session.prompt` e
// `subagents.prompt` gravam `rpcId: request.requestId` (dsh-api-session-controller/dsh-subagent).
// O prompt de delegacao chega ao filho como `{ kind: 'user' }` SEM `rpcId` e uma mensagem entre
// agentes e `{ kind: 'agent-message', form: 'relay', senderSessionId }`. Nenhum agente produz
// `rpcId`, entao "texto de agente nunca muda permissao" e propriedade do runtime, nao uma lista de
// frases. Medido: um filho criado em REVIEW recebeu `$workflows mode=DELIVER` no prompt e passou a
// escrever, porque o prompt de delegacao era lido como texto de usuario.
export function isHumanInstruction(source) {
  return Boolean(source) && source.kind === 'user' && typeof source.rpcId === 'string';
}
// Citar nao e instruir: um log, uma mensagem de erro, um relatorio ou o proprio texto desta recusa
// entre crases ou aspas nunca designa papel nem libera designacao. Linha de log/erro e removida pelo
// PREFIXO, que denuncia a origem: nada ali e instrucao do operador.
const quotedOrCode = [
  [/```[\s\S]*?```/g, ' '],
  [/`[^`\r\n]*`/g, ' '],
  [/"[^"\r\n]*"/g, ' '],
  [/“[^”\r\n]*”/g, ' '],
  [/«[^»\r\n]*»/g, ' '],
  [/^[ \t]*(?:RECUSADO|ERRO|ERROR|Error|WARN|WARNING|Falha|Exception|Traceback|panic)\b.*$/gm, ' ']
];
export function directiveText(text) {
  let out = String(text || '');
  for (const [pattern, replacement] of quotedOrCode) out = out.replace(pattern, ' ');
  return out;
}
// Naming the reviewer ROLE is a designation; merely mentioning it is not. A designacao e uma
// DIRETIVA: o verbo governa o papel no inicio de uma linha (opcionalmente apos marcador de lista),
// como o `role=executor` que encerra o papel. Descrever a revisao de terceiros — "peca ao subagente
// para agir como revisor somente-leitura" — ou colar um log no meio de uma frase nao designa quem
// esta falando. O bare English phrase tambem nao basta: citar "read-only reviewer" numa conversa
// DELIVER virava revisor e travava o terminal. Instrucao real escrita SEM marcacao de citacao
// designa; a forma citada nao designa de proposito (errar para o lado seguro).
const reviewerRolePattern = /^[ \t]*role\s*=\s*reviewer\b/im;
const reviewerCueSource = String.raw`(?:\batue\b|\batua\b|\batuar\b|\baja\b|\bagir\b|\bassuma\b|\bseja\b|\bvoc[eê]\s+[eé](?=\s|$)|\byou\s+are\b|\byou're\b|\bact\s+as\b|\bacting\s+as\b|\bassume\b|\bserve\s+as\b|\bbe\s+(?:a|the)\b|\b(?:take|play)\s+the\s+role\s+of\b|\bpapel\s*:|\brole\s*:)`;
const reviewerDirectivePattern = new RegExp(`^[ \\t]*(?:[-*][ \\t]+)?${reviewerCueSource}[^.!?\\n]{0,160}?(?:\\brevisor\\b[^.!?\\n]{0,120}?\\b(?:somente-leitura|read-only)\\b|\\bread-only\\s+(?:independent\\s+)?reviewer\\b)`, 'im');
export function isReviewerDesignation(text) {
  const input = directiveText(text);
  return reviewerRolePattern.test(input) || reviewerDirectivePattern.test(input);
}
// A designacao vive na conversa de quem a fez, entao a saida mora no mesmo lugar: `role=executor`
// numa LINHA PROPRIA da submissao do operador. Continua valendo o mesmo limite de autoridade: um
// agente nao forja `rpcId`, e texto citado (log, recusa, relatorio) nao libera nada.
const releaseRolePattern = /^\s*role\s*=\s*executor\b/im;
// A recusa do revisor precisa nomear a saida ALCANCAVEL: sem isso um papel designado seria
// permanente e travaria terminal, escrita e delegacao para sempre.
const designatedReviewerRefusal = 'Revisor somente-leitura: ferramenta de execucao/escrita/delegacao recusada (o operador encerra o papel com role=executor numa linha propria)';
const impliedReviewerRefusal = 'Revisor somente-leitura: ferramenta de execucao/escrita/delegacao recusada (sai do papel ao trocar REVIEW por outro modo)';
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

export function evaluateToolExecution(carrier) {
  // Um throw dentro do guard nao pode virar "allow" nem derrubar o passo: a reacao do host a uma
  // excecao nao e observavel daqui, e uma configuracao invalida fazia TODA chamada de ferramenta
  // levantar em vez de decidir. A decisao vira recusa explicita.
  try {
    return evaluateToolExecutionUnsafe(carrier);
  } catch (error) {
    return { allow: false, reason: `Falha ao avaliar a permissao; recusado por seguranca: ${error?.message || error}` };
  }
}

function evaluateToolExecutionUnsafe({ mode = 'ALINHAMENTO', role = 'executor', roleSource = 'designated', toolName, args = {}, repo = process.cwd(), scratch, config, book, bookError, authorized = [] }) {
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
      // A recusa nomeia a saida do papel: a designacao so vem do operador, entao so ele a encerra,
      // e sem dizer como o papel seria permanente e travaria terminal, escrita e delegacao.
      return { allow: false, reason: roleSource === 'mode' ? impliedReviewerRefusal : designatedReviewerRefusal };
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
      // A checagem e textual e o PTC nao e sandbox: `"sub"+"agent"` contornava a lista de nomes
      // (medido). Achatar aspas e concatenacao antes de procurar os nomes fecha essa forma sem
      // remover a capacidade de calculo, que o contrato nao proibe.
      const flattened = code.replace(/["'`]/g, '').replace(/\s*\+\s*/g, '').replace(/\s+/g, ' ');
      for (const forbidden of subagentTools) {
        const pattern = new RegExp(`\\b${forbidden}\\b`);
        if (pattern.test(code) || pattern.test(flattened)) {
          return { allow: false, reason: `Modo ${activeMode}: delegacao indireta via PTC (${forbidden}) recusada` };
        }
      }
    }
  }

  if (tool.startsWith('mcp__codegraph__') || tool === 'codegraph_explore') {
    return { allow: true, mode: activeMode, kind: 'codegraph' };
  }

  // Um servidor MCP fora do codegraph tem superficie desconhecida: em modo que promete nao alterar
  // o produto, o desconhecido falha fechado em vez de passar por cima do modo, do escopo e das
  // pastas protegidas.
  if (tool.startsWith('mcp__') && noWriteModes.includes(activeMode)) {
    return { allow: false, reason: `Modo ${activeMode} somente-leitura: ferramenta MCP sem leitura declarada (${tool}) recusada` };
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
      // through a tool means a hook that the next git command of that repo executes. A pasta
      // protegida pertence ao repositorio que CONTEM o alvo: medir so contra o repo da sessao
      // deixava uma conversa aberta em outra pasta escrever em `<repo>/.git/hooks/*`.
      if (protectedAnywhere(repo, full, cfg)) return { allow: false, reason: `Escrita em pasta protegida: ${rawTarget}` };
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
    // O executor sancionado e a CLI do registro sao ferramentas de ESCRITA do projeto: em modo sem
    // escrita elas nao podem herdar o modo do LIVRO (que e sempre modo de escrita) e escrever o
    // produto por dentro. O diagnostico documentado usa `--mode` explicito, sem livro.
    if (noWriteModes.includes(activeMode)) {
      // As CLIs do projeto GRAVAM estado (livro, passagem, registro). Em modo sem escrita elas nao
      // podem herdar o modo do LIVRO — que e sempre modo de escrita — nem escrever livro ou handoff
      // por dentro. A deteccao e textual e exige a invocacao do script pelo interpretador, para nao
      // confundir uma busca pelo nome no texto do comando.
      const invoke = name => new RegExp(`\\bnode\\b[^\\r\\n]*${name}`).test(text);
      const watchWithBook = invoke('wf-watch\\.mjs') && /--ledger/.test(text);
      const failuresWrite = invoke('wf-failures\\.mjs') && /\b(validate|remove)\b/.test(text);
      // O subcomando e LIDO (o primeiro token que nao e flag nem valor de flag), nao procurado como
      // palavra no texto: `next --text show` grava e um argumento com "show" nao pode liberar.
      const ledgerVerb = (() => {
        // Tokenizacao que respeita aspas: um caminho com espaco e UM token (o valor de `--file`).
        const tokens = text.match(/"[^"]*"|\S+/g) || [];
        const at = tokens.findIndex(t => /wf-ledger\.mjs"?$/.test(t));
        if (at < 0) return null;
        // Fail-closed: o verbo precisa ser o PRIMEIRO token depois do script e a comparacao e sensivel
        // a caixa (a CLI so retorna cedo em `command === 'show'`/`'table'`; `SHOW` percorre o caminho
        // de escrita). Qualquer flag antes dele desloca a leitura — uma flag desconhecida com valor
        // viraria "verbo" (`--by show deliver ...`) — entao a forma nao e reconhecida como leitura.
        const primeiro = tokens[at + 1];
        return primeiro && !primeiro.startsWith('-') ? primeiro : null;
      })();
      // Apenas `show` e `table` sem `--output` retornam antes de `update`: todo o resto grava o livro.
      const ledgerReadOnly = invoke('wf-ledger\\.mjs') && (ledgerVerb === 'show' || (ledgerVerb === 'table' && !/--output/.test(text)));
      const ledgerWrite = invoke('wf-ledger\\.mjs') && !ledgerReadOnly;
      const handoffWrite = invoke('wf-handoff\\.mjs');
      const writer = watchWithBook ? 'executor com livro'
        : failuresWrite ? 'CLI do registro de falhas'
          : ledgerWrite ? 'CLI do livro'
            : handoffWrite ? 'CLI de passagem' : null;
      if (writer) {
        return { allow: false, reason: `Modo ${activeMode} somente-leitura: ${writer} grava estado; use a forma de diagnostico (--repo/--mode) ou um modo executor` };
      }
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

function messageText(msg) {
  if (typeof msg?.content === 'string') return [msg.content];
  const blocks = Array.isArray(msg?.content) ? msg.content : [];
  return blocks.filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text);
}

// Contexto do passo, de qualquer fonte: serve apenas para decidir a injecao do contrato da skill.
function extractMessagesText(payload) {
  if (Array.isArray(payload?.messages)) {
    const chunks = [];
    for (const msg of payload.messages) {
      if (msg?.source?.kind && msg.source.kind !== 'user') continue;
      chunks.push(...messageText(msg));
    }
    if (chunks.length > 0) return chunks.join('\n');
  }
  return String(payload?.userText || payload?.prompt || payload?.message?.content || '');
}

// Texto que PODE carregar diretiva de permissao: so a submissao do operador (`isHumanInstruction`).
// Sem atribuicao humana nao ha diretiva, nem mesmo a partir de `userText`/`prompt` do payload: um
// campo generico pode ter sido preenchido por outro agente.
export function extractDirectiveText(payload) {
  if (!Array.isArray(payload?.messages)) return '';
  const chunks = [];
  for (const msg of payload.messages) if (isHumanInstruction(msg?.source)) chunks.push(...messageText(msg));
  return chunks.join('\n');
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

// O contrato ja esta presente NESTE passo? As duas formas contam: a mensagem de skill do host
// (fonte `skill-invocation`) e o bloco colado inline pelo principal (assinatura textual). As duas
// sao contrato ENTREGUE; injetar de novo duplicaria o texto no mesmo passo.
function contractAlreadyPresent(messages) {
  const list = Array.isArray(messages) ? messages : [];
  return list.some(msg =>
    (msg?.source?.kind === 'skill-invocation' && msg?.source?.name === 'workflows')
    || messageText(msg).some(text => text.includes(skillContentSignature)));
}

// Injecao AUTOMATICA do contrato para as frentes: um filho de sessao cujo MODO HERDADO e um modo
// explicito do contrato (diferente do default ALINHAMENTO) recebe o contrato sem depender de o
// principal repetir a invocacao no prompt da delegacao. Isto e CONTEXTO, nunca permissao: o filho ja
// herda o modo e `evaluateToolExecution` ja decide por ele — a injecao so entrega as regras que ele
// vai seguir. As tres condicoes que a desligam, nesta ordem:
//   1. sessao de TOPO (`parentSession` ausente): o contrato continua vindo so do token explicito;
//   2. modo nao explicito (o default): sem modo herdado nao ha o que injetar automaticamente;
//   3. marcador de SUPRESSAO `wf-isolation:`: uma avaliacao isolada de variante fica SEM a injecao.
// O marcador so pode SUPRIMIR — nunca concede permissao, designa papel ou libera ferramenta — entao
// texto de agente que o carregue nao escala privilegio; o pior caso e a frente ficar sem o TEXTO do
// contrato, enquanto a permissao real segue vindo de `isHumanInstruction` e `evaluateToolExecution`,
// intocados. E a mesma assimetria que sustenta `isHumanInstruction` como fronteira de autoridade.
export function needsInheritedContract({ parentSession, mode, defaultMode = 'ALINHAMENTO', contextText = '', messages = [] } = {}) {
  if (!parentSession) return false;
  if (!validModes.has(mode) || mode === defaultMode) return false;
  if (isolationMarkerPattern.test(String(contextText || ''))) return false;
  if (contractAlreadyPresent(messages)) return false;
  return true;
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
  // Registro PERSISTENTE so nos modos executores de escrita (`mayRecordFailures`): modo sem escrita
  // nao toca estado persistente (`modes.md`) e COMMIT e git-only, sem metadados. O revisor e
  // somente-leitura por contrato e tambem nao grava. A decisao usa o MESMO estado de sessao que o
  // guard ja mantem, e a mesma regra vale para os filhos, que herdam o modo do pai.
  const learning = attachFailureLearning(ctx, {
    defaultRepo: pluginConfig.repo || process.cwd(), shellTools,
    recordingAllowed: carrier => {
      const session = getSessionState(carrier);
      return mayRecordFailures(session.mode)
        && resolveRole(session.mode, session.role, session.roleSource) !== 'reviewer';
    }
  });
  // A chave sentinela nao pode ser uma so para a maquina inteira: dois carriers sem id, mas com cwd
  // distinto, compartilhavam modo e papel. Sem id, o cwd identifica a conversa.
  const resolveSessionKey = carrier => {
    const id = carrier?.agent?.session?.id || carrier?.agent?.session?.header?.id || carrier?.session?.id || carrier?.session?.header?.id || carrier?.sessionId || carrier?.agent?.id;
    if (id) return id;
    const cwd = carrier?.agent?.session?.header?.cwd || carrier?.cwd;
    return cwd ? `cwd:${cwd}` : 'default';
  };
  const getSessionState = (sessionIdOrCarrier = 'default') => {
    const isObj = typeof sessionIdOrCarrier === 'object' && sessionIdOrCarrier !== null;
    const key = isObj ? resolveSessionKey(sessionIdOrCarrier) : (sessionIdOrCarrier || 'default');
    if (!stateBySession.has(key)) {
      const parentKey = isObj ? sessionIdOrCarrier?.agent?.session?.header?.parentSession : undefined;
      const inheritedMode = parentKey && stateBySession.has(parentKey) ? stateBySession.get(parentKey).mode : (pluginConfig.defaultMode || 'ALINHAMENTO');
      stateBySession.set(key, { mode: inheritedMode, role: 'executor', roleSource: 'designated', released: false, book: undefined, bookError: undefined });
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
      const contextText = extractMessagesText(payload);
      // Diretivas de permissao (modo e papel) so existem na submissao do operador. Texto vindo de
      // outro agente continua sendo contexto util — decide a injecao do contrato da skill — mas
      // nunca autoriza, nunca designa e nunca libera.
      const directive = extractDirectiveText(payload);
      if (payload?.role === 'reviewer' || payload?.agent?.role === 'reviewer') {
        // Autoridade do host (preset/filtro do agente), nao do texto.
        session.role = 'reviewer'; session.roleSource = 'designated';
      } else if (directive && releaseRolePattern.test(directive)) {
        // O operador encerra a designacao que ele mesmo fez. `released` impede que o papel implicado
        // por REVIEW volte a ser imposto nesta mesma passagem de modo: a instrucao que a propria
        // recusa imprime precisa funcionar em qualquer modo.
        session.role = 'executor'; session.roleSource = 'designated'; session.released = true;
      } else if (directive && isReviewerDesignation(directive)) {
        session.role = 'reviewer';
        session.roleSource = 'designated';
      }
      let nextMode;
      if (directive) {
        nextMode = detectModeChange(directive, session.mode);
        // Trocar de modo reabre a implicacao do modo: a liberacao vale para a passagem atual.
        if (nextMode.changed) session.released = false;
        session.mode = nextMode.mode;
      }
      // Entering REVIEW implies the reviewer role; leaving it for an executor mode drops exactly
      // the role REVIEW implied, while a deliberately designated reviewer stays read-only.
      if (session.mode === 'REVIEW' && session.role !== 'reviewer' && !session.released) {
        session.role = 'reviewer'; session.roleSource = 'mode';
      }
      if (session.roleSource === 'mode' && !session.released) {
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
      // A injecao do contrato e CONTEXTO, nao permissao: vale para qualquer texto do passo, porque
      // uma frente delegada com a invocacao no prompt deve receber as regras que vai seguir. A
      // invocacao e o token, nunca uma substring de caminho ou URL.
      const skillTriggered = nextMode?.skillTriggered === true || skillInvocationPattern.test(contextText);
      // Frente de uma tarefa ativa: o filho cujo modo herdado e um modo explicito do contrato recebe
      // o contrato MESMO sem o token no contexto, sem depender de o principal lembrar de repetir a
      // invocacao na delegacao. Isto so entrega o TEXTO das regras que o filho ja segue — o modo ja
      // foi herdado por `getSessionState` e a permissao continua inteiramente com
      // `evaluateToolExecution`.
      // O marcador `wf-isolation:` de uma avaliacao isolada de variante SUPRIME a injecao (o token
      // explicito inclusive): ele so pode REMOVER texto, NUNCA conceder permissao, designar papel ou
      // liberar ferramenta, entao texto de agente que o carregue nao escala privilegio — o pior caso
      // e a frente ficar sem o TEXTO do contrato, enquanto a autorizacao real continua vindo de
      // `isHumanInstruction` e `evaluateToolExecution`, intocados.
      const isolated = isolationMarkerPattern.test(contextText);
      const wantsContract = !isolated && (skillTriggered || needsInheritedContract({
        parentSession: payload?.agent?.session?.header?.parentSession,
        mode: session.mode,
        defaultMode: pluginConfig.defaultMode || 'ALINHAMENTO',
        contextText,
        messages: [...(Array.isArray(payload?.messages) ? payload.messages : []), ...currentMessages]
      }));
      if (wantsContract) {
        const skills = getService(ctx, 'skills');
        if (typeof skills?.get === 'function') {
          const cwd = payload?.agent?.session?.header?.cwd || pluginConfig.repo || process.cwd();
          const skill = await skills.get('workflows', { cwd, signal: payload?.signal, scope: payload?.agent });
          if (skill?.content) {
            // NUNCA duas vezes no mesmo passo: a fonte `skill-invocation` e a assinatura textual do
            // bloco (contrato colado inline pelo principal) contam as duas como contrato presente.
            const alreadyInjected = contractAlreadyPresent([...currentMessages, ...(Array.isArray(payload?.messages) ? payload.messages : [])]);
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
export default { name, inject, apply, evaluateToolExecution, detectModeChange, verifyGuardReady, needsInheritedContract };
