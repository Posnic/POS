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
        await press('F7');
        const slip = '.sandbox-receipt[open]';
        await wait(slip);
        if (process.env.BOARD) await page.screenshot({ path: process.env.BOARD + '/receipt-' + used + '.png' });
        await wait(slip + ' section:not([hidden])');
        assert.match(await page.$eval(slip + ' h2', el => el.innerText), /Preview/);
        assert.equal(await page.$eval(slip + ' p bdi', el => el.textContent), '#' + saved.sales_id);
        const rows = await page.$$eval(slip + ' dl:last-of-type dt', labels =>
            labels.map(el => [el.textContent, Number(el.nextElementSibling.textContent.replace(/[^0-9.]/g, ''))]));
        const expected = [];
        if (used) expected.push(['Wallet', used]);
        if (used < 40) expected.push(['Cash', 40 - used], ['Cash received', 50], ['Change to return', 10 + used]);
        assert.deepEqual(rows.sort(), expected.sort());
        if (used > 0 && used < 40) {
            await require('./preview-paper.cjs').printProof(page, null, async () => {
                const original = page.viewport();
                try {
                    for (const width of [219, 302, 794]) {
                        await page.setViewport({ ...original, width, height: 800 });
                        const paper = await page.$eval(slip, el => {
                            const rect = el.getBoundingClientRect();
                            return {
                                offset: Math.abs(rect.left - (innerWidth - rect.right)),
                                overflow: [el, ...el.querySelectorAll('dl, dt, dd')].some(n => n.scrollWidth > n.clientWidth + 1),
                                text: el.innerText,
                            };
                        });
                        if (process.env.BOARD) {
                            await page.screenshot({ path: process.env.BOARD + '/wallet-print-' + width + '.png' });
                            if (typeof page.pdf === 'function') {
                                const mm = Math.round(width * 25.4 / 96);
                                await page.pdf({ path: process.env.BOARD + '/wallet-' + mm + '.pdf',
                                    width: mm + 'mm', height: mm === 210 ? '297mm' : '110mm', printBackground: true });
                            }
                        }
                        assert.ok(paper.offset <= 1, 'Uneven receipt margins at ' + width);
                        assert.ok(!paper.overflow, 'Receipt overflow at ' + width);
                        assert.match(paper.text, /Sandbox/);
                        assert.doesNotMatch(paper.text, /Preview|Sale recorded|Sale saved/);
                        assert.ok(paper.text.includes(saved.sales_id));
                        for (const [method, amount] of expected)
                            assert.ok(paper.text.includes(method) && paper.text.includes('₹' + amount.toFixed(2)));
                    }
                } finally {
                    await page.setViewport(original);
                }
            });
        }
        await press('Escape');
        await wait('#product-query:focus');
        assert.equal(await sales.countDocuments(), initial + 1);
        if (used) {
            await page.focus('#find-return');
            await press('Enter');
            await wait('#refund-number:focus');
            await page.keyboard.type(saved.sales_id);
            const lookup = page.waitForResponse(r => new URL(r.url()).pathname === '/sales/keyboard-return-review');
            await press('Enter');
            const result = await (await lookup).json();
            await wait('#refund footer button[type=button]:focus');
            if (process.env.BOARD) await page.screenshot({ path: process.env.BOARD + '/return-' + used + '.png' });
            assert.equal(result.unavailable, true);
            assert.equal(result.walletRestricted, true);
            assert.equal(result.lines, undefined);
            assert.equal(result.payment.total, 40);
            assert.ok(!JSON.stringify(result).includes(name));
            assert.ok(!JSON.stringify(result).includes(String(customer)));
            assert.ok(await page.$eval('#refund .primary', el => el.hidden));
            assert.match(await page.$eval('#refund p', el => el.innerText), /wallet/i);
            const amounts = await page.$$eval('#refund section bdi', els => els.map(el => el.innerText));
            assert.deepEqual(amounts.sort(), (used === 40 ? ['₹40.00', '₹40.00'] : ['₹15.00', '₹25.00', '₹40.00']).sort());
            await press('Escape');
            await wait('#find-return:focus');
            const request = (path, data) => page.evaluate(({ path, data }) => new Promise(resolve =>
                window.PosnicPro.post({ url: 'sales/keyboard-return' + path, data: JSON.stringify(data),
                    quietStatuses: [403, 409] }, resolve, xhr => resolve(xhr.status))), { path, data });
            const scope = { expectedBranch: String(saved.branch_id), expectedUser: String(saved.user_id),
                currency: saved.currencyCode, digits: saved.currencyDigits, id: String(saved._id) };
            assert.equal(await request('', { ...scope, revision: result.revision, count: 0, lines: [] }), 409);
            const filter = { _id: saved._id };
            try {
                await sales.updateOne(filter, { $set: { wallet_amount: used - 1 } });
                const mismatch = await request('-review', scope);
                assert.equal(mismatch.walletRestricted, true);
                assert.equal(mismatch.payment, undefined);
            } finally {
                await sales.updateOne(filter, { $set: { wallet_amount: saved.wallet_amount } });
            }
            const debit = await ledger.findOne({ sale_id: saved._id, customer_id: customer, type: 'out' });
            assert.equal(debit.amount, used);
            for (const patch of [{ currencyCode: 'USD' }, { currencyDigits: 3 }, { wallet_unit_v1: false },
                { amount: used - 1 }, { customer_id: null }, { pending: 1 }, { sale_total: 41 }]) {
                try {
                    await ledger.updateOne({ _id: debit._id }, { $set: patch });
                    const held = await request('-review', scope);
                    assert.equal(held.walletRestricted, true);
                    assert.equal(held.payment, undefined, 'Unverified ledger field ' + Object.keys(patch)[0]);
                } finally {
                    await ledger.replaceOne({ _id: debit._id }, debit);
                }
            }
            const { _id, ...duplicate } = debit;
            const extra = await ledger.insertOne(duplicate);
            try {
                const ambiguous = await request('-review', scope);
                assert.equal(ambiguous.walletRestricted, true);
                assert.equal(ambiguous.payment, undefined);
            } finally {
                await ledger.deleteOne({ _id: extra.insertedId });
            }
            assert.deepEqual((await request('-review', scope)).payment, result.payment);
            const users = db.collection('users');
            const cashier = await users.findOne({ _id: saved.user_id });
            try {
                await users.updateOne({ _id: cashier._id }, { $set: {
                    usertype: 'cashier', 'access.pos.refund': true, 'access.dashboard.financials': false,
                } });
                const limited = await request('-review', scope);
                assert.equal(limited.unavailable, true);
                assert.equal(limited.walletRestricted, undefined);
                assert.equal(limited.payment, undefined);
                await users.updateOne({ _id: cashier._id }, { $set: { 'access.customer.read': false } });
                assert.equal(await request('-review', scope), 403);
            } finally {
                await users.updateOne({ _id: cashier._id }, { $set: { usertype: cashier.usertype, access: cashier.access } });
            }
            assert.deepEqual(await sales.findOne({ _id: saved._id }), saved);
        }
        assert.equal(await db.collection('stocklogs').countDocuments({ reference: saved.sales_id }), 1);
        assert.equal((await customers.findOne({ _id: customer })).balance, balance - used);
        assert.deepEqual(await ledger.findOne({ _id: entry._id }), entry);
        const debits = await ledger.find({ customer_id: customer, type: 'out' }).toArray();
        assert.deepEqual(debits.map(d => d.amount), used ? [used] : []);
        console.log('STATE verified wallet debit', used, 'cash', 40 - used);
    }
};
