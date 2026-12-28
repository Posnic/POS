'use strict';

const assert = require('node:assert/strict');
const { ObjectId } = require('node:module').createRequire(require.resolve('../../../api/package.json'))('mongodb');

// Run sandbox.cjs --wallet-recovery against the isolated shop only.
module.exports = async function walletRecovery(page, { db, origin, walletTransport }) {
    assert.equal(new URL(page.url()).origin, origin);
    assert.equal(new URL(origin).hostname, '127.0.0.1');
    const peer = process.argv.includes('--wallet-peer');
    const branch = await db.collection('branches').findOne({ branch_name: 'Test Bakery' });
    const sales = db.collection('sales');
    assert.equal(await sales.countDocuments(), 0);
    const scope = { license: branch.license, branch_id: branch._id };
    const customers = db.collection('customers');
    const ledger = db.collection('transaction');
    const wait = selector => page.waitForSelector(selector, { visible: true, timeout: 9000 });
    const press = key => page.keyboard.press(key);
    const reviews = [];
    const withShift = process.argv.includes('--shift-roundtrip');
    const registerPost = (url, data) => page.evaluate(({url, data}) => new Promise(resolve =>
        window.PosnicPro.request({ method: 'POST', url: 'registers/' + url, data: JSON.stringify(data),
            quietStatuses: [409] }, result => resolve({ status: 200, data: result.data }),
            xhr => resolve({ status: xhr.status, message: xhr.responseJSON?.message }))), {url, data});
    page.on('request', req => {
        if (req.method() === 'POST' && new URL(req.url()).pathname === '/sales/keyboard-preview'
            && JSON.parse(req.postData()).review_wallet) reviews.push(req);
    });
    for (const [name, verified, balance] of [
        ['Willow Wallet', false, 25],
        ['Meadow Wallet', true, 25],
        ...(peer ? [] : [['Fern Wallet', true, 50]]),
    ]) {
        const initial = await sales.countDocuments();
        const before = reviews.length;
        const customer = (await customers.insertOne({ ...scope, name, balance, is_deleted: false })).insertedId;
        const entry = { ...scope, customer_id: customer, amount: balance, type: 'in', created_date: new Date() };
        if (verified) Object.assign(entry, { wallet_unit_v1: true, currencyCode: 'INR', currencyDigits: 2 });
        const delayed = verified && balance === 25 && (peer || process.argv.includes('--wallet-delayed'));
        if (delayed && walletTransport) await walletTransport.begin(entry);
        else if (delayed) {
            // The customer snapshot arrived before the matching deposit on this till.
            entry._id = new ObjectId();
            await customers.updateOne({ _id: customer }, { $set: {
                wallet_history: { entries: 1, highest: String(entry._id) },
                ...(peer ? { _syncMeta: { src: 'remote' } } : {}),
            } });
        } else await ledger.insertOne(entry);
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
        if (delayed) {
            await wait('#wallet-hold');
            assert.match(await page.$eval('#wallet-hold', el => el.innerText), /history differs/i);
            await wait('#cash-given:focus');
            await page.keyboard.type('50');
            assert.equal(await page.$eval('#use-wallet', el => el.hidden), false, 'Offer retry after delayed sync');
            for (let i = 0; i < 20 && !await page.$('#use-wallet:focus'); i++) await press('Tab');
            await wait('#use-wallet:focus');
            await press('Enter');
            await page.waitForFunction(() => !document.querySelector('#use-wallet').hasAttribute('aria-busy'));
            await wait('#wallet-hold');
            assert.equal(reviews.length, before + 2);
            if (process.env.BOARD) await page.screenshot({ path: process.env.BOARD + '/waiting.png' });
            if (walletTransport) await walletTransport.arrive(entry);
            else await ledger.insertOne(entry);
            await page.keyboard.down('Enter');
            try {
                await wait('#use-wallet:focus:not([aria-busy])');
                await page.keyboard.down('Enter');
                assert.equal(await page.$eval('#wallet-hold', el => el.hidden), true);
                assert.equal(await page.$eval('#use-wallet', el => el.getAttribute('aria-pressed')), 'false');
                assert.equal(await page.$eval('#cash-given', el => el.value), '50');
                assert.equal(await sales.countDocuments(), initial);
            } finally {
                await page.keyboard.up('Enter');
            }
            if (process.env.BOARD) await page.screenshot({ path: process.env.BOARD + '/ready.png' });
            console.log('STATE delayed wallet retry kept cash and required explicit selection');
        }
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
        assert.equal(reviews.length, before + (delayed ? 3 : 1));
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
        if (delayed && walletTransport) await walletTransport.prove(0, 2);
        if (used) {
            const layout = process.argv.includes('--wallet-layouts') ? (used === 25 ? 'grid' : 'modern') : 'keyboard';
            await page.select('.layout-choice', layout);
            await wait('#find-return');
            await page.focus('#find-return');
            await press('Enter');
            await wait('#refund-number:focus');
            await page.keyboard.type(saved.sales_id);
            // Review an existing bill after this isolated shop pairs.
            const previousPairing = process.env.POSNIC_SYNC_PAIRED;
            if (peer) process.env.POSNIC_SYNC_PAIRED = '1';
            let result;
            try {
                const check = async () => {
                    const lookup = page.waitForResponse(r => new URL(r.url()).pathname === '/sales/keyboard-return-review');
                    await press('Enter');
                    return (await lookup).json();
                };
                if (delayed && peer) {
                    const original = await ledger.findOne({ sale_id: saved._id, type: 'out' });
                    const retry = '#refund .primary:focus:enabled';
                    try {
                        // A paired till can receive the receipt before the matching ledger entry.
                        await ledger.updateOne({ _id: original._id }, { $unset: { sale_id: '' } });
                        const missing = await check();
                        assert.equal(missing.walletCheck, 'missing');
                        assert.equal(missing.payment, undefined);
                        await wait(retry);
                        assert.match(await page.$eval('#refund p', el => el.textContent), /history differs/);
                        assert.match(await page.$eval(retry, el => el.textContent), /Check wallet again/);
                        assert.equal(await page.$('#refund section bdi'), null);
                        const originalViewport = page.viewport();
                        await page.setViewport({ width: 320, height: 568 });
                        const visible = await page.$eval(retry, el => {
                            const box = el.getBoundingClientRect();
                            const dialog = el.closest('dialog');
                            return dialog.scrollWidth <= dialog.clientWidth + 1 &&
                                el.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
                        });
                        assert.ok(visible, 'Wallet retry is reachable on the narrow till');
                        if (process.env.BOARD) await page.screenshot({ path: process.env.BOARD + '/waiting-debit.png' });
                        await page.setViewport(originalViewport);
                        await page.evaluate(() => {
                            const post = window.PosnicPro.post;
                            window.PosnicPro.post = function(params, ok, fail) {
                                if (params.url !== 'sales/keyboard-return-review') return post.call(this, params, ok, fail);
                                window.PosnicPro.post = post;
                                fail({ status: 0 });
                            };
                        });
                        await page.keyboard.down('Enter');
                        try {
                            await page.waitForFunction(() => /connection/.test(document.querySelector('#refund p').textContent),
                                { timeout: 5000 });
                            await wait(retry);
                            await page.keyboard.down('Enter');
                            assert.match(await page.$eval('#refund p', el => el.textContent), /connection/);
                            assert.ok((await page.$eval('#refund-title', el => el.textContent)).includes(saved.sales_id));
                        } finally {
                            await page.keyboard.up('Enter');
                        }
                        console.log('STATE interrupted wallet check retained receipt and ignored held Enter');
                        await ledger.replaceOne({ _id: original._id }, { ...original, pending: 1 });
                        const pending = await check();
                        assert.equal(pending.walletCheck, 'pending');
                        assert.equal(pending.payment, undefined);
                        await wait(retry);
                        assert.match(await page.$eval('#refund p', el => el.textContent), /pending/);
                    } finally {
                        await ledger.replaceOne({ _id: original._id }, original);
                    }
                    console.log('STATE delayed and pending peer debit allow recheck only');
                }
                result = await check();
                if (delayed && peer) {
                    assert.equal(result.walletReadOnly, true);
                    assert.equal(result.unavailable, true);
                    assert.equal(result.lines, undefined);
                    assert.deepEqual(result.payment.methods, [{ method: 'Wallet', amount: 25 }, { method: 'Cash', amount: 15 }]);
                    assert.ok(!JSON.stringify(result).includes(String(customer)));
                    await wait('#refund button[type=button]:focus');
                    assert.match(await page.$eval('#refund p', el => el.textContent), /read-only/);
                    assert.ok(await page.$eval('#refund .primary', el => el.hidden));
                    if (process.env.BOARD) await page.screenshot({ path: process.env.BOARD + '/peer-review.png' });
                    await press('Enter');
                    await wait('#find-return:focus');
                    const proof = { register_id: saved.cashregister_id, id: result.id,
                        expectedBranch: String(saved.branch_id), expectedUser: String(saved.user_id),
                        currency: saved.currencyCode, digits: saved.currencyDigits };
                    const request = (suffix, data) => page.evaluate(({ suffix, data }) => new Promise(resolve =>
                        window.PosnicPro.post({ url: 'sales/keyboard-return' + suffix, data: JSON.stringify(data),
                            quietStatuses: [403, 409] }, resolve, xhr => resolve(xhr.status))), { suffix, data });
                    assert.equal(await request('', { ...proof, revision: result.revision, count: 0, lines: [] }), 409);
                    const debit = await ledger.findOne({ sale_id: saved._id, type: 'out' });
                    try {
                        await ledger.updateOne({ _id: debit._id }, { $set: { pending: 1 } });
                        const incomplete = await request('-review', proof);
                        assert.equal(incomplete.walletRestricted, true);
                        assert.equal(incomplete.payment, undefined);
                        assert.equal(incomplete.walletReadOnly, undefined);
                        await ledger.updateOne({ _id: debit._id }, { $set: { pending: 0, currencyCode: 'USD' } });
                        const wrongUnit = await request('-review', proof);
                        assert.equal(wrongUnit.payment, undefined);
                        assert.equal(wrongUnit.walletCheck, undefined);
                    } finally {
                        await ledger.replaceOne({ _id: debit._id }, debit);
                    }
                    const copy = { ...debit };
                    delete copy._id;
                    const duplicate = await ledger.insertOne(copy);
                    try {
                        const ambiguous = await request('-review', proof);
                        assert.equal(ambiguous.payment, undefined);
                        assert.equal(ambiguous.walletCheck, undefined);
                    } finally {
                        await ledger.deleteOne({ _id: duplicate.insertedId });
                    }
                    const users = db.collection('users');
                    const cashier = await users.findOne({ _id: saved.user_id });
                    try {
                        await users.updateOne({ _id: cashier._id }, { $set: {
                            usertype: 'cashier', 'access.pos.refund': true, 'access.dashboard.financials': false,
                        } });
                        const limited = await request('-review', proof);
                        assert.equal(limited.unavailable, true);
                        for (const field of ['payment', 'walletReadOnly', 'walletRestricted', 'walletCheck', 'lines'])
                            assert.equal(limited[field], undefined);
                    } finally {
                        await users.updateOne({ _id: cashier._id }, { $set: { usertype: cashier.usertype, access: cashier.access } });
                    }
                    console.log('STATE paired incomplete debit and restricted role withheld payment details');
                    assert.deepEqual(await sales.findOne({ _id: saved._id }), saved);
                    assert.equal(await ledger.countDocuments({ customer_id: customer }), 2);
                    assert.equal((await customers.findOne({ _id: customer })).balance, 0);
                    if (walletTransport) await walletTransport.prove(0, 2);
                    console.log('STATE read-only peer payment, no second posting, keyboard focus restored');
                    continue;
                }
            } finally {
                if (previousPairing === undefined) delete process.env.POSNIC_SYNC_PAIRED;
                else process.env.POSNIC_SYNC_PAIRED = previousPairing;
            }
            if (process.argv.includes('--wallet-returns') || process.argv.includes('--wallet-standalone')) {
                assert.equal(result.wallet, true, JSON.stringify(result));
                await wait('#refund .refund-line input:focus');
                await press('ArrowUp');
                const quote = page.waitForResponse(r => new URL(r.url()).pathname === '/sales/keyboard-return-review');
                await press('Enter');
                const review = await (await quote).json();
                const share = used === 40 ? { Wallet: 40 } : { Wallet: 25, Cash: 15 };
                assert.deepEqual(review.allocation, share);
                const back = '#refund footer button[type=button]:focus';
                await wait(back);
                const capture = stage => page.screenshot({ path: process.env.BOARD + '/wallet-' + stage + '-' + used + '.png' });
                if (process.env.BOARD) await capture('review');
                const check = async () => {
                    const text = await page.$eval('#refund', el => el.innerText);
                    assert.match(text, /wallet/i);
                    assert.ok(text.includes('₹' + used + '.00'));
                    if (used < 40) assert.ok(text.includes('₹15.00'));
                };
                await check();
                const path = '/sales/keyboard-return';
                const attempt = allocation => page.evaluate(data => new Promise(resolve =>
                    window.PosnicPro.post({ url: 'sales/keyboard-return', data: JSON.stringify(data),
                        quietStatuses: [403, 409] }, () => resolve(200), xhr => resolve(xhr.status))), {
                    register_id: saved.cashregister_id, id: result.id, requestId: review.requestId, revision: result.revision, count: 0,
                    confirm: review.confirm, lines: [{ key: result.lines[0].key, quantity: 1 }], allocation,
                    expectedBranch: String(saved.branch_id), expectedUser: String(saved.user_id),
                    currency: saved.currencyCode, digits: saved.currencyDigits,
                });
                assert.equal(await attempt({ Wallet: 1, Cash: 39 }), 409);
                assert.equal(await attempt(undefined), 409);
                const users = db.collection('users');
                const cashier = await users.findOne({ _id: saved.user_id });
                try {
                    await users.updateOne({ _id: cashier._id }, { $set: {
                        usertype: 'cashier', 'access.pos.refund': true, 'access.dashboard.financials': false,
                    } });
                    assert.ok([403, 409].includes(await attempt(share)));
                } finally {
                    await users.updateOne({ _id: cashier._id }, { $set: { usertype: cashier.usertype, access: cashier.access } });
                }
                assert.equal((await customers.findOne({ _id: customer })).balance, balance - used);
                assert.deepEqual(await sales.findOne({ _id: saved._id }), saved);
                const writes = [];
                const watch = req => { if (new URL(req.url()).pathname === path) writes.push(req); };
                page.on('request', watch);
                const interrupted = used === 25 && process.argv.includes('--wallet-standalone');
                if (interrupted) await db.command({ collMod: 'transaction',
                    validator: { return_id: { $exists: false } } });
                if (used === 25 && !interrupted) await page.evaluate(() => {
                    const post = window.PosnicPro.post;
                    window.PosnicPro.post = function(params, done, fail) {
                        if (params.url !== 'sales/keyboard-return') return post.call(this, params, done, fail);
                        window.PosnicPro.post = post;
                        return post.call(this, params, () => fail({ status: 0 }), fail);
                    };
                });
                await press('Tab');
                await wait('#refund .primary:focus');
                const write = page.waitForResponse(r => new URL(r.url()).pathname === path);
                await press('Enter');
                const response = await write;
                if (interrupted) await db.command({ collMod: 'transaction', validator: {} });
                assert.equal(response.status(), interrupted ? 503 : 200, (await response.text()).slice(0, 120));
                await wait(back);
                if (used === 25) {
                    assert.match(await page.$eval('#refund p', el => el.innerText), /wallet/i);
                    await press('Tab');
                    const recovery = page.waitForResponse(r => new URL(r.url()).pathname === path + '-review');
                    await press('Enter');
                    const reviewed = await (await recovery).json();
                    if (interrupted) {
                        assert.equal(reviewed.walletRecovery.requestId, review.requestId);
                        await wait(back);
                        assert.equal(await ledger.countDocuments({ sale_id: saved._id, type: 'in' }), 0);
                        assert.equal((await customers.findOne({ _id: customer })).balance, 0);
                        assert.match(await page.$eval('#refund p', el => el.innerText), /before handing back cash/i);
                        if (withShift) {
                            const blocked = await registerPost('registerClose', { cash_register_id: saved.cashregister_id });
                            assert.equal(blocked.status, 409, JSON.stringify(blocked));
                            assert.match(blocked.message, /wallet/i);
                            const open = await db.collection('cashregister').findOne({ register_status: 'Opened' });
                            assert.equal(String(open._id), String(saved.cashregister_id));
                            assert.equal(open.refund_postings.length, 1);
                            try {
                                await users.updateOne({ _id: cashier._id }, { $set: {
                                    usertype: 'cashier', 'access.pos.refund': false,
                                } });
                                const denied = await page.evaluate(data => new Promise(resolve =>
                                    window.PosnicPro.get({ url: 'sales/keyboard-preview', data, quietStatuses: [403, 409] },
                                        resolve, xhr => resolve({ status: xhr.status, body: xhr.responseJSON }))), {
                                    register_id: String(open._id), paged: 'true', kind: 'register-summary',
                                    expectedBranch: String(saved.branch_id), expectedUser: String(saved.user_id),
                                });
                                assert.ok([403, 409].includes(denied.status));
                                assert.ok(!JSON.stringify(denied).includes(saved.sales_id));
                            } finally {
                                await users.updateOne({ _id: cashier._id }, { $set: {
                                    usertype: cashier.usertype, access: cashier.access,
                                } });
                            }
                            assert.equal(await ledger.countDocuments({ sale_id: saved._id, type: 'in' }), 0);
                            await press('Escape');
                            await wait('#find-return:focus');
                            if (process.argv.includes('--wallet-previous-shift')) {
                                return verifyClosedShift({ page, db, open, registerPost, wait, press, saved, path,
                                    back, ledger, capture, writes, used, customers, customer, balance, sales, watch });
                            }
                            await page.keyboard.down('Alt');
                            try { await press('g'); } finally { await page.keyboard.up('Alt'); }
                            await wait('#shift-wallet-return');
                            assert.ok((await page.$eval('#shift-wallet-return', el => el.innerText)).includes(saved.sales_id));
                            assert.equal(await page.$('#shift-summary [data-shift]'), null);
                            assert.ok(await page.$eval('#shift-wallet-return', el => {
                                const panel = el.closest('dialog');
                                const [refresh, back] = Array.from(panel.querySelectorAll('footer button'))
                                    .filter(button => !button.hidden);
                                return el.getBoundingClientRect().bottom <= refresh.getBoundingClientRect().top &&
                                    refresh.offsetTop === back.offsetTop && panel.scrollWidth <= panel.clientWidth;
                            }));
                            if (process.env.BOARD) await capture('shift');
                            await page.keyboard.down('Shift');
                            try { await press('Tab'); await press('Tab'); } finally { await page.keyboard.up('Shift'); }
                            await wait('#shift-wallet-return:focus');
                            await press('Enter');
                            await wait(back);
                            assert.equal(await ledger.countDocuments({ sale_id: saved._id, type: 'in' }), 0);
                            assert.match(await page.$eval('#refund p', el => el.innerText), /before handing back cash/i);
                            console.log('STATE register close blocked and summary reopened original return');
                        }
                        if (process.env.BOARD) await capture('interrupted');
                        await press('Tab');
                        await wait('#refund .primary:focus');
                        const finish = page.waitForResponse(r => new URL(r.url()).pathname === path);
                        await press('Enter');
                        const completed = await finish;
                        assert.equal(completed.status(), 200, (await completed.text()).slice(0, 150));
                        assert.deepEqual((await completed.json()).data.refund_allocation, share);
                    } else assert.deepEqual(reviewed.recorded.allocation, share);
                    await wait(back);
                }
                await check();
                if (process.env.BOARD) await capture('recorded');
                assert.equal(writes.length, interrupted ? 2 : 1);
                if (interrupted) {
                    const recovery = JSON.parse(writes[1].postData());
                    assert.equal(recovery.finishWallet, review.requestId);
                    assert.equal(recovery.lines, undefined);
                    assert.equal((await sales.findOne({ _id: saved._id })).items_return.length, 1);
                }
                page.off('request', watch);
                assert.equal((await customers.findOne({ _id: customer })).balance, balance);
                const credits = await ledger.find({ sale_id: saved._id, type: 'in' }).toArray();
                assert.deepEqual(credits.map(row => row.amount), [used]);
                assert.deepEqual((await sales.findOne({ _id: saved._id })).return_refund_transactions[0].refund_allocation, share);
                await press('Escape');
                await wait('#product-query:focus');
                if (withShift && used === 40) {
                    await page.keyboard.down('Alt');
                    try { await press('g'); } finally { await page.keyboard.up('Alt'); }
                    await wait('#shift-summary [data-shift=expected]');
                    assert.equal(await page.$eval('#shift-wallet-return', el => el.hidden), true);
                    await press('Escape');
                    // Opening float 100 and the first cash-only sale 40 remain.
                    const id = String(saved.cashregister_id);
                    const count = await registerPost('registerCountedAmount', {
                        register_row_Id: id, countedAmount: 140, payment_Type: 'cash',
                    });
                    assert.equal(count.status, 200, JSON.stringify(count));
                    const closed = await registerPost('registerClose', { cash_register_id: id,
                        reviewed_cash: { expected: 140, counted: 140 } });
                    assert.equal(closed.status, 200, JSON.stringify(closed));
                    assert.equal(closed.data.closing_expected, 140);
                    assert.equal(closed.data.over_short, 0);
                    console.log('STATE register closed with 140 after wallet recovery');
                }
                console.log('STATE verified original wallet refund', used, 'cash', 40 - used, layout);
                continue;
            }
            await wait('#refund .refund-line input:focus');
            assert.equal(result.wallet, true);
            assert.equal(result.lines.length, 1);
            assert.ok(!JSON.stringify(result).includes(name));
            assert.ok(!JSON.stringify(result).includes(String(customer)));
            await press('Escape');
            await wait('#find-return:focus');
            const request = (path, data) => page.evaluate(({ path, data }) => new Promise(resolve =>
                window.PosnicPro.post({ url: 'sales/keyboard-return' + path, data: JSON.stringify(data),
                    quietStatuses: [403, 409] }, resolve, xhr => resolve(xhr.status))), { path, data });
            const scope = { register_id: saved.cashregister_id, expectedBranch: String(saved.branch_id), expectedUser: String(saved.user_id),
                currency: saved.currencyCode, digits: saved.currencyDigits, id: String(saved._id) };
            assert.equal(await request('', { ...scope, revision: result.revision, count: 0, lines: [] }), 400);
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
            assert.equal((await request('-review', scope)).wallet, true);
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

async function verifyClosedShift({ page, db, open, registerPost, wait, press, saved, path, back, ledger,
    capture, writes, used, customers, customer, balance, sales, watch }) {
    // Recreate an older already-closed session only in this synthetic shop.
    // Today's normal close was rejected above.
    const registers = db.collection('cashregister');
    const previous = { _id: open._id };
    await registers.updateOne(previous, { $set: { register_status: 'Closed',
        register_closedate: new Date(), closing_expected: 140, closing_counted: 140 } });
    const original = await registers.findOne(previous);
    const next = await registerPost('registerAdd', { register_name: open.register_name,
        register_Id: String(open.register_id), opening_float: 50 });
    assert.equal(next.status, 200, JSON.stringify(next));
    const arabic = process.argv.includes('--wallet-rtl');
    const locale = arabic ? 'ar' : process.argv.includes('--wallet-tamil') ? 'ta' : '_english';
    const labels = require('../../../languages/' + locale + '.json');
    if (locale !== '_english') {
        await page.evaluate(code => localStorage.setItem('language_code', code), locale);
        await page.setViewport({ width: 1024, height: 768 });
    }
    await page.evaluate(id => localStorage.setItem('cash_register_id', id), next.data);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.layout-choice', { visible: true, timeout: 30000 });
    await page.select('.layout-choice', 'keyboard');
    await wait('#find-return');
    const current = await registers.findOne({ register_status: 'Opened' });
    assert.equal(String(current._id), next.data);
    await page.focus('#find-return');
    await press('Enter');
    await wait('#refund-number:focus');
    await page.keyboard.type(saved.sales_id);
    const previousRead = page.waitForResponse(r => new URL(r.url()).pathname === path + '-review');
    await press('Enter');
    const prior = await (await previousRead).json();
    assert.equal(prior.walletRecovery?.earlierShift, true, JSON.stringify(prior));
    await wait(back);
    const before = await page.$eval('#refund', el => el.innerText);
    assert.equal(await page.evaluate(() => document.documentElement.dir), arabic ? 'rtl' : 'ltr');
    assert.ok(before.includes(labels.lang_wallet_earlier_shift), before);
    assert.equal(await page.$eval('#refund .primary', el => el.textContent), labels.lang_wallet_return_finish);
    const amounts = async () => page.$$eval('#refund section bdi', els => els.map(el => el.textContent
        .replace(/[٠-٩]/g, c => String(c.charCodeAt(0) - 1632)).replace(/[^0-9]/g, '')));
    assert.deepEqual(await amounts(), ['2500']);
    assert.equal(await page.$eval('#refund h2 bdi', el => el.dir), 'ltr');
    assert.equal(await ledger.countDocuments({ sale_id: saved._id, type: 'in' }), 0);
    if (process.env.BOARD) await capture('prior');
    const badAmount = await page.evaluate(data => new Promise(resolve =>
        window.PosnicPro.post({ url: 'sales/keyboard-return', data: JSON.stringify(data),
            quietStatuses: [409] }, () => resolve(200), xhr => resolve(xhr.status))), {
        id: prior.id, register_id: next.data, expectedBranch: String(saved.branch_id),
        expectedUser: String(saved.user_id), currency: saved.currencyCode, digits: saved.currencyDigits,
        revision: prior.revision, finishWallet: prior.walletRecovery.requestId,
        earlierShift: true, walletAmount: 40,
    });
    assert.equal(badAmount, 409);
    assert.equal(await ledger.countDocuments({ sale_id: saved._id, type: 'in' }), 0);
    const lost = process.argv.includes('--wallet-previous-lost');
    if (lost) await page.evaluate(() => {
        const post = window.PosnicPro.post;
        window.PosnicPro.post = function(params, done, fail) {
            if (params.url !== 'sales/keyboard-return') return post.call(this, params, done, fail);
            window.PosnicPro.post = post;
            return post.call(this, params, () => fail({ status: 0 }), fail);
        };
    });
    await press('Tab');
    await wait('#refund .primary:focus');
    const credit = page.waitForResponse(r => new URL(r.url()).pathname === path);
    await press('Enter');
    const finished = await credit;
    assert.equal(finished.status(), 200);
    assert.equal((await finished.json()).data.earlierShift, true);
    await wait(back);
    if (lost) {
        const beforeCheck = writes.length;
        await press('Tab');
        await wait('#refund .primary:focus');
        const confirmed = page.waitForResponse(r => new URL(r.url()).pathname === path + '-review');
        await press('Enter');
        const checked = await (await confirmed).json();
        assert.equal(checked.recorded.earlierShift, true);
        assert.equal(checked.recorded.allocation.Wallet, used);
        await wait(back);
        assert.equal(writes.length, beforeCheck);
        console.log('STATE recovered closed shift confirmation without replay');
    }
    const after = await page.$eval('#refund', el => el.innerText);
    assert.ok(after.includes(labels.lang_wallet_earlier_done), after);
    assert.deepEqual(await amounts(), ['2500']);
    if (process.env.BOARD) await capture('prior-done');
    const retry = await page.evaluate(data => new Promise(resolve =>
        window.PosnicPro.post({ url: 'sales/keyboard-return', data, quietStatuses: [409] },
            () => resolve(200), xhr => resolve(xhr.status))), finished.request().postData());
    assert.equal(retry, 409);
    assert.equal(await ledger.countDocuments({ sale_id: saved._id, type: 'in' }), 1);
    assert.equal((await customers.findOne({ _id: customer })).balance, balance);
    assert.deepEqual(await registers.findOne(previous), original);
    assert.deepEqual(await registers.findOne({ _id: current._id }), current);
    assert.equal((await sales.findOne({ _id: saved._id })).items_return.length, 1);
    await press('Escape');
    await wait('#product-query:focus');
    page.off('request', watch);
    console.log('STATE closed shift wallet restored once, drawers 140 and 50 unchanged');
}
