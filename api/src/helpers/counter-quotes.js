'use strict';

const moment = require('moment-timezone');
const QuoteRepository = require('../repositories/quote.repository');

// Counter reads only. The quote ledger is local to the issuing installation.
// Never forward a raw document, contact details, markup costs or edit capabilities.
function access(branch, buyers) {
  const zone = branch.time_zone || process.env.DEFAULT_TIMEZONE;
  return { buyers, zone: zone && moment.tz.zone(zone) ? zone : 'UTC' };
}

function boundary(value, zone, end) {
  if (typeof value !== 'string') return null;
  const date = moment.tz(value, 'YYYY-MM-DD', true, zone);
  if (!date.isValid() || date.format('YYYY-MM-DD') !== value) return null;
  return (end ? date.endOf('day') : date).toISOString();
}

function present(doc, options, today, detail) {
  const valid = doc.valid_until && moment.utc(doc.valid_until).format('YYYY-MM-DD');
  const row = {
    id: String(doc._id),
    number: doc.quote_id,
    status: doc.status,
    created: doc.created_date,
    valid,
    elapsed: !!valid && valid < today,
    total: doc.total,
    ...(options.buyers ? { buyer: doc.customer_name || null } : {}),
  };
  if (!detail) return row;
  return {
    ...row,
    subtotal: doc.subtotal,
    discount: doc.discount?.computed,
    tax: doc.tax_total,
    charges: (doc.charges || []).map((c) => ({
      name: c.name,
      amount: c.sign === -1 ? -c.computed : c.computed,
    })),
    items: doc.items.map((line) => ({
      name: line.item_name,
      qty: line.qty,
      price: line.unit_price,
      total: line.line_total,
      discount: line.discount?.computed,
      tax: line.tax_amount,
      taxType: line.tax_type,
    })),
  };
}

async function read(query, res, scope, options) {
  res.set('Cache-Control', 'no-store');
  if (!options) return res.sendStatus(403);
  const { expectedBranch, expectedUser, id, search = '', page = '1', status = '', sort = 'recent' } = query;
  if (expectedBranch !== String(scope.branchId) || expectedUser !== String(scope.userId))
    return res.sendStatus(409);
  const from = query.from === undefined ? undefined : boundary(query.from, options.zone, false);
  const to = query.to === undefined ? undefined : boundary(query.to, options.zone, true);
  if (
    (id !== undefined && (typeof id !== 'string' || !/^[a-f0-9]{24}$/.test(id))) ||
    typeof search !== 'string' || search.length > 80 ||
    typeof page !== 'string' || !/^[1-9]\d{0,5}$/.test(page) ||
    !['', 'open', 'draft', 'sent', 'accepted', 'declined', 'invoiced', 'converted', 'cancelled'].includes(status) ||
    !['recent', 'valid_asc', 'valid_desc', 'total_asc', 'total_desc'].includes(sort) ||
    from === null || to === null || (from && to && from > to)
  ) return res.sendStatus(400);

  // Detail uses the list filters too, including demo-data visibility.
  const result = await new QuoteRepository().listQuotes(
    id ? { quoteId: id, limit: 1 } : {
      page: Number(page), limit: 10, search, status, from, to,
      sort: sort === 'recent' ? 'counter_recent' : sort,
      field: options.buyers ? undefined : 'quote_id',
    },
    scope
  );
  if (!result.status) return res.sendStatus(503);
  const today = moment.tz(options.zone).format('YYYY-MM-DD');
  if (id) {
    if (!result.data.length) return res.sendStatus(404);
    return res.json(present(result.data[0], options, today, true));
  }
  return res.json({
    rows: result.data.map((doc) => present(doc, options, today, false)),
    meta: result.meta,
  });
}

module.exports = { access, read };
