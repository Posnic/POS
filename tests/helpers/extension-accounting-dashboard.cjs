'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const { AssetUpdater } = require('../../src/asset-updater');
const registry = require('../../api/src/services/extension-runtime');

// Supply the dashboard shell and synthetic login. The real marketplace, signed
// frame, browser messaging and extension API handle the rest of the workflow.
async function dashboard(page, server, auth, scope) {
  const origin = 'http://127.0.0.1:' + server.address().port;
  await page.route('**/*', (route) =>
    route
      .request()
      .url()
      .startsWith(origin + '/')
      ? route.continue({ headers: { ...route.request().headers(), authorization: auth } })
      : route.abort()
  );
  await page.goto(origin);
  await page.addStyleTag({ path: path.resolve('frontend/static/style/css/bootstrap.min.css') });
  await page.evaluate((branch) => {
    window.$ = (selector) => ({
      hide() {
        document.querySelectorAll(selector).forEach((n) => (n.style.display = 'none'));
      },
      show() {
        document.querySelectorAll(selector).forEach((n) => (n.style.display = 'block'));
      },
    });
    window.PosnicPro = {
      HideSideBarModal() {},
      local: { get: () => branch },
      i18n: { t: (key, fallback) => fallback },
      async request(p, done, fail) {
        const res = await fetch('/' + p.url.replace('extensions/v1', 'extensions'), {
          method: p.method,
          body: p.data,
          headers: {
            'Content-Type': p.contentType || 'application/json',
            'Idempotency-Key': p.idempotencyKey || 'demo-read',
          },
        });
        const data = await res.json();
        if (res.ok) done(data);
        else fail({ responseJSON: data });
      },
    };
  }, String(scope.branchId));
  await page.addScriptTag({ path: 'frontend/static/script/js/core/extension-frame.js' });
  await page.addScriptTag({ path: 'frontend/static/script/js/modules/js/extensions.js' });
}

async function upload(t, page, scope, db, descriptor, { filename, permission, title, screenshot }) {
  const { root, publicKey, bytes, id, version } = descriptor;
  const queue = require('../../api/src/services/extension-install-queue');
  const loader = require('../../api/src/services/extension-package-loader');
  const action = (name) => page.getByRole('button', { name, exact: true });
  await page.evaluate(() => PosnicPro.extensions.showDataTablePage('upload'));
  await page.locator('#px-upload input[type=file]').setInputFiles({
    name: filename,
    mimeType: 'application/zip',
    buffer: bytes,
  });
  // Enter can be delivered before Electron finishes dispatching the
  // file change. Wait for the visible ready state before pressing it.
  await page.getByText('Package selected. Ready to verify.', { exact: true }).waitFor();
  const verify = action('Verify package');
  assert.ok(await verify.isEnabled());
  // Record only lifecycle signals. Never log headers, file names, package
  // contents, server messages or tenant identifiers when a renderer stalls.
  const stage = { requests: 0, responses: [], failed: 0 };
  const isStage = (req) => req.method() === 'POST' &&
    new URL(req.url()).pathname === '/extensions/installation/stage';
  const onRequest = (req) => { if (isStage(req)) stage.requests++; };
  const onResponse = (res) => { if (isStage(res.request())) stage.responses.push(res.status()); };
  const onFailure = (req) => { if (isStage(req)) stage.failed++; };
  page.on('request', onRequest);
  page.on('response', onResponse);
  page.on('requestfailed', onFailure);
  try {
    // Traverse the real file-to-button tab order before submitting. Never
    // retry a key press on timeout, as the first upload may already be in flight.
    const picker = page.locator('#px-upload input[type=file]');
    await picker.focus();
    assert.equal(await picker.evaluate(el => document.activeElement === el), true);
    await page.keyboard.press('Tab');
    // Offscreen Electron can acknowledge the key before the renderer moves
    // focus. Wait for the same keyboard transition without sending another key.
    await page.waitForFunction(el => document.activeElement === el, await verify.elementHandle(),
      { polling: 40, timeout: 3000 });
    assert.equal(await verify.evaluate(el => document.activeElement === el), true);
    await page.keyboard.press('Enter');
    await page.getByText(/Approved by Posnic for this ZIP/).waitFor();
    assert.equal(stage.requests, 1, 'one confirmation should stage exactly one ZIP');
    assert.equal(stage.responses.length, 1);
    assert.ok(stage.responses[0] >= 200 && stage.responses[0] < 300);
  } catch (error) {
    const state = await page.evaluate(() => {
      const status = document.querySelector('#px-upload-status')?.textContent;
      const known = ['Package selected. Ready to verify.', 'Verifying package…'];
      return {
        phase: known.includes(status) ? status : 'other',
        permissions: !!document.querySelector('#px-upload fieldset'),
        focus: document.activeElement?.tagName,
      };
    }).catch(() => null);
    t.diagnostic('ZIP verification ' + JSON.stringify({ stage, state }));
    throw error;
  } finally {
    page.off('request', onRequest);
    page.off('response', onResponse);
    page.off('requestfailed', onFailure);
  }
  await page.getByText(permission).waitFor();
  const permissions = page.locator('#px-upload fieldset');
  assert.equal(await permissions.evaluate((el) => el === document.activeElement), true);
  const apply = action('Apply on next restart');
  const description = await permissions.getAttribute('aria-description');
  assert.ok(description.includes(id + ' ' + version));
  assert.match(description, /Approved by Posnic for this ZIP/);
  assert.equal(await apply.getAttribute('aria-description'), description);
  await permissions.press('Tab');
  assert.equal(await apply.evaluate((el) => el === document.activeElement), true);
  if (!process.env.POSNIC_TEST_EXTENSION_ELECTRON) {
    const session = await page.context().newCDPSession(page);
    try {
      const { nodes } = await session.send('Accessibility.getFullAXTree');
      for (const [role, name] of [
        ['group', 'Access for this shop'],
        ['button', 'Apply on next restart'],
      ]) {
        const node = nodes.find((n) => n.role?.value === role && n.name?.value === name);
        assert.equal(node?.description?.value, description);
      }
    } finally {
      await session.detach();
    }
  }
  assert.equal(queue.read(root), null);
  assert.equal(
    await db.collection('extension_installations').countDocuments({ extensionId: id }),
    0
  );
  const required = page.locator('input[type=checkbox]:checked:disabled');
  assert.equal(await required.count(), 3);
  if (process.env.PRINT_EVIDENCE_DIR)
    await page.screenshot({
      path: path.join(process.env.PRINT_EVIDENCE_DIR, screenshot),
      fullPage: true,
    });
  await action('Apply on next restart').press('Enter');
  await action('Cancel queued installation').waitFor();
  const pending = queue.read(root);
  assert.equal(pending.id, id);
  assert.ok(!registry.get(id));
  const started = await loader.initializeInstalledExtensions({ root, publicKey, db });
  if (started.release) t.after(() => started.release());
  assert.deepEqual(started.failures, []);
  assert.deepEqual(started.loaded, [id]);
  descriptor = registry.get(id);
  assert.equal(descriptor.packageDigest, pending.packageDigest);
  const installed = await db.collection('extension_installations').findOne({
    extensionId: id,
    license: scope.license,
    branch_id: scope.branchId,
  });
  assert.equal(installed.enabled, true);
  assert.equal(installed.accessConsent.packageDigest, pending.packageDigest);
  assert.deepEqual(installed.accessConsent.archiveReview, {
    status: 'approved',
    sha256: AssetUpdater.hash(bytes),
  });
  assert.deepEqual(installed.accessConsent.permissions.slice().sort(), [
    'reports.export',
    'state.read',
    'state.write',
  ]);
  await page.evaluate(() => PosnicPro.extensions.showDataTablePage('installed'));
  await page
    .getByRole('link', { name: title + ' · ' + version, exact: true })
    .press('Enter');
  await page.waitForURL('**/#/extensions/' + id);
  return descriptor;
}

module.exports = { dashboard, upload };
