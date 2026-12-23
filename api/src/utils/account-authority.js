'use strict';

// Preserve historical role spellings only at entry points that accepted them.
// Callers with a stored usertype must not fall back to a display role for recovery.
const installationOwnerType = (type) => type === 'super_admin';
const companyOwnerType = (type) => installationOwnerType(type) || type === 'owner';
const adminType = (type) => installationOwnerType(type) || type === 'admin';
const moduleAdminType = (type) => companyOwnerType(type) || type === 'admin';
const managerType = (type) => adminType(type) || type === 'manager';
const storeManagerType = (type) =>
  moduleAdminType(type) || type === 'manager' || type === 'store_manager';
const salesOperatorType = (type) => managerType(type) || type === 'api';
const legacyAdminType = (type) => moduleAdminType(type) || type === 'superadmin';
const legacyStoreManagerType = (type) => storeManagerType(type) || type === 'superadmin';
const handsetManagerType = (type) => legacyAdminType(type) || type === 'manager';
const matchesRole = (type, roles) =>
  roles.includes(type) || (installationOwnerType(type) && roles.includes('admin'));

function installationOwner(user) {
  return installationOwnerType(String(user?.usertype || user?.role || '').toLowerCase());
}

function moduleAdministrator(user) {
  return moduleAdminType(String(user?.usertype || user?.role || '').toLowerCase());
}

module.exports = {
  installationOwnerType,
  companyOwnerType,
  adminType,
  moduleAdminType,
  managerType,
  storeManagerType,
  salesOperatorType,
  legacyAdminType,
  legacyStoreManagerType,
  handsetManagerType,
  matchesRole,
  installationOwner,
  moduleAdministrator,
};
