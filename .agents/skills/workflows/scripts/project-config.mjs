import fs from 'node:fs';
import path from 'node:path';
import { digest, fail, plainPath, inside } from './state.mjs';

export function projectConfig(repo, { warn = true } = {}) {
  repo = plainPath(repo);
  const file = path.join(repo, '.workflows.json');
  const exists = fs.existsSync(file);
  const raw = exists ? fs.readFileSync(plainPath(file), 'utf8') : '';
  const value = exists ? JSON.parse(raw) : {};
  if (!value || Array.isArray(value) || typeof value !== 'object') fail('.workflows.json deve ser objeto');
  const keys = ['version', 'maxFileLines', 'tests', 'mutation', 'protectedPaths', 'scratch', 'liveSurfaces', 'userLanguage'];
  if (Object.keys(value).some(k => !keys.includes(k))) fail('.workflows.json: campo desconhecido');
  if (exists && value.version !== 1) fail('.workflows.json: version deve ser 1');
  const max = value.maxFileLines ?? null;
  if (max !== null && (!Number.isInteger(max) || max < 1)) fail('maxFileLines precisa ser inteiro positivo ou null');
  const relative = p => typeof p === 'string' && p && !path.isAbsolute(p) && !p.includes('\\') && !p.split('/').includes('..') && p !== '.';
  const protectedPaths = value.protectedPaths ?? [];
  if (!Array.isArray(protectedPaths) || protectedPaths.some(p => !relative(p))) fail('protectedPaths exige caminhos relativos sem ..');
  if (!protectedPaths.includes('.git')) protectedPaths.unshift('.git');
  if (value.scratch !== undefined && (!relative(value.scratch) || value.scratch.includes('*'))) fail('scratch exige caminho relativo dedicado');
  const scratch = plainPath(path.resolve(repo, value.scratch || '.local/workflows/scratch'));
  if (!inside(scratch, repo) || inside(repo, scratch, true)) fail('scratch precisa ser pasta dedicada dentro do projeto');
  const tests = value.tests || {};
  if (Array.isArray(tests) || typeof tests !== 'object') fail('tests deve mapear IDs para comandos');
  const validateCommand = entry => {
    if (!entry || !Array.isArray(entry.command) || !entry.command.length || entry.command.some(s => typeof s !== 'string' || /[\r\n\0]/.test(s))
        || !entry.command[0] || !Number.isFinite(entry.timeoutSeconds) || !(entry.timeoutSeconds > 0 && entry.timeoutSeconds <= 86400)) fail('Comando configurado exige command[] e timeoutSeconds');
    if (entry.kind !== undefined && !['simulated', 'live'].includes(entry.kind)) fail('kind de teste deve ser simulated ou live');
  };
  Object.values(tests).forEach(validateCommand);
  if (value.mutation) {
    validateCommand(value.mutation);
    if (!value.mutation.command.some(s => s.includes('{diff}'))) fail('mutation.command precisa de {diff} para limitar as linhas alteradas');
  }
  const liveSurfaces = value.liveSurfaces || [];
  if (!Array.isArray(liveSurfaces) || liveSurfaces.some(s => typeof s.id !== 'string' || !s.id || !Array.isArray(s.paths) || !s.paths.length
      || s.paths.some(p => !relative(p)) || !tests[s.test] || tests[s.test].kind !== 'live')) fail('liveSurfaces exige id, paths[] e test configurado com kind=live');
  if (new Set(liveSurfaces.map(s => s.id)).size !== liveSurfaces.length) fail('liveSurfaces com ID repetido');
  if (value.userLanguage !== undefined && (typeof value.userLanguage !== 'string' || !/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(value.userLanguage))) fail('userLanguage exige codigo de idioma');
  const disabled = [];
  if (!exists) disabled.push('limite obrigatorio de linhas', 'comandos de teste do projeto', 'mutacao configurada (pulado)', 'superficies ao vivo declaradas', 'idioma configurado (usar o livro)');
  else {
    if (max === null) disabled.push('limite obrigatorio de linhas');
    if (!Object.keys(tests).length) disabled.push('comandos de teste do projeto');
    if (!value.mutation) disabled.push('mutacao configurada (pulado)');
    if (!liveSurfaces.length) disabled.push('superficies ao vivo declaradas');
    if (!value.userLanguage) disabled.push('idioma configurado (usar o livro)');
  }
  if (warn && disabled.length) console.error(`AVISO workflows: ${exists ? file : 'sem .workflows.json'}; desligado: ${disabled.join(', ')}. Protecao do scratch/.git e prazo continuam obrigatorios.`);
  const config = { file, present: exists, sha256: digest(raw), maxFileLines: max, warningLines: max || 300,
    tests, mutation: value.mutation || null, protectedPaths, scratch, liveSurfaces,
    userLanguage: value.userLanguage || null, disabled };
  if (protectedPath(repo, scratch, config)) fail('scratch dentro de pasta protegida');
  return config;
}
export function forBook(book, options) {
  const config = projectConfig(book.repo, options);
  if (config.userLanguage && config.userLanguage !== book.language) fail('Idioma do livro travado; configuracao divergente exige novo pedido do usuario');
  return config;
}
export function matches(relative, patterns) {
  return patterns.some(pattern => {
    const cleaned = pattern.replaceAll('\\', '/').replace(/\/$/, '');
    const candidate = process.platform === 'win32' ? relative.toLowerCase() : relative;
    const key = process.platform === 'win32' ? cleaned.toLowerCase() : cleaned;
    if (!cleaned.includes('*')) return candidate === key || candidate.startsWith(`${key}/`);
    const re = cleaned.split('**').map(part => part.split('*').map(p => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')).join('.*');
    return new RegExp(`^${re}$`, process.platform === 'win32' ? 'i' : '').test(relative);
  });
}
export function protectedPath(repo, candidate, config) {
  const rel = path.relative(repo, candidate).replaceAll('\\', '/');
  return matches(rel, config.protectedPaths);
}
