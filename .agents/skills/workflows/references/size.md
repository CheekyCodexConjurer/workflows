# Tamanho do arquivo tocado

Fonte unica da politica de tamanho. Coesao, responsabilidades, acoplamento,
dependencias e legibilidade decidem; linhas so sinalizam. Vale para o arquivo
**tocado** pela tarefa, nunca para o repositorio inteiro. Configuracao em
`project.md`.

## Limite do projeto vence

`maxFileLines` declarado em `.workflows.json` sempre vence as faixas: projeto que
exige ate 300 linhas continua exigindo. Sem ele, valem as faixas de codigo.

## Faixas dinamicas (arquivo de codigo)

| Linhas | Exigencia |
|---|---|
| ate 300 | ideal, nada a exigir |
| 301-450 | permitido com uma responsabilidade clara; sem justificativa obrigatoria |
| 451-600 | justificativa arquitetural **e** excecao registrada, conferida pelo revisor |
| acima de 600 | exige modularizacao por responsabilidade, ou excecao estrutural comprovada (`wf-ledger size-exception`) verificada pelo revisor |

Arquivo **novo** (ausente em `HEAD`) acima de 600 linhas e recusado por padrao,
mas admite **excecao estrutural comprovada** registrada via `wf-ledger
size-exception` e verificada pelo revisor independente quando a unidade for
genuinamente indivisivel e coesa. Arquivo **legado** acima do limite duro (600)
e bloqueado sem excecao: so passa com **excecao estrutural registrada**
(`wf-ledger size-exception`) verificada pelo revisor; registrada a excecao,
aceita correcao localizada, sem obrigar refatoracao do arquivo inteiro. Nunca
crie arquivo artificial so para caber no contador: dividir sem melhorar
coesao/responsabilidade e achado.

## Nao-codigo, gerado, fixture e terceiros

Documentacao, `generated`/bundle/lock, fixtures, binarios/midia, dados,
schema/tabela coesa, migracao indivisivel e codigo de terceiros recebem alerta,
nao bloqueio, salvo `maxFileLines` declarado; coesao continua valendo.

## Registrar excecao

`node wf-ledger.mjs size-exception --file <livro> --path <rel> --reason <texto>`

Grava `sizeExceptions[<rel>] = {reason, date, revision}`; exige arquivo ja no
escopo e justificativa arquitetural concreta (min. 20 caracteres). Nunca edite o
livro a mao. O gate aceita `justifications[<rel>]` ou
`sizeExceptions[<rel>].reason` e exige revisao independente da justificativa nas
faixas `>= 451` (inclusive `> 600` com excecao estrutural) ou acima de
`maxFileLines`. Excecao nao dispensa teste nem revisao independente.
