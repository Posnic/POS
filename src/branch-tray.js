'use strict';

// A menu belongs to one main-window document. The renderer still checks
// current access and the register before it can act on the selected ID.
function createBranchTray(getMain, rebuild) {
  let state;
  function clear() {
    if (!state) return;
    state = null;
    rebuild();
  }
  function watch(contents) {
    clear();
    const reset = () => { if (state?.sender === contents) clear(); };
    contents.on('did-navigate', reset);
    contents.on('render-process-gone', reset);
    contents.once('destroyed', reset);
  }
  function receive(event, data) {
    const sender = getMain()?.webContents;
    if (!sender || sender !== event.sender || event.senderFrame !== sender.mainFrame) return false;
    const names = new Map();
    for (const row of Array.isArray(data?.branches) ? data.branches : []) {
      if (typeof row?.id !== 'string' || !row.id || typeof row.name !== 'string' || !row.name.trim()) continue;
      names.set(row.id, row.name.trim());
    }
    if (!names.has(data?.currentId) || names.size < 2) {
      clear();
      return true;
    }
    const current = names.get(data.currentId);
    names.delete(data.currentId);
    state = { sender, current, options: [...names].slice(0, 20) };
    rebuild();
    return true;
  }
  function items() {
    if (!state) return [];
    const snapshot = state;
    // Electron interprets & as an accelerator. A branch name is literal text.
    const label = name => name.replace(/&/g, '&&');
    return [{
      label: 'Branch: ' + label(snapshot.current),
      submenu: snapshot.options.map(([id, name]) => ({
        label: label(name),
        click() {
          const main = getMain();
          if (snapshot !== state || !main || main.isDestroyed() || main.webContents !== snapshot.sender) return;
          main.show();
          main.focus();
          snapshot.sender.send('tray:switch-branch', id);
        }
      }))
    }, { type: 'separator' }];
  }
  return { receive, items, watch };
}

module.exports = { createBranchTray };
