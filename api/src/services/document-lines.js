'use strict';

const docMath = require('./document-math');
const fingerprint = require('../utils/order-request-fingerprint');

// Both editors price a fresh branch snapshot twice. Only a matching confirmation
// yields fields for the owning repository's conditional write.
module.exports = async function reviewLines({ id, doc, data, context, reviewed, quotation = false, pricing = false }) {
  const conflict = { status: false, code: 409 };
  const invalid = { status: false, code: 422 };
  if (quotation && (doc.updated_date?.getTime() ?? null) !== (reviewed?.getTime() ?? null)) return conflict;
  const originalMarkup = quotation && doc.pricing_mode === 'markup';
  if (pricing && (!quotation || !['discount', 'markup'].includes(data.mode) ||
      typeof data.show !== 'boolean' || (data.show && data.mode !== 'markup') ||
      Object.keys(data).some(key => !['mode', 'show', 'confirm', 'reviewedAt'].includes(key)))) return invalid;
  const markup = pricing ? data.mode === 'markup' : originalMarkup;
  const switching = markup !== originalMarkup;
  if (pricing && !switching && (!markup || data.show === (doc.show_markup === true))) return invalid;
  if (quotation && (Object.hasOwn(data, 'buyerId') || (markup && (data.invoiceDiscount !== undefined || (!switching && doc.discount)))))
    return invalid;
  const changeBuyer = Object.hasOwn(data, 'buyerId');
  const rows = changeBuyer || pricing ? doc.items.map(item => ({ qty: item.qty, description: item.description || '' })) : data.lines;
  if (!Array.isArray(rows) || !rows.length) return invalid;
  const revisionOf = fields => fingerprint({ id, rows, ...(changeBuyer ? { buyerId: data.buyerId } : {}), adjustments: data.adjustments, invoiceDiscount: data.invoiceDiscount, fields: JSON.parse(JSON.stringify(fields)) });
  if (!quotation && doc.updated_date?.getTime() !== reviewed.getTime()) {
    const keys = ['items', 'subtotal', 'tax_total', 'discount', 'charges', 'charges_total', 'total', 'balance'];
    if (changeBuyer) keys.push('customer_id', 'customer_name', 'customer_phone', 'customer_email', 'customer_address', 'customer_gstin');
    const current = Object.fromEntries(keys.map(key => [key, doc[key]]));
    return data.confirm === revisionOf(current) ? { status: true } : conflict;
  }
  const keep = rows.slice(0, doc.items.length);
  const additions = rows.slice(doc.items.length);
  const retained = keep.filter(row => row?.remove !== true);
  if (keep.length !== doc.items.length || keep.some(row => !row || row.product !== undefined) ||
      (!retained.length && !additions.length) ||
      (additions.length && retained.length + additions.length > 100) ||
      additions.some(row => !row || row.remove !== undefined || (row.custom !== undefined
        ? row.product !== undefined : typeof row.product !== 'string' || !/^[a-f0-9]{24}$/.test(row.product))) ||
      [...retained, ...additions].some(row => !row || !Number.isFinite(row.qty) || row.qty <= 0 ||
        !Number.isSafeInteger(Math.round(row.qty * 1000)) || Math.round(row.qty * 1000) / 1000 !== row.qty ||
        typeof row.description !== 'string' || row.description.length > 500)) return invalid;
  // Older cart drafts may have a total or tax supplied outside the
  // document lines. Never erase that adjustment during an item edit.
  const calculate = lines => docMath.computeTotals({
    lines, charges: docMath.normalizeCharges(doc.charges), discount: doc.discount,
  });
  const normalize = (rows, useMarkup) => docMath.normalizeLines(rows, quotation ? 'quote' : 'invoice', { markup: useMarkup }).lines;
  const original = normalize(doc.items, originalMarkup);
  if (!original || original.length !== doc.items.length) return invalid;
  const previous = calculate(original);
  if (previous.total !== doc.total || previous.tax_total !== (doc.tax_total ?? 0) ||
      previous.charges.length !== (doc.charges || []).length) return { status: false, code: 412 };
  const proposed = doc.items.flatMap((item, i) => keep[i].remove === true ? [] : [{
    ...item, qty: keep[i].qty, description: keep[i].description.trim(),
  }]);
  // Switch from the stored base, never from an already marked-up price.
  // Preserve product identity, tax snapshots, quantities and charge rules.
  if (switching) {
    doc.discount = null;
    for (const line of proposed) {
      line.discount = null;
      if (markup) {
        line.base_unit_price = line.unit_price;
        line.markup = { type: 'percent', value: 0 };
      } else {
        line.unit_price = line.base_unit_price;
        delete line.base_unit_price;
        delete line.markup;
      }
    }
  }
  let buyer;
  if (changeBuyer) {
    if (!context.resolveBuyer || !context.creditAllowed || String(doc.customer_id) === data.buyerId) return invalid;
    buyer = await context.resolveBuyer(data.buyerId);
    if (!buyer) return { status: false, code: 404 };
    // Replace catalogue price decisions as a group. Never transfer an
    // override or an account-specific product discount to another buyer.
    const catalogue = proposed.filter(line => line.item_id && line.kind !== 'custom');
    const inputs = catalogue.map(line => ({ product: String(line.item_id), qty: line.qty }));
    const priced = inputs.length ? await context.priceAdditions(inputs, buyer.customer_id) : [];
    if (!priced || priced.length !== inputs.length) return { status: false, code: 424 };
    for (const [index, line] of catalogue.entries()) {
      const next = priced[index];
      if (String(next.item_id) !== String(line.item_id) || next.qty !== line.qty) return invalid;
      Object.assign(line, next, { description: line.description, barcode_id: line.barcode_id || '' });
      delete line.counter_price_override;
    }
  }
  if (additions.length) {
    const ids = new Set(proposed.map(line => String(line.item_id)));
    const catalogue = additions.filter(row => row.product);
    for (const row of catalogue) {
      if (ids.has(row.product)) return invalid;
      ids.add(row.product);
    }
    const priced = catalogue.length ? await context.priceAdditions(catalogue, doc.customer_id) : [];
    if (!priced) return { status: false, code: 424 };
    if (priced.length !== catalogue.length) return invalid;
    let next = 0;
    for (const row of additions) {
      const source = row.product ? priced[next++] : { kind: 'custom', item_id: null, barcode_id: '' };
      proposed.push({ ...source, description: row.description.trim(), qty: row.qty });
    }
  }
  const denied = { status: false, code: 403 };
  const cents = value => Number.isFinite(value) && value >= 0 &&
    Number.isSafeInteger(Math.round(value * 100)) && Math.round(value * 100) / 100 === value;
  const validDiscount = value => value === null || (value && ['amount', 'percent'].includes(value.type) &&
    cents(value.value) && (value.type !== 'percent' || value.value <= 100));
  const edits = [...retained, ...additions];
  let taxes;
  for (const [i, line] of proposed.entries()) {
    const { price, lineDiscount, custom } = edits[i];
    if (edits[i].markup !== undefined && !markup) return invalid;
    if (markup) {
      if (lineDiscount !== undefined || line.discount) return invalid;
      if (i >= retained.length) {
        line.base_unit_price = line.unit_price;
        line.markup = { type: 'percent', value: 0 };
      }
      line.unit_price = line.base_unit_price;
      if (edits[i].markup !== undefined) {
        if (!context.editPrices) return denied;
        if (!cents(edits[i].markup) || edits[i].markup > 100000) return invalid;
        line.markup = { type: 'percent', value: edits[i].markup };
      }
    }
    if (custom !== undefined) {
      if (!context.editCustom) return denied;
      if (line.kind !== 'custom' || line.item_id || typeof custom?.name !== 'string' ||
          !custom.name.trim() || custom.name.trim().length > 200 || !cents(custom.price) ||
          custom.price <= 0 || custom.price > 1000000 || !['inclusive', 'exclusive'].includes(custom.mode))
        return invalid;
      let rate = 0, name = '';
      if (custom.tax !== '') {
        taxes ??= await context.invoiceTaxes();
        const current = taxes.find(tax => tax.id === custom.tax);
        if (!current || current.rate !== custom.rate || current.name !== custom.taxName)
          return { status: false, code: 409 };
        rate = current.rate;
        name = current.name;
      }
      Object.assign(line, { item_name: custom.name.trim(), unit_price: custom.price,
        tax_name: name, tax_value: rate, tax_type: rate ? custom.mode : '' });
    }
    if (price !== undefined && price !== line.unit_price) {
      if (!context.editPrices) return denied;
      if (!line.item_id || line.kind !== 'item' || !cents(price) || price <= 0 || price > 1000000) return invalid;
      line.unit_price = price;
      line.counter_price_override = true;
    }
    if (markup) line.base_unit_price = line.unit_price;
    if (lineDiscount !== undefined) {
      if (!context.editDiscounts) return denied;
      if (!validDiscount(lineDiscount)) return invalid;
      line.discount = lineDiscount;
    }
    if (line.discount?.type === 'amount' && line.discount.value > docMath.round2(line.unit_price * line.qty))
      return invalid;
  }
  const overrides = proposed.filter(line => line.counter_price_override === true);
  if (overrides.length) {
    if (!context.editPrices) return denied;
    if (!await context.checkPrices(overrides, doc.customer_id)) return { status: false, code: 406 };
  }
  const lines = normalize(proposed, markup);
  if (!lines || lines.length !== proposed.length ||
      lines.some(line => !Number.isSafeInteger(Math.round(line.line_total * 100)))) return invalid;
  if (data.invoiceDiscount !== undefined) {
    if (!context.editDiscounts) return denied;
    if (!validDiscount(data.invoiceDiscount)) return invalid;
    doc.discount = data.invoiceDiscount;
  }
  if (data.adjustments !== undefined) {
    if (!context.editCharges) return denied;
    const charges = data.adjustments;
    if (!Array.isArray(charges) || charges.length > 20 || charges.some(c =>
      typeof c?.name !== 'string' || !c.name.trim() || c.name.trim().length > 60 ||
      ![1, -1].includes(c.sign) || !['amount', 'percent'].includes(c.type) ||
      !cents(c.value) || !c.value || (c.type === 'percent' && c.value > 100))) return invalid;
    if (!context.editDiscounts && [...charges, ...(doc.charges || [])].some(c => c.sign < 0)) return denied;
    doc.charges = charges;
  }
  const money = calculate(lines);
  const deductions = money.charges.reduce((sum, c) => sum + (c.sign === -1 ? c.computed : 0), 0);
  if (docMath.round2(deductions + (money.discount?.computed || 0)) > money.subtotal ||
      (data.adjustments !== undefined && money.charges.some(c => !c.computed))) return invalid;
  if (doc.discount?.type === 'amount' && doc.discount.value > money.subtotal) return invalid;
  if (!Number.isSafeInteger(Math.round(money.total * 100)) || money.total <= 0) return invalid;
  const items = lines.map((line, i) => ({ ...proposed[i],
    ...(markup ? { unit_price: line.unit_price, markup: line.markup } : {}), discount: line.discount,
    line_total: line.line_total, tax_amount: line.tax_amount }));
  const fields = { items, ...money, ...(quotation ? {} : { balance: money.total, ...buyer }) };
  if (pricing) Object.assign(fields, { pricing_mode: data.mode, show_markup: data.show });
  const revision = revisionOf(fields);
  if (data.confirm !== null && data.confirm !== revision) return additions.length || changeBuyer ? { status: false, code: 428 } : conflict;
  if (!context.allowLines(fields)) return { status: false, code: 403 };
  if (changeBuyer && !await context.creditAllowed(buyer.customer_id, money.total))
    return { status: false, code: 402 };
  if (data.confirm === null) return { status: true, preview: {
    ...(changeBuyer ? { buyer } : {}),
    revision, total: money.total, tax: money.tax_total, discount: money.discount?.computed || 0,
    charges: money.charges.map(c => ({ name: c.name, amount: c.computed * c.sign })),
    lines: items.map(line => ({
      ...(markup && (!pricing || data.show) ? {
        base: line.base_unit_price, percent: line.markup.value, increase: line.markup.computed,
      } : {}),
      name: line.item_name, price: line.unit_price, tax: line.tax_amount, taxType: line.tax_type,
      total: line.line_total, discount: line.discount?.computed || 0,
    })),
  } };
  // A visibility-only save must not rewrite or normalize the stored lines.
  return { fields: pricing && !switching ? { show_markup: data.show } : fields };
};
