'use strict';
const { createHash } = require('node:crypto');
const { context, fail } = require('../../utils/branch-access');
const applicability = require('./applicability');
const { prepareInvoice, hasExportableStatus } = require('./export');
const { isCandidate, DOC_NO } = require('./validate');

function sellerAtIssue(branch) {
  const fields = [
    'branch_gstin_number',
    'legal_name',
    'store_address',
    'city',
    'state',
    'pincode',
    'country',
    'sortname',
    'indian_gst',
  ];
  return Object.fromEntries(fields.map((k) => [k, branch[k]]));
}
const allowedFields = [
  'legal_name',
  'store_address',
  'city',
  'state',
  'pincode',
  'customer_legal_name',
  'customer_address',
  'customer_city',
  'customer_pincode',
  'customer_state',
];
function unavailable(message) {
  const { BranchAccessError } = require('../../utils/branch-access');
  throw Object.assign(new BranchAccessError(message), {
    status: 403,
    code: 'GST_OFFLINE_UNAVAILABLE',
  });
}
async function offline(req) {
  const { branch, branchId, license } = await context(req);
  if (!applicability.isAvailable(branch)) unavailable('Choose an Indian GST branch.');
  const { number, confirm, revision, corrections = {}, windowApplies } = req.body || {};
  if (req.body?.prepareOffline !== true) fail('Select offline preparation for this invoice.');
  if ([false, 'false', 0, '0'].includes(branch.module_einvoice_enable))
    unavailable('Offline e-invoice preparation is disabled.');
  if (
    !corrections ||
    typeof corrections !== 'object' ||
    Array.isArray(corrections) ||
    Object.keys(corrections).some((k) => !allowedFields.includes(k))
  )
    fail('Invalid correction fields.');
  if (typeof number !== 'string' || !DOC_NO.test(number)) fail('Enter the exact invoice number.');
  const rows = await req.db
    .collection('sales')
    .find({ license, branch_id: branchId, sales_id: number })
    .limit(2)
    .toArray();
  if (rows.length === 0) fail('Invoice not found.', 404);
  if (rows.length !== 1) fail('Invoice number is not unique in this branch.', 409);
  const sale = rows[0];
  if (!isCandidate(sale))
    return {
      status: 'not_applicable',
      json: null,
      findings: [{ message: 'No e-invoice needed for a walk-in or consumer bill.' }],
    };
  const snapshot = sale.einvoice_seller;
  const version = createHash('sha256').update(JSON.stringify(sale)).digest('hex');
  if (
    !snapshot?.branch_gstin_number ||
    snapshot.branch_gstin_number !== branch.branch_gstin_number
  ) {
    return {
      status: 'blocked',
      json: null,
      findings: [
        { message: 'Missing or changed seller registration. Check the original tax invoice.' },
      ],
    };
  }
  if (confirm === true && version !== revision) fail('This invoice changed. Check it again.', 409);
  // Party corrections cannot make a cancelled, returned or already issued bill exportable.
  // Omit fields so the review screen does not offer a download for such bills.
  if (!hasExportableStatus(sale)) {
    return {
      status: 'blocked',
      json: null,
      findings: [
        {
          code: 'EXPORT_EVIDENCE',
          severity: 'block',
          field: 'invoice status',
          message: 'Review invoice status before export.',
        },
      ],
    };
  }
  const seller = { ...snapshot };
  const bill = {
    ...sale,
    registrationId: snapshot.branch_gstin_number,
    currencyCode: sale.currencyCode || sale.einvoice_currency,
  };
  const fields = {};
  for (const key of allowedFields) {
    const target = key.startsWith('customer_') ? bill : seller;
    if (Object.hasOwn(corrections, key)) {
      const v = corrections[key];
      if (typeof v !== 'string' || v.length > 100) fail('Invalid party details.');
      target[key] = v.trim();
    }
    fields[key] = target[key] || '';
  }
  // A deliberate, per-invoice offline action. Nothing is enabled at checkout.
  const state = applicability.status(
    branch,
    { module_einvoice_enable: req.body.prepareOffline === true },
    {
      india_turnover_above_5cr: branch.india_turnover_above_5cr,
      india_turnover_above_10cr:
        windowApplies !== false || [true, 'true'].includes(branch.india_turnover_above_10cr),
    }
  );
  const result = prepareInvoice({ sale: bill, branch: seller, state });
  if (confirm === true) {
    if (typeof windowApplies !== 'boolean') fail('Confirm the applicable reporting window.');
  } else result.json = null;
  return {
    ...result,
    revision: version,
    fields,
    guidance:
      'Check the original invoice. Ordinary domestic goods only. Corrections apply to the file only. No submission, IRN or billing changes.',
  };
}
module.exports = { offline, sellerAtIssue };
