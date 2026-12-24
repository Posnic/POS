'use strict';

const test = require('node:test');
const fs = require('node:fs'),
  path = require('node:path'),
  http = require('node:http'),
  assert = require('node:assert/strict');
const pp = require('puppeteer');
const frontend = path.resolve(__dirname, '../../../frontend');
const build = path.resolve(
  process.env.ASSIST_PDF_BUILD ||
    path.join(frontend, 'node_modules/pdfjs-dist/build'),
);

test('local PDF worker keeps purchase costs out of sales lines and rejects invalid input', async (t) => {
  const files = new Map([
    [
      '/assist-pdf-lines.mjs',
      path.join(frontend, 'static/script/js/core/assist-pdf-lines.mjs'),
    ],
    ['/assist-pdf.mjs', build + '/pdf.min.mjs'],
    ['/assist-pdf-worker.mjs', build + '/pdf.worker.min.mjs'],
  ]);
  let worker = false;
  const server = http.createServer((req, res) => {
    if (req.url === '/') {
      res.setHeader('Content-Type', 'text/html');
      return res.end('<html><body>test</body></html>');
    }
    if (!files.has(req.url)) {
      res.writeHead(404);
      return res.end();
    }
    if (req.url.includes('worker')) worker = true;
    res.setHeader('Content-Type', 'text/javascript');
    res.end(fs.readFileSync(files.get(req.url)));
  });
  const browser = await pp.launch({
    executablePath: process.env.CHROME_PATH || undefined,
    pipe: true,
  });
  try {
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const page = await browser.newPage();
    await page.goto('http://127.0.0.1:' + server.address().port);
    await page.setContent(
      '<p style="break-after:page">3 x Lime @ 12.50</p><p>2 x Orange @ 9</p>',
    );
    const pdf = await page.pdf();
    const data = await page.evaluate(async (bytes) => {
      const { extractLines } = await import('/assist-pdf-lines.mjs');
      const file = new File([new Uint8Array(bytes)], 'order.pdf');
      const purchase = await extractLines(file, true),
        sale = await extractLines(file, false);
      let rejected = false;
      try {
        await extractLines(new File(['invalid'], 'bad.pdf'), false);
      } catch {
        rejected = true;
      }
      return { purchase, sale, rejected };
    }, Array.from(pdf));
    assert.ok(worker);
    assert.ok(data.rejected);
    assert.equal(data.purchase.pages.length, 2);
    assert.equal(data.purchase.lines, '3 x Lime @ 12.50\n2 x Orange @ 9');
    assert.equal(data.sale.lines, '3 x Lime\n2 x Orange');
    t.diagnostic('Verified two sales lines and two costed purchase lines');
  } finally {
    server.close();
    await browser.close();
  }
});
