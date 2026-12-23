'use strict';
module.exports = function configureIngress(
  app,
  production,
  sandbox = process.env.POSNIC_SANDBOX_NGINX
) {
  if (production) app.set('trust proxy', 1);
  else if (sandbox === '1') app.set('trust proxy', '127.0.0.1/32');
};
