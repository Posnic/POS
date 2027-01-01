'use strict';
const moment = require('moment-timezone');
const { createHash } = require('node:crypto');
const { isValid } = require('../einvoice/gstin');
const { sum, nonNegative } = require('./decimal');
const keys = ['igst', 'cgst', 'sgst', 'cess'];
const money = (v) => {
  if (typeof v !== 'string' && typeof v !== 'number') throw new TypeError('Missing amount');
  if (typeof v === 'number' && (!Number.isFinite(v) || Math.abs(v) > Number.MAX_SAFE_INTEGER / 100))
    throw new RangeError('Unsafe amount');
  const value = nonNegative(String(v));
  if (!/^\d+(\.\d{1,2})?$/.test(value)) throw new RangeError('Check paise');
  return value;
};
function identity(gstin, number, date) {
  if (!isValid(gstin) || typeof number !== 'string' || !/^[a-zA-Z0-9/-]{1,16}$/.test(number))
    throw new TypeError('Check supplier and invoice number');
  const day = moment.utc(date, ['DD-MM-YYYY', 'YYYY-MM-DD'], true);
  if (typeof date !== 'string' || !day.isValid())
    throw new TypeError('Check supplier invoice date');
  return JSON.stringify([gstin, number.toUpperCase(), day.format('YYYY-MM-DD')]);
}
function importStatement(input, report) {
  if (typeof input !== 'string' || Buffer.byteLength(input) > 5 * 1024 * 1024)
    throw new RangeError('Choose a statement up to 5 MB.');
  const parsed = JSON.parse(input, (key, value, context) => {
      if (typeof value !== 'number') return value;
      if (!context?.source)
        throw new TypeError('Lossless JSON numbers require a compatible runtime.');
      return context.source;
    }),
    data = parsed?.data ?? parsed;
  const { scope, period } = report;
  const month = moment.utc(period.from, 'YYYY-MM-DD', true);
  if (
    !isValid(scope.registrationId) ||
    scope.currency !== 'INR' ||
    scope.registrationId !== data?.gstin ||
    month.format('MMYYYY') !== data.rtnprd ||
    month.date() !== 1 ||
    month.endOf('month').format('YYYY-MM-DD') !== period.through
  )
    throw new Error('Statement registration or month mismatch');
  const sections = data.docdata;
  if (!Array.isArray(sections?.b2b)) throw new Error('Unsupported GSTR-2B layout');
  const errors = [],
    rows = [];
  for (const key of Object.keys(sections)) {
    if (key !== 'b2b' && (!Array.isArray(sections[key]) || sections[key].length))
      errors.push({ code: 'UNSUPPORTED_SECTION', section: key });
  }
  for (const [supplierIndex, supplier] of sections.b2b.entries()) {
    if (!Array.isArray(supplier?.inv)) {
      errors.push({ supplierIndex, code: 'INVALID_SUPPLIER' });
      continue;
    }
    for (const [invoiceIndex, invoice] of supplier.inv.entries()) {
      try {
        const key = identity(supplier.ctin, invoice.inum, invoice.dt);
        if (!Array.isArray(invoice.items) || !invoice.items.length) throw new Error();
        const total = (field) => sum(invoice.items.map((item) => money(item[field])));
        const row = {
          key,
          supplierIndex,
          invoiceIndex,
          gross: money(invoice.val),
          net: total('txval'),
          igst: total('igst'),
          cgst: total('cgst'),
          sgst: total('sgst'),
          cess: total('cess'),
          availability:
            invoice.itcavl === 'Y'
              ? 'available'
              : invoice.itcavl === 'N'
                ? 'unavailable'
                : 'unknown',
        };
        rows.push(row);
      } catch {
        errors.push({ supplierIndex, invoiceIndex, code: 'INVALID_INVOICE' });
      }
    }
  }
  return { hash: createHash('sha256').update(input).digest('hex'), rows, errors };
}
function match(report, statement) {
  const grouped = new Map(),
    unidentified = [];
  function group(key) {
    if (!grouped.has(key)) grouped.set(key, { key, books: [], portal: [] });
    return grouped.get(key);
  }
  for (const row of statement.rows) group(row.key).portal.push(row);
  for (const doc of [...report.registers.purchases, ...report.registers.expenses]) {
    const ref = { sourceId: doc.sourceId, branchId: doc.branchId, revision: doc.revision };
    if (!['purchase', 'expense'].includes(doc.type)) {
      unidentified.push({ ...ref, status: 'adjustmentReview' });
      continue;
    }
    try {
      const key = identity(doc.partyTaxId, doc.supplierInvoice, doc.supplierDate);
      const heads = {};
      for (const k of keys) {
        heads[k] =
          doc.lines.length && doc.lines.every((l) => l.heads[k] != null)
            ? sum(doc.lines.map((l) => l.heads[k]))
            : null;
      }
      group(key).books.push({ ...ref, net: doc.net, gross: doc.gross, ...heads });
    } catch {
      unidentified.push({ ...ref, status: 'missingIdentity' });
    }
  }
  const rows = [...grouped.values()].map(({ key, books, portal }) => {
    let status = 'matched';
    if (books.length > 1 || portal.length > 1) status = 'duplicate';
    else if (!books.length) status = 'missingInBooks';
    else if (!portal.length) status = 'missingInStatement';
    else if (['gross', 'net', ...keys].some((k) => books[0][k] == null)) status = 'missingEvidence';
    else if (['gross', 'net', ...keys].some((k) => books[0][k] !== portal[0][k]))
      status = 'mismatch';
    return { key, books, portal, status, decision: 'unreviewed' };
  });
  return {
    rows,
    unidentified,
    errors: statement.errors,
    statementHash: statement.hash,
    reviewedEligibleCredit: null,
  };
}
function decision(result, key, choice, reason, reviewer) {
  const row = result.rows.find((r) => r.key === key);
  if (
    !row ||
    !reviewer ||
    !['eligible', 'blocked', 'deferred', 'reversed'].includes(choice) ||
    typeof reason !== 'string' ||
    !reason.trim() ||
    reason.length > 500
  )
    throw new Error('A reviewer, decision and reason are required');
  if (
    choice === 'eligible' &&
    (result.errors.length || row.status !== 'matched' || row.portal[0].availability !== 'available')
  )
    throw new Error('Resolve eligibility evidence before credit review');
  return {
    key,
    decision: choice,
    reason: reason.trim(),
    reviewer,
    statementHash: result.statementHash,
    books: row.books.map((r) => r.revision),
  };
}
module.exports = { importStatement, match, decision };
