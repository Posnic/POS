'use strict';

const { changes, saveWithStock, trackingPolicy, checkTracking, HeldTrackingChanged } = require('../../../src/services/held-stock');

const line = (quantity, factor = 1, id = 'bread') => ({
  item_id: id, item_name: id, item_quantity: quantity, unit_conversion: { factor },
});
const repository = () => ({
  findItemById: jest.fn(async id => ({ _id: id, track_inventory: true })),
  deductStockIfAvailable: jest.fn(async () => ({ available_quantity: 3 })),
  updateStock: jest.fn(),
});

test('group lines in base units, including removed and newly added products', () => {
  const result = changes([line(1, 6), line(2), line(1, 2, 'tea')], [line(8), line(2, 4, 'coffee')]);
  expect(result).toEqual([
    { item_id: 'tea', item_name: 'tea', process: 'cancel', stock_quantity: 2 },
    { item_id: 'coffee', item_name: 'coffee', process: 'add', stock_quantity: 8 },
  ]);
  expect(changes([line(0.1), line(0.2)], [line(0.3)])).toEqual([]);
});

test('reserve only the net increase and use the atomic balance for the log', async () => {
  const repo = repository();
  const moves = changes([line(1, 6), line(3)], [line(2, 6)]);
  await saveWithStock(repo, moves, async () => {
    expect(repo.deductStockIfAvailable).toHaveBeenCalledWith('bread', 3);
    expect(moves[0].reservation.opening).toBe(6);
  });
  expect(repo.updateStock).not.toHaveBeenCalled();
});

test('a shortage on the second product releases the first reservation before payment', async () => {
  const repo = repository();
  repo.deductStockIfAvailable.mockResolvedValueOnce({ available_quantity: 0 }).mockResolvedValueOnce(null);
  const save = jest.fn();
  const moves = changes([line(1)], [line(2), line(1, 1, 'tea')]);
  await expect(saveWithStock(repo, moves, save)).rejects.toThrow('Stock changed');
  expect(save).not.toHaveBeenCalled();
  expect(repo.updateStock.mock.calls).toEqual([['bread', 1]]);
});

test.each(['DocumentNotFoundError', 'ValidationError', 'VersionError', 'MongoNetworkError'])(
  'release only after definite failure (%s)', async name => {
    const repo = repository();
    const failure = Object.assign(new Error('save failed'), { name });
    await expect(saveWithStock(repo, changes([line(1)], [line(3)]), async () => {
      throw failure;
    })).rejects.toBe(failure);
    if (name === 'MongoNetworkError') expect(repo.updateStock).not.toHaveBeenCalled();
    else expect(repo.updateStock.mock.calls).toEqual([['bread', 2]]);
  }
);

test.each([{ track_inventory: false }, { track_inventory: true, negative_stock: true }])(
  'honor existing inventory settings %j', async item => {
    const repo = repository();
    repo.findItemById.mockResolvedValue(item);
    const save = jest.fn();
    await saveWithStock(repo, changes([line(1)], [line(3)]), save);
    expect(save).toHaveBeenCalledTimes(1);
    expect(repo.deductStockIfAvailable).not.toHaveBeenCalled();
  }
);

test.each([[true, false], ['false', true], [false, 'true'], ['true', false]])(
  'refuse removal when tracking changes from %s to %s', async (before, after) => {
    const repo = repository();
    repo.findItemById.mockResolvedValue({ track_inventory: after });
    const save = jest.fn();
    const lines = [{ ...line(3), track_inventory: before }];
    await expect(saveWithStock(repo, changes(lines, []), save, trackingPolicy(lines)))
      .rejects.toThrow(HeldTrackingChanged);
    expect(save).not.toHaveBeenCalled();
    expect(repo.updateStock).not.toHaveBeenCalled();
  }
);

test('ignore legacy defaults but reject contradictory recorded flags and unavailable items', () => {
  const recorded = { ...line(1), track_inventory: 'false' };
  expect(trackingPolicy([line(1), { ...recorded, $isDefault: () => true }]).size).toBe(0);
  const policy = trackingPolicy([recorded]);
  expect(() => checkTracking(policy, 'bread', { track_inventory: false })).not.toThrow();
  expect(() => checkTracking(policy, 'bread', null)).toThrow(HeldTrackingChanged);
  const conflict = trackingPolicy([recorded, { ...recorded, track_inventory: true }, recorded]);
  expect(() => checkTracking(conflict, 'bread', recorded)).toThrow(HeldTrackingChanged);
});

test('release a prior increase when tracking changed on the second product', async () => {
  const repo = repository();
  const save = jest.fn();
  const before = [line(1), { ...line(2, 1, 'tea'), track_inventory: false }];
  await expect(saveWithStock(repo, changes(before, [line(3)]), save, trackingPolicy(before)))
    .rejects.toThrow(HeldTrackingChanged);
  expect(save).not.toHaveBeenCalled();
  expect(repo.updateStock.mock.calls).toEqual([['bread', 2]]);
});
