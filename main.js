const { app, BrowserWindow, shell, Tray, Menu, nativeImage } = require('electron');
const { execFile } = require('child_process');
const path = require('path');
const fs = require('fs');
const { detectGame, detectByNames } = require('./detect');
const { createCache } = require('./cache');

const SITE_URL = 'https://ggcord16.vercel.app';
const POLL_MS = 15000;
const MIN_SCAN_GAP_MS = 30000; // yol tabanli (agir) taramalar arasi en az sure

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

// Hafif tarama: sadece exe adlari. Windows'ta tasklist (PowerShell yok), diger sistemlerde ps.
function listProcessNames() {
  return new Promise((resolve) => {
    if (process.platform === 'win32') {
      execFile('tasklist', ['/fo', 'csv', '/nh'], { windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, out) => {
        if (err) return resolve([]);
        resolve(out.split(/\r?\n/).map((l) => (l.match(/^"([^"]+)"/) || [])[1]).filter(Boolean));
      });
    } else {
      execFile('ps', ['-A', '-o', 'comm='], { maxBuffer: 8 * 1024 * 1024 }, (err, out) => {
        if (err) return resolve([]);
        resolve(out.split('\n').map((l) => l.trim()).filter(Boolean));
      });
    }
  });
}

// Agir tarama: tam exe yollari (veritabaninda olmayan oyunlari klasorden tanimak icin). Sadece Windows.
function listProcessPaths() {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve([]);
    const cmd = '[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath } | ForEach-Object { $_.ExecutablePath }';
    execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command', cmd], { windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (err, out) => {
      if (err) return resolve([]);
      resolve(out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean));
    });
  });
}

let win = null;
let current = null;
let currentSince = 0;
let tray = null;
let isQuitting = false;
let warnedTray = false;
let autoUpdater = null;
let updateReady = null; // indirilen yeni surum numarasi
const startHidden = process.argv.includes('--hidden');
const gotLock = app.requestSingleInstanceLock();
const cfg = loadCfg();

let pathGame = null;      // yol taramasinda bulunan { name, exe, path }
let lastPathScan = 0;
let polling = false;
let cache = null;
const verified = new Set(); // bu oturumda yolu dogrulanan ogrenilmis oyunlar
const rejected = new Set(); // yolu uyusmayan (baska klasorden ayni ad) ogrenilmis kayitlar
const GENERIC = new Set(['game.exe', 'launcher.exe', 'main.exe', 'start.exe', 'client.exe', 'run.exe', 'app.exe', 'win64.exe', 'play.exe', 'bin.exe']);
const EXE_OK = /^[\w .!()+\-]+\.exe$/i;
const lc = (o) => new Set(Object.keys(o || {}).map((k) => k.toLowerCase()));
const fixedNames = new Set([...lc(cfg.db), ...lc(cfg.adlar)]);

function dirOf(p) { return String(p || '').toLowerCase().replace(/\//g, '\\').replace(/\\[^\\]*$/, ''); }

// Tek bir exe adinin su an calisan kopyalarinin yollari (ogrenilmis kaydi dogrulamak icin)
function listPathsOf(exe) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32' || !EXE_OK.test(exe)) return resolve([]);
    const cmd = "[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-CimInstance Win32_Process -Filter \"Name='" + exe + "'\" | ForEach-Object { $_.ExecutablePath }";
    execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command', cmd], { windowsHide: true, maxBuffer: 1024 * 1024 }, (err, out) => {
      if (err) return resolve([]);
      resolve(out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean));
    });
  });
}

function effectiveCfg() {
  return rejected.size ? Object.assign({}, cfg, { yoksay: cfg.yoksay.concat([...rejected]) }) : cfg;
}

async function poll() {
  if (polling) return;
  polling = true;
  try {
    const exes = await listProcessNames();
    const lower = new Set(exes.map((x) => x.split(/[\\/]/).pop().toLowerCase()));

    let hit = detectByNames(exes, effectiveCfg());
    // Ogrenilmis (sabit listede olmayan) kayit: ilk seferde klasoru dogrula
    if (hit && cache.learned[hit.exe] && !fixedNames.has(hit.exe) && !verified.has(hit.exe)) {
      const ps = await listPathsOf(hit.exe);
      const want = dirOf(cache.learned[hit.exe].path);
      if (!ps.length || !want || ps.some((p) => dirOf(p) === want)) {
        verified.add(hit.exe);
      } else {
        rejected.add(hit.exe);
        hit = detectByNames(exes, effectiveCfg());
      }
    }

    let found;
    if (hit) {
      found = hit.name;
    } else {
      if (pathGame && !lower.has(pathGame.exe)) pathGame = null; // oyun kapandi
      if (!pathGame) {
        // Sadece daha once kontrol etmedigimiz yeni bir program adi varsa agir taramayi yap
        const hasNew = [...lower].some((n) => !cache.knownNot(n));
        if (hasNew && Date.now() - lastPathScan >= MIN_SCAN_GAP_MS) {
          lastPathScan = Date.now();
          pathGame = detectGame(await listProcessPaths(), effectiveCfg());
          if (pathGame) {
            lower.delete(pathGame.exe);
            if (EXE_OK.test(pathGame.exe) && !GENERIC.has(pathGame.exe)) {
              cache.learn(pathGame.exe, pathGame.name, pathGame.path); // bir dahaki sefere PowerShell gerekmez
              verified.add(pathGame.exe);
              rejected.delete(pathGame.exe);
            }
          }
          lower.forEach((n) => cache.markNot(n));
        }
      }
      found = pathGame ? pathGame.name : null;
    }
    if (found !== current) {
      current = found;
      currentSince = found ? Date.now() : 0;
      send();
    }
  } finally {
    polling = false;
  }
}

function send() {
  if (win && !win.isDestroyed()) win.webContents.send('ggcord-game', current ? { game: current, since: currentSince } : '');
}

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

function trayMenu() {
  const items = [{ label: "GGCORD'u aç", click: showWindow }];
  if (updateReady) {
    items.push({ label: 'Yeni sürümü yükle ve yeniden başlat (' + updateReady + ')', click: () => { isQuitting = true; try { autoUpdater.quitAndInstall(); } catch (e) { app.quit(); } } });
  }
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

// Otomatik guncelleme (sadece kurulmus surumde): GitHub Releases'e bakar, arka planda indirir.
function setupUpdater() {
  if (!app.isPackaged) return;
  let autoUpdater_;
  try { autoUpdater_ = require('electron-updater').autoUpdater; } catch (e) { return; }
  autoUpdater = autoUpdater_;
  autoUpdater.logger = null;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true; // uygulama kapaninca kendiliginden kurulur
  autoUpdater.on('update-downloaded', (info) => {
    updateReady = info && info.version ? info.version : 'yeni';
    if (tray) {
      try {
        tray.setContextMenu(trayMenu());
        tray.displayBalloon({ title: 'GGCORD güncellemesi hazır', content: 'Sürüm ' + updateReady + ' indirildi. Simgeye sağ tıklayıp "Yeni sürümü yükle" de veya uygulamayı kapat, kendiliğinden kurulur.' });
      } catch (e) {}
    }
  });
  autoUpdater.on('error', () => {});
  // Sadece uygulama acilirken bir kere kontrol eder
  try { autoUpdater.checkForUpdates().catch(() => {}); } catch (e) {}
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
      backgroundThrottling: false // pencere gizliyken de baglanti ve oyun durumu duzgun calissin
    }
  });
  win.loadURL(SITE_URL);
  win.webContents.on('did-finish-load', send);
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
  // Pencereyi kapatinca uygulama kapanmasin, sistem tepsisine insin (oyun algilama devam etsin)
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

if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', showWindow);
  app.whenReady().then(() => {
    let builtinNot = [];
    try { builtinNot = JSON.parse(fs.readFileSync(path.join(__dirname, 'notgames.json'), 'utf8')); } catch (e) {}
    cache = createCache(path.join(app.getPath('userData'), 'ggcord-hafiza.json'), builtinNot);
    cfg.learned = cache.learned;
    createTray();
    createWindow();
    setupUpdater();
    poll();
    setInterval(poll, POLL_MS);
  });
  app.on('before-quit', () => { isQuitting = true; if (cache) cache.save(); });
  app.on('window-all-closed', () => app.quit());
}
