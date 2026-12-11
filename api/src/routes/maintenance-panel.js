/* global document */
'use strict';

const byId = (id) => document.getElementById(id);
document.addEventListener('click', async (event) => {
  const button = event.target.closest('button');
  if (!button) return;
  const action = button.dataset.action;
  const headers = { 'Content-Type': 'application/json' };
  let body = {};
  button.disabled = true;
  byId('result').textContent = 'Working…';
  try {
    headers.Authorization = 'Bearer ' + byId('credential').value.trim();
    if (action === 'backup-schedule')
      body = { frequency: byId('frequency').value, time: byId('time').value };
    if (action === 'update-schedule') body = { frequency: byId('update-frequency').value };
    const result = await fetch('./actions/' + action, {
      method: 'POST',
      credentials: 'omit',
      headers,
      body: JSON.stringify(body),
    });
    const response = await result.json();
    if (!result.ok) throw new Error(response.error || response.message || 'Request denied.');
    if (response.version)
      byId('result').textContent =
        'Version ' +
        response.version +
        ' (' +
        response.platform +
        ')\nUpdate: ' +
        response.updateStatus +
        '\nBackup running: ' +
        (response.backupRunning ? 'yes' : 'no');
    else byId('result').textContent = 'Completed.';
  } catch (error) {
    byId('result').textContent = error.message;
  } finally {
    button.disabled = false;
  }
});
