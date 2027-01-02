'use strict';
const moment = require('moment-timezone');
const { checkSale, stateCodeForName, PORTAL_RATES } = require('./validate');
const { unitToUqc } = require('./uqc');
const { isValid } = require('./gstin');
const { sum, negate, nonNegative } = require('../tax-reporting/decimal');

class InvalidEvidence extends Error {}
function requireField(condition, field) {
  if (!condition) throw new InvalidEvidence(field);
}
function text(value, field, min = 1, max = 100) {
  requireField(
    typeof value === 'string' &&
      value.trim().length >= min &&
      value.trim().length <= max &&
      !Array.from(value).some((ch) => ch.charCodeAt(0) < 32),
    field
  );
  return value.trim();
}
// Strictly bound the JSON number conversion and reject values that would
// change when the offline file is encoded. Money is calculated in paise.
function fixed(value, field, places = 2, whole = 11) {
  const raw = String(value);
  requireField(['number', 'string'].includes(typeof value) && /^-?\d+(\.\d+)?$/.test(raw), field);
  const normalized = sum([raw]);
  const [left, right = ''] = normalized.replace('-', '').split('.');
  requireField(
    left.length <= whole && right.length <= places && String(Number(normalized)) === normalized,
    field
  );
  return Number(normalized);
}
function units(value, scale = 2) {
  const [whole, fraction = ''] = String(value).split('.');
  return BigInt(whole + fraction.padEnd(scale, '0'));
}
function party(id, name, address, city, pin, state, prefix) {
  requireField(isValid(id), prefix + '.Gstin');
  const code = stateCodeForName(state);
  requireField(code && code === id.slice(0, 2), prefix + '.Stcd');
  requireField(/^[1-9]\d{5}$/.test(String(pin)), prefix + '.Pin');
  return {
    Gstin: id,
    LglNm: text(name, prefix + '.LglNm', 3),
    Addr1: text(address, prefix + '.Addr1', 3),
    Loc: text(city, prefix + '.Loc', 3),
    Pin: Number(pin),
    Stcd: code,
  };
}
function itemRow(item, index, inter) {
  const at = 'ItemList[' + index + '].';
  const read = (v, field, p = 2, w = 11) => {
    const n = fixed(v, at + field, p, w);
    requireField(n >= 0, at + field);
    return n;
  };
  const Qty = read(item.quantity ?? item.item_quantity, 'Qty', 3, 8);
  const UnitPrice = read(item.unit_price, 'UnitPrice', 3, 9);
  const Discount = read(item.discount, 'Discount');
  const GstRt = read(item.tax_rate, 'GstRt', 3, 3);
  const IgstAmt = read(item.igst_tax, 'IgstAmt');
  const CgstAmt = read(item.cgst_tax, 'CgstAmt');
  const SgstAmt = read(item.sgst_tax, 'SgstAmt');
  const tax = read(item.tax_amount, 'tax_amount');
  const TotItemVal = read(item.total ?? item.total_amount, 'TotItemVal');
  requireField(
    item.total_amount == null || read(item.total_amount, 'total_amount') === TotItemVal,
    at + 'total aliases'
  );
  requireField(
    item.item_quantity == null || read(item.item_quantity, 'item_quantity', 3, 8) === Qty,
    at + 'quantity aliases'
  );
  requireField(
    Qty > 0 && UnitPrice > 0 && PORTAL_RATES.includes(GstRt),
    at + 'quantity, price or rate'
  );
  requireField(
    item.tax_type === 'exclusive' &&
      !item.is_service &&
      !item.rsp &&
      !item.rsp_based &&
      !item.state_cess &&
      !item.cess_amount &&
      !item.cess_tax &&
      !item.cess &&
      !item.other_charges,
    at + 'unsupported treatment'
  );
  requireField(
    !String(item.hsncode).startsWith('99') && /^\d{6}(\d{2})?$/.test(String(item.hsncode)),
    at + 'HsnCd'
  );
  const Unit = unitToUqc(item.uqc || item.item_unit);
  requireField(Unit, at + 'Unit');
  const AssAmt = read(sum([String(TotItemVal), negate(String(tax))]), 'AssAmt');
  const TotAmt = read(sum([String(AssAmt), String(Discount)]), 'TotAmt');
  requireField(
    units(TotAmt) === (units(Qty, 3) * units(UnitPrice, 3) + 5000n) / 10000n,
    at + 'TotAmt'
  );
  requireField(units(tax) === units(IgstAmt) + units(CgstAmt) + units(SgstAmt), at + 'tax total');
  const base = units(AssAmt) * units(GstRt, 3);
  if (inter)
    requireField(
      CgstAmt === 0 && SgstAmt === 0 && units(IgstAmt) === (base + 50000n) / 100000n,
      at + 'IgstAmt'
    );
  else
    requireField(
      IgstAmt === 0 && CgstAmt === SgstAmt && units(CgstAmt) === (base + 100000n) / 200000n,
      at + 'CgstAmt'
    );
  return {
    SlNo: String(index + 1),
    PrdDesc: text(item.name ?? item.item_name, at + 'PrdDesc', 3, 300),
    IsServc: 'N',
    HsnCd: String(item.hsncode),
    Qty,
    Unit,
    UnitPrice,
    TotAmt,
    Discount,
    AssAmt,
    GstRt,
    IgstAmt,
    CgstAmt,
    SgstAmt,
    TotItemVal,
  };
}

function hasExportableStatus(sale) {
  return (
    ['Add', 'Edit'].includes(sale.sale_process) &&
    ![1, '1', true].includes(sale.del_status) &&
    !sale.cancelled &&
    !sale.irn &&
    ![sale.is_deleted, sale.deleted, sale.training, sale.is_training].some((v) =>
      [1, '1', true, 'true'].includes(v)
    ) &&
    !['cancel', 'cancelled', 'draft', 'void'].includes(String(sale.status).toLowerCase()) &&
    !sale.tax_adjustments?.length &&
    !['Cancelled', 'Void'].includes(sale.payment_status) &&
    !sale.items_return?.length &&
    !sale.einvoice?.irn
  );
}

// A single regular domestic goods invoice in the notified 1.1 format.
// Keep review metadata outside the IRP document. No network or writes.
function prepareInvoice({ sale, branch, state, now = new Date() }) {
  const base = checkSale({ sale, branch, state, now });
  const unavailable = { ...base, json: null };
  if (base.status !== 'ready') return unavailable;
  try {
    requireField(state?.enabled === true, 'offline preparation');
    requireField(
      typeof sale.sales_id === 'string' &&
        sale.sales_id === sale.sales_id.trim() &&
        !sale.sales_id.includes(' '),
      'DocDtls.No'
    );
    requireField(
      sale.date instanceof Date ||
        (typeof sale.date === 'string' &&
          /^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(sale.date)),
      'document date'
    );
    requireField(hasExportableStatus(sale), 'invoice status');
    requireField(
      sale.customer_gst_type === 'regular' &&
        (!sale.supply_type || sale.supply_type === 'B2B') &&
        [undefined, null, false, 'false', 'N'].includes(sale.reverse_charge) &&
        !sale.export &&
        !sale.charges?.length &&
        !sale.extra_discount &&
        !sale.shipping_address &&
        !sale.dispatch_from &&
        !sale.rsp &&
        !sale.igst_on_intra &&
        !sale.cess &&
        !sale.ecommerce_gstin,
      'unsupported supply'
    );
    requireField(
      sale.currencyCode === 'INR' && sale.registrationId === branch.branch_gstin_number,
      'seller or currency evidence'
    );
    const date = moment(sale.date).tz('Asia/Kolkata').startOf('day');
    const age = moment(now).tz('Asia/Kolkata').startOf('day').diff(date, 'days');
    requireField(age >= 0 && (!state.reportingWindow || age < 30), 'document date');
    const SellerDtls = party(
      branch.branch_gstin_number,
      branch.legal_name,
      branch.store_address,
      branch.city,
      branch.pincode,
      branch.state,
      'SellerDtls'
    );
    const BuyerDtls = party(
      sale.customer_gst_number,
      sale.customer_legal_name,
      sale.customer_address,
      sale.customer_city,
      sale.customer_pincode,
      sale.customer_state,
      'BuyerDtls'
    );
    BuyerDtls.Pos = stateCodeForName(sale.place_of_supply) || sale.place_of_supply;
    requireField(
      BuyerDtls.Pos === BuyerDtls.Stcd && SellerDtls.Gstin !== BuyerDtls.Gstin,
      'BuyerDtls.Pos'
    );
    const ItemList = sale.items.map((v, i) => itemRow(v, i, SellerDtls.Stcd !== BuyerDtls.Pos));
    const total = (k) => sum(ItemList.map((v) => String(v[k])));
    const RndOffAmt = fixed(sale.round_off, 'RndOffAmt');
    requireField(Math.abs(RndOffAmt) <= 99.99, 'RndOffAmt');
    const TotInvVal = fixed(sale.sales_total, 'TotInvVal');
    requireField(sum([total('TotItemVal'), String(RndOffAmt)]) === String(TotInvVal), 'TotInvVal');
    requireField(
      total('AssAmt') === nonNegative(String(sale.sales_sub_total)) &&
        total('Discount') === nonNegative(String(sale.discount)),
      'subtotal or discount'
    );
    requireField(
      sum([total('CgstAmt'), total('SgstAmt'), total('IgstAmt')]) === nonNegative(String(sale.tax)),
      'tax'
    );
    const payload = {
      Version: '1.1',
      TranDtls: { TaxSch: 'GST', SupTyp: 'B2B', RegRev: 'N', IgstOnIntra: 'N' },
      DocDtls: { Typ: 'INV', No: sale.sales_id, Dt: date.format('DD/MM/YYYY') },
      SellerDtls,
      BuyerDtls,
      ItemList,
      ValDtls: {
        AssVal: fixed(total('AssAmt'), 'AssVal'),
        CgstVal: fixed(total('CgstAmt'), 'CgstVal'),
        SgstVal: fixed(total('SgstAmt'), 'SgstVal'),
        IgstVal: fixed(total('IgstAmt'), 'IgstVal'),
        RndOffAmt,
        TotInvVal,
      },
    };
    return { ...base, json: JSON.stringify(payload) };
  } catch (error) {
    if (!(
      error instanceof InvalidEvidence ||
      error instanceof TypeError ||
      error instanceof RangeError
    ))
      throw error;
    const field = error instanceof InvalidEvidence ? error.message : 'amount';
    return {
      ...unavailable,
      status: 'blocked',
      findings: [
        ...base.findings,
        {
          code: 'EXPORT_EVIDENCE',
          severity: 'block',
          field,
          message: 'Review ' + field + ' before export.',
        },
      ],
    };
  }
}
module.exports = { prepareInvoice, hasExportableStatus };
