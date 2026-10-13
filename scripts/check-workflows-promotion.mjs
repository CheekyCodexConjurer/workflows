import { args, need, cli } from '../.agents/skills/workflows/scripts/state.mjs';
import { check } from '../.agents/skills/workflows/scripts/wf-gate.mjs';
import { verify } from '../tests/evaluation/wf-ab-evidence.mjs';

export function promotion(options) {
  verify(need(options, 'ab'), need(options, 'skill'));
  const gate = check({ ledger: need(options, 'ledger'), table: need(options, 'table'), preflight: true });
  return { ab: 'EMPATOU_OU_VENCEU', review: 'APROVADA', files: gate.snapshot, note: 'Verificacao permite sincronizar; nao afirma que a instalacao ja ocorreu' };
}
cli(() => {
  if (!process.argv[1]?.endsWith('check-workflows-promotion.mjs')) return;
  console.log(JSON.stringify(promotion(args())));
});
