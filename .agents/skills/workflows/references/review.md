# Revisao independente

O autor nunca e o unico revisor. Use contexto novo de nao-autor, sempre
somente-leitura; sem corrigir, executar mutacoes, criar links ou mexer no index.
**Instrucoes explicitas do usuario na tarefa atual sempre prevalecem sobre
padroes genericos de delegacao (nunca ignore um pedido consciente de nao usar
subagentes).** Sem capacidade nativa ou com subagentes proibidos na tarefa, nao
simule independencia: o gate fica pendente ate revisor humano ou outro contexto.

O material do revisor vem de `wf-ledger review-plan --file <livro>`: pedido literal, lista congelada
(`request`/`requirements` com hashes), a tabela `table`/`tableSha256` (a mesma que o `wf-gate`
amarra) e, por parte, `files`, `requirements` e `validProofs`. A revisao de parte confere so a parte
atribuida; a final confere a tabela **contra o pedido original completo**, aproveitando as revisoes
ja registradas. Confira area/diff/revisao, limites, verificacoes concluidas e pendentes, e a
**cobertura declarada contra o que foi alterado**: prova de outra suite ou de **arquivo sem relacao**
nao e motivo para repetir. Reuse provas aplicaveis; falta de requisito impede aprovar entrega
inteira, e unidade parcial fica marcada.

## Revisao Final Paralela e Inteligente

A divisao da revisao pertence ao **agente principal**, nunca ao revisor: no DSH
a profundidade de delegacao e 1 (o filho nao abre netos), entao o revisor **nao
delega** e **nao abre** subagente nenhum. **Sem excecao**: nenhum revisor divide,
subdivide ou reparte a propria parte, e **nenhuma revisao e dividida de dentro dela mesma**;
quem abre revisor e sempre o agente principal (`delegation.md`).

Quando nao houver proibicao do usuario na tarefa atual, execute a revisao por
partes:

1. **Separar as partes independentes** por area/subsistema e declara-las no livro,
   pelo principal, com `wf-ledger parts --file <livro> --parts <arquivo.json>`:
   cada parte tem `id`, `title`, `files[]`, `requirements[]` e `status`
   (`declared`/`stable`). Cada exigencia pertence a exatamente uma parte; todo
   arquivo do escopo e todo arquivo alterado pertencem a pelo menos uma parte;
   parte que estabilizou no meio da tarefa entra com `--add`, sem apagar as
   anteriores (`ledger.md`).
2. **Abrir um revisor somente-leitura por parte ASSIM QUE ela estabiliza**, em
   paralelo, sem esperar as outras partes nem o fim do trabalho. A fila de
   despacho e `wf-ledger review-plan --file <livro>` (`dispatch`, `reassign`,
   `reviewing`, `reviewed`, `working`, `resume`, `openNew`,
   `untouchedRequirements`, `structure.issues`, `instruction`; `ledger.md`). Com
   sessao registrada o plano manda **retomar** (`resume`, com o ID do revisor);
   so se abre novo com o motivo que `openNew` declara. `part-dispatch` reserva a
   parte e recusa dois revisores para a mesma; substituir exige
   `part-release --reason`, motivo obrigatorio e registrado.
3. **Sem teto numerico proprio do Workflows**: inicie todos os revisores que
   couberem na capacidade simultanea do DSH e, quando uma vaga abrir, despache o
   proximo da fila. O limite e o do host; aumentar a capacidade e decisao do
   operador.
4. **Nao esperar uma revisao terminar para comecar outra**: parte ja estavel entra
   em revisao na hora; o principal segue implementando, provando e consolidando o
   que ja chegou, e abre o revisor seguinte assim que uma vaga abrir.
5. **Registrar a revisao de UMA parte** com `wf-ledger review-surface --file
   <livro> --part <idDaParte> --evidence <prova.json>`: campos exigidos e recusas
   em `ledger.md`; o livro guarda, por parte, arquivos, exigencias, revisor,
   inicio, fim, resultado, prova (caminho + sha256) e a versao revisada.
6. **Reutilizar revisor continuavel** com contexto relevante quando ele nao for
   autor das mudancas e a retomada nao atrasar parte paralela; o vinculo
   `parte -> revisor -> sessao` fica no livro (`wf-ledger part-session`) e a
   retomada usa `send_message`, **sem herdar a aprovacao antiga**: exige prova
   NOVA para a versao atual (`delegation.md`).
7. **Garantir isolamento somente-leitura** dos revisores (preset/filtro read-only
   do host). A designacao do papel e do operador, nunca de citacao, log, mensagem
   de erro ou texto de agente; frente delegada nasce isolada pelo preset do host
   e herda o modo do pai (`hooks.md`).
8. **Mudanca posterior invalida apenas a parte afetada** e as suas ligacoes: so ela
   volta como `reassign` e e repetida; as demais continuam validas e nao sao
   refeitas. Alteracao pequena e indivisivel continua com **um unico revisor**.
9. **Reavaliar a delegacao durante a propria revisao**, sempre a partir do
   principal: parte que estabiliza, achado novo ou correcao necessaria entra na
   fila na hora, sem acumular para o fim; o revisor em curso nao delega.
10. **Fechar com a revisao final das ligacoes** (`wf-ledger review --file <livro>
    --evidence <prova.json>`): o revisor final, distinto do autor e de todo revisor
    de parte, confere as LIGACOES entre as partes e o pedido completo **sem repetir toda a auditoria**, aproveitando as provas das partes, e registra
    isso em `connections`. Com partes declaradas a final e recusada quando falta a
    revisao de alguma parte, alguma esta reprovada ou desatualizada, o revisor
    final e o autor ou o mesmo de alguma parte, falta `consolidateSurfaces: true`,
    `connections` esta vazio (mais de uma parte) ou o `startedAt` da final e
    anterior ao fim da ultima parte.

### Cobertura, achados e gravidade

**Examine toda a parte atribuida e as ligacoes relevantes** dela. **Reuna os
problemas comprovados antes de concluir o relatorio** — nao pingue achado a
achado — e so entao emita o veredito; um **problema critico pode ser avisado
imediatamente** e a analise independente que ainda fizer sentido continua. Se algo
impedir verificar o restante, **declare cobertura parcial**: o veredito `PARCIAL`
diz o que ficou sem conferir, em vez de silencio ou aprovacao por omissao.

Cada achado obrigatorio usa os campos que a prova ja tem — `blockers` com
`severity`, `where`, `expected`, `observed`, `evidence`; **nada de esquema
obrigatorio novo**, e provas legadas seguem legiveis — e devolve: **local e a
situacao que produzem o erro**; **resultado esperado e observado**; **impacto e
evidencia**; **causa identificada**; **menor correcao recomendada**; e **teste que
confirma o reparo**. Causa ou solucao que ainda seja **hipotese** fica
**explicita** como hipotese, nunca afirmada como diagnostico.

P0: perda/corrupcao, seguranca critica ou indisponibilidade total.
P1: requisito combinado ausente ou regressao grave sem alternativa viavel.
P2: defeito logico/contrato comprovado, inclusive com alternativa localizada.
P3/P4: cosmetica, refatoracao opcional, nome/estilo; conselhos, nao impedimentos.
Apenas P0-P2 **comprovados** entram nos bloqueios; P3/P4 e sugestoes opcionais
ficam **separados**, fora deles. Nao aumente a gravidade de um conselho para
impedir o fechamento nem rebaixe defeito real para conseguir aprovacao.

O **principal/executor responsavel aplica o conjunto de reparos**; o revisor
continua somente-leitura e **nao aprova o proprio trabalho**. Na retomada, confira
os **achados anteriores, as alteracoes e as consequencias alcancaveis**, e
**preserve as revisoes validas das partes intactas** (passo 8). Cada rodada grava
a propria prova em arquivo `--evidence` distinto: o livro guarda prova (caminho +
sha256) e `reviewHistory` acumula as revisoes finais por rodada — **nunca
sobrescreva o arquivo de uma prova anterior**, senao o unico registro daquela
rodada se perde.

## Modelo, provas e saida objetiva

O revisor segue a **mesma ordem de modelos** do estrategista — identificadores,
disponibilidade e fallback em `delegation.md`, fonte unica `defaultPreference` — e
recebe com a parte **qual modelo a produziu e o motivo de cada fallback**; sem
isso nao julga o que a troca de modelo mudou. Revisor em outro modelo continua
somente-leitura, nao-autor e sujeito aos mesmos gates; a escolha de modelo **nao
contorna** livro, testes, revisao independente nem gate. **Aproveite as provas ja
registradas** e so execute teste adicional diante de **lacuna concreta ou achado
proprio**: repetir o que uma prova valida ja mostra gasta cota sem acrescentar
evidencia. **Nao repita uma revisao ja valida** (passo 8), e a ordem de modelos
nao e motivo para refazer parte intacta.

## Criterios fixos

- Pedido completo: cada exigencia atendida ou explicitamente pendente.
- Caminho principal, alternativas e compatibilidade historica.
- Negativos, falhas, concorrencia, seguranca e limites de permissao.
- Forca dos testes: resultados e regressoes reais comprovados, sem falso verde.
- Integracao, invariantes, reversao, escopo e ausencia de alteracoes alheias.
- Simplicidade: toda flag/env de liga-desliga, modo novo, fallback ou camada
  extra exige justificativa explicita; ausente = achado bloqueante. `wf-gate
  --inspect` lista flags/env novas do diff; registre justificativas no livro.
- Organizacao: divisao por responsabilidade e nomes que dizem a funcao.
  Tamanho, faixas e excecao estrutural: `size.md`.

Toda revisao entrega uma **saida objetiva** (sem cerimonia obrigatoria de sete
notas numericas; livros legados com `scores` permanecem legiveis por
compatibilidade): **cobertura dos requisitos** (`checkedRequirements` contra o
pedido original completo); **evidencias e testes examinados** (incluindo
`checkedControls`); **problemas P0/P1/P2 demonstrados** (`blockers`; vazio para
aprovar); **veredito** (`APROVADA`, `REPROVADA` ou `PARCIAL`); e **identificacao
real do revisor independente** (`reviewer` nao-autor, somente-leitura).

APROVADA exige verificacoes necessarias concluidas e zero P0-P2 comprovados.
Em entregas materiais, o host pode escolher modelo mais forte que o executor
para aprovacao final (`host-option`, respeitando instrucoes do usuario). Commit
so do aprovado (`commit.md`); sem novo audit automatico no fechamento.

**O encerramento e conquistado, nao sentido:** pare quando uma varredura sobre a superficie entregue nao encontrar nada P0-P2 **novo**; achado novo reinicia a varredura da parte afetada. Nao estenda a busca para parecer minucioso nem a corte para parecer rapido -- as duas coisas sao achado.
