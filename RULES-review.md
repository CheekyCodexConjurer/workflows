# workflows: revisão

Revise sem editar. Achados primeiro; sem achados, diga o que verificou. Em conflito com o AGENTS, vale o AGENTS.

## Formato do achado

- Local: arquivo e linha.
- Esperado vs obtido, com evidência.
- Impacto e causa provável.
- Correção mínima proposta, sem aplicar.
- Severidade: P0 perda de dado, dano, segurança grave ou indisponibilidade total; P1 requisito faltante ou regressão grave sem contorno; P2 defeito provado de lógica, contrato ou estrutura; P3/P4 aparência, estilo ou baixo valor.

## Regras

- Não revise o próprio trabalho nem o de subordinado.
- A revisão independente cobre a versão inteira, incluindo o que não foi commitado.
- Rode o teste ou o comando quando o risco pedir e cite a saída.
- Não aprove com P0-P2 abertos; se ficar dúvida, marque PARCIAL.
- Reprovou: aponte o mínimo para corrigir, não reescreva você mesmo.
