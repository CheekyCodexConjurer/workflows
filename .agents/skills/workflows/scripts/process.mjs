import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { atomic } from './state.mjs';

export async function execute(argv, cwd, timeoutMs, prefix) {
  const stdout = `${prefix}.stdout.log`, stderr = `${prefix}.stderr.log`;
  if (process.platform === 'win32') {
    const request = `${prefix}.request.json`;
    atomic(request, { argv, cwd, timeoutMs, stdout, stderr });
    const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'windows-job.ps1');
    const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    return new Promise((resolve, reject) => {
      const nativeModules = path.join(path.dirname(powershell), 'Modules');
      const env = { ...process.env, PSModulePath: [nativeModules, process.env.PSModulePath || ''].join(';') };
      const child = spawn(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Request', request], { windowsHide: true, env });
      let out = '', err = '';
      // The command's deadline is in the Job. Also bound interpreter/compiler setup.
      const hardLimit = setTimeout(() => {
        execFile('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { timeout: 5000, windowsHide: true }, () => {
          child.kill(); reject(new Error('Prazo do executor Windows estourou; arvore do executor encerrada'));
        });
      }, timeoutMs + 15000);
      child.stdout.on('data', data => { out += data; }); child.stderr.on('data', data => { err += data; });
      child.on('error', e => { clearTimeout(hardLimit); reject(e); });
      child.on('close', code => {
        clearTimeout(hardLimit);
        if (code) reject(new Error(`Windows Job falhou (nenhum comando liberado sem protecao): ${err.slice(0, 500)}`));
        else { try { resolve({ ...JSON.parse(out.trim()), stdout, stderr }); } catch (e) { reject(e); } }
      });
    });
  }
  return new Promise((resolve, reject) => {
    const output = fs.openSync(stdout, 'wx'), error = fs.openSync(stderr, 'wx');
    const child = spawn(argv[0], argv.slice(1), { cwd, detached: true, stdio: ['ignore', output, error] });
    let timedOut = false;
    const kill = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch (e) { if (e.code !== 'ESRCH') throw e; } };
    const timer = setTimeout(() => { timedOut = true; kill(); }, timeoutMs);
    child.on('error', e => { clearTimeout(timer); fs.closeSync(output); fs.closeSync(error); reject(e); });
    child.on('exit', (code, signal) => {
      clearTimeout(timer); kill(); fs.closeSync(output); fs.closeSync(error);
      resolve({ exitCode: timedOut ? 124 : (code ?? 128), signal, timedOut, pid: child.pid, stdout, stderr });
    });
  });
}
