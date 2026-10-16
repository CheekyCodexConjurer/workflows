# workflows — Regras do Projeto

- Carregue a skill workflows para `$workflows mode=<MODE>` ou a invocacao nativa
  `/workflows mode=<MODE>` (DeepSeek Harness e Codex App).
  `SKILL.md` e o contrato; leia as referencias somente conforme o modo/gate.
- Sem modo: `ALINHAMENTO` nao escreve produto, configuracao versionada, dados
  reais, livro, metadados nem Git. Nunca deduza permissao de verbo imperativo.
- Modo explicito persiste ate gate, cancelamento ou substituicao explicita.
  `BRAIN` e permanente, individual, sem subagentes/outros modelos, escrita,
  livro ou commit; outro modo dentro dele e orientacao para outro executor.
  Permissoes por modo: `.agents/skills/workflows/references/modes.md`;
  `BRAIN`: `references/brain.md`. `BRAIN` e `ALINHAMENTO` investigam a fundo
  (CodeGraph inclusive `init`/`index`/`sync`; testes/diagnosticos, inclusive
  mutantes, em ambiente isolado descartavel), mas nao alteram produto,
  configuracao versionada nem dados reais, nao fazem Git mutante nem convertem
  investigacao em implementacao; nunca usam subagentes sob nenhuma
  circunstancia.
- Preserve mudancas existentes; sem reset/pull/merge/push/publicacao/destruicao
  sem pedido.
- **Consulta estrutural usa CodeGraph primeiro.** Havendo `.codegraph/`, localize
  simbolos e caminhos de chamada com `codegraph_explore` (ou
  `codegraph explore "..."` no terminal) antes de grep ou leitura ampla, passando
  o **projectPath da conversa** para nao fixar o servidor em um unico
  repositorio; sem indice, prepare-o (`init`/`index`/`sync`, autorizado em todo
  modo). Leia o arquivo direto quando a extensao nao for indexada (`.ps1`,
  `.ahk`, `.md`), quando a busca for literal ou quando o contexto devolvido nao
  bastar.
- **Fora de `BRAIN` e `ALINHAMENTO`, use quantos subagentes forem uteis**:
  despache trabalho independente assim que ele surgir e paralelize ao maximo
  para concluir no menor tempo possivel, sem comprometer a qualidade; reavalie a
  delegacao durante toda a tarefa (inclusive nas revisoes) e reutilize agente com
  contexto quando isso nao causar espera.
  Instrucoes explicitas do usuario na tarefa atual sempre prevalecem sobre esse
  padrao (nunca ignore pedido consciente de nao usar subagentes); frente nao
  amplia permissao, dois escritores nunca na mesma area, revisor sempre
  somente-leitura e nunca o autor. Detalhes em
  `.agents/skills/workflows/SKILL.md` (regra central) e
  `references/delegation.md`. Isolamento real do host, plugin Cordis do DSH
  (`scripts/dsh-plugin.mjs`) e hooks do Codex: `references/hooks.md`.
- Execucao longa usa livro com pedido, exigencias consolidadas por secao (`## `)
  congeladas (`consolidate` para legados), entregas e autorizacoes literais
  datadas: `references/ledger.md` e `references/long-run.md`.
- Lista nativa de tarefas do host mostra andamento real nos modos que executam
  ou investigam, nunca em `ALINHAMENTO`, `BRAIN` ou `COMMIT`, sem substituir o
  livro nem ampliar permissao; atualize a cada etapa concluida e feche os itens
  concluidos antes da resposta final, sem deixar item em andamento que ja
  terminou: `references/modes.md` e `references/hooks.md`.
- Selecione testes por risco, dependencias e caminhos afetados
  (`requiredTests`/`observedPaths`), comprovando regressao/resultado sem
  cerimonia inutil; revise superficies estaveis em paralelo (`review-surface`) e
  consolide com saida objetiva (`review`) antes do commit local:
  `references/proof.md`, `references/review.md`, `references/commit.md`.
- Tamanho do arquivo tocado segue a politica dinamica 300/450/600 (ou o
  `maxFileLines` do projeto), incluindo excecao estrutural comprovada via
  `wf-ledger size-exception` verificada pelo revisor: `references/size.md` e
  `references/project.md`.
- Ao fim de etapa ou em `N=3` compactacoes, gere passagem (`wf-handoff`) e
  recomende sessao nova, sem encerrar automaticamente agentes ativos nem
  trabalho util em andamento. Primeira linha de status e resumo direto (~8
  linhas) no idioma do usuario, explicando funcoes, arquivos, erros ou variaveis
  quando necessario: `references/communication.md`.
