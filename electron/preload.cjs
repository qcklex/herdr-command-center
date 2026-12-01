const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('ccFiles', {
  pathOf: file => { try { return webUtils.getPathForFile(file) || ''; } catch { return ''; } },
  save: (name, bytes) => ipcRenderer.invoke('cc-attach-bytes', String(name ?? ''), bytes),
});
