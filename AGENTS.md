<!-- WORKFLOWS_START -->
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
- Fora de `BRAIN`, distribua partes independentes assim que existirem e reutilize
  agente com contexto, inclusive na revisao; dois niveis so no DSH, onde o revisor
  tambem subdivide a parte que recebeu quando a sessao mantem o descendente
  somente-leitura, e nos demais harnesses a distribuicao e do principal. Nunca
  cedem: revisor somente-leitura e nunca autor do que avalia, e dois escritores
  nunca na mesma area:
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
<!-- WORKFLOWS_END -->

# Manutencao deste repositorio (local, nao distribuida)

Vale para quem cria, altera ou reorganiza skills, referencias, regras ou instrucoes
deste pacote. O bloco entre `<!-- WORKFLOWS_START -->` e `<!-- WORKFLOWS_END -->` e
o que se distribui; esta secao fica so aqui.

- Escreva objetivo, contexto necessario, restricoes e o resultado que caracteriza
  conclusao.
- Descricao de skill curta e especifica, com condicao clara de uso e sem gatilho
  amplo ou sobreposto.
- A entrada encaminha; o detalhe fica em referencia carregada conforme a tarefa.
- Oriente a leitura pelo assunto afetado: alteracao pequena nao exige estudar o
  repositorio inteiro.
- Prefira objetivo e criterio claro a receita rigida que prescreve cada etapa.
- Reavalie regra antiga: remova redundancia, conflito e restricao desnecessaria sem
  perder requisito valido.
- Considere os modelos e harnesses atendidos; recomendacao de um modelo nao e
  universal.
- Expresse autorizacao e limite com precisao, para o trabalho seguro ja autorizado
  continuar sem confirmacao repetida.
- Exija verificacao proporcional, aproveitando evidencia valida e sem repeticao
  ritual.
- Defina conclusao e condicao de parada: a primeira implementacao nao encerra
  entrega que ainda exige integracao ou verificacao.
- Simplificar nao autoriza remover permissao, protecao, requisito ou comportamento
  combinado; preserve a independencia do revisor, sua restricao de escrita e a
  diferenca de delegacao entre os harnesses.
- Cada regra tem uma fonte principal; os outros documentos encaminham para ela, sem
  reproducao extensa que possa divergir.
