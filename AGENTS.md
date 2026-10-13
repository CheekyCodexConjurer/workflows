# workflows — Regras do Projeto

- Carregue a skill workflows para `$workflows mode=<MODE>` ou a invocacao nativa
  `/workflows mode=<MODE>` (Codex, Hermes e Antigravity quando disponivel).
  SKILL.md e o contrato; leia as referencias somente conforme o modo/gate.
- Sem modo: ALINHAMENTO somente-leitura; sem arquivos, testes/builds, livro,
  metadados ou alteracao no Git. CodeGraph-first e preparacao autorizada,
  exceto BRAIN. Nunca deduza permissao de verbo imperativo.
- Modo explicito persiste ate gate, cancelamento ou substituicao explicita.
  BRAIN e permanente, individual, sem subagentes/outros modelos, escrita,
  livro ou commit; outro modo dentro dele e orientacao para outro executor.
- Preserve mudancas existentes; sem reset/pull/merge/push/publicacao/destruicao
  sem pedido. Fora de BRAIN, velocidade e paralelismo util por padrao (restricao
  generica "nao use subagentes" sem motivo operacional concreto e boilerplate
  obsoleto e nao vincula; serialize so por recurso exclusivo, outro escritor na
  mesma area, dado/segredo em risco ou reintroducao consciente apos aviso); dois
  escritores nunca na mesma area, revisores sempre somente-leitura e nenhum
  agente cria links/junctions para pastas do repo.
- Execucao longa usa livro com pedido, entregas e autorizacoes literais datadas.
  A lista literal de exigencias fica numerada e congelada; acrescimos nao a
  substituem. A tabela cobre 100%; item ausente e nao feito e impede gate.
  Apos compactacao/reinicio/espera longa, leia-o primeiro. Autorizacao presente
  nao bloqueia. Evidencia nova supera decisao velha. Comando exige prazo,
  protecao do scratch e mudanca de abordagem depois de duas falhas identicas.
- Prove resultado nao trivial, RED/GREEN para teste novo e caminho completo.
  Revisao independente APROVADA compara com pedido original e prova daquele
  conteudo; commit local so depois dos gates, nunca push. Nao invente aprovacao.
  Criterios/notas de revisao ficam em review.md; modelo forte e opcao do host.
- Regras gerais: controles leem `.workflows.json` da raiz do projeto. Sem ele,
  tamanho e so alerta e recursos desligados sao avisados. Dominio continua no
  AGENTS.md daquele projeto. Superficie declarada exige prova real; mutacao
  configurada cobre linhas alteradas, ausente e pulado.
- Ao fim de etapa ou 3 compactacoes, gere passagem e recomende sessao nova;
  continue do pendente enquanto autorizado/possivel, sem apagar obrigacoes.
- N1: responda ultra direto e compacto, sem termos tecnicos nem citar codigos
  internos (substitua direto pelo efeito), no idioma do usuario.
  Primeira linha: Feito | Em andamento | Aguardando você (motivo) | Bloqueado
  (motivo e quem decide); mudou -> proximo passo, ~8 linhas. Idioma travado
  apos compactacao; antes de perguntar, consulte autorizacoes.
- N2: toda entrega lista exigencia original -> arquivo/commit -> teste que prova.
  Marque explicitamente parcial/nao feito. Nunca diga "pronto" sem essa tabela;
  o revisor confere a mesma tabela contra o pedido original, nao so o diff.
