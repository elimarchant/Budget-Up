// Runs the app's unit tests and then every tests/*.test.mjs against a private server.
// Options are passed to node, e.g. npm test -- --test-name-pattern=maaser
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { startServer } from './server.mjs';

const cwd = join(import.meta.dirname, '..');
const { base, stop } = await startServer({ port: 8799, state: 'tests' });
const child = spawn(process.execPath, ['--test', '--test-concurrency=1', '--test-timeout=60000', ...process.argv.slice(2), 'app/test/*.test.js', 'tests/*.test.mjs'],
  { cwd, stdio: 'inherit', env: { ...process.env, BASE: base } });
// Never hang: a stuck test fails after a minute, and the whole run stops after fifteen.
setTimeout(() => { console.error('\nStopped: the tests took more than 15 minutes.'); child.kill(); stop(); process.exit(1); }, 15 * 60 * 1000).unref();
child.on('exit', (code) => { stop(); process.exit(code ?? 1); });
