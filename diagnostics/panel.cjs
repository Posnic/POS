// Renderer for an authorized settings session. Close and discard it on logout.
function panel(document, bridge) {
  if (!bridge) return;
  let current,
    sequence = 0;
  function close() {
    sequence++;
    current?.remove();
    current = null;
  }
  async function show(source = 'settings') {
    const generation = ++sequence;
    let state;
    try {
      state = await bridge.review();
    } catch {
      close();
      return;
    }
    if (generation !== sequence || (source !== 'settings' && !state.offer)) return;
    current?.remove();
    const dialog = document.createElement('dialog');
    current = dialog;
    dialog.setAttribute('aria-labelledby', 'privacy-title');
    dialog.style.cssText =
      'margin:auto;border:1px solid #ced8e3;border-radius:16px;padding:24px;max-width:min(92vw,620px);max-height:90vh;box-sizing:border-box;overflow:auto;color:#193551';
    dialog.innerHTML = `<small>LOCAL SYNTHETIC REVIEW · DRAFT 1</small><h2 id="privacy-title">Optional diagnostics</h2>
  <p>AI Assist works with all three choices off. Service terms and conversation history are separate.</p>
  <p>Help Posnic improve compatibility and reliability. Only Posnic receives these reports. Pending reports expire after seven days and stored reports after 30 days.</p>
  <p>Withdraw here anytime. Pending data clears immediately and server deletion follows reconnection. No conversations, receipts or logs are included.</p>
  <p><label><input type="checkbox" value="usage"> Usage · adoption and configured country</label></p>
  <p><label><input type="checkbox" value="hardware"> Hardware and performance · compatibility and speed</label></p>
  <p><label><input type="checkbox" value="crash"> Crash codes · session reliability</label></p>
  <button id="defer">Continue without sharing</button>
  <button id="save">Save choices</button>
  <button id="skip">Withdraw all and reset</button>
  <button id="close">Close</button>
  <p role="status"></p><h3>Exact pending reports</h3><pre style="overflow:auto"></pre>`;
    const boxes = [...dialog.querySelectorAll('input')];
    const get = (s) => dialog.querySelector(s);
    function render(info) {
      for (const box of boxes) box.checked = info.receipt?.selected.includes(box.value) || false;
      get('pre').textContent = JSON.stringify(info.pending, null, 2);
      const r = info.receipt;
      get('[role=status]').textContent =
        (r
          ? 'Saved · v' + r.version + ' · ' + r.source + ' · ' + new Date(r.at).toISOString()
          : 'Draft v1 · No reports selected') + (info.deletionPending ? ' · Deletion pending' : '');
      get('#defer').hidden = source === 'settings';
      get('#close').hidden = source !== 'settings';
    }
    async function save(clear, dismiss = false) {
      for (const b of dialog.querySelectorAll('button')) b.disabled = true;
      try {
        const result = await bridge.choose(
          clear ? [] : boxes.filter((b) => b.checked).map((b) => b.value),
          source,
        );
        source = 'settings';
        if (dismiss) close();
        else render(result);
      } catch {
        get('[role=status]').textContent = 'Unable to save. Check access and retry.';
      } finally {
        for (const b of dialog.querySelectorAll('button')) b.disabled = false;
      }
    }
    get('#save').onclick = () => save(false);
    get('#skip').onclick = () => save(true);
    get('#defer').onclick = () => save(true, true);
    get('#close').onclick = close;
    dialog.oncancel = (e) => {
      e.preventDefault();
      if (source === 'settings') close();
      else save(true, true);
    };
    render(state);
    document.body.append(dialog);
    dialog.showModal();
  }
  return { show, close };
}
// Called by the desktop host after a trusted local settings session is ready.
async function attach(window, bridge) {
  if (!bridge) return;
  const { document } = window;
  const controls = panel(document, bridge);
  const pane = document.getElementById('v-pills-ai');
  if (!pane) return;
  try {
    await bridge.review();
  } catch {
    return;
  }
  if (!pane.isConnected) return;
  window.optionalDiagnostics?.dispose();
  const container = document.createElement('div');
  container.innerHTML =
    '<label for="privacy-reporting">Optional diagnostics</label> <button type="button" id="privacy-reporting" data-search-aliases="privacy|withdraw|diagnostics">Privacy settings</button>';
  container.querySelector('button').onclick = () => controls.show();
  pane.append(container);
  window.optionalDiagnostics = {
    enabled: () => controls.show('assist').catch(controls.close),
    dispose() {
      controls.close();
      container.remove();
      delete window.optionalDiagnostics;
    },
  };
  return window.optionalDiagnostics;
}
module.exports = { panel, attach };
