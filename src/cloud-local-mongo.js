const path = require('path');

function cloudLocalMongoUri(app, fallbackUri) {
  const userData = app.getPath('userData');
  const store = require(app.isPackaged
    ? path.join(process.resourcesPath, 'credentials-store')
    : path.join(__dirname, 'credentials-store'));
  const credentials = store.read([path.join(userData, '.mongodb-credentials.json')], userData, require('electron').safeStorage);
  const uri = credentials?.uri || fallbackUri || `mongodb://127.0.0.1:${process.env.POSNIC_MONGO_PORT || 47017}/PosnicPro`;
  return resolvedLocalUri(uri);
}

function resolvedLocalUri(uri) {
  if (!process.env.POSNIC_RESOLVED_MONGO_PORT) return uri;
  let target;
  try { target = new URL(uri); } catch (_) { return uri; }
  if (['localhost', '127.0.0.1', '[::1]'].includes(target.hostname)) {
    target.hostname = '127.0.0.1';
    target.port = process.env.POSNIC_RESOLVED_MONGO_PORT;
  }
  return target.toString();
}

module.exports = { cloudLocalMongoUri, resolvedLocalUri };
