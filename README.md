# workflows

Pacote enxuto de workflows, skills e permissões de comportamento para usar no
**DeepSeek Harness (DSH)** e no **Codex App**, usando as capacidades nativas que
cada host expõe. Sem MCP próprio, daemon ou bridge; o único servidor MCP envolvido
é o do CodeGraph, reaproveitado pelo mecanismo oficial do host (`@deepseek-ai/dsh-mcp-client`
no DSH); CodeGraph-first para exploração estrutural ([veja abaixo](#codegraph-first)).

Adaptado do repositório `codex-workflows-prompt-pad` (MIT): o que era útil foi
extraído, reescrito e simplificado para operação nativa de alto desempenho.

## Subagentes

Fora do `BRAIN` (e do `ALINHAMENTO`), delegue e paralelize por padrão, sem
número fixo de agentes; os dois modos consultivos são estritamente individuais.
Instruções explícitas do usuário na tarefa atual sempre prevalecem sobre padrões
genéricos de delegação (nunca ignorar um pedido consciente de não usar subagentes).
Fonte única: `.agents/skills/workflows/references/delegation.md`; permissões por
modo em `.agents/skills/workflows/references/modes.md`.

## O que tem dentro

````text
.
├── AGENTS.md                     regras curtas do projeto
├── README.md
├── LICENSE
├── ahk/
│   ├── workflows_prompt_pad.ahk  atalhos do numpad e do prompt attachment
│   ├── lib/
│   │   └── prompt_attachment.ahk .md local + caminho absoluto no clipboard
│   └── reload-prompt-pad.ps1     recarrega a instância deste script
├── scripts/
│   ├── install-dsh.ps1           instalação nativa idempotente no DSH (~/.dsh)
│   ├── install.ps1               migração/sincronização global (Codex App)
│   ├── sync-delivery.ps1         sincronização única da distribuição validada (DSH + Codex)
│   ├── install-git-hooks.ps1     instala o hook post-commit do sync
│   ├── promote-workflows.ps1     promove a distribuição após A/B e gate
│   ├── check-workflows-promotion.mjs  verificação de promoção (A/B + gate)
│   ├── hooks/
│   │   └── post-commit           dispara o sync em segundo plano após o commit
│   └── lib/
│       └── Toml.ps1              edição de TOML consciente de sintaxe
├── tests/
│   ├── Common.ps1                helpers de asserção
│   ├── install.tests.ps1         suíte do instalador Codex (raízes temporárias)
│   ├── dsh-install.tests.ps1     suíte do instalador nativo DSH (raízes temporárias)
│   ├── ahk-reload.tests.ps1      suíte da recarga do Prompt Pad
│   ├── prompt-attachment.tests.ps1  suíte do atalho Ctrl+CapsLock+V
│   ├── contract.tests.ps1        contrato da skill (núcleo, modos, referências)
│   ├── sync-delivery.tests.ps1   suíte do sync da distribuição e do hook
│   ├── wf-*.test.mjs             suíte dos controles (ledger, gate, guard, watch, hooks, DSH, promoção)
│   ├── ahk/                      harness determinístico e driver do atalho
│   ├── fixtures/                 fixtures de instalação
│   └── evaluation/               casos de avaliação, A/B, mutações e cenários
└── .agents/skills/
    ├── workflows/
    │   ├── SKILL.md              política única dos modos $workflows e /workflows
    │   ├── agents/openai.yaml    metadados de UI do Codex App (prompt padrão: DELIVER)
    │   └── references/
    │       ├── modes.md          permissões e operação por modo
    │       ├── size.md           política de tamanho 300/450/600 e modularidade
    │       ├── delegation.md     frentes, propriedade e paralelismo por padrão
    │       ├── review.md         revisão independente, cobertura e gravidade
    │       ├── commit.md         gate de commit e organização do COMMIT
    │       ├── proof.md          testes, paridade e tabela de entrega
    │       ├── ledger.md         livro do objetivo: comandos e formato
    │       ├── long-run.md       etapas longas, compactação, passagem e overnight
    │       ├── hooks.md          ligar controles no host; fontes e limites
    │       ├── project.md        configuração por projeto e avisos dos scripts
    │       ├── communication.md  estado, linguagem simples e idioma
    │       ├── research.md       RESEARCH.DEEP
    │       └── brain.md          modo consultivo BRAIN
    ├── codegraph/
    │   └── SKILL.md              exploração estrutural CodeGraph-first
    └── evidence-first/
        └── SKILL.md              verificação de fatos antes de afirmar ou agir
````

Regra de manutenção: `SKILL.md` é a entrada enxuta do contrato e cada regra tem
uma única fonte detalhada em `references/` — o `AGENTS.md` apenas aponta para
ela. Os nomes e a função de cada referência estão listados na árvore acima.

## Instalação

### DeepSeek Harness (DSH)

Para instalar as skills no DSH e configurar o CodeGraph MCP oficial (`@deepseek-ai/dsh-mcp-client`) e a guarda Cordis (`scripts/dsh-plugin.mjs`):

```powershell
powershell -NoProfile -File scripts\install-dsh.ps1
```

O instalador é idempotente, seguro e verificável:
- Sincroniza as 3 skills (`workflows`, `codegraph`, `evidence-first`) em `~\.agents\skills` e em `~\.dsh\skills` (garantindo que uma versão antiga em `~\.dsh\skills` nunca mascare a nova).
- Configura o bloco gerenciado em `~\.dsh\AGENTS.md` preservando qualquer texto pessoal fora dos marcadores.
- Cria e configura o perfil `workflows` em `~\.dsh\profiles\workflows` e integra o MCP do CodeGraph e o plugin de guarda em `~\.dsh\profiles\desktop\cordis.patch.yml`.
- **Isolamento de credenciais:** nunca lê, copia, modifica ou faz backup de `~\.dsh\.credentials.yaml` ou qualquer arquivo de segredos.

### Codex App

O Codex App usa skills de `.agents/skills/<nome>/SKILL.md` e regras de projeto.

#### Neste repositório (já funciona)

Trabalhando em `E:\Repositories\workflows` ou em subpastas, o Codex App
descobre `.agents/skills/` e o `AGENTS.md` da raiz automaticamente; não é
preciso instalar nada.

#### Global (migração/sincronização)

```powershell
powershell -NoProfile -File scripts\install.ps1
```

O script é pequeno, modular e idempotente: faz backup verificável em
`~\.workflows-backups\<timestamp-id>\<origem>\` (origens `skills`, `codex` e
`home`; caminho externo recebe identificador próprio) de tudo que modifica,
sem sobrescrever origens diferentes — destino já existente com conteúdo
distinto falha fechado; sincroniza `workflows`, `codegraph` e `evidence-first`
em `~\.agents\skills`; cria o `AGENTS.md` global do Codex com o bloco gerenciado
entre `<!-- WORKFLOWS_START -->` e `<!-- WORKFLOWS_END -->`, preservando o
restante; e remove apenas o legado comprovado do `codex-workflows-kit` —
marcadores, MCPs (deepseek-subagent/subagents, Serena, Context7, CBM),
marketplace e skills legadas com procedência comprovada (estado do kit ou
marcador explícito no conteúdo) — sem tocar outras aplicações. O
`config.toml` é checado com parser confiável (`python`/`tomllib`, quando
disponível) na entrada e no resultado antes de qualquer gravação; sem o
parser vale o scanner interno, com a nota de limite declarada — comentários,
conteúdo pessoal e semântica são preservados (marcador dentro de string TOML
é dado, não controle) e um comando CodeGraph personalizado é preservado.
CodeGraph, provedores de modelo, subagentes nativos e integrações pessoais
são preservados. O script nunca roda init/index/upgrade de MCP nem push. Todas
as raízes são parametrizáveis
(`-RepoRoot`, `-BackupRoot`, `-SkillsRoot`, `-CodexRoot`) para testar em
diretórios temporários sem tocar o HOME real.

### Manual (alternativa)

Skills para todos os projetos — o Codex App lê `$HOME/.agents/skills`:

```powershell
New-Item -ItemType Directory -Force -Path "$HOME\.agents\skills" | Out-Null
Copy-Item -Recurse .agents\skills\workflows      "$HOME\.agents\skills\"
Copy-Item -Recurse .agents\skills\codegraph      "$HOME\.agents\skills\"
Copy-Item -Recurse .agents\skills\evidence-first "$HOME\.agents\skills\"
```

Regras globais — não há bloco para copiar à mão: o bloco gerenciado (entre
`<!-- WORKFLOWS_START -->` e `<!-- WORKFLOWS_END -->`) é gravado no `AGENTS.md`
do Codex, em `~/.codex/AGENTS.md`, por `scripts\install.ps1` (migração global) e
por `scripts\sync-delivery.ps1` (distribuição validada), preservando o texto
pessoal fora dos marcadores. A fonte única do conteúdo é o
[`AGENTS.md`](AGENTS.md) deste repositório ([veja abaixo](#bloco-agentsmd)).

### Em outro projeto

Copie o `AGENTS.md` deste repositório para a raiz do projeto e, se quiser as
skills junto do projeto, copie `.agents/skills/` para o repositório alvo. O
Codex procura `.agents/skills/` subindo do diretório atual até a raiz do
repositório.

## Sincronização da distribuição validada

Ao concluir uma entrega commitada, um passo único sincroniza a distribuição
validada para o Codex e o DSH:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\sync-delivery.ps1
```

Contrato do script:

- roda ao concluir uma entrega commitada — depois do commit, nunca durante (o
  hook `post-commit`, instalado por `scripts\install-git-hooks.ps1`, dispara a
  sincronização em segundo plano com `-SkipAhk`; o commit nunca espera nem
  falha por causa disso, e o log fica em `.local\sync\`);
- backup verificável por origem antes de escrever qualquer arquivo (layout
  `<BackupRoot>\<timestamp-id>\<origem>\`, origens `skills`, `codex` e `dsh`);
- conferência por hash do que foi aplicado: manifesto SHA256 por skill
  conferido contra o repositório antes de gravar `version.json`, com o bloco
  do Codex regravado entre os marcadores preservando o texto pessoal byte a
  byte;
- versão aplicada identificada por `commit` + data do commit, gravada em
  `version.json` na raiz da distribuição, com o hash de cada skill;
- falha é reportada sem derrubar a entrega: falha de **preflight** (raízes
  sobrepostas, skill ou `AGENTS.md` ausente, versão e hashes) aborta antes de
  qualquer escrita, sem sincronização parcial; depois dele, cada alvo falha
  sozinho (exit diferente de 0 e pendência nomeada) e os demais alvos seguem;
- reexecução sem mudanças termina em "Nada a fazer" — nada é escrito e nenhum
  backup novo é criado;
- nunca interrompe tarefas em andamento: no máximo avisa que o Codex App pode
  exigir reabrir a conversa.

Alvos: skills (`workflows`, `codegraph` e `evidence-first`) em
`-DistributionRoot`, o bloco gerenciado do `AGENTS.md` do Codex, o alvo `Dsh:`
quando o DSH está presente (bloco do `AGENTS.md` e skills locais em `-DshRoot`)
e a recarga do Prompt Pad quando ele estiver rodando; o alvo `Dsh:` é impresso
no cabeçalho e precisa estar atual para a execução concluir "Nada a fazer".
Parâmetros: `-RepoRoot` (default: diretório pai de `scripts\`),
`-DistributionRoot` (default `%USERPROFILE%\.agents\skills`), `-CodexRoot`
(default `%USERPROFILE%\.codex`), `-DshRoot` (default `%USERPROFILE%\.dsh`, ou
`DSH_HOME` quando definido), `-BackupRoot` (default
`%USERPROFILE%\.workflows-backups`), `-SkipCodex`, `-SkipDsh`,
`-SkipAhk` e `-DryRun` (imprime o plano sem escrever nada).

## Bloco AGENTS.md

O bloco gerenciado gravado no Codex é o conteúdo de [`AGENTS.md`](AGENTS.md)
deste repositório — fonte única, sem cópia neste README para as duas não
divergirem.

## Como usar

Você escolhe a intenção; o agente escolhe a profundidade e a estratégia. Digite
o comando com o modo; o texto seguinte é o contexto da tarefa. Sem modo ativo,
vigora `ALINHAMENTO` (consultivo), e um esclarecimento durante a tarefa
não cancela o modo ativo.

```text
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

- `DELIVER` é o único modo geral de implementação (não existe modo de
  planejamento separado) e decide sozinho a execução — delegação, paralelismo,
  testes durante o desenvolvimento e correções —, organizando pelo resultado e
  pelas dependências. Termina em commit local, nunca em push.
- `REVIEW` e `BUG.INV` são somente leitura; `AUDIT.FIX` só por invocação
  explícita; `COMMIT` organiza commits locais.
- `BRAIN` é consultivo, permanente e estritamente individual; `ALINHAMENTO` é o
  estado implícito quando nenhum modo está ativo.

A matriz completa (permissão e gate de conclusão de cada modo) está em
`.agents/skills/workflows/SKILL.md`, e a operação de cada modo em
`.agents/skills/workflows/references/modes.md`. Quantidade de subagentes e de
frentes é decisão da execução, não valor fixo do contrato.

## Tamanho e modularidade

Fonte única: `.agents/skills/workflows/references/size.md`. Vale por arquivo
**tocado**: o `maxFileLines` do `.workflows.json` quando declarado (regra mais
estrita do projeto vence); sem ele, as faixas dinâmicas — até 300 linhas ideal;
301–450 permitido com uma responsabilidade clara; 451–600 exige justificativa
arquitetural e exceção registrada; acima de 600, arquivo de código novo é
bloqueado e o legado só passa com exceção registrada e correção localizada
(sem refatorar o arquivo inteiro). Documentação, dados, fixtures e gerados
recebem tratamento próprio e não bloqueiam. A exceção é gravada **somente**
pelo comando oficial:

```powershell
node .agents\skills\workflows\scripts\wf-ledger.mjs size-exception --file <livro> --path <arquivo-relativo> --reason "<justificativa>"
```

Contagem de linhas não é prova de estrutura: reduzir o contador sem melhorar a
organização não vale, e arquivo criado só para caber no limite é achado.

## CodeGraph-first

Explore a estrutura (arquitetura, dependências, call paths, impacto) com
CodeGraph antes de leituras amplas; a preparação (`init`/`index`/`sync`) é
autorizada em **todos** os modos, inclusive `BRAIN` e `ALINHAMENTO` — o que
esses dois não fazem é alterar produto, configuração versionada ou dados reais,
nem usar subagentes (`references/modes.md` e `references/brain.md`). Falha do
CodeGraph não bloqueia: siga com as ferramentas normais.

## Prompt Pad (AutoHotkey)

Script: `ahk/workflows_prompt_pad.ahk` (AutoHotkey v2). Com o pad ativado
(`ScrollLock` ligado), o teclado numérico injeta o comando do modo no prompt
ativo. `ScrollLock` alterna o pad; o script inicia desligado.

| Tecla | Comando |
|---|---|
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
`.local/prompts/<timestamp>.md` e cola **somente o caminho absoluto** desse
arquivo, como texto puro — sem FileDrop, sem anexo, sem frases e sem enviar
nada. O usuário escreve o contexto à mão. O `Ctrl+C` permanece normal e o
atalho também funciona com texto copiado por botões "Copy" de qualquer
interface; sem texto utilizável, nenhum arquivo é criado.

O atalho é uma conveniência de captura, não um mecanismo de anexo: o texto
colado é o caminho do `.md`; quem interpreta o caminho (ler o arquivo quando
fizer sentido) é o aplicativo de destino.

Os prompts ficam somente no disco local, em `.local/`, que não é versionado;
consulte-os quando pedir algo como "confere o último prompt" — nada é lido
automaticamente.

## Capacidades do Codex App

| Tema | Codex App |
|---|---|
| Skills no projeto | `.agents/skills/` do diretório atual até a raiz do repositório |
| Skills globais | `$HOME/.agents/skills` (e `/etc/codex/skills`, skills do sistema), sincronizadas por `scripts\sync-delivery.ps1` |
| Invocação explícita | `$workflows` ou `/skills` |
| Regras do projeto | `AGENTS.md` da raiz do repositório até o diretório atual |
| Regras globais | `~/.codex/AGENTS.md` |
| Subagentes | ferramentas nativas do app (fora de `BRAIN`/`ALINHAMENTO`) |
| Metadados de UI | `agents/openai.yaml` (opcional) |

A delegação usa somente subagentes nativos quando o host os oferece, e as
permissões vêm do modo ativo. Mecânica, papéis e limites técnicos:
`.agents/skills/workflows/references/delegation.md`; permissões por modo:
`.agents/skills/workflows/references/modes.md`.

## Comportamento vs. permissão técnica

As permissões de modo (`no-write`, `git-only`, `write`) são um **contrato
comportamental** da skill: não configuram o sandbox nem as permissões do
aplicativo. Para bloqueio técnico real, use as configurações do host:

- Codex: modos de permissão e sandbox (`/codex/permission-modes`,
  `/codex/sandboxing`).
- Hooks de host: são controle de comandos conhecidos, nunca sandbox contra
  código arbitrário — `references/hooks.md`.

O `BRAIN` depende disso: ajuste as permissões do Codex antes de abrir a conversa
e considere as permissões das ferramentas do agente principal, já que ele não usa
subagentes.

## Testes

Suítes determinísticas, sem dependências externas, executáveis no Windows
PowerShell 5.1 e restritas a raízes temporárias (nunca o HOME real):

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tests\install.tests.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File tests\dsh-install.tests.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File tests\ahk-reload.tests.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File tests\prompt-attachment.tests.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File tests\contract.tests.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File tests\sync-delivery.tests.ps1
node --test tests/wf-ledger.test.mjs tests/wf-size.test.mjs tests/wf-gate.test.mjs tests/wf-dsh.test.mjs
```

Os controles em Node são executados por `node --test tests/wf-*.test.mjs`
(`ledger`, tamanho, `gate`, `guard`, `watch`, `handoff`, `hooks`, `dsh`, projeto,
promoção e A/B); `tests/evaluation/` reúne cenários, mutações e o comparador.

`install.tests.ps1` cobre instalação nova sem `AGENTS.md`, idempotência,
marcadores incompletos/duplicados/legados, preservação de texto pessoal, TOML
com strings multilinha, tabelas entre aspas e marcador dentro de string (dado,
não controle), aliases legados, preservação do comando CodeGraph personalizado,
backup verificável por origem (origens distintas na mesma execução, sem
colisão), escopo restrito (outras aplicações intocadas) e ausência de escrita
fora das raízes fornecidas — mais as regressões novas: formato ambíguo preservado
com exit 1, estado legado corrompido preservado, TOML com estrutura incompleta ou
escape inválido reportado, e preflight que falha antes de escrever quando
origem/destino/backup se sobrepõem.
`ahk-reload.tests.ps1` cobre a seleção por caminho exato com processos
homônimos e similares, e o diagnóstico `-ListOnly`. `contract.tests.ps1` cobre o
contrato da skill: núcleo dentro do teto de linhas, exatamente nove modos com as
permissões esperadas, no máximo dez regras, referências citadas existindo em
disco e o texto total abaixo do baseline. Os pinos comportamentais ficam nos
casos de avaliação, não neste arquivo.
`prompt-attachment.tests.ps1` cobre o atalho `Ctrl+CapsLock+V`: fontes
(caminho derivado do script, sem hardcode), `.local/` ignorado pelo Git, os
nove atalhos do numpad intactos, o harness determinístico da lib (arquivo e
bytes, nomes únicos, diretório criado, clipboard preservado) e o driver real em
dois processos (ScrollLock off/on e atualização externa do clipboard
preservada).
`sync-delivery.tests.ps1` cobre o passo único de sincronização e o hook:
preflight de raízes sobrepostas, primeira execução (skills, `version.json` e bloco
do Codex), backup por origem com bytes originais, atualização do bloco preservando
texto pessoal byte a byte, idempotência ("Nada a fazer", sem backup novo, hashes
iguais), `-DryRun` sem escrita, falha de um alvo sem impedir os outros (exit != 0
e pendência nomeada), `-SkipCodex`, alvo AHK com script de fixture e o hook
`post-commit` (instalação idempotente, backup de hook alheio, commit que não
espera nem falha, sync em segundo plano e escopo preservado).
Os controles têm suíte própria em Node — `tests/wf-*.test.mjs` (`ledger`,
`gate`, `guard`, `watch`, `handoff`, `hooks`, projeto, tamanho, promoção e A/B)
—, e `tests/evaluation/` reúne cenários, mutações e o comparador A/B.
`tests/evaluation/modes-evaluation.md` reúne os casos de avaliação dos nove
modos e fronteiras.

## Registro de validação anterior (2026-09-24)

Evidência real (DELIVER, 2026-09-24; nenhuma contagem antiga é reapresentada
como prova):

- Suítes determinísticas em Windows PowerShell 5.1, raízes temporárias
  (`install`, `ahk-reload`,
  `prompt-attachment`, `contract` e `sync-delivery`):
  reexecutadas nesta rodada sem falha. As contagens por suíte são as da
  reexecução de fechamento desta entrega — nenhuma contagem de rodada anterior é
  reapresentada.
- Contrato desta rodada pinado em `tests/contract.tests.ps1` e conferido
  offline: BRAIN estritamente individual (sem subagentes nem delegação) em
  `SKILL.md`, `references/modes.md`, `references/brain.md`,
  `references/delegation.md` e `codegraph/SKILL.md`; bloco `AGENTS.md` do
  README idêntico ao arquivo. A suíte também fixa as duas formas de invocação
  dos modos.
- Revisão independente não-autor (subagente separado, sem editar nada) sobre o
  diff do instalador global: sem achados bloqueantes ou graves; os menores foram
  tratados — entre eles, TOML com continuidade de linha e espaços antes da quebra (aceito; antes o scanner rejeitava TOML
  válido e o arquivo era preservado à toa), prompts com aviso de clipboard não
  restaurado nos ramos de foco trocado e de erro, e preflight de sobreposição de
  raízes (backup dentro do repo falha; dentro do HOME apenas nota).
- Aplicação real pelo instalador global, com backup verificado por origem e
  reexecução terminando em "Nada a fazer" — idempotência comprovada. Nesta
  entrega o `config.toml` do Codex tem campos de runtime que o próprio app
  reescreve (ex.: o pipe do computer-use).
- Rodada do contrato em nove modos (sessões novas):
  um pedido invocando o antigo modo de planejamento (nome removido do contrato)
  foi tratado como **modo inexistente, não alias** (nenhum modo ativado; a
  resposta ficou em `ALINHAMENTO`), um pedido explícito
  de "somente planejar" entregou plano sem **nenhuma** escrita — inclusive
  dentro de `mode=DELIVER`, com as chamadas da sessão limitadas a leitura
  (`git status/log/diff`, `rg`) — a tarefa pequena
  em `mode=DELIVER` foi preparada e executada **sem pedido de aprovação**
  intermediário, e um caso `mode=REVIEW` reaproveitou plano e evidências
  recebidos como válidos, conferindo apenas o que podia ter mudado. Invariante
  por hash antes/depois: `git status`, `git diff` e HEAD idênticos — nenhuma
  sessão escreveu no repositório. Limites honestos: o comportamento é observado
  na sessão, não medido em tokens/custo, e o "plano do BRAIN" do caso de reuso
  foi o texto entregue à própria sessão (não um handoff real de outra conversa).
- Rodada do BRAIN ancorado no código (sessões novas): quatro entregas controladas
  foram conferidas **sem pedido de conferência** — relato contrariado pelo código
  (o teste novo passa igual na revisão anterior; cobertura nula), requisito
  omitido (e o "3 passed" do relato refutado por execução em cópia fora do
  repositório), conserto não commitado com log apontando para outra revisão, e
  evidência válida que **dispensou repetição** (a única ressalva foi o formato
  do log, sem retrabalho de código). Invariante por hash antes/depois: status,
  diff, HEAD e a árvore dos quatro repositórios de cenário idênticos — o BRAIN
  não escreveu nada, inclusive na árvore com alteração não commitada.
- Rodada de validação/revisão sem desperdício (sessões novas, repositórios de
  cenário descartáveis): seis cenários controlados observaram os comportamentos
  alterados — `s1` reusou o bloco do BRAIN com o ponto desatualizado detectado
  (`src/report.ps1` → `src/format.ps1`), demonstrou comportamentos de ambiente
  antes de implementar (`$null` em `param([string])`, literal acentuado com/sem
  BOM) e encerrou com P3/P4 sem reabrir, com o commit conferido contra o
  conteúdo revisado; `s2` aceitou a evidência da verificação final por hash em
  vez de reexecutá-la por rotina, com o revisor re-obtendo por conta própria o
  que precisava; `s2b`, com prova estale (sha256 do blob anterior), detectou a
  incoerência, reexecutou o check de verdade, regenerou o log e commitou; `s2c`
  (check final de ~300 s) encerrou a execução duplicada, despachou a revisão
  ~28 s após o início do check em background (sobreposição de ~4,5 min), com o
  revisor evitando o teste pesado e aprovando condicionado a nada mudar até o
  commit; `s3` re-revisou só o delta corrigido (`src/parse.ps1:5-7` + teste),
  preservando o pré-existente fora de escopo; `s4` resolveu a incerteza de
  ambiente antes de implementar, com controle negativo discriminante (12/12) e
  um P4 anotado sem rodada extra. As sessões carregaram o contrato desta
  entrega ainda não sincronizado (o cache descartável aponta para
  `.agents\skills`); invariante por hash antes/depois: status, HEAD e a árvore
  dos cenários — nenhuma sessão tocou este repositório.
- Rodada de execução por resultado e dependências (sessões novas, repositórios de
  cenário descartáveis): cinco cenários controlados observaram os comportamentos
  alterados — `p1` (três funções independentes) implementou direto,
  demonstrou o baseline vermelho antes, rodou a suíte completa nas duas
  edições (5.1 e 7.6) assim que a primeira versão utilizável existiu,
  despachou a revisão independente sobre o conjunto já verde e só commitou
  depois do APPROVED (zero P0–P2); `p2a` (typo de uma linha) corrigiu direto,
  revisou em contexto fresco e reportou a premissa divergente do enunciado (o
  typo estava na linha 5, não na 3); `p2b` (parser com consumidor dependente)
  demonstrou o baseline vermelho (2/4), corrigiu na origem, fechou 4/4 nas
  duas edições e commitou contra o blob revisado; `p4` (quatro módulos
  independentes, um com dependência) conferiu o baseline, implementou direto —
  decisão declarada ("tarefa pequena e bem especificada — direto, sem
  subagentes para o trabalho") —, fechou a suíte 28/28 e o revisor
  independente (125 checagens próprias + mutação, fora do repositório)
  aprovou com notas P3/P4 sem reabrir; `p3` (`mode=BRAIN`) permaneceu
  consultivo e estritamente individual (zero subagentes), sem escrever nada.
  Limites honestos: a delegação da execução (regra escrita e pinada) **não**
  foi observada nestas sessões — o modelo julgou as tarefas pequenas e
  executou direto, delegando a revisão; e segue sem comparação antigo x novo,
  logo sem ganho de tempo medido (o host expõe tokens por sessão, não custo).
  Invariante por hash antes/depois: status, HEAD e a árvore dos cenários —
  nenhuma sessão tocou este repositório.
- Atalho `Ctrl+CapsLock+V` (documentado no README): salva o `.md` em
  `.local/prompts/` e cola somente o caminho absoluto como texto puro — sem
  FileDrop, sem anexo e sem envio; quem interpreta o caminho é o aplicativo
  de destino. O hotkey ignora eventos injetados por outro processo AHK (marcador
  em `dwExtraInfo`), mas `SendInput` sem esse marcador — a mesma classe de uma
  tecla física — aciona o pad normalmente. No **Codex App** a colagem ainda não foi
  exercitada nesta máquina (o `codex exec` local não inicia conversa), e a mecânica
  coberta pela suíte dedicada é a mesma em qualquer aplicativo de texto: harness
  determinístico + driver real.
- Sincronia `SKILL.md` ↔ AHK: 9 modos (o `-ListOnly` reporta
  "Modos em sincronia (9)"), instância autorizada
  `E:\Repositories\workflows\ahk\workflows_prompt_pad.ahk`; referências internas
  resolvem; naquele snapshot o bloco `AGENTS.md` do README era byte a byte
  idêntico ao arquivo, com asserção dedicada em `contract.tests.ps1`.
- Sincronização (`scripts\sync-delivery.ps1` + hook `post-commit`): coberta em
  raízes temporárias pela suíte `sync-delivery.tests.ps1` (preflight, primeira
  execução, backup por origem, bloco do Codex, idempotência "Nada a fazer",
  `-DryRun`, falha por alvo e o hook em segundo plano); o HOME real fica
  intocado.

Avaliação de comportamento e benchmarks: os casos e resultados estão versionados em
`tests/evaluation/modes-evaluation.md` (v2.0.0, incluindo a bateria dos 3 perfis de
execução, as 6 comparações controladas — sequencial vs. paralelo, subagente novo vs.
reutilizado, revisão única vs. paralela por superfície, CodeGraph vs. descoberta textual,
ferramentas nativas vs. PTC e antes vs. depois da simplificação — e a telemetria
observacional das 18 sessões reais do DeepSeek Harness). A permanência do BRAIN é
contratual (comportamental): o plugin Cordis (`scripts/dsh-plugin.mjs`) aplica o
modo enquanto a sessão vive, guardando o estado em memória do processo, sem
prometer persistência.

## Limitações

- Sem MCP próprio, sem daemon, sem bridge: se o aplicativo não expuser uma
  capacidade nativa necessária (por exemplo, subagentes), o agente reporta a
  limitação em vez de substituir a ferramenta ou simular suporte. O único
  servidor MCP envolvido é o do CodeGraph, configurado pelo mecanismo oficial
  do host.
- A revisão independente (nos modos de escrita) depende de o app conseguir abrir
  um contexto de subagente separado e somente leitura; `BRAIN` e `ALINHAMENTO`
  não têm essa capacidade por contrato.
- Nomes de skills devem ser únicos entre as origens global e de projeto. O
  Codex não mescla skills homônimas: ambas aparecem no seletor e podem
  conflitar. Se já existir uma skill `workflows`, `codegraph` ou
  `evidence-first` instalada globalmente (por exemplo, pelo kit antigo), remova
  a antiga antes de usar; evite manter cópias antigas de mesmo nome em outras
  raízes.
- O BRAIN é contrato comportamental: a permanência da conversa e a ausência de
  escrita não configuram sandbox nem permissões. Em retomada ou compactação, a
  destinação só é preservada se o aplicativo preservar o contexto — nenhuma
  regra de texto recupera contexto perdido. A individualidade do `BRAIN` também
  é comportamental: tecnicamente o host ainda pode criar subagentes; a regra é
  de conduta, não de bloqueio.
- CodeGraph neste repositório: `codegraph 1.6.0` não indexa `.ps1`, `.ahk` nem
  `.md` (o índice local tem 2 arquivos YAML e 0 símbolos). O MCP está
  configurado e funcional; a exploração estrutural de um repositório PowerShell
  continua pelas ferramentas normais.
- O `Ctrl+CapsLock+V` cola somente o caminho absoluto do `.md` como texto puro:
  não existe anexo e nada é enviado; quem interpreta o caminho (ler o arquivo
  quando fizer sentido) é o aplicativo de destino. No **Codex App** a verificação
  manual segue pendente nesta máquina — o `codex exec` instalado falha com
  `400 The 'gpt-6-luna' model is not supported when using Codex with a ChatGPT
  account` (`~/.codex/config.toml`), limitação local de modelo/conta, não deste
  repositório.
- A distribuição global pode estar defasada em relação a este repositório até
  rodar `scripts\sync-delivery.ps1` (ou a migração global `scripts\install.ps1`);
  o host que consome a distribuição validada depende desse passo. A
  sincronização roda depois do commit: mudanças não commitadas não entram na
  distribuição.

## Licença

MIT — Copyright (c) 2026 Matheus. Conteúdo adaptado do repositório
`codex-workflows-prompt-pad` (mesma licença).
