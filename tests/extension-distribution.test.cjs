'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { preparePublicStage, checkCollections } = require('../scripts/prepare-sync-agent');
const { checkResources } = require('../scripts/check-extension-distribution.cjs');
const { verifyArchive } = require('../scripts/verify-packaged-runtime');
const { zip } = require('./helpers/extension-zip.cjs');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'posnic-distribution-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test('public preparation ignores both an inherited private source and a sibling checkout', t => {
  const root = fixture(t);
  const project = path.join(root, 'POS');
  const script = path.join(project, 'scripts', 'prepare-sync-agent.js');
  fs.mkdirSync(path.dirname(script), { recursive: true });
  fs.copyFileSync(require.resolve('../scripts/prepare-sync-agent'), script);
  const explicit = path.join(root, 'explicit');
  for (const source of [explicit, path.join(root, 'Gateway', 'apps', 'sync-agent')]) {
    fs.mkdirSync(path.join(source, 'src'), { recursive: true });
    fs.writeFileSync(path.join(source, 'src', 'index.js'), 'synthetic');
  }
  for (const source of [explicit, '']) {
    const result = spawnSync(process.execPath, [script], {
      windowsHide: true, encoding: 'utf8', env: { ...process.env, SYNC_AGENT_DIR: source },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(fs.readdirSync(path.join(project, 'builds', 'sync-agent')), ['.placeholder']);
  }
  const build = require('../package.json').build;
  for (const config of [build, build.win, build.mac, build.linux])
    assert.doesNotMatch(JSON.stringify(config.extraResources), /sync-agent/i);
});

test('unexpected staging contents block preparation without being removed', t => {
  const root = fixture(t);
  for (const file of ['.placeholder', 'private.js']) {
    fs.writeFileSync(path.join(root, file), 'synthetic');
    assert.throws(() => preparePublicStage(root), /Unexpected sync staging/);
    assert.equal(fs.readFileSync(path.join(root, file), 'utf8'), 'synthetic');
  }
});

test('separate compatibility review rejects missing and extra collections', () => {
  const decisions = { synced: { sales: 'branch' } };
  checkCollections(decisions, { collections: { sales: {} } });
  for (const collections of [{}, { sales: {}, local_only: {} }])
    assert.throws(() => checkCollections(decisions, { collections }), /disagree/);
});

test('loose packages and local settings are rejected without printing package names', async t => {
  const root = fixture(t);
  for (const file of ['Sync-Agent/src/index.js', 'api/private-release.ZIP', 'api/cache/Extension.json',
    'api/posnic-cloud.json', 'api/.env.local', 'extensions/private/index.js', 'brand-seed/kit.json', 'app.asar.unpacked/cache/extension.json']) {
    const full = path.join(root, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, 'synthetic');
    await assert.rejects(checkResources(root), err => /Unexpected private/.test(err.message) && !err.message.includes(file));
    fs.rmSync(path.join(root, file.split('/')[0]), { recursive: true });
  }
});

test('packaged ASAR rejects an extension manifest beside valid host code', async t => {
  const asar = await import('@electron/asar');
  const root = fixture(t);
  const source = path.join(root, 'source');
  fs.mkdirSync(source);
  fs.writeFileSync(path.join(source, 'extension.json'), '{}');
  fs.writeFileSync(path.join(source, 'host.js'), 'synthetic');
  const archive = path.join(root, 'app.asar');
  await asar.createPackage(source, archive);
  await assert.rejects(verifyArchive(archive, ['host.js']), /Unexpected private/);
});

test('API runtime ZIP permits ordinary dependencies but rejects private and nested packages', async t => {
  const root = fixture(t);
  fs.mkdirSync(path.join(root, 'api'));
  const file = path.join(root, 'api', 'node_modules.zip');
  const preparation = fs.readFileSync(require.resolve('../scripts/prepare-api-runtime'), 'utf8');
  assert.match(preparation, /'-xr!\.env', '-xr!\.env\.\*'/);
  fs.writeFileSync(file, zip([{ name: 'module/index.js' }]));
  await checkResources(root);
  for (const name of ['lib/extension.json', 'lib/connector.zip', 'lib/sync-agent/src/index.js', 'module/.env.example']) {
    fs.writeFileSync(file, zip([{ name: 'module/index.js' }, { name }]));
    await assert.rejects(checkResources(root), /Unexpected private/);
  }
  fs.writeFileSync(file, 'truncated');
  await assert.rejects(checkResources(root));
});
