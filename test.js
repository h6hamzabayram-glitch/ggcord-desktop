const assert = require('assert');
const { windowedProcesses, foregroundPath, processInfo, keyDown } = require('./windows');

const me = processInfo(process.pid);
assert(me && me.exe.toLowerCase() === 'node.exe', 'process path');
assert(Math.abs(Date.now() - me.since) < 3600000, 'process start time');
assert(Array.isArray(windowedProcesses()), 'window list');
assert.strictEqual(typeof foregroundPath(), 'string');
assert.strictEqual(typeof keyDown(0x87), 'boolean');
console.log('ok', windowedProcesses().length, foregroundPath());
