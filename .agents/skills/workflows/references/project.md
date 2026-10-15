# Configuracao por projeto

Um `.workflows.json` pequeno na raiz, JSON UTF-8, `version: 1`. Nenhum nome,
limite ou regra de dominio de um projeto entra na skill. Dominio fica no
AGENTS.md daquele projeto. Todos os controles leem a mesma configuracao.

```json
{
  "version": 1,
  "maxFileLines": null,
  "tests": {"unit": {"command": ["node", "--test"], "timeoutSeconds": 60, "paths": ["src/**"], "always": false}},
  "mutation": null,
  "protectedPaths": ["data"],
  "scratch": ".local/workflows/scratch",
  "liveSurfaces": [],
  "userLanguage": "pt-BR"
}
```

- `maxFileLines`: inteiro positivo para limite obrigatório; null = faixas
  dinamicas. Politica e excecao: `size.md`.
- `tests`: IDs -> comando em lista, prazo obrigatório; `kind` é `simulated`
  por padrão ou `live` para prova observada. `paths` (globs relativos) marca os
  arquivos cuja alteração torna o teste obrigatório; `always: true` o torna
  obrigatório sempre. Não guarde segredos em comandos.
- `mutation`: comando/prazo da ferramenta do projeto, com `{diff}` em um
  argumento. Recebe o diff da tarefa; precisa selecionar as linhas alteradas.
- `protectedPaths`: caminhos relativos, incluindo sempre `.git`; escrita
  conhecida/gate em pasta protegida é recusada, não autorizada pelo scratch.
- `scratch`: pasta dedicada dentro do projeto, sem links nem pastas protegidas.
- `liveSurfaces`: `{id, paths: ["src/process/**"], test: "runtime"}`; `test`
  precisa estar em `tests` com `kind: "live"`. Ao tocar a área, prova real além
  do simulado é obrigatória. O revisor confere se a execução foi mesmo real.
- `userLanguage`: idioma do usuário; fica no livro e não deriva ao compactar.

Sem arquivo: scratch dedicado, proteção de `.git`, prazo e proibição de links
continuam. Sem `maxFileLines` valem as faixas dinâmicas, que nunca bloqueiam por
não-código (`size.md`). Os scripts avisam o que não foi configurado: limite
obrigatório de linhas (ou limite fixo, com a política dinâmica 300/450/600
ativa), comandos de teste do projeto, mutação (`pulado`), superfícies ao vivo
declaradas e idioma (usar o registrado no livro). A seleção de testes por
impacto não gera aviso: ela vive no gate (`requiredTests`/`observedPaths`).
Configuração inválida é recusada.

`wf-watch --ledger livro --project-test unit` usa comando/prazo configurados.
`wf-watch --ledger livro --mutation` grava o diff e passa seu caminho à
ferramenta. `wf-gate --ledger livro --inspect` fornece pedido, lista congelada,
flags/env novas e linhas alteradas ao revisor, sem aprovar o commit. Teste
obrigatório é o citado por entrega, o que casa por `paths` com arquivo alterado,
o de `liveSurface` atingida, o `always` e o que cobre dependência/config real
tocada; declarado e não obrigatório fica registrado como pulado com motivo
(`proof.md`). Configuração/conteúdo alterados invalidam os recibos e a revisão
anteriores. Estes controles não substituem isolamento do host contra código
arbitrário.
