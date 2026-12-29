'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const os = require('node:os');
const express = require('express');
const source = fs.readFileSync(path.resolve(__dirname, '../app.js'), 'utf8');
// Exercise the real middleware without starting the shop database or background services.
const start = source.indexOf('const BRAND_DIR =');
const end = source.indexOf('// Assets from the built frontend:', start);
assert.ok(start > 0 && end > start);
for (const branded of [false, true]) {
  for (const updated of [false, true]) {
    test(`desktop dashboard and relative assets, updated=${updated}, branded=${branded}`, async t => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-dashboard-check-'));
      t.after(() => {
        assert.equal(fs.realpathSync(root), path.join(fs.realpathSync(os.tmpdir()), path.basename(root)));
        assert.ok(fs.readdirSync(root, {recursive:true, withFileTypes:true}).every(entry => !entry.isSymbolicLink()));
        fs.rmSync(root, { recursive: true });
        assert.equal(fs.existsSync(root), false);
      });
      const app = express();
      const baseline = path.join(root, 'frontend', 'public');
      const overlay = path.join(root, 'overlay');
      for (const [dir, version] of [[baseline, 'aaaaaaaa'], [overlay, 'bbbbbbbb']]) {
        fs.mkdirSync(path.join(dir, 'script'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'dashboard.html'),
          `<title>Posnic</title><script src="script/dashboard.${version}.js"></script>`);
        fs.writeFileSync(path.join(dir, 'script', `dashboard.${version}.js`), version);
      }
      fs.writeFileSync(path.join(baseline, 'legacy.html'), '<title>Posnic</title>legacy');
      fs.writeFileSync(path.join(root, 'brand.json'), JSON.stringify({ enabled: branded, name: 'Test shop' }));
      const env = { POSNIC_BRAND_DIR: root, POSNIC_ASSET_DIR: updated ? overlay : '' };
      vm.runInNewContext(source.slice(start, end), {
        app, express, fs, path, console, process: { env }, __dirname: path.join(root, 'api')
      });
      app.use('/public', express.static(baseline));
      const server = app.listen(0, '127.0.0.1');
      await require('node:events').once(server, 'listening');
      t.after(() => new Promise(resolve => server.close(resolve)));
      const version = updated ? 'bbbbbbbb' : 'aaaaaaaa';
      for (const mount of ['/', '/public/']) {
        const origin = 'http://127.0.0.1:' + server.address().port + mount;
        const html = await (await fetch(origin + 'dashboard.html')).text();
        const title = branded ? 'Test shop' : 'Posnic';
        assert.equal(html, `<title>${title}</title><script src="script/dashboard.${version}.js"></script>`);
        const script = await fetch(origin + html.match(/src="([^"]+)"/)[1]);
        assert.equal(await script.text(), version);
        assert.equal(await (await fetch(origin + 'legacy.html')).text(), `<title>${title}</title>legacy`);
      }
    });
  }
}
