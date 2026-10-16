# Frentes, papeis e revisao

Fora de `BRAIN`, use quantos subagentes forem uteis para concluir a tarefa no menor
tempo possivel sem perder qualidade: distribua partes independentes assim que
estiverem prontas, reavalie a divisao durante toda a tarefa e reutilize agente com
contexto adequado. Vale no planejamento, na investigacao, na implementacao, nos
testes e na revisao, **inclusive para revisores**. **Instrucoes explicitas do
usuario na tarefa atual sempre prevalecem**: nunca ignore um pedido consciente de
nao usar subagentes, e reconfira a proibicao antes de cada novo despacho.

Ao identificar duas ou mais partes independentes dentro da sua responsabilidade,
com resultado verificavel e sem conflito de escrita, distribua essas partes assim
que houver capacidade disponivel: sem aprovacao rotineira do principal, sem esperar
o inicio ou o fechamento da tarefa, e sem cota por papel ou numero fixo de
revisores. Cada agente redistribui apenas partes da responsabilidade que recebeu, e
quem delegou nao edita o que entregou aos descendentes enquanto a frente entregue
estiver ativa: mudanca que ultrapasse o escopo recebido ou toque interface
compartilhada e combinada com o responsavel antes de editar. Respeite os limites
reais do harness, as dependencias e a independencia do trabalho; tarefa curta ou
estritamente sequencial segue direto, e decidir se delega nao abre etapa nem chamada
adicional de modelo. A divisao contempla as ligacoes entre componentes: nenhum
requisito nem a integracao fica sem responsavel.

## O que cada delegacao comunica

- Objetivo e resultado esperado.
- Escopo, contexto necessario e restricoes.
- Modo ativo e permissao.
- Criterio de conclusao e verificacao suficiente.
- Area de escrita exclusiva, quando houver escrita.
- Versao ou estado do trabalho a examinar, quando for relevante.

Todo descendente segue o Workflows e carrega somente as referencias necessarias,
sem reler o pacote inteiro nem receber historico enorme.

Quem delega continua no trabalho independente que ficou consigo, acompanha
conclusoes e bloqueios pelas ferramentas nativas, confere e reune o que recebeu e
segue responsavel pela cobertura da frente que recebeu. O principal mantem a
responsabilidade pela entrega integrada e pelo pedido original.

## Delegacao por modo

| Modos | Delegacao |
|---|---|
| `DELIVER`, `BUG.FIX`, `DEBUG`, `AUDIT.FIX` | frentes de escrita em areas exclusivas, mais frentes de leitura, prova e revisao, em paralelo |
| `RESEARCH.DEEP`, `REVIEW`, `BUG.INV` | frentes de investigacao somente-leitura; o filho herda a permissao do modo |
| `COMMIT` | leitura, diff e mapa de intencoes em paralelo; **um unico escritor no index** |
| `BRAIN` | nenhuma delegacao, em nenhum harness: o principal faz tudo pessoalmente |

## Limites por harness

Politica do pacote, nao conclusao sobre outros produtos: quantidade de agentes e
profundidade sao limites diferentes, e quem manda e o que a sessao realmente expoe.

| Harness | Distribuicao |
|---|---|
| DSH | principal no nivel 0, filhos no nivel 1 e descendentes ate o nivel 2, quando a sessao oferecer a capacidade; inclui revisores |
| Codex e Antigravity | o principal distribui as frentes; o revisor identifica divisao util e comunica ao principal, sem abrir descendente |
| Desconhecido | distribuicao pelo principal, respeitando a capacidade exposta |

Nivel 3 ou superior nao e liberado. `BRAIN` e individual em todos os harnesses, e
host sem subagentes delegaveis nao inventa um: trabalhe direto e declare a
limitacao.

## Revisao distribuida

No DSH o revisor pode subdividir a propria revisao dentro do limite de profundidade,
com os mesmos deveres deste documento, **desde que a sessao exponha uma rota de
delegacao que mantenha o descendente somente-leitura**; sem essa rota, o revisor nao
delega e a divisao e do principal (`Limite do host, declarado`). A divisao segue
requisito, componente, comportamento ou risco independente; nao existe numero fixo
de revisores, sequencia obrigatoria de papeis nem uma revisao por arquivo.

- Cada frente recebe uma responsabilidade delimitada, e leituras do mesmo arquivo
  por aspectos diferentes sao legitimas.
- Ninguem repete a auditoria inteira: a cobertura das interfaces e do funcionamento
  integrado tem responsavel explicito.
- O revisor que delegou reune os achados e entrega a conclusao consolidada da sua
  parte; o principal confere a cobertura completa e as pendencias entre as partes.
- Todos os revisores e seus descendentes sao somente-leitura com restricao efetiva
  do harness, nunca autores do material que avaliam, nao corrigem o produto, nao
  alteram Git e nao usam terminal irrestrito.

A conferencia do executor sobre o trabalho dos proprios filhos nao substitui a
revisao independente, que usa frente separada e nao autora; nao ha papel obrigatorio
de gerente nem revisao extra por nivel, e conferir cada revisor com uma nova revisao
completa nao e exigido. Aprovacao isolada de uma parte nao substitui a conferencia
da integracao e do pedido original, que segue com o principal.

## Revisar a mesma versao

A divisao usa um alvo claro e coerente entre as frentes: inclua a alteracao ainda
sem commit quando ela fizer parte da entrega, e nunca revise so o HEAD apresentando
isso como revisao do que veio depois.

Uma parte estavel pode ser revisada enquanto trabalho independente continua, e
alteracao posterior invalida somente a cobertura afetada. Antes de aceitar o
fechamento, confira se o material entregue ainda corresponde ao que foi revisado e
testado. Use os mecanismos existentes do harness e do Git: nao crie infraestrutura
de snapshot, registro ou controle de versao de revisao.

## Reaproveitar antes de abrir

Antes de criar um agente, veja os que ja existem e prefira continuar um continuavel
acessivel quando ele tiver o contexto e a permissao adequados, desde que isso nao
atrase trabalho independente: retomar custa menos do que reconstruir contexto.
Continue pela mensagem nativa do host, explique o delta e nao repita o que ja esta
valido. Depois de uma correcao, encaminhe o delta ao revisor que ja conhece aquela
parte, quando ele estiver disponivel.

Abra um agente novo quando o trabalho for paralelo e independente, quando o escopo
for incompativel (outra area, outra permissao, papel de revisor) ou quando a
retomada custaria mais do que um contexto limpo. **Nunca sacrifique paralelismo util
para reutilizar**: havendo frentes independentes prontas, abra-as em paralelo mesmo
com um agente ocioso, e nao segure frente nova esperando uma ocupada.

Nunca reutilize um autor como revisor independente da propria alteracao, e uma
aprovacao antiga nao aprova a versao nova: exige prova nova para a versao atual.
Respeite o alcance real de mensagem e de retomada que a sessao oferece. Ao
substituir um agente, repasse as descobertas uteis e a proxima acao, sem reiniciar
a investigacao.

## Conclusao, espera e prova

Cada revisor examina toda a parte atribuida, reune os problemas demonstrados e so
entao conclui; um problema critico pode ser avisado na hora, sem abandonar o resto
da cobertura. Achado traz evidencia e a menor correcao recomendada, hipotese
continua marcada como hipotese, e o revisor nao implementa a solucao.

A espera **por agente** e nativa, nunca por polling: nada de `Start-Sleep` ou
consultas repetidas para aguardar, o que nao proibe esperas necessarias dentro de um
teste. Confira antes as respostas que ja chegaram e, enquanto houver trabalho
independente, continue esse trabalho; restando apenas esperar, retome pela
notificacao de conclusao. Incorpore resultados conforme chegarem, sem esperar frente
irrelevante, e nao espere descendente que nao chegou a existir. Se a delegacao nova
nao for admitida, use agente disponivel ou faca a parte direto, sem tentativa
repetida; capacidade esgotada ou falha exige executar, redistribuir ou declarar
pendente a parte, e frente sem resultado nao conta como concluida. Havendo algo util
a dizer ao usuario, a mensagem e natural, sem rotulo fixo, e trabalho que devolve
identificador de job usa a coleta nativa com espera quando apropriado.

Reaproveite prova valida e rode a verificacao especifica do que mudou e do que
depende disso; nao repita teste nem suite completa so porque ha mais revisores.
Sugestao opcional de estilo ou de refatoracao nao reinicia o fechamento
(`verification.md` detalha prova, achados, veredito e commit).

## O que nunca cede

- **Frente nao amplia permissao**: o filho herda a permissao do modo da tarefa e
  nenhum texto de prompt a altera. Para estreitar de verdade, use o preset ou o
  filtro somente-leitura do host.
- **Dois escritores nunca na mesma area** ao mesmo tempo: divida por area ou
  arquivo exclusivo. Perdido o contato, confirme conclusao ou interrupcao nativa
  antes de redistribuir.
- **Revisor sempre somente-leitura e nunca autor** do que avalia, dele ou de seus
  descendentes: sem terminal irrestrito, sem corrigir, sem mexer no index e sem
  mutar o scratch.
- **Nenhum agente cria links, junctions ou symlinks** para pastas do repositorio.
- Retorno curto: resultado, arquivos, provas e pendencias; "terminei" ou um
  identificador de sessao nao e conclusao.

## Limite do host, declarado

Use apenas a capacidade que a sessao realmente expoe, pelo caminho de delegacao do
proprio host. Isolamento de revisor vem do preset ou do filtro somente-leitura do
host, nunca do texto do prompt: sem essa protecao efetiva, o revisor fica sem
descendentes e a distribuicao e do principal, com a limitacao declarada. A
profundidade declarada e politica de uso, nao garantia: vale onde a sessao expoe a
capacidade, e limite ausente, esgotado ou recusado nao se contorna com outro
processo, terminal ou servico.
