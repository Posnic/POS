'use strict';
const fs = require('node:fs');
const path = require('node:path');

module.exports = function managedFixture(root, db, branches) {
  const previous = process.env.POSNIC_MANAGED_PROFILE;
  const file = path.join(root, 'test-device.json');
  const ids = branches.map(String);
  const deviceId = 'practice-till';
  fs.writeFileSync(file, JSON.stringify({
    managed: true,
    deviceId,
    devicePolicy: {
      mode: 'selected', version: 1, revision: 1, deviceType: 'connected_desktop',
      offline: ids, operating: ids, registers: [],
    },
  }), { flag: 'wx' });
  process.env.POSNIC_MANAGED_PROFILE = file;
  return {
    async ready(downloaded, revision = 1) {
      await db.collection('_posnic_sync').replaceOne(
        { _id: '__status' },
        {
          initialSyncComplete: true,
          replicaReady: { deviceId, revision, branches: downloaded.map(String) },
        },
        { upsert: true }
      );
    },
    restore() {
      if (previous === undefined) delete process.env.POSNIC_MANAGED_PROFILE;
      else process.env.POSNIC_MANAGED_PROFILE = previous;
    },
  };
};
