import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fixture, init, call, ok, refused, read, write, command, scripts } from './wf-helpers.mjs';

test('handoff conserva meta, origem, autorizacao, idioma e proximo passo', () => {
  const f = init(fixture()), output = path.join(f.root, 'stage.md');
  ok(call('ledger', 'authorize', '--file', f.file, '--item', 'execute', '--quote', 'pode executar', '--date', '2026-10-13T12:00:00Z'));
  const result = JSON.parse(ok(call('handoff', '--ledger', f.file, '--output', output, '--stage', 'testes')).out);
  const text = fs.readFileSync(output, 'utf8');
  for (const value of ['Entregar valor 42', 'Teste sintetico', 'pode executar', 'pt-BR', 'Conferir resultado', 'wf-ledger show']) assert.ok(text.includes(value), value);
  assert.equal(result.recommendNewSession, true); assert.equal(read(f.file).lastHandoff.output, output);
});
test('N=3 compactacoes recomenda sessao nova e mantem arquivos anteriores', () => {
  const f = init(fixture());
  for (let i = 1; i <= 3; i++) {
    const result = JSON.parse(ok(call('handoff', '--ledger', f.file, '--output', path.join(f.root, `${i}.md`), '--compacted')).out);
    assert.equal(result.compactions, i); assert.equal(result.thresholdReached, i === 3);
  }
  assert.ok(fs.existsSync(path.join(f.root, '1.md')));
});
test('handoff nunca sobrescreve livro, passagem existente ou arquivo fora da pasta', () => {
  const f = init(fixture()), before = fs.readFileSync(f.file);
  refused(call('handoff', '--ledger', f.file, '--output', f.file), /sobrescrever/);
  refused(call('handoff', '--ledger', f.file, '--output', path.join(path.dirname(f.root), 'outside.md')), /pasta/);
  assert.deepEqual(fs.readFileSync(f.file), before);
  const output = path.join(f.root, 'once.md'); write(output, 'historico');
  refused(call('handoff', '--ledger', f.file, '--output', output)); assert.equal(fs.readFileSync(output, 'utf8'), 'historico');
});
test('PowerShell e Git Bash no Windows leem o mesmo livro pelas entradas publicas', { skip: process.platform !== 'win32' }, () => {
  const f = init(fixture());
  const ps = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const p = ok(command(ps, ['-NoProfile', '-File', path.join(scripts, 'wf.ps1'), 'ledger', 'show', '--file', f.file]));
  const b = ok(command('C:/Program Files/Git/bin/bash.exe', [path.join(scripts, 'wf').replaceAll('\\', '/'), 'ledger', 'show', '--file', f.file.replaceAll('\\', '/')]));
  assert.deepEqual(JSON.parse(p.out), JSON.parse(b.out)); assert.equal(JSON.parse(p.out).id, 'fixture');
});
