#!/usr/bin/env node
// Review receipt gate: a commit only passes when a receipt matches the exact
// tree being committed and carries an APROVADA verdict.
//
// record: node review-gate.mjs record --verdict APROVADA --reviewer <id> [--note text]
// check:  node review-gate.mjs check
//
// The receipt lives in .git/review-receipt.json and records the staged tree
// hash, the verdict and the reviewer identity. It is an attestation by the
// implementer, not cryptographic proof: git commit --no-verify bypasses hooks.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8' }).trim();
}

function stagedTree() {
  // Hash the exact content that a commit would create.
  return git(['write-tree']);
}

function receiptPath() {
  const dir = git(['rev-parse', '--git-dir']);
  return join(dir, 'review-receipt.json');
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (key.startsWith('--')) {
      out[key.slice(2)] = argv[i + 1];
      i += 1;
    }
  }
  return out;
}

const [command, ...rest] = process.argv.slice(2);

if (command === 'record') {
  const args = parseArgs(rest);
  const verdict = String(args.verdict ?? '').toUpperCase();
  const reviewer = String(args.reviewer ?? '').trim();
  if (!['APROVADA', 'PARCIAL', 'REPROVADA'].includes(verdict)) {
    console.error('verdict invalido: use APROVADA, PARCIAL ou REPROVADA');
    process.exit(2);
  }
  if (!reviewer || reviewer.toLowerCase() === 'desconhecido') {
    console.error('reviewer obrigatorio: informe o identificador do revisor independente.');
    process.exit(2);
  }
  const receipt = {
    tree: stagedTree(),
    verdict,
    reviewer,
    note: args.note ?? '',
    at: new Date().toISOString(),
  };
  writeFileSync(receiptPath(), `${JSON.stringify(receipt, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify({ recorded: receipt }));
  process.exit(0);
}

if (command === 'check') {
  const path = receiptPath();
  if (!existsSync(path)) {
    console.error('commit bloqueado: sem recibo de revisao. Rode a revisao independente e registre com review-gate.mjs record.');
    process.exit(1);
  }
  let receipt;
  try {
    receipt = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    console.error('commit bloqueado: recibo ilegivel.');
    process.exit(1);
  }
  const tree = stagedTree();
  if (receipt.tree !== tree) {
    console.error(`commit bloqueado: o recibo cobre outra versao (${String(receipt.tree).slice(0, 10)}), a versao atual e ${tree.slice(0, 10)}. Recheck a versao atual e registre de novo.`);
    process.exit(1);
  }
  if (receipt.verdict !== 'APROVADA') {
    console.error(`commit bloqueado: veredito ${receipt.verdict} nao autoriza commit. Corrija o apontado e recheck.`);
    process.exit(1);
  }
  console.log(JSON.stringify({ ok: true, verdict: receipt.verdict, reviewer: receipt.reviewer }));
  process.exit(0);
}

console.error('uso: review-gate.mjs record|check');
process.exit(2);
