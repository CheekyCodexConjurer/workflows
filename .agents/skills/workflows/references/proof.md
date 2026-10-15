# Prova curta e verificavel

Antes de mudar, nomeie comportamento esperado, falha e verificacao suficiente.
Selecione os testes por risco, dependencias e caminhos afetados
(`requiredTests` / `observedPaths`): um teste declarado e exigido quando citado
por entrega, atingido por arquivo alterado (`paths`), vinculado a
`liveSurface`, marcado `always: true` ou quando configuracao/dependencia real
muda; os demais ficam registrados como pulados com motivo. Reaproveite recibos
de prova enquanto os caminhos observados (`observedPaths`) e a configuracao nao
mudarem: edicoes em outras areas nao invalidam provas validas.

Provas de frentes independentes rodam em paralelo: cada frente prova o proprio
resultado sem esperar frentes irrelevantes, e o principal segue trabalhando
enquanto elas executam. Uma prova so e invalidada quando os caminhos que ela
observa mudam (`observedPaths`); a delegacao e reavaliada tambem na prova, que
costuma abrir frentes novas (suites, superficies e casos independentes).

Exija prova efetiva de resultado e regressao sem impor RED/GREEN ou mutacao
cerimoniais onde nao se aplicam. Quando um teste novo de regressao exigir RED
(`newTests: [IDs]` no spec) ou mutacao demonstrada, execute RED antes de GREEN
com `wf-watch --ledger livro --timeout SEG --test ID --phase red --expect-failure
--command-json '["executavel","teste"]'`. **Falha de infraestrutura, erro de
spawn (`exitCode: 125`) ou timeout nunca valem como prova RED.** Depois rode o
mesmo comando em `green`, sem `--expect-failure`.

Asserte resultado, valores, estado persistido e efeitos; contar chamadas ou
procurar frases nao prova comportamento. Paridade exercita ao menos resultado
permitido **e** rejeitado, motivos e estado/lifecycle relevante; duas saidas
vazias ou bloqueado=bloqueado nao demonstram equivalencia util.

A tabela e gerada por `wf-ledger table --file livro --output tabela.md`, nunca
escrita a mao, e `wf-gate` exige esse texto exato no relatorio (`table(book)`):

| Exigencia | Onde (arquivo/commit) | Teste que prova | Estado |
|---|---|---|---|
| 1: cada exigencia consolidada congelada, sem omissoes | caminho/revisao | ID e evidencia observada | atendido/parcial/nao feito/bloqueado |

O revisor recebe **pedido original e lista congelada**; compara cada linha,
nao so diff ou relato. Item sem linha/prova e nao feito; o gate recusa omissao.
`wf-gate --ledger livro --table tabela.md` confere scope staged, conteudo,
tamanho/excecao (`size.md`), entregas, testes obrigatorios (`requiredTests`),
RED valido para `newTests`, hashes e revisao APROVADA. `--preflight` confere
antes de stage, mas nao autoriza commit. Superficies ao vivo em
`.workflows.json` exigem execucao real (`kind: "live"`). Se houver ferramenta de
mutacao configurada, rode nas linhas alteradas; sem ela, registre **pulado**.
Fechamento local: `commit.md`.
