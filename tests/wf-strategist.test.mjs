// ESTRATEGISTA-TESTS: contrato do papel de estrategista e da escolha de modelo com fallback.
//
// O modulo sob teste e a fonte unica da decisao "qual modelo tentar agora e por que o anterior
// falhou". A ordem de preferencia (Argon High -> Sonnet High -> modelo principal da conversa) foi
// decidida pelo dono da tarefa e os identificadores foram CONFIRMADOS no catalogo do host (provider
// `agy`). Eles vivem num unico ponto, `defaultPreference`, e o texto de `delegation.md` publica a
// mesma rota: E10 confere os dois lados de proposito, para contrato e codigo nao divergirem.
//
// O que cada teste trava:
//   E1: a ordem e respeitada e o indisponivel fica marcado, sem sair da lista;
//   E2: tentar o candidato 2 antes do 1 NAO promove o 2 (falha se a ordem for ignorada);
//   E3: o primeiro `ok` vence e as falhas anteriores viram fallback com motivo;
//   E4: todas as tentativas falhando devolvem exhausted com chosen null;
//   E5: nenhum id tentado se repete, nem quando o proprio historico o repete;
//   E6: nextCandidate devolve o proximo e null quando todos foram tentados;
//   E7: o brief tem as cinco secoes, na ordem, sem preambulo, em ascii e com no maximo 3 linhas;
//   E8: o brief recusa entrada sem goal ou route, com erro claro;
//   E9: a CLI real (plan/next) imprime JSON parseavel e falha com mensagem clara;
//   E10: a preferencia tem exatamente os tres candidatos na ordem Argon -> Sonnet -> modelo do host,
//        com os ids reais do provider `agy` e o padrao do host nulo, e o texto publica essa rota.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { repoRoot, scripts, fixture, write } from './wf-helpers.mjs';
import { defaultPreference, orderCandidates, chooseModel, nextCandidate, strategistBrief }
  from '../.agents/skills/workflows/scripts/wf-strategist.mjs';

const IDS = ['argon-high', 'sonnet-high', 'host-default'];
const idsOf = list => list.map(item => item.id);
// A CLI roda DE VERDADE, em outro processo, com a mesma resolucao de scripts das outras suites.
const runCli = (...argv) => spawnSync(process.execPath, [path.join(scripts, 'wf-strategist.mjs'), ...argv],
  { encoding: 'utf8', timeout: 25000, windowsHide: true });

test('E1: a ordem de preferencia e respeitada e o indisponivel fica marcado, sem sair da lista', () => {
  const order = orderCandidates();
  assert.deepEqual(idsOf(order), IDS, 'a ordem devolvida e exatamente a ordem de preferencia');
  assert.equal(order.length, 3, 'nenhum candidato e removido nem inventado');
  assert.deepEqual(order.map(candidate => candidate.skipped), [false, false, false], 'sem disponibilidade informada nada e marcado como pulado');
  assert.deepEqual(order.map(candidate => candidate.why), [null, null, null], 'sem indisponibilidade conhecida nao ha motivo a registrar');
  // O ultimo e o modelo principal da conversa: provider/model nulos significam o padrao do host.
  assert.equal(order.at(-1).id, 'host-default');
  assert.equal(order.at(-1).provider, null);
  assert.equal(order.at(-1).model, null);
  assert.equal(order.at(-1).reasoningEffort, null);

  const marked = orderCandidates(defaultPreference, { available: { 'argon-high': false } });
  assert.deepEqual(idsOf(marked), IDS, 'candidato indisponivel continua na lista, na mesma posicao');
  assert.equal(marked[0].skipped, true);
  assert.match(marked[0].why, /indisponivel/, 'o motivo da indisponibilidade fica registrado');
  assert.deepEqual(marked.slice(1).map(candidate => candidate.skipped), [false, false]);
  // `true` e desconhecido nao marcam nada: so `false` explica uma recusa.
  assert.deepEqual(orderCandidates(defaultPreference, { available: { 'sonnet-high': true } }).map(candidate => candidate.skipped),
    [false, false, false]);

  // Quem se sabe indisponivel nao e escolhido, mas entra no registro com o motivo.
  const plan = chooseModel(defaultPreference, [], { available: { 'argon-high': false } });
  assert.equal(plan.chosen.id, 'sonnet-high', 'o indisponivel conhecido cede lugar ao proximo da ordem');
  assert.deepEqual(plan.fallbacks.map(fallback => fallback.id), ['argon-high']);
  assert.match(plan.fallbacks[0].reason, /indisponivel/);
  assert.equal(plan.exhausted, false);
});

test('E2: tentar o candidato 2 antes do 1 nao promove o 2: a ordem devolvida comeca no 1', () => {
  // Historico fora da ordem de proposito. Se a implementacao escolhesse "o proximo depois do ultimo
  // tentado", ordenasse pelo historico, ou pulasse o primeiro por ele nao ter sido tentado ainda,
  // o escolhido seria o 3 (host-default) -- e nao o 1.
  const attempts = [{ id: 'sonnet-high', status: 'failed', reason: 'sem cota no plano' }];
  const plan = chooseModel(defaultPreference, attempts);
  assert.equal(plan.chosen.id, 'argon-high', 'a escolha e o primeiro da preferencia ainda nao tentado');
  assert.equal(idsOf(orderCandidates())[0], 'argon-high', 'a ordem comeca no candidato 1');
  assert.deepEqual(plan.fallbacks, [{ id: 'sonnet-high', reason: 'sem cota no plano' }], 'a falha do 2 fica registrada com o motivo');
  assert.equal(plan.exhausted, false);
  assert.ok(!attempts.some(attempt => attempt.id === plan.chosen.id), 'o escolhido nunca e um id ja tentado');

  // A ordem vem DA LISTA recebida, nao de nomes fixos no codigo: uma preferencia trocada inverte a escolha.
  const custom = [{ id: 'a', provider: 'p', model: 'm1' }, { id: 'b', provider: 'p', model: 'm2' }];
  assert.equal(chooseModel(custom, [{ id: 'b', status: 'failed', reason: 'x' }]).chosen.id, 'a');
  assert.equal(chooseModel(custom, []).chosen.id, 'a');
});

test('E3: o primeiro ok vence e as falhas anteriores viram fallback com motivo', () => {
  const plan = chooseModel(defaultPreference, [
    { id: 'argon-high', status: 'failed', reason: 'sem cota' },
    { id: 'sonnet-high', status: 'ok' }
  ]);
  assert.equal(plan.chosen.id, 'sonnet-high', 'a tentativa ok e a escolhida');
  // IDs confirmados no catalogo do host (provider `agy`): o teste pina a ROTA real, nao so a ordem.
  // Trocar de host exige trocar `defaultPreference` e esta assercao juntos, de proposito.
  assert.deepEqual([plan.chosen.provider, plan.chosen.model], ['agy', 'claude-sonnet-5-5-high'],
    'a segunda preferencia e o Sonnet 5.5 High pelo Anti-Gravity');
  assert.deepEqual(plan.fallbacks, [{ id: 'argon-high', reason: 'sem cota' }], 'o fallback descreve a falha anterior com o motivo');
  assert.equal(plan.exhausted, false);

  // Duas falhas antes do ok ficam na ordem em que aconteceram.
  const two = chooseModel(defaultPreference, [
    { id: 'argon-high', status: 'failed', reason: 'sem cota' },
    { id: 'sonnet-high', status: 'failed', reason: 'prazo estourado' },
    { id: 'host-default', status: 'ok' }
  ]);
  assert.equal(two.chosen.id, 'host-default');
  assert.deepEqual(two.fallbacks, [{ id: 'argon-high', reason: 'sem cota' }, { id: 'sonnet-high', reason: 'prazo estourado' }]);

  // Falha sem motivo registrado nao vira motivo vazio.
  const blank = chooseModel(defaultPreference, [{ id: 'argon-high', status: 'failed' }]);
  assert.match(blank.fallbacks[0].reason, /motivo/, 'a falta de motivo e declarada, nao silenciada');
  assert.equal(blank.chosen.id, 'sonnet-high');
});

test('E4: todas as tentativas falhando devolvem exhausted true, chosen null e cada falha no registro', () => {
  const attempts = [
    { id: 'argon-high', status: 'failed', reason: 'sem cota' },
    { id: 'sonnet-high', status: 'failed', reason: 'indisponivel no host' },
    { id: 'host-default', status: 'failed', reason: 'contexto grande demais' }
  ];
  const plan = chooseModel(defaultPreference, attempts);
  assert.equal(plan.chosen, null, 'sem candidato restante nao ha escolha');
  assert.equal(plan.exhausted, true, 'o fim das tentativas e declarado, nao devolvido como nova tentativa');
  assert.deepEqual(plan.fallbacks, attempts.map(attempt => ({ id: attempt.id, reason: attempt.reason })),
    'cada falha e descrita com o seu motivo');
});

test('E5: nenhum candidato tentado se repete, nem quando o historico o repete', () => {
  const okAfterFailed = chooseModel(defaultPreference, [
    { id: 'argon-high', status: 'failed', reason: 'sem cota' },
    { id: 'sonnet-high', status: 'ok' }
  ]);
  assert.equal(okAfterFailed.chosen.id, 'sonnet-high');
  assert.equal(okAfterFailed.fallbacks.length, 1, 'so a falha anterior entra no fallback');
  assert.ok(!okAfterFailed.fallbacks.some(fallback => fallback.id === okAfterFailed.chosen.id),
    'o escolhido nunca aparece no proprio fallback');

  const twice = chooseModel(defaultPreference, [
    { id: 'argon-high', status: 'failed', reason: 'sem cota' },
    { id: 'argon-high', status: 'failed', reason: 'sem cota de novo' }
  ]);
  assert.deepEqual(twice.fallbacks.map(fallback => fallback.id), ['argon-high'], 'id repetido no historico nao duplica o registro');
  assert.equal(twice.chosen.id, 'sonnet-high', 'um id ja tentado nunca e escolhido de novo');

  const later = chooseModel(defaultPreference, [{ id: 'host-default', status: 'failed', reason: 'sem cota' }]);
  assert.equal(later.chosen.id, 'argon-high', 'o escolhido e o proximo da ordem, nunca o ultimo tentado');
});

test('E6: nextCandidate devolve o proximo nao tentado e null quando todos foram tentados', () => {
  assert.equal(nextCandidate().id, 'argon-high', 'sem tentativa nenhuma, o proximo e o primeiro da ordem');
  assert.equal(nextCandidate(defaultPreference, ['argon-high']).id, 'sonnet-high', 'aceita historico de ids');
  assert.equal(nextCandidate(defaultPreference, [{ id: 'argon-high' }, { id: 'sonnet-high' }]).id, 'host-default', 'aceita historico de tentativas');
  assert.equal(nextCandidate(defaultPreference, IDS), null, 'acabaram os candidatos: null, e nao repeticao');
  assert.equal(nextCandidate(defaultPreference, [...IDS, 'id-de-fora']), null, 'id de fora do catalogo nao ressuscita candidato');
  // A ordem vem da preferencia, nao do historico.
  assert.equal(nextCandidate([{ id: 'x' }, { id: 'y' }], ['y']).id, 'x');
});

test('E7: o brief tem as cinco secoes exatas, nesta ordem, sem preambulo e em ascii', () => {
  const brief = strategistBrief({
    goal: 'entregar o papel de estrategista',
    reading: 'o pedido tambem exige a regra de escolha de modelo',
    route: 'implementar a decisao pura e prova-la por teste',
    fronts: ['logica de escolha', 'formato do brief'],
    risks: 'ids de modelo ainda nao confirmados',
    proofs: 'node --test tests/wf-strategist.test.mjs'
  });
  const headings = [...brief.matchAll(/^[A-Z ]+$/gm)].map(match => match[0]);
  assert.deepEqual(headings, ['OBJETIVO PROVAVEL', 'ROTA MAIS DIRETA', 'FRENTES EM PARALELO', 'RISCOS DECISIVOS', 'PROVAS NECESSARIAS'],
    'as cinco secoes aparecem exatamente nesta ordem');
  assert.equal(brief.split('\n')[0], 'OBJETIVO PROVAVEL', 'nada de preambulo antes da primeira secao');
  assert.doesNotMatch(brief, /[^\x00-\x7F]/, 'o texto do brief e portugues sem acento');
  assert.match(brief, /entregar o papel de estrategista/, 'o objetivo literal aparece');
  assert.match(brief, /o pedido tambem exige a regra de escolha de modelo/, 'a leitura inferida entra no objetivo provavel');

  const blocks = brief.split('\n\n');
  assert.equal(blocks.length, 5, 'cinco blocos, um por secao');
  for (const block of blocks) {
    const lines = block.split('\n');
    assert.ok(lines.length >= 2 && lines.length <= 4, `secao "${lines[0]}" com ${lines.length - 1} linha(s) de conteudo`);
  }
  // O corte de tres linhas e visivel, em vez de silencioso.
  const long = strategistBrief({ goal: 'g', route: 'r', fronts: ['a', 'b', 'c', 'd', 'e'] });
  const fronts = long.split('\n\n')[2].split('\n');
  assert.equal(fronts.length, 4, 'titulo + no maximo 3 linhas');
  assert.match(fronts.at(-1), /e mais 3 itens/);
});

test('E8: o brief recusa entrada sem goal ou route, com erro claro, e mantem as cinco secoes', () => {
  assert.throws(() => strategistBrief({ goal: 'g' }), /route/, 'sem route o erro nomeia o campo que falta');
  assert.throws(() => strategistBrief({ route: 'r' }), /goal/, 'sem goal o erro nomeia o campo que falta');
  assert.throws(() => strategistBrief({ goal: '   ', route: 'r' }), /goal/, 'goal vazio nao vale como objetivo');
  assert.throws(() => strategistBrief({}), /goal e route/, 'sem os dois, os dois sao nomeados');
  assert.throws(() => strategistBrief(), /brief/i, 'entrada ausente e recusada');
  assert.throws(() => strategistBrief([]), /brief/i, 'lista nao e um brief');
  assert.throws(() => strategistBrief({ goal: 'g', route: { texto: 'r' } }), /route/, 'item que nao e texto e recusado');
  // Secoes nao obrigatorias ficam marcadas, nunca ausentes: o formato tem cinco secoes fixas.
  const brief = strategistBrief({ goal: 'g', route: 'r' });
  assert.equal(brief.split('\n\n').length, 5);
  assert.match(brief, /nao informado/);
});

test('E9: a CLI roda de verdade e imprime JSON parseavel; erro sai com mensagem clara', () => {
  const f = fixture();
  const attemptsFile = path.join(f.root, 'attempts.json');
  write(attemptsFile, [{ id: 'argon-high', status: 'failed', reason: 'sem cota' }, { id: 'sonnet-high', status: 'ok' }]);

  const plan = runCli('plan', '--attempts', attemptsFile);
  assert.equal(plan.status, 0, plan.stderr);
  const parsed = JSON.parse(plan.stdout);
  assert.deepEqual(parsed.order.map(candidate => candidate.id), IDS, 'a CLI imprime a ordem completa');
  assert.equal(parsed.chosen.id, 'sonnet-high');
  assert.deepEqual(parsed.fallbacks, [{ id: 'argon-high', reason: 'sem cota' }], 'o fallback chega parseavel na CLI');
  assert.equal(parsed.exhausted, false);

  // Sem --attempts, `plan` responde qual tentar primeiro.
  const first = JSON.parse(runCli('plan').stdout);
  assert.equal(first.chosen.id, 'argon-high');
  assert.deepEqual(first.fallbacks, []);
  assert.equal(first.exhausted, false);

  const next = runCli('next', '--attempts', attemptsFile);
  assert.equal(next.status, 0, next.stderr);
  assert.equal(JSON.parse(next.stdout).id, 'host-default', 'o proximo e o que sobrou na ordem');

  // A lista de preferencia e o ponto substituivel: um arquivo troca a ordem inteira.
  const custom = path.join(f.root, 'preference.json');
  write(custom, [{ id: 'alfa', provider: 'p', model: 'm1', reasoningEffort: 'high' }, { id: 'beta', provider: null, model: null }]);
  const swapped = JSON.parse(runCli('plan', '--preference', custom).stdout);
  assert.deepEqual(swapped.order.map(candidate => candidate.id), ['alfa', 'beta'], 'a ordem vem do arquivo, nao do codigo');
  assert.equal(swapped.chosen.id, 'alfa');

  // Todas as falhas: `plan` fecha com exhausted e chosen null.
  const allFail = path.join(f.root, 'all.json');
  write(allFail, IDS.map(id => ({ id, status: 'failed', reason: 'sem cota' })));
  const exhausted = JSON.parse(runCli('plan', '--attempts', allFail).stdout);
  assert.equal(exhausted.chosen, null);
  assert.equal(exhausted.exhausted, true);
  assert.equal(exhausted.fallbacks.length, 3);

  // Falhas claras, sem silencio: arquivo ausente, JSON quebrado, acao desconhecida e `next` sem historico.
  for (const bad of [runCli('plan', '--attempts', path.join(f.root, 'nao-existe.json')),
    runCli('plan', '--attempts', path.join(f.root, 'quebrado.json'))]) {
    assert.notEqual(bad.status, 0, 'entrada invalida nao pode passar como sucesso');
    assert.match(bad.stderr, /--attempts/);
    assert.match(bad.stderr, /invalido/);
  }
  write(path.join(f.root, 'quebrado.json'), '{ isso nao e json }');
  const broken = runCli('plan', '--attempts', path.join(f.root, 'quebrado.json'));
  assert.notEqual(broken.status, 0);
  assert.match(broken.stderr, /invalido/);

  const noAttempts = runCli('next');
  assert.notEqual(noAttempts.status, 0);
  assert.match(noAttempts.stderr, /--attempts/);
  const unknown = runCli('voar');
  assert.notEqual(unknown.status, 0);
  assert.match(unknown.stderr, /Acao desconhecida/);
});

// E10 trava o CONTEUDO da rota publicada, nao so o comportamento derivado dela: sem isto, trocar os
// identificadores reais por placeholders, inverter Argon/Sonnet ou devolver o provider errado
// manteria E1-E9 verdes, porque eles afirmam ordem, marcacao, motivo e formato -- nunca a rota.
// O texto de `delegation.md` publica a mesma rota; os dois lados sao conferidos juntos de proposito,
// para contrato e codigo nao divergirem em silencio.
test('E10: a preferencia tem Argon, Sonnet e o modelo do host, nesta ordem, com os ids reais do provider agy', () => {
  assert.equal(defaultPreference.length, 3, 'exatamente tres candidatos: Argon, Sonnet e o modelo principal da conversa');
  assert.deepEqual(defaultPreference.map(candidate => candidate.id), IDS, 'a ordem e Argon -> Sonnet -> modelo do host');
  assert.deepEqual(defaultPreference.map(candidate => [candidate.provider, candidate.model]), [
    ['agy', 'gemini-4-argon-high'],
    ['agy', 'claude-sonnet-5-5-high'],
    [null, null]
  ], 'os dois primeiros sao o Anti-Gravity (provider agy) com os identificadores reais; o terceiro e o padrao do host');
  assert.deepEqual(defaultPreference.map(candidate => candidate.reasoningEffort), ['high', 'high', null],
    'o esforco high e do Argon e do Sonnet, e o modelo do host nao fixa esforco');
  // O sufixo `-high` faz parte do identificador: o esforco e declarado ao lado, nunca colado ao nome.
  assert.deepEqual(defaultPreference.slice(0, 2).map(candidate => candidate.model.endsWith('-high')), [true, true]);
  // Sem argumento, decisao e iterador usam a MESMA `defaultPreference`: e o ponto unico declarado no
  // texto. Um host diferente nao muda o codigo -- muda a preferencia recebida.
  assert.deepEqual([chooseModel().chosen.provider, chooseModel().chosen.model], ['agy', 'gemini-4-argon-high'],
    'sem preferencia explicita a rota vem de defaultPreference');
  assert.equal(nextCandidate().model, 'gemini-4-argon-high', 'o iterador comeca no primeiro da mesma preferencia');
  assert.deepEqual(idsOf(orderCandidates([{ id: 'outro-host', provider: 'outro', model: 'm' }])), ['outro-host'],
    'trocar de host e trocar a preferencia, sem tocar no resto do modulo');

  // Lado do TEXTO: `delegation.md` publica a MESMA rota e nomeia o ponto unico dos identificadores.
  const delegation = fs.readFileSync(path.join(repoRoot, '.agents/skills/workflows/references/delegation.md'), 'utf8');
  const at = model => delegation.indexOf(model);
  assert.ok(at('gemini-4-argon-high') > 0 && at('claude-sonnet-5-5-high') > 0,
    'o contrato publica os dois identificadores reais do Anti-Gravity');
  assert.ok(at('gemini-4-argon-high') < at('claude-sonnet-5-5-high'),
    'no contrato o Argon vem antes do Sonnet, como na preferencia');
  // Cada identificador precisa estar associado ao provider na declaracao MAIS PROXIMA dele: uma
  // unica ocorrencia correta de `agy` no texto nao pode cobrir o candidato cujo provider foi trocado.
  for (const model of ['gemini-4-argon-high', 'claude-sonnet-5-5-high']) {
    const before = delegation.slice(0, at(model));
    assert.match(before.slice(before.lastIndexOf('provider `')), /^provider `agy`/,
      `o contrato associa ${model} ao provider agy`);
  }
  assert.match(delegation, /defaultPreference/, 'o contrato nomeia o ponto unico onde os identificadores vivem');
  // O revisor usa a mesma ordem e aponta a fonte, sem duplicar o procedimento inteiro.
  const review = fs.readFileSync(path.join(repoRoot, '.agents/skills/workflows/references/review.md'), 'utf8');
  assert.match(review, /mesma ordem de modelos/i, 'review.md liga o revisor a mesma ordem de modelos');
  assert.match(review, /delegation\.md/, 'review.md aponta a fonte da ordem');
});
