# Fechamento local e COMMIT

DELIVER/BUG.FIX/DEBUG/AUDIT.FIX: somente conteudo da tarefa, validado e com
revisao independente APROVADA antes do primeiro commit. Nenhum push.
Confirme baseline (branch, staged/unstaged/untracked, merge/rebase), autoria das
mudancas e paths antes de editar; preserve trabalho existente/ambiguo.
Antes de commit, confira que index e conteudo ainda sao os aprovados.

`wf-gate --ledger livro --table tabela.md` confere staged so dentro do scope,
conteudo igual ao testado, limite/justificativa do projeto (`size.md`), lista
congelada completa, testes executados, RED para novos testes e revisao vinculada
ao pedido/tabela. Excecao de tamanho no livro precisa de motivo revisado, nao
numero inventado.
Uma tabela que marca pendencias e entrega honesta, mas nao fecha DELIVER.
Marcos que so ocorrem depois do commit (o proprio commit/sincronizacao) podem
ter phase=post-commit e IDs em pendingAfterCommit do **revisor independente**.
Isso permite o commit, nao fecha o objetivo nem dispensa produto/prova/revisao;
o revisor nunca adia funcionalidade faltante para esconder entrega parcial.
Uma unidade independente so fecha se tiver pedido/escopo proprio e aprovacao;
nao remova exigencias do livro original para aparentar fechamento.

Organize por intencao; codigo e teste da mesma unidade juntos. Evite commits
que so funcionam juntos e fragmentacao por arquivo. Um unico escritor no index.
Segredos, sobreposicao ambigua, provas antigas ou mudanca nao aprovada bloqueiam
sem destruir staging. Correcao depois vira commit novo: sem amend, reset,
rebase, rewrite, pull, merge, push, git clean ou checkout destrutivo.
AUDIT.FIX sem defeitos confirmados nao exige commit artificial/vazio.

## COMMIT isolado

Git-only: com tarefa anterior, escopo e aquele; isolado, todo o worktree e
autorizado, incluindo staging existente. Reorganize staged por intencao sem
perder conteudo; nao inferir que sujeira e lixo. Ambiguidade fica pendente.
Nao roda scripts/testes, nem cria livro/metadados. Pode ajustar .gitignore
apenas para itens claramente nao versionaveis; nunca esconder arquivos/segredos.
O ajuste de `.gitignore` e feito pelo terminal (a ferramenta de edicao continua
recusada em `COMMIT`) e exige o arquivo no escopo da tarefa.

Leitura, diff e mapa de intencoes podem correr em frentes paralelas
somente-leitura; o index tem **um unico escritor** e a sequencia
stage -> commit e serial (`delegation.md`).

Leia diff, dependencias, nomes e historico; prepare mapa de commits por intencao.
Stage unidade -> confira diff/segredos/pertencimento -> commit -> confira status.
Use identidade Git existente; ausente bloqueia, sem inventar author/configurar
global. Sem Co-authored-by para agentes por padrao.

Mensagem curta: `tipo(escopo): resultado` e corpo de 1-4 linhas com motivo,
comportamento, risco/reversao quando pertinente. Sem mensagens vagas.
Ao fechar, relate commits locais e pendencias preservadas; nunca declare
worktree limpo se restou trabalho alheio. Gate de entrega nao pode ser contornado
invocando COMMIT para uma implementacao ainda sem revisao.
