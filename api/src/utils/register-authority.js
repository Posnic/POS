'use strict';

// Both Gateway (device id) and the till agent ("remote") mark imported rows.
// These copies describe an occupied register, but cannot grant a checkout lock.
// Browsers sharing the original database can still transfer the local session.
const localRegister = Object.freeze({ '_syncMeta.src': Object.freeze({ $exists: false }) });
const isReplica = (row) => Object.prototype.hasOwnProperty.call(row?._syncMeta ?? {}, 'src');

module.exports = { localRegister, isReplica };
