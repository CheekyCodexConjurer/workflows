# Frentes e papeis

Fora de `BRAIN` e `ALINHAMENTO`, use quantos subagentes forem uteis: despache
trabalho independente **assim que ele existir**, paralelize ao maximo sem perder
qualidade, reavalie a delegacao durante toda a tarefa e reutilize agente com
contexto quando isso nao causar espera. **Instrucoes explicitas do usuario na
tarefa atual sempre prevalecem**: nunca ignore um pedido consciente de nao usar
subagentes, e reconfira a proibicao antes de cada novo despacho.

| Modos | Delegacao |
|---|---|
| `DELIVER`, `BUG.FIX`, `DEBUG`, `AUDIT.FIX` | frentes de escrita em areas exclusivas, mais frentes de leitura, prova e revisao, em paralelo |
| `RESEARCH.DEEP`, `REVIEW`, `BUG.INV` | frentes de investigacao somente-leitura; o filho herda a permissao do modo |
| `COMMIT` | leitura, diff e mapa de intencoes em paralelo; **um unico escritor no index** |
| `BRAIN`, `ALINHAMENTO` | nenhuma delegacao: o principal faz tudo pessoalmente |

Cada frente recebe meta, area e arquivos exclusivos, permissao do modo, fatos
necessarios, restricoes e o resultado ou a prova esperada. O principal integra,
confere o caminho completo e marca concluido apenas com prova. Criar frentes
independentes nunca e excesso; serializar trabalho independente e atraso. Nao
existe teto numerico proprio do Workflows: o limite e a capacidade real do host.

## O que nunca cede

- **Frente nao amplia permissao**: o filho herda a permissao do modo da tarefa e
  nenhum texto de prompt a altera. Para estreitar de verdade, use o preset ou o
  filtro somente-leitura do host.
- **Dois escritores nunca na mesma area** ao mesmo tempo: divida por area ou
  arquivo exclusivo. Perdido o contato, confirme conclusao ou interrupcao nativa
  antes de redistribuir.
- **Revisor sempre somente-leitura e nunca autor** do que avalia: sem terminal
  irrestrito, sem corrigir, sem mexer no index e sem mutar o scratch. Quem divide
  a revisao e o agente principal, nenhuma revisao e dividida de dentro dela, e o
  revisor nao abre subagente nenhum.
- **Nenhum agente cria links, junctions ou symlinks** para pastas do repositorio.
- Retorno curto: resultado, arquivos, provas e pendencias; "terminei" ou um
  identificador de sessao nao e conclusao.

## Reaproveitar antes de abrir

Antes de criar um agente, veja os que ja existem e prefira continuar um
continuavel ja concluido quando ele tiver o contexto relevante e a permissao
adequada: retomar custa menos do que reconstruir contexto. Continue pela mensagem
nativa do host, explique o delta e nao repita o que ja esta valido. Reaproveitar
nao herda aprovacao antiga: exige prova nova para a versao atual.

Abra um agente novo quando o trabalho for paralelo e independente, quando o escopo
for incompativel (outra area, outra permissao, papel de revisor) ou quando a
retomada custaria mais do que um contexto limpo. **Nunca sacrifique paralelismo
util para reutilizar**: havendo frentes independentes prontas, abra-as em paralelo
mesmo com um agente ocioso, e nao segure frente nova esperando uma ocupada.

## Espera e mensagens nativas

Espera por subagente e **nativa**, nunca por polling: nada de `Start-Sleep` ou
consultas repetidas para aguardar. Confira antes as respostas que ja chegaram e,
enquanto houver trabalho independente, continue esse trabalho; restando apenas
esperar, retome pela notificacao de conclusao. Havendo algo util a dizer ao
usuario, a mensagem e natural, sem rotulo fixo. Trabalho que devolve
identificador de job usa a coleta nativa com espera quando apropriado. Isso vale
para espera por agentes e nao proibe esperas necessarias dentro de testes.

## Limite do host, declarado

Use apenas a capacidade que a sessao realmente expoe, pelo caminho de delegacao do
proprio host; host sem subagentes delegaveis nao inventa um: trabalhe direto e
registre a limitacao. Isolamento de revisor vem do preset ou do filtro
somente-leitura do host, nunca do texto do prompt. A profundidade de delegacao
costuma ser finita (o filho nao abre netos), entao a divisao e do principal.
