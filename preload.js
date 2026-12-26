const { contextBridge, ipcRenderer } = require('electron');
let cb = null;
let last;
ipcRenderer.on('ggcord-game', (_e, game) => {
  last = game;
  if (cb) cb(game);
});
contextBridge.exposeInMainWorld('ggcordDesktop', {
  onGame(fn) {
    cb = fn;
    if (last !== undefined) fn(last);
  },
  setActive(isActive) {
    try { ipcRenderer.send('ggcord-active', !!isActive); } catch (e) {}
  },
  updateOverlay(data) {
    try { ipcRenderer.send('ggcord-overlay', data); } catch (e) {}
  }
});
