/**
 * Desktop till app.
 *
 * Loads the POS screen from files bundled inside the app (through an app://
 * scheme, so storage works like a normal web page) and gives it a small
 * bridge for hardware the browser cannot reach:
 *   - raw ESC/POS, ZPL and TSPL to network printers (TCP 9100)
 *   - raw bytes to USB printers installed in the OS
 *   - silent HTML printing to any installed printer (Sinhala / Tamil text)
 *   - a customer display window on the second screen
 *
 * Settings: %APPDATA%/POS Till/till-config.json
 *   { "kiosk": true, "customerDisplay": true, "devTools": false }
 */
import { app, BrowserWindow, ipcMain, protocol, screen, net as enet, Menu, dialog } from 'electron';
import { execFile } from 'child_process';
import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import * as mainPc from './main-pc';

interface TillConfig {
  kiosk: boolean;
  customerDisplay: boolean;
  devTools: boolean;
}

interface PrinterTarget {
  mode: 'network' | 'system' | 'browser' | 'none';
  host?: string;
  port?: number;
  printerName?: string;
}

const configPath = () => path.join(app.getPath('userData'), 'till-config.json');
function loadConfig(): TillConfig {
  const defaults: TillConfig = { kiosk: false, customerDisplay: false, devTools: false };
  try {
    return { ...defaults, ...JSON.parse(fs.readFileSync(configPath(), 'utf8')) };
  } catch {
    fs.mkdirSync(path.dirname(configPath()), { recursive: true });
    fs.writeFileSync(configPath(), JSON.stringify(defaults, null, 2));
    return defaults;
  }
}

protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);

const webRoot = path.join(__dirname, '..', 'web');
let mainWindow: BrowserWindow | null = null;
let displayWindow: BrowserWindow | null = null;

// One copy of the till app only (two copies would fight over printers).
if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => {
  showTill();
});

function showTill() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function openBackOffice() {
  const win = new BrowserWindow({
    width: 1366,
    height: 800,
    autoHideMenuBar: true,
    title: 'Back office',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: false },
  });
  void win.loadURL('app://pos/index.html#/');
}

function sendRaw(host: string, port: number, data: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    const sock = new net.Socket();
    let done = false;
    const finish = (err?: Error) => {
      if (done) return;
      done = true;
      sock.destroy();
      err ? reject(new Error(`Printer ${host}:${port} not reachable (${err.message})`)) : resolve();
    };
    sock.setTimeout(8000, () => finish(new Error('timeout')));
    sock.once('error', finish);
    sock.connect(port, host, () => sock.write(data, (err) => (err ? finish(err) : sock.end(() => finish()))));
  });
}

/**
 * Raw bytes to a printer installed in the operating system.
 * Windows: share the printer (Printer properties, Sharing) and use the share
 * name as the printer name. The bytes are copied to \\localhost\<share>.
 * Linux / macOS: sent with CUPS "lp -o raw".
 */
function rawToSystemPrinter(name: string, data: Buffer): Promise<void> {
  const file = path.join(os.tmpdir(), `pos-${Date.now()}-${Math.random().toString(36).slice(2)}.bin`);
  fs.writeFileSync(file, data);
  const cleanup = () => fs.promises.unlink(file).catch(() => {});
  return new Promise((resolve, reject) => {
    const done = (err: Error | null) => {
      void cleanup();
      err ? reject(new Error(`Printing to "${name}" failed: ${err.message}`)) : resolve();
    };
    if (process.platform === 'win32') {
      if (!/^[\w .()-]{1,80}$/.test(name)) return done(new Error('invalid printer share name'));
      execFile('cmd.exe', ['/c', 'copy', '/b', file, `\\\\localhost\\${name}`], { windowsHide: true }, (err) => done(err));
    } else {
      execFile('lp', ['-d', name, '-o', 'raw', file], (err) => done(err));
    }
  });
}

async function printHtml(target: PrinterTarget, html: string) {
  const win = new BrowserWindow({ show: false, webPreferences: { javascript: true, sandbox: true } });
  try {
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    await new Promise<void>((resolve, reject) =>
      win.webContents.print(
        { silent: true, printBackground: true, deviceName: target.printerName || undefined, margins: { marginType: 'none' } },
        (ok, reason) => (ok ? resolve() : reject(new Error(reason || 'print failed'))),
      ),
    );
  } finally {
    win.destroy();
  }
}

function openCustomerDisplay() {
  if (displayWindow && !displayWindow.isDestroyed()) {
    displayWindow.focus();
    return;
  }
  const displays = screen.getAllDisplays();
  const primary = screen.getPrimaryDisplay();
  const second = displays.find((d) => d.id !== primary.id);
  const b = (second ?? primary).bounds;
  displayWindow = new BrowserWindow({
    x: b.x,
    y: b.y,
    width: second ? b.width : 800,
    height: second ? b.height : 600,
    fullscreen: !!second,
    autoHideMenuBar: true,
    title: 'Customer display',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: false },
  });
  void displayWindow.loadURL('app://pos/index.html#/display');
}

function registerIpc() {
  ipcMain.handle('pos:printRaw', async (_e, target: PrinterTarget, data: number[]) => {
    const buf = Buffer.from(Uint8Array.from(data));
    if (target.mode === 'network') {
      if (!target.host) throw new Error('Printer IP address is not set');
      return sendRaw(target.host, target.port ?? 9100, buf);
    }
    if (target.mode === 'system') {
      if (!target.printerName) throw new Error('Printer name is not set');
      return rawToSystemPrinter(target.printerName, buf);
    }
    throw new Error(`Cannot send raw data in ${target.mode} mode`);
  });
  ipcMain.handle('pos:printHtml', (_e, target: PrinterTarget, html: string) => printHtml(target, html));
  ipcMain.handle('pos:listPrinters', async () => {
    const list = await mainWindow!.webContents.getPrintersAsync();
    return list.map((p) => ({ name: p.name, isDefault: (p as { isDefault?: boolean }).isDefault ?? false }));
  });
  ipcMain.handle('pos:openCustomerDisplay', () => openCustomerDisplay());
}

function createWindow(cfg: TillConfig) {
  mainWindow = new BrowserWindow({
    width: 1366,
    height: 768,
    minWidth: 1024,
    minHeight: 700,
    kiosk: cfg.kiosk,
    autoHideMenuBar: true,
    title: 'POS Till',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: false, devTools: cfg.devTools },
  });
  void mainWindow.loadURL('app://pos/index.html#/pos');
  // Keep links to the outside world out of the till window.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => (url.includes('#/display') ? (openCustomerDisplay(), { action: 'deny' }) : { action: 'deny' }));
  mainWindow.on('close', (e) => {
    // On the Main PC closing the till only hides it: other tills need the server.
    if (mainPc.isMainPc()) {
      if (!mainPc.quitting) {
        e.preventDefault();
        mainWindow!.hide();
      }
      return;
    }
    if (!cfg.kiosk) return;
    const choice = dialog.showMessageBoxSync(mainWindow!, { type: 'question', buttons: ['Stay open', 'Close till app'], defaultId: 0, message: 'Close the till app?' });
    if (choice === 0) e.preventDefault();
  });
}

app.whenReady().then(async () => {
  const cfg = loadConfig();
  protocol.handle('app', (req) => {
    const url = new URL(req.url);
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/' || !rel) rel = '/index.html';
    const file = path.normalize(path.join(webRoot, rel));
    if (!file.startsWith(webRoot)) return new Response('Not found', { status: 404 });
    return enet.fetch(pathToFileURL(file).toString());
  });
  Menu.setApplicationMenu(
    cfg.devTools
      ? Menu.buildFromTemplate([{ label: 'Debug', submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { role: 'quit' }] }])
      : null,
  );
  registerIpc();
  // Stay open while the setup window closes and before the till window exists.
  const keepOpen = () => {};
  app.on('window-all-closed', keepOpen);
  await mainPc.prepare();
  createWindow(cfg);
  mainPc.addTray(showTill, openBackOffice);
  app.off('window-all-closed', keepOpen);
  app.on('window-all-closed', () => app.quit());
  if (cfg.customerDisplay) setTimeout(openCustomerDisplay, 1500);
});
