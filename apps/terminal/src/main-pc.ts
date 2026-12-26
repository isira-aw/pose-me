/** First-run choice, and the server, tray icon and back office on the Main PC. */
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, Tray } from 'electron';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { buildShopConfig, checkAnswers, SetupAnswers } from './first-run';
import { backupsToDelete, LocalServer } from './local-server';
import { setupPage } from './setup-page';

/** Present only in the full installer; a plain development run has no server inside. */
const resources = () => process.env.POS_RESOURCES ?? process.resourcesPath;
export const hasBundledServer = () => fs.existsSync(path.join(resources(), 'server', 'dist', 'main.js'));

const dataDir = () => path.join(app.getPath('userData'), 'shop-data');
const modeFile = () => path.join(app.getPath('userData'), 'install-mode.json');

let server: LocalServer | null = null;
let tray: Tray | null = null;
export let quitting = false;
export const isMainPc = () => !!server;

function makeServer() {
  return new LocalServer({
    resources: resources(),
    dataDir: dataDir(),
    nodeExec: process.execPath,
    onFailure: (m) => dialog.showErrorBox('Shop server', m),
  });
}

interface Install {
  mode?: 'main' | 'extra';
  /** A second disk or USB folder that gets a copy of every backup. */
  copyTo?: string;
}

function install(): Install {
  try {
    return JSON.parse(fs.readFileSync(modeFile(), 'utf8'));
  } catch {
    return {};
  }
}
const saveInstall = (patch: Install) => fs.writeFileSync(modeFile(), JSON.stringify({ ...install(), ...patch }));

function prune(dir: string) {
  for (const name of backupsToDelete(fs.readdirSync(dir))) fs.rmSync(path.join(dir, name), { force: true });
}

/** Returns a message saying what happened. */
async function backupNow(): Promise<string> {
  const file = await server!.backup();
  prune(server!.backupDir);
  const { copyTo } = install();
  if (!copyTo) return `Backup saved:\n${file}\n\nIt is on this PC only. Choose a second disk or USB to copy backups to.`;
  fs.copyFileSync(file, path.join(copyTo, path.basename(file)));
  prune(copyTo);
  return `Backup saved and copied to ${copyTo}`;
}

let backupWarned = false;
function scheduleBackups() {
  const run = () =>
    void backupNow().then(
      () => (backupWarned = false),
      (e) => {
        // Say so once, not every hour.
        if (!backupWarned) dialog.showErrorBox('Backup problem', (e as Error).message);
        backupWarned = true;
      },
    );
  setTimeout(run, 60_000);
  setInterval(run, 60 * 60_000);
}

function chooseBackupFile(): string | undefined {
  return dialog.showOpenDialogSync({ title: 'Choose a backup', properties: ['openFile'], filters: [{ name: 'POS backup', extensions: ['posbak'] }] })?.[0];
}

async function saveSetup(a: SetupAnswers): Promise<string | null> {
  const bad = checkAnswers(a);
  if (bad) return bad;
  if (a.mode === 'restore') {
    const file = chooseBackupFile();
    if (!file) return 'No backup chosen.';
    const s = makeServer();
    try {
      await s.restore(file);
    } catch (e) {
      await s.stop();
      return (e as Error).message;
    }
    server = s;
  }
  if (a.mode === 'main') {
    const s = makeServer();
    const template = JSON.parse(fs.readFileSync(path.join(resources(), 'config', 'shop.config.json'), 'utf8'));
    const config = buildShopConfig(template, a);
    fs.mkdirSync(dataDir(), { recursive: true });
    fs.writeFileSync(s.shopConfigPath, JSON.stringify(config, null, 2));
    try {
      await s.start();
    } catch (e) {
      await s.stop();
      return (e as Error).message;
    }
    // The server has stored them hashed; do not leave them readable on disk.
    fs.writeFileSync(s.shopConfigPath, JSON.stringify({ ...config, owner: { username: 'owner', fullName: 'Shop Owner' } }, null, 2));
    server = s;
  }
  saveInstall({ mode: a.mode === 'extra' ? 'extra' : 'main' });
  return null;
}

function askSetup(): Promise<void> {
  return new Promise((resolve) => {
    const win = new BrowserWindow({
      width: 480,
      height: 760,
      autoHideMenuBar: true,
      title: 'Set up',
      webPreferences: { preload: path.join(__dirname, 'preload-setup.js'), contextIsolation: true },
    });
    let done = false;
    ipcMain.handle('setup:save', async (_e, a: SetupAnswers) => {
      const error = await saveSetup(a);
      if (!error) {
        done = true;
        resolve();
        setImmediate(() => win.destroy());
      }
      return error;
    });
    win.on('closed', () => {
      ipcMain.removeHandler('setup:save');
      if (!done) app.quit();
    });
    void win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(setupPage));
  });
}

/** Asks on first run, then makes sure the Main PC's server is up. Resolves before the till opens. */
export async function prepare(): Promise<void> {
  if (!hasBundledServer()) return;
  const { mode } = install();
  if (!mode) return askSetup();
  if (mode === 'extra') return;
  const s = makeServer();
  server = s;
  try {
    await s.start();
  } catch (e) {
    dialog.showErrorBox('The shop server did not start', `${(e as Error).message}\n\nThe till will open and keep selling offline.`);
  }
}

function otherTillsAddress() {
  const found = Object.values(os.networkInterfaces())
    .flat()
    .filter((n) => n && n.family === 'IPv4' && !n.internal)
    .map((n) => `http://${n!.address}:${server!.port}`);
  return found.length ? found.join('\n') : 'Connect this PC to the shop network first.';
}

/** Keeps the server running when the till window is closed. */
export function addTray(showTill: () => void, openBackOffice: () => void) {
  if (!server) return;
  scheduleBackups();
  const pixels = Buffer.alloc(16 * 16 * 4);
  for (let i = 0; i < pixels.length; i += 4) pixels.set([0x6e, 0x76, 0x0f, 0xff], i); // BGRA
  tray = new Tray(nativeImage.createFromBitmap(pixels, { width: 16, height: 16 }));
  tray.setToolTip('Shop server is running');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open till', click: showTill },
      { label: 'Back office', click: openBackOffice },
      {
        label: 'Address for extra tills',
        click: () => void dialog.showMessageBox({ type: 'info', message: 'On an extra till, enter this server address:', detail: otherTillsAddress() }),
      },
      { type: 'separator' },
      {
        label: 'Back up now',
        click: () => void backupNow().then((m) => dialog.showMessageBox({ message: m }), (e) => dialog.showErrorBox('Backup problem', (e as Error).message)),
      },
      {
        label: 'Copy backups to a disk or USB...',
        click: () => {
          const dir = dialog.showOpenDialogSync({ properties: ['openDirectory', 'createDirectory'] })?.[0];
          if (!dir) return;
          saveInstall({ copyTo: dir });
          void backupNow().then((m) => dialog.showMessageBox({ message: m }), (e) => dialog.showErrorBox('Backup problem', (e as Error).message));
        },
      },
      {
        label: 'Restore from a backup...',
        click: () => {
          const file = chooseBackupFile();
          if (!file) return;
          const sure = dialog.showMessageBoxSync({ type: 'warning', buttons: ['Cancel', 'Restore'], defaultId: 0, message: 'Replace the shop data with this backup? Sales made after it was saved will be gone.' });
          if (sure !== 1) return;
          void server!.restore(file).then(
            () => dialog.showMessageBox({ message: 'Restored.' }),
            (e) => dialog.showErrorBox('Restore failed', (e as Error).message),
          );
        },
      },
      { type: 'separator' },
      {
        label: 'Stop the shop server and close',
        click: () => {
          if (dialog.showMessageBoxSync({ type: 'warning', buttons: ['Cancel', 'Close'], defaultId: 0, message: 'Other tills will lose the server. Close?' }) === 1) app.quit();
        },
      },
    ]),
  );
  tray.on('double-click', showTill);
  // A test run with its own data folder must not register itself to start with Windows.
  if (app.isPackaged && !app.commandLine.hasSwitch('user-data-dir')) app.setLoginItemSettings({ openAtLogin: true });
}

app.on('before-quit', (e) => {
  if (quitting) return;
  quitting = true;
  if (!server) return;
  e.preventDefault();
  void server.stop().finally(() => app.quit());
});
