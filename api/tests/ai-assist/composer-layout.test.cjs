/* global document, innerWidth, requestAnimationFrame, window */
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const puppeteer = require('puppeteer');
const root = path.resolve(__dirname, '../../../frontend/static');
const sizes = [
  [320, 568],
  [375, 667],
  [390, 844],
  [414, 896],
  [568, 320],
  [844, 390],
  [768, 1024],
  [1024, 768],
  [1280, 720],
  [1440, 900],
  [1920, 1080],
];
test('long drafts and send controls stay reachable through keyboard opening and closing', async (t) => {
  const browser = await puppeteer.launch({
    pipe: true,
    executablePath: process.env.ASSIST_BROWSER_BIN || undefined,
  });
  t.after(() => browser.close());
  const results = [],
    errors = [];
  for (const [width, height] of sizes) {
    const page = await browser.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    await page.setViewport({ width, height, hasTouch: width <= 1024 });
    await page.addStyleTag({
      path: path.join(root, 'style/css/modules/ask-posnic.css'),
    });
    await page.addScriptTag({
      path: path.join(root, 'script/js/jquery.min.js'),
    });
    await page.evaluate(() => {
      window.PosnicPro = {
        i18n: { t: (k, v) => v },
        local: { get: (k) => (k === 'branch_id_set' ? 'test-outlet' : null) },
        request: (o, ok) =>
          ok({
            type: 'success',
            data: {
              cloud: true,
              mode: 'ask',
              models: {},
              answer: 'Review the order.',
            },
          }),
      };
    });
    await page.addScriptTag({
      path: path.join(root, 'script/js/core/ai-assist-widget.js'),
    });
    await page.click('#ai-assist-launch');
    const selector = '#ai-assist-chat > form > textarea';
    const draft = Array.from({ length: 9 }, (_, i) => i + 1 + ' x coffee').join(
      '\n',
    );
    await page.focus(selector);
    await page.keyboard.sendCharacter(draft);
    for (const mode of ['compact', 'expanded']) {
      if (mode === 'expanded')
        await page.click('#ai-assist-chat [data-do=expand]');
      await page.focus(selector);
      for (const phase of ['normal', 'keyboard', 'restored']) {
        const visible =
          phase === 'keyboard' ? Math.round(height * 0.51) : height;
        const result = await page.evaluate(
          async ({ visible, selector, draft }) => {
            const view = window.visualViewport;
            Object.defineProperty(view, 'height', {
              configurable: true,
              value: visible,
            });
            view.dispatchEvent(new Event('resize'));
            await new Promise((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(resolve)),
            );
            const panel = document.querySelector('#ai-assist-chat');
            const field = document.querySelector(selector),
              send = panel.querySelector('.assist-tools button[type=submit]');
            const hit = (el) => {
              const r = el.getBoundingClientRect();
              return (
                r.top >= 0 &&
                r.bottom <= visible + 1 &&
                r.left >= 0 &&
                r.right <= innerWidth + 1 &&
                el.contains(
                  document.elementFromPoint(
                    r.x + r.width / 2,
                    r.y + r.height / 2,
                  ),
                )
              );
            };
            return {
              header: hit(panel.querySelector('[data-do=expand]')),
              field: hit(field),
              send: hit(send),
              draft: field.value === draft,
              fontSize: parseFloat(window.getComputedStyle(field).fontSize),
              focus: document.activeElement === field,
              overflow:
                document.documentElement.scrollWidth > innerWidth ||
                panel.scrollWidth > panel.clientWidth + 1,
              top: panel.getBoundingClientRect().top,
              feed: panel.querySelector('.assist-feed').clientHeight,
            };
          },
          { visible, selector, draft },
        );
        results.push({ width, height, mode, phase, visible, ...result });
        if (process.env.ASSIST_LAYOUT_DIR && phase === 'keyboard')
          await page.screenshot({
            path: path.join(
              process.env.ASSIST_LAYOUT_DIR,
              width + '-' + mode + '.png',
            ),
            clip: { x: 0, y: 0, width, height: visible },
          });
      }
    }
    await page.close();
  }
  if (process.env.ASSIST_LAYOUT_DIR)
    fs.writeFileSync(
      path.join(process.env.ASSIST_LAYOUT_DIR, 'results.json'),
      JSON.stringify(
        { browser: await browser.version(), results, errors },
        null,
        2,
      ),
    );
  assert.deepEqual(errors, []);
  assert.deepEqual(
    results.filter(
      (r) =>
        (r.width <= 1024 && r.fontSize < 16) ||
        !r.header ||
        !r.field ||
        !r.send ||
        !r.focus ||
        !r.draft ||
        r.overflow ||
        r.top < 0,
    ),
    [],
  );
});
