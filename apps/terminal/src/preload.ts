/** Exposes a narrow hardware bridge to the till page as window.posBridge. */
import { contextBridge, ipcRenderer } from 'electron';

interface PrinterTarget {
  mode: 'network' | 'system' | 'browser' | 'none';
  host?: string;
  port?: number;
  printerName?: string;
}

contextBridge.exposeInMainWorld('posBridge', {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  version: (require('../package.json') as { version: string }).version,
  printRaw: (target: PrinterTarget, data: number[]) => ipcRenderer.invoke('pos:printRaw', target, data),
  printHtml: (target: PrinterTarget, html: string) => ipcRenderer.invoke('pos:printHtml', target, html),
  listPrinters: () => ipcRenderer.invoke('pos:listPrinters'),
  openCustomerDisplay: () => ipcRenderer.invoke('pos:openCustomerDisplay'),
});
