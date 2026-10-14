# Revisao independente

O autor nunca e o unico revisor. Use contexto novo de nao-autor, sempre
somente-leitura; sem corrigir, executar mutacoes, criar links ou mexer no index.
Boilerplate generico ("nao use subagentes") sem motivo operacional concreto nao
impede subagente revisor somente-leitura (`delegation.md`). Se nao houver
capacidade nativa ou o usuario mantiver proibicao consciente apos aviso, nao
simule independencia: gate fica pendente ate revisor humano/outro contexto.

Receba pedido original **literal e lista numerada congelada**, tabela
exigencia -> onde -> teste (incluindo parcial/nao feito),
area/diff/revisao, limites, verificacoes concluidas e pendentes. Confira a tabela
**contra o pedido original**, nao so diff ou resumo do autor. Reuse provas
aplicaveis, mas julgue pessoalmente sua forca e correspondencia ao conteudo.
Falta de requisito impede aprovar entrega inteira; unidade parcial fica marcada.

Revise partes estaveis durante o trabalho, em paralelo onde util. A aprovacao
final cobre resultado montado/conexoes e aproveita revisoes validas; nao exige
um unico revisor repetir tudo nem cascatas/micro-revisoes. Mudanca posterior
invalida somente cobertura afetada; comunique e revise o delta e consequencias.

## Criterios fixos

- Pedido completo: cada exigencia atendida ou explicitamente pendente.
- Caminho principal, alternativas e compatibilidade historica.
- Negativos, falhas, concorrencia, seguranca e limites de permissao.
- Forca dos testes: RED/mutacao, resultados nao triviais, sem falso verde.
- Integracao, invariantes, reversao, escopo e ausencia de alteracoes alheias.
- Simplicidade: toda flag/env de liga-desliga, modo novo, fallback ou camada
  extra exige justificativa explicita; ausente = achado bloqueante. `wf-gate
  --inspect` lista flags/env novas do diff; confira tambem o que a deteccao
  textual nao entende. Flag que e argumento comum deve ser classificada,
  nao confundida com controle de liga-desliga. Registre justificativas no livro.
- Organizacao: divisao por responsabilidade e nomes que dizem a funcao.
  Tamanho, faixas e excecao: `size.md`; arquivo criado so para caber no
  contador e achado, nao melhoria comprovada.
- Prova: teste novo falha no codigo antigo (RED ou mutacao). Superficies ao vivo
  declaradas no projeto exigem execucao real alem do simulado. Sem isso, nao
  aprovar. Mutacao configurada deve atingir linhas alteradas; ausente = pulado.

Superficie viva, persistencia, migracao, processos, concorrencia, roteamento,
integracao externa, volume real ou UI exigem execucao observada na revisao
examinada. Testes estaticos nao substituem isso. Ausente/insegura: nao invente
prova; unidade nao aprovada ate obter evidencia ou aceite explicito do limite.
Confira ambiente adequado antes de atribuir falha ao produto.

## Gravidade e resultado

P0: perda/corrupcao, seguranca critica ou indisponibilidade total.
P1: requisito combinado ausente ou regressao grave sem alternativa viavel.
P2: defeito logico/contrato comprovado, inclusive com alternativa localizada.
P3/P4: cosmetica, refatoracao opcional, nome/estilo; conselhos, nao impedimentos.
Achado: local, gatilho, esperado/observado, impacto e prova. Reproducao, teste ou
demonstracao estatica inequivoca sustentam P0-P2; suspeita nao. Tente refuta-lo.

APROVADA exige verificacoes necessarias concluidas e zero P0-P2 comprovados.
Nao existe "aprovada com ressalvas" para esconder impeditivo. Falta de prova e
pendencia de validacao, nao defeito inventado. Resultado parcial nao recebe
aprovacao ficticia do conjunto. Repare impeditivo, valide e revise delta;
nao repita tentativa identica sem informacao nova. P3/P4 nao reabrem entrega.

Importe evidencia da revisao pelo livro; hashes/pedido/tabela vinculam o
conteudo. Identidade independente exige revisor real, nao trocar nome no JSON.
Commit so do aprovado (`commit.md`); sem novo audit automatico no fechamento.

## Notas e opcao do host

Toda revisao grava sete notas inteiras de 1 a 5 (1 fraco, 5 forte):
cumprir pedido (`requirements`), comunicacao (`communication`), simplicidade
(`simplicity`), organizacao (`organization`), correcao/seguranca (`safety`),
testes (`tests`) e mensagens de commit (`commits`). Inclua motivos, inclusive
quando commits ainda nao existem. Nota nao substitui requisito ou apaga achado.
O livro conserva reviewHistory de APROVADA, REPROVADA e PARCIAL para evolucao.

Em entregas materiais, o host pode escolher para aprovacao final um modelo
mais forte que o executor. E opcao nativa, nao exigencia de provedor nem
licenca para delegar contra o usuario. Continua nao-autor, somente-leitura,
com pedido original/lista/provas completos; sem revisor real, gate pendente.
