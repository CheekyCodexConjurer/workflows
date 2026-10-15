import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { fixture, init, scripts, command, ok, call, write, read, ready } from './wf-helpers.mjs';

// Codex-only hooks contract. Runs that must succeed go through `hook`; runs whose refusal is
// the point (removed hosts, malformed payload) go through `hookRaw`, because a real refusal
// exits non-zero instead of printing a decision object.
function hookRaw(f, host, event, payload, more = []) {
  return command(process.execPath, [path.join(scripts, 'wf-hook.mjs'), '--host', host,
    '--event', event, '--ledger', f.file, ...more], undefined, JSON.stringify(payload));
}
function hook(f, host, event, payload, more = []) {
  return JSON.parse(ok(hookRaw(f, host, event, payload, more)).out);
}
const denied = r => r.action === 'block' || r.decision === 'deny' || r.hookSpecificOutput?.permissionDecision === 'deny';
// A host that is no longer supported must not be able to obtain a decision at all.
const hostRefused = r => r.code !== 0 && /Host desconhecido/.test(r.err + r.out) && !/"allow"/.test(r.out);
const payload = command => ({ tool_name: 'Bash', tool_input: { command } });
test('codex nega terminal cru sem prazo e comando destrutivo', () => {
  const f = init(fixture());
  assert.ok(denied(hook(f, 'codex', 'guard', payload(`rm -rf "${f.repo}"`))));
  assert.ok(denied(hook(f, 'codex', 'guard', payload('node tests.js'))));
  assert.equal(fs.readFileSync(path.join(f.repo, 'work.txt'), 'utf8'), '42\n');
});
test('guard libera apenas watcher conhecido, prazo positivo e mesmo livro', () => {
  const f = init(fixture());
  const text = `node "${path.join(scripts, 'wf-watch.mjs')}" --ledger "${f.file}" --timeout 10 --command-json '["node","test.js"]'`;
  assert.deepEqual(hook(f, 'codex', 'guard', payload(text)), {});
  assert.ok(denied(hook(f, 'codex', 'guard', payload(text.replace('--timeout 10', '--timeout 0')))));
  assert.ok(denied(hook(f, 'codex', 'guard', payload(text.replace(f.file, `${f.file}.other`)))));
});
test('resume injeta autorizacao ja dada, idioma e proxima acao', () => {
  const f = init(fixture()); ok(call('ledger', 'authorize', '--file', f.file, '--item', 'execute', '--quote', 'pode executar', '--date', '2026-10-13T12:00:00Z'));
  const result = hook(f, 'codex', 'resume', {});
  const text = result.hookSpecificOutput?.additionalContext;
  assert.equal(typeof text, 'string');
  assert.equal(result.hookSpecificOutput.hookEventName, 'SessionStart');
  assert.ok(text.includes('pode executar')); assert.ok(text.includes('pt-BR')); assert.ok(text.includes('Conferir resultado'));
});
test('hosts removidos nao dirigem mais o guard nem o resume', () => {
  const f = init(fixture());
  for (const host of ['hermes', 'antigravity']) {
    assert.ok(hostRefused(hookRaw(f, host, 'guard', payload('node tests.js'))), `${host} nao pode mais liberar o guard`);
    assert.ok(hostRefused(hookRaw(f, host, 'guard', payload(`rm -rf "${f.repo}"`))), `${host} nao pode mais ser consultado no guard`);
    assert.ok(hostRefused(hookRaw(f, host, 'resume', {})), `${host} nao pode mais injetar contexto de retomada`);
    // The old Antigravity payload shape must not become a second accepted protocol.
    assert.ok(hostRefused(hookRaw(f, host, 'guard', { toolCall: { name: 'run_command', args: { CommandLine: 'node tests.js' } } })));
  }
  assert.equal(fs.readFileSync(path.join(f.repo, 'work.txt'), 'utf8'), '42\n');
});
test('reviewer e escrita fora da tarefa negados; edicao de path owned permitida', () => {
  const f = init(fixture());
  const input = { tool_name: 'apply_patch', tool_input: { command: '*** Begin Patch\n*** Update File: work.txt\n@@\n-42\n+43\n*** End Patch' } };
  assert.deepEqual(hook(f, 'codex', 'guard', input), {});
  assert.ok(denied(hook(f, 'codex', 'guard', input, ['--role', 'reviewer'])));
  input.tool_input.command = input.tool_input.command.replace('work.txt', '../outside.txt');
  assert.ok(denied(hook(f, 'codex', 'guard', input)));
});
test('commit via watcher continua negado sem gate e payload desconhecido falha fechado', () => {
  const f = init(fixture()), table = path.join(f.root, 'table.md'); write(table, 'sem prova');
  const text = `node "${path.join(scripts, 'wf-watch.mjs')}" --ledger "${f.file}" --timeout 10 --command-json '["git","commit","-m","synthetic"]'`;
  assert.ok(denied(hook(f, 'codex', 'guard', payload(text), ['--table', table])));
  assert.ok(denied(hook(f, 'codex', 'guard', { tool_name: 'terminal' })));
  assert.ok(denied(hook(f, 'codex', 'guard', { tool_name: 'Bash', tool_input: 'not-an-object' })));
  assert.ok(denied(hook(f, 'codex', 'guard', {})));
});
// `--event handoff` is the Codex PostCompact hook of references/hooks.md: it runs the real
// passagem writer and answers with the PostCompact context. Everything it writes (the passagem
// file and the book update) stays inside the fixture's temporary root; nothing outside it.
test('handoff escreve a passagem ao lado do livro e responde como PostCompact', () => {
  const f = init(fixture());
  const result = hook(f, 'codex', 'handoff', {}, ['--compacted']);
  assert.equal(result.hookSpecificOutput?.hookEventName, 'PostCompact');
  const text = result.hookSpecificOutput.additionalContext;
  assert.equal(typeof text, 'string');
  const answer = /^Passagem: (.+)\. Recomendar sessao nova; idioma pt-BR\.$/.exec(text);
  assert.ok(answer, `resposta de handoff inesperada: ${text}`);
  const output = answer[1];
  assert.ok(output.startsWith(f.root + path.sep), `passagem fora da pasta do livro: ${output}`);
  const passagem = fs.readFileSync(output, 'utf8');
  assert.match(passagem, /^# Passagem: fixture/, 'a passagem precisa citar o livro');
  assert.match(passagem, /Compactacoes acumuladas nesta sessao: 1;/, '--compacted conta a compactacao');
  const book = read(f.file);
  assert.equal(book.compactions, 1, 'o contador de compactacoes persiste no livro');
  assert.equal(book.lastHandoff.output, output, 'o livro registra a passagem gerada');
});
// `--event gate` runs the real wf-gate check: an approved book with the exact table passes as
// "no objection" ({}), and a table that no longer matches the book is refused fail-closed
// instead of letting the commit through.
test('gate roda o wf-gate de verdade: livro aprovado passa e tabela velha recusa', () => {
  const f = ready(fixture());
  assert.deepEqual(hook(f, 'codex', 'gate', {}, ['--table', f.table]), {});
  write(f.table, 'sem prova');
  const verdict = hook(f, 'codex', 'gate', {}, ['--table', f.table]);
  assert.ok(denied(verdict), 'gate nao pode liberar com tabela desatualizada');
  assert.match(verdict.hookSpecificOutput.permissionDecisionReason, /Tabela exigencia -> onde -> teste/);
});
