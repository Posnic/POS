'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { renderer } = require('./helpers/extension-renderer.cjs');
test('private releases show warnings, scope changes stop staging and disconnect clears details', async (t) => {
    let desktop;
    const page = await renderer(t, { width: 910, height: 650 }, async (app) => {
      desktop = app;
      await app.evaluate(({ BrowserWindow, app }) => {
        BrowserWindow.getAllWindows()[0].webContents.setWindowOpenHandler(({ url }) => {
          app.deviceTarget = url;
          return { action: 'deny' };
        });
      });
    });
    page.setDefaultTimeout(3000);
    await page.setContent(fs.readFileSync('frontend/modules/extensions.html', 'utf8'));
    await page.addStyleTag({ path: path.resolve('frontend/static/style/css/bootstrap.min.css') });
    await page.evaluate(() => {
      window.branch = 'shop';
      window.calls = [];
      window.$ = (selector) => ({
        hide() {
          document.querySelectorAll(selector).forEach((n) => (n.style.display = 'none'));
        },
        show() {
          document.querySelectorAll(selector).forEach((n) => (n.style.display = 'block'));
        },
      });
      window.PosnicPro = {
        i18n: { t: (key, fallback) => fallback },
        HideSideBarModal() {},
        local: { get: () => window.branch },
        request(p, done, fail) {
          if (p.url.endsWith('/status')) return done({ available: true, github: true, githubAppSlug: window.appSlug });
          if (p.url.endsWith('/recovery')) {
            if (!p.data)
              return done({
                items: [{ id: 'example.orders', version: '1.1.0', enabled: !window.disabled }],
              });
            if (JSON.parse(p.data).action === 'disable') {
              window.disabled = true;
              return done({ enabled: false });
            }
            return done({
              id: 'example.orders',
              version: '1.0.1',
              recovery: true,
              shared: window.sharedRestore,
              accessReview: {
                permissions: [
                  {
                    id: 'orders.read',
                    label: 'Read orders',
                    required: true,
                    purpose: 'Show orders for the selected branch.',
                  },
                ],
              },
            });
          }
          if (p.url.endsWith('/activate')) {
            window.approved = JSON.parse(p.data);
            return done({ waiting: 1 });
          }
          if (p.url.endsWith('/marketplace')) {
            if (p.method === 'POST')
              return done({
                id: 'example.orders',
                version: '1.0.1',
                accessReview: { permissions: [] },
              });
            return done({
              listings: [
                {
                  displayName: 'Example Orders',
                  category: 'Sales',
                  compatible: true,
                  id: 'example.orders',
                  version: '1.0.1',
                },
              ],
            });
          }
          if (p.url.endsWith('/updates') && window.missingSetup)
            return fail({ responseJSON: { error: { message: 'extension_install_not_configured' } } });
          if (p.url.endsWith('/updates'))
            return done({
              updates: [
                {
                  id: 'example.orders',
                  displayName: 'Example Orders',
                  currentVersion: '1.0.0',
                  published: false,
                },
              ],
            });
          if (p.url.endsWith('/github-sources'))
            return done({
              sources: [
                {
                  id: 'example.orders',
                  version: '1.0.0',
                  repository: 'example/orders',
                  packageDigest: 'c'.repeat(64),
                },
              ],
            });
          if (!p.url.endsWith('/github'))
            return done({
              canManage: true,
              extensions: [
                { id: 'example.orders', displayName: 'Example Orders', version: '1.0.0' },
              ],
            });
          const input = JSON.parse(p.data);
          calls.push(input.action);
          if (window.holdAction === input.action) {
            window.lateDenial = () => fail({ responseJSON: { error: {
              code: 'extension_github_reconnect', message: 'Installation changed. Reconnect.',
            } } });
            window.lateReply = () => done({
              id: 'cancelled.orders', version: '1.0.0', accessReview: { permissions: [] },
              assets: [{ tag: 'cancelled', asset: 'late.zip', status: 'unreviewed' }],
            });
            return;
          }
          if (input.action === 'start') window.update = input.update;
          if (input.action === 'list' && window.update)
            return done({
              assets: ['newer', 'current', 'older'].map((change, i) => ({
                change,
                installedVersion: '1.0.0',
                status: 'approved',
                id: 'example.orders',
                version: ['1.1.0', '1.0.0', '0.9.0'][i],
                tag: ['v1.1.0', 'v1.0.0', 'v0.9.0'][i],
                asset: 'orders.zip',
                assetId: i + 1,
                sha256: 'a'.repeat(64),
              })),
            });
          if (input.action === 'start') return done({ ref: 'demo', code: 'DEMO-CODE', expiresInMs: window.codeLifetime || 60000 });
          if (input.action === 'list')
            return done({
              assets: ['approved', 'unreviewed', 'blocked', 'unknown'].map((status, i) => ({
                status,
                tag: 'v1.' + i,
                asset: 'sample.zip',
                assetId: i + 1,
                id: 'example.orders',
                version: '1.0.0-rc.2',
                sha256: 'a'.repeat(64),
              })),
            });
          if (input.action === 'stage')
            return done({
              id: 'example.orders',
              version: window.update ? '1.1.0' : '1.0.0-rc.2',
              packageDigest: 'digest',
              accessRevision: 0,
              accessReview: {
                digest: 'policy',
                permissions: [
                  {
                    id: 'orders.read',
                    label: 'View orders',
                    purpose: 'Review orders',
                    required: true,
                  },
                ],
              },
            });
          done({});
        },
      };
    });
    await page.addScriptTag({ path: 'frontend/static/script/js/modules/js/extensions.js' });
    await page.evaluate(() => { window.missingSetup = true; });
    await page.evaluate(() => PosnicPro.extensions.showDataTablePage('installation'));
    await page.getByText('Extension installation is not configured on this host. Ask your administrator to finish setup.', { exact: true }).waitFor();
    assert.equal(await page.getByText('extension_install_not_configured').count(), 0);
    await page.evaluate(() => { window.missingSetup = false; });
    const setupLink = page.getByRole('link', { name: 'Set up repository access on GitHub' });
    for (const slug of [null, 'other/redirect?shop=1']) {
      await page.evaluate(value => { window.appSlug = value; }, slug);
      await page.evaluate(() => PosnicPro.extensions.showDataTablePage('installation'));
      await page.getByText('Connect a GitHub repository').click();
      assert.equal(await setupLink.count(), 0);
    }
    await page.evaluate(() => { window.appSlug = 'posnic-example'; });
    await page.evaluate(() => PosnicPro.extensions.showDataTablePage('installation'));
    await page.getByText('Connect a GitHub repository').click();
    await page.getByLabel('GitHub repository URL').fill('https://github.com/example/orders');
    const installation = 'https://github.com/apps/posnic-example/installations/new';
    assert.equal(await setupLink.getAttribute('href'), installation);
    assert.equal(await setupLink.getAttribute('rel'), 'noopener noreferrer');
    assert.equal(await setupLink.getAttribute('target'), '_blank');
    if (process.env.PRINT_EVIDENCE_DIR)
      await page.screenshot({ path: path.join(process.env.PRINT_EVIDENCE_DIR, 'GitHub-app-access.png'), fullPage: true });
    if (desktop) {
      await setupLink.press('Enter');
      assert.equal(await desktop.evaluate(({ app }) => app.deviceTarget), installation);
    } else {
      await page.context().route(installation, route => route.fulfill({ body: 'Synthetic repository selection' }));
      const opened = page.context().waitForEvent('page', { timeout: 3000 });
      await setupLink.press('Enter');
      const popup = await opened;
      await popup.waitForURL(installation);
      assert.equal(await popup.evaluate(() => window.opener === null && !document.referrer), true);
      await popup.close();
    }
    const button = (name) => page.getByRole('button', { name, exact: true });
    await button('Connect with GitHub').click();
    await page.getByText(/DEMO-CODE/).waitFor();
    const target = 'https://github.com/login/device';
    const link = page.getByRole('link', { name: 'Open GitHub', exact: true });
    assert.equal(await link.evaluate((node) => document.activeElement === node), true);
    assert.equal(await link.getAttribute('href'), target);
    assert.equal(await link.getAttribute('rel'), 'noopener noreferrer');
    assert.equal(await link.getAttribute('target'), '_blank');
    if (process.env.PRINT_EVIDENCE_DIR)
      await page.screenshot({ path: path.join(process.env.PRINT_EVIDENCE_DIR, 'GitHub-device.png'), fullPage: true });
    if (desktop) {
      await link.press('Enter');
      assert.equal(await desktop.evaluate(({ app }) => app.deviceTarget), target);
    } else {
      await page.context().route('**/*', (route) => route.fulfill({ body: 'Synthetic device confirmation' }));
      const opened = page.context().waitForEvent('page', { timeout: 3000 });
      await link.press('Enter');
      const popup = await opened;
      await popup.waitForURL(target);
      assert.equal(await popup.evaluate(() => window.opener === null && !document.referrer), true);
      await popup.close();
    }
    await button('Check authorization').click();
    assert.equal(await link.count(), 0);
    assert.equal(await page.getByText(/DEMO-CODE/).count(), 0);
    await page.getByText('Private prerelease. Use only on a till approved for this pilot.').waitFor();
    for (const s of [
      'Approved by Posnic',
      'Not reviewed by Posnic',
      'Blocked',
      'Approval unavailable',
    ])
      await page.getByText(s, { exact: false }).first().waitFor();
    assert.equal(await button('Verify and review access').count(), 1);
    await button('Verify and review access').click();
    await button('Apply on next restart').waitFor();
    assert.equal(await page.locator('fieldset:focus').count(), 1);
    const pilotDescription = await page.locator('fieldset:focus').getAttribute('aria-description');
    assert.match(pilotDescription, /Approved by Posnic · example.orders 1\.0\.0-rc\.2/);
    assert.match(pilotDescription, /Private prerelease/);
    assert.equal(await button('Apply on next restart').getAttribute('aria-description'), pilotDescription);
    const trust = page.locator('#px-repository .px-trust');
    assert.match(await trust.innerText(), /Connected to GitHub · Read-only access/);
    await button('Disconnect').click();
    assert.match(await trust.innerText(), /Sign in on GitHub/);
    assert.equal(await button('Apply on next restart').count(), 0);
    assert.equal(await page.getByText(/Verified: example.orders/).count(), 0);
    await button('Marketplace').click();
    await page.getByLabel('Search marketplace').fill('rDeR');
    await button('Install').click();
    await button('Apply on next restart').waitFor();
    await button('Recovery').click();
    await button('Disable and retain data').click();
    await button('Check for repair').waitFor();
    await button('Review previous version').click();
    await button('Restore on next restart').waitFor();
    await page.evaluate(() => {
      window.sharedRestore = { branch: 'West', count: 2, plan: 'restore-plan' };
    });
    await button('Recovery').click();
    await button('Review previous version').click();
    await page.getByText(/Both branches must disable/).waitFor();
    if (process.env.PRINT_EVIDENCE_DIR)
      await page.screenshot({
        path: path.join(process.env.PRINT_EVIDENCE_DIR, 'Local-shared-rollback.png'),
        animations: 'disabled',
        fullPage: true,
      });
    await button('Approve rollback for this branch').click();
    await page.getByText(/Waiting for 1 more branch approval/).waitFor();
    assert.equal(await page.evaluate(() => window.approved.recovery), true);
    assert.equal(await page.evaluate(() => window.approved.sharedPlan), 'restore-plan');
    await button('Install or update').click();
    await page.getByText('Connect a GitHub repository').click();
    await page.getByLabel('GitHub repository URL').fill('https://github.com/example/orders');
    await page.evaluate(() => (window.branch = 'other'));
    await button('Connect with GitHub').click();
    assert.deepEqual(await page.evaluate(() => window.calls), [
      'start',
      'list',
      'stage',
      'disconnect',
    ]);
    await page.evaluate(() => {
      window.branch = 'shop';
      return PosnicPro.extensions.showDataTablePage('installation');
    });
    await page.getByText('Connect a GitHub repository').click();
    const shortcut = button('Check updates for example.orders');
    await shortcut.click();
    assert.equal(
      await page.getByLabel('GitHub repository URL').inputValue(),
      'https://github.com/example/orders'
    );
    assert.equal(await page.evaluate(() => window.calls.length), 4);
    await button('Connect with GitHub').click();
    await button('Check authorization').click();
    assert.deepEqual(await page.evaluate(() => window.update), {
      id: 'example.orders',
      packageDigest: 'c'.repeat(64),
    });
    assert.equal(await shortcut.isDisabled(), true);
    assert.equal(await page.getByText(/Private prerelease/).count(), 0);
    for (const label of ['Update from 1.0.0', 'Same version as installed', 'Older version'])
      await page.getByText(label, { exact: false }).waitFor();
    assert.equal(await button('Verify and review access').count(), 1);
    if (process.env.PRINT_EVIDENCE_DIR)
      await page.screenshot({
        path: path.join(process.env.PRINT_EVIDENCE_DIR, 'Local-github-updates.png'),
        fullPage: true,
        animations: 'disabled',
      });
    await button('Verify and review access').click();
    await button('Apply on next restart').waitFor();
    await button('Disconnect').click();
    await page.getByLabel('GitHub repository URL').fill('https://github.com/example/another');
    await button('Connect with GitHub').click();
    assert.equal(await page.evaluate(() => window.update), undefined);
    for (const action of ['list', 'stage']) {
      await page.evaluate((step) => { window.holdAction = step; }, action);
      await button('Check authorization').click();
      if (action === 'stage') await button('Verify and review access').click();
      assert.ok(await button('Disconnect').isEnabled());
      await button('Disconnect').press('Enter');
      await page.getByText(/Disconnected. Revoke/).waitFor();
      await button('Connect with GitHub').click();
      await page.evaluate(() => window.lateReply());
      await page.getByText(/DEMO-CODE/).waitFor();
      assert.equal(await page.getByText(/late.zip|cancelled.orders/).count(), 0);
      assert.equal(await button('Apply on next restart').count(), 0);
      assert.ok(await button('Check authorization').isEnabled());
    }
    await button('Disconnect').click();
    await page.evaluate(() => { window.codeLifetime = 1200; window.holdAction = 'list'; });
    await button('Connect with GitHub').click();
    await button('Check authorization').click();
    await page.getByText(/GitHub code expired/).waitFor();
    assert.equal(await link.count(), 0);
    assert.equal(await page.getByText(/DEMO-CODE/).count(), 0);
    assert.ok(await page.getByLabel('GitHub repository URL').isEnabled());
    await page.evaluate(() => { window.codeLifetime = 60000; window.holdAction = null; });
    await button('Connect with GitHub').click();
    await page.evaluate(() => window.lateReply());
    await link.waitFor();
    assert.equal(await page.getByText(/late.zip|cancelled.orders/).count(), 0);
    assert.ok(await button('Check authorization').isEnabled());
    await page.evaluate(() => { window.holdAction = 'list'; });
    await button('Check authorization').press('Enter');
    await setupLink.focus();
    await page.evaluate(() => window.lateDenial());
    await page.getByText('Installation changed. Reconnect.').waitFor();
    assert.ok(await setupLink.evaluate(node => node === document.activeElement));
    assert.ok(await button('Connect with GitHub').isEnabled());

    // The server's session expires even after GitHub accepts the code.
    await page.evaluate(() => { window.codeLifetime = 2000; window.holdAction = 'stage'; });
    await button('Connect with GitHub').click();
    await button('Check authorization').click();
    await button('Verify and review access').click();
    await button('Disconnect').focus();
    await page.getByText(/GitHub session expired/).waitFor();
    assert.match(await trust.innerText(), /Sign in on GitHub/);
    assert.equal(await page.getByText(/sample\.zip/).count(), 0);
    assert.ok(await button('Connect with GitHub').evaluate(node => node === document.activeElement));
    assert.equal(await button('Disconnect').count(), 0);
    assert.ok(await page.getByLabel('GitHub repository URL').isEnabled());
    if (process.env.PRINT_EVIDENCE_DIR)
      await page.screenshot({ path: path.join(process.env.PRINT_EVIDENCE_DIR, 'GitHub-expired.png'), fullPage: true });
    await page.evaluate(() => { window.codeLifetime = 60000; window.holdAction = null; });
    await button('Connect with GitHub').click();
    await page.evaluate(() => window.lateReply());
    await link.waitFor();
    assert.equal(await page.getByText(/cancelled.orders/).count(), 0);
    assert.equal(await button('Apply on next restart').count(), 0);
    assert.ok(await button('Check authorization').isEnabled());
    await button('Disconnect').click();
    await page.evaluate(() => { window.codeLifetime = 2000; });
    await button('Connect with GitHub').click();
    await button('Check authorization').click();
    await button('Verify and review access').click();
    await button('Apply on next restart').waitFor();
    await setupLink.focus();
    await page.getByText(/GitHub session expired/).waitFor();
    assert.equal(await button('Apply on next restart').count(), 0);
    assert.equal(await page.getByText(/Verified: example.orders/).count(), 0);
    assert.ok(await setupLink.evaluate(node => node === document.activeElement));
    assert.equal(await page.getByLabel('GitHub repository URL').inputValue(), 'https://github.com/example/another');
});
