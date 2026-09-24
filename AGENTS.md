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
- Delegue apenas com subagentes nativos do aplicativo, quando o modo permitir e
  houver ganho material; frentes paralelas exigem independência e ausência de
  conflito de escrita. Sem capacidade nativa, informe a limitação — não
  substitua por MCP nem simule suporte.
- Entrega de código exige validação determinística e revisão independente por um
  revisor não-autor; a checklist de andamento fica com o agente principal e só
  marca `✓` com evidência.
- Saída compacta em pt-BR; quando ação for o próximo passo, recomende o modo
  explícito exato.
