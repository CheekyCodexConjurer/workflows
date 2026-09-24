# workflows — Regras do Projeto

- Carregue a skill `workflows` quando um prompt invocar `$workflows mode=<MODE>`
  (no Codex, `$workflows` seleciona a skill; no OpenCode e no Hermes Agent,
  carregue-a pela ferramenta nativa de skills — no Hermes, `/workflows mode=...`
  também invoca) e siga o contrato do modo.
- Sem modo ativo, vigora `ALINHAMENTO`: somente leitura, sem criar/editar/apagar
  arquivos, sem testes/builds, sem Git, sem metadados ou estado local (exceto a
  preparação do CodeGraph, já autorizada); inspeção do repositório só quando a
  resposta depender materialmente dele.
- Um modo explícito permanece ativo até seu gate de conclusão, cancelamento ou
  substituição explícita; nunca troque de modo automaticamente.
- `BRAIN` é o modo consultivo: uma vez ativado, permanece a função daquela
  conversa — não fecha por gate, não implementa nem commita, e suas restrições
  prevalecem sobre as exceções operacionais dos outros modos; detalhes em
  `.agents/skills/workflows/references/brain.md`.
- Preserve mudanças existentes; sem reset, pull, merge, push, publicação ou ação
  destrutiva sem pedido explícito.
- Use subagentes nativos livremente em qualquer etapa quando ajudarem a
  terminar mais rápido e com qualidade — ler, pesquisar, implementar, testar e
  revisar. Decida sozinho se, quantos e o quê; sem autorização ou justificativa
  especial. As permissões vêm do modo ativo (no-write = somente leitura) e dois
  agentes nunca devem editar os mesmos arquivos sem coordenação.
- Entrega de código exige validação determinística e revisão independente por um
  revisor não-autor; a checklist de andamento fica com o agente principal e só
  marca `✓` com evidência.
- Use CodeGraph-first para exploração estrutural; se o repositório ainda não
  estiver preparado, a preparação automática do CodeGraph está autorizada.
- Saída compacta em pt-BR; quando ação for o próximo passo, recomende o modo
  explícito exato.
