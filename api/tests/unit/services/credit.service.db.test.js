'use strict';

/*
 * DB-level tests for credit settings, the credit-limit check, outstanding
 * customers and the reminder engine. The transaction ledger's aggregate is
 * stubbed with canned rows; the messaging service is mocked so no real message
 * is sent. Proves the limit maths against real dues, and that reminders send,
 * skip the phone-less, and never remind a customer twice in a day.
 */

jest.mock('../../../src/services/messaging.service', () =>
  jest.fn().mockImplementation(() => ({
    sendSms: jest.fn().mockResolvedValue({ ok: true }),
    sendWhatsapp: jest.fn().mockResolvedValue({ ok: true }),
  }))
);

const { ObjectId } = require('mongodb');
const BaseModel = require('../../../src/models/base.model');
const CreditService = require('../../../src/services/credit.service');

function matches(doc, query) {
  return Object.keys(query).every((k) => {
    const qv = query[k];
    const dv = doc[k];
    if (qv && typeof qv === 'object' && !(qv instanceof ObjectId)) {
      if ('$ne' in qv) return dv !== qv.$ne;
      if ('$in' in qv) return qv.$in.map(String).includes(String(dv));
      if ('$gt' in qv) return Number(dv) > Number(qv.$gt);
    }
    return String(dv) === String(qv);
  });
}

function makeCollection(seed = [], aggResult = null) {
  const docs = seed.map((d) => ({ ...d }));
  return {
    _docs: docs,
    find(q) {
      return { toArray: async () => docs.filter((d) => matches(d, q)) };
    },
    async findOne(q) {
      return docs.find((d) => matches(d, q)) || null;
    },
    async insertOne(doc) {
      const _id = doc._id || new ObjectId();
      docs.push({ ...doc, _id });
      return { insertedId: _id };
    },
    async updateOne(q, update, opts = {}) {
      let doc = docs.find((d) => matches(d, q));
      if (!doc && opts.upsert) {
        doc = { ...q };
        if (update.$setOnInsert) Object.assign(doc, update.$setOnInsert);
        docs.push(doc);
      }
      if (doc && update.$set) Object.assign(doc, update.$set);
      return { matchedCount: doc ? 1 : 0 };
    },
    aggregate() {
      return {
        async toArray() {
          return aggResult || [];
        },
      };
    },
  };
}
function makeDb(c) {
  return { collection: (n) => c[n] || (c[n] = makeCollection()) };
}

const CUST = '64f000000000000000000001';
const BRANCH = '64f0000000000000000000b1';

describe('CreditService settings + limit', () => {
  let svc;
  beforeEach(() => {
    svc = new CreditService();
    BaseModel.license = 'lic-test';
  });
  afterEach(() => {
    BaseModel.getDb = undefined;
  });

  test('saveSettings then getSettings round-trips', async () => {
    const cs = makeCollection([]);
    BaseModel.getDb = jest.fn().mockResolvedValue(
      makeDb({
        credit_settings: cs,
        branches: makeCollection([
          { _id: new ObjectId(BRANCH), license: 'lic-test', currency: 'INR' },
        ]),
      })
    );
    await svc.saveSettings(BRANCH, {
      reviewed_outlet: { branch: BRANCH, code: 'INR', digits: 2 },
      default_credit_limit: 5000,
      credit_terms_days: 15,
      reminder_enabled: true,
      reminder_channel: 'whatsapp',
      reminder_min_due: 100,
    });
    const out = await svc.getSettings(BRANCH);
    expect(out.default_credit_limit).toBe(5000);
    expect(out.reminder_channel).toBe('whatsapp');
    expect(out.reminder_enabled).toBe(true);
  });

  const creditDb = (customers, transaction) =>
    makeDb({
      customers,
      transaction,
      credit_settings: makeCollection([]),
      branches: makeCollection([
        { _id: new ObjectId(BRANCH), license: 'lic-test', currency: 'INR' },
      ]),
    });
  const debt = (due, code = 'INR', digits = 2) => ({
    _id: { customer: new ObjectId(CUST), unit: { code, digits } },
    due,
  });

  test.each([
    [debt(100), debt(150, 'USD')],
    [debt(150, 'USD')],
    [debt(150, 'INR', 0)],
    [debt(150, null, null)],
  ])('never reports a combined credit amount for unverifiable debt %#', async (...rows) => {
    const customers = makeCollection([
      { _id: new ObjectId(CUST), license: 'lic-test', creditLimit: 500 },
    ]);
    BaseModel.getDb = jest.fn().mockResolvedValue(creditDb(customers, makeCollection([], rows)));
    const result = await svc.checkCreditLimit(CUST, 200, BRANCH);
    expect(result).toMatchObject({ allowed: false, code: 'CREDIT_CURRENCY_REVIEW' });
    expect(result.outstanding).toBeUndefined();
    expect(result.wouldBe).toBeUndefined();
  });

  test('checkCreditLimit blocks over the customer limit, allows under', async () => {
    const customers = makeCollection([
      {
        _id: new ObjectId(CUST),
        license: 'lic-test',
        name: 'Asha',
        creditLimit: 10000,
        creditLimitUnit: { amount: 10000, currencyCode: 'INR', currencyDigits: 2 },
      },
    ]);
    const txn = makeCollection([], [debt(6000)]); // outstanding 6000
    BaseModel.getDb = jest.fn().mockResolvedValue(creditDb(customers, txn));

    const over = await svc.checkCreditLimit(CUST, 5000, BRANCH); // 6000+5000 > 10000
    expect(over.allowed).toBe(false);
    const under = await svc.checkCreditLimit(CUST, 3000, BRANCH); // 6000+3000 <= 10000
    expect(under.allowed).toBe(true);
  });

  test('checkCreditLimit is unlimited when no limit is set', async () => {
    const customers = makeCollection([
      { _id: new ObjectId(CUST), license: 'lic-test', creditLimit: 0 },
    ]);
    const txn = makeCollection([], [debt(99999)]);
    BaseModel.getDb = jest.fn().mockResolvedValue(creditDb(customers, txn));
    const r = await svc.checkCreditLimit(CUST, 100000, BRANCH);
    expect(r.allowed).toBe(true);
  });
});

describe('CreditService reminders', () => {
  let svc;
  beforeEach(() => {
    svc = new CreditService();
    BaseModel.license = 'lic-test';
  });
  afterEach(() => {
    BaseModel.getDb = undefined;
  });

  function reminderDb(over = {}) {
    const customers = makeCollection([
      {
        _id: new ObjectId(CUST),
        license: 'lic-test',
        name: 'Asha',
        phone: '+919812345678',
        ...over,
      },
    ]);
    const txn = makeCollection(
      [],
      [
        {
          _id: { customer: new ObjectId(CUST), unit: { code: 'INR', digits: 2 } },
          name: 'Asha',
          due: 500,
          canRemind: true,
        },
      ]
    );
    const settings = makeCollection([
      {
        license: 'lic-test',
        branch_id: new ObjectId(BRANCH),
        reminder_enabled: true,
        reminder_channel: 'sms',
        reminder_min_due: 0,
        currency: '₹',
      },
    ]);
    const reminders = makeCollection([]);
    return { customers, txn, settings, reminders };
  }

  test('sendReminder sends and logs when the customer owes money', async () => {
    const db = reminderDb();
    BaseModel.getDb = jest.fn().mockResolvedValue(
      makeDb({
        branches: makeCollection([
          { _id: new ObjectId(BRANCH), license: 'lic-test', currency: 'INR' },
        ]),
        customers: db.customers,
        transaction: db.txn,
        credit_settings: db.settings,
        reminder_sends: db.reminders,
      })
    );
    const r = await svc.sendReminder(CUST, { branchId: BRANCH });
    expect(r.status).toBe(true);
    expect(r.data.status).toBe('sent');
    expect(db.reminders._docs).toHaveLength(1);
    expect(db.reminders._docs[0].status).toBe('sent');
  });

  test('a dry run logs but sends nothing', async () => {
    const db = reminderDb();
    BaseModel.getDb = jest.fn().mockResolvedValue(
      makeDb({
        branches: makeCollection([
          { _id: new ObjectId(BRANCH), license: 'lic-test', currency: 'INR' },
        ]),
        customers: db.customers,
        transaction: db.txn,
        credit_settings: db.settings,
        reminder_sends: db.reminders,
      })
    );
    const r = await svc.sendReminder(CUST, { branchId: BRANCH, dryRun: true });
    expect(r.data.status).toBe('dry_run');
  });

  test('a customer with no phone is skipped', async () => {
    const db = reminderDb({ phone: '' });
    BaseModel.getDb = jest.fn().mockResolvedValue(
      makeDb({
        branches: makeCollection([
          { _id: new ObjectId(BRANCH), license: 'lic-test', currency: 'INR' },
        ]),
        customers: db.customers,
        transaction: db.txn,
        credit_settings: db.settings,
        reminder_sends: db.reminders,
      })
    );
    const r = await svc.sendReminder(CUST, { branchId: BRANCH });
    expect(r.data.status).toBe('skipped_nophone');
  });

  test('runReminders reminds each once, and not twice in a day', async () => {
    const db = reminderDb();
    BaseModel.getDb = jest.fn().mockResolvedValue(
      makeDb({
        branches: makeCollection([
          { _id: new ObjectId(BRANCH), license: 'lic-test', currency: 'INR' },
        ]),
        customers: db.customers,
        transaction: db.txn,
        credit_settings: db.settings,
        reminder_sends: db.reminders,
      })
    );
    const now = new Date('2026-08-15T10:00:00Z');
    const first = await svc.runReminders(BRANCH, { now });
    expect(first.data.sent).toBe(1);
    const second = await svc.runReminders(BRANCH, { now });
    expect(second.data.sent).toBe(0);
    expect(second.data.skipped).toBe(1);
  });

  test('bulk reminders skip read-only balances before any send attempt', async () => {
    const db = reminderDb();
    BaseModel.getDb = jest.fn().mockResolvedValue(makeDb({ credit_settings: db.settings }));
    svc.outstanding = jest
      .fn()
      .mockResolvedValue({ data: [{ customer_id: CUST, canRemind: false }] });
    const send = jest.spyOn(svc, 'sendReminder');
    const result = await svc.runReminders(BRANCH, { dryRun: true });
    expect(send).not.toHaveBeenCalled();
    expect(result.data).toMatchObject({ total: 1, skipped: 1, sent: 0 });
  });

  test('runReminders does nothing when reminders are off', async () => {
    const db = reminderDb();
    db.settings._docs[0].reminder_enabled = false;
    BaseModel.getDb = jest.fn().mockResolvedValue(
      makeDb({
        branches: makeCollection([
          { _id: new ObjectId(BRANCH), license: 'lic-test', currency: 'INR' },
        ]),
        customers: db.customers,
        transaction: db.txn,
        credit_settings: db.settings,
        reminder_sends: db.reminders,
      })
    );
    const r = await svc.runReminders(BRANCH, {});
    expect(r.data.sent).toBe(0);
  });
});
