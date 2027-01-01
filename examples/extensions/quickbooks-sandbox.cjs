'use strict';
// Supervisor only. The signed package never receives an OAuth credential.
// Use a dedicated sandbox journal and the reviewed synthetic event feed.
const { receiptId } = require('./quickbooks-practice.cjs');
const { practiceOutbox } = require('./accounting-practice-outbox.cjs');

function sandboxOutbox({ db, shop, company, realmId, readEvent, authorization, checkAccess, fetcher = fetch }) {
  if (db?.databaseName !== 'quickbooks_sandbox' || typeof realmId !== 'string' || !/^[1-9][0-9]{0,29}$/.test(realmId) ||
      typeof authorization !== 'function' || typeof checkAccess !== 'function' || typeof readEvent !== 'function')
    throw Error('Sandbox configuration required');
  const base = 'https://sandbox-quickbooks.api.intuit.com/v3/company/' + realmId + '/';
  function current() {
    const grant = authorization();
    if (grant?.environment !== 'sandbox' || grant.realmId !== realmId ||
        grant.shop !== shop || grant.company !== company ||
        !Number.isSafeInteger(grant.expiresAt) || grant.expiresAt <= Date.now() ||
        typeof grant.accessToken !== 'string' || !/^[A-Za-z0-9._~+/=-]{1,8192}$/.test(grant.accessToken))
      throw Error('Reconnect the approved sandbox company');
    return grant.accessToken;
  }
  // Only this supervisor can identify a denial before calling the transport.
  // Provider replies, errors and timeouts cannot supply this identity.
  const notSent = new Error('Sandbox authorization denied before dispatch');
  async function exchange(request, write, confirmDispatch) {
    if (!['SalesReceipt', 'RefundReceipt'].includes(request.entity) ||
        request.company !== company || !/^PN-[a-f0-9]{18}$/.test(request.body.DocNumber) ||
        !/^posnic-[a-f0-9]{40}$/.test(request.requestId))
      throw Error('Check the sandbox journal');
    const url = new URL(write ? request.entity.toLowerCase() : 'query', base);
    if (write) url.searchParams.set('requestid', request.requestId);
    else url.searchParams.set('query',
      "SELECT * FROM " + request.entity + " WHERE DocNumber = '" + request.body.DocNumber + "' MAXRESULTS 2");
    let token;
    try {
      if ((await checkAccess()) !== true)
        throw Error('Sandbox access unavailable');
      if (write) {
        await confirmDispatch();
        // Settlement, till and reservation reads can wait after authorization.
        // Recheck the live export grant before obtaining the dispatch token.
        if ((await checkAccess()) !== true) throw notSent;
      }
      token = current();
    } catch (error) {
      if (write) throw notSent;
      throw error;
    }
    try {
      const response = await fetcher(url.href, {
        method: write ? 'POST' : 'GET',
        headers: { Accept: 'application/json', Authorization: 'Bearer ' + token,
          ...(write && { 'Content-Type': 'application/json' }) },
        ...(write && { body: JSON.stringify(request.body) }),
        signal: AbortSignal.timeout(15000), redirect: 'error',
      });
      if (response.status !== 200 || response.redirected || !response.body) {
        await response.body?.cancel();
        throw Error();
      }
      let size = 0;
      const chunks = [];
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > 1024 * 1024) throw Error();
        chunks.push(chunk);
      }
      const result = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (!result || result.Fault || current() !== token) throw Error();
      return result;
    } catch {
      // Neither provider responses nor transport errors belong in the till log.
      throw Error(write ? 'Sandbox write uncertain' : 'Sandbox query unavailable');
    }
  }
  async function lookup(job) {
    const { request } = job;
    const response = await exchange(request, false);
    const query = response.QueryResponse;
    if (!query || typeof query !== 'object' || Array.isArray(query) ||
        Object.keys(query).some(k => ![request.entity, 'startPosition', 'maxResults', 'totalCount'].includes(k)))
      throw Error('Invalid sandbox query response');
    const rows = Object.hasOwn(query, request.entity) ? query[request.entity] : [];
    if (!Array.isArray(rows) || rows.length > 2 ||
        (query.startPosition !== undefined && query.startPosition !== 1) ||
        (query.totalCount !== undefined && query.totalCount !== rows.length) ||
        (query.maxResults !== undefined && query.maxResults !== rows.length))
      throw Error('Invalid sandbox receipt count');
    return rows.map(row => ({ jobId: job.jobId, provider: { company, response: { [request.entity]: row } } }));
  }
  async function create(request, confirmDispatch) {
    return receiptId(request, { company, response: await exchange(request, true, confirmDispatch) });
  }
  const outbox = practiceOutbox(db, shop, company, readEvent, { realmId, lookup, create, notSent });
  return {
    ...outbox,
    async connect(mapping) {
      current();
      return outbox.connect(mapping);
    },
  };
}
module.exports = { sandboxOutbox };
