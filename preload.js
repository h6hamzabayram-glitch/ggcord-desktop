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
  }
});
