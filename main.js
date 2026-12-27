const { app, BrowserWindow, shell, Tray, Menu, nativeImage, ipcMain, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const { detectGame, detectByNames, iconCandidates, steamIconFile } = require('./detect');
const { setupScreenShare } = require('./picker');
const { windowedProcesses, foregroundPath, keyDown } = require('./windows');

const SITE_URL = 'https://ggcord16.vercel.app';
const POLL_MS = 15000;

function loadCfg() {
  const cfg = { db: {}, adlar: {}, klasorler: [], yoksay: [] };
  try {
    cfg.db = JSON.parse(fs.readFileSync(path.join(__dirname, 'games-db.json'), 'utf8'));
  } catch (e) {}
  const files = [path.join(__dirname, 'games.json'), path.join(path.dirname(process.execPath), 'games.json'), path.join(app.getPath('userData'), 'games.json')];
  for (const f of files) {
    try {
      const j = JSON.parse(fs.readFileSync(f, 'utf8'));
      Object.keys(j.adlar || {}).forEach((k) => { if (j.adlar[k]) cfg.adlar[k] = String(j.adlar[k]); });
      cfg.klasorler = cfg.klasorler.concat(j.klasorler || []);
      cfg.yoksay = cfg.yoksay.concat(j.yoksay || []);
    } catch (e) {}
  }
  return cfg;
}

let win = null;
let current = null;
let currentSince = 0;
let currentIcon = '';
let tray = null;
let isQuitting = false;
let warnedTray = false;
let autoUpdater = null;
let updateReady = null;
const startHidden = process.argv.includes('--hidden');
const OLD_LOGIN_NAME = 'electron.app.' + app.getName();
const dataDir = app.getPath('userData');
app.setName('GGCORD');
app.setPath('userData', dataDir);
app.setAppUserModelId('com.ggcord.desktop');
const gotLock = app.requestSingleInstanceLock();
const cfg = loadCfg();

function pickGame(list) {
  let best = null;
  for (const p of list) {
    const hit = (p.file && detectGame([p.file], cfg)) || detectByNames([p.exe], cfg);
    if (!hit) continue;
    const since = p.since || Date.now();
    if (!best || since > best.since) best = { name: hit.name, since, file: p.file };
  }
  return best;
}

function iconUrl(img) {
  if (img.isEmpty()) return '';
  const url = (img.getSize().width > 48 ? img.resize({ width: 48, height: 48 }) : img).toDataURL();
  return url.length < 20000 ? url : '';
}

async function iconOf(file, name) {
  const steamRoots = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles].filter(Boolean).map((p) => path.join(p, 'Steam'));
  try {
    const steam = steamIconFile(file, cfg, steamRoots);
    const url = steam ? iconUrl(nativeImage.createFromPath(steam)) : '';
    if (url) return url;
  } catch (e) {}
  for (const exe of iconCandidates(file, name, cfg)) {
    try {
      const url = iconUrl(await app.getFileIcon(path.normalize(exe), { size: 'normal' }));
      if (url) return url;
    } catch (e) {}
  }
  return '';
}

async function poll() {
  const list = windowedProcesses();
  if (!list) return;
  const game = pickGame(list);
  const name = game ? game.name : null;
  if (name !== current) {
    current = name;
    currentSince = game ? game.since : 0;
    currentIcon = '';
    const icon = game ? await iconOf(game.file, name) : '';
    if (current !== name) return;
    currentIcon = icon;
    send();
  }
}

function send() {
  if (win && !win.isDestroyed()) win.webContents.send('ggcord-game', current ? { game: current, since: currentSince, icon: currentIcon } : '');
}

let overlayWin = null;
let overlayReady = false;

const MUTE_KEYS = ['', 'Control+Shift+M', 'F8', 'F9', 'F10'];
const PTT_KEYS = [5, 6, 86, 20, 162, 164];
const OVERLAY = { corner: 'tr', offX: 10, offY: 20, display: 0, direction: 'column', enabled: true, always: false, scale: 100, width: 224, avatar: 28, font: 13, gap: 6, radius: 10, bg: 72, opacity: 100, idle: 100, max: 10, avatarOnly: false, ring: true, ringColor: '#23a55a', nameColor: '#f2f3f5', micIcon: true, onlySpeaking: false, hideSelf: false };
const RANGES = { offX: [0, 1200], offY: [0, 800], display: [0, 3], scale: [60, 200], width: [120, 320], avatar: [18, 64], font: [9, 24], gap: [0, 24], radius: [0, 30], bg: [0, 100], opacity: [20, 100], idle: [10, 100], max: [1, 15] };
const settings = { muteKey: '', ptt: false, pttKey: 6, ...OVERLAY };
let keysActive = false;
let pttTimer = null;

function sendAction(action) {
  if (win && !win.isDestroyed()) win.webContents.send('ggcord-action', action);
}

const MUTE_CODES = { 'Control+Shift+M': [0x11, 0x10, 0x4D], F8: [0x77], F9: [0x78], F10: [0x79] };

function applyKeys() {
  if (pttTimer) clearInterval(pttTimer);
  pttTimer = null;
  if (!keysActive) return;
  const codes = settings.ptt ? [settings.pttKey] : MUTE_CODES[settings.muteKey];
  if (!codes) return;
  const pressed = () => codes.every((code) => keyDown(code) === true);
  let last = pressed();
  pttTimer = setInterval(() => {
    const down = pressed();
    if (down === last) return;
    last = down;
    if (settings.ptt) sendAction({ type: 'ptt', down });
    else if (down) sendAction({ type: 'mute' });
  }, 30);
}

function overlayBounds() {
  const all = screen.getAllDisplays();
  const area = (all[settings.display] || screen.getPrimaryDisplay()).workArea;
  const zoom = settings.scale / 100;
  const rowH = Math.max(settings.avatar + 14, Math.ceil(settings.font * 1.4) + 14);
  const itemW = settings.avatarOnly ? settings.avatar + 10 : settings.width;
  const across = settings.direction === 'row';
  const fit = (value, limit) => Math.min(limit, Math.ceil(value * zoom));
  const width = fit(across ? settings.max * (itemW + settings.gap) + 16 : settings.width + 16, area.width);
  const height = fit(across ? rowH + 16 : settings.max * (rowH + settings.gap) + 16, area.height);
  const [v, h] = settings.corner;
  const clamp = (value, min, max) => Math.round(Math.min(max, Math.max(min, value)));
  const x = h === 'l' ? area.x + settings.offX : h === 'r' ? area.x + area.width - width - settings.offX : area.x + (area.width - width) / 2;
  const y = v === 't' ? area.y + settings.offY : v === 'b' ? area.y + area.height - height - settings.offY : area.y + (area.height - height) / 2;
  return {
    x: clamp(x, area.x, area.x + area.width - width),
    y: clamp(y, area.y, area.y + area.height - height),
    width,
    height
  };
}

function overlayData() {
  const list = (lastOverlayData.participants || []).filter((p) => (!settings.onlySpeaking || p.speaking) && (!settings.hideSelf || !p.me));
  const style = {};
  Object.keys(OVERLAY).forEach((key) => { style[key] = settings[key]; });
  return Object.assign({}, lastOverlayData, { participants: list.slice(0, settings.max), style });
}

function styleOverlay() {
  if (!overlayWin || overlayWin.isDestroyed()) return;
  overlayWin.setBounds(overlayBounds());
  overlayWin.setOpacity(settings.opacity / 100);
  if (overlayReady) overlayWin.webContents.send('overlay-data', overlayData());
}

function applyStyle(data) {
  if (['tl', 'tc', 'tr', 'ml', 'mr', 'bl', 'bc', 'br'].includes(data.corner)) settings.corner = data.corner;
  if (['column', 'row'].includes(data.direction)) settings.direction = data.direction;
  for (const [key, [min, max]] of Object.entries(RANGES)) {
    if (Number.isFinite(data[key])) settings[key] = Math.min(max, Math.max(min, Math.round(data[key])));
  }
  for (const key of Object.keys(OVERLAY)) {
    if (typeof OVERLAY[key] === 'boolean' && typeof data[key] === 'boolean') settings[key] = data[key];
  }
  for (const key of ['ringColor', 'nameColor']) {
    if (/^#[0-9a-f]{6}$/i.test(data[key])) settings[key] = data[key];
  }
}

ipcMain.on('ggcord-settings', (_e, data) => {
  if (!data || typeof data !== 'object') return;
  const before = [settings.muteKey, settings.ptt, settings.pttKey].join();
  if (MUTE_KEYS.includes(data.muteKey)) settings.muteKey = data.muteKey;
  if (PTT_KEYS.includes(data.pttKey)) settings.pttKey = data.pttKey;
  applyStyle(data);
  settings.ptt = !!data.ptt;
  if ([settings.muteKey, settings.ptt, settings.pttKey].join() !== before) applyKeys();
  styleOverlay();
  updateOverlayVisibility();
});
let lastOverlayData = { inCall: false, participants: [] };

function createOverlayWindow() {
  overlayWin = new BrowserWindow({
    ...overlayBounds(),
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    movable: false,
    focusable: false,
    hasShadow: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'overlay-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false
    }
  });
  try { overlayWin.setAlwaysOnTop(true, 'screen-saver'); } catch (e) {}
  try { overlayWin.setIgnoreMouseEvents(true, { forward: true }); } catch (e) {}
  try { overlayWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true }); } catch (e) {}
  overlayWin.setOpacity(settings.opacity / 100);
  const created = overlayWin;
  overlayReady = false;
  created.webContents.once('did-finish-load', () => {
    if (overlayWin !== created) return;
    overlayReady = true;
    created.webContents.send('overlay-data', overlayData());
    updateOverlayVisibility();
  });
  created.loadFile(path.join(__dirname, 'overlay.html'));
  created.on('closed', () => { if (overlayWin === created) overlayWin = null; });
}

let watcher = null;
let gameFocused = false;

function checkForeground() {
  const file = foregroundPath();
  const focused = !!file && !!detectGame([file], cfg);
  if (focused === gameFocused) return;
  gameFocused = focused;
  updateOverlayVisibility();
}

function startWatcher() {
  if (watcher) return;
  watcher = setInterval(checkForeground, 500);
}

function stopWatcher() {
  gameFocused = false;
  if (watcher) clearInterval(watcher);
  watcher = null;
}

function destroyOverlay() {
  const old = overlayWin;
  overlayWin = null;
  overlayReady = false;
  if (old && !old.isDestroyed()) old.destroy();
}

function updateOverlayVisibility() {
  const inCall = !!(lastOverlayData.inCall && lastOverlayData.participants && lastOverlayData.participants.length);
  if (!inCall || !settings.enabled) {
    stopWatcher();
    destroyOverlay();
    return;
  }
  startWatcher();
  if (!gameFocused && !settings.always) {
    if (overlayWin && overlayWin.isVisible()) overlayWin.hide();
    return;
  }
  if (!overlayWin) createOverlayWindow();
  else if (overlayReady && !overlayWin.isVisible()) { overlayWin.showInactive(); overlayWin.moveTop(); }
}

ipcMain.on('ggcord-overlay', (_e, data) => {
  lastOverlayData = data && typeof data === 'object' ? data : { inCall: false, participants: [] };
  if (overlayWin && !overlayWin.isDestroyed()) overlayWin.webContents.send('overlay-data', overlayData());
  if (!!lastOverlayData.inCall !== keysActive) {
    keysActive = !!lastOverlayData.inCall;
    applyKeys();
  }
  updateOverlayVisibility();
});

function showWindow() {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function exePath() { return process.env.PORTABLE_EXECUTABLE_FILE || process.execPath; }
function autoStartEnabled() {
  try { return app.getLoginItemSettings({ path: exePath(), args: ['--hidden'] }).openAtLogin; } catch (e) { return false; }
}
function setAutoStart(on) {
  try { app.setLoginItemSettings({ openAtLogin: on, path: exePath(), args: ['--hidden'] }); } catch (e) {}
}

function migrateAutoStart() {
  if (!app.isPackaged || process.platform !== 'win32') return;
  try {
    const s = app.getLoginItemSettings({ path: exePath(), args: ['--hidden'] });
    if ((s.launchItems || []).some((i) => i.name === OLD_LOGIN_NAME)) {
      app.setLoginItemSettings({ openAtLogin: false, name: OLD_LOGIN_NAME });
      setAutoStart(true);
    }
  } catch (e) {}
}

let updateState = null;
function sendUpdate(state) {
  if (state) updateState = state;
  if (updateState && win && !win.isDestroyed()) win.webContents.send('ggcord-update', updateState);
}

function installUpdate() {
  if (!updateReady || !autoUpdater) return;
  isQuitting = true;
  try { autoUpdater.quitAndInstall(true, true); } catch (e) { app.quit(); }
}

ipcMain.on('ggcord-update-install', installUpdate);

function trayMenu() {
  const items = [{ label: "GGCORD'u aç", click: showWindow }];
  if (updateReady) items.push({ label: 'Güncelle (' + updateReady + ')', click: installUpdate });
  items.push(
    { label: 'Windows ile başlat', type: 'checkbox', checked: autoStartEnabled(), enabled: app.isPackaged, click: (item) => setAutoStart(item.checked) },
    { label: 'Sürüm ' + app.getVersion(), enabled: false },
    { type: 'separator' },
    { label: 'Çıkış', click: () => { isQuitting = true; app.quit(); } }
  );
  return Menu.buildFromTemplate(items);
}

function createTray() {
  try {
    let img = nativeImage.createFromPath(path.join(__dirname, 'icon.png'));
    if (!img.isEmpty()) img = img.resize({ width: 16, height: 16 });
    tray = new Tray(img);
    tray.setToolTip('GGCORD');
    tray.setContextMenu(trayMenu());
    tray.on('click', showWindow);
  } catch (e) { tray = null; }
}

function setupUpdater() {
  if (!app.isPackaged) return;
  let autoUpdater_;
  try { autoUpdater_ = require('electron-updater').autoUpdater; } catch (e) { return; }
  autoUpdater = autoUpdater_;
  autoUpdater.logger = null;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  const check = () => {
    if (updateReady) return;
    try { autoUpdater.checkForUpdates().catch(() => {}); } catch (e) {}
  };
  autoUpdater.on('update-available', (info) => sendUpdate({ version: (info && info.version) || '', percent: 0, ready: false }));
  autoUpdater.on('download-progress', (p) => {
    if (updateState && !updateReady) sendUpdate({ version: updateState.version, percent: Math.round(p.percent || 0), ready: false });
  });
  autoUpdater.on('update-downloaded', (info) => {
    updateReady = (info && info.version) || 'yeni';
    sendUpdate({ version: updateReady, percent: 100, ready: true });
    if (tray) tray.setContextMenu(trayMenu());
  });
  autoUpdater.on('error', () => {});
  check();
  setInterval(check, 30 * 60 * 1000);
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 800,
    show: !startHidden,
    icon: path.join(__dirname, 'icon.png'),
    backgroundColor: '#1e1f22',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: true
    }
  });
  win.maximize();
  setupScreenShare(win, SITE_URL);
  win.loadURL(SITE_URL);
  win.webContents.on('did-finish-load', () => { send(); sendUpdate(); });
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
  win.on('close', (e) => {
    if (isQuitting || !tray) return;
    e.preventDefault();
    win.hide();
    if (!warnedTray) {
      warnedTray = true;
      try { tray.displayBalloon({ title: 'GGCORD arka planda çalışıyor', content: 'Oyun durumun görünmeye devam eder. Tamamen kapatmak için sağ alttaki simgeye sağ tıkla > Çıkış.' }); } catch (err) {}
    }
  });
}

ipcMain.on('ggcord-active', (_e, isActive) => {
  if (win && !win.isDestroyed()) win.webContents.setBackgroundThrottling(!isActive);
});

if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', showWindow);
  app.whenReady().then(() => {
    migrateAutoStart();
    createTray();
    createWindow();
    setupUpdater();
    poll();
    setInterval(poll, POLL_MS);
  });
  app.on('before-quit', () => { isQuitting = true; stopWatcher(); keysActive = false; applyKeys(); });
  app.on('window-all-closed', () => app.quit());
}
