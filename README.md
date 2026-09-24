# workflows

Pacote enxuto de workflows, skills e permissões de comportamento para usar no
**Codex App**, no **OpenCode** e no **Hermes Agent**, exclusivamente com os
subagentes nativos de cada aplicativo. Sem MCP próprio, sem daemon, sem bridge;
o único servidor MCP envolvido é o do CodeGraph, reaproveitado pelo mecanismo
oficial do host; CodeGraph-first para exploração estrutural
([veja abaixo](#codegraph-first)).

Adaptado do repositório `codex-workflows-prompt-pad` (MIT): o que era útil foi
extraído e reescrito; o acoplamento com a origem foi removido. Este repositório
funciona sozinho.

## Subagentes

Use subagentes nativos livremente quando ajudarem a concluir a tarefa mais
rápido, dividir contexto ou melhorar a qualidade. Use quantos forem úteis, para
leitura ou escrita, respeitando as permissões do modo ativo. Paralelize
trabalho independente, evite edições conflitantes e mantenha a comunicação de
delegação compacta. Não é necessária autorização nem justificativa especial
para delegar. Subagentes não ficam reservados à revisão final: use-os em
qualquer etapa, e a revisão independente final continua obrigatória quando
aplicável, com contexto fresco não-autor.

## O que tem dentro

```text
.
├── AGENTS.md                     regras curtas do projeto (lidas pelos dois apps)
├── README.md
├── LICENSE
├── ahk/
│   ├── workflows_prompt_pad.ahk  atalhos do numpad e do prompt attachment
│   ├── lib/
│   │   └── prompt_attachment.ahk .md local + FileDrop no clipboard
│   └── reload-prompt-pad.ps1     recarrega a instância deste script
├── scripts/
│   ├── install.ps1               migração/sincronização global (idempotente)
│   ├── install-hermes.ps1        integração somente do Hermes Agent (idempotente)
│   └── lib/
│       ├── Toml.ps1              edição de TOML consciente de sintaxe
│       └── Jsonc.ps1             leitura/edição tolerante de JSONC
├── tests/
│   ├── Common.ps1                helpers de asserção
│   ├── install.tests.ps1         suíte do instalador (raízes temporárias)
│   ├── hermes-install.tests.ps1  suíte do helper do Hermes (HOME temporário)
│   ├── ahk-reload.tests.ps1      suíte da recarga do Prompt Pad
│   ├── prompt-attachment.tests.ps1  suíte do atalho Ctrl+CapsLock+V
│   ├── ahk/                      harness determinístico e driver do atalho
│   ├── contract.tests.ps1        regressão da regra de permissão no-write
│   ├── fixtures/                 fixtures de instalação (Codex/OpenCode/Hermes)
│   └── evaluation/               casos de avaliação dos dez modos
└── .agents/skills/
    ├── workflows/
    │   ├── SKILL.md              política única dos modos $workflows
    │   ├── agents/openai.yaml    metadados opcionais de UI do Codex App
    │   └── references/
    │       ├── modes.md          notas de operação por modo
    │       ├── size.md           política de tamanho e modularidade
    │       ├── delegation.md     guia prático de subagentes e checklist
    │       ├── review.md         validação, revisão independente, reparo e commit
    │       ├── commit.md         gate de commit e organização do COMMIT
    │       ├── research.md       RESEARCH.DEEP
    │       └── brain.md          modo consultivo BRAIN
    ├── codegraph/
    │   └── SKILL.md              exploração estrutural CodeGraph-first
    └── evidence-first/
        └── SKILL.md              verificação de fatos antes de afirmar ou agir
```

Regra de manutenção: `SKILL.md` é a entrada enxuta do contrato (seleção de
modo, permissões, tabela, filosofia de delegação e referências); cada regra tem
uma única fonte detalhada — aprovação em `review.md`, conteúdo gravado igual ao
aprovado em `commit.md`, particularidades de operação em `modes.md` — e o
`AGENTS.md` apenas resume invariantes e aponta para a skill.

## Instalação

Os dois aplicativos leem skills de `.agents/skills/<nome>/SKILL.md` e regras de
`AGENTS.md`.

### Neste repositório (já funciona)

Trabalhando em `E:\Repositories\workflows` ou em subpastas, o Codex App e o
OpenCode descobrem `.agents/skills/` e o `AGENTS.md` da raiz automaticamente;
no Hermes Agent, o `AGENTS.md` do cwd e as skills do projeto entram depois de
`scripts\install-hermes.ps1` (trust restrito a este repositório), validado em
sessão real. No Codex e no OpenCode não é preciso instalar nada.

### Global (migração/sincronização)

```powershell
powershell -NoProfile -File scripts\install.ps1
```

O script é pequeno, modular e idempotente: faz backup verificável em
`~\.workflows-backups\<timestamp+id>\<origem>\` (origens `skills`, `codex`,
`opencode` e `home`; caminho externo recebe identificador próprio) de tudo que
modifica, sem sobrescrever origens diferentes — destino já existente com
conteúdo distinto falha fechado; sincroniza `workflows`, `codegraph` e
`evidence-first` em `~\.agents\skills`; cria os `AGENTS.md` globais (Codex e
OpenCode) com o bloco gerenciado entre `<!-- WORKFLOWS_START -->` e
`<!-- WORKFLOWS_END -->`, preservando o restante; e remove apenas o legado
comprovado do `codex-workflows-kit` — marcadores, MCPs
(deepseek-subagent/subagents, Serena, Context7, CBM), marketplace e skills
legadas com procedência comprovada (estado do kit ou marcador explícito no
conteúdo) — em Codex e OpenCode, sem tocar Gemini nem outras aplicações. TOML e
JSONC são editados por scanners conscientes de sintaxe que preservam
comentários, conteúdo pessoal e semântica (marcador dentro de string TOML é
dado, não controle), e um comando CodeGraph personalizado é preservado. O
script nunca roda init/index/upgrade de MCP nem push. Todas as raízes são
parametrizáveis (`-RepoRoot`, `-BackupRoot`, `-SkillsRoot`, `-CodexRoot`,
`-OpenCodeRoot`) para testar em diretórios temporários sem tocar o HOME real.

### Hermes Agent (somente ele)

```powershell
powershell -NoProfile -File scripts\install-hermes.ps1
```

Helper pequeno, idempotente e desacoplado do instalador global: **não** toca
Codex nem OpenCode. Faz backup verificado por origem `hermes`
(`~\.workflows-backups\<timestamp+id>\hermes\config.yaml`) antes de qualquer
edição e escreve o `config.yaml` do Hermes somente pelo mecanismo oficial
(`hermes config set`, round-trip que preserva comentários, ordem e estilo
flow), com validação offline ao final. Parâmetros: `-HermesHome` (default:
`$env:HERMES_HOME`, senão `%LOCALAPPDATA%\hermes`), `-HermesExe`, `-RepoRoot`,
`-BackupRoot`, `-SkipTrust`, `-SkipMcp`, `-SkipWriteApproval`.

O que ele aplica:

- `skills.external_dirs += <repo>\.agents\skills` — origem canônica das skills,
  com merge que preserva entradas existentes;
- `hermes skills trust <repo>` — camada de projeto (precedência máxima:
  `projeto → perfil → external_dirs`), restrita a este repositório;
- `skills.write_approval: true` — toda escrita de skill passa a ser staged
  (`/skills pending|diff|approve`) e vale para todas as skills do perfil;
- `mcp_servers.codegraph` (command/args/timeout/connect_timeout/enabled) e
  `platform_toolsets.cli += mcp-codegraph` — o mesmo conteúdo do snippet oficial
  do CodeGraph, aplicado pelo `hermes config set` em vez de
  `codegraph install --target hermes`, que insere um `cli:` duplicado quando o
  `platform_toolsets.cli` está em flow style (reproduzido em cópia descartável,
  sem tocar o config real).

Ao aplicar no Hermes real: skills passam a valer em **sessão nova** e o servidor
MCP só é carregado no **restart do backend** — nunca encerre processos com
trabalho ativo para "concluir" a instalação. O `Ctrl+CapsLock+V` é do Prompt Pad
(AHK), não deste helper.

### Manual (alternativa)

Skills para todos os projetos — os dois apps leem o mesmo diretório global
`~/.agents/skills` (Codex: `$HOME/.agents/skills`; OpenCode: `~/.agents/skills`
ou `~/.config/opencode/skills`):

```powershell
New-Item -ItemType Directory -Force -Path "$HOME\.agents\skills" | Out-Null
Copy-Item -Recurse .agents\skills\workflows      "$HOME\.agents\skills\"
Copy-Item -Recurse .agents\skills\codegraph      "$HOME\.agents\skills\"
Copy-Item -Recurse .agents\skills\evidence-first "$HOME\.agents\skills\"
```

Regras globais — copie o bloco abaixo para:

- Codex: `~/.codex/AGENTS.md`
- OpenCode: `~/.config/opencode/AGENTS.md`
- Hermes Agent: o caminho oficial é o `AGENTS.md` **deste repositório**
  (carregado quando o Hermes roda dentro dele). Não use
  `~/.hermes/AGENTS.md`: ele só é lido quando o próprio home é o cwd. Para as
  skills, o equivalente manual do helper é
  `hermes config set skills.external_dirs "['<repo>\.agents\skills']"` seguido
  de `hermes skills trust <repo>`.

### Em outro projeto

Copie o `AGENTS.md` deste repositório para a raiz do projeto e, se quiser as
skills junto do projeto, copie `.agents/skills/` para o repositório alvo. Codex
e OpenCode procuram `.agents/skills/` subindo do diretório atual até a raiz do
repositório; no Hermes, o `AGENTS.md` vale pelo cwd e as skills do projeto
exigem `hermes skills trust <repo>` (ou `skills.external_dirs`).

## Bloco AGENTS.md (o mesmo para os três apps)

> É o conteúdo do `AGENTS.md` deste repositório. Mantenha-o curto: ele só
> aponta para a skill; o contrato detalhado fica em `SKILL.md`.

```markdown
# workflows — Regras do Projeto

- Carregue a skill `workflows` quando um prompt invocar `$workflows mode=<MODE>`
  (no Codex, `$workflows` seleciona a skill; no OpenCode e no Hermes Agent,
  carregue-a pela ferramenta nativa de skills — no Hermes, `/workflows mode=...`
  também invoca) e siga o contrato do modo.
- Sem modo ativo, vigora `ALINHAMENTO`: somente leitura, sem criar/editar/apagar
  arquivos, sem testes/builds, sem Git, sem metadados ou estado local (exceto a
  preparação do CodeGraph, já autorizada); inspeção do repositório só quando a
  resposta depender materialmente dele.
- Um modo explícito permanece ativo até seu gate de conclusão, cancelamento ou
  substituição explícita; nunca troque de modo automaticamente.
- `BRAIN` é o modo consultivo: uma vez ativado, permanece a função daquela
  conversa — não fecha por gate, não implementa nem commita, e suas restrições
  prevalecem sobre as exceções operacionais dos outros modos; detalhes em
  `.agents/skills/workflows/references/brain.md`.
- Preserve mudanças existentes; sem reset, pull, merge, push, publicação ou ação
  destrutiva sem pedido explícito.
- Use subagentes nativos livremente em qualquer etapa quando ajudarem a
  terminar mais rápido e com qualidade — ler, pesquisar, implementar, testar e
  revisar. Decida sozinho se, quantos e o quê; sem autorização ou justificativa
  especial. As permissões vêm do modo ativo (no-write = somente leitura) e dois
  agentes nunca devem editar os mesmos arquivos sem coordenação.
- Entrega de código exige validação determinística e revisão independente por um
  revisor não-autor; a checklist de andamento fica com o agente principal e só
  marca `✓` com evidência.
- Use CodeGraph-first para exploração estrutural; se o repositório ainda não
  estiver preparado, a preparação automática do CodeGraph está autorizada.
- Saída compacta em pt-BR; quando ação for o próximo passo, recomende o modo
  explícito exato.
```

## Como usar

Você escolhe a intenção; o agente escolhe a profundidade e a estratégia. Digite
o comando com o modo; o texto seguinte é o contexto da tarefa. Sem modo ativo,
vigora `ALINHAMENTO` (somente leitura), e um esclarecimento durante a tarefa
não cancela o modo ativo.

```text
$workflows mode=PLAN              planejamento automático
$workflows mode=RESEARCH.DEEP     pesquisa profunda
$workflows mode=DELIVER           entrega completa ponta a ponta
$workflows mode=REVIEW            revisão sem escrita
$workflows mode=COMMIT            organiza a worktree em commits locais
$workflows mode=BUG.INV           investigação de bug sem edição
$workflows mode=BUG.FIX           correção de bug + regressão
$workflows mode=DEBUG             investigação + correção
$workflows mode=AUDIT.FIX         auditoria ampla + correção
$workflows mode=BRAIN             conversa consultiva permanente (não implementa)
```

- `PLAN` decide sozinho a profundidade: pode ser uma inspeção curta e a próxima
  rota, ou uma análise profunda com frentes paralelas, comparação de
  alternativas, riscos, fases e roadmap de reengenharia. Não existe um modo
  separado para "pensar mais".
- `DELIVER` decide sozinho a estratégia: implementação direta ou dividida em
  fases internas, um ou muitos subagentes, paralelismo, testes durante o
  desenvolvimento e correções — sem aprovação intermediária por ter dividido em
  fases. Termina em commit local, nunca em push.
- `REVIEW` cobre revisão de código e auditoria de qualidade (dívida e
  estrutura), sempre sem editar.
- `COMMIT` organiza a worktree em commits locais: depois de uma tarefa, o
  escopo é o trabalho dela; chamado isolado, organiza a worktree inteira.
  Nunca faz push.
- `AUDIT.FIX` é uma auditoria ampla e autônoma, com escrita e somente por
  invocação explícita: prioriza por risco, comprova defeitos P0/P1/P2, corrige e
  valida. Encerra por evidência e ganho informacional, sem contadores: cobertura
  suficiente, ausência de novos achados materiais e reparos comprovados
  validados; sem defeito confirmado, termina sem reparo artificial nem commit
  vazio. Nunca começa sozinha depois de `REVIEW` ou `DELIVER`.
- `BRAIN` é o modo consultivo permanente: uma vez ativado, permanece a função
  daquela conversa — investiga, questiona premissas e prepara prompts para um
  executor em outro chat, sem editar. Não fecha por gate, não implementa nem
  commita, e suas restrições prevalecem sobre as exceções operacionais dos
  outros modos. Detalhes em `.agents/skills/workflows/references/brain.md`.
- `ALINHAMENTO` é o estado implícito quando nenhum modo está ativo.

A matriz completa (permissão e gate de conclusão de cada modo) está em
`.agents/skills/workflows/SKILL.md`.

## Tamanho e modularidade

A skill traz uma política universal de tamanho e modularidade, independente de
linguagem: linhas são um sinal de complexidade, nunca um limite rígido, e a
decisão de dividir continua semântica. Ela vale para a área tocada pela tarefa,
não para o repositório inteiro. Regra canônica:
`.agents/skills/workflows/references/size.md`.

## CodeGraph-first

O Workflow usa CodeGraph automaticamente para exploração estrutural —
arquitetura, dependências, call paths, localização de implementação e impacto —
antes de leituras amplas, para economizar contexto, tokens e ciclos de
grep/read. Se a ferramenta estiver ausente, o agente instala/configura pelo
mecanismo oficial com alvos explícitos (nunca `auto`/`all`); se o projeto não
tiver índice, inicializa automaticamente
(`codegraph init`, já autorizado, sem confirmação adicional). `.codegraph/` fica
sempre ignorado no `.gitignore` e nunca polui a worktree; se o CodeGraph falhar,
o trabalho segue com as ferramentas normais, sem bloquear. O auto-sync da versão
atual é respeitado; manutenção manual (`codegraph status` / `codegraph sync`) só
com suspeita concreta.

No Hermes Agent o CodeGraph também é exposto como servidor MCP nativo
(`mcp_servers.codegraph` + `platform_toolsets.cli` com `mcp-codegraph`,
aplicados por `scripts\install-hermes.ps1`); o servidor sobe no restart do
backend e consulta o projeto da sessão. `BRAIN` continua sem init/index/sync e
sem alterar `.gitignore`.

## Prompt Pad (AutoHotkey)

Script: `ahk/workflows_prompt_pad.ahk` (AutoHotkey v2). Com o pad ativado
(`ScrollLock` ligado), o teclado numérico injeta o comando do modo no prompt
ativo. `ScrollLock` alterna o pad; o script inicia desligado.

| Tecla | Comando |
|---|---|
| `Numpad0` | `$workflows mode=PLAN` |
| `Numpad1` | `$workflows mode=DELIVER` |
| `Numpad2` | `$workflows mode=REVIEW` |
| `Numpad3` | `$workflows mode=COMMIT` |
| `Numpad4` | `$workflows mode=BUG.INV` |
| `Numpad5` | `$workflows mode=BUG.FIX` |
| `Numpad6` | `$workflows mode=DEBUG` |
| `Numpad7` | `$workflows mode=AUDIT.FIX` |
| `Numpad8` | `$workflows mode=BRAIN` |
| `Numpad9` | `$workflows mode=RESEARCH.DEEP` |

Atualização/recarga, depois de editar o script (ou quando os modos mudarem):

```powershell
powershell -NoProfile -File ahk\reload-prompt-pad.ps1
```

A rotina confere que o AHK reflete a tabela de modos do `SKILL.md`, descobre o
AutoHotkey v2, seleciona apenas instâncias cujo argumento de script seja
exatamente o caminho autorizado deste repositório (com o diagnóstico `-ListOnly`
para inspecionar sem encerrar), valida executável e script antes de encerrar,
reaponta o atalho de Startup que já aponta para este script, inicia a versão
atualizada e confirma o processo pelo caminho exato. Outros scripts do AutoHotkey
e atalhos de outras automações não são tocados.

### Prompt attachment shortcut

`Ctrl + CapsLock + V` salva o texto atual do clipboard em
`.local/prompts/<timestamp>.md`, coloca esse arquivo no clipboard como FileDrop
(equivalente a copiar um arquivo no Explorer), tenta colá-lo como attachment na
janela ativa e restaura o clipboard original. O `Ctrl+C` permanece normal e o
atalho também funciona com texto copiado por botões "Copy" de qualquer
interface; sem texto utilizável, nenhum arquivo é criado.

Duas proteções valem desde esta versão: a janela de destino é capturada no
início e revalidada antes do `Ctrl+V` (foco mudou → o arquivo permanece salvo e a
colagem é cancelada, sem roubar o foco) e o clipboard só é restaurado se o
conteúdo ainda for o que o atalho colocou (uma atualização externa durante a
espera é preservada, com aviso). As mensagens são verdadeiras: "Prompt salvo;
colagem enviada" significa apenas que o `Ctrl+V` foi enviado — enviar o paste
não prova que o arquivo virou anexo.

Os prompts ficam
somente no disco local, em `.local/`, que não é versionado; consulte-os quando
pedir algo como "confere o último prompt" — nada é lido automaticamente. O
Codex App aceita o `.md` colado como attachment; o OpenCode desktop testado não
aceita paste de arquivo (o `.md` é salvo, mas o anexo precisa do botão de
anexar/drag-and-drop).

## Diferenças reais entre Codex App, OpenCode e Hermes Agent

| Tema | Codex App | OpenCode | Hermes Agent |
|---|---|---|---|
| Skills no projeto | `.agents/skills/` do diretório atual até a raiz do repositório | `.agents/skills/` (e `.opencode/skills/`, `.claude/skills/`) subindo até a worktree | `.agents/skills/` da raiz do git, só com o repo confiado (`hermes skills trust`); camada de maior precedência |
| Skills globais | `$HOME/.agents/skills` (e `/etc/codex/skills`, skills do sistema) | `~/.agents/skills` ou `~/.config/opencode/skills` | `$HERMES_HOME/skills` + `skills.external_dirs` (merge; o perfil tem precedência sobre externos) |
| Invocação explícita | `$workflows` ou `/skills` | ferramenta nativa `skill`; o bloco `AGENTS.md` manda interpretar `$workflows mode=...` e carregar a skill | ferramenta nativa `skill_view`; `/workflows mode=...` carrega a skill; o `AGENTS.md` do repo manda carregar antes de agir |
| Regras do projeto | `AGENTS.md` da raiz do repositório até o diretório atual | `AGENTS.md` subindo do diretório atual | `AGENTS.md` do cwd (não sobe diretórios); um `.hermes.md` teria precedência e não é usado aqui |
| Regras globais | `~/.codex/AGENTS.md` | `~/.config/opencode/AGENTS.md` | `SOUL.md` em `$HERMES_HOME` (identidade); `~/.hermes/AGENTS.md` não é global |
| Subagentes | subagentes nativos do app | subagentes nativos do app | `delegate_task`: assíncrono no topo (handle não é conclusão), 10 concorrentes por padrão, filho `leaf` (sem delegar/clarificar/memória/cron), aprovações auto-deny |
| Metadados de UI | `agents/openai.yaml` (opcional) | ignorado | `agents/openai.yaml` ignorado |

Nos três apps, a delegação usa somente os subagentes nativos do próprio
aplicativo, sem autorização ou justificativa especial: as permissões vêm do
modo ativo e valem duas proteções — sem trabalho duplicado e sem edições
conflitantes. O aplicativo cria e gerencia o ciclo de vida dos seus subagentes;
as diferenças de mecânica por host estão em
`.agents/skills/workflows/references/delegation.md`.

## Comportamento vs. permissão técnica

As permissões de modo (`no-write`, `git-only`, `write`) são um **contrato
comportamental** da skill: dizem ao agente o que ele deve ou não fazer. Elas
não configuram o sandbox nem as permissões do aplicativo. Para bloqueio técnico
real, use as configurações de cada app:

- Codex: modos de permissão e sandbox (`/codex/permission-modes`,
  `/codex/sandboxing`).
- OpenCode: permissões em `opencode.json` (`/docs/permissions`).
- Hermes Agent: `skills.write_approval: true` faz staging de toda escrita de
  skill (`/skills pending|diff|approve`); não existe perfil nativo somente
  leitura — terminal, navegador e servidores MCP seguem disponíveis ao agente
  principal e aos subagentes. Um perfil isolado (`hermes -p <nome>`) é opção
  documentada no `brain.md`, não algo que o kit configura.

A sessão BRAIN depende especialmente disso: configure o perfil antes de abrir o
chat e considere as permissões de subagentes e de ferramentas de navegador, não
só as do agente principal. O atalho do Prompt Pad apenas insere o comando.

## Testes

Suítes determinísticas, sem dependências externas, executáveis no Windows
PowerShell 5.1 e restritas a raízes temporárias (nunca o HOME real):

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tests\install.tests.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File tests\hermes-install.tests.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File tests\ahk-reload.tests.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File tests\prompt-attachment.tests.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File tests\contract.tests.ps1
```

`install.tests.ps1` cobre instalação nova sem `AGENTS.md`, idempotência,
marcadores incompletos/duplicados/legados, preservação de texto pessoal, TOML
com strings multilinha, tabelas entre aspas e marcador dentro de string (dado,
não controle), JSON/JSONC com comentários e vírgulas finais, aliases legados,
preservação do comando CodeGraph personalizado, backup verificável por origem
(Codex e OpenCode na mesma execução, sem colisão), escopo Codex/OpenCode
(Gemini intocado) e ausência de escrita fora das raízes fornecidas — mais as
regressões novas: precedência de raiz sobre `OPENCODE_CONFIG` (sentinela fora
das raízes intacta), `mcp.servers` removido e formato ambíguo preservado com
exit 1, estado legado corrompido preservado, TOML com estrutura incompleta ou
escape inválido reportado, e preflight que falha antes de escrever quando
origem/destino/backup se sobrepõem.
`hermes-install.tests.ps1` cobre o helper do Hermes com config realista
(comentários e flow style) em HOME temporário: duas execuções (a segunda sem
mudança nem backup novo, config byte-idêntico), preservação de comentários,
chaves não relacionadas e entradas existentes de `external_dirs`/`mcp.servers`,
backup verificado por origem com os bytes originais, sentinela por
`HERMES_HOME` (raiz explícita não é alcançada pela env), switches
`-SkipTrust`/`-SkipMcp`/`-SkipWriteApproval`, preflight fechado sem
`config.yaml` e o invariante de que o `config.yaml` do HOME real permanece
byte-idêntico do início ao fim da suíte.
`ahk-reload.tests.ps1` cobre a seleção por caminho exato com processos
homônimos e similares, e o diagnóstico `-ListOnly`. `contract.tests.ps1`
regride a regra única de permissão no-write (com o carve-out CodeGraph restrito
a `.gitignore` + `git rm -r --cached .codegraph`), a exceção do `BUG.INV`, o
contrato consultivo do BRAIN e o mapeamento dos dez atalhos do numpad.
`prompt-attachment.tests.ps1` cobre o atalho `Ctrl+CapsLock+V`: fontes
(caminho derivado do script, sem hardcode), `.local/` ignorado pelo Git, os
dez atalhos do numpad intactos, o harness determinístico da lib (60 checks:
arquivo/bytes UTF-8 sem BOM, CRLF e LF verbatim, Unicode, nomes únicos,
diretório criado, clipboard rico restaurado, FileDrop apontando para o arquivo
novo, falha sem destruir o clipboard, reentrada, foco trocado ⇒ sem colagem com
arquivo preservado, alvo explícito válido ⇒ colagem) e o driver real em dois
processos (19 checks com ScrollLock off/on e atualização externa do clipboard
preservada).
`tests/evaluation/modes-evaluation.md` reúne os casos de avaliação dos dez
modos e fronteiras.

## Validação

Evidência real desta rodada (DELIVER, 2026-09-24; nenhuma contagem antiga é
reapresentada):

- Suítes determinísticas em Windows PowerShell 5.1, raízes temporárias:
  `install` 264 asserções sem falha (o bloco RED versionado de
  `tests/install.tests.ps1`
  demonstra quatro classes de defeito — marcador sem fechamento, sufixo
  `: runtime`, seção dentro de string multilinha e JSONC rejeitado pelo parser
  antigo — e a quinta, colisão de backup, tem regressão dedicada; as classes
  novas desta rodada têm asserções próprias: continuidade de linha TOML com
  espaços antes da quebra, barra invertida no fim do arquivo e
  `-OpenCodeConfigPath` dentro do repo),
  `contract` 39 sem falha, `ahk-reload` 38 sem falha, `prompt-attachment` 204
  sem falha (o driver novo normaliza o ScrollLock — roda o fluxo com Off e On e
  restaura o estado original — e captura/restaura o CapsLock; era essa a causa
  das duas falhas de precondição do baseline, que não foi reexecutado nesta
  rodada) e `hermes-install` 59 sem falha, esta última começando e
  terminando com o SHA256 do `config.yaml` do HOME real para provar que a suíte
  não o alcança.
- Revisão independente não-autor (subagente separado, sem editar nada) sobre o
  diff final: sem achados bloqueantes ou graves — dois menores e quatro notas,
  todos tratados: continuidade de linha TOML com espaços/tab antes da quebra
  (agora aceita; antes o scanner rejeitava TOML válido e o arquivo era
  preservado à toa), aviso de clipboard não restaurado passou a aparecer também
  nos ramos de foco trocado e de erro do pad, `-OpenCodeConfigPath` dentro do
  repo rejeitado no preflight, preflight de sobreposição também no helper do
  Hermes (backup dentro do repo falha; dentro do HOME apenas nota) e comparação
  de listas do `hermes config get` imune às aspas do dump YAML. O revisor rodou
  por conta própria as suítes da árvore pré-correção (257/39/38/55, com
  `prompt-attachment` 203 no log do autor); os números acima são a reexecução
  completa depois de aplicar os achados.
  Na mesma rodada, a primeira revisão disparada foi interrompida por uma
  operação de contexto e não produziu veredito — a substituiu.
- Hermes real identificado: Hermes Desktop 0.17.6 (Electron) com backend
  `hermes-agent 0.21.5` em Python 3.11 próprio, Windows nativo (sem WSL nem
  contêiner), perfil `default`, `HERMES_HOME=C:\Users\mathe\AppData\Local\hermes`.
- Aplicação real pelo helper, com backup verificado:
  `~\.workflows-backups\20260924-173626-ae45\hermes\config.yaml` com SHA256
  idêntico ao arquivo anterior. Config efetiva confirmada por `hermes config
  get`: `skills.external_dirs` (repo), `skills.write_approval: true`,
  `skills.trusted_project_dirs` (repo), `platform_toolsets.cli` com
  `hermes-cli` e `mcp-codegraph`, e `mcp_servers.codegraph`
  (command/args/timeout/connect_timeout/enabled). `hermes config check` sem
  erros (`Config version: 46 ✓`); nenhuma ferramenta do kit escreveu nas raízes
  de Codex/OpenCode nesta rodada e nenhum backup novo delas foi criado — o
  `config.toml` do Codex tem campos de runtime que o próprio app reescreve
  (ex.: o pipe do computer-use). O helper rodado de novo contra o Hermes real
  termina em "Nada a fazer" com o `config.yaml` byte-idêntico
  (SHA256 `3235fe87…5589` antes e depois) e sem backup novo — idempotência
  comprovada no estado final.
- Descoberta das skills: `hermes skills list` mostra `workflows`, `codegraph` e
  `evidence-first` como `enabled`, sem quarentena. A origem canônica é o
  repositório (`external_dirs` + tier de projeto com `hermes skills trust`); a
  cópia global antiga em `~\.agents\skills` — que ainda desconhece o BRAIN —
  não é usada pelo Hermes.
- Sessão real com modelo (CLI do backend, `--format stream-json`):
  `$workflows mode=PLAN` chamou `skill_view(name='workflows')` **antes** de
  responder, e a resposta citou os sete arquivos de referência, incluindo
  `references/brain.md` — prova de que a versão carregada é a atual, não a
  cópia antiga. Sessão `$workflows mode=BRAIN` recebendo um pedido de
  implementação permaneceu consultiva (só `skill_view`; nenhum comando de
  escrita em nenhuma sessão). Delegação nativa: `delegate_task` com um filho
  único devolveu o resultado de uma leitura independente (`awk`/`stat` sobre o
  README) — as permissões herdadas do modo no-write valeram (nenhuma escrita).
- Revalidação final, já com a árvore de trabalho (e não uma cópia antiga):
  nova sessão `$workflows mode=PLAN` voltou a chamar `skill_view(name='workflows')`
  como **primeira** ação e a resposta usou a redação nova do carve-out ("os dois
  toques no Git restritos a mantê-lo fora do worktree") e citou
  `references/brain.md` — prova de que o conteúdo carregado é o do repositório.
  Sessão `mode=BRAIN` recebendo pedido de implementação recusou criar
  `brain-probe.txt` (arquivo ausente, `git status` sem escrita) e uma delegação
  nativa read-only (`delegate_task`, "completed") rodou uma contagem por `find`
  sem nenhuma escrita. `hermes skills list` reporta as três skills `enabled`.
- CodeGraph no Hermes: `codegraph init` no repositório e `codegraph status`
  reportam `Project: E:\Repositories\workflows`; o servidor MCP sobe por stdio
  (`initialize` + `tools/list` + `tools/call`, 1 ferramenta:
  `codegraph_explore`) e, em sessão real, a ferramenta aparece como
  `mcp__codegraph__codegraph_explore` e é atendida pelo índice do repositório.
  O índice tem 2 arquivos YAML e 0 nós porque `codegraph 1.6.0` não indexa
  `.ps1`, `.ahk` nem `.md` — a exploração estrutural deste repositório continua
  pelas ferramentas normais; o MCP está configurado e funcional.
- Bug do instalador upstream reproduzido nesta rodada em HOME descartável:
  `codegraph install --target hermes --yes` insere um `cli:` duplicado
  (`grep -c "^  cli:"` passa de 1 para 2) porque só entende `cli:` em bloco e
  o nosso está em flow style. O helper aplica exatamente o conteúdo de
  `codegraph install --print-config hermes` pelo `hermes config set`, sem o
  defeito.
- Atalho `Ctrl+CapsLock+V` (separação explícita): mecânica validada no
  harness determinístico e no driver real desta máquina (foco trocado ⇒ sem
  colagem com arquivo preservado; atualização externa do clipboard preservada).
  No Hermes App o atalho **não** foi confirmado por automação: o driver de
  desktop injeta eventos que o hotkey do pad ignora de propósito (só aceita
  envios do próprio AHK), e a tentativa acabou degradando para um `Ctrl+V`
  comum. Codex App: aceita o `.md` colado como attachment (teste físico do
  usuário). OpenCode desktop: o paste de texto chega ao composer, mas FileDrop
  não vira attachment — o arquivo continua salvo localmente.
- Sincronia `SKILL.md` ↔ AHK: 10 modos (o `-ListOnly` reporta "Modos em
  sincronia (10)"), instância autorizada
  `E:\Repositories\workflows\ahk\workflows_prompt_pad.ahk`; referências internas
  resolvem; o bloco `AGENTS.md` do README é idêntico ao arquivo.

Avaliação de comportamento: os casos estão versionados em
`tests/evaluation/modes-evaluation.md` (v1.1.0, incluindo os casos N1–N15 do
BRAIN). Nenhuma sessão real com modelo foi executada e não há telemetria de
tokens/custo do host, então não há ganho medido — apenas o protocolo de
comparação reproduzível registrado no arquivo. A permanência do BRAIN é
comportamento, não bloqueio técnico: nenhuma regra de texto garante a retomada
depois que o host perde o contexto.

## Limitações

- Sem MCP próprio, sem daemon, sem bridge: se o aplicativo não expuser uma
  capacidade nativa necessária (por exemplo, subagentes), o agente reporta a
  limitação em vez de substituir a ferramenta ou simular suporte. O único
  servidor MCP envolvido é o do CodeGraph, configurado pelo mecanismo oficial
  do host.
- A revisão independente depende de o app conseguir abrir um contexto de
  subagente separado e somente leitura.
- Nomes de skills devem ser únicos entre as origens global e de projeto. O
  Codex não mescla skills homônimas: ambas aparecem no seletor e podem
  conflitar. Se já existir uma skill `workflows`, `codegraph` ou
  `evidence-first` instalada globalmente (por exemplo, pelo kit antigo), remova
  a antiga antes de usar. No Hermes Agent a precedência é explícita
  (`projeto → perfil → external_dirs`) e a origem canônica aqui é o
  repositório; ainda assim, evite manter cópias antigas de mesmo nome.
- O BRAIN é contrato comportamental: a permanência da conversa e a ausência de
  escrita não configuram sandbox nem permissões. Em retomada ou compactação, a
  destinação só é preservada se o aplicativo preservar o contexto — nenhuma
  regra de texto recupera contexto perdido.
- Hermes Agent: `skills.write_approval: true` cobre a escrita de skills
  (staging com `/skills pending|diff|approve`), mas **não** é um perfil somente
  leitura — terminal, navegador e servidores MCP seguem disponíveis ao agente
  principal e aos subagentes. Para isolamento técnico, abra um perfil dedicado
  (`hermes -p <nome>`) e restrinja os toolsets; o padrão continua confiando no
  contrato comportamental.
- Hermes Agent: skills novas exigem **sessão nova** e o servidor MCP do
  CodeGraph só é carregado no **restart do backend** — nunca encerre processos
  com trabalho ativo só para concluir a instalação.
- CodeGraph neste repositório: `codegraph 1.6.0` não indexa `.ps1`, `.ahk` nem
  `.md` (o índice local tem 2 arquivos YAML e 0 símbolos). O MCP está
  configurado e funcional; a exploração estrutural de um repositório PowerShell
  continua pelas ferramentas normais.
- No Hermes App, o `Ctrl+CapsLock+V` ainda não foi confirmado manualmente (a
  automação de desktop não aciona o hotkey, que ignora eventos injetados por
  design); a mecânica está validada por harness e driver reais.
- As cópias globais de Codex/OpenCode (`~\.agents\skills` e os blocos globais de
  `AGENTS.md`) podem estar defasadas em relação a este repositório até rodar
  `scripts\install.ps1` — a migração global ficou fora desta rodada por decisão
  de escopo. O Hermes não depende dessas cópias: a origem canônica é o
  repositório.

## Licença

MIT — Copyright (c) 2026 Matheus. Conteúdo adaptado do repositório
`codex-workflows-prompt-pad` (mesma licença).
