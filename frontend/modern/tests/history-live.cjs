'use strict';

const assert = require('node:assert/strict');
const input = '[data-lf="sales"] .lf-q';
const button = '#sales_list_rows .sl-bill button';

// Exercise the real subscription handler and list API with an isolated synthetic signal.
// A direct Mongo fixture write does not pass through the HTTP change publisher.
async function signal(page) {
    await page.evaluate(() => {
        const source = PosnicPro.realtime._source;
        if (!source) throw Error('No sales event subscription');
        source.dispatchEvent(new MessageEvent('message', {data: JSON.stringify({type:'change', entity:'sales'})}));
    });
}

async function checkRecovery(page) {
    await page.waitForFunction(() => document.activeElement.id === 'sales_filter_btn', {timeout:8000});
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    const state = await page.evaluate(() => {
        const box = s => document.querySelector(s).getBoundingClientRect();
        const title = box('#sales .page-title');
        const filter = box('#sales_filter_btn');
        const header = box('.topbar');
        const toolbar = box('#sales .row_filter');
        const notice = document.getElementById('offline_recovery_notice');
        return {
            width:innerWidth, height:innerHeight, header:header.bottom, title:title.top,
            controls:toolbar.height, filter:filter.bottom,
            recoveryTop:notice?.offsetHeight ? notice.querySelector('button')?.getBoundingClientRect().top : null,
            gap:notice?.offsetHeight ? title.top-notice.getBoundingClientRect().bottom : null,
            filterVisible:document.elementFromPoint(filter.x+filter.width/2,filter.y+filter.height/2)
                ?.closest('#sales_filter_btn') != null,
            overflow:document.documentElement.scrollWidth - innerWidth,
        };
    });
    console.log('STATE history recovery', JSON.stringify(state));
    assert.ok(state.title >= state.header && state.filter <= state.height && state.filterVisible);
    assert.ok(state.overflow <= 1);
    if (state.gap != null) {
        assert.ok(state.gap >= 0 && state.gap <= 60);
        assert.ok(state.recoveryTop >= state.header);
    }
}

exports.watch = async page => {
    await page.waitForSelector(input, {visible:true, timeout:10000});
    const filtered = page.waitForResponse(r => {
        const url = new URL(r.url());
        return url.pathname === '/sales' && url.searchParams.get('filters')?.includes('WALLET') && r.ok();
    }, {timeout:10000});
    await page.type(input, 'WALLET');
    await filtered;
    await page.waitForFunction(() => PosnicPro.sales._histRows?.length === 0 &&
        PosnicPro.listFilter._mounted.sales.state.search === 'WALLET' &&
        !document.querySelector('#sales_history_summary').textContent.includes('Loading'), {timeout:6000});
    await page.focus(input);
};

exports.receive = async (page, sales, bill) => {
    await signal(page);
    await page.waitForSelector(button, {visible:true,timeout:8500});
    assert.deepEqual(await page.evaluate(sel => [document.activeElement.matches(sel),
        document.querySelector(sel).value], input), [true,'WALLET']);
    await page.focus(button);
    const row = await sales.findOne({_id:bill});
    assert.equal(row.sales_id, 'QA-WALLET-03');
    await sales.updateOne({_id:bill}, {$set:{sales_id:'QA-WALLET-04'}});
    await signal(page);
    await page.waitForFunction(sel => document.querySelector(sel)?.textContent.includes('QA-WALLET-04'),
        {timeout:8500},button);
    assert.ok(await page.evaluate(sel => document.activeElement.matches(sel), button));
    await page.screenshot({path:require('node:path').join(process.env.BOARD,'sale-corrected.png')});
    // Simulate a transport gap without disconnecting the synthetic shop API.
    await page.waitForFunction(() => PosnicPro.realtime.connected);
    await page.evaluate(() => PosnicPro.realtime._source.dispatchEvent(new Event('error')));
    assert.equal(await page.evaluate(() => PosnicPro.realtime.connected), false);
    await sales.updateOne({_id:bill}, {$set:{sales_id:'QA-WALLET-05'}});
    await page.waitForFunction(sel => document.querySelector(sel)?.textContent.includes('QA-WALLET-05'),
        {timeout:40000},button);
    assert.ok(await page.evaluate(sel => document.activeElement.matches(sel), button));
    console.log('STATE missed correction recovered by fallback timer');
    await sales.updateOne({_id:bill}, {$set:{sales_id:'QA-WALLET-06'}});
    await page.evaluate(() => PosnicPro.realtime._source.dispatchEvent(new Event('open')));
    await page.waitForFunction(sel => document.querySelector(sel)?.textContent.includes('QA-WALLET-06'),
        {timeout:8500},button);
    assert.ok(await page.evaluate(sel => document.activeElement.matches(sel), button));
    assert.equal(await page.$eval(input, el => el.value), 'WALLET');
    console.log('STATE missed correction recovered on simulated stream reconnect');
    await sales.updateOne({_id:bill}, {$set:{sales_id:row.sales_id}});
    await signal(page);
    await page.waitForFunction(sel => document.querySelector(sel)?.textContent.includes('QA-WALLET-03'),
        {timeout:8500},button);
    assert.equal(await page.$eval(input, el => el.value), 'WALLET');
    // A corrected business date can move the only result out of Today's list.
    // Keep the synthetic record intact for the following deletion checks.
    const previous = page.viewport();
    await page.setViewport({width:800,height:600});
    try {
        await page.focus(button);
        await sales.updateOne({_id:bill}, {$set:{date:new Date(row.date.getTime()-7*86400000)}});
        await signal(page);
        await checkRecovery(page);
        await page.screenshot({path:require('node:path').join(process.env.BOARD,'sale-filter-focus.png')});
    } finally {
        await sales.updateOne({_id:bill}, {$set:{date:row.date}});
        if (previous) await page.setViewport(previous);
    }
    await signal(page);
    await page.waitForSelector(button, {visible:true,timeout:8500});
    console.log('STATE live history first sale, same-ID correction, filter and focus verified');
};

// Browser-only second window in the same signed-in synthetic shop. This time the
// real DELETE endpoint publishes the change. Do not inject an event or reload.
exports.observeRemoval = async (page, remove) => {
    const observer = await page.browserContext().newPage();
    try {
        const errors = [];
        observer.on('pageerror', e => errors.push(e.message));
        const origin = new URL(page.url()).origin;
        await observer.goto(origin + '/public/dashboard.html', {waitUntil:'domcontentloaded'});
        await observer.waitForFunction(() => location.hash === '#/dashboard' && window.PosnicPro?.sales, {timeout:30000});
        await observer.evaluate(() => document.querySelector('#view_sales_page').click());
        await observer.waitForFunction(() => location.hash === '#/sales' &&
            PosnicPro.realtime.connected && !document.hidden, {timeout:20000});
        await observer.waitForSelector(button, {visible:true,timeout:12000});
        assert.equal(await observer.$eval(button, el => el.textContent.trim()), 'QA-WALLET-03');
        await observer.focus(button);
        await observer.evaluate(() => {
            window.receivedSalesChange = false;
            PosnicPro.realtime._source.addEventListener('message', msg => {
                const event = JSON.parse(msg.data);
                if (event.type === 'change' && event.entity === 'sales') window.receivedSalesChange = true;
            });
        });
        await remove();
        await observer.waitForFunction(() => window.receivedSalesChange &&
            !document.querySelector('#sales_list_rows .sl-bill button') &&
            PosnicPro.sales._histRows?.length === 0, {timeout:10000});
        assert.equal(await observer.evaluate(() => document.activeElement.id), 'sales_filter_btn');
        await checkRecovery(observer);
        assert.deepEqual(errors, []);
        await observer.screenshot({path:require('node:path').join(process.env.BOARD,'sale-observer.png')});
        console.log('STATE second window received actual sale removal, empty list and filter focus');
    } catch (error) {
        console.log('STATE observer', await observer.evaluate(() => [location.hash, document.hidden,
            window.PosnicPro?.realtime?.connected, window.PosnicPro?.realtime?._source?.readyState,
            !!window.receivedSalesChange, document.activeElement.id]));
        throw error;
    } finally {
        await observer.close();
    }
};
