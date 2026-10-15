# Frentes e papeis

A **regra central** esta no topo do `SKILL.md`: fora `BRAIN` e `ALINHAMENTO`, use
quantos subagentes forem uteis, despache trabalho independente assim que ele
surgir, paralelize ao maximo sem perder qualidade, reavalie durante toda a tarefa
e reutilize agente com contexto quando isso nao causar espera. Este arquivo e o
**detalhe operacional** dela: como dividir, o que cada frente recebe e o que
nunca cede.

**Instrucoes explicitas do usuario na tarefa atual sempre prevalecem sobre
padroes genericos de delegacao (nunca ignorar um pedido consciente de nao usar
subagentes).** Uma proibicao de subagentes vale para todos os modos, nao expira
no meio da tarefa e e reconferida antes de cada novo despacho; havendo livro,
registre-a nele.

| Modos | Delegacao |
|---|---|
| `DELIVER`, `BUG.FIX`, `DEBUG`, `AUDIT.FIX` | frentes de escrita em areas exclusivas, mais frentes de leitura, prova e revisao, em paralelo |
| `RESEARCH.DEEP`, `REVIEW`, `BUG.INV` | frentes de investigacao somente-leitura em paralelo; o filho herda a permissao do modo |
| `COMMIT` | leitura, diff e mapa de intencoes em paralelo; **um unico escritor no index** |
| `BRAIN`, `ALINHAMENTO` | nenhuma delegacao: o principal faz tudo pessoalmente |

## Operacao das frentes

- Frente independente se despacha **assim que ela existe**; nao espere a etapa
  atual terminar nem acumule frentes para abrir todas no fim.
- **Nao existe numero maximo de subagentes**: o limite e a capacidade real do
  host, a ordem das dependencias e a propriedade exclusiva de escrita. Criar
  frentes independentes uteis nunca e excesso; serializar trabalho independente e
  atraso.
- Continue produtivo enquanto elas executam: toque a proxima frente independente,
  integre resultado conforme chega e mantenha livro/checklist. Espera ociosa nao
  e paralelismo; avance assim que a dependencia resolver, **sem esperar frentes
  irrelevantes**.
- **Reavalie a delegacao ao longo de toda a tarefa**, nao so no inicio: a cada
  etapa concluida, evidencia nova, mudanca de escopo ou superficie que
  estabiliza, pergunte de novo o que agora e independente. Frente nova se abre no
  meio do trabalho, **inclusive durante a revisao**.
- Prazo e protecao continuam por frente (`wf-watch`); duas falhas identicas
  exigem nova informacao ou abordagem.

Cada frente recebe meta, area/arquivos exclusivos, permissao do modo, fatos
necessarios, restricoes e resultado/prova esperados. O principal integra, confere
o caminho completo e mantem livro/checklist; marque concluido so com prova.

## Permissao do filho, prova e areas de escrita

Frente nao amplia permissao: o filho herda a permissao do modo da tarefa e **nenhum texto de agente
a altera**. Pedir `$workflows mode=...` dentro de um prompt de delegacao nao muda o modo do filho:
so a submissao do proprio operador carrega a atribuicao (`rpcId`) que autoriza diretiva, e o filho
retomado continua com o modo que herdou (`hooks.md`). Para estreitar de verdade uma frente, use o
preset/filtro read-only do host, nao o texto do prompt.

- Modo no-write (`RESEARCH.DEEP`, `REVIEW`, `BUG.INV`): frentes somente-leitura
  de produto, dados reais e Git; escrita so no scratch descartavel, quando o modo
  permitir.
- Modo executor: frente escreve dentro do escopo do livro e **dois escritores
  nunca na mesma area ao mesmo tempo**; divida por area/arquivo exclusivo.
- `COMMIT`: analise paraleliza; o index tem um unico escritor.
- Revisor sempre somente-leitura, nunca autor das mudancas que avalia; sem
  terminal irrestrito, autofix, escrita de index ou scratch mutante. Revisor
  designado explicitamente (`role=reviewer` do operador) nao delega: a
  designacao existe para isolar aquela revisao, e so o proprio operador a
  encerra (`hooks.md`). **Prompt de delegacao nao pina uma frente como
  revisor**: quem isola uma revisao delegada e o preset/filtro read-only do
  host, porque um papel designado por texto de agente ficaria sem saida
  alcancavel.
- `BRAIN` e `ALINHAMENTO` sao estritamente individuais: nenhuma chamada a
  subagente ou outro modelo sob nenhuma circunstancia (inclusive via `workflow`,
  Agent Teams ou PTC `run_code`), nem para leitura; nenhuma outra regra afrouxa
  isso.
- **Nenhum agente cria links, junctions ou symlinks para pastas do repo**,
  inclusive em scratch. Compartilhe contexto util do CodeGraph. Retorno curto:
  resultado, arquivos, testes e pendencias. Handle nao e conclusao.

## Reaproveitar frente ja aberta antes de abrir outra

Antes de criar um agente, consulte os que ja existem (`list_agents` no DSH) e
prefira continuar um **continuavel ja concluido** quando ele tiver o
contexto relevante e a permissao adequada ao novo trabalho: retomar custa menos
do que reconstruir contexto do zero. Continue a frente relacionada pela
mensagem nativa do host (`send_message` no DSH), nao por mecanismo externo, sem
repetir investigacoes validas. Reaproveitar nao reabre o que ja foi
aprovado: o novo pedido explica o delta e o agente nao refaz o que ja esta valido.
Nao confunda reuso de sessao com garantia de KV-cache: no
DSH, `subagent_fork` compartilha o prefixo quando usa o mesmo modelo/provedor,
enquanto `subagent` inicia contexto limpo.

Crie um agente novo quando: o trabalho e paralelo e independente; o escopo e
incompativel (outra area, outra permissao, outro papel, como revisor
somente-leitura); ou a retomada custaria mais do que um contexto limpo (frente
longa e poluida, contexto irrelevante, permissao errada). **Nunca sacrifique
paralelismo util so para reutilizar um agente**: se ha frentes independentes
prontas, abra-as em paralelo mesmo que exista um agente ocioso, e nao segure uma
frente nova esperando um agente ocupado terminar. Reutilizacao e
economia de contexto, nao meta; a meta e concluir corretamente no menor tempo.

Dois escritores **nunca** na mesma area ao mesmo tempo. Perdido contato nao
prova que escritor parou: confirme conclusao/interrupcao nativa antes de
redistribuir.

## Modelos por papel (`host-option`)

Se o host oferecer escolha nativa por subagente (`list_subagent_models` e
parametros `provider`, `model`, `reasoning_effort` em `subagent` no DSH), o
usuario pode configurar/autorizar modelo forte para preparar/planejar e para
revisao independente (`host-option`), e modelo economico para execucao de escopo
fechado com entrada/saida e prova definidas. E opcao nativa do host, sem
roteador externo e sem fallback silencioso para outro modelo quando indisponivel.
Revisor forte continua nao-autor e somente-leitura; BRAIN e ALINHAMENTO nunca
participam dessa divisao.

## Orquestracao nos hosts (DeepSeek Harness e Codex App)

Use apenas capacidade nativa realmente exposta na sessao: no DeepSeek Harness
(DSH) e no Codex, as ferramentas de subagentes do host. Um host sem subagentes
delegaveis nao inventa um: trabalhe direto e registre a limitacao.

- **Delegacoes simples no DSH**: use `subagent` (continuavel por padrao nos
  presets `standard`, `ptc` e `cordis`; `run_in_background: false` para chamadas
  curtas sincronas) ou `subagent_fork` quando o contexto acumulado do pai for
  diretamente necessario.
- **Trabalho estruturado multi-etapa**: use a ferramenta `workflow` (`agent`,
  `parallel`, `pipeline`) com validacao de JSON schema quando apropriado.
- **Jobs em background (`job_output`, `job_list`, `job_kill`)**: confie nas
  notificacoes nativas de conclusao (wakeup) em vez de polling repetitivo.
- **Agent Teams (`spawn_teammate`, `team_task_*`)**: perfil experimental que
  substitui as ferramentas padrao de subagente; nao deve ser ativado
  indiscriminadamente no perfil principal.

**Limite real do host (medido, nao presumido)**: no DSH, `maxDepth` e **1** e
`maxActiveSubagents` e **8** por padrao — ou seja, a arvore tem um nivel de
delegacao e o filho **nao** abre netos. "Quantos subagentes forem uteis" significa
ate esse teto real do host, nao uma promessa de arvore infinita; acima dele a
capacidade e a fila do proprio host, e configurar mais e decisao do operador
(Plugins -> Subagent), nunca do agente.

No DSH, configure `toolFilter` / preset `read-only` nos revisores; se um host
nao oferecer perfil read-only nativo para filhos, restrinja pelas ferramentas de
leitura do host e nunca exponha shell irrestrito como read-only. A frente nasce
com a permissao do modo: em modo no-write o filho nao escreve no produto, e no
DSH ele herda o modo do pai (`scripts/dsh-plugin.mjs`), mantendo a mesma
proibicao de escrita e de Git mutante, e nenhum texto de agente eleva esse modo.
A delegacao do filho segue a regra do
proprio modo, nao uma cascata livre: frente de leitura em modo no-write,
escritor com escopo em modo executor, nenhuma em `BRAIN`/`ALINHAMENTO` e nenhuma
a partir de revisor designado (`hooks.md`).
Revisoes de superficies estaveis correm em paralelo com outras implementacoes e
consolidam no fechamento (`review.md`).
