'use strict';

// Run standalone with node api/tests/credit-currency.integration.cjs
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const Base = require('../src/models/base.model');
const Credit = require('../src/services/credit.service');

async function run() {
  const server = await MongoMemoryServer.create();
  const client = new MongoClient(server.getUri());
  try {
    await client.connect();
    const db = client.db('credit_test');
    const license = new ObjectId(), customer_id = new ObjectId();
    const home = new ObjectId(), away = new ObjectId();
    Base.getDb = async () => db;
    Base.license = license;
    const service = new Credit();
    const check = (amount = 200) => service.checkCreditLimit(customer_id, amount, home);
    const held = async () => {
      const result = await check();
      assert.equal(result.allowed, false);
      assert.equal(result.code, 'CREDIT_CURRENCY_REVIEW');
      assert.equal(result.outstanding, undefined);
    };
    await db.collection('branches').insertMany([home, away].map(_id => ({ _id, license, currency: 'INR' })));
    await db.collection('customers').insertOne({ _id: customer_id, license, creditLimit: 500, creditLimitUnit: { amount: 500, currencyCode: 'INR', currencyDigits: 2 } });
    const sales = db.collection('sales');
    // A linked ledger can arrive before its own receipt. Neither a paid
    // receipt elsewhere nor an unrelated receipt with the same ID may erase it.
    const branchBuyer = new ObjectId(), link = new ObjectId();
    const original = { license, customer_id: branchBuyer, branch_id: home, currencyCode: 'INR', currencyDigits: 2 };
    const account = { _id: branchBuyer, license, creditLimit: 100,
      creditLimitUnit: { amount: 100, currencyCode: 'INR', currencyDigits: 2 } };
    await db.collection('customers').insertOne(account);
    const entries = db.collection('transaction');
    const record = { ...original, _id: new ObjectId(), sale_id: String(link), pending: 60 };
    await entries.insertOne(record);
    const paid = { ...original, _id: link, sale_process: 'Add', payment_status: 'Paid', payment_pending: 0 };
    const exposure = async () => {
      const { allowed, outstanding } = await service.checkCreditLimit(branchBuyer, 50, home);
      return [outstanding, allowed];
    };
    assert.deepEqual(await exposure(), [60, false]);
    const observations = {};
    for (const [kind, override] of Object.entries({
      otherBranch: { branch_id: away }, otherCustomer: { customer_id: new ObjectId() },
      otherShop: { license: new ObjectId() }, training: { training: true }, deleted: { is_deleted: true },
      voided: { status: 'voided' }, parked: { sale_process: 'Hold' },
      changedCurrency: { currencyCode: 'USD' }, changedPrecision: { currencyDigits: 3 },
      conflictingCode: { currency_code: 'USD' },
    })) {
      await sales.replaceOne({ _id: link }, { ...paid, ...override }, { upsert: true });
      observations[kind] = await exposure();
    }
    const openBill = { ...paid, payment_pending: 15, payment_status: 'Unpaid' };
    await sales.replaceOne({ _id: link }, { ...openBill, branch_id: away });
    observations.openElsewhere = await exposure();
    await sales.replaceOne({ _id: link }, openBill);
    observations.matchingReceipt = await exposure();
    await sales.replaceOne({ _id: link }, { ...paid, _syncMeta: { src: 'remote' } });
    observations.matchingSettlement = await exposure();
    await entries.deleteOne({ _id: record._id });
    await entries.insertOne({ ...original, _id: link, pending: 60 });
    await sales.replaceOne({ _id: link }, openBill);
    observations.independent = await exposure();
    assert.deepEqual(observations, {
      otherBranch: [60, false], otherCustomer: [60, false], otherShop: [60, false],
      training: [60, false], deleted: [60, false], voided: [60, false], parked: [60, false],
      openElsewhere: [75, false], matchingReceipt: [15, true], matchingSettlement: [0, true],
      changedCurrency: [60, false], changedPrecision: [60, false], conflictingCode: [60, false],
      independent: [75, false],
    });
    console.log('PASS branch isolation and settlement ordering');

    const base = { customer_id, license, branch_id: home, currencyCode: 'INR', currencyDigits: 2,
      payment_pending: 100, payment_status: 'Unpaid', sale_process: 'Add' };
    const remote = { _id: new ObjectId(), ...base, branch_id: away, payment_pending: 150, currencyCode: 'USD' };
    await sales.insertMany([{ ...base }, remote, { ...base, license: new ObjectId() },
      { ...base, customer_id: new ObjectId() }, { ...base, status: 'void' }]);
    await held();
    const key = { _id: remote._id };
    await sales.updateOne(key, { $unset: { currencyCode: 1 } });
    await held();
    await sales.updateOne(key, { $set: { currencyCode: 'INR', currencyDigits: 0 } });
    await held();
    await sales.updateOne(key, { $set: { currencyDigits: 2 } });
    await db.collection('transaction').insertOne({ license, customer_id, branch_id: away,
      sale_id: String(remote._id), pending: 150 });
    assert.equal((await check()).outstanding, 250);
    assert.equal((await check(250)).allowed, true);
    assert.equal((await check(250.01)).allowed, false);
    await sales.updateOne(key, { $set: { payment_status: 'Paid', payment_pending: 0 } });
    assert.equal((await check()).outstanding, 100);
    await db.collection('branches').updateOne({ _id: home }, { $set: { currency: 'KWD', currencyDigits: 3 } });
    await held();
    await sales.updateOne({ license, branch_id: home, customer_id, status: { $exists: false } },
      { $set: { currencyCode: 'KWD', currencyDigits: 3, payment_pending: 100.001 } });
    assert.equal((await check(400)).code, 'CUSTOMER_LIMIT_REVIEW');
    await db.collection('customers').updateOne({ _id: customer_id }, { $set: {
      creditLimitUnit: { amount: 500, currencyCode: 'KWD', currencyDigits: 3 } } });
    assert.equal((await check(400)).allowed, false);
    assert.equal((await check(399.999)).allowed, true);
    console.log('PASS credit currency, precision, tenant isolation, receipt and ledger reconciliation');
    const linked = await sales.findOne({ customer_id, branch_id: home, currencyCode: 'KWD' });
    await db.collection('transaction').insertOne({ customer_id, branch_id: home, license,
      sale_id: linked._id, pending: 100.001, currencyCode: 'USD', currencyDigits: 2 });
    assert.equal((await service.sendReminder(customer_id, { branchId: home, dryRun: true })).data.status,
      'skipped_unverified');
    const person = new ObjectId();
    const contact = { _id: person, license, name: 'Test', phone: 'synthetic' };
    await db.collection('customers').insertOne(contact);
    const ledger = db.collection('transaction');
    const row = { customer_id: person, license, branch_id: home, currencyCode: 'KWD', currencyDigits: 3 };
    await ledger.insertMany([{ ...row, pending: 1.001 },
      { ...row, pending: 12, currencyCode: 'USD', currencyDigits: 2 }]);
    await db.collection('credit_settings').insertOne({ license, branch_id: home,
      reminder_enabled: true, currency: 'USD', reminder_template: '{currency}{due}' });
    service._send = async () => { throw new Error('Messaging disabled in tests'); };
    const preview = () => service.sendReminder(person, { branchId: home, dryRun: true });
    const list = async () => (await service.outstanding(home)).data.find(c => c.customer_id.equals(person));
    const refused = await preview();
    console.log('mixed preview', refused, await list());
    assert.equal(refused.data.status, 'skipped_currency');
    assert.equal((await list()).due, null);
    assert.equal((await list()).canRemind, false);
    assert.equal((await service.runReminders(home, { dryRun: true })).data.sent, 0);
    assert.equal(await db.collection('reminder_sends').countDocuments(), 0);
    await ledger.updateOne({ customer_id: person, currencyCode: 'USD' }, { $unset: { currencyCode: 1 } });
    assert.equal((await preview()).data.status, 'skipped_currency');
    await ledger.updateOne({ customer_id: person, pending: 12 }, { $set: { pending: 0 } });
    assert.equal((await list()).due, 1.001);
    assert.equal((await preview()).data.status, 'dry_run');
    const log = await db.collection('reminder_sends').findOne({ customer_id: person });
    assert.equal(log.message, 'KWD 1.001');
    assert.equal(log.due, 1.001);
    console.log('PASS mixed and unknown balances withheld, KWD precision and original currency preserved');
    const policyBranch = new ObjectId(), firstBuyer = new ObjectId();
    const outlet = { _id: policyBranch, license, currency: 'INR' };
    await db.collection('branches').insertOne(outlet);
    await db.collection('customers').insertOne({ _id: firstBuyer, license });
    const defaults = { default_credit_limit: 500, reminder_min_due: 100, reminder_enabled: true };
    const initial = await service.getSettings(policyBranch, { review: true });
    await service.saveSettings(policyBranch, { ...defaults, reviewed_outlet: initial.current_outlet });
    const first = () => service.checkCreditLimit(firstBuyer, 200, policyBranch);
    assert.equal((await first()).allowed, true);
    await db.collection('branches').updateOne({ _id: policyBranch }, { $set: { currency: 'USD' } });
    console.log('First credit sale after INR to USD switch', await first());
    assert.equal((await first()).allowed, false);
    assert.equal((await first()).code, 'CREDIT_POLICY_REVIEW');
    const read = () => service.getSettings(policyBranch, { review: true });
    const changed = await read();
    assert.equal(changed.policy_review, true);
    assert.equal(changed.currencyCode, 'INR');
    assert.equal(changed.current_outlet.code, 'USD');
    const update = fields => service.saveSettings(policyBranch, { ...defaults, reviewed_outlet: changed.current_outlet, ...fields });
    const blocked = { code: 'CREDIT_POLICY_REVIEW' };
    await assert.rejects(update({}), blocked);
    await assert.rejects(update({ replace_policy: true, reviewed_outlet: initial.current_outlet }), blocked);
    for (const amount of ['', null, -1, '1.001', 'NaN']) {
      await assert.rejects(update({ replace_policy: true, default_credit_limit: amount }), blocked);
    }
    assert.equal((await service.runReminders(policyBranch, { dryRun: true })).data.status, 'skipped_currency');
    assert.equal((await read()).default_credit_limit, 500);
    const replaced = await update({ replace_policy: true, default_credit_limit: '199.99', reminder_min_due: 10 });
    assert.equal(replaced.policy_review, false);
    assert.equal(replaced.currencyCode, 'USD');
    assert.equal((await first()).allowed, false);
    assert.equal((await service.checkCreditLimit(firstBuyer, 199.99, policyBranch)).allowed, true);
    await assert.rejects(update({ replace_policy: true }), blocked);
    await db.collection('branches').updateOne({ _id: policyBranch }, { $set: { currencyDigits: 3 } });
    assert.equal((await first()).code, 'CREDIT_POLICY_REVIEW');
    await db.collection('credit_settings').updateOne({ branch_id: policyBranch }, { $unset: { currencyCode: 1 } });
    assert.equal((await read()).policy_review, true);
    console.log('PASS policy review, stale submissions, reminder hold, precision and explicit replacement');
    const personal = new ObjectId();
    const personalKey = { _id: personal, license, branch_id: policyBranch };
    await db.collection('customers').insertOne({ ...personalKey, creditLimit: 500 });
    const personalCheck = () => service.checkCreditLimit(personal, 200, policyBranch);
    console.log('Unstamped customer override after outlet change', await personalCheck());
    assert.equal((await personalCheck()).code, 'CUSTOMER_LIMIT_REVIEW');
    const owner = { _id: new ObjectId(), usertype: 'admin' };
    const cashier = { _id: new ObjectId(), usertype: 'cashier' };
    const branchKey = { _id: policyBranch, license };
    const people = db.collection('customers');
    const review = async user => service.customerLimitReview(await people.findOne(personalKey), policyBranch, user);
    assert.equal(await review(owner), null);
    await db.collection('branches').updateOne(branchKey, { $set: { module_credit_enable: true } });
    assert.equal(await review(cashier), null);
    const reviewed = await review(owner);
    assert.equal(reviewed.previous, 500);
    assert.equal(reviewed.previousCode, '');
    const replace = (amount, user = owner, branch = policyBranch) =>
      service.replaceCustomerLimit(personal, branch, user, { reviewed, amount });
    await assert.rejects(replace('200', cashier));
    await assert.rejects(replace('200', { ...owner, access: { branch: { write: false } } }));
    await assert.rejects(replace('200', owner, away));
    await assert.rejects(replace('0'));
    await assert.rejects(replace('1.0001'));
    await db.collection('branches').updateOne(branchKey, { $set: { currency: 'EUR' } });
    await assert.rejects(replace('200'));
    await db.collection('branches').updateOne(branchKey, { $set: { currency: 'USD' } });
    assert.equal((await people.findOne(personalKey)).creditLimit, 500);
    const attempts = await Promise.allSettled([replace('200.001'), replace('200.001')]);
    assert.equal(attempts.filter(r => r.status === 'fulfilled').length, 1);
    assert.equal(await review(owner), null);
    assert.equal((await personalCheck()).allowed, true);
    assert.equal((await service.checkCreditLimit(personal, 200.002, policyBranch)).allowed, false);
    await assert.rejects(replace('201'));
    assert.equal((await people.findOne(personalKey)).creditLimit, 200.001);
    await db.collection('branches').updateOne(branchKey, { $set: { currencyDigits: 2 } });
    assert.equal((await personalCheck()).code, 'CUSTOMER_LIMIT_REVIEW');
    console.log('PASS owner-only replacement, exact precision, stale branch, concurrent attempts and currency change');
  } finally {
    await client.close();
    await server.stop();
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
