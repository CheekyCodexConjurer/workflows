# Sessoes adaptativas, checkpoints e overnight

Compactacao, checkpoints e retomada sao adaptativos. **N = 3 compactacoes por
sessao** e um ponto de checkpoint recomendavel, nao um limite rigido de tarefa.
Uma etapa e um resultado util demonstrado, nao cada chamada de ferramenta. Ao
concluir etapa ou atingir `N = 3` compactacoes, gere passagem (`wf-handoff`) e
recomende abrir sessao nova se o contexto estiver degradado — mas **nunca
encerre automaticamente agentes ativos nem interrompa trabalho util em andamento
apenas porque um contador atingiu um limite**. Enquanto houver trabalho
autorizado e frentes produtivas em curso, integre os resultados e continue do
pendente. Frente ativa nao bloqueia a passagem nem a proxima etapa: registre as
frentes em curso na passagem e siga tocando a proxima frente independente em vez
de esperar ocioso. Conserve sempre o idioma do usuario registrado no livro.

`node <skill>/scripts/wf-handoff.mjs --ledger livro --output <pasta-livro>/etapa.md
--stage "resultado alcancado" [--compacted]`.
Arquivo por passagem, sem sobrescrever historico. Inclui meta, origem/pedido,
autorizacoes, decisoes ativas/superadas, bloqueios com IDs, tabela e proximo passo.
O contador so conta compactacoes observadas; nao invente notificacao do host.

Na sessao nova/retomada, a primeira acao e `show` do livro. Nao refaca fases
ja demonstradas. Leia so as referencias necessarias, nao a transcricao inteira.
Em BRAIN nao crie passagem em arquivo/livro: indique o contexto no texto e a
limitacao de permanencia do host; nunca converta o chat em executor.

## Checklist antes de overnight

- Autorizacoes explicitas datadas no livro: area, execucao, testes e commit.
- Proibicoes conservadas: dados reais, outros projetos, segredos, rede/push,
  publicacao, processos que nao podem ser interrompidos e recursos exclusivos.
- Entregas obrigatorias e criterios da manha definidos, incluindo tabela,
  provas, resultado parcial e pendencias; nao confundir etapas com entrega.
- Cada comando passa por guard/watch, prazo proporcional explicito; duas
  falhas identicas mudam abordagem. Nada de esperar aprovacao ja dada.
- Revisao independente disponivel e read-only; se proibida, gate fica aberto.
- Caminho do livro e passagem conhecido; ausencia de mensagem nao e conclusao.
- Entrega da manha no idioma do usuario, sem declarar sucesso com gate aberto.

Hooks de compactacao/retomada sao opcionais do host (`hooks.md`). Sem hook
compativel, show/handoff sao passos obrigatorios; nao crie daemon ou roteador.
