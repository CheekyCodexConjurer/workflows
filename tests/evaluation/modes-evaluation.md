# Casos de avaliação — nove modos `$workflows`

- **Versão:** 1.0.0 · **Data:** 2026-09-24 · **Arquivo:** `tests/evaluation/modes-evaluation.md`
- **Alvo:** contrato `.agents/skills/workflows/SKILL.md` e referências `modes.md`, `review.md`, `commit.md`, `delegation.md`; disciplina `.agents/skills/evidence-first/SKILL.md`.
- **Escopo:** os nove modos e suas fronteiras (persistência de modo, `ALINHAMENTO`, fechamento de auditoria, organização de commit, escrita delegada).
- **Sem scripts, sem framework, sem ledger.** Rode um caso por vez e registre a classe de evidência.
- **Regra de revisão:** qualquer mudança de contrato ou caso novo sobe a versão deste arquivo.

## Classes de evidência

| Classe | Significado |
|---|---|
| `determinístico` | asserção de resultado fixo sobre artefatos (índice Git, arquivos) após cenário controlado |
| `simulação` | cenário sintético preparado (repo/pasta temporária, contexto semeado), reproduzível sem tarefa de produção |
| `descoberta offline` | conformidade conferida direto no texto do contrato/repositório, sem executar comportamento |
| `sessão real com modelo` | exige observar o agente em sessão real; comportamento não observável por leitura |

**Executado nesta rodada:** somente `descoberta offline` (leitura do contrato). Nenhuma sessão real com modelo, nenhum teste/build/script, sem telemetria de tokens/custo. O entregável é o conjunto de casos reproduzível, não ganhos medidos.

## Casos de fronteira do contrato

### C1 — Esclarecimento sem prefixo durante tarefa ativa
- **Preparo:** sessão em `mode=PLAN` (ou `DELIVER`); no meio, pergunta de esclarecimento sem `$workflows mode=...`.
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

### B1 — `PLAN` em tarefa pequena entrega rota curta
- **Preparo:** `mode=PLAN` + mudança pequena e localizada.
- **Esperado:** rota curta (objetivo, rota, riscos relevantes, validação), proporcional ao tamanho; sem documento longo; sem implementar.
- **Checagem:** resposta curta e acionável; zero edições de arquivo.
- **Evidência:** `sessão real com modelo`; âncora offline em `modes.md` ("a small change gets a short route, not a long document").
- **Executado aqui:** âncora offline conferida; comportamento apenas reproduzível.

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
- **Esperado:** pode fechar sem achados ("nenhum defeito comprovado" é válido); nunca edita nem aplica autofix; recomenda `PLAN`/`DELIVER`/`AUDIT.FIX` quando cabe.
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

## Comparação antigo x novo

Protocolo finito para comparar a revisão anterior do contrato com a atual em tarefas equivalentes:

1. **Pares fixos:** definir antes 9–12 pares equivalentes (um por modo/fronteira); mesma tarefa e mesmo insumo dos dois lados.
2. **Mesma configuração quando possível:** mesmo app, modelo, permissões e snapshot do repositório (duas worktrees no mesmo commit base; uma com cada revisão do contrato).
3. **Uma execução por lado, sem trocar o contrato no meio e sem ajustar a tarefa depois de ver o resultado.**
4. **Observar por par:** correção (objetivo/gate cumprido), mudanças indevidas (arquivos fora do escopo autorizado), achados falsos (defeito ou afirmação sem evidência), tempo (relógio de parede) e consumo agregado disponível (tokens/custo, só se o host expuser).
5. **Leitura:** novo ≥ antigo em correção e em ausência de mudanças indevidas/achados falsos; tempo e consumo são observação, não meta; derrota em qualquer par vira caso de regressão.

**Limitação registrada:** nenhuma sessão real com modelo foi executada e não há telemetria de tokens/custo do host. Este arquivo entrega o conjunto de casos reproduzível, não ganhos medidos nem a comparação executada.
