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
| acima de 600 | novo: bloqueado; legado: so com excecao registrada + justificativa |

Arquivo **novo** (ausente em `HEAD`) tem bloqueio duro acima de 600: modularize
por responsabilidade. Arquivo **legado** acima do limite aceita correcao
localizada, sem refatorar o arquivo inteiro, e nao pode crescer de forma
injustificada. Nunca crie arquivo artificial so para caber no contador: reduzir
contador sem melhorar estrutura nao e prova.

## Nao-codigo, gerado, fixture e terceiros

Documentacao, `generated`/bundle/lock, fixtures, binarios/midia, dados,
schema/tabela coesa, migracao indivisivel e codigo de terceiros recebem alerta,
nao bloqueio, salvo `maxFileLines` declarado; coesao e ausencia de crescimento
injustificado continuam valendo.

## Registrar excecao

`node wf-ledger.mjs size-exception --file <livro> --path <rel> --reason <texto>`

Grava `sizeExceptions[<rel>] = {reason, date, revision}`; exige arquivo ja no
escopo e motivo concreto (min. 20 caracteres). Nunca edite o livro a mao. O gate
aceita `justifications[<rel>]` ou `sizeExceptions[<rel>].reason`; na faixa >= 451
(ou >= limite declarado) uma das duas e obrigatoria. Excecao nao dispensa teste
nem revisao independente.
