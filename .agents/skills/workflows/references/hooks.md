# Isolamento, plugins e hooks (DeepSeek Harness e Codex App)

Conferido em 2026-10-14. Distinga sempre **isolamento real do host/sistema
operacional** (sandbox `workspace-write`/`read-only`, presets de permissao e
`toolFilter` por agente) da **analise textual de linha de comando**
(`wf-guard.mjs`). Exemplos usam Node existente e caminhos absolutos do livro da
**tarefa/sessao** (troque `SKILLDIR`, `LIVRO` e `TABELA` pelos paths reais).

## DeepSeek Harness (DSH)

No DSH, combine as tres camadas nativas com o plugin Cordis minimo do repositorio:

1. **Sandbox nativo e presets de permissao**: `workspace-write` para execucao
   autorizada e `read-only` (ou `toolFilter` somente-leitura) para `BRAIN`,
   `ALINHAMENTO`, `REVIEW`, `RESEARCH.DEEP`, `BUG.INV` e subagentes revisores.
2. **Plugin Cordis minimo (`scripts/dsh-plugin.mjs`)**: declara `export const inject = ['tools', 'skills']` (leitura segura via `ctx.get('tools')` / `ctx.get('skills')`) e integra-se as assinaturas oficiais do Cordis/DSH:
   - `agent/pre-step`: waterfall `(payload, next)` usando `payload.messages`, `payload.agent` e `await next()`, preservando a decisao (`{ ...decision, messages }`) e injetando `<skill_content name="workflows">` quando `$workflows mode=...` e acionado.
   - `tools/pre-execute`: waterfall `(exec, next)` usando `exec.name`, `exec.arguments` e `next()`, retornando `{ kind: 'deny', reason: 'RECUSADO: ...' }` quando bloqueado:
     - Bloqueia ferramentas de subagentes (`subagent`, `subagent_fork`, `send_message`, `workflow`, `spawn_teammate`, `run_code` com delegacao indireta) em `BRAIN` e `ALINHAMENTO`.
     - Bloqueia escrita (`write`, `edit`, `apply_patch`, `notebook_edit`) em modos `no-write`/`COMMIT` ou fora do `scope`.
     - Submete comandos de terminal (`bash`, `pwsh`) ao `wf-guard.mjs` e isola subagentes revisores somente-leitura.
   - `ctx.tools.guard`: recebe `execution` (`exec`) e retorna string de motivo de bloqueio (`RECUSADO: ...`) ou `undefined` quando permitido.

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
