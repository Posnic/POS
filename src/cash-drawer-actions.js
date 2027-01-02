'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

// Commands are local hardware effects, never synced. Claim BEFORE sending:
// after an uncertain printer result an automatic retry could open the till twice.
module.exports = function createDrawerActions(manager, directory) {
  let manualPending = false;
  async function send(config) {
    if (config.method === 'serial')
      return manager.openCashDrawer(Number(config.pin) || 0);
    if (!config.printerName)
      return {
        success: false,
        error: 'Choose the cash drawer printer in Hardware Manager.',
      };
    return manager.openCashDrawerViaPrinter(
      config.printerName,
      Number(config.pin) || 0,
    );
  }
  return {
    async afterSale(id) {
      const config = manager.loadCashDrawerConfig();
      if (config.autoOpenOnSale !== true)
        return { success: true, skipped: true };
      if (typeof id !== 'string' || !id.trim() || id.length > 240)
        return { success: false, error: 'Missing sale identifier.' };
      if (config.method !== 'serial' && !config.printerName)
        return {
          success: false,
          error: 'Choose the cash drawer printer in Hardware Manager.',
        };
      fs.mkdirSync(directory, { recursive: true });
      const claim = path.join(
        directory,
        crypto.createHash('sha256').update(id).digest('hex') + '.json',
      );
      try {
        fs.writeFileSync(
          claim,
          JSON.stringify({ sale: id, attemptedAt: new Date().toISOString() }),
          { flag: 'wx', mode: 0o600 },
        );
      } catch (error) {
        if (error.code === 'EEXIST') return { success: true, skipped: true };
        throw error;
      }
      return send(config);
    },
    async manual() {
      if (manualPending) return { success: true, skipped: true };
      manualPending = true;
      try {
        const config = manager.loadCashDrawerConfig();
        if (config.manualOpen === false) return { success: true, skipped: true };
        return await send(config);
      } finally {
        manualPending = false;
      }
    },
  };
};
