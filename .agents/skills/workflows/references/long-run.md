# Sessoes curtas e overnight

Proposta conservadora: **N = 3 compactacoes por sessao**, ajustavel somente com
evidencia de uso; nao e um limite de tamanho de tarefa. Uma etapa e um resultado
util demonstrado, nao cada chamada de ferramenta. Ao concluir etapa, ou atingir
N, gere passagem e recomende abrir sessao nova. A recomendacao nao encerra
sozinha trabalho autorizado nem simula que outra sessao foi aberta.
Responder sempre no idioma do usuario; conserve o idioma registrado no livro.

`node <skill>/scripts/wf-handoff.mjs --ledger livro --output <pasta-livro>/etapa.md
--stage "resultado alcancado" [--compacted]`.
Arquivo por passagem, sem sobrescrever historico. Inclui meta, origem/pedido,
autorizacoes, decisoes ativas/superadas, bloqueios com IDs, tabela e proximo passo.
O contador so conta compactacoes observadas; nao invente notificacao do host.

Na sessao nova/retomada, a primeira acao e show do livro. Nao refaca fases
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
