const { ObjectId } = require('mongodb');
const { localDate, journalId, drain } = require('../../../src/services/customer-birthday-worker');
const { cleanFields, cleanBirthday } = require('../../../src/services/customer-messaging-options');
function fixture() {
  const branch = { _id: new ObjectId(), license: new ObjectId(), time_zone: 'Asia/Calcutta' };
  const actor = {
    _id: new ObjectId(),
    license: branch.license,
    usertype: 'super_admin',
    branch_id: branch._id,
  };
  const setting = {
    _id: new ObjectId(),
    license: branch.license,
    branch_id: branch._id,
    whatsapp_enabled: true,
    birthday: {
      enabled: true,
      user_id: actor._id,
      time: '09:00',
      message: 'Happy birthday, {name}!',
    },
  };
  const customer = {
    _id: new ObjectId(),
    phone: '+919000000000',
    name: '$& Example',
    date_of_birth: '1990-12-11',
  };
  const logs = new Map();
  let customerQuery;
  const cursor = (rows) => ({
    limit() {
      return this;
    },
    sort() {
      return this;
    },
    async toArray() {
      return rows;
    },
  });
  const db = {
    collection(name) {
      if (name === 'messaging_settings')
        return {
          find(q) {
            expect(q).toMatchObject({ 'birthday.enabled': true, whatsapp_enabled: true });
            return cursor(setting.birthday.enabled && setting.whatsapp_enabled ? [setting] : []);
          },
          async updateOne(q, u) {
            Object.assign(setting, u.$set);
          },
        };
      if (name === 'branches')
        return {
          async findOne(q) {
            expect(q.license).toEqual(branch.license);
            expect(q._id).toEqual(branch._id);
            return branch;
          },
        };
      if (name === 'users')
        return {
          async findOne(q) {
            expect(q.license).toEqual(branch.license);
            return actor;
          },
        };
      if (name === 'customers')
        return {
          find(q) {
            customerQuery = q;
            return cursor([customer]);
          },
        };
      if (name === 'campaign_sends')
        return {
          async insertOne(row) {
            if (logs.has(row._id)) throw Object.assign(new Error(), { code: 11000 });
            logs.set(row._id, row);
          },
          async updateOne(q, u) {
            Object.assign(logs.get(q._id), u.$set);
          },
        };
      throw new Error(name);
    },
  };
  return { db, branch, actor, setting, customer, logs, query: () => customerQuery };
}
test('field options are allowlisted and birthday settings default to explicit consent', () => {
  expect(cleanFields(['phone', 'date_of_birth', 'phone'])).toEqual(['phone', 'date_of_birth']);
  expect(() => cleanFields(['password'])).toThrow();
  expect(() => cleanBirthday({ enabled: true, time: '09:00', message: '' })).toThrow();
  expect(() => cleanBirthday({ enabled: true, time: '25:00', message: 'Hi' })).toThrow();
  expect(() => cleanBirthday({ time: '09:00', message: 'Hi' })).toThrow();
  expect(cleanBirthday({ enabled: false, time: '09:00', message: '' }).enabled).toBe(false);
});
test('birthday follows branch local day including leap day', () => {
  expect(localDate(new Date('2026-12-10T20:00:00Z'), 'Asia/Calcutta')).toEqual({
    day: '2026-12-11',
    time: '01:30',
    suffix: '12-11',
  });
  expect(localDate(new Date('2028-02-29T12:00:00Z'), 'UTC').suffix).toBe('02-29');
  expect(journalId('a', 'b', 'c', '2026-12-11')).not.toBe(journalId('a', 'd', 'c', '2026-12-11'));
});
test('claims before dispatch; repeat tick and restart do not send again', async () => {
  const f = fixture();
  const send = jest.fn(async (_b, _p, text) => {
    expect(f.logs.size).toBe(1);
    expect(text).toBe('Happy birthday, $& Example!');
    return { ok: true };
  });
  const options = { now: new Date('2026-12-11T05:00:00Z'), send };
  await drain(f.db, options);
  await drain(f.db, options);
  f.setting.birthday_progress = {};
  await drain(f.db, options);
  expect(send).toHaveBeenCalledTimes(1);
  expect(f.query().license).toEqual(f.branch.license);
  expect(f.query().$and[0].$or[1].branch_id).toEqual(f.branch._id);
  expect(f.query()['preferences.whatsappNotifications']).toEqual({ $ne: false });
  expect(new RegExp(f.query().date_of_birth.$regex).test('1990-12-11')).toBe(true);
  expect(new RegExp(f.query().date_of_birth.$regex).test('1990-12-12')).toBe(false);
});
test('disabled, before send time, revoked grant and removed branch access do not send', async () => {
  for (const change of [
    (f) => (f.setting.birthday.enabled = false),
    (f) => (f.setting.whatsapp_enabled = false),
    (f) => (f.setting.birthday.time = '22:00'),
    (f) => (f.actor.usertype = 'cashier'),
    (f) => (f.actor.branch_id = new ObjectId()),
  ]) {
    const f = fixture();
    change(f);
    const send = jest.fn();
    await drain(f.db, { now: new Date('2026-12-11T05:00:00Z'), send });
    expect(send).not.toHaveBeenCalled();
  }
});
test('uncertain network failure is recorded and not blindly resent', async () => {
  const f = fixture();
  const send = jest.fn(async () => {
    throw new Error('timeout');
  });
  await drain(f.db, { now: new Date('2026-12-11T05:00:00Z'), send });
  f.setting.birthday_progress = {};
  await drain(f.db, { now: new Date('2026-12-11T05:00:00Z'), send });
  expect(send).toHaveBeenCalledTimes(1);
  expect([...f.logs.values()][0].status).toBe('needs_review');
});
