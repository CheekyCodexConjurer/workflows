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
2. **Plugin Cordis minimo (`scripts/dsh-plugin.mjs`)**: integra-se aos eventos
   nativos `agent/pre-step`, `tools/pre-execute` e `ctx.tools.guard` do DSH para:
   - Injetar contexto compacto do livro ativo na sessao (`agent/pre-step`).
   - Bloquear ferramentas de subagentes (`subagent`, `subagent_fork`,
     `send_message`, `workflow`, `spawn_teammate`, `run_code`) quando o modo
     ativo for `BRAIN` ou `ALINHAMENTO`.
   - Bloquear mutacoes (`edit`, `write`, `str_replace_editor`) em modos
     `no-write`, em arquivos fora do `scope` do livro ou em `protectedPaths`.
   - Exigir que comandos de terminal (`bash`, `pwsh`) passem pelas verificacoes
     de `wf-guard.mjs` e que `git commit` so ocorra com `wf-gate` aprovado.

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
