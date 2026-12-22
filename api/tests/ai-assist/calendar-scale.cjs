/* global window, document, requestAnimationFrame, MutationObserver */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

module.exports = async function calendarScale({ url, branch, operators, days, results, client }) {
  const folder = process.env.ASSIST_CALENDAR_SCALE;
  const expected = Array.from(days, ([day, [amount, count]]) => [day, amount, count]);
  assert.equal(expected.length, 30);
  const question = 'Show a sales calendar from ' + expected[0][0] + ' to ' + expected.at(-1)[0];
  const browser = await require('puppeteer').launch({
    pipe: true,
    executablePath: process.env.ASSIST_BROWSER_BIN,
  });
  const samples = [];
  const startEvents = [];
  function capture(event) {
    if (event.commandName === 'aggregate' && event.command.aggregate === 'sales')
      startEvents.push(event.requestId);
  }
  const durations = new Map();
  function complete(event) {
    if (startEvents.includes(event.requestId)) durations.set(event.requestId, event.duration);
  }
  client.on('commandStarted', capture);
  client.on('commandSucceeded', complete);
  try {
    results.calendar = { question, expected, browser: await browser.version(), samples };
    for (const width of [390, 768, 1440]) {
      for (let i = 0; i < 8; i++) {
        const page = await browser.newPage();
        const headers = {
          authorization: 'Bearer ' + operators[i % operators.length],
          'x-branch-id': String(branch),
        };
        const errors = await require('./responsive-checkout.cjs').openTill(
          page,
          url,
          { width, height: 900 },
          { headers }
        );
        if (width >= 768) await page.click('#ai-assist-chat [data-do=expand]');
        const panel = await page.$('#ai-assist-chat');
        await page.focus('#ai-assist-chat form textarea');
        await page.keyboard.sendCharacter(question);
        const before = await page.metrics();
        await page.evaluate(() => {
          const root = document.querySelector('#ai-assist-chat');
          window.observed = { discarded: 0 };
          const observer = new MutationObserver((records) => {
            for (const m of records)
              for (const n of m.removedNodes) {
                const selector = 'table,.assist-trend-nav';
                if (n.matches?.(selector)) window.observed.discarded++;
              }
            if (!root.querySelector('.assist-calendar .assist-inspect-date')) return;
            observer.disconnect();
            requestAnimationFrame(() =>
              requestAnimationFrame(() => {
                window.observed.ready = performance.now();
              })
            );
          });
          observer.observe(root, { childList: true, subtree: true });
          root.addEventListener(
            'keydown',
            () => {
              window.observed.start = performance.now();
            },
            { once: true, capture: true }
          );
        });
        const res = page.waitForResponse((r) => r.url() === url + '/api/ask-posnic/ask');
        const offset = startEvents.length;
        await page.keyboard.press('Enter');
        const response = await res;
        const data = (await response.json()).data;
        assert.equal(response.status(), 200);
        assert.equal(data.intent, 'daily_sales');
        assert.deepEqual(data.presentation.rows, expected);
        await page.waitForFunction(() => window.observed.ready);
        const timings = await page.evaluate(() => {
          const { ready, start, discarded } = window.observed;
          const request = performance
            .getEntriesByType('resource')
            .filter((e) => e.name.endsWith('/api/ask-posnic/ask'))
            .at(-1);
          return {
            api: request.duration,
            render: ready - request.responseEnd,
            interactive: ready - start,
            discarded,
          };
        });
        assert.equal(timings.discarded, 0, 'Rendered an unused view before the calendar');
        const after = await page.metrics();
        const headline = await page.$eval(
          '.assist-spark',
          (el) => el.parentElement.firstChild.textContent
        );
        assert.equal(
          headline,
          expected
            .reduce((sum, r) => sum + r[1], 0)
            .toLocaleString('en-US', { minimumFractionDigits: 2 })
        );
        if (!i) await panel.screenshot({ path: path.join(folder, width + '-overview.png') });
        await page.$eval('.assist-month-days', (el) => el.scrollIntoView({ block: 'center' }));
        if (!i) await panel.screenshot({ path: path.join(folder, width + '-calendar.png') });
        const drill = await page.evaluate(async () => {
          const frame = () =>
            new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const first = document.querySelector(
            '.assist-calendar button[data-day]:not([data-level=gap])'
          );
          const box = first.getBoundingClientRect();
          if (document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) !== first)
            throw Error('Calendar date obscured');
          const start = performance.now();
          first.click();
          await frame();
          const selected = first.getAttribute('aria-label').slice(0, 10);
          const next = performance.now();
          document.querySelector('.assist-inspect-date').click();
          await frame();
          const row = document.querySelector('tr.assist-selected-row');
          return {
            selected,
            feedback: next - start,
            table: performance.now() - next,
            row: [...row.cells].map((c) => c.textContent),
          };
        });
        const row = expected.find((r) => r[0] === drill.selected);
        assert.deepEqual(drill.row, [
          row[0],
          row[1].toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
          String(row[2]),
        ]);
        if (!i) await panel.screenshot({ path: path.join(folder, width + '-table.png') });
        assert.deepEqual(errors, []);
        const database = startEvents.slice(offset).map((id) => durations.get(id));
        assert.ok(database.length && database.every(Number.isFinite));
        samples.push({
          width,
          headline,
          ...timings,
          ...drill,
          database,
          heapBefore: before.JSHeapUsedSize,
          heapAfter: after.JSHeapUsedSize,
        });
        await page.close();
        fs.writeFileSync(process.env.ASSIST_RECEIPT_SCALE, JSON.stringify(results, null, 2));
      }
    }
  } finally {
    client.off('commandStarted', capture);
    client.off('commandSucceeded', complete);
    await browser.close();
  }
};
