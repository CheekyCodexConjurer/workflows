# workflows

Pacote enxuto de workflows, skills e permissões de comportamento para usar no
**Codex App** e no **OpenCode**, exclusivamente com os subagentes nativos de
cada aplicativo. Sem MCP, sem daemon, sem bridge, sem instalador.

Adaptado do repositório `codex-workflows-prompt-pad` (MIT): o que era útil foi
extraído e reescrito; o acoplamento com a origem foi removido. Este repositório
funciona sozinho.

## Subagentes

Use subagentes nativos livremente quando ajudarem a concluir a tarefa mais
rápido, dividir contexto ou melhorar a qualidade. Use quantos forem úteis, para
leitura ou escrita, respeitando as permissões do modo ativo. Paralelize
trabalho independente, evite edições conflitantes e mantenha a comunicação de
delegação compacta. Não é necessária autorização nem justificativa especial
para delegar.

## O que tem dentro

```text
.
├── AGENTS.md                     regras curtas do projeto (lidas pelos dois apps)
├── README.md
├── LICENSE
└── .agents/skills/
    ├── workflows/
    │   ├── SKILL.md              política única dos modos $workflows
    │   ├── agents/openai.yaml    metadados opcionais de UI do Codex App
    │   └── references/
    │       ├── modes.md          notas de operação por modo
    │       ├── delegation.md     guia prático de subagentes e checklist
    │       ├── review.md         validação, revisão independente, reparo e commit
    │       ├── commit.md         gate de commit e modo COMMIT
    │       └── research.md       RESEARCH.DEEP
    └── evidence-first/
        └── SKILL.md              verificação de fatos antes de afirmar ou agir
```

Regra de manutenção: `SKILL.md` é a única fonte do contrato; cada referência
cobre só o que a linha do modo não cobre; o `AGENTS.md` apenas resume a
política essencial e aponta para a skill, sem duplicar o contrato.

## Instalação

Não há instalador nem script. Os dois aplicativos leem skills de
`.agents/skills/<nome>/SKILL.md` e regras de `AGENTS.md`.

### Neste repositório (já funciona)

Trabalhando em `E:\Repositories\workflows` ou em subpastas, o Codex App e o
OpenCode descobrem `.agents/skills/` e o `AGENTS.md` da raiz automaticamente.
Não é preciso instalar nada.

### Global (opcional, não executado aqui)

Skills para todos os projetos — os dois apps leem o mesmo diretório global
`~/.agents/skills` (Codex: `$HOME/.agents/skills`; OpenCode: `~/.agents/skills`
ou `~/.config/opencode/skills`):

```powershell
New-Item -ItemType Directory -Force -Path "$HOME\.agents\skills" | Out-Null
Copy-Item -Recurse .agents\skills\workflows      "$HOME\.agents\skills\"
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
  arquivos, sem testes/builds, sem Git, sem metadados ou estado local; inspeção
  do repositório só quando a resposta depender materialmente dele.
- Um modo explícito permanece ativo até seu gate de conclusão, cancelamento ou
  substituição explícita; nunca troque de modo automaticamente.
- Preserve mudanças existentes; sem reset, pull, merge, push, publicação ou ação
  destrutiva sem pedido explícito.
- Use subagentes nativos livremente quando ajudarem a terminar mais rápido e com
  qualidade — ler, pesquisar, implementar, testar e revisar. Decida sozinho se,
  quantos e o quê; sem autorização ou justificativa especial. As permissões vêm
  do modo ativo (no-write = somente leitura) e dois agentes nunca devem editar
  os mesmos arquivos sem coordenação.
- Entrega de código exige validação determinística e revisão independente por um
  revisor não-autor; a checklist de andamento fica com o agente principal e só
  marca `✓` com evidência.
- Saída compacta em pt-BR; quando ação for o próximo passo, recomende o modo
  explícito exato.
```

## Como usar

Digite o prefixo e o modo; o texto seguinte é o contexto da tarefa. Sem
prefixo, vigora `ALINHAMENTO` (somente leitura).

```text
$workflows mode=PLAN.AUTO          planejar a próxima rota
$workflows mode=PLAN               plano com evidência
$workflows mode=P.DEEP             grafo de fases + mapa de alegações
$workflows mode=RESEARCH.DEEP topic: ...
$workflows mode=IMPL.AUTO          entrega ponta a ponta com commit local
$workflows mode=IMPL               implementação escopada
$workflows mode=IMPL.PHASE         implementação por fases
$workflows mode=DELIVER.AUTO       alias de IMPL.AUTO
$workflows mode=REVIEW             revisão sem escrita
$workflows mode=COMMIT             organização git-only
$workflows mode=BUG.INV            investigação sem edição
$workflows mode=BUG.FIX            correção com regressão validada
$workflows mode=DEBUG              gate funcional + gate limpo
$workflows mode=REWORK             roteiro de reengenharia
$workflows mode=R.A.F.V            lote de reparo revalidado (manual)
$workflows mode=TN.SKILL           auditoria de qualidade
$workflows mode=CONSULT            prompt para consultoria externa
```

A matriz completa (capacidades, permissão de mudança e gate de conclusão de
cada modo) está em `.agents/skills/workflows/SKILL.md`.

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

Checagens executadas: metadados das skills, existência das referências
citadas, ausência de MCP ou provedor específico, permissões read/write
limitadas pelo modo, paralelismo de escrita permitido sem conflito, ausência
de número fixo de agentes e de autorização extra para delegar, revisão
independente final preservada e links entre arquivos. Descoberta offline
confirmada nos dois apps (OpenCode `opencode debug skill`; Codex CLI
`codex debug prompt-input`); nenhuma sessão real com modelo foi executada.

## Limitações

- Sem MCP, sem daemon, sem bridge: se o aplicativo não expuser uma capacidade
  nativa necessária (por exemplo, subagentes), o agente reporta a limitação em
  vez de substituir a ferramenta ou simular suporte.
- A revisão independente depende de o app conseguir abrir um contexto de
  subagente separado e somente leitura.
- Nomes de skills devem ser únicos entre as origens global e de projeto. O
  Codex não mescla skills homônimas: ambas aparecem no seletor e podem
  conflitar. Se já existir uma skill `workflows` ou `evidence-first` instalada
  globalmente (por exemplo, pelo kit antigo), remova a antiga antes de usar.

## Licença

MIT — Copyright (c) 2026 Matheus. Conteúdo adaptado do repositório
`codex-workflows-prompt-pad` (mesma licença).
