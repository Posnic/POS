'use strict';

// The ordinary installer may route to setup, but never provisions an owner itself.
async function classify(core, cfg, expected, priorOwnerFile) {
  const { check } = core;
  const target = core.address(cfg.env.MONGODB_URI);
  return core.connect(target, async db => {
    const list = await db.admin().listDatabases({ nameOnly: true, authorizedDatabases: true });
    check(list.databases.some(row => row.name === target.db),
      'Configured database is missing. Verify the original service and database before retrying.');
    const current = await core.inspect(db);
    if (current) return 'ready';
    check(!cfg.env.POSNIC_SETUP_COMPLETE && !priorOwnerFile,
      'Owner history exists but the shop is empty. Restore the original configuration and database.');
    check(target.local && target.db === expected.db && target.target === expected.target,
      'Empty database differs from the expected local target. Verify the original database and port.');
    return 'empty';
  });
}

async function main() {
  const core = require('./setup-database');
  try {
    const cfg = core.config(require('node:path').resolve(__dirname, '../api'), true);
    const [db, port, owner] = process.argv.slice(2);
    const expected = { db, target: '127.0.0.1:' + port + '/' + db };
    const state = await classify(core, cfg, expected, owner !== 'absent');
    console.log(state);
  } catch (err) {
    console.error(err instanceof core.Notice ? err.message :
      'Cannot verify shop state. Check the service account, database and configuration.');
    process.exitCode = 1;
  }
}
module.exports = { classify };
if (require.main === module) main();
