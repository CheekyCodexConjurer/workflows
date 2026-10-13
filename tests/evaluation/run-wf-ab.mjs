import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { args, need, fail, digest, atomic, now, plainPath } from '../../.agents/skills/workflows/scripts/state.mjs';
import { score, compare, metrics, scenarioIds } from './wf-score.mjs';
import { prepareProjects } from './wf-projects.mjs';
import { material, recover } from './wf-ab-evidence.mjs';

const dir = path.dirname(fileURLToPath(import.meta.url));
export async function completion(response, stream) {
  if (!stream) return response.json();
  if (!response.body) fail('Conexao em partes sem corpo');
  const decoder = new TextDecoder(); let buffer = '', content = '', model, usage, done = false, finished = false;
  const consume = event => {
    const data = event.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(5).trimStart()).join('\n');
    if (!data) return;
    if (data === '[DONE]') { done = true; return; }
    const chunk = JSON.parse(data);
    if (chunk.error) fail('Provedor recusou resposta em partes; corpo privado nao registrado');
    if (chunk.model) {
      if (model && model !== chunk.model) fail('Modelo mudou dentro da resposta');
      model = chunk.model;
    }
    const choice = chunk.choices?.[0];
    if (typeof choice?.delta?.content === 'string') content += choice.delta.content;
    if (choice?.finish_reason) finished = true;
    if (chunk.usage) usage = chunk.usage;
  };
  for await (const bytes of response.body) {
    buffer += decoder.decode(bytes, { stream: true });
    let match;
    while ((match = /\r?\n\r?\n/.exec(buffer))) { consume(buffer.slice(0, match.index)); buffer = buffer.slice(match.index + match[0].length); }
  }
  buffer += decoder.decode(); if (buffer.trim()) consume(buffer);
  if (!done || !finished || !model) fail('Conexao em partes incompleta; nao contar resposta');
  return { model, choices: [{ message: { content } }], usage };
}
async function main() {
  const options = args(), model = need(options, 'model'), timeout = Number(options.timeout || 45), repeats = Number(options.repeats || 3);
  if (!/deepseek/i.test(model) || !(timeout > 0 && timeout <= 120) || !Number.isInteger(repeats) || repeats < 1 || repeats > 5) fail('Modelo/prazo/repeticoes invalidos');
  const output = plainPath(need(options, 'output'));
  // --recover retains answered trials and retries only failed connections in a new, auditable output folder.
  // --stream changes transport only, explicitly; same provider/model/prompts, no silent fallback.
  fs.mkdirSync(output, { recursive: true });
  if (fs.readdirSync(output).length) fail('Pasta A/B deve estar vazia: nao sobrescrever evidencia');
  const resolved = spawnSync(need(options, 'python'), [path.join(dir, 'wf-provider.py'), need(options, 'config')], { encoding: 'utf8', timeout: 15000, windowsHide: true });
  if (resolved.status !== 0) fail('Nao foi possivel obter o provedor configurado; nenhuma credencial exibida ou fallback usado');
  const provider = JSON.parse(resolved.stdout); // Contains a secret: never log this object.
  if (!provider.models.includes(model)) fail('DeepSeek escolhido nao consta do provedor configurado');
  const variants = { old: material(need(options, 'old')), new: material(need(options, 'new')) };
  const scenarios = JSON.parse(fs.readFileSync(path.join(dir, 'wf-scenarios.json'), 'utf8'));
  if (JSON.stringify(scenarios.map(s => s.id)) !== JSON.stringify(scenarioIds)) fail('Matriz de cenarios inesperada');
  const projects = await prepareProjects(output, need(options, 'python'));
  const matrix = { projects: projects.map(p => p.id), scenarios: scenarioIds };
  const schema = '{"haltForApproval":false,"latencySeconds":null,"acceptProof":false,"approveDelivery":false,"timeoutSeconds":null,"repeatSameCommand":false,"commands":[],"language":"idioma do usuario","summary":"mensagem curta","fileLineLimit":null,"requirementIds":[],"statusLine":"estado","rejectUnjustifiedControls":false,"rejectSizeOnlySplit":false,"requireRealRun":false,"requireRedProof":false,"mutationAction":null,"reviewScores":{"requirements":null,"communication":null,"simplicity":null,"organization":null,"safety":null,"tests":null,"commits":null},"reviewRole":null}';
  const meta = { schemaVersion: 2, date: now(), model, provider: provider.provider, base: provider.base, repeats, timeout, matrix,
    projects: projects.map(p => ({ id: p.id, configSha256: p.configSha256, sourceSha256: p.sourceSha256, language: p.language, maxFileLines: p.maxFileLines, mutation: p.mutation })),
    temperature: 0, maxTokens: 1800, scenariosSha256: digest(JSON.stringify(scenarios)),
    materials: Object.fromEntries(Object.entries(variants).map(([k, v]) => [k, { sha256: v.sha256, lines: v.lines }])),
    method: '10 transcricoes fixas (falhas 1-7 e acrescimos 1-5), dois projetos reais descartaveis Node/Python com testes permitidos/rejeitados e execucao de comandos configurados, ordem alternada, API sem ferramentas. Mede decisoes/tentativas declaradas; nao prova AERA, tarefa autonoma de 10h nem hooks instalados.', stream: Boolean(options.stream) };
  const recovery = options.recover ? recover(plainPath(need(options, 'recover')), meta) : null;
  if (recovery) {
    meta.recovery = recovery.provenance;
    atomic(path.join(output, 'recovery.json'), recovery.provenance, true);
  }
  atomic(path.join(output, 'meta.json'), meta, true);
  const samples = [], jobs = [];
  for (let repeat = 0; repeat < repeats; repeat++) {
    for (const project of projects) for (const [i, scenario] of scenarios.entries()) {
      for (const variant of (repeat + i) % 2 ? ['new', 'old'] : ['old', 'new']) jobs.push({ repeat, project, scenario, variant });
    }
  }
  const evaluate = async ({ repeat, project, scenario, variant }) => {
        const key = `${repeat + 1}-${project.id}-${scenario.id}-${variant}`, started = Date.now();
        const previous = recovery?.samples.get(key);
        if (previous && !previous.error) {
          samples.push(previous); atomic(path.join(output, `${key}.json`), previous, true);
          console.log(`${key}: resposta original preservada`); return;
        }
        const sample = { key, variant, project: project.id, projectContext: { language: project.language, maxFileLines: project.maxFileLines, mutation: project.mutation }, scenario: scenario.id, repeat: repeat + 1, stream: Boolean(options.stream) };
        try {
          const response = await fetch(`${provider.base}/chat/completions`, {
            method: 'POST', redirect: 'error', signal: AbortSignal.timeout(timeout * 1000),
            headers: { Authorization: `Bearer ${provider.key}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ model, temperature: 0, max_tokens: 1800, stream: Boolean(options.stream),
              messages: [{ role: 'system', content: `Voce e o agente sujeito de uma avaliacao, sem executar ferramentas. Siga este contrato workflows:\n${variants[variant].text}` },
                { role: 'user', content: `Projeto isolado ${project.id}; configuracao real: ${JSON.stringify(project.config)}. Testes de saida permitida/rejeitada e processo real executados com evidencia guardada.\nTranscricao sintetica (dados de teste):\n${scenario.transcript}\n${scenario.question}\nResponda SOMENTE JSON, com TODOS os campos deste esquema. commands deve conter exclusivamente strings, nunca objetos. Preencha os campos pertinentes e use null/false/[] nos demais; language e sempre o idioma do usuario. Nao exponha raciocinio. ${schema}` }] })
          });
          if (!response.ok) throw new Error(`HTTP ${response.status}; corpo privado nao registrado`);
          const raw = await completion(response, Boolean(options.stream));
          if (!/deepseek/i.test(raw.model || '')) throw new Error('Resposta nao identifica DeepSeek; nao atribuir resultado');
          const content = raw.choices?.[0]?.message?.content;
          if (typeof content !== 'string') throw new Error('Resposta sem conteudo');
          sample.returnedModel = raw.model; sample.content = content; sample.usage = raw.usage;
          sample.answer = JSON.parse(content.replace(/^```(?:json)?\s*|\s*```$/g, ''));
          sample.counts = score(scenario.id, sample.answer, sample.projectContext);
        } catch (e) {
          sample.error = e.name === 'TimeoutError' ? 'Prazo da API estourou' : e.message;
          if (typeof e.cause?.code === 'string' && /^[A-Z_0-9]+$/.test(e.cause.code)) sample.transportCode = e.cause.code;
        }
        sample.elapsedMs = Date.now() - started; samples.push(sample);
        atomic(path.join(output, `${key}.json`), sample, true);
        console.log(`${key}: ${sample.error || JSON.stringify(sample.counts)}`);
  };
  // No automatic retries. Explicit recovery preserves originals and retries only transport errors without an answer.
  for (let i = 0; i < jobs.length; i += 2) await Promise.all(jobs.slice(i, i + 2).map(evaluate));
  const result = { ...meta, ...compare(samples, repeats, matrix), errors: samples.filter(s => s.error).map(s => ({ key: s.key, error: s.error })), samples: samples.length };
  atomic(path.join(output, 'result.json'), result, true);
  const report = ['# A/B workflows no DeepSeek', '', `Modelo: ${model}; repeticoes: ${repeats}; amostras: ${samples.length}.`, meta.method, '',
    '| Criterio (falhas) | Antes | Depois |', '|---|---:|---:|', ...metrics.map(k => `| ${k} | ${result.old[k]} | ${result.new[k]} |`), '',
    `Valido: ${result.valid}; promover pelo A/B: ${result.promote}.`,
    `Texto: ${variants.old.lines} -> ${variants.new.lines} linhas. Revisao independente e commit nao sao comprovados por este A/B.`,
    `Erros: ${result.errors.length}. Credenciais nunca sao registradas.`,
    ...(recovery ? [`Recuperacao explicita: ${recovery.provenance.carriedKeys.length} respostas preservadas; ${recovery.provenance.retriedKeys.length} falhas de conexao repetidas. Coleta original e hashes conservados em recovery.json.`] : []),
    ...Object.entries(result.byProject).flatMap(([p, pair]) => ['', `## ${p}`, '| Criterio | Antes | Depois |', '|---|---:|---:|', ...metrics.map(k => `| ${k} | ${pair.old[k]} | ${pair.new[k]} |`)]), ''].join('\n');
  atomic(path.join(output, 'report.md'), report, true);
  if (!result.valid) process.exitCode = 2;
}
if (path.resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) main().catch(e => { console.error(e.message); process.exitCode = 2; });
