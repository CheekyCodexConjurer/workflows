import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const script = new URL('./review-gate.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');

function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'review-gate-'));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'p@example.com'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'probe'], { cwd: dir });
  writeFileSync(join(dir, 'a.txt'), 'v1\n');
  execFileSync('git', ['add', '-A'], { cwd: dir });
  execFileSync('git', ['commit', '-q', '-m', 'base'], { cwd: dir });
  return dir;
}

function run(dir, args) {
  try {
    const stdout = execFileSync(process.execPath, [script, ...args], { cwd: dir, encoding: 'utf8' });
    return { code: 0, stdout };
  } catch (error) {
    return { code: error.status ?? 1, stderr: String(error.stderr ?? '') };
  }
}

function stageChange(dir, content) {
  writeFileSync(join(dir, 'a.txt'), content);
  execFileSync('git', ['add', '-A'], { cwd: dir });
}

test('blocks without receipt', () => {
  const dir = repo();
  try {
    stageChange(dir, 'v2\n');
    const result = run(dir, ['check']);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /sem recibo/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('passes with APROVADA for the staged tree', () => {
  const dir = repo();
  try {
    stageChange(dir, 'v2\n');
    assert.equal(run(dir, ['record', '--verdict', 'APROVADA', '--reviewer', 'rev-1']).code, 0);
    assert.equal(run(dir, ['check']).code, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('blocks a stale receipt after a new edit', () => {
  const dir = repo();
  try {
    stageChange(dir, 'v2\n');
    assert.equal(run(dir, ['record', '--verdict', 'APROVADA', '--reviewer', 'rev-1']).code, 0);
    stageChange(dir, 'v3\n');
    const result = run(dir, ['check']);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /outra versao/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('blocks PARCIAL and REPROVADA', () => {
  const dir = repo();
  try {
    stageChange(dir, 'v2\n');
    assert.equal(run(dir, ['record', '--verdict', 'PARCIAL', '--reviewer', 'rev-1']).code, 0);
    assert.equal(run(dir, ['check']).code, 1);
    assert.equal(run(dir, ['record', '--verdict', 'APROVADA', '--reviewer', 'rev-1']).code, 0);
    assert.equal(run(dir, ['record', '--verdict', 'REPROVADA', '--reviewer', 'rev-1']).code, 0);
    assert.equal(run(dir, ['check']).code, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('requires a named reviewer', () => {
  const dir = repo();
  try {
    stageChange(dir, 'v2\n');
    assert.equal(run(dir, ['record', '--verdict', 'APROVADA']).code, 2);
    assert.equal(run(dir, ['record', '--verdict', 'APROVADA', '--reviewer', 'desconhecido']).code, 2);
    assert.equal(existsSync(join(dir, '.git', 'review-receipt.json')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
