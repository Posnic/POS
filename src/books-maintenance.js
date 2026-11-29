"use strict";
// One desktop-process gate covers inventory + identity creation and backup restore.
// A restore can fail after replacing some collections; keep Books held until restart.
function create() {
  let preparing = false, restoring = false, restoreAttempted = false;
  function unavailable() {
    throw Object.assign(new Error('Books is unavailable during backup restore. Restart POS after restoring.'),
      {code:'books_authority_unavailable', status:503});
  }
  return {
    read(read) {
      if (restoring || restoreAttempted) unavailable();
      return read();
    },
    async prepare(prepare) {
      if (preparing || restoring || restoreAttempted) unavailable();
      preparing = true;
      try { return await prepare(); } finally { preparing = false; }
    },
    async restore(restore) {
      if (preparing || restoring) throw new Error('Books setup or a restore is in progress. Wait for it to finish before restoring.');
      restoring = true;
      restoreAttempted = true;
      try { return await restore(); } finally { restoring = false; }
    }
  };
}
module.exports = {create};
