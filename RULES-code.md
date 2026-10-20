# workflows: código

Este arquivo detalha as regras de código. Ele complementa o agents.md; em conflito, vale o agents.md.

## Antes de editar

- Localize por estrutura: codegraph_explore ou ast-grep (padrão AST) antes de ler arquivo por arquivo.
- Busca textual só para literal, mensagem de erro e chave de configuração.
- Reproduza o defeito com o teste que falha antes de tocar no código.

## Mudança

- Menor mudança possível; não refatore o que o pedido não pediu.
- Não divida arquivo só por tamanho; 300/450/600 são referência, não meta.
- Reutilize função existente; não copie lógica.
- Não altere testes para fazer passar; corrija o código.
- Quando repetir a mesma edição em vários pontos, use ast-grep com padrão e rewrite, e confira o diff.

## Verificação

- Rode a verificação proporcional ao risco; suíte inteira só quando o AGENTS exigir.
- Confira regressão nos chamadores do que mudou.
- Registre comando, saída e arquivos alterados no relatório.
- Se o teste falhar por ambiente, diga isso e separe de falha de código.

## Estrutura

- Reduza branches, estados, camadas e conceitos; apague complexidade em vez de movê-la.
- Reutilize funções existentes; não copie lógica.
- Use 300/450/600 como referência (ideal/clareza/explicar); >600 modularize ou justifique e verifique; não divida só por tamanho.
- Banco de dados não é isento; exceção exige motivo comprovado.
- Delimite fronteiras entre módulos e use as ferramentas padrão do projeto.