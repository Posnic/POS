'use strict';

// The renderer only needs the outcome of its own blob download. Never pass
// the local file path, the report bytes or the original URL across IPC.
module.exports = function watchCsv(item, sender) {
  const url = item.getURL();
  if (!url.startsWith('blob:') || !/\.csv$/i.test(item.getFilename())) return;
  const id = url.slice(url.lastIndexOf('/') + 1);
  if (!/^[a-f0-9-]{36}$/i.test(id)) return;
  const frame = sender.mainFrame;
  item.once('done', (_, state) => {
    if (sender.isDestroyed() || sender.mainFrame !== frame) return;
    sender.send('assist:csv-result', id, state);
  });
};
