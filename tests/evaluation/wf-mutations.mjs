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
  // A taskDiff em lote e coberta por EQUIVALENCIA, nao por comportamento observavel: a prova e o
  // caso `taskDiff em lote e byte a byte identica a versao arquivo-a-arquivo` de wf-watch.test.mjs,
  // que reconstroi a referencia per-file e exige igualdade exata. Cada agulha abaixo quebra uma
  // garantia DIFERENTE e tem de matar aquele caso (verificado uma a uma; o BATCH nao entra aqui
  // porque ele nao muda a saida, so o numero de processos):
  //   - rastreado tratado como nao rastreado: o diff perde os arquivos versionados;
  //   - ordenacao em UTF-16 em vez de bytes: inverte nomes fora do BMP;
  //   - binario nao ignorado: adiciona patch textual que o per-file descartava.
  ['watch', 'changes.mjs', 'if (tracked.has(relative)) {', 'if (false) {', 'taskDiff'],
  ['watch', 'changes.mjs', 'sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))', 'sort()', 'taskDiff'],
  ['watch', 'changes.mjs', 'if (bytes.includes(0)) continue;', 'if (false) continue;', 'taskDiff'],
  ['gate', 'project-config.mjs', 'maxFileLines: max,', 'maxFileLines: null,'],
  // O digest da suite tem de DEPENDER da definicao dela: com um valor constante, mudar a propria
  // suite deixaria de invalidar a prova dela (e `suiteSha256` viraria decoracao). A suite de selecao
  // falha no caso que exige "definicao da suite mudou".
  ['selection', 'project-config.mjs', "return digest(JSON.stringify(SUITE_FIELDS.map(field => [field, entry?.[field] ?? null])));", "return digest('definicao constante');"],
  // New behaviours: size bands, destructive git, impact selection and scoped evidence reuse.
  ['size', 'project-config.mjs', "if (lines <= sizeBands.justify) return { ok: true, band: 'cohesion',", 'if (false) return { ok: true, band: \'cohesion\','],
  ['size', 'project-config.mjs', "if (justified) return { ok: true, band: 'new-justified',", 'if (false) return { ok: true, band: \'new-justified\','],
  ['git-guard', 'wf-guard.mjs', 'const found = destructiveGit.find(item => item.sub === sub);', 'const found = null;'],
  ['git-guard', 'wf-guard.mjs', 'if (inside(full, scratch)) continue;', 'if (false) continue;'],
  ['git-guard', 'wf-guard.mjs', "{ name: 'commit-amend', sub: 'commit', flags: /^--amend(?:=|$)/, why: 'git commit --amend reescreve historico' },", ''],
  ['git-guard', 'wf-guard.mjs', "if (!token.startsWith('-')) { out.push(...tokens.slice(i)); break; }", ''],
  // Revisao por parte: `tests/wf-review.test.mjs` (a suite da mutacao) consome `WF_SCRIPTS`, entao
  // cada entrada reverte exatamente a regra que a prova por parte fixa. Uma revisao ampla deixar de
  // ser recusada como substituta da revisao de uma parte e o defeito central deste pedido.
  ['review', 'wf-review.mjs', 'if (owner) issues.push(\'Exigencia \' + id + \' em duas partes (\' + owner + \', \' + part.id + \'): cada exigencia pertence a uma parte\');', 'if (false) issues.push(\'Exigencia repetida\');'],
  // A identidade de quem assina a revisao final e a frescura da prova de cada parte: sem estas
  // duas recusas, o revisor de uma parte poderia assinar a consolidacao das ligacoes que ele mesmo
  // produziu, e uma prova velha deixaria de bloquear o fechamento.
  ['review', 'wf-review.mjs', "if (authors.has(proof.reviewer)) fail(`Revisao final exige revisor distinto do revisor de parte: ${proof.reviewer}`);", ''],
  // As tres condicoes do predicado de frescura de uma parte, uma por entrada: sem a cobertura de
  // exigencias bastava alargar uma parte ja revisada para a revisao final ampla fechar sozinha.
  ['review', 'wf-review.mjs', "if (!entry || entry.verdict !== 'APROVADA') return false;", 'if (!entry) return false;'],
  ['review', 'wf-review.mjs', 'if (!part.files.every(f => entry.snapshot?.[f] === current[f])) return false;', ''],
  ['review', 'wf-review.mjs', 'return part.requirements.every(id => checked.has(id));', 'return true;'],
  ['review', 'wf-review.mjs', 'for (const f of part.files) if (proof.snapshot[f] !== current[f]) fail(`Superficie desatualizada: ${f}`);', ''],
  ['review', 'wf-review.mjs', "if (!proof.consolidateSurfaces) fail('Revisao final precisa de consolidateSurfaces: true para consolidar as revisoes de parte');", ''],
  ['review', 'wf-review.mjs', "if (!Array.isArray(proof.connections) || !proof.connections.length) fail('Revisao final das partes exige connections: conferir as ligacoes entre as partes e o pedido completo');", ''],
  ['review', 'wf-review.mjs', 'if (Number.isFinite(latest) && startedAt < latest) fail(\'Revisao final comecou antes de a ultima parte terminar: as ligacoes nao foram conferidas\');', ''],
  // A fila de despacho nao pode oferecer uma parte que AINDA NAO estabilizou: isso abriria o revisor
  // antes de o trabalho daquela parte terminar, exatamente o que o pedido queria evitar.
  ['review', 'wf-review.mjs', "const stable = part.status === 'stable' || !productionPending.length;", 'const stable = true;'],
  // Reuso de revisor: o vinculo parte -> revisor -> sessao existe para RETOMAR o mesmo revisor com o
  // contexto, e para nao abrir um segundo em cima de uma atribuicao viva. Cada mutacao abaixo reverte
  // uma dessas garantias e precisa fazer a suite de revisao falhar.
  ['review', 'wf-review.mjs', "return { action: 'retomar', reviewer: link.reviewer, session: link.session };", "return { action: 'abrir', reason: 'sempre abrir' };"],
  ['review', 'wf-review.mjs', "if (link.status !== 'available') {", 'if (false) {'],
  ['review', 'wf-review.mjs', "if (state !== 'available' && !motive) fail(`Sessao ${state} exige --reason com o motivo concreto`);", ''],
  ['review', 'wf-review.mjs', "if (target.action === 'retomar' && target.reviewer !== reviewer) {", 'if (false) {'],
  ['review', 'wf-review.mjs', "if (!motive) fail(`Liberar a parte ${id} exige --reason: substituir revisor so com o motivo registrado`);", ''],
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
  // A agulha precisa cair DENTRO de `requiredTests`: apontar para a linha da chamada deixava a
  // entrada pulada ("fora das linhas alteradas") e o mutante nao entrava no placar. Mutar a
  // classificacao local para "tudo global" reverte exatamente o defeito que a selecao por impacto
  // corrigiu — e a suite de selecao tem de falhar.
  ['selection', 'wf-gate.mjs', '? SUITE_FIELDS.filter(field => JSON.stringify(beforeTests[id]?.[field]) !== JSON.stringify(afterTests[id]?.[field]))', '? SUITE_FIELDS', 'mudanca local no .workflows.json'],
  // Apagar a configuracao inteira (ou remover uma suite sem herdeiro) zerava a exigencia: o arquivo
  // DELETADO nao entra em `changedRanges`. Mutar esta recusa reverte o furo e o caso novo falha.
  ['selection', 'wf-gate.mjs', 'if (removal) fail(removal);', 'if (false) fail(removal);', 'apagar a configuracao inteira|suite removida'],
  // Validade por SUITE: a prova passa a valer pela definicao da suite, nao pelo arquivo inteiro. Sem
  // esta comparacao (ou caindo sempre no global), corrigir uma agulha de mutacao ou a definicao de
  // OUTRA suite voltaria a invalidar a prova de todas — o defeito que o pedido mede. A suite de
  // selecao tem de falhar.
  ['selection', 'wf-gate.mjs', 'if (suiteScopedNow && green.suiteSha256 && suiteHash) {', 'if (false) {', 'mudar a definicao de OUTRA suite'],
  ['selection', 'wf-gate.mjs', 'if (green.suiteSha256 !== suiteHash) fail(`Teste ${id} ficou antigo: definicao da suite mudou`);', '', 'mudar a definicao de OUTRA suite'],
  // Invalidez PROPORCIONAL: mudar so a definicao de uma suite (ou so incluir uma nova) nao pode
  // voltar a exigir TODAS. Cada ramo abaixo e uma dessas regras; mutar o ramo faz a suite de
  // selecao falhar porque as suites nao afetadas voltariam a ser exigidas.
  ['selection', 'wf-gate.mjs', "if (semTestsESemPonteiro(before) !== semTestsESemPonteiro(now)) return broad;", 'if (true) return broad;', 'mudanca local no .workflows.json|mudar campo fora de tests'],
  ['selection', 'wf-gate.mjs', "fields === null ? 'suite nova sem execucao registrada' : fields.length ? `suite afetada: ${fields.join(', ')}` : null", 'null', 'suite nova no mapa'],
  ['selection', 'wf-gate.mjs', "from.length ? `suite removida: cobertura reaproveitada de ${from.join(', ')}` : null", 'null', 'suite removida'],
  // ID citado pela entrega sem comando legitimo (nem na configuracao, nem no HEAD) aceitava execucao
  // de comando livre. A ressalva da revisao era que NADA fixava esta defesa: a agulha a mata. E o
  // guarda de recusa, nao o `doHead` — mutar o segundo nao derruba o caso, porque com ID ausente da
  // configuracao o `doHead` ja e indefinido de qualquer forma.
  ['selection', 'wf-gate.mjs', 'if (!declarado && !doHead && (id !== \'mutation\' || !config.mutation) && Object.keys(config.tests).length) {', 'if (false) {', 'nao existe na configuracao nem no HEAD'],
  // A isencao de `mutation` era larga demais: projeto que DECLARA suites e NAO configura mutacao
  // aprovava uma entrega citando so `mutation`, provada com comando livre e sem comando legitimo
  // contra o que comparar. A agulha fecha a isencao para quem nao tem mutacao configurada.
  ['selection', 'wf-gate.mjs', "(id !== 'mutation' || !config.mutation)", 'id !== \'mutation\'', 'so mutation sem mutacao configurada'],
  // Suite que SAIU da configuracao mas segue citada por entrega tem o comando conferido contra o que
  // ela declarava no HEAD. Apontado pelo revisor como conferencia sem agulha que a matasse: a que
  // existia matava o guarda de ID fabricado, nao esta. O caso correspondente e o de suite removida.
  ['selection', 'wf-gate.mjs', 'const declared = declarado || doHead;', 'const declared = declarado;', 'comando do HEAD conferido'],
  ['selection', 'wf-gate.mjs', 'const observed = observedPaths(book, id, config);', 'const observed = null;', 'cumprimento 9'],
  // O `where` da entrega volta a entrar na cobertura da suite: uma suite com `paths` proprios passa a
  // "observar" arquivo que nao executa, entao edicao sem relacao invalida a prova e forca reexecucao —
  // exatamente o desperdicio que a selecao por impacto elimina. O caso 10 fixa a distincao.
  // Suite que MANTE a chave e PERDE os `paths`: a cobertura que ela declarava fica sem prova, e o gate
  // aprovava com o arquivo alterado e nada cobrindo (blocker P2 da revisao). Dispensar so quando outra
  // suite assumiu os `paths` e o que separa a correcao certa da cerimonia.
  ['selection', 'wf-gate.mjs', 'if (agregada(id) && (id in beforeTests) && !perdeuPaths(id)) continue;', 'if (agregada(id) && (id in beforeTests)) continue;', 'perde os paths'],
  ['selection', 'state.mjs', 'if (!temFonte) {', 'if (true) {', 'cumprimento 10'],
  // A selecao por impacto observa `AGENTS.md` na suite de texto (`wf-text`): quem valida o conteudo do
  // bloco gerenciado e `tests/wf-modes.test.mjs` (dentro do wf-text), nao o wf-sync. O contrato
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
for (const [suite, file, needle, replacement, caso] of mutations) {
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
  // A suite inteira pode passar do timeout conforme cresce (a de selecao leva ~86s com 27 casos), e
  // entao `run.status` vira `null` — que o assert abaixo leria como "nao detectou". Duas saidas, nesta
  // ordem: (1) a entrada declara `case` e so aquele caso roda, o que e proporcional e rapido; (2) sem
  // `case`, o timeout se ajusta ao tamanho da suite. Provar a causa nao exige rodar os 27 casos.
  const argv = ['--test'];
  if (caso) argv.push(`--test-name-pattern=${caso}`);
  argv.push(suiteFile);
  const run = spawnSync(process.execPath, argv, {
    encoding: 'utf8', timeout: caso ? 60000 : 240000, windowsHide: true,
    env: { ...process.env, WF_SCRIPTS: scripts }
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
  // Lista nativa do host: a regra dizia ONDE usar a lista, mas nao QUANDO atualizar nem que era preciso
  // fechar. Cada entrada abaixo reverte UMA clausula de cadencia/fechamento e exige RED no caso A12.
  // As agulhas sao CONTIGUAS de proposito: o harness procura por `indexOf` literal, entao uma agulha
  // que atravessa quebra de linha nunca seria encontrada e abortaria a prova em vez de mutar.
  ['AGENTS.md', 'atualize a cada etapa concluida e feche os itens', 'atualize quando lembrar e feche quando convier',
    'o resumo do AGENTS.md deixou de exigir cadencia e fechamento da lista nativa'],
  ['AGENTS.md', 'sem deixar item em andamento que ja', 'podendo deixar item em andamento que ja',
    'o resumo do AGENTS.md deixou de proibir item em andamento ja terminado'],
  ['.agents/skills/workflows/SKILL.md', 'atualize a cada etapa concluida e feche os itens', 'atualize quando lembrar e feche quando convier',
    'o SKILL.md deixou de resumir a cadencia e o fechamento da lista nativa'],
  ['.agents/skills/workflows/references/modes.md', 'continuar `in_progress`', 'seguir `in_progress` para sempre',
    'a regra geral deixou de proibir item que terminou de continuar em andamento'],
  ['.agents/skills/workflows/references/modes.md', 'feche os itens concluidos antes da', 'feche os itens concluidos depois da',
    'a regra geral da lista nativa deixou de exigir fechar os itens antes da resposta final'],
  ['.agents/skills/workflows/references/modes.md', 'atualize quando uma', 'atualize se quiser quando uma',
    'a regra geral deixou de exigir cadencia (atualizar quando uma etapa termina)'],
  ['.agents/skills/workflows/references/modes.md', 'marcando a etapa seguinte como em andamento', 'sem marcar a etapa seguinte',
    'a cadencia deixou de mandar marcar a etapa seguinte como em andamento'],
  ['.agents/skills/workflows/SKILL.md', 'sem deixar item em andamento que ja', 'podendo deixar item em andamento que ja',
    'o SKILL.md deixou de proibir item em andamento ja terminado'],
  // O fato medido do host: sem estas entradas, o paragrafo novo de hooks.md era o unico trecho tocado
  // sem cobertura -- medido, afirmar que o `exclude` esta ATIVO mantinha o A12 verde, e era justamente
  // o erro que a revisao independente reprovou.
  ['.agents/skills/workflows/references/hooks.md', 'nada o re-injeta no turno seguinte', 'o host re-injeta a lista',
    'hooks.md passou a afirmar que o host re-injeta a lista no turno seguinte'],
  ['.agents/skills/workflows/references/hooks.md', 'README do plugin e **exemplo**', 'README do plugin esta ativo',
    'hooks.md passou a tratar o exclude do README como configuracao ativa'],
  ['.agents/skills/workflows/references/hooks.md', 'invariant e **silencioso quanto a itens em andamento**', 'invariant exige fechar os itens em andamento',
    'hooks.md passou a afirmar que o invariant cobra itens em andamento'],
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
