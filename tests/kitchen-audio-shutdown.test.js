'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('late audio polls never claim work during shutdown or after worker replacement', () => {
  const handlers = new Map();
  const app = new EventEmitter();
  app.getPath = () => __dirname;
  const windows = [];
  let tick, claims = 0;
  class Window extends EventEmitter {
    constructor() {
      super();
      this.webContents = new EventEmitter();
      windows.push(this);
    }
    loadFile() { return Promise.resolve(); }
    destroy() {
      this.webContents = null;
      this.emit('closed');
    }
  }
  class Queue {
    next() { return ++claims; }
  }
  const loaded = { exports: {} };
  const file = require.resolve('../src/kitchen-audio');
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
    module: loaded, __dirname: path.dirname(file), console, process: new EventEmitter(),
    setInterval(fn) { tick = fn; return { unref() {} }; },
    clearInterval() {},
    require(name) {
      if (name === './kitchen-audio-queue') return { KitchenAudioQueue: Queue };
      if (name === './kitchen-announce') return {};
      return require(name);
    },
  });
  loaded.exports.install({
    app, BrowserWindow: Window, ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
  });
  const next = handlers.get('kitchen-audio:next');
  const first = { sender: windows[0].webContents };
  assert.equal(next(first), 1);
  windows[0].destroy();
  assert.equal(next(first), null);
  tick();
  const replacement = { sender: windows[1].webContents };
  assert.equal(next(first), null);
  assert.equal(next(replacement), 2);
  assert.throws(() => handlers.get('kitchen-audio:ack')(first, {}), /Audio worker only/);
  app.emit('before-quit');
  assert.equal(next(replacement), null);
  assert.throws(() => next({ sender: new EventEmitter() }), /Audio worker only/);
  assert.equal(claims, 2);
});
