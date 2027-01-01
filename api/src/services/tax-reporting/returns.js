'use strict';
const moment = require('moment-timezone');
const { isValid, VALID_STATE_CODES } = require('../einvoice/gstin');
const { stateCodeForName } = require('../einvoice/validate');
const { sum, negate } = require('./decimal');
const heads = ['cgst', 'sgst', 'igst', 'cess'];
const value = (line, k) => (k === 'net' ? line.net : line.heads[k]);
const amounts = (lines) =>
  Object.fromEntries(
    ['net', ...heads].map((k) => [
      k,
      lines.some((l) => value(l, k) == null) ? null : sum(lines.map((l) => value(l, k))),
    ])
  );
function by(map, key) {
  const id = JSON.stringify(key);
  if (!map.has(id)) map.set(id, { ...key, lines: [] });
  return map.get(id).lines;
}
function grouped(map) {
  return [...map.values()].map(({ lines, ...group }) => ({ ...group, ...amounts(lines) }));
}
function validateScope(report) {
  if (
    !isValid(report.scope.registrationId) ||
    report.scope.currency !== 'INR' ||
    !['Asia/Kolkata', 'Asia/Calcutta'].includes(report.period.timezone)
  )
    throw new Error('Select an Indian GST registration and local INR period.');
}
function paper(report) {
  validateScope(report);
  const { registers, period, scope } = report;
  const seller = scope.registrationId.slice(0, 2);
  const tabs = {
    b2b: [],
    b2cl: [],
    b2cs: [],
    nil: [],
    cdnr: [],
    cdnur: [],
    hsn: [],
    documents: [],
  };
  const issues = [...report.exceptions];
  const small = new Map(),
    nil = new Map(),
    hsn = new Map(),
    taxable = new Map();
  const seen = new Set();
  const issue = (row, code) =>
    issues.push({ sourceId: row.sourceId, branchId: row.branchId, code });
  for (const row of registers.sales) {
    const date = moment(row.documentDate).tz(period.timezone);
    const pos = /^\d{2}$/.test(row.place) ? row.place : stateCodeForName(row.place);
    const ref = {
      sourceId: row.sourceId,
      branchId: row.branchId,
      number: row.number,
      date: date.format('DD-MM-YYYY'),
      place: pos,
      classification: row.classification,
      gross: row.gross,
    };
    const inter = pos !== seller,
      registered = row.classification === 'B2B';
    if (!row.number || !/^[a-zA-Z0-9/-]{1,16}$/.test(row.number)) issue(row, 'DOCUMENT_NUMBER');
    const identity = JSON.stringify([
      row.type,
      String(row.number).toUpperCase(),
      date.year() - (date.month() < 3 ? 1 : 0),
    ]);
    if (seen.has(identity)) issue(row, 'DUPLICATE_NUMBER');
    seen.add(identity);
    tabs.documents.push({ ...ref, type: row.type });
    if (!pos || !VALID_STATE_CODES.has(pos)) {
      issue(row, 'PLACE_OF_SUPPLY');
      continue;
    }
    if (registered ? !isValid(row.partyTaxId) : row.classification !== 'B2C' || row.partyTaxId) {
      issue(row, 'BUYER_CLASSIFICATION');
      continue;
    }
    const note = row.type === 'saleCredit' || row.type === 'saleDebit';
    if (note && (!row.originalSourceId || !row.noteNumber)) issue(row, 'NOTE_EVIDENCE');
    const rates = new Map();
    for (const line of row.lines) {
      if (!line.hsn || !line.uqc || line.rate == null) issue(row, 'HSN_UNIT_RATE');
      if (heads.some((h) => line.heads[h] == null)) issue(row, 'MISSING_TAX_HEAD');
      else if (
        sum(heads.map((h) => line.heads[h])) !== line.tax ||
        (inter
          ? line.heads.cgst !== '0' || line.heads.sgst !== '0'
          : line.heads.igst !== '0' || line.heads.cgst !== line.heads.sgst)
      )
        issue(row, 'SPLIT_MISMATCH');
      const category = date.format('YYYY-MM') >= '2025-05' ? row.classification : 'combined';
      by(hsn, { category, hsn: line.hsn, uqc: line.uqc, rate: line.rate }).push(line);
      by(taxable, { nature: line.nature }).push(line);
      if (['nilRated', 'exempt', 'nonTax'].includes(line.nature)) {
        by(nil, { registered, inter, nature: line.nature }).push(line);
        continue;
      }
      if (line.nature !== 'taxable') {
        issue(row, 'UNSUPPORTED_SUPPLY');
        continue;
      }
      by(rates, { rate: line.rate }).push(line);
    }
    if (!rates.size) continue;
    const details = { ...ref, ctin: row.partyTaxId, rates: grouped(rates) };
    if (note) {
      if (!registered) issue(row, 'VERIFY_ORIGINAL_B2CL_OR_NET_B2CS');
      tabs[registered ? 'cdnr' : 'cdnur'].push({
        ...details,
        type: row.type,
        original: row.originalSourceId,
      });
    } else if (registered) tabs.b2b.push(details);
    else {
      const threshold = date.format('YYYY-MM') >= '2024-08' ? '100000' : '250000';
      const diff = sum([row.gross, negate(threshold)]);
      if (inter && diff !== '0' && !diff.startsWith('-')) tabs.b2cl.push(details);
      else
        for (const { rate, lines } of rates.values())
          for (const line of lines) by(small, { pos, inter, rate }).push(line);
    }
  }
  tabs.b2cs = grouped(small);
  tabs.nil = grouped(nil);
  tabs.hsn = [...hsn.values()].map(({ lines, ...key }) => ({
    ...key,
    quantity: sum(lines.map((l) => l.quantity)),
    ...amounts(lines),
  }));
  tabs.b2b = require('./b2b').b2b(
    tabs.b2b.flatMap((r) =>
      r.rates.map((t) => ({
        sourceKey: JSON.stringify([r.sourceId, r.branchId]),
        ctin: r.ctin,
        inum: r.number,
        idt: r.date,
        val: r.gross,
        pos: r.place,
        detail: {
          rt: t.rate,
          txval: t.net,
          iamt: t.igst,
          camt: t.cgst,
          samt: t.sgst,
          csamt: t.cess,
        },
      }))
    )
  );
  const inward = [...registers.purchases, ...registers.expenses].flatMap((r) => r.lines);
  // A legacy expense has no lines. Flattening it drops the evidence gap, and
  // summing the remaining lines alone can make a partial register look complete.
  const completeInward = [report.totals.purchases, report.totals.expenses].every(
    (totals) => totals.net != null && totals.tax != null
  );
  const unknown = { net: null, cgst: null, sgst: null, igst: null, cess: null };
  const observedInward = inward.length || completeInward ? amounts(inward) : unknown;
  return {
    scope,
    period,
    issues,
    gstr1: tabs,
    gstr3b: {
      outward: grouped(taxable),
      observedInward,
      recordedInward: completeInward ? observedInward : unknown,
      eligibleCredit: null,
      netPayable: null,
    },
    gaps: [
      'reverse charge',
      'imports and exports',
      'advances',
      'amendments',
      'e-commerce',
      'credit utilisation',
      'portal balances',
      'document series and cancellations',
    ],
    filingReady: false,
  };
}
function annual(reports, year) {
  if (!Number.isSafeInteger(year) || year < 2017 || year > 9998 || !reports.length)
    throw new Error('Select a financial year');
  const expected = Array.from({ length: 12 }, (_, i) =>
    moment.utc([year, 3, 1]).add(i, 'month').format('YYYY-MM')
  );
  const periods = new Map();
  const key = (r) =>
    JSON.stringify([
      r.scope.tenantId,
      r.scope.registrationId,
      r.scope.currency,
      [...r.scope.branchIds].sort(),
      r.period.timezone,
    ]);
  for (const r of reports) {
    validateScope(r);
    const month = r.period.from.slice(0, 7);
    if (
      key(r) !== key(reports[0]) ||
      !expected.includes(month) ||
      r.period.from !== month + '-01' ||
      moment.utc(r.period.from).endOf('month').format('YYYY-MM-DD') !== r.period.through ||
      periods.has(month)
    )
      throw new Error('Duplicate, foreign or partial reporting period');
    periods.set(month, r);
  }
  const missing = expected.filter((m) => !periods.has(m));
  const incomplete = expected.filter(
    (m) => periods.has(m) && periods.get(m).status !== 'readyForReview'
  );
  const observed = Object.fromEntries(
    ['sales', 'purchases', 'expenses'].map((name) => [
      name,
      sum(reports.map((r) => r.observedTotals[name].gross)),
    ])
  );
  return {
    year,
    missing,
    incomplete,
    observed,
    complete: missing.length || incomplete.length ? null : observed,
    filingReady: false,
  };
}
module.exports = { paper, annual };
