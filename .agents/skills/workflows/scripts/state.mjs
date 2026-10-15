import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

export const writeModes = ['DELIVER', 'BUG.FIX', 'DEBUG', 'AUDIT.FIX'];
export const noWriteModes = ['ALINHAMENTO', 'BRAIN', 'RESEARCH.DEEP', 'REVIEW', 'BUG.INV'];
export const now = () => new Date().toISOString();
export const digest = data => crypto.createHash('sha256').update(data).digest('hex');
export const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
export function fail(message) { throw new Error(message); }

export function args(argv = process.argv.slice(2)) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) { out._.push(argv[i]); continue; }
    const key = argv[i].slice(2);
    if (key in out) fail(`Opcao repetida: --${key}`);
    out[key] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
  }
  return out;
}
export function need(options, key) {
  if (typeof options[key] !== 'string' || !options[key].trim()) fail(`Falta --${key}`);
  return options[key];
}
export function inside(candidate, root, equal = false) {
  const rel = path.relative(path.resolve(root), path.resolve(candidate));
  return (equal || rel !== '') && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}
export function plainPath(file) {
  const absolute = path.resolve(file);
  let current = absolute;
  while (true) {
    try { if (fs.lstatSync(current).isSymbolicLink()) fail(`Link/junction recusado: ${current}`); }
    catch (e) { if (e.code !== 'ENOENT') throw e; }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return absolute;
}
export function atomic(file, value, exclusive = false) {
  file = plainPath(file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${crypto.randomUUID()}.tmp`;
  const text = typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`;
  fs.writeFileSync(tmp, text, { flag: 'wx' });
  try {
    if (exclusive) { fs.copyFileSync(tmp, file, fs.constants.COPYFILE_EXCL); }
    else fs.renameSync(tmp, file);
  } finally { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); }
}
export function ledger(file) {
  plainPath(file);
  const book = readJson(file);
  if (book.schema !== 1 || !Array.isArray(book.deliveries) || !Array.isArray(book.scope)) fail('Livro invalido');
  if (!Number.isSafeInteger(book.revision) || book.revision < 1 || !Number.isSafeInteger(book.compactions) || book.compactions < 0
      || ['authorizations', 'decisions', 'blocks', 'runs'].some(k => !Array.isArray(book[k]))) fail('Livro corrompido: revisao/contador/historico invalidos');
  if (!writeModes.includes(book.mode)) fail(`Livro proibido no modo ${book.mode}`);
  return book;
}
export function update(file, change) {
  plainPath(file);
  const lock = `${file}.lock`;
  let handle;
  try { handle = fs.openSync(lock, 'wx'); }
  catch (e) { if (e.code === 'EEXIST') fail(`Livro ocupado: ${lock}; nao repetir em loop`); throw e; }
  try {
    const book = ledger(file);
    change(book);
    book.revision++;
    book.updatedAt = now();
    atomic(file, book);
    return book;
  } finally { fs.closeSync(handle); fs.unlinkSync(lock); }
}
export function scopePath(book, relative) {
  if (typeof relative !== 'string' || !relative || path.isAbsolute(relative) || relative.includes('\\')) fail(`Caminho relativo invalido: ${relative}`);
  const full = path.resolve(book.repo, relative);
  if (!inside(full, book.repo) || relative.split('/').includes('..')) fail(`Fora da tarefa: ${relative}`);
  return plainPath(full);
}
export function snapshot(book) {
  return Object.fromEntries([...book.scope].sort().map(relative => {
    const file = scopePath(book, relative);
    return [relative, fs.existsSync(file) ? digest(fs.readFileSync(file)) : '<deleted>'];
  }));
}
// Evidence reuse: a recorded run stays valid while the paths it actually observes are unchanged.
// Paths outside that set cannot invalidate it, so unrelated work does not force re-runs.
export function observedPaths(book, id, config, entries = []) {
  const paths = new Set(entries);
  for (const surface of config?.liveSurfaces || []) if (surface.test === id) for (const p of surface.paths) paths.add(p);
  const declared = config?.tests?.[id]?.paths;
  if (Array.isArray(declared)) for (const p of declared) paths.add(p);
  // Cobertura PROPRIA (`paths` da suite ou superficie ao vivo) manda sozinha: o `where` da entrega NAO
  // entra. Ele diz onde a ENTREGA mexeu, e uma entrega cita varias suites com um `where` de dezenas de
  // arquivos — usa-lo fazia a suite "observar" arquivo que ela nao executa. Medido: o contrato (que le
  // `SKILL.md` e `references/**`) era invalidado por edicao em `wf-gate.mjs` e re-executava a toa.
  // Sem cobertura propria, o `where` e a unica aproximacao disponivel e evita cair no escopo inteiro;
  // sem ele tambem, `null` mantem a comparacao conservadora, que nunca aprova por vacuidade.
  const temFonte = Array.isArray(declared) || (config?.liveSurfaces || []).some(s => s.test === id);
  if (!temFonte) {
    for (const delivery of book.deliveries || []) {
      if ((delivery.tests || []).includes(id)) for (const where of delivery.where || []) paths.add(where.replaceAll('\\', '/'));
    }
  }
  return paths.size ? [...paths].sort() : null;
}
export const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export function git(repo, argv, binary = false) {
  return execFileSync('git', ['-c', 'core.quotepath=false', '-C', repo, ...argv], { encoding: binary ? null : 'utf8', timeout: 15000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
}
export function table(book) {
  const cell = value => String(value).replaceAll('|', '\\|').replaceAll('\n', ' ');
  const rows = book.requirements ? book.requirements.map(req => book.deliveries.find(d => d.requirementNumber === req.number) || {
    id: `REQ-${req.number}`, requirement: req.literal, status: 'pending', where: [], tests: []
  }) : book.deliveries;
  const status = { pending: 'nao feito', partial: 'parcial', blocked: 'bloqueado', complete: 'atendido' };
  return ['| Exigencia | Onde (arquivo/commit) | Teste que prova | Estado |',
    '|---|---|---|---|', ...rows.map(d =>
      `| ${cell(d.requirementNumber || d.id)}: ${cell(d.requirement)} | ${cell(d.where.join(', ') || 'nao atendida')} | ${cell(d.tests.join(', ') || 'nao executado')} | ${cell(status[d.status] || 'nao feito')} |`)].join('\n') + '\n';
}
export function cli(main) {
  Promise.resolve().then(main).catch(e => { console.error(`RECUSADO: ${e.message}`); process.exitCode = 2; });
}
