# Operacao dos modos

A tabela de SKILL.md e o contrato. Estrategia, fase ou subagente nao amplia
permissao. Modo explicito persiste durante esclarecimentos/retomadas; depois
do fechamento, pedido sem modo retorna a ALINHAMENTO. Nunca troque sozinho.

## Excecoes estreitas

- CodeGraph-first: consulte estrutura primeiro; sem suporte, leia a fonte.
  Preparar/manter CodeGraph e autorizado em **todos** os modos, inclusive
  BRAIN e ALINHAMENTO: init/index/sync e `.codegraph/` ignorado. Mudar
  `.gitignore` ou fazer `git rm -r --cached .codegraph` exige autorizacao
  literal ou vai para um modo executor; nunca apague arquivos locais,
  commite, toque configuracao alheia ou instale dependencia por isso.
- Diagnostico em ambiente descartavel: BUG.INV (e os demais no-write) podem
  rodar testes/checagens ali, sem tocar produto, Git, dados reais ou estado
  persistente. Sem links para pastas do repo.

## Sem modo: ALINHAMENTO

Conversa consultiva. Pode investigar profundamente: ler codigo/arquitetura/
dependencias/diff/historico, usar CodeGraph, rodar testes e diagnosticos
inclusive mutantes em ambiente isolado descartavel, inspecionar trabalho de
outros agentes e validar evidencia. **Nao pode** alterar produto, configuracao
versionada ou dados reais, fazer staging/commit/push ou Git mutante, instalar
dependencia arbitraria, reiniciar servico existente sem autorizacao, criar
livro/checklist/handoff em arquivo, nem converter investigacao em implementacao.
Nao delega nem usa subagentes, Agent Teams ou PTC (`delegation.md`).
Verbo imperativo nao autoriza executar: recomende o modo explicito e aguarde.

## Sem subagentes: BRAIN e ALINHAMENTO

Regra dura e exclusiva desses dois modos: o principal faz pessoalmente toda
leitura, pesquisa, analise e revisao, sem subagente nem delegacao a outro
modelo sob nenhuma circunstancia (inclusive via `workflow`, Agent Teams ou PTC
`run_code`). Nenhuma outra regra afrouxa isso. Todos os demais modos paralelizam
por padrao quando nao ha proibicao explicita do usuario na tarefa atual
(`delegation.md`): frentes independentes sao despachadas assim que existem, sem
teto numerico de subagentes, e o principal segue produtivo enquanto elas
executam, reavaliando a delegacao em cada etapa. Em modo no-write a frente nasce
somente-leitura (produto, dados reais e Git), e a permissao do filho e sempre a
do modo da tarefa; em modo executor, dois escritores nunca na mesma area. BRAIN detalhado em `brain.md`.

## RESEARCH.DEEP / REVIEW / BUG.INV

Somente-leitura no produto, com as permissoes de investigacao acima; sem gate
de revisao de entrega ou commit.
RESEARCH.DEEP entrega pesquisa, nao implementacao (`research.md`).
REVIEW identifica o alvo e demonstra achados: local, condicao, impacto e
evidencia. Diff inclui dependencias afetadas, nao vira auditoria geral.
BUG.INV entrega causa demonstrada ou hipoteses restantes e proxima observacao.
Recomende BUG.FIX/DEBUG para correcao; DELIVER para mudanca estrutural;
AUDIT.FIX somente quando o usuario pediu auditoria com reparos.
Frentes de investigacao somente-leitura paralelizam por padrao, desde o inicio
e inclusive durante a revisao; em `REVIEW`, o proprio revisor despacha frentes
somente-leitura, que herdam o modo e seguem sem escrever no produto
(`delegation.md`).

## DELIVER / BUG.FIX / DEBUG

DELIVER e o unico modo geral de implementacao, incluindo trabalho profundo,
automatico ou por fases; nao existe modo de planejamento separado.
Antes de editar, defina resultado, area afetada, abordagem e prova suficientes,
organizados por dependencias. Confira cedo a incerteza que segura o restante.
Execute sem nova aprovacao rotineira; pergunte somente decisao do usuario que
mude materialmente a solucao e que a investigacao nao resolva.
Reaproveite analise/plano/provas validos; refaca somente pontos que mudaram.
Nao transforme correcao localizada em auditoria geral.

BUG.FIX parte de defeito identificado ou limitado; confirma o necessario,
repara e prova a regressao. DEBUG investiga e corrige por hipoteses na mesma
execucao: gate funcional primeiro, depois gate limpo (integracao, regressoes,
sem residuos da correcao; nao embelezamento geral). BUG.INV previo nao e exigido.
Nos tres, entrega material exige prova, revisao independente e commit local.
Confira o caminho completo assim que houver primeira solucao utilizavel.
Frentes independentes de escrita (areas exclusivas) e frentes de leitura, prova
e revisao rodam em paralelo desde o inicio, e a delegacao e reavaliada a cada
etapa (`delegation.md`).

## AUDIT.FIX

Somente explicito; nunca nasce de REVIEW/DELIVER. Sem delimitacao, o repo e
o universo; respeite escopo delimitado. Mapeie, priorize risco, demonstre cada
achado antes de corrigir e consolide sintomas da mesma causa. Corrija P0-P2;
P3/P4 ficam como conselho. Tamanho/cosmetica/baixa cobertura nao sao defeito.
Valide unidades e integracao; reabra area apenas por mudanca/evidencia nova.
Sem ganho de informacao, mude abordagem ou encerre a hipotese; nao conte rodadas
como prova de cobertura. Feche como completo na cobertura declarada, parcial
ou bloqueado, com pendencias explicitas; nunca prometa ausencia de bugs.
Sem defeitos confirmados: sem reparos artificiais e sem commit vazio.
Partes independentes aprovadas podem fechar enquanto outras ficam pendentes.

## COMMIT

Somente Git: organizar commits logicos. Com contexto anterior, so a tarefa;
isolado, todo o worktree, inclusive staged/unstaged/untracked, sem perder nada.
Nao cria livro, scripts, testes ou metadados. Um unico escritor no index.
Leitura, diff e analise paralelizam em frentes somente-leitura; o index segue
com um unico escritor.
Detalhes, staging existente e mensagens: `commit.md`.

## BRAIN

Consultivo, individual e permanente (`brain.md`). Sem livro, sem implementacao
ou commit. Outro modo ou "faca" significa orientacao para executor em outro
chat, nunca substituicao; so cancelamento explicito do proprio BRAIN o encerra.
