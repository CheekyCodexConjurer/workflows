# Livro do objetivo

Antes de execucao write com varias entregas, um JSON por objetivo em
`.local/workflows/<id>.json` (ignorado no Git). BRAIN/no-write/COMMIT nao o
criam. Objetivo fechado fica como historico; nao misture objetivos simultaneos.
Aproveite a persistencia nativa de sessao/tarefas do host (como no DSH) em vez
de manter estados paralelos redundantes; o livro concentra apenas o contrato
auditavel de exigencias, autorizacoes, decisoes e provas da entrega.

Primeira acao apos compactacao, reinicio ou espera longa (5 minutos ou mais):
`node <skill>/scripts/wf-ledger.mjs show --file <livro>`.
Leia pedido/entregas, autorizacoes, decisoes ativas, bloqueios e proximo passo.
Continue do pendente, sem pedir novamente autorizacao que ja consta.
Cada bloqueio precisa de ID faltante conhecido; item autorizado/concluido
nao pode bloquear. Falha de ferramenta nao cancela obrigacao.

O `next` precisa ser acionavel sozinho depois de compactacao: cite o **arquivo:linha** ou o **comando** concreto, nunca so "continuar a etapa" -- medido nos livros deste repositorio: 22 de 22 tinham `next` vago, e nenhum sobrevive a perda de contexto. Ordem de autoridade quando as fontes divergirem: **pedido explicito do usuario** > **pedido congelado do livro** > **testes** > **comportamento atual do codigo**.

## Formato e comandos

Sem dependencias alem de Node existente; mesmos `.mjs` em PowerShell e bash.
Entradas alternativas: `scripts/wf.ps1 ledger ...` ou `bash scripts/wf ledger ...`.
`init --file livro --spec spec.json` nao sobrescreve livro existente.
Spec: id, goal, origin, requestFile, mode, language, author, repo, scratch,
scope (caminhos relativos explicitos), needs (IDs de permissao que faltariam),
deliveries [{id, requirement, status, where, tests}] e next.
O pedido original e copiado com SHA256. `init` extrai exigencias consolidadas por
secoes (`## `) do pedido (ou itens de topo quando nao ha secoes), evitando que
paragrafos explicativos virem linhas administrativas avulsas, e grava
`requirements` numeradas com hash: nenhuma exigencia depende de resumo do autor.
`deliveries` espelha 100% da lista congelada. Nunca apague item.

Todos os comandos abaixo recebem `--file livro`:

- `show [--table]`: livro inteiro ou tabela compacta.
- `freeze` / `consolidate`: `freeze` congela livro legado sem lista; `consolidate`
  migra livros legados fragmentados por paragrafo para exigencias consolidadas
  por secao (`## `), preservando historico em `legacyDeliveries`.
- `add-request --source arquivo`: acrescenta pedido literal sem renumerar/apagar
  exigencias anteriores. Mudanca invalida a cobertura da revisao antiga.
- `authorize --item ID --quote "citacao literal" --date ISO [--source arquivo]`:
  exige citacao presente no pedido/fonte, guarda data e hash, resolve bloqueio.
- `decide --id D --key latencia --value "1.2 s" --evidence arquivo`:
  exige evidencia nao vazia; supera automaticamente decisao ativa da mesma chave.
- `supersede --id antigo --by novo`: exige nova decisao ativa da mesma chave.
- `block --item ID --reason "o que falta"`: recusa autorizacao ja registrada,
  entrega concluida ou ID inexistente. Bloqueio e falta real, nao espera rotineira.
- `deliver --item ID --status complete|partial|pending|blocked --where '[...]'
  --tests '[...]'`: atualiza checklist; complete so depois de prova externa.
- `next --text "acao seguinte"`; `scope --paths lista.json`.
- `post-commit --item ID`: marca somente marco operacional posterior; exige
  aceite explicito do revisor em `pendingAfterCommit` para permitir commit.
- `table --output tabela.md`: exigencia -> onde -> teste -> estado.
- `justify --name "flag:--nome" --reason "motivo concreto"`: justificativa
  explicita para controle detectado; o revisor ainda precisa julga-la.
- `size-exception --path <rel> --reason "motivo concreto"`: excecao estrutural
  de tamanho para arquivo no escopo; grava `sizeExceptions[<rel>] = {reason,
  date, revision}` (`size.md`).
- `parts --parts arquivo.json` (ou `--add arquivo.json`): declara as partes de
  revisao (`id`, `title`, `files[]`, `requirements[]`, `status` `declared` ou
  `stable`). Cada exigencia pertence a exatamente uma parte; todo arquivo do
  escopo e todo arquivo alterado pertencem a pelo menos uma parte. `--add`
  acrescenta uma parte que estabilizou no meio da tarefa, sem apagar as demais.
- `review-plan [--changed arquivo.json]`: fila acionavel do despacho, feita pelo
  agente principal — `dispatch` (partes estaveis ainda sem revisao fresca),
  `reassign` (obsoletas por mudanca posterior), `reviewing`, `reviewed`,
  `working`, `resume`, `openNew`, `untouchedRequirements`, `structure.issues` e
  `instruction`. Para cada parte da fila o plano diz o que fazer com o revisor
  anterior: `resume` (`partId`, `reviewer`, `session`) manda RETOMAR a sessao
  registrada e `openNew` (`partId`, `reason`) manda ABRIR revisor novo, sempre
  com o motivo (sem vinculo, sessao nao continuavel/indisponivel, permissoes
  inadequadas ou revisor que participou da autoria). Parte com atribuicao ATIVA
  nao entra na fila de despacho: aparece em `working`, cuja `action` manda enviar
  a mudanca ao revisor que ja trabalha nela (`atualizar`) ou aguardar
  (`aguardar`) — nunca abrir outro. E o acionamento que faz a divisao comecar
  durante a execucao, quando uma parte estabiliza.
- `part-dispatch --part id --reviewer nome`: reserva a parte para um revisor;
  recusa dois revisores para a mesma parte e recusa substituir por outro nome um
  revisor com sessao retomavel registrada — retome a sessao ou registre a
  substituicao com `part-release --reason`/`part-session --status`.
- `part-session --part id --session ID [--reviewer nome] [--status available |
  unavailable | permissions | authorship] [--reason "..."]`: grava no livro o
  vinculo duravel parte -> revisor -> ID REAL da sessao do subagente, logo depois
  de abrir o revisor; e o que sobrevive a compactacao do chat e permite ao plano
  dizer retomar em vez de abrir. `--reviewer` e herdado da atribuicao ativa ou do
  vinculo anterior quando omitido, e todo estado diferente de `available` exige
  `--reason`; com atribuicao ativa, so a sessao do proprio revisor ativo pode ser
  gravada antes de liberar. O vinculo nao promete outro chat: `send_message`
  alcanca so filho continuavel do mesmo agente principal.
- `part-release --part id --reason "..."`: devolve a parte ao agente principal e
  exige o motivo. A atribuicao liberada nao volta sozinha a ser retomavel: o
  vinculo fica marcado como indisponivel com esse motivo e o plano passa a dizer
  abrir novo; quem quiser a MESMA sessao regrava o vinculo com `part-session`.
- Retomar revisor NAO reaproveita a aprovacao antiga: a parte continua obsoleta e
  so a prova NOVA do revisor retomado, para a versao atual dos arquivos e
  exigencias, volta a valer (`reviewFresh` confere snapshot e cobertura).
- `review-surface --part id --evidence revisao.json`: registra a revisao
  independente somente-leitura de UMA parte em paralelo (`surfaceReviews`),
  vinculada aos arquivos da parte, as exigencias dela e ao `snapshot`. A prova
  exige `reviewer` (nunca o autor), `verdict`, `files` (exatamente os arquivos da
  parte), `checkedRequirements` (exatamente as exigencias da parte), `blockers`,
  `snapshot` (hash de cada arquivo revisado), `requestSha256`,
  `requirementsSha256`, `startedAt` e `finishedAt`; o livro guarda, por parte,
  arquivos, exigencias, identidade do revisor, inicio, fim, resultado, prova
  (caminho + sha256) e a versao dos arquivos revisados.
- `review --evidence revisao.json`: importa e consolida a revisao final de
  nao-autor vinculada ao pedido e conteudo. Com mais de uma parte exige
  `consolidateSurfaces: true` e `connections` (ligacoes entre as partes) e recusa
  o fechamento quando falta a revisao de alguma parte, quando alguma esta
  reprovada ou desatualizada, quando o revisor final e o autor ou o mesmo de
  alguma parte, ou quando a final comecou antes de a ultima parte terminar; uma
  revisao final ampla nao substitui a revisao das partes declaradas.

Revisao objetiva: `reviewer` diferente de `author`, `verdict`
`APROVADA`/`REPROVADA`/`PARCIAL`, `requestSha256`, `requirementsSha256`,
`configSha256`, `snapshot`, `tableSha256`, `checkedRequirements`,
`checkedControls` e `blockers` (notas numericas `scores` sao opcionais e
mantidas apenas para compatibilidade com livros legados). Mudar arquivo invalida
a parte de revisao afetada (e as suas ligacoes) e apenas os testes cujos
caminhos observados foram afetados; as demais partes continuam validas.
