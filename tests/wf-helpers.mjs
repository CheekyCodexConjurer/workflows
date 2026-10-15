import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

export const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const scripts = process.env.WF_SCRIPTS || path.join(repoRoot, '.agents/skills/workflows/scripts');
export const write = (file, data) => fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data, null, 2));
export const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
export const hash = data => crypto.createHash('sha256').update(data).digest('hex');
export const scores = Object.fromEntries(['requirements', 'communication', 'simplicity', 'organization', 'safety', 'tests', 'commits'].map(a => [a, 4]));
export function command(exe, argv, cwd, input) {
  const result = spawnSync(exe, argv, { cwd, input, encoding: 'utf8', timeout: 25000, windowsHide: true });
  return { code: result.status, out: result.stdout || '', err: result.stderr || '', error: result.error };
}
export function call(action, ...argv) { return command(process.execPath, [path.join(scripts, `wf-${action}.mjs`), ...argv]); }
export function ok(result) { assert.equal(result.code, 0, result.out + result.err); return result; }
export function refused(result, pattern) { assert.notEqual(result.code, 0); if (pattern) assert.match(result.err + result.out, pattern); }
// As fixtures vivem em %TEMP% e nada as removia: cada execucao das suites deixa dezenas de
// diretorios para tras. Medido nesta auditoria: ~20.000 diretorios acumulados (~30 GB) encheram o
// disco e bloquearam a prova de mutacao com ENOSPC. A remocao roda no fim do processo do teste.
const temporarios = new Set();
process.on('exit', () => {
  for (const dir of temporarios) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* o sistema limpa depois */ }
  }
});
export function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-test '));
  temporarios.add(root);
  const repo = path.join(root, 'repo'), scratch = path.join(root, 'scratch');
  fs.mkdirSync(repo); fs.mkdirSync(scratch);
  const file = path.join(root, 'ledger.json'), spec = path.join(root, 'spec.json'), request = path.join(root, 'request.txt');
  write(request, 'Usuario: pode executar sem pedir nova aprovacao. Entregue valor 42, com prova.');
  write(path.join(repo, 'work.txt'), '42\n');
  write(spec, { id: 'fixture', goal: 'Entregar valor 42', origin: 'Teste sintetico', requestFile: request,
    language: 'pt-BR', mode: 'DELIVER', author: 'fixture-author', repo, scratch,
    needs: ['execute', 'missing'], scope: ['work.txt'], newTests: [],
    deliveries: [{ id: 'D1', requirement: 'Resultado observavel 42', status: 'pending', where: [], tests: [] }], next: 'Conferir resultado' });
  return { root, repo, scratch, file, spec, request };
}
export function init(f) { ok(call('ledger', 'init', '--file', f.file, '--spec', f.spec)); return f; }
export function watch(f, argv, extra = []) {
  return call('watch', '--ledger', f.file, '--timeout', '8', '--command-json', JSON.stringify(argv), ...extra);
}
export const assertion = f => [process.execPath, '-e', `const fs=require('fs'),a=require('assert/strict'); a.equal(fs.readFileSync(${JSON.stringify(path.join(f.repo, 'work.txt'))},'utf8'),'42\\n'); console.log('result=42')`];
export function git(f, ...argv) { return command('git', ['-C', f.repo, ...argv]); }
export function ready(f) {
  init(f); ok(git(f, 'init')); ok(git(f, 'add', '--', 'work.txt'));
  ok(watch(f, assertion(f), ['--test', 'result']));
  const book = read(f.file); Object.assign(book.deliveries[0], { status: 'complete', where: ['work.txt'], tests: ['result'] }); write(f.file, book);
  return approve({ ...f, table: path.join(f.root, 'table.md'), review: path.join(f.root, 'review.json') });
}
export const snapshot = book => Object.fromEntries([...book.scope].sort().map(p =>
  [p, fs.existsSync(path.join(book.repo, p)) ? hash(fs.readFileSync(path.join(book.repo, p))) : '<deleted>']));
// Revisao por parte: `parts` declara a divisao (do agente principal, nunca do revisor) e
// `partReview` registra a prova de UMA parte, com identidade, inicio, fim e versao dos arquivos.
export function parts(f, list, { add = false } = {}) {
  const file = path.join(f.root, add ? 'parts-add.json' : 'parts.json');
  write(file, list);
  ok(call('ledger', 'parts', '--file', f.file, add ? '--add' : '--parts', file));
  return list;
}
export function partReview(f, part, requirementIds, extra = {}) {
  const book = read(f.file), file = path.join(f.root, `surface-${part.id}.json`);
  const proof = { reviewer: `revisor-${part.id}`, verdict: 'APROVADA', blockers: [],
    requestSha256: book.requestSha256, requirementsSha256: book.requirementsSha256,
    files: [...part.files], checkedRequirements: [...requirementIds],
    snapshot: Object.fromEntries(part.files.map(p => [p, fs.existsSync(path.join(f.repo, p)) ? hash(fs.readFileSync(path.join(f.repo, p))) : '<deleted>'])),
    startedAt: '2026-10-15T10:00:00.000Z', finishedAt: '2026-10-15T10:05:00.000Z', ...extra };
  write(file, proof);
  ok(call('ledger', 'review-surface', '--file', f.file, '--part', part.id, '--evidence', file));
  return proof;
}
// Synthetic non-author verdicts exercise the parser only, never approve this task.
export function approve(f, extra = {}) {
  const book = read(f.file), config = path.join(f.repo, '.workflows.json');
  ok(call('ledger', 'table', '--file', f.file, '--output', f.table));
  write(f.review, { reviewer: 'fixture-non-author', verdict: 'APROVADA', requestSha256: book.requestSha256,
    requirementsSha256: book.requirementsSha256, configSha256: hash(fs.existsSync(config) ? fs.readFileSync(config) : ''),
    snapshot: snapshot(book), tableSha256: hash(fs.readFileSync(f.table)), checkedRequirements: book.deliveries.map(d => d.id),
    blockers: [], scores, checkedControls: [],
    startedAt: '2026-10-15T11:00:00.000Z', finishedAt: '2026-10-15T11:05:00.000Z', ...extra });
  ok(call('ledger', 'review', '--file', f.file, '--evidence', f.review)); return f;
}
export const gate = f => call('gate', '--ledger', f.file, '--table', f.table);
