'use strict';
/* global document, location, window */
const $ = (id) => document.getElementById(id);
const paymentView = new URLSearchParams(location.search).get('view') === 'payments';
const api = new URL(paymentView ? 'branch-payments' : 'mobile/v1/', location.href).pathname;
if (paymentView) {
  document.querySelector('h1').textContent = 'Branch payments';
  document.title = 'Branch payments';
  document.querySelectorAll('#settings > section').forEach((el) => {
    el.hidden = el.id !== 'payments-section';
  });
  $('device-links').hidden = true;
  document.querySelector('.setup-summary').hidden = true;
} else {
  $('payments-section').hidden = true;
}
document.querySelectorAll('#settings > section[hidden] input').forEach((el) => {
  el.disabled = true;
});
document.querySelectorAll('[data-nav]').forEach((button) => {
  button.onclick = () => {
    const section = button.dataset.nav;
    if (window.parent !== window)
      window.parent.postMessage({ type: 'posnic-settings-nav', section }, '*');
    else
      message(
        'On the desktop, open Settings → ' +
          ({ modules: 'Features', devices: 'Devices', branchpayments: 'Branch payments' }[
            section
          ] || section)
      );
  };
});
let csrf = '',
  state,
  pairingQr = [],
  pairingExpiry;
function clearPairing() {
  clearTimeout(pairingExpiry);
  pairingQr = [];
  $('code').textContent = '';
  $('code-help').textContent = '';
  $('addresses').querySelector('select')?.dispatchEvent(new Event('change'));
}
async function call(path, body) {
  const response = await fetch(api + path, {
    credentials: 'same-origin',
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', 'X-XSRF-TOKEN': csrf },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  csrf = response.headers.get('X-CSRF-TOKEN') || csrf;
  const data = await response.json();
  if (!response.ok)
    throw new Error(
      data.error?.message ||
        data.message ||
        'Sign in to the desktop, then open Mobile POS settings again.'
    );
  return data;
}
function message(error) {
  $('message').textContent = error.message || error;
}
function account(row = {}) {
  const box = document.createElement('div');
  box.className = 'account';
  box.dataset.id = row.id || crypto.randomUUID();
  const name = document.createElement('input');
  name.placeholder = 'Account name';
  name.value = row.name || '';
  name.className = 'name';
  name.required = true;
  name.maxLength = 80;
  name.setAttribute('aria-label', 'UPI account name');
  const vpa = document.createElement('input');
  vpa.placeholder = 'UPI ID, for example shop@bank';
  vpa.value = row.vpa || '';
  vpa.className = 'vpa';
  vpa.required = true;
  vpa.setAttribute('aria-label', 'UPI ID');
  const label = document.createElement('label'),
    radio = document.createElement('input');
  radio.type = 'radio';
  radio.name = 'default';
  radio.checked = row.id === state.defaultUpiAccountId || !$('accounts').children.length;
  label.append(radio, ' Default account');
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.textContent = 'Remove';
  remove.onclick = () => {
    box.remove();
    if (!document.querySelector('input[name=default]:checked')) {
      const first = document.querySelector('input[name=default]');
      if (first) first.checked = true;
    }
  };
  box.append(name, vpa, label, remove);
  $('accounts').append(box);
}
async function load() {
  state = await call(paymentView ? '' : 'settings');
  $('accounts').replaceChildren();
  state.upiAccounts.forEach(account);
  if (paymentView && state.upiAvailable !== true) {
    $('branch').textContent = state.branch;
    $('settings').hidden = true;
    message('Receiving accounts are unavailable for this branch.');
    return;
  }
  if (paymentView) {
    $('branch').textContent = state.branch;
    $('settings').hidden = false;
    return;
  }
  $('branch').textContent = state.branch;
  document.querySelector('[data-nav=branchpayments]').hidden = state.canConfigureUpi !== true;
  $('feature-status').textContent = state.enabled
    ? 'Mobile POS is enabled for this branch.'
    : 'Mobile POS is off. Enable it in Settings → Features.';
  $('pair').disabled = !state.enabled;
  $('pair-staff').replaceChildren();
  (state.pairingStaff || []).forEach((staff) => {
    const option = document.createElement('option');
    option.value = staff.id;
    option.textContent = staff.name;
    option.selected = staff.id === state.currentStaffId;
    $('pair-staff').append(option);
  });
  $('pair-staff').onchange = () => {
    clearPairing();
  };
  $('hours').value = state.offlineHours;
  $('history-days').value = state.historyDays || 90;
  $('history-max').value = state.historyMaxReceipts || 10000;
  $('quick').checked = state.quickSale;
  $('photo-orders').checked = state.photoOrders === true;
  $('tax').value = state.quickTaxBps / 100;
  $('inclusive').checked = state.quickTaxInclusive;
  $('till').value = state.tillId;
  $('accounts').replaceChildren();
  state.upiAccounts.forEach(account);
  $('addresses').replaceChildren();
  const addresses = [...new Map(state.addresses.map((a) => [a.url, a])).values()];
  const select = document.createElement('select');
  select.setAttribute('aria-label', 'Shop network address');
  const image = document.createElement('img');
  image.width = 180;
  image.height = 180;
  addresses.forEach((a, index) => {
    const option = document.createElement('option');
    option.value = index;
    option.textContent = a.url;
    select.append(option);
  });
  const showAddress = () => {
    const a = addresses[Number(select.value)];
    if (a) {
      const paired = pairingQr.find((row) => row.url === a.url);
      image.src = paired?.qr || a.qr;
      image.alt = paired
        ? 'Scan to authorize the selected staff account'
        : 'Scan to connect to ' + a.url;
    }
  };
  select.onchange = showAddress;
  showAddress();
  $('addresses').append(select, image);
  $('settings').hidden = false;
  renderAttention();
}
function resumable() {
  return (state.attention || [])
    .filter((row) => row.canResume === true && !row.policyReview && row.state === 'pending')
    .slice(0, 50);
}
function renderAttention() {
  const rows = state.attention || [];
  $('attention').replaceChildren();
  for (const row of rows) {
    const p = document.createElement('p');
    const label = row.policyReview
      ? 'Payment pending review'
      : row.canResume
        ? 'Sync interrupted'
        : 'Needs attention';
    p.textContent = [row.sale?.receipt, label, ...(row.issues || [])].filter(Boolean).join(' · ');
    $('attention').append(p);
  }
  const count = resumable().length;
  $('attention-section').hidden = !rows.length && !$('attention-result').textContent;
  $('attention-more').hidden = !state.attentionAfter;
  $('recover').hidden = !count;
  $('recover').textContent = 'Resume interrupted sync (' + count + ')';
}
async function updateAttention(task) {
  if ($('recover').disabled) return;
  $('recover').disabled = $('attention-more').disabled = true;
  try {
    await task();
  } catch (e) {
    $('attention-result').textContent = e.message;
  } finally {
    $('recover').disabled = $('attention-more').disabled = false;
  }
}
$('attention-more').onclick = () =>
  updateAttention(async () => {
    const next = await call('settings?attentionAfter=' + encodeURIComponent(state.attentionAfter));
    if (!next.attentionScope || next.attentionScope !== state.attentionScope)
      throw Error('Branch changed. Reopen Mobile POS settings.');
    const original = state.attention.length;
    state.attention.push(...next.attention);
    state.attentionAfter = next.attentionAfter;
    renderAttention();
    const list = $('attention');
    const offset = next.attention.findIndex((row) => row.canResume);
    const first = list.children[original + Math.max(0, offset)];
    if (first)
      list.scrollTop += first.getBoundingClientRect().top - list.getBoundingClientRect().top;
    list.focus({ preventScroll: true });
  });
$('add').onclick = () => account();
$('settings').onsubmit = async (e) => {
  e.preventDefault();
  try {
    const rows = [...document.querySelectorAll('.account')];
    if (paymentView) {
      await call('', {
        upiAccounts: rows.map((r) => ({
          id: r.dataset.id,
          name: r.querySelector('.name').value.trim(),
          vpa: r.querySelector('.vpa').value.trim(),
        })),
        defaultUpiAccountId:
          rows.find((r) => r.querySelector('input[type=radio]').checked)?.dataset.id || '',
      });
      message('Saved. Branch payment accounts updated.');
      return;
    }
    await call('settings', {
      offlineHours: Number($('hours').value),
      historyDays: Number($('history-days').value),
      historyMaxReceipts: Number($('history-max').value),
      quickSale: $('quick').checked,
      photoOrders: $('photo-orders').checked,
      quickTaxBps: Math.round(Number($('tax').value) * 100),
      quickTaxInclusive: $('inclusive').checked,
      tillId: $('till').value,
    });
    message('Saved. The phone can now connect when Mobile POS is enabled.');
  } catch (error) {
    message(error);
  }
};
$('pair').onclick = async () => {
  $('pair').disabled = true;
  $('pair-staff').disabled = true;
  clearPairing();
  try {
    const result = await call('pair-codes', { staffId: $('pair-staff').value });
    pairingQr = result.pairingQr || [];
    $('addresses').querySelector('select')?.dispatchEvent(new Event('change'));
    pairingExpiry = setTimeout(
      () => {
        clearPairing();
        $('code-help').textContent = 'Code expired. Generate a new code to authorize a phone.';
      },
      Math.max(0, new Date(result.expires).getTime() - Date.now())
    );
    $('code').textContent = result.code;
    $('code-help').textContent =
      'Signs in as ' +
      result.staffName +
      '. Expires at ' +
      new Date(result.expires).toLocaleTimeString() +
      '. Use once on the phone.';
  } catch (e) {
    message(e);
  } finally {
    $('pair').disabled = !state.enabled;
    $('pair-staff').disabled = false;
  }
};
load().catch(message);
$('recover').onclick = () =>
  updateAttention(async () => {
    const journals = resumable().map((row) => row._id);
    if (!journals.length) return;
    const result = await call('recover', { journals });
    $('attention-result').textContent = result.recovered
      ? result.recovered === 1
        ? 'One sale resumed.'
        : result.recovered + ' sales resumed.'
      : 'No sales resumed. Check the current list.';
    // Only refresh the queue. Reloading the settings form discards unsaved edits.
    const next = await call('settings?attentionOnly=1');
    if (!next.attentionScope || next.attentionScope !== state.attentionScope)
      throw Error('Branch changed. Reopen Mobile POS settings.');
    state.attention = next.attention;
    state.attentionAfter = next.attentionAfter;
    renderAttention();
  });
