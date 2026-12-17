// Refresh app/ from the real app. Stops if you edited app/ since the last sync, unless you pass --force.
import { createHash } from 'node:crypto';
import { cpSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const env = join(import.meta.dirname, '..'), root = join(env, '..'), app = join(env, 'app'), stamp = join(env, '.synced.json');
const PARTS = ['src', 'public', 'migrations', 'test'];
const hashes = () => Object.fromEntries(PARTS.filter((p) => existsSync(join(app, p))).flatMap((p) =>
  readdirSync(join(app, p), { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => {
    const full = join(f.parentPath, f.name);
    return [full.slice(app.length + 1).replaceAll('\\', '/'), createHash('sha256').update(readFileSync(full)).digest('hex')];
  })));

if (existsSync(stamp) && !process.argv.includes('--force')) {
  const before = JSON.parse(readFileSync(stamp, 'utf8')), now = hashes();
  const edited = [...new Set([...Object.keys(before), ...Object.keys(now)])].filter((f) => before[f] !== now[f]);
  if (edited.length) {
    console.error(`These files in test-env/app were edited and would be overwritten:\n  ${edited.join('\n  ')}\n` +
      'Copy the changes you want to keep into the real app, then run: npm run sync -- --force');
    process.exit(1);
  }
}
for (const p of PARTS) {
  rmSync(join(app, p), { recursive: true, force: true });
  cpSync(join(root, p), join(app, p), { recursive: true });
}
writeFileSync(stamp, JSON.stringify(hashes(), null, 2));
console.log('test-env/app now matches the real app.');
