'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { fitDocument } = require('../src/receipt-page-layout');

test('thermal paper follows receipt content, never the enclosing window height', () => {
    for (const format of ['58', '80', '112']) {
        const dom = new JSDOM('<article class="rd-document" data-receipt-design="' + format + '"></article>');
        const doc = dom.window.document;
        let height = 400;
        doc.querySelector('article').getBoundingClientRect = () => ({ height });
        Object.defineProperty(doc.body, 'scrollHeight', { value: 3000 });
        const fitted = fitDocument(doc);
        const printableWidth = ({ '58': 48, '80': 72, '112': 104 })[format];
        assert.equal(fitted.width, printableWidth * 1000);
        assert.equal(fitted.height, 106100);
        assert.match(doc.querySelector('#rd-fitted-paper').textContent, new RegExp('@page\\{size:' + printableWidth + 'mm 106.1mm;margin:0;'));
        height = 200;
        assert.equal(fitDocument(doc).height, 53200);
        assert.equal(doc.querySelectorAll('#rd-fitted-paper').length, 1);
        dom.window.close();
    }
});

test('the serialized Electron fitter preserves content-sized paper', () => {
    const dom = new JSDOM('<article class="rd-document" data-receipt-design="80"></article>', { runScripts: 'outside-only' });
    dom.window.document.querySelector('article').getBoundingClientRect = () => ({ height: 760 });
    const direct = fitDocument(dom.window.document);
    const desktop = dom.window.eval('(' + fitDocument.toString() + ')(document)');
    assert.equal(JSON.stringify(desktop), JSON.stringify(direct));
    dom.window.close();
});

test('browser dialogs use the selected printer paper without centring a smaller CSS page', () => {
    for (const format of ['58', '80', '112']) {
        const dom = new JSDOM('<article class="rd-document" data-receipt-design="' + format + '"></article>');
        const doc = dom.window.document;
        doc.querySelector('article').getBoundingClientRect = () => ({ height: 400 });
        fitDocument(doc);
        const result = fitDocument(doc, { usePrinterPaper: true });
        const css = doc.querySelector('#rd-fitted-paper').textContent;
        assert.match(css, /@page\{size:auto;margin:0;\}/);
        assert.doesNotMatch(css, /size:\d/);
        assert.match(css, new RegExp('width:' + (({ '58': 48, '80': 72, '112': 104 })[format]) + 'mm!important'));
        assert.match(css, /\.rd-document\{margin:0!important;\}/);
        assert.equal(result.height, 106100, 'The measured content remains available to desktop callers');
        assert.equal(doc.querySelectorAll('#rd-fitted-paper').length, 1);
        dom.window.close();
    }
});

test('fitted paper overrides receipt styles in the body, including after refitting', () => {
    const dom = new JSDOM('<style>@page{size:auto}</style><article class="rd-document" data-receipt-design="80"></article>');
    const doc = dom.window.document;
    doc.querySelector('article').getBoundingClientRect = () => ({ height: 400 });
    fitDocument(doc);
    const laterStyle = doc.createElement('style');
    laterStyle.textContent = '@page{size:auto}';
    doc.body.appendChild(laterStyle);
    fitDocument(doc);
    assert.equal(doc.body.lastElementChild.id, 'rd-fitted-paper');
    const styles = Array.from(doc.querySelectorAll('style'));
    assert.match(styles[styles.length - 1].textContent, /@page\{size:72mm 106\.1mm/);
    assert.equal(doc.querySelectorAll('#rd-fitted-paper').length, 1);
    dom.window.close();
});

test('sheet sizes stay unchanged and an unmeasurable thermal receipt fails clearly', () => {
    for (const format of ['a4', 'a5', 'letter', '80']) {
        const dom = new JSDOM('<article class="rd-document" data-receipt-design="' + format + '"></article>');
        if (format === '80') assert.throws(() => fitDocument(dom.window.document), /could not be measured/);
        else {
            assert.equal(fitDocument(dom.window.document), null);
            assert.equal(fitDocument(dom.window.document, { usePrinterPaper: true }), null);
        }
        assert.equal(dom.window.document.querySelector('#rd-fitted-paper'), null);
        dom.window.close();
    }
});


test('receipt readiness waits for CSS before checking fonts and rejects failed images', async () => {
    const { prepareDocument } = require('../src/receipt-page-layout');
    const dom = new JSDOM('<link rel="stylesheet" href="/receipt.css"><article class="rd-document" data-receipt-design="80">Total 840.00</article>');
    const doc = dom.window.document;
    doc.querySelector('article').getBoundingClientRect = () => ({ height: 80 });
    let fontReads = 0, releaseFonts, ready = false;
    Object.defineProperty(doc, 'fonts', { value: { get ready() { fontReads++; return new Promise(resolve => { releaseFonts = resolve; }); }, [Symbol.iterator]: function* () {} } });
    const pending = prepareDocument(doc, true).then(() => { ready = true; });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(fontReads, 0, 'fonts must not be checked before the stylesheet arrives');
    doc.querySelector('link').dispatchEvent(new dom.window.Event('load'));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(ready, false);
    releaseFonts(); await pending;
    assert.equal(ready, true);
    doc.querySelector('link').remove();
    doc.querySelector('article').innerHTML += '<img src="/broken.png">';
    Object.defineProperty(doc.images[0], 'complete', { value: true });
    await assert.rejects(prepareDocument(doc, true), /receipt image/);
    dom.window.close();
});

test('receipt readiness times out instead of printing unfinished assets', async () => {
    const { prepareDocument } = require('../src/receipt-page-layout');
    const dom = new JSDOM('<link rel="stylesheet" href="/slow.css"><p>Total 840.00</p>');
    await assert.rejects(prepareDocument(dom.window.document, false, { timeoutMs: 15 }), /Nothing was printed/);
    dom.window.close();
});

test('thermal capture waits for paint acknowledgement and cleans up on failure', async () => {
    const { EventEmitter } = require('node:events');
    const { waitForReceiptPaint } = require('../src/escpos-unicode');
    const contents = new EventEmitter();
    let invalidations = 0, ready = false;
    contents.invalidate = () => { invalidations++; };
    const pending = waitForReceiptPaint(contents).then(() => { ready = true; });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(invalidations, 1); assert.equal(ready, false);
    contents.emit('paint'); await pending;
    assert.equal(contents.listenerCount('paint'), 0);
    await assert.rejects(waitForReceiptPaint(contents, 15), /Nothing was printed/);
    assert.equal(contents.listenerCount('paint'), 0);
    assert.equal(contents.listenerCount('destroyed'), 0);
});

test('plain HTML roll profiles fit the printable head without changing sheet or custom media', () => {
    const { options } = require('../src/document-print-profile');
    for (const method of ['html', 'pdf', 'save-pdf']) {
        for (const [roll, width] of [['80', 72000], ['58', 48000]]) {
            const profile = options({ method, paperSize: roll + 'mm' });
            assert.equal(profile.pageSize, roll + 'mm');
            assert.equal(profile.fitReceipt, true);
            const dom = new JSDOM('<div>Order and total</div>', { runScripts: 'outside-only' });
            const doc = dom.window.document;
            doc.body.getBoundingClientRect = () => ({ height: 400, width: width * 96 / 25400 });
            assert.equal(fitDocument(doc), null);
            const fit = dom.window.eval('(' + fitDocument.toString() + ')');
            for (let i = 0; i < 2; i++) {
                const paper = fit(doc, { roll });
                assert.equal(paper.width, width);
                assert.equal(paper.height, 106100);
                assert.equal(doc.querySelectorAll('#posnic-roll-layout').length, 1);
            }
            dom.window.close();
        }
    }
    assert.equal(options({ paperSize: 'a4' }).fitReceipt, false);
    assert.deepEqual(options({ paperSize: 'custom', widthMm: 80, heightMm: 130 }).pageSize,
        { width: 80000, height: 130000 });
});

test('thermal batches use the longest slip, not the combined length', () => {
    const dom = new JSDOM('<p>A</p><div style="break-before:page"></div><p>B</p><div style="break-before:page"></div><p>C</p>', { runScripts: 'outside-only' });
    const doc = dom.window.document;
    doc.body.getBoundingClientRect = () => ({ top: 5, width: 272, height: 900 });
    doc.querySelectorAll('div').forEach((el, i) => { el.getBoundingClientRect = () => ({ top: [305,705][i] }); });
    const fit = dom.window.eval('(' + fitDocument.toString() + ')');
    assert.equal(fit(doc, { roll: '80' }).height, 106100);
    dom.window.close();
});

test('nested label separators keep internal page breaks and suppress the empty last page', () => {
    const { fitLabelDocument } = require('../src/receipt-page-layout');
    const dom = new JSDOM('<table><tr><td>A<div style="break-after:page"></div>B<div style="break-after:page"></div></td></tr></table><style>body{margin:0}</style>', { runScripts: 'outside-only' });
    const doc = dom.window.document;
    const fit = dom.window.eval('(' + fitLabelDocument.toString() + ')');
    fit(doc, 80000);
    const [middle, end] = doc.querySelectorAll('div');
    assert.equal(middle.style.breakAfter, 'page');
    assert.equal(end.style.breakAfter, 'auto');
    dom.window.close();
});

test('narrow print limits the page only on the selected 80 mm roll', () => {
    const doc = new JSDOM('<p>Order slip</p>').window.document;
    doc.body.getBoundingClientRect = () => ({height:300});
    assert.equal(fitDocument(doc,{roll:'80', rollDots:512}).width,64000);
    assert.equal(fitDocument(doc,{roll:'58', rollDots:512}).width,48000);
    assert.equal(fitDocument(doc,{roll:'80'}).width,72000);
});

test('designed receipts measure the selected print head before fitting the page', () => {
    const dom = new JSDOM('<article class="rd-document" data-receipt-design="80"></article>');
    const doc = dom.window.document;
    const receipt = doc.querySelector('article');
    receipt.getBoundingClientRect = () => ({
        height: Math.abs(parseFloat(dom.window.getComputedStyle(receipt).maxWidth) - 63.5 * 96 / 25.4) < 0.1 ? 400 : 200
    });
    assert.deepEqual(fitDocument(doc, { roll: '80', rollDots: 512 }), { width: 64000, height: 106100 });
    assert.equal(doc.querySelector('#rd-fitted-paper').textContent.includes('64mm'), true);
    assert.deepEqual(fitDocument(doc, { roll: '80' }), { width: 72000, height: 53200 });
    receipt.setAttribute('data-receipt-design', '58');
    assert.equal(fitDocument(doc, { roll: '58', rollDots: 512 }).width, 48000);
    dom.window.close();
});

test('a 100 mm receipt reflows wide and legacy designs before measuring the short page', () => {
    for (const format of ['80','112']) {
        const dom = new JSDOM('<article class="rd-document" data-receipt-design="'+format+'"></article>');
        const doc = dom.window.document;
        doc.querySelector('article').getBoundingClientRect = () => ({
            height: doc.getElementById('rd-print-head-limit')?.textContent.includes('99.5mm') ? 300 : 500
        });
        assert.deepEqual(fitDocument(doc,{roll:'100'}),{width:100000,height:79700});
        assert.equal(fitDocument(doc,{roll:'100',usePrinterPaper:true}).width,100000);
        assert.match(doc.querySelector('#rd-fitted-paper').textContent,/@page\{size:auto;margin:0/);
        dom.window.close();
    }
});

test('80 mm PDF saves balance the reserved sides without changing printer insets or reflow', () => {
    const dom = new JSDOM('<article class="rd-document" data-receipt-design="80" data-roll-insets></article>');
    const doc = dom.window.document;
    const receipt = doc.querySelector('article');
    receipt.getBoundingClientRect = () => ({ width: 272, height: 300 });
    const css = () => doc.getElementById('rd-print-head-limit').textContent;
    const original = fitDocument(doc, { roll: '80' });
    assert.doesNotMatch(css(), /padding-inline/);
    assert.deepEqual(fitDocument(doc, { roll: '80', savePdf: true }), original);
    assert.match(css(), /padding-inline:2mm!important/);
    assert.deepEqual(fitDocument(doc, { roll: '80', savePdf: false }), original);
    assert.doesNotMatch(css(), /padding-inline/);
    fitDocument(doc, { roll: '100', savePdf: true });
    assert.doesNotMatch(css(), /padding-inline/);
    receipt.removeAttribute('data-roll-insets');
    fitDocument(doc, { roll: '80', savePdf: true });
    assert.doesNotMatch(css(), /padding-inline/);
    dom.window.close();
});

test('designed roll files restore paper edges without shrinking the head or changing reprints',()=>{
    for(const [format,head] of [['58',48],['112',104]]){
        const dom=new JSDOM('<article class="rd-document" data-receipt-design="'+format+'"></article>');
        const doc=dom.window.document;
        doc.querySelector('article').getBoundingClientRect=()=>({height:200});
        const printer=fitDocument(doc,{roll:format});
        assert.equal(printer.width,head*1000);
        const file=fitDocument(doc,{roll:format,savePdf:true});
        assert.equal(file.height,printer.height);
        assert.equal(file.width,Number(format)*1000);
        const css=()=>doc.getElementById('rd-fitted-paper').textContent;
        assert.ok(css().includes('margin-inline:auto!important'));
        assert.deepEqual(fitDocument(doc,{roll:format}),printer);
        assert.ok(!css().includes('margin-inline:auto!important'));
        dom.window.close();
    }
});
