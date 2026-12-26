const { contextBridge, ipcRenderer } = require('electron');
let cb = null;
ipcRenderer.on('overlay-data', (_e, data) => { if (cb) cb(data); });
contextBridge.exposeInMainWorld('ggcordOverlay', {
  onData(fn) { cb = fn; }
});
