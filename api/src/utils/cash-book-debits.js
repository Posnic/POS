'use strict';

// Entries predating the direction field were stored as expenses.
module.exports = () => ({
  is_deleted: { $ne: true },
  deleted: { $ne: true },
  training: { $ne: true },
  is_training: { $ne: true },
  type: { $in: [null, '', /^debit$/i] },
});
