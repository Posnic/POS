'use strict';

// Installation recovery, delegation and destructive sale settings belong to the
// installation owner. Historical Admin accounts keep their module permissions.
function installationOwner(user) {
  return String(user?.usertype || user?.role || '').toLowerCase() === 'super_admin';
}

function moduleAdministrator(user) {
  return ['super_admin', 'owner', 'admin'].includes(
    String(user?.usertype || user?.role || '').toLowerCase()
  );
}

module.exports = { installationOwner, moduleAdministrator };
