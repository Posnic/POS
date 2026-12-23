const SettingModel = require('../../../src/models/setting.model');

function setup(branch) {
  const model = Object.assign(Object.create(SettingModel.prototype), {
    licenseId: 'shop',
    branchId: 'active',
    normalizeId: (id) => id,
  });
  const branches = { findOne: jest.fn(async () => branch), updateOne: jest.fn() };
  const customers = {
    findOne: jest.fn(async (query) => {
      if (query.license !== 'shop') throw new Error('Missing scope');
      if (query._id === 'current') return { _id: 'current', name: 'Configured' };
      if (
        query._id === 'walk' ||
        (query.branch_id === 'active' && query.name?.$regex.test('Walk-in Customer'))
      ) {
        return { _id: 'walk', name: 'Walk-in Customer' };
      }
      return null;
    }),
    insertOne: jest.fn(),
  };
  model.getCollection = async (name) => ({ customers, branches })[name];
  return { model, customers, branches };
}

test('checkout ignores a cached ID from before demo reset and uses current branch fields', async () => {
  const { model, customers, branches } = setup({
    default_customer: 'current',
    sales_customer_fields: ['phone'],
  });
  const result = await model.getDefaultCustomer('old', { checkout: true });
  expect(result.data.customer_id).toBe('current');
  expect(result.data.sales_customer_fields).toEqual(['phone']);
  expect(branches.findOne.mock.calls[0][0]).toEqual({ _id: 'active', license: 'shop' });
  expect(customers.findOne).toHaveBeenCalledTimes(1);
  expect(branches.updateOne).not.toHaveBeenCalled();
});

test('stale branch pointer reuses only this branch walk-in and guards concurrent edits', async () => {
  const { model, customers, branches } = setup({ default_customer: 'old' });
  const result = await model.getDefaultCustomer('old', { checkout: true });
  expect(result.data.customer_id).toBe('walk');
  expect(customers.insertOne).not.toHaveBeenCalled();
  expect(branches.updateOne.mock.calls[0][0]).toEqual({
    _id: 'active',
    license: 'shop',
    default_customer: 'old',
  });
});

test('missing branch and explicit missing customer cannot create or change defaults', async () => {
  const { model, customers, branches } = setup(null);
  expect((await model.getDefaultCustomer('old', { checkout: true })).status).toBe(false);
  expect((await model.getDefaultCustomer('old')).message).toBe('Customer not found');
  expect(customers.insertOne).not.toHaveBeenCalled();
  expect(branches.updateOne).not.toHaveBeenCalled();
});

test('explicit lookups reject structured IDs before querying customers', async () => {
  const { model, customers, branches } = setup({ default_customer: 'current' });
  for (const id of [{}, ['current']]) {
    expect((await model.getDefaultCustomer(id)).status).toBe(false);
  }
  expect(customers.findOne).not.toHaveBeenCalled();
  expect(branches.updateOne).not.toHaveBeenCalled();
});
