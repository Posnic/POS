'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const router = require('../api/src/routes/extensions.routes');
const spec = require('../docs/openapi.json');

test('the REST reference covers every registered extension installation operation', () => {
  const prefix = '/extensions/v1/installation';
  const installer = router.stack.find(layer => layer.handle.stack && layer.match('/installation'));
  assert.ok(installer);
  const registered = installer.handle.stack.flatMap(({ route }) => route
    ? Object.keys(route.methods).filter(method => method !== '_all')
        .map(method => method.toUpperCase() + ' ' + prefix + route.path)
    : []);
  const documented = Object.entries(spec.paths).flatMap(([path, operations]) =>
    path.startsWith(prefix + '/') ? Object.keys(operations).map(method => method.toUpperCase() + ' ' + path) : []);
  assert.deepEqual(documented.sort(), registered.sort());
  const markdown = fs.readFileSync(require.resolve('../docs/API.md'), 'utf8');
  for (const row of registered) {
    const [method, path] = row.split(' ');
    assert.ok(markdown.includes('| ' + method + ' | `' + path + '` |'), row);
    const op = spec.paths[path][method.toLowerCase()];
    assert.ok(op.responses[403], row);
    assert.match(op.description, /extension management/i);
  }
  const upload = spec.paths[prefix + '/stage'].post.requestBody;
  assert.equal(upload.required, true);
  assert.deepEqual(upload.content['application/octet-stream'].schema, { type: 'string', format: 'binary' });
});
