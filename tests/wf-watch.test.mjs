import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { fixture, init, call, ok, refused, read, write, watch, assertion, hash, scripts } from './wf-helpers.mjs';
// `taskDiff` e importado pela raiz RESOLVIDA (`WF_SCRIPTS` quando o harness de mutacao aponta para
// uma copia mutada; o checkout do repositorio caso contrario). Um import relativo fixo tornaria a
// funcao invisivel ao harness de mutacao, que troca os scripts por uma copia e espera RED.
const { taskDiff, changedRanges, newControls } = await import(pathToFileURL(path.join(scripts, 'changes.mjs')).href);

// A DIFF OTIMIZADA tem de ser INDISTINGUIVEL da versao arquivo-a-arquivo. A otimizacao troca um
// processo git por arquivo por um processo por corrida de caminhos rastreados consecutivos (medido:
// 43 arquivos 2643 ms -> 233 ms), o que so e legitimo enquanto a saida concatenada for byte a byte a
// mesma, na mesma ordem, com o mesmo conjunto de arquivos. Este caso reconstroi a referencia per-file
// aqui dentro e exige igualdade nos seis formatos que importam: rastreado modificado, nao rastreado,
// binario (rastreado e nao rastreado), diretorio aninhado, deletado e ordem alfabetica do escopo.
test('taskDiff em lote e byte a byte identica a versao arquivo-a-arquivo', () => {
  const f = fixture();
  const repo = f.repo;
  const git = argv => {
    const r = spawnSync('git', ['-C', repo, ...argv], { encoding: 'utf8', windowsHide: true });
    assert.equal(r.status, 0, `git ${argv.join(' ')}: ${r.stderr}`);
    return r;
  };
  const rel = ['alfa.mjs', 'beta.mjs', 'nested/gama.mjs', 'some.mjs', 'bin-rastreado.dat', 'novo.txt', 'bin-novo.dat'];
  fs.mkdirSync(path.join(repo, 'nested'), { recursive: true });
  write(path.join(repo, 'alfa.mjs'), 'export const a = 1;\n');
  write(path.join(repo, 'beta.mjs'), 'export const b = 1;\n');
  write(path.join(repo, 'nested/gama.mjs'), 'export const g = 1;\n');
  write(path.join(repo, 'some.mjs'), 'export const s = 1;\n');
  fs.writeFileSync(path.join(repo, 'bin-rastreado.dat'), Buffer.from([0, 1, 2, 0, 255]));
  git(['init']);
  git(['add', '-A']);
  git(['-c', 'user.email=a@b.c', '-c', 'user.name=t', 'commit', '-m', 'base']);

  // Depois do commit: modifica rastreados, cria nao rastreados, deleta um e altera um binario.
  write(path.join(repo, 'alfa.mjs'), 'export const a = 2;\n');
  write(path.join(repo, 'nested/gama.mjs'), 'export const g = 2;\n');
  fs.unlinkSync(path.join(repo, 'some.mjs'));
  fs.writeFileSync(path.join(repo, 'bin-rastreado.dat'), Buffer.from([0, 9, 9, 0, 254]));
  write(path.join(repo, 'novo.txt'), 'novo\n');
  fs.writeFileSync(path.join(repo, 'bin-novo.dat'), Buffer.from([0, 7]));

  const book = { repo, scope: rel };
  const batched = taskDiff(book);

  // Reference: one `git diff` per tracked path, exactly the semantics the batching replaced.
  const existing = git(['ls-tree', '-r', '--name-only', '-z', 'HEAD']).stdout.split('\0');
  const pieces = [];
  for (const relative of [...rel].sort()) {
    if (existing.includes(relative)) {
      pieces.push(git(['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--unified=0', 'HEAD', '--', relative]).stdout);
    } else {
      const file = path.join(repo, relative);
      if (!fs.existsSync(file)) continue;
      const bytes = fs.readFileSync(file);
      if (bytes.includes(0)) continue;
      const lines = bytes.toString('utf8').split(/\r?\n/); if (lines.at(-1) === '') lines.pop();
      pieces.push(`diff --git a/${relative} b/${relative}\n--- /dev/null\n+++ b/${relative}\n@@ -0,0 +1,${lines.length} @@\n${lines.map(l => `+${l}`).join('\n')}\n`);
    }
  }
  assert.equal(batched, pieces.join(''), 'a saida em lote tem de ser identica a arquivo-a-arquivo');

  // Os consumidores a jusante (selecao por impacto e deteccao de controles) operam sobre o mesmo texto.
  const ranges = changedRanges(batched);
  assert.ok(Object.keys(ranges).length >= 1, 'o diff precisa alimentar changedRanges');
  assert.ok(Array.isArray(newControls(batched)), 'o diff precisa alimentar newControls');
  // Um binario NAO pode virar linhas de patch: nada de arquivo binario nas faixas alteradas.
  assert.equal('bin-novo.dat' in ranges, false, 'adicao binaria nao pode virar patch textual');
  assert.equal('bin-rastreado.dat' in ranges, false, 'binario rastreado nao pode virar patch textual');

  // Controle negativo: inverter a ordem do escopo produziria bytes DIFERENTES, entao o teste acima
  // nao passaria por acidente de ordenacao.
  const reversed = (() => {
    const out = [];
    for (const relative of [...rel].sort()) if (existing.includes(relative)) out.push(git(['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--unified=0', 'HEAD', '--', relative]).stdout);
    return out.reverse().join('');
  })();
  assert.notEqual(batched, reversed, 'controle negativo: a ordem importa e o teste a distingue');

  // As DUAS diferencas deliberadas em relacao ao per-file, pinadas para nao serem silenciosas
  // (achados P3 da revisao independente, ambos sem efeito a jusante):
  //
  // 1) caminho REPETIDO no escopo emite UM pedaco, nao um por ocorrencia -- o mesmo arquivo nao pode
  //    ser duas entregas distintas. O per-file emitia o mesmo diff duas vezes.
  const once = taskDiff({ repo, scope: ['alfa.mjs', 'novo.txt'] });
  const twice = taskDiff({ repo, scope: ['alfa.mjs', 'alfa.mjs', 'novo.txt', 'novo.txt'] });
  assert.equal(twice, once, 'caminho repetido no escopo e normalizado: um pedaco por arquivo');
  assert.equal((twice.match(/^diff --git /gm) || []).length, (once.match(/^diff --git /gm) || []).length,
    'a contagem de arquivos do diff nao muda com repeticao no escopo');
  // Controle negativo: sem normalizacao, o diff repetiria o arquivo e nao seria igual ao de uma vez.
  assert.ok(once.length > 0, 'o cenario do controle precisa produzir diff nao vazio');

  // 2) a ordem dos caminhos entregues ao git tem de ser a MESMA que o git usaria sozinho, o que exige
  //    ordenacao por BYTES UTF-8. Um `.sort()` do JS compara code units UTF-16 e INVERTE a ordem de
  //    nomes fora do BMP: U+FFFD (UTF-8 EF BF BD) vem antes de U+10000 (F0 90 80 80), mas em UTF-16 o
  //    surrogate D800 vindo de U+10000 e MENOR que FFFD. Os dois nomes abaixo discriminam as regras --
  //    nomes acentuados, CJK e latinos concordam em ambas.
  //
  //    Eles ficam NAO RASTREADOS de proposito, porque e exatamente ali que a NOSSA ordenacao decide:
  //    os caminhos rastreados vao para UMA chamada do git e o proprio git os reordena por bytes, logo
  //    a nossa ordenacao e invisivel neles. Os nao rastreados sao emitidos pelo nosso codigo, na
  //    posicao que o nosso `.sort()` escolher -- por isso sao o unico lugar onde o defeito aparece.
  const foraDoBmp = '\u{10000}x.txt', substituto = '\uFFFDx.txt';
  write(path.join(repo, foraDoBmp), 'astral\n');
  write(path.join(repo, substituto), 'substituto\n');
  const escopoOrdenacao = [foraDoBmp, substituto];
  const nosso = taskDiff({ repo, scope: [substituto, foraDoBmp] });
  const posicao = (texto, nome) => texto.indexOf(`a/${nome} b/${nome}`);
  assert.ok(posicao(nosso, foraDoBmp) > 0 && posicao(nosso, substituto) > 0,
    'os dois nomes fora do BMP precisam aparecer no diff');
  assert.equal(nosso.split(`a/${foraDoBmp} b/${foraDoBmp}`).length - 1, 1, 'o nome fora do BMP aparece exatamente uma vez');
  assert.equal(nosso.split(`a/${substituto} b/${substituto}`).length - 1, 1, 'o segundo nome aparece exatamente uma vez');
  assert.ok(escopoOrdenacao.length === 2, 'o cenario de ordenacao usa exatamente os dois nomes');
  // Controle positivo do discriminante: a ordenacao em UTF-16 produziria a ordem INVERSA dos dois
  // nomes, e a implementacao precisa emitir a ordem de BYTES.
  const emUtf16 = [foraDoBmp, substituto].sort();
  const emBytes = [foraDoBmp, substituto].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  assert.notDeepEqual(emUtf16, emBytes, 'controle do teste: os dois nomes precisam discriminar as regras');
  assert.ok(posicao(nosso, emBytes[0]) < posicao(nosso, emBytes[1]),
    'os dois nomes fora do BMP sao emitidos na ordem de BYTES (UTF-8), nao na de code units UTF-16');
  assert.ok(posicao(nosso, emUtf16[0]) > posicao(nosso, emUtf16[1]),
    'controle negativo: na ordem UTF-16 os mesmos dois nomes apareceriam invertidos');
  // Nos RASTREADOS a ordenacao e do git, nao nossa: entregar a lista em qualquer ordem tem de
  // produzir EXATAMENTE a saida de uma unica chamada do git sobre esses caminhos, porque o lote
  // inteiro vai num so processo e e o git quem ordena. Comparar com o proprio git fecha o argumento.
  const rastreados = [...rel].filter(f => existing.includes(f));
  assert.ok(rastreados.length >= 2, 'o cenario precisa de caminhos rastreados para comparar com o git');
  const nossoRastreado = taskDiff({ repo, scope: [...rastreados].reverse() });
  const doGit = git(['-c', 'core.quotePath=false', 'diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--unified=0', 'HEAD', '--', ...rastreados]).stdout;
  assert.equal(nossoRastreado, doGit,
    'em caminhos rastreados a saida e exatamente a de uma chamada unica do git (a ordem e dele)');
});

// O BATCH divide as CORRIDAS de caminhos rastreados em varios processos `git`. Ele NAO muda a saida
// (por isso desativá-lo nao reprova nada): seu efeito e o numero de processos, e por isso este caso
// prova o que e observavel -- que um escopo MAIOR que BATCH continua produzindo o mesmo diff, ou
// seja, que o `flush` intermediario e o final nao perdem nem duplicam pedaco. O que este caso
// reprova de fato e remover o `flush` final ou quebrar a fronteira do lote.
test('taskDiff divide o escopo em lotes sem perder nem alterar nenhum pedaco', () => {
  const f = fixture();
  const repo = f.repo;
  const git = argv => {
    const r = spawnSync('git', ['-C', repo, ...argv], { encoding: 'utf8', windowsHide: true });
    assert.equal(r.status, 0, `git ${argv.join(' ')}: ${r.stderr}`);
    return r;
  };
  // Escopo grande o bastante para exigir MAIS DE UM lote (BATCH = 200 dentro de changes.mjs).
  const rel = [];
  for (let i = 0; i < 260; i++) {
    const name = `lote/m${String(i).padStart(3, '0')}.mjs`;
    fs.mkdirSync(path.join(repo, 'lote'), { recursive: true });
    write(path.join(repo, name), `export const v = ${i};\n`);
    rel.push(name);
  }
  git(['init']); git(['add', '-A']); git(['-c', 'user.email=a@b.c', '-c', 'user.name=t', 'commit', '-m', 'base']);
  for (const name of rel) write(path.join(repo, name), 'export const mudou = true;\n');

  const diff = taskDiff({ repo, scope: rel });
  const arquivos = [...diff.matchAll(/^diff --git /gm)].length;
  assert.equal(arquivos, rel.length, 'todos os arquivos do escopo aparecem, apesar de mais de um lote');
  // Cada arquivo aparece exatamente uma vez: o `flush` entre lotes nao duplica nem perde pedaco.
  for (const name of [rel[0], rel[199], rel[200], rel.at(-1)]) {
    assert.equal(diff.split(`a/${name} b/${name}`).length - 1, 1, `${name} aparece exatamente uma vez`);
  }
  // Controle negativo: comparar com a referencia per-file sobre o MESMO escopo grande prova que a
  // divisao em lotes nao alterou um byte.
  const referencia = [...rel].sort().map(name =>
    git(['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--unified=0', 'HEAD', '--', name]).stdout).join('');
  assert.equal(diff, referencia, 'lotes maiores que BATCH produzem o mesmo diff que a versao per-file');
});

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
