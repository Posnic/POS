const path = require('node:path');
const ROOT = path.resolve(__dirname, '../..');
const puppeteer = require(path.join(ROOT, 'api/node_modules/puppeteer'));
const fs = require('fs'),
  assert = require('assert/strict');
const read = (f) => fs.readFileSync(path.join(ROOT, 'frontend', f), 'utf8');
const html = read('modules/sales_write.html'),
  js = read('static/script/js/modules/js/sales.js').replace(/\r\n/g, '\n');
const toolbar = html.slice(
  html.indexOf('<div class="col-12 input-group bootstrap-touchspin sales-search-toolbar'),
  html.indexOf('</div>', html.indexOf('id="quick_sale_btn"')) + 6,
);
const source =
  js.slice(js.indexOf('PosnicPro.sugRow ='), js.indexOf('PosnicPro.sugActionRow =')) +
  '\n' +
  js.slice(
    js.indexOf('var itemLookupSeq = 0;'),
    js.indexOf('\n});', js.indexOf('var itemLookupSeq = 0;')),
  );
(async () => {
  const browser = await puppeteer.launch({ headless: true });
  try {
    for (const width of [560, 640, 745, 940, 390, 320]) {
      const page = await browser.newPage();
      await page.setViewport({ width: width * 2 + 80, height: 720 });
      await page.setContent(
        '<div id="sales_new" style="margin-left:40px;width:' + width + 'px">' + toolbar + '</div>',
      );
      for (const f of ['bootstrap.min.css', 'custom.css', 'modules/sales.css', 'theme-variables.css'])
        await page.addStyleTag({ content: read('static/style/css/' + f) });
      for (const f of ['jquery.min.js', 'jQuery-Autocomplete.min.js'])
        await page.addScriptTag({ content: read('static/script/js/' + f) });
      await page.evaluate(() => {
        document.querySelector('#qs-sale').hidden = false;
        window.PosnicBillingSearch = { expired: () => false, price: () => ({ price: 43 }) };
        window.PosnicPro = {
          local: { get: (k) => (k === 'currencySign' ? '₹' : null) },
          resolveTile: () => ({}),
          sales: { askSearchQuantity: (item, id) => (window.picked = id) },
          get: (_, cb) =>
            cb({
              suggestions: ['GREEN', 'BLUE', 'RED'].map((s, i) => ({
                item_id: i + 1,
                itemid: 'SKU-0000000' + i,
                item_name:
                  'ABC Desk lamp ' +
                  s +
                  (i === 2 ? ' EXTRA-LONG-UNBROKEN-PRODUCT-IDENTIFIER-1234567890123456' : ''),
                available_quantity: 12,
                sales_search_display_fields: ['sku', 'price', 'stock', 'image'],
              })),
            }),
        };
      });
      await page.addScriptTag({ content: source });
      await page.type('#sales_new_item_name', 'abc');
      await page.waitForSelector('.autocomplete-suggestions', { timeout: 3000 });
      let result = await page.evaluate(() => {
        const el = (s) => document.querySelector(s),
          box = (s) => el(s).getBoundingClientRect();
        return {
          input: Math.round(box('#sales_new_item_name').width),
          list: Math.round(box('.autocomplete-suggestions').width),
          clipped: [...document.querySelectorAll('.sug-name,.sug-meta,.sug-row,.sales-search-toolbar')]
            .filter((e) => e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1)
            .map((e) => e.className),
          edge: box('.autocomplete-suggestions').right <= box('#sales_new').right + 1,
          chosen: window.picked || 0,
        };
      });
      console.log(width, result);
      assert.deepEqual(result.clipped, []);
      assert.ok(result.input >= Math.min(width - 40, 365));
      assert.equal(result.list, result.input);
      assert.ok(result.edge);
      assert.equal(result.chosen, 0);
      if (process.argv[2])
        await page.screenshot({
          path: path.join(process.argv[2], 'sale-search-' + width + '.png'),
          clip: { x: 35, y: 0, width: width + 10, height: 365 },
        });
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
      assert.equal(await page.evaluate(() => window.picked), 2);
      await page.close();
    }
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
