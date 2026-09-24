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
│   ├── workflows_prompt_pad.ahk  atalhos do numpad e do prompt attachment
│   ├── lib/
│   │   └── prompt_attachment.ahk .md local + FileDrop no clipboard
│   └── reload-prompt-pad.ps1     recarrega a instância deste script
├── scripts/
│   ├── install.ps1               migração/sincronização global (idempotente)
│   └── lib/
│       ├── Toml.ps1              edição de TOML consciente de sintaxe
│       └── Jsonc.ps1             leitura/edição tolerante de JSONC
├── tests/
│   ├── Common.ps1                helpers de asserção
│   ├── install.tests.ps1         suíte do instalador (raízes temporárias)
│   ├── ahk-reload.tests.ps1      suíte da recarga do Prompt Pad
│   ├── prompt-attachment.tests.ps1  suíte do atalho Ctrl+CapsLock+V
│   ├── ahk/                      harness determinístico e driver do atalho
│   ├── contract.tests.ps1        regressão da regra de permissão no-write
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
OpenCode descobrem `.agents/skills/` e o `AGENTS.md` da raiz automaticamente.
Não é preciso instalar nada.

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
(equivalente a copiar um arquivo no Explorer), cola o arquivo como attachment na
janela ativa e restaura o clipboard original. O `Ctrl+C` permanece normal e o
atalho também funciona com texto copiado por botões "Copy" de qualquer
interface; sem texto utilizável, nenhum arquivo é criado. Os prompts ficam
somente no disco local, em `.local/`, que não é versionado; consulte-os quando
pedir algo como "confere o último prompt" — nada é lido automaticamente. O
Codex App aceita o `.md` colado como attachment; o OpenCode desktop testado não
aceita paste de arquivo (o `.md` é salvo, mas o anexo precisa do botão de
anexar/drag-and-drop).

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

A sessão BRAIN depende especialmente disso: configure o perfil antes de abrir o
chat e considere as permissões de subagentes e de ferramentas de navegador, não
só as do agente principal. O atalho do Prompt Pad apenas insere o comando.

## Testes

Suítes determinísticas, sem dependências externas, executáveis no Windows
PowerShell 5.1 e restritas a raízes temporárias (nunca o HOME real):

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tests\install.tests.ps1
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
(Gemini intocado) e ausência de escrita fora das raízes fornecidas.
`ahk-reload.tests.ps1` cobre a seleção por caminho exato com processos
homônimos e similares, e o diagnóstico `-ListOnly`. `contract.tests.ps1`
regride a regra única de permissão no-write, a exceção do `BUG.INV`, o contrato
consultivo do BRAIN e o mapeamento dos dez atalhos do numpad.
`prompt-attachment.tests.ps1` cobre o atalho `Ctrl+CapsLock+V`: fontes
(caminho derivado do script, sem hardcode), `.local/` ignorado pelo Git, os
dez atalhos do numpad intactos, o harness determinístico da lib (45 checks:
arquivo/bytes UTF-8 sem BOM, CRLF e LF verbatim, Unicode, nomes únicos,
diretório criado, clipboard rico restaurado, FileDrop apontando para o arquivo
novo, falha sem destruir o clipboard, reentrada) e o driver real em dois
processos com ScrollLock off/on.
`tests/evaluation/modes-evaluation.md` reúne os casos de avaliação dos dez
modos e fronteiras.

## Validação

Evidência real desta revisão (não documental):

- `tests/install.tests.ps1`: 200 asserções, 0 falhas, incluindo as falhas
  reproduzidas do código anterior (perda de texto em marcador sem fechamento,
  remoção dentro de string TOML, JSONC rejeitado, sufixo `: runtime` ignorado,
  colisão de backup entre Codex e OpenCode, propriedade JSONC engolida por
  comentário, marcador tratado como controle dentro de string TOML e
  continuação de linha em string multilinha) e a segunda execução
  comprovadamente idempotente.
- `tests/contract.tests.ps1`: 35 asserções, 0 falhas: regra única de permissão
  no-write (exceções CodeGraph e `BUG.INV`) sem duplicação em `modes.md`,
  contrato consultivo do BRAIN (permanência, precedência, carve-out CodeGraph)
  e mapeamento dos dez atalhos do numpad.
- `tests/ahk-reload.tests.ps1`: 38 asserções, 0 falhas; o `-ListOnly` seleciona
  apenas a instância cujo argumento é exatamente o script deste repositório e
  ignora processos homônimos ou similares em outros diretórios.
- `tests/prompt-attachment.tests.ps1`: 149 asserções, 0 falhas: fontes e
  `.gitignore` (`git check-ignore`), dez atalhos do numpad intactos, harness
  determinístico com 45 checks (o `.md` criado é lido byte a byte — sem BOM,
  CRLF e LF preservados, Unicode, nomes únicos, `.local/prompts/` criado,
  clipboard rico restaurado, CF_HDROP lido de volta com `DragQueryFileW`,
  falha de criação sem tocar no clipboard, reentrada sem corrupção) e driver
  real do atalho em dois processos com `SendLevel 1`: 15 checks com ScrollLock
  off e on, CapsLock inalterado pelo combo, CapsLock sozinho ainda alternando e
  caminho canônico no FileDrop.
- Recarga real do Prompt Pad: PID 27352 → 35404, com o caminho exato
  `E:\Repositories\workflows\ahk\workflows_prompt_pad.ahk` e o atalho de Startup
  reapontado; nenhum outro script do AutoHotkey nem atalho de outra automação
  foi tocado.
- Codex App (teste físico do usuário): `Ctrl+CapsLock+V` salvou o `.md` em
  `.local/prompts/` e colou o arquivo como attachment. OpenCode desktop
  (teste real): o paste de texto chega ao composer (controle confirmado), mas
  o paste de FileDrop não vira attachment — nem com o `CF_HDROP` deste atalho
  nem com um clipboard OLE equivalente ao do Explorer — então o anexo por
  colagem não está disponível nesse app; o arquivo continua salvo localmente.
- Sincronia `SKILL.md` ↔ AHK: 10 modos (o `-ListOnly` reporta "Modos em
  sincronia (10)"); referências internas resolvem (incluindo `brain.md`); o
  bloco `AGENTS.md` do README é idêntico ao arquivo; nenhum modo removido.
- Descoberta offline: `codex debug prompt-input` carrega a skill do projeto já
  com os dez modos e o `AGENTS.md` do repositório com o invariante BRAIN; a
  cópia global em `~\.agents\skills` ainda reporta nove modos até rodar
  `scripts\install.ps1` — a migração global não foi executada por decisão de
  escopo. O OpenCode desta sessão expõe a skill `workflows` do projeto.
- CodeGraph CLI: `install --target` confirmado na versão instalada (o padrão
  `--yes` usa `auto`, que altera todos os aplicativos detectados).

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
  limitação em vez de substituir a ferramenta ou simular suporte.
- A revisão independente depende de o app conseguir abrir um contexto de
  subagente separado e somente leitura.
- Nomes de skills devem ser únicos entre as origens global e de projeto. O
  Codex não mescla skills homônimas: ambas aparecem no seletor e podem
  conflitar. Se já existir uma skill `workflows`, `codegraph` ou
  `evidence-first` instalada globalmente (por exemplo, pelo kit antigo), remova
  a antiga antes de usar.
- O BRAIN é contrato comportamental: a permanência da conversa e a ausência de
  escrita não configuram sandbox nem permissões. Em retomada ou compactação, a
  destinação só é preservada se o aplicativo preservar o contexto — nenhuma
  regra de texto recupera contexto perdido.

## Licença

MIT — Copyright (c) 2026 Matheus. Conteúdo adaptado do repositório
`codex-workflows-prompt-pad` (mesma licença).
