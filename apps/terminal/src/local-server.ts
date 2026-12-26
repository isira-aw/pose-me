/**
 * Runs the shop's database and server on the Main PC, from files packed inside
 * the app. No Electron imports, so it can be run and tested with plain Node.
 */
import { ChildProcess, execFile, spawn } from 'child_process';
import { randomBytes } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { pipeline } from 'stream/promises';

export interface LocalServerOptions {
  /** Folder holding pgsql/, server/, web/ and config/. */
  resources: string;
  /** Folder for the database and secrets. Survives app updates. */
  dataDir: string;
  port?: number;
  dbPort?: number;
  /** Program that runs the server: Node, or the app itself as Node. */
  nodeExec: string;
  /** Called if the server stops on its own and cannot be restarted. */
  onFailure?: (message: string) => void;
}

interface Secrets {
  dbPassword: string;
  jwtSecret: string;
}

const BACKUP_MAGIC = 'POSBAK1';

/** Keeps the newest 48 backups, and the last one of each day for 30 days. */
export function backupsToDelete(names: string[]): string[] {
  const sorted = names.filter((n) => /^pos-.*\.posbak$/.test(n)).sort().reverse();
  const days = new Set<string>();
  return sorted.filter((name, i) => {
    const day = name.slice(4, 14);
    const lastOfDay = !days.has(day) && days.size < 30;
    if (lastOfDay) days.add(day);
    return i >= 48 && !lastOfDay;
  });
}

export class LocalServer {
  private child: ChildProcess | null = null;
  private stopping = false;
  private restarts = 0;
  readonly port: number;
  private dbPort: number;

  constructor(private o: LocalServerOptions) {
    this.port = o.port ?? 4000;
    this.dbPort = o.dbPort ?? 54329;
  }

  private get pgData() {
    return path.join(this.o.dataDir, 'pgdata');
  }

  private pg(name: string) {
    return path.join(this.o.resources, 'pgsql', 'bin', process.platform === 'win32' ? `${name}.exe` : name);
  }

  get shopConfigPath() {
    return path.join(this.o.dataDir, 'shop.config.json');
  }

  private secrets(): Secrets {
    const file = path.join(this.o.dataDir, 'secrets.json');
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
    // A new password would lock us out of an existing database.
    if (fs.existsSync(this.pgData)) throw new Error(`The database exists but ${file} is missing. Restore that file.`);
    const s = { dbPassword: randomBytes(24).toString('hex'), jwtSecret: randomBytes(48).toString('hex') };
    fs.writeFileSync(file, JSON.stringify(s), { mode: 0o600 });
    return s;
  }

  /** Runs a PostgreSQL tool. Output is ignored: a started server would hold the pipe open. */
  private run(name: string, args: string[], env?: NodeJS.ProcessEnv): Promise<number> {
    return new Promise((resolve, reject) => {
      const p = spawn(this.pg(name), args, { stdio: 'ignore', windowsHide: true, env: { ...process.env, ...env } });
      p.once('error', reject);
      p.once('exit', (code) => resolve(code ?? 1));
    });
  }

  private query(password: string, sql: string): Promise<string> {
    return new Promise((resolve, reject) => {
      execFile(
        this.pg('psql'),
        ['-h', '127.0.0.1', '-p', String(this.dbPort), '-U', 'postgres', '-d', 'postgres', '-w', '-tAc', sql],
        { env: { ...process.env, PGPASSWORD: password }, windowsHide: true },
        (err, out) => (err ? reject(err) : resolve(out.trim())),
      );
    });
  }

  private async startDatabase(s: Secrets) {
    if (!fs.existsSync(this.pgData)) {
      // Built under another name, so a power cut cannot leave half a database behind.
      const tmp = `${this.pgData}.new`;
      const pw = path.join(this.o.dataDir, 'pw.tmp');
      fs.rmSync(tmp, { recursive: true, force: true });
      fs.writeFileSync(pw, s.dbPassword, { mode: 0o600 });
      try {
        const code = await this.run('initdb', ['-D', tmp, '-U', 'postgres', '-A', 'scram-sha-256', `--pwfile=${pw}`, '-E', 'UTF8', '--locale=C']);
        if (code !== 0) throw new Error(`Could not create the database (initdb ${code})`);
      } finally {
        fs.rmSync(pw, { force: true });
      }
      fs.renameSync(tmp, this.pgData);
    }
    if ((await this.run('pg_ctl', ['status', '-D', this.pgData])) !== 0) {
      const log = path.join(this.o.dataDir, 'database.log');
      const code = await this.run('pg_ctl', ['start', '-D', this.pgData, '-l', log, '-w', '-o', `-p ${this.dbPort} -h 127.0.0.1`]);
      if (code !== 0) throw new Error(`The database did not start. See ${log}`);
    }
    if ((await this.query(s.dbPassword, "SELECT 1 FROM pg_database WHERE datname='pos'")) !== '1') {
      await this.query(s.dbPassword, 'CREATE DATABASE pos');
    }
  }

  private async healthy(): Promise<boolean> {
    try {
      return (await fetch(`http://127.0.0.1:${this.port}/api/health`, { signal: AbortSignal.timeout(2000) })).ok;
    } catch {
      return false;
    }
  }

  private async startServer(s: Secrets) {
    const dir = path.join(this.o.resources, 'server');
    const log = fs.openSync(path.join(this.o.dataDir, 'server.log'), 'a');
    const child = spawn(this.o.nodeExec, [path.join(dir, 'dist', 'main.js')], {
      cwd: this.o.dataDir,
      stdio: ['ignore', log, log],
      windowsHide: true,
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        NODE_ENV: 'production',
        SERVER_MODE: 'branch',
        BRANCH_CODE: 'MAIN',
        HQ_URL: '',
        SYNC_KEY: '',
        PORT: String(this.port),
        DATABASE_URL: `postgresql://postgres:${s.dbPassword}@127.0.0.1:${this.dbPort}/pos`,
        JWT_SECRET: s.jwtSecret,
        WEB_DIST: path.join(this.o.resources, 'web'),
        SHOP_CONFIG: this.shopConfigPath,
      },
    });
    fs.closeSync(log);
    this.child = child;
    let exited = false;
    child.once('error', () => (exited = true));
    child.once('exit', () => {
      exited = true;
      if (this.child !== child || this.stopping) return;
      this.child = null;
      if (this.restarts++ < 3) void this.startServer(s).catch((e) => this.o.onFailure?.((e as Error).message));
      else this.o.onFailure?.('The shop server keeps stopping. See server.log.');
    });
    for (let i = 0; i < 120 && !exited; i++) {
      if (await this.healthy()) return;
      await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error(`The shop server did not start. See ${path.join(this.o.dataDir, 'server.log')}`);
  }

  private connection() {
    return ['-h', '127.0.0.1', '-p', String(this.dbPort), '-U', 'postgres', '-w'];
  }

  private async stopServer() {
    const child = this.child;
    this.child = null;
    if (child && child.exitCode === null) {
      await new Promise<void>((resolve) => {
        child.once('exit', () => resolve());
        child.kill();
        setTimeout(resolve, 5000);
      });
    }
  }

  get backupDir() {
    return path.join(this.o.dataDir, 'backups');
  }

  /**
   * Writes one backup file: a header line, then a pg_dump of the database.
   * The header keeps the server secret, so tills stay paired after a restore.
   * The file is NOT encrypted: it holds the shop's data.
   */
  async backup(): Promise<string> {
    const s = this.secrets();
    fs.mkdirSync(this.backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const file = path.join(this.backupDir, `pos-${stamp}.posbak`);
    const dump = `${file}.dump`;
    try {
      const code = await this.run('pg_dump', [...this.connection(), '-Fc', '-f', dump, 'pos'], { PGPASSWORD: s.dbPassword });
      if (code !== 0) throw new Error(`Backup failed (pg_dump ${code})`);
      fs.writeFileSync(`${file}.part`, `${BACKUP_MAGIC}\n${JSON.stringify({ jwtSecret: s.jwtSecret, createdAt: new Date().toISOString() })}\n`);
      await pipeline(fs.createReadStream(dump), fs.createWriteStream(`${file}.part`, { flags: 'a' }));
      fs.renameSync(`${file}.part`, file);
    } finally {
      fs.rmSync(dump, { force: true });
      fs.rmSync(`${file}.part`, { force: true });
    }
    return file;
  }

  /** Puts a backup back. The current data is backed up first and only replaced if the restore works. */
  async restore(file: string): Promise<void> {
    const data = fs.readFileSync(file);
    const first = data.indexOf(10);
    const second = data.indexOf(10, first + 1);
    if (data.subarray(0, first).toString() !== BACKUP_MAGIC || second < 0) throw new Error('This is not a backup file.');
    const header = JSON.parse(data.subarray(first + 1, second).toString()) as { jwtSecret: string };

    fs.mkdirSync(this.o.dataDir, { recursive: true });
    const s = this.secrets();
    const env = { PGPASSWORD: s.dbPassword };
    await this.startDatabase(s);
    const running = !!this.child;
    const dump = path.join(this.o.dataDir, 'restore.dump');
    let done = false;
    try {
      fs.writeFileSync(dump, data.subarray(second + 1));
      await this.query(s.dbPassword, 'DROP DATABASE IF EXISTS pos_restore');
      await this.query(s.dbPassword, 'CREATE DATABASE pos_restore');
      const code = await this.run('pg_restore', [...this.connection(), '--no-owner', '--exit-on-error', '-d', 'pos_restore', dump], env);
      if (code !== 0) throw new Error('This backup is damaged and could not be restored. Nothing was changed.');
      await this.stopServer();
      // Keep what is there now, unless this is a brand new PC.
      const hasData = fs.existsSync(path.join(this.o.dataDir, 'restored-or-started'));
      if (hasData) await this.backup();
      await this.query(s.dbPassword, 'DROP DATABASE pos WITH (FORCE)');
      await this.query(s.dbPassword, 'ALTER DATABASE pos_restore RENAME TO pos');
      fs.writeFileSync(path.join(this.o.dataDir, 'secrets.json'), JSON.stringify({ ...s, jwtSecret: header.jwtSecret }), { mode: 0o600 });
      done = true;
    } finally {
      fs.rmSync(dump, { force: true });
      // Start again with whatever data is in place.
      if (done || (running && !this.child)) await this.startServer(this.secrets());
    }
  }

  async start() {
    this.stopping = false;
    fs.mkdirSync(this.o.dataDir, { recursive: true });
    if (await this.healthy()) throw new Error(`Another program is already using port ${this.port}.`);
    const s = this.secrets();
    await this.startDatabase(s);
    await this.startServer(s);
    fs.writeFileSync(path.join(this.o.dataDir, 'restored-or-started'), '');
  }

  async stop() {
    this.stopping = true;
    await this.stopServer();
    if (fs.existsSync(this.pgData)) await this.run('pg_ctl', ['stop', '-D', this.pgData, '-m', 'fast', '-w']);
  }
}
