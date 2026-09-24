# workflows

Pacote enxuto de workflows, skills e permissões de comportamento para usar no
**Codex App** e no **OpenCode**, exclusivamente com os subagentes nativos de
cada aplicativo. Sem MCP próprio, sem daemon, sem bridge; CodeGraph-first para
exploração estrutural ([veja abaixo](#codegraph-first)).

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
│   ├── workflows_prompt_pad.ahk  atalhos do numpad (AutoHotkey v2)
│   └── reload-prompt-pad.ps1     recarrega a instância deste script
├── scripts/
│   └── install.ps1               migração/sincronização global (idempotente)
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
    │       └── research.md       RESEARCH.DEEP
    ├── codegraph/
    │   └── SKILL.md              exploração estrutural CodeGraph-first
    └── evidence-first/
        └── SKILL.md              verificação de fatos antes de afirmar ou agir
```

Regra de manutenção: `SKILL.md` é a única fonte do contrato; cada referência
cobre só o que a linha do modo não cobre; o `AGENTS.md` apenas resume a
política essencial e aponta para a skill, sem duplicar o contrato.

## Instalação

Os dois aplicativos leem skills de `.agents/skills/<nome>/SKILL.md` e regras de
`AGENTS.md`.

### Neste repositório (já funciona)

Trabalhando em `E:\Repositories\workflows` ou em subpastas, o Codex App e o
OpenCode descobrem `.agents/skills/` e o `AGENTS.md` da raiz automaticamente.
Não é preciso instalar nada.

### Global (migração/sincronização)

```powershell
powershell -NoProfile -File scripts\install.ps1
```

O script é pequeno e idempotente: detecta Codex e OpenCode, faz backup
timestamped em `~\.workflows-backups\<timestamp>\` de tudo que modifica,
sincroniza `workflows`, `codegraph` e `evidence-first` em `~\.agents\skills`,
atualiza os `AGENTS.md` globais (bloco gerenciado entre
`<!-- WORKFLOWS_START -->` e `<!-- WORKFLOWS_END -->`, preservando o restante)
e remove apenas o legado conhecido do `codex-workflows-kit`
(`mcp-foundation`, `context7-mcp`, `codebase-memory-mcp`, `deepseek-subagent`,
Serena, Context7, CBM, marcadores antigos e estado do kit). CodeGraph e os
subagentes nativos são preservados; o script nunca roda init/index/upgrade de
MCP nem push.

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

### Em outro projeto

Copie o `AGENTS.md` deste repositório para a raiz do projeto e, se quiser as
skills junto do projeto, copie `.agents/skills/` para o repositório alvo. Os
dois apps procuram `.agents/skills/` subindo do diretório atual até a raiz do
repositório.

## Bloco AGENTS.md (o mesmo para os dois apps)

> É o conteúdo do `AGENTS.md` deste repositório. Mantenha-o curto: ele só
> aponta para a skill; o contrato detalhado fica em `SKILL.md`.

```markdown
# workflows — Regras do Projeto

- Carregue a skill `workflows` quando um prompt invocar `$workflows mode=<MODE>`
  (no Codex, `$workflows` seleciona a skill; no OpenCode, carregue-a pela
  ferramenta nativa de skills) e siga o contrato do modo.
- Sem modo ativo, vigora `ALINHAMENTO`: somente leitura, sem criar/editar/apagar
  arquivos, sem testes/builds, sem Git, sem metadados ou estado local (exceto a
  preparação do CodeGraph, já autorizada); inspeção do repositório só quando a
  resposta depender materialmente dele.
- Um modo explícito permanece ativo até seu gate de conclusão, cancelamento ou
  substituição explícita; nunca troque de modo automaticamente.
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
o prefixo e o modo; o texto seguinte é o contexto da tarefa. Sem prefixo,
vigora `ALINHAMENTO` (somente leitura).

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
  invocação explícita: prioriza por risco, comprova defeitos P0/P1/P2, corrige,
  valida e encerra com cobertura e pendências explícitas. Trabalha com orçamento
  finito e pode encerrar como parcial; nunca começa sozinha depois de `REVIEW`
  ou `DELIVER`.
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
mecanismo oficial; se o projeto não tiver índice, inicializa automaticamente
(`codegraph init`, já autorizado, sem confirmação adicional). `.codegraph/` fica
sempre ignorado no `.gitignore` e nunca polui a worktree; se o CodeGraph falhar,
o trabalho segue com as ferramentas normais, sem bloquear. O auto-sync da versão
atual é respeitado; manutenção manual (`codegraph status` / `codegraph sync`) só
com suspeita concreta.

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
| `Numpad9` | `$workflows mode=RESEARCH.DEEP` |

Atualização/recarga, depois de editar o script (ou quando os modos mudarem):

```powershell
powershell -NoProfile -File ahk\reload-prompt-pad.ps1
```

A rotina confere que o AHK reflete a tabela de modos do `SKILL.md`, descobre o
AutoHotkey v2, encerra somente a instância deste script (identificada pela
linha de comando, sem PID fixo), reaponta o atalho de Startup existente para o
script do repositório, inicia a versão atualizada e confirma que ela está
rodando. Outros scripts do AutoHotkey não são tocados.

## Diferenças reais entre Codex App e OpenCode

| Tema | Codex App | OpenCode |
|---|---|---|
| Skills no projeto | `.agents/skills/` do diretório atual até a raiz do repositório | `.agents/skills/` (e `.opencode/skills/`, `.claude/skills/`) subindo até a worktree |
| Skills globais | `$HOME/.agents/skills` (e `/etc/codex/skills`, skills do sistema) | `~/.agents/skills` ou `~/.config/opencode/skills` |
| Invocação explícita | `$workflows` ou `/skills` | ferramenta nativa `skill`; o bloco `AGENTS.md` manda interpretar `$workflows mode=...` e carregar a skill |
| Regras do projeto | `AGENTS.md` da raiz do repositório até o diretório atual | `AGENTS.md` subindo do diretório atual |
| Regras globais | `~/.codex/AGENTS.md` | `~/.config/opencode/AGENTS.md` |
| Metadados de UI | `agents/openai.yaml` (opcional) | ignorado |

Em ambos os apps, a delegação usa somente os subagentes nativos do próprio
aplicativo, sem autorização ou justificativa especial: as permissões vêm do
modo ativo e valem duas proteções — sem trabalho duplicado e sem edições
conflitantes. O aplicativo cria e gerencia o ciclo de vida dos seus subagentes.

## Comportamento vs. permissão técnica

As permissões de modo (`no-write`, `git-only`, `write`) são um **contrato
comportamental** da skill: dizem ao agente o que ele deve ou não fazer. Elas
não configuram o sandbox nem as permissões do aplicativo. Para bloqueio técnico
real, use as configurações de cada app:

- Codex: modos de permissão e sandbox (`/codex/permission-modes`,
  `/codex/sandboxing`).
- OpenCode: permissões em `opencode.json` (`/docs/permissions`).

## Validação

Checagens executadas: nove modos oficiais sem aliases antigos em nenhum
arquivo; `AUDIT.FIX` definido como auditoria ampla com escrita e invocação
explícita, orçamento finito e encerramento parcial permitido; `ALINHAMENTO`
implícito; permissões no-write/write/git-only; `PLAN` absorvendo
profundidade e rework; `DELIVER` absorvendo toda a implementação; subagentes
simples; gates de revisão e commit coerentes; distinção entre defeito
comprovado, suspeita e validação indisponível; referências internas íntegras;
sincronia entre o `SKILL.md` e o script AHK conferida pela rotina de recarga.
Prompt Pad recarregado pela rotina segura (somente a instância deste script
reiniciada a partir dele e confirmada ativa; mapeamento `Numpad7 -> AUDIT.FIX`
verificado no arquivo, sem injeção de tecla de ponta a ponta nesta rodada);
descoberta
de skills confirmada offline nos dois apps (OpenCode `opencode debug skill`;
Codex CLI `codex debug prompt-input`); nenhuma sessão real com modelo foi
executada.

## Limitações

- Sem MCP próprio, sem daemon, sem bridge: se o aplicativo não expuser uma
  capacidade nativa necessária (por exemplo, subagentes), o agente reporta a
  limitação em vez de substituir a ferramenta ou simular suporte.
- A revisão independente depende de o app conseguir abrir um contexto de
  subagente separado e somente leitura.
- Nomes de skills devem ser únicos entre as origens global e de projeto. O
  Codex não mescla skills homônimas: ambas aparecem no seletor e podem
  conflitar. Se já existir uma skill `workflows`, `codegraph` ou
  `evidence-first` instalada globalmente (por exemplo, pelo kit antigo), remova
  a antiga antes de usar.

## Licença

MIT — Copyright (c) 2026 Matheus. Conteúdo adaptado do repositório
`codex-workflows-prompt-pad` (mesma licença).
