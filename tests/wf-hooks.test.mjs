import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { fixture, init, scripts, command, ok, call, write } from './wf-helpers.mjs';

function hook(f, host, event, payload, more = []) {
  return JSON.parse(ok(command(process.execPath, [path.join(scripts, 'wf-hook.mjs'), '--host', host,
    '--event', event, '--ledger', f.file, ...more], undefined, JSON.stringify(payload))).out);
}
const denied = r => r.action === 'block' || r.decision === 'deny' || r.hookSpecificOutput?.permissionDecision === 'deny';
const payload = (host, command) => host === 'antigravity' ? { toolCall: { name: 'run_command', args: { CommandLine: command } } }
  : { tool_name: host === 'codex' ? 'Bash' : 'terminal', tool_input: { command } };
test('tres protocolos oficiais negam terminal cru sem prazo e comando destrutivo', () => {
  const f = init(fixture());
  for (const host of ['codex', 'hermes', 'antigravity']) {
    assert.ok(denied(hook(f, host, 'guard', payload(host, `rm -rf "${f.repo}"`))));
    assert.ok(denied(hook(f, host, 'guard', payload(host, 'node tests.js'))));
  }
  assert.equal(fs.readFileSync(path.join(f.repo, 'work.txt'), 'utf8'), '42\n');
});
test('guard libera apenas watcher conhecido, prazo positivo e mesmo livro', () => {
  const f = init(fixture());
  const text = `node "${path.join(scripts, 'wf-watch.mjs')}" --ledger "${f.file}" --timeout 10 --command-json '["node","test.js"]'`;
  for (const host of ['codex', 'hermes', 'antigravity']) {
    assert.deepEqual(hook(f, host, 'guard', payload(host, text)), host === 'antigravity' ? { decision: 'allow' } : {});
  }
  assert.ok(denied(hook(f, 'codex', 'guard', payload('codex', text.replace('--timeout 10', '--timeout 0')))));
});
test('resume injeta autorizacao ja dada, idioma e proxima acao nos protocolos oficiais', () => {
  const f = init(fixture()); ok(call('ledger', 'authorize', '--file', f.file, '--item', 'execute', '--quote', 'pode executar', '--date', '2026-10-13T12:00:00Z'));
  for (const host of ['codex', 'hermes', 'antigravity']) {
    const result = hook(f, host, 'resume', {});
    const text = host === 'antigravity' ? result.injectSteps?.[0]?.ephemeralMessage
      : host === 'codex' ? result.hookSpecificOutput?.additionalContext : result.context;
    assert.equal(typeof text, 'string');
    if (host === 'antigravity') assert.deepEqual(result, { injectSteps: [{ ephemeralMessage: text }] });
    assert.ok(text.includes('pode executar')); assert.ok(text.includes('pt-BR')); assert.ok(text.includes('Conferir resultado'));
  }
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
  assert.ok(denied(hook(f, 'codex', 'guard', payload('codex', text), ['--table', table])));
  assert.ok(denied(hook(f, 'hermes', 'guard', { tool_name: 'terminal' })));
});
