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
