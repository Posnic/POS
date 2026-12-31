'use strict';

const moment = require('moment-timezone');
const QuoteRepository = require('../repositories/quote.repository');

const { ObjectId } = require('mongodb');
const fingerprint = require('../utils/order-request-fingerprint');
const math = require('../services/document-math');

// Each document ledger is local to the issuing installation.
// Never forward a raw document, contact details, markup costs or edit capabilities.
function access(branch, buyers) {
  const zone = branch.time_zone || process.env.DEFAULT_TIMEZONE;
  const { currencyCode, currencyDigits } = require('../utils/currency').counterPolicy(branch);
  return {
    buyers,
    currencyCode,
    digits: currencyDigits,
    zone: zone && moment.tz.zone(zone) ? zone : 'UTC',
  };
}

function boundary(value, zone, end) {
  if (typeof value !== 'string') return null;
  const date = moment.tz(value, 'YYYY-MM-DD', true, zone);
  if (!date.isValid() || date.format('YYYY-MM-DD') !== value) return null;
  return (end ? date.endOf('day') : date).toISOString();
}

// Unpaid counter invoices need a named account. Never assign a walk-in
// document to whichever customer happens to be the default at issue time.
function reviewable(doc, access) {
  return (
    access.write &&
    access.buyers &&
    doc.status === 'draft' &&
    !doc.issue_pending &&
    !doc.sale_id &&
    doc.counter_revision &&
    doc.customer_id &&
    doc.customer_name?.trim() &&
    doc.updated_date instanceof Date &&
    Number.isFinite(doc.updated_date.getTime()) &&
    doc.currencyCode === access.currencyCode &&
    doc.currencyDigits === access.digits &&
    (!doc.counter_seller || access.showSeller) &&
    Number.isFinite(doc.total) &&
    doc.total > 0 &&
    doc.items?.length &&
    doc.items.length <= 100 &&
    doc.items.every(
      (line) =>
        line.item_id && line.kind !== 'custom' && Number.isSafeInteger(line.qty) && line.qty > 0
    )
  );
}

function present(doc, options, today, detail, invoices) {
  const valid = doc.valid_until && moment.utc(doc.valid_until).format('YYYY-MM-DD');
  const row = {
    id: String(doc._id),
    number: invoices ? doc.invoice_id : doc.quote_id,
    status: invoices && doc.issue_pending ? 'pending' : doc.status,
    created: doc.created_date,
    ...(!invoices ? { valid, elapsed: !!valid && valid < today } : {}),
    ...require('./receipt-currency')(doc),
    total: doc.total,
    ...(options.buyers ? { buyer: doc.customer_name || null } : {}),
  };
  // Drafts can store the entire document total as a provisional balance.
  if (invoices && ['unpaid', 'partial', 'paid'].includes(doc.status)) {
    row.paid = doc.paid_amount;
    row.balance = doc.balance;
    row.overdue = doc.is_overdue;
    row.due = doc.due_date && moment.utc(doc.due_date).format('YYYY-MM-DD');
    row.saleTotal = doc.sale_total;
    if (row.balance > 0 && row.due === today) row.dueToday = true;
  }
  if (!detail) return row;
  const units = Array.isArray(doc.counter_units)
    ? new Map(
        doc.counter_units
          .filter((entry) => typeof entry?.unit === 'string')
          .map((entry) => [entry.item_id, entry.unit])
      )
    : null;
  return {
    ...row,
    ...(!invoices && require('../services/quote-review').available(doc, options)
      ? { saleRevision: require('../services/quote-review').revision(doc, options.zone) }
      : {}),
    ...(!invoices &&
    options.convert &&
    options.buyers &&
    ['open', 'draft', 'sent', 'accepted'].includes(doc.status) &&
    !require('../services/quote-review').matchesCurrency(doc, {
      currencyCode: options.currencyCode,
      currencyDigits: options.digits,
    })
      ? { currencyReview: true }
      : {}),
    ...(doc.counter_discount_note ? { discountNote: doc.counter_discount_note } : {}),
    ...(invoices && options.write && doc.issue_pending ? { checkIssue: true } : {}),
    ...(invoices && reviewable(doc, options)
      ? {
          issueReview: doc.updated_date.toISOString(),
          due: doc.due_date && moment.utc(doc.due_date).format('YYYY-MM-DD'),
        }
      : {}),
    ...(invoices && options.showSeller && doc.counter_seller
      ? { seller: doc.counter_seller.name }
      : {}),
    subtotal: doc.subtotal,
    discount: doc.discount?.computed,
    tax: doc.tax_total,
    charges: (doc.charges || []).map((c) => ({
      name: c.name,
      amount: c.sign === -1 ? -c.computed : c.computed,
      ...(c.source === 'rounding' ? { rounding: true } : {}),
    })),
    items: doc.items.map((line) => ({
      name: line.item_name,
      ...(units?.has(String(line.item_id)) ? { unit: units.get(String(line.item_id)) } : {}),
      qty: line.qty,
      price: line.unit_price,
      total: line.line_total,
      discount: line.discount?.computed,
      tax: line.tax_amount,
      taxType: line.tax_type,
    })),
  };
}

// Only return fields already visible on the till. A preview is not a share
// link, a payment proposal or an authorization to change a document.
function previewOf(detail, doc, scope, invoices) {
  const snapshot = {};
  for (const key of [
    'id',
    'number',
    'status',
    'created',
    'valid',
    'due',
    'buyer',
    'subtotal',
    'discount',
    'charges',
    'tax',
    'total',
    'paid',
    'balance',
    'items',
    'currencyCode',
    'currencyDigits',
    'currencySymbol',
  ]) {
    if (detail[key] != null) snapshot[key] = detail[key];
  }
  snapshot.previewRevision = fingerprint({
    branch: String(scope.branchId),
    user: String(scope.userId),
    shop: String(scope.licenseId),
    invoices,
    // Serialize dates before canonicalization, which handles plain objects.
    snapshot: JSON.parse(JSON.stringify(snapshot)),
    updated: doc.updated_date && String(new Date(doc.updated_date).getTime()),
  });
  return snapshot;
}

async function read(query, res, scope, options, invoices = false, canPreview = false) {
  res.set('Cache-Control', 'no-store');
  if (!options) return res.sendStatus(403);
  const {
    expectedBranch,
    expectedUser,
    id,
    search = '',
    page = '1',
    status = '',
    sort = 'recent',
  } = query;
  if (expectedBranch !== String(scope.branchId) || expectedUser !== String(scope.userId))
    return res.sendStatus(409);
  const requested = Object.hasOwn(query, 'previewRevision');
  const eligible = canPreview === true && options.buyers === true;
  if (requested && !eligible) return res.sendStatus(403);
  if (
    requested &&
    (!id ||
      typeof query.previewRevision !== 'string' ||
      !/^[a-f0-9]{64}$/.test(query.previewRevision))
  )
    return res.sendStatus(400);
  const InvoiceRepository = invoices && require('../repositories/invoice.repository');
  const statuses = invoices
    ? ['', ...InvoiceRepository.STATUSES, 'owed', 'due_today', 'overdue']
    : ['', 'open', 'draft', 'sent', 'accepted', 'declined', 'invoiced', 'converted', 'cancelled'];
  const sorts = invoices
    ? ['recent', 'due_asc', 'due_desc']
    : ['recent', 'valid_asc', 'valid_desc', 'total_asc', 'total_desc'];
  const from = query.from === undefined ? undefined : boundary(query.from, options.zone, false);
  const to = query.to === undefined ? undefined : boundary(query.to, options.zone, true);
  if (
    (id !== undefined && (typeof id !== 'string' || !/^[a-f0-9]{24}$/.test(id))) ||
    typeof search !== 'string' ||
    search.length > 80 ||
    typeof page !== 'string' ||
    !/^[1-9]\d{0,5}$/.test(page) ||
    !statuses.includes(status) ||
    !sorts.includes(sort) ||
    from === null ||
    to === null ||
    (from && to && from > to)
  )
    return res.sendStatus(400);

  // Detail uses the list filters too, including demo-data visibility.
  const params = id
    ? { [invoices ? 'invoiceId' : 'quoteId']: id, limit: 1 }
    : {
        page: Number(page),
        limit: 10,
        search,
        status,
        from,
        to,
        sort: sort === 'recent' ? 'counter_recent' : sort,
        field: options.buyers ? undefined : invoices ? 'invoice_id' : 'quote_id',
      };
  const result = invoices
    ? await new InvoiceRepository().listInvoices(params, scope)
    : await new QuoteRepository().listQuotes(params, scope);
  if (!result.status) return res.sendStatus(503);
  const today = invoices ? result.businessDate : moment.tz(options.zone).format('YYYY-MM-DD');
  if (id) {
    if (!result.data.length) return res.sendStatus(404);
    const doc = result.data[0];
    // An incomplete historical invoice cannot back a preview or a new collection.
    // Preserve the original register's status check without guessing any lines.
    const payments = invoices && require('./counter-invoice-payments');
    const incomplete = invoices && !payments.hasDocumentRows(doc);
    const detail = incomplete
      ? { ...present(doc, options, today, false, invoices), items: [] }
      : present(doc, options, today, true, invoices);
    if (invoices) {
      const review = await payments.review(doc, options, scope);
      Object.assign(detail, review);
      if (!review && (await payments.pendingIds([doc], scope)).has(String(doc._id)))
        detail.check = { blocked: true };
    }
    if (incomplete && !detail.check) return res.sendStatus(409);
    if (eligible && !doc.issue_pending && !detail.check) {
      const snapshot = previewOf(detail, doc, scope, invoices);
      if (requested) {
        if (query.previewRevision !== snapshot.previewRevision) return res.sendStatus(409);
        return res.json(snapshot);
      }
      detail.previewRevision = snapshot.previewRevision;
    } else if (requested) return res.sendStatus(409);
    return res.json(detail);
  }
  const pending =
    invoices && (await require('./counter-invoice-payments').pendingIds(result.data, scope));
  return res.json({
    rows: result.data.map((doc) => {
      const row = present(doc, options, today, false, invoices);
      if (pending && pending.has(row.id)) {
        row.status = 'collecting';
        delete row.overdue;
        delete row.dueToday;
      }
      return row;
    }),
    meta: result.meta,
  });
}

function documentItems(pricing, inputs) {
  const items = pricing.items.map((line) => ({
    item_id: line.itemId,
    item_name: line.name,
    qty: line.quantity,
    unit_price: line.unitPrice,
    tax_value: line.taxRate,
    tax_type: line.taxType,
    discount:
      line.discountPercent > 0
        ? { type: 'percent', value: line.discountPercent }
        : { type: 'amount', value: math.round2((line.discountAmount || 0) * line.quantity) },
  }));
  const { lines } = math.normalizeLines(items);
  if (
    !lines ||
    lines.length !== items.length ||
    lines.some(
      (line, i) =>
        !line.item_id ||
        String(line.item_id) !== inputs[i].item_id ||
        line.line_total !== pricing.items[i].total ||
        line.tax_amount !== (pricing.items[i].taxAmount || 0)
    )
  )
    return null;
  return { items, lines };
}

function buyerSnapshot(buyer) {
  return {
    customer_name: buyer?.name || '',
    customer_phone: buyer?.phone || '',
    customer_email: buyer?.email || '',
    customer_address: buyer?.address || '',
    customer_gstin: buyer?.gst_number || buyer?.gstin || '',
  };
}

// A quote is a document, never a held sale. Use only the authorized price
// decision, and decline a lossy conversion before clearing the operator's cart.
function prepare(pricing, buyer, inputs, policy, draft, seller, captureUnits = false) {
  if (policy?.needsApproval) return { issue: 'approval' };
  if (draft.create_customer_on_save) return { issue: 'customer' };
  if (draft.redeem_points !== undefined || draft.coupon_code || draft.tip_amount)
    return { issue: 'sale' };
  if (inputs.some((line) => line.item_unit)) return { issue: 'unit' };
  if (draft.charges?.some((charge) => charge.taxed)) return { issue: 'tax' };
  const converted = documentItems(pricing, inputs);
  if (!converted) return { issue: 'amount' };
  const { items, lines } = converted;
  const header = pricing.header;
  const discount = { type: 'amount', value: header.salesExtraDiscount || 0 };
  const charges = (draft.charges || []).map(({ name, amount }) => ({
    name,
    type: 'amount',
    value: Math.abs(amount),
    sign: amount < 0 ? -1 : 1,
  }));
  const rounding = header.roundOffForDoc || 0;
  if (rounding)
    charges.push({
      name: 'Rounding',
      type: 'amount',
      value: Math.abs(rounding),
      sign: Math.sign(rounding),
    });
  const money = math.computeTotals({ lines, discount, charges: math.normalizeCharges(charges) });
  if (
    money.total !== header.salesTotalForDoc ||
    money.charges.length !== charges.length ||
    money.tax_total !== math.round2(pricing.tax || 0)
  )
    return { issue: 'amount' };
  const reason =
    typeof draft.discount_description === 'string' ? draft.discount_description.trim() : '';
  if (reason && !money.discount?.computed && !lines.some((line) => line.discount?.computed))
    return { issue: 'amount' };
  const data = {
    items,
    charges,
    discount,
    ...(reason ? { counter_discount_note: reason } : {}),
    customer_id: draft.customer_id,
    ...buyerSnapshot(buyer),
    ...(seller ? { counter_seller: seller } : {}),
    ...(captureUnits
      ? {
          counter_units: pricing.items.map((line) => ({
            item_id: String(line.itemId),
            unit: line.unit,
          })),
        }
      : {}),
  };
  return { data, lines, revision: fingerprint(data), total: money.total, rounding };
}

// A request key belongs to exactly one cashier, outlet and reviewed cart.
// Do not accept document ids, prices or customer details from the browser.
function identity(scope, key, invoice = false) {
  if (typeof key !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(key))
    return null;
  return new ObjectId(
    fingerprint({
      type: invoice ? 'cart-invoice' : 'cart-quotation',
      shop: String(scope.licenseId),
      branch: String(scope.branchId),
      cashier: String(scope.userId),
      key,
    }).slice(0, 24)
  );
}

async function existing(db, scope, id, invoice = false) {
  return db.collection(invoice ? 'invoices' : 'quotes').findOne(
    {
      _id: id,
      branch_id: new ObjectId(scope.branchId),
      license: new ObjectId(scope.licenseId),
    },
    {
      projection: {
        [invoice ? 'invoice_id' : 'quote_id']: 1,
        counter_revision: 1,
        counter_removed: 1,
      },
    }
  );
}

async function save(db, scope, id, proposal, res, invoice = false) {
  const number = invoice ? 'invoice_id' : 'quote_id';
  const request = { id, revision: proposal.revision };
  const result = invoice
    ? await new (require('../repositories/invoice.repository'))().upsertInvoice(proposal.data, '', {
        ...scope,
        counterInvoice: { ...request, rounding: proposal.rounding },
      })
    : await new QuoteRepository().upsertQuote(proposal.data, '', {
        ...scope,
        counterQuote: { ...request, rounding: proposal.rounding },
      });
  if (result.status) return res.json({ id: result.data.id, number: result.data[number] });
  // A concurrent retry can lose the insert race but observe its own document.
  const prior = await existing(db, scope, id, invoice);
  if (!prior) return res.sendStatus(503);
  if (prior.counter_removed) return res.sendStatus(410);
  if (prior.counter_revision !== proposal.revision) return res.sendStatus(409);
  return res.json({ id: String(prior._id), number: prior[number] });
}

// Rebuild the counter decision from the scoped draft. Never take a buyer,
// item, discount, seller, or amount to post from a confirmation request.
async function issue({ db, scope, access, price, filter, input, res }) {
  const refuse = (code = 'REVIEW') => res.status(409).json({ code });
  const InvoiceRepository = require('../repositories/invoice.repository');
  const found = await new InvoiceRepository().getInvoice(input.id, scope);
  const doc = found.data;
  if (
    !found.status ||
    !doc ||
    !reviewable(doc, access) ||
    input.reviewedAt !== doc.updated_date.toISOString() ||
    input.reviewedTotal !== doc.total
  )
    return refuse();

  const booking = require('../services/invoice-booking');
  const items = doc.items.map((line) => {
    const d = booking.discountFields(line);
    return {
      item_id: String(line.item_id),
      item_quantity: line.qty,
      sale_inline_discount_value: d.amount,
      sale_inline_discount_pervalue: d.percent,
    };
  });
  if (items.some((line) => !ObjectId.isValid(line.item_id))) return refuse();
  const ids = doc.items.map((line) => new ObjectId(String(line.item_id)));
  if (
    (await db.collection('items').countDocuments({ ...filter, _id: { $in: ids } })) !== ids.length
  )
    return refuse();
  const charges = (doc.charges || []).map((c) => ({
    name: c.name,
    amount: c.sign * c.computed,
    taxed: false,
  }));
  // Older till drafts have no source. Only accept their trailing adjustment
  // when recalculating the original reviewed invoice reproduces it exactly.
  const last = doc.charges?.at(-1);
  const generated = last?.source === 'rounding' || (!last?.source && last?.name === 'Rounding');
  const rounding = generated ? charges.pop().amount : 0;
  if (charges.length && scope.branchSettings.custom_charges_enable !== true) return refuse();
  const draft = {
    items,
    customer_id: String(doc.customer_id),
    discount_description: doc.counter_discount_note,
    extra_discount: doc.discount?.computed || 0,
    extra_discount_type: 'price',
    ...(charges.length ? { charges } : {}),
  };
  const priced = await price(draft);
  if (!priced.status && priced.data?.code === 'measurement_review') return refuse('INVOICE_UNIT');
  if (!priced.status || priced.data.discountPolicy?.needsApproval)
    return refuse('INVOICE_PERMISSION');
  if (!require('../services/quote-review').matchesUnits(doc, priced.data.items))
    return refuse('INVOICE_UNIT');
  const Customer = require('../repositories/customer.repository');
  const buyer = await new Customer().findById(draft.customer_id);
  if (!buyer) return refuse();
  const proposal = prepare(
    priced.data,
    buyer,
    items,
    priced.data.discountPolicy,
    draft,
    doc.counter_seller,
    doc.counter_units !== undefined
  );
  if (
    proposal.rounding !== rounding ||
    proposal.revision !== doc.counter_revision ||
    proposal.total !== doc.total ||
    proposal.lines.some((item, index) => {
      const line = doc.items[index];
      return (
        item.unit_price !== line.unit_price ||
        item.tax_type !== line.tax_type ||
        item.tax_value !== line.tax_value ||
        item.item_name !== line.item_name ||
        item.tax_amount !== line.tax_amount ||
        item.line_total !== line.line_total
      );
    }) ||
    proposal.data.customer_name !== doc.customer_name
  )
    return refuse('INVOICE_TOTAL');
  if (access.showSeller && !doc.counter_seller) {
    const team = require('../services/sales-team');
    const roster = await team.read(db, team.scope(scope.licenseId, scope.branchId));
    if (roster.mode === 'required') return refuse();
  }
  const result = await booking.issueInvoice(input.id, scope, {
    review: { at: input.reviewedAt, total: input.reviewedTotal, rounding },
  });
  if (!result.status) return refuse(result.code);
  return res.json({ pending: result.data.mirrored === false });
}

module.exports = { access, read, prepare, identity, existing, save, issue };
