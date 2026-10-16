// Estrategista: escolha de modelo com fallback e o formato da resposta curta.
//
// PORQUE ESTE ARQUIVO EXISTE: a ordem de preferencia (1. Gemini 4 Argon High; 2. Sonnet 5.5 High;
// 3. o modelo principal da conversa) foi decidida pelo dono da tarefa, mas os identificadores reais
// de provider/modelo do catalogo do host AINDA nao estao confirmados. Por isso a lista concreta vive
// em um unico ponto substituivel -- `defaultPreference` -- e toda a decisao (ordem, fallback, fim
// das tentativas) e derivada dela. Nenhum id de modelo e inventado aqui.
//
// LIMITES DE DESENHO (o porque das escolhas):
//   - decisao PURA: nenhuma funcao exportada faz rede, le credencial, executa modelo, le ou escreve
//     arquivo, nem guarda estado global mutavel. A CLI e a unica parte que le arquivo, e so os JSON
//     que o dono da tarefa aponta por caminho;
//   - um candidato indisponivel NUNCA sai da lista: fica marcado com o motivo, porque o registro do
//     "porque" e o que impede a mesma tentativa de se repetir sem fim;
//   - a ordem de preferencia e lei: tentar o segundo antes do primeiro nao promove o segundo, e uma
//     tentativa `ok` encerra a escolha na hora.

import { args, cli, fail, need, readJson } from './state.mjs';

// Candidatos na ordem de preferencia decidida pelo dono da tarefa.
//
// DECISAO (2026-10-16): o MODELO PRINCIPAL DA CONVERSA e o padrao -- DeepSeek V4.1 Flash com
// esforco max. O Anti-Gravity (`agy`) entra como FALLBACK, nesta ordem: Gemini 4 Argon High e
// depois Sonnet 5.5 High. Antes desta data a lista comecava pelo `agy`; a inversao preserva a
// capacidade (nenhum candidato foi removido) e muda apenas qual deles e tentado primeiro.
//
// `provider`/`model` CONFIRMADOS no catalogo do host instalado (2026-10-15): o provider do
// Anti-Gravity chama-se `agy`, e os identificadores reais sao `gemini-4-argon-high` e
// `claude-sonnet-5-5-high` — o sufixo `-high` faz parte do ID, nao e parametro de esforco (o
// esforco `high` tambem existe, como `reasoningEffort`/`thinkingLevel`, e por isso aparece
// separado). Trocar de host e trocar ESTE ponto; o resto do modulo e derivado dele.
export const defaultPreference = Object.freeze([
  Object.freeze({
    id: 'host-default',
    provider: null,
    model: null,
    reasoningEffort: null,
    note: 'Modelo principal da conversa (DeepSeek V4.1 Flash Max); provider/model nulos significam usar o padrao do host. PRIMEIRA preferencia desde 2026-10-16.'
  }),
  Object.freeze({
    id: 'argon-high',
    provider: 'agy',
    model: 'gemini-4-argon-high',
    reasoningEffort: 'high',
    note: 'Fallback 1: Gemini 4 Argon High pelo Anti-Gravity.'
  }),
  Object.freeze({
    id: 'sonnet-high',
    provider: 'agy',
    model: 'claude-sonnet-5-5-high',
    reasoningEffort: 'high',
    note: 'Fallback 2: Sonnet 5.5 High pelo Anti-Gravity.'
  })
]);

const UNAVAILABLE = 'indisponivel no host segundo a disponibilidade informada';
const NO_REASON = 'falhou sem motivo registrado';
export const briefSections = Object.freeze(['OBJETIVO PROVAVEL', 'ROTA MAIS DIRETA', 'FRENTES EM PARALELO',
  'RISCOS DECISIVOS', 'PROVAS NECESSARIAS']);
const MAX_LINES = 3;

const isPlainObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

// Id vazio ou repetido tornaria a marcacao e o registro ambiguos: dois candidatos com o mesmo id
// nunca poderiam ser distinguidos no fallback.
function validatePreference(preference) {
  if (!Array.isArray(preference) || !preference.length) fail('Preferencia vazia: informe uma lista de candidatos { id, provider, model }');
  const ids = new Set();
  for (const [index, candidate] of preference.entries()) {
    if (!isPlainObject(candidate)) fail(`Candidato invalido na posicao ${index}: use um objeto { id, provider, model }`);
    const id = typeof candidate.id === 'string' ? candidate.id.trim() : '';
    if (!id) fail(`Candidato sem id na posicao ${index}`);
    if (ids.has(id)) fail(`Candidato repetido na preferencia: ${id}`);
    ids.add(id);
  }
  return preference;
}

// `available` ausente = disponibilidade DESCONHECIDA: nao se marca nem se descarta nada, porque
// "nao sei" nao e "nao tem". So `false` explica uma recusa.
function availability(value) {
  if (value === undefined || value === null) return {};
  if (!isPlainObject(value)) fail('Disponibilidade precisa ser um objeto { "<id>": true|false }');
  const out = {};
  for (const [id, state] of Object.entries(value)) {
    if (typeof state !== 'boolean') fail(`Disponibilidade de ${id} precisa ser true ou false`);
    out[id] = state;
  }
  return out;
}

function copyOf(candidate) {
  return {
    id: candidate.id,
    provider: candidate.provider ?? null,
    model: candidate.model ?? null,
    reasoningEffort: candidate.reasoningEffort ?? null,
    note: candidate.note ?? null
  };
}

export function orderCandidates(preference = defaultPreference, { available } = {}) {
  const list = validatePreference(preference);
  const states = availability(available);
  // A lista e o registro da decisao, nao o conjunto do que sobrou: por isso o indisponivel continua
  // na posicao dele, apenas marcado.
  return list.map(candidate => {
    const skipped = states[candidate.id] === false;
    return { ...copyOf(candidate), skipped, why: skipped ? UNAVAILABLE : null };
  });
}

const reasonText = value => (typeof value === 'string' && value.trim() ? value.trim() : '');

// Historico de tentativas: id + desfecho. O id repetido e ignorado depois da primeira ocorrencia,
// porque "nunca repetir um id tentado" comeca na leitura do proprio historico.
function normalizeAttempts(attempts) {
  if (attempts === undefined || attempts === null) return [];
  if (!Array.isArray(attempts)) fail('Tentativas precisam ser uma lista [{ id, status, reason }]');
  const out = [];
  const seen = new Set();
  for (const [index, attempt] of attempts.entries()) {
    if (!isPlainObject(attempt)) fail(`Tentativa invalida na posicao ${index}: use { id, status, reason }`);
    const id = typeof attempt.id === 'string' ? attempt.id.trim() : '';
    if (!id) fail(`Tentativa sem id na posicao ${index}`);
    if (attempt.status !== 'ok' && attempt.status !== 'failed') {
      fail(`Tentativa ${id} com status invalido: ${attempt.status} (use ok ou failed)`);
    }
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ id, status: attempt.status, reason: attempt.status === 'failed' ? (reasonText(attempt.reason) || NO_REASON) : null });
  }
  return out;
}

// Uma tentativa `ok` vence na hora. Se o id bem-sucedido nao esta na preferencia (escolha manual do
// dono da tarefa), ele ainda e o escolhido: o host ja respondeu, e isso vale mais que a lista.
function pick(list, id) {
  const found = list.find(candidate => candidate.id === id);
  return found ? copyOf(found) : { id, provider: null, model: null, reasoningEffort: null,
    note: 'tentativa ok registrada fora da lista de preferencia' };
}

// Coracao da decisao. Pura: so olha a preferencia, o historico e a disponibilidade informada.
export function chooseModel(preference = defaultPreference, attempts = [], options = {}) {
  const list = validatePreference(preference);
  const states = availability(isPlainObject(options) ? options.available : undefined);
  const history = normalizeAttempts(attempts);
  const tried = new Set(history.map(attempt => attempt.id));
  const fallbacks = [];
  const registered = new Set();
  const register = (id, reason) => {
    if (registered.has(id)) return;
    registered.add(id);
    fallbacks.push({ id, reason });
  };
  // Falhas primeiro, na ordem em que aconteceram: fallback e historico, nao preferencia.
  for (const attempt of history) if (attempt.status === 'failed') register(attempt.id, attempt.reason);
  // Indisponivel conhecido tambem entra no registro: e o motivo pelo qual ele nao foi escolhido.
  for (const candidate of list) if (states[candidate.id] === false) register(candidate.id, UNAVAILABLE);

  const won = history.find(attempt => attempt.status === 'ok');
  if (won) return { chosen: pick(list, won.id), fallbacks, exhausted: false };
  // Proximo elegivel: o primeiro da ordem ainda nao tentado e que nao se sabe indisponivel.
  const next = list.find(candidate => !tried.has(candidate.id) && states[candidate.id] !== false);
  return next ? { chosen: copyOf(next), fallbacks, exhausted: false } : { chosen: null, fallbacks, exhausted: true };
}

function attemptedIds(attempted) {
  if (attempted === undefined || attempted === null) return [];
  if (!Array.isArray(attempted)) fail('Tentativas precisam ser uma lista de ids ou de { id, status }');
  return attempted.map((entry, index) => {
    const id = typeof entry === 'string' ? entry.trim() : (isPlainObject(entry) && typeof entry.id === 'string' ? entry.id.trim() : '');
    if (!id) fail(`Tentativa sem id na posicao ${index}`);
    return id;
  });
}

// Iterador da proxima tentativa depois de uma falha. Devolve `null` quando acabou -- e esse null que
// manda PARAR, em vez de repetir um candidato ja usado.
export function nextCandidate(preference = defaultPreference, attempted = []) {
  const list = validatePreference(preference);
  const tried = new Set(attemptedIds(attempted));
  const next = list.find(candidate => !tried.has(candidate.id));
  return next ? copyOf(next) : null;
}

function briefLines(value, field) {
  if (value === undefined || value === null) return [];
  const items = Array.isArray(value) ? value : [value];
  return items.map(item => {
    if (!['string', 'number', 'boolean'].includes(typeof item)) fail(`Campo ${field} do brief precisa ser texto (ou lista de textos)`);
    return String(item).replace(/\s+/g, ' ').trim();
  }).filter(Boolean);
}

// Limite de tres linhas por secao: o que nao couber vira a contagem do que ficou de fora, em vez de
// sumir em silencio.
function capped(lines) {
  const items = lines.length ? lines : ['nao informado'];
  if (items.length <= MAX_LINES) return items.map(line => `- ${line}`);
  return [...items.slice(0, MAX_LINES - 1).map(line => `- ${line}`), `- e mais ${items.length - (MAX_LINES - 1)} itens`];
}

// `goal` e o pedido literal; `reading` e a leitura inferida dele. As duas formam o OBJETIVO PROVAVEL,
// entao entram na MESMA secao: o formato tem cinco secoes e nao existe uma sexta para a leitura.
export function strategistBrief(input) {
  if (!isPlainObject(input)) fail('Brief do estrategista exige um objeto { goal, reading, route, fronts, risks, proofs }');
  const missing = ['goal', 'route'].filter(key => !briefLines(input[key], key).length);
  if (missing.length) fail(`Brief do estrategista sem ${missing.join(' e ')}: objetivo provavel e rota sao obrigatorios`);
  const sections = [
    [briefSections[0], [...briefLines(input.goal, 'goal'), ...briefLines(input.reading, 'reading')]],
    [briefSections[1], briefLines(input.route, 'route')],
    [briefSections[2], briefLines(input.fronts, 'fronts')],
    [briefSections[3], briefLines(input.risks, 'risks')],
    [briefSections[4], briefLines(input.proofs, 'proofs')]
  ];
  return sections.map(([title, lines]) => [title, ...capped(lines)].join('\n')).join('\n\n');
}

function readList(file, flag) {
  if (file === undefined || file === null) return undefined;
  if (typeof file !== 'string' || !file.trim()) fail(`--${flag} precisa de um caminho de arquivo JSON`);
  try { return readJson(file); } catch (e) { fail(`Arquivo de --${flag} invalido: ${file} (${e.message})`); }
}

cli(() => {
  // Importar o modulo (teste ou host) nunca dispara a CLI.
  if (!process.argv[1]?.endsWith('wf-strategist.mjs')) return;
  const options = args();
  const action = options._[0];
  if (!action) fail('Falta a acao: use plan ou next');
  if (action !== 'plan' && action !== 'next') fail(`Acao desconhecida: ${action} (use plan ou next)`);
  const available = readList(options.available, 'available');
  const preference = readList(options.preference, 'preference') ?? defaultPreference;
  const attempts = readList(options.attempts, 'attempts') ?? [];
  if (action === 'next') {
    need(options, 'attempts');
    const next = nextCandidate(preference, attempts);
    if (!next) fail('Nenhum candidato restante: todas as tentativas conhecidas foram usadas');
    console.log(JSON.stringify(next, null, 2));
    return;
  }
  const plan = chooseModel(preference, attempts, { available });
  console.log(JSON.stringify({ order: orderCandidates(preference, { available }), chosen: plan.chosen,
    fallbacks: plan.fallbacks, exhausted: plan.exhausted }, null, 2));
});
