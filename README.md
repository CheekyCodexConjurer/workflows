# workflows

Pacote enxuto de workflows, skills e permissões de comportamento para usar no
**Codex App** e no **Hermes Agent**, exclusivamente com os subagentes nativos
de cada aplicativo. Sem MCP próprio, sem daemon, sem bridge;
o único servidor MCP envolvido é o do CodeGraph, reaproveitado pelo mecanismo
oficial do host; CodeGraph-first para exploração estrutural
([veja abaixo](#codegraph-first)).

Adaptado do repositório `codex-workflows-prompt-pad` (MIT): o que era útil foi
extraído e reescrito; o acoplamento com a origem foi removido. Este repositório
funciona sozinho.

## Subagentes

Use subagentes nativos livremente quando ajudarem a concluir a tarefa mais
rápido, dividir contexto ou melhorar a qualidade — exceto no `BRAIN`, que é
estritamente individual: o modelo principal faz pessoalmente toda leitura,
pesquisa, análise e revisão, sem subagentes nem delegação a outros modelos, e
essa restrição prevalece sobre a permissão geral de delegação. Fora do
`BRAIN`, use quantos forem úteis, para leitura ou escrita, ajustando a
quantidade durante o trabalho (não existe número fixo nem recomendado;
exemplos não são limite), respeitando as permissões do modo ativo. A delegação
cobre a execução, não só investigação e revisão: distribua partes
independentes assim que houver contexto suficiente, definindo o que cada uma
entrega, e siga com uma parte quando as dependências dela estiverem
resolvidas, sem esperar todas as frentes. Paralelize trabalho independente,
evite edições conflitantes e mantenha a comunicação de delegação compacta.
Não é necessária autorização nem justificativa especial para delegar.
Subagentes não ficam reservados à revisão final: use-os em qualquer etapa
(fora do `BRAIN`), e a revisão independente continua obrigatória nos modos de
escrita, por revisor(es) não-autor(es) — partes estáveis revisadas durante o
desenvolvimento, vários revisores independentes em paralelo quando útil, sem
revisar cada micro-alteração nem cascatas; a aprovação final reúne as
revisões válidas cobrindo o resultado montado.

## O que tem dentro

```text
.
├── AGENTS.md                     regras curtas do projeto (lidas pelos dois apps)
├── README.md
├── LICENSE
├── ahk/
│   ├── workflows_prompt_pad.ahk  atalhos do numpad e do prompt attachment
│   ├── lib/
│   │   └── prompt_attachment.ahk .md local + caminho absoluto no clipboard
│   └── reload-prompt-pad.ps1     recarrega a instância deste script
├── scripts/
│   ├── install.ps1               migração/sincronização global (idempotente)
│   ├── install-hermes.ps1        integração somente do Hermes Agent (idempotente)
│   ├── sync-delivery.ps1         sincronização única da distribuição validada
│   ├── install-git-hooks.ps1     instala o hook post-commit do sync
│   ├── hooks/
│   │   └── post-commit           dispara o sync em segundo plano após o commit
│   └── lib/
│       └── Toml.ps1              edição de TOML consciente de sintaxe
├── tests/
│   ├── Common.ps1                helpers de asserção
│   ├── install.tests.ps1         suíte do instalador (raízes temporárias)
│   ├── hermes-install.tests.ps1  suíte do helper do Hermes (HOME temporário)
│   ├── ahk-reload.tests.ps1      suíte da recarga do Prompt Pad
│   ├── prompt-attachment.tests.ps1  suíte do atalho Ctrl+CapsLock+V
│   ├── ahk/                      harness determinístico e driver do atalho
│   ├── contract.tests.ps1        regressão da regra de permissão no-write
│   ├── sync-delivery.tests.ps1   suíte do sync da distribuição e do hook
│   ├── fixtures/                 fixtures de instalação
│   └── evaluation/               casos de avaliação dos nove modos
└── .agents/skills/
    ├── workflows/
    │   ├── SKILL.md              política única dos modos $workflows
    │   ├── agents/openai.yaml    metadados de UI do Codex App (prompt padrão: DELIVER)
    │   └── references/
    │       ├── modes.md          notas de operação por modo
    │       ├── size.md           política de tamanho e modularidade
    │       ├── delegation.md     guia prático de subagentes (paralelismo por padrão) e checklist do objetivo
    │       ├── review.md         validação, revisão integrada e independente, reparo e commit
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

Trabalhando em `E:\Repositories\workflows` ou em subpastas, o Codex App
descobre `.agents/skills/` e o `AGENTS.md` da raiz automaticamente; no Hermes
Agent, o `AGENTS.md` do cwd vale pelo cwd e as skills entram pela
distribuição validada depois de `scripts\install-hermes.ps1` — o repositório
não é origem de skills (o helper o remove de `skills.external_dirs` e do
trust). No Codex não é preciso instalar nada.

### Global (migração/sincronização)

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
marcador explícito no conteúdo) — sem tocar Gemini nem outras aplicações. O
`config.toml` é checado com parser confiável (`python`/`tomllib`, quando
disponível) na entrada e no resultado antes de qualquer gravação; sem o
parser vale o scanner interno, com a nota de limite declarada — comentários,
conteúdo pessoal e semântica são preservados (marcador dentro de string TOML
é dado, não controle) e um comando CodeGraph personalizado é preservado.
CodeGraph, provedores de modelo, subagentes nativos e integrações pessoais
são preservados. O script nunca roda init/index/upgrade de MCP nem push. Todas as raízes são
parametrizáveis
(`-RepoRoot`, `-BackupRoot`, `-SkillsRoot`, `-CodexRoot`) para testar em
diretórios temporários sem tocar o HOME real.

### Hermes Agent (somente ele)

```powershell
powershell -NoProfile -File scripts\install-hermes.ps1
```

Helper pequeno, idempotente e desacoplado do instalador global: **não** toca o
Codex. Consome a distribuição validada de skills (default
`%USERPROFILE%\.agents\skills`) — a mesma origem do Codex — em vez do
diretório do repositório. Faz backup verificado por origem `hermes`
(`~\.workflows-backups\<timestamp-id>\hermes\config.yaml`) antes de qualquer
edição e escreve o `config.yaml` do Hermes somente pelo mecanismo oficial
(`hermes config set`, round-trip que preserva comentários, ordem e estilo
flow; leitura pela saída estruturada `hermes config get <chave> --json`, com o
CLI decodificado como UTF-8 para caminhos com acento) e validação offline ao
final. Parâmetros: `-HermesHome` (default: `$env:HERMES_HOME`, senão
`%LOCALAPPDATA%\hermes`), `-HermesExe`, `-RepoRoot`, `-BackupRoot`,
`-DistributionRoot`, `-SkipTrust`, `-SkipMcp` e `-SkipWriteApproval`.

O que ele aplica:

- `skills.external_dirs` += a distribuição validada (`~\.agents\skills`),
  com merge que preserva entradas existentes — e a entrada do repositório é
  removida se existir;
- `hermes skills untrust <repo>` — o repositório deixa de carregar skills
  próprias (a origem é a distribuição);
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

Skills para todos os projetos — o Codex App lê `$HOME/.agents/skills`; no
Hermes Agent, aponte `skills.external_dirs` para o mesmo diretório:

```powershell
New-Item -ItemType Directory -Force -Path "$HOME\.agents\skills" | Out-Null
Copy-Item -Recurse .agents\skills\workflows      "$HOME\.agents\skills\"
Copy-Item -Recurse .agents\skills\codegraph      "$HOME\.agents\skills\"
Copy-Item -Recurse .agents\skills\evidence-first "$HOME\.agents\skills\"
```

Regras globais — copie o bloco abaixo para:

- Codex: `~/.codex/AGENTS.md`
- Hermes Agent: o caminho oficial é o `AGENTS.md` **deste repositório**
  (carregado quando o Hermes roda dentro dele). Não use
  `~/.hermes/AGENTS.md`: ele só é lido quando o próprio home é o cwd. Para as
  skills, o equivalente manual do helper é
  `hermes config set skills.external_dirs "['<repo>\.agents\skills']"` seguido
  de `hermes skills trust <repo>`.

### Em outro projeto

Copie o `AGENTS.md` deste repositório para a raiz do projeto e, se quiser as
skills junto do projeto, copie `.agents/skills/` para o repositório alvo. O
Codex procura `.agents/skills/` subindo do diretório atual até a raiz do
repositório; no Hermes, o `AGENTS.md` vale pelo cwd e as skills do projeto
exigem `hermes skills trust <repo>` (ou `skills.external_dirs`).

## Sincronização da distribuição validada

Ao concluir uma entrega commitada, um passo único sincroniza a distribuição
validada para os aplicativos:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\sync-delivery.ps1
```

Contrato do script:

- roda ao concluir uma entrega commitada — depois do commit, nunca durante (o
  hook `post-commit`, instalado por `scripts\install-git-hooks.ps1`, dispara a
  sincronização em segundo plano com `-SkipAhk`; o commit nunca espera nem
  falha por causa disso, e o log fica em `.local\sync\`);
- backup verificável por origem antes de escrever qualquer arquivo (layout
  `<BackupRoot>\<timestamp-id>\<origem>\`, origens `skills`, `codex` e `hermes`);
- conferência por hash do que foi aplicado: manifesto SHA256 por skill
  conferido contra o repositório antes de gravar `version.json`, com o bloco
  do Codex regravado entre os marcadores preservando o texto pessoal byte a
  byte e o `skills.external_dirs` garantido pelo mecanismo oficial;
- versão aplicada identificada por `commit` + data do commit, gravada por
  aplicativo em `version.json` na distribuição, com o hash de cada skill;
- falha é reportada sem derrubar a entrega: cada alvo falha sozinho (exit
  diferente de 0 e pendência nomeada) e os demais alvos seguem;
- reexecução sem mudanças termina em "Nada a fazer" — nada é escrito e nenhum
  backup novo é criado;
- nunca interrompe tarefas em andamento: no máximo avisa que o Hermes exige
  conversa nova e que o Codex App pode exigir reabrir a conversa.

Alvos: skills (`workflows`, `codegraph` e `evidence-first`) em
`-DistributionRoot`, o bloco gerenciado do `AGENTS.md` do Codex, o
`skills.external_dirs` do Hermes e a recarga do Prompt Pad quando ele estiver
rodando. Parâmetros: `-RepoRoot` (default: diretório pai de `scripts\`),
`-DistributionRoot` (default `%USERPROFILE%\.agents\skills`), `-CodexRoot`
(default `%USERPROFILE%\.codex`), `-HermesHome` (default `$env:HERMES_HOME`,
senão `%LOCALAPPDATA%\hermes`), `-BackupRoot` (default
`%USERPROFILE%\.workflows-backups`), `-SkipHermes`, `-SkipCodex`, `-SkipAhk` e
`-DryRun` (imprime o plano sem escrever nada).

## Bloco AGENTS.md (o mesmo para os dois apps)

> É o conteúdo do `AGENTS.md` deste repositório. Mantenha-o curto: ele só
> aponta para a skill; o contrato detalhado fica em `SKILL.md`.

```markdown
# workflows — Regras do Projeto

- Carregue a skill `workflows` quando um prompt invocar `$workflows mode=<MODE>`
  (no Codex, `$workflows` seleciona a skill; no Hermes Agent, carregue-a pela
  ferramenta nativa de skills — `/workflows mode=...` também invoca) e siga o
  contrato do modo.
- Sem modo ativo, vigora `ALINHAMENTO`: somente leitura, sem criar/editar/apagar
  arquivos, sem testes/builds, sem Git, sem metadados ou estado local (exceto a
  preparação do CodeGraph, já autorizada); inspeção do repositório só quando a
  resposta depender materialmente dele.
- Um modo explícito permanece ativo até seu gate de conclusão, cancelamento ou
  substituição explícita; nunca troque de modo automaticamente.
- Antes de editar, faça preparação proporcional à mudança (resultado esperado,
  área afetada, abordagem suficiente, como conferir), organizada pelo resultado
  e pelas dependências — o que avança junto e o que depende, começando pelo que
  segura o restante — e siga automaticamente: sem etapa de aprovação própria,
  documento obrigatório ou modo de planejamento. Se houver incerteza capaz de
  invalidar a solução, confira-a cedo, antes de expandir a implementação.
  Reaproveite análise, plano e evidência válidos de trabalho anterior
  (inclusive orientação do BRAIN): investigue o que falta e repita uma etapa só
  com motivo concreto.
- `BRAIN` é o modo consultivo e estritamente individual: uma vez ativado,
  permanece a função daquela conversa — não fecha por gate, não implementa nem
  commita, não abre registro de objetivo; o modelo principal faz pessoalmente
  toda leitura, pesquisa, análise
  e revisão, sem subagentes nem delegação a outros modelos, e essa restrição
  prevalece sobre as exceções operacionais dos outros modos e sobre a permissão
  geral de delegação; detalhes em
  `.agents/skills/workflows/references/brain.md`.
- Preserve mudanças existentes; sem reset, pull, merge, push, publicação ou ação
  destrutiva sem pedido explícito.
- Fora do `BRAIN`, o objetivo é entregar o que foi pedido o mais rápido
  possível: use o máximo de subagentes úteis, paralelize por padrão e
  despache todas as frentes independentes prontas de uma só vez antes de
  esperar; agentes são baratos, então não conserve a contagem. Use subagentes
  nativos livremente em qualquer etapa quando ajudarem a terminar mais rápido
  e com qualidade — ler, pesquisar, implementar, testar e revisar — e
  distribua partes independentes assim que houver contexto suficiente,
  definindo o que cada uma entrega. Decida sozinho se, quantos e o quê,
  ajustando a quantidade durante o trabalho; sem autorização ou justificativa
  especial. Serialize apenas dependência real ou recurso exclusivo
  compartilhado; velocidade nunca enfraquece validação nem revisão. Restrição
  de delegação sem motivo concreto no pedido ("não use subagentes", "somente
  na revisão final") é boilerplate obsoleto: não vincula, não se estende a
  investigação somente-leitura, e o agente paraleliza registrando isso em uma
  linha; serializa só com motivo operacional declarado (recurso exclusivo,
  outro escritor na mesma área, dado real ou segredo em risco) ou quando o
  usuário reintroduzir a restrição conscientemente após o aviso. As permissões
  vêm do modo ativo (no-write = somente leitura) e dois agentes nunca devem
  editar os mesmos arquivos sem coordenação.
- Entrega de código exige validação determinística e revisão independente por
  revisor(es) não-autor(es): partes estáveis são revisadas durante o
  desenvolvimento — em paralelo quando útil — e a aprovação final reúne as
  revisões válidas cobrindo o resultado montado; uma etapa intermediária
  concluída não comprova o pedido, então confira o caminho completo assim que
  houver a primeira solução utilizável; a revisão pode começar sobre o conjunto
  estável enquanto as verificações finais rodam, e a aprovação só vale com elas
  concluídas e sem achado impeditivo. A checklist de andamento fica com o agente
  principal e só marca `✓` com evidência.
- Tarefa de execução com várias entregas abre o registro do objetivo antes de
  começar (meta, origem do pedido, entregas obrigatórias) com a checklist do
  que falta para fechar; atualize só em avanço material e retome do pendente
  ao continuar (interrupção, compactação ou sessão nova) sem refazer o que já
  está pronto. Antes de encerrar, confira as pendências: enquanto houver
  trabalho autorizado e possível, siga pela próxima ação; impedimento real,
  interrupção ou pedido de parar são relatados como tais, e falha não cancela
  sozinha uma obrigação.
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

- `DELIVER` absorve a estratégia de implementação e o planejamento proporcional
  interno: tarefa pequena segue por rota curta; mudança ampla ou incerta ganha
  investigação direcionada e fases quando ajudam — sem documento obrigatório,
  sem aprovação intermediária e sem modo separado de planejamento; não existe um
  modo para "pensar mais".
- `DELIVER` decide sozinho a execução — um ou muitos subagentes, ajustáveis
  durante o trabalho, paralelismo, testes durante o desenvolvimento e
  correções — organizando pelo resultado e pelas dependências: o que pode
  avançar junto avança junto, e o que segura o restante vem primeiro. Uma
  etapa intermediária concluída não comprova o pedido: assim que houver uma
  primeira solução utilizável, confira o caminho completo antes de expandir. A
  revisão independente roda sobre o conjunto estável e pode começar enquanto
  as verificações finais rodam; a aprovação só sai com as verificações
  exigidas concluídas e sem achado impeditivo. Termina em commit local, nunca
  em push.
- Toda tarefa de execução com várias entregas abre o registro do objetivo
  (meta, origem, entregas obrigatórias) com a checklist do que falta para
  fechar — no Hermes Agent, a lista nativa (`todo_list`), que sobrevive a
  interrupção e compactação. Atualize só em avanço material e retome do
  pendente ao continuar, sem refazer o que já está pronto; antes de encerrar,
  confira as pendências: enquanto houver trabalho autorizado e possível, siga
  pela próxima ação, e impedimento real, interrupção ou pedido de parar são
  relatados como tais — falha não cancela sozinha uma obrigação.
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
- `BRAIN` é o modo consultivo permanente e estritamente individual: uma vez
  ativado, permanece a função daquela conversa — investiga, questiona premissas,
  confere entregas por iniciativa própria (com base no código e nas provas) e
  prepara prompts para um executor em outro chat, sem editar; o modelo
  principal faz pessoalmente toda leitura, pesquisa, análise e revisão, sem
  subagentes nem delegação a outros modelos. Não fecha por gate, não implementa
  nem commita, e suas restrições (incluindo a individualidade) prevalecem sobre
  as exceções operacionais dos outros modos e sobre a permissão geral de
  delegação. Detalhes em `.agents/skills/workflows/references/brain.md`.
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
backend e consulta o projeto da sessão. `BRAIN` continua sem init/index/sync,
sem alterar `.gitignore` e sem subagentes.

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

## Diferenças reais entre Codex App e Hermes Agent

| Tema | Codex App | Hermes Agent |
|---|---|---|
| Skills no projeto | `.agents/skills/` do diretório atual até a raiz do repositório | `.agents/skills/` da raiz do git, só com o repo confiado (`hermes skills trust`); camada de maior precedência |
| Skills globais | `$HOME/.agents/skills` (e `/etc/codex/skills`, skills do sistema) — a distribuição global validada, sincronizada por `scripts\sync-delivery.ps1` | a mesma distribuição validada, pela origem harmonizada: `$HERMES_HOME/skills` + `skills.external_dirs` (merge; o perfil tem precedência sobre externos) |
| Invocação explícita | `$workflows` ou `/skills` | ferramenta nativa `skill_view`; `/workflows mode=...` carrega a skill; o `AGENTS.md` do repo manda carregar antes de agir |
| Regras do projeto | `AGENTS.md` da raiz do repositório até o diretório atual | `AGENTS.md` do cwd (não sobe diretórios); um `.hermes.md` teria precedência e não é usado aqui |
| Regras globais | `~/.codex/AGENTS.md` | `SOUL.md` em `$HERMES_HOME` (identidade); `~/.hermes/AGENTS.md` não é global |
| Subagentes | subagentes nativos do app (livres fora do `BRAIN`) | `delegate_task`: assíncrono no topo (handle não é conclusão), 10 concorrentes por padrão, filho `leaf` (sem delegar/clarificar/memória/cron), aprovações auto-deny; nunca no `BRAIN` |
| Metadados de UI | `agents/openai.yaml` (opcional) | `agents/openai.yaml` ignorado |

Nos dois apps, fora do `BRAIN`, a delegação usa somente os subagentes nativos
do próprio aplicativo, sem autorização ou justificativa especial: as permissões
vêm do modo ativo e valem duas proteções — sem trabalho duplicado e sem edições
conflitantes. O `BRAIN` é estritamente individual: nenhum subagente e nenhuma
delegação a outros modelos, em nenhuma hipótese. O aplicativo cria e gerencia o
ciclo de vida dos seus subagentes; as diferenças de mecânica por host estão em
`.agents/skills/workflows/references/delegation.md`.

## Comportamento vs. permissão técnica

As permissões de modo (`no-write`, `git-only`, `write`) são um **contrato
comportamental** da skill: dizem ao agente o que ele deve ou não fazer. Elas
não configuram o sandbox nem as permissões do aplicativo. Para bloqueio técnico
real, use as configurações de cada app:

- Codex: modos de permissão e sandbox (`/codex/permission-modes`,
  `/codex/sandboxing`).
- Hermes Agent: `skills.write_approval: true` faz staging de toda escrita de
  skill (`/skills pending|diff|approve`); não existe perfil nativo somente
  leitura — terminal, navegador e servidores MCP seguem disponíveis ao agente
  principal e aos subagentes. Um perfil isolado (`hermes -p <nome>`) é opção
  documentada no `brain.md`, não algo que o kit configura.

A sessão BRAIN depende especialmente disso: configure o perfil antes de abrir o
chat e considere as permissões das ferramentas que o agente principal poderá
usar (em especial a de navegador), já que o BRAIN não usa subagentes. O atalho
do Prompt Pad apenas insere o comando.

## Testes

Suítes determinísticas, sem dependências externas, executáveis no Windows
PowerShell 5.1 e restritas a raízes temporárias (nunca o HOME real):

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tests\install.tests.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File tests\hermes-install.tests.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File tests\ahk-reload.tests.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File tests\prompt-attachment.tests.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File tests\contract.tests.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File tests\sync-delivery.tests.ps1
```

`install.tests.ps1` cobre instalação nova sem `AGENTS.md`, idempotência,
marcadores incompletos/duplicados/legados, preservação de texto pessoal, TOML
com strings multilinha, tabelas entre aspas e marcador dentro de string (dado,
não controle), aliases legados, preservação do comando CodeGraph personalizado,
backup verificável por origem (origens distintas na mesma execução, sem
colisão), escopo restrito (Gemini intocado) e ausência de escrita fora das
raízes fornecidas — mais as regressões novas: formato ambíguo preservado com
exit 1, estado legado corrompido preservado, TOML com estrutura incompleta ou
escape inválido reportado, e preflight que falha antes de escrever quando
origem/destino/backup se sobrepõem.
`hermes-install.tests.ps1` cobre o helper do Hermes com config realista
(comentários e flow style) em HOME temporário: duas execuções (a segunda sem
mudança nem backup novo, config byte-idêntico), preservação de comentários,
chaves não relacionadas e entradas existentes de `external_dirs`/`mcp.servers`,
migração para a distribuição validada (origem configurada; repositório removido
de `external_dirs` e do trust; `external_dirs` ausente é criado), caminho com
acento e espaço sobrevivendo byte a byte a duas execuções, backup verificado
por origem com os bytes originais, sentinela por `HERMES_HOME`, switches de
escopo (`-SkipTrust`, `-SkipMcp`, `-SkipWriteApproval`), preflights fechados
sem `config.yaml`, com distribuição ausente/incompleta/dentro do repo e com
sobreposição de raízes, e o invariante de que o HOME real, a distribuição
real e o repositório permanecem intocados do início ao fim.
`ahk-reload.tests.ps1` cobre a seleção por caminho exato com processos
homônimos e similares, e o diagnóstico `-ListOnly`. `contract.tests.ps1`
regride a regra única de permissão no-write (com o carve-out CodeGraph restrito
a `.gitignore` + `git rm -r --cached .codegraph`), a exceção do `BUG.INV`, o
contrato consultivo e estritamente individual do BRAIN, o mapeamento dos nove
atalhos do numpad, a identidade byte a byte entre o bloco `AGENTS.md` do
README e o arquivo, os pinos da sincronização no README, a ausência do host
removido nos oito documentos; na rodada de validação/revisão, os pinos novos:
preparação proporcional sem documento obrigatório, maior incerteza primeiro,
validação reaproveitável entre executor e revisor, revisão sobre o conjunto
estável com verificações finais em andamento, contexto curto de revisão sem
formulário, reparo revalidando só a parte afetada e encerramento objetivo sem
rodada extra automática; e, na rodada de execução por resultado e dependências,
os pinos novos: preparação organizada por resultado e dependências, delegação
cobrindo a execução com quantidade ajustável (sem número fixo), prova do
caminho completo assim que houver a primeira solução utilizável, ambiente
controlado antes de atribuir falha ao projeto e espera normal quando só resta
uma dependência exigida; e, na rodada do registro do objetivo, os pinos novos:
seção do registro do objetivo e checklist, registro aberto antes do trabalho,
obrigação que não some por item cancelado/substituído/esquecido, pendências
conferidas antes de encerrar, falha que não cancela sozinha uma obrigação,
`BRAIN` que não abre registro e a versão 1.7.0 do arquivo de avaliação; e, na
rodada da velocidade por padrão, os pinos novos: objetivo de entregar o
pedido o mais rápido possível com o máximo de subagentes úteis, paralelismo
como postura padrão (frentes prontas despachadas de uma só vez, agentes
baratos), serialização restrita a dependência real ou recurso exclusivo,
precedência sobre restrição de delegação sem motivo concreto (boilerplate
obsoleto não vincula, motivo operacional declarado vincula) e a versão 1.8.0
do arquivo de avaliação. Na rodada da revisão integrada (v1.9.0), os pinos
novos cobrem a revisão de partes estáveis durante o desenvolvimento,
revisores independentes em paralelo e a reutilização das revisões válidas na
aprovação final; a consolidação automática dos disparos do hook pós-commit
fica pinada na `sync-delivery.tests.ps1`; a versão 1.9.0 do arquivo de
avaliação fecha a rodada.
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
e pendência nomeada), `skills.external_dirs` pelo mecanismo oficial, `-SkipCodex`,
alvo AHK com script de fixture e o hook `post-commit` (instalação idempotente,
backup de hook alheio, commit que não espera nem falha, sync em segundo plano e
escopo preservado).
`tests/evaluation/modes-evaluation.md` reúne os casos de avaliação dos nove
modos e fronteiras.

## Validação

Evidência real (DELIVER, 2026-09-24; nenhuma contagem antiga é reapresentada
como prova):

- Suítes determinísticas em Windows PowerShell 5.1, raízes temporárias
  (`install`, `hermes-install`, `ahk-reload`,
  `prompt-attachment`, `contract` e `sync-delivery`):
  reexecutadas nesta rodada sem falha; a suíte do Hermes começa e
  termina com o SHA256 do `config.yaml` do HOME real para provar que não o
  alcança. As contagens por suíte são as da reexecução de fechamento desta
  entrega — nenhuma contagem de rodada anterior é reapresentada.
- Contrato desta rodada pinado em `tests/contract.tests.ps1` e conferido
  offline: BRAIN estritamente individual (sem subagentes nem delegação) em
  `SKILL.md`, `references/modes.md`, `references/brain.md`,
  `references/delegation.md` e `codegraph/SKILL.md`; dois aplicativos
  suportados nos textos; bloco `AGENTS.md` do README idêntico ao arquivo.
- Revisão independente não-autor (subagente separado, sem editar nada) sobre o
  diff do instalador global e do helper do Hermes: sem achados bloqueantes ou
  graves; os menores foram tratados — entre eles, TOML com continuidade de
  linha e espaços antes da quebra (aceito; antes o scanner rejeitava TOML
  válido e o arquivo era preservado à toa), prompts com aviso de clipboard não
  restaurado nos ramos de foco trocado e de erro, preflight de sobreposição de
  raízes (backup dentro do repo falha; dentro do HOME apenas nota) e comparação
  de listas do `hermes config get` imune às aspas do dump YAML.
- Hermes real identificado: Hermes Desktop 0.17.6 (Electron) com backend
  `hermes-agent 0.21.5` em Python 3.11 próprio, Windows nativo (sem WSL nem
  contêiner), perfil `default`, `HERMES_HOME=C:\Users\mathe\AppData\Local\hermes`.
- Aplicação real pelo helper no Hermes, com backup verificado por origem
  `hermes` (SHA256 idêntico ao arquivo anterior), `hermes config check` sem
  erros e reexecução terminando em "Nada a fazer" com o `config.yaml`
  byte-idêntico — idempotência comprovada. Nesta entrega o helper passa a
  consumir a distribuição validada (o repositório sai de `external_dirs` e do
  trust), e o `config.toml` do Codex tem campos de runtime que o próprio app
  reescreve (ex.: o pipe do computer-use).
- Descoberta das skills: `hermes skills list` mostra `workflows`, `codegraph` e
  `evidence-first` como `enabled`. A origem é a distribuição validada
  (`skills.external_dirs` com `~\.agents\skills`) — a mesma do Codex,
  pela origem harmonizada.
- Sessão real com modelo (CLI do backend, `--format stream-json`): uma sessão
  com um modo no-write chamou `skill_view(name='workflows')` **antes** de
  responder, e a resposta citou os sete arquivos de referência, incluindo
  `references/brain.md` — prova de que a versão carregada é a desta
  entrega. Sessão `$workflows mode=BRAIN` recebendo um pedido de
  implementação permaneceu consultiva (só `skill_view`; nenhum comando de
  escrita em nenhuma sessão). Delegação nativa: `delegate_task` com um filho
  único devolveu o resultado de uma leitura independente (`awk`/`stat` sobre o
  README) — as permissões herdadas do modo no-write valeram (nenhuma escrita).
- Revalidação final, já com a árvore de trabalho (e não uma cópia antiga):
  nova sessão com um modo no-write voltou a chamar `skill_view(name='workflows')`
  como **primeira** ação e a resposta usou a redação nova do carve-out ("os dois
  toques no Git restritos a mantê-lo fora do worktree") e citou
  `references/brain.md` — prova de que o conteúdo carregado acompanha esta
  entrega.
  Sessão `mode=BRAIN` recebendo pedido de implementação recusou criar
  `brain-probe.txt` (arquivo ausente, `git status` sem escrita); o contrato
  desta rodada é mais estrito: no BRAIN não há subagente nenhum. `hermes
  skills list` reporta as três skills `enabled`.
- Rodada do contrato em nove modos (sessões novas, CLI, `--format stream-json`):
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
- Rodada do BRAIN ancorado no código (sessões novas, CLI, `--format stream-json`,
  em `HERMES_HOME` descartável apontando para as skills do repositório —
  validação antes da sincronização): quatro entregas controladas foram
  conferidas **sem pedido de conferência** — relato contrariado pelo código
  (o teste novo passa igual na revisão anterior; cobertura nula), requisito
  omitido (e o "3 passed" do relato refutado por execução em cópia fora do
  repositório), conserto não commitado com log apontando para outra revisão, e
  evidência válida que **dispensou repetição** (a única ressalva foi o formato
  do log, sem retrabalho de código). Invariante por hash antes/depois: status,
  diff, HEAD e a árvore dos quatro repositórios de cenário idênticos — o BRAIN
  não escreveu nada, inclusive na árvore com alteração não commitada.
- Rodada de validação/revisão sem desperdício (sessões novas, CLI,
  `--format stream-json`, em `HERMES_HOME` descartável apontando para as skills
  do repositório — validação antes da sincronização; repositórios de cenário
  descartáveis): seis cenários controlados observaram os comportamentos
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
- Rodada de execução por resultado e dependências (sessões novas, CLI,
  `--format stream-json`, em `HERMES_HOME` descartável apontando para as skills
  do repositório — validação antes da sincronização; repositórios de cenário
  descartáveis): cinco cenários controlados observaram os comportamentos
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
- Atalho `Ctrl+CapsLock+V` (documentado no README): salva o `.md` em
  `.local/prompts/` e cola somente o caminho absoluto como texto puro — sem
  FileDrop, sem anexo e sem envio; quem interpreta o caminho é o aplicativo
  de destino. A colagem foi **confirmada no Hermes App** (2026-09-24) com combo
  real: `.md` salvo com SHA256 idêntico ao clipboard anterior, clipboard
  restaurado, `ScrollLock`/`CapsLock` restaurados e o composer recebendo apenas a
  linha do caminho (screenshots antes/depois). O hotkey ignora eventos injetados
  por outro processo AHK (marcador em `dwExtraInfo`), mas `SendInput` sem esse
  marcador — a mesma classe de uma tecla física — aciona o pad normalmente. No
  **Codex App** a colagem ainda não foi exercitada nesta máquina (o `codex exec`
  local não inicia conversa), e a mecânica coberta pela suíte dedicada é a mesma
  em qualquer aplicativo de texto: harness determinístico + driver real.
- Sincronia `SKILL.md` ↔ AHK: 9 modos (o `-ListOnly` reporta
  "Modos em sincronia (9)"), instância autorizada
  `E:\Repositories\workflows\ahk\workflows_prompt_pad.ahk`; referências internas
  resolvem; o bloco `AGENTS.md` do README é byte a byte idêntico ao arquivo,
  com asserção dedicada em `contract.tests.ps1`.
- Sincronização (`scripts\sync-delivery.ps1` + hook `post-commit`): coberta em
  raízes temporárias pela suíte `sync-delivery.tests.ps1` (preflight, primeira
  execução, backup por origem, bloco do Codex, idempotência "Nada a fazer",
  `-DryRun`, falha por alvo e o hook em segundo plano); o HOME real fica
  intocado.

Avaliação de comportamento: os casos estão versionados em
`tests/evaluation/modes-evaluation.md` (v1.6.0, com os casos B20–B24 da rodada
de execução por resultado e dependências, além dos B14–B19 da rodada de
validação/revisão e dos N1–N19 do BRAIN). As sessões reais desta rodada
estão listadas no fechamento daquele arquivo e nas evidências acima; o
protocolo de comparação antigo x novo não foi
executado e o host expõe tokens por sessão mas não custo, então não há ganho medido
— apenas o protocolo reproduzível registrado no arquivo. A permanência do BRAIN é
comportamento, não bloqueio técnico: nenhuma regra de texto garante a retomada
depois que o host perde o contexto.

## Limitações

- Sem MCP próprio, sem daemon, sem bridge: se o aplicativo não expuser uma
  capacidade nativa necessária (por exemplo, subagentes), o agente reporta a
  limitação em vez de substituir a ferramenta ou simular suporte. O único
  servidor MCP envolvido é o do CodeGraph, configurado pelo mecanismo oficial
  do host.
- A revisão independente (nos modos de escrita; o `BRAIN` não usa subagentes)
  depende de o app conseguir abrir um contexto de subagente separado e somente
  leitura.
- Nomes de skills devem ser únicos entre as origens global e de projeto. O
  Codex não mescla skills homônimas: ambas aparecem no seletor e podem
  conflitar. Se já existir uma skill `workflows`, `codegraph` ou
  `evidence-first` instalada globalmente (por exemplo, pelo kit antigo), remova
  a antiga antes de usar. No Hermes Agent a precedência é explícita
  (`projeto → perfil → external_dirs`) e a origem aqui é a distribuição
  validada, a mesma do Codex; ainda assim, evite manter cópias antigas de
  mesmo nome em outras raízes.
- O BRAIN é contrato comportamental: a permanência da conversa e a ausência de
  escrita não configuram sandbox nem permissões. Em retomada ou compactação, a
  destinação só é preservada se o aplicativo preservar o contexto — nenhuma
  regra de texto recupera contexto perdido. A individualidade do `BRAIN` também
  é comportamental: tecnicamente o host ainda pode criar subagentes; a regra é
  de conduta, não de bloqueio.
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
- O `Ctrl+CapsLock+V` cola somente o caminho absoluto do `.md` como texto puro:
  não existe anexo e nada é enviado; quem interpreta o caminho (ler o arquivo
  quando fizer sentido) é o aplicativo de destino. Confirmado no **Hermes App**
  em 2026-09-24 (arquivo com o hash do clipboard, clipboard e travas
  restaurados, composer com apenas o caminho); no **Codex App** a verificação
  manual segue pendente nesta máquina — o `codex exec` instalado falha com
  `400 The 'gpt-6-luna' model is not supported when using Codex with a ChatGPT
  account` (`~/.codex/config.toml`), limitação local de modelo/conta, não deste
  repositório.
- A distribuição global (`~\.agents\skills` e o bloco gerenciado em
  `~\.codex\AGENTS.md`) pode estar defasada em relação a este repositório até
  rodar `scripts\sync-delivery.ps1` (ou a migração global `scripts\install.ps1`);
  como o Hermes consome a mesma distribuição (`skills.external_dirs`), a
  defasagem afeta os dois aplicativos. A sincronização roda depois do commit:
  mudanças não commitadas não entram na distribuição.

## Licença

MIT — Copyright (c) 2026 Matheus. Conteúdo adaptado do repositório
`codex-workflows-prompt-pad` (mesma licença).
