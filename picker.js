const { app, BrowserWindow, desktopCapturer } = require('electron');
const fs = require('fs');
const path = require('path');

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');

function card(source, index) {
  return '<a href="#' + index + '"><img src="data:image/jpeg;base64,' + source.thumbnail.toJPEG(70).toString('base64') + '"><span>' + esc(source.name) + '</span></a>';
}

function page(sources) {
  const list = sources.map(card);
  const screens = list.filter((_c, i) => sources[i].id.startsWith('screen:')).join('');
  const windows = list.filter((_c, i) => !sources[i].id.startsWith('screen:')).join('');
  return '<!doctype html><meta charset="utf-8"><title>Ekran paylaş</title><style>'
    + 'body{margin:0;padding:16px;background:#313338;color:#dbdee1;font:14px "Segoe UI",sans-serif}'
    + 'h3{margin:8px 0 10px;font-size:13px;color:#949ba4}'
    + 'div{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:12px}'
    + 'a{display:block;padding:8px;border-radius:8px;background:#2b2d31;border:2px solid transparent;color:inherit;text-decoration:none}'
    + 'a:hover,a:focus{border-color:#0f9d8a;outline:none}'
    + 'img{width:100%;aspect-ratio:16/9;object-fit:contain;background:#000;border-radius:4px}'
    + 'span{display:block;margin-top:6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'
    + '</style><h3>Ekranlar</h3><div>' + screens + '</div>' + (windows ? '<h3>Pencereler</h3><div>' + windows + '</div>' : '');
}

async function pickSource(parent) {
  const sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 320, height: 180 } });
  if (!sources.length) return null;
  const file = path.join(app.getPath('temp'), 'ggcord-ekran-sec.html');
  fs.writeFileSync(file, page(sources));
  return new Promise((resolve) => {
    const picker = new BrowserWindow({
      parent,
      modal: true,
      width: 760,
      height: 560,
      title: 'Ekran paylaş',
      backgroundColor: '#313338',
      autoHideMenuBar: true,
      minimizable: false,
      maximizable: false,
      webPreferences: { javascript: false, sandbox: true, contextIsolation: true, nodeIntegration: false }
    });
    let chosen = null;
    picker.webContents.on('did-navigate-in-page', (_e, url) => {
      const hash = new URL(url).hash.slice(1);
      chosen = hash ? sources[Number(hash)] || null : null;
      picker.close();
    });
    picker.webContents.on('before-input-event', (_e, input) => {
      if (input.key === 'Escape') picker.close();
    });
    picker.on('closed', () => {
      try { fs.unlinkSync(file); } catch (e) {}
      resolve(chosen);
    });
    picker.loadFile(file);
  });
}

function setupScreenShare(win, siteUrl) {
  const origin = new URL(siteUrl).origin;
  let picking = false;
  win.webContents.session.setDisplayMediaRequestHandler(async (request, callback) => {
    let source = null;
    let owner = false;
    try {
      if (!picking && new URL(request.securityOrigin).origin === origin) {
        picking = true;
        owner = true;
        source = await pickSource(win);
      }
    } catch (e) {}
    if (owner) picking = false;
    try { callback(source ? { video: source } : {}); } catch (e) {}
  });
}

module.exports = { setupScreenShare };
