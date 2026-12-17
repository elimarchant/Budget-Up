// The playground: click around as a fake user. Its data survives restarts; `npm run seed` starts it over.
import { startServer } from './server.mjs';
const { base, child, stop } = await startServer({ port: 8788, state: 'playground', stdio: 'inherit' });
console.log(`\nTest copy running at ${base}\n`);
process.on('SIGINT', () => { stop(); process.exit(); });
child.on('exit', (code) => process.exit(code ?? 0));
