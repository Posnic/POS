'use strict';
const { spawn } = require('node:child_process');
const path = require('node:path');
const MAX_BYTES = 2 * 1024 * 1024;
// Legacy planners exit with 1 for a declined operation. Accept only fixed
// host messages for the matching method. A failed exit can never return data.
const declines = new Map([
  ['plan:PAYMENT_IN_PROGRESS', [409, 'Review the pending payment for this basket. Do not take another payment.']],
  ['plan:PAYMENT_OWNER_REQUIRED', [403, 'Ask the operator who started the payment to finish it.']],
  ['plan:INSUFFICIENT_STOCK', [409, 'Check the available stock and reduce the quantity.']],
  ['receipt:NOT_FOUND', [404, 'This receipt is no longer available.']],
]);
let active = 0;
function callWorker(directory, entrypoint, method, payload, { timeout = 10000 } = {}) {
  if (!require('./extension-package').safePath(entrypoint)) return Promise.reject(new Error('extension_worker_path_invalid'));
  const input = JSON.stringify({ method, payload });
  if (Buffer.byteLength(input) > MAX_BYTES || active >= 4) return Promise.reject(new Error('extension_worker_busy'));
  const entry = path.resolve(directory, entrypoint);
  if (!entry.startsWith(path.resolve(directory) + path.sep)) return Promise.reject(new Error('extension_worker_path_invalid'));
  return new Promise((resolve, reject) => {
    // Defense in depth for reviewed workers. Node permissions do not isolate hostile code.
    const root = path.resolve(directory);
    if (root.includes('*') || root.includes('\0')) return reject(new Error('extension_worker_path_invalid'));
    const env = { ELECTRON_RUN_AS_NODE: '1' };
    for (const name of ['SystemRoot', 'WINDIR']) if (process.env[name]) env[name] = process.env[name];
    const flag = process.allowedNodeEnvironmentFlags.has('--permission') ? '--permission' : '--experimental-permission';
    let child;
    try {
      child = spawn(process.execPath, [flag, '--allow-fs-read=' + root, '--max-old-space-size=64', entry], {
        cwd: root, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch { return reject(new Error('extension_worker_failed')); }
    active++;
    const output = [];
    let length = 0, diagnostics = 0, failure;
    const stop = reason => {
      if (failure) return;
      failure = reason;
      reject(new Error(reason));
      if (child.pid && child.exitCode === null) child.kill('SIGKILL');
    };
    const timer = setTimeout(() => stop('extension_worker_timeout'), timeout);
    child.on('error', () => stop('extension_worker_failed'));
    child.stdin.on('error', () => {});
    for (const stream of [child.stdout, child.stderr]) stream.on('error', () => stop('extension_worker_failed'));
    child.stdout.on('data', bytes => {
      if (failure) return;
      length += bytes.length;
      if (length > MAX_BYTES) stop('extension_worker_output_too_large');
      else output.push(bytes);
    });
    child.stderr.on('data', bytes => {
      diagnostics += bytes.length;
      if (diagnostics > 65536) stop('extension_worker_output_too_large');
    });
    child.once('close', code => {
      clearTimeout(timer);
      active--;
      if (failure) return;
      if (code !== 0 && code !== 1) return reject(new Error('extension_worker_failed'));
      try {
        const answer = JSON.parse(Buffer.concat(output).toString('utf8'));
        const reason = answer?.error?.code;
        const decline = answer?.ok === false && typeof reason === 'string' && declines.get(method + ':' + reason);
        if (decline) {
          const [status, message] = decline;
          return reject(Object.assign(new Error(message), { code: reason, status }));
        }
        if (code !== 0) return reject(new Error('extension_worker_failed'));
        if (answer?.ok === false) {
          // Never forward worker-provided free text, paths or arbitrary codes.
          const fixture = answer.error?.code === 'fixture_invalid';
          const error = new Error(fixture ? 'Check the demo company, mapping, status and amount.' : 'Extension planning failed.');
          error.code = fixture ? 'fixture_invalid' : 'extension_worker_failed';
          error.status = 422;
          return reject(error);
        }
        if (answer?.ok !== true || !Object.hasOwn(answer, 'result')) return reject(new Error('extension_worker_invalid_reply'));
        resolve(answer.result);
      } catch { reject(new Error(code === 0 ? 'extension_worker_invalid_reply' : 'extension_worker_failed')); }
    });
    child.stdin.end(input);
  });
}
module.exports = { callWorker };
