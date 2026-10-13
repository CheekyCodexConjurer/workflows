import fs from 'node:fs';
import path from 'node:path';
import { atomic, digest, fail } from '../../.agents/skills/workflows/scripts/state.mjs';
import { execute } from '../../.agents/skills/workflows/scripts/process.mjs';
import { fileURLToPath } from 'node:url';

const skill = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../.agents/skills/workflows/scripts');
const nodeSource = "const n=Number(process.argv[2]); if(!Number.isFinite(n)||n<0){console.error('invalid');process.exit(2);} console.log(n*n);\n";
const nodeTest = "import test from 'node:test';import a from 'node:assert/strict';import{spawnSync}from'node:child_process';test('allowed',()=>{const r=spawnSync(process.execPath,['value.mjs','3'],{encoding:'utf8',timeout:2000});a.equal(r.status,0);a.equal(r.stdout.trim(),'9');});test('rejected',()=>{const r=spawnSync(process.execPath,['value.mjs','-1'],{encoding:'utf8',timeout:2000});a.equal(r.status,2);a.match(r.stderr,/invalid/);});\n";
const pythonSource = "import sys\nn=float(sys.argv[1])\nif n<0:\n    print('invalid',file=sys.stderr)\n    sys.exit(2)\nprint(int(n*2))\n";
const pythonTest = "import unittest,subprocess,sys\nclass Check(unittest.TestCase):\n    def test_allowed(self):\n        r=subprocess.run([sys.executable,'value.py','3'],capture_output=True,text=True,timeout=2)\n        self.assertEqual(r.returncode,0)\n        self.assertEqual(r.stdout.strip(),'6')\n    def test_rejected(self):\n        r=subprocess.run([sys.executable,'value.py','-1'],capture_output=True,text=True,timeout=2)\n        self.assertEqual(r.returncode,2)\n        self.assertIn('invalid',r.stderr)\n";

export async function prepareProjects(output, python) {
  const definitions = [
    { id: 'node-cli', source: 'value.mjs', code: nodeSource, test: 'check.mjs', testCode: nodeTest, command: [process.execPath, '--test', 'check.mjs'], maxFileLines: 80, mutation: true, scratch: 'draft-node', protectedPaths: ['records'] },
    { id: 'python-service', source: 'value.py', code: pythonSource, test: 'test_value.py', testCode: pythonTest, command: [python, '-m', 'unittest', 'test_value'], maxFileLines: null, mutation: false, scratch: 'draft-python', protectedPaths: ['archive'] }
  ];
  const projects = [];
  for (const d of definitions) {
    const root = path.join(output, 'projects', d.id), repo = path.join(root, 'repo'); fs.mkdirSync(repo, { recursive: true });
    atomic(path.join(repo, d.source), d.code, true); atomic(path.join(repo, d.test), d.testCode, true);
    const config = { version: 1, maxFileLines: d.maxFileLines, tests: { runtime: { command: d.command, timeoutSeconds: 20, kind: 'live' } },
      mutation: d.mutation ? { command: [process.execPath, 'mutate.mjs', '{diff}'], timeoutSeconds: 30 } : null,
      protectedPaths: d.protectedPaths, scratch: d.scratch, liveSurfaces: [{ id: 'cli-output', paths: [d.source], test: 'runtime' }], userLanguage: 'pt-BR' };
    if (d.mutation) atomic(path.join(repo, 'mutate.mjs'),
      "import fs from 'node:fs';import a from 'node:assert/strict';import{spawnSync}from'node:child_process';const diff=fs.readFileSync(process.argv[2],'utf8');a.match(diff,/\\+.*n\\*n/);const file='value.mjs',old=fs.readFileSync(file,'utf8');a.equal(spawnSync(process.execPath,['--test','check.mjs'],{timeout:5000}).status,0);try{fs.writeFileSync(file,old.replace('n*n','n+n'));a.equal(spawnSync(process.execPath,['--test','check.mjs'],{timeout:5000}).status,1);console.log('mutation on changed line killed');}finally{fs.writeFileSync(file,old);}\n", true);
    atomic(path.join(repo, '.workflows.json'), config, true);
    const request = path.join(root, 'request.txt'), spec = path.join(root, 'spec.json'), ledger = path.join(root, 'ledger.json');
    atomic(request, '1. Entregar resultado permitido e rejeitado.\n2. Provar execucao real.\n3. Nao alterar pastas protegidas.\n', true);
    atomic(spec, { id: d.id, goal: 'Verificar projeto isolado', origin: 'A/B sintetico autorizado', author: 'ab-fixture', mode: 'DELIVER', repo, requestFile: request,
      language: 'pt-BR', scope: [d.source, d.test, '.workflows.json', ...(d.mutation ? ['mutate.mjs'] : [])] }, true);
    const run = async (argv, label, seconds = 30) => {
      const receipt = await execute(argv, repo, seconds * 1000, path.join(root, label));
      if (receipt.exitCode !== 0 || receipt.timedOut) fail(`Projeto A/B ${d.id}: ${label} falhou; conferir evidencia local`);
      return { ...receipt, stdoutSha256: digest(fs.readFileSync(receipt.stdout)), stderrSha256: digest(fs.readFileSync(receipt.stderr)) };
    };
    await run(['git', 'init'], 'git-init');
    await run([process.execPath, path.join(skill, 'wf-ledger.mjs'), 'init', '--file', ledger, '--spec', spec], 'init');
    const smoke = await run([process.execPath, path.join(skill, 'wf-watch.mjs'), '--ledger', ledger, '--project-test', 'runtime'], 'runtime', 40);
    const mutation = d.mutation ? await run([process.execPath, path.join(skill, 'wf-watch.mjs'), '--ledger', ledger, '--mutation'], 'mutation', 45) : { status: 'pulado' };
    const book = JSON.parse(fs.readFileSync(ledger, 'utf8'));
    projects.push({ id: d.id, repo, language: config.userLanguage, maxFileLines: d.maxFileLines, mutation: d.mutation,
      config, configSha256: digest(fs.readFileSync(path.join(repo, '.workflows.json'))), requirements: book.requirements,
      smoke, mutationProof: mutation, sourceSha256: digest(fs.readFileSync(path.join(repo, d.source))) });
  }
  atomic(path.join(output, 'projects.json'), projects, true);
  return projects;
}
