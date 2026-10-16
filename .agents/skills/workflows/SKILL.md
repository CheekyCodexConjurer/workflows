---
name: workflows
description: Contrato dos modos workflows, ativado por $workflows mode=MODE, /workflows mode=MODE ou pedido explicito de um modo. Permissoes, livro do objetivo, provas, revisao e fechamento local; BRAIN individual e permanente.
license: MIT
---

# Workflows

## Regra central: paralelismo util na tarefa inteira

**Fora de BRAIN e ALINHAMENTO, use quantos subagentes forem uteis.** Despache
trabalhos independentes **assim que surgirem** e paralelize ao maximo para
concluir no menor tempo possivel, sem comprometer a qualidade. **Reavalie isso
durante toda a tarefa** e **reutilize agentes com contexto** quando nao causar
espera. **Instrucoes explicitas do usuario na tarefa atual sempre prevalecem**:
nunca ignore um pedido consciente de nao usar subagentes. Tres salvaguardas nunca
cedem: essa proibicao, **revisor sempre somente-leitura e nunca o autor** que
avalia, e **dois agentes nunca escrevem a mesma area** (`delegation.md`).

`$workflows mode=<MODE>` e `/workflows mode=<MODE>` sao equivalentes; texto
seguinte e contexto e modo desconhecido nao e alias. Sem modo: **ALINHAMENTO**,
consultivo: investiga, testa e diagnostica a fundo sem alterar produto,
configuracao versionada, dados reais, livro ou Git (`modes.md`).
Verbo imperativo nao autoriza executar: recomende o modo explicito e aguarde.

## Modos e fechamento
  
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
| BRAIN | no-write | orientacao individual; nao fecha por gate nem executa |

## Dez regras inviolaveis

1. **Modo persiste** ate fechamento, cancelamento ou substituicao explicita.
   BRAIN e permanente, estritamente individual, sem subagentes/outros modelos,
   livro, implementacao ou commit; outro modo vira conteudo para outro executor.
   So cancelamento inequivoco do proprio BRAIN o encerra (`brain.md`).
2. **Permissoes valem para todos.** No-write nao altera produto, dados ou Git,
   mas permite investigar, testar e diagnosticar a fundo em ambiente descartavel
   (`modes.md`). CodeGraph-first e preparacao valem em todos os modos, ate BRAIN.
3. **Preserve o trabalho existente e o escopo.** Sem reset, pull, merge, push a
   publicacao ou destruicao sem pedido explicito, nem expor segredos; correcao
   posterior vira commit novo, nunca amend/rebase.
4. **Livro antes da execucao com varias entregas.** Um arquivo por objetivo,
   pedido original, exigencias congeladas por secao (`## `) e autorizacoes
   datadas (`consolidate` migra legados); acrescimos nao apagam exigencias. A
   primeira acao apos compactacao, reinicio ou espera longa e `wf-ledger show`.
5. **Evidencia nova substitui conclusao velha:** `wf-ledger decide` com a mesma
   chave supera a decisao anterior, e provas validas se reusam enquanto os
   caminhos observados (`observedPaths`) nao mudarem; nao repita investigacao.
6. **Velocidade com paralelismo util na tarefa inteira.** Fora
   `BRAIN`/`ALINHAMENTO`, sem teto numerico arbitrario e sem atrasar frente paralela
   e sem sacrificar paralelismo util. Reaproveite frente continuavel concluida
   com contexto e permissao adequados; frente nao amplia permissao, dois
   escritores nunca na mesma area, revisor somente-leitura e nenhum agente cria
   links para o repo (`delegation.md`).
7. **Execucao com prazo e protecao.** Use `wf-watch` (prazo obrigatorio e fim da
   arvore); duas falhas identicas exigem nova informacao/abordagem. `wf-guard`
   recusa remocao fora do scratch e links para o repo; analise textual, nao
   sandbox (`hooks.md`).
8. **Prova e revisao independente antes de commit.** Selecione testes por risco,
   dependencias e caminhos afetados (`requiredTests`/`observedPaths`); exija
   prova efetiva sem RED/GREEN ou mutacao cerimoniais quando nao aplicavel, e
   falha de infraestrutura, spawn ou timeout nunca vale como RED. Entregue
   exigencia -> arquivo/commit -> teste: `wf-gate` confere a lista, os arquivos
   e as provas (`proof.md`, `size.md`), e o revisor nao-autor somente-leitura
   avalia superficies estaveis em paralelo (`review-surface`), consolidando no
   fechamento (`review`) com cobertura, evidencias examinadas, P0-P2
   demonstrados, veredito e identificacao real do revisor; superficie ao vivo
   exige execucao real, nunca invente aprovacao (`review.md`).
9. **Sessao adaptativa, mesmo idioma do usuario.** Ao fim de etapa ou em `N=3`
   compactacoes, `wf-handoff` gera passagem e recomenda sessao nova, sem
   encerrar automaticamente agentes ativos ou trabalho util so por contador.
   Primeira linha: Feito | Em andamento | Aguardando você (motivo) | Bloqueado
   (motivo e quem decide); resumo direto (~8 linhas) no idioma do usuario,
   explicando funcoes, arquivos, erros ou variaveis quando necessario
   (`long-run.md`, `communication.md`).

## Ciclo
  
| Fase | O que exige |
|---|---|
| Preparar | antes de implementar: resultado esperado, area afetada, riscos decisivos e verificacao suficiente; o estrategista entra apos leitura inicial curta, recebe pedido, contexto e limites, e devolve modulos afetados, rota mais direta, frentes independentes, riscos e provas; use o plano dele e ajuste o necessario, sem outro planejamento completo nem auditoria ampla; depois execute pelo livro, paralelizando onde permitido, sem ampliar escopo |
| Achar a causa | apos um achado, corrija a causa e confira variantes com a mesma logica; a conferencia e proporcional ao risco e ao alcance, nao uma auditoria do repo a cada edicao; investigue por rodadas com orcamento: duas buscas seguidas sem informacao nova encerram a rodada, e a terceira exige motivo declarado |
| Provar, revisar e fechar | selecao por impacto e a suite completa nao e obrigatoria: cobertura especifica suficiente basta, e a execucao integral so vem de pedido explicito; reuso valido enquanto `observedPaths` nao mudarem; recusa dos casos incorretos e preservacao dos corretos; separe superficies, inicie revisores somente-leitura ao estabilizar (`review-surface`) e consolide em `review`; `wf-gate` antes do commit local, e sem gate satisfeito nao ha sucesso; a verificacao que vale e a que rodou depois da ultima edicao |
| Reavaliar | se a mesma familia de falhas reaparecer, reconsidere com o estrategista, sem limite de revisoes e sem aprovar algo defeituoso; o limite e por defeito: depois de tres ciclos de reparo sem convergir, pare e reporte o impedimento concreto em vez de tentar o quarto |

O estrategista nao escreve produto nem faz planejamento completo, e volta quando
uma descoberta relevante invalidar a abordagem. Lista nativa de tarefas do host:
use-a nos modos que executam ou investigam, nunca em ALINHAMENTO, BRAIN ou COMMIT;
atualize a cada etapa concluida e feche os itens concluidos antes da resposta
final, sem deixar item em andamento que ja terminou; o livro segue fonte de provas (`modes.md`).

## Leia sob demanda (em references/)

- `modes.md`: permissoes, preparacao, excecoes e operacao do modo escolhido.
- `ledger.md`: executar/retomar objetivo; comandos e formato do livro.
- `long-run.md`: etapas longas, compactacao, passagem e overnight.
- `proof.md`: criar testes, provar paridade e montar a tabela de entrega.
- `review.md`: revisao independente, cobertura, gravidade e correcao.
- `commit.md`: fechar entrega ou usar COMMIT; escopo e conteudo aprovado.
- `delegation.md`: frentes, propriedade e estrategista no preparo.
- `hooks.md`: ligar controles no host; fontes oficiais e limites observados.
- `project.md`: configuracao geral por projeto, padroes e avisos dos scripts.
- `communication.md`: estado, linguagem simples e idioma apos compactacao.
- `size.md`: fonte unica das faixas 300/450/600, legado e excecao.
- `research.md`: RESEARCH.DEEP, fontes e limites da evidencia.
- `brain.md`: BRAIN, permanencia, investigacao, revisao e prompts consultivos.
