import fs from 'node:fs';
import path from 'node:path';
import { args, need, fail, digest, cli } from '../../.agents/skills/workflows/scripts/state.mjs';
import { compare, score, scenarioIds } from './wf-score.mjs';

export function material(root) {
  const files = ['SKILL.md', ...fs.readdirSync(path.join(root, 'references')).filter(f => f.endsWith('.md')).sort().map(f => `references/${f}`)];
  const text = files.map(f => `\n--- ${f} ---\n${fs.readFileSync(path.join(root, f), 'utf8')}`).join('');
  return { text, sha256: digest(text), lines: files.reduce((n, f) => n + fs.readFileSync(path.join(root, f), 'utf8').trimEnd().split(/\r?\n/).length, 0) };
}
export function recover(sourcePath, meta) {
  sourcePath = path.resolve(sourcePath);
  const raw = fs.readFileSync(sourcePath, 'utf8'), source = JSON.parse(raw);
  if (source.schemaVersion !== 2 || source.valid || !Number.isInteger(source.repeats) || source.repeats < 1
      || !Array.isArray(source.matrix?.projects) || source.matrix.projects.length < 2) fail('Recuperacao exige coleta interrompida completa na matriz');
  for (const key of ['schemaVersion', 'model', 'provider', 'base', 'repeats', 'timeout', 'matrix', 'projects', 'temperature', 'maxTokens', 'scenariosSha256', 'materials']) {
    if (JSON.stringify(source[key]) !== JSON.stringify(meta[key])) fail(`Recuperacao divergente: ${key}; nao misturar coletas`);
  }
  const expected = new Set(meta.matrix.projects.flatMap(project => meta.matrix.scenarios.flatMap(scenario =>
    Array.from({ length: meta.repeats }, (_, i) => ['old', 'new'].map(variant => `${i + 1}-${project}-${scenario}-${variant}`)).flat())));
  const files = fs.readdirSync(path.dirname(sourcePath)).filter(f => /^\d+-.+-S\d+-.+-(old|new)\.json$/.test(f));
  if (files.length !== expected.size || source.samples !== expected.size) fail('Recuperacao com matriz/amostra ausente ou repetida');
  const samples = new Map(), provenance = { source: sourcePath, sourceSha256: digest(raw), sampleSha256: {}, carriedKeys: [], retriedKeys: [] };
  for (const file of files) {
    const text = fs.readFileSync(path.join(path.dirname(sourcePath), file), 'utf8'), sample = JSON.parse(text);
    const key = `${sample.repeat}-${sample.project}-${sample.scenario}-${sample.variant}`;
    if (!expected.has(key) || samples.has(key) || sample.key !== key || file !== `${key}.json`) fail('Recuperacao com amostra ausente/repetida ou identidade divergente');
    const project = meta.projects.find(p => p.id === sample.project);
    if (JSON.stringify(sample.projectContext) !== JSON.stringify({ language: project.language, maxFileLines: project.maxFileLines, mutation: project.mutation })) fail('Recuperacao divergente: contexto do projeto');
    if (sample.error) {
      if (Object.hasOwn(sample, 'content') || Object.hasOwn(sample, 'answer')
          || !/^(fetch failed|Prazo da API estourou|HTTP (408|429|5\d\d); corpo privado nao registrado)$/.test(sample.error)) fail('Recuperacao somente de conexao sem resposta; nao repetir resposta ruim');
      provenance.retriedKeys.push(key);
    } else {
      if (!/deepseek/i.test(sample.returnedModel || '')) fail('Recuperacao sem resposta DeepSeek');
      const counts = score(sample.scenario, JSON.parse(sample.content.replace(/^```(?:json)?\s*|\s*```$/g, '')), project);
      if (JSON.stringify(counts) !== JSON.stringify(sample.counts)) fail('Recuperacao divergente: contagem nao corresponde a resposta original');
      provenance.carriedKeys.push(key);
    }
    samples.set(key, sample); provenance.sampleSha256[key] = digest(text);
  }
  if (!provenance.retriedKeys.length) fail('Recuperacao sem erro de conexao a resolver');
  return { samples, provenance };
}
export function verify(resultPath, skill) {
  resultPath = path.resolve(resultPath);
  const result = JSON.parse(fs.readFileSync(resultPath, 'utf8'));
  if (!/deepseek/i.test(result.model || '') || !result.valid || !result.promote) fail('A/B nao permite promocao');
  if (result.schemaVersion !== 2 || !Number.isInteger(result.repeats) || result.repeats < 1 || result.repeats > 5
      || !Array.isArray(result.matrix?.projects) || result.matrix.projects.length < 2
      || new Set(result.matrix.projects).size !== result.matrix.projects.length || JSON.stringify(result.matrix.scenarios) !== JSON.stringify(scenarioIds)) fail('A/B exige acrescimos 1-5 e pelo menos dois projetos distintos');
  const files = fs.readdirSync(path.dirname(resultPath)).filter(f => /^\d+-.+-S\d+-.+-(old|new)\.json$/.test(f));
  const samples = files.map(f => {
    const s = JSON.parse(fs.readFileSync(path.join(path.dirname(resultPath), f), 'utf8'));
    if (s.error || !/deepseek/i.test(s.returnedModel || '')) fail('Amostra A/B sem resposta DeepSeek valida');
    const project = result.projects?.find(p => p.id === s.project);
    if (!project || JSON.stringify(s.projectContext) !== JSON.stringify({ language: project.language, maxFileLines: project.maxFileLines, mutation: project.mutation })) fail('Amostra de configuracao/projeto divergente');
    return { ...s, counts: score(s.scenario, JSON.parse(s.content.replace(/^```(?:json)?\s*|\s*```$/g, '')), project) };
  });
  const recounted = compare(samples, result.repeats, result.matrix);
  if (!recounted.valid) fail('A/B com cenarios ausentes/duplicados');
  if (!recounted.promote) fail('A/B piorou em algum criterio/projeto');
  if (material(skill).sha256 !== result.materials?.new?.sha256) fail('A/B ficou antigo: skill/referencias mudaram; nao promover');
  return { ...recounted, samples: samples.length, materials: result.materials, note: 'Recontagem das respostas; nao e revisao independente nem autoriza instalacao.' };
}
cli(() => {
  if (!process.argv[1]?.endsWith('wf-ab-evidence.mjs')) return;
  const options = args(); console.log(JSON.stringify(verify(need(options, 'ab'), need(options, 'skill')), null, 2));
});
