import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fixture, init, call, ok, refused, read, write, watch, assertion, hash } from './wf-helpers.mjs';

test('watch exige prazo antes de executar', () => {
  const f = init(fixture());
  refused(call('watch', '--ledger', f.file, '--command-json', JSON.stringify(assertion(f))), /timeout/);
  assert.equal(read(f.file).runs.length, 0);
});
test('watch registra execucao real, saida e conteudo testado', () => {
  const f = init(fixture()); ok(watch(f, assertion(f), ['--test', 'result']));
  const run = read(f.file).runs[0]; assert.equal(run.exitCode, 0); assert.equal(run.unchanged, true);
  assert.equal(fs.readFileSync(run.stdout, 'utf8').trim(), 'result=42');
  assert.ok(run.timeoutSeconds > 0); assert.ok(run.snapshot['work.txt']);
});
// Validade por suite: o registro guarda, alem do `configSha256` global (proveniencia), o hash da
// DEFINICAO da suite executada. Sem o campo, o gate nao teria como distinguir "mudou a suite que eu
// rodei" de "mudou outra suite" e voltaria a invalidar tudo.
test('watch grava o hash da suite executada, alem do hash global da configuracao', () => {
  const f = init(fixture()), file = path.join(f.repo, '.workflows.json');
  write(file, { version: 1, tests: {
    alfa: { command: assertion(f), timeoutSeconds: 30, paths: ['work.txt'] },
    beta: { command: assertion(f), timeoutSeconds: 30, paths: ['outro.txt'] } } });
  ok(call('watch', '--ledger', f.file, '--project-test', 'alfa', '--timeout', '20'));
  const run = read(f.file).runs[0];
  assert.ok(run.configSha256, 'o hash global continua gravado (proveniencia)');
  assert.ok(run.suiteSha256, 'o hash da suite executada e gravado');
  assert.notEqual(run.suiteSha256, run.configSha256, 'sao hashes de coisas diferentes');
  // O hash gravado e o da DEFINICAO de `alfa`: mudar so `beta` nao muda o hash de `alfa`.
  const antes = run.suiteSha256;
  write(file, { version: 1, tests: {
    alfa: { command: assertion(f), timeoutSeconds: 30, paths: ['work.txt'] },
    beta: { command: assertion(f), timeoutSeconds: 45, paths: ['outro.txt'] } } });
  ok(call('watch', '--ledger', f.file, '--project-test', 'alfa', '--timeout', '20'));
  assert.equal(read(f.file).runs.at(-1).suiteSha256, antes, 'mudar OUTRA suite nao muda o hash de alfa');
  assert.notEqual(read(f.file).runs.at(-1).configSha256, run.configSha256, 'o hash global mudou');
});
test('watch grava suiteSha256 nulo para execucao sem suite declarada', () => {
  const f = init(fixture()); ok(watch(f, assertion(f)));
  assert.equal(read(f.file).runs[0].suiteSha256, null);
});
test('watch encerra pai, filho e neto ao estourar o prazo', () => {
  const f = init(fixture());
  const leaf = "console.log(process.pid);setInterval(()=>{},1000)";
  const child = `const{spawn}=require('child_process');console.log(process.pid);spawn(process.execPath,['-e',${JSON.stringify(leaf)}],{stdio:'inherit'});setInterval(()=>{},1000)`;
  const parent = `const{spawn}=require('child_process');console.log(process.pid);spawn(process.execPath,['-e',${JSON.stringify(child)}],{stdio:'inherit'});setInterval(()=>{},1000)`;
  const result = call('watch', '--ledger', f.file, '--timeout', '0.8', '--command-json', JSON.stringify([process.execPath, '-e', parent]));
  assert.equal(result.code, 124, result.err);
  const run = read(f.file).runs[0]; assert.equal(run.timedOut, true);
  const pids = fs.readFileSync(run.stdout, 'utf8').trim().split(/\s+/).map(Number);
  assert.equal(pids.length, 3, 'arvore realmente iniciou');
  for (const pid of pids) assert.throws(() => process.kill(pid, 0), `processo ${pid} precisa estar encerrado`);
});
test('watch mata descendente mesmo se pai sai primeiro', () => {
  const f = init(fixture());
  const parent = "const{spawn}=require('child_process');const c=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});console.log(c.pid);process.exit(0)";
  ok(watch(f, [process.execPath, '-e', parent]));
  const pid = Number(fs.readFileSync(read(f.file).runs[0].stdout, 'utf8').trim());
  assert.ok(pid > 0); assert.throws(() => process.kill(pid, 0));
});
test('duas falhas consecutivas avisam e terceira tentativa identica nao inicia', () => {
  const f = init(fixture()), argv = [process.execPath, '-e', 'process.exit(3)'];
  assert.equal(watch(f, argv).code, 3);
  const second = watch(f, argv); assert.equal(second.code, 3); assert.match(second.err, /2 vezes/);
  refused(watch(f, argv), /2 vezes/); assert.equal(read(f.file).runs.length, 2);
  ok(watch(f, assertion(f))); assert.equal(read(f.file).runs.length, 3);
});
test('guard atua antes da execucao destrutiva', () => {
  const f = init(fixture());
  refused(watch(f, ['rm', '-rf', f.repo]), /scratch/);
  assert.equal(read(f.file).runs.length, 0); assert.equal(fs.readFileSync(path.join(f.repo, 'work.txt'), 'utf8'), '42\n');
});
test('Windows PowerShell encontra seus comandos nativos, sem herdar modulo incompativel do host', { skip: process.platform !== 'win32' }, () => {
  const f = init(fixture()), work = path.join(f.repo, 'work.txt');
  const ps = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  ok(watch(f, [ps, '-NoProfile', '-Command', `Get-FileHash -LiteralPath '${work}'`]));
  assert.ok(fs.readFileSync(read(f.file).runs[0].stdout, 'utf8').includes(hash(fs.readFileSync(work)).toUpperCase()));
});
test('falha ao iniciar tambem persiste e terceira tentativa e recusada', () => {
  const f = init(fixture()), argv = ['wf-intentionally-missing-executable'];
  assert.notEqual(watch(f, argv).code, 0); assert.notEqual(watch(f, argv).code, 0);
  refused(watch(f, argv), /2 vezes/); assert.equal(read(f.file).runs.length, 2);
  assert.equal(read(f.file).runs[0].exitCode, 125);
});
