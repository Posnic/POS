'use strict';
// Real Express routes, authentication, reservations and MongoDB. No mocked reads/writes.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const apiRequire = require('node:module').createRequire(
  path.join(process.env.CAPTAIN_API_ROOT || path.resolve(__dirname, '..'), 'package.json')
);
const { once } = require('node:events');
process.env.NODE_ENV = 'test';
for (const key of ['JWT_SECRET', 'SESSION_SECRET', 'KIOSK_API_KEY'])
  process.env[key] = crypto.randomBytes(32).toString('hex');
process.env.ENCRYPTION_KEY = crypto.randomBytes(16).toString('hex');
process.env.ENCRYPTION_IV = crypto.randomBytes(8).toString('hex');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { ObjectId } = apiRequire('mongodb');
const mongoose = apiRequire('mongoose');

test(
  'independent captains submit and replay orders on one real API',
  { timeout: 240000 },
  async () => {
    let mongo, server, db, webServer, browser;
    const observations = [];
    try {
      mongo = await MongoMemoryServer.create();
      process.env.MONGODB_URI = mongo.getUri('captain_concurrency_synthetic');
      await mongoose.connect(process.env.MONGODB_URI, { maxPoolSize: 5 });
      db = mongoose.connection.db;
      apiRequire('./src/models/base.model').database = db;
      const license = new ObjectId(),
        branch = new ObjectId(),
        managerId = new ObjectId();
      const manager = {
        _id: managerId,
        license,
        branch_id: branch,
        usertype: 'owner',
        activate: true,
      };
      const password = crypto.randomBytes(8).toString('hex');
      const passwordHash = await require('bcryptjs').hash(
        Buffer.from(password).toString('base64'),
        10
      );
      manager.branch_access = [{ branch_id: branch, branch_name: 'Concurrency QA' }];
      const staff = Array.from({ length: 5 }, (_, i) => ({
        _id: new ObjectId(),
        license,
        branch_id: branch,
        branch_access: manager.branch_access,
        activate: true,
        username: `Concurrency QA ${i + 1}`,
        usertype: 'staff',
        authVersion: 2,
        password: passwordHash,
        access: { sales: { read: true, write: true }, settings: { read: true } },
      }));
      await db.collection('users').insertMany([manager, ...staff]);
      await db.collection('branches').insertOne({
        _id: branch,
        license,
        branch_name: 'Concurrency QA',
        module_captain_enable: true,
        table_options: true,
        table_order_limit: 1,
        restaurant_require_guests: true,
        online_ordering: { store_id: 'CONCURRENCY-QA', mode: 'order' },
      });
      const item = new ObjectId();
      await db.collection('items').insertOne({
        _id: item,
        branch_id: branch,
        license,
        name: 'Synthetic tea',
        selling_price: 100,
        tax: 0,
        tax_type: 'exclusive',
        active: true,
        status: true,
      });
      server = apiRequire('./app').listen(0, '127.0.0.1');
      await once(server, 'listening');
      const base = `http://127.0.0.1:${server.address().port}/api`;
      const auth = apiRequire('./src/middleware/auth');
      const managerToken = auth.signLegacyToken(manager, { session: {} }, branch, 900);
      async function request(token, endpoint, body, record = true) {
        const started = performance.now();
        const response = await fetch(base + endpoint, {
          method: body === undefined ? 'GET' : 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          signal: AbortSignal.timeout(15000),
        });
        const text = await response.text();
        let json;
        try {
          json = JSON.parse(text);
        } catch {
          json = {};
        }
        if (record)
          observations.push({
            endpoint: endpoint.split('?')[0],
            status: response.status,
            ms: Math.round(performance.now() - started),
            type: json.type,
            message: json.message || json.error?.message || null,
          });
        return { status: response.status, json };
      }
      const tokens = [],
        grants = [];
      for (const user of staff) {
        if (process.env.CAPTAIN_LOGIN_MODE === 'password') {
          const signedIn = await request(
            '',
            '/users/kioskMobileLogin',
            {
              username: user.username,
              password,
              device: { device_id: crypto.randomUUID(), app: 'captain' },
            },
            false
          );
          assert.equal(signedIn.status, 200, signedIn.json.error?.message);
          assert.ok(signedIn.json.token);
          tokens.push(signedIn.json.token);
          grants.push(signedIn.json);
          continue;
        }
        const code = await request(
          managerToken,
          '/captain/v1/pair-codes',
          { staffId: String(user._id) },
          false
        );
        assert.equal(code.status, 200, JSON.stringify(code.json));
        const paired = await request(
          '',
          '/captain/v1/pair',
          {
            code: code.json.code,
            device: { device_id: crypto.randomUUID() },
          },
          false
        );
        assert.equal(paired.status, 200, JSON.stringify(paired.json));
        assert.ok(paired.json.token);
        tokens.push(paired.json.token);
        grants.push(paired.json);
      }
      const failures = [];
      for (const count of [2, 3, 5]) {
        const tables = Array.from({ length: count }, (_, i) => ({
          _id: new ObjectId(),
          branch_id: branch,
          license,
          tableorder_value: `QA-${count}-${i}`,
          capacity: 4,
          max_capacity: 4,
        }));
        await db.collection('tableorder').insertMany(tables);
        const readResults = await Promise.all(
          tokens
            .slice(0, count)
            .map((token) => request(token, `/sales/getTablesWithActiveOrders?branchId=${branch}`))
        );
        assert.ok(
          readResults.every((r) => r.status === 200),
          JSON.stringify(readResults)
        );
        const payloads = tables.map((table) => ({
          branch: String(branch),
          kiosk_table_no: table.tableorder_value,
          kiosk_table_id: String(table._id),
          person_count: 2,
          idempotencyKey: crypto.randomUUID(),
          items: [
            {
              item_id: String(item),
              line_id: crypto.randomUUID(),
              item_quantity: 1,
              item_price: 100,
            },
          ],
        }));
        const results = await Promise.all(
          payloads.map((body, i) => request(tokens[i], '/sales/qrOrder', body))
        );
        observations.push({
          scenario: 'different-tables',
          count,
          results: results.map((r) => ({
            status: r.status,
            type: r.json.type,
            message: r.json.message,
          })),
        });
        const replay = await Promise.all(
          payloads.map((body, i) => request(tokens[i], '/sales/qrOrder', body))
        );
        const stored = await db
          .collection('sales')
          .find({ table_number: { $in: tables.map((t) => t.tableorder_value) } })
          .toArray();
        observations.push({
          scenario: 'stored-after-replay',
          count,
          sales: stored.length,
          totals: stored.map((s) => s.sales_total),
          rounds: stored.map((s) => apiRequire('./src/helpers/kitchen-rounds').rounds(s).length),
        });
        if (
          stored.length !== count ||
          !results.every((r) => r.status === 200 && r.json.type === 'success') ||
          !replay.every((r) => r.status === 200 && r.json.type === 'success')
        )
          failures.push(count);
        assert.ok(stored.every((s) => s.sales_total === 100));
        assert.ok(
          stored.every((s) => apiRequire('./src/helpers/kitchen-rounds').rounds(s).length === 1)
        );
        // Normal busy-floor reads while the same branch already has running orders.
        for (let cycle = 0; cycle < 3; cycle++) {
          const reads = await Promise.all(
            tokens.map((token) =>
              request(token, `/sales/getTablesWithActiveOrders?branchId=${branch}`)
            )
          );
          assert.ok(reads.every((r) => r.status === 200 && r.json.type === 'success'));
        }
      }
      const shared = {
        _id: new ObjectId(),
        branch_id: branch,
        license,
        tableorder_value: 'QA-SHARED',
        capacity: 4,
        max_capacity: 4,
      };
      await db.collection('tableorder').insertOne(shared);
      const contenders = await Promise.all(
        tokens.slice(0, 2).map((token) =>
          request(token, '/sales/qrOrder', {
            branch: String(branch),
            kiosk_table_no: shared.tableorder_value,
            kiosk_table_id: String(shared._id),
            person_count: 2,
            idempotencyKey: crypto.randomUUID(),
            items: [{ item_id: String(item), item_quantity: 1, item_price: 100 }],
          })
        )
      );
      const sharedCount = await db
        .collection('sales')
        .countDocuments({ table_number: shared.tableorder_value });
      observations.push({
        scenario: 'same-table',
        sales: sharedCount,
        statuses: contenders.map((r) => r.status),
      });
      assert.equal(sharedCount, 1);
      assert.equal(contenders.filter((r) => r.json.type === 'success').length, 1);
      const running = await db
        .collection('sales')
        .find({ table_number: /^QA-5-/ })
        .toArray();
      const additions = running.map((sale) => ({
        order_id: String(sale._id),
        seen_at: sale.updated_date.toISOString(),
        total_amount: 200,
        items: [
          ...sale.items.map((line) => ({
            product_id: String(line.item_id),
            line_id: line.line_id,
            name: line.item_name,
            quantity: line.item_quantity,
            price: line.item_price,
          })),
          {
            product_id: String(item),
            line_id: crypto.randomUUID(),
            name: 'Synthetic tea',
            quantity: 1,
            price: 100,
          },
        ],
      }));
      const edits = await Promise.all(
        additions.map((body, i) =>
          request(tokens[Number(running[i].table_number.split('-')[2])], '/sales/updateOrder', body)
        )
      );
      assert.ok(
        edits.every((r) => r.status === 200 && r.json.type === 'success'),
        JSON.stringify(edits)
      );
      await Promise.all(
        additions.map((body, i) =>
          request(tokens[Number(running[i].table_number.split('-')[2])], '/sales/updateOrder', body)
        )
      );
      const edited = await db
        .collection('sales')
        .find({ table_number: /^QA-5-/ })
        .toArray();
      const roundCounts = edited.map(
        (sale) => apiRequire('./src/helpers/kitchen-rounds').rounds(sale).length
      );
      observations.push({
        scenario: 'running-order-additions',
        orders: edited.length,
        firstStatuses: edits.map((r) => r.status),
        totals: edited.map((s) => s.sales_total),
        roundCounts,
      });
      assert.ok(edited.every((s) => s.sales_total === 200));
      assert.ok(roundCounts.every((count) => count === 2));
      if (process.env.CAPTAIN_WEB_ROOT) {
        const expectedFloor = await db.collection('sales').countDocuments({ branch_id: branch });
        const root = path.resolve(process.env.CAPTAIN_WEB_ROOT);
        const revision = process.env.CAPTAIN_WEB_SHA || 'HEAD';
        assert.match(revision, /^[a-zA-Z0-9._-]+$/);
        const { execFileSync } = require('node:child_process');
        const changed = execFileSync(
          'git',
          ['diff', '--name-only', 'v1.3.77', '8959c27', '--', '.', ':!tests'],
          { cwd: root, encoding: 'utf8' }
        )
          .trim()
          .split(/\r?\n/);
        const overlays = new Map(
          changed.map((file) => [
            file,
            execFileSync('git', ['show', `${revision}:${file}`], { cwd: root }),
          ])
        );
        const mime = {
          '.html': 'text/html',
          '.js': 'text/javascript',
          '.css': 'text/css',
          '.json': 'application/json',
          '.svg': 'image/svg+xml',
          '.woff2': 'font/woff2',
        };
        webServer = require('node:http')
          .createServer((req, res) => {
            const rel = decodeURIComponent(new URL(req.url, 'http://localhost').pathname).replace(
              /^\//,
              ''
            );
            const file = path.resolve(root, rel);
            if (!file.startsWith(root + path.sep)) {
              res.writeHead(403).end();
              return;
            }
            try {
              const data = overlays.get(rel) || fs.readFileSync(file);
              res
                .writeHead(200, {
                  'Content-Type': mime[path.extname(file)] || 'application/octet-stream',
                })
                .end(data);
            } catch {
              res.writeHead(404).end();
            }
          })
          .listen(0, '127.0.0.1');
        await once(webServer, 'listening');
        const { chromium, expect } = require('node:module').createRequire(
          path.join(root, 'package.json')
        )('@playwright/test');
        browser = await chromium.launch({ channel: 'chrome', headless: true });
        const contexts = [];
        try {
          const pages = await Promise.all(
            grants.map(async (grant, index) => {
              const context = await browser.newContext({
                viewport: { width: 390, height: 844 },
                serviceWorkers: 'block',
              });
              contexts.push(context);
              const page = await context.newPage();
              await page.addInitScript(
                ({ grant, base }) => {
                  localStorage.setItem(
                    'posnic.server',
                    JSON.stringify({ pinned: base, active: base })
                  );
                  localStorage.setItem(
                    'posnic.session',
                    JSON.stringify({ ...grant, base, expiresAt: Date.now() + 800000 })
                  );
                  const branch = grant.branches[0];
                  localStorage.setItem('branch_id', branch.branch_id);
                  localStorage.setItem('kiosk_selected_branch', branch.branch_id);
                  localStorage.setItem('kiosk_branch_list', JSON.stringify(grant.branches));
                },
                { grant, base }
              );
              page.on('response', (r) => {
                if (r.url().startsWith(base))
                  observations.push({
                    scenario: 'captain-web',
                    staff: index,
                    endpoint: new URL(r.url()).pathname,
                    method: r.request().method(),
                    status: r.status(),
                  });
              });
              await page.goto(`http://127.0.0.1:${webServer.address().port}/kot-management.html`, {
                waitUntil: 'load',
              });
              return page;
            })
          );
          await Promise.all(
            pages.map(async (page) => {
              await expect(page.locator('.floor-card')).toHaveCount(expectedFloor, {
                timeout: 30000,
              });
              await expect(page.locator('#tables-list')).toHaveAttribute('aria-busy', 'false', {
                timeout: 30000,
              });
            })
          );
          const busyMs = Number(process.env.CAPTAIN_BUSY_MS || 0);
          assert.ok(Number.isFinite(busyMs) && busyMs >= 0 && busyMs <= 120000);
          if (busyMs) await new Promise((resolve) => setTimeout(resolve, busyMs));
          await Promise.all(
            pages.map(async (page, index) => {
              if (process.env.CONCURRENCY_EVIDENCE)
                await page.screenshot({
                  path: path.join(
                    path.dirname(process.env.CONCURRENCY_EVIDENCE),
                    `busy-floor-${revision}-staff-${index}.png`
                  ),
                });
              await page.locator('.floor-card').first().click();
              await expect(page.locator('.kot-card').first()).toBeVisible({ timeout: 15000 });
              if (process.env.CONCURRENCY_EVIDENCE)
                await page.screenshot({
                  path: path.join(
                    path.dirname(process.env.CONCURRENCY_EVIDENCE),
                    `floor-${revision}-staff-${index}.png`
                  ),
                });
            })
          );
          const pollingPaths = new Set([
            '/api/sales/getTablesWithActiveOrders', '/api/sales/getListKot',
            '/api/sales/pendingOnlineOrders', '/api/captain/v1/bill',
            '/api/captain/v1/kitchen-ready', '/api/captain/v1/tables',
          ]);
          const polling = observations.filter((row) =>
            row.scenario === 'captain-web' && pollingPaths.has(row.endpoint));
          assert.ok(polling.some((row) =>
            row.method === 'POST' && row.endpoint === '/api/sales/getTablesWithActiveOrders'),
            'Exercise the actual Captain read-only POST floor poll');
          assert.ok(polling.every((row) => row.status === 200),
            'Normal concurrent Captain floor polling must remain available');
          observations.push({
            scenario: 'captain-web-result',
            revision,
            staff: pages.length,
            passed: true,
          });
        } finally {
          for (const context of contexts) await context.close();
        }
      }
      if (process.env.CAPTAIN_POST_POLL_CHECK === '1') {
        const statuses = tokens.map(() => []);
        for (let round = 0; round < 220; round++) {
          const polled = await Promise.all(
            tokens.map((token) =>
              request(token, '/sales/getTablesWithActiveOrders', { branch_id: String(branch) }, false)
            )
          );
          polled.forEach((response, index) => statuses[index].push(response.status));
        }
        const target = {
          _id: new ObjectId(), branch_id: branch, license,
          tableorder_value: 'QA-AFTER-POST-POLLS', capacity: 4, max_capacity: 4,
        };
        await db.collection('tableorder').insertOne(target);
        const write = await request(tokens[0], '/sales/qrOrder', {
          branch: String(branch), kiosk_table_no: target.tableorder_value,
          kiosk_table_id: String(target._id), person_count: 2,
          idempotencyKey: crypto.randomUUID(),
          items: [{ item_id: String(item), item_quantity: 1, item_price: 100 }],
        });
        observations.push({
          scenario: 'concurrent-legacy-floor-posts',
          requestsPerHandset: 220,
          statusCounts: statuses.map((values) => ({
            accepted: values.filter((status) => status === 200).length,
            limited: values.filter((status) => status === 429).length,
          })),
          writeStatus: write.status,
        });
        assert.ok(statuses.every((values) => values.every((status) => status === 200)),
          'Concurrent read-only floor POST polling must not spend a shared write allowance');
        assert.equal(write.status, 200, 'Floor POST reads must not exhaust order submissions');
      }
      const stressRounds = Number(process.env.CAPTAIN_STRESS_ROUNDS || 0);
      assert.ok(Number.isInteger(stressRounds) && stressRounds >= 0 && stressRounds <= 20);
      for (let round = 0; round < stressRounds; round++) {
        const batch = Array.from({ length: 5 }, (_, index) => ({
          _id: new ObjectId(),
          branch_id: branch,
          license,
          tableorder_value: `ST${round}N${index}`,
          capacity: 4,
          max_capacity: 4,
        }));
        await db.collection('tableorder').insertMany(batch);
        const bodies = batch.map((table) => ({
          branch: String(branch),
          kiosk_table_no: table.tableorder_value,
          kiosk_table_id: String(table._id),
          person_count: 2,
          idempotencyKey: crypto.randomUUID(),
          items: [
            {
              item_id: String(item),
              line_id: crypto.randomUUID(),
              item_quantity: 1,
              item_price: 100,
            },
          ],
        }));
        const first = await Promise.all(
          bodies.map((body, index) => request(tokens[index], '/sales/qrOrder', body))
        );
        observations.push({
          scenario: 'repeated-five-staff',
          round,
          statuses: first.map((r) => r.status),
          messages: first.map((r) => r.json.message),
        });
        assert.ok(
          first.every((r) => r.status === 200 && r.json.type === 'success'),
          `Concurrent batch ${round} failed`
        );
        const repeated = await Promise.all(
          bodies.map((body, index) => request(tokens[index], '/sales/qrOrder', body))
        );
        assert.deepEqual(
          repeated.map((r) => r.json.data?.sale_id),
          first.map((r) => r.json.data?.sale_id)
        );
        const saved = await db
          .collection('sales')
          .find({ table_number: { $in: batch.map((t) => t.tableorder_value) } })
          .toArray();
        assert.equal(saved.length, 5);
        assert.ok(
          saved.every(
            (s) =>
              s.sales_total === 100 &&
              apiRequire('./src/helpers/kitchen-rounds').rounds(s).length === 1
          )
        );
      }
      if (process.env.CAPTAIN_BUDGET_CHECK === '1') {
        const statuses = [];
        for (let start = 0; start < 1001; start += 5) {
          const batch = await Promise.all(
            Array.from({ length: Math.min(5, 1001 - start) }, (_, offset) =>
              (start + offset) % 2
                ? request(tokens[0], '/sales/getTablesWithActiveOrders', { branch_id: String(branch) }, false)
                : request(tokens[0], '/captain/v1/tables', undefined, false)
            )
          );
          statuses.push(...batch.map((r) => r.status));
        }
        assert.ok(statuses.includes(429), 'A single phone must still have a bounded read budget');
        const peers = await Promise.all(
          tokens.slice(1).flatMap((token) => [
            request(token, '/captain/v1/tables'),
            request(token, '/sales/getTablesWithActiveOrders', { branch_id: String(branch) }),
          ])
        );
        assert.ok(
          peers.every((r) => r.status === 200),
          "One phone must not consume its peers' read budgets"
        );
        const target = {
          _id: new ObjectId(),
          branch_id: branch,
          license,
          tableorder_value: 'QA-AFTER-READ-LIMIT',
          capacity: 4,
          max_capacity: 4,
        };
        await db.collection('tableorder').insertOne(target);
        const write = await request(tokens[0], '/sales/qrOrder', {
          branch: String(branch),
          kiosk_table_no: target.tableorder_value,
          kiosk_table_id: String(target._id),
          person_count: 2,
          idempotencyKey: crypto.randomUUID(),
          items: [{ item_id: String(item), item_quantity: 1, item_price: 100 }],
        });
        assert.equal(write.status, 200, 'Automatic reads must not exhaust order submissions');
        assert.equal(write.json.type, 'success');
        observations.push({
          scenario: 'read-budget-isolation',
          requests: statuses.length,
          accepted: statuses.filter((s) => s === 200).length,
          limited: statuses.filter((s) => s === 429).length,
          peers: peers.map((r) => r.status),
          writeStatus: write.status,
        });
      }
      assert.deepEqual(
        failures,
        [],
        'Different-table first submissions or replays failed: ' + failures.join(',')
      );
    } finally {
      if (process.env.CONCURRENCY_EVIDENCE)
        fs.writeFileSync(
          path.resolve(process.env.CONCURRENCY_EVIDENCE),
          JSON.stringify(observations, null, 2)
        );
      if (server) {
        server.closeAllConnections();
        await new Promise((r) => server.close(r));
      }
      await browser?.close();
      if (webServer) {
        webServer.closeAllConnections();
        await new Promise((r) => webServer.close(r));
      }
      await mongoose.disconnect();
      await apiRequire('./src/models/base.model').mongoClient?.close();
      await mongo?.stop();
    }
  }
);
