let api = null;

function load() {
  if (api) return api;
  const koffi = require('koffi');
  const user32 = koffi.load('user32.dll');
  const kernel32 = koffi.load('kernel32.dll');
  api = {
    foreground: user32.func('void * __stdcall GetForegroundWindow()'),
    next: user32.func('void * __stdcall FindWindowExW(void *parent, void *after, const char16_t *cls, const char16_t *title)'),
    visible: user32.func('int __stdcall IsWindowVisible(void *hWnd)'),
    owner: user32.func('void * __stdcall GetWindow(void *hWnd, uint32_t cmd)'),
    pid: user32.func('uint32_t __stdcall GetWindowThreadProcessId(void *hWnd, _Out_ uint32_t *pid)'),
    open: kernel32.func('void * __stdcall OpenProcess(uint32_t access, int inherit, uint32_t pid)'),
    name: kernel32.func('int __stdcall QueryFullProcessImageNameW(void *h, uint32_t flags, void *name, _Inout_ uint32_t *size)'),
    times: kernel32.func('int __stdcall GetProcessTimes(void *h, void *created, void *exited, void *kernel, void *user)'),
    close: kernel32.func('int __stdcall CloseHandle(void *h)'),
    key: user32.func('int16_t __stdcall GetAsyncKeyState(int vKey)')
  };
  return api;
}

function processInfo(pid) {
  const a = load();
  const handle = a.open(0x1000, 0, pid);
  if (!handle) return null;
  try {
    const buf = Buffer.alloc(2048);
    const size = [1024];
    if (!a.name(handle, 0, buf, size)) return null;
    const created = Buffer.alloc(8);
    const rest = [Buffer.alloc(8), Buffer.alloc(8), Buffer.alloc(8)];
    const since = a.times(handle, created, ...rest) ? Number(created.readBigUInt64LE() / 10000n - 11644473600000n) : 0;
    const file = buf.toString('utf16le', 0, size[0] * 2);
    return { file, exe: file.split('\\').pop(), since };
  } finally {
    a.close(handle);
  }
}

function pidOf(hwnd) {
  const pid = [0];
  load().pid(hwnd, pid);
  return pid[0];
}

function windowedProcesses() {
  if (process.platform !== 'win32') return null;
  try {
    const a = load();
    const pids = new Set();
    let hwnd = a.next(null, null, null, null);
    for (let i = 0; hwnd && i < 20000; i++) {
      if (a.visible(hwnd) && !a.owner(hwnd, 4)) pids.add(pidOf(hwnd));
      hwnd = a.next(null, hwnd, null, null);
    }
    return [...pids].map(processInfo).filter(Boolean);
  } catch (e) {
    return null;
  }
}

function foregroundPath() {
  if (process.platform !== 'win32') return '';
  try {
    const hwnd = load().foreground();
    const info = hwnd ? processInfo(pidOf(hwnd)) : null;
    return info ? info.file : '';
  } catch (e) {
    return '';
  }
}

function keyDown(vk) {
  if (process.platform !== 'win32') return null;
  try {
    return (load().key(vk) & 0x8000) !== 0;
  } catch (e) {
    return null;
  }
}

module.exports = { windowedProcesses, foregroundPath, processInfo, keyDown };
