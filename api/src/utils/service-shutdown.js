'use strict';

// Drain active HTTP requests before closing any connection used to save them.
// Repeated SIGTERM must neither cut a request short nor run teardown twice.
function shutdownHandler(server, release, finished, endStreams = () => {}) {
  let stopping;
  return function stop() {
    if (!stopping) {
      stopping = new Promise((resolve, reject) => {
        endStreams();
        server.close((err) => (err ? reject(err) : resolve()));
      })
        .then(async () => {
          const results = await Promise.allSettled(
            release.map((close) => Promise.resolve().then(close))
          );
          if (results.some((result) => result.status === 'rejected'))
            throw new Error('shutdown incomplete');
        })
        .then(
          () => finished(true),
          () => finished(false)
        );
    }
    return stopping;
  };
}
module.exports = { shutdownHandler };
