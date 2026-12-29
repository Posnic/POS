'use strict';

// Offline browser exercise for the renderer shared by the dashboard and the till.
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const puppeteer = require('node:module').createRequire(path.resolve('api/package.json'))('puppeteer');

async function main() {
  const browser = await puppeteer.launch({ headless: true, args: ['--disable-background-networking'] });
  try {
    const page = await browser.newPage();
    await page.setOfflineMode(true);
    for (const file of ['jspdf.umd.min.js', 'core/document-sheet.js'])
      await page.addScriptTag({ path: path.resolve('frontend/static/script/js', file) });
    const names = ['قهوة عربية SKU-14', 'தேநீர் T-08', '茉莉花茶 茶-28', 'Café latte'];
    for (const paperSize of ['a5', 'a4', 'letter']) {
      const { url, pages } = await page.evaluate(({ names, paperSize }) => {
        const data = {
          currencyCode: 'INR', currencyDigits: 2, subtotal: 400, total: 400,
          quote_id: 'Q-012', created_date: '2026-12-29', customer_name: 'ليلى',
          items: names.map((item_name, i) => ({
            item_name, item_id: String(i), qty: 1, unit_price: 100, line_total: 100,
          })),
          counter_units: [{ item_id: '1', unit: 'கப்' }],
        };
        const pdf = window.PosnicDocumentSheet(window.jspdf.jsPDF, data, { name: 'Test Bakery' },
          null, { paperSize }, { t: (_, text) => text, markupNote: () => '', taxBreakup: () => [] });
        return { url: pdf.output('datauristring'), pages: pdf.documentPageText };
      }, { names, paperSize });
      const bytes = Buffer.from(url.split(',')[1], 'base64');
      if (process.env.BOARD)
        fs.writeFileSync(path.join(process.env.BOARD, paperSize + '.pdf'), bytes);
      assert.equal(pages?.length, 1, 'page text unavailable');
      for (const text of [...names, 'ليلى', 'கப்', 'INR 400.00'])
        assert.ok(pages[0].join(' ').includes(text), text);
      assert.ok(bytes.includes(Buffer.from('/ActualText <FEFF')));
      console.log('STATE document text preserved', paperSize, bytes.length);
    }
  } finally {
    await browser.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
