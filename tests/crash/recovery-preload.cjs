// Preload for the crash-recovery harness: exactly the one bridge the real
// renderer uses to pull main-process answers after a reload.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('recovery', {
  pull: () => ipcRenderer.invoke('get-restorable-answers'),
});
