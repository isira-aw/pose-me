// Copies the built web app into the desktop app so the till screen loads
// from disk and keeps working when the server is unreachable.
import { cpSync, existsSync, rmSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
const src = resolve(here, '../../web/dist');
const dest = resolve(here, '../web');
if (!existsSync(src)) {
  console.error('Build the web app first: pnpm --filter @pos/web build');
  process.exit(1);
}
rmSync(dest, { recursive: true, force: true });
cpSync(src, dest, { recursive: true });
console.log('Copied web app into apps/terminal/web');
