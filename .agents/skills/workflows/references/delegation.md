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
  encerra. **Prompt de delegacao nao pina uma frente como revisor**: quem isola
  uma revisao delegada e o preset/filtro read-only do host, nunca o texto do
  prompt (`hooks.md`).
- **Quem divide a revisao e o agente principal**, nunca o revisor: o principal
  separa as partes, declara-as (`wf-ledger parts`) e abre um revisor
  somente-leitura por parte assim que ela estabiliza, despachando o proximo
  quando uma vaga abrir. A frente revisora recebe o envelope de
  `wf-ledger review-plan` (pedido, exigencias, tabela, parte e provas validas). A
  divisao de uma revisao nunca e feita de dentro dela
  (`review.md`), e o filho revisor **nao abre subagentes**. **Sem excecao**:
  nenhum revisor divide, subdivide ou reparte a propria parte — nem auxiliar, nem
  por frente —, qualquer que seja o tamanho dela.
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

Na revisao, esse reuso tem registro proprio no livro: o vinculo
`parte -> revisor -> ID real da sessao` (`wf-ledger part-session`), o plano
`review-plan` dizendo **retomar** ou **abrir novo** com o motivo, e
`part-release --reason` para substituir. Retomar **nao herda a aprovacao antiga**:
o revisor retomado confere a mudanca e emite prova para a versao atual dos
arquivos e exigencias (`review.md`, `ledger.md`).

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

## Estrategista (inicio da tarefa)

No inicio da tarefa, o agente principal consulta um **estrategista**: depois de
uma **leitura inicial curta**, ele devolve um brief **curto e pratico** com as
cinco secoes de `strategistBrief` (`scripts/wf-strategist.mjs`) -- `OBJETIVO
PROVAVEL` (pedido literal mais a leitura inferida), `ROTA MAIS DIRETA`, `FRENTES
EM PARALELO`, `RISCOS DECISIVOS` e `PROVAS NECESSARIAS`. O estrategista **nao
executa e nao escreve**: **o agente principal continua responsavel pelas decisoes
e pela execucao**, e a consulta nao transfere autoria, propriedade de area,
revisao nem gate.

## Estrategista e revisores: ordem de modelos

O estrategista **e os revisores** usam a mesma ordem de preferencia, com o **modelo principal da conversa como padrao** (decisao de 2026-10-16) e o Anti-Gravity como fallback:

1. **o modelo principal da conversa** (DeepSeek V4.1 Flash com esforco max):
   provider/model nulos, o padrao do host -- e o **primeiro** da lista;
2. **Gemini 4 Argon High**, pelo Anti-Gravity: provider `agy`, modelo
   `gemini-4-argon-high`;
3. **Sonnet 5.5 High**, pelo Anti-Gravity: provider `agy`, modelo
   `claude-sonnet-5-5-high`.

O sufixo `-high` **faz parte do identificador** do modelo; o esforco `high` existe separado (`reasoningEffort`/`thinkingLevel`) e o modulo o declara ao lado do id. Esses identificadores vivem num **unico ponto do codigo** -- `defaultPreference` em `scripts/wf-strategist.mjs` --, do qual a ordem, o fallback e o fim das tentativas sao derivados: **trocar de host e trocar aquele ponto**, nunca espalhar ids pelo texto ou pelos prompts. Inverter a ordem nao remove candidato nenhum: a capacidade de cair no Anti-Gravity continua e o motivo de cada fallback e sempre registrado (`chooseModel`/`nextCandidate`).

### Disponibilidade, cota e fallback

- **Confirme os identificadores no catalogo do host** antes de configurar a
  chamada: um id confirmado hoje nao e garantia de disponibilidade amanha.
- Verifique a disponibilidade por modelo e os limites de **5 horas** e
  **semanal** pelos **recursos ja existentes do Anti-Gravity** (status de
  cotas), **sem ler nem expor credenciais**.
- **Indisponivel nao e desconhecido**: consulta **indisponivel ou desatualizada**
  e **registrada como tal**, e o que decide o fallback e a **falha efetiva da
  chamada**, nunca a ausencia de informacao. Falhou por **limite, modelo
  indisponivel ou problema de acesso**, **tente o proximo da lista** e
  **registre qual modelo foi usado e o motivo de cada fallback**: `chooseModel` e
  `nextCandidate` devolvem exatamente essa decisao, prontos para o registro.
- **Nao faca chamadas extras ao modelo so para testar credito** e **nao repita
  indefinidamente o mesmo candidato**: esgotada a lista, pare e declare o motivo.
- **Fallback para o modelo principal e OUTRO subagente independente rodando esse
  modelo** — nunca o agente principal aprovando (nem revisando) a propria
  implementacao. **Uma execucao de uso unico nao comprova reutilizacao**.
- **Nao reinicie o aplicativo nem interrompa chats** para ativar mudanca de
  modelo/plugin, e **nao crie roteador externo** para contornar limitacao do
  host: a mecanica do DSH fica em `hooks.md`.

### Selecao nativa e alternativa honesta

Use a **selecao nativa de modelos e subagentes do host** quando disponivel e
confira antes se a **conversa atual** permite essa rota: permissoes de modelo
podem ter sido **fixadas no inicio da sessao** e so valem para sessoes novas.
Havendo limitacao real do host ou do plugin, **demonstre-a e entregue a
alternativa mais simples que funcione**, sem fingir selecao automatica ativa.
**Medido no DSH**: `subagent` nao aceita `provider`/`model`, `list_subagent_models`
nao existe e a ferramenta `workflow` e o caminho que aceita
`agent(prompt, { provider, model })`. Modelo economico para escopo fechado
continua **opcao nativa do host** (`host-option`), sem roteador externo e **sem
fallback silencioso**: todo fallback e declarado com o motivo.

## O que todo subagente segue

Todo subagente -- estrategista, executor e revisor -- **segue o Workflows como o
agente principal**: carrega a skill e as referencias necessarias, recebe o
**modo ativo** e **herda seus limites**. **Nenhum subagente ganha permissao
adicional por usar outro modelo**. Em `BRAIN` e `ALINHAMENTO` nao ha subagente
nenhum; revisores sao **somente-leitura** e **nunca revisam o proprio trabalho**;
**a escolha de modelo nao pode contornar o livro, os testes, a revisao
independente nem os gates**.

## Orquestracao nos hosts (DeepSeek Harness e Codex App)

Use apenas capacidade nativa realmente exposta na sessao: no DeepSeek Harness
(DSH) e no Codex, as ferramentas de subagentes do host. Um host sem subagentes
delegaveis nao inventa um: trabalhe direto e registre a limitacao.

- **Delegacoes simples no DSH**: use `subagent` (continuavel por padrao nos
  presets `standard`, `ptc` e `cordis`; `run_in_background: false` para chamadas
  curtas sincronas) ou `subagent_fork` com o contexto do pai; **trabalho
  estruturado multi-etapa** usa a ferramenta `workflow` (`agent`, `parallel`,
  `pipeline`), com validacao de JSON schema quando apropriado.
- **Espera por subagente e NATIVA, nunca por polling**: nada de `Start-Sleep`,
  sleep de terminal ou consultas repetidas para aguardar. Confira antes as
  respostas que ja chegaram; **enquanto houver trabalho independente, continue
  esse trabalho** e so entao aguarde. Restando so esperar, **encerre apenas o
  turno com status "aguardando"**, mantendo a tarefa em andamento para retomada
  pela **notificacao nativa** de conclusao. Trabalho que devolve `job_id` usa
  `job_output` com `wait` quando apropriado (`job_list`/`job_kill` no ciclo); o
  `job_id` **nao e** o ID de sessao do subagente, e nao existe ferramenta de
  espera a inventar. Isso vale para a espera **por subagentes** e **nao proibe
  esperas necessarias em testes** nem outros mecanismos legitimos.
- **Agent Teams (`spawn_teammate`, `team_task_*`)**: perfil experimental que
  substitui as ferramentas padrao de subagente; nao deve ser ativado
  indiscriminadamente no perfil principal.

**Limite real do host (medido, nao presumido)**: no DSH, `maxDepth` e **1** e
`maxActiveSubagents` e **8** por padrao: a arvore tem um nivel de delegacao e o
filho **nao** abre netos. "Quantos subagentes forem uteis" significa ate esse
teto real do host, nao arvore infinita; acima dele a capacidade e a fila do
proprio host, e configurar mais e decisao do operador (Plugins -> Subagent),
nunca do agente. A divisao da revisao respeita esse mesmo teto, sem teto numerico
proprio do Workflows e sem nenhum revisor abrindo outro.

No DSH, despache o revisor pela instancia somente-leitura que o `install-dsh.ps1`
instala (`subagent_readonly`, mascara `toolFilter`): so ela remove escrita e
delegacao do filho. A `subagent` comum NAO tem mascara — revisor aberto por ela
nasce com as ferramentas do pai, e texto de prompt nao conserta. A frente nasce
com a permissao do modo (no DSH herda o do pai, `scripts/dsh-plugin.mjs`), entao
em modo no-write nao escreve no produto e nenhum texto de agente eleva esse modo.
A delegacao do filho segue a regra do proprio modo, nao uma cascata livre: frente
de leitura em modo no-write, escritor com escopo em modo executor e nenhuma em
`BRAIN`/`ALINHAMENTO` (`hooks.md`). Dividir uma revisao nao e delegacao do filho:
as partes sao do agente principal, que abre um revisor somente-leitura por parte
estavel e nunca divide uma revisao de dentro dela (`review.md`).
