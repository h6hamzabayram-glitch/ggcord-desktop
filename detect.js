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

const BAD_FOLDER = /^(launcher|riot client|social club|epic online services|directxredist|steamworks shared|steamvr|steam controller configs|steam linux runtime.*|proton.*|riot vanguard|wallpaper_engine|common|redist|_commonredist)$/i;
const BAD_EXE = /(crash|helper|setup|unins|redist|vcredist|dxsetup|easyanticheat|beservice|battleye|launcher|updater|installer|webhelper|overlay|cefsubprocess|errorreporter|reporter|dotnet|anti[-_ ]?cheat|start_protected_game|gameguard|xigncode|xhunter|equ8|punkbuster|pnkbstr|faceit|^eac|_eac\.|^vgc|^vgtray|prereq|bootstrap|splash)/i;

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

const namesCache = new WeakMap();

function buildNames(cfg) {
  if (namesCache.has(cfg)) return namesCache.get(cfg);
  const names = {};
  Object.keys(cfg.learned || {}).forEach((k) => { if (cfg.learned[k] && cfg.learned[k].name) names[k.toLowerCase()] = String(cfg.learned[k].name); });
  Object.keys(cfg.db || {}).forEach((k) => { names[k.toLowerCase()] = String(cfg.db[k]); });
  Object.keys(cfg.adlar || {}).forEach((k) => { names[k.toLowerCase()] = String(cfg.adlar[k]); });
  namesCache.set(cfg, names);
  return names;
}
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

function flat(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]/g, ''); }

function gameRoot(file, cfg) {
  const res = (cfg.klasorler || []).map((r) => {
    const safe = String(r).replace(/[\\/]+$/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp('^' + safe + '[\\\\/]([^\\\\/]+)[\\\\/]', 'i');
  }).concat(LIBS);
  for (const re of res) {
    const m = String(file).match(re);
    if (!m || BAD_FOLDER.test(m[1])) continue;
    const end = m.index + m[0].replace(/[\\/]$/, '').length;
    return { dir: file.slice(0, end), folder: m[1], steam: re === LIBS[0] };
  }
  return null;
}

function listExes(dir, depth, out) {
  let items = [];
  try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return out; }
  for (const it of items) {
    if (out.length >= 200) break;
    const full = dir + '/' + it.name;
    if (it.isDirectory()) {
      if (depth < 4 && !/redist|anticheat|easyanticheat|battleye|support|installer|^engine$/i.test(it.name)) listExes(full, depth + 1, out);
    } else if (/\.exe$/i.test(it.name) && !BAD_EXE.test(it.name)) {
      let size = 0;
      try { size = fs.statSync(full).size; } catch (e) {}
      out.push({ full, name: it.name, depth, size });
    }
  }
  return out;
}

function iconCandidates(file, name, cfg) {
  const root = gameRoot(file, cfg);
  if (!root) return [file];
  const known = buildNames(cfg);
  const wanted = [flat(name), flat(root.folder)].filter(Boolean);
  const running = flat(file.split(/[\\/]/).pop());
  const score = (c) => {
    const base = flat(c.name.replace(/\.exe$/i, '').replace(/[-_](win64|win32|shipping|x64|dx11|dx12).*$/i, ''));
    let s = 0;
    if (wanted.includes(base)) s += 100;
    else if (base.length > 3 && wanted.some((w) => w.includes(base) || base.includes(w))) s += 60;
    if (known[c.name.toLowerCase()]) s += 70;
    if (flat(c.name) === running) s += 30;
    return s + Math.min(25, c.size / 4e6) - c.depth * 2;
  };
  const found = listExes(root.dir, 0, []).map((c) => ({ c, s: score(c) })).sort((a, b) => b.s - a.s).slice(0, 3).map((x) => x.c.full);
  if (!BAD_EXE.test(file.split(/[\\/]/).pop())) found.push(file);
  return found;
}

function steamIconFile(file, cfg, extraRoots) {
  const root = gameRoot(file, cfg);
  if (!root || !root.steam) return '';
  const apps = root.dir.replace(/[\\/]common[\\/][^\\/]+$/i, '');
  let id = '';
  try {
    for (const f of fs.readdirSync(apps)) {
      const n = f.match(/^appmanifest_(\d+)\.acf$/i);
      if (!n) continue;
      const inst = (fs.readFileSync(apps + '/' + f, 'utf8').match(/"installdir"\s+"([^"]*)"/i) || [])[1];
      if (inst && inst.toLowerCase() === root.folder.toLowerCase()) { id = n[1]; break; }
    }
  } catch (e) {}
  if (!id) return '';
  for (const steam of [apps.replace(/[\\/]steamapps$/i, '')].concat(extraRoots || [])) {
    const cache = steam + '/appcache/librarycache';
    try {
      const hit = fs.readdirSync(cache + '/' + id).find((f) => /^[0-9a-f]{40}\.jpg$/i.test(f));
      if (hit) return cache + '/' + id + '/' + hit;
    } catch (e) {}
    if (fs.existsSync(cache + '/' + id + '_icon.jpg')) return cache + '/' + id + '_icon.jpg';
  }
  return '';
}

module.exports = { detectGame, detectByNames, iconCandidates, steamIconFile };
