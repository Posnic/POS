'use strict';

const { createHash } = require('node:crypto');

// Supplied only by desktop startup. Do not derive ownership from request
// headers, extension state, a cached profile file or a restored database.
let desktop = !!process.versions.electron;
let readMachine;
let profile;
let identity;

function configureDesktop(reader, activeProfile) {
  desktop = true;
  readMachine = reader;
  profile = activeProfile;
  identity = undefined;
}

// undefined means standalone API. null means a desktop without reliable
// ownership evidence. The latter must never fall back to database-only keys.
function binding(origin) {
  if (!desktop) return undefined;
  if (!identity) {
    try {
      const machine = readMachine();
      if (
        typeof machine !== 'string' ||
        !machine.trim() ||
        typeof profile !== 'string' ||
        !profile.trim()
      )
        return null;
      identity = createHash('sha256')
        .update(JSON.stringify(['posnic-extension-checkout-v1', machine, profile]))
        .digest('hex');
    } catch {
      return null;
    }
  }
  return createHash('sha256')
    .update(identity + ':' + origin)
    .digest('hex');
}

module.exports = { configureDesktop, binding };
