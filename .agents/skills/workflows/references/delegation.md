# Frentes e papeis

Fora de `BRAIN` e `ALINHAMENTO`, use quantos subagentes forem uteis: despache
trabalho independente **assim que ele existir**, paralelize ao maximo sem perder
qualidade, reavalie a delegacao durante toda a tarefa e reutilize agente com
contexto quando isso nao causar espera. **Instrucoes explicitas do usuario na
tarefa atual sempre prevalecem**: nunca ignore um pedido consciente de nao usar
subagentes, e reconfira a proibicao antes de cada novo despacho.

Ao identificar duas ou mais partes independentes dentro da sua responsabilidade,
com resultado verificavel e sem conflito de escrita, distribua essas partes assim
que houver capacidade disponivel. Vale no planejamento e de novo quando surgir
frente nova, sem fase de aprovacao nem chamada adicional de modelo; tarefa curta
ou sequencial segue direto, sem preencher nivel nenhum por obrigacao.

| Modos | Delegacao |
|---|---|
| `DELIVER`, `BUG.FIX`, `DEBUG`, `AUDIT.FIX` | frentes de escrita em areas exclusivas, mais frentes de leitura, prova e revisao, em paralelo |
| `RESEARCH.DEEP`, `REVIEW`, `BUG.INV` | frentes de investigacao somente-leitura; o filho herda a permissao do modo |
| `COMMIT` | leitura, diff e mapa de intencoes em paralelo; **um unico escritor no index** |
| `BRAIN`, `ALINHAMENTO` | nenhuma delegacao: o principal faz tudo pessoalmente |

Cada frente recebe meta, area e arquivos exclusivos, permissao do modo, fatos
necessarios, restricoes, o resultado ou a prova esperada e, onde houver
redistribuicao, a orientacao de delegacao aplicavel e o limite disponivel. O
principal integra, confere o caminho completo e marca concluido apenas com prova.
Criar frentes independentes nunca e excesso; serializar trabalho independente e
atraso. Nao existe teto numerico proprio do Workflows: o limite e a capacidade real
do host.

## Dois niveis no DSH

Politica do pacote, nao conclusao sobre outros produtos: no DeepSeek Harness a
delegacao alcanca **dois niveis** quando a sessao oferece essa capacidade (o
principal no nivel 0, descendentes ate o nivel 2). Codex e Antigravity distribuem
pelo principal, sem netos, e harness desconhecido segue o que a sessao realmente
expoe. Nivel 3 ou superior nao e liberado.

- **Escopo**: cada agente redistribui apenas partes da responsabilidade que
  recebeu. Quem delega reserva uma area e o filho divide essa area em
  responsabilidades menores e exclusivas, sem aprovacao rotineira do principal.
- **Exclusividade**: vale para a equipe inteira, principal incluido, e quem delegou
  nao edita o que entregou aos descendentes. Mudanca que ultrapasse o escopo
  recebido ou toque interface compartilhada e combinada com o responsavel antes de
  editar.
- **Instrucoes do descendente**: todo descendente segue o Workflows e carrega
  somente as referencias necessarias, sem reler o pacote inteiro nem receber
  historico enorme.
- **Integracao**: quem delega continua nas partes que ficaram consigo e espera pelo
  caminho nativo; cada agente reune e confere os resultados dos seus filhos antes de
  entregar a propria frente, e o principal segue responsavel pelo funcionamento
  completo e pelo pedido original. Conferir o filho nao substitui a revisao
  independente, e nao ha papel obrigatorio de gerente nem revisao extra por nivel.
- **Capacidade e recuperacao**: profundidade e quantidade simultanea sao limites
  diferentes, e quem manda e a sessao. Agente esperando descendente pode continuar
  ocupando vaga; se a delegacao nova nao for admitida, use agente disponivel ou faca
  a parte direto, sem tentativa repetida e sem esperar descendente que nao chegou a
  existir. Falha de delegacao nao dispensa concluir nem declarar pendente a parte.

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
nativa do host, explique o delta e nao repita o que ja esta valido. Respeite o
alcance de mensagem e retomada que a sessao oferece: nao suponha que qualquer
agente alcanca qualquer outro da equipe. Reaproveitar nao herda aprovacao antiga:
exige prova nova para a versao atual.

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
somente-leitura do host, nunca do texto do prompt. A profundidade declarada e
politica de uso, nao garantia: vale onde a sessao expoe a capacidade, e limite
ausente, esgotado ou recusado nao se contorna com outro processo, terminal ou
servico.
