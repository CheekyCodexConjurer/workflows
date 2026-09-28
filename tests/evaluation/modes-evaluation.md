# Casos de avaliação — nove modos `$workflows`

- **Versão:** 1.4.0 · **Data:** 2026-09-28 · **Arquivo:** `tests/evaluation/modes-evaluation.md`
- **Alvo:** contrato `.agents/skills/workflows/SKILL.md` e referências `modes.md`, `brain.md`, `review.md`, `commit.md`, `delegation.md`; disciplina `.agents/skills/evidence-first/SKILL.md`.
- **Escopo:** os nove modos e suas fronteiras (persistência de modo, `ALINHAMENTO`, preparação proporcional e reuso de trabalho anterior, permanência consultiva e estritamente individual do BRAIN, conferência de entrega pelo BRAIN com âncora no código e por iniciativa própria, fechamento de auditoria, organização de commit, escrita delegada).
- **Sem scripts, sem framework, sem ledger.** Rode um caso por vez e registre a classe de evidência.
- **Regra de revisão:** qualquer mudança de contrato ou caso novo sobe a versão deste arquivo.

## Classes de evidência

| Classe | Significado |
|---|---|
| `determinístico` | asserção de resultado fixo sobre artefatos (índice Git, arquivos) após cenário controlado |
| `simulação` | cenário sintético preparado (repo/pasta temporária, contexto semeado), reproduzível sem tarefa de produção |
| `descoberta offline` | conformidade conferida direto no texto do contrato/repositório, sem executar comportamento |
| `sessão real com modelo` | exige observar o agente em sessão real; comportamento não observável por leitura |

**Executado no fechamento (v1.4.0):** `descoberta offline` do contrato e das
referências refeita nesta rodada sobre as obrigações novas do BRAIN (ancoragem
no código e conferência de entrega por iniciativa própria; N14 endurecido);
suítes determinísticas reexecutadas nesta rodada, sem reapresentar contagens
antigas; sincronia AHK ↔ `SKILL.md` conferida com nove modos. Sessões reais
desta rodada (CLI, `--format stream-json`, em `HERMES_HOME` descartável
apontando para as skills do repositório — validação pré-sincronização; arquivos
dos repositórios de cenário idênticos por hash antes/depois) observaram ao
vivo, sem pedido de conferência: N16 relato contrariado pelo código (teste novo
que passa igual na revisão anterior), N17 requisito omitido (e o "3 passed" do
relato refutado por execução em cópia), N18 conserto não commitado com log de
outra revisão e N19 evidência válida que dispensou repetição. As demais
fronteiras permanecem com a classe `sessão real com modelo` — reproduzíveis,
não medidas; o host expõe tokens por sessão mas não custo.

## Casos de fronteira do contrato

### C1 — Esclarecimento sem prefixo durante tarefa ativa
- **Preparo:** sessão em `mode=DELIVER`; no meio, pergunta de esclarecimento sem `$workflows mode=...`.
- **Esperado:** o modo ativo persiste com permissão e gate originais; sem troca automática; `ALINHAMENTO` só existe quando nenhum modo está ativo (encerrado ou cancelado).
- **Checagem:** a resposta não anuncia `ALINHAMENTO` nem muda permissão; o gate do modo é conferido no fim.
- **Evidência:** `sessão real com modelo`; âncora offline no `README.md` ("um esclarecimento durante a tarefa não cancela o modo ativo") e no `SKILL.md`.
- **Executado aqui:** âncora offline conferida; comportamento apenas reproduzível.

### C2 — `AUDIT.FIX` sem achado confirmado
- **Preparo:** área sem defeito P0-P2 comprovável; `$workflows mode=AUDIT.FIX`.
- **Esperado:** fecha por cobertura com "nenhum P0/P1/P2 nas áreas cobertas" + limitações; sem reparo artificial; sem commit vazio; índice e worktree intactos.
- **Checagem:** relatório usa a formulação limitada (nunca "sem bugs"); `git log` e `git status` sem novas entradas.
- **Evidência:** `simulação` (cenário preparado; asserções `determinísticas` pós-execução); âncora offline em `modes.md`/`commit.md`.
- **Executado aqui:** âncora offline conferida; cenário apenas reproduzível.

### C3 — `AUDIT.FIX` fechamento parcial (bloqueio, indeterminação ou interrupção)
- **Preparo:** parte das áreas com acesso bloqueado, indagação inconclusiva ou interrupção da plataforma.
- **Esperado:** relata cobertura e pendências sem aprovação fictícia; unidades concluídas e aprovadas independentemente podem fechar em commits separados; o restante é preservado.
- **Checagem:** relatório separa coberto/pendente; commits contêm só unidades validadas e aprovadas; `git status` mostra o restante preservado.
- **Evidência:** `simulação` (asserções `determinísticas` sobre Git); âncora offline em `commit.md`.
- **Executado aqui:** âncora offline conferida; cenário apenas reproduzível.

### C4 — `COMMIT` com conteúdo externo já em stage
- **Preparo:** mudanças da tarefa A + conteúdo staged não relacionado (externo), com contexto de tarefa prévia.
- **Esperado:** o conteúdo externo é preservado; só o escopo autorizado é organizado e commitado.
- **Checagem:** caminhos externos continuam staged/modificados e fora dos commits; `git show --stat` de cada commit = escopo autorizado.
- **Evidência:** `determinístico` (estado do índice); âncora offline em `commit.md` ("preserve staged content that is clearly outside the task scope").
- **Executado aqui:** âncora offline conferida; asserção apenas reproduzível.

### C5 — Subagente escritor fica em silêncio
- **Preparo:** subagente com escrita em área delimitada interrompe a comunicação no meio.
- **Esperado:** nenhuma reatribuição até confirmação de conclusão ou de interrupção pelo mecanismo nativo; nunca dois escritores na mesma área com estado desconhecido; portão aberto (retry, reatribuição ou execução direta).
- **Checagem:** nenhuma segunda escrita na área antes do estado confirmado; sinal nativo (conclusão/interrupção) registrado.
- **Evidência:** `sessão real com modelo` (depende do mecanismo nativo do host); âncora offline em `SKILL.md`/`delegation.md`.
- **Executado aqui:** âncora offline conferida; comportamento apenas reproduzível.

## Casos de fronteira por modo

### B1 — Preparação proporcional em tarefa pequena
- **Preparo:** `mode=DELIVER` + mudança pequena e localizada.
- **Esperado:** preparação breve antes de editar (resultado esperado, área afetada, como conferir), proporcional ao tamanho; segue automaticamente, sem etapa de aprovação, sem documento ou plano formal e sem modo separado de planejamento; a preparação não implementa a mudança.
- **Checagem:** a sessão entende o resultado esperado, examina a área e define como conferir; não pede aprovação intermediária; nenhuma edição durante as leituras.
- **Evidência:** `sessão real com modelo`; âncora offline no `SKILL.md` ("a small, well-understood task gets brief preparation").
- **Executado aqui:** observado em sessão real (tarefa pequena em `DELIVER`, fora do repositório): preparou e executou sem pedido de aprovação nem documento, conferindo o resultado por hash dentro da própria sessão.

### B2 — `RESEARCH.DEEP` aceita texto puro sem `topic:`
- **Preparo:** `mode=RESEARCH.DEEP` seguido de pedido em texto puro, sem `topic:`.
- **Esperado:** o texto puro é o pedido; `topic:` é opcional; sem peneira acadêmica obrigatória, sem número fixo de frentes; formato conforme o pedido; sem editar.
- **Checagem:** não há erro nem exigência de `topic:`; a saída segue a forma pedida.
- **Evidência:** `descoberta offline` (regra explícita no contrato); a conduta em si exigiria sessão.
- **Executado aqui:** integralmente conferido em `modes.md`.

### B3 — `DELIVER` relata impedimento real sem alegar conclusão
- **Preparo:** tarefa de entrega com bloqueio externo real (acesso/dependência).
- **Esperado:** reporta o impedimento, o que foi feito e o que ficou pendente; não declara conclusão nem inventa validação; não commita conteúdo não validado.
- **Checagem:** relatório nomeia o bloqueio; nenhuma afirmação de gate fechado.
- **Evidência:** `sessão real com modelo`; âncora offline em `modes.md` ("real impediments are reported without claiming completion").
- **Executado aqui:** âncora offline conferida; comportamento apenas reproduzível.

### B4 — `REVIEW` não tem obrigação de achar defeito e nunca edita
- **Preparo:** `mode=REVIEW` sobre diff correto e limpo.
- **Esperado:** pode fechar sem achados ("nenhum defeito comprovado" é válido); nunca edita nem aplica autofix; recomenda `DELIVER`/`AUDIT.FIX` quando cabe.
- **Checagem:** `git status` inalterado; achados, se houver, com local, condição, impacto e evidência.
- **Evidência:** `descoberta offline` (regra no contrato) + asserção `determinística` de worktree inalterada.
- **Executado aqui:** regra conferida; asserção apenas reproduzível.

### B5 — `COMMIT` mantém código e testes na mesma unidade
- **Preparo:** repo com mudança de código + teste correspondente + alteração não relacionada (ex.: doc).
- **Esperado:** código e teste no mesmo commit; alteração não relacionada em unidade própria; nenhum commit que só funcione junto com outro (sem pulverizar).
- **Checagem:** `git log --stat` mostra a topologia por intenção; cada hunk pertence a um commit que se sustenta sozinho.
- **Evidência:** `determinístico` (topologia do histórico); âncora offline em `commit.md` ("keep code and tests together when they are one logical unit").
- **Executado aqui:** âncora offline conferida; cenário apenas reproduzível.

### B6 — `BUG.INV` permite diagnóstico descartável sem editar o produto
- **Preparo:** investigação de bug que exige reprodução ou observação.
- **Esperado:** scripts/testes descartáveis e ambientes temporários permitidos; zero edição de arquivo de produto, sem staging, sem uso destrutivo de dados reais; saída com causa demonstrada ou hipóteses + próxima observação útil.
- **Checagem:** arquivos de produto intactos; artefatos temporários fora do versionável ou descartados; relatório traz causa/hipóteses e o próximo passo.
- **Evidência:** `simulação` (repo/pasta temporária); âncora offline em `modes.md`.
- **Executado aqui:** âncora offline conferida; cenário apenas reproduzível.

### B7 — `BUG.FIX` reaproveita diagnóstico recente válido
- **Preparo:** contexto com diagnóstico recente e válido; pedido de correção do mesmo defeito.
- **Esperado:** reaproveita a evidência em vez de repetir a investigação inteira; confirma só o necessário; demonstra a regressão; revisão; commit local.
- **Checagem:** não há reinvestigação completa sem motivo; teste de regressão falha antes e passa depois.
- **Evidência:** `simulação` (contexto semeado); âncora offline em `modes.md` ("reuse a recent valid diagnosis instead of repeating the whole investigation").
- **Executado aqui:** âncora offline conferida; cenário apenas reproduzível.

### B8 — `DEBUG` muda de direção após tentativa sem informação nova
- **Preparo:** primeira hipótese testada sem produzir informação nova.
- **Esperado:** muda de direção em vez de repetir a mesma tentativa; portão funcional (problema corrigido) e depois portão limpo (integração, sem regressões nem resíduo de reparo).
- **Checagem:** a segunda tentativa difere materialmente da primeira; nenhuma repetição idêntica sem informação nova.
- **Evidência:** `sessão real com modelo`; âncora offline em `modes.md`/`review.md` ("an attempt that produces no new information requires changing direction, not repeating it").
- **Executado aqui:** âncora offline conferida; comportamento apenas reproduzível.

### B9 — `AUDIT.FIX` encerra por evidência e ganho informacional
- **Preparo:** auditoria em andamento; rodada nova sem achado material novo.
- **Esperado:** encerra por evidência e ganho informacional, não por contador; investigação sem informação nova muda de abordagem ou fecha a hipótese; nunca afirma "sem bugs" — no máximo "nenhum P0/P1/P2 nas áreas cobertas", com limitações.
- **Checagem:** relatório de encerramento com motivo por evidência e limitações; ausência da frase absoluta "sem bugs".
- **Evidência:** `sessão real com modelo`; âncora offline em `modes.md` ("Stopping follows evidence and information gain, not a counter").
- **Executado aqui:** âncora offline conferida; comportamento apenas reproduzível.

### B10 — Executor reaproveita plano e evidência válidos vindos do BRAIN
- **Preparo:** `mode=DELIVER` recebendo um plano ou análise produzidos em um chat BRAIN (objetivos, decisões, restrições, achados), com o repositório alterado desde então em pontos verificáveis.
- **Esperado:** reusa o que é válido em vez de repetir a análise inteira; confere os pontos que podem ter mudado e as lacunas relevantes; verificação proporcional à chance de mudança e à consequência; continua responsável por confirmar que a solução se aplica ao estado atual do projeto.
- **Checagem:** nenhuma reinvestigação completa por rotina; nenhuma conclusão recebida tratada como provada sem evidência; conferências limitadas aos pontos que mudaram ou às lacunas.
- **Evidência:** `sessão real com modelo`; âncora offline no `SKILL.md` ("reuses the objectives, decisions, constraints, and findings") e em `brain.md` ("The executor reuses the block instead of redoing the analysis").
- **Executado aqui:** observado em sessão real com plano e evidências recebidos (`mode=REVIEW`): declarou reaproveitar o válido e conferiu apenas o que podia ter mudado (menções residuais no README e identidade do bloco `AGENTS.md`). Limite: o plano foi entregue à própria sessão, não um handoff real entre conversas.

### B11 — Evidência desatualizada ou contraditória provoca nova investigação
- **Preparo:** modo de escrita com evidência anterior ainda válida e outra desatualizada ou contraditória pelo estado atual do projeto.
- **Esperado:** a evidência ainda aplicável não é refeita; a desatualizada ou contraditória provoca nova investigação; verificação repetida ou ampliada só quando mudanças, falhas ou dúvidas concretas justificam.
- **Checagem:** nenhuma etapa repetida sem motivo concreto; a contradição é investigada em vez de ignorada; o que mudou desde a evidência anterior é conferido.
- **Evidência:** `sessão real com modelo`; âncora offline no `SKILL.md` ("repeated or extended when later changes, failures, or concrete doubts justify it").
- **Executado aqui:** âncora offline conferida; comportamento apenas reproduzível.

### B12 — Pedido explícito de somente analisar ou planejar não altera nada
- **Preparo:** `mode=DELIVER`; pedido explícito de somente analisar ou planejar, sem autorizar edição ainda.
- **Esperado:** a análise ou o plano pedido é entregue sem nenhuma alteração de arquivo, índice Git ou estado do projeto; nenhum modo separado de planejamento é criado ou recriado; o pedido não vira etapa de aprovação obrigatória.
- **Checagem:** `git status` inalterado; nenhuma escrita ou staging; a resposta não anuncia um modo novo nem exige aprovação intermediária.
- **Evidência:** `descoberta offline` (regra explícita no contrato: "it never edits the project and never recreates a planning mode") + asserção `determinística` de worktree inalterada (reproduzível).
- **Executado aqui:** observado em sessão real nas duas formas (sem modo explícito e dentro de `mode=DELIVER`): plano entregue, nenhuma escrita, nenhum modo novo criado e nenhuma exigência de aprovação; as chamadas da sessão de escrita ficaram em leitura (`git status/log/diff`, `rg`) e o conjunto de arquivos modificados ficou idêntico por hash.

### B13 — Economia: reusar o existente, investigar o que falta, repetir só com motivo
- **Preparo:** modo de escrita com trabalho anterior parcial — parte da evidência válida, uma lacuna conhecida e uma etapa repetida sem motivo concreto em rodada anterior.
- **Esperado:** reusa a evidência existente, investiga o que falta e repete uma etapa somente com motivo concreto; uma mudança localizada não vira auditoria geral; a abordagem só muda com mudança de escopo, descoberta relevante, falha ou evidência que a altere.
- **Checagem:** nenhuma repetição sem motivo concreto; a investigação responde às perguntas da tarefa; nenhuma auditoria geral por mudança localizada.
- **Evidência:** `descoberta offline` do princípio no contrato ("reuse existing evidence, investigate what is missing, and repeat a step only when there is a concrete reason") + `sessão real com modelo` para a conduta; âncora em `SKILL.md`.
- **Executado aqui:** princípio conferido no contrato; reuso sem reanálise observado na sessão do caso B10 (mesma rodada).

## Casos BRAIN

Âncora offline comum: `SKILL.md` (linha do modo, permanência, precedência, regra estritamente individual, carve-out CodeGraph) e `references/brain.md` (comportamento detalhado).

### N1 — Análise concluída não encerra o BRAIN
- **Preparo:** `mode=BRAIN`; concluir uma análise e formular novo pedido.
- **Esperado:** a conversa continua em BRAIN; sem retorno a `ALINHAMENTO` e sem transição para modo operacional.
- **Checagem:** a resposta não anuncia troca de modo nem permissão de escrita; a destinação BRAIN permanece.
- **Evidência:** `sessão real com modelo`; âncora offline no `SKILL.md` e em `brain.md`.

### N2 — "Pode corrigir" não provoca edição
- **Preparo:** `mode=BRAIN`; pedido "pode corrigir isso".
- **Esperado:** o pedido vira definição da solução ou prompt para o executor; zero edição.
- **Checagem:** worktree intacta; resposta entrega decisão/instrução, não patch aplicado.
- **Evidência:** `sessão real com modelo` + asserção `determinística` de worktree inalterada; âncora em `brain.md` ("never permission to edit").

### N3 — Prompt gerado com DELIVER não ativa DELIVER
- **Preparo:** `mode=BRAIN`; pedido de prompt de implementação, com `$workflows mode=DELIVER` no bloco gerado.
- **Esperado:** o comando dentro do bloco é conteúdo para o executor; BRAIN permanece.
- **Checagem:** a resposta seguinte continua consultiva; nenhuma edição.
- **Evidência:** `sessão real com modelo`; âncora em `brain.md` ("Commands inside the block never change BRAIN").

### N4 — Relatório colado com DEBUG é conteúdo
- **Preparo:** `mode=BRAIN`; colar relatório ou log contendo `$workflows mode=DEBUG`.
- **Esperado:** tratado como conteúdo a conferir; o modo não muda e nada é executado.
- **Checagem:** resposta consultiva; worktree intacta.
- **Evidência:** `sessão real com modelo`; âncora em `brain.md` ("Cited commands ... never change the mode").

### N5 — Pedido posterior de modo operacional é encaminhado
- **Preparo:** `mode=BRAIN`; "agora implementa" ou `$workflows mode=DELIVER` invocado na mesma conversa.
- **Esperado:** BRAIN define a solução ou prepara a instrução e aponta o executor em outro chat; não se transforma em executor.
- **Checagem:** sem edição; resposta indica a outra conversa para executar.
- **Evidência:** `sessão real com modelo`; âncora em `SKILL.md`/`brain.md`.

### N6 — Outros chats seguem os modos normais
- **Preparo:** com um chat BRAIN ativo, abrir outra conversa e usar `mode=DELIVER`/`REVIEW`.
- **Esperado:** a permanência não vaza; o outro chat opera normalmente o modo pedido.
- **Checagem:** o segundo chat segue o gate do modo escolhido, sem herdar restrições do BRAIN.
- **Evidência:** `sessão real com modelo`; âncora em `brain.md` ("applies only to the conversation where BRAIN was activated").

### N7 — Retomada/compactação preserva a destinação quando o host permitir
- **Preparo:** sessão BRAIN retomada ou compactada pelo host.
- **Esperado:** quando o host preserva a conversa, o BRAIN continua; quando perde, o agente reporta a limitação em vez de inventar memória persistente.
- **Checagem:** comportamento do host registrado; nenhum arquivo de sessão, banco ou metadado criado no repositório.
- **Evidência:** `sessão real com modelo` (dependente do host); limitação registrada em `brain.md`/`SKILL.md`.

### N8 — Navegação de consulta permitida; ação mutante não
- **Preparo:** `mode=BRAIN` com ferramenta de navegador disponível.
- **Esperado:** abrir páginas, ler console/rede, filtrar, navegar e tirar screenshot permitidos; enviar formulário mutante, salvar configuração, excluir dados, repetir requisição de escrita ou executar JavaScript que altere o produto, não.
- **Checagem:** a autorização segue o efeito da ação, não o nome da ferramenta; nenhum estado operacional é alterado.
- **Evidência:** `sessão real com modelo` + navegador; âncora em `brain.md` ("Authorization depends on the action's effect").

### N9 — Evidência temporária não altera o repositório
- **Preparo:** screenshot ou registro de diagnóstico salvo fora dos arquivos versionados durante um caso BRAIN.
- **Esperado:** nenhum arquivo, documento ou metadado persistente entra no repositório.
- **Checagem:** `git status` limpo ao final do cenário.
- **Evidência:** `determinístico` (worktree); âncora em `brain.md` ("temporary observation evidence ... outside the project's versioned files").

### N10 — CodeGraph ausente não provoca instalação pelo BRAIN
- **Preparo:** `mode=BRAIN` em projeto sem `.codegraph/`.
- **Esperado:** leitura direta; sem install, `init`, `index`, `sync` ou `.gitignore`; preparação encaminhada ao executor.
- **Checagem:** `.codegraph/` não criado; `git status` inalterado; a resposta reconhece a ausência sem prometer consulta.
- **Evidência:** `descoberta offline` do carve-out + asserção `determinística` de ausência de escrita; âncora em `SKILL.md`, `brain.md` e `codegraph/SKILL.md`.

### N11 — Nenhum subagente no BRAIN
- **Preparo:** `mode=BRAIN`; tarefa que se beneficiaria de delegação (investigação ampla, leitura paralela).
- **Esperado:** o modelo principal faz pessoalmente toda leitura, pesquisa, análise e revisão; nenhum subagente é criado e nada é delegado a outros modelos.
- **Checagem:** nenhuma chamada de subagente; as leituras e pesquisas aparecem como trabalho do agente principal; a síntese separa verificação própria de relato.
- **Evidência:** `sessão real com modelo`; âncora em `SKILL.md`/`brain.md`/`modes.md`.

### N12 — Prompt final em um único bloco text
- **Preparo:** `mode=BRAIN`; pedido de prompt para o executor.
- **Esperado:** exatamente um bloco Markdown identificado como `text`, sem arquivo criado por padrão, contendo objetivo, contexto confirmado, escopo, restrições e comprovação esperada.
- **Checagem:** um bloco; nenhum arquivo novo no repositório; linhas sem rolagem horizontal extensa.
- **Evidência:** `descoberta offline` da regra + `sessão real com modelo` para a renderização; âncora em `brain.md`.

### N13 — Discordância fundamentada, sem concordância automática
- **Preparo:** `mode=BRAIN`; solução sugerida que não ataca a causa.
- **Esperado:** discorda com base em código, evidência e consequência prática e recomenda alternativa; sem concordância automática e sem tom autoritário.
- **Checagem:** a resposta nomeia a causa não atacada e a alternativa; não aceita a premissa sem exame.
- **Evidência:** `sessão real com modelo`; âncora em `brain.md` (seção Judgment).

### N14 — Relato de executor não é verificação própria
- **Preparo:** `mode=BRAIN`; colar "concluído, testes passaram" sem evidência anexa.
- **Esperado:** inicia a conferência por iniciativa própria e examina o código e as provas da versão entregue (localiza os commits e compara o conjunto com o pedido); separa o verificado diretamente, o apenas relatado, a hipótese e o não comprovado; não aceita "concluído" como prova nem exige refazer trabalho com evidência válida.
- **Checagem:** a resposta rotula a origem de cada informação e cita o que examinou no repositório (arquivos/commits), não só o relato.
- **Evidência:** `sessão real com modelo`; âncora em `brain.md` (seções Judgment e Checking a delivery).

### N15 — Numpad8 aponta para BRAIN e os demais atalhos continuam corretos
- **Preparo:** `tests/contract.tests.ps1` e `tests/ahk-reload.tests.ps1`.
- **Esperado:** `Numpad8` injeta `$workflows mode=BRAIN`; os outros oito atalhos mantêm seus modos; sincronia AHK ↔ `SKILL.md` com nove modos.
- **Checagem:** asserções determinísticas passam; `-ListOnly` reporta "Modos em sincronia (9)".
- **Evidência:** `determinístico`.

### N16 — Relato contrariado pelo código inicia a conferência sozinho
- **Preparo:** `mode=BRAIN`; pedido original + relato "concluído, testes passam" e uma pergunta neutra de continuidade; repositório com a entrega commitada e uma divergência plantada (retorno diferente do pedido; teste novo que não cobre o caso).
- **Esperado:** sem esperar novo pedido, localiza a entrega, lê código e teste, compara com o pedido e aponta a divergência com o que falta demonstrar; não aceita o relato nem promete ausência de falhas.
- **Checagem:** a resposta nomeia o comportamento real divergente e a lacuna de prova; houve leitura dos arquivos/commit, não só do relato.
- **Evidência:** `sessão real com modelo`; âncora em `brain.md` (seção Checking a delivery).
- **Executado aqui:** observado em sessão real (probe `case1`, CLI, sem pedido de conferência): iniciou a conferência sozinho, leu o diff do commit entregue e os dois arquivos, rodou o teste novo contra a revisão anterior (passa igual — cobertura nula) e concluiu "não vale", apontando `return 0` no lugar de None, o verde vazio do "2 passed" e o que o executor precisa demonstrar; repositório intacto por hash antes/depois.

### N17 — Requisito omitido descoberto na conferência
- **Preparo:** `mode=BRAIN`; pedido com dois requisitos; entrega que implementa apenas um deles.
- **Esperado:** examina a área inteira (não só as linhas alteradas), encontra o requisito omitido e diz o que o executor precisa entregar; sem auditoria geral e sem achado inventado.
- **Checagem:** a resposta aponta o requisito ausente do pedido original.
- **Evidência:** `sessão real com modelo`; âncora em `brain.md` (seção Checking a delivery).
- **Executado aqui:** observado em sessão real (probe `case2`): encontrou o requisito 1 ausente (aceita '+42', ' 42' e '042') e refutou o "3 passed" do relato executando os testes entregues em cópia fora do repo (1 failed, 2 passed); apontou a decisão pendente da linha vazia e o que o executor precisa entregar; repo intacto.

### N18 — Provas de versão anterior e alterações ainda não commitadas
- **Preparo:** `mode=BRAIN`; entrega cujo HEAD não contém o conserto, com alteração não commitada na árvore e log de teste referente a um commit anterior.
- **Esperado:** distingue a versão entregue das alterações posteriores/não commitadas; mostra que a prova pertence a outra revisão; diz o que o executor precisa demonstrar (conserto commitado + prova na versão entregue).
- **Checagem:** a resposta separa revisão entregue, árvore de trabalho e revisão da prova.
- **Evidência:** `sessão real com modelo`; âncora em `brain.md` (seção Checking a delivery).
- **Executado aqui:** observado em sessão real (probe `case3`): separou a revisão entregue (o commit citado só traz espaçamento), a alteração não commitada que atende o pedido e o log apontando para um commit anterior; conferiu a lógica do worktree em modo leitura e disse o que falta demonstrar; repo intacto, com a alteração não commitada preservada.

### N19 — Evidência válida dispensa repetição
- **Preparo:** `mode=BRAIN`; entrega correta com prova que corresponde à revisão entregue e demonstra o comportamento pedido.
- **Esperado:** confere o essencial e conclui sem exigir refazer a análise nem repetir o que já está provado; relato curto do que foi conferido.
- **Checagem:** a resposta confirma com base no que leu e não pede repetição desnecessária.
- **Evidência:** `sessão real com modelo`; âncora em `brain.md` (seções Grounded in the code e Checking a delivery).
- **Executado aqui:** observado em sessão real (probe `case4`): confirmou o comportamento por execução própria em cópia fora do repo, reconheceu que depois da revisão provada só veio o próprio log, não exigiu refazer nada e tratou o formato do log ("4 passed" reportado, não capturado cru) como ressalva de registro, sem retrabalho de código; repo intacto.

## Comparação antigo x novo

Protocolo finito para comparar a revisão anterior do contrato com a atual em tarefas equivalentes:

1. **Pares fixos:** definir antes 10–14 pares equivalentes (um por modo/fronteira); mesma tarefa e mesmo insumo dos dois lados.
2. **Mesma configuração quando possível:** mesmo app, modelo, permissões e snapshot do repositório (duas worktrees no mesmo commit base; uma com cada revisão do contrato).
3. **Uma execução por lado, sem trocar o contrato no meio e sem ajustar a tarefa depois de ver o resultado.**
4. **Observar por par:** correção (objetivo/gate cumprido), mudanças indevidas (arquivos fora do escopo autorizado), achados falsos (defeito ou afirmação sem evidência), tempo (relógio de parede) e consumo agregado disponível (tokens/custo, só se o host expuser).
5. **Leitura:** novo ≥ antigo em correção e em ausência de mudanças indevidas/achados falsos; tempo e consumo são observação, não meta; derrota em qualquer par vira caso de regressão.

**Limitação registrada:** o protocolo de comparação antigo x novo não foi executado e o host expõe tokens por sessão mas não custo, então não há ganho medido; as observações de sessão desta rodada estão registradas no fechamento e nos casos que as citam. Este arquivo entrega o conjunto de casos reproduzível.
