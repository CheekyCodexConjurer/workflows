import fs from 'node:fs';
import path from 'node:path';
import { args, need, fail, now, readJson, atomic, ledger, update, table, digest, writeModes, scopePath, snapshot } from './state.mjs';
import { cli } from './state.mjs';
import { projectConfig, forBook } from './project-config.mjs';
import { freeze, addRequest, consolidate } from './requirements.mjs';

export function run(options) {
  const command = options._[0];
  const file = path.resolve(need(options, 'file'));
  if (command === 'init') {
    const spec = readJson(need(options, 'spec'));
    if (!writeModes.includes(spec.mode)) fail(`init proibido no modo ${spec.mode}`);
    for (const key of ['id', 'goal', 'origin', 'author', 'repo', 'requestFile']) {
      if (typeof spec[key] !== 'string' || !spec[key].trim()) fail(`Spec sem ${key}`);
    }
    spec.deliveries ||= []; spec.scope ||= [];
    if (!Array.isArray(spec.deliveries) || !Array.isArray(spec.scope)) fail('Spec sem listas de entregas/arquivos');
    const ids = [...spec.deliveries.map(d => d.id), ...(spec.needs || [])];
    if (ids.some(id => typeof id !== 'string' || !id) || new Set(ids).size !== ids.length) fail('IDs vazios ou repetidos');
    for (const d of spec.deliveries) {
      if (!d.requirement) fail(`Exigencia vazia: ${d.id}`);
      Object.assign(d, { status: d.status || 'pending', where: d.where || [], tests: d.tests || [] });
    }
    const request = fs.readFileSync(spec.requestFile, 'utf8');
    if (!request.trim()) fail('Pedido original vazio');
    const config = projectConfig(path.resolve(spec.repo));
    if (!config.userLanguage && !spec.language) fail('Informe o idioma do usuario em language ou userLanguage');
    const book = { ...spec, repo: path.resolve(spec.repo), scratch: config.present || !spec.scratch ? config.scratch : path.resolve(spec.scratch),
      schema: 1, revision: 1, createdAt: now(), updatedAt: now(), originalRequest: request,
      requestSha256: digest(request), authorizations: [], decisions: [], blocks: [], runs: [],
      next: spec.next || 'Preparar', review: null, compactions: 0, handoffThreshold: 3,
      configSha256: config.sha256, language: config.userLanguage || spec.language, mutationStatus: config.mutation ? 'pending' : 'pulado' };
    freeze(book);
    for (const relative of book.scope) scopePath(book, relative);
    atomic(file, book, true);
    return book;
  }
  forBook(ledger(file));
  // O subcomando e validado ANTES de `update`: um verbo desconhecido (inclusive em caixa diferente,
  // porque os retornos antecipados sao sensiveis a caixa) nao pode reescrever o livro — `updatedAt`
  // e o criterio de escolha do livro ativo, entao a reescrita trocaria qual livro governa a sessao.
  const comandos = ['show', 'freeze', 'consolidate', 'add-request', 'authorize', 'decide', 'supersede', 'block', 'deliver', 'scope', 'next', 'table', 'review-surface', 'review', 'post-commit', 'justify', 'size-exception'];
  if (!comandos.includes(command)) fail('Use init/show/freeze/consolidate/add-request/authorize/decide/supersede/block/deliver/scope/next/table/review-surface/review/post-commit/justify/size-exception');
  if (command === 'show') return options.table ? table(ledger(file)) : ledger(file);
  if (command === 'table') { atomic(need(options, 'output'), table(ledger(file))); return 'Tabela gerada'; }
  return update(file, book => {
    const known = id => [...book.deliveries.map(d => d.id), ...(book.needs || [])].includes(id);
    const item = options.item;
    if (['authorize', 'block', 'deliver'].includes(command) && !known(item)) fail(`Item desconhecido: ${item}`);
    switch (command) {
      case 'freeze': {
        if (book.requirements?.length) fail('Exigencias ja congeladas; nunca substituir');
        freeze(book); break;
      }
      case 'consolidate': consolidate(book); break;
      case 'add-request': {
        const source = need(options, 'source');
        addRequest(book, fs.readFileSync(source, 'utf8'), path.resolve(source)); break;
      }
      case 'justify': {
        const name = need(options, 'name'); book.justifications ||= {};
        book.justifications[name] = need(options, 'reason'); break;
      }
      case 'size-exception': {
        // Official, validated way to record a size exception. Never hand-edit the book.
        const relative = need(options, 'path').replaceAll('\\', '/');
        const reason = need(options, 'reason').trim();
        if (reason.length < 20) fail('Excecao de tamanho exige justificativa arquitetural concreta (min. 20 caracteres)');
        if (!book.scope.includes(relative)) fail(`Excecao de tamanho so para arquivo da tarefa: ${relative}`);
        scopePath(book, relative);
        book.sizeExceptions ||= {};
        if (book.sizeExceptions[relative]?.reason === reason) fail(`Excecao de tamanho ja registrada: ${relative}`);
        book.sizeExceptions[relative] = { reason, date: now(), revision: book.revision + 1 };
        break;
      }
      case 'authorize': {
        const quote = need(options, 'quote');
        const date = need(options, 'date');
        if (!/^\d{4}-\d{2}-\d{2}T/.test(date) || Number.isNaN(Date.parse(date))) fail('Data precisa ser ISO com hora');
        const source = options.source ? fs.readFileSync(options.source, 'utf8') : book.originalRequest;
        if (!source.includes(quote)) fail('Citacao literal nao encontrada no pedido/fonte');
        if (book.authorizations.some(a => a.item === item)) fail(`Autorizacao ja consta: ${item}`);
        book.authorizations.push({ item, quote, date, source: options.source || book.requestFile, sourceSha256: digest(source) });
        book.blocks.filter(b => b.item === item).forEach(b => { b.status = 'resolved'; b.resolvedAt = now(); });
        break;
      }
      case 'decide': {
        const id = need(options, 'id');
        const key = need(options, 'key');
        const evidence = path.resolve(need(options, 'evidence'));
        const bytes = fs.readFileSync(evidence);
        if (!bytes.length) fail('Evidencia vazia');
        if (book.decisions.some(d => d.id === id)) fail(`Decisao repetida: ${id}`);
        book.decisions.filter(d => d.key === key && d.status === 'active').forEach(d => {
          d.status = 'superseded'; d.supersededBy = id; d.supersededAt = now();
        });
        book.decisions.push({ id, key, value: need(options, 'value'), status: 'active',
          evidence, evidenceSha256: digest(bytes), date: now() });
        break;
      }
      case 'supersede': {
        const old = book.decisions.find(d => d.id === options.id);
        const fresh = book.decisions.find(d => d.id === options.by);
        if (!old || !fresh || old === fresh || old.key !== fresh.key || fresh.status !== 'active') fail('Substituicao sem decisao nova ativa da mesma chave');
        old.status = 'superseded'; old.supersededBy = fresh.id; old.supersededAt = now();
        break;
      }
      case 'block': {
        if (book.authorizations.some(a => a.item === item)) fail(`Bloqueio invalido: autorizacao ${item} ja consta no livro`);
        if (book.deliveries.some(d => d.id === item && d.status === 'complete')) fail(`Item ${item} ja atendido`);
        book.blocks.push({ item, reason: need(options, 'reason'), status: 'open', date: now() });
        break;
      }
      case 'deliver': {
        const delivery = book.deliveries.find(d => d.id === item);
        if (!delivery) fail('Item nao e uma entrega');
        const status = need(options, 'status');
        if (!['pending', 'partial', 'complete', 'blocked'].includes(status)) fail('Estado invalido');
        const where = JSON.parse(need(options, 'where'));
        const tests = JSON.parse(need(options, 'tests'));
        if (!Array.isArray(where) || !Array.isArray(tests)) fail('Onde/testes precisam ser listas JSON');
        for (const w of where) if (typeof w !== 'string' || !book.scope.includes(w.replaceAll('\\', '/'))) fail(`Fora da tarefa: ${w}`);
        delivery.status = status;
        delivery.where = where.map(w => w.replaceAll('\\', '/'));
        delivery.tests = tests;
        break;
      }
      case 'scope': {
        const paths = readJson(need(options, 'paths'));
        if (!Array.isArray(paths) || new Set(paths).size !== paths.length) fail('Lista de arquivos invalida');
        paths.forEach(p => scopePath(book, p)); book.scope = paths; break;
      }
      case 'next': book.next = need(options, 'text'); break;
      case 'post-commit': {
        const delivery = book.deliveries.find(d => d.id === need(options, 'item'));
        if (!delivery) fail('Entrega desconhecida');
        delivery.phase = 'post-commit'; break;
      }
      case 'review-surface': {
        const proof = readJson(need(options, 'evidence'));
        if (!proof.reviewer || proof.reviewer === book.author || !['APROVADA', 'REPROVADA', 'PARCIAL'].includes(proof.verdict)) fail('Revisao independente obrigatoria');
        if (proof.requestSha256 !== book.requestSha256 || proof.requirementsSha256 !== book.requirementsSha256) fail('Revisao de outro pedido ou lista congelada');
        if (!Array.isArray(proof.files) || !proof.files.length || proof.files.some(f => !book.scope.includes(f))) fail('Superficie de revisao exige arquivos do escopo');
        if (!Array.isArray(proof.checkedRequirements) || !proof.checkedRequirements.length) fail('Superficie de revisao exige checkedRequirements');
        if (!Array.isArray(proof.blockers) || (proof.verdict === 'APROVADA' && proof.blockers.length)) fail('Revisao com impeditivos');
        const current = snapshot(book);
        for (const f of proof.files) if (!proof.snapshot || proof.snapshot[f] !== current[f]) fail(`Superficie desatualizada: ${f}`);
        const surfaceId = proof.surfaceId || [...proof.files].sort().join(',');
        const entry = { ...proof, surfaceId, date: now(), evidence: path.resolve(options.evidence), evidenceSha256: digest(fs.readFileSync(options.evidence)) };
        book.surfaceReviews = (book.surfaceReviews || []).filter(s => s.surfaceId !== surfaceId);
        book.surfaceReviews.push(entry);
        break;
      }
      case 'review': {
        const proof = readJson(need(options, 'evidence')), current = snapshot(book);
        if (!proof.reviewer || proof.reviewer === book.author || !['APROVADA', 'REPROVADA', 'PARCIAL'].includes(proof.verdict)) fail('Revisao independente obrigatoria');
        if (proof.requestSha256 !== book.requestSha256 || JSON.stringify(proof.snapshot) !== JSON.stringify(current)) fail('Revisao de outro pedido ou conteudo');
        if (proof.requirementsSha256 !== book.requirementsSha256) fail('Revisor nao recebeu esta lista congelada');
        if (!Array.isArray(proof.blockers) || (proof.verdict === 'APROVADA' && proof.blockers.length)) fail('Revisao com impeditivos');
        const aspects = ['requirements', 'communication', 'simplicity', 'organization', 'safety', 'tests', 'commits'];
        if (proof.scores !== undefined && aspects.some(a => !Number.isInteger(proof.scores?.[a]) || proof.scores[a] < 1 || proof.scores[a] > 5)) fail('Revisao exige sete notas inteiras de 1 a 5');
        const active = proof.consolidateSurfaces ? (book.surfaceReviews || []).filter(s =>
          s.verdict === 'APROVADA' && s.requestSha256 === book.requestSha256 && s.requirementsSha256 === book.requirementsSha256
          && s.files.every(f => s.snapshot?.[f] === current[f])) : [];
        const checkedRequirements = proof.consolidateSurfaces
          ? [...new Set([...(proof.checkedRequirements || []), ...active.flatMap(s => s.checkedRequirements)])]
          : proof.checkedRequirements;
        const entry = { ...proof, checkedRequirements, date: now(), evidence: path.resolve(options.evidence), evidenceSha256: digest(fs.readFileSync(options.evidence)) };
        book.reviewHistory ||= []; book.reviewHistory.push(entry);
        book.review = proof.verdict === 'APROVADA' ? entry : null;
        break;
      }
      default: fail('Use init/show/freeze/consolidate/add-request/authorize/decide/supersede/block/deliver/scope/next/table/review-surface/review/post-commit/justify/size-exception');
    }
  });
}
cli(() => {
  const options = args(), result = run(options);
  console.log(typeof result === 'string' ? result : JSON.stringify(options._[0] === 'show'
    ? result : { id: result.id, revision: result.revision, next: result.next }, null, 2));
});
