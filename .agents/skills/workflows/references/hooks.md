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
   - `agent/pre-step`: waterfall `(payload, next)` usando `payload.messages`, `payload.agent` e `await next()`, preservando a decisao (`{ ...decision, messages }`) e injetando `<skill_content name="workflows">` quando `$workflows mode=...` e acionado.
   - `tools/pre-execute`: waterfall `(exec, next)` usando `exec.name`, `exec.arguments` e `next()`, retornando `{ kind: 'deny', reason: 'RECUSADO: ...' }` quando bloqueado. `exec.deny()` **nao existe** no runtime: a recusa e o retorno do objeto.
   - `ctx.tools.guard`: `tools.guard(execution => string | undefined)`; string recusa, `undefined` libera. Roda depois do waterfall e so quando a decisao foi `allow`.
   - **Livro do objetivo**: o plugin resolve o livro ativo do repo da sessao em `.local/workflows/**` (livro utilizavel mais recente daquele repo); `ledgerFile` no `config` do patch fixa um livro explicito, e o instalador grava esse pino **apenas no perfil dedicado**, nunca no perfil desktop, que serve todas as sessoes. Um `ledgerFile` configurado e ausente/invalido **falha fechado** para ferramentas de escrita e de terminal nos modos executores (`DELIVER`, `BUG.FIX`, `DEBUG`, `AUDIT.FIX`); leitura segue liberada e `COMMIT` nao e afetado. Um pino de outro repo e ignorado de proposito (naquele repo vale o livro dele) e, sem livro utilizavel, nao ha escopo declarado a fiscalizar.
   - **CodeGraph**: somente a forma literal `codegraph <init|index|sync|status|serve>` e liberada como preparo; comando encadeado (`codegraph sync; git reset --hard`) nao herda essa autorizacao e cai no `wf-guard.mjs`, que recusa composicao. `command` e `argv` juntos sao recusados como ambiguos: o host executa apenas um deles e validar o outro nao valida nada.
   - **Papel reviewer**: pertence a atividade de revisao. O papel implicado por `REVIEW` vale enquanto `REVIEW` estiver ativo; sair para qualquer outro modo (inclusive `COMMIT`, `BUG.INV`, `RESEARCH.DEEP`, `ALINHAMENTO` e `BRAIN`) limpa o papel, sem deixar escrita, terminal e delegacao travados. Revisor designado explicitamente (prompt de revisao ou `role=reviewer` no carrier) continua somente-leitura em qualquer modo; `role=executor` numa mensagem do usuario desfaz essa designacao, que de outro modo seria permanente.
   - **Teste de runtime**: o teste do DSH no repo resolve o executavel (nao usa caminho fixo) e **aponta o perfil para o plugin deste checkout**, com um livro real fixado; assim o runtime valida o codigo entregue, e nao a copia instalada. Runtime ausente aparece como `skipped` no resumo, com o motivo e os caminhos tentados; `WF_REQUIRE_DSH_RUNTIME=1` transforma a ausencia em falha e `=0` declara a dispensa; `DSH_RUNTIME_EXE` fixa um executavel e, se o caminho nao existir, a ausencia e barulhenta em vez de cair para outra instalacao.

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

`wf-guard.mjs` e o hook de comando exigem terminal via `wf-watch.mjs --ledger
LIVRO --timeout SEG --command-json '[...]'`, recusando `rm`/remocao fora do
scratch, escrita redirecionada fora do escopo, links (`ln`, `mklink`, `New-Item
-ItemType SymbolicLink/Junction`) para pastas do repo e `git commit` sem gate.
Em perfil de revisor acrescente `--role reviewer`.

**Limite fundamental**: `wf-guard.mjs` analisa apenas o texto dos argumentos do
comando; **nao e um sandbox de sistema operacional contra codigo arbitrario**
(scripts, interpretadores, `node -e`, `python -c`, TOCTOU ou processos filhos).
Protecao real contra codigo arbitrario depende do sandbox nativo do host (como o
sandbox de processo/filesystem do DSH ou do Codex). Sem plugin/hooks ativos,
`show`, `guard`, `watch`, `handoff` e `gate` continuam passos obrigatorios;
nunca alegue enforcement automatico sem verifica-lo.
