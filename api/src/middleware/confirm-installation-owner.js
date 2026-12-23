'use strict';
const User = require('../models/user.model');
const { installationOwner } = require('../utils/account-authority');

async function confirmInstallationOwner(req) {
  const denied = () =>
    Object.assign(new Error('Active owner confirmation required.'), { status: 403 });
  if (
    !req.user?._id ||
    req.isApiKey ||
    req.isScopedApiToken ||
    req.session?.shadow ||
    typeof req.body?.password !== 'string' ||
    !req.body.password
  )
    throw denied();
  const owner = await User.findById(req.user._id).select(
    '+password +license +usertype +activate +isActive'
  );
  if (
    !owner ||
    !owner.license ||
    !installationOwner(owner) ||
    owner.activate !== true ||
    owner.isActive === false ||
    !(await owner.correctPassword(req.body.password, owner.password))
  )
    throw denied();
  return owner;
}
module.exports = confirmInstallationOwner;
