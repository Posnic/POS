'use strict';
const runTest = globalThis.test || require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const configure = require('../src/utils/configure-ingress');
runTest('only the sandbox loopback ingress supplies HTTPS outside production', () => {
  function secure(ip, sandbox, header = 'https') {
    const app = express();
    configure(app, false, sandbox);
    const req = Object.create(app.request);
    Object.defineProperty(req, 'connection', { value: { remoteAddress: ip } });
    req.socket = { remoteAddress: ip };
    req.headers = { 'x-forwarded-proto': header };
    return req.secure;
  }
  assert.equal(secure('127.0.0.1', '1'), true);
  assert.equal(secure('::ffff:127.0.0.1', '1'), true);
  assert.equal(secure('127.0.0.1', '1', 'http'), false);
  assert.equal(secure('192.0.2.10', '1'), false);
  assert.equal(secure('127.0.0.1', '0'), false);
});
