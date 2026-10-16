# Isolamento, plugins e hooks (DeepSeek Harness e Codex App)

Conferido em 2026-10-14. Distinga sempre **isolamento real do host/sistema
operacional** (sandbox `workspace-write`/`read-only`, presets de permissao e
`toolFilter` por agente) da **analise textual de linha de comando**
(`wf-guard.mjs`). Exemplos usam Node existente e caminhos absolutos do livro da
**tarefa/sessao** (troque `SKILLDIR`, `LIVRO` e `TABELA` pelos paths reais).

## DeepSeek Harness (DSH)

No DSH, combine as tres camadas nativas com o plugin Cordis minimo do repositorio:

1. **Sandbox nativo e presets de permissao**: `workspace-write` para execucao
   autorizada e `read-only` (ou restricao de ferramentas do agente) para `BRAIN`,
   `ALINHAMENTO`, `REVIEW`, `RESEARCH.DEEP`, `BUG.INV` e subagentes revisores.
2. **Plugin Cordis minimo (`scripts/dsh-plugin.mjs`)**: declara `export const inject = ['tools', 'skills']` (leitura segura via `ctx.get('tools')` / `ctx.get('skills')`) e integra-se as assinaturas oficiais do Cordis/DSH, conferidas no runtime instalado:
   - `agent/pre-step`: waterfall `(payload, next)` usando `payload.messages`, `payload.agent` e `await next()`, preservando a decisao (`{ ...decision, messages }`) e injetando `<skill_content name="workflows">` quando a **invocacao** (`$workflows` ou `/workflows`) aparece no texto do passo — inclusive no prompt de uma frente delegada, que assim recebe o contrato que vai seguir. A invocacao e o token: um caminho (`E:/Repositories/workflows/...`) ou uma URL nao injetam nada.
   - `tools/pre-execute`: waterfall `(exec, next)` usando `exec.name`, `exec.arguments` e `next()`, retornando `{ kind: 'deny', reason: 'RECUSADO: ...' }` quando bloqueado. `exec.deny()` **nao existe** no runtime: a recusa e o retorno do objeto.
   - `ctx.tools.guard`: `tools.guard(execution => string | undefined)`; string recusa, `undefined` libera. Roda depois do waterfall e so quando a decisao foi `allow`.
   - **Config do patch**: o instalador grava `config: enforced: true` na entrada `workflows-guard` e preserva esse campo em toda reinstalacao. O plugin **nao le** `enforced`: a protecao vem do codigo do guard, nunca do campo. Nao presuma enforcement adicional por ele.
   - **Livro do objetivo**: o plugin resolve o livro ativo do repo da sessao em `.local/workflows/**` (livro utilizavel mais recente daquele repo); `ledgerFile` no `config` do patch fixa um livro explicito, e o instalador grava esse pino **apenas no perfil dedicado**, nunca no perfil desktop, que serve todas as sessoes. Um `ledgerFile` configurado e ausente/invalido **falha fechado** para ferramentas de escrita e de terminal nos modos executores (`DELIVER`, `BUG.FIX`, `DEBUG`, `AUDIT.FIX`); leitura segue liberada e `COMMIT` nao e afetado. Um pino de outro repo e ignorado de proposito (naquele repo vale o livro dele) e, sem livro utilizavel, nao ha escopo declarado a fiscalizar. Como a escolha e pelo livro mais recente **daquele repo**, uma tarefa nova precisa criar o proprio livro antes de escrever: enquanto isso, o livro da tarefa anterior continua governando o escopo.
   - **CodeGraph**: somente a forma literal `codegraph <init|index|sync|status|serve>` e liberada como preparo; comando encadeado (`codegraph sync; git reset --hard`) nao herda essa autorizacao e cai no `wf-guard.mjs`, que recusa composicao. `command` e `argv` juntos sao recusados como ambiguos: o host executa apenas um deles e validar o outro nao valida nada.
    - **Escrita e modo**: a pasta protegida pertence ao repositorio que **contem** o alvo (inclusive um repositorio aninhado, com `.git` proprio), nao ao repo da sessao — uma conversa aberta em outra pasta nao escreve em `<repo>/.git/**` (medido: o guard liberava, e o proximo commit daquele repositorio executaria o arquivo escrito). Em modo sem escrita o terminal tambem nao usa as CLIs de escrita do proprio projeto: executor com livro (`wf-watch.mjs --ledger`), CLI do registro de falhas (`validate`/`remove`), CLI do livro (todo subcomando que grave — apenas `show` e `table` sem `--output` retornam antes de `update`; `next` tambem grava) e CLI de passagem (`wf-handoff.mjs`) sao recusadas; a deteccao e textual e exige a invocacao do script pelo interpretador, e por isso **nao alcanca um script escrito no scratch e executado** (mesmo limite de `node -e`: o guard nao e sandbox). Ferramenta MCP fora do codegraph **falha fechado** nesses modos, porque a superficie dela e desconhecida. Em `COMMIT` o terminal nao escreve arquivo do produto; a unica excecao e o `.gitignore` (`commit.md`), e o livro e gravado pela CLI do projeto, que nao passa pelo guard. `git config` so e leitura nas formas de consulta (`--get`, `--get-all`, `--get-regexp`, `--get-urlmatch`, `--list`, `-l`, ou chave unica; prefixo nao ambiguo de opcao longa conta como a opcao); a ESCRITA tem alvo conferido — `-f/--file` contra pasta protegida, escopo e repositorio, `--global`/`--system` recusados por sairem da tarefa, e sem `-f` o destino e o `.git/config` do proprio repo, que e pasta protegida (consulta com `-f` segue liberada). `git diff --output=` deixou de ser leitura, e `git -c <chave>=<programa>` com chave que o git EXECUTA (`diff.external`, `core.pager`, `core.fsmonitor`, `core.editor`, `core.sshCommand`, `core.hooksPath`, alias) tambem nao e leitura: medido, o git real rodou o programa apontado durante um `diff`. Uma excecao na avaliacao vira recusa explicita, nunca permissao. A recusa do PTC achatou aspas e concatenacao para achar nomes de delegacao, mas continua **textual**: codigo que monte o nome em tempo de execucao nao e detectavel, porque o PTC nao e sandbox.
   - **Papel reviewer**: pertence a atividade de revisao. O papel implicado por `REVIEW` vale enquanto `REVIEW` estiver ativo; sair para qualquer outro modo (inclusive `COMMIT`, `BUG.INV`, `RESEARCH.DEEP`, `ALINHAMENTO` e `BRAIN`) limpa o papel, sem deixar escrita, terminal e delegacao travados.
     **A designacao de revisor so vem do operador.** Exige uma instrucao real — verbo de designacao governando o papel na MESMA frase, no INICIO de uma linha (opcionalmente apos marcador de lista), fora de citacao, crase ou bloco de codigo — na submissao do proprio operador: `role=reviewer` numa linha propria, ou a forma equivalente em portugues/ingles. Citar a expressao **nao** designa: texto entre aspas/crases, linha de log ou mensagem de erro (reconhecida pelo prefixo, como `RECUSADO:` ou `Error:`) e descricao da revisao de terceiros no meio da frase nunca viram papel. Instrucao real escrita **com** marcacao de citacao tambem nao designa, de proposito: errar para o lado seguro e a forma sem marcacao continua valendo. Texto escrito por outro agente tambem nao designa nem libera, porque so a submissao do operador chega com `rpcId` (`{ kind: 'user', rpcId }`); o prompt de delegacao chega como `{ kind: 'user' }` sem `rpcId` e a mensagem entre agentes como `{ kind: 'agent-message', form: 'relay', senderSessionId }`. Medido: uma conversa `DELIVER` que apenas citava `read-only reviewer` virou revisor e travou o terminal, e um filho pinado pelo proprio prompt nao tinha como voltar.
     **A saida do papel e alcancavel e segura**: `role=executor` numa linha propria da submissao do operador encerra a designacao que ele mesmo fez **em qualquer modo**, inclusive `REVIEW` — onde o papel implicado pelo modo nao volta a ser imposto na mesma passagem, porque a instrucao que a propria recusa imprime precisa funcionar; trocar de modo reabre a implicacao daquele modo. Encerrada a designacao, a conversa volta ao que o MODO permite (em `REVIEW`: leitura no produto, frentes de investigacao e terminal sujeito ao mesmo limite textual do guard — so as formas reconhecidas como escrita sao recusadas, e o PTC nao e sandbox), nunca escrita por ferramenta ou comando reconhecido. A recusa do guard nomeia essa saida. Revisor designado nao delega: a designacao existe para isolar aquela revisao; uma frente delegada continua isolada pelo preset/filtro read-only do host, nunca pelo prompt. No
     modo `REVIEW`, o papel implicado pelo modo pode despachar frentes de
     investigacao **somente-leitura** em paralelo, e cada frente herda `REVIEW` (ou
     cai no padrao no-write): pode abrir novas frentes igualmente somente-leitura, sempre sem escrita no produto e sem terminal, porque a cascata e limitada pelo
     proprio modo no-write (`delegation.md`).
   - **Aprendizado de falhas**: o plugin observa o evento oficial `tools/result` (modo `emit`,
     desfecho final ja congelado) e registra o que falhou — inclusive as recusas do proprio guard,
     porque uma chamada negada vira resultado `{ isError: true, error: { message: 'RECUSADO: ...' } }`
     no pipeline do runtime. O observador e somente-leitura: nao altera permissao, decisao nem o
     resultado observado, e erro ao registrar e contido. **Gravacao persistente so nos modos
     executores de escrita** (`DELIVER`, `BUG.FIX`, `DEBUG`, `AUDIT.FIX`). Modo sem escrita nao toca
     estado persistente (`modes.md`), `COMMIT` e git-only sem metadados e o revisor e somente-leitura
     por contrato: em todos esses nao se cria nem se altera o arquivo. A tabela vem de
     `RECORDING_MODES`/`mayRecordFailures` em `wf-failures.mjs`, a mesma de `state.mjs`, sem lista
     propria para divergir, e a decisao de papel usa o MESMO estado de sessao que o guard mantem.
     Medido: antes desta correcao o plugin criava `.local/workflows/failures/<projeto>-<hash>.json`
     durante `ALINHAMENTO`. O registro fica **por projeto** em
     `.local/workflows/failures/<projeto>-<hash>.json`; o subdiretorio e deliberado, porque um
     `*.json` solto em `.local/workflows/` seria lido como livro invalido pela varredura do livro
     ativo, e a chave do projeto mistura nome legivel com digest do caminho, de modo que dois
     repositorios nunca compartilham arquivo.
     Toda mensagem e **saneada antes de gravar**: segredos (chaves, `Bearer`/`Basic`, `-u`,
     `.credentials.*`), e-mails, IPs privados, caminhos do repo e do perfil e texto em forma de
     instrucao saem; sobra um resumo curto, sem `<>`, apenas para inspecao humana. O caminho
     absoluto do projeto **e** gravado no arquivo do registro e citado no rodape do bloco de
     remocao: e por desenho, para o registro saber a qual projeto pertence e para o agente poder
     remover a licao; nao e dado sensivel, e a promessa de saneamento cobre o texto do erro. Causas repetidas
     agrupam por causa classificada + ferramenta (`LESSON_THRESHOLD = 3`) e viram licao
     **candidata**, que **nunca** e apresentada ao agente. A CLI `wf-failures.mjs`
     (`list`, `validate --id L1|--all`, `remove --id L1|--all`, `path`) valida ou remove; remover e
     definitivo e a causa dispensada nao volta como candidata. So licoes **validadas** entram no
     `agent/pre-step`, no maximo uma vez por sessao, como mensagem de **dado** com fonte propria
     (`{ kind: 'plugin', plugin: 'workflows-fail-learning', form: 'notice' }`): o texto e gerado de
     campos estruturados (ferramenta, causa, contagem), **nunca** do texto bruto do erro, e o bloco
     se declara dado historico, nao instrucao. O plugin **nunca** escreve em `SKILL.md` nem em
     configuracao versionada, e nao reescreve a skill automaticamente em nenhuma circunstancia.
     A mensagem injetada e reconstruida
     de primitivos validados (id `L<n>`, ferramenta saneada, contagem inteira, causa da tabela fixa),
     nunca lida do arquivo, e um registro adulterado ou malformado nao derruba o passo. A gravacao
     usa trava curta: com o registro ocupado a ocorrencia e descartada em silencio (melhor esforco) e
     a remocao pela CLI avisa em vez de perder a atualizacao.
     Limites medidos: chave partida por espaco ou quebra de linha, IPv6 e faixas de loopback nao sao
     detectadas (o registro e local e o corte de `MAX_SUMMARY` limita o raio). Limite do host: saida
     diferente de zero **nao** e `isError`; o plugin le o marcador `[exit code: N]` no fim do texto,
     so em ferramenta de terminal declarada — heuristica estreita, provada por teste unitario e nunca
     substituta do desfecho real.
   - **Teste de runtime**: o teste do DSH no repo resolve o executavel (nao usa caminho fixo) e **aponta o perfil para o plugin deste checkout**, com um livro real fixado; assim o runtime valida o codigo entregue, e nao a copia instalada. Runtime ausente aparece como `skipped` no resumo, com o motivo e os caminhos tentados; `WF_REQUIRE_DSH_RUNTIME=1` transforma a ausencia em falha e `=0` declara a dispensa; `DSH_RUNTIME_EXE` fixa um executavel e, se o caminho nao existir, a ausencia e barulhenta em vez de cair para outra instalacao. O mesmo teste prova o aprendizado de falhas ponta a ponta: o chat 1 (processo A) registra as recusas reais do guard — uma delas com alvo em forma de segredo, que precisa aparecer saneado no disco —, a CLI valida a licao e o chat 2 (processo **novo**, sessao nova) a recebe como dado, sem licao do projeto vizinho, sem texto bruto de erro e com o SHA256 do `SKILL.md` inalterado. Medido nessa sonda: um comando de terminal com saida diferente de zero chegou como `isError` do sandbox do host (`SetNamedSecurityInfoW`/`grantWrite`), nao como marcador `[exit code: N]`. A mensagem de licoes entra na sessao pela mesma chamada que o agent-loop usa (`session.append('user/message', message, { surfaceOp: 'append' })`); o teste anexa a mensagem real a uma sessao do runtime e exige `seq` numerico, o que prova durabilidade e aceitacao do evento — **nao** a validacao da fonte `plugin`, que esse caminho nao confere (o formato segue o do plugin first-party `time-context`). A prova registrada no livro mostra `skipped 0`, ou seja, o teste de integracao executou de verdade; `WF_REQUIRE_DSH_RUNTIME=1` continua disponivel para tornar a ausencia do executavel uma falha explicita em vez de `skipped`.

3. **Lista de tarefas nativa (`todo_write`)**: a ferramenta do bundle
   `@deepseek-ai/dsh-tool-todo` recebe `todos` como a lista **completa**, que
   substitui a anterior; cada item tem `content` (linha imperativa curta) e
   `status` (`pending` | `in_progress` | `completed`). Nesta instalacao
   `allowParallelInProgress: true`, entao mais de um item pode ficar
   `in_progress` quando o trabalho corre em paralelo (com `false` o host recusa
   mais de um). Nao ha ferramenta de leitura nesta instalacao: a lista chega ao
   modelo pelos argumentos da propria chamada e pelo historico.
   **A lista visivel nao sobrevive ao turno**: a projecao `todos` volta a `null`
   em `turn/start` (o `turn/end` mantem a checklist concluida visivel para quem
   inspeciona a sessao) e o ultimo snapshot fica no log da sessao. Por isso o uso
   e **por turno**: reconstruir a lista no comeco de cada turno da tarefa e
   atualiza-la quando uma etapa termina, outra comeca, surge trabalho novo ou um
   item bloqueia (`communication.md`) — sem chamada a cada ferramenta quando o
   progresso nao mudou. A lista mostra andamento; o livro continua sendo a fonte
   das exigencias, autorizacoes e provas, e atualizar a lista **nao amplia
   permissao nenhuma** (`ledger.md`, `modes.md`).
   **Medido no bundle**: o estado existe no host (projecao com `wire`/
   `stateVersion`, servida em `session/projection` e usada pelo dock da UI), mas
   **nada o re-injeta no turno seguinte** — `init: () => null`, `turn/start`
   devolve `null`, nenhum leitor do host consome `todos` e nao ha ferramenta de
   leitura nesta instalacao (so `todo_write`). O `todo_write` **e** rastreado pelo
   lembrete de repeticao: a base monta so `thresholds` e `argumentsPreviewChars`, e
   o `exclude: [todo_write]` do README do plugin e **exemplo** (default `[]`). O
   invariant e **silencioso quanto a itens em andamento** (valida so a forma), entao
   um item concluido pode seguir `in_progress` o turno inteiro: manter a cadencia e fechar o que terminou antes da resposta final e dever do agente (`modes.md`).

## Rota isolada/headless (limites medidos, nao presumidos)

Uma sessao `dsh headless --patch <yml>` **nao carrega o guard do Workflows**: o
plugin so existe no perfil desktop, e sem injetar a entrada `workflows-guard` no
patch a escrita proibida **passa** (medido: o filho criou o arquivo). Qualquer
prova de recusa por modo nessa rota precisa injetar o guard — senao nao ha recusa
a observar, e o silencio parece aprovacao.

Nessa mesma rota, `$workflows mode=X` no texto **nao registra o modo**: a
diretiva so e aceita de mensagem com `source.kind: 'user'` **e** `rpcId`, e sem
ela a sessao cai em `defaultMode || 'ALINHAMENTO'` (medido: 5 de 5 sessoes
rotuladas ALINHAMENTO mesmo com a skill presente). Para provar comportamento de
modo em sessao isolada, imponha o modo pelo `config.defaultMode` do proprio
plugin. No chat do aplicativo a diretiva funciona normalmente: o limite e da rota
isolada, nao do contrato.

Recusa de escrita em filho aberto pela ferramenta `workflow` **nao devolve a
mensagem literal** ao pai: a chamada volta nula e o arquivo fica ausente. A prova
observavel nessa rota e a ausencia do arquivo mais a recusa do proprio principal;
a mensagem literal aparece quando o filho e aberto por `subagent`.

## Codex App

[Fonte oficial](https://learn.chatgpt.com/docs/hooks): `hooks.json` junto da
camada ativa (projeto ou `~/.codex/hooks.json`), ou inline `[hooks]` em
`config.toml`. Eventos `SessionStart`/`PostCompact`/`PreToolUse`. `tool_name` e
`tool_input` sao especificos do evento `PreToolUse`; `deny` vai em
`hookSpecificOutput`. Mescle sem sobrescrever configuracao pessoal:

```json
{"hooks":{"SessionStart":[{"hooks":[{"type":"command","command":"node SKILLDIR/scripts/wf-hook.mjs --host codex --event resume --ledger LIVRO","timeout":10}]}],"PreToolUse":[{"matcher":"Bash|apply_patch|Edit|Write","hooks":[{"type":"command","command":"node SKILLDIR/scripts/wf-hook.mjs --host codex --event guard --ledger LIVRO --table TABELA","timeout":10}]}],"PostCompact":[{"hooks":[{"type":"command","command":"node SKILLDIR/scripts/wf-hook.mjs --host codex --event handoff --ledger LIVRO --compacted","timeout":10}]}]}}
```

No adaptador CLI `wf-hook.mjs`, `--host` aceita somente `codex` (o DSH usa
diretamente `scripts/dsh-plugin.mjs` via Cordis).

## Mecanismos e limites (`wf-guard.mjs` vs Sandbox do Host)

O adaptador do Codex (`wf-hook.mjs`, hook de comando) exige terminal via `wf-watch.mjs
--ledger LIVRO --timeout SEG --command-json '[...]'` e recusa `git commit` sem gate.
O `wf-guard.mjs` que ele chama e o mesmo validador usado pelo plugin do DSH, e recusa
`rm`/remocao fora do scratch, escrita redirecionada fora do escopo, links (`ln`,
`mklink`, `New-Item -ItemType SymbolicLink/Junction`) para pastas do repo. O plugin do
DSH chama `inspect` direto e **nao** impoe prazo nem gate: no DSH esses continuam passos
obrigatorios do fluxo, nao barreiras do guard. Em perfil de revisor acrescente
`--role reviewer`.

**Limite fundamental**: `wf-guard.mjs` analisa apenas o texto dos argumentos do
comando; **nao e um sandbox de sistema operacional contra codigo arbitrario**
(scripts, interpretadores, `node -e`, `python -c`, TOCTOU ou processos filhos).
Protecao real contra codigo arbitrario depende do sandbox nativo do host (como o
sandbox de processo/filesystem do DSH ou do Codex). Sem plugin/hooks ativos,
`show`, `guard`, `watch`, `handoff` e `gate` continuam passos obrigatorios;
nunca alegue enforcement automatico sem verifica-lo.
