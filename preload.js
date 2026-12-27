const { contextBridge, ipcRenderer } = require('electron');
let cb = null;
let last;
ipcRenderer.on('ggcord-game', (_e, game) => {
  last = game;
  if (cb) cb(game);
});
let actionCb = null;
ipcRenderer.on('ggcord-action', (_e, action) => {
  if (actionCb) actionCb(action);
});
contextBridge.exposeInMainWorld('ggcordDesktop', {
  overlayStyle: 2,
  configure(settings) {
    try { ipcRenderer.send('ggcord-settings', settings); } catch (e) {}
  },
  onAction(fn) {
    actionCb = fn;
  },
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

let bar = null;
let dismissed = false;
let update = null;

function el(tag, css, text) {
  const n = document.createElement(tag);
  n.style.cssText = css;
  if (text) n.textContent = text;
  return n;
}

function drawUpdate() {
  if (!update || !document.body) return;
  if (bar) bar.remove();
  bar = null;
  if (dismissed) return;
  bar = el('div', 'position:fixed;right:16px;top:16px;z-index:2147483647;display:flex;align-items:center;gap:10px;padding:10px 14px;border-radius:10px;background:#2b2d31;color:#fff;font:14px "Segoe UI",sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.45);-webkit-app-region:no-drag');
  const label = update.ready
    ? 'GGCORD ' + update.version + ' hazır'
    : 'Yeni sürüm indiriliyor… %' + update.percent;
  bar.appendChild(el('span', '', label));
  if (update.ready) {
    const go = el('button', 'border:0;border-radius:6px;padding:6px 14px;background:#0f9d8a;color:#fff;font:inherit;cursor:pointer', 'Güncelle');
    go.onclick = () => {
      go.disabled = true;
      go.textContent = 'Güncelleniyor…';
      ipcRenderer.send('ggcord-update-install');
    };
    const later = el('button', 'border:0;background:none;color:#949ba4;font:inherit;cursor:pointer', 'Sonra');
    later.onclick = () => {
      dismissed = true;
      drawUpdate();
    };
    bar.append(go, later);
  }
  document.body.appendChild(bar);
}

ipcRenderer.on('ggcord-update', (_e, data) => {
  if (update && data.ready && !update.ready) dismissed = false;
  update = data;
  drawUpdate();
});

window.addEventListener('DOMContentLoaded', drawUpdate);
