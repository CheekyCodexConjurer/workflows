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
- `review-surface --evidence revisao.json`: registra revisao independente
  somente-leitura de uma superficie estavel em paralelo (`surfaceReviews`),
  vinculada a `files`, `checkedRequirements` e `snapshot`.
- `review --evidence revisao.json`: importa e consolida revisao final de
  nao-autor vinculada ao pedido e conteudo (agregando superficies validas de
  `surfaceReviews` quando `consolidateSurfaces: true`).

Revisao objetiva: `reviewer` diferente de `author`, `verdict`
`APROVADA`/`REPROVADA`/`PARCIAL`, `requestSha256`, `requirementsSha256`,
`configSha256`, `snapshot`, `tableSha256`, `checkedRequirements`,
`checkedControls` e `blockers` (notas numericas `scores` sao opcionais e
mantidas apenas para compatibilidade com livros legados). Mudar arquivo invalida
apenas os testes e superficies de revisao cujos caminhos observados foram
afetados.
