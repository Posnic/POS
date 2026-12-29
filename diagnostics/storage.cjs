// The host supplies a private app directory outside all profile and export trees.
// No plaintext fallback. A copied vault must fail closed when its OS binding is lost.
const fs = require('node:fs');
const path = require('node:path');
const { serialize, deserialize } = require('node:v8');
// The public build places this helper in resources beside app.asar.
const { hasRealKeystore } = path.basename(path.dirname(__dirname)) === 'app.asar'
  ? require(path.resolve(__dirname, '..', '..', 'local-crypto.js'))
  : require('../src/local-crypto');
function storage(directory, safeStorage) {
  if (!path.isAbsolute(directory) || !hasRealKeystore(safeStorage))
    throw Error('Protected storage unavailable');
  const file = path.join(directory, 'reporting.v1');
  function load() {
    if (!fs.existsSync(file)) return { profiles: new Map() };
    const bytes = fs.readFileSync(file);
    const state = deserialize(Buffer.from(safeStorage.decryptString(bytes), 'base64'));
    if (!(state.profiles instanceof Map)) throw Error('Invalid vault');
    return state;
  }
  function save(state) {
    if (!hasRealKeystore(safeStorage)) throw Error('Protected storage unavailable');
    const bytes = safeStorage.encryptString(serialize(state).toString('base64'));
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const temp = file + '.' + require('node:crypto').randomUUID() + '.new';
    const fd = fs.openSync(temp, 'wx', 0o600);
    try {
      try {
        fs.writeFileSync(fd, bytes);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(temp, file);
    } catch (error) {
      fs.unlinkSync(temp);
      throw error;
    }
  }
  return { load, save };
}
module.exports = { storage };
