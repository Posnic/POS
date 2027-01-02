'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');

const script = fs.readFileSync('frontend/static/script/js/modules/js/settings.js', 'utf8');
const fallback = 'static/images/default/store.png';

function setup(t) {
  const dom = new JSDOM('<img id="store_image">', { runScripts: 'outside-only', url: 'http://localhost:5555/' });
  t.after(() => dom.window.close());
  const w = dom.window;
  w.eval(fs.readFileSync('frontend/static/script/js/jquery.min.js', 'utf8'));
  const probes = [];
  w.Image = class { constructor() { probes.push(this); } };
  const pending = new Set();
  w.setTimeout = fn => { pending.add(fn); return fn; };
  w.clearTimeout = fn => pending.delete(fn);
  const method = script.slice(script.indexOf('showShopLogo: function'), script.indexOf('settingImageFormSubmit: function'));
  const show = w.eval('({' + method + '})').showShopLogo;
  const tick = () => { for (const fn of [...pending]) { pending.delete(fn); fn(); } };
  return { probes, pending, tick, show, image: w.document.getElementById('store_image') };
}

test('a synced upload uses the current till and recovers without a reload', t => {
  const { show, probes, image, tick } = setup(t);
  show('http://localhost:5000/uploads/file-123.png');
  assert.equal(probes[0].src, '/uploads/file-123.png');
  probes[0].onerror();
  assert.equal(image.getAttribute('src'), fallback);
  tick();
  probes[1].onload();
  assert.equal(image.src, 'http://localhost:5555/uploads/file-123.png');
  assert.match(script, /showShopLogo\(data\.logo\)/);
});

test('changing branches or clearing the logo discards pending and in-flight work', t => {
  const { show, probes, image, tick } = setup(t);
  show('/uploads/a.png');
  probes[0].onerror();
  show('/uploads/b.png');
  tick();
  assert.equal(probes.length, 2);
  probes[1].onload();
  probes[0].onload();
  assert.equal(image.getAttribute('src'), '/uploads/b.png');
  show('/uploads/c.png');
  show('store.png');
  probes[2].onload();
  assert.equal(image.getAttribute('src'), fallback);
});

test('missing uploads back off and stop, foreign images and detached views never retry', t => {
  const { show, probes, pending, image, tick } = setup(t);
  show('/uploads/missing.jpg');
  for (let i = 0; i < 6; i++) { probes[i].onerror(); tick(); }
  assert.equal(probes.length, 6);
  assert.equal(pending.size, 0);
  show('https://images.example.org/logo.jpg');
  probes[6].onerror();
  assert.equal(pending.size, 0);
  show('/uploads/d.png');
  probes[7].onerror();
  image.remove();
  tick();
  assert.equal(probes.length, 8);
});
