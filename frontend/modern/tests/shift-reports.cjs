'use strict';
// Run via sandbox.cjs --shift-roundtrip --many-registers --shift-reports --local-float.
const assert = require('node:assert/strict');

module.exports = async function verifyReports(page, { origin, sale, physical, capture }) {
    assert.ok(['localhost', '127.0.0.1'].includes(new URL(origin).hostname));
    assert.equal(new URL(page.url()).origin, origin);
    const panel = '#registerreport_new .lf-report-dialog';
    const combo = '#register_report_value + .select2 .select2-selection';
    const search = panel + ' .select2-search__field';
    const options = panel + ' .select2-results__option[aria-selected]';
    const selected = () => page.$eval('#register_report_value', el => el.value);
    const press = key => page.keyboard.press(key);
    const salesPath = '/sales/salesReports';
    const pathOf = req => new URL(req.url()).pathname;
    let hiddenReads = 0;
    const track = req => { if (pathOf(req) === salesPath) hiddenReads++; };
    page.on('request', track);
    try {
        await page.goto(origin + '/public/dashboard.html#/registerreport', { waitUntil: 'domcontentloaded' });
        const trigger = '#registerreport_new .report-options-trigger button';
        await page.waitForSelector(trigger, { visible: true, timeout: 60000 });
        await page.waitForFunction(() =>
            document.querySelector('#view_registerreport tbody')?.innerText.includes('Counter 703'));
        const cells = await page.$$eval('#view_registerreport tbody tr:first-child td',
            row => row.map(cell => cell.innerText.trim()));
        assert.match(cells[4], /(?:^|\s)100\.00$/);
        assert.match(cells[5], /(?:^|\s)140\.00$/);
        assert.equal(await selected(), physical);
        await capture('report');

        await page.focus(trigger);
        await press('Enter');
        await page.waitForSelector(combo, { visible: true });
        await page.focus(combo);
        await press('Enter');
        await page.waitForSelector(search + ':focus', { visible: true });
        assert.equal(await page.$$eval(options, rows => rows.length), 13);
        await page.keyboard.type('TER 71');
        await press('ArrowDown');
        await press('Escape');
        assert.equal(await selected(), physical);
        await page.waitForSelector(combo + ':focus', { visible: true });
        await press('Enter');
        await page.waitForSelector(search, { visible: true });
        assert.equal(await page.evaluate(s => document.activeElement === document.querySelector(s), search), true);
        await page.keyboard.type('ter 71');
        await page.waitForFunction(s => document.querySelectorAll(s).length === 4, {}, options);
        await capture('matches');
        const next = page.waitForResponse(r => pathOf(r) === '/registers/registerReportTable' &&
            r.request().method() === 'GET');
        await press('ArrowDown');
        await press('Enter');
        const response = await next;
        const other = '711'.padStart(24, '0');
        assert.equal(response.status(), 200);
        assert.equal(new URL(response.url()).searchParams.get('register'), other);
        assert.equal(await selected(), other);
        assert.equal((await response.json()).data.total, 0);
        await page.focus(panel + ' footer button');
        await press('Enter');
        await page.waitForFunction(() => !document.querySelector('#registerreport_new dialog').open &&
            !document.querySelector('#view_registerreport tbody').innerText.includes('Counter 703'));
        assert.equal(hiddenReads, 0);
        await capture('applied');
    } finally {
        page.off('request', track);
    }

    const active = page.waitForResponse(r => pathOf(r) === salesPath && r.request().method() === 'GET');
    await page.evaluate(() => { location.hash = '#/salereport'; });
    const result = await active;
    assert.equal(result.status(), 200);
    const { data } = await result.json();
    assert.equal(data.total, 1);
    assert.equal(String(data.list[0]._id), String(sale._id));
    const receipt = '#view_salereport tbody a[href="#/salereport/' + sale._id + '"]';
    await page.waitForSelector(receipt, { visible: true });
    const row = await page.$eval(receipt, link => ({
        number: link.textContent.trim(),
        total: link.closest('tr').lastElementChild.innerText.trim()
    }));
    assert.equal(row.number, sale.sales_id);
    assert.match(row.total, /(?:^|\s)40\.00$/);
    await capture('explicit-sales');
    console.log('STATE register report 703 to 711, exact saved receipt and amount verified');
};
