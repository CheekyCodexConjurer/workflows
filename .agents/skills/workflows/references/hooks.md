# Hooks: fontes oficiais e ligacao opcional

Conferido em 2026-10-13. Os tres hosts documentam hooks; configuracao aceita
na documentacao nao prova que sua versao/sessao local carregou e bloqueou.
Nao instale automaticamente nem ignore consentimento. Exemplos exigem Node
existente; caminhos absolutos, livro da **tarefa/sessao**, nunca livro global
de outro objetivo. Troque SKILLDIR, LIVRO e TABELA pelos paths reais.
Antes de confiar, tente comando sintetico proibido e confira que nao executou.

## Codex

[Fonte oficial](https://learn.chatgpt.com/docs/hooks): hooks.json junto da camada
ativa (.codex/hooks.json ou usuario), eventos SessionStart/PostCompact/PreToolUse;
tool_name/tool_input por stdin, deny em hookSpecificOutput. Hooks nao gerenciados
precisam ser revisados/confiados em /hooks; nao use bypass dessa confianca.
Mescle no arquivo existente, nao sobrescreva configuracao pessoal:

```json
{"hooks":{"SessionStart":[{"hooks":[{"type":"command","command":"node SKILLDIR/scripts/wf-hook.mjs --host codex --event resume --ledger LIVRO","timeout":10}]}],"PreToolUse":[{"matcher":"Bash|apply_patch|Edit|Write","hooks":[{"type":"command","command":"node SKILLDIR/scripts/wf-hook.mjs --host codex --event guard --ledger LIVRO --table TABELA","timeout":10}]}],"PostCompact":[{"hooks":[{"type":"command","command":"node SKILLDIR/scripts/wf-hook.mjs --host codex --event handoff --ledger LIVRO --compacted","timeout":10}]}]}}
```

## Hermes Agent

[Fonte oficial](https://hermes-agent.nousresearch.com/docs/user-guide/features/hooks):
shell hooks no config.yaml do perfil; pre_tool_call pode bloquear, pre_llm_call
injeta context. Stdin tool_name/tool_input; action=block/message na resposta.
fail_closed evita liberar se hook falhar; consentimento e por evento/comando.
O Hermes local expoe `hermes hooks`; confira `hermes hooks doctor/test`.

```yaml
hooks:
  pre_tool_call:
    - matcher: "terminal|write_file|patch"
      command: 'node SKILLDIR/scripts/wf-hook.mjs --host hermes --event guard --ledger LIVRO --table TABELA'
      timeout: 10
      fail_closed: true
  pre_llm_call:
    - command: 'node SKILLDIR/scripts/wf-hook.mjs --host hermes --event resume --ledger LIVRO'
      timeout: 10
```

## Google Antigravity

[Fonte oficial](https://www.antigravity.google/docs/hooks): .agents/hooks.json
no workspace ou .gemini/config/hooks.json global, nome do hook no topo;
PreToolUse usa toolCall.name/args e decision=deny, PreInvocation admite
ephemeralMessage. Nao reutilize o formato JSON do Codex.

```json
{"workflows":{"PreToolUse":[{"matcher":"run_command|write_to_file|replace_file_content|multi_replace_file_content","hooks":[{"type":"command","command":"node SKILLDIR/scripts/wf-hook.mjs --host antigravity --event guard --ledger LIVRO --table TABELA","timeout":10}]}],"PreInvocation":[{"type":"command","command":"node SKILLDIR/scripts/wf-hook.mjs --host antigravity --event resume --ledger LIVRO","timeout":10}]}}
```

## Mecanismos e limites

Guard do hook exige terminal via `node SKILLDIR/scripts/wf-watch.mjs --ledger
LIVRO --timeout SEG --command-json '["executavel","argumento"]'`. Confere prazo,
watcher daquele pacote, mesmo livro e operacao; git commit passa tambem por gate.
Em perfil de revisor acrescente `--role reviewer`: nenhuma execucao/escrita
casada pelo hook e liberada; mantenha somente ferramentas de leitura no host.
Book/resume nunca inventam autorizacao. Codex PostCompact gera handoff; para
outros hosts conte compactacoes observadas manualmente e execute handoff por etapa.

Isso e um controle de comandos conhecidos, **nao sandbox contra codigo arbitrario**.
Interpretadores/scripts, ferramentas nao cobertas, shell interativo/write_stdin,
TOCTOU e integracoes remotas exigem isolamento/permissoes do host. O gate verifica
hashes e execucoes, nao prova que uma assercao e semanticamente suficiente ou que
um nome de revisor e autentico. O revisor independente confere esses limites.
Sem hooks carregados/confiados ou sem capacidade compativel: show ao retomar,
guard antes de comandos, watch com prazo, handoff por etapa e gate antes do commit
sao **passos obrigatorios**, nunca alegue que enforcement automatico esta ativo.
No-write/BRAIN nao ativam hooks que criam livro/handoff ou rodam comandos mutantes.
