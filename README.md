# workflows

Pacote leve de skills e orientações para conduzir tarefas em diferentes harnesses
(DeepSeek Harness, Codex App e Antigravity). É só texto: skills, referências curtas
e um bloco de regras no `AGENTS.md`. Não exige Node, PowerShell, plugin próprio,
hooks, servidor, configuração de projeto nem comandos `wf-*` para funcionar.

## O que tem dentro

```text
.
├── AGENTS.md                     bloco portável (WORKFLOWS_START/END) + manutenção local
├── README.md
├── LICENSE
├── ahk/                          atalhos pessoais (independentes do pacote)
│   ├── workflows_prompt_pad.ahk  numpad injeta o comando do modo
│   ├── lib/prompt_attachment.ahk .md local + caminho absoluto no clipboard
│   └── reload-prompt-pad.ps1     recarrega a instância deste script
└── .agents/skills/
    ├── workflows/
    │   ├── SKILL.md              entrada: modos e regras do contrato
    │   ├── agents/openai.yaml    metadados de UI do Codex App (opcional)
    │   └── references/           leitura sob demanda
    │       ├── modes.md          permissões e operação de cada modo
    │       ├── delegation.md     frentes, papéis e espera nativa
    │       ├── verification.md   prova, revisão, tamanho e commit
    │       ├── communication.md  comunicação com o usuário, conferência da entrega,
    │       │                     lista de tarefas e retomada
    │       └── research.md       RESEARCH.DEEP, fontes e limites
    ├── codegraph/SKILL.md        exploração estrutural CodeGraph-first
    └── evidence-first/SKILL.md   verificação de fatos antes de afirmar ou agir
```

Cada regra tem uma fonte principal: o `SKILL.md` traz a tabela de modos e as
regras essenciais; as referências detalham um assunto cada. Nada obriga a ler o
pacote inteiro antes de começar.

O `AGENTS.md` tem duas partes. A primeira é o bloco portável, delimitado por
`<!-- WORKFLOWS_START -->` e `<!-- WORKFLOWS_END -->`: é o que se distribui, tanto
para outros repositórios quanto para o `AGENTS.md` global dos harnesses. A segunda é
a seção de manutenção, que fica apenas neste repositório e orienta quem edita as
próprias skills e instruções; ela não acompanha a distribuição.

## Como usar

Você escolhe a intenção pelo modo; o agente escolhe a profundidade e a estratégia.
O texto depois do comando é o contexto da tarefa. Sem modo explícito vale
`BRAIN`, o modo consultivo: conversa, investiga, confere o que já existe e
pergunta apenas a decisão importante, sem alterar nada. Implementar exige modo
explícito.

```text
$workflows mode=RESEARCH.DEEP     pesquisa profunda
$workflows mode=DELIVER           entrega completa ponta a ponta
$workflows mode=REVIEW            revisão sem escrita
$workflows mode=COMMIT            organiza a worktree em commits locais
$workflows mode=BUG.INV           investigação de bug sem edição
$workflows mode=BUG.FIX           correção de bug + regressão
$workflows mode=DEBUG             investigação + correção
$workflows mode=AUDIT.FIX         auditoria ampla + correção
$workflows mode=BRAIN             conversa consultiva (padrão sem modo; não implementa)
```

`DELIVER` é o único modo geral de implementação e termina em commit local, nunca em
push. `REVIEW` e `BUG.INV` são somente leitura, `AUDIT.FIX` só por invocação
explícita e `COMMIT` mexe apenas no Git. `BRAIN` é o modo consultivo padrão,
individual, e uma escolha explícita de outro modo o substitui sem cancelamento
separado; `ALINHAMENTO` não existe mais, foi incorporado ao `BRAIN`. A matriz
completa está no `SKILL.md`.

## Instalação

Instalar é copiar texto; não há script.

1. **Skills** — copie as três pastas de `.agents/skills/` para a raiz de skills do
   harness: `%USERPROFILE%\.agents\skills` (Codex App) e `%USERPROFILE%\.dsh\skills`
   ou `$env:DSH_HOME\skills` (DeepSeek Harness). Não deixe uma cópia antiga de mesmo
   nome em outra raiz: skills homônimas não são mescladas e podem conflitar.
2. **Regras** — copie apenas o conteúdo que está entre
   `<!-- WORKFLOWS_START -->` e `<!-- WORKFLOWS_END -->` no
   [`AGENTS.md`](AGENTS.md) deste repositório, para dentro do bloco delimitado
   pelos mesmos marcadores no `AGENTS.md` global do harness
   (`%USERPROFILE%\.dsh\AGENTS.md` no DSH e `%USERPROFILE%\.codex\AGENTS.md` no
   Codex), preservando o texto pessoal que estiver fora dos marcadores. A seção de
   manutenção deste repositório não acompanha essa distribuição.
3. **Sessão nova** — o texto só é lido ao abrir uma conversa. Depois de atualizar,
   abra uma sessão nova; conversas em andamento continuam com o que já leram.

Para usar as regras apenas em um projeto, copie para a raiz dele o bloco portável do
`AGENTS.md`, e não a seção de manutenção: o que se distribui é o conteúdo entre
`<!-- WORKFLOWS_START -->` e `<!-- WORKFLOWS_END -->`. As skills continuam
opcionais, em `.agents/skills/`.

## CodeGraph

Ferramenta externa e opcional à instalação deste pacote: a skill `codegraph`
orienta a exploração estrutural (símbolos, caminhos de chamada, impacto) e a
preparação do índice (`init`, `index`, `sync`), autorizada em todos os modos.
Nenhuma funcionalidade do CodeGraph é reimplementada aqui. Para expô-lo como MCP,
use o mecanismo oficial do harness.

## Prompt Pad (AutoHotkey)

Preservado e independente do pacote de skills. Script:
`ahk/workflows_prompt_pad.ahk` (AutoHotkey v2). Com o pad ativado (`ScrollLock`
ligado), o teclado numérico injeta o comando do modo no prompt ativo; o script
inicia desligado.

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

```powershell
powershell -NoProfile -File ahk\reload-prompt-pad.ps1
```

A rotina confere que os modos do AHK refletem a tabela do `SKILL.md` (avisa e
segue se o arquivo não existir), seleciona apenas as instâncias cujo argumento de
script aponta exatamente para este repositório, reaponta o atalho de Startup que já
aponta para ele e confirma a instância nova pelo caminho exato. `-ListOnly` mostra
a seleção sem encerrar nada.

### Atalho de anexo de prompt

`Ctrl + CapsLock + V` salva o texto atual do clipboard em `.local/prompts/<timestamp>.md`
e cola apenas o caminho absoluto desse arquivo, como texto puro: sem FileDrop, sem
anexo e sem enviar nada. Quem interpreta o caminho é o aplicativo de destino. Os
prompts ficam só no disco local, em `.local/`, que não é versionado.

## Limitações

- Permissão de modo é contrato de comportamento, não sandbox: quem bloqueia escrita
  ou terminal é o harness (sandbox, presets de permissão, filtro de ferramentas por
  agente). Onde não houver isolamento nativo, a capacidade ausente é declarada.
- A delegação em dois níveis (um subagente distribui partes do próprio escopo) é
  política exclusiva do DeepSeek Harness: no Codex App e no Antigravity a
  distribuição continua com o principal, e harness desconhecido segue o que a
  sessão realmente expõe. Escrever a permissão no texto não habilita capacidade
  ausente na sessão.
- A revisão independente depende de o harness abrir um contexto somente leitura
  separado. Sem isso, a pendência é declarada, nunca simulada.
- A distribuição instalada é uma cópia manual: nada sincroniza sozinho, e alterar o
  repositório não altera as cópias já instaladas.
- O CodeGraph não indexa `.ps1`, `.ahk` nem `.md`; nesses casos a leitura direta
  continua sendo o caminho.

## Licença

MIT — Copyright (c) 2026 Matheus. Conteúdo adaptado do repositório
`codex-workflows-prompt-pad` (mesma licença).
