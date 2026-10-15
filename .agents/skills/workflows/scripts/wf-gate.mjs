import fs from 'node:fs';
import path from 'node:path';
import { args, need, fail, ledger, table, snapshot, same, scopePath, git, digest, cli, observedPaths } from './state.mjs';
import { forBook, matches, protectedPath, sizeVerdict, suiteDigest, SUITE_FIELDS } from './project-config.mjs';
import { verifyFrozen } from './requirements.mjs';
import { taskDiff, newControls, changedRanges } from './changes.mjs';
import { verifyParts, partReviews, reviewFresh, normalizeFiles } from './wf-review.mjs';

// Impact-based test selection. A declared test is mandatory only when the change can reach it:
// it is cited by a delivery, matches the changed files, backs a declared live surface, is marked
// always, or the change touches real configuration/dependency surface. Everything else is
// reported as skipped with a reason instead of blocking the gate.
const CONFIG_FILE = '.workflows.json';
const DEPENDENCY_FILE = /(^|\/)(package(-lock)?\.json|pnpm-lock\.yaml|yarn\.lock)$/;

// Duas declaracoes de `paths` se sobrepoem quando uma casa com a outra: `matches` cobre arquivo,
// diretorio e glob, e conferir nos dois sentidos aproxima a intersecao sem reimplementar um
// resolvedor de globs. Alimenta o MOTIVO da suite que assume a cobertura de uma removida; a
// obrigacao de executar nao depende disso, porque mudar o conjunto ja exige cobertura ampla.
const pathsOverlap = (a, b) => a.some(p => matches(p, b)) || b.some(q => matches(q, a));

// Classifica a alteracao da configuracao comparando a versao de HEAD com a do working tree, porque
// e o working tree que o gate le: sem versao anterior (arquivo novo, repositorio sem HEAD) o alcance
// e desconhecido e a mudanca e global.
//
// Invalidez PROPORCIONAL: so campo FORA de `tests` (superficies ao vivo, mutacao, limite de linhas,
// pastas protegidas, idioma) muda o alcance de varios e continua global. Dentro de `tests` o alcance
// e conhecido suite a suite, e tratar o conjunto como global exigia TODAS as suites por qualquer
// inclusao — exatamente o excesso que o pedido corrige:
//   suite NOVA       -> exige so ela (nao tem execucao registrada), sem obrigar as demais;
//   suite REMOVIDA   -> exige quem herdou os `paths` (a orfa sem herdeiro ja recusa em `removalReason`);
//   DEFINICAO alterada (command/paths/timeout/kind/always) -> exige essa suite.
// `reasons` e informativo, mas aqui tambem DECIDE o conjunto exigido: por isso cada ramo nomeia a
// suite e o motivo, e nada e citado sem motivo.
// Suites declaradas na configuracao ANTERIOR (HEAD). Tres resultados distintos, de proposito:
//   array    = HEAD legivel: as suites que ele declarava (pode ser vazio = nao declarava nenhuma);
//   null     = HEAD ILEGIVEL (JSON invalido, `tests` nao-objeto): nao da para saber o alcance;
//   []       = o arquivo nao existia no HEAD (repositorio novo): nao ha configuracao anterior.
// Confundir `null` com `[]` deixava a exigencia vazia quando a configuracao era apagada tendo o HEAD
// invalido — exatamente o caso em que menos se sabe e mais prova deveria ser exigida.
function suitesDeclaredInHead(repo) {
  const before = headConfig(repo);
  if (before === null) return null;
  if (before === undefined) return [];
  const plain = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
  if (!plain(before)) return null;
  if (before.tests === undefined) return [];
  return plain(before.tests) ? Object.keys(before.tests) : null;
}

// Configuracao do HEAD crua: `null` quando o objeto existe e esta ilegivel, `undefined` quando nao
// existia configuracao anterior. E o que permite conferir o COMANDO de uma suite que saiu da
// configuracao mas continua exigida por uma entrega.
function headConfig(repo) {
  try { return JSON.parse(git(repo, ['show', `HEAD:${CONFIG_FILE}`])); } catch {
    try { git(repo, ['cat-file', '-e', `HEAD:${CONFIG_FILE}`]); return null; } catch { return undefined; }
  }
}

// Suites declaradas no HEAD, com o comando: usado para conferir execucao de suite removida.
function headTests(repo) {
  const before = headConfig(repo);
  const plain = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
  return plain(before) && plain(before.tests) ? before.tests : {};
}

// Remocao de suite e mudanca de cobertura, e cobertura que sumiu nao pode virar "exigencia nenhuma"
// nem "exigencia revivida que aceita prova vazia". Duas remocoes escapavam: a TOTAL (working tree
// sem nenhuma suite declarada — `changedRanges` nao registra arquivo DELETADO, entao a selecao
// devolvia mapa vazio) e a PARCIAL em que ninguem assume a cobertura da que saiu. Aqui as duas
// RECUSAM o fechamento, nomeando o que sumiu. Tres caminhos legitimos seguem valendo: cobertura
// herdada por suite que declara os mesmos `paths`, suite removida citada por entrega (o gate ja
// recusa por falta de execucao) e repositorio sem configuracao anterior.
// `cited` fica na assinatura por compatibilidade, mas NAO isenta mais nada: suite removida citada por
// entrega continua exigida, e o comando dela e conferido contra o do HEAD em `checkTest`. Isenta-la
// aqui deixava a exigencia valer sem comando conferido — bastava registrar execucao trivial.
export function removalReason(repo, config, cited) {
  const headSuites = suitesDeclaredInHead(repo);
  if (headSuites === null) {
    return 'Configuracao de testes do HEAD ilegivel: sem saber quais suites existiam nao ha como provar '
      + 'cobertura. Restaure ou declare a configuracao atual e reexecute as suites exigidas';
  }
  if (!headSuites.length) return null;
  let before;
  try { before = JSON.parse(git(repo, ['show', `HEAD:${CONFIG_FILE}`])); } catch { return null; }
  const plain = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
  const beforeTests = plain(before) && plain(before.tests) ? before.tests : {};
  const sobreviventes = Object.entries(config.tests);
  // Suite removida que uma entrega ainda cita NAO entra aqui: ela continua exigida, e o comando dela
  // e conferido contra o do HEAD em `checkTest` — antes essa isencao deixava a exigencia valer com
  // comando livre e uma execucao trivial aprovava.
  const orfas = headSuites.filter(id => !(id in config.tests)
    && !sobreviventes.some(([, entry]) => pathsOverlap(beforeTests[id]?.paths || [], entry?.paths || [])));
  if (!orfas.length) return null;
  return `Suite removida sem quem assuma a cobertura: ${orfas.join(', ')}. Remover suite muda o que o `
    + 'projeto verifica: registre execucao das verificacoes exigidas pelo impacto ou restaure a '
    + 'declaracao antes de fechar';
}

function configChange(repo, config) {
  // `semBase` distingue "nao existe versao anterior para comparar" (alcance DESCONHECIDO: exige
  // todas) de "existe e a diferenca e local" (exige so o afetado). Sem essa distincao, tratar os
  // dois como `broad` generico zerava a exigencia de um projeto sem HEAD.
  const broad = { broad: true, reasons: new Map() };
  const semBase = { broad: true, semBase: true, reasons: new Map() };
  let before, now;
  try {
    before = JSON.parse(git(repo, ['show', `HEAD:${CONFIG_FILE}`]));
    now = JSON.parse(fs.readFileSync(config.file, 'utf8'));
  } catch { return semBase; }
  const plain = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
  if (!plain(before) || !plain(now)) return semBase;
  const suites = value => (plain(value) ? value : {});
  const beforeTests = suites(before.tests), afterTests = config.tests;
  // Campo fora de `tests` (incluindo qualquer chave nova de topo): alcance desconhecido -> global.
  const withoutTests = value => { const copy = { ...value }; delete copy.tests; return JSON.stringify(copy); };
  // EXCECAO ESTREITA: `liveSurfaces[].test` diz QUAL suite executa a superficie. Repontar essa suite
  // quando ela foi criada/alterada pela MESMA mudanca nao e campo independente ampliando alcance — e a
  // mesma alteracao vista de outro angulo. Tratar como amplo citava todas as suites do projeto,
  // inclusive as que nada tem a ver com a entrega. Os demais campos fora de `tests` (limite, idioma,
  // protectedPaths, mutation, chave nova) continuam amplos.
  const semTestsESemPonteiro = value => {
    const copy = { ...value };
    delete copy.tests;
    if (Array.isArray(copy.liveSurfaces)) {
      copy.liveSurfaces = copy.liveSurfaces.map(surface => {
        if (!plain(surface) || !(surface.test in afterTests)) return surface;
        if (JSON.stringify(beforeTests[surface.test]) === JSON.stringify(afterTests[surface.test])) return surface;
        const { test, ...resto } = surface;
        return resto;
      });
    }
    return JSON.stringify(copy);
  };
  if (semTestsESemPonteiro(before) !== semTestsESemPonteiro(now)) return broad;
  const removed = Object.keys(beforeTests).filter(id => !(id in afterTests));
  // Cobertura assumida: `paths` da suite removida que a suite atual tambem declara cobrir.
  const inherited = id => removed.filter(old => pathsOverlap(beforeTests[old]?.paths || [], afterTests[id]?.paths || []));
  const reasons = new Map();
  // Suite AGREGADA (sem `paths`) nao e unidade de cobertura: ela so repete outras suites para execucao
  // manual de conjunto, e nao declara o que cobre. Mudar a definicao dela nao cria cobertura nova nem
  // remove a de ninguem, entao nao a torna exigida — exigir a agregada por isso e a prova cerimonial
  // que o pedido proibe. Ela continua disponivel e entra se uma entrega a citar explicitamente.
  // EXCECAO que a revisao independente provou necessaria: perder `paths` NAO e o mesmo que ser agregada.
  // Suite que mantem a chave no mapa e perde os `paths` deixa de ser citada por "arquivo afetado", e o
  // que ela cobria fica sem prova nenhuma (HEAD `beta:{paths:['src/b.mjs']}` -> worktree sem paths,
  // `src/b.mjs` alterado, entrega citando so `canary`: gate APROVAVA). `removalReason` nao pega, porque
  // ele so olha suites AUSENTES do mapa. So dispensa quando a cobertura foi ASSUMIDA por outra suite
  // (`pathsOverlap`): exigir toda suite que perdeu `paths` reintroduziria a exigencia cerimonial e
  // re-exigiria a agregada do projeto real, que perdeu os caminhos para as suites de area.
  const agregada = (id, fonte = afterTests) => !Array.isArray(fonte[id]?.paths) || !fonte[id].paths.length;
  const perdeuPaths = id => (id in beforeTests) && !agregada(id, beforeTests) && agregada(id)
    && !Object.entries(afterTests).some(([outro, entry]) => outro !== id
      && pathsOverlap(beforeTests[id]?.paths || [], entry?.paths || []));
  for (const id of Object.keys(afterTests)) {
    if (agregada(id) && (id in beforeTests) && !perdeuPaths(id)) continue;
    const fields = (id in beforeTests)
      ? SUITE_FIELDS.filter(field => JSON.stringify(beforeTests[id]?.[field]) !== JSON.stringify(afterTests[id]?.[field]))
      : null;
    const from = inherited(id);
    const why = [
      // Quem herda cobertura de uma suite removida carrega o que sumiu mesmo quando os proprios
      // `paths` nao mudaram: sem citar aqui, a cobertura removida ficaria sem prova nenhuma. Vem
      // PRIMEIRO porque e o fato dominante: a suite passou a responder por algo que saiu.
      from.length ? `suite removida: cobertura reaproveitada de ${from.join(', ')}` : null,
      fields === null ? 'suite nova sem execucao registrada' : fields.length ? `suite afetada: ${fields.join(', ')}` : null
    ].filter(Boolean);
    if (why.length) reasons.set(id, why.join('; '));
  }
  return { broad: false, reasons };
}

// A comparacao por SUITE so pode substituir a comparacao global quando a UNICA diferenca da
// configuracao esta dentro de `tests`: campo fora de `tests` (superficies ao vivo, mutacao, limite de
// linhas, pastas protegidas, idioma) muda o alcance de varios, e ai a comparacao global — mais
// estrita — continua valendo para toda prova. HEAD ilegivel ou ausente tambem cai no global, porque
// nao ha versao anterior com que comparar.
function suiteScoped(repo) {
  const before = headConfig(repo);
  const plain = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
  if (!plain(before)) return false;
  let now;
  try { now = JSON.parse(fs.readFileSync(path.join(repo, CONFIG_FILE), 'utf8')); } catch { return false; }
  if (!plain(now)) return false;
  const withoutTests = value => { const copy = { ...value }; delete copy.tests; return JSON.stringify(copy); };
  return withoutTests(before) === withoutTests(now);
}

export function requiredTests(book, config, changed) {
  const required = new Map();
  // Suite que SAIU da configuracao mas segue citada por entrega precisa continuar exigivel: e para ela
  // que existe a conferencia de `argv` contra o comando do HEAD (`declarado || doHead` em `checkTest`).
  // Filtrando so por `config.tests`, essa conferencia ficava inalcancavel — a entrega citava a suite e
  // o gate nao pedia prova dela. Continua valendo que um ID que nao existe em lugar nenhum vira recusa
  // em `checkTest`, entao aceitar o id aqui nao afrouxa nada: apenas da ao guarda a chance de falar.
  const cite = (id, reason) => { if (!required.has(id)) required.set(id, reason); };
  for (const delivery of book.deliveries) for (const id of delivery.tests || []) cite(id, `entrega ${delivery.id}`);
  const files = [...changed].sort();
  for (const [id, entry] of Object.entries(config.tests)) {
    if (entry.always) cite(id, 'sempre obrigatorio no projeto');
    if (Array.isArray(entry.paths) && files.some(f => matches(f, entry.paths))) cite(id, 'arquivo afetado');
  }
  for (const surface of config.liveSurfaces) {
    if (files.some(f => matches(f, surface.paths))) cite(surface.test, `superficie ${surface.id}`);
  }
  // Dependencia compartilhada e um `.workflows.json` fora da raiz (que nao e a configuracao que o
  // gate le) tem alcance desconhecido: cobertura ampla. O arquivo fora do diff nao muda nada.
  const configs = files.filter(f => /(^|\/)\.workflows\.json$/i.test(f));
  const root = configs.find(f => f.toLowerCase() === CONFIG_FILE);
  if (files.some(f => DEPENDENCY_FILE.test(f)) || configs.some(f => f !== root)) {
    for (const id of Object.keys(config.tests)) cite(id, 'configuracao global alterada');
  }
  // Suite removida da configuracao: recusa o fechamento nomeando o que sumiu (ver `configRemoval`).
  // Fica FORA de `if (root)` de proposito: `changedRanges` nao registra arquivo DELETADO, entao
  // `root` nunca existe justamente no caso em que a configuracao inteira sumiu.
  const removal = removalReason(book.repo, config, new Set(book.deliveries.flatMap(d => d.tests || [])));
  if (removal) fail(removal);
  if (root) {
    const impact = configChange(book.repo, config);
    // `impact.broad` significa alcance DESCONHECIDO (campo fora de `tests`, sem versao anterior em
    // HEAD, dependencia compartilhada): as suites seguem exigidas, porque nao da para saber a que a
    // prova corresponde. A proporcionalidade do pedido vem de OUTRO lugar: a suite agregada nao
    // declara `paths`, entao nao e citada por arquivo afetado e so entra se uma entrega a citar —
    // e a entrega cita as suites de AREA que provam o que ela entrega. Assim o fechamento deixa de
    // exigir a suite completa sem que uma mudanca ampla passe com prova estreita.
    for (const id of Object.keys(config.tests)) {
      if (impact.broad || impact.reasons.has(id)) cite(id, impact.reasons.get(id) || 'configuracao global alterada');
    }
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
  // Revisao por parte: uma revisao final ampla NAO substitui a revisao independente das partes
  // declaradas. Mudanca posterior invalida apenas a parte cujo snapshot envelheceu, e so ela.
  const parts = verifyParts(book, current, { changedFiles: [...changed] });
  if (parts.issues.length) fail(parts.issues[0]);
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
    // COMPATIBILIDADE (decisao registrada no livro): a prova passa a valer pela DEFINICAO da suite,
    // nao pelo arquivo inteiro, mas SO quando a unica diferenca da configuracao esta dentro de
    // `tests`. Registro antigo sem `suiteSha256` nunca vira aprovacao silenciosa: ele tem de bater
    // com o hash global — isto e, so passa se a configuracao inteira nao mudou desde a execucao.
    // Escolha conservadora de proposito: sem o campo novo nao da para saber a QUAL definicao aquela
    // prova corresponde, e inventar uma equivalencia aceitaria prova de uma suite que mudou.
    const globalFresh = green.configSha256 === config.sha256;
    const suiteScopedNow = suiteScoped(book.repo);
    const suiteHash = config.suiteSha256?.[id];
    if (suiteScopedNow && green.suiteSha256 && suiteHash) {
      if (green.suiteSha256 !== suiteHash) fail(`Teste ${id} ficou antigo: definicao da suite mudou`);
    } else if (!globalFresh) {
      fail(`Teste ${id} ficou antigo: conteudo/configuracao mudou`);
    }
    // Reuse the proof while the paths this test observes are untouched; unrelated edits do not invalidate it.
    const observed = observedPaths(book, id, config);
    if (observed) {
      // Toda entrada observada e resolvida contra os arquivos do ESCOPO com o MESMO `matches` que o
      // resto do gate usa: ele cobre arquivo concreto, diretorio (prefixo) e glob. Duas razoes:
      // (a) a prova so pode observar o que o livro declara — `observedPaths` tambem inclui caminhos
      // de `liveSurfaces`, e um deles fora do escopo nunca entra no snapshot, entao compara-lo
      // marcaria a prova como antiga para sempre; (b) resolver por forma (so chave exata ou so glob)
      // deixaria `watched` vazio para `paths: ['src']`, e uma frescura que nao compara nada aprova
      // mudanca real — pior que o defeito original. O requisito de execucao real da superficie
      // continua condicionado ao escopo, mais abaixo.
      const watched = new Set();
      for (const relative of Object.keys(current)) if (matches(relative, observed)) watched.add(relative);
      if (watched.size) {
        for (const relative of watched) {
          const file = scopePath(book, relative);
          const now = fs.existsSync(file) ? digest(fs.readFileSync(file)) : '<deleted>';
          if (!green.snapshot || !(relative in green.snapshot) || green.snapshot[relative] !== now) fail(`Teste ${id} ficou antigo: conteudo/configuracao mudou`);
        }
      } else if (!same(green.snapshot, current)) {
        // Nada do que o teste declara observar esta no escopo (por exemplo so caminhos de uma
        // `liveSurface` fora da tarefa): em vez de uma frescura que nao compara nada, cai na
        // comparacao conservadora do escopo inteiro — nunca aprovar por vacuidade.
        fail(`Teste ${id} ficou antigo: conteudo/configuracao mudou`);
      }
    } else if (!same(green.snapshot, current)) fail(`Teste ${id} ficou antigo: conteudo/configuracao mudou`);
    for (const kind of ['stdout', 'stderr']) {
      if (digest(fs.readFileSync(green[kind])) !== green[`${kind}Sha256`]) fail(`Registro do teste ${id} adulterado: ${kind}`);
    }
    // Comando exigido, em tres origens: suite declarada agora, suite que SAIU da configuracao mas
    // segue citada por entrega (conferida contra o comando que declarava no HEAD), e — nao existindo
    // em nenhuma das duas — ID FABRICADO no livro, que nao tem comando legitimo contra o que comparar.
    // Antes esse terceiro caso pulava a conferencia (`if (declared)`) e uma execucao de comando livre
    // aprovava; tambem nao era pego por `removalReason`, porque aquela funcao so olha suite do HEAD.
    const declarado = config.tests[id];
    const doHead = declarado ? undefined : headTests(book.repo)[id];
    // O ID so e "fabricado" se o projeto DECLARA suites: com configuracao presente, um id que nao
    // esta nela nem no HEAD nao tem comando legitimo. Projeto sem configuracao nenhuma continua no
    // caminho antigo (a entrega e a unica fonte), senao todo id citado viraria recusa.
    // `mutation` NUNCA vem de `tests`: isenta-lo so faz sentido quando `config.mutation` existe e
    // fornece o comando. Sem mutacao configurada, cita-lo e exatamente o ID fabricado que o guarda
    // existe para pegar — a isencao larga aprovava uma entrega provada por nada.
    if (!declarado && !doHead && (id !== 'mutation' || !config.mutation) && Object.keys(config.tests).length) {
      fail(`Teste ${id} nao existe na configuracao do projeto nem existia no HEAD: exigencia sem comando legitimo`);
    }
    const declared = declarado || doHead;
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
  // Cobertura por parte: toda parte declarada precisa da propria revisao APROVADA e fresca; a
  // revisao final nao pode substituir nenhuma delas. Uma parte afetada por mudanca posterior e a
  // unica que precisa ser revista de novo.
  const entries = partReviews(book);
  const unreviewed = parts.parts.filter(p => !entries.some(s => s.partId === p.id));
  if (unreviewed.length) fail(`Parte sem revisao independente: ${unreviewed.map(p => p.id).join(', ')}; uma revisao ampla nao substitui a revisao da parte`);
  // Mesmo predicado de frescura que o livro usa: arquivos identicos E exigencias atuais cobertas.
  // Duplicar a comparacao aqui deixaria o gate aceitar o que o livro recusa (e vice-versa).
  const staleParts = parts.parts.filter(p => !reviewFresh(entries.find(s => s.partId === p.id), p, current));
  if (staleParts.length) fail(`Revisao ausente/desatualizada/reprovada da parte: ${staleParts.map(p => p.id).join(', ')}; repita so a parte afetada`);
  // A prova de cada parte DECLARADA e conferida contra o hash gravado no registro, e identidade e
  // periodo sao REconstruidos do ARQUIVO: o registro e o indice, a prova e o documento. Sem isso,
  // trocar `reviewer` ou `startedAt` so no livro bastava para o gate aprovar o que o proprio livro
  // recusa registrar (prova do autor, periodo impossivel, final anterior as partes).
  // O laco percorre as partes declaradas, nao todos os registros: um reagrupamento legitimo deixa
  // registros orfaos, e a prova de uma parte retirada nao pode bloquear um fechamento valido.
  const declared = parts.parts.map(part => ({ part, entry: entries.find(s => s.partId === part.id) })).filter(d => d.entry);
  let latestPart = 0;
  for (const { part, entry } of declared) {
    if (!fs.existsSync(entry.evidence)) fail(`Arquivo de revisao da parte ${entry.partId} ausente: ${entry.evidence}`);
    if (digest(fs.readFileSync(entry.evidence)) !== entry.evidenceSha256) fail(`Arquivo de revisao da parte ${entry.partId} alterado`);
    const evidence = JSON.parse(fs.readFileSync(entry.evidence, 'utf8'));
    entry.reviewer = evidence.reviewer;
    entry.startedAt = evidence.startedAt;
    entry.finishedAt = evidence.finishedAt;
    // TODOS os campos que decidem o fechamento vem do DOCUMENTO: reconstruir so identidade e periodo
    // deixava `verdict`, `blockers`, `checkedRequirements`, `files` e `snapshot` virem do indice, e
    // entao editar o livro (REPROVADA -> APROVADA) fazia o gate aprovar uma parte que a prova
    // reprova. E a mesma conferencia campo a campo que a revisao final ja sofre.
    // `files` e comparado NORMALIZADO: o livro normaliza a lista ao registrar (dedupe, ordem e
    // separador), entao comparar o valor cru faria o gate recusar uma prova que o proprio livro
    // aceitou — falso positivo de recusa, do mesmo tipo que a comparacao de data por texto causou.
    const fields = ['reviewer', 'verdict', 'blockers', 'checkedRequirements'];
    for (const field of fields) {
      if (JSON.stringify(entry[field]) !== JSON.stringify(evidence[field])) {
        fail(`Registro da revisao da parte ${entry.partId} diverge da prova: ${field}`);
      }
    }
    if (JSON.stringify(entry.files) !== JSON.stringify(normalizeFiles(evidence.files))) {
      fail(`Registro da revisao da parte ${entry.partId} diverge da prova: files`);
    }
    for (const relative of part.files) {
      if (entry.snapshot?.[relative] !== evidence.snapshot?.[relative]) {
        fail(`Registro da revisao da parte ${entry.partId} diverge da prova: snapshot`);
      }
    }
    if (!evidence.reviewer || evidence.reviewer === book.author) fail(`Revisor da parte ${entry.partId} nao pode ser o autor`);
    // Periodo ausente ou invalido na prova de parte nao pode virar "conferencia pulada": o livro
    // recusa registrar essa prova, entao o gate tambem recusa.
    const started = Date.parse(evidence.startedAt), finished = Date.parse(evidence.finishedAt);
    if (!Number.isFinite(started) || !Number.isFinite(finished)) fail(`Revisao da parte ${entry.partId} exige startedAt e finishedAt ISO`);
    latestPart = Math.max(latestPart, finished);
  }
  // Identidade do revisor final tambem vem do DOCUMENTO dele, nao do indice.
  if (!fs.existsSync(review.evidence)) fail(`Arquivo da revisao final ausente: ${review.evidence}`);
  if (digest(fs.readFileSync(review.evidence)) !== review.evidenceSha256) fail('Arquivo de revisao alterado');
  const finalEvidence = JSON.parse(fs.readFileSync(review.evidence, 'utf8'));
  // As checagens abaixo leem `review` (o indice do livro), entao o indice tem de bater com o
  // documento: sem esta conferencia, editar SO o livro mudaria `connections`, cobertura ou
  // impeditivos sem tocar na prova — o mesmo furo que a reconstrucao acima fecha para identidade,
  // periodo e `reviewer`.
  // Campo de tempo compara por INSTANTE, nao por texto: o livro normaliza `startedAt`/`finishedAt`
  // para ISO canonico ao registrar e a prova guarda o token como o revisor escreveu, entao comparar
  // string recusaria um fechamento legitimo so por diferenca de formato (`...Z` vs `....000Z`).
  for (const field of ['reviewer', 'verdict', 'blockers', 'checkedRequirements', 'connections', 'checkedControls']) {
    if (JSON.stringify(review[field]) !== JSON.stringify(finalEvidence[field])) {
      fail(`Registro da revisao final diverge da prova: ${field}`);
    }
  }
  for (const field of ['startedAt', 'finishedAt']) {
    if (Date.parse(review[field]) !== Date.parse(finalEvidence[field]) || !Number.isFinite(Date.parse(finalEvidence[field]))) {
      fail(`Registro da revisao final diverge da prova: ${field}`);
    }
  }
  if (!finalEvidence.reviewer || finalEvidence.reviewer === book.author) fail('Revisao independente APROVADA pendente');
  const authors = new Set(declared.map(d => d.entry.reviewer));
  if (authors.has(finalEvidence.reviewer)) fail(`Revisor final precisa ser distinto do revisor de parte: ${finalEvidence.reviewer}`);
  const finalStart = Date.parse(finalEvidence.startedAt);
  if (!Number.isFinite(finalStart)) fail('Revisao final exige startedAt e finishedAt ISO (inicio e fim do revisor)');
  if (latestPart && finalStart < latestPart) {
    fail('Revisao final comecou antes de a ultima parte terminar: as ligacoes nao foram conferidas');
  }
  if (parts.parts.length > 1 && !review.connections?.length) fail('Revisao final nao conferiu as ligacoes entre as partes (connections)');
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
    parts: parts.parts.map(p => ({ id: p.id, files: p.files, reviewer: entries.find(s => s.partId === p.id)?.reviewer })),
    testsRequired: [...required.keys()], testsRequiredReasons: Object.fromEntries(required), testsSkipped: skippedTests,
    mutation: !config.mutation ? 'pulado' : diff.trim() ? 'executado' : 'nao-aplicavel', preflight: Boolean(options.preflight) };
}
cli(() => {
  if (!process.argv[1]?.endsWith('wf-gate.mjs')) return;
  console.log(JSON.stringify(check(args()), null, 2));
});
