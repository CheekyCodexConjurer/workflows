import fs from 'node:fs';
import path from 'node:path';
import { digest, fail, plainPath, inside } from './state.mjs';

// Dynamic size policy, applied only when the project declares no stricter maxFileLines.
// Bands: ideal | allowed by cohesion | architectural justification required | growth blocked.
export const sizeBands = { ideal: 300, justify: 450, block: 600 };
export const codeExtensions = new Set(['.mjs', '.js', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.ps1', '.psm1', '.sh', '.bash', '.rb', '.go', '.rs', '.java', '.cs', '.c', '.h', '.cpp', '.hpp']);
export function isCodeFile(relative) {
  return codeExtensions.has(path.extname(relative).toLowerCase());
}

// Validade por SUITE: uma prova cobre a DEFINICAO da suite que rodou (command, paths, timeout, kind,
// always), nao o arquivo de configuracao inteiro. Com o digest global, corrigir uma agulha de mutacao
// ou a definicao de OUTRA suite invalidava a prova de todas, obrigando a reexecutar o que ninguem
// tocou. `sha256` global continua existindo, para proveniencia e para a revisao final.
export const SUITE_FIELDS = ['command', 'paths', 'timeoutSeconds', 'kind', 'always'];
export function suiteDigest(entry) {
  // Ordem fixa e campo ausente normalizado para `null`: o hash nao pode depender da ordem da
  // declaracao nem invalidar a prova so porque um campo opcional passou a ser explicito.
  return digest(JSON.stringify(SUITE_FIELDS.map(field => [field, entry?.[field] ?? null])));
}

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
    // Selection by impact: a test declares the paths whose change makes it mandatory.
    if (entry.paths !== undefined && (!Array.isArray(entry.paths) || !entry.paths.length || entry.paths.some(p => !relative(p)))) fail('paths do teste exige caminhos relativos');
    if (entry.always !== undefined && typeof entry.always !== 'boolean') fail('always do teste deve ser booleano');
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
  if (!exists) disabled.push('limite obrigatorio de linhas (politica dinamica 300/450/600 ativa)', 'comandos de teste do projeto', 'mutacao configurada (pulado)', 'superficies ao vivo declaradas', 'idioma configurado (usar o livro)');
  else {
    if (max === null) disabled.push('limite fixo (politica dinamica 300/450/600 ativa)');
    if (!Object.keys(tests).length) disabled.push('comandos de teste do projeto');
    if (!value.mutation) disabled.push('mutacao configurada (pulado)');
    if (!liveSurfaces.length) disabled.push('superficies ao vivo declaradas');
    if (!value.userLanguage) disabled.push('idioma configurado (usar o livro)');
  }
  if (warn && disabled.length) console.error(`AVISO workflows: ${exists ? file : 'sem .workflows.json'}; desligado: ${disabled.join(', ')}. Protecao do scratch/.git e prazo continuam obrigatorios.`);
  const config = { file, present: exists, sha256: digest(raw), maxFileLines: max, warningLines: max || 300,
    tests, mutation: value.mutation || null, protectedPaths, scratch, liveSurfaces,
    userLanguage: value.userLanguage || null, disabled,
    // Hash por suite derivado da definicao validada, mais `mutation` (que tambem e uma prova
    // registrada em `runs`). Fica FORA de `sha256`: mudar uma suite nao invalida a prova de outra.
    suiteSha256: Object.fromEntries([...Object.entries(tests).map(([id, entry]) => [id, suiteDigest(entry)]),
      ...(value.mutation ? [['mutation', suiteDigest(value.mutation)]] : [])]) };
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
// Dynamic size policy. A stricter project maxFileLines always wins; otherwise the bands apply.
// Cohesion and number of responsibilities decide before line count; legacy files may be fixed
// locally without a full refactor, and generated/docs/fixtures get their own treatment.
export function sizeVerdict(relative, lines, { config, isNew = false, justified = false }) {
  const limit = config.maxFileLines;
  if (limit !== null) {
    if (lines <= limit) return { ok: true, band: 'ideal', message: null };
    if (justified) return { ok: true, band: 'justified', message: `AVISO: ${relative} tem ${lines} linhas acima do limite ${limit} do projeto; excecao registrada` };
    return { ok: false, band: 'project-limit',
      message: `Arquivo tocado acima de ${limit} linhas: ${relative} (${lines}); dividir por responsabilidade ou justificar no livro` };
  }
  if (!isCodeFile(relative)) {
    if (lines <= sizeBands.ideal) return { ok: true, band: 'ideal', message: null };
    return { ok: true, band: 'non-code',
      message: `AVISO: ${relative} tem ${lines} linhas; documentacao/fixture/gerado tem tratamento proprio e tamanho nao bloqueia` };
  }
  if (lines <= sizeBands.ideal) return { ok: true, band: 'ideal', message: null };
  if (lines <= sizeBands.justify) return { ok: true, band: 'cohesion',
    message: `AVISO: ${relative} tem ${lines} linhas; permitido se mantiver uma responsabilidade clara` };
  if (lines <= sizeBands.block) {
    if (justified) return { ok: true, band: 'justified', message: null };
    return { ok: false, band: 'justify',
      message: `Arquivo tocado acima de ${sizeBands.justify} linhas: ${relative} (${lines}); exige justificativa arquitetural e excecao registrada (size-exception) com revisao` };
  }
  if (isNew) {
    // A proven structural exception is the one way a new code file may exceed the hard limit:
    // a recorded, justified exception the independent reviewer verifies.
    if (justified) return { ok: true, band: 'new-justified',
      message: `AVISO: ${relative} novo com ${lines} linhas; excecao estrutural comprovada registrada e conferida pelo revisor` };
    return { ok: false, band: 'block',
      message: `Arquivo de codigo novo bloqueado acima de ${sizeBands.block} linhas: ${relative} (${lines}); modularize por responsabilidade ou registre excecao estrutural comprovada (size-exception) com revisao` };
  }
  if (justified) return { ok: true, band: 'legacy-justified', message: `AVISO: ${relative} legado com ${lines} linhas; correcao localizada sem refatorar o arquivo inteiro` };
  return { ok: false, band: 'legacy',
    message: `Arquivo legado acima de ${sizeBands.block} linhas: ${relative} (${lines}); correcao localizada permitida sem refatorar o arquivo inteiro, mas exige excecao registrada (size-exception) e revisao` };
}
