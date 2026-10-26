#!/usr/bin/env node
// Tests for rules-sync.mjs and rules-sync-check.mjs. Every test runs inside a
// temporary host root; the real ~/.dsh and ~/.codex are never touched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { syncRules } from './rules-sync.mjs';
import { checkRulesSync } from './rules-sync-check.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const syncScript = join(repoRoot, 'tools', 'rules-sync.mjs');
const checkScript = join(repoRoot, 'tools', 'rules-sync-check.mjs');
const files = ['AGENTS.md', 'RULES-plan.md', 'RULES-code.md', 'RULES-research.md', 'RULES-review.md', 'RULES-delegate.md'];
const START = '<!-- WORKFLOWS_START -->';
const END = '<!-- WORKFLOWS_END -->';

function run(script, args = []) {
  try {
    const stdout = execFileSync(process.execPath, [script, ...args], {
      env: { ...process.env, DSH_HOME: '', CODEX_HOME: '' },
      encoding: 'utf8',
    });
    return { code: 0, stdout };
  } catch (error) {
    return { code: error.status ?? 1, stdout: `${error.stdout ?? ''}${error.stderr ?? ''}` };
  }
}

function makeRoot() {
  const dir = mkdtempSync(join(tmpdir(), 'rules-sync-'));
  for (const file of files) copyFileSync(join(repoRoot, file), join(dir, file));
  return dir;
}

function repoAgentsBlock() {
  const text = readFileSync(join(repoRoot, 'AGENTS.md'), 'utf8').replace(/\r\n/g, '\n');
  return text.slice(text.indexOf(START), text.indexOf(END) + END.length);
}

function cleanup(dir) {
  rmSync(dir, { recursive: true, force: true });
}

test('check passes when the host root mirrors the repository', () => {
  const root = makeRoot();
  try {
    const { code, stdout } = run(checkScript, ['--root', root]);
    assert.equal(code, 0, stdout);
    assert.match(stdout, /sincronizado: 6 arquivo/);
  } finally {
    cleanup(root);
  }
});

test('check fails when a rule file is stale', () => {
  const root = makeRoot();
  try {
    writeFileSync(join(root, 'RULES-delegate.md'), `${readFileSync(join(root, 'RULES-delegate.md'), 'utf8')}\n- regra antiga\n`);
    const { code, stdout } = run(checkScript, ['--root', root]);
    assert.equal(code, 1, stdout);
    assert.match(stdout, /DIVERGE.*RULES-delegate\.md/);
  } finally {
    cleanup(root);
  }
});

test('check ignores CRLF versus LF and personal text outside the block', () => {
  const root = makeRoot();
  try {
    const agents = readFileSync(join(root, 'AGENTS.md'), 'utf8');
    writeFileSync(join(root, 'AGENTS.md'), `# preferencia pessoal\n\n${agents.replace(/\r?\n/g, '\r\n')}`);
    const { code, stdout } = run(checkScript, ['--root', root]);
    assert.equal(code, 0, stdout);
  } finally {
    cleanup(root);
  }
});

test('check fails when the managed block is missing or duplicated', () => {
  const root = makeRoot();
  try {
    writeFileSync(join(root, 'AGENTS.md'), '# sem marcadores\n');
    let result = run(checkScript, ['--root', root]);
    assert.equal(result.code, 1, result.stdout);
    assert.match(result.stdout, /SEM BLOCO/);

    writeFileSync(join(root, 'AGENTS.md'), `${repoAgentsBlock()}\n${repoAgentsBlock()}\n`);
    result = run(checkScript, ['--root', root]);
    assert.equal(result.code, 1, result.stdout);
    assert.match(result.stdout, /SEM BLOCO/);
  } finally {
    cleanup(root);
  }
});

test('check fails on a host whose managed block is outdated', () => {
  const root = makeRoot();
  try {
    const stale = repoAgentsBlock().replace('## 模式', '## 模式过时');
    writeFileSync(join(root, 'AGENTS.md'), `# pessoal\n\n${stale}\n`);
    const { code, stdout } = run(checkScript, ['--root', root]);
    assert.equal(code, 1, stdout);
    assert.match(stdout, /DIVERGE.*AGENTS\.md/);
  } finally {
    cleanup(root);
  }
});

test('check accepts a rewrite that changed rule wording when host matches', () => {
  // Guards the previous P2: a wording change must not leave an unsolvable red
  // light once the host carries exactly the same bytes as the repository.
  const rewritten = repoAgentsBlock().replace('## 模式', '## 模式过时');
  const delegate = readFileSync(join(repoRoot, 'RULES-delegate.md'), 'utf8').replace(/interrupt_agent/g, 'interrupt');
  const mirror = mkdtempSync(join(tmpdir(), 'rules-sync-mirror-'));
  const host = mkdtempSync(join(tmpdir(), 'rules-sync-host-'));
  try {
    for (const file of files) copyFileSync(join(repoRoot, file), join(mirror, file));
    mkdirSync(join(mirror, 'tools'));
    copyFileSync(join(repoRoot, 'tools', 'rules-sync-check.mjs'), join(mirror, 'tools', 'rules-sync-check.mjs'));
    writeFileSync(join(mirror, 'AGENTS.md'), `${rewritten}\n`);
    writeFileSync(join(mirror, 'RULES-delegate.md'), delegate);
    for (const file of files) copyFileSync(join(mirror, file), join(host, file));
    const { code, stdout } = run(join(mirror, 'tools', 'rules-sync-check.mjs'), ['--root', host]);
    assert.equal(code, 0, stdout);
    assert.match(stdout, /sincronizado/);
  } finally {
    cleanup(mirror);
    cleanup(host);
  }
});

test('check fails when the explicit root does not exist', () => {
  const missing = join(tmpdir(), `rules-sync-ausente-${process.pid}`);
  const { code, stdout } = run(checkScript, ['--root', missing]);
  assert.equal(code, 2, stdout);
  assert.match(stdout, /destino inexistente/);
});

test('check fails when the repository itself is missing a rule file', () => {
  const staged = mkdtempSync(join(tmpdir(), 'rules-sync-semfonte-'));
  const host = makeRoot();
  try {
    mkdirSync(join(staged, 'tools'));
    for (const file of files) {
      if (file === 'RULES-research.md') continue;
      copyFileSync(join(repoRoot, file), join(staged, file));
    }
    copyFileSync(join(repoRoot, 'tools', 'rules-sync-check.mjs'), join(staged, 'tools', 'rules-sync-check.mjs'));
    const { code, stdout } = run(join(staged, 'tools', 'rules-sync-check.mjs'), ['--root', host]);
    assert.equal(code, 2, stdout);
    assert.match(stdout, /arquivo de origem ausente/);
  } finally {
    cleanup(staged);
    cleanup(host);
  }
});

test('check reports a host that lacks a rule file', () => {
  const root = makeRoot();
  try {
    rmSync(join(root, 'RULES-code.md'));
    const { code, stdout } = run(checkScript, ['--root', root]);
    assert.equal(code, 1, stdout);
    assert.match(stdout, /FALTA.*RULES-code\.md/);
    assert.match(stdout, /5 arquivo\(s\) conferido/);
  } finally {
    cleanup(root);
  }
});

test('sync dry run writes nothing', () => {
  const root = makeRoot();
  try {
    writeFileSync(join(root, 'RULES-review.md'), 'antigo\n');
    const before = readFileSync(join(root, 'RULES-review.md'), 'utf8');
    const { code, stdout } = run(syncScript, ['--root', root]);
    assert.equal(code, 0, stdout);
    assert.match(stdout, /PENDENTE/);
    assert.equal(readFileSync(join(root, 'RULES-review.md'), 'utf8'), before);
  } finally {
    cleanup(root);
  }
});

test('sync preserves personal text and CRLF, and is idempotent', () => {
  const root = makeRoot();
  try {
    // The host block must be OUTDATED, otherwise the file is never rewritten and
    // the assertions below prove nothing about preserving personal text.
    const personal = '# minhas notas\n\nSEGREDO PESSOAL: nao apagar\n\n';
    const staleBlock = repoAgentsBlock().replace('## 模式', '## 模式过时').replace(/\r?\n/g, '\r\n');
    writeFileSync(join(root, 'AGENTS.md'), `${personal.replace(/\n/g, '\r\n')}${staleBlock}\r\n`);
    writeFileSync(join(root, 'RULES-delegate.md'), 'antigo\n');
    const first = run(syncScript, ['--apply', '--root', root]);
    assert.equal(first.code, 0, first.stdout);
    assert.match(first.stdout, /atualizar bloco gerenciado de AGENTS\.md/, 'o bloco devia ter sido atualizado');
    const afterFirst = readFileSync(join(root, 'AGENTS.md'), 'utf8');
    assert.match(afterFirst, /SEGREDO PESSOAL: nao apagar/);
    assert.ok(afterFirst.startsWith('# minhas notas\r\n\r\nSEGREDO PESSOAL: nao apagar\r\n\r\n'));
    assert.ok(afterFirst.includes(repoAgentsBlock().replace(/\r?\n/g, '\r\n')));
    assert.ok(!afterFirst.includes('## 模式过时'), 'o bloco antigo devia ter sido substituido');
    assert.equal((afterFirst.match(/SEGREDO PESSOAL/g) ?? []).length, 1, 'personal text must not be duplicated');
    assert.equal(readFileSync(join(root, 'RULES-delegate.md'), 'utf8'), readFileSync(join(repoRoot, 'RULES-delegate.md'), 'utf8').replace(/\r\n/g, '\n'));
    const second = run(syncScript, ['--apply', '--root', root]);
    assert.equal(second.code, 0, second.stdout);
    assert.equal(readFileSync(join(root, 'AGENTS.md'), 'utf8'), afterFirst);
    assert.equal(run(checkScript, ['--root', root]).code, 0);
  } finally {
    cleanup(root);
  }
});

test('sync keeps the dominant newline style of the host', () => {
  const root = makeRoot();
  try {
    // Stale block on purpose: it must be rewritten for the style to matter.
    const personal = ['# notas', '', 'linha um', 'linha dois', ''].join('\n');
    const staleLf = repoAgentsBlock().replace('## 模式', '## 模式过时');
    writeFileSync(join(root, 'AGENTS.md'), `${personal}${staleLf}\n`);
    let result = run(syncScript, ['--apply', '--root', root]);
    assert.equal(result.code, 0, result.stdout);
    assert.match(result.stdout, /atualizar bloco gerenciado de AGENTS\.md/, 'o bloco devia ter sido atualizado');
    let after = readFileSync(join(root, 'AGENTS.md'), 'utf8');
    assert.equal(after.includes('\r\n'), false, 'host em LF deve continuar LF');
    assert.ok(after.includes(repoAgentsBlock()), 'bloco devia estar atualizado');

    const personalCrlf = personal.replace(/\n/g, '\r\n');
    const staleCrlf = repoAgentsBlock().replace('## 模式', '## 模式过时').replace(/\n/g, '\r\n');
    writeFileSync(join(root, 'AGENTS.md'), `${personalCrlf}${staleCrlf}\r\n`);
    result = run(syncScript, ['--apply', '--root', root]);
    assert.equal(result.code, 0, result.stdout);
    after = readFileSync(join(root, 'AGENTS.md'), 'utf8');
    assert.equal((after.match(/(?<!\r)\n/g) ?? []).length, 0, 'host em CRLF deve continuar CRLF');
    assert.ok(after.includes(repoAgentsBlock().replace(/\n/g, '\r\n')), 'bloco devia estar atualizado em CRLF');
  } finally {
    cleanup(root);
  }
});

test('sync refuses a host with duplicated or reversed markers', () => {
  const root = makeRoot();
  try {
    const block = repoAgentsBlock();
    writeFileSync(join(root, 'AGENTS.md'), `SEGREDO\n${block}\n${block}\n`);
    let result = run(syncScript, ['--apply', '--root', root]);
    assert.equal(result.code, 2, result.stdout);
    assert.match(result.stdout, /marcadores/);
    assert.match(readFileSync(join(root, 'AGENTS.md'), 'utf8'), /SEGREDO/);

    writeFileSync(join(root, 'AGENTS.md'), `notas\n${END}\nSEGREDO\n${START}\ncorpo\n`);
    result = run(syncScript, ['--apply', '--root', root]);
    assert.equal(result.code, 2, result.stdout);
    assert.match(readFileSync(join(root, 'AGENTS.md'), 'utf8'), /SEGREDO/);
  } finally {
    cleanup(root);
  }
});

test('sync creates AGENTS.md in a host that has none', () => {
  const root = mkdtempSync(join(tmpdir(), 'rules-sync-vazio-'));
  try {
    const result = run(syncScript, ['--apply', '--root', root]);
    assert.equal(result.code, 0, result.stdout);
    const created = join(root, 'AGENTS.md');
    assert.ok(existsSync(created), 'AGENTS.md deveria existir');
    assert.equal(readFileSync(created, 'utf8'), `${repoAgentsBlock()}\n`);
    assert.equal(run(checkScript, ['--root', root]).code, 0);
  } finally {
    cleanup(root);
  }
});

test('sync rejects --root without a value instead of using the real roots', () => {
  const { code, stdout } = run(syncScript, ['--apply', '--root']);
  assert.equal(code, 2, stdout);
  assert.match(stdout, /--root exige um caminho/);
});

test('syncRules and checkRulesSync sync plugins/dsh-delegation-enforcement to .dsh root but not .codex root, and detect plugin drift', () => {
  const stagedRepo = mkdtempSync(join(tmpdir(), 'rules-sync-plugin-repo-'));
  const hostParent = mkdtempSync(join(tmpdir(), 'rules-sync-plugin-hosts-'));
  const dshRoot = join(hostParent, '.dsh');
  const codexRoot = join(hostParent, '.codex');
  mkdirSync(dshRoot, { recursive: true });
  mkdirSync(codexRoot, { recursive: true });

  try {
    for (const file of files) copyFileSync(join(repoRoot, file), join(stagedRepo, file));
    mkdirSync(join(stagedRepo, 'tools'), { recursive: true });
    copyFileSync(join(repoRoot, 'tools', 'rules-sync.mjs'), join(stagedRepo, 'tools', 'rules-sync.mjs'));
    copyFileSync(join(repoRoot, 'tools', 'rules-sync-check.mjs'), join(stagedRepo, 'tools', 'rules-sync-check.mjs'));

    const pluginSrcDir = join(stagedRepo, 'plugins', 'dsh-delegation-enforcement');
    mkdirSync(pluginSrcDir, { recursive: true });
    const pluginManifest = JSON.stringify({ id: 'dsh-delegation-enforcement', version: '1.0.0' }, null, 2) + '\n';
    const pluginEntry = 'export default function activate() { return true; }\n';
    writeFileSync(join(pluginSrcDir, 'plugin.json'), pluginManifest);
    writeFileSync(join(pluginSrcDir, 'index.mjs'), pluginEntry);

    const syncRes = syncRules({
      repoRoot: stagedRepo,
      roots: [dshRoot, codexRoot],
      env: { DSH_HOME: dshRoot, CODEX_HOME: codexRoot },
      apply: true,
    });
    assert.equal(syncRes.applied, true);

    assert.equal(existsSync(join(dshRoot, 'plugins', 'dsh-delegation-enforcement', 'plugin.json')), true);
    assert.equal(existsSync(join(dshRoot, 'plugins', 'dsh-delegation-enforcement', 'index.mjs')), true);
    assert.equal(readFileSync(join(dshRoot, 'plugins', 'dsh-delegation-enforcement', 'index.mjs'), 'utf8'), pluginEntry);
    assert.equal(existsSync(join(codexRoot, 'plugins', 'dsh-delegation-enforcement')), false);

    const checkOk = checkRulesSync({
      repoRoot: stagedRepo,
      roots: [dshRoot, codexRoot],
      env: { DSH_HOME: dshRoot, CODEX_HOME: codexRoot },
      silent: true,
    });
    assert.equal(checkOk.ok, true);
    assert.equal(checkOk.checked, 6 + 2 + 6);

    // Modify index.mjs in .dsh and verify drift detection
    writeFileSync(join(dshRoot, 'plugins', 'dsh-delegation-enforcement', 'index.mjs'), '// drifted\n');
    const checkDrifted = checkRulesSync({
      repoRoot: stagedRepo,
      roots: [dshRoot, codexRoot],
      env: { DSH_HOME: dshRoot, CODEX_HOME: codexRoot },
      silent: true,
    });
    assert.equal(checkDrifted.ok, false);
    assert.equal(checkDrifted.problems.length, 1);
    assert.equal(checkDrifted.problems[0].kind, 'DIVERGE');
    assert.equal(checkDrifted.problems[0].file, 'plugins/dsh-delegation-enforcement/index.mjs');

    const cliDrift = run(join(stagedRepo, 'tools', 'rules-sync-check.mjs'), ['--root', dshRoot, '--root', codexRoot]);
    assert.equal(cliDrift.code, 1, cliDrift.stdout);
    assert.match(cliDrift.stdout, /DIVERGE.*plugins\/dsh-delegation-enforcement\/index\.mjs/);

    // Remove index.mjs in .dsh and verify missing file detection
    rmSync(join(dshRoot, 'plugins', 'dsh-delegation-enforcement', 'index.mjs'));
    const checkMissing = checkRulesSync({
      repoRoot: stagedRepo,
      roots: [dshRoot, codexRoot],
      env: { DSH_HOME: dshRoot, CODEX_HOME: codexRoot },
      silent: true,
    });
    assert.equal(checkMissing.ok, false);
    assert.equal(checkMissing.problems.length, 1);
    assert.equal(checkMissing.problems[0].kind, 'FALTA');
    assert.equal(checkMissing.problems[0].file, 'plugins/dsh-delegation-enforcement/index.mjs');

    // Re-sync via CLI and verify check passes again
    const cliResync = run(join(stagedRepo, 'tools', 'rules-sync.mjs'), ['--apply', '--root', dshRoot, '--root', codexRoot]);
    assert.equal(cliResync.code, 0, cliResync.stdout);
    const cliCheckAfter = run(join(stagedRepo, 'tools', 'rules-sync-check.mjs'), ['--root', dshRoot, '--root', codexRoot]);
    assert.equal(cliCheckAfter.code, 0, cliCheckAfter.stdout);
  } finally {
    cleanup(stagedRepo);
    cleanup(hostParent);
  }
});
