# workflows — Regras do Projeto

- Carregue a skill workflows para `$workflows mode=<MODE>` ou a invocacao nativa
  `/workflows mode=<MODE>` (Codex App).
  SKILL.md e o contrato; leia as referencias somente conforme o modo/gate.
- Sem modo: ALINHAMENTO nao escreve produto, configuracao versionada, dados
  reais, livro, metadados nem Git. Nunca deduza permissao de verbo imperativo.
- Modo explicito persiste ate gate, cancelamento ou substituicao explicita.
  BRAIN e permanente, individual, sem subagentes/outros modelos, escrita,
  livro ou commit; outro modo dentro dele e orientacao para outro executor.
  Permissoes por modo: `.agents/skills/workflows/references/modes.md`;
  BRAIN: `references/brain.md`. BRAIN e ALINHAMENTO investigam a fundo
  (CodeGraph inclusive init/index/sync; testes/diagnosticos, inclusive
  mutantes, em ambiente isolado descartavel), mas nao alteram produto,
  configuracao versionada nem dados reais, nao fazem Git mutante nem convertem
  investigacao em implementacao; subagente so fora desses dois.
- Preserve mudancas existentes; sem reset/pull/merge/push/publicacao/destruicao
  sem pedido. Delegacao e paralelismo (fora de BRAIN/ALINHAMENTO):
  `references/delegation.md`; transporte, escopo e escotilhas do host:
  `references/hooks.md`.
- Execucao longa usa livro com pedido, entregas e autorizacoes literais datadas.
  Pedido, exigencias congeladas, decisoes, retomada, prazos e excecoes de
  tamanho: `references/ledger.md` e `references/long-run.md`.
- Prove resultado nao trivial, RED/GREEN para teste novo e caminho completo.
  Prova, tabela de entrega, revisao independente e commit:
  `references/proof.md`, `references/review.md`, `references/commit.md`.
- Tamanho do arquivo tocado segue a politica dinamica 300/450/600 (ou o
  `maxFileLines` do projeto): `references/size.md`, com registro oficial por
  `wf-ledger size-exception`. Configuracao, controles e avisos:
  `references/project.md`.
- Ao fim de etapa ou 3 compactacoes, gere passagem e recomende sessao nova;
  continue do pendente enquanto autorizado/possivel, sem apagar obrigacoes.
  Estado e linguagem (N1/N2): `references/communication.md`.
