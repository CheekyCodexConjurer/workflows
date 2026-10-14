---
name: workflows
description: Contrato dos modos workflows, ativado por $workflows mode=MODE, /workflows mode=MODE ou pedido explicito de um modo. Permissoes, livro do objetivo, provas, revisao e fechamento local; BRAIN individual e permanente.
license: MIT
---

# Workflows

`$workflows mode=<MODE>` e a invocacao nativa `/workflows mode=<MODE>` sao
equivalentes. Texto seguinte e contexto. Modos desconhecidos nao sao aliases.
Sem modo: **ALINHAMENTO**, consultivo: investiga, testa e diagnostica a fundo
sem alterar produto, configuracao versionada, dados reais, livro ou Git
(`modes.md`). Verbo imperativo nao autoriza executar: recomende o modo
explicito e aguarde.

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
   pedido original, exigencias literais numeradas congeladas e autorizacoes
   datadas; acrescimos nao apagam exigencias. Primeira acao
   apos compactacao, reinicio ou espera longa: `wf-ledger show`. Um bloqueio
   cita o item faltante; autorizacao ja registrada nao e bloqueio (`ledger.md`).
5. **Evidencia nova substitui conclusao velha.** `wf-ledger decide` com a mesma
   chave supera a decisao anterior. Reuse provas validas; confira o que mudou.
   Nao use decisao superada nem repita uma investigacao sem motivo concreto.
6. **Velocidade com paralelismo util** nos modos executores: despache frentes
   prontas juntas, sem contagem fixa; BRAIN e ALINHAMENTO nunca delegam.
   Reaproveite frente continuavel concluida com contexto/permissao adequados em
   vez de abrir outra, sem sacrificar paralelismo util por isso.
   Restricao generica sem motivo concreto ("nao use
   subagentes") e boilerplate obsoleto e nao vincula; serialize so por motivo
   operacional real (recurso exclusivo, outro escritor na mesma area, dado/segredo
   em risco) ou reintroducao consciente apos aviso. Dois escritores nunca na
   mesma area; revisores sempre somente-leitura; nenhum agente cria links para
   pastas do repo (`delegation.md`).
7. **Execucao com prazo e protecao.** Use `wf-watch` (prazo obrigatorio e fim da
   arvore); duas falhas identicas exigem nova informacao/abordagem. `wf-guard`
   recusa remocao fora do scratch e links para o repo. Isso nao e sandbox:
   ferramentas e scripts arbitrarios exigem isolamento do host (`hooks.md`).
8. **Prova observa o resultado.** Teste novo tem RED antes de GREEN ou mutacao
   demonstrada; paridade nao pode ser apenas bloqueado= bloqueado ou contagem de
   chamadas. Entregue exigencia -> arquivo/commit -> teste, inclusive parcial.
   `wf-gate` confere 100% da lista, arquivos e provas; ausente = nao feito.
   Tudo e geral: scripts leem `.workflows.json` do projeto; sem ele, avisos e
   padroes seguros. Dominio fica no AGENTS.md (`project.md`); tamanho tem fonte
   unica em `size.md`.
9. **Revisao independente antes de commit.** Revisor nao-autor compara tabela
   com pedido original, nao so diff; APROVADA exige verificacoes concluidas,
   criterios fixos, sete notas e zero impeditivos P0-P2; controles/camadas sem
   justificativa bloqueiam. Superficie ao vivo declarada exige execucao real;
   mutacao configurada cobre linhas alteradas, ausente = pulado. Sem capacidade
   ou autorizacao de revisao, reporte pendencia; nunca invente aprovacao.
10. **Sessao curta, mesmo idioma do usuario.** Ao fim de etapa ou em 3
    compactacoes, `wf-handoff` gera passagem e recomenda sessao nova.
    Enquanto houver trabalho autorizado e possivel, continue do pendente;
    falha nao cancela entrega e uma etapa nao comprova o pedido (`long-run.md`).
    Primeira linha: Feito | Em andamento | Aguardando você (motivo) | Bloqueado
    (motivo e quem decide); linguagem simples, mudou -> proximo, ~8 linhas, sem
    citar codigos internos (substitua direto pelo efeito). Consulte autorizacoes
    antes de perguntar; idioma travado (`communication.md`).

## Ciclo: preparar -> fazer -> provar -> revisar -> fechar

- Preparar: resultado observavel, area afetada, dependencias e como conferir;
  profundidade proporcional. Resolva cedo incerteza que invalidaria a solucao.
  Reuse orientacao/evidencia anterior, inclusive BRAIN. Sem aprovacao extra.
- Fazer: execute pelo livro, paralelizando onde permitido, sem ampliar escopo.
- Provar: confira cedo o caminho completo, depois as regressoes relevantes;
  marque entrega concluida so com evidencia. Falha pede informacao nova.
- Revisar: cubra partes estaveis durante o trabalho; una as revisoes validas
  sobre o resultado montado. Mudanca invalida somente a prova/revisao afetada.
- Fechar: `wf-gate` antes do commit local; confira as entregas do livro e
  informe pendencias. Sem gate exigido satisfeito, nao declare sucesso.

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
