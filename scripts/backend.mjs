import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const root = fileURLToPath(new URL('..', import.meta.url));
export function startBackend(production = false) {
  const venv = path.join(root, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  const python = process.env.PYTHON || (existsSync(venv) ? venv : 'python');
  return spawn(python, ['-m', 'uvicorn', 'app:app', '--host', process.env.API_HOST || '127.0.0.1', '--port', process.env.API_PORT || '8018', ...(production ? [] : ['--reload'])], { cwd: path.join(root, 'backend'), stdio: 'inherit', windowsHide: true });
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const child = startBackend(process.argv.includes('--production'));
  child.on('error', (error) => { console.error(error.message); process.exitCode = 1; });
  child.on('exit', (code) => { process.exitCode = code || 0; });
}
