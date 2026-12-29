'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

module.exports = function retirementGate(profile) {
  const marker = path.join(profile, 'retired-v1.lock');
  let locked;
  try { locked = fs.readFileSync(marker, 'utf8') || 'invalid'; }
  catch (e) { if (e.code !== 'ENOENT') locked = 'unreadable'; }
  let active = 0, uncertain = false, hold;
  function held() {
    if (hold && hold.until <= Date.now()) hold = undefined;
    return !!hold;
  }
  function admit(req, res) {
    if (locked || held()) {
      res.writeHead(423, { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(locked ? 'Device retired. Local data retained. Contact the owner.' :
        'Checking this device for retirement. Wait before retrying.');
      return false;
    }
    if (process.env.POSNIC_RETIRE_LOCK_DB) {
      active++;
      res.once('close', () => {
        active--;
        if (!res.writableFinished && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) uncertain = true;
      });
    }
    return true;
  }

  async function command(msg, current, backup, db) {
    const tenant = process.env.POSNIC_RETIRE_LOCK_DB;
    function valid() {
      if (!tenant || tenant !== process.env.POSNIC_RETIREMENT_DB || !current() ||
          !Number.isSafeInteger(msg.expiresAt) ||
          (msg.phase === 'inspect' ? msg.expiresAt > Date.now() : msg.expiresAt <= Date.now()) ||
          !Number.isSafeInteger(msg.revision) || msg.revision < 1 || !msg.deviceId ||
          typeof msg.id !== 'string' || !/^[a-f0-9-]{36}$/.test(msg.id)) return false;
      const binding = JSON.parse(fs.readFileSync(process.env.POSNIC_MANAGED_PROFILE, 'utf8'));
      return binding.managed && binding.tenantDb === tenant && binding.deviceId === msg.deviceId &&
        binding.devicePolicy?.revision === msg.revision && binding.devicePolicy.mode === 'selected';
    }
    const key = createHash('sha256').update(JSON.stringify([tenant,msg.deviceId,msg.revision,msg.id])).digest('hex');
    async function clean() {
      for (const [name, filter] of [['sync_outbox', {}], ['cashregister', {register_status:'Opened'}],
        ['_posnic_sync', {type:'counter-v1','responses.0':{$exists:true}}]]) {
        if (await db.collection(name).findOne(filter, {projection:{_id:1}, maxTimeMS:3000}) !== null) return false;
      }
      // A drained outbox does not transfer cancellation authority. Keep the
      // writer available while a held sale still has a local stock receipt.
      const reservations = await db.collection('_local_parked_stock').aggregate([
        { $project: { _id: 1 } },
        { $lookup: { from: 'sales', localField: '_id', foreignField: '_id', as: 'cart' } },
        { $match: { 'cart.sale_process': 'Hold' } },
        { $limit: 1 },
        { $project: { _id: 1 } },
      ], { maxTimeMS: 3000 }).toArray();
      if (reservations.length) return false;
      // The register lane can be held with an empty outbox. Recheck the
      // prepared replica here, including after the agent verified the backup.
      const status = await db.collection('_posnic_sync').findOne({_id:'__status'}, {
        projection:{initialSyncComplete:1,'replicaReady.deviceId':1,'replicaReady.revision':1,
          failureKind:1,registerConflict:1}, maxTimeMS:3000
      });
      return status?.initialSyncComplete === true && status.replicaReady?.deviceId === msg.deviceId &&
        status.replicaReady.revision === msg.revision && status.failureKind !== 'register_conflict' &&
        status.registerConflict == null;
    }
    let ticket;
    try {
      if (!valid()) return 'blocked';
      // Expired commands can observe a completed lock, never arm or finish one.
      if (msg.phase === 'inspect') {
        if (held()) return 'busy';
        try {
          const digest = fs.readFileSync(marker, 'utf8');
          return digest === key && locked === key ? 'locked' : 'blocked';
        } catch (e) {
          return !locked && e.code === 'ENOENT' ? 'expired' : 'blocked';
        }
      }
      if (locked) return locked === key ? 'locked' : 'blocked';
      if (msg.phase === 'hold') {
        if (active || uncertain || held()) return 'busy';
        hold = {key, until:Math.min(msg.expiresAt, Date.now()+120000)};
        return 'held';
      }
      if (!held() || hold.key !== key) return 'blocked';
      ticket = hold;
      if (msg.phase === 'backup') {
        if (!(await clean()) || !held() || hold !== ticket || !valid()) return 'blocked';
        const result = await backup();
        if (!result?.success || result.skipped || result.verifiedAtCreation !== true) return 'backup_failed';
        if (!held() || hold !== ticket || !valid()) return 'blocked';
        ticket.verified = true;
        ticket = undefined;
        return 'verified';
      }
      if (msg.phase !== 'commit' || !ticket.verified || !(await clean()) ||
          !held() || hold !== ticket || !valid()) return 'blocked';
      // Keep the exclusive handle through write, flush and verification.
      // An incomplete commit must keep admissions closed.
      let fd;
      try {
        fd = fs.openSync(marker, 'wx+', 0o600);
      } catch (error) {
        if (error.code === 'EEXIST') locked = 'unverified';
        throw error;
      }
      locked = 'incomplete';
      try {
        const expected = Buffer.from(key, 'ascii');
        fs.writeFileSync(fd, expected);
        fs.fsyncSync(fd);
        const actual = Buffer.alloc(expected.length);
        if (fs.readSync(fd, actual, 0, actual.length, 0) !== actual.length ||
            !actual.equals(expected)) return 'blocked';
        const saved = fs.fstatSync(fd, { bigint: true });
        const entry = fs.lstatSync(marker, { bigint: true });
        if (!saved.isFile() || !entry.isFile() || saved.dev !== entry.dev ||
            saved.ino !== entry.ino || saved.size !== BigInt(expected.length) ||
            entry.size !== saved.size) return 'blocked';
      } finally { fs.closeSync(fd); }
      locked = key;
      return 'locked';
    } catch { return 'blocked'; }
    finally { if (ticket && ticket === hold) hold = undefined; }
  }
  return {admit, command};
};
