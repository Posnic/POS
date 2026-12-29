// The trusted host owns the profile binding. The renderer cannot pick a
// shop, send observations, read the vault, or ask for another user's rights.
function register({ ipcMain, runtime, windowFor, profile, origin }) {
  if (!runtime) return;
  const handles = ['privacy:review', 'privacy:choose'];
  function guard(event) {
    const view = windowFor()?.webContents;
    if (
      !view ||
      !origin ||
      origin === 'null' ||
      view !== event.sender ||
      event.senderFrame !== view.mainFrame ||
      new URL(event.senderFrame.url).origin !== origin
    )
      throw Error('Not authorized');
  }
  ipcMain.handle(handles[0], (event) => {
    guard(event);
    return runtime.review(profile);
  });
  ipcMain.handle(handles[1], (event, choices, source) => {
    guard(event);
    if (
      !Array.isArray(choices) ||
      choices.length > 3 ||
      choices.some((k) => !(runtime.categories || ['usage', 'hardware', 'crash']).includes(k)) ||
      new Set(choices).size !== choices.length ||
      !['assist', 'future', 'settings'].includes(source)
    )
      throw Error('Invalid choices');
    return runtime.choose(profile, choices, source);
  });
  return () => handles.forEach((name) => ipcMain.removeHandler(name));
}
function bridge(ipcRenderer) {
  return Object.freeze({
    review: () => ipcRenderer.invoke('privacy:review'),
    choose: (choices, source) => ipcRenderer.invoke('privacy:choose', choices, source),
  });
}
module.exports = { register, bridge };
