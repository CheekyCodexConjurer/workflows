# Hooks: fonte oficial e ligacao opcional (Codex App)

Conferido em 2026-10-14. O Codex documenta hooks; configuracao aceita na
documentacao nao prova que sua versao/sessao local carregou e bloqueou.
Nao instale automaticamente nem ignore consentimento. Exemplos exigem Node
existente; caminhos absolutos, livro da **tarefa/sessao**, nunca livro global
de outro objetivo. Troque SKILLDIR, LIVRO e TABELA pelos paths reais.
Antes de confiar, tente comando sintetico proibido e confira que nao executou.

## Codex

[Fonte oficial](https://learn.chatgpt.com/docs/hooks): `hooks.json` junto da
camada ativa (projeto ou usuario, `~/.codex/hooks.json`), ou as mesmas tabelas
**inline** `[hooks]` em `config.toml` daquela camada; todos os arquivos/camadas
que casam rodam. `description` e metadado opcional irmao de `hooks`, nao muda o
que roda. Eventos SessionStart/PostCompact/PreToolUse. Stdin comum traz
`session_id`, `transcript_path`, `cwd`, `hook_event_name` e `model`; `tool_name`
e `tool_input` sao **especificos do evento** (PreToolUse/PostToolUse/
PermissionRequest), nao do payload comum. `deny` em `hookSpecificOutput`.
`timeout` em segundos (padrao 600, exceto SessionEnd/Interrupt: 1s, max 3).
Hooks nao gerenciados precisam ser revisados/confiados em `/hooks`; nao use
bypass dessa confianca. Prefira uma representacao por camada. Mescle no arquivo
existente, nao sobrescreva configuracao pessoal:

```json
{"hooks":{"SessionStart":[{"hooks":[{"type":"command","command":"node SKILLDIR/scripts/wf-hook.mjs --host codex --event resume --ledger LIVRO","timeout":10}]}],"PreToolUse":[{"matcher":"Bash|apply_patch|Edit|Write","hooks":[{"type":"command","command":"node SKILLDIR/scripts/wf-hook.mjs --host codex --event guard --ledger LIVRO --table TABELA","timeout":10}]}],"PostCompact":[{"hooks":[{"type":"command","command":"node SKILLDIR/scripts/wf-hook.mjs --host codex --event handoff --ledger LIVRO --compacted","timeout":10}]}]}}
```

`--host` aceita somente `codex`; qualquer outro valor e recusado, para que
nenhum host removido possa dirigir o guard por engano.

## Mecanismos e limites

Guard do hook exige terminal via `node SKILLDIR/scripts/wf-watch.mjs --ledger
LIVRO --timeout SEG --command-json '["executavel","argumento"]'`. Confere prazo,
watcher daquele pacote, mesmo livro e operacao; git commit passa tambem por gate.
Em perfil de revisor acrescente `--role reviewer`: nenhuma execucao/escrita
casada pelo hook e liberada; mantenha somente ferramentas de leitura no host.
Book/resume nunca inventam autorizacao. Codex PostCompact gera handoff; sem hook
carregado, conte compactacoes observadas manualmente e execute handoff por etapa.

Isso e um controle de comandos conhecidos, **nao sandbox contra codigo arbitrario**.
Interpretadores/scripts, ferramentas nao cobertas, shell interativo/write_stdin,
TOCTOU e integracoes remotas exigem isolamento/permissoes do host. O gate verifica
hashes e execucoes, nao prova que uma assercao e semanticamente suficiente ou que
um nome de revisor e autentico. O revisor independente confere esses limites.
Sem hooks carregados/confiados ou sem capacidade compativel: show ao retomar,
guard antes de comandos, watch com prazo, handoff por etapa e gate antes do commit
sao **passos obrigatorios**, nunca alegue que enforcement automatico esta ativo.
No-write/BRAIN nao ativam hooks que criam livro/handoff ou rodam comandos mutantes.
