'use strict';

// Only allow output variants produced by this POS handler. A review is never
// a posting acknowledgement, even when the provider asks to skip approval.
const text = { type: 'string', pattern: '\\S' };
const id = { type: 'string', pattern: '^[0-9a-fA-F]{24}$' };
const record = { type: 'object', minProperties: 1 };
const controls = [
  'action',
  'cash_review',
  'expense_review',
  'invoice_payment_review',
  'transfer_review',
  'stock_review',
  'proposal',
  'refund_request',
  'availability_review',
  'invoice_review',
  'kitchen_review',
  'purchase_review',
  'sale_review',
  'setting_review',
  'purchase_return_token',
  'receipt_print',
  'restaurant_enable',
];
const responses = {
  physical_stock: { physical_stock: { optional: { stock_review: text } } },
  stock_transfer: { stock_transfer: { optional: { transfer_review: text } } },
  expense_create: { expense_help: {}, expense_action: { required: { expense_review: id } } },
  supplier_order: { purchase_line: {} },
  invoice_payment: {
    receipt_help: {},
    invoice_lookup: {},
    invoice_receipt_check: { required: { invoice_id: id } },
    invoice_payment_details: {},
    invoice_payment_review: {
      required: { invoice_payment_review: text, invoice_id: id, collection: record },
    },
  },
  cash_sale: {
    sale_item_search: { required: { item_picker: record } },
    cash_sale_action: { required: { cash_review: id, receipt_summary: record } },
  },
  receipt_review: {
    receipt_help: {},
    sale_editor: { required: { receipt_context: id } },
    sale_return: { required: { receipt_context: id }, optional: { refund_request: record } },
  },
};

function variants(name, kind) {
  if (name === 'campaign' || name === 'supplier_message') {
    const action = {
      type: 'object',
      required: ['type', 'label'],
      additionalProperties: false,
      properties: { type: { const: name }, label: text },
    };
    return { [name + '_action']: { required: { action } } };
  }
  if (Object.hasOwn(responses, name)) return responses[name];
  const catalog = kind || { add_customer: 'customer', discount_items: 'discount' }[name];
  if (!catalog) throw Error('Missing response contract for ' + name);
  const required = { catalog_kind: { const: catalog } };
  const availability = ['archive', 'restore'].includes(catalog);
  return {
    catalog_review: availability
      ? { required: { ...required, proposal: id, availability_review: record } }
      : { required, optional: { proposal: id } },
    ...(name === 'discount_items' ? {} : { catalog_existing: { required } }),
    ...(name === 'add_customer'
      ? { catalog_created: { required: { ...required, customerId: id } } }
      : {}),
  };
}

function matches(value, rule) {
  if (rule === false) return false;
  if (rule.const !== undefined) return value === rule.const;
  if (rule.type === 'string')
    return typeof value === 'string' && new RegExp(rule.pattern).test(value);
  if (rule.type === 'object' && rule.properties)
    return (
      !!value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      rule.required.every(
        (key) => Object.hasOwn(value, key) && matches(value[key], rule.properties[key])
      ) &&
      Object.keys(value).every((key) => Object.hasOwn(rule.properties, key))
    );
  return (
    rule.type === 'object' &&
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length >= rule.minProperties
  );
}

function bindReply(name, kind) {
  const options = variants(name, kind);
  const rules = Object.entries(options).map(([intent, { required = {}, optional = {} }]) => {
    const properties = { intent: { const: intent }, ...required, ...optional };
    for (const field of controls) if (!Object.hasOwn(properties, field)) properties[field] = false;
    return { required: ['intent', ...Object.keys(required)], properties };
  });
  const schema = {
    type: 'object',
    required: ['intent'],
    oneOf: rules,
    anyOf: [
      ...['answer', 'summary'].map((key) => ({ required: [key], properties: { [key]: text } })),
      {
        required: ['presentation'],
        properties: {
          presentation: {
            type: 'object',
            required: ['version', 'rows'],
            properties: { version: { const: 1 }, rows: { type: 'array' } },
          },
        },
      },
    ],
  };
  function verifyReply(data, ctx) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
    const rule = rules.find((row) => row.properties.intent.const === data.intent);
    if (!rule || !rule.required.every((key) => Object.hasOwn(data, key))) return false;
    for (const [key, field] of Object.entries(rule.properties))
      if (Object.hasOwn(data, key) && !matches(data[key], field)) return false;
    if (name === 'receipt_review' && data.intent !== 'receipt_help') {
      if (data.intent !== (ctx?.review?.field === 'return' ? 'sale_return' : 'sale_editor'))
        return false;
      if (ctx?.review?.id && String(ctx.review.id) !== data.receipt_context) return false;
    }
    if (data.availability_review) {
      const { version, itemId, from, to } = data.availability_review;
      const enabling = data.catalog_kind === 'restore';
      if (version !== 1 || !matches(itemId, id) || from !== !enabling || to !== enabling)
        return false;
    }
    if (data.intent === 'invoice_payment_review' && data.collection.invoice_id !== data.invoice_id)
      return false;
    return (
      ['answer', 'summary'].some((k) => Object.hasOwn(data, k) && matches(data[k], text)) ||
      (Object.hasOwn(data, 'presentation') &&
        data.presentation?.version === 1 &&
        Array.isArray(data.presentation.rows))
    );
  }
  return { schema, verifyReply };
}
module.exports = { bindReply };
