import fs from 'node:fs';
import path from 'node:path';
import { fail, now, readJson, digest, plainPath } from './state.mjs';
import { matches } from './project-config.mjs';

// Revisao por parte: o agente principal divide a revisao entre revisores irmaos, cada um
// responsavel por uma parte independente, e consolida as ligacoes no fim. Este modulo e a fonte
// unica das regras; `wf-ledger` registra e `wf-gate` cobra o fechamento com as mesmas funcoes.
//
// Invariantes cobrados no fechamento:
//   - toda exigencia pertence a exatamente uma parte (a uniao cobre o livro inteiro);
//   - todo arquivo do escopo e todo arquivo alterado pertencem a pelo menos uma parte;
//   - cada parte tem a propria revisao APROVADA, com prova fresca e revisor nao-autor;
//   - a revisao final consolida as partes, tem revisor distinto de todo revisor de parte e
//     comeca depois que a ultima parte terminou.
// Arquivos podem ser compartilhados entre partes (ligacao entre partes): o que nunca se repete e a
// exigencia, para que uma revisao ampla nao substitua a revisao de outra parte. Uma alteracao
// pequena e indivisivel tem uma unica parte e, portanto, um unico revisor.

export const partStatuses = ['declared', 'stable'];

export function normalizeFiles(files) {
  if (!Array.isArray(files) || !files.length) fail('Parte de revisao exige lista de arquivos nao vazia');
  const out = files.map(f => String(f).replaceAll('\\', '/'));
  for (const f of out) if (path.isAbsolute(f) || f.split('/').includes('..')) fail(`Arquivo de parte invalido: ${f}`);
  return [...new Set(out)];
}

export function normalizeRequirements(requirements, known) {
  if (!Array.isArray(requirements) || !requirements.length) fail('Parte de revisao exige exigencias (IDs de entrega)');
  const out = [...new Set(requirements.map(String))];
  for (const id of out) if (known && !known.includes(id)) fail(`Parte cita exigencia desconhecida: ${id}`);
  return out;
}

export function knownRequirementIds(book) {
  return book.deliveries.map(d => d.id);
}

function knownIds(book) {
  return [...new Set([...knownRequirementIds(book), ...book.deliveries.map(d => String(d.requirementNumber))])];
}

// O ID da parte e a exigencia; a prova pode citar o ID, o numero da exigencia ou o texto literal.
export function asPartId(declared, book) {
  if (declared) return String(declared);
  return undefined;
}

export function declaredParts(book) {
  return (book.parts || []).map(part => ({
    id: part.id,
    title: typeof part.title === 'string' && part.title.trim() ? part.title : part.id,
    files: [...(part.files || [])],
    requirements: [...(part.requirements || [])],
    status: part.status || 'declared',
    note: part.note,
  }));
}

export function readEvidence(file) {
  const absolute = plainPath(file);
  if (!fs.existsSync(absolute)) fail(`Evidencia de revisao ausente: ${file}`);
  const bytes = fs.readFileSync(absolute);
  if (!bytes.length) fail('Evidencia vazia');
  let proof;
  try { proof = JSON.parse(bytes.toString('utf8')); } catch (e) { fail(`Evidencia de revisao nao e JSON: ${e.message}`); }
  if (!proof || typeof proof !== 'object' || Array.isArray(proof)) fail('Evidencia de revisao precisa ser objeto JSON');
  return { proof, path: absolute, sha256: digest(bytes) };
}

export function requireTimestamps(proof, label = 'revisao') {
  const parse = value => (typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? Date.parse(value) : null);
  const startedAt = parse(proof.startedAt ?? proof.started_at), finishedAt = parse(proof.finishedAt ?? proof.finished_at);
  if (startedAt === null || finishedAt === null) fail(`${label} exige startedAt e finishedAt ISO (inicio e fim do revisor)`);
  if (!(finishedAt >= startedAt)) fail(`${label} com fim anterior ao inicio`);
  return { startedAt, finishedAt };
}

export function partReviews(book) {
  return (book.surfaceReviews || []).filter(s => s.partId);
}

export function partReview(book, id) {
  return partReviews(book).find(s => s.partId === id);
}

// Uma revisao de parte esta FRESCA quando os arquivos que ela congelou continuam identicos E ela
// cobriu exatamente as exigencias que a parte responde hoje. Sem a segunda metade, acrescentar uma
// exigencia a uma parte ja revisada (ou trocar exigencias entre partes) manteria a parte "reviewed"
// e o fechamento aceitaria uma revisao ampla no lugar da revisao que nunca houve.
export function reviewFresh(entry, part, current) {
  if (!entry || entry.verdict !== 'APROVADA') return false;
  if (!part.files.every(f => entry.snapshot?.[f] === current[f])) return false;
  const checked = new Set((entry.checkedRequirements || []).map(String));
  return part.requirements.every(id => checked.has(id));
}

// Saude de UMA parte: problema estrutural, se ja estabilizou, se a prova continua fresca e o estado.
export function partHealth(book, part, { current, activeParts }) {
  const issues = [];
  const deliveries = part.requirements.map(id => book.deliveries.find(d => d.id === id)).filter(Boolean);
  const productionPending = deliveries.filter(d => d.status !== 'complete' && d.phase !== 'post-commit').map(d => d.id);
  const missingFiles = part.files.filter(f => current[f] === undefined);
  if (missingFiles.length) issues.push(`Arquivo de parte fora do escopo do livro: ${missingFiles.join(', ')}`);
  const stable = part.status === 'stable' || !productionPending.length;
  const entry = partReview(book, part.id);
  let state = 'waiting';
  let staleFiles = [];
  if (issues.length) state = 'invalid';
  else if (!entry) state = stable ? (activeParts.has(part.id) ? 'reviewing' : 'pending') : 'waiting';
  else {
    staleFiles = part.files.filter(f => entry.snapshot?.[f] !== current[f]);
    const uncovered = [...new Set(part.requirements)].filter(id => !(entry.checkedRequirements || []).map(String).includes(id));
    state = reviewFresh(entry, part, current) ? 'reviewed' : 'stale';
    if (uncovered.length) staleFiles = [...staleFiles, ...uncovered.map(id => `exigencia:${id}`)];
  }
  return { part, deliveryIds: deliveries.map(d => d.id), staleFiles, productionPending, stable, state, issues, fresh: reviewFresh(entry, part, current) };
}

// Estrutura declarada: IDs unicos, exigencias sem dono duplicado, arquivos dentro do escopo,
// escopo inteiro coberto e todo arquivo alterado coberto por alguma parte.
export function verifyParts(book, current = {}, { changedFiles = [] } = {}) {
  const parts = declaredParts(book);
  const issues = [];
  const partOf = new Map();
  const owners = new Map();
  if (!parts.length) {
    if (book.deliveries.length > 1) {
      issues.push(`Livro com ${book.deliveries.length} exigencias independentes e nenhuma parte de revisao declarada: declare as partes (wf-ledger parts) antes de fechar`);
    }
    return { parts, partOf, owners, issues };
  }
  if (new Set(parts.map(p => p.id)).size !== parts.length) issues.push('Partes com ID repetido');
  for (const part of parts) {
    if (!part.id || !String(part.id).trim()) issues.push('Parte sem ID');
    if (!partStatuses.includes(part.status)) issues.push(`Parte ${part.id}: estado invalido (${part.status})`);
    if (!part.files.length) issues.push(`Parte ${part.id} sem arquivos`);
    if (!part.requirements.length) issues.push(`Parte ${part.id} sem exigencias`);
    for (const f of part.files) {
      if (!book.scope.includes(f)) issues.push(`Parte ${part.id}: arquivo fora da tarefa: ${f}`);
      else if (current[f] === undefined) issues.push(`Parte ${part.id}: arquivo fora do escopo do livro: ${f}`);
    }
    for (const pattern of part.files) {
      for (const relative of Object.keys(current)) {
        if (!matches(relative, [pattern])) continue;
        if (!partOf.has(relative)) partOf.set(relative, []);
        partOf.get(relative).push(part.id);
      }
    }
    for (const id of part.requirements) {
      if (!knownIds(book).includes(id)) issues.push(`Parte ${part.id}: exigencia desconhecida: ${id}`);
      const owner = owners.get(id);
      if (owner) issues.push('Exigencia ' + id + ' em duas partes (' + owner + ', ' + part.id + '): cada exigencia pertence a uma parte');
      else owners.set(id, part.id);
    }
  }
  for (const id of knownRequirementIds(book)) if (!owners.has(id)) issues.push(`Exigencia ${id} sem parte declarada`);
  for (const relative of book.scope) if (!partOf.has(relative)) issues.push(`Arquivo do escopo sem parte de revisao: ${relative}`);
  for (const relative of changedFiles) if (!partOf.has(relative)) issues.push(`Arquivo alterado sem parte de revisao: ${relative}`);
  return { parts, partOf, owners, issues };
}

// Prova de UMA parte. Recusa: parte inexistente, arquivo ou exigencia de outra parte, prova de
// outro pedido/lista, snapshot velho, revisor autor, periodo invalido e impeditivo com APROVADA.
export function surfaceProof(book, options, { current, evidence }) {
  const { parts, issues } = verifyParts(book, current);
  if (!parts.length) fail('Livro sem partes de revisao declaradas: registre as partes antes de revisar por parte');
  if (issues.length && !parts.some(p => p.id === String(options.part))) fail(issues[0]);
  const id = asPartId(options.part, book);
  const part = parts.find(p => p.id === id);
  if (!part) fail(`Parte de revisao desconhecida: ${id || '(vazia)'}; partes: ${parts.map(p => p.id).join(', ')}`);
  const proof = evidence.proof;
  if (!proof.reviewer || proof.reviewer === book.author) fail('Revisao independente obrigatoria: revisor nao pode ser o autor');
  const files = normalizeFiles(proof.files);
  for (const f of files) if (!part.files.includes(f)) fail(`Parte ${id} nao cobre o arquivo revisado: ${f}`);
  for (const f of part.files) if (!files.includes(f)) fail(`Revisao da parte ${id} sem o arquivo declarado: ${f}`);
  if (!Array.isArray(proof.checkedRequirements) || !proof.checkedRequirements.length) fail(`Revisao da parte ${id} exige checkedRequirements`);
  const checked = proof.checkedRequirements.map(String);
  for (const req of checked) if (!part.requirements.includes(req)) fail(`Parte ${id} nao responde pela exigencia ${req}: revisao de outra parte nao substitui esta`);
  for (const req of part.requirements) if (!checked.includes(req)) fail(`Revisao da parte ${id} nao conferiu a exigencia ${req}`);
  if (!['APROVADA', 'REPROVADA', 'PARCIAL'].includes(proof.verdict)) fail('Revisao independente obrigatoria: veredito invalido');
  if (!Array.isArray(proof.blockers) || (proof.verdict === 'APROVADA' && proof.blockers.length)) fail('Revisao com impeditivos');
  if (proof.requestSha256 !== book.requestSha256 || proof.requirementsSha256 !== book.requirementsSha256) fail('Revisao de outro pedido ou lista congelada');
  if (!proof.snapshot) fail(`Revisao da parte ${id} exige snapshot dos arquivos revisados`);
  for (const f of part.files) if (proof.snapshot[f] !== current[f]) fail(`Superficie desatualizada: ${f}`);
  const { startedAt, finishedAt } = requireTimestamps(proof, `revisao da parte ${id}`);
  return {
    surfaceId: id, partId: id, title: part.title, reviewer: proof.reviewer, role: proof.role || 'reviewer',
    verdict: proof.verdict, files, checkedRequirements: checked, blockers: proof.blockers || [],
    // Pedido e lista congelada conferidos acima: grava-los e o que permite a revisao final
    // agregar SO as partes deste pedido e desta lista, em vez de qualquer superficie antiga.
    requestSha256: proof.requestSha256, requirementsSha256: proof.requirementsSha256,
    evidence: evidence.path, evidenceSha256: evidence.sha256, observations: proof.observations,
    startedAt: new Date(startedAt).toISOString(), finishedAt: new Date(finishedAt).toISOString(),
    snapshot: Object.fromEntries(part.files.map(f => [f, current[f]])), recordedAt: now(),
  };
}

// Fechamento: todas as partes revisadas e frescas, revisor final distinto de todo revisor de parte
// e inicio posterior ao fim da ultima parte (senao as ligacoes nao poderiam ter sido conferidas).
export function connectionProof(book, options, { current, evidence }) {
  const proof = evidence.proof;
  const { parts, issues } = verifyParts(book, current);
  if (issues.length) fail(`Fechamento recusado: ${issues[0]}`);
  // Identidade e periodo sao conferidos nos DOIS caminhos, inclusive no de um unico revisor: sem
  // isto a prova final da alteracao indivisivel ficava sem inicio/fim no livro.
  if (!proof.reviewer || proof.reviewer === book.author) fail('Revisao final independente obrigatoria: revisor nao pode ser o autor');
  const { startedAt, finishedAt } = requireTimestamps(proof, 'revisao final');
  // Livro com uma unica exigencia e nenhuma parte declarada e a alteracao pequena e indivisivel:
  // ela continua fechando com UM revisor pelo caminho de sempre. `verifyParts` ja recusou acima o
  // caso perigoso (varias exigencias independentes sem nenhuma parte declarada).
  if (!parts.length) return { reviewer: proof.reviewer, verdict: proof.verdict, blockers: proof.blockers,
    checkedRequirements: proof.checkedRequirements, connections: proof.connections,
    startedAt: new Date(startedAt).toISOString(), finishedAt: new Date(finishedAt).toISOString(),
    evidence: evidence.path, evidenceSha256: evidence.sha256, parts: [] };
  const entries = partReviews(book);
  const missing = parts.filter(p => !entries.some(s => s.partId === p.id));
  if (missing.length) fail(`Fechamento recusado: parte sem revisao registrada (${missing.map(p => p.id).join(', ')}); uma revisao ampla nao substitui a revisao da parte`);
  const stale = parts.filter(p => !reviewFresh(entries.find(s => s.partId === p.id), p, current));
  if (stale.length) fail(`Fechamento recusado: revisao ausente/desatualizada/reprovada da parte (${stale.map(p => p.id).join(', ')}); repita so a parte afetada`);
  const authors = new Set(entries.map(s => s.reviewer));
  if (authors.has(proof.reviewer)) fail(`Revisao final exige revisor distinto do revisor de parte: ${proof.reviewer}`);
  if (parts.length > 1) {
    // A ordem importa: `connections` e o registro que o revisor final produz, entao a falta dele e
    // o diagnostico mais util. `consolidateSurfaces` e o que permite ao livro agregar as partes.
    if (!Array.isArray(proof.connections) || !proof.connections.length) fail('Revisao final das partes exige connections: conferir as ligacoes entre as partes e o pedido completo');
    if (!proof.consolidateSurfaces) fail('Revisao final precisa de consolidateSurfaces: true para consolidar as revisoes de parte');
  }
  const latest = Math.max(...entries.map(s => Date.parse(s.finishedAt)).filter(v => !Number.isNaN(v)));
  if (Number.isFinite(latest) && startedAt < latest) fail('Revisao final comecou antes de a ultima parte terminar: as ligacoes nao foram conferidas');
  return {
    reviewer: proof.reviewer, verdict: proof.verdict, blockers: proof.blockers,
    checkedRequirements: proof.checkedRequirements, connections: proof.connections,
    startedAt: new Date(startedAt).toISOString(), finishedAt: new Date(finishedAt).toISOString(),
    evidence: evidence.path, evidenceSha256: evidence.sha256, parts: parts.map(p => p.id),
  };
}

// Vinculo duravel por parte: parte -> papel de revisor -> ID REAL da sessao do subagente. Fica no
// livro (e nao na conversa) justamente para sobreviver a compactacao do chat. `send_message` so
// alcanca filho continuavel do mesmo agente principal; o vinculo nao promete outro chat.
export const partSessionStatuses = ['available', 'unavailable', 'permissions', 'authorship'];
export const resumeNote = 'retomar usa send_message, que alcanca so filho continuavel deste agente principal (nunca outro chat); a prova antiga nao aprova a versao atual: o revisor retomado emite prova NOVA dos arquivos e exigencias de agora';
const sessionMotives = {
  unavailable: 'sessao nao continuavel ou indisponivel',
  permissions: 'permissoes do revisor nao servem para esta revisao',
  authorship: 'o revisor participou da autoria do que precisa revisar',
};
const text = value => (typeof value === 'string' && value.trim() ? value.trim() : undefined);

export function partSession(book, id) {
  return (book.reviewSessions || {})[id];
}

// O que fazer com UMA parte: retomar a sessao registrada (mostrando revisor e ID) ou abrir revisor
// novo, sempre com o motivo. Motivo e obrigatorio porque e ele que justifica abrir em vez de retomar.
export function reviewerTarget(book, id) {
  const link = partSession(book, id);
  if (!link) return { action: 'abrir', reason: 'sem vinculo de sessao registrado para a parte' };
  if (!link.reviewer || link.reviewer === book.author) return { action: 'abrir', reason: 'revisor registrado e o autor da mudanca' };
  if (!link.session) return { action: 'abrir', reason: 'vinculo sem ID real da sessao do subagente' };
  if (link.status !== 'available') {
    const motive = sessionMotives[link.status] || 'sessao registrada nao esta retomavel';
    return { action: 'abrir', reason: link.reason ? `${motive}: ${link.reason}` : motive };
  }
  return { action: 'retomar', reviewer: link.reviewer, session: link.session };
}

export function bindPartSession(book, id, { session, reviewer, status, reason } = {}) {
  const part = declaredParts(book).find(p => p.id === id);
  if (!part) fail(`Parte de revisao desconhecida: ${id}`);
  const id_ = text(session);
  if (!id_) fail(`Informe --session com o ID real da sessao do subagente (parte ${id})`);
  const state = text(status) || 'available';
  if (!partSessionStatuses.includes(state)) fail(`Estado de sessao invalido: ${state}; use ${partSessionStatuses.join('/')}`);
  const motive = text(reason);
  if (state !== 'available' && !motive) fail(`Sessao ${state} exige --reason com o motivo concreto`);
  const link = partSession(book, id);
  const active = (book.reviewDispatches || []).find(d => d.partId === id && d.status === 'active');
  const name = text(reviewer) || active?.reviewer || link?.reviewer;
  if (!name) fail(`Informe --reviewer para gravar a sessao da parte ${id}`);
  if (name === book.author) fail('Revisor designado nao pode ser o autor da mudanca');
  // Unicidade: uma sessao retomavel pertence a UMA parte. Sem isto o mesmo revisor podia ser
  // vinculado a duas frentes independentes e o plano passaria a mandar retomar a mesma sessao para
  // as duas — o oposto de frentes paralelas.
  const outra = Object.entries(book.reviewSessions || {})
    .find(([partId, l]) => partId !== id && l.session === id_ && l.status === 'available');
  if (outra) fail(`A sessao ${id_} ja esta vinculada a parte ${outra[0]}: cada revisor retomavel pertence a uma parte`);
  if (active && active.reviewer !== name && state === 'available') {
    fail(`Parte ${id} esta com atribuicao ativa de ${active.reviewer}: libere e justifique com part-release --reason antes de gravar a sessao de ${name}`);
  }
  // Substituicao nao pode ser silenciosa. A janela de atribuicao ATIVA ja e validada acima, mas com
  // a parte ja encerrada (sem atribuicao ativa) dava para regravar o vinculo apontando para outro
  // revisor sem `part-release --reason` nem registro nenhum: a guarda de `claimPart` nunca era
  // alcancada porque e o proprio vinculo que ela le. Aqui a troca exige liberar/marcar indisponivel
  // antes. Vem DEPOIS do guarda de atribuicao ativa para nao trocar a mensagem daquele caso.
  if (link && link.status === 'available' && (link.session !== id_ || link.reviewer !== name)) {
    fail(`Parte ${id} tem revisor retomavel (${link.reviewer}, sessao ${link.session}): registre a substituicao com part-release --reason, ou marque a sessao como indisponivel com part-session --status unavailable --reason`);
  }
  book.reviewSessions ||= {};
  book.reviewSessions[id] = { partId: id, reviewer: name, session: id_, status: state, reason: motive,
    recordedAt: link?.recordedAt || now(), updatedAt: now() };
}

export function claimPart(book, id, reviewer) {
  const part = declaredParts(book).find(p => p.id === id);
  if (!part) fail(`Parte de revisao desconhecida: ${id}`);
  if (!reviewer || reviewer === book.author) fail('Revisor designado nao pode ser o autor da mudanca');
  book.reviewDispatches ||= [];
  const existing = book.reviewDispatches.find(d => d.partId === id && d.status === 'active');
  if (existing) fail(`Parte ${id} ja esta em revisao por ${existing.reviewer}; nao abra dois revisores para a mesma parte`);
  // Com sessao retomavel registrada, abrir OUTRO nome e substituicao: exige liberar e justificar
  // antes (part-release --reason) ou marcar a sessao como indisponivel (part-session --status).
  const target = reviewerTarget(book, id);
  if (target.action === 'retomar' && target.reviewer !== reviewer) {
    fail(`Parte ${id} tem revisor retomavel (${target.reviewer}, sessao ${target.session}): retome essa sessao ou registre a substituicao com part-release --reason / part-session --status antes de abrir outro`);
  }
  book.reviewDispatches.push({ partId: id, reviewer, status: 'active', startedAt: now() });
}

export function releasePart(book, id, reason) {
  const entry = (book.reviewDispatches || []).find(d => d.partId === id && d.status === 'active');
  if (!entry) fail(`Parte ${id} nao esta em revisao`);
  const motive = text(reason);
  if (!motive) fail(`Liberar a parte ${id} exige --reason: substituir revisor so com o motivo registrado`);
  entry.status = 'released'; entry.finishedAt = now(); entry.reason = motive;
  // A atribuicao liberada nao volta sozinha a ser retomavel: o vinculo fica no livro com o motivo,
  // o plano passa a dizer "abrir novo" com essa razao e quem quiser a MESMA sessao regrava o vinculo
  // explicitamente (part-session). Assim substituir nunca acontece em silencio.
  const link = partSession(book, id);
  if (link && link.status === 'available') Object.assign(link, { status: 'unavailable', reason: motive, updatedAt: now() });
}

export function settlePart(book, id, record) {
  const entry = (book.reviewDispatches || []).find(d => d.partId === id && d.status === 'active');
  if (!entry) return;
  entry.status = 'done'; entry.verdict = record.verdict; entry.evidence = record.evidence;
  // O despacho e a unica testemunha do inicio; a prova do revisor informa o fim. Um fim anterior ao
  // despacho e incoerente e nao pode virar o periodo registrado (e esse registro que comprova a
  // sobreposicao dos revisores irmaos): fica em `evidence*`, fora do periodo conferido.
  if (Date.parse(record.finishedAt) >= Date.parse(entry.startedAt)) entry.finishedAt = record.finishedAt;
  else { entry.finishedAt = entry.startedAt; entry.evidencePeriod = { startedAt: record.startedAt, finishedAt: record.finishedAt };
    entry.periodWarning = 'periodo da prova anterior ao despacho; periodo conferido mantido'; }
}

// Fila acionavel: o que ja estabilizou sem revisao fresca, com o envelope pronto para o revisor
// irmao. `parts` declara, `review` cobra; nenhum revisor precisa abrir outro subagente. O plano
// tambem diz O QUE FAZER com o revisor anterior da parte -- retomar a sessao registrada ou abrir
// novo com motivo -- e nunca oferece parte que ainda nao estabilizou.
export function reviewPlan(book, current = {}, { changedFiles = [] } = {}) {
  const active = (book.reviewDispatches || []).filter(d => d.status === 'active');
  const activeParts = new Set(active.map(d => d.partId));
  const health = declaredParts(book).map(part => partHealth(book, part, { current, activeParts }));
  const structure = verifyParts(book, current, { changedFiles });
  const stale = health.filter(p => p.state === 'stale').map(p => p.part.id);
  const reviewing = health.filter(p => p.state === 'reviewing').map(p => p.part.id);
  const reviewed = health.filter(p => p.state === 'reviewed').map(p => p.part.id);
  // Parte com atribuicao ATIVA nao entra na fila: o revisor que ja trabalha nela recebe a mudanca
  // por mensagem. Abrir outro para a mesma parte e exatamente o defeito que este plano impede.
  const queue = health.filter(p => ['pending', 'stale'].includes(p.state) && !activeParts.has(p.part.id));
  const target = new Map(queue.map(p => [p.part.id, reviewerTarget(book, p.part.id)]));
  const resume = queue.filter(p => target.get(p.part.id).action === 'retomar').map(p => ({
    partId: p.part.id, reviewer: target.get(p.part.id).reviewer, session: target.get(p.part.id).session,
    files: p.part.files, requirements: p.part.requirements, staleFiles: p.staleFiles, note: resumeNote,
  }));
  const openNew = queue.filter(p => target.get(p.part.id).action === 'abrir').map(p => ({
    partId: p.part.id, reason: target.get(p.part.id).reason, files: p.part.files,
    requirements: p.part.requirements, staleFiles: p.staleFiles,
  }));
  // Abrir revisor novo para uma parte que JA teve revisor so e substituicao: ela precisa de
  // liberacao justificada antes, e a instrucao tem de dizer isso em vez de mandar abrir em silencio.
  const releaseNeeded = openNew.some(o => (book.reviewDispatches || [])
    .some(d => d.partId === o.partId) || partSession(book, o.partId));
  const working = active.map(entry => {
    const link = partSession(book, entry.partId);
    const session = link && link.reviewer === entry.reviewer && link.session ? link.session : null;
    const obsoleto = health.find(p => p.part.id === entry.partId)?.state === 'stale';
    return { partId: entry.partId, reviewer: entry.reviewer, session, action: obsoleto && session ? 'atualizar' : 'aguardar',
      reason: obsoleto
        ? session ? 'parte obsoleta com revisor ativo: envie a mudanca a essa sessao; nao abra outro'
          : 'parte obsoleta com revisor ativo sem sessao registrada: registre com part-session e envie a mudanca; nao abra outro'
        : 'revisao em andamento: aguarde a prova do revisor ativo' };
  });
  const actionOf = id => {
    const t = target.get(id);
    if (t) return t.action === 'retomar' ? { action: 'retomar', reviewer: t.reviewer, session: t.session } : { action: 'abrir', reason: t.reason };
    const w = working.find(x => x.partId === id);
    return w ? { action: w.action, reviewer: w.reviewer, session: w.session, reason: w.reason } : null;
  };
  const untouched = knownRequirementIds(book).filter(id =>
    !partReviews(book).filter(s => s.verdict === 'APROVADA').some(s => (s.checkedRequirements || []).includes(id)));
  return {
    parts: health.map(entry => ({
      id: entry.part.id, title: entry.part.title, files: entry.part.files, requirements: entry.part.requirements,
      state: entry.state, stable: entry.stable, staleFiles: entry.staleFiles, productionPending: entry.productionPending,
      issues: entry.issues, action: actionOf(entry.part.id),
      review: partReview(book, entry.part.id) ? {
        reviewer: partReview(book, entry.part.id).reviewer, verdict: partReview(book, entry.part.id).verdict,
        startedAt: partReview(book, entry.part.id).startedAt, finishedAt: partReview(book, entry.part.id).finishedAt,
        evidence: partReview(book, entry.part.id).evidence, evidenceSha256: partReview(book, entry.part.id).evidenceSha256,
      } : null,
    })),
    structure: { issues: structure.issues },
    dispatch: queue.map(p => p.part.id),
    reassign: stale,
    reviewing,
    reviewed,
    working,
    resume,
    openNew,
    untouchedRequirements: untouched,
    instruction: structure.issues.length && !queue.length
      ? `Declaracao de partes invalida: ${structure.issues[0]}`
      : queue.length
        ? [resume.length
          ? `Retome o(s) revisor(es) ja registrado(s) por sessao (${resume.map(r => `${r.partId}=${r.session}`).join(', ')}): envie so a mudanca e exija prova nova.`
          : '', openNew.length
          ? `Abra ${openNew.length} revisor(es) irmao(s) AGORA, em paralelo, um por parte (${openNew.map(o => o.partId).join(', ')}), sem esperar as outras partes.`
          : '', openNew.some(o => o.reason) || releaseNeeded
          // Substituir um responsavel nunca e silencioso: quem abriu revisor antes precisa liberar a
          // atribuicao com motivo (`part-release --reason`) ou marcar a sessao como indisponivel
          // (`part-session --status unavailable --reason`). Sem este passo a instrucao mandava abrir
          // outro revisor sem dizer que a substituicao tem de ficar registrada.
          ? 'Para uma parte que ja teve revisor, libere a atribuicao com motivo (`part-release --reason`) ou marque a sessao como indisponivel (`part-session --status unavailable --reason`) antes de abrir outro: substituicao sem registro e recusada.'
          : '', 'Revisor nao abre subagente e nao e autor.'].filter(Boolean).join(' ')
        : working.length ? `Nenhuma parte aguardando despacho; ${working.length} em revisao ativa, sem abrir outro para a mesma parte. Quando uma vaga abrir, rode review-plan de novo.`
          : reviewed.length && reviewed.length === health.length ? 'Todas as partes revisadas; falta a revisao final das ligacoes.' : 'Nada para despachar agora.',
  };
}

export function readParts(value) {
  const parsed = typeof value === 'string' ? readJson(value) : value;
  const list = Array.isArray(parsed) ? parsed : parsed?.parts;
  if (!Array.isArray(list) || !list.length) fail('Lista de partes vazia');
  return list;
}
