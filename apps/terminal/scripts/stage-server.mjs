// Gathers what the installer carries besides the app itself: the server with
// its packages, the web app, the shop template and PostgreSQL.
//   PG_DIR = the "pgsql" folder of the PostgreSQL Windows binaries (16.x)
import { execSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');
const stage = resolve(here, '../stage');
const pg = process.env.PG_DIR;

const need = (path, hint) => {
  if (!path || !existsSync(path)) {
    console.error(hint);
    process.exit(1);
  }
};
need(pg && join(pg, 'bin'), 'Set PG_DIR to the "pgsql" folder of the PostgreSQL 16 binaries.');
need(join(root, 'apps/server/dist/main.js'), 'Build first: pnpm build');
need(join(root, 'apps/web/dist/index.html'), 'Build first: pnpm build');

rmSync(stage, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });

// Real folders instead of links, so the installer can copy them.
const exec = process.env.npm_execpath ?? '';
const pnpm = exec.includes('pnpm') ? `"${process.execPath}" "${exec}"` : 'npx -y pnpm@10.28.0';
execSync(`${pnpm} --filter @pos/server deploy --prod --legacy --config.node-linker=hoisted "${join(stage, 'server')}"`, { cwd: root, stdio: 'inherit' });
// Source, tests and any .env must never reach a customer.
rmSync(join(stage, 'server/node_modules/@pos/shared/src'), { recursive: true, force: true });
for (const extra of ['apps', 'src', 'test', '.env', '.env.example', 'tsconfig.json', 'drizzle.config.ts']) {
  rmSync(join(stage, 'server', extra), { recursive: true, force: true });
}
for (const folder of ['dist', 'drizzle']) cpSync(join(root, 'apps/server', folder), join(stage, 'server', folder), { recursive: true });

cpSync(join(root, 'apps/web/dist'), join(stage, 'web'), { recursive: true });
cpSync(join(root, 'config'), join(stage, 'config'), { recursive: true });
for (const folder of ['bin', 'lib', 'share']) cpSync(join(pg, folder), join(stage, 'pgsql', folder), { recursive: true });

// PostgreSQL needs the Visual C++ runtime, which a new PC may not have.
if (process.platform === 'win32') {
  for (const dll of ['vcruntime140.dll', 'vcruntime140_1.dll', 'msvcp140.dll']) {
    const from = join(process.env.SystemRoot, 'System32', dll);
    need(from, `Missing ${from}: install the Visual C++ runtime on this PC.`);
    cpSync(from, join(stage, 'pgsql', 'bin', dll));
  }
}
console.log('Staged server, web app and PostgreSQL in apps/terminal/stage');
