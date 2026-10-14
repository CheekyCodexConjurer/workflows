# Frentes e papeis

Filosofia central: **minimizar o tempo total ate a conclusao correta, utilizando
todo paralelismo efetivamente util.**

**Instrucoes explicitas do usuario na tarefa atual sempre prevalecem sobre
padroes genericos de delegacao (nunca ignorar um pedido consciente de nao usar
subagentes).** Quando nao houver proibicao do usuario na tarefa atual, os modos
executores (`DELIVER`, `BUG.FIX`, `DEBUG`, `AUDIT.FIX`) identificam e despacham
frentes independentes e revisoes em paralelo por padrao, em qualquer etapa (ler,
pesquisar, implementar, testar e revisar), sem limites numericos arbitrarios na
skill. Respeite a capacidade real do host, as dependencias e a propriedade
exclusiva de escrita. Trabalho pequeno e coeso pode ficar com o principal.

BRAIN e ALINHAMENTO sao estritamente individuais: nenhuma chamada a subagente ou
outro modelo sob nenhuma circunstancia (inclusive via `workflow`, Agent Teams ou
PTC `run_code`), nem para leitura (`modes.md`).

Cada frente recebe meta, area/arquivos exclusivos, permissao do modo, fatos
necessarios, restricoes e resultado/prova esperados. Avance assim que a
dependencia resolver, sem esperar frentes irrelevantes. O principal integra,
confere o caminho completo e mantem livro/checklist; marque concluido so com prova.

## Reaproveitar frente ja aberta antes de abrir outra

Antes de criar um agente, consulte os que ja existem (`list_agents` no DSH) e
prefira continuar um **continuavel ja concluido** quando ele tiver o
contexto relevante e a permissao adequada ao novo trabalho: retomar custa menos
do que reconstruir contexto do zero. Continue a frente relacionada pela
mensagem nativa do host (`send_message` no DSH), nao por mecanismo externo, sem
repetir investigacoes validas. Nao confunda reuso de sessao com garantia de
de KV-cache: no DSH, `subagent_fork` compartilha o prefixo quando usa o mesmo
modelo/provedor, enquanto `subagent` inicia contexto limpo. Reaproveitar nao
reabre o que ja foi aprovado: o novo pedido explica o delta e o agente nao refaz
o que ja esta valido.

Crie um agente novo quando: o trabalho e paralelo e independente; o escopo e
incompativel (outra area, outra permissao, outro papel, como revisor
somente-leitura); ou a retomada custaria mais do que um contexto limpo (frente
longa e poluida, contexto irrelevante, permissao errada). **Nunca sacrifique
paralelismo util so para reutilizar um agente**: se ha frentes independentes
prontas, abra-as em paralelo mesmo que exista um agente ocioso. Reutilizacao e
economia de contexto, nao meta; a meta e concluir corretamente no menor tempo.

Dois escritores **nunca** na mesma area ao mesmo tempo. Perdido contato nao
prova que escritor parou: confirme conclusao/interrupcao nativa antes de
redistribuir. Revisor sempre somente-leitura, nunca autor; sem terminal
irrestrito, autofix, preparacao de index ou scratch mutante. **Nenhum agente
cria links, junctions ou symlinks para pastas do repo**, inclusive em scratch.
Compartilhe contexto util do CodeGraph. Retorno curto: resultado, arquivos,
testes e pendencias. Handle nao e conclusao.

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

No DSH, configure `toolFilter` / preset `read-only` nos revisores; se um host
nao oferecer perfil read-only nativo para filhos, restrinja pelas ferramentas de
leitura do host e nunca exponha shell irrestrito como read-only. Revisoes de
superficies estaveis correm em paralelo com outras implementacoes e consolidam
no fechamento (`review.md`).
