'use strict';
jest.mock('../../../src/services/ai-assist-physical-stock', () => ({ fromChat: jest.fn() }));
jest.mock('../../../src/services/ai-assist-transfer', () => ({ fromChat: jest.fn() }));
const registry = require('../../../src/services/ai-assist-action-registry');
const stock = require('../../../src/services/ai-assist-physical-stock');
const transfer = require('../../../src/services/ai-assist-transfer');
const entries = registry.manifest();
function fixture(entry) {
  const req = { body: { conversation_id: 'thread' } };
  const command = 'Apply 10% discount to all items';
  const preferences = {};
  const question = 'my latest sale';
  const op = { kind: entry.catalogKind || 'customer' };
  const ctx = {
    openMessageForm: jest.fn(),
    req,
    preferences,
    question,
    command,
    review: { field: 'return', goods: 'one pen' },
    catalog: { parse: jest.fn(() => op), propose: jest.fn(), reviewDiscount: jest.fn() },
    receipts: { propose: jest.fn() },
    invoicePayments: { proposal: jest.fn() },
    expenses: { propose: jest.fn() },
    cashSales: { parse: jest.fn(() => [op]), propose: jest.fn() },
    requirePurchaseAccess: jest.fn(),
    dashboardController: { ensureContext: jest.fn(() => req) },
    inventoryChat: { supplierOrder: jest.fn(() => op), startSupplierOrder: jest.fn() },
    platform: { saveMessage: jest.fn(() => 'thread') },
  };
  const calls = {
    ...(['campaign', 'supplier_message'].includes(entry.name)
      ? { [entry.name]: [ctx.openMessageForm, entry.name] }
      : {}),
    physical_stock: [stock.fromChat.mockReset(), req, command, preferences],
    stock_transfer: [transfer.fromChat.mockReset(), req, command],
    invoice_payment: [ctx.invoicePayments.proposal, req, command, question],
    expense_create: [ctx.expenses.propose, req, question, preferences, command],
    cash_sale: [ctx.cashSales.propose, req, question, [op]],
    receipt_review: [
      ctx.receipts.propose,
      req,
      question,
      { field: 'return', goods: 'one pen', mine: true, fromModel: true },
      preferences,
    ],
    supplier_order: [ctx.inventoryChat.startSupplierOrder, req, op, preferences],
    discount_items: [ctx.catalog.reviewDiscount, req, 10, 'thread'],
  };
  const catalog = [ctx.catalog.propose, req, question, op];
  const [submit, ...args] = calls[entry.name] || catalog;
  return { ctx, submit, args, services: [...Object.values(calls), catalog].map((c) => c[0]) };
}
const id = 'a'.repeat(24);
function valid(entry) {
  const replies = {
    campaign: {
      intent: 'campaign_action',
      action: { type: 'campaign', label: 'Prepare campaign draft' },
    },
    supplier_message: {
      intent: 'supplier_message_action',
      action: { type: 'supplier_message', label: 'Prepare supplier message' },
    },
    supplier_order: { intent: 'purchase_line' },
    ...Object.fromEntries(
      ['withdraw_product', 'restore_product'].map((name) => [
        name,
        {
          intent: 'catalog_review',
          catalog_kind: name === 'withdraw_product' ? 'archive' : 'restore',
          proposal: id,
          availability_review: {
            version: 1,
            itemId: id,
            from: name === 'withdraw_product',
            to: name === 'restore_product',
          },
        },
      ])
    ),
    receipt_review: { intent: 'sale_return', receipt_context: id },
    physical_stock: { intent: 'physical_stock', stock_review: id },
    stock_transfer: { intent: 'stock_transfer', transfer_review: id },
    expense_create: { intent: 'expense_action', expense_review: id },
    invoice_payment: {
      intent: 'invoice_payment_review',
      invoice_id: id,
      invoice_payment_review: 'signed',
      collection: { invoice_id: id },
    },
    cash_sale: { intent: 'cash_sale_action', cash_review: id, receipt_summary: { total: 10 } },
  };
  return {
    answer: 'Review required',
    ...(replies[entry.name] || {
      intent: 'catalog_review',
      catalog_kind: entry.catalogKind || entry.command,
      proposal: id,
    }),
  };
}
describe.each(entries)('$name', (entry) => {
  const name = entry.name;
  test('dispatches once to the designated service', async () => {
    const { ctx, submit, args, services } = fixture(entry);
    const reply = valid(entry);
    submit.mockResolvedValue(reply);
    expect(await registry.dispatch(name, [name], ctx)).toBe(reply);
    expect(submit).toHaveBeenCalledWith(...args);
    if (['discount_items', 'supplier_order', 'campaign', 'supplier_message'].includes(name))
      expect(ctx.platform.saveMessage).toHaveBeenCalledWith(ctx.req, 'thread', 'assistant', reply);
    expect(services.flatMap((fn) => fn.mock.calls)).toHaveLength(1);
  });
  test('withheld action has no effects', async () => {
    const { ctx, services } = fixture(entry);
    expect(
      await registry.dispatch(
        name,
        entries.map((e) => e.name).filter((n) => n !== name),
        ctx
      )
    ).toBeNull();
    expect(services.flatMap((fn) => fn.mock.calls)).toHaveLength(0);
    expect(ctx.platform.saveMessage).not.toHaveBeenCalled();
  });
  test('propagates failure without retry', async () => {
    const { ctx, submit } = fixture(entry);
    const error = new Error('POS unavailable');
    submit.mockRejectedValue(error);
    await expect(registry.dispatch(name, [name], ctx)).rejects.toBe(error);
    expect(submit).toHaveBeenCalledTimes(1);
  });
  test('rejects unrelated replies and mixed approval controls before saving an answer', async () => {
    for (const reply of [
      { ...valid(entry), intent: 'recorded' },
      ...[
        'invoice_review',
        'kitchen_review',
        'purchase_review',
        'sale_review',
        'setting_review',
        'purchase_return_token',
        'receipt_print',
        'restaurant_enable',
      ].map((key) => ({ ...valid(entry), [key]: id })),
      { ...valid(entry), invoice_payment_review: 'foreign', cash_review: id },
      ...(valid(entry).catalog_kind ? [{ ...valid(entry), catalog_kind: 'other' }] : []),
    ]) {
      const { ctx, submit } = fixture(entry);
      submit.mockResolvedValue(reply);
      await expect(registry.dispatch(name, [name], ctx)).rejects.toMatchObject({ statusCode: 502 });
      expect(submit).toHaveBeenCalledTimes(1);
      expect(
        ctx.platform.saveMessage.mock.calls.filter((call) => call[2] === 'assistant')
      ).toHaveLength(0);
    }
  });
  test('rejects incomplete replies', async () => {
    const { ctx, submit } = fixture(entry);
    submit.mockResolvedValue({
      ...valid(entry),
      answer: ' ',
      presentation: { version: 2, rows: [] },
    });
    await expect(registry.dispatch(name, [name], ctx)).rejects.toMatchObject({ statusCode: 502 });
    expect(submit).toHaveBeenCalledTimes(1);
  });
});
test('manifest is isolated from live bindings and provider tools', () => {
  const copy = registry.manifest();
  copy[0].components.length = 0;
  copy[0].outputSchema.required.length = 0;
  expect(registry.manifest()).toEqual(entries);
  for (const tool of Object.values(registry.tools()).flat())
    expect(tool.toolSpec).not.toHaveProperty('executionHandler');
});
test('unregistered names, mismatched operations and incomplete access are refused', async () => {
  expect(registry.available()).toEqual([]);
  expect(await registry.dispatch('unknown', ['unknown'], {})).toBeNull();
  const coupon = entries.find((e) => e.name === 'coupon_retire');
  const { ctx, submit } = fixture(coupon);
  ctx.catalog.parse.mockReturnValue({ kind: 'category' });
  expect(await registry.dispatch(coupon.name, [coupon.name], ctx)).toBeNull();
  expect(submit).not.toHaveBeenCalled();
});
test.each([
  ['withdraw_product', { availability_review: { version: 1, itemId: id, from: false, to: true } }],
  ['restore_product', { availability_review: { version: 1, itemId: id, from: true, to: false } }],
  ['receipt_review', { intent: 'sale_editor' }],
  ['receipt_review', { receipt_context: 'b'.repeat(24) }],
  ['cash_sale', { cash_review: '' }],
  ['cash_sale', { receipt_summary: {} }],
  ['invoice_payment', { collection: { invoice_id: 'b'.repeat(24) } }],
  ['campaign', { action: { type: 'supplier_message', label: 'Prepare' } }],
  ['supplier_message', { action: { type: 'supplier_message', label: 'Prepare', token: 'extra' } }],
  ['expense_create', { expense_review: 'invalid' }],
  ['add_customer', { intent: 'catalog_created', proposal: undefined }],
])('%s rejects missing or mismatched business references', async (name, patch) => {
  const entry = entries.find((item) => item.name === name);
  const { ctx, submit } = fixture(entry);
  ctx.review.id = id;
  const data = { ...valid(entry), ...patch };
  if (name === 'add_customer') delete data.proposal;
  submit.mockResolvedValue(data);
  await expect(registry.dispatch(name, [name], ctx)).rejects.toMatchObject({ statusCode: 502 });
  expect(submit).toHaveBeenCalledTimes(1);
});
test('routine creation only accepts a saved customer reference', async () => {
  const entry = entries.find((item) => item.name === 'add_customer');
  const { ctx, submit } = fixture(entry);
  const saved = {
    intent: 'catalog_created',
    catalog_kind: 'customer',
    customerId: id,
    answer: 'Created',
  };
  submit.mockResolvedValue(saved);
  expect(await registry.dispatch(entry.name, [entry.name], ctx)).toBe(saved);
});
