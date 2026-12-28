const fs = require('node:fs');
const path = require('node:path');

function bind(server, port) {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      server.removeListener('listening', ready);
      server.removeListener('error', failed);
    };
    const ready = () => { cleanup(); resolve(server.address().port); };
    const failed = error => { cleanup(); reject(error); };
    server.once('listening', ready);
    server.once('error', failed);
    try { server.listen(port); } catch (error) { failed(error); }
  });
}

// A port probe cannot reserve the port during runtime extraction/database setup.
// If another installation wins that race, let the OS reserve a free port on the
// same server. Existing request handlers and the database connection stay intact.
async function listenLocalApi(server, { port, userDataPath, env = process.env, warn = console.warn }) {
  let actual;
  try {
    actual = await bind(server, Number(port));
  } catch (error) {
    if (error.code !== 'EADDRINUSE') throw error;
    actual = await bind(server, 0);
  }
  // Chromium can open a connection speculatively without sending a request.
  // Node's idle HTTP sweep can miss these sockets before the first header.
  const connections = new Set();
  server.on('connection', socket => {
    connections.add(socket);
    socket.once('close', () => connections.delete(socket));
  });
  server.closeUnusedPreconnections = () => {
    if (server.listening) return;
    for (const socket of connections) {
      if (socket.bytesRead === 0 && socket.bytesWritten === 0 && !socket.destroyed) socket.destroy();
    }
  };
  env.PORT = String(actual);
  if (actual !== Number(port)) {
    const file = path.join(userDataPath, '.ports.json');
    const temporary = file + '.' + process.pid + '.tmp';
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      fs.writeFileSync(temporary, JSON.stringify({ ...saved, apiPort: actual }, null, 2));
      fs.renameSync(temporary, file);
    } catch (error) {
      // The listener is already usable; a read-only settings file must not stop it.
      warn('[ports] Could not save the replacement application port:', error.message);
    }
    warn(`[ports] Application port ${port} became occupied; listening on ${actual}.`);
  }
  return actual;
}

module.exports = { listenLocalApi };
