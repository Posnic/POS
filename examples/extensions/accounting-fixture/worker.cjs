'use strict';
// Local provider simulator. No actor credentials, real sale reads or external writes.
const check = (condition) => {
  if (!condition) throw Error('Invalid fixture or transition');
};
// The simulator can confirm non-acceptance independently of a receipt lookup.
// A missing search result by itself never proves that a retry is safe.
function lookup(state, job) {
  const matches = state.receipts.filter((r) => r.jobId === job.jobId);
  if (!matches.length) return 'missing';
  const doc = matches[0].document;
  return matches.length === 1 &&
    ['kind', 'amountMinor', 'currency', 'item', 'account', 'saleId'].every(
      (key) => doc?.[key] === job.document[key]
    )
    ? 'matched'
    : 'conflict';
}
function plan({ state, command: c }) {
  const done = (result) => ({ state, effects: [], result });
  const label = (x) => typeof x === 'string' && /^demo-[a-zA-Z0-9-]{1,35}$/.test(x);
  if (c.type === 'disconnect') {
    state.company = null;
    return done({ connected: false });
  }
  if (c.type === 'connect') {
    check(c.consent === true && label(c.company) && label(c.item) && label(c.account));
    state.company = { id: c.company, item: c.item, account: c.account };
    return done({ connected: true });
  }
  check(state.company && state.company.id === c.company && label(c.eventId));
  const jobId = c.company + ':' + c.eventId;
  const prior = state.jobs.find((j) => j.jobId === jobId);
  if (c.type === 'preview') {
    check(
      c.settled === true &&
        ['sale', 'refund'].includes(c.kind) &&
        Number.isSafeInteger(c.cents) &&
        c.cents > 0 &&
        c.cents <= 100000000 &&
        c.currency === 'USD'
    );
    const document = {
      kind: c.kind === 'sale' ? 'SalesReceipt' : 'RefundReceipt',
      amountMinor: c.cents,
      currency: c.currency,
      item: state.company.item,
      account: state.company.account,
    };
    if (c.kind === 'refund') {
      check(label(c.saleId));
      const saleId = c.company + ':' + c.saleId;
      const original = state.receipts.find(
        (r) => r.jobId === saleId && r.document.kind === 'SalesReceipt'
      );
      const linked = state.jobs.filter((j) => j.jobId !== jobId && j.document.saleId === saleId);
      const reserved = linked.reduce((n, j) => n + j.document.amountMinor, 0);
      const sale = state.jobs.find((j) => j.jobId === saleId);
      check(
        original &&
          sale?.status === 'posted' &&
          lookup(state, sale) === 'matched' &&
          (prior || linked.every((j) => j.status === 'posted' && lookup(state, j) === 'matched')) &&
          original.document.item === document.item &&
          original.document.account === document.account &&
          reserved + c.cents <= original.document.amountMinor
      );
      document.saleId = saleId;
    }
    if (prior) check(JSON.stringify(prior.document) === JSON.stringify(document));
    else state.jobs.push({ jobId, document, status: 'preview' });
    return done({ jobId, duplicate: !!prior });
  }
  check(
    prior &&
      prior.document.item === state.company.item &&
      prior.document.account === state.company.account
  );
  if (prior.document.saleId) {
    const original = state.jobs.find((j) => j.jobId === prior.document.saleId);
    check(original?.status === 'posted' && lookup(state, original) === 'matched');
  }
  if (c.type === 'approve') {
    check(prior.status === 'preview' && c.confirmed === true && lookup(state, prior) === 'missing');
    prior.status = 'queued';
    return done({ jobId, queued: true });
  }
  check(c.type === 'flush' && prior.status !== 'preview');
  if (c.online !== true) return done({ jobId, offline: true });
  const receipt = lookup(state, prior);
  if (receipt === 'conflict') {
    delete prior.providerOutcome;
    prior.status = 'uncertain';
    return done({ jobId, conflict: true });
  }
  if (receipt === 'missing') {
    if (prior.status === 'uncertain') {
      if (prior.providerOutcome !== 'not-accepted') return done({ jobId, unresolved: true });
      delete prior.providerOutcome;
      prior.status = 'preview';
      return done({ jobId, needsApproval: true });
    }
    check(prior.status === 'queued');
    if (c.simulateBeforeWrite === true) {
      check(c.simulateLostReply !== true);
      prior.providerOutcome = 'not-accepted';
      prior.status = 'uncertain';
      return done({ jobId, uncertain: true });
    }
    state.receipts.push({ jobId, document: prior.document });
    if (c.simulateLostReply === true) {
      prior.status = 'uncertain';
      return done({ jobId, uncertain: true });
    }
  }
  prior.status = 'posted';
  return done({ jobId, posted: true, reconciled: receipt === 'matched' });
}
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (s) => (input += s));
process.stdin.on('end', () => {
  try {
    const { method, payload } = JSON.parse(input);
    check(['plan', 'finalize'].includes(method));
    process.stdout.write(
      JSON.stringify({ ok: true, result: method === 'plan' ? plan(payload) : payload.state })
    );
  } catch {
    process.stdout.write(
      JSON.stringify({
        ok: false,
        error: {
          code: 'fixture_invalid',
          message: 'Check the demo company, mapping, status and amount.',
        },
      })
    );
  }
});
