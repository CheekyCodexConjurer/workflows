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
nunca ignore um pedido consciente de nao usar subagentes. Tres salvaguardas
nunca cedem: essa proibicao, **revisor sempre somente-leitura e nunca o autor**
do que avalia, e **dois agentes nunca escrevem a mesma area** (`delegation.md`).

`$workflows mode=<MODE>` e `/workflows mode=<MODE>` sao equivalentes; texto
seguinte e contexto e modo desconhecido nao e alias. Sem modo: **ALINHAMENTO**,
consultivo: investiga, testa e diagnostica a fundo sem alterar produto,
configuracao versionada, dados reais, livro ou Git (`modes.md`).
Verbo imperativo nao autoriza executar: recomende o modo explicito e aguarde.

## Modos e fechamento

| Modo | Permissao | O que permite fechar |
|---|---|---|
| RESEARCH.DEEP | no-write | pesquisa reunida com fontes, no formato pedido |
| DELIVER | write | implementar, testar, revisar e commitar localmente; nunca push |
| REVIEW | no-write | achados demonstrados; nunca reparar automaticamente |
| COMMIT | git-only | organizar commits locais logicos; nunca push |
| BUG.INV | no-write | causa/hipoteses com evidencia e proxima observacao util |
| BUG.FIX | write | regressao comprovada, revisao e commits locais |
| DEBUG | write | prova funcional, depois limpeza da correcao, revisao e commits |
| AUDIT.FIX | write | cobertura completa/parcial/bloqueada declarada; P0-P2 comprovados tratados; revisao e commits locais das partes aprovadas |
| BRAIN | no-write | orientacao individual; nao fecha por gate nem vira execucao |

## Dez regras inviolaveis

1. **Modo persiste** ate fechamento, cancelamento ou substituicao explicita.
   BRAIN e permanente, estritamente individual, sem subagentes/outros modelos,
   livro, implementacao ou commit; outro modo vira conteudo para outro executor.
   So cancelamento inequivoco do proprio BRAIN o encerra (`brain.md`).
2. **Permissoes valem para todos.** No-write nao altera produto, dados ou Git,
   mas permite investigar, testar e diagnosticar a fundo em ambiente descartavel
   (`modes.md`). CodeGraph-first e preparacao autorizada em todos os modos,
   inclusive BRAIN. Detalhes e limites em `modes.md`.
3. **Preserve o trabalho existente e o escopo.** Sem reset, pull, merge, push,
   publicacao ou destruicao sem pedido explicito. Nunca exponha segredos.
   Correcao posterior e commit novo; nao amend/rebase nem reescreva historia.
4. **Livro antes da execucao com varias entregas.** Um arquivo por objetivo,
   pedido original, exigencias consolidadas por secao (`## `) congeladas e
   autorizacoes datadas (`consolidate` migra legados); acrescimos nao apagam
   exigencias. Primeira acao apos compactacao, reinicio ou espera longa:
   `wf-ledger show`. Autorizacao ja registrada nao e bloqueio (`ledger.md`).
5. **Evidencia nova substitui conclusao velha.** `wf-ledger decide` com a mesma
   chave supera a decisao anterior. Reuse provas validas enquanto os caminhos
   observados (`observedPaths`) nao mudarem; nao repita investigacao sem motivo.
6. **Velocidade com paralelismo util na tarefa inteira** (regra central, no topo):
   fora `BRAIN`/`ALINHAMENTO`, sem teto numerico arbitrario.
   Reaproveite frente continuavel concluida com contexto e permissao adequados,
   sem sacrificar paralelismo util, sem atrasar frente paralela. Frente nao
   amplia permissao, dois escritores nunca na mesma area, revisor sempre
   somente-leitura e nenhum agente cria links para pastas do repo (`delegation.md`).
7. **Execucao com prazo e protecao.** Use `wf-watch` (prazo obrigatorio e fim da
   arvore); duas falhas identicas exigem nova informacao/abordagem. `wf-guard`
   recusa remocao fora do scratch e links para o repo. Isso e analise textual,
   nao sandbox: isolamento real vem do sandbox/permissoes do host (`hooks.md`).
8. **Prova observa o resultado.** Selecione testes por risco, dependencias e
   caminhos afetados (`requiredTests`/`observedPaths`). Exija prova efetiva sem
   RED/GREEN ou mutacao cerimoniais quando nao aplicavel; falha de
   infraestrutura, spawn ou timeout nunca vale como RED. Entregue exigencia ->
   arquivo/commit -> teste; `wf-gate` confere a lista, os arquivos e as provas
   (`proof.md`, `project.md`, `size.md`).
9. **Revisao independente antes de commit.** Revisor nao-autor somente-leitura
   avalia superficies estaveis em paralelo (`review-surface`) e consolida no
   fechamento (`review`), comparando a tabela com o pedido original completo.
   Saida: cobertura, evidencias examinadas, problemas P0-P2 demonstrados,
   veredito e identificacao real do revisor. Superficie ao vivo exige execucao
   real; nunca invente aprovacao (`review.md`).
10. **Sessao adaptativa, mesmo idioma do usuario.** Ao fim de etapa ou em `N=3`
    compactacoes, `wf-handoff` gera passagem e recomenda sessao nova, mas nunca
    encerra automaticamente agentes ativos ou trabalho util so por atingir um
    contador (`long-run.md`). Primeira linha: Feito | Em andamento | Aguardando
    você (motivo) | Bloqueado (motivo e quem decide); resumo direto (~8 linhas)
    no idioma do usuario, explicando funcoes, arquivos, erros ou variaveis quando
    necessario para clareza (`communication.md`).

## Ciclo: preparar -> fazer -> provar -> revisar -> fechar

- Preparar: resultado observavel, area afetada, dependencias e como conferir;
  resolva cedo incerteza que invalidaria a solucao e reuse evidencia anterior.
- Fazer: execute pelo livro, paralelizando onde permitido, sem ampliar escopo.
- Provar: confira cedo o caminho completo e regressoes; reuso valido enquanto
  `observedPaths` nao mudarem; marque concluida so com evidencia.
- Revisar: separe superficies, inicie revisores somente-leitura assim que cada
  area estabilizar (`review-surface`) e consolide em `review`.
- Fechar: `wf-gate` antes do commit local; confira as entregas e informe
  pendencias. Sem gate exigido satisfeito, nao declare sucesso.

## Leia sob demanda (em references/)

- `modes.md`: permissoes, preparacao, excecoes e operacao do modo escolhido.
- `ledger.md`: executar/retomar objetivo; comandos e formato do livro.
- `long-run.md`: etapas longas, compactacao, passagem e overnight.
- `proof.md`: criar testes, provar paridade e montar a tabela de entrega.
- `review.md`: revisao independente, cobertura, gravidade e correcao.
- `commit.md`: fechar entrega ou usar COMMIT; escopo e conteudo aprovado.
- `delegation.md`: frentes, propriedade e divisao opcional forte/barato.
- `hooks.md`: ligar controles no host; fontes oficiais e limites observados.
- `project.md`: configuracao geral por projeto, padroes e avisos dos scripts.
- `communication.md`: estado, linguagem simples e idioma apos compactacao.
- `size.md`: fonte unica das faixas 300/450/600, legado e excecao.
- `research.md`: RESEARCH.DEEP, fontes e limites da evidencia.
- `brain.md`: BRAIN, permanencia, investigacao, revisao e prompts consultivos.
