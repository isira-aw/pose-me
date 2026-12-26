import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('setupBridge', {
  save: (answers: unknown) => ipcRenderer.invoke('setup:save', answers),
});
