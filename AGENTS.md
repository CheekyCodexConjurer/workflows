# workflows — Regras do Projeto

- Carregue a skill workflows para `$workflows mode=<MODE>` ou a invocacao nativa
  `/workflows mode=<MODE>`. `SKILL.md` e o contrato; leia as referencias somente
  conforme a tarefa pedir.
- Sem modo explicito: `BRAIN` consultivo, que investiga a fundo mas nao altera
  produto, configuracao versionada, dados reais nem Git, e nao delega. Nunca
  deduza permissao de verbo imperativo: recomende o modo explicito e aguarde.
- Permissoes e operacao de cada modo: `.agents/skills/workflows/references/modes.md`.
  `BRAIN` e o padrao consultivo, individual e sem escrita, e a escolha explicita de
  outro modo o substitui; conteudo da conversa nao troca de modo.
- Preserve o trabalho existente; sem reset, pull, merge, push, publicacao ou
  destruicao sem pedido explicito.
- Consulta estrutural usa CodeGraph primeiro, com o caminho do projeto da conversa;
  sem indice aplicavel, leia a menor parte que responde.
- Fora de `BRAIN`, paralelize trabalho independente e reutilize agente com
  contexto; dois niveis de delegacao so no DSH e, nos demais harnesses, a
  distribuicao e do principal. Revisor sempre somente-leitura e nunca autor, e
  dois escritores nunca na mesma area:
  `.agents/skills/workflows/references/delegation.md`.
- Prova o que mudou e o que depende disso, com revisao independente antes do commit
  local; nunca push: `.agents/skills/workflows/references/verification.md`.
- Use a lista nativa de tarefas nos modos que executam ou investigam, nunca em
  `BRAIN` ou `COMMIT`, e feche os itens concluidos.
- Responda curto, direto e no idioma do usuario, com o resultado primeiro, sem
  status padronizado e sem detalhe tecnico que ele nao pediu:
  `.agents/skills/workflows/references/communication.md`.
- Tamanho do arquivo tocado segue a politica 300/450/600 (ou o limite do projeto),
  com excecao estrutural justificada na conversa e conferida na revisao:
  `.agents/skills/workflows/references/verification.md`.
