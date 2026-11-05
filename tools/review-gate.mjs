#!/usr/bin/env node
// Review receipt gate: a commit only passes when a receipt matches the exact
// tree being committed and carries an APROVADA verdict from a named reviewer.
//
// record: node review-gate.mjs record --verdict APROVADA --reviewer <id> [--topologia "<linha>"] [--note text]
// check:  node review-gate.mjs check
//
// A topologia line is optional: a delivery topology is an advisory artefact, so
// the gate never demands it. When it is supplied it is validated and stored,
// and a malformed value is rejected.
//
// Topologia line (canonical, one line, ASCII lowercase, keys in this order):
//   topologia etapa=<1-6> frentes=<a,b,c> paralelas=<n> despachados=<n> profundidade=<0-2> nao_divididas=<frente:motivo,...|nenhuma>
// Example (single front, nothing split):
//   topologia etapa=1 frentes=a paralelas=1 despachados=0 profundidade=0 nao_divididas=a:unica
// The gate validates only the shape. The closed list of motives has a single
// owner, the rules text, so no vocabulary is hardcoded here.
//
// The receipt lives in .git/review-receipt.json and records the staged tree
// hash, the verdict and the reviewer identity. It is an attestation by the
// implementer, not proof: git commit --no-verify bypasses hooks.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8' }).trim();
}

function failClosed(context) {
  console.error(`${context}: nao foi possivel ler a arvore preparada, o indice pode ter conflito. Resolva e tente de novo.`);
  process.exit(1);
}

function stagedTree(context) {
  // Hash the exact content that a commit would create. A conflicted index makes
  // git write-tree fail; fail closed with a PT-BR message instead of a stack.
  try {
    return git(['write-tree']);
  } catch {
    return failClosed(context);
  }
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

const TOPO_KEYS = ['etapa', 'frentes', 'paralelas', 'despachados', 'profundidade', 'nao_divididas'];

// Front names and motives are lowercase ASCII tokens. Only the motive may carry
// '=' because the closed vocabulary contains "budget=0"; the vocabulary itself
// stays in the rules text.
const TOPO_FRENTE = /^[a-z0-9][a-z0-9_.-]*$/;
const TOPO_MOTIVO = /^[a-z0-9][a-z0-9_.=-]*$/;

function nonNegativeInt(value) {
  return /^\d+$/.test(value) ? Number(value) : null;
}

// Shape-only validation: the closed list of motives belongs to the rules text,
// so this gate never hardcodes a vocabulary.
function topologiaProblem(line) {
  const original = String(line ?? '');
  if (/[\r\n]/.test(original)) return 'a linha de topologia deve ser unica, sem quebra de linha.';
  const raw = original.trim();
  if (!raw) return 'linha de topologia ausente.';
  const tokens = raw.split(/\s+/);
  if (tokens.shift() !== 'topologia') return 'a linha deve comecar com "topologia".';
  const fields = new Map();
  for (const token of tokens) {
    const eq = token.indexOf('=');
    if (eq <= 0) return `campo fora da forma <chave>=<valor>: ${token}.`;
    const key = token.slice(0, eq);
    if (!TOPO_KEYS.includes(key)) return `chave desconhecida: ${key}.`;
    if (fields.has(key)) return `chave repetida: ${key}.`;
    fields.set(key, token.slice(eq + 1));
  }
  const missing = TOPO_KEYS.filter((key) => !fields.has(key));
  if (missing.length > 0) return `faltam as chaves ${missing.join(', ')}.`;
  const order = [...fields.keys()];
  if (order.some((key, index) => key !== TOPO_KEYS[index])) {
    return `ordem das chaves deve ser ${TOPO_KEYS.join(', ')}.`;
  }
  const etapa = nonNegativeInt(fields.get('etapa'));
  if (etapa === null || etapa < 1 || etapa > 6) return 'etapa deve ser inteiro de 1 a 6.';
  const frentes = fields.get('frentes').split(',');
  if (frentes.some((frente) => !frente)) return 'frentes deve listar ao menos uma frente separada por virgula.';
  for (const frente of frentes) {
    if (!TOPO_FRENTE.test(frente)) return `frente fora da forma ascii minuscula: ${frente}.`;
  }
  const paralelas = nonNegativeInt(fields.get('paralelas'));
  if (paralelas === null) return 'paralelas deve ser inteiro nao negativo.';
  if (paralelas < 1) return 'paralelas deve ser pelo menos 1.';
  if (paralelas > frentes.length) {
    return `paralelas nao pode exceder o numero de frentes (${frentes.length}).`;
  }
  if (nonNegativeInt(fields.get('despachados')) === null) return 'despachados deve ser inteiro nao negativo.';
  const profundidade = nonNegativeInt(fields.get('profundidade'));
  if (profundidade === null || profundidade > 2) return 'profundidade deve ser inteiro de 0 a 2.';
  const naoDivididas = fields.get('nao_divididas');
  if (naoDivididas !== 'nenhuma') {
    for (const entry of naoDivididas.split(',')) {
      const parts = entry.split(':');
      if (parts.length !== 2 || !parts[0] || !parts[1]) {
        return `nao_divididas deve ser "nenhuma" ou entradas <frente>:<motivo>, recebido: ${entry}.`;
      }
      if (!TOPO_FRENTE.test(parts[0])) return `frente fora da forma ascii minuscula: ${parts[0]}.`;
      if (!TOPO_MOTIVO.test(parts[1])) return `motivo fora da forma ascii minuscula: ${parts[1]}.`;
    }
  }
  return null;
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
  const topologiaInput = String(args.topologia ?? '');
  // Optional: a missing topologia is accepted. A supplied one must be valid,
  // and it is validated as given so a stray line break is still rejected.
  const topologia = topologiaInput.trim();
  if (topologiaInput) {
    const topoProblem = topologiaProblem(topologiaInput);
    if (topoProblem) {
      console.error(`topologia invalida: ${topoProblem}`);
      process.exit(2);
    }
  }
  const tree = stagedTree('registro bloqueado');
  const receipt = {
    tree,
    verdict,
    reviewer,
    ...(topologia ? { topologia } : {}),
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
  const tree = stagedTree('commit bloqueado');
  if (receipt.tree !== tree) {
    console.error(`commit bloqueado: o recibo cobre outra versao (${String(receipt.tree).slice(0, 10)}), a versao atual e ${tree.slice(0, 10)}. Recheck a versao atual e registre de novo.`);
    process.exit(1);
  }
  if (receipt.verdict !== 'APROVADA') {
    console.error(`commit bloqueado: veredito ${receipt.verdict} nao autoriza commit. Corrija o apontado e recheck.`);
    process.exit(1);
  }
  // The receipt is an attestation by a named independent reviewer: a hand-edited
  // or truncated receipt that drops the name must not pass the gate either.
  const receiptReviewer = typeof receipt.reviewer === 'string' ? receipt.reviewer.trim() : '';
  if (!receiptReviewer || receiptReviewer.toLowerCase() === 'desconhecido') {
    console.error('commit bloqueado: recibo sem revisor nomeado. Registre de novo com --reviewer.');
    process.exit(1);
  }
  if (receipt.topologia !== undefined && receipt.topologia !== null) {
    // Optional field, but a stored value must still be a string of valid shape: a
    // hand edited receipt cannot smuggle a malformed or non-string value past the
    // gate by replacing it with an object, array or number.
    if (typeof receipt.topologia !== 'string') {
      console.error('commit bloqueado: topologia invalida: valor nao textual.');
      process.exit(1);
    }
    if (receipt.topologia.trim()) {
      const topoProblem = topologiaProblem(receipt.topologia);
      if (topoProblem) {
        console.error(`commit bloqueado: topologia invalida: ${topoProblem}`);
        process.exit(1);
      }
    }
  }
  console.log(JSON.stringify({ ok: true, verdict: receipt.verdict, reviewer: receipt.reviewer }));
  process.exit(0);
}

console.error('uso: review-gate.mjs record|check');
process.exit(2);
