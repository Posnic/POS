'use strict';

/*
 * Issuing an invoice = booking its sale (INVOICING_MODULE_DESIGN).
 *
 * The international model: a draft invoice is a proforma, and ISSUING it is
 * the sale - revenue recognised, stock supplied, tax point set. Nobody walks
 * to a till screen for that; the server books the sale itself, through the
 * same engine the till uses (sale.service.processSale, the PHP-parity code
 * that owns stock, tax, the ledger and every report), so an invoiced sale is
 * indistinguishable from a counter sale in the books.
 *
 * What this builds is the payload the sale screen would have built:
 *   - each catalog line at the INVOICED price, its discount and its tax;
 *   - each custom line as an instant item (the quick-sale rail), so it is
 *     counted, taxed and reported rather than parked as a side note;
 *   - each positive named charge as an instant line too, for the same
 *     reason - the sale engine stores charges beside the total, not in it;
 *   - the document discount and named deductions as the sale's extra
 *     discount;
 *   - Unpaid, so the customer's outstanding grows by exactly the invoice.
 * The sale carries source_invoice_id; the engine's own hook mirrors it back
 * (services/invoice-sync), and the sync is run once more here so the caller
 * gets the invoice's new state in the same reply.
 */

const { ObjectId } = require('mongodb');
const BaseModel = require('../models/base.model');
const { withBranchScope } = require('./branch-scope');
const dataSharing = require('./data-sharing');

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/* Per-unit amount discount, or percent, in the sale engine's own two fields.
   The engine multiplies the amount by the quantity, so a per-line amount is
   spread per unit exactly as the till's convert path does. */
function discountFields(line) {
  const d = line.discount;
  if (!d || !(Number(d.value) > 0)) return { amount: 0, percent: 0 };
  if (d.type === 'percent') return { amount: 0, percent: round2(d.value) };
  const qty = Number(line.qty) || 1;
  return { amount: round2(Number(d.value) / qty), percent: 0 };
}

function saleLine(itemId, line, extra = {}) {
  const disc = discountFields(line);
  const price = round2(line.unit_price);
  return {
    item_id: String(itemId),
    item_quantity: Number(line.qty) || 1,
    sale_inline_item_price: price,
    item_price: price,
    item_price_total: price,
    sale_inline_discount_value: disc.amount,
    sale_inline_discount_pervalue: disc.percent,
    item_discount: disc.amount,
    item_discount_percentage: disc.percent,
    tax: Number(line.tax_value) || 0,
    tax_type: line.tax_type || '',
    // The sale engine resolves the catalogue base unit when no override is supplied.
    item_name: String(line.item_name || ''),
    item_description: String(line.description || ''),
    item_status: '',
    ...extra,
  };
}

/*
 * Custom lines and positive charges become instant items - the catalog row
 * the quick-sale rail creates for "type an amount" sales. Taxed as the
 * invoice line was; never stocked.
 */
async function instantItemFor(itemRepository, spec, context, lineIndex) {
  const lineIdentity = require('node:crypto')
    .createHash('sha256')
    .update(
      JSON.stringify([
        'invoice-line',
        String(context.licenseId),
        String(context.branchId),
        String(context.invoiceBookingId),
        lineIndex,
        spec,
      ])
    )
    .digest('hex');
  const r = await itemRepository.createInstantItem(
    {
      items_name: String(spec.name || 'Item').slice(0, 200),
      items_selling_price: round2(spec.unit_price),
      items_mrp_price: round2(spec.unit_price),
      items_tax: Number(spec.tax_value) || 0,
      items_tax_type: spec.tax_type || 'inclusive',
      items_tax_name: String(spec.tax_name || ''),
      items_quantity: 0,
    },
    context,
    context.invoiceBookingId ? lineIdentity : undefined
  );
  if (!r || !r.status || !r.data || !r.data._id) {
    throw new Error((r && r.message) || 'Could not create a line item for ' + spec.name);
  }
  return String(r.data._id);
}

/*
 * The customer on the sale. The invoice's own customer wins; a walk-in
 * invoice falls back to the shop's default customer, exactly as the sale
 * screen does. The customer document supplies what the invoice did not
 * carry (state, country, GST type) so inter-state tax splits stay right.
 */
async function resolveCustomer(invoice, context) {
  const { branchId, licenseId, branchSettings } = context;
  if (!branchId || !ObjectId.isValid(String(licenseId))) return null;
  const db = await BaseModel.getDb();
  const id = invoice.customer_id || (branchSettings && branchSettings.default_customer);
  if (!id || !ObjectId.isValid(String(id))) return null;
  const customerBranch = await dataSharing.scopeBranch('customers', branchId, {
    branchId,
    licenseId,
  });
  const doc = await db.collection('customers').findOne(
    withBranchScope(
      {
        _id: new ObjectId(String(id)),
        license: new ObjectId(String(licenseId)),
        is_deleted: { $ne: true },
      },
      customerBranch
    )
  );
  if (!doc) return null;
  const pick = (own, fromDoc) => {
    const v = String(own || '').trim();
    return v || String(fromDoc || '').trim();
  };
  return {
    customer_id: String(doc._id),
    customer_name: pick(invoice.customer_name, doc.name),
    customer_phone: pick(invoice.customer_phone, doc.phone),
    customer_email: pick(invoice.customer_email, doc.email),
    customer_address: pick(invoice.customer_address, doc.address),
    customer_state: String(doc.state || '').trim(),
    customer_country: String(doc.country || '').trim(),
    customer_gst_type: String(doc.gst_type || '').trim(),
    customer_gst_number: pick(invoice.customer_gstin, doc.gst_number),
  };
}

async function buildSalePayload(invoice, context, itemRepository, beforeItems) {
  const customer = await resolveCustomer(invoice, context);
  if (!customer) {
    if (invoice.customer_id)
      throw new Error('Choose an available customer on this draft before issuing the invoice.');
    throw new Error('Add a customer to the invoice, or set a default customer in Settings');
  }

  // Credit must be available before even a custom catalogue line is created.
  if (beforeItems) await beforeItems(customer.customer_id);
  const items = [];
  for (const line of invoice.items || []) {
    if (!line || !(Number(line.qty) > 0)) continue;
    if (line.kind !== 'custom' && line.item_id && ObjectId.isValid(String(line.item_id))) {
      items.push(saleLine(line.item_id, line));
    } else {
      const id = await instantItemFor(
        itemRepository,
        {
          name: line.item_name,
          unit_price: line.unit_price,
          tax_value: line.tax_value,
          tax_type: line.tax_type,
          tax_name: line.tax_name,
        },
        context,
        items.length
      );
      items.push(saleLine(id, line, { item_status: 'instant' }));
    }
  }
  let extraDiscount =
    invoice.discount && invoice.discount.computed > 0 ? round2(invoice.discount.computed) : 0;
  for (const c of invoice.charges || []) {
    // The sale engine posts rounding on the header. Never represent it as
    // a product or inflate the discount used by returns and reports.
    if (context.invoiceRounding && c === invoice.charges.at(-1)) continue;
    if (!c || !(Number(c.computed) > 0)) continue;
    if (Number(c.sign) === -1) {
      extraDiscount = round2(extraDiscount + Number(c.computed));
      continue;
    }
    const id = await instantItemFor(
      itemRepository,
      { name: c.name, unit_price: c.computed, tax_value: 0, tax_type: 'inclusive', tax_name: '' },
      context,
      items.length
    );
    items.push(
      saleLine(
        id,
        { qty: 1, unit_price: c.computed, item_name: c.name },
        { item_status: 'instant' }
      )
    );
  }
  if (!items.length) throw new Error('This invoice has no lines to book');

  return {
    items,
    ...customer,
    sales_total: round2(invoice.total),
    sales_sub_total: round2(invoice.subtotal),
    tax: round2(invoice.tax_total),
    payment_descriptiondiscount: '',
    ...(invoice.counter_discount_note
      ? { discount_description: invoice.counter_discount_note }
      : {}),
    /* Issued, not paid: the customer owes the whole document from today. */
    unpaid: 'true',
    payment_mode: '',
    partial_check: 'false',
    partial_balance: 0,
    customer_current_balance: 0,
    wallet_check: 'false',
    sales_id: '',
    register_id: '',
    extra_discount: extraDiscount,
    extra_discount_type: 'price',
    charges: [],
    sale_method: 'Live-Order',
    sale_process: 'Add',
    sales_description: (
      'Invoice ' +
      (invoice.invoice_id || '') +
      (invoice.reference ? ' / ' + invoice.reference : '')
    ).slice(0, 200),
    source_invoice_id: String(invoice._id),
  };
}

async function existingIssue(invoiceId, bookedId, bookedNumber, context) {
  const invoiceSync = require('./invoice-sync');
  const again = await invoiceSync.syncSale(bookedId, { invoiceId: String(invoiceId), context });
  if (again.unavailable) return { status: false, data: null, message: again.message };
  return {
    status: true,
    data: {
      sale_id: String(bookedId),
      sale_number: bookedNumber,
      ...(again.data || {}),
      mirrored: again.synced,
      already: true,
    },
    message:
      'Invoice already issued as sale ' +
      (bookedNumber || '') +
      (again.synced ? '' : '. The invoice still needs to be synchronized.'),
  };
}

/*
 * Issue: draft -> the sale exists -> unpaid. Replay-safe: an invoice that
 * already has a sale answers with its current state and books nothing.
 */
async function issueInvoice(invoiceId, context = {}, { payment, checkOnly, review } = {}) {
  const InvoiceRepository = require('../repositories/invoice.repository');
  const invoiceSync = require('./invoice-sync');
  const repo = new InvoiceRepository();
  const found = await repo.getInvoice(invoiceId, context);
  if (!found.status) return { status: false, data: null, message: found.message };
  const invoice = found.data;
  if (!invoice.sale_id && invoice.status !== 'draft') {
    return { status: false, data: null, message: 'Only a draft can be issued' };
  }
  // The sale may have committed before the invoice mirror was written.
  let bookedId = invoice.sale_id;
  let bookedNumber = invoice.sale_number;
  if (!bookedId) {
    const matches = await repo.bookedSales(invoice._id, context);
    if (matches.length > 1) {
      return {
        status: false,
        data: null,
        message: 'Multiple sales reference this invoice. Review its sales before issuing.',
      };
    }
    if (matches.length) {
      bookedId = matches[0]._id;
      bookedNumber = matches[0].sales_id;
    }
  }
  if (bookedId) {
    return existingIssue(invoice._id, bookedId, bookedNumber, context);
  }

  // Recovery above may repair a mirror. A status check must never start a booking.
  if (checkOnly || (review && invoice.issue_pending)) {
    return {
      status: false,
      code: 'ISSUE_UNCONFIRMED',
      data: null,
      message: 'No confirmed sale found. Reload the invoice.',
    };
  }
  if (
    review &&
    (invoice.updated_date?.getTime() !== Date.parse(review.at) || invoice.total !== review.total)
  ) {
    return { status: false, data: null, message: 'The invoice changed. Review it again.' };
  }

  const salesService = require('./sale.service');
  const ItemRepository = require('../repositories/item.repository');
  const itemRepository = new ItemRepository();

  let saleContext = {
    branchId: context.branchId,
    branchName: context.branchName || '',
    licenseId: context.licenseId,
    userId: context.userId || null,
    userName: context.userName || 'System',
    deviceId: null,
    salesPrefix: 'INV',
    stockManagement: true,
    stockLogStatus: true,
    roundOff: true,
    branchSettings: {},
    branchState: '',
  };
  saleContext = await salesService.enrichSaleContext(saleContext);
  // A reviewed counter invoice and its new sale must use the same denomination,
  // including older branches that store only the rupee symbol.
  if (
    invoice.classic_revision &&
    (!invoice.currencyCode ||
      (invoice.classic_round_off !== undefined &&
        invoice.classic_round_off !== saleContext.roundOff))
  )
    return {
      status: false,
      code: 'INVOICE_TOTAL',
      message: 'Review the invoice currency and rounding.',
    };
  if ((review || invoice.classic_revision) && invoice.currencyCode) {
    const money = require('../utils/currency').counterPolicy(saleContext.branchSettings);
    if (
      money.currencyCode !== invoice.currencyCode ||
      money.currencyDigits !== invoice.currencyDigits
    )
      return { status: false, code: 'INVOICE_TOTAL', message: 'Review the invoice currency.' };
    saleContext.branchSettings = {
      ...saleContext.branchSettings,
      currencyCode: money.currencyCode,
    };
  }
  saleContext.invoiceBookingId = invoice._id;
  if (invoice.counter_units !== undefined) {
    if (
      !Array.isArray(invoice.counter_units) ||
      invoice.counter_units.some(
        (entry) => !entry?.item_id || typeof entry.unit !== 'string' || !entry.unit
      )
    )
      return { status: false, code: 'INVOICE_UNIT', message: 'Review the invoice selling units.' };
    saleContext.invoiceUnits = new Map(
      invoice.counter_units.map((entry) => [entry.item_id, entry.unit])
    );
  }
  const last = invoice.charges?.at(-1);
  if (
    (invoice.counter_revision && (last?.source === 'rounding' || review?.rounding)) ||
    (invoice.classic_revision && last?.source === 'rounding' && last.computed !== 0)
  ) {
    const rounding = last?.sign * last?.computed;
    if (
      !saleContext.roundOff ||
      !Number.isFinite(rounding) ||
      !rounding ||
      (review && rounding !== review.rounding)
    )
      return { status: false, code: 'INVOICE_TOTAL', message: 'Review invoice rounding.' };
    saleContext.invoiceRounding = rounding;
  }
  const { roundSaleTotal } = require('./sale-header');
  const { currencyDigits } = require('../utils/currency').policy(saleContext.branchSettings);
  const estimate = roundSaleTotal(invoice.total, saleContext.roundOff, currencyDigits).total;
  if (
    !Number.isFinite(estimate) ||
    estimate < 0 ||
    (invoice.classic_revision && estimate !== invoice.total) ||
    (review && estimate !== review.total)
  ) {
    return { status: false, code: 'INVOICE_TOTAL', message: 'Review the rounded invoice total.' };
  }
  if (payment) {
    const validation = invoiceSync.paymentAmount(payment.amount, estimate);
    if (validation.error) return { status: false, data: null, message: validation.error };
    saleContext.invoicePayment = { amount: payment.amount };
  } else {
    saleContext.invoiceCreditTotal = estimate;
  }

  const attempt = await repo.beginIssue(invoice, context, { reviewed: Boolean(review) });
  if (!attempt) {
    const latest = await repo.getInvoice(invoiceId, context);
    if (latest.data?.sale_id)
      return existingIssue(invoiceId, latest.data.sale_id, latest.data.sale_number, context);
    return {
      status: false,
      data: null,
      message: 'This draft changed. Refresh the invoice before issuing it.',
    };
  }
  // Use the same customer claim as a till credit checkout. A payment request
  // has its own validation and collection flow and is not an unpaid issue.
  let claim;
  const reserveCredit = async (customerId) => {
    const CreditService = require('./credit.service');
    const credit = new CreditService();
    let limit;
    try {
      claim = await credit.claimCheckout(customerId, context.branchId);
      if (claim) {
        limit = await credit.checkCreditLimit(customerId, estimate, context.branchId);
        if (limit?.allowed === true && (await claim.beginPosting())) return;
      }
    } catch {
      throw new Error('Customer credit could not be verified. Retry the invoice.');
    }
    if (
      ['CREDIT_CURRENCY_REVIEW', 'CREDIT_POLICY_REVIEW', 'CUSTOMER_LIMIT_REVIEW'].includes(
        limit?.code
      )
    )
      throw Object.assign(new Error(limit.error), { code: limit.code });
    if (limit?.allowed === false)
      throw Object.assign(new Error('Credit limit exceeded. Review the customer account.'), {
        code: 'CREDIT_LIMIT',
      });
    throw new Error('Customer credit is unavailable. Check Sales History before retrying.');
  };
  const releaseCredit = async () => {
    if (!claim) return;
    try {
      await claim.release();
    } catch {
      console.error('[credit] Verify the invoice checkout claim before retrying.');
    }
  };
  let payload;
  try {
    // A draft has no earnings. Assign credit only when this invoice actually
    // books a sale. Never resolve a reassigned badge or code to another person.
    if (invoice.counter_revision && invoice.counter_seller) {
      const team = require('./sales-team');
      const selected = invoice.counter_seller;
      if (saleContext.branchSettings?.sales_team_enable !== true)
        throw new Error('Sales Team is disabled. Review the assigned salesperson before issuing.');
      const roster = await team.read(
        await BaseModel.getDb(),
        team.scope(context.licenseId, context.branchId)
      );
      const person = roster.people.find((p) => p.active && p.id === selected.id);
      if (!person)
        throw new Error('The invoice salesperson is inactive. Review Sales Team before issuing.');
      saleContext.invoiceSeller = {
        id: person.id,
        code: person.code,
        name: person.name,
        via: selected.via,
      };
    }
    payload = await buildSalePayload(
      invoice,
      saleContext,
      itemRepository,
      !payment && estimate > 0 ? reserveCredit : undefined
    );
  } catch (e) {
    await releaseCredit();
    await repo.releaseIssue(invoice, attempt, context);
    return {
      status: false,
      ...([
        'CREDIT_LIMIT',
        'CREDIT_CURRENCY_REVIEW',
        'CREDIT_POLICY_REVIEW',
        'CUSTOMER_LIMIT_REVIEW',
      ].includes(e.code)
        ? { code: e.code }
        : {}),
      data: null,
      message: e.message,
    };
  }

  let result;
  try {
    result = await salesService.processSale(payload, '', 'Add', saleContext);
  } finally {
    await releaseCredit();
  }
  if (!result || result.status !== true) {
    const db = await BaseModel.getDb();
    const saved = await db.collection('sales').findOne(
      {
        _id: invoice._id,
        source_invoice_id: invoice._id,
        branch_id: new ObjectId(String(context.branchId)),
        license: new ObjectId(String(context.licenseId)),
      },
      { projection: { _id: 1 } }
    );
    if (!saved) await repo.releaseIssue(invoice, attempt, context);
    return {
      status: false,
      ...(['INVOICE_TOTAL', 'INVOICE_UNIT'].includes(result?.code) ? { code: result.code } : {}),
      data: (result && result.data) || null,
      message: (result && result.message) || 'The sale could not be booked',
    };
  }
  const saleId = result.data && (result.data._id || result.data.sales_id);
  const synced = await invoiceSync.syncSale(saleId, { invoiceId: String(invoice._id), context });
  if (!synced.synced) {
    /* the sale exists; the mirror will catch up on the next sync - say so */
    return {
      status: true,
      data: {
        sale_id: String(saleId),
        sale_number: result.data.sale_number || '',
        mirrored: false,
      },
      message: 'Sale ' + (result.data.sale_number || '') + ' booked; the invoice will refresh',
    };
  }
  return {
    status: true,
    data: {
      sale_id: String(saleId),
      sale_number: result.data.sale_number || '',
      ...(synced.data || {}),
    },
    message: 'Invoice issued - booked as sale ' + (result.data.sale_number || ''),
  };
}

module.exports = { issueInvoice, buildSalePayload, discountFields, _round2: round2 };
