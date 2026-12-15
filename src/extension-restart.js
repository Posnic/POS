'use strict';
const path = require('node:path');
const { readExtensionFile } = require('./extension-file');

// Only the main till may ask. Recheck the exact queue after the native
// confirmation so a cancelled or replaced installation cannot restart it.
module.exports = function extensionRestart({ window, root, busy, dialog, restart }) {
  let confirming = false;
  return async (event, request) => {
    const owner = window();
    function current() {
      if (!owner || owner !== window() || owner.isDestroyed() || busy() ||
          event.sender !== owner.webContents || event.senderFrame !== event.sender.mainFrame) return;
      try {
        const bytes = readExtensionFile(path.join(root(), '.activation-request.json'), 4096);
        const pending = JSON.parse(bytes.toString('utf8'));
        if (pending.id && pending.version && pending.branchId && pending.id === request?.id &&
            pending.version === request.version && pending.branchId === request.branchId) return bytes;
      } catch { /* No readable request. Leave the till running. */ }
    }
    const original = current();
    if (confirming || !original) throw new Error('Installation unavailable.');
    confirming = true;
    try {
      const { response } = await dialog.showMessageBox(owner, {
        type: 'question', buttons: ['Restart Posnic', 'Later'], cancelId: 1, defaultId: 1,
        message: 'Restart Posnic to finish installing the extension?',
        detail: 'Finish all sales and payments first. Choose Later to keep working.',
      });
      if (response !== 0) return false;
      if (!current()?.equals(original)) throw new Error('Installation changed.');
      restart();
      return true;
    } finally {
      confirming = false;
    }
  };
};
