'use strict';
const registry = require('../../../src/services/ai-assist-action-registry');
const all = registry.manifest();
const context = {
  enabled: true,
  actions: ['campaign', 'supplier_message', 'stock_count', 'sale_checkout', 'sale_draft'],
  permissions: () => true,
  checks: Object.fromEntries(
    [
      'campaignMessaging',
      'insights',
      'invoices',
      'expenses',
      'purchasing',
      'loyalty',
      'coupons',
      'financials',
      'retail',
    ].map((key) => [key, () => true])
  ),
};
test('closed access and omitted checks cannot advertise a gated workflow', () => {
  expect(registry.available({ enabled: false })).toEqual([]);
  expect(registry.available({ ...context, checks: {}, actions: [] })).not.toEqual(
    expect.arrayContaining(['invoice_payment'])
  );
  expect(registry.available({ ...context, permissions: () => false, checks: {} })).toEqual([]);
  expect(registry.toolName('unknown')).toBeUndefined();
  expect(registry.available(context)).toHaveLength(28);
  expect(Object.keys(registry.catalogKinds)).toHaveLength(17);
  expect(registry.catalogKinds.restore_product).toBe('restore');
  expect(registry.available(context)).toContain('restore_product');
  for (const denied of ['item.read', 'item.write'])
    expect(
      registry.available({
        ...context,
        permissions: (resource, verb) => resource + '.' + verb !== denied,
      })
    ).not.toContain('restore_product');
});
test('receipt scope and operation are request-local', () => {
  const receipt = (operation, target) =>
    registry.manifest(operation, new Set([target])).find((e) => e.name === 'receipt_review')
      .inputSchema.json;
  const returns = receipt('return', 'latest');
  const editor = receipt('editor', 'current');
  const call = {
    name: 'receipt_review',
    input: { operation: 'return', target: 'latest', goods: '2 pens' },
  };
  expect(registry.decode(call, returns)).toBeTruthy();
  expect(registry.decode(call, editor)).toBeNull();
  expect(
    registry.decode({ ...call, input: { operation: 'return', target: 'current' } }, returns)
  ).toBeNull();
  expect(editor.properties).not.toHaveProperty('goods');
});
test.each(all)('$name requires every gate and only accepts declared fields', (entry) => {
  const {
    name,
    command,
    action,
    permissions,
    checks,
    inputSchema: { json: schema },
  } = entry;
  expect(registry.toolName(command)).toBe(name);
  expect(permissions.length + checks.length).toBeGreaterThan(0);
  expect(registry.available(context)).toContain(name);
  for (const denied of permissions)
    expect(
      registry.available({ ...context, permissions: (r, v) => r + '.' + v !== denied })
    ).not.toContain(name);
  for (const key of checks)
    expect(
      registry.available({ ...context, checks: { ...context.checks, [key]: () => false } })
    ).not.toContain(name);
  if (action) expect(registry.available({ ...context, actions: [] })).not.toContain(name);
  const input = Object.fromEntries(
    schema.required.map((key) => [key, schema.properties[key].enum?.[0] || '1'])
  );
  expect(registry.decode({ name, input }, schema)).toEqual({ command, arguments: input });
  expect(registry.decode({ name, input: { ...input, unexpected: 'x' } }, schema)).toBeNull();
  for (const [key, field] of Object.entries(schema.properties)) {
    for (const invalid of [false, {}, [], null, 1, '  ', ...(field.enum ? ['invalid'] : [])])
      expect(registry.decode({ name, input: { ...input, [key]: invalid } }, schema)).toBeNull();
    if (schema.required.includes(key)) {
      const copy = { ...input };
      delete copy[key];
      expect(registry.decode({ name, input: copy }, schema)).toBeNull();
    }
  }
});

test('malformed grants cannot expose actions, including tools gated only by a module check', () => {
  const checks = Object.keys(context.checks);
  for (const value of ['false', 1, {}, Promise.resolve(true)]) {
    expect(registry.available({ ...context, enabled: value })).toEqual([]);
    expect(
      registry.available({
        ...context,
        permissions: () => value,
        checks: Object.fromEntries(checks.map((key) => [key, () => value])),
      })
    ).toEqual([]);
  }
  expect(registry.available({ ...context, checks: Object.create(context.checks) })).not.toContain(
    'supplier_order'
  );
});
