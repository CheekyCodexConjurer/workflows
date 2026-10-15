import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { args, need, fail, now, ledger, update, snapshot, digest, plainPath, cli, noWriteModes } from './state.mjs';
import { execute } from './process.mjs';
import { inspect } from './wf-guard.mjs';
import { forBook, projectConfig } from './project-config.mjs';
import { taskDiff } from './changes.mjs';

export function execution(options, config) {
  const entry = options.mutation ? config.mutation : options['project-test'] ? config.tests[options['project-test']] : null;
  if ((options.mutation || options['project-test']) && !entry) fail('Comando nao declarado em .workflows.json');
  if (entry && (options['command-json'] || options.test)) fail('Teste configurado nao aceita comando/ID alternativo');
  const seconds = entry ? Math.min(entry.timeoutSeconds, Number(options.timeout || entry.timeoutSeconds)) : Number(need(options, 'timeout'));
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 86400) fail('Prazo obrigatorio: 0 < segundos <= 86400');
  return { argv: entry ? [...entry.command] : JSON.parse(need(options, 'command-json')), seconds,
    id: options.mutation ? 'mutation' : options['project-test'] || options.test || null,
    kind: options.mutation ? 'mutation' : entry?.kind || 'simulated' };
}

async function runWithGuard(argv, cwd, seconds, prefix) {
  fs.mkdirSync(path.dirname(prefix), { recursive: true });
  try { return await execute(argv, cwd, Math.ceil(seconds * 1000), prefix); }
  catch (e) {
    const stdout = `${prefix}.stdout.log`, stderr = `${prefix}.stderr.log`;
    if (!fs.existsSync(stdout)) fs.writeFileSync(stdout, '');
    if (!fs.existsSync(stderr)) fs.writeFileSync(stderr, 'Falha de inicializacao do executor; nenhuma liberacao sem protecao.\n');
    return { exitCode: 125, timedOut: /Prazo/.test(e.message), stdout, stderr,
      executorError: 'Executor nao iniciou/concluiu com protecao; conferir stderr local' };
  }
}

export async function run(options) {
  if (!options.ledger && noWriteModes.includes(options.mode)) {
    const repo = path.resolve(need(options, 'repo')), config = projectConfig(repo);
    const scratch = options.scratch ? path.resolve(options.scratch) : config.scratch;
    const { argv, seconds, id, kind } = execution(options, config), cwd = path.resolve(options.cwd || repo);
    inspect({ repo, scratch, cwd, argv, role: options.role, config, mode: options.mode });
    const prefix = plainPath(path.join(scratch, 'runs', `${Date.now()}-${crypto.randomUUID()}`));
    const startedAt = now(), result = await runWithGuard(argv, cwd, seconds, prefix);
    const accepted = options['expect-failure'] ? result.exitCode !== 0 && !result.timedOut && result.exitCode !== 125 && !result.executorError : result.exitCode === 0;
    const record = { ...result, id, kind, mode: options.mode, argv, cwd, timeoutSeconds: seconds, startedAt, finishedAt: now() };
    console.log(JSON.stringify(record));
    return accepted ? 0 : result.exitCode || 2;
  }
  const file = path.resolve(need(options, 'ledger'));
  const book = ledger(file);
  const config = forBook(book);
  const { argv, seconds, id, kind } = execution(options, config);
  const cwd = path.resolve(options.cwd || book.repo);
  if ((options.mutation || options['project-test']) && cwd !== path.resolve(book.repo)) fail('Teste configurado deve rodar na raiz do projeto');
  inspect({ repo: book.repo, scratch: book.scratch, cwd, argv, role: options.role, config,
    scope: book.scope, book, mode: options.mode || book.mode, authorized: (book.authorizations || []).map(a => a.item) });
  const phase = options.phase || 'green';
  if (!['red', 'green', 'check'].includes(phase)) fail('Fase invalida');
  if (phase === 'red' && !options['expect-failure']) fail('RED precisa de --expect-failure');
  const key = digest(JSON.stringify({ argv, cwd }));
  // Persist failures across sessions. A changed hypothesis/command resets the sequence.
  const previous = book.runs.slice(-2);
  if (previous.length === 2 && previous.every(r => r.key === key && r.exitCode !== 0 && r.phase !== 'red')) fail('Mesmo comando falhou 2 vezes seguidas; mude a tentativa antes de executar');
  const inputSnapshot = snapshot(book);
  const prefix = plainPath(path.join(path.dirname(file), 'runs', `${Date.now()}-${crypto.randomUUID()}`));
  fs.mkdirSync(path.dirname(prefix), { recursive: true });
  let diffFile, diffSha256;
  if (options.mutation) {
    const diff = taskDiff(book); if (!diff.trim()) fail('Mutacao sem linhas alteradas da tarefa');
    diffFile = `${prefix}.diff`; fs.writeFileSync(diffFile, diff, { flag: 'wx' }); diffSha256 = digest(diff);
    argv.forEach((v, i) => { argv[i] = v.replaceAll('{diff}', diffFile); });
  }
  const startedAt = now(), result = await runWithGuard(argv, cwd, seconds, prefix);
  const record = { ...result, id, kind, configSha256: config.sha256, suiteSha256: config.suiteSha256?.[id] ?? null,
    diffFile, diffSha256, phase, key, argv, cwd, timeoutSeconds: seconds,
    startedAt, finishedAt: now(), snapshot: inputSnapshot,
    unchanged: JSON.stringify(snapshot(book)) === JSON.stringify(inputSnapshot),
    stdoutSha256: digest(fs.readFileSync(result.stdout)), stderrSha256: digest(fs.readFileSync(result.stderr)) };
  update(file, fresh => { fresh.runs.push(record); if (kind === 'mutation') fresh.mutationStatus = result.exitCode === 0 ? 'executado' : 'falhou'; });
  const accepted = options['expect-failure'] ? result.exitCode !== 0 && !result.timedOut && result.exitCode !== 125 && !result.executorError : result.exitCode === 0;
  if (!accepted) {
    console.error(result.timedOut ? 'PRAZO ESTOURADO: arvore encerrada' : `COMANDO FALHOU: ${result.exitCode}`);
    if (previous.at(-1)?.key === key && previous.at(-1).exitCode !== 0 && previous.at(-1).phase !== 'red') console.error('Mesmo comando falhou 2 vezes seguidas; proxima repeticao recusada');
  }
  console.log(JSON.stringify(record));
  return accepted ? 0 : result.exitCode || 2;
}
cli(async () => {
  if (!process.argv[1]?.endsWith('wf-watch.mjs')) return;
  process.exitCode = await run(args());
});
