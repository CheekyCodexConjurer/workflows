import fs from 'node:fs';
import path from 'node:path';
import { args, need, fail, ledger, table, snapshot, same, scopePath, git, digest, cli } from './state.mjs';
import { forBook, matches, protectedPath } from './project-config.mjs';
import { verifyFrozen } from './requirements.mjs';
import { taskDiff, newControls, changedRanges } from './changes.mjs';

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
      if (lines > config.warningLines) {
        if (config.maxFileLines && !book.sizeExceptions?.[relative]?.trim()) fail(`Arquivo tocado acima de ${config.maxFileLines} linhas: ${relative} (${lines}); dividir por responsabilidade ou justificar no livro`);
        console.error(`AVISO: ${relative} tem ${lines} linhas; ${config.maxFileLines ? 'excecao precisa de revisao' : 'sem limite configurado, tamanho nao bloqueia'}.`);
      }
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
    if (!same(green.snapshot, current) || green.configSha256 !== config.sha256) fail(`Teste ${id} ficou antigo: conteudo/configuracao mudou`);
    for (const kind of ['stdout', 'stderr']) {
      if (digest(fs.readFileSync(green[kind])) !== green[`${kind}Sha256`]) fail(`Registro do teste ${id} adulterado: ${kind}`);
    }
    const declared = config.tests[id];
    if (declared && (!same(green.argv, declared.command) || path.resolve(green.cwd) !== path.resolve(book.repo))) fail(`Teste ${id} nao usou comando configurado`);
    if (book.newTests?.includes(id)) {
      const red = book.runs.find(r => r.id === id && r.phase === 'red' && r.exitCode !== 0 && !r.timedOut && r.exitCode !== 125 && r.startedAt < green.startedAt);
      if (!red || !same(red.argv, green.argv)) fail(`Teste novo ${id} sem RED anterior do mesmo teste (codigo antigo/mutacao)`);
      for (const kind of ['stdout', 'stderr']) if (digest(fs.readFileSync(red[kind])) !== red[`${kind}Sha256`]) fail(`RED de ${id} adulterado`);
    }
    return green;
  };
  for (const id of Object.keys(config.tests)) checkTest(id);
  for (const surface of config.liveSurfaces) if (book.scope.some(p => matches(p, surface.paths))) {
    checkTest(surface.test);
    const run = book.runs.findLast(r => r.id === surface.test && r.phase === 'green');
    if (run.kind !== 'live') fail(`Superficie ao vivo ${surface.id} sem prova em execucao real; simulado nao basta`);
  }
  if (config.mutation) {
    const run = checkTest('mutation') || book.runs.findLast(r => r.id === 'mutation' && r.phase === 'green');
    if (run.kind !== 'mutation' || run.diffSha256 !== digest(diff) || digest(fs.readFileSync(run.diffFile)) !== run.diffSha256
        || !same(run.argv, config.mutation.command.map(v => v.replaceAll('{diff}', run.diffFile)))) fail('Mutacao nao cobre as linhas alteradas atuais');
  }
  for (const delivery of book.deliveries) {
    const later = delivery.phase === 'post-commit' && book.review?.pendingAfterCommit?.includes(delivery.id);
    if (delivery.status !== 'complete' && !later) fail(`Entrega ${delivery.id} ${delivery.status}: nao pode fechar`);
    if (!delivery.where.length || !delivery.tests.length) fail(`Entrega ${delivery.id} sem local/prova`);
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
  if (aspects.some(a => !Number.isInteger(review.scores?.[a]) || review.scores[a] < 1 || review.scores[a] > 5)) fail('Revisao exige sete notas de 1 a 5');
  for (const control of controls) {
    if (!book.justifications?.[control]?.trim()) fail(`Simplicidade: ${control} sem justificativa explicita`);
    if (!review.checkedControls?.includes(control)) fail(`Revisor nao conferiu controle novo: ${control}`);
  }
  if (digest(fs.readFileSync(review.evidence)) !== review.evidenceSha256) fail('Arquivo de revisao alterado');
  return { verdict: 'APROVADO', files: staged, requirements: book.deliveries.length, snapshot: current,
    pendingAfterCommit: book.deliveries.filter(d => d.status !== 'complete').map(d => d.id),
    tableSha256: digest(expected), requirementsSha256: book.requirementsSha256, controls,
    mutation: config.mutation ? 'executado' : 'pulado', preflight: Boolean(options.preflight) };
}
cli(() => {
  if (!process.argv[1]?.endsWith('wf-gate.mjs')) return;
  console.log(JSON.stringify(check(args()), null, 2));
});
