import fs from 'node:fs';
import path from 'node:path';
import { args, need, fail, ledger, table, snapshot, same, scopePath, git, digest, cli, observedPaths } from './state.mjs';
import { forBook, matches, protectedPath, sizeVerdict } from './project-config.mjs';
import { verifyFrozen } from './requirements.mjs';
import { taskDiff, newControls, changedRanges } from './changes.mjs';

// Impact-based test selection. A declared test is mandatory only when the change can reach it:
// it is cited by a delivery, matches the changed files, backs a declared live surface, is marked
// always, or the change touches real configuration/dependency surface. Everything else is
// reported as skipped with a reason instead of blocking the gate.
export function requiredTests(book, config, changed) {
  const required = new Map();
  const cite = (id, reason) => { if (config.tests[id] && !required.has(id)) required.set(id, reason); };
  for (const delivery of book.deliveries) for (const id of delivery.tests || []) cite(id, `entrega ${delivery.id}`);
  const files = [...changed].sort();
  for (const [id, entry] of Object.entries(config.tests)) {
    if (entry.always) cite(id, 'sempre obrigatorio no projeto');
    if (Array.isArray(entry.paths) && files.some(f => matches(f, entry.paths))) cite(id, 'arquivo afetado');
  }
  for (const surface of config.liveSurfaces) {
    if (files.some(f => matches(f, surface.paths))) cite(surface.test, `superficie ${surface.id}`);
  }
  if (files.some(f => /(^|\/)(package(-lock)?\.json|pnpm-lock\.yaml|yarn\.lock|\.workflows\.json)$/.test(f))) {
    for (const id of Object.keys(config.tests)) cite(id, 'configuracao/dependencia alterada');
  }
  return required;
}
export function check(options) {
  const book = ledger(need(options, 'ledger'));
  const config = forBook(book);
  const diff = taskDiff(book), controls = newControls(diff);
  console.error(`REVISAO: flags/env novas no diff: ${controls.join(', ') || 'nenhuma detectada'}; conferir tambem modos, fallbacks e camadas.`);
  if (options.inspect) return { controls, changedLines: changedRanges(diff), mutation: config.mutation ? 'exigida' : 'pulado',
    request: book.originalRequest, requirements: book.requirements, disabled: config.disabled };
  verifyFrozen(book);
  if (!book.scope.length) fail('Livro sem arquivos da tarefa');
  if (digest(book.originalRequest) !== book.requestSha256) fail('Pedido original alterado no livro');
  const current = snapshot(book);
  const changed = new Set(Object.keys(changedRanges(diff)));
  const headFiles = (() => {
    try { return new Set(git(book.repo, ['ls-tree', '-r', '--name-only', '-z', 'HEAD']).split('\0').filter(Boolean)); }
    catch { return new Set(); }
  })();
  const staged = git(book.repo, ['diff', '--cached', '--name-only', '--no-renames', '-z']).split('\0').filter(Boolean);
  const stagedDeleted = new Set(git(book.repo, ['diff', '--cached', '--name-only', '--diff-filter=D', '--no-renames', '-z']).split('\0').filter(Boolean));
  const foreign = staged.filter(p => !book.scope.includes(p));
  if (foreign.length) fail(`Arquivos de outra tarefa no commit: ${foreign.join(', ')}`);
  if (!staged.length && !options.preflight) fail('Nenhum arquivo preparado para commit');
  for (const relative of options.preflight ? book.scope : staged) {
    const file = scopePath(book, relative);
    if (protectedPath(book.repo, file, config)) fail(`Arquivo em pasta protegida: ${relative}`);
    const bytes = options.preflight ? (fs.existsSync(file) ? fs.readFileSync(file) : null)
      : stagedDeleted.has(relative) ? null : git(book.repo, ['show', `:${relative}`], true);
    if (bytes && !bytes.includes(0)) {
      const text = bytes.toString('utf8');
      const lines = text.split(/\r?\n/).length - (text.endsWith('\n') ? 1 : 0);
      // `sizeExceptions`/`justifications` come from the book, so a malformed value must be a clear
      // domain refusal, never an internal TypeError from calling .trim() on a non-string.
      const exception = book.sizeExceptions?.[relative];
      const earlier = book.justifications?.[relative];
      const reason = value => (typeof value === 'string' ? value : value?.reason);
      if ((exception !== undefined && typeof reason(exception) !== 'string')
          || (earlier !== undefined && typeof reason(earlier) !== 'string')) {
        fail(`Justificativa de tamanho invalida no livro para ${relative}: exige texto`);
      }
      const justified = Boolean(reason(exception)?.trim() || reason(earlier)?.trim());
      const verdict = sizeVerdict(relative, lines, { config, isNew: !headFiles.has(relative), justified });
      if (!verdict.ok) fail(verdict.message);
      if (verdict.message) console.error(verdict.message);
    }
    if (!options.preflight && (bytes ? digest(bytes) : '<deleted>') !== current[relative]) fail(`Conteudo preparado diverge do testado: ${relative}`);
  }
  const report = fs.readFileSync(need(options, 'table'), 'utf8');
  const expected = table(book);
  if (!report.includes(expected)) fail('Tabela exigencia -> onde -> teste ausente/incompleta/desatualizada');
  const checkedTests = new Set();
  const checkTest = id => {
    if (checkedTests.has(id)) return; checkedTests.add(id);
    const green = book.runs.findLast(r => r.id === id && r.phase === 'green');
    if (!green || green.exitCode !== 0 || green.timedOut || !green.unchanged) fail(`Teste ${id} nao executado/aprovado`);
    if (green.configSha256 !== config.sha256) fail(`Teste ${id} ficou antigo: conteudo/configuracao mudou`);
    // Reuse the proof while the paths this test observes are untouched; unrelated edits do not invalidate it.
    const observed = observedPaths(book, id, config);
    if (observed) {
      // A declared path may be a glob (e.g. `tests/*.test.mjs`): resolve it against the scope so the
      // files it really observes are compared, instead of silently matching no snapshot entry.
      const watched = new Set();
      const candidates = new Set([...Object.keys(current), ...Object.keys(green.snapshot || {})]);
      for (const entry of observed) {
        if (!entry.includes('*')) { watched.add(entry); continue; }
        for (const relative of candidates) if (matches(relative, [entry])) watched.add(relative);
      }
      for (const relative of watched) {
        const file = scopePath(book, relative);
        const now = fs.existsSync(file) ? digest(fs.readFileSync(file)) : '<deleted>';
        if (!green.snapshot || !(relative in green.snapshot) || green.snapshot[relative] !== now) fail(`Teste ${id} ficou antigo: conteudo/configuracao mudou`);
      }
    } else if (!same(green.snapshot, current)) fail(`Teste ${id} ficou antigo: conteudo/configuracao mudou`);
    for (const kind of ['stdout', 'stderr']) {
      if (digest(fs.readFileSync(green[kind])) !== green[`${kind}Sha256`]) fail(`Registro do teste ${id} adulterado: ${kind}`);
    }
    const declared = config.tests[id];
    if (declared && (!same(green.argv, declared.command) || path.resolve(green.cwd) !== path.resolve(book.repo))) fail(`Teste ${id} nao usou comando configurado`);
    if (book.newTests?.includes(id)) {
      const red = book.runs.find(r => r.id === id && r.phase === 'red' && r.exitCode !== 0 && !r.timedOut && r.exitCode !== 125 && r.exitCode !== 124 && !r.executorError && r.startedAt < green.startedAt);
      if (!red || !same(red.argv, green.argv)) fail(`Teste novo ${id} sem RED anterior do mesmo teste (codigo antigo/mutacao)`);
      for (const kind of ['stdout', 'stderr']) if (digest(fs.readFileSync(red[kind])) !== red[`${kind}Sha256`]) fail(`RED de ${id} adulterado`);
      const redText = `${fs.readFileSync(red.stdout, 'utf8')}\n${fs.readFileSync(red.stderr, 'utf8')}`;
      if (/\b(Cannot find module|ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND|SyntaxError|ReferenceError|ENOENT|command not found|is not recognized|CommandNotFoundException|Falha de inicializacao do executor|Windows Job falhou)\b/i.test(redText)
          && !/AssertionError|ERR_ASSERTION|\bnot ok\b|\bfail\b/i.test(redText)) {
        fail(`Teste novo ${id} sem RED valido: falha de infraestrutura/inicializacao nao comprova regressao`);
      }
    }
    return green;
  };
  const required = requiredTests(book, config, changed);
  for (const id of required.keys()) checkTest(id);
  for (const surface of config.liveSurfaces) if (book.scope.some(p => matches(p, surface.paths))) {
    checkTest(surface.test);
    const run = book.runs.findLast(r => r.id === surface.test && r.phase === 'green');
    if (run.kind !== 'live') fail(`Superficie ao vivo ${surface.id} sem prova em execucao real; simulado nao basta`);
  }
  if (config.mutation && diff.trim()) {
    const run = checkTest('mutation') || book.runs.findLast(r => r.id === 'mutation' && r.phase === 'green');
    if (run.kind !== 'mutation' || run.diffSha256 !== digest(diff) || digest(fs.readFileSync(run.diffFile)) !== run.diffSha256
        || !same(run.argv, config.mutation.command.map(v => v.replaceAll('{diff}', run.diffFile)))) fail('Mutacao nao cobre as linhas alteradas atuais');
  }
  for (const delivery of book.deliveries) {
    const later = delivery.phase === 'post-commit' && book.review?.pendingAfterCommit?.includes(delivery.id);
    if (delivery.status !== 'complete' && !later) fail(`Entrega ${delivery.id} ${delivery.status}: nao pode fechar`);
    if (!delivery.where.length || !delivery.tests.length) fail(`Entrega ${delivery.id} sem local/prova`);
    for (const w of delivery.where) if (!book.scope.includes(String(w).replaceAll('\\', '/'))) fail(`Fora da tarefa: ${w}`);
    delivery.tests.forEach(checkTest);
  }
  const review = book.review;
  if (!review || review.verdict !== 'APROVADA' || review.reviewer === book.author) fail('Revisao independente APROVADA pendente');
  if (review.requestSha256 !== book.requestSha256 || !same(review.snapshot, current)) fail('Revisao de outro pedido/conteudo');
  if (review.requirementsSha256 !== book.requirementsSha256 || review.configSha256 !== config.sha256) fail('Revisao de outra lista/configuracao');
  if (review.tableSha256 !== digest(expected)) fail('Revisor nao conferiu esta tabela');
  if (!Array.isArray(review.checkedRequirements) || book.deliveries.some(d => !review.checkedRequirements.includes(d.id))) fail('Revisao nao cobre todas as exigencias originais');
  if (!Array.isArray(review.blockers) || review.blockers.length) fail('Revisao com impeditivos');
  const aspects = ['requirements', 'communication', 'simplicity', 'organization', 'safety', 'tests', 'commits'];
  if (review.scores !== undefined && aspects.some(a => !Number.isInteger(review.scores?.[a]) || review.scores[a] < 1 || review.scores[a] > 5)) fail('Revisao exige sete notas de 1 a 5');
  for (const control of controls) {
    if (!book.justifications?.[control]?.trim()) fail(`Simplicidade: ${control} sem justificativa explicita`);
    if (!review.checkedControls?.includes(control)) fail(`Revisor nao conferiu controle novo: ${control}`);
  }
  if (digest(fs.readFileSync(review.evidence)) !== review.evidenceSha256) fail('Arquivo de revisao alterado');
  const skippedTests = Object.keys(config.tests).filter(id => !required.has(id))
    .map(id => ({ id, reason: 'nenhuma entrega/arquivo afetado exige este teste' }));
  return { verdict: 'APROVADO', files: staged, requirements: book.deliveries.length, snapshot: current,
    pendingAfterCommit: book.deliveries.filter(d => d.status !== 'complete').map(d => d.id),
    tableSha256: digest(expected), requirementsSha256: book.requirementsSha256, controls,
    testsRequired: [...required.keys()], testsSkipped: skippedTests,
    mutation: !config.mutation ? 'pulado' : diff.trim() ? 'executado' : 'nao-aplicavel', preflight: Boolean(options.preflight) };
}
cli(() => {
  if (!process.argv[1]?.endsWith('wf-gate.mjs')) return;
  console.log(JSON.stringify(check(args()), null, 2));
});
