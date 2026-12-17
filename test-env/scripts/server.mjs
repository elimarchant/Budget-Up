// Starts the test server. Each `state` name is its own separate local database.
import { execFileSync, spawn } from 'node:child_process';
import { join } from 'node:path';

const cwd = join(import.meta.dirname, '..');
const WRANGLER = join(cwd, '../node_modules/wrangler/bin/wrangler.js');
const env = { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' };

export async function startServer({ port, state, stdio = 'ignore' }) {
  const persist = ['--persist-to', `.wrangler/${state}`];
  execFileSync(process.execPath, [WRANGLER, 'd1', 'migrations', 'apply', 'budget-up-test', '--local', ...persist], { cwd, env, stdio: 'pipe' });
  const base = `http://127.0.0.1:${port}`;
  if (await fetch(`${base}/__test/now`).catch(() => null)) throw new Error(`Port ${port} is already in use`);
  const child = spawn(process.execPath, [WRANGLER, 'dev', '--port', String(port), '--inspector-port', String(port + 1000), ...persist], { cwd, env, stdio });
  const stop = () => {
    if (child.exitCode !== null) return;
    if (process.platform === 'win32') try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ }
    else child.kill();
  };
  for (let i = 0; i < 120; i++) {
    if (child.exitCode !== null) throw new Error('The test server stopped while starting');
    const r = await fetch(`${base}/__test/now`).catch(() => null);
    if (r && r.ok) return { base, child, stop };
    await new Promise((r) => setTimeout(r, 500));
  }
  stop();
  throw new Error('The test server did not start');
}
