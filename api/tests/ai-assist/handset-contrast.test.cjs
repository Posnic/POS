'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const path = require('node:path');
const { contrast, measure } = require('./handset-contrast.cjs');

test('contrast uses linear sRGB and unrounded ratios', () => {
  const white = [255,255,255];
  assert.equal(contrast(white, [0,0,0]), 21);
  assert.equal(contrast(white, white), 1);
  assert.ok(contrast(white, [118,118,118]) >= 4.5);
  assert.ok(contrast(white, [119,119,119]) < 4.5);
});

test('probe detects faint text over a chart and restores scroll after inspecting clipped content',
  { skip: !process.env.ASSIST_HANDSET_ROOT }, async t => {
    const { chromium } = require(path.join(process.env.ASSIST_HANDSET_ROOT, 'node_modules/playwright'));
    const browser = await chromium.launch({ executablePath: process.env.ASSIST_BROWSER_BIN });
    t.after(() => browser.close());
    const page = await browser.newPage({viewport: {width: 320, height: 568}});
    await page.setContent(`<style>body{font:16px sans-serif} #drawer{height:110px;overflow:auto}
      #chart{position:absolute;top:0;left:0;width:100%;height:80px;z-index:-1}
      #faint{color:#777} #strong{color:#fff} #low{margin-top:300px;color:#ccc}
      #weak::placeholder{color:#ddd}</style>
      <svg id="chart"><rect width="100%" height="100%" fill="#111"/></svg>
      <div id="strong">Revenue</div><div id="faint">Margin</div>
      <div id="drawer"><div id="low">Discount</div></div>
      <button disabled id="off">Unavailable</button>
      <input placeholder="Search" id="weak">
      <div hidden id="hidden">Unpainted</div>`);
    const ids = ['strong','faint','low','off','weak','hidden','missing'];
    const result = await measure(page, page.screenshot.bind(page), ids.map(id => ['#'+id]));
    assert.deepEqual(result.map(r => r.state),
      ['pass','fail','fail','disabled','fail','no-visible-ink','review']);
    assert.deepEqual(result[0].background,[17,17,17]);
    assert.equal(result[2].scrolled, true);
    assert.equal(await page.locator('#drawer').evaluate(el => el.scrollTop), 0);
    assert.equal(await page.locator('[data-contrast-probe]').count(), 0);
  });

test('report contrast checks painted text, flags ambiguity and restores the viewport', async t => {
  const browser = await require('puppeteer').launch({
    headless:true, pipe:true, executablePath:process.env.ASSIST_BROWSER_BIN
  });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setViewport({width:320,height:568});
  await page.setContent(`<style>
    .text {width:115px;font:16px Arial;color:white;background:#111}
    #drawer {height:100px;overflow:auto}
    #faint {color:#999;background:white;margin-top:300px}
    #cut {overflow:hidden;white-space:nowrap;width:40px}
    #cover {position:absolute;inset:0;background:white}
    #hidden {position:relative}
  </style><button class="text" id="tab">Payment breakdown</button>
  <div id="drawer"><p id="faint">Read me</p></div>
  <button id="cut">Payment breakdown</button>
  <div id="hidden"><span id="under">Covered</span><span id="cover"></span></div>`);
  const results = await require('./handset-contrast.cjs').measureInView(page,
    ['#tab','#faint','#under','span','#missing','#cut']);
  assert.deepEqual(results.map(r=>r.state),['pass','fail','review','review','review','review']);
  assert.equal(results[0].lines,2);
  assert.deepEqual(results[0].background,[17,17,17]);
  assert.equal(await page.$eval('#drawer',el=>el.scrollTop),0);
  assert.equal(await page.$$eval('[data-contrast-probe]',els=>els.length),0);
  assert.equal(await page.$$eval('style',els=>els.length),1);
});
