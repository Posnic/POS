// Runtime recovery is local to the owning desktop, never a synced command.
module.exports = function databaseRestart({ start, stopping, status, failed, wait = ms => new Promise(resolve => setTimeout(resolve, ms)), now = Date.now }) {
  let pending = null;
  let attempts = [];
  return function restart() {
    if (pending || stopping()) return pending;
    pending = (async () => {
      status('recovering');
      let lastError = new Error('Database restart limit reached. Close and reopen Posnic after checking its database log.');
      attempts = attempts.filter(time => now() - time < 300000);
      while (attempts.length < 3 && !stopping()) {
        await wait([1000, 5000, 15000][attempts.length]);
        if (stopping()) return;
        attempts.push(now());
        try {
          await start();
          if (!stopping()) status('ready');
          return;
        } catch (error) {
          lastError = error;
          if (['MONGODB_DISK_FULL', 'MONGODB_PROFILE_MISMATCH', 'MONGODB_PROFILE_RECOVERY'].includes(error.code)) break;
        }
      }
      if (!stopping()) { status('failed'); failed(lastError); }
    })().finally(() => { pending = null; });
    return pending;
  };
};
