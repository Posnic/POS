'use strict';
const linked = typeof practiceConnectorEnabled !== 'undefined' && practiceConnectorEnabled === true;
const get = (id) => document.getElementById(id);
const node = (tag, text) => {
  const el = document.createElement(tag);
  el.textContent = text;
  return el;
};
const usd = (cents) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100);
const statuses = {
  preview: 'Needs approval',
  queued: 'Approved and queued',
  uncertain: 'Check receipt before retrying',
  posted: 'Posted',
};
let port,
  busy = false,
  sequence = 0;
const pending = new Map();
function request(method, input) {
  return new Promise((resolve, reject) => {
    const id = String(++sequence);
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(Error('No response. Refresh before continuing.'));
    }, 30000);
    pending.set(id, (response) => {
      clearTimeout(timer);
      if (response.ok) resolve(response.result);
      else if (
        /extension_(revision_conflict|operation_in_progress)/.test(
          response.error.code + ' ' + response.error.message
        )
      )
        reject(Error('Another till changed this queue.'));
      else reject(Error(response.error.message));
    });
    port.postMessage({ id, method, input });
  });
}
async function refresh(input, message, reportRevision) {
  if (busy || !port) return;
  busy = true;
  get('message').textContent = input ? 'Checking the branch revision…' : 'Reading branch records…';
  document.querySelectorAll('button').forEach((b) => (b.disabled = true));
  try {
    let report;
    if (linked && input?.operation) {
      const result = await request('connector', input);
      if (input.operation === 'practice.export') {
        message =
          result.status === 'posted'
            ? 'Posted to the practice company through the local connector.'
            : 'Receipt unconfirmed. Reconcile receipts before retrying.';
      } else {
        report = result;
      }
    } else if (input) {
      const result = await request('command', input);
      if (result.needsApproval)
        message =
          'The simulator confirmed it did not accept this export. Review and approve it again.';
      else if (result.unresolved)
        message =
          'No matching receipt yet. Keep this export on hold until the outcome is confirmed.';
      else if (result.conflict)
        message = 'Receipt details conflict. Check the practice records before continuing.';
    }
    const { namespace, capabilities } = await request('bootstrap');
    if (report) {
      if (namespace.busy || !namespace.state.company || namespace.revision !== reportRevision)
        throw Error('The branch changed during reconciliation.');
      const statuses = new Map(report.map((row) => [row.jobId, row.status]));
      const issues = report
        .filter((row) => row.status !== 'matched')
        .map((row) => row.jobId + ' · ' + row.status);
      for (const job of namespace.state.jobs) {
        if (!job.jobId.startsWith(namespace.state.company?.id + ':')) continue;
        if (job.status === 'posted' && !statuses.has(job.jobId))
          issues.push(job.jobId + ' · missing from connector');
        if (job.status === 'queued' && statuses.get(job.jobId) === 'matched')
          issues.push(job.jobId + ' · awaiting local confirmation');
      }
      message = issues.length
        ? 'Check these practice receipts: ' + issues.join(', ')
        : report.length === 0
          ? 'No practice receipts to reconcile.'
          : report.length === 1
            ? '1 practice receipt matched.'
            : report.length + ' practice receipts matched.';
    }
    render(namespace, capabilities.permissions);
    get('message').textContent = namespace.busy
      ? 'Another operation is in progress. Refresh shortly.'
      : message || '';
  } catch (error) {
    get('message').textContent = error.message + ' Refresh to review the latest records.';
  } finally {
    busy = false;
    get('refresh').disabled = false;
  }
}
function render({ state, revision, busy: locked }, rights) {
  const manage = rights.includes('manage'),
    write = rights.includes('write');
  const company = state.company;
  const companyBox = get('company');
  companyBox.replaceChildren();
  get('ledger').hidden = !company;
  const info = node('div', '');
  info.append(node('strong', company ? company.id : 'Demo company disconnected'));
  companyBox.append(info);
  function action(target, label, command, message, primary = false) {
    if (locked) return;
    const button = node('button', label);
    button.className = primary ? 'primary' : '';
    button.onclick = () =>
      refresh(
        {
          expectedRevision: revision,
          requestKey: Array.from(crypto.getRandomValues(new Uint32Array(4)), (v) =>
            v.toString(16).padStart(8, '0')
          ).join(''),
          command: { company: company?.id, ...command },
        },
        message
      );
    target.append(button);
  }
  if (!company) {
    info.append(
      node(
        'p',
        manage
          ? 'Connect demo-company using demo-item and demo-account.'
          : 'A manager can connect the practice company.'
      )
    );
    if (manage)
      action(
        companyBox,
        'Connect demo company',
        {
          type: 'connect',
          company: 'demo-company',
          item: 'demo-item',
          account: 'demo-account',
          consent: true,
        },
        'Practice company connected.',
        true
      );
    return;
  }
  info.append(node('p', 'Item · ' + company.item + '   /   Deposit account · ' + company.account));
  if (manage)
    action(
      companyBox,
      'Disconnect',
      { type: 'disconnect' },
      'Disconnected. The queue is preserved.'
    );
  if (linked && manage && !locked) {
    const reconcile = node('button', 'Reconcile receipts');
    reconcile.onclick = () => refresh({ operation: 'practice.reconcile', payload: {} }, null, revision);
    companyBox.append(reconcile);
  }
  const prefix = company.id + ':';
  const jobs = state.jobs.filter((j) => j.jobId.startsWith(prefix));
  const posted = jobs.filter((j) => j.status === 'posted');
  const total = (kind) =>
    posted.filter((j) => j.document.kind === kind).reduce((n, j) => n + j.document.amountMinor, 0);
  const sales = total('SalesReceipt'),
    refunds = total('RefundReceipt');
  get('totals').replaceChildren();
  for (const [label, value] of [
    ['Posted sales', usd(sales)],
    ['Posted refunds', usd(refunds)],
    ['Net posted', usd(sales - refunds)],
    ['Pending', String(jobs.length - posted.length)],
  ]) {
    const box = node('div', label);
    box.append(node('strong', value));
    get('totals').append(box);
  }
  get('new').replaceChildren();
  const preview = { type: 'preview', settled: true, currency: 'USD' };
  if (write)
    action(
      get('new'),
      'Preview paid sale · $25.00',
      { ...preview, eventId: 'demo-sale-' + (jobs.length + 1), kind: 'sale', cents: 2500 },
      'Review the amount and mapping before approval.',
      true
    );
  get('rows').replaceChildren();
  if (!jobs.length) get('rows').append(node('p', 'No receipts in this practice company.'));
  const refundsBySale = new Map();
  for (const job of jobs) {
    if (!job.document.saleId) continue;
    const group = refundsBySale.get(job.document.saleId) || { reserved: 0, pending: false };
    group.reserved += job.document.amountMinor;
    if (job.status !== 'posted') group.pending = true;
    refundsBySale.set(job.document.saleId, group);
  }
  for (const job of jobs.reverse()) {
    const doc = job.document;
    const eventId = job.jobId.slice(prefix.length);
    const card = node('article', ''),
      detail = node('div', ''),
      buttons = node('div', '');
    buttons.className = 'actions';
    detail.append(
      node(
        'strong',
        (doc.kind === 'SalesReceipt' ? 'Paid sale' : 'Refund') +
          ' · ' +
          usd(doc.amountMinor) +
          ' · ' +
          statuses[job.status]
      ),
      node('p', eventId + (doc.saleId ? ' for ' + doc.saleId.slice(prefix.length) : '')),
      node('p', doc.item + ' → ' + doc.account)
    );
    if (manage && job.status === 'preview')
      action(
        buttons,
        'Approve export',
        { type: 'approve', confirmed: true, eventId },
        'Approved. The receipt is queued.',
        true
      );
    const flush = { type: 'flush', eventId, online: true };
    if (linked && manage && !locked && ['queued', 'uncertain'].includes(job.status)) {
      const send = node('button', 'Export through connector');
      send.className = 'primary';
      send.onclick = () => refresh({ operation: 'practice.export', payload: { eventId } });
      buttons.append(send);
    }
    if (!linked && manage && job.status === 'queued') {
      action(
        buttons,
        'Simulate offline',
        { ...flush, online: false },
        'Offline. The receipt remains queued.'
      );
      action(
        buttons,
        'Simulate lost reply',
        { ...flush, simulateLostReply: true },
        'Response lost. Reconcile before retrying.'
      );
      action(
        buttons,
        'Simulate timeout before posting',
        { ...flush, simulateBeforeWrite: true },
        'No reply. Reconcile before retrying.'
      );
      action(buttons, 'Post to simulator', flush, 'Posted to the practice company.', true);
    }
    if (!linked && manage && job.status === 'uncertain')
      action(
        buttons,
        'Reconcile',
        flush,
        'Matched the existing receipt. No duplicate posted.',
        true
      );
    const related = refundsBySale.get(job.jobId);
    const remaining = doc.amountMinor - (related?.reserved || 0);
    if (job.status === 'posted' && doc.kind === 'SalesReceipt')
      detail.append(node('p', 'Available to refund · ' + usd(remaining)));
    if (
      write &&
      job.status === 'posted' &&
      doc.kind === 'SalesReceipt' &&
      remaining >= 500 &&
      !related?.pending
    )
      action(
        buttons,
        'Preview refund · $5.00',
        {
          ...preview,
          kind: 'refund',
          saleId: eventId,
          eventId: 'demo-refund-' + (jobs.length + 1),
          cents: 500,
        },
        'Review the refund against its original sale.'
      );
    card.append(detail, buttons);
    get('rows').append(card);
  }
}
get('refresh').onclick = () => refresh();
window.addEventListener('message', (event) => {
  if (
    port ||
    event.source !== parent ||
    event.data?.type !== 'posnic-extension-connect' ||
    !event.ports[0]
  )
    return;
  port = event.ports[0];
  port.onmessage = ({ data }) => {
    const finish = pending.get(data.id);
    pending.delete(data.id);
    if (finish) finish(data);
  };
  refresh();
});
