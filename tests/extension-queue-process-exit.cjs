'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const {
  zip,
  id,
  version,
  publicKey,
} = require('./helpers/extension-github-fixture.cjs');
const queue = require('../api/src/services/extension-install-queue');
const {
  stageExtensionArchive,
} = require('../api/src/services/extension-installation');
const loader = require('../api/src/services/extension-package-loader');
const runtime = require('../api/src/services/extension-runtime');
const review = require('../api/src/services/extension-release-review');

function exitDuringQueue() {
  const fs = require('node:fs');
  const { root, pem, point, id, version, scope } = JSON.parse(
    fs.readFileSync(0, 'utf8'),
  );
  const queue = require('./api/src/services/extension-install-queue');
  const stop = () => {
    fs.writeSync(1, point);
    process.kill(process.pid, 'SIGKILL');
  };
  const write = fs.writeFileSync,
    link = fs.linkSync;
  fs.writeFileSync = (fd, data, ...args) => {
    if (
      point === 'partial' &&
      typeof fd === 'number' &&
      String(data).startsWith('{"sourceVersion":1,')
    ) {
      write(fd, data.slice(0, Math.floor(data.length / 2)));
      stop();
    }
    return write(fd, data, ...args);
  };
  fs.linkSync = (source, destination) => {
    if (point === 'before-link') stop();
    link(source, destination);
    if (point === 'after-link') stop();
  };
  queue.queue({
    root,
    id,
    version,
    scope,
    publicKey: require('node:crypto').createPublicKey(pem),
  });
}
for (const point of ['partial', 'before-link', 'after-link']) {
  test(
    'withdrawal on restart after queue process exit: ' + point,
    async (t) => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-exit-'));
      t.after(() => fs.rmSync(root, { recursive: true, force: true }));
      let entries = [];
      t.mock.method(review, 'approvals', () => entries);
      const scope = { license: '1'.repeat(24), branchId: '2'.repeat(24) };
      const db = { collection: () => ({ findOne: async () => null }) };
      const options = { root, publicKey, db };
      const old = await stageExtensionArchive(await zip('1.0.0'), options);
      const pointer = path.join(root, id, 'current');
      fs.writeFileSync(pointer, '1.0.0');
      const candidate = await stageExtensionArchive(await zip(), options);
      const pem = publicKey.export({ type: 'spki', format: 'pem' });
      const child = spawnSync(
        process.execPath,
        ['-e', '(' + exitDuringQueue.toString() + ')()'],
        {
          cwd: path.join(__dirname, '..'),
          input: JSON.stringify({ root, pem, point, id, version, scope }),
          windowsHide: true,
          timeout: 15000,
          encoding: 'utf8',
        },
      );
      assert.ifError(child.error);
      assert.equal(child.stdout, point, child.stderr);
      assert.notEqual(child.status, 0);
      const temps = fs
        .readdirSync(root)
        .filter((n) => n.startsWith('.activation-') && n.endsWith('.tmp'));
      assert.equal(temps.length, 1);
      const orphan = path.join(root, temps[0]);
      const queued = queue.read(root);
      if (point === 'after-link') {
        assert.equal(queued.packageDigest, candidate.packageDigest);
        assert.equal(queued.version, version);
      } else assert.equal(queued, null);
      const temp = (pid) =>
        path.join(root, '.activation-' + pid + '-' + randomUUID() + '.tmp');
      const keep = [
        temp(process.pid),
        path.join(root, '.activation-' + randomUUID() + '.tmp'),
        temp(child.pid),
      ];
      for (const name of keep) fs.copyFileSync(orphan, name);
      const linked = temp(child.pid);
      fs.linkSync(keep[2], linked);
      keep.push(linked);
      const other = temp(child.pid);
      fs.writeFileSync(other, 'unrelated');
      entries = [
        {
          id,
          version: old.version,
          packageDigest: old.packageDigest,
          sha256: old.sha256,
          execution: 'trusted-node-v1',
          status: 'approved',
        },
        { status: 'blocked', sha256: candidate.sha256 },
      ];
      const locked = temp(child.pid);
      fs.copyFileSync(orphan, locked);
      const unlink = fs.unlinkSync;
      const guard = t.mock.method(fs, 'unlinkSync', (name) => {
        if (name === locked)
          throw Object.assign(new Error('locked'), { code: 'EBUSY' });
        return unlink(name);
      });
      const started = await loader.initializeInstalledExtensions(options);
      try {
        assert.deepEqual(started.loaded, [id]);
        assert.equal(runtime.get(id).packageDigest, old.packageDigest);
        assert.deepEqual(
          started.failures.map((f) => f.code),
          point === 'after-link' ? ['extension_release_withdrawn'] : [],
        );
        assert.equal(fs.readFileSync(pointer, 'utf8'), '1.0.0');
        assert.deepEqual(queue.read(root), queued);
        for (const name of keep) assert.ok(fs.existsSync(name));
        assert.equal(fs.readFileSync(other, 'utf8'), 'unrelated');
        assert.equal(
          fs.existsSync(orphan),
          false,
          'abandoned queue write remains',
        );
        assert.ok(fs.existsSync(locked));
      } finally {
        guard.mock.restore();
        await started.release();
        runtime.clear();
      }
      if (queued)
        await assert.rejects(queue.apply(options), {
          code: 'extension_release_withdrawn',
        });
      else assert.equal(await queue.apply(options), null);
      assert.equal(fs.existsSync(locked), false);
      assert.deepEqual(queue.read(root), queued);
    },
  );
}
