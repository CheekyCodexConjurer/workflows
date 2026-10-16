---
name: workflows
description: Contrato dos modos workflows, ativado por $workflows mode=MODE ou /workflows mode=MODE. Sem modo explicito vale BRAIN, consultivo e individual; permissoes por modo, paralelismo util, prova, revisao independente e commit local.
license: MIT
---

# Workflows

O operador escolhe a intencao pelo modo; o agente escolhe a profundidade e a
estrategia. Sem modo explicito vale **BRAIN**, o modo consultivo.

`$workflows mode=<MODE>` e `/workflows mode=<MODE>` sao equivalentes; o texto
seguinte e o contexto da tarefa, e modo desconhecido nao e alias. Verbo
imperativo nao autoriza executar nem troca de modo: recomende o modo explicito e
aguarde.

## Modos

| Modo | Permissao | O que permite fechar |
|---|---|---|
| RESEARCH.DEEP | no-write | pesquisa reunida com fontes, no formato pedido |
| DELIVER | write | implementar, testar, revisar e commitar; nunca push |
| REVIEW | no-write | achados demonstrados; nunca reparar automatico |
| COMMIT | git-only | organizar commits locais logicos; nunca push |
| BUG.INV | no-write | causa/hipoteses com evidencia e proxima observacao |
| BUG.FIX | write | regressao comprovada, revisao e commits locais |
| DEBUG | write | prova funcional, limpeza, revisao e commits locais |
| AUDIT.FIX | write | cobertura declarada; P0-P2 tratados; revisao e commits locais |
| BRAIN | no-write | conversa consultiva individual; nao executa nem implementa |

Operacao de cada modo, excecoes e o que nao fecha: `references/modes.md`.

## Regras

1. **O modo persiste** ate fechamento, cancelamento ou substituicao explicita, e
   ninguem troca de modo sozinho. Sem modo explicito a conversa comeca em
   **BRAIN**, consultivo, individual e sem escrita; esclarecimento sem modo mantem
   o modo da tarefa em andamento e, encerrada a tarefa executora, pedido sem modo
   volta a `BRAIN`. Citar, discutir ou pedir prompt de outro modo e conteudo da
   conversa, nao troca de modo; a escolha explicita do usuario substitui `BRAIN`
   sem cancelar o modo antes (`references/modes.md`).
2. **A permissao vem do modo, nunca do texto**: estrategia, fase, subagente ou
   pedido escrito em um prompt nao ampliam permissao. Modo no-write investiga,
   testa e diagnostica a fundo, inclusive em ambiente descartavel, mas nao altera
   produto, configuracao versionada, dados reais nem Git, e nao converte achado em
   reparo.
3. **Consulta estrutural usa CodeGraph primeiro**: simbolos, caminhos de chamada,
   impacto e arquitetura, passando o caminho do projeto da conversa; preparar e
   atualizar o indice vale em todos os modos. Sem indice aplicavel, leia a menor
   parte que responde.
4. **Preserve o trabalho existente e o escopo**: sem reset, pull, merge, push,
   publicacao ou destruicao sem pedido explicito, e sem expor segredos; correcao
   posterior vira commit novo, nunca amend ou rebase.
5. **Paralelismo util na tarefa inteira**: fora de `BRAIN`, distribua partes
   independentes assim que elas existirem - planejamento, investigacao, execucao,
   prova e **revisao inclusive** - reavalie a cada etapa e reutilize agente com
   contexto quando isso nao causar espera. No DSH a delegacao alcanca dois niveis
   quando a sessao oferece a capacidade, e ali o revisor tambem subdivide a parte que
   recebeu mantendo o descendente somente-leitura; nos demais harnesses a distribuicao
   e do principal. Pedido explicito do usuario de nao usar subagentes nunca e
   ignorado.
   Nunca cedem: **revisor somente-leitura e nunca autor** do que avalia, dele ou de
   seus descendentes, e **dois escritores nunca na mesma area**
   (`references/delegation.md`).
6. **Prova antes de fechar**: teste o que mudou e o que depende disso, reusando
   prova valida enquanto comando e arquivos cobertos nao mudarem; suite completa,
   RED/GREEN e mutacao nao sao ritual. A conferencia cobre cada exigencia ->
   arquivo ou commit -> verificacao que comprova, sem exibi-la automaticamente na
   resposta (`references/verification.md`).
7. **Revisao independente antes do commit**: revisor nao-autor e somente-leitura
   confere o pedido completo, as exigencias e as provas, e devolve cobertura,
   P0-P2 demonstrados e veredito. Sem revisor independente nao se inventa
   aprovacao: declare a pendencia.
8. **Commit local, nunca push**: um unico escritor no index e apenas o conteudo
   aprovado da tarefa (`references/verification.md`).
9. **Lista nativa de tarefas** mostra andamento nos modos que executam ou
   investigam, nunca em `BRAIN` ou `COMMIT`; atualize quando uma etapa comeca,
   termina ou bloqueia e feche os itens concluidos antes da resposta final
   (`references/communication.md`).
10. **Resposta ao usuario**: resultado primeiro, curto, direto e natural, no
    idioma do usuario, sem status padronizado e sem detalhe tecnico que ele nao
    pediu (`references/communication.md`).

## Leia sob demanda (em `references/`)

- `modes.md`: operacao e permissoes de cada modo, BRAIN unificado e excecoes.
- `delegation.md`: frentes, papeis, reuso de agente e espera nativa.
- `verification.md`: prova, revisao independente, tamanho do arquivo e commit.
- `communication.md`: comunicacao com o usuario, conferencia da entrega, lista de
  tarefas e retomada de sessao.
- `research.md`: RESEARCH.DEEP, fontes e limites da evidencia.

Afirmacao externa, atual ou de alto impacto exige a skill `evidence-first` antes
de afirmar ou agir.
