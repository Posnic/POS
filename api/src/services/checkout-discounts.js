'use strict';

// Inputs are the lines resolved by processSale, never a client-supplied quote.
// A replacement discount is measured against the eligible net amount. Fixed
// amounts take precedence over percentages just as they do in computeLineTax.
function review(lines, payload, previous) {
  const changes = [];
  let basis = 0;
  let afterLines = 0;
  let peak = 0;
  for (const line of lines) {
    const {
      item,
      discountAmount,
      discountPercentage,
      catalogueAmount,
      cataloguePercentage,
      baseline,
      total,
    } = line;
    basis += baseline;
    afterLines += total;
    const fixed = discountAmount > 0;
    if (
      fixed
        ? discountAmount === catalogueAmount
        : !discountPercentage || (!catalogueAmount && discountPercentage === cataloguePercentage)
    )
      continue;
    const old =
      previous?.sale_process !== 'Hold' &&
      previous?.items?.find(
        (row) => String(row.line_id || row.item_id) === String(item.line_id || item.item_id)
      );
    const oldAmount = Number(
      old?.sale_inline_discount_value ?? old?.item_discount ?? catalogueAmount
    );
    const oldPct = Number(
      old?.sale_inline_discount_pervalue ?? old?.item_discount_percentage ?? cataloguePercentage
    );
    if (
      old &&
      oldAmount === discountAmount &&
      oldPct === discountPercentage &&
      Number(old.item_quantity) === Number(item.item_quantity)
    )
      continue;
    // An entered percentage must respect the cap even on a low-value line
    // where rounding to currency precision would hide the reduction.
    const pct =
      !fixed && !catalogueAmount && cataloguePercentage < 100
        ? ((discountPercentage - cataloguePercentage) * 100) / (100 - cataloguePercentage)
        : baseline > 0
          ? ((baseline - total) * 100) / baseline
          : 100;
    peak = Math.max(peak, pct);
    changes.push({
      type: 'inline_discount',
      discount_type: fixed ? 'price' : 'percent',
      item_id: String(item.item_id),
      item_name: item.item_name || '',
      old_value: fixed ? oldAmount : oldPct,
      new_value: fixed ? discountAmount : discountPercentage,
      old_amount: oldAmount,
      new_amount: discountAmount,
      old_percentage: oldPct,
      new_percentage: discountPercentage,
    });
  }
  const extra = Number(payload.extra_discount || 0);
  const type = payload.extra_discount_type || 'price';
  const oldExtra = previous?.sale_process === 'Hold' ? 0 : Number(previous?.extra_discount || 0);
  if (extra > 0 && (extra !== oldExtra || type !== (previous?.extra_discount_type || 'price'))) {
    changes.push({
      type: 'extra_discount',
      discount_type: type,
      old_value: oldExtra,
      new_value: extra,
    });
  }
  const cartPct = type === 'percent' ? extra : afterLines > 0 ? (extra * 100) / afterLines : 0;
  const combined = basis > 0 ? ((basis - afterLines * (1 - cartPct / 100)) * 100) / basis : 0;
  return { changes, percent: Math.max(peak, cartPct, combined) };
}

// The approval token signs the canonical branch ID and a compact basket
// fingerprint together. Keep account data out of the basket calculation.
function scope(branch, payload) {
  const id = String(branch || '');
  if (!/^[a-f0-9]{24}$/i.test(id) || !Array.isArray(payload?.items) || !payload.items.length) {
    return null;
  }
  return id.toLowerCase() + '.' + basketFingerprint(payload);
}

function basketFingerprint(payload) {
  const fields = [
    'item_id',
    'line_id',
    'item_quantity',
    'item_unit',
    'sale_inline_item_price',
    'item_price_total',
    'item_price',
    'selling_price',
    'sale_inline_discount_value',
    'sale_inline_discount_pervalue',
    'item_discount',
    'item_discount_percentage',
    'discount_amount',
    'discount_percentage',
    'modifiers',
    'tax',
    'tax_type',
  ];
  const values = [
    payload.idempotencyKey,
    payload.sales_id,
    payload.customer_id,
    payload.register_id,
    payload.extra_discount,
    payload.extra_discount_type,
    payload.sales_total,
    payload.coupon_code,
    payload.redeem_points,
    payload.items.map((row) => fields.map((field) => row?.[field])),
  ];
  return require('node:crypto').createHash('sha256').update(JSON.stringify(values)).digest('hex');
}

module.exports = { review, scope };
