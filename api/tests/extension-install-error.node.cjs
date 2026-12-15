const test = require('node:test');
const assert = require('node:assert/strict');
const installationError = require('../src/services/extension-install-error');
const { uiContributions } = require('../src/services/extension-ui-contributions');

test('legacy page declarations receive actionable verification feedback', () => {
  assert.throws(() => uiContributions({ page: 'basket-review' }, true), (error) => {
    const result = installationError(error, 'stage');
    assert.equal(result.status, 422);
    assert.match(result.error.message, /updated signed ZIP/);
    return true;
  });
});

test('installer errors never disclose paths or suggest payment recovery', () => {
  for (const action of ['stage', 'activate', 'cancel']) {
    for (const code of ['EPERM', 'ENOSPC', 'unknown', 'extension_hash_invalid']) {
      const result = installationError(Object.assign(new Error('/private/path'), { code }), action);
      assert.doesNotMatch(result.error.message, /payment|private/i);
    }
  }
});
