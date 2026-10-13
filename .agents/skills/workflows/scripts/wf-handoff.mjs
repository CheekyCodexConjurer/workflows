import path from 'node:path';
import { args, need, fail, ledger, update, atomic, table, inside, now, cli } from './state.mjs';
import { forBook } from './project-config.mjs';

export function run(options) {
  const file = path.resolve(need(options, 'ledger'));
  const output = path.resolve(need(options, 'output'));
  if (output === file || !inside(output, path.dirname(file))) fail('Passagem deve ficar dentro da pasta do livro, sem sobrescrever o livro');
  const before = ledger(file);
  const config = forBook(before);
  const count = before.compactions + (options.compacted ? 1 : 0);
  const active = before.decisions.filter(d => d.status === 'active');
  const lines = [`# Passagem: ${before.id}`, '', `Gerada: ${now()}`, `Idioma: ${before.language} (sempre o idioma do usuario).`,
    `Modo: ${before.mode}; nao mudar automaticamente.`, `Livro: ${file}`, `Pedido original: ${before.requestFile}`,
    `SHA256 do pedido: ${before.requestSha256}`, `Meta: ${before.goal}`, `Origem: ${before.origin}`, '',
    `Configuracao: ${config.present ? config.file : 'ausente; padroes seguros'}. Mutacao: ${before.mutationStatus || 'pulado'}.`,
    `Lista literal congelada: ${before.requirementsSha256}; ${before.requirements?.length || 0} itens.`,
    '**Primeira acao na nova sessao: wf-ledger show; retome do pendente.**',
    'Comunicacao: primeira linha com estado; linguagem simples; ate cerca de 8 linhas.',
    'Antes de perguntar, consultar autorizacoes. O idioma acima nao muda com compactacao.',
    `Etapa: ${options.stage || before.next}`, `Proximo passo: ${before.next}`, '', '## Autorizacoes (citacoes literais)',
    ...before.authorizations.map(a => `- ${a.item} [${a.date}]: ${JSON.stringify(a.quote)}`), '', '## Decisoes ativas',
    ...active.map(d => `- ${d.key}: ${d.value} (${d.id}; evidencia: ${d.evidence})`), '',
    '## Decisoes superadas: nao usar', ...before.decisions.filter(d => d.status === 'superseded').map(d => `- ${d.id} -> ${d.supersededBy}`), '',
    '## Bloqueios citando o item faltante', ...before.blocks.filter(b => b.status === 'open').map(b => `- ${b.item}: ${b.reason}`), '',
    '## Pedido original (literal)', before.originalRequest,
    ...(before.addenda || []).flatMap(a => ['## Acrescimo literal', a.text]),
    '## Exigencias e provas', table(before), '## Retomada',
    `- Compactacoes acumuladas nesta sessao: ${count}; limite proposto: ${before.handoffThreshold}.`,
    '- Abrir sessao nova ao fim desta etapa; obrigatorio recomendar ao atingir 3 compactacoes.',
    '- Nao perder autorizacoes, permissoes, proibicoes ou entregas pendentes.',
    '- Revisor sempre somente-leitura; nenhuma revisao independente e inventada.',
    '- Overnight: conferir autorizacoes explicitas, proibicoes, prazos e entrega da manha.', ''];
  atomic(output, lines.join('\n'), true);
  update(file, book => {
    book.compactions = count; book.lastHandoff = { output, date: now(), stage: options.stage || book.next };
  });
  return { output, recommendNewSession: true, thresholdReached: count >= before.handoffThreshold, compactions: count };
}
cli(() => {
  if (!process.argv[1]?.endsWith('wf-handoff.mjs')) return;
  console.log(JSON.stringify(run(args()), null, 2));
});
