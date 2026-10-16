// MODES-TESTS front: contract consistency of the consultative modes (BRAIN / ALINHAMENTO).
//
// Layer A reads the contract TEXT (references/**, SKILL.md, AGENTS.md, README.md and
// .agents/skills/codegraph/SKILL.md) and checks the harmonised semantics required by the
// request (sections 2, 3, 5.5, 7, 8): CodeGraph preparation is allowed in BRAIN, the
// no-subagent rule is hard and exclusive to both consultative modes, the nine-mode
// permission table is unchanged, ALINHAMENTO is the no-mode default and diagnostics do not
// authorise implementation. REQ-4 adds the native task list: required in the seven
// execution/investigation modes and refused in ALINHAMENTO/BRAIN/COMMIT (case A12).
//
// Layer B drives the REAL scripts through tests/wf-helpers.mjs: no book for the consultative
// modes, a mutating diagnostic allowed inside the declared scratch while an in-repo write
// outside the task scope is refused, and the scope rules the ledger/gate actually enforce.
//
// Both roots are overridable (`WF_CONTRACT_ROOT`, `WF_SCRIPTS`) so this suite can be pointed
// at the previous state (`git show HEAD:<path>`) and proven RED before going green.
//
// Known uncovered gap (asserted, not invented): the ledger has NO rule forbidding two
// deliveries of the same book from claiming the SAME file as independent work. See the test
// `B8c`. Nothing here pretends that rule exists.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { repoRoot, fixture, init, call, ok, refused, read, write, git, watch, assertion, approve, scores, gate,
  parts, partReview, snapshot, hash } from './wf-helpers.mjs';

// ---------------------------------------------------------------- layer A helpers

const contractRoot = process.env.WF_CONTRACT_ROOT || repoRoot;
const contractFiles = root => [
  ...fs.readdirSync(path.join(root, '.agents/skills/workflows/references')).filter(n => n.endsWith('.md')).sort()
    .map(n => `.agents/skills/workflows/references/${n}`),
  '.agents/skills/workflows/SKILL.md',
  'AGENTS.md',
  'README.md',
  '.agents/skills/codegraph/SKILL.md',
];
const text = rel => fs.readFileSync(path.join(contractRoot, rel), 'utf8');
// Blank-line paragraphs, whitespace flattened. Matching a first-sentence window per paragraph
// keeps a prohibition written elsewhere in a long paragraph from creating a false positive.
const paragraphs = source => source.split(/\n\s*\n/).map(p => p.replace(/\s+/g, ' ').trim()).filter(Boolean);
// A `##` section with its body: headings are their own paragraph, so section semantics must be
// read as heading + following lines up to the next heading of the same level.
const section = (source, heading) => {
  const lines = source.split(/\r?\n/);
  const start = lines.findIndex(l => new RegExp(`^##\\s+${heading}`, 'i').test(l));
  if (start < 0) return null;
  const rest = lines.slice(start + 1).findIndex(l => /^##\s/.test(l));
  return lines.slice(start, rest < 0 ? undefined : start + 1 + rest).join('\n');
};
const hitsOf = (rel, checks) => {
  const found = [];
  for (const paragraph of paragraphs(text(rel))) {
    for (const [name, pattern, also] of checks) {
      const match = pattern.exec(paragraph);
      if (match && (!also || also.test(paragraph))) found.push(`${rel} [${name}] "${match[0].slice(0, 110)}"`);
    }
  }
  return found;
};

// Requirement 1, targeted patterns. Each one is anchored on a concrete claim shape rather
// than on the mode name alone; the false-positive probe (see the hand-off report) shows all
// four produce zero matches on legitimate positive wording.
const SEP = '[\\s`*_]*';
export const forbiddenCodeGraphClaims = [
  // "CodeGraph preparation is authorized ... except BRAIN" / "except the consultative `BRAIN`".
  ['excecao-de-preparo-no-modo',
    new RegExp(`(?:exceto|except)${SEP}(?:(?:o|os|a|as|the|no|na|modo|mode|consultiv\\w*|consultative)${SEP})*(?:BRAIN|ALINHAMENTO)`, 'i'),
    /(?:CodeGraph|codegraph|prepar\w*|\binit\b|\bindex\b|\bsync\b)/],
  // "BRAIN ... <negation> <prep>" inside one paragraph.
  ['modo-com-negacao-de-preparo',
    new RegExp(`(?:BRAIN|ALINHAMENTO)[\\s\\S]{0,120}?\\b(?:nunca|nao|never|sem|nem|without|nada de)${SEP}(?:\\S+\\s+){0,3}\\b(?:init|index|sync|prepar\\w*|install\\w*|instal\\w*|untrack)\\b`, 'i'),
    null],
  // "<prep> ... forbidden/not authorized/excluded ... <mode>".
  ['proibicao-explicita-do-preparo',
    new RegExp(`\\b(?:init|index|sync|prepar\\w*|install\\w*|instal\\w*|untrack)\\b[^.]{0,60}?\\b(?:proibid\\w*|nao\\s+autorizad\\w*|forbidden|not\\s+authorized|exclu\\w*)\\b[^.]{0,80}?(?:BRAIN|ALINHAMENTO)`, 'i'),
    null],
  // "<mode> ... forbidden/not authorized ... <prep>".
  ['modo-com-proibicao-explicita',
    new RegExp(`(?:BRAIN|ALINHAMENTO)[^.]{0,80}?\\b(?:proibid\\w*|nao\\s+autorizad\\w*|forbidden|not\\s+authorized|exclu\\w*)\\b[^.]{0,60}?\\b(?:init|index|sync|prepar\\w*|install\\w*|instal\\w*|untrack)\\b`, 'i'),
    null],
];
const AUTHORISES_BRAIN = /(?:inclusive|incluindo|including)[^.]{0,60}?BRAIN/i;

// ---------------------------------------------------------------- layer A: contract text

test('A1: nenhum contrato nega preparo de CodeGraph a BRAIN/ALINHAMENTO, e a autorizacao existe', () => {
  const hits = contractFiles(contractRoot).flatMap(rel => hitsOf(rel, forbiddenCodeGraphClaims));
  assert.deepEqual(hits, [], `afirmacao proibida sobre preparo de CodeGraph:\n${hits.join('\n')}`);

  // Positive control of the four detectors themselves: the SAME regexes must still match a
  // known-bad sample, one per detector. Without it, neutralising a regex (e.g. replacing its body
  // with /nunca-casa-nada/) leaves the scan above green forever, because no paragraph could ever
  // produce a hit. Each sample is matched against the whole list, so the assertion also proves the
  // failure is attributed to the detector whose shape the sample imitates.
  const badSamples = [
    ['excecao-de-preparo-no-modo', 'CodeGraph pode ser preparado em todos os modos, exceto BRAIN.'],
    ['modo-com-negacao-de-preparo', 'BRAIN nunca prepara CodeGraph: nao faz init, index nem sync.'],
    ['proibicao-explicita-do-preparo', 'O preparo do CodeGraph e proibido em BRAIN.'],
    ['modo-com-proibicao-explicita', 'Em BRAIN o preparo do CodeGraph e proibido, inclusive o init.'],
  ];
  assert.deepEqual(badSamples.map(([name]) => name), forbiddenCodeGraphClaims.map(([name]) => name),
    'a amostra ruim precisa cobrir exatamente os detectores declarados');
  for (const [name, sample] of badSamples) {
    const detected = forbiddenCodeGraphClaims.filter(([, pattern, also]) =>
      paragraphs(sample).some(p => pattern.test(p) && (!also || also.test(p)))).map(([hit]) => hit);
    assert.ok(detected.includes(name), `detector ${name} nao casa a amostra ruim "${sample}" (casou: ${detected.join(', ') || 'nenhum'})`);
  }

  // Second positive control: without this, deleting the files would make the scan pass vacuously.
  const modes = paragraphs(text('.agents/skills/workflows/references/modes.md'))
    .filter(p => AUTHORISES_BRAIN.test(p) && /(?:todos|every|all)/i.test(p));
  assert.ok(modes.length, 'modes.md deve autorizar CodeGraph em todos os modos, inclusive BRAIN');
  const codegraph = paragraphs(text('.agents/skills/codegraph/SKILL.md'))
    .filter(p => AUTHORISES_BRAIN.test(p) && /(?:prepar|install|init|index|sync)/i.test(p));
  assert.ok(codegraph.length, 'codegraph/SKILL.md deve autorizar preparo incluindo BRAIN');
});

test('A2: regra dura e exclusiva de subagentes e declarada para BRAIN e ALINHAMENTO', () => {
  const modes = text('.agents/skills/workflows/references/modes.md');
  const body = section(modes, 'Sem subagentes');
  assert.ok(body, 'modes.md precisa de uma secao dedicada "Sem subagentes"');
  assert.match(body, /BRAIN/, 'a secao deve nomear BRAIN');
  assert.match(body, /ALINHAMENTO/, 'a secao deve nomear ALINHAMENTO');
  assert.match(body, /exclusiv/i, 'a regra deve ser declarada exclusiva desses dois modos');
  assert.match(body, /sem subagente|nenhum subagente/i, 'a secao deve enunciar a proibicao');

  const delegation = text('.agents/skills/workflows/references/delegation.md');
  const rule = paragraphs(delegation).find(p => /individua/i.test(p) && /BRAIN/.test(p));
  assert.ok(rule, 'delegation.md deve declarar a individualidade');
  assert.match(rule, /ALINHAMENTO/, 'delegation.md deve incluir ALINHAMENTO na mesma regra dura');
});

test('A3: SKILL.md mantem exatamente nove modos com as mesmas permissoes', () => {
  const rows = [...text('.agents/skills/workflows/SKILL.md')
    .matchAll(/^\| ([A-Z.]+) \| (no-write|write|git-only) \| (.+) \|$/gm)]
    .map(m => ({ mode: m[1], permission: m[2], closes: m[3].trim() }));
  assert.equal(rows.length, 9, `a tabela de permissoes deve ter nove modos, achou ${rows.length}`);
  assert.deepEqual(Object.fromEntries(rows.map(r => [r.mode, r.permission])), {
    'RESEARCH.DEEP': 'no-write', DELIVER: 'write', REVIEW: 'no-write', COMMIT: 'git-only',
    'BUG.INV': 'no-write', 'BUG.FIX': 'write', DEBUG: 'write', 'AUDIT.FIX': 'write', BRAIN: 'no-write',
  });
  rows.forEach(r => assert.ok(r.closes.length, `modo ${r.mode} sem descricao de fechamento`));
});

test('A4: ALINHAMENTO e o padrao sem modo, consultivo no produto e com diagnostico permitido', () => {
  const skill = text('.agents/skills/workflows/SKILL.md');
  const fallback = paragraphs(skill).find(p => /Sem modo:/.test(p));
  assert.ok(fallback, 'SKILL.md deve declarar o padrao sem modo');
  assert.match(fallback, /\*\*ALINHAMENTO\*\*/, 'o padrao sem modo deve ser ALINHAMENTO');
  assert.match(fallback, /sem alterar produto/i, 'ALINHAMENTO nao altera o produto');

  const body = section(text('.agents/skills/workflows/references/modes.md'), 'Sem modo: ALINHAMENTO');
  assert.ok(body, 'modes.md precisa da secao "Sem modo: ALINHAMENTO"');
  assert.match(body, /investigar/i, 'ALINHAMENTO pode investigar a fundo');
  assert.match(body, /rodar testes e diagnosticos/i, 'ALINHAMENTO pode rodar testes e diagnosticos');
  assert.match(body, /inclusive mutantes/i, 'diagnosticos mutantes sao permitidos');
  assert.match(body, /ambiente isolado descartavel/i, 'diagnosticos mutantes exigem ambiente isolado');
  assert.match(body, /\*\*Nao pode\*\*/i, 'a secao deve declarar o que ALINHAMENTO nao pode');
  assert.match(body, /alterar produto/i, 'ALINHAMENTO nao altera produto');
});

test('A5: verbo imperativo e diagnostico nao autorizam implementacao', () => {
  const rule = /Verbo imperativo nao autoriza executar/i;
  assert.match(text('.agents/skills/workflows/SKILL.md'), rule, 'SKILL.md deve trazer a regra do verbo imperativo');
  assert.match(text('.agents/skills/workflows/references/modes.md'), rule, 'modes.md deve trazer a regra do verbo imperativo');
  assert.match(text('AGENTS.md'), /Nunca deduza permissao de verbo imperativo/i, 'AGENTS.md deve trazer a regra do verbo imperativo');

  const brain = text('.agents/skills/workflows/references/brain.md');
  assert.match(brain, /nunca converte investigacao em\s+implementacao/i, 'brain.md: investigacao nao vira implementacao');
  const modes = text('.agents/skills/workflows/references/modes.md');
  assert.match(modes, /nem converter investigacao em implementacao/i, 'modes.md: investigacao nao vira implementacao');
});

// Scope change (REQ-181..190 + DSH integration): Hermes Agent and Google Antigravity integrations
// were removed; DeepSeek Harness (DSH) and Codex App are the supported hosts. `.agents/skills/workflows/**`
// must never cite a removed host name.
test('A6: delegacao e hooks documentam DeepSeek Harness (DSH) e Codex App, sem hosts removidos', () => {
  const removedHosts = /Hermes|Antigravity|antigravity|hermes|delegate_task|invoke_subagent|manage_subagents/;
  const shared = contractFiles(contractRoot).filter(rel => rel.startsWith('.agents/skills/workflows/'));
  const stale = shared.filter(rel => removedHosts.test(text(rel)));
  assert.deepEqual(stale, [], `references/ + SKILL.md nao podem citar host removido: ${stale.join(', ')}`);

  const delegation = text('.agents/skills/workflows/references/delegation.md');
  assert.match(delegation, /DeepSeek Harness/, 'delegation.md deve documentar o DeepSeek Harness (DSH)');
  assert.match(delegation, /Codex/, 'delegation.md deve manter o caminho de delegacao do Codex');
  assert.match(delegation, /ferramentas de subagentes do host/, 'delegacao e capacidade nativa do host');
  assert.match(delegation, /individua/i, 'a regra dura de BRAIN/ALINHAMENTO sobrevive');

  const hooks = text('.agents/skills/workflows/references/hooks.md');
  assert.match(hooks, /DeepSeek Harness \(DSH\)/, 'hooks.md deve documentar o DeepSeek Harness (DSH)');
  assert.match(hooks, /scripts\/dsh-plugin\.mjs/, 'hooks.md deve referenciar o plugin Cordis do DSH');
  assert.match(hooks, /Codex App/, 'hooks.md deve documentar o Codex App');
  assert.match(hooks, /--host`? aceita somente `codex`/i, 'hooks.md deve declarar que wf-hook.mjs aceita somente codex');
});

// REQ-191: reuse of an already-completed continuable subagent is preferred over opening a new
// one when it holds relevant context and adequate permission, but useful parallelism is never
// sacrificed for the sake of reuse. Both halves must stay stated, because dropping the second
// turns the rule into a licence to serialise independent fronts.
test('A7: reuso de subagente continuavel e preferido, sem sacrificar paralelismo util', () => {
  const delegation = text('.agents/skills/workflows/references/delegation.md');
  assert.match(delegation, /continu[aá]vel ja conclu[ií]do/i, 'delegation.md deve preferir retomar um continuavel ja concluido');
  assert.match(delegation, /contexto relevante e a permiss[aã]o/i, 'o reuso exige contexto relevante e permissao adequada');
  assert.match(delegation, /mensagem nativa do host/i, 'retomar a frente usa o mecanismo nativo do host, nao um externo');
  assert.match(delegation, /Nunca sacrifique\s+paralelismo util/i, 'a regra nao pode virar desculpa para serializar frentes independentes');
  assert.match(delegation, /nao meta;\s*a meta e concluir corretamente no menor tempo/i, 'reuso e economia de contexto, nao objetivo proprio');

  // The three conditions for opening a NEW agent must all survive, or the rule becomes "always reuse".
  assert.match(delegation, /paralelo e independente/i, 'trabalho independente justifica agente novo');
  assert.match(delegation, /escopo e\s+incompativel/i, 'escopo/ permissao incompativel justifica agente novo');
  assert.match(delegation, /retomada custaria mais/i, 'reuso mais caro que contexto limpo justifica agente novo');

  // SKILL.md routes the rule without duplicating the detailed source.
  const skill = text('.agents/skills/workflows/SKILL.md');
  assert.match(skill, /Reaproveite frente continuavel concluida/i, 'SKILL.md deve apontar a politica de reuso');
  assert.match(skill, /sem sacrificar paralelismo util/i, 'SKILL.md preserva a segunda metade da regra');
  const sources = contractFiles(contractRoot).filter(rel => /continu[aá]vel ja conclu[ií]do/i.test(text(rel)));
  assert.deepEqual(sources, ['.agents/skills/workflows/references/delegation.md'],
    `a regra de reuso deve ter fonte detalhada unica; encontrada em: ${sources.join(', ')}`);
});

test('A8: instrucoes explicitas do usuario prevalecem sobre delegacao padrao ([P0-F]) e revisao final e paralela/objetiva', () => {
  const noBoilerplateOverride = /boilerplate obsoleto/i;
  for (const rel of [
    '.agents/skills/workflows/SKILL.md',
    '.agents/skills/workflows/references/delegation.md',
    '.agents/skills/workflows/references/review.md',
    'AGENTS.md',
  ]) {
    assert.doesNotMatch(text(rel), noBoilerplateOverride, `${rel} nao pode descartar instrucao do usuario como boilerplate obsoleto`);
    assert.match(text(rel), /Instrucoes explicitas\s+do usuario na tarefa atual sempre prevalecem/i,
      `${rel} deve declarar que instrucoes explicitas do usuario prevalecem`);
  }

  const review = text('.agents/skills/workflows/references/review.md');
  assert.match(review, /Revisao Final Paralela e Inteligente/i, 'review.md deve definir a Revisao Final Paralela e Inteligente');
  assert.match(review, /review-surface/, 'review.md deve documentar review-surface por superficie estavel');
  assert.match(review, /saida objetiva/i, 'review.md deve definir a saida objetiva da revisao');
  assert.match(review, /sem cerimonia obrigatoria de sete\s+notas numericas/i, 'review.md deve remover a cerimonia obrigatoria de 7 notas');

  // Cobertura declarada x alterado, e a prova de suite/arquivo sem relacao que NAO se repete: a
  // revisao aproveita as provas validas (regra do fechamento por impacto, detalhada no caso A19).
  assert.match(review, /cobertura declarada contra o que foi alterado/i,
    'review.md manda conferir a cobertura declarada contra o alterado');
  assert.match(review, /arquivo sem relacao/i, 'review.md nomeia a prova de arquivo sem relacao');
  assert.match(review, /nao e motivo para repetir/i, 'a prova sem relacao nao vira motivo para repetir');
  // Controle negativo: o oposto (repetir a suite inteira na revisao) nao pode aparecer.
  assert.doesNotMatch(review, /repita a suite completa|exija a suite completa na revisao/i,
    'controle negativo: a revisao nao pode exigir a repeticao da suite completa');
});

// A10: a regra central de paralelismo e o entregavel principal deste pedido, entao cada clausula
// dela precisa de ancora propria. Sem isto um enfraquecimento silencioso ("paralelize ao maximo"
// virando "paralelize quando der", ou o bloco inteiro sumindo) passaria com as suites verdes.
test('A10: cada clausula da regra central de paralelismo tem ancora propria', () => {
  const skill = text('.agents/skills/workflows/SKILL.md');
  const agents = text('AGENTS.md');
  // A regra e a PRIMEIRA secao de nivel 2 do SKILL.md (posicao exigida pelo pedido).
  const headings = [...skill.matchAll(/^##\s+[^\n]+/gm)].map(m => m[0].trim());
  assert.match(headings[0], /Regra central/i, `a regra central precisa ser a primeira secao do SKILL.md; encontrado: ${headings[0]}`);
  assert.match(headings[0], /paralelismo util na tarefa inteira/i, 'a regra central nomeia o paralelismo na tarefa inteira');

  const clausulas = [
    [/fora de\s+BRAIN\s+e\s+ALINHAMENTO/i, 'a regra vale fora de BRAIN e ALINHAMENTO'],
    [/use quantos subagentes forem uteis/i, 'usa quantos subagentes forem uteis (sem teto arbitrario)'],
    [/assim que surgirem/i, 'despacha trabalho independente assim que ele surge'],
    [/paralelize ao maximo/i, 'paraleliza ao maximo'],
    [/menor tempo possivel/i, 'busca o menor tempo possivel'],
    [/sem comprometer a qualidade/i, 'sem comprometer a qualidade'],
    [/reavalie isso\s+durante toda a tarefa/i, 'reavalia durante TODA a tarefa, nao so no inicio'],
    [/reutilize agentes com contexto/i, 'reutiliza agentes com contexto'],
    [/nao causar\s+espera/i, 'o reuso nao pode causar espera'],
    [/\*\*assim que surgirem\*\*/i, 'marca "assim que surgirem" como obrigacao, nao sugestao'],
    // O verbo de despacho e imperativo e fecha a frase anterior: "Talvez despache" nao casa.
    [/uteis\.\*\*\s+Despache\s+trabalhos independentes/i, 'o despacho e imperativo ("Despache"), nao sugestao ("Talvez despache")'],
    [/trabalhos independentes/i, 'nomeia o trabalho independente como alvo do despacho'],
  ];
  for (const [pattern, why] of clausulas) assert.match(skill, pattern, `regra central (SKILL.md): ${why}`);

  // Salvaguardas que a propria regra declara que nunca cedem.
  assert.match(skill, /instrucoes explicitas do usuario[\s\S]{0,60}sempre prevalecem|proibicao de subagentes pedida pelo usuario/i, 'a proibicao do usuario prevalece');
  assert.match(skill, /nunca ignore um pedido consciente de nao usar subagentes/i, 'a proibicao do usuario e explicita');
  assert.match(skill, /revisor sempre somente-leitura e nunca o autor/i, 'revisor somente-leitura e nunca o autor');
  assert.match(skill, /dois agentes nunca escrevem a mesma area/i, 'dois agentes nunca escrevem a mesma area');

  // O resumo no bloco gerenciado repete a clausula principal e as salvaguardas. Cada clausula do
  // resumo tem ancora propria: o espelho do AGENTS.md ja ficou frouxo em 6 delas (medido), e o
  // resumo e o UNICO canal que alcanca um subagente, que nao recebe o corpo do SKILL.md.
  assert.match(agents, /use quantos subagentes forem uteis/i, 'AGENTS.md resume a regra central');
  assert.match(agents, /Fora de `BRAIN` e `ALINHAMENTO`/i, 'AGENTS.md preserva o carve-out BRAIN/ALINHAMENTO');
  assert.match(agents, /despache trabalho independente assim que ele surgir/i, 'AGENTS.md preserva o despacho assim que surge');
  assert.match(agents, /paralelize ao maximo/i, 'AGENTS.md preserva o paralelismo ao maximo');
  assert.match(agents, /menor tempo possivel/i, 'AGENTS.md preserva o menor tempo possivel');
  assert.match(agents, /sem comprometer a qualidade/i, 'AGENTS.md preserva "sem comprometer a qualidade"');
  assert.match(agents, /reavalie a\s+delegacao durante toda a tarefa/i, 'AGENTS.md preserva a reavaliacao durante toda a tarefa');
  assert.match(agents, /inclusive nas revisoes/i, 'AGENTS.md preserva a reavaliacao inclusive nas revisoes');
  assert.match(agents, /reutilize agente com\s+contexto/i, 'AGENTS.md preserva o reuso com contexto');
  assert.match(agents, /quando isso nao causar espera/i, 'AGENTS.md preserva "quando isso nao causar espera"');
  assert.match(agents, /dois\s+escritores nunca na mesma area/i, 'AGENTS.md preserva a propriedade exclusiva de escrita');
  assert.match(agents, /revisor sempre\s+somente-leitura e nunca o autor/i, 'AGENTS.md preserva o isolamento do revisor');
  assert.match(agents, /nunca ignore pedido\s+consciente de nao usar subagentes/i, 'AGENTS.md preserva a proibicao do usuario');

  // delegation.md e o detalhe operacional: aponta a regra central e nao fixa teto onde ela diz
  // "quantos forem uteis".
  const delegation = text('.agents/skills/workflows/references/delegation.md');
  assert.match(delegation, /regra central[\s\S]{0,40}esta no topo do `SKILL\.md`/i, 'delegation.md aponta a regra central como fonte');
  assert.match(delegation, /nao existe numero maximo de subagentes|o limite e a capacidade real do host/i, 'delegation.md nao fixa teto de subagentes');
  assert.doesNotMatch(delegation, /existe um numero maximo de subagentes/i, 'delegation.md nao pode afirmar teto fixo');

  // Controle negativo: "quantos forem uteis" nao pode virar teto nem autorizacao em BRAIN.
  assert.doesNotMatch(skill, /no maximo\s+\d+\s+subagentes/i, 'a regra nao fixa teto numerico arbitrario');
  assert.match(skill, /fora de BRAIN e ALINHAMENTO/i, 'BRAIN/ALINHAMENTO ficam de fora da regra');
});

// Parallelismo util vale na tarefa inteira, em todos os modos fora BRAIN e ALINHAMENTO, e a
// delegacao e reavaliada em cada etapa, inclusive durante a revisao. A regra e universal: o
// controle negativo falha se o texto a restringir a modos executores.
test('A9: paralelismo util vale em todos os modos fora BRAIN e ALINHAMENTO, com delegacao reavaliada', () => {
  const delegation = text('.agents/skills/workflows/references/delegation.md');
  assert.match(delegation, /assim que ela existe/i, 'a frente independente se despacha assim que existe');
  assert.match(delegation, /numero maximo de subagentes/i, 'nao existe numero maximo de subagentes');
  assert.match(delegation, /dois escritores\s+nunca na mesma area ao mesmo tempo/i, 'a propriedade exclusiva de escrita continua declarada');
  assert.match(delegation, /Reavalie a delegacao ao longo de toda a tarefa/i, 'a delegacao e reavaliada ao longo da tarefa');
  assert.match(delegation, /inclusive durante a revisao/i, 'a reavaliacao vale inclusive durante a revisao');
  assert.match(delegation, /herda a permissao do modo/i, 'a frente herda a permissao do modo');
  assert.match(delegation, /designado explicitamente[\s\S]{0,80}nao delega/i, 'revisor designado explicitamente nao delega');

  const skill = text('.agents/skills/workflows/SKILL.md');
  assert.match(skill, /tarefa inteira/, 'SKILL.md regra 6: a regra vale na tarefa inteira');
  assert.match(skill, /sem teto numerico/, 'SKILL.md regra 6: sem teto numerico arbitrario');
  assert.match(skill, /sem atrasar frente paralela/, 'SKILL.md regra 6: o reuso nao pode atrasar frente paralela');
  // Negative control: the rule is universal, not a licence restricted to executor modes.
  assert.doesNotMatch(skill, /somente os modos executores/);
  assert.doesNotMatch(skill, /nos modos executores/);

  const reviewA9 = text('.agents/skills/workflows/references/review.md');
  assert.match(reviewA9, /Reavaliar a delegacao durante a propria revisao/i, 'review.md passo 9: a delegacao e reavaliada na propria revisao');

  const modes = section(text('.agents/skills/workflows/references/modes.md'), 'Sem subagentes');
  assert.ok(modes, 'modes.md precisa manter a secao "Sem subagentes"');
  assert.match(modes, /exclusiv/i, 'a proibicao continua exclusiva de BRAIN e ALINHAMENTO');
  assert.match(modes, /BRAIN/);
  assert.match(modes, /ALINHAMENTO/);
  assert.match(modes, /sem subagente|nenhum subagente/i, 'a secao enuncia a proibicao');
  assert.match(modes, /todos os demais modos paralelizam|paralelizam\s+por padrao/i, 'todos os demais modos paralelizam por padrao');
  assert.match(modes, /sem\s+teto numerico de subagentes/i, 'sem teto numerico de subagentes');

  // A proibicao do usuario vale em todos os modos e nao expira no meio da tarefa (ressalva da revisao
  // independente: nenhuma assercao fixava essas duas metades).
  assert.match(delegation, /vale para todos os modos[^.]{0,80}nao expira\s+no meio da tarefa/i, 'a proibicao do usuario vale em todos os modos e nao expira');
  assert.match(delegation, /reconferida antes de cada novo despacho/i, 'a proibicao e reconferida antes de cada despacho');
  // Controle negativo do teto: um numero maximo inventado no contrato reprova (A9 era negation-blind).
  assert.doesNotMatch(delegation, /(?:no maximo|limite de|teto de)\s+\d+\s+subagentes/i, 'nenhum teto numerico inventado em delegation.md');
  assert.doesNotMatch(skill, /(?:no maximo|limite de|teto de)\s+\d+\s+subagentes/i, 'nenhum teto numerico inventado em SKILL.md');
  assert.doesNotMatch(modes, /(?:no maximo|limite de|teto de)\s+\d+\s+subagentes/i, 'nenhum teto numerico inventado em modes.md');
});

// A divisao da revisao pertence ao agente principal, nunca ao revisor: no DSH a profundidade de
// delegacao e 1, entao um revisor nao pode dividir a propria revisao. A revisao independente mediu
// que esta regra NAO tinha ancora de teste: trocar a frase por "a divisao pertence ao proprio
// revisor" mantinha a suite verde. Cada clausula abaixo falha se a regra for invertida ou sumir.
test('A11: a divisao da revisao e do agente principal e o revisor nao delega', () => {
  const review = text('.agents/skills/workflows/references/review.md');
  const delegation = text('.agents/skills/workflows/references/delegation.md');
  const modes = text('.agents/skills/workflows/references/modes.md');
  for (const [name, body] of [['review.md', review], ['delegation.md', delegation]]) {
    // A regra nomeia o agente principal como responsavel pela divisao, nas duas redacoes usadas.
    assert.match(body, /(?:divisao da revisao pertence ao \*\*agente principal\*\*|Quem divide a revisao e o agente principal)/i,
      `${name}: a divisao da revisao pertence ao agente principal`);
    // Controle negativo: inverter a regra (atribuir a divisao ao revisor) reprova.
    assert.doesNotMatch(body, /divisao da revisao pertence ao (?:proprio )?revisor/i,
      `${name}: a divisao nao pode ser atribuida ao revisor`);
  }
  // O revisor nao delega e nao abre subagentes. A negacao tem que estar DECLARADA: o controle
  // negativo exige a afirmacao direta, sem negacao entre o sujeito e o verbo, para nao reprovar a
  // propria frase correta ("o revisor nao delega ... e o agente principal abre subagentes").
  for (const [name, body] of [['review.md', review], ['delegation.md', delegation]]) {
    assert.match(body, /revisor(?:.|\n){0,30}?(?:nao|nunca)\s+(?:delega|abre)/i,
      `${name}: o revisor nao delega e nao abre subagentes`);
    assert.doesNotMatch(body, /revisor\s+(?:delega|abre\s+subagente)/i,
      `${name}: afirmacao direta de que o revisor delega/abre subagente`);
  }
  // modes.md tambem atribui a divisao ao principal (antes dizia que o revisor despachava frentes).
  assert.match(modes, /Quem divide a revisao e o agente principal/i, 'modes.md: a divisao e do agente principal');
  assert.doesNotMatch(modes, /proprio revisor despacha/i, 'modes.md nao pode voltar a dizer que o revisor despacha frentes');
  // SKILL.md e o contrato carregado pela invocacao: a mesma regra tem de estar ancorada ali, senao
  // inverte-la nesse arquivo (o 4o do mesmo achado) passaria despercebido.
  const skillBody = text('.agents/skills/workflows/SKILL.md');
  assert.match(skillBody, /revisor[\s\S]{0,60}nunca o autor/i, 'SKILL.md: o revisor nunca e o autor');
  assert.doesNotMatch(skillBody, /(?:o )?revisor\s+(?!(?:nao|nunca)\s)(?:divide a revisao|abre (?:um )?subagente)/i,
    'SKILL.md nao pode atribuir a divisao da revisao nem a abertura de subagente ao revisor');
  // Controle pelo EFEITO, nao so pela frase: reescrever o texto mantendo as palavras ancoradas mas
  // permitindo ao revisor subdividir a propria parte e abrir subagentes tem de reprovar. Nenhuma
  // revisao e dividida de dentro dela mesma e nenhum revisor abre outro.
  for (const [name, body] of [['review.md', review], ['delegation.md', delegation]]) {
    assert.match(body, /(?:nenhuma revisao e dividida de\s+dentro dela mesma|divisao de uma revisao nunca e feita de dentro dela)/i,
      `${name}: nenhuma revisao e dividida de dentro dela mesma`);
    // A inexcecao e OBRIGATORIA e declarada no contrato: sem ela, uma clausula aditiva ("quando a
    // parte for grande, o revisor pode dividi-la") conviveria com a regra e passaria a permitir o
    // que ela proibe. A assercao torna a REMOCAO da inexcecao uma falha barulhenta.
    // Residual conhecido e aceito: um teste nao julga prosa arbitraria; se alguem acrescentar uma
    // clausula que contradiga a inexcecao, quem julga e a revisao independente, nao o grep.
    assert.match(body, /Sem excecao[\s\S]{0,200}nenhum revisor (?:divide|subdivide|reparte)/i,
      `${name}: a regra declara a inexcecao (nenhum revisor divide/subdivide/reparte a propria parte)`);
  }
  // O limite do host e declarado como MEDIDO e com os dois nomes: apagar o paragrafo deixaria o
  // contrato prometendo arvore infinita, e nenhum teste citava os nomes nem a medicao.
  assert.match(delegation, /Limite real do host \(medido, nao presumido\)/i, 'delegation.md declara o limite real do host como medido');
  assert.match(delegation, /maxDepth[\s\S]{0,80}\b1\b/i, 'delegation.md declara maxDepth 1');
  assert.match(delegation, /maxActiveSubagents[\s\S]{0,80}\b8\b/i, 'delegation.md declara maxActiveSubagents 8');
  assert.match(delegation, /decisao do operador/i, 'aumentar a capacidade e decisao do operador, nunca do agente');
  // Controle negativo do teto NUMERICO proprio do Workflows: review.md nao pode inventar um limite
  // de revisores (os doesNotMatch de A9 varriam delegation/SKILL/modes, nunca review.md).
  assert.doesNotMatch(review, /(?:no maximo|limite de|teto de)\s+\d+\s+revisor/i,
    'review.md nao pode inventar teto numerico de revisores');
  assert.match(review, /Sem teto numerico proprio do Workflows/i, 'review.md declara que nao ha teto proprio');
  // A revisao final das ligacoes e a clausula que a distingue de uma segunda auditoria completa.
  assert.match(review, /ligacoes entre as partes|ligacoes/i, 'review.md exige a conferencia das ligacoes na revisao final');
  assert.match(review, /sem repetir toda a auditoria/i, 'a revisao final nao repete toda a auditoria');
  // Alteracao pequena e indivisivel continua com um unico revisor.
  assert.match(review, /um unico revisor|um unico revisor de parte/i, 'review.md preserva o revisor unico para a parte indivisivel');
  assert.doesNotMatch(review, /pelo menos dois revisores por tarefa/i, 'review.md nao pode exigir dois revisores para alteracao indivisivel');
});

// REQ-4: lista nativa de tarefas do host. A regra geral vive na secao propria de modes.md e cada
// secao de modo declara uso ou recusa; SKILL.md e AGENTS.md resumem a mesma regra. O detector le a
// SECAO REAL do modo, e o controle negativo prova que ele reprova tanto a remocao da regra num
// modo incluido quanto o aparecimento dela num modo excluido (mesmo desenho do controle de A1).
const todoModes = [
  ['DELIVER', 'DELIVER / BUG.FIX / DEBUG', true],
  ['BUG.FIX', 'DELIVER / BUG.FIX / DEBUG', true],
  ['DEBUG', 'DELIVER / BUG.FIX / DEBUG', true],
  ['AUDIT.FIX', 'AUDIT.FIX', true],
  ['RESEARCH.DEEP', 'RESEARCH.DEEP / REVIEW / BUG.INV', true],
  ['REVIEW', 'RESEARCH.DEEP / REVIEW / BUG.INV', true],
  ['BUG.INV', 'RESEARCH.DEEP / REVIEW / BUG.INV', true],
  ['ALINHAMENTO', 'Sem modo: ALINHAMENTO', false],
  ['BRAIN', 'BRAIN', false],
  ['COMMIT', 'COMMIT', false],
];
const todoUses = /lista nativa de tarefas do host[\s\S]{0,60}?deve ser usada/i;
const todoRefuses = /nao abra a lista nativa de tarefas do host/i;
const todoCompliant = (body, included) => (included
  ? todoUses.test(body)
  : !todoUses.test(body) && todoRefuses.test(body));

test('A12: lista nativa de tarefas do host nos sete modos incluidos e recusada nos tres excluidos', () => {
  // Controle negativo primeiro: sem ele, um detector quebrado deixaria as assercoes verdes.
  const useLine = 'A lista nativa de tarefas do host deve ser usada para mostrar andamento real.';
  const refuseLine = 'Nao abra a lista nativa de tarefas do host: o modo e git-only.';
  assert.equal(todoCompliant(useLine, true), true, 'controle: modo incluido com a regra e aceito');
  assert.equal(todoCompliant(refuseLine, false), true, 'controle: modo excluido com a recusa e aceito');
  assert.equal(todoCompliant('Execute, prove e revise sem lista.', true), false,
    'controle negativo: a regra sumindo de um modo incluido tem de reprovar');
  assert.equal(todoCompliant(`${refuseLine} ${useLine}`, false), false,
    'controle negativo: a regra aparecendo num modo excluido tem de reprovar');

  const modes = text('.agents/skills/workflows/references/modes.md');
  for (const [mode, heading, included] of todoModes) {
    const body = section(modes, heading);
    assert.ok(body, `modes.md precisa da secao "${heading}" (modo ${mode})`);
    if (included) {
      assert.ok(todoUses.test(body),
        `${mode}: a secao "${heading}" precisa mandar usar a lista nativa de tarefas do host`);
    } else {
      assert.ok(!todoUses.test(body),
        `${mode}: a secao "${heading}" nao pode mandar usar a lista nativa de tarefas do host`);
      assert.match(body, todoRefuses,
        `${mode}: a secao "${heading}" precisa declarar que a lista nativa nao e aberta`);
    }
    assert.equal(todoCompliant(body, included), true, `regra da lista nativa no modo ${mode}`);
  }

  // Regra geral (secao propria): andamento x livro, permissao, progresso real, gatilhos de
  // atualizacao, economia de chamadas, lista por subagente e reconstrucao por turno no DSH, com a
  // mecanica de todo_write referenciada em hooks.md em vez de repetida aqui.
  const general = section(modes, 'Lista nativa de tarefas do host');
  assert.ok(general, 'modes.md precisa de uma secao propria para a regra geral da lista nativa');
  for (const [pattern, why] of [
    [/livro continua sendo a fonte/i, 'o livro continua sendo a fonte das exigencias, autorizacoes e provas'],
    [/nao concede permissao/i, 'atualizar a lista nao concede permissao'],
    [/pending[\s\S]{0,80}completed/i, 'nao deixar tudo pending ate o fim para marcar tudo completed no final'],
    [/etapa termina/i, 'atualiza quando uma etapa termina'],
    [/outra comeca/i, 'atualiza quando outra etapa comeca'],
    [/trabalho novo/i, 'atualiza quando surge trabalho novo'],
    [/bloqueia/i, 'atualiza quando um item bloqueia'],
    [/a cada ferramenta/i, 'evita chamada a cada ferramenta sem mudanca de progresso'],
    [/cada\s+subagente cuida da propria lista/i, 'cada subagente cuida da propria lista'],
    [/novo turno/i, 'no DSH a lista e reconstruida no comeco de cada novo turno da tarefa'],
    [/hooks\.md/, 'a mecanica do DSH fica referenciada em hooks.md'],
  ]) assert.match(general, pattern, `regra geral da lista nativa: ${why}`);

  // Cadencia e fechamento: a regra dizia ONDE usar a lista, mas nao QUANDO atualizar nem que era
  // preciso fechar. Medido em sessao real: a lista era declarada e nunca mais tocada, porque o dever
  // de cadencia so existia nas referencias profundas e nao no resumo que sempre alcanca o agente.
  // As ancoras abaixo reprovavam o texto de entao -- a cadencia aparecia DUAS vezes (a segunda
  // repetindo o inicio da primeira, com a frase anterior truncada em "evitando") e nada exigia
  // fechar os itens concluidos antes da resposta final. Padrao solto (/etapa termina/) passava verde
  // sobre o texto quebrado; por isso aqui a cadencia e contada e a frase truncada e proibida.
  const generalFlat = general.replace(/\s+/g, ' ');
  assert.equal((generalFlat.match(/atualize quando uma etapa termina/gi) || []).length, 1,
    'a cadencia da lista nativa deve ser dita exatamente uma vez, sem duplicacao');
  assert.doesNotMatch(generalFlat, /evitando\s+Atualize quando/i,
    'frase truncada na cadencia da lista nativa: "evitando" orfao seguido da repeticao da mesma instrucao');
  assert.match(generalFlat, /feche os itens concluidos antes da resposta final/i,
    'a regra da lista nativa precisa exigir fechar os itens concluidos antes da resposta final');
  assert.match(generalFlat, /terminou nao pode continuar `?in_progress`?/i,
    'a regra da lista nativa precisa proibir item que terminou de continuar em andamento');
  // Clausula nova sem cobertura ate aqui: trocar por "sem marcar a etapa seguinte" mantinha o A12
  // verde (medido com mutacao real). O gatilho de cadencia so vale se a etapa seguinte for marcada.
  assert.match(generalFlat, /marcando a etapa seguinte como em andamento/i,
    'a regra da lista nativa precisa mandar marcar a etapa seguinte como em andamento');

  // Espelho em SKILL.md e AGENTS.md: o resumo e o canal que alcanca o subagente; apagar a regra dos
  // dois deixaria a suite verde sem nenhuma instrucao de lista nativa fora de modes.md.
  const skill = text('.agents/skills/workflows/SKILL.md');
  assert.match(skill, /lista nativa de tarefas do host/i, 'SKILL.md precisa resumir a regra da lista nativa');
  assert.match(skill, /nunca em ALINHAMENTO, BRAIN ou COMMIT/i, 'SKILL.md precisa preservar os tres modos excluidos');
  assert.match(skill, /livro segue fonte/i, 'SKILL.md precisa preservar o livro como fonte');
  assert.match(skill, /`modes\.md`/, 'SKILL.md precisa apontar a fonte detalhada da regra');
  // O resumo precisa carregar a CADENCIA e o FECHAMENTO, nao so "onde usar": o subagente nao recebe o
  // corpo do SKILL.md por padrao, entao o resumo e o unico canal que alcanca os filhos.
  assert.match(skill.replace(/\s+/g, ' '), /atualize a cada etapa concluida[\s\S]{0,120}?feche os itens concluidos antes da resposta final/i,
    'SKILL.md precisa resumir a cadencia (atualizar a cada etapa) e o fechamento (fechar antes da resposta final)');
  // Cobria modes.md e AGENTS.md, mas nao o SKILL.md: medido com mutacao real, apagar a proibicao aqui
  // deixava o A12 verde, e o resumo do SKILL.md e o canal que o filho recebe quando a skill e injetada.
  assert.match(skill.replace(/\s+/g, ' '), /sem deixar item em andamento que ja terminou/i,
    'SKILL.md precisa proibir item em andamento que ja terminou');

  const agents = text('AGENTS.md');
  assert.match(agents, /lista nativa de tarefas do host/i, 'AGENTS.md precisa resumir a regra da lista nativa');
  assert.match(agents, /nunca em `ALINHAMENTO`, `BRAIN` ou `COMMIT`/i, 'AGENTS.md precisa preservar os tres modos excluidos');
  assert.match(agents, /andamento real/i, 'AGENTS.md precisa preservar o andamento real');
  assert.match(agents, /sem substituir o[\s\S]{0,20}livro/i, 'AGENTS.md precisa preservar o livro como fonte');
  assert.match(agents, /references\/modes\.md/, 'AGENTS.md precisa apontar a fonte detalhada da regra');
  assert.match(agents.replace(/\s+/g, ' '), /atualize a cada etapa concluida/i,
    'o bloco gerenciado do AGENTS.md precisa mandar atualizar a lista a cada etapa concluida');
  assert.match(agents.replace(/\s+/g, ' '), /feche os itens concluidos antes da resposta final/i,
    'o bloco gerenciado do AGENTS.md precisa mandar fechar os itens concluidos antes da resposta final');
  // Sem esta ancora a clausula existe no resumo mas nada a protege: medido com mutacao real -- trocar
  // "sem deixar item em andamento que ja" por "podendo deixar..." NAO reprovava o A12.
  assert.match(agents.replace(/\s+/g, ' '), /sem deixar item em andamento que ja terminou/i,
    'o bloco gerenciado do AGENTS.md precisa proibir item em andamento que ja terminou');

  // O fato medido do host vive em hooks.md e era o UNICO arquivo tocado sem cobertura: medido com
  // mutacao real, inverter "nada o re-injeta" ou afirmar que o `exclude` esta ATIVO mantinha o A12
  // verde -- e "exclude ativo" foi exatamente o erro que a revisao independente reprovou. As ancoras
  // abaixo existem para que o texto so possa dizer o que o bundle mostra.
  const hooksTexto = text('.agents/skills/workflows/references/hooks.md').replace(/\s+/g, ' ');
  assert.match(hooksTexto, /nada o re-injeta no turno seguinte/i,
    'hooks.md precisa registrar que nada re-injeta a lista no turno seguinte');
  assert.match(hooksTexto, /`todo_write` \*\*e\*\* rastreado pelo lembrete de repeticao/i,
    'hooks.md precisa registrar que o todo_write E rastreado pelo lembrete de repeticao');
  assert.match(hooksTexto, /README do plugin e \*\*exemplo\*\*/i,
    'hooks.md precisa qualificar o exclude do README como exemplo, nao como configuracao ativa');
  assert.doesNotMatch(hooksTexto, /excluido do lembrete|anti-lembrete/i,
    'hooks.md nao pode afirmar que o todo_write esta excluido do lembrete de repeticao');
  assert.match(hooksTexto, /invariant e \*\*silencioso quanto a itens em andamento\*\*/i,
    'hooks.md precisa registrar que o invariant e silencioso quanto a itens em andamento');
});

// ---------------------------------------------------------------- layer A+: ciclo do contrato
//
// Estes casos travam as clausulas do "Ciclo" do SKILL.md e a mesma regra em modes.md. Cada um
// ancora nos TERMOS EXATOS escritos no contrato (nao em variacoes plausiveis) e traz um controle
// negativo que falha se a clausula sumir ou for substituida pela redacao antiga. Reaproveitam os
// helpers desta suite (`text`, `section`, `paragraphs`): o helper `text` recebe o caminho relativo,
// diferente de `text()` de A1-A12, que ja resolve o contrato por `WF_CONTRACT_ROOT`.

const skillRel = '.agents/skills/workflows/SKILL.md';
const modesRel = '.agents/skills/workflows/references/modes.md';
// A secao do ciclo e lida INTEIRA (nao por `section`, que corta no proximo `## `): as linhas da
// tabela do ciclo vivem ate o fim do bloco, e um corte por heading esconderia a clausula real.
const cicloBlock = () => {
  const lines = text(skillRel).split(/\r?\n/);
  const start = lines.findIndex(l => /^##\s+Ciclo/i.test(l));
  assert.ok(start >= 0, 'SKILL.md precisa de uma secao "## Ciclo"');
  const rest = lines.slice(start + 1).findIndex(l => /^##\s/.test(l));
  return lines.slice(start, rest < 0 ? undefined : start + 1 + rest).join('\n');
};
// A tabela do ciclo: cada linha de dados vira { fase, exige }. Uma clausula apagada some daqui.
const cicloRows = () => cicloBlock().split(/\r?\n/)
  .filter(l => /^\|\s*\S/.test(l) && !/^\|\s*-+/.test(l) && !/^\|\s*Fase\s*\|/.test(l))
  .map(l => l.replace(/^\||\|$/g, '').split('|').map(c => c.trim()))
  .map(([fase, exige]) => ({ fase, exige }));

// A13: preparo declara o que sera entregue e quem o prepara. As quatro grandezas do pedido
// (resultado esperado, area afetada, riscos decisivos, verificacao suficiente) e a passagem pelo
// estrategista tem de estar no ciclo; a redacao antiga ("resultado observavel, dependencias") nao.
test('A13: o preparo declara resultado esperado, area afetada, riscos decisivos e verificacao suficiente', () => {
  const preparar = cicloRows().find(r => /^Preparar/i.test(r.fase));
  assert.ok(preparar, 'a tabela do Ciclo precisa da fase Preparar');
  for (const [pattern, why] of [
    [/resultado esperado/i, 'nomeia o resultado esperado'],
    [/area afetada/i, 'nomeia a area afetada'],
    [/riscos decisivos/i, 'nomeia os riscos decisivos'],
    [/verificacao suficiente/i, 'exige uma verificacao suficiente'],
    [/antes de implementar/i, 'define isso antes de implementar'],
  ]) assert.match(preparar.exige, pattern, `preparo (SKILL.md): ${why}`);
  assert.match(preparar.exige, /estrategista/i, 'a fase Preparar aponta o estrategista');

  // Controle negativo: a redacao antiga (que nao fixava resultado esperado nem riscos) reprova.
  assert.doesNotMatch(preparar.exige, /resultado observavel[^.]{0,40}dependencias/i,
    'controle negativo: o preparo nao pode voltar a "resultado observavel, dependencias" sem as novas grandezas');
});

// A14: achado -> causa + variantes. O reparo nao pode se limitar ao exemplo exato do revisor.
test('A14: achado pede a causa e as variantes proximas, nao apenas o exemplo do revisor', () => {
  const achar = cicloRows().find(r => /Achar a causa/i.test(r.fase));
  assert.ok(achar, 'a tabela do Ciclo precisa da fase "Achar a causa"');
  for (const [pattern, why] of [
    [/apos um achado/i, 'parte de um achado'],
    [/corrija a causa/i, 'manda corrigir a causa'],
    [/confira variantes/i, 'manda conferir as variantes'],
    [/mesma logica/i, 'as variantes compartilham a mesma logica'],
  ]) assert.match(achar.exige, pattern, `achado -> causa (SKILL.md): ${why}`);
  // Controle negativo: limitar o reparo ao exemplo exato e exatamente o que a clausula proibe.
  assert.doesNotMatch(achar.exige, /apenas o exemplo|somente o exemplo/i,
    'controle negativo: o ciclo nao pode mandar reparar apenas o exemplo apresentado');
});

// A15: recusa E preservacao, as duas metades no mesmo lugar, e a mesma fase Provar declara o padrao
// de prova por impacto (a suite completa nao e obrigatoria). O detalhe proporcional vive em proof.md
// (caso A19) e a revisao correspondente em A8: aqui fica so a linha do contrato.
test('A15: a prova confirma a recusa do caso incorreto e a preservacao dos casos corretos', () => {
  const provar = cicloRows().find(r => /^Provar/i.test(r.fase));
  assert.ok(provar, 'a tabela do Ciclo precisa da fase Provar');
  assert.match(provar.exige, /recusa dos casos incorretos/i, 'confirma a recusa do caso incorreto');
  assert.match(provar.exige, /preservacao dos corretos/i, 'confirma a preservacao dos casos corretos');
  // Controle negativo: so a recusa, ou so a preservacao, nao fecha a clausula.
  assert.doesNotMatch(provar.exige, /apenas a recusa|somente a recusa/i,
    'controle negativo: a clausula nao pode exigir so a recusa');

  const impacto = [
    [/selecao por impacto e a suite completa nao e obrigatoria/i, 'declara a selecao por impacto e nega a obrigacao da suite completa'],
    [/cobertura especifica suficiente basta/i, 'aceita cobertura especifica suficiente no fechamento'],
    [/execucao integral so vem de pedido explicito/i, 'reserva a execucao integral ao pedido explicito'],
  ];
  for (const [pattern, why] of impacto) assert.match(provar.exige, pattern, `fase Provar (SKILL.md): ${why}`);
  // Controle negativo do oposto: inverter a clausula para "suite completa obrigatoria" reprova.
  assert.doesNotMatch(provar.exige, /suite completa (?:e|como) obrigatoria|exija a suite completa|repita a suite completa/i,
    'controle negativo: a suite completa nao pode virar obrigatoria na fase Provar');
  // Controle de vacuidade: as ancoras acima dependem do texto literal; sem ele (clausula removida)
  // e sem a inversao, o conjunto nao pode continuar casando.
  const invertido = provar.exige.replace(/selecao por impacto e a suite completa nao e obrigatoria/i,
    'a suite completa e obrigatoria em todo fechamento');
  assert.ok(impacto.some(([pattern]) => !pattern.test(invertido)),
    'controle negativo: a inversao da clausula tem de derrubar alguma ancora da fase Provar');
});

// A16: mesma familia de falhas reabre a abordagem com o estrategista, sem limite de revisoes e sem
// autorizar aprovacao defeituosa. As duas metades da salvaguarda tem ancora propria.
test('A16: mesma familia de falhas pede reavaliar com o estrategista, sem limite de revisoes nem aprovacao defeituosa', () => {
  const skill = text(skillRel);
  const reavaliar = cicloRows().find(r => /Reavaliar|Revisar e reavaliar/i.test(r.fase));
  assert.ok(reavaliar, 'a tabela do Ciclo precisa da fase de reavaliacao');
  assert.match(reavaliar.exige, /mesma familia de falhas reaparecer/i, 'nomeia a mesma familia de falhas');
  assert.match(reavaliar.exige, /reconsidere com o estrategista/i, 'manda reconsiderar com o estrategista');
  assert.match(reavaliar.exige, /sem limite de revisoes/i, 'nao cria limite de revisoes');
  assert.match(reavaliar.exige, /sem aprovar algo defeituoso/i, 'nao autoriza aprovar algo defeituoso');

  // Controle negativo: a salvaguarda so vale com as DUAS metades; um limite DECLARADO (sem negacao
  // imediatamente antes), ou uma licenca para aprovar defeito, reprova.
  assert.doesNotMatch(reavaliar.exige, /(?<!sem\s)limite de revisoes|teto de revisoes/i,
    'controle negativo: a clausula nao pode declarar limite de revisoes');
  assert.match(reavaliar.exige, /sem limite de revisoes/i, 'a clausula nega explicitamente o limite');
  assert.doesNotMatch(reavaliar.exige, /autoriza aprovar|pode aprovar algo defeituoso/i,
    'controle negativo: nada autoriza aprovar algo defeituoso');
  // Fonte unica: a reavaliacao detalhada vive no ciclo; review.md/proof.md nao repetem a frase.
  for (const rel of ['.agents/skills/workflows/references/review.md', '.agents/skills/workflows/references/proof.md']) {
    assert.doesNotMatch(text(rel), /mesma familia de falhas reaparecer/i,
      `${rel} nao pode duplicar a clausula de reavaliacao`);
  }
});

// A17: o estrategista entra depois de uma leitura inicial curta e antes de implementar, devolve o
// plano pedido, e o principal nao faz outro planejamento completo nem pede auditoria ampla.
test('A17: o estrategista participa no preparo e devolve modulos, rota, frentes, riscos e provas', () => {
  const skill = text(skillRel);
  const preparar = cicloRows().find(r => /^Preparar/i.test(r.fase));
  assert.ok(preparar, 'a tabela do Ciclo precisa da fase Preparar');
  for (const [pattern, why] of [
    [/leitura inicial curta/i, 'entra depois de uma leitura inicial curta'],
    [/antes de implementar|antes da implementacao/i, 'entra antes de implementar'],
    [/recebe pedido, contexto e limites/i, 'recebe o pedido, o contexto e os limites'],
    [/modulos afetados/i, 'devolve os modulos afetados'],
    [/rota mais direta/i, 'devolve a rota mais direta'],
    [/frentes independentes/i, 'devolve as frentes independentes'],
    [/riscos/i, 'devolve os riscos decisivos'],
    [/provas/i, 'devolve as provas suficientes'],
  ]) assert.match(preparar.exige, pattern, `estrategista (SKILL.md): ${why}`);
  // As duas recusas do principal, que impedem o estrategista de virar outro planejamento.
  assert.match(skill, /sem outro planejamento completo/i, 'o principal nao faz outro planejamento completo');
  assert.match(skill, /nem auditoria ampla/i, 'o principal nao pede auditoria ampla ao estrategista');
  assert.match(skill, /estrategista nao escreve produto/i, 'o estrategista nao escreve produto');
  assert.match(skill, /descoberta relevante invalidar a abordagem/i, 'o estrategista volta quando a abordagem e invalidada');
});

// A18: modes.md aplica a mesma regra preservando as permissoes, e deixa explicito que investigar ou
// revisar nao autoriza implementar em modo somente-leitura.
test('A18: modes.md preserva permissoes e nega que investigar ou revisar autorize implementar', () => {
  const modes = text(modesRel);
  assert.match(modes, /Investigar ou revisar nao autoriza implementar/i,
    'modes.md declara que investigar ou revisar nao autoriza implementar');
  assert.match(modes, /modo somente-leitura o\s+trabalho para no diagnostico e na evidencia/i,
    'modes.md para o trabalho no diagnostico em modo somente-leitura');
  assert.match(modes, /sem converter achado em reparo/i, 'modes.md nao converte achado em reparo');
  assert.match(modes, /conferencia de causa e variantes proximas e proporcional ao risco e ao\s+alcance/i,
    'modes.md marca a conferencia de causa/variantes como proporcional ao risco');

  // As permissoes da tabela de SKILL.md seguem intactas (a mesma checagem de A3, reconferida aqui
  // porque a clausula nova fala em modo somente-leitura e nao pode afrouxar nenhum modo).
  const rows = [...text(skillRel).matchAll(/^\| ([A-Z.]+) \| (no-write|write|git-only) \| (.+) \|$/gm)]
    .map(m => [m[1], m[2]]);
  assert.deepEqual(Object.fromEntries(rows), {
    'RESEARCH.DEEP': 'no-write', DELIVER: 'write', REVIEW: 'no-write', COMMIT: 'git-only',
    'BUG.INV': 'no-write', 'BUG.FIX': 'write', DEBUG: 'write', 'AUDIT.FIX': 'write', BRAIN: 'no-write',
  }, 'a clausula nova nao pode alterar a permissao de nenhum modo');

  // Controle negativo: a redacao antiga (que so dizia "nao concede permissao" para a lista de
  // tarefas) nao substitui esta clausula; e nenhuma variante autoriza implementar a partir de
  // investigacao ou revisao.
  assert.doesNotMatch(modes, /revisar autoriza implementar|investigar autoriza implementar/i,
    'controle negativo: investigar/revisar nao podem autorizar implementar');
  const modesSection = section(modes, 'Sem modo: ALINHAMENTO');
  assert.ok(modesSection, 'modes.md precisa manter a secao "Sem modo: ALINHAMENTO"');
  assert.match(modesSection, /nem converter investigacao em implementacao/i,
    'a secao de ALINHAMENTO preserva a negacao de conversao');
});

// A19: o padrao de prova por impacto vive na secao "Quando rodar o que" de proof.md, na redacao do
// caso A15 (SKILL.md) e no fluxo de revisao (A8). Cada clausula tem ancora propria com os TERMOS
// EXATOS do contrato; os controles negativos provam que remover a clausula -- e nao apenas
// reescreve-la -- derruba a suite, e que nenhuma variante reabilita a suite completa obrigatoria.
test('A19: proof.md fixa a prova por impacto, o reuso proporcional e a cobertura honesta', () => {
  const proof = text('.agents/skills/workflows/references/proof.md');
  const body = section(proof, 'Quando rodar o que');
  assert.ok(body, 'proof.md precisa da secao "Quando rodar o que" para a politica de prova');

  const clausulas = [
    [/A selecao por impacto e o \*\*padrao\*\*/i,
      'a selecao por impacto e o padrao'],
    [/cobertura especifica suficiente/i,
      'o fechamento aceita cobertura especifica suficiente'],
    [/nao e exigida automaticamente/i,
      'a execucao completa nao e exigida automaticamente'],
    [/pedido explicito do usuario/i,
      'a execucao completa fica reservada ao pedido explicito do usuario'],
    [/alcance amplo com \*\*justificativa\*\*/i,
      'mudanca de alcance amplo exige justificativa'],
    [/nunca por nome ou caminho fixo de projeto/i,
      'a selecao vale por configuracao, nunca por nome/caminho fixo de projeto'],
    [/\*\*comando\*\* da suite, a \*\*definicao relevante\*\* dela e os \*\*arquivos que ela cobre\*\*/i,
      'o reuso depende de comando, definicao relevante e arquivos cobertos'],
    [/arquivo \*\*sem relacao\*\* com a cobertura dela \*\*nao\*\* a invalida/i,
      'edicao sem relacao com a cobertura nao invalida a prova'],
    [/mudar o comando, a configuracao relevante ou algum arquivo coberto invalida somente aquela prova/i,
      'a invalidacao e proporcional: so a prova do que mudou'],
    [/\*\*exatamente quais testes e quais arquivos\*\* foram cobertos/i,
      'a cobertura registrada nomeia exatamente testes e arquivos'],
    [/nunca apresente um teste parcial como execucao da suite completa/i,
      'teste parcial nunca e apresentado como suite completa'],
    [/\*\*ausentes ou falhos\*\* continuam bloqueando o fechamento/i,
      'testes ausentes ou falhos continuam bloqueando'],
    [/valem para a \*\*parte alterada\*\*, nao cerimonialmente para o repositorio inteiro/i,
      'RED/GREEN, mutacao e superficies ao vivo valem para a parte alterada'],
    // A definicao de "depois da ultima edicao" E a regra de reuso: a edicao que invalida e a que
    // afeta a cobertura, nunca qualquer edicao do repositorio. Sem esta clausula, a frase que decide
    // QUANDO uma prova vence podia ser apagada com a suite verde (antes deste caso, grep por
    // "rodou depois"/"ultima edicao"/"vencido" nao encontrava nenhum pino).
    [/\*\*A verificacao que conta e a que rodou depois da ultima edicao:\*\* o que foi conferido antes da mudanca esta vencido por ela, independentemente de ter passado\./i,
      'a prova vencida pela ultima edicao que a afeta deixa de vencer'],
  ];
  for (const [pattern, why] of clausulas) assert.match(body, pattern, `proof.md: ${why}`);

  // Controles negativos: cada inversao plausivel da politica tem de derrubar a ancora correspondente.
  const inversoes = [
    [/A selecao por impacto e o \*\*padrao\*\*/i, 'a suite completa e a regra',
      'a selecao por impacto deixou de ser o padrao'],
    [/nao e exigida automaticamente/i, 'e sempre exigida automaticamente',
      'a execucao completa voltou a ser obrigatoria'],
    [/arquivo \*\*sem relacao\*\* com a cobertura dela \*\*nao\*\* a invalida/i,
      'qualquer arquivo alterado invalida toda prova', 'a invalidacao deixou de ser proporcional'],
    [/nunca apresente um teste parcial como execucao da suite completa/i,
      'apresente o teste parcial como execucao da suite completa',
      'a cobertura declarada deixou de ser honesta'],
    [/\*\*ausentes ou falhos\*\* continuam bloqueando o fechamento/i,
      'testes ausentes ou falhos deixam de bloquear', 'o bloqueio por teste ausente/falho sumiu'],
    // Controle negativo da definicao de "depois da ultima edicao": se a frase passar a dizer que
    // QUALQUER edicao vence a prova, o pino tem de cair -- e o que separa a regra correta da leitura
    // errada (edicao sem relacao com a cobertura nao invalida nada).
    [/\*\*A verificacao que conta e a que rodou depois da ultima edicao:\*\* o que foi conferido antes da mudanca esta vencido por ela, independentemente de ter passado\./i,
      '**A verificacao que conta e a que rodou depois de qualquer edicao:** o que foi conferido antes de qualquer mudanca esta vencido por ela.',
      'a frase deixou de exigir que a edicao AFETE a cobertura'],
  ];
  for (const [pattern, replacement, why] of inversoes) {
    const invertido = body.replace(pattern, replacement);
    assert.notEqual(invertido, body, `controle negativo inaplicavel (ancora ausente): ${why}`);
    assert.ok(!pattern.test(invertido), `controle negativo falhou: ${why}`);
  }

  // Fonte unica: a politica nao pode ser espalhada de volta por outros arquivos de referencia.
  for (const rel of ['.agents/skills/workflows/references/review.md', '.agents/skills/workflows/references/commit.md']) {
    assert.doesNotMatch(text(rel), /cobertura especifica suficiente|nao e exigida automaticamente/i,
      `${rel} nao pode duplicar a politica de prova por impacto de proof.md`);
  }
});

// A20: a Regra 6 do SKILL.md estava CORROMPIDA desde 69451da -- "sem teto numerico arbitrario."
// terminava a frase e um fragmento orfao ("sem atrasar frente paralela e sem sacrificar
// paralelismo util.") recomecava sem sujeito, repetindo a instrucao. Os pinos existentes so
// exigiam as FRASES soltas (A7/A10), entao passavam VERDE sobre o texto quebrado: a suite media
// presenca, nao coesao. Este caso exige a leitura continua: o teto, o despacho sem atraso e a
// preservacao do paralelismo tem de estar na MESMA frase, sem paragrafo orfao no meio.
test('A20: a Regra 6 e uma frase continua, sem o fragmento orfao que a corrompia', () => {
  const skill = text('.agents/skills/workflows/SKILL.md');
  const regra6 = skill.split(/\r?\n/).filter(l => !/^\s*$/.test(l))
    .join(' ').match(/6\.\s+\*\*Velocidade com paralelismo[\s\S]*?\(\s*`?delegation\.md`?\s*\)\./);
  assert.ok(regra6, 'SKILL.md precisa manter a Regra 6 delimitada (regra 6 ate delegation.md)');
  const corpo = regra6[0].replace(/\s+/g, ' ');

  // As tres grandezas continuam presentes...
  assert.match(corpo, /sem teto numerico arbitrario/i, 'a Regra 6 declara o teto nao arbitrario');
  assert.match(corpo, /sem atrasar frente paralela/i, 'a Regra 6 preserva o despacho sem atraso');
  assert.match(corpo, /sem sacrificar paralelismo util/i, 'a Regra 6 preserva o paralelismo util');

  // ...e agora LIGADAS: nada de ponto final antes do "sem atrasar" que reiniciava a instrucao.
  assert.doesNotMatch(corpo, /arbitrario\.\s+sem atrasar/i,
    'controle negativo: o fragmento orfao ("arbitrario." + "sem atrasar") nao pode voltar');
  assert.match(corpo, /sem teto numerico arbitrario e sem atrasar frente paralela/i,
    'a coesao exige "arbitrario e sem atrasar" na mesma frase (a corrupcao quebrava aqui)');

  // Controle de vacuidade: reinserir o ponto final derruba a ancora de coesao acima.
  const quebrado = corpo.replace('sem teto numerico arbitrario e sem atrasar',
    'sem teto numerico arbitrario. sem atrasar');
  assert.ok(!/sem teto numerico arbitrario e sem atrasar/i.test(quebrado),
    'controle negativo: reintroduzir a quebra tem de derrubar a ancora de coesao');
});

// A21: a secao "Metricas de fechamento" pedia registrar tempo/rodadas no livro como se fosse
// obrigacao de fechamento, mas NENHUM gate le essas decisoes (verificado em wf-gate.mjs). Regra
// sem consumidor e cerimonia: o texto passa a declarar que e observabilidade, nao gate. O pino
// exige a declaracao explicita e proibe a volta da redacao que a apresentava como obrigacao.
test('A21: as metricas de fechamento sao observabilidade, nao um gate', () => {
  const proof = text('.agents/skills/workflows/references/proof.md');
  assert.match(proof, /Metricas de fechamento/i, 'proof.md mantem a secao de metricas');
  assert.match(proof, /nao um gate/i, 'a secao declara explicitamente que nao e gate');
  assert.match(proof, /nenhum gate le\s+essas decisoes/i, 'a secao diz que nenhum gate le as decisoes');
  assert.match(proof, /quando o relatorio for pedido/i, 'o registro e condicionado ao relatorio pedido');
  // Controle negativo: a redacao antiga (obrigacao de registro) nao pode voltar.
  assert.doesNotMatch(proof, /Registre ali \*\*tempo total\*\*/i,
    'controle negativo: a obrigacao de registrar metricas como gate nao pode voltar');
});

// ---------------------------------------------------------------- layer B: real scripts
const forgedBook = (f, mode) => {
  const original = fs.readFileSync(f.request, 'utf8');
  write(f.file, { schema: 1, mode, id: 'forged', goal: 'g', origin: 'o', author: 'a', repo: f.repo, scratch: f.scratch,
    requestFile: f.request, originalRequest: original, requestSha256: crypto.createHash('sha256').update(original).digest('hex'),
    revision: 1, compactions: 0, deliveries: [], scope: [], needs: [], authorizations: [], decisions: [], blocks: [], runs: [] });
  return f;
};
const guard = (f, argv, extra = []) => call('guard', '--repo', f.repo, '--scratch', f.scratch,
  '--command-json', JSON.stringify(argv), ...extra);

test('B6: BRAIN/ALINHAMENTO nao criam livro e nenhuma ferramenta aceita livro forjado nesses modos', async () => {
  for (const mode of ['BRAIN', 'ALINHAMENTO']) {
    const plain = fixture(), spec = read(plain.spec); spec.mode = mode; write(plain.spec, spec);
    refused(call('ledger', 'init', '--file', plain.file, '--spec', plain.spec), /proibido/);
    assert.equal(fs.existsSync(plain.file), false, `init nao pode criar livro em ${mode}`);

    // Same book content, only the mode is forbidden: every reader must refuse to attach to it.
    const f = forgedBook(fixture(), mode), expected = new RegExp(`Livro proibido no modo ${mode}`);
    refused(call('ledger', 'show', '--file', f.file), expected);
    refused(call('ledger', 'next', '--file', f.file, '--text', 'seguir'), expected);
    refused(call('watch', '--ledger', f.file, '--timeout', '5', '--command-json', JSON.stringify(assertion(f))), expected);
    refused(call('gate', '--ledger', f.file, '--table', path.join(f.root, 'table.md')), expected);
    refused(call('handoff', '--ledger', f.file, '--output', path.join(f.root, 'handoff.md')), expected);
    assert.equal(read(f.file).revision, 1, 'recusa nao pode mutar o livro');
  }
});

test('B7: diagnostico mutante dentro do scratch declarado passa; escrita no repo fora do escopo e recusada', () => {
  const f = fixture(), scope = path.join(f.root, 'scope.json');
  write(scope, JSON.stringify(['work.txt']));

  const inside = guard(f, ['touch', path.join(f.scratch, 'diag.txt')], ['--scope', scope]);
  ok(inside);
  assert.equal(JSON.parse(inside.out).decision, 'allow', 'diagnostico no scratch declarado e permitido');

  const outside = guard(f, ['touch', path.join(f.repo, 'other.txt')], ['--scope', scope]);
  refused(outside, /Fora da tarefa: other\.txt/);
  assert.equal(fs.existsSync(path.join(f.repo, 'other.txt')), false, 'escrita fora do escopo nao pode ocorrer');

  ok(guard(f, ['touch', path.join(f.repo, 'work.txt')], ['--scope', scope]));

  // Protected paths stay protected even when a broad scope lists them.
  const wide = path.join(f.root, 'wide.json');
  write(wide, JSON.stringify(['work.txt', '.git/config']));
  refused(guard(f, ['touch', path.join(f.repo, '.git', 'config')], ['--scope', wide]), /pasta protegida/i);
});

test('B8a: gate recusa arquivo de outra tarefa e o livro recusa escopo invalido', () => {
  const f = init(fixture());
  const paths = path.join(f.root, 'paths.json');
  write(paths, JSON.stringify(['../outside.txt']));
  refused(call('ledger', 'scope', '--file', f.file, '--paths', paths), /Fora da tarefa: \.\.\/outside\.txt/);
  write(paths, JSON.stringify(['work.txt', 'work.txt']));
  refused(call('ledger', 'scope', '--file', f.file, '--paths', paths), /Lista de arquivos invalida/);
  write(paths, JSON.stringify(['/abs.txt']));
  refused(call('ledger', 'scope', '--file', f.file, '--paths', paths), /Caminho relativo invalido/);

  ok(git(f, 'init'));
  write(path.join(f.repo, 'other-task.txt'), 'de outra tarefa\n');
  ok(git(f, 'add', '--', 'work.txt', 'other-task.txt'));
  const table = path.join(f.root, 'table.md');
  ok(call('ledger', 'table', '--file', f.file, '--output', table));
  refused(call('gate', '--ledger', f.file, '--table', table), /Arquivos de outra tarefa no commit: other-task\.txt/);

  // A size exception is also restricted to the declared task files.
  const reason = 'Coesao alta com responsabilidade unica clara e modularizacao real';
  refused(call('ledger', 'size-exception', '--file', f.file, '--path', 'other.txt', '--reason', reason),
    /Excecao de tamanho so para arquivo da tarefa: other\.txt/);
  ok(call('ledger', 'size-exception', '--file', f.file, '--path', 'work.txt', '--reason', reason));
  assert.equal(read(f.file).sizeExceptions['work.txt'].reason, reason);
  refused(call('ledger', 'size-exception', '--file', f.file, '--path', 'work.txt', '--reason', reason),
    /Excecao de tamanho ja registrada: work\.txt/);
});

// A delivery that cites a file outside the book scope cannot be honoured: both `deliver` and
// `gate` refuse paths outside `book.scope`.
test('B8b: entrega citando arquivo fora do escopo do livro e recusada no deliver e no gate', () => {
  const f = init(fixture());
  ok(git(f, 'init'));
  ok(git(f, 'add', '--', 'work.txt'));
  ok(watch(f, assertion(f), ['--test', 'result']));
  const delivery = read(f.file).deliveries[0].id;
  refused(call('ledger', 'deliver', '--file', f.file, '--item', delivery, '--status', 'complete',
    '--where', JSON.stringify(['../escape.txt']), '--tests', JSON.stringify(['result'])),
    /Fora da tarefa: \.\.\/escape\.txt/);

  // Even if forged on disk, gate still refuses the escaping path.
  const book = read(f.file);
  book.deliveries[0].status = 'complete';
  book.deliveries[0].where = ['../escape.txt'];
  book.deliveries[0].tests = ['result'];
  write(f.file, book);

  const prepared = { ...f, table: path.join(f.root, 'table.md'), review: path.join(f.root, 'review.json') };
  approve(prepared);
  refused(gate(prepared), /Fora da tarefa: \.\.\/escape\.txt/);
});

// GAP that moved, and the part that closed it: two deliveries of the same book may still both be
// recorded `complete` claiming the SAME file (no script forbids two writers in one area), but a
// single broad final review may no longer stand in for the independent parts. A book with more
// than one requirement must declare its parts, and each part needs its own read-only reviewer, so
// bundling two requirements behind one wide review stops closing the task.
test('B8c: duas entregas no mesmo arquivo ainda passam, mas exigem revisores de parte distintos', () => {
  const f = init(fixture());
  const addendum = path.join(f.root, 'addendum.txt');
  write(addendum, 'Segunda frente independente com outro resultado observavel.');
  ok(call('ledger', 'add-request', '--file', f.file, '--source', addendum));
  assert.equal(read(f.file).deliveries.length, 2, 'acrescimo deve criar a segunda entrega');

  ok(git(f, 'init'));
  ok(git(f, 'add', '--', 'work.txt'));
  ok(watch(f, assertion(f), ['--test', 'result']));
  for (const delivery of read(f.file).deliveries) {
    ok(call('ledger', 'deliver', '--file', f.file, '--item', delivery.id, '--status', 'complete',
      '--where', JSON.stringify(['work.txt']), '--tests', JSON.stringify(['result'])));
  }
  const claimed = read(f.file).deliveries.filter(d => d.status === 'complete' && d.where.includes('work.txt'));
  assert.equal(claimed.length, 2, 'o livro aceita as duas entregas concluidas no mesmo arquivo (regra ausente)');

  // A revisao final ampla, sozinha, nao fecha mais: falta a revisao independente de cada parte.
  const prepared = { ...f, table: path.join(f.root, 'table.md'), review: path.join(f.root, 'review.json') };
  ok(call('ledger', 'table', '--file', f.file, '--output', prepared.table));
  const writable = read(f.file);
  write(prepared.review, { reviewer: 'revisor-amplo', verdict: 'APROVADA', blockers: [],
    requestSha256: writable.requestSha256, requirementsSha256: writable.requirementsSha256,
    configSha256: hash(fs.existsSync(path.join(f.repo, '.workflows.json')) ? fs.readFileSync(path.join(f.repo, '.workflows.json')) : ''),
    snapshot: snapshot(writable), tableSha256: hash(fs.readFileSync(prepared.table)),
    checkedRequirements: writable.deliveries.map(d => d.id), checkedControls: [], scores,
    startedAt: '2026-10-15T11:00:00.000Z', finishedAt: '2026-10-15T11:05:00.000Z' });
  refused(call('ledger', 'review', '--file', f.file, '--evidence', prepared.review),
    /nenhuma parte de revisao declarada/);

  // Declaradas as partes, cada exigencia pertence a UMA parte -- o arquivo compartilhado segue
  // permitido, mas cada parte tem o proprio revisor e a final so confere as ligacoes.
  const shared = { id: 'PARTE-1', files: ['work.txt'], requirements: [claimed[0].id] };
  const other = { id: 'PARTE-2', files: ['work.txt'], requirements: [claimed[1].id] };
  parts(f, [shared, other]);
  partReview(f, shared, shared.requirements, { reviewer: 'revisor-1' });
  partReview(f, other, other.requirements, { reviewer: 'revisor-2' });
  const book = read(f.file);
  write(prepared.review, { reviewer: 'revisor-final', verdict: 'APROVADA', blockers: [],
    requestSha256: book.requestSha256, requirementsSha256: book.requirementsSha256,
    configSha256: hash(fs.existsSync(path.join(f.repo, '.workflows.json')) ? fs.readFileSync(path.join(f.repo, '.workflows.json')) : ''),
    snapshot: snapshot(book), tableSha256: hash(fs.readFileSync(prepared.table)),
    checkedRequirements: book.deliveries.map(d => d.id), checkedControls: [], consolidateSurfaces: true,
    connections: ['PARTE-1 e PARTE-2 compartilham work.txt e cada uma responde pela sua exigencia'],
    startedAt: '2026-10-15T11:00:00.000Z', finishedAt: '2026-10-15T11:05:00.000Z' });
  ok(call('ledger', 'review', '--file', f.file, '--evidence', prepared.review));
  const verdict = gate(prepared);
  ok(verdict);
  assert.deepEqual(JSON.parse(verdict.out).parts.map(p => p.reviewer), ['revisor-1', 'revisor-2'],
    'cada parte independente tem o proprio revisor registrado no fechamento');
});
