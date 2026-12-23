'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const baseActions = new Set(['diagnostics', 'backup', 'backup-schedule', 'update-schedule', 'check-update', 'download-update']);
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
const refusal = (message, status) => Object.assign(new Error(message), { status });

function createMaintenanceAccess(directory, operations, clock = Date.now) {
  // This profile's grant stays outside shop exports and database restores.
  const file = path.join(directory, 'maintenance-access.json');
  function read() {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (err) { if (err.code === 'ENOENT') return null; throw err; }
  }
  function save(record) {
    const tmp = file + '.' + crypto.randomUUID();
    fs.writeFileSync(tmp, JSON.stringify(record), { mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, file);
  }
  function manage(license, command, input = {}) {
    if (!license) throw refusal('A company is required.', 403);
    const grant = read();
    if (grant && grant.license !== license) throw refusal('Access belongs to another company.', 403);
    if (command === 'status') return { enabled: !!grant, email: grant?.email, elevatedUntil: grant?.until || null };
    if (command === 'revoke') {
      if (grant) fs.unlinkSync(file);
      return { enabled: false };
    }
    if (command === 'issue') {
      if (typeof input.email !== 'string' || input.email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email)) {
        throw refusal('Enter the support account email.', 400);
      }
      const credential = 'maint_' + crypto.randomBytes(32).toString('hex');
      save({ license, email: input.email.trim().toLowerCase(), hash: digest(credential), until: 0 });
      return { credential };
    }
    if (!grant) throw refusal('Enable maintenance first.', 409);
    if (command !== 'elevate' || !Number.isInteger(input.minutes) || input.minutes < 0 || input.minutes > 60) {
      throw refusal('Choose an elevation duration from 0 through 60 minutes.', 400);
    }
    grant.until = input.minutes ? clock() + input.minutes * 60000 : 0;
    save(grant);
    return { elevatedUntil: grant.until };
  }
  function run(credential, action, input) {
    const grant = read();
    if (!grant || typeof credential !== 'string' || !/^maint_[a-f0-9]{64}$/.test(credential) ||
        !crypto.timingSafeEqual(Buffer.from(grant.hash, 'hex'), Buffer.from(digest(credential), 'hex'))) {
      throw refusal('Maintenance access is unavailable.', 401);
    }
    if (!baseActions.has(action) && !(action === 'install-update' && grant.until > clock())) {
      throw refusal('This action is outside the maintenance grant.', 403);
    }
    return operations(action, input);
  }
  return { manage, run };
}
async function runMaintenanceAction({ manager, updateService, version }, action, input) {
  if (action === 'diagnostics') {
    return {
      version,
      platform: process.platform,
      updateStatus: updateService?.getStatus().status || 'unavailable',
      backupRunning: manager.isRunning === true
    };
  }
  if (action === 'backup-schedule') {
    if (!['daily', 'weekly', 'hourly'].includes(input.frequency) ||
        typeof input.time !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(input.time)) {
      throw Object.assign(new Error('Choose a backup frequency and a 24-hour time.'), { status: 400 });
    }
    manager.saveConfig({ frequency: input.frequency, time: input.time, enabled: true });
    manager.stopScheduler();
    manager.startScheduler();
    return { success: true };
  }
  if (action === 'update-schedule') {
    if (!['daily', 'weekly'].includes(input.frequency)) {
      throw refusal('Choose daily or weekly update checks.', 400);
    }
    const result = updateService.saveConfig({ autoCheck: true, checkFrequency: input.frequency });
    if (!result.success) throw new Error('Update configuration unavailable');
    return { success: true };
  }
  const operations = new Map([
    ['backup', () => manager.runBackup({ _manual: true })],
    ['check-update', () => updateService.checkForUpdates()],
    ['download-update', () => updateService.downloadUpdate()],
    ['install-update', () => updateService.quitAndInstall()]
  ]);
  const result = await operations.get(action)();
  if (!result?.success || (action === 'install-update' && result.skipped)) {
    throw new Error('Operation unavailable');
  }
  // Backup paths, manifests, logs and provider errors can contain shop data.
  return { success: true };
}

module.exports = { createMaintenanceAccess, runMaintenanceAction };
