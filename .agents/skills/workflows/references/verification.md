# Prova, revisao, tamanho e commit

## Prova proporcional

Antes de mudar, nomeie o comportamento esperado, a falha e a verificacao
suficiente. Selecione os testes por risco, dependencias e caminhos afetados:
durante a correcao rode o que cobre o comportamento alterado; no fechamento, uma
cobertura especifica suficiente satisfaz a prova. A suite completa nao e exigida
por rotina: fica para pedido explicito do usuario ou para mudanca de alcance amplo
com justificativa.

Uma prova valida se **reusa** enquanto o comando, a definicao relevante e os
arquivos cobertos nao mudarem; edicao em arquivo sem relacao com a cobertura nao a
invalida. **A verificacao que conta e a que rodou depois da ultima edicao que
afeta o que ela cobre**: mudanca no comando ou em arquivo coberto exige rodar de
novo. Registre exatamente quais testes e quais arquivos foram cobertos e nunca
apresente teste parcial como suite completa.

Conferencia em lote: quando a prova percorre muitos arquivos, registros ou casos
independentes entre si, faca a conferencia numa unica execucao que imprime so o
resultado agregado do valor, estado ou efeito esperado (contagem, agregacao,
invariantes, varredura de padrao), em vez de N leituras ou N verificacoes
separadas; o material bruto fica fora do contexto. A regra muda como a prova roda,
nao quais casos ela precisa cobrir. Em fluxo sequencial, em que cada passo depende
do resultado anterior, a conferencia segue passo a passo.

RED/GREEN e mutacao valem para a parte alterada, quando fizerem sentido, nunca
como cerimonia; **falha de infraestrutura, erro de spawn ou timeout nao valem como
prova de falha do produto**. Asserte resultado, valores, estado e efeitos: contar
chamadas ou procurar frases nao prova comportamento. Teste necessario ausente ou
falho continua bloqueando o fechamento.

## Conferencia da entrega

| Exigencia | Onde (arquivo/commit) | Verificacao que prova | Estado |
|---|---|---|---|
| 1: cada exigencia do pedido, sem omissao | caminho ou revisao | comando/observacao e resultado | atendido / parcial / nao feito / bloqueado |

Executor e revisor conferem cada exigencia do pedido contra a prova; o revisor
compara cada linha com o pedido original, nao apenas com o diff ou com o relato.
Item sem linha ou sem prova e nao feito; parte parcial fica marcada.

A conferencia e interna: ela nao aparece automaticamente na resposta ao usuario,
a apresentacao tecnica fica para pedido explicito e nada disso vira arquivo,
livro ou registro permanente. O detalhe da comunicacao com o usuario esta em
`communication.md`.

## Revisao independente

O autor nunca e o unico revisor. Use contexto novo de nao-autor, sempre
somente-leitura, recebendo o pedido literal, as exigencias, a area atribuida e as
provas existentes. Sem capacidade nativa ou com subagentes proibidos pelo usuario,
**nao simule independencia**: declare a pendencia e nao feche como aprovado.

A revisao segue `delegation.md`, inclusive ao distribuir a parte recebida: as
frentes examinam a mesma versao, a alteracao ainda sem commit entra quando faz parte
da entrega, e a correcao posterior volta ao revisor que ja conhece aquela parte.

A revisao aproveita as provas registradas e so executa teste adicional diante de
lacuna concreta ou achado proprio; nao repete o que uma prova valida ja mostra.
Examine toda a parte atribuida e as ligacoes relevantes, reuna os problemas
comprovados antes de concluir e so entao emita o veredito; um problema critico pode
ser avisado na hora.

Cada achado traz local e situacao, resultado esperado e observado, impacto com
evidencia, causa identificada e a menor correcao recomendada; causa ou solucao que
ainda seja hipotese fica explicita como hipotese. Gravidade: P0 perda, corrupcao,
seguranca critica ou indisponibilidade total; P1 requisito combinado ausente ou
regressao grave sem alternativa viavel; P2 defeito logico ou de contrato
comprovado; P3/P4 cosmetica, refatoracao opcional, nome ou estilo, sempre como
conselho separado. Nao aumente a gravidade de um conselho para travar a entrega nem
rebaixe defeito real para aprovar.

Saida objetiva: cobertura das exigencias, evidencias e testes examinados, P0-P2
demonstrados, **veredito** (`APROVADA`, `PARCIAL` ou `REPROVADA`) e identificacao
real do revisor. `APROVADA` exige as verificacoes necessarias concluidas e zero
P0-P2 comprovados. Mudanca posterior invalida apenas a parte afetada. O
encerramento e conquistado: pare quando uma varredura sobre a superficie entregue
nao encontrar nada P0-P2 novo.

## Tamanho e estrutura do arquivo tocado

Coesao, responsabilidade, acoplamento e legibilidade decidem; linhas apenas
sinalizam, e a regra vale para o arquivo **tocado** pela tarefa, nunca para o
repositorio inteiro. Limite explicito do projeto sempre vence as faixas.

| Linhas | Exigencia |
|---|---|
| ate 300 | faixa ideal |
| 301-450 | permitido com uma responsabilidade clara |
| 451-600 | avaliar a organizacao e justificar a concentracao quando necessario |
| acima de 600 | modularizar por responsabilidade ou apresentar excecao estrutural concreta, conferida na revisao |

Dados, arquivos gerados, terceiros, fixtures, schemas coesos e migracoes
indivisiveis recebem excecao justificada; um arquivo de logica de negocio nao ganha
excecao apenas por acessar banco de dados. Nunca divida um arquivo artificialmente
para caber no contador: reduzir o numero sem melhorar a organizacao e achado. As
justificativas ficam na conversa e na revisao.

## Commit local

Somente conteudo da tarefa, validado e com revisao independente aprovada antes do
primeiro commit. **Nunca push.** Confirme baseline (branch, staged, unstaged,
untracked, merge ou rebase em andamento), autoria das mudancas e caminhos antes de
editar, e preserve trabalho existente ou ambiguo. Antes de commitar, confira que o
index e o conteudo ainda sao os aprovados.

Organize por intencao, com codigo e teste da mesma unidade juntos; evite commits que
so funcionam em par e fragmentacao por arquivo. Um unico escritor no index. Segredos
ou mudanca nao aprovada bloqueiam sem destruir o staging. Correcao depois vira commit
novo: sem amend, reset, rebase, pull, merge, push ou checkout destrutivo. No modo
`COMMIT`, o worktree inteiro e autorizado quando nao ha tarefa anterior, e
ambiguidade fica pendente.

Mensagem curta: `tipo(escopo): resultado`, com corpo de uma a quatro linhas dizendo
motivo, comportamento e risco ou reversao quando pertinente. Ao fechar, diga que o
commit local foi feito, sem identificador e salvo pedido explicito, e relate as
pendencias preservadas; nunca declare a worktree limpa se restou trabalho alheio.

A mudanca mantem coerentes as instrucoes e a documentacao afetadas: `SKILL.md`, as
referencias e o bloco do `AGENTS.md`. Quando uma regra do pacote muda, as copias
instaladas sao atualizadas pela copia simples descrita no `README.md`.
