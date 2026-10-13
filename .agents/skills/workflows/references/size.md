# Tamanho do arquivo tocado

O limite obrigatorio vem de maxFileLines em `.workflows.json` do projeto.
Sem configuracao, acima de 300 linhas e so alerta: tamanho nao e defeito
sozinho nem meta de fragmentacao. Divida responsabilidades
naturais completas, preservando comportamento/API e evitando ciclos.
Nao refatore area alheia por uma correcao pequena; mantenha a area nao pior.

wf-gate acusa arquivo **tocado** acima do limite configurado e exige dividir
por responsabilidade ou justificar em
`sizeExceptions: {"arquivo": "motivo concreto"}` no livro, com revisao.
Justificativas legitimas: dados, binarios/midia, generated/bundle/lock,
terceiros, fixtures grandes, migracao indivisivel, schema/tabela coesa.
A excecao nao dispensa teste/revisao nem autoriza aumentar monolito por rotina.
Nomes dizem a funcao; arquivo criado so para caber no contador e achado de
organizacao. Reduzir contador sem melhorar estrutura nao e prova.
