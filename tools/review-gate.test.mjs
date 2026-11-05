import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const script = new URL('./review-gate.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');

test('documented receipt depth matches the enforced maximum', () => {
  const source = readFileSync(script, 'utf8');
  assert.match(source, /profundidade=<0-2>/);
  assert.doesNotMatch(source, /profundidade=<0-3>/);
  assert.doesNotMatch(source, /profundidade=<0-4>/);
});

const TOPO = 'topologia etapa=2 frentes=api,testes paralelas=2 despachados=1 profundidade=1 nao_divididas=nenhuma';
const SINGLE = 'topologia etapa=1 frentes=a paralelas=1 despachados=0 profundidade=0 nao_divididas=a:unica';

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

function conflictedRepo() {
  const dir = repo();
  const base = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
  execFileSync('git', ['checkout', '-q', '-b', 'feature'], { cwd: dir });
  writeFileSync(join(dir, 'a.txt'), 'feature\n');
  execFileSync('git', ['commit', '-q', '-am', 'feature'], { cwd: dir });
  execFileSync('git', ['checkout', '-q', base], { cwd: dir });
  writeFileSync(join(dir, 'a.txt'), 'base branch\n');
  execFileSync('git', ['commit', '-q', '-am', 'base edit'], { cwd: dir });
  try {
    execFileSync('git', ['merge', 'feature'], { cwd: dir, encoding: 'utf8' });
  } catch {
    // Expected: the merge stops with an unmerged index.
  }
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

function recordApproved(dir, topologia = TOPO) {
  return run(dir, ['record', '--verdict', 'APROVADA', '--reviewer', 'rev-1', '--topologia', topologia]);
}

function stageChange(dir, content) {
  writeFileSync(join(dir, 'a.txt'), content);
  execFileSync('git', ['add', '-A'], { cwd: dir });
}

function patchReceipt(dir, patch) {
  const path = join(dir, '.git', 'review-receipt.json');
  const receipt = JSON.parse(readFileSync(path, 'utf8'));
  patch(receipt);
  writeFileSync(path, `${JSON.stringify(receipt, null, 2)}\n`, 'utf8');
}

// A malformed topologia must be rejected by both surfaces: check on an existing
// receipt and record on a new one, with exit 1 and exit 2 respectively.
function assertBlocked(topologia, pattern) {
  const dir = repo();
  try {
    stageChange(dir, 'v2\n');
    assert.equal(recordApproved(dir).code, 0);
    patchReceipt(dir, (receipt) => {
      receipt.topologia = topologia;
    });
    const checked = run(dir, ['check']);
    assert.equal(checked.code, 1, `check deveria bloquear ${JSON.stringify(topologia)}`);
    assert.match(checked.stderr, pattern);
    const recorded = run(dir, ['record', '--verdict', 'APROVADA', '--reviewer', 'rev-2', '--topologia', topologia]);
    assert.equal(recorded.code, 2, `record deveria rejeitar ${JSON.stringify(topologia)}`);
    assert.match(recorded.stderr, pattern);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function assertAccepted(topologia) {
  const dir = repo();
  try {
    stageChange(dir, 'v2\n');
    const recorded = recordApproved(dir, topologia);
    assert.equal(recorded.code, 0, `record deveria aceitar ${JSON.stringify(topologia)}`);
    const checked = run(dir, ['check']);
    assert.equal(checked.code, 0, `check deveria aceitar ${JSON.stringify(topologia)}`);
    return checked.stdout;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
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

test('passes with APROVADA and topologia for the staged tree', () => {
  const dir = repo();
  try {
    stageChange(dir, 'v2\n');
    assert.equal(recordApproved(dir).code, 0);
    assert.equal(run(dir, ['check']).code, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('record accepts a receipt without topologia', () => {
  const dir = repo();
  try {
    stageChange(dir, 'v2\n');
    const recorded = run(dir, ['record', '--verdict', 'APROVADA', '--reviewer', 'rev-1']);
    assert.equal(recorded.code, 0);
    const receipt = JSON.parse(readFileSync(join(dir, '.git', 'review-receipt.json'), 'utf8'));
    assert.equal('topologia' in receipt, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('check passes on a receipt without topologia', () => {
  const dir = repo();
  try {
    stageChange(dir, 'v2\n');
    assert.equal(run(dir, ['record', '--verdict', 'APROVADA', '--reviewer', 'rev-1']).code, 0);
    const checked = run(dir, ['check']);
    assert.equal(checked.code, 0);
    assert.deepEqual(JSON.parse(checked.stdout), { ok: true, verdict: 'APROVADA', reviewer: 'rev-1' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('record rejects a malformed topologia', () => {
  const dir = repo();
  try {
    stageChange(dir, 'v2\n');
    const malformed = run(dir, ['record', '--verdict', 'APROVADA', '--reviewer', 'rev-1', '--topologia', 'topologia etapa=7 frentes=api paralelas=1 despachados=0 profundidade=1 nao_divididas=nenhuma']);
    assert.equal(malformed.code, 2);
    assert.match(malformed.stderr, /topologia invalida/);
    assert.equal(existsSync(join(dir, '.git', 'review-receipt.json')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('check rejects a malformed topologia stored in an existing receipt', () => {
  const dir = repo();
  try {
    stageChange(dir, 'v2\n');
    assert.equal(recordApproved(dir).code, 0);
    patchReceipt(dir, (receipt) => {
      receipt.topologia = 'topologia etapa=7 frentes=api paralelas=1 despachados=0 profundidade=1 nao_divididas=nenhuma';
    });
    const result = run(dir, ['check']);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /topologia invalida/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('blocks a topologia missing a key', () => {
  const dir = repo();
  try {
    stageChange(dir, 'v2\n');
    assert.equal(recordApproved(dir).code, 0);
    patchReceipt(dir, (receipt) => {
      receipt.topologia = 'topologia frentes=api paralelas=1 despachados=0 profundidade=1 nao_divididas=nenhuma';
    });
    const result = run(dir, ['check']);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /faltam as chaves etapa/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('blocks a motivo fora da forma', () => {
  const dir = repo();
  try {
    stageChange(dir, 'v2\n');
    assert.equal(recordApproved(dir).code, 0);
    patchReceipt(dir, (receipt) => {
      receipt.topologia = 'topologia etapa=2 frentes=api,testes paralelas=2 despachados=1 profundidade=1 nao_divididas=api';
    });
    const result = run(dir, ['check']);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /nao_divididas/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('blocks etapa fora de 1..6', () => {
  const dir = repo();
  try {
    stageChange(dir, 'v2\n');
    assert.equal(recordApproved(dir).code, 0);
    patchReceipt(dir, (receipt) => {
      receipt.topologia = 'topologia etapa=7 frentes=api paralelas=1 despachados=0 profundidade=1 nao_divididas=nenhuma';
    });
    const result = run(dir, ['check']);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /etapa/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('blocks non-integer counts and depth out of 0..2', () => {
  const dir = repo();
  try {
    stageChange(dir, 'v2\n');
    assert.equal(recordApproved(dir).code, 0);
    patchReceipt(dir, (receipt) => {
      receipt.topologia = 'topologia etapa=2 frentes=api paralelas=x despachados=0 profundidade=1 nao_divididas=nenhuma';
    });
    assert.equal(run(dir, ['check']).code, 1);
    patchReceipt(dir, (receipt) => {
      receipt.topologia = 'topologia etapa=2 frentes=api paralelas=1 despachados=0 profundidade=3 nao_divididas=nenhuma';
    });
    const result = run(dir, ['check']);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /profundidade deve ser inteiro de 0 a 2/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('blocks a stale receipt after a new edit', () => {
  const dir = repo();
  try {
    stageChange(dir, 'v2\n');
    assert.equal(recordApproved(dir).code, 0);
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
    assert.equal(run(dir, ['record', '--verdict', 'PARCIAL', '--reviewer', 'rev-1', '--topologia', TOPO]).code, 0);
    assert.equal(run(dir, ['check']).code, 1);
    assert.equal(recordApproved(dir).code, 0);
    assert.equal(run(dir, ['record', '--verdict', 'REPROVADA', '--reviewer', 'rev-1', '--topologia', TOPO]).code, 0);
    assert.equal(run(dir, ['check']).code, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('requires a named reviewer', () => {
  const dir = repo();
  try {
    stageChange(dir, 'v2\n');
    assert.equal(run(dir, ['record', '--verdict', 'APROVADA', '--topologia', TOPO]).code, 2);
    assert.equal(run(dir, ['record', '--verdict', 'APROVADA', '--reviewer', 'desconhecido', '--topologia', TOPO]).code, 2);
    assert.equal(existsSync(join(dir, '.git', 'review-receipt.json')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('check rejects a receipt whose named reviewer was removed or blanked', () => {
  for (const patch of [
    (receipt) => {
      delete receipt.reviewer;
    },
    (receipt) => {
      receipt.reviewer = '';
    },
    (receipt) => {
      receipt.reviewer = '   ';
    },
    (receipt) => {
      receipt.reviewer = 'desconhecido';
    },
    (receipt) => {
      receipt.reviewer = 42;
    },
  ]) {
    const dir = repo();
    try {
      stageChange(dir, 'v2\n');
      assert.equal(recordApproved(dir).code, 0);
      // Sanity: the untouched receipt passes, so the rejection is the patch.
      assert.equal(run(dir, ['check']).code, 0);
      patchReceipt(dir, patch);
      const result = run(dir, ['check']);
      assert.equal(result.code, 1, 'a receipt without a named reviewer must not pass');
      assert.match(result.stderr, /revisor nomeado/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('check rejects a non-string topologia instead of skipping the validator', () => {
  for (const value of [{ etapa: 1 }, ['topologia'], 7, true]) {
    const dir = repo();
    try {
      stageChange(dir, 'v2\n');
      assert.equal(recordApproved(dir).code, 0);
      patchReceipt(dir, (receipt) => {
        receipt.topologia = value;
      });
      const result = run(dir, ['check']);
      assert.equal(result.code, 1, `topologia=${JSON.stringify(value)} must not pass`);
      assert.match(result.stderr, /topologia invalida/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('accepts the canonical single-front topologia', () => {
  assertAccepted(SINGLE);
});

test('accepts a valid receipt at depth 2', () => {
  assertAccepted('topologia etapa=6 frentes=a,b paralelas=2 despachados=2 profundidade=2 nao_divididas=nenhuma');
});

test('accepts a motivo outside the closed vocabulary (shape-only boundary)', () => {
  // The gate owns the shape, the rules text owns the vocabulary: any well-formed
  // token passes here even if the rules text would reject the motive.
  assertAccepted('topologia etapa=6 frentes=a,b paralelas=2 despachados=2 profundidade=2 nao_divididas=a:motivo_inventado');
});

// One test per motive of the closed set: acceptance must cover every normative
// token, including "budget=0", without hardcoding the vocabulary in the tool.
for (const motivo of ['unica', 'dependente', 'escrita_compartilhada', 'sequenciada', 'capacidade', 'budget=0', 'limite_profundidade', 'instrucao_usuario']) {
  test(`accepts the normative motive ${motivo}`, () => {
    assertAccepted(`topologia etapa=6 frentes=api paralelas=1 despachados=0 profundidade=2 nao_divididas=api:${motivo}`);
  });
}

test('success output is exactly {ok,verdict,reviewer}', () => {
  const dir = repo();
  try {
    stageChange(dir, 'v2\n');
    assert.equal(recordApproved(dir).code, 0);
    const result = run(dir, ['check']);
    assert.equal(result.code, 0);
    assert.deepEqual(JSON.parse(result.stdout), { ok: true, verdict: 'APROVADA', reviewer: 'rev-1' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('rejects a line that does not start with topologia', () => {
  assertBlocked('etapa=1 frentes=a paralelas=1 despachados=0 profundidade=0 nao_divididas=a:unica', /comecar com "topologia"/);
});

test('rejects a field without "="', () => {
  assertBlocked('topologia etapa=1 frentes=a paralelas 1 despachados=0 profundidade=0 nao_divididas=a:unica', /campo fora da forma/);
});

test('rejects an unknown key', () => {
  assertBlocked('topologia etapa=1 frentes=a paralelas=1 despachados=0 profundidade=0 nao_divididas=a:unica extra=x', /chave desconhecida: extra/);
});

test('rejects a repeated key', () => {
  assertBlocked('topologia etapa=1 etapa=1 frentes=a paralelas=1 despachados=0 profundidade=0 nao_divididas=a:unica', /chave repetida: etapa/);
});

test('rejects keys out of order', () => {
  assertBlocked('topologia frentes=a etapa=1 paralelas=1 despachados=0 profundidade=0 nao_divididas=a:unica', /ordem das chaves/);
});

test('rejects empty frentes', () => {
  assertBlocked('topologia etapa=1 frentes= paralelas=1 despachados=0 profundidade=0 nao_divididas=a:unica', /frentes deve listar/);
});

test('rejects an empty item in frentes', () => {
  assertBlocked('topologia etapa=1 frentes=a, paralelas=1 despachados=0 profundidade=0 nao_divididas=a:unica', /frentes deve listar/);
});

test('rejects an entry with two colons in nao_divididas', () => {
  assertBlocked('topologia etapa=1 frentes=a paralelas=1 despachados=0 profundidade=0 nao_divididas=a:motivo:extra', /nao_divididas deve ser/);
});

test('rejects etapa=0', () => {
  assertBlocked('topologia etapa=0 frentes=a paralelas=1 despachados=0 profundidade=0 nao_divididas=a:unica', /etapa deve ser inteiro de 1 a 6/);
});

test('rejects a negative count', () => {
  assertBlocked('topologia etapa=1 frentes=a paralelas=1 despachados=-1 profundidade=0 nao_divididas=a:unica', /despachados deve ser inteiro nao negativo/);
});

test('rejects a fractional despachados', () => {
  assertBlocked('topologia etapa=1 frentes=a paralelas=1 despachados=1.5 profundidade=0 nao_divididas=a:unica', /despachados deve ser inteiro nao negativo/);
});

test('rejects paralelas below 1', () => {
  assertBlocked('topologia etapa=1 frentes=a paralelas=0 despachados=0 profundidade=0 nao_divididas=a:unica', /paralelas deve ser pelo menos 1/);
});

test('rejects paralelas above the number of frentes', () => {
  assertBlocked('topologia etapa=1 frentes=a,b paralelas=3 despachados=0 profundidade=0 nao_divididas=nenhuma', /paralelas nao pode exceder/);
});

test('rejects uppercase fronts', () => {
  assertBlocked('topologia etapa=1 frentes=Api paralelas=1 despachados=0 profundidade=0 nao_divididas=nenhuma', /frente fora da forma ascii minuscula/);
});

test('rejects a front name containing "="', () => {
  assertBlocked('topologia etapa=1 frentes=a=b paralelas=1 despachados=0 profundidade=0 nao_divididas=nenhuma', /frente fora da forma ascii minuscula: a=b/);
});

test('rejects accented motives', () => {
  assertBlocked('topologia etapa=1 frentes=api paralelas=1 despachados=0 profundidade=0 nao_divididas=api:única', /motivo fora da forma ascii minuscula/);
});

test('rejects a line break', () => {
  assertBlocked('topologia etapa=1 frentes=a paralelas=1 despachados=0 profundidade=0 nao_divididas=a:unica\n', /sem quebra de linha/);
  assertBlocked('topologia etapa=1\nfrentes=a paralelas=1 despachados=0 profundidade=0 nao_divididas=a:unica', /sem quebra de linha/);
});

test('blocks an unreadable receipt', () => {
  const dir = repo();
  try {
    stageChange(dir, 'v2\n');
    writeFileSync(join(dir, '.git', 'review-receipt.json'), '{not json', 'utf8');
    const result = run(dir, ['check']);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /recibo ilegivel/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('fails closed when git write-tree cannot read the index', () => {
  const dir = conflictedRepo();
  try {
    const recorded = run(dir, ['record', '--verdict', 'APROVADA', '--reviewer', 'rev-1', '--topologia', TOPO]);
    assert.equal(recorded.code, 1);
    assert.match(recorded.stderr, /arvore preparada/);
    assert.doesNotMatch(recorded.stderr, /\n\s+at /);
    const receipt = { tree: 'x', verdict: 'APROVADA', reviewer: 'rev-1', topologia: TOPO };
    writeFileSync(join(dir, '.git', 'review-receipt.json'), `${JSON.stringify(receipt, null, 2)}\n`, 'utf8');
    const checked = run(dir, ['check']);
    assert.equal(checked.code, 1);
    assert.match(checked.stderr, /arvore preparada/);
    assert.doesNotMatch(checked.stderr, /\n\s+at /);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
