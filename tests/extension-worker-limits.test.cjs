'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { callWorker } = require('../src/extension-worker');

test('reviewed worker resource limits, permissions and diagnostic privacy', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'worker limits '));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  fs.writeFileSync(path.join(root, 'run.cjs'), `
    const { method, payload } = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
    switch (method) {
      case 'plan':
      case 'receipt':
        process.exitCode = 1;
        console.log(JSON.stringify({ok:false,error:{code:payload.reason,message:'PRIVATE'}}));
        break;
      case 'wait': setTimeout(() => {}, 10000); break;
      case 'large': process.stdout.write('a'.repeat(2097153)); break;
      case 'noisy': process.stderr.write('b'.repeat(65537)); break;
      case 'invalid': console.log('{"ok":true}'); break;
      case 'error': console.log(JSON.stringify({ok:false,error:{code:'PRIVATE',message:'PRIVATE'}})); break;
      case 'exit': process.exitCode = 1; console.log('{"ok":true,"result":42}'); break;
      default: console.log(JSON.stringify({ok:true,result:[
        process.permission.has('fs.read',process.cwd()),
        process.permission.has('fs.read',require('node:path').dirname(process.cwd())),
        process.permission.has('fs.write'),process.permission.has('child'),
        process.permission.has('worker'),process.env.NODE_PATH !== undefined
      ]}));
    }
  `);
  const run = (method, timeout) => callWorker(root, 'run.cjs', method, {}, { timeout });
  const expected = [true, false, false, false, false, false];
  assert.deepEqual(await run('permissions'), expected);
  const waits = Array.from({length: 4}, () => assert.rejects(run('wait', 500), /extension_worker_timeout/));
  await assert.rejects(run('busy'), /extension_worker_busy/);
  await Promise.all(waits);
  for (let retry = 0; ; retry++) {
    try { assert.deepEqual(await run('permissions'), expected); break; }
    catch (error) {
      if (retry >= 50 || error.message !== 'extension_worker_busy') throw error;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  }
  await assert.rejects(run('error'), e => e.code === 'extension_worker_failed' &&
    e.status === 422 && e.message === 'Extension planning failed.');
  for (const [method, reason, status] of [
    ['plan', 'PAYMENT_IN_PROGRESS', 409], ['plan', 'PAYMENT_OWNER_REQUIRED', 403],
    ['plan', 'INSUFFICIENT_STOCK', 409], ['receipt', 'NOT_FOUND', 404],
  ]) {
    await assert.rejects(callWorker(root, 'run.cjs', method, { reason }),
      e => e.code === reason && e.status === status && !e.message.includes('PRIVATE'));
  }
  for (const reason of ['PRIVATE', 'NOT_FOUND', ['PAYMENT_IN_PROGRESS']])
    await assert.rejects(callWorker(root, 'run.cjs', 'plan', { reason }), /^Error: extension_worker_failed$/);
  await assert.rejects(run('invalid'), /extension_worker_invalid_reply/);
  await assert.rejects(run('exit'), /extension_worker_failed/);
  for (const method of ['large', 'noisy']) await assert.rejects(run(method), /extension_worker_output_too_large/);
  await assert.rejects(callWorker(path.join(root, 'PRIVATE'), 'run.cjs', 'plan', {}), /^Error: extension_worker_failed$/);
  // Rejections can arrive before close. Require all four slots to become reusable.
  for (let retry = 0; ; retry++) {
    const results = await Promise.allSettled(Array.from({length: 4}, () => run('permissions')));
    for (const item of results) {
      if (item.status === 'fulfilled') assert.deepEqual(item.value, expected);
      else assert.equal(item.reason.message, 'extension_worker_busy');
    }
    if (results.every(item => item.status === 'fulfilled')) break;
    assert.ok(retry < 5, 'worker capacity did not recover');
    await new Promise(resolve => setTimeout(resolve, 50));
  }
});
