'use strict';

// Run with an empty output directory and --run to collect isolated test evidence.
// Without --run this reads existing evidence and performs no requests.
// This verifies router boundaries only. It cannot certify business effects.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

function audit(source, read) {
  const routes = [...source.matchAll(/^\s*router\.(get|post|patch|put|delete)\(\s*'([^']+)'/gm)];
  const canonical = new Map();
  const operations = routes
    .flatMap(([, verb, pattern]) =>
      (pattern.includes(':action') ? ['confirm', 'cancel'] : ['']).map((action) => {
        const key = verb.toUpperCase() + ' ' + pattern;
        const id = key.replace(':action', action);
        canonical.set(id, key);
        return id;
      })
    )
    .sort();
  const writes = operations.filter((key) => !key.startsWith('GET '));
  const exports = operations.filter((key) => key.startsWith('POST /reports/'));
  assert.ok(exports.length && writes.length && operations.length > writes.length);
  assert.equal(new Set(operations).size, operations.length, 'Duplicate route');
  const key = (row) => row.method + ' ' + row.pattern;
  function exact(name, rows, expected = operations) {
    assert.deepEqual(rows.map(key).sort(), expected, name + ' coverage');
    return new Map(rows.map((row) => [key(row), row]));
  }
  function denied(file, codes, count, dispatch) {
    const doc = read(file);
    exact(file, doc.results);
    assert.equal(doc.operations, operations.length);
    assert.equal(doc[count], operations.length * Object.keys(codes).length);
    assert.equal(doc[dispatch], 0);
    for (const row of doc.results) {
      const { method, pattern, ...actual } = row;
      assert.deepEqual(actual, codes, file + ' ' + key(row));
    }
    return doc;
  }
  const sessions = denied(
    'sessions',
    {
      anonymous: 401,
      expired: 401,
      otherOutlet: 403,
      otherCompany: 403,
    },
    'denied',
    'unauthorizedDispatches'
  );
  assert.equal(sessions.registered, routes.length);
  assert.ok(sessions.authorizedDispatches > 0);
  const operators = denied(
    'operators',
    {
      disabled: 401,
      revoked: 401,
      changedShop: 403,
      changedOutlet: 403,
      changedEmployee: 403,
      inactive: 403,
      suspended: 403,
      pending: 403,
      deleted: 403,
    },
    'checks',
    'deniedDispatches'
  );
  assert.deepEqual(operators.controls, [200, 200]);
  assert.equal(operators.restored, 200);
  const groups = [0, 1, 2];
  const switches = groups.map((n) => read('switch.' + n));
  exact(
    'feature disabled',
    switches.flatMap((doc) => doc.rows)
  );
  for (const doc of switches) {
    assert.equal(doc.total, operations.length);
    assert.equal(doc.disabledDispatches, 0);
    assert.equal(doc.authorizedDispatches, 2);
  }
  const outlets = groups.flatMap((n) => read('outlets-' + n));
  exact('outlets', outlets);
  for (const row of outlets) {
    for (const field of ['foreign', 'invalid', 'unassigned', 'assigned']) {
      const allowed = field === 'assigned';
      assert.deepEqual(
        row[field],
        { status: allowed ? 200 : 403, handlerReached: allowed },
        key(row)
      );
    }
  }
  const batches = [0, 1, 2, 3].map((n) => read('batch-' + n));
  for (const batch of batches) {
    assert.equal(batch.registered, routes.filter(([, verb]) => verb !== 'get').length);
    assert.equal(batch.expanded, writes.length);
  }
  const results = batches.flatMap((batch) => batch.results);
  assert.equal(results.length, writes.length * 2);
  const policies = {};
  for (const mode of ['read', 'ask']) {
    const rows = groups.flatMap((n) => read('policy-' + mode + '-' + n));
    const policy = exact(mode, rows);
    const traced = exact(
      mode + ' non-GET',
      results.filter((row) => row.mode === mode),
      writes
    );
    for (const [id, row] of policy) {
      assert.equal(row.mode, mode);
      assert.ok(row.status === 200 || (mode === 'read' && row.status === 403), id);
      assert.equal(row.handlerReached, row.status === 200, id);
      if (id.startsWith('GET ')) {
        assert.equal(row.status, 200, id);
        continue;
      }
      const trace = traced.get(id);
      assert.equal(trace.status, row.status, id);
      // The access endpoint responds before the instrumented service.
      const dispatched = row.status === 200 && id !== 'PUT /access';
      assert.deepEqual(trace.dispatched, dispatched ? [canonical.get(id)] : [], id);
    }
    policies[mode] = policy;
  }
  const reports = read('exports');
  assert.deepEqual(reports.results.map((row) => 'POST /reports/' + row.path).sort(), exports);
  for (const row of reports.results) assert.equal(row.status, 403, row.path);
  assert.deepEqual(
    [reports.catalogBefore, reports.sessionAfterRemoval, reports.catalogRestored],
    [200, 200, 200]
  );
  return {
    registered: routes.length,
    operations: operations.length,
    nonGet: writes.length,
    sessionDenials: sessions.denied,
    operatorDenials: operators.checks,
    readModeDenied: operations.filter((id) => policies.read.get(id).status === 403).length,
    exportDenials: reports.results.length,
    rows: operations.map((id) => ({
      id,
      read: policies.read.get(id).status,
      ask: policies.ask.get(id).status,
    })),
  };
}

if (require.main === module) {
  const dir = process.argv[2];
  assert.ok(dir, 'Provide the workflow evidence directory');
  if (process.argv.includes('--run')) {
    const output = path.resolve(dir);
    assert.deepEqual(fs.readdirSync(output), [], 'Use a new, empty evidence directory');
    const pattern = [
      '^disabled outlet switch stops every registered',
      '^registered Assist (outlet boundary|mode boundary|mode policy)',
      '^report permissions refresh for every registered',
      '^operator changes revoke access across every registered',
      '^all registered AI Assist operations reject',
      '^reviewed business request rechecks current mode',
    ].join('|');
    const env = {
      ...process.env,
      NODE_ENV: 'test',
      REPORT_PERMISSION_PROOF: path.join(output, 'exports.json'),
      REVOCATION_PROOF: path.join(output, 'operators.json'),
      ASSIST_SCOPE_PROOF: path.join(output, 'sessions.json'),
      ASSIST_SWITCH_PROOF: path.join(output, 'switch'),
      ASSIST_SCOPE_DIR: output,
      ASSIST_MODE_DIR: output,
      ASSIST_MODE_AUDIT: output,
    };
    const log = fs.openSync(path.join(output, 'result.tap'), 'wx');
    try {
      require('node:child_process').execFileSync(
        process.execPath,
        [
          '--test',
          '--test-reporter=tap',
          '--test-name-pattern=' + pattern,
          path.join(__dirname, 'workflows.test.cjs'),
        ],
        { env, stdio: ['ignore', log, log] }
      );
    } finally {
      fs.closeSync(log);
    }
  }
  const tap = fs.readFileSync(path.join(dir, 'result.tap'), 'utf8');
  for (const field of ['fail', 'skipped', 'cancelled', 'todo']) {
    assert.ok(tap.split(/\r?\n/).includes('# ' + field + ' 0'), 'Incomplete test run: ' + field);
  }
  const reviews = [
    ...tap.matchAll(
      /^ok \d+ - reviewed business request rechecks current mode and write permission · ([\w-]+)\r?$/gm
    ),
  ].map((match) => match[1]);
  for (const kind of [
    'create',
    'price',
    'tax',
    'cash',
    'receipt-footer',
    'receipt-auto-print',
    'response-language',
  ]) {
    assert.ok(reviews.includes(kind), 'Missing business control: ' + kind);
  }
  const source = fs.readFileSync(
    path.join(__dirname, '../../src/routes/ask-posnic.routes.js'),
    'utf8'
  );
  const result = audit(source, (name) =>
    JSON.parse(fs.readFileSync(path.join(dir, name + '.json'), 'utf8'))
  );
  process.stdout.write(JSON.stringify({ ...result, reviews }, null, 2) + '\n');
}
module.exports = audit;
