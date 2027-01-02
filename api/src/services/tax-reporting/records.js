'use strict';

const { createHash } = require('node:crypto');
const { sum, negate, nonNegative } = require('./decimal');
const { buildLedger } = require('./ledger');
const { calendarPeriod } = require('./period');
const { GRAPH_ALLOWED_SALE_PROCESSES } = require('../../constants/sales.constants');

function amount(value) {
  if (
    typeof value === 'number' &&
    (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER)
  )
    throw new RangeError('Unsafe number');
  if (!['string', 'number'].includes(typeof value) && value?._bsontype !== 'Decimal128')
    throw new TypeError('Missing amount');
  return nonNegative(String(value));
}

function iso(date) {
  if (date instanceof Date) return date.toISOString();
  if (
    typeof date === 'string' &&
    require('moment-timezone')
      .parseZone(date, require('moment-timezone').ISO_8601, true)
      .isValid() &&
    /^\d{4}-\d\d-\d\dT.*(Z|[+-]\d\d:\d\d)$/.test(date)
  )
    return new Date(date).toISOString();
  throw new RangeError('Missing business date');
}

function line(item, index) {
  const gross = amount(item.total_amount ?? item.total);
  const heads = {};
  for (const key of ['igst', 'cgst', 'sgst', 'cess']) {
    if (item[key + '_tax'] != null) heads[key] = amount(item[key + '_tax']);
  }
  let recorded = item.tax_amount;
  // The old receiving layout stores a percentage in tax. Only the newer
  // tax_percentage layout stores an amount in that field.
  if (recorded == null && item.tax_percentage != null) recorded = item.tax;
  const componentTax = sum(Object.values(heads));
  if (
    recorded == null &&
    componentTax !== '0' &&
    ['igst', 'cgst', 'sgst'].every((k) => heads[k] != null)
  )
    recorded = componentTax;
  if (recorded == null && amount(item.tax_percentage ?? item.tax_rate ?? item.tax) === '0')
    recorded = '0';
  const tax = amount(recorded);
  return {
    lineId: String(item._id ?? index + 1),
    quantity: amount(item.quantity ?? item.item_quantity),
    net: nonNegative(sum([gross, negate(tax)])),
    tax,
    heads,
    rate:
      item.tax_percentage == null && item.tax_rate == null && item.tax == null
        ? null
        : amount(item.tax_percentage ?? item.tax_rate ?? item.tax),
    discount:
      item.item_discount == null && item.discount == null
        ? null
        : amount(item.discount ?? item.item_discount),
    nature: item.supply_nature ?? (tax === '0' ? 'unknown' : 'taxable'),
    hsn: item.hsncode ?? item.hsn_code,
    unit: item.item_unit,
    uqc: require('../einvoice/uqc').unitToUqc(item.uqc || item.item_unit) || null,
    name: item.item_name ?? item.name,
  };
}

function linesOf(items) {
  if (!Array.isArray(items) || !items.length) throw new TypeError('Empty lines');
  const lines = items.map(line);
  if (
    new Set(lines.map((l) => l.lineId)).size !== lines.length ||
    lines.some(
      (l) =>
        !l.lineId.trim() ||
        l.quantity === '0' ||
        !['taxable', 'unknown', 'nilRated', 'exempt', 'nonTax', 'zeroRated'].includes(l.nature)
    )
  )
    throw new TypeError('Invalid line evidence');
  return lines;
}

function prepare({ scope, period, sources, records }) {
  const { start, endExclusive } = calendarPeriod(period);
  const documents = [],
    warnings = [],
    movements = [],
    exclusions = [];
  const coverage = { ...sources };
  const warn = (source, sourceId, code) => {
    warnings.push({ source, sourceId, code });
    coverage[source] = { ...coverage[source], status: 'incomplete' };
  };
  const foreignCurrency = (record) =>
    [record?.currencyCode, record?.tax_currency, record?.currency].some(
      (code) => code && code !== scope.currency
    );
  const foreignRegistration = (record) =>
    [record?.registrationId, record?.branch_gstin_number].some(
      (id) => id && id !== scope.registrationId
    );
  const inPeriod = (date) => new Date(date) >= start && new Date(date) < endExclusive;
  const seen = new Set();
  for (const source of ['sales', 'purchases', 'expenses']) {
    const sale = source === 'sales',
      expense = source === 'expenses';
    const adjustments = sale ? 'salesAdjustments' : 'purchaseAdjustments';
    if (!Array.isArray(records[source])) {
      warn(source, null, 'SOURCE_UNAVAILABLE');
      if (!expense) warn(adjustments, null, 'SOURCE_UNAVAILABLE');
      continue;
    }
    for (const row of records[source]) {
      const branchId = String(row.branch_id),
        sourceId = String(row._id);
      if (String(row.license) !== scope.tenantId || !scope.branchIds.includes(branchId))
        throw new Error('Unauthorised record');
      const identity = JSON.stringify([source, branchId, sourceId]);
      if (seen.has(identity)) throw new Error('Duplicate source document');
      seen.add(identity);
      const reject = (code) => {
        warn(source, sourceId, code);
        if (!expense) warn(adjustments, sourceId, code);
      };
      if (!row._id) {
        reject('MISSING_ID');
        continue;
      }
      // Legacy dates may be strings. Ignore unrelated periods before evaluating
      // missing evidence so an old credit cannot block every later month.
      const events = [
        ...(Array.isArray(row.items_return)
          ? row.items_return.map((b) => b?.returnArray?.returnDate)
          : []),
        ...(Array.isArray(row.tax_adjustments) ? row.tax_adjustments.map((a) => a?.date) : []),
      ];
      try {
        if (![row.date, ...events].some((value) => inPeriod(iso(value)))) continue;
      } catch {
        // A malformed instant must be surfaced by the specific adapter below.
      }
      const currency = row.currencyCode || row.tax_currency || row.currency;
      const registration = row.registrationId || row.branch_gstin_number;
      if (
        foreignCurrency(row) ||
        (row.tax_timezone && row.tax_timezone !== period.timezone) ||
        foreignRegistration(row)
      ) {
        reject('HISTORICAL_SCOPE_CONFLICT');
        continue;
      }
      if (!currency || !registration) reject('HISTORICAL_SCOPE_UNCONFIRMED');
      const status = String(row.receiving_status || row.status || '').toLowerCase();
      if (
        [row.del_status, row.deleted, row.is_deleted, row.training, row.is_training].some((value) =>
          [1, '1', true, 'true'].includes(value)
        ) ||
        ['cancelled', 'void', 'draft'].includes(status) ||
        ['Cancelled', 'Void'].includes(row.payment_status) ||
        ['hold', 'cancel', 'cancelled', 'void', 'draft'].includes(
          String(row.sale_process).toLowerCase()
        ) ||
        (row.sale_process === 'KOT' && !['Paid', 'Partialy Paid'].includes(row.payment_status))
      ) {
        exclusions.push({ source, sourceId, reason: 'NOT_POSTED' });
        if (row.items_return?.length) reject('REVERSAL_REVIEW');
        continue;
      }
      if (
        (sale &&
          ![...GRAPH_ALLOWED_SALE_PROCESSES, 'FullReturn', 'Partial', 'KOT'].includes(
            row.sale_process
          )) ||
        (source === 'purchases' && !['received', 'partialreturn', 'fullreturn'].includes(status))
      ) {
        reject('STATUS_UNRESOLVED');
        continue;
      }
      // Check the frozen invoice before emitting any credits, even when
      // only the return falls within this period.
      const snapshot = row.original_tax_snapshot;
      if (!expense && snapshot) {
        try {
          if (
            foreignCurrency(snapshot) ||
            foreignRegistration(snapshot) ||
            String(snapshot._id) !== sourceId ||
            String(snapshot.branch_id) !== branchId ||
            String(snapshot.license) !== scope.tenantId ||
            iso(snapshot.date) !== iso(row.date)
          ) {
            reject('ORIGINAL_SCOPE_CONFLICT');
            continue;
          }
        } catch {
          reject('ORIGINAL_SCOPE_CONFLICT');
          continue;
        }
      }
      const base = {
        tenantId: scope.tenantId,
        registrationId: scope.registrationId,
        currency: scope.currency,
        branchId,
        sourceId,
        status: 'posted',
        revision: createHash('sha256').update(JSON.stringify(row)).digest('hex'),
        number: row.invoice_no ?? row.sales_id ?? row.receiving_id,
        supplierInvoice: row.supplier_invoice_number,
        supplierDate: row.supplier_invoice_date,
        classification: sale
          ? row.customer_gst_number
            ? require('../einvoice/gstin').isValid(row.customer_gst_number)
              ? 'B2B'
              : 'unknown'
            : ['consumer', 'unregistered'].includes(String(row.customer_gst_type).toLowerCase())
              ? 'B2C'
              : 'unknown'
          : null,
        party: row.customer_name ?? row.supplier_name ?? row.recipientname,
        partyTaxId: row.customer_gst_number ?? row.supplier_gst_number,
        place: row.place_of_supply,
      };
      const returns = Array.isArray(row.items_return) ? row.items_return : [];
      if (!expense) {
        if (row.items_return != null && !Array.isArray(row.items_return))
          warn(adjustments, sourceId, 'INVALID_RETURN_EVIDENCE');
        const postedNotes = new Set();
        for (const note of Array.isArray(row.tax_adjustments) ? row.tax_adjustments : []) {
          try {
            const documentDate = iso(note.date);
            if (!inPeriod(documentDate)) continue;
            const id = note._id && String(note._id);
            if (
              !id ||
              !note.number ||
              !['credit', 'debit'].includes(note.kind) ||
              note.status !== 'posted' ||
              !note.items?.length ||
              note.return_id ||
              postedNotes.has(id)
            )
              throw new Error();
            if (
              (note.branch_id && String(note.branch_id) !== branchId) ||
              (note.license && String(note.license) !== scope.tenantId) ||
              foreignCurrency(note) ||
              foreignRegistration(note)
            )
              throw new Error();
            postedNotes.add(id);
            documents.push({
              ...base,
              originalSourceId: sourceId,
              sourceId: JSON.stringify([sourceId, 'note', id]),
              number: note.number,
              noteNumber: note.number,
              reason: note.reason,
              documentDate,
              type: (sale ? 'sale' : 'purchase') + (note.kind === 'credit' ? 'Credit' : 'Debit'),
              gross: amount(note.total),
              adjustment: sum([String(note.round_off ?? 0)]),
              lines: linesOf(note.items),
            });
          } catch {
            warn(adjustments, sourceId, 'INVALID_ADJUSTMENT_EVIDENCE');
          }
        }
        const credits = new Set();
        for (const block of returns) {
          try {
            const event = block.returnArray;
            const documentDate = iso(event.returnDate);
            if (!inPeriod(documentDate)) continue;
            if (foreignCurrency(event) || foreignRegistration(event)) throw new Error();
            const id = event.returnObjId ?? event.returnId;
            if (!id || !event.returnValue?.length || credits.has(String(id))) throw new Error();
            credits.add(String(id));
            const lines = linesOf(event.returnValue);
            const gross =
              event.itemsTotalAmount == null
                ? sum(lines.flatMap((l) => [l.net, l.tax]))
                : amount(event.itemsTotalAmount);
            if (event.itemsTotalAmount == null)
              warn(adjustments, sourceId, 'CREDIT_TOTAL_UNVERIFIED');
            documents.push({
              ...base,
              sourceId: JSON.stringify([sourceId, String(id)]),
              number: event.returnId,
              originalSourceId: sourceId,
              documentDate,
              type: sale ? 'saleCredit' : 'purchaseCredit',
              lines,
              gross,
              adjustment: sum([String(event.roundOff ?? 0)]),
            });
          } catch {
            warn(adjustments, sourceId, 'INVALID_RETURN_EVIDENCE');
          }
        }
      }
      try {
        const documentDate = iso(row.date);
        if (!inPeriod(documentDate)) continue;
        if (expense) {
          const gross = amount(row.amount);
          const linked = !!(row.receiving_id || row.purchase_id || row.transfer_id);
          if (
            row.type !== 'debit' ||
            linked ||
            !['expense', 'capital'].includes(row.classification)
          ) {
            movements.push({
              sourceId,
              documentDate,
              branchId,
              gross,
              type: row.type,
              category: row.category,
              recipient: row.recipientname,
              description: row.description,
              taxEvidence: 'notRecorded',
              linked,
            });
            if (!linked && row.type !== 'credit')
              warn(source, sourceId, 'CASH_MOVEMENT_UNCLASSIFIED');
            continue;
          }
          documents.push({
            ...base,
            documentDate,
            gross,
            type: 'expense',
            classification: row.classification,
            ...(row.items?.length ? { lines: linesOf(row.items) } : { taxEvidence: 'notRecorded' }),
          });
          continue;
        }
        // Both return writers mutate items. Never reverse a residual a second time.
        const changed =
          returns.length ||
          ['FullReturn', 'PartialReturn'].includes(row.sale_process || row.receiving_status) ||
          Number(row.items_return_total) > 0;
        if (changed && !row.original_tax_snapshot) {
          warn(source, sourceId, 'ORIGINAL_LINES_UNAVAILABLE');
          continue;
        }
        const original = changed ? row.original_tax_snapshot : row;
        if (!original.items?.length) throw new Error();
        const lines = linesOf(original.items);
        const gross = amount(
          sale
            ? (original.sales_total ?? original.total ?? original.items_total)
            : (original.total_amount ?? original.items_total ?? original.total)
        );
        if (original.tax != null && amount(original.tax) !== sum(lines.map((l) => l.tax)))
          warn(source, sourceId, 'HEADER_TAX_MISMATCH');
        documents.push({
          ...base,
          documentDate,
          lines,
          gross,
          type: sale ? 'sale' : 'purchase',
          adjustment: sum([String(original.sales_round_off ?? original.round_off ?? 0)]),
        });
      } catch {
        warn(source, sourceId, 'INVALID_DOCUMENT_EVIDENCE');
      }
    }
  }
  const report = buildLedger({ scope, period, sources: coverage, documents });
  report.exceptions.push(...warnings);
  report.excluded.push(...exclusions);
  report.movements = movements;
  Object.assign(report, require('./summary').summaries(report.registers));
  if (report.exceptions.length) report.status = 'needsAttention';
  return report;
}

module.exports = { prepare };
