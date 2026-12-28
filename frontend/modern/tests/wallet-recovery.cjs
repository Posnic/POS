'use strict';

const assert = require('node:assert/strict');

// Run sandbox.cjs --wallet-recovery against the isolated shop only.
module.exports = async function walletRecovery(page, { db, origin }) {
    assert.equal(new URL(page.url()).origin, origin);
    assert.equal(new URL(origin).hostname, '127.0.0.1');
    const branch = await db.collection('branches').findOne({ branch_name: 'Test Bakery' });
    const sales = db.collection('sales');
    assert.equal(await sales.countDocuments(), 0);
    const scope = { license: branch.license, branch_id: branch._id };
    const customers = db.collection('customers');
    const ledger = db.collection('transaction');
    const wait = selector => page.waitForSelector(selector, { visible: true, timeout: 9000 });
    const press = key => page.keyboard.press(key);
    const reviews = [];
    page.on('request', req => {
        if (req.method() === 'POST' && new URL(req.url()).pathname === '/sales/keyboard-preview'
            && JSON.parse(req.postData()).review_wallet) reviews.push(req);
    });
    for (const [name, verified, balance] of [
        ['Willow Wallet', false, 25],
        ['Meadow Wallet', true, 25],
        ['Fern Wallet', true, 50],
    ]) {
        const initial = await sales.countDocuments();
        const before = reviews.length;
        const customer = (await customers.insertOne({ ...scope, name, balance, is_deleted: false })).insertedId;
        const entry = { ...scope, customer_id: customer, amount: balance, type: 'in', created_date: new Date() };
        if (verified) Object.assign(entry, { wallet_unit_v1: true, currencyCode: 'INR', currencyDigits: 2 });
        await ledger.insertOne(entry);
        await page.select('.layout-choice', 'keyboard');
        await press('F2');
        await page.keyboard.type('Croissant');
        await press('Enter');
        await wait('#kb-save:enabled');
        await page.keyboard.down('Alt');
        try { await press('c'); } finally { await page.keyboard.up('Alt'); }
        await wait('#customer-picker input:focus');
        await page.keyboard.type(name);
        await wait('#customer-picker .customer-result');
        await press('ArrowDown');
        await wait('#customer-picker .customer-result:focus');
        await press('Enter');
        await page.waitForFunction(text => document.querySelector('#choose-customer').innerText.includes(text), {}, name);
        await wait('#kb-save:enabled');
        assert.equal(reviews.length, before);
        await press('F9');
        const used = verified ? Math.min(40, balance) : 0;
        if (verified) {
            await wait('#use-wallet:enabled:not([aria-busy])');
            for (let i = 0; i < 20 && !await page.$('#use-wallet:focus'); i++) await press('Tab');
            await wait('#use-wallet:focus');
            await page.keyboard.down('Enter');
            try {
                await wait('#use-wallet[aria-pressed=true]');
                await wait(used === 40 ? '#confirm:focus' : '#cash-given:focus');
                await page.keyboard.down('Enter');
                assert.equal(await sales.countDocuments(), initial);
                assert.ok(await page.$('#use-wallet[aria-pressed=true]'));
            } finally {
                await page.keyboard.up('Enter');
            }
        } else {
            await wait('#wallet-hold');
            assert.match(await page.$eval('#wallet-hold', el => el.innerText), /wallet currency/i);
            assert.ok(await page.$eval('#use-wallet', el => el.hidden));
        }
        assert.equal(reviews.length, before + 1);
        if (used < 40) {
            await wait('#cash-given:focus');
            await page.keyboard.type('50');
            await press('Enter');
            assert.match(await page.$eval('#change-result', el => el.textContent), used ? /35\.00/ : /10\.00/);
        }
        await wait('#confirm:focus');
        if (process.env.BOARD) await page.screenshot({ path: process.env.BOARD + '/wallet-' + used + '.png' });
        assert.equal(await sales.countDocuments(), initial);
        await press('Enter');
        await wait('#product-query:focus');
        assert.equal(await sales.countDocuments(), initial + 1);
        const saved = await sales.findOne({ customer_id: customer });
        assert.equal(Number(saved.sales_total), 40);
        assert.equal(Number(saved.multi_payment.Cash || 0), 40 - used);
        assert.equal(Number(saved.multi_payment.Wallet || 0), used);
        if (used < 40) assert.deepEqual([saved.cash_received, saved.change_due], [50, 10 + used]);
        assert.equal(await db.collection('stocklogs').countDocuments({ reference: saved.sales_id }), 1);
        assert.equal((await customers.findOne({ _id: customer })).balance, balance - used);
        assert.deepEqual(await ledger.findOne({ _id: entry._id }), entry);
        const debits = await ledger.find({ customer_id: customer, type: 'out' }).toArray();
        assert.deepEqual(debits.map(d => d.amount), used ? [used] : []);
        console.log('STATE verified wallet debit', used, 'cash', 40 - used);
    }
};
