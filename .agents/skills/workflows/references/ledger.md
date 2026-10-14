# Livro do objetivo

Antes de execucao write com varias entregas, um JSON por objetivo em
`.local/workflows/<id>.json` (ignorado no Git). BRAIN/no-write/COMMIT nao o
criam. Objetivo fechado fica como historico; nao misture objetivos simultaneos.
Checklist do host pode espelhar o livro, nao substitui autorizacoes/evidencias.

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
O pedido original e copiado com SHA256. init extrai conservadoramente cada
paragrafo/item literal e grava requirements numeradas e seu hash: nenhuma
exigencia depende de resumo do autor. Contexto extra pode permanecer na lista.
deliveries espelha 100% da lista, nao substitui o pedido. Nunca apague item.

Todos os comandos abaixo recebem `--file livro`:

- `show [--table]`: livro inteiro ou tabela compacta.
- `freeze`: migra livro legado uma unica vez; preserva legacyDeliveries.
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
  aceite explicito do revisor em pendingAfterCommit para permitir commit.
- `table --output tabela.md`: exigencia -> onde -> teste -> estado.
- `justify --name "flag:--nome" --reason "motivo concreto"`: justificativa
  explicita para controle detectado; o revisor ainda precisa julga-la.
- `size-exception --path <rel> --reason "motivo concreto"`: excecao de tamanho
  para arquivo ja no escopo; grava `sizeExceptions[<rel>] = {reason, date,
  revision}`. Unica forma oficial: nunca edite o livro a mao (`size.md`).
- `review --evidence revisao.json`: importa APROVADA de nao-autor, vinculada
  ao pedido e conteudo. Nao use isso para criar sua propria aprovacao.

Revisao: reviewer diferente de author, verdict APROVADA/REPROVADA/PARCIAL,
requestSha256, requirementsSha256 (lista congelada), configSha256,
snapshot (hashes dos arquivos), tableSha256, checkedRequirements (todos IDs),
checkedControls e scores nos sete aspectos de review.md. Historico guarda cada
revisao/notas; so APROVADA com blockers vazio libera gate. `wf-gate` verifica a
correspondencia; identidade/independencia
dependem do host ou revisor humano, nao de um nome digitado no JSON.

Atualizacoes tem trava exclusiva, revisao monotona e substituicao atomica;
falha de persistencia e erro, nunca sucesso alegado. Livro ocupado: confirme
o escritor, nao apague a trava nem repita em loop. Sem segredos no livro.
Mudar arquivos invalida testes/revisao anteriores que os cobriam.
Mediu melhor? Use a mesma chave, registre evidencia nova, nao cite a superada.
