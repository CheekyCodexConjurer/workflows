import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { args, need, fail, ledger, plainPath, inside } from './state.mjs';
import { inspect, words } from './wf-guard.mjs';
import { check } from './wf-gate.mjs';
import { run as handoff } from './wf-handoff.mjs';
import { forBook, protectedPath } from './project-config.mjs';
import { execution } from './wf-watch.mjs';

function context(book) {
  return ['Primeira acao: reler este livro antes de continuar.', `Modo: ${book.mode}; idioma: ${book.language}.`,
    'Primeira linha: Feito | Em andamento | Aguardando você (motivo) | Bloqueado (motivo e quem decide).',
    'Linguagem simples, o que mudou -> proximo passo, ate cerca de 8 linhas. Antes de perguntar, confira autorizacoes.',
    `Lista literal congelada: ${book.requirementsSha256}; ${book.requirements?.length || 0} exigencias.`,
    `Meta: ${book.goal}`, `Pedido: ${book.requestFile}`, `Proximo passo: ${book.next}`,
    `Pendentes: ${book.deliveries.filter(d => d.status !== 'complete').map(d => `${d.id}=${d.status}`).join(', ')}`,
    `Autorizacoes ja dadas (nao esperar de novo): ${book.authorizations.map(a => `${a.item}: ${a.quote}`).join('; ')}`,
    `Decisoes ativas: ${book.decisions.filter(d => d.status === 'active').map(d => `${d.key}=${d.value}`).join('; ')}`,
    'Nunca usar decisoes superadas. Revisor somente-leitura. Nenhum link para repo.'].join('\n');
}
function response(host, text, deny = false, event = 'SessionStart') {
  if (host === 'codex') return deny ? { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: text } }
    : { hookSpecificOutput: { hookEventName: event, additionalContext: text } };
  if (host === 'hermes') return deny ? { action: 'block', message: text } : { context: text };
  if (host === 'antigravity') return deny ? { decision: 'deny', reason: text } : { injectSteps: [{ ephemeralMessage: text }] };
  fail('Host desconhecido');
}
export function run(options, payload) {
  const host = need(options, 'host'), event = need(options, 'event');
  if (!['codex', 'hermes', 'antigravity'].includes(host)) fail('Host desconhecido');
  const allowed = host === 'antigravity' ? { decision: 'allow' } : {};
  const file = plainPath(need(options, 'ledger')), book = ledger(file);
  const config = forBook(book);
  if (event === 'resume') return response(host, context(book), false, payload.hook_event_name || 'SessionStart');
  if (event === 'handoff') {
    const result = handoff({ ledger: file, output: path.join(path.dirname(file), `handoff-${Date.now()}.md`),
      stage: book.next, compacted: options.compacted });
    return response(host, `Passagem: ${result.output}. Recomendar sessao nova; idioma ${book.language}.`, false, payload.hook_event_name || 'PostCompact');
  }
  if (event === 'gate') {
    check({ ledger: file, table: need(options, 'table'), preflight: options.preflight });
    return allowed;
  }
  if (event !== 'guard') fail('Evento desconhecido');
  const tool = host === 'antigravity' ? payload.toolCall?.name : payload.tool_name;
  const input = host === 'antigravity' ? payload.toolCall?.args : payload.tool_input;
  if (!tool || !input || typeof input !== 'object') fail('Payload de ferramenta desconhecido: nao liberar');
  const role = options.role || 'executor';
  if (role === 'reviewer') fail('Revisor somente-leitura: ferramenta de execucao/escrita recusada');
  const cwd = input.cwd || input.Cwd || payload.cwd || book.repo;
  if (['Bash', 'exec_command', 'terminal', 'run_command'].includes(tool)) {
    const command = input.cmd || input.command || input.CommandLine;
    if (typeof command !== 'string') fail('Comando de terminal desconhecido');
    const argv = words(command);
    const expected = path.join(path.dirname(fileURLToPath(import.meta.url)), 'wf-watch.mjs');
    if (!/^(node|node\.exe)$/i.test(path.basename(argv[0] || '')) || plainPath(path.resolve(cwd, argv[1] || '')) !== expected) fail('Terminal exige wf-watch do pacote: prazo e protecao obrigatorios');
    const watch = args(argv.slice(2));
    if (plainPath(need(watch, 'ledger')) !== file) fail('watch aponta para outro livro');
    const { argv: inner } = execution(watch, config);
    inspect({ repo: book.repo, scratch: book.scratch, cwd: watch.cwd || book.repo, argv: inner, config });
    if (path.basename(inner[0]).replace(/\.exe$/i, '') === 'git' && inner.includes('commit')) {
      check({ ledger: file, table: need(options, 'table') });
    }
    return allowed;
  }
  const paths = [];
  for (const key of ['path', 'file_path', 'TargetFile', 'TargetFilePath', 'AbsolutePath']) if (typeof input[key] === 'string') paths.push(input[key]);
  if (tool === 'apply_patch') {
    const patch = input.command || input.input || input.patch;
    if (typeof patch !== 'string') fail('Patch desconhecido');
    for (const match of patch.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)) paths.push(match[1].trim());
    if (/^\*\*\* Move to:/m.test(patch)) fail('Move exige conferencia manual de ambos os paths');
  }
  if (!paths.length) fail('Ferramenta de escrita sem caminho conferivel');
  for (const p of paths) {
    const full = plainPath(path.resolve(cwd, p)), rel = path.relative(book.repo, full).replaceAll('\\', '/');
    if (protectedPath(book.repo, full, config)) fail(`Arquivo em pasta protegida: ${p}`);
    if (!inside(full, book.repo) || !book.scope.includes(rel)) fail(`Arquivo fora da tarefa: ${p}`);
  }
  return allowed;
}
const options = args();
try { console.log(JSON.stringify(run(options, JSON.parse(fs.readFileSync(0, 'utf8') || '{}')))); }
catch (e) {
  try { console.log(JSON.stringify(response(options.host, e.message, true))); }
  catch { console.error(`RECUSADO: ${e.message}`); process.exitCode = 2; }
}
