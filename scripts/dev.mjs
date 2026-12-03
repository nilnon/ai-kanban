import { spawn } from 'node:child_process';
import { startBackend, root } from './backend.mjs';

const windows = process.platform === 'win32';
const api = startBackend();
const web = windows
  ? spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'npm run dev:frontend'], { cwd: root, stdio: 'inherit', windowsHide: true })
  : spawn('npm', ['run', 'dev:frontend'], { cwd: root, stdio: 'inherit' });
let stopping = false;
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of [api, web]) {
    if (!child.pid || child.exitCode !== null) continue;
    if (windows) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    else child.kill('SIGTERM');
  }
  process.exitCode = code;
}
for (const child of [api, web]) { child.on('error', (error) => { console.error(error.message); stop(1); }); child.on('exit', (code) => stop(code || 0)); }
process.on('SIGINT', () => stop());
process.on('SIGTERM', () => stop());
