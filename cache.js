const fs = require('fs');

const NOT_GAME_TTL = 7 * 24 * 60 * 60 * 1000; // "oyun degil" kayitlari 7 gun gecerli
const MAX_NOT_GAME = 5000;

// Diskte tutulan hafiza:
//   learned:  { "hades.exe": { name: "Hades", path: "D:\\Steam\\...\\Hades.exe", t: 123 } }
//   notGame:  { "chrome.exe": 123 }   (en son ne zaman kontrol edildi)
function createCache(file, builtinNot) {
  const builtin = new Set((builtinNot || []).map((x) => String(x).toLowerCase()));
  const d = { learned: {}, notGame: {} };
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (j && typeof j.learned === 'object') d.learned = j.learned || {};
    if (j && typeof j.notGame === 'object') d.notGame = j.notGame || {};
  } catch (e) {}

  const now = Date.now();
  for (const k of Object.keys(d.notGame)) {
    if (!(now - d.notGame[k] < NOT_GAME_TTL)) delete d.notGame[k];
  }

  let timer = null;
  function save() {
    if (timer) { clearTimeout(timer); timer = null; }
    try { fs.writeFileSync(file, JSON.stringify(d)); } catch (e) {}
  }
  function saveSoon() {
    if (!timer) timer = setTimeout(save, 2000);
  }

  return {
    learned: d.learned,
    knownNot(exe) {
      if (builtin.has(exe)) return true;
      const t = d.notGame[exe];
      return !!t && Date.now() - t < NOT_GAME_TTL;
    },
    markNot(exe) {
      d.notGame[exe] = Date.now();
      const keys = Object.keys(d.notGame);
      if (keys.length > MAX_NOT_GAME) {
        keys.sort((a, b) => d.notGame[a] - d.notGame[b]);
        keys.slice(0, keys.length - MAX_NOT_GAME).forEach((k) => delete d.notGame[k]);
      }
      saveSoon();
    },
    learn(exe, name, p) {
      delete d.notGame[exe];
      d.learned[exe] = { name, path: p, t: Date.now() };
      saveSoon();
    },
    forgetLearned(exe) {
      delete d.learned[exe];
      saveSoon();
    },
    save
  };
}

module.exports = { createCache };
