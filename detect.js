const fs = require('fs');

const LIBS = [
  /steamapps[\\/]common[\\/]([^\\/]+)/i,
  /Epic Games[\\/]([^\\/]+)[\\/]/i,
  /GOG (?:Galaxy[\\/])?Games[\\/]([^\\/]+)/i,
  /Ubisoft Game Launcher[\\/]games[\\/]([^\\/]+)/i,
  /(?:EA Games|Origin Games)[\\/]([^\\/]+)/i,
  /XboxGames[\\/]([^\\/]+)/i,
  /Riot Games[\\/]([^\\/]+)/i,
  /Rockstar Games[\\/]([^\\/]+)/i
];

const BAD_FOLDER = /^(launcher|riot client|social club|epic online services|directxredist|steamworks shared|steamvr|steam controller configs|steam linux runtime.*|proton.*|common|redist|_commonredist)$/i;
const BAD_EXE = /(crash|helper|setup|unins|redist|vcredist|dxsetup|easyanticheat|beservice|battleye|launcher|updater|installer|webhelper|overlay|cefsubprocess|errorreporter|reporter|dotnet|anticheat)/i;

const acfCache = new Map();

function steamName(fullPath, folder) {
  const m = fullPath.match(/^(.*?steamapps)[\\/]common[\\/]/i);
  if (!m) return folder;
  const dir = m[1];
  const key = dir.toLowerCase() + '|' + folder.toLowerCase();
  if (acfCache.has(key)) return acfCache.get(key);
  let name = folder;
  try {
    for (const f of fs.readdirSync(dir)) {
      if (!/^appmanifest_\d+\.acf$/i.test(f)) continue;
      const t = fs.readFileSync(dir + '/' + f, 'utf8');
      const inst = (t.match(/"installdir"\s+"([^"]*)"/i) || [])[1];
      if (inst && inst.toLowerCase() === folder.toLowerCase()) {
        const n = (t.match(/"name"\s+"([^"]*)"/i) || [])[1];
        if (n) name = n;
        break;
      }
    }
  } catch (e) {}
  acfCache.set(key, name);
  return name;
}

function norm(p) { return String(p || '').toLowerCase().replace(/\//g, '\\'); }

function buildNames(cfg) {
  const names = {};
  Object.keys(cfg.learned || {}).forEach((k) => { if (cfg.learned[k] && cfg.learned[k].name) names[k.toLowerCase()] = String(cfg.learned[k].name); });
  Object.keys(cfg.db || {}).forEach((k) => { names[k.toLowerCase()] = String(cfg.db[k]); });
  Object.keys(cfg.adlar || {}).forEach((k) => { names[k.toLowerCase()] = String(cfg.adlar[k]); });
  return names;
}

// Sadece exe adlarina bakar (hizli, yol gerekmez). Kullanicinin games.json'u veritabanini ezer.
function detectByNames(exeNames, cfg) {
  const names = buildNames(cfg);
  const ignore = new Set((cfg.yoksay || []).map((x) => String(x).toLowerCase()));
  for (const raw of exeNames) {
    const exe = String(raw).split(/[\\/]/).pop().toLowerCase();
    if (ignore.has(exe)) continue;
    if (names[exe]) return { name: names[exe], exe };
  }
  return null;
}

// Tam yola bakar (klasor tabanli tahmin: Steam, Epic vb.)
function detectGame(paths, cfg) {
  const names = buildNames(cfg);
  const ignore = new Set((cfg.yoksay || []).map((x) => String(x).toLowerCase()));
  const roots = (cfg.klasorler || []).map((r) => norm(r).replace(/\\+$/, '') + '\\');

  for (const p of paths) {
    const exe = p.split(/[\\/]/).pop().toLowerCase();
    if (ignore.has(exe)) continue;
    if (names[exe]) return { name: names[exe], exe, path: p };
  }
  for (const p of paths) {
    const exe = p.split(/[\\/]/).pop();
    if (ignore.has(exe.toLowerCase()) || BAD_EXE.test(exe)) continue;
    const np = norm(p);
    for (const r of roots) {
      if (np.startsWith(r)) {
        const folder = p.slice(r.length).split(/[\\/]/)[0];
        if (folder && !/\.exe$/i.test(folder) && !BAD_FOLDER.test(folder)) return { name: folder, exe: exe.toLowerCase(), path: p };
      }
    }
    for (const re of LIBS) {
      const m = p.match(re);
      if (!m) continue;
      const folder = m[1];
      if (!folder || BAD_FOLDER.test(folder)) continue;
      return { name: re === LIBS[0] ? steamName(p, folder) : folder, exe: exe.toLowerCase(), path: p };
    }
  }
  return null;
}

module.exports = { detectGame, detectByNames };
