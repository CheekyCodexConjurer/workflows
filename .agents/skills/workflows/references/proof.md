# Prova curta e verificavel

Antes de mudar, nomeie comportamento esperado, falha e verificacao suficiente.
**Todo teste novo deve falhar no codigo antigo**: execute RED antes de GREEN,
ou altere deliberadamente a causa numa copia descartavel e demonstre que o
teste detecta essa mutacao. Ausencia do script antigo demonstra recurso novo,
nao a qualidade de todas as recusas: confira tambem casos negativos reais.
Nunca ajuste a expectativa so para reproduzir a implementacao.

Asserte resultado, valores, estado persistido e efeitos; contar chamadas ou
procurar frases nao prova comportamento. Paridade exercita ao menos resultado
permitido **e** rejeitado, motivos e estado/lifecycle relevante; duas saidas
vazias ou bloqueado= bloqueado nao demonstram equivalencia util.
Confira cedo o caminho completo e as regressoes afetadas. Prova real de
processo/integracao/concorrencia usa execucao observada, nao somente leitura.

`wf-watch --ledger livro --timeout SEG --test ID --phase red --expect-failure
--command-json '["executavel","teste"]'` guarda falha real, prazo, saidas e hashes.
Depois rode o mesmo teste em green, sem expect-failure. Use `newTests: [IDs]`
no spec para exigir RED no gate. RED por timeout nao vale. Guarde a base/mutacao
usada; comandos, codigo, ambiente e resultados precisam corresponder.

`wf-ledger table --file livro --output tabela.md` gera:

| Exigencia original | Onde (arquivo/commit) | Teste que prova | Estado |
|---|---|---|---|
| cada item literal numerado, sem omissoes | caminho/revisao | ID e evidencia observada | atendido/parcial/nao feito/bloqueado |

O revisor recebe **pedido original e lista congelada**; compara cada linha,
nao so diff ou relato. Item sem linha/prova e nao feito; o gate recusa omissao.
Marque explicitamente parcial/nao feito; nao chame autoinspecao de independente.
Teste faltante/antigo deixa gate aberto. `wf-gate --ledger livro --table tabela.md`
confere scope staged, conteudo, tamanho/excecao (`size.md`), todas as entregas e
testes obrigatorios, RED para
newTests, hashes e revisao APROVADA. `--preflight` confere antes de stage, mas
nao autoriza commit e nao enfraquece prova/revisao. Superficies ao vivo em
`.workflows.json` exigem execucao real, nao so simulado. Se houver ferramenta de
mutacao configurada, rode nas linhas alteradas; sem ela, registre **pulado**.
Recibos vinculam comandos, saidas, diff, configuracao e conteudo. Fechamento
local: `commit.md`.
