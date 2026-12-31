const units = require('../../../src/helpers/selling-units');
const { netChanges, stockUnits } = require('../../../src/helpers/parked-stock-units');
const pipe = {
  unit: 'm',
  selling_price: 100,
  selling_units: [{ unit: 'ft', factor: 0.3048, price: 32 }],
};

test('a held box and its reversal preserve all nine stock decimals', () => {
  const line = {
    unit_conversion: { unit: 'Box', base_unit: 'kg', factor: 0.45359237, whole_units: true },
  };
  const change = units.stockChange(line, 1, 2);
  const forward = netChanges([{ item_id: 'a', stock_quantity: change, process: 'add' }]).get('a');
  expect(stockUnits(forward)).toBe(-0.45359237);
  expect(units.stockBalance(1.546407639, stockUnits(forward))).toBe(1.092815269);
  expect(units.stockBalance(1.092815269, -stockUnits(forward))).toBe(1.546407639);
  expect(units.stockChange(line, 2, 1)).toBe(change);
  expect(stockUnits(-305)).toBe(-0.305);
  expect(stockUnits(6000)).toBe(6);
});

test('mixed pack changes net by product before conversion to the recovery format', () => {
  const net = netChanges([
    { item_id: 'a', stock_quantity: 100000000, process: 'add' },
    { item_id: 'b', item_quantity: 3, process: 'cancel' },
    { item_id: 'a', stock_quantity: 0.000000001, process: 'add' },
    { item_id: 'a', stock_quantity: 100000000, process: 'cancel' },
  ]);
  expect(stockUnits(net.get('a'))).toBe(-0.000000001);
  expect(net.get('b')).toBe(3000);
  for (const amount of [NaN, Infinity, 0, -1, 1e-10, Number.MAX_SAFE_INTEGER]) {
    expect(() => netChanges([{ item_id: 'a', stock_quantity: amount, process: 'add' }])).toThrow();
  }
});

test('editing a repeating conversion uses the difference of the two line totals', () => {
  const line = { unit_conversion: { factor: 1 / 3 } };
  expect(units.stockChange(line, 1, 2)).toBe(0.333333334);
  expect(units.stockChange(line, 2, 1)).toBe(0.333333334);
  expect(units.stockChange(line, 2, 3)).toBe(0.333333333);
});

test('feet use an explicit conversion and returns retain the sale snapshot', () => {
  const snapshot = units.resolve(pipe, 'ft');
  expect(snapshot).toMatchObject({ unit: 'ft', base_unit: 'm', factor: 0.3048, price: 32 });
  expect(units.stockQuantity({ unit_conversion: snapshot }, 10)).toBe(3.048);
  expect(units.stockQuantity({ unit_conversion: snapshot }, 2)).toBe(0.6096);
  expect(
    units.resolve({ ...pipe, selling_units: [] }, 'ft', { unit_conversion: snapshot })
  ).toEqual(snapshot);
  expect(() => units.resolve(pipe, 'm', { unit_conversion: snapshot })).toThrow(
    /original selling unit/
  );
});
test('base-unit and historical lines retain their quantity convention', () => {
  expect(units.resolve(pipe, 'm').factor).toBe(1);
  expect(units.stockQuantity({ item_quantity: 2.5 })).toBe(2.5);
  expect(() => units.resolve(pipe, 'ft', { item_unit: 'm' })).toThrow();
});
test('invalid or duplicate configurations cannot silently change stock', () => {
  for (const value of [
    [{ unit: 'm', factor: 1 }],
    [{ unit: 'ft', factor: 0 }],
    [{ unit: 'ft', factor: -1 }],
    [{ unit: 'ft', factor: 0.3048, price: -5 }],
  ]) {
    expect(() => units.normalize(value, 'm')).toThrow();
  }
  expect(() => units.resolve(pipe, 'yard')).toThrow();
  expect(units.normalize([{ unit: 'ft', factor: 0.3048, price: '' }], 'm')[0].price).toBe(null);
});

test('removing the last alternate unit rejects stale new sales without changing historical conversions', () => {
  const saved = units.resolve(pipe, 'ft');
  for (const product of [{ ...pipe, selling_units: [] }, { unit: 'm' }]) {
    expect(() => units.resolve(product, 'ft')).toThrow(/no longer configured/);
    expect(units.resolve(product, undefined)).toEqual({ unit: 'm', base_unit: 'm', factor: 1 });
    expect(units.resolve(product, 'm').factor).toBe(1);
    expect(units.resolve(product, 'ft', { unit_conversion: saved })).toEqual(saved);
    expect(units.stockQuantity({ unit_conversion: saved }, 10)).toBe(3.048);
  }
});

test('whole lengths reject fractions and keep their constraint after catalogue changes', () => {
  const product = {
    unit: 'm',
    selling_units: [{ unit: 'length', factor: 6, price: 550, whole_units: true }],
  };
  const snapshot = units.resolve(product, 'length');
  expect(units.stockQuantity({ unit_conversion: snapshot }, 2)).toBe(12);
  expect(() => units.stockQuantity({ unit_conversion: snapshot }, 0.5)).toThrow(/whole number/);
  const old = units.resolve({ unit: 'm' }, 'length', { unit_conversion: snapshot });
  expect(old.whole_units).toBe(true);
});

test('refund quantities use the purchased conversion and selected quantity', () => {
  const unit_conversion = units.resolve(pipe, 'ft');
  const line = { item_quantity: 2, item_unit: 'ft', unit_conversion };
  expect(units.returnUnit(line)).toEqual({ unit: 'ft', base: { quantity: 0.6096, unit: 'm' } });
  expect(units.returnUnit({ ...line, item_quantity: 0.125 }).base.quantity).toBe(0.0381);
  expect(units.returnUnit({ ...line, item_unit: 'Pc' })).toEqual({ unit: 'Pc' });
  expect(units.returnUnit({ item_unit: 'qty' })).toEqual({});
  expect(units.returnUnit({ item_unit: 'kg', item_quantity: 0.5 })).toEqual({ unit: 'kg' });
  expect(units.returnUnit({ ...line, unit_conversion: { ...unit_conversion, factor: 0 } })).toEqual(
    { unit: 'ft' }
  );
});

test('held pack validation agrees for previews and hydrated lines and checks the current factor', () => {
  const {
    validParkedLines,
    matchesParkedMeasurement,
  } = require('../../../src/helpers/counter-measurement');
  const piece = {
    item_id: 'product',
    line_id: 'pack_a',
    item_quantity: 1,
    item_unit: 'Pc',
    unit_conversion: { unit: 'Pc', base_unit: 'Pc', factor: 1, whole_units: true },
  };
  const box = {
    ...piece,
    line_id: 'pack_b',
    item_unit: 'Box',
    unit_conversion: { ...piece.unit_conversion, unit: 'Box', factor: 6 },
  };
  const product = { unit: 'Pc', selling_units: [{ unit: 'Box', price: 210, factor: 6 }] };
  for (const line of [box, Object.create(box)]) {
    expect(validParkedLines([piece, line])).toBe(true);
    expect(matchesParkedMeasurement(line, product)).toBe(true);
    expect(matchesParkedMeasurement(line, { ...product, selling_units: [] })).toBe(false);
    expect(matchesParkedMeasurement(line, { ...product, item_weight_machine_based: true })).toBe(
      false
    );
  }
  product.selling_units[0].factor = 5;
  expect(matchesParkedMeasurement(box, product)).toBe(false);
  expect(validParkedLines([piece, { ...box, line_id: piece.line_id }])).toBe(false);
  expect(validParkedLines([piece, { ...piece, line_id: box.line_id }])).toBe(false);
  expect(validParkedLines([{ ...box, item_quantity: 0.5 }])).toBe(false);
  expect(validParkedLines([{ ...box, line_id: undefined }])).toBe(false);
});
