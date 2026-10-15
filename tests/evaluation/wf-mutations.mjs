import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { args, need } from '../../.agents/skills/workflows/scripts/state.mjs';
import { changedRanges } from '../../.agents/skills/workflows/scripts/changes.mjs';

const root = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const source = path.join(root, '.agents/skills/workflows/scripts');
const options = args();
const diff = fs.readFileSync(need(options, 'diff'), 'utf8'), ranges = changedRanges(diff);
const changed = (relative, line) => ranges[relative]?.some(([start, end]) => start <= line && line <= end);
let detected = 0, skipped = 0;
const mutations = [
  ['guard', 'wf-guard.mjs', 'if (!inside(target, scratch))', 'if (false)'],
  ['ledger', 'wf-ledger.mjs', 'd => d.key === key && d.status === \'active\'', 'd => false'],
  ['watch', 'wf-watch.mjs', "if (previous.length === 2 && previous.every(r => r.key === key && r.exitCode !== 0 && r.phase !== 'red'))", 'if (false)'],
  ['gate', 'wf-gate.mjs', "if (delivery.status !== 'complete' && !later)", 'if (false)'],
  ['gate', 'wf-gate.mjs', 'stagedDeleted.has(relative) ? null', "current[relative] === '<deleted>' ? null"],
  ['handoff', 'wf-handoff.mjs', 'before.compactions + (options.compacted ? 1 : 0)', '0'],
  ['hooks', 'wf-hook.mjs', "if (event !== 'guard')", "if (event === 'guard') return {};\n  if (event !== 'guard')"],
  ['hooks', 'wf-hook.mjs', "if (host !== 'codex') fail('Host desconhecido');\n  return deny", 'if (false) fail(\'Host desconhecido\');\n  return deny'],
  ['hooks', 'wf-hook.mjs', "return deny ? { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny'", 'return deny ? { hookSpecificOutput: { hookEventName: \'PreToolUse\', permissionDecision: \'allow\''],
  // The removed-host code path is unreachable now (`payload.toolCall` is gone), so mutating
  // `const tool = payload.tool_name` is semantically inert and correctly survives. The reviewer
  // refusal is the live guard on this path and must fail loudly when weakened.
  ['hooks', 'wf-hook.mjs', "if (role === 'reviewer') fail('Revisor somente-leitura: ferramenta de execucao/escrita recusada');", "if (false) fail('Revisor somente-leitura: ferramenta de execucao/escrita recusada');"],
  ['project', 'requirements.mjs', 'return blocks.map', 'return blocks.slice(0, 1).map'],
  ['gate', 'project-config.mjs', 'maxFileLines: max,', 'maxFileLines: null,'],
  // New behaviours: size bands, destructive git, impact selection and scoped evidence reuse.
  ['size', 'project-config.mjs', "if (lines <= sizeBands.justify) return { ok: true, band: 'cohesion',", 'if (false) return { ok: true, band: \'cohesion\','],
  ['size', 'project-config.mjs', "if (justified) return { ok: true, band: 'new-justified',", 'if (false) return { ok: true, band: \'new-justified\','],
  ['git-guard', 'wf-guard.mjs', 'const found = destructiveGit.find(item => item.sub === sub);', 'const found = null;'],
  ['git-guard', 'wf-guard.mjs', 'if (inside(full, scratch)) continue;', 'if (false) continue;'],
  ['git-guard', 'wf-guard.mjs', "{ name: 'commit-amend', sub: 'commit', flags: /^--amend(?:=|$)/, why: 'git commit --amend reescreve historico' },", ''],
  ['git-guard', 'wf-guard.mjs', "if (!token.startsWith('-')) { out.push(...tokens.slice(i)); break; }", ''],
  ['dsh', 'wf-ledger.mjs', "case 'review-surface':", "case 'review-surface-mutado':"],
  ['dsh', 'dsh-plugin.mjs', 'return res.allow ? undefined : `RECUSADO: ${res.reason}`;', 'return undefined;'],
  // P1/P2 do plugin DSH: a autorizacao de preparo do CodeGraph, o livro por tarefa e o papel
  // implicado por REVIEW. Cada mutacao reverte exatamente o defeito que a correcao eliminou.
  ['dsh', 'dsh-plugin.mjs', "if (tokens.slice(2).some(token => !token.startsWith('-'))) return null;", 'if (false) return null;'],
  ['dsh', 'dsh-plugin.mjs', "return mode === 'REVIEW' ? 'reviewer' : 'executor';", "return writeModes.includes(mode) ? 'executor' : 'reviewer';"],
  ['dsh', 'dsh-plugin.mjs', 'if (bookError && writeModes.includes(activeMode) && (writeTools.has(tool) || shellTools.has(tool))) {', 'if (false) {'],
  ['dsh', 'dsh-plugin.mjs', "if (!full) return { allow: false, reason: 'Ferramenta de escrita sem caminho conferivel para o escopo da tarefa' };", 'if (!full) return { allow: true, mode: activeMode };'],
  ['dsh', 'dsh-plugin.mjs', 'export function activeBook(repo, configured) {\n  if (configured) {', 'export function activeBook(repo, configured) {\n  if (false) {'],
  ['dsh', 'dsh-plugin.mjs', "        else { session.role = 'executor'; session.roleSource = 'designated'; }", "        else { session.role = 'reviewer'; }"],
  // P0/P1 found by the adversarial review: two command shapes at once, the protected-path
  // contract on the tool path, the link/junction refusal and the write-tool set.
  ['dsh', 'dsh-plugin.mjs', 'if (names.length > 1) {', 'if (false) {'],
  ['dsh', 'dsh-plugin.mjs', 'if (protectedAnywhere(repo, full, cfg)) return { allow: false, reason: `Escrita em pasta protegida: ${rawTarget}` };', 'if (false) return null;'],
  ['dsh', 'dsh-plugin.mjs', 'catch (e) { return { allow: false, reason: `Alvo de escrita recusado: ${e.message}` }; }', 'catch (e) { return { allow: true, mode: activeMode }; }'],
  ['dsh', 'dsh-plugin.mjs', "const writeTools = new Set(['write', 'edit', 'apply_patch', 'notebook_edit', 'str_replace_editor']);", "const writeTools = new Set(['write', 'edit', 'apply_patch', 'notebook_edit']);"],
  ['dsh', 'dsh-plugin.mjs', "if (typeof book.updatedAt !== 'string' || !writeModes.includes(book.mode)", 'if (!writeModes.includes(book.mode)'],
  ['dsh', 'dsh-plugin.mjs', "const delegation = roleSource === 'mode' && subagentTools.has(tool);", 'const delegation = subagentTools.has(tool);'],
  // Autoridade da diretiva e registro de falhas: cada mutacao reverte exatamente o defeito que a
  // correcao eliminou (filho elevado por texto de agente, citacao virando revisor, papel designado
  // sem saida alcancavel e registro persistente em modo sem escrita).
  ['dsh', 'dsh-plugin.mjs', 'return reviewerRolePattern.test(input) || reviewerDirectivePattern.test(input);', 'return true;'],
  ['dsh', 'dsh-plugin.mjs', 'for (const msg of payload.messages) if (isHumanInstruction(msg?.source)) chunks.push(...messageText(msg));', 'for (const msg of payload.messages) chunks.push(...messageText(msg));'],
  ['dsh', 'dsh-plugin.mjs', '} else if (directive && isReviewerDesignation(directive)) {', '} else if (directive) {'],
  ['dsh', 'dsh-plugin.mjs', '} else if (directive && releaseRolePattern.test(directive)) {', '} else if (false) {'],
  ['dsh', 'dsh-plugin.mjs', 'return mayRecordFailures(session.mode)', "return session.mode !== 'BRAIN'"],
  // A designacao e uma DIRETIVA (ancorada) e a invocacao e um TOKEN: soltar a ancora ou voltar a
  // substring faz uma descricao de terceiros, um log ou um caminho virarem papel/contrato.
  ['dsh', 'dsh-plugin.mjs', '^[ \\\\t]*(?:[-*][ \\\\t]+)?${reviewerCueSource}', '${reviewerCueSource}'],
  ['dsh', 'dsh-plugin.mjs', 'const reviewerRolePattern = /^[ \\t]*role\\s*=\\s*reviewer\\b/im;', 'const reviewerRolePattern = /\\brole\\s*=\\s*reviewer\\b/i;'],
  ['dsh', 'dsh-plugin.mjs', 'const skillInvocationPattern = /(?:\\$workflows\\b|(?:^|\\s)\\/workflows(?=\\s|$))/i;', 'const skillInvocationPattern = /\\$workflows|\\/workflows/i;'],
  ['selection', 'wf-gate.mjs', 'const required = requiredTests(book, config, changed);', 'const required = new Map(Object.keys(config.tests).map(id => [id, \'mutado\']));'],
  ['selection', 'wf-gate.mjs', 'const observed = observedPaths(book, id, config);', 'const observed = null;'],
  // A selecao por impacto passou a observar `AGENTS.md` no `wf-scripts`: quem valida o conteudo do
  // bloco gerenciado e `tests/wf-modes.test.mjs` (dentro do wf-scripts), nao o wf-sync. O contrato
  // nao vive em `scripts/`, entao essas entradas sao provadas pelo bloco `contractMutations` abaixo,
  // que usa `WF_CONTRACT_ROOT` — o mesmo gancho que a suite oferece para provar RED antes de GREEN.
  ['project', 'changes.mjs', 'return [...added].filter', 'return [...added].slice(0, 0).filter'],
  // AUDIT.FIX: cada entrada reverte exatamente o defeito que a auditoria demonstrou e corrigiu.
  // P0: pasta protegida medida contra o repo da sessao (escrever no `.git` de OUTRO repositorio).
  ['dsh', 'wf-guard.mjs', 'const owner = ownerRepo(target);', 'const owner = null;'],
  // P1: COMMIT e git-only tambem no terminal; `git config` de escrita e `git diff --output=` deixaram
  // de ser leitura; a isencao textual de `git rm` saiu do modo sem escrita.
  ['dsh', 'wf-guard.mjs', 'if (activeMode === \'COMMIT\') {', 'if (false) {'],
  ['dsh', 'wf-guard.mjs', "if (args.some(v => v === '--output' || v.startsWith('--output='))) return false;", 'if (false) return false;'],
  ['dsh', 'wf-guard.mjs', "return rest.filter(v => !v.startsWith('-')).length === 1;", 'return true;'],
  ['dsh', 'wf-guard.mjs', 'if (!isGitReadOnly(argv)) {', 'if (false) {'],
  // A revisao independente achou tres classes ainda abertas; estas entradas cobrem os reparos.
  ['dsh', 'wf-guard.mjs', 'value.length >= 5 && flag.startsWith(value)', 'false'],
  ['dsh', 'wf-guard.mjs', "if (rel.toLowerCase() !== '.gitignore') {", 'if (false) {'],
  ['dsh', 'dsh-plugin.mjs', "const handoffWrite = invoke('wf-handoff\\\\.mjs');", 'const handoffWrite = false;'],
  // P1/P2 do plugin: executor com livro e CLI de escrita em modo sem escrita, MCP desconhecido,
  // avaliacao fail-closed, delegacao concatenada no PTC e a saida do papel em REVIEW.
  ['dsh', 'dsh-plugin.mjs', 'if (writer) {', 'if (false) {'],
  ['dsh', 'dsh-plugin.mjs', "if (tool.startsWith('mcp__') && noWriteModes.includes(activeMode)) {", 'if (false) {'],
  ['dsh', 'dsh-plugin.mjs', 'return { allow: false, reason: `Falha ao avaliar a permissao; recusado por seguranca: ${error?.message || error}` };', 'return { allow: true };'],
  ['dsh', 'dsh-plugin.mjs', 'if (pattern.test(code) || pattern.test(flattened)) {', 'if (pattern.test(code)) {'],
  ['dsh', 'dsh-plugin.mjs', 'if (nextMode.changed) session.released = false;', 'if (false) session.released = false;'],
  // P2: a correcao do saneamento (cookie/sessao) e provada por teste direto em `wf-failures.mjs`,
  // nao por mutacao: a suite importa esse modulo por caminho relativo, entao o `WF_SCRIPTS` mutado
  // nao chega ate ele (limite do harness, nao do reparo).
  ['dsh', 'dsh-plugin.mjs', "if (session.mode === 'REVIEW' && session.role !== 'reviewer' && !session.released) {", "if (session.mode === 'REVIEW' && session.role !== 'reviewer') {"]
];
for (const [suite, file, needle, replacement] of mutations) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), `wf-mutation-${suite}-`));
  const scripts = path.join(scratch, 'scripts'); fs.cpSync(source, scripts, { recursive: true });
  const target = path.join(scripts, file), old = fs.readFileSync(target, 'utf8');
  const relative = `.agents/skills/workflows/scripts/${file}`;
  // The diff decides applicability FIRST. The needle is the only locator for the mutated line, so an
  // entry whose file has no changed line at all is skipped without demanding a live needle: a single
  // obsolete needle used to abort every future run, even for an entry that could not be applied.
  // The trade-off is deliberate and narrow: without the needle there is no way to prove the line is
  // untouched, so a missing needle whose FILE is in the diff still fails loudly instead of passing.
  if (!(ranges[relative] || []).length) { skipped++; console.log(`${file}: fora do diff, pulado`); continue; }
  const index = old.indexOf(needle);
  assert.ok(index >= 0, `mutacao ${suite} precisa atingir causa real: agulha ausente em ${file}, que tem linha alterada no diff`);
  const line = old.slice(0, index).split('\n').length;
  if (!changed(relative, line)) { skipped++; console.log(`${file}:${line}: fora das linhas alteradas, pulado`); continue; }
  fs.writeFileSync(target, old.replace(needle, replacement));
  const suiteFile = path.join(root, `tests/wf-${suite}.test.mjs`);
  // A missing suite exits 1 with empty stdout; without this the run could be
  // mistaken for a detection. Only a real assertion failure counts as RED.
  assert.ok(fs.existsSync(suiteFile), `mutacao ${suite} exige a suite tests/wf-${suite}.test.mjs existente`);
  const run = spawnSync(process.execPath, ['--test', suiteFile], {
    encoding: 'utf8', timeout: 60000, windowsHide: true, env: { ...process.env, WF_SCRIPTS: scripts }
  });
  fs.writeFileSync(path.join(scratch, 'red.stdout.log'), run.stdout || '');
  fs.writeFileSync(path.join(scratch, 'red.stderr.log'), run.stderr || '');
  assert.equal(run.status, 1, `${suite}: mutacao deveria causar falha de assercao, nao timeout/erro de execucao`);
  assert.match(run.stdout, /AssertionError|assertion/);
  detected++; console.log(`${file}:${line}: RED real detectou a mutacao; evidencia ${scratch}`);
}
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-mutation-score-'));
fs.mkdirSync(path.join(scratch, 'evaluation'));
fs.copyFileSync(path.join(root, 'tests/wf-ab.test.mjs'), path.join(scratch, 'wf-ab.test.mjs'));
const scorePath = path.join(scratch, 'evaluation/wf-score.mjs');
const original = fs.readFileSync(path.join(root, 'tests/evaluation/wf-score.mjs'), 'utf8');
const scoreLine = original.slice(0, original.indexOf('return result;')).split('\n').length;
if (changed('tests/evaluation/wf-score.mjs', scoreLine)) {
fs.writeFileSync(scorePath, original.replace('return result;', 'return Object.fromEntries(metrics.map(k => [k, 0]));'));
const red = spawnSync(process.execPath, ['--test', path.join(scratch, 'wf-ab.test.mjs')], { encoding: 'utf8', timeout: 10000, windowsHide: true });
fs.writeFileSync(path.join(scratch, 'red.stdout.log'), red.stdout || '');
assert.equal(red.status, 1); assert.match(red.stdout, /AssertionError|assertion/);
console.log(`score: RED detectou avaliador que fabricava zeros; evidencia ${scratch}`);
detected++;
} else skipped++;
// Contract surface: `SKILL.md`, `references/**` and `AGENTS.md` are the product when the task is a
// contract change, but they are not scripts, so the loop above cannot reach them. `wf-modes.test.mjs`
// reads them through `WF_CONTRACT_ROOT` (its own documented hook for proving RED before GREEN), so
// each entry reverts one CLAUSE THE REGRA CENTRAL DECLARES and demands a real assertion failure.
// Agulhas medidas uma a uma: as que sobrevivem sao defeito de prova, nao de desenho — A10 fixa cada
// clausula da regra central, e estas entradas provam que A10 nao passa por acidente.
const contractMutations = [
  ['.agents/skills/workflows/SKILL.md', 'use quantos subagentes forem uteis', 'use alguns subagentes',
    'a regra central deixou de autorizar quantos subagentes forem uteis'],
  ['.agents/skills/workflows/SKILL.md', 'assim que surgirem', 'quando for conveniente',
    'a regra central deixou de exigir despacho assim que o trabalho independente surge'],
  ['.agents/skills/workflows/SKILL.md', 'paralelize ao maximo', 'paralelize quando der',
    'a regra central deixou de exigir paralelismo ao maximo'],
  ['.agents/skills/workflows/SKILL.md', 'sem comprometer a qualidade', 'sem se preocupar com a qualidade',
    'a regra central deixou de condicionar a velocidade a qualidade'],
  ['.agents/skills/workflows/SKILL.md', 'Reavalie isso', 'Reavalie no inicio e ignore',
    'a regra central deixou de exigir reavaliacao durante toda a tarefa'],
  ['.agents/skills/workflows/SKILL.md', 'reutilize agentes com contexto', 'reutilize agentes',
    'a regra central deixou de exigir contexto ao reutilizar um agente'],
  ['.agents/skills/workflows/SKILL.md', 'Regra central: paralelismo util na tarefa inteira', 'Regra removida',
    'a regra central deixou de ser a primeira secao do SKILL.md'],
  ['AGENTS.md', 'use quantos subagentes forem uteis', 'use alguns subagentes',
    'o bloco gerenciado deixou de resumir a regra central'],
  ['AGENTS.md', 'Fora de `BRAIN` e `ALINHAMENTO`', 'Fora de `BRAIN`',
    'o resumo do AGENTS.md tirou ALINHAMENTO do carve-out da regra'],
  ['AGENTS.md', 'despache trabalho independente assim que ele surgir', 'despache trabalho independente quando convier',
    'o resumo do AGENTS.md deixou de exigir despacho assim que o trabalho surge'],
  ['AGENTS.md', 'sem comprometer a qualidade', 'sem se preocupar com a qualidade',
    'o bloco gerenciado deixou de condicionar a velocidade a qualidade'],
  ['.agents/skills/workflows/references/delegation.md', 'Nao existe numero maximo de subagentes', 'Existe um numero maximo de subagentes',
    'delegation.md passou a fixar um teto onde a regra diz quantos forem uteis'],
  ['.agents/skills/workflows/references/delegation.md', 'inclusive durante a revisao', 'somente antes da revisao',
    'a delegacao deixou de ser reavaliada durante a propria revisao'],
  // Regressao de texto historical: a frase que os testes A5/A8 exigem nao pode sumir nem mudar de sentido.
  ['.agents/skills/workflows/SKILL.md', 'sempre prevalecem', 'nunca prevalecem',
    'a regra central parou de declarar que instrucoes do usuario prevalecem'],
];
for (const [relative, needle, replacement, why] of contractMutations) {
  if (!(ranges[relative] || []).length) { skipped++; console.log(`${relative}: fora do diff, pulado`); continue; }
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-mutation-contract-'));
  fs.cpSync(path.join(root, '.agents'), path.join(scratch, '.agents'), { recursive: true });
  fs.copyFileSync(path.join(root, 'AGENTS.md'), path.join(scratch, 'AGENTS.md'));
  fs.cpSync(path.join(root, 'README.md'), path.join(scratch, 'README.md'));
  const target = path.join(scratch, relative), old = fs.readFileSync(target, 'utf8');
  const index = old.indexOf(needle);
  assert.ok(index >= 0, `mutacao de contrato precisa atingir causa real: agulha ausente em ${relative}`);
  if (!changed(relative, old.slice(0, index).split('\n').length)) {
    skipped++; console.log(`${relative}: agulha fora das linhas alteradas, pulado`); continue;
  }
  fs.writeFileSync(target, old.replace(needle, replacement));
  const run = spawnSync(process.execPath, ['--test', path.join(root, 'tests/wf-modes.test.mjs')], {
    encoding: 'utf8', timeout: 60000, windowsHide: true, env: { ...process.env, WF_CONTRACT_ROOT: scratch }
  });
  fs.writeFileSync(path.join(scratch, 'red.stdout.log'), run.stdout || '');
  fs.writeFileSync(path.join(scratch, 'red.stderr.log'), run.stderr || '');
  assert.equal(run.status, 1, `contrato ${relative}: ${why} deveria causar falha de assercao, nao timeout/erro`);
  assert.match(run.stdout, /AssertionError|assertion/);
  detected++; console.log(`${relative}: RED real detectou a mutacao de contrato; evidencia ${scratch}`);
}
assert.ok(detected > 0, 'Nenhuma mutacao aplicavel as linhas alteradas; nao declarar prova');
console.log(`${detected} mutacoes detectadas nas linhas alteradas; ${skipped} fora do diff. Amostragem de causas, nao cobertura de cada linha; scratch sintetico preservado.`);
