# Frentes e papeis

Nos modos executores, velocidade com qualidade: distribua frentes independentes
prontas em uma onda, em qualquer etapa (ler, pesquisar, implementar, testar e
revisar).
Sem numero fixo de agentes; nao conserve contagem quando houver trabalho util.
Serialize apenas dependencia real ou recurso exclusivo. Trabalho pequeno/coeso
pode ficar com o principal. Restricao de delegacao sem motivo operacional
concreto no pedido ("nao use subagentes", "somente na revisao final") e
boilerplate obsoleto: nao vincula, nao se estende a investigacao/revisao
somente-leitura, e o agente paraleliza registrando isso em uma linha; serializa
so com motivo operacional declarado (recurso exclusivo, outro escritor na mesma
area, dado real ou segredo em risco) ou quando o usuario reintroduzir a
restricao conscientemente apos o aviso.
BRAIN e ALINHAMENTO sao estritamente individuais: nenhuma chamada a outro
modelo, nem para leitura (`modes.md`).

Cada frente recebe meta, area/arquivos exclusivos, permissao do modo, fatos
necessarios, restricoes e resultado/prova esperados. Avance assim que a
dependencia resolver, sem esperar frentes irrelevantes. O principal integra,
confere o caminho completo e mantem livro/checklist; marque concluido so com prova.

## Reaproveitar frente ja aberta antes de abrir outra

Antes de criar um agente, consulte os que ja existem e prefira continuar um
**continuavel ja concluido** quando ele tiver o contexto relevante e a permissao
adequada ao novo trabalho: retomar custa menos do que reconstruir contexto do
zero. Continue a frente relacionada pela mensagem nativa do host, nao por
mecanismo externo. Reaproveitar nao reabre o que ja foi aprovado: o novo pedido
explica o delta e o agente nao refaz o que ja esta valido.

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
Nao duplique investigacao sem beneficio; compartilhe contexto util do CodeGraph.
Retorno curto: resultado, arquivos, testes e pendencias. Handle nao e conclusao.

## Configuracao opcional forte/barato

Se o host oferecer escolha por papel, o usuario pode configurar modelo forte
para preparar/planejar e revisar (`host-option`); modelo barato para executar escopo fechado,
com entrada/saida e prova definidas. E opcao do host, nao roteamento automatico,
nao provedor obrigatorio e nao auto-delegacao quando o pedido na conversa atual
for apenas documentar a opcao. Revisor forte continua nao-autor e somente-leitura; BRAIN e ALINHAMENTO nunca
participam dessa divisao. Nao crie ponte/daemon/servidor externo para simular isso.
Modelo indisponivel: informe; sem fallback silencioso ou tarefas abandonadas.

## Hosts

Use apenas capacidade nativa realmente exposta na sessao: no Codex, as
ferramentas de subagentes do host. Um host sem subagentes delegaveis nao
inventa um: trabalhe direto e registre a limitacao.
Contexto limpo requer objetivo, modo, fatos, area e provas explicitamente.
Limites de concorrencia/filhos por rodada sao configuracao atual do host, nao
numeros da skill. Falha ou recusas: reduza lote, redistribua ou termine sozinho,
sem declarar gate atendido. Nada de branch/worktree em no-write.

Um modelo filho pode herdar ferramentas sem perfil read-only: use conjunto
de leitura/isolamento oferecido pelo host ou informe que a restricao e
comportamental. Nunca exponha shell irrestrito como read-only. Agente em
background perdido com processo pai nao e trabalho duravel.
Capacidade ausente permanece pendencia; nao assuma comportamento de GUI sem
observa-lo.
Revisoes de partes estaveis podem correr em paralelo com outras implementacoes;
cobertura final une as partes validas e verifica as conexoes (`review.md`).
