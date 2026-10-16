# Prova curta e verificavel

Antes de mudar, nomeie comportamento esperado, falha e verificacao suficiente.
Selecione os testes por risco, dependencias e caminhos afetados
(`requiredTests`/`observedPaths`): o teste e exigido quando citado por entrega,
atingido por arquivo alterado (`paths`), vinculado a `liveSurface`, marcado
`always: true` ou quando configuracao/dependencia real muda; os demais ficam
registrados como pulados com motivo.

Provas de frentes independentes rodam em paralelo: cada frente prova o proprio
resultado sem esperar frentes irrelevantes, e a delegacao e reavaliada tambem na
prova, que costuma abrir frentes novas (suites, superficies e casos).

## Quando rodar o que

A selecao por impacto e o **padrao**, valendo por configuracao
(`requiredTests`/`observedPaths`), nunca por nome ou caminho fixo de projeto:
durante a correcao rode so o teste ligado ao arquivo e comportamento que voce
acabou de mudar; no fechamento, uma **cobertura especifica suficiente** para as
alteracoes satisfaz a prova. A execucao completa da suite **nao e exigida automaticamente**:
fica reservada ao **pedido explicito do usuario** ou a uma mudanca de alcance amplo com **justificativa**.

Uma prova valida se **reusa** enquanto o **comando** da suite, a **definicao relevante** dela e os **arquivos que ela cobre** nao mudarem.
Edicao em outra suite ou em arquivo **sem relacao** com a cobertura dela **nao** a invalida;
mudar o comando, a configuracao relevante ou algum arquivo coberto invalida somente aquela prova.
**A verificacao que conta e a que rodou depois da ultima edicao:** o que foi conferido antes da mudanca esta vencido por ela, independentemente de ter passado.
A frescura e conferida **por suite**: `wf-watch` grava no registro o hash da definicao da suite
executada (`suiteSha256`) ao lado do hash global (`configSha256`), e `wf-gate` compara o da suite.
Registro anterior a esse campo nao vira aprovacao silenciosa: sem ele, vale a comparacao **global**,
mais estrita -- so passa enquanto a configuracao inteira nao mudou.
Registre **exatamente quais testes e quais arquivos** foram cobertos, e nunca apresente um teste parcial como execucao da suite completa --
nem no relatorio, nem no livro, nem na resposta final.

Testes necessarios **ausentes ou falhos** continuam bloqueando o fechamento;
RED/GREEN, mutacao e superficies ao vivo valem para a **parte alterada**, nao cerimonialmente para o repositorio inteiro.
Mudar a **definicao de uma suite** (comando, `paths`, `timeoutSeconds`, `kind`, `always`)
exige essa suite e o que depende dela. Inclusao e remocao sao **proporcionais**: suite **nova**
exige apenas ela, que ainda nao tem execucao registrada, sem obrigar as demais; suite **removida**
exige quem herdou os `paths` dela, e sem herdeiro o fechamento **recusa** por cobertura orfa.
Campo **fora** de `tests` (superficies ao vivo, mutacao, limite de linhas, pastas protegidas, idioma),
dependencia compartilhada, lockfile ou impacto desconhecido continuam exigindo cobertura ampla.

Exija prova efetiva de resultado e regressao. Quando um teste novo exigir RED
(`newTests: [IDs]` no spec) ou mutacao demonstrada, execute RED antes de GREEN com
`wf-watch --ledger livro --timeout SEG --test ID --phase red --expect-failure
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

O revisor compara cada linha da tabela contra o pedido, nao so diff ou relato;
item sem linha/prova e nao feito, e o gate recusa omissao.
`wf-gate --ledger livro --table tabela.md` confere scope staged, conteudo,
tamanho/excecao (`size.md`), entregas, testes obrigatorios (`requiredTests`), RED
valido para `newTests`, hashes e revisao APROVADA; `--preflight` confere antes de
stage, mas nao autoriza commit. Superficies ao vivo em `.workflows.json` exigem
execucao real (`kind: "live"`); com ferramenta de mutacao configurada, rode nas
linhas alteradas, sem ela registre **pulado**. Fechamento local: `commit.md`.

Quem registra (`wf-ledger`) e quem confere no fechamento (`wf-gate`) aceitam as
**MESMAS representacoes validas**: caminhos e duplicatas (`normalizeFiles`),
exigencias comparadas por conjunto e datas por instante (`Date.parse`), nunca por
texto -- as funcoes de `wf-review.mjs` sao a fonte unica. **Nao duplique validacao
com regra diferente** entre `wf-ledger`, `wf-review` e `wf-gate`, e **nao resolva
divergencia ignorando campo decisivo**: os campos que decidem o fechamento sao
relidos do documento (prova no disco + sha256). Exemplos que tem de continuar
corretos: **nao aprovar prova reprovada so porque o registro do livro foi mudado**;
**nao recusar prova valida porque o registro normalizou caminhos, duplicatas ou
datas de forma diferente**.

**Metricas de fechamento**, nos mecanismos existentes e sem plataforma nova: o livro ja guarda execucoes com inicio/fim, e `wf-ledger decide --id D --key K --value V --evidence arquivo` registra **tempo total**, **execucoes completas e de mutacao**, **rodadas de revisao**, **quais rodadas acharam problema novo, correcao incompleta ou regressao** e **o que foi reaproveitado**. Isto e **observabilidade para o relatorio, nao um gate**: nenhum gate le essas decisoes, entao o registro e devido quando o relatorio for pedido -- nao como cerimonia obrigatoria em toda entrega.
