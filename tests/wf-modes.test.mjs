// MODES-TESTS front: contract consistency of the consultative modes (BRAIN / ALINHAMENTO).
//
// Layer A reads the contract TEXT (references/**, SKILL.md, AGENTS.md, README.md and
// .agents/skills/codegraph/SKILL.md) and checks the harmonised semantics required by the
// request (sections 2, 3, 5.5, 7, 8): CodeGraph preparation is allowed in BRAIN, the
// no-subagent rule is hard and exclusive to both consultative modes, the nine-mode
// permission table is unchanged, ALINHAMENTO is the no-mode default and diagnostics do not
// authorise implementation.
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
import { repoRoot, fixture, init, call, ok, refused, read, write, git, watch, assertion, approve, gate } from './wf-helpers.mjs';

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

  const review = text('.agents/skills/workflows/references/review.md');
  assert.match(review, /Reavaliar a delegacao durante a propria revisao/i, 'review.md passo 9: a delegacao e reavaliada na propria revisao');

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

// KNOWN GAP, documented instead of invented: two deliveries of the same book may both be
// recorded `complete` claiming the SAME file, and the gate still approves. The contract text
// forbids two writers in the same area (`delegation.md`), but no script enforces it. This test
// pins the observed behaviour so the gap is visible and must be reported, not silently assumed.
test('B8c (lacuna conhecida): livro nao impede duas entregas concluidas no mesmo arquivo', () => {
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

  const prepared = { ...f, table: path.join(f.root, 'table.md'), review: path.join(f.root, 'review.json') };
  approve(prepared);
  const verdict = gate(prepared);
  ok(verdict);
  assert.equal(JSON.parse(verdict.out).verdict, 'APROVADO', 'o gate nao detecta o conflito de mesma area');
});
