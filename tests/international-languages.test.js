'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const root = path.join(__dirname, '..');
const config = require('../frontend/gulpfile.js/config');
const english = require('../languages/_english.json');

test('the European and additional language packs exist with honest review metadata', () => {
  const required = 'bg cs da de el en es et fi fr ga hr hu it lt lv mt nl pl pt ro sk sl sv nb is sq bs mk sr uk ru tr zh-CN zh-TW ja ko vi bn ur fa he mr gu pa ms tl'.split(' ');
  for (const code of required) {
    const language = config.LANGUAGES.find(l => l.code === code);
    assert.ok(language, code);
    if (code === 'en') continue;
    const pack = require('../languages/' + code + '.json');
    assert.ok(Object.keys(pack).length > 50, code);
    if (language.stage === 'starter') assert.equal(language.reviewed, false, code);
  }
  assert.equal(new Set(config.LANGUAGES.map(l => l.code)).size, config.LANGUAGES.length);
});

test('changed parked sales have a recovery prompt in every checkout language', () => {
  const keys = ['lang_held_order_changed', 'lang_not_saved', 'lang_check_payment_status',
    'lang_discard_unsaved_changes', 'lang_back_title', 'lang_reload', 'lang_sales_history'];
  for (const { code } of config.LANGUAGES) {
    const pack = code === 'en' ? english : require('../languages/' + code + '.json');
    for (const key of keys) assert.ok(pack[key]?.trim(), code + ' ' + key);
  }
});

test('shared window titles keep the replaceable brand across language packs', () => {
  for (const { code } of config.LANGUAGES) {
    const pack = code === 'en' ? english : require('../languages/' + code + '.json');
    // This title is shared by the dashboard, search and account windows.
    assert.match(pack.lang_posnic_title, /Posnic/, code);
  }
});

test('checkout distinguishes a recorded sale from a zero balance in every language', async () => {
  const { checkoutText } = await import('../frontend/modern/language.mjs');
  const { saleConfirmation } = await import('../frontend/modern/tender.mjs');
  const packs = new Map(config.LANGUAGES.map(({ code }) => [
    code, code === 'en' ? english : require('../languages/' + code + '.json'),
  ]));
  for (const [code, pack] of packs) {
    const t = await checkoutText(code, { get: () => null }, '', async (file) => {
      assert.ok(['languages/index.json', 'languages/' + code + '.json'].includes(file));
      return { ok: true, json: async () => file === 'languages/index.json' ? config.LANGUAGES : pack };
    });
    const recorded = pack.lang_modern_recorded;
    const free = pack.lang_modern_no_payment_due;
    assert.ok(recorded?.trim() && free?.trim(), code);
    assert.notEqual(recorded, free, code);
    const paid = saleConfirmation(t, String, { total: 40 });
    const zero = saleConfirmation(t, String, { total: 0 });
    assert.ok(paid.startsWith(recorded + ' · ') && !paid.includes(free), code);
    assert.ok(zero.startsWith(recorded + ' · ' + free + ' · '), code);
    if (code !== 'en') {
      assert.notEqual(recorded, english.lang_modern_recorded, code);
      assert.notEqual(free, english.lang_modern_no_payment_due, code);
    }
  }
});

test('quotation and payment tax labels use the installed language', async () => {
  const { checkoutText } = await import('../frontend/modern/language.mjs');
  for (const { code } of config.LANGUAGES) {
    const pack = code === 'en' ? {} : require('../languages/' + code + '.json');
    const t = await checkoutText(code, { get: () => null }, '', async (file) => ({
      ok: true, json: async () => file === 'languages/index.json' ? config.LANGUAGES : pack,
    }));
    assert.equal(t('lang_invoice_tax_added', 'Tax added'),
      pack.lang_invoice_tax_added || pack.lang_exclusive_tax || 'Tax added', code);
    assert.equal(t('lang_invoice_tax_included', 'Tax included'),
      pack.lang_invoice_tax_included || pack.lang_tax_included_in_price || 'Tax included', code);
  }
});

test('counter credit prompts keep the reviewed amount and decimal precision', () => {
  const tokens = value => (value.match(/\{\w+\}/g) || []).sort();
  const source = fs.readFileSync(path.join(root, 'frontend/modern/new-sale.mjs'), 'utf8');
  for (const code of ['ar', 'de', 'nl', 'ta']) {
    const pack = require('../languages/' + code + '.json');
    for (const suffix of ['cash_today', 'pay_full', 'pay_later', 'no_credit', 'below', 'exceeded',
      'minimum', 'zero_cash', 'record_due', 'partial', 'record_unpaid', 'credit_changed']) {
      const key = 'lang_modern_' + suffix;
      assert.ok(source.includes("'" + key + "'"), key);
      assert.ok(pack[key]?.trim(), code + ' ' + key);
      assert.deepEqual(tokens(pack[key]), tokens(english[key]), code + ' ' + key);
    }
  }
});

test('Dutch has every current UI key without empty filler values', () => {
  const dutch = require('../languages/nl.json');
  for (const key of Object.keys(english)) assert.ok(dutch[key] && dutch[key].trim(), key);
});

test('the translator catalogue keeps escaped apostrophes and the complete sentence', () => {
  const { context } = require('./tools/i18n-coverage').keysUsed();
  assert.ok([...context.keys()].every(key => !key.includes('reason.toLowerCase')),
    'dynamic translation calls must not consume subsequent JavaScript as a key');
  assert.equal(context.get('lang_ai_live_voice_off').english,
    "Off: the microphone works turn by turn, with the phone's own voice");
});

test('the picker finds native names, English names and regional codes', async () => {
  const source = fs.readFileSync(path.join(root, 'frontend/static/script/js/modules/js/dashboard.js'), 'utf8');
  const start = source.indexOf('(function buildLanguageMenu() {');
  const end = source.indexOf('}());', start) + 5;
  const dom = new JSDOM('<div id="change_language"></div>', { runScripts: 'outside-only' });
  const w = dom.window;
  w.fetch = async () => ({ ok: true, json: async () => config.LANGUAGES });
  w.PosnicPro = { local: { set() {} }, i18n: { t: (k, text) => text, ready: Promise.resolve(), code: () => 'en' } };
  w.$ = () => ({ html() {} });
  w.posnicLanguageStyling = () => {};
  w.eval(source.slice(start, end));
  await new Promise(resolve => setImmediate(resolve));
  const input = w.document.querySelector('[data-language-search]');
  for (const [query, code] of [['Dutch', 'nl'], ['Nederlands', 'nl'], ['Cestina', 'cs'], ['zh-TW', 'zh-TW'], ['Urdu', 'ur']]) {
    input.value = query;
    input.dispatchEvent(new w.Event('input'));
    const rows = [...w.document.querySelectorAll('a[data-code]')].filter(row => row.style.display !== 'none');
    assert.ok(rows.some(row => row.dataset.code === code), query);
  }
  input.value = 'no-such-language';
  input.dispatchEvent(new w.Event('input'));
  assert.equal(w.document.querySelector('[data-language-empty]').hidden, false);
  dom.window.close();
});


test('glossary seeding retains brand names and future metadata', t => {
  const os = require('node:os');
  const { spawnSync } = require('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'posnic-glossary-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'tests/tools'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'languages'));
  fs.copyFileSync(path.join(root, 'tests/tools/seed-from-glossary.js'), path.join(dir, 'tests/tools/seed-from-glossary.js'));
  fs.writeFileSync(path.join(dir, 'tests/tools/i18n-coverage.js'),
    'console.log(JSON.stringify({context:{lang_save:{english:"Save"}}}))');
  const glossary = { _readme: [], languages: ['nl'], doNotTranslate: ['SKU'], notes: {},
    brands: ['Posnic'], reviewPolicy: 'native speaker', terms: { Save: { nl: 'Opslaan' } } };
  fs.writeFileSync(path.join(dir, 'languages/_glossary.json'), JSON.stringify(glossary));
  const result = spawnSync(process.execPath, [path.join(dir, 'tests/tools/seed-from-glossary.js'), '--write'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const after = JSON.parse(fs.readFileSync(path.join(dir, 'languages/_glossary.json'), 'utf8'));
  assert.deepEqual(after.brands, glossary.brands);
  assert.equal(after.reviewPolicy, glossary.reviewPolicy);
});

test('every language flag is bundled in both shapes used by the picker', () => {
  for (const { code, flag } of config.LANGUAGES) {
    for (const shape of ['1x1', '4x3']) {
      const svg = readFlag(shape, flag);
      assert.match(svg, /<svg\b/, code + ': ' + shape);
    }
  }
});
function readFlag(shape, flag) {
  return fs.readFileSync(path.join(root, 'frontend/static/images/flags', shape, flag + '.svg'), 'utf8');
}

test('language picker browses with arrows, commits once and clears stale filters on reopen', async () => {
  const source = fs.readFileSync(path.join(root, 'frontend/static/script/js/modules/js/dashboard.js'), 'utf8');
  const start = source.indexOf('(function buildLanguageMenu() {');
  const dom = new JSDOM('<div><button id="languagelink"></button><div id="change_language"></div></div>', { runScripts: 'outside-only' });
  const w = dom.window;
  w.eval(fs.readFileSync(path.join(root, 'frontend/static/script/js/jquery.min.js'), 'utf8'));
  w.fetch = async () => ({ ok: true, json: async () => config.LANGUAGES });
  w.PosnicPro = { local: { set() {} }, i18n: { t: (k, text) => text, ready: Promise.resolve(), code: () => 'en' } };
  w.posnicLanguageStyling = () => {};
  w.eval(source.slice(start, source.indexOf('}());', start) + 5));
  await new Promise(resolve => setImmediate(resolve));
  const menu = w.document.querySelector('#change_language');
  const search = menu.querySelector('[data-language-search]');
  const picked = [];
  menu.addEventListener('click', event => { event.preventDefault(); picked.push(event.target.dataset.code); });
  const open = () => w.$(menu.parentElement).trigger('shown.bs.dropdown');
  const key = (key, options = {}) => w.document.activeElement.dispatchEvent(
    new w.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }));
  const filter = value => {
    search.value = value;
    search.dispatchEvent(new w.Event('input'));
  };
  open();
  assert.equal(w.document.activeElement, search);
  key('ArrowDown');
  assert.equal(w.document.activeElement.dataset.code, config.LANGUAGES[0].code);
  key('ArrowUp');
  assert.equal(w.document.activeElement, search);
  filter('dUtCh');
  key('ArrowDown');
  assert.equal(w.document.activeElement.dataset.code, 'nl');
  key('Enter', { repeat: true });
  key('Enter');
  assert.deepEqual(picked, ['nl']);
  open();
  assert.equal(search.value, '');
  filter('no-such-language');
  key('Enter');
  filter('Urdu');
  key('Enter', { isComposing: true });
  assert.deepEqual(picked, ['nl']);
  key('Enter');
  assert.deepEqual(picked, ['nl', 'ur']);
  dom.window.close();
});

test('sale modes keep a complete translatable heading when the operator switches language', () => {
  const html = fs.readFileSync(path.join(root, 'frontend/modules/sales_write.html'), 'utf8');
  const heading = html.match(/<h4[^>]*>\s*<span id="sales-text-change">[\s\S]*?<\/h4>/)[0];
  const dom = new JSDOM(heading, { runScripts: 'outside-only' });
  const w = dom.window;
  w.eval(fs.readFileSync(path.join(root, 'frontend/static/script/js/jquery.min.js'), 'utf8'));
  const modes = ['lang_new_sale', 'lang_edit_sale', 'lang_return_sale'];
  for (const file of ['sales.js', 'sales_view.js']) {
    const code = fs.readFileSync(path.join(root, 'frontend/static/script/js/modules/js', file), 'utf8');
    for (const line of code.split('\n').filter(line => line.includes('$("#sales-text-change")'))) {
      const key = modes.shift();
      w.eval(line.trim());
      const label = w.document.querySelector('h4 lang');
      assert.equal(label.className, key);
      for (const pack of [require('../languages/ar.json'), require('../languages/ta.json'), english]) {
        assert.ok(pack[key]);
        label.textContent = pack[key];
        assert.equal(w.document.querySelector('h4').textContent.trim(), pack[key]);
      }
    }
  }
  assert.equal(modes.length, 0);
  w.close();
});

test('tender input accepts alternate keypads without guessing grouping or precision', async () => {
  const { tenderAmounts,allocateTender } = await import('../frontend/modern/tender.mjs');
  for(const locale of ['ar','ar-EG','ar-u-nu-latn','fa','ta','en-US']){
    const amounts=tenderAmounts(locale,2);
    for(const raw of ['٣٠٫٢٥','۳۰٫۲۵','30.25',amounts.format(30.25)])
      assert.equal(amounts.parse(raw),3025);
    for(const raw of ['٣٬٠٠٠','۳٫۲.۵','٣٠٫٢٥١','٢-','١٫٢٫٣','1,000'])
      assert.equal(amounts.parse(raw),null);
    assert.equal(amounts.change('٦٠٫٠٠',50),10);
    assert.deepEqual(allocateTender([['Upi','٣٠٫٠٠']],80,amounts,100).allocation,{Cash:50,Upi:30});
  }
  assert.equal(tenderAmounts('ar',0).parse('١٫٢'),null);
  assert.equal(tenderAmounts('ar',3).parse('١٫٢٣٤'),1234);
});

test('split payment labels preserve amounts and method names in each checkout language', async () => {
  const { splitLabels } = await import('../frontend/modern/layout.labels.mjs');
  const tokens = text => (text.match(/\{\w+\}/g) || []).sort();
  const { context } = require('./tools/i18n-coverage').keysUsed();
  for (const { code } of config.LANGUAGES) {
    const pack = code === 'en' ? english : require('../languages/' + code + '.json');
    splitLabels((key, fallback) => {
      assert.ok(context.has(key), key);
      assert.equal(english[key], fallback, key);
      assert.ok(pack[key]?.trim(), code + ' ' + key);
      assert.deepEqual(tokens(pack[key]), tokens(fallback), code + ' ' + key);
      return pack[key];
    });
  }
});

test('return controls and recovery warnings preserve translated amounts', async () => {
  const { refundLabels } = await import('../frontend/modern/refund.labels.mjs');
  const tokens = value => (value.match(/\{\w+\}/g) || []).sort();
  const packs = Object.keys(require('./i18n-coverage-baseline.json')).map(code => [code, require('../languages/' + code + '.json')]);
  const calls = new Set();
  refundLabels((key, fallback) => {
    calls.add(key);
    assert.equal(english[key], fallback, key);
    for (const [code, pack] of packs) {
      assert.ok(pack[key]?.trim(), code + ' ' + key);
      assert.deepEqual(tokens(pack[key]), tokens(fallback), code + ' ' + key);
    }
    return fallback;
  });
  for (const key of ['lang_refund_unknown', 'lang_refund_check_cash', 'lang_modern_terminal_verified', 'lang_refund_cash_range']) {
    assert.ok(calls.has(key), key);
  }
});

test('regional checkout uses installed Classic aliases without changing transaction locale', async () => {
  const { language, checkoutText, direction } = await import('../frontend/modern/language.mjs');
  const local = { get: () => null };
  for (const [requested, expected] of [
    ['zh-Hant-HK', 'zh-TW'], ['zh-HK', 'zh-TW'], ['zh-MO', 'zh-TW'], ['zh-Hans-HK', 'zh-CN'],
    ['zh-Hant-CN', 'zh-TW'], ['zh-SG', 'zh-CN'], ['zh', 'zh-CN'], ['zh-Hans', 'zh-CN'],
    ['no-NO', 'nb'], ['fil-PH', 'tl'], ['iw-IL', 'he'], ['de-AT', 'de'], ['ta-LK', 'ta']
  ]) {
    const locale = language(local, requested);
    assert.equal(locale, Intl.getCanonicalLocales(requested)[0]);
    if (requested === 'iw-IL') assert.equal(direction(locale), 'rtl');
    const reads = [];
    const t = await checkoutText(locale, local, '', async file => {
      reads.push(file);
      return { ok: true, json: async () => file === 'languages/index.json'
        ? config.LANGUAGES : require('../' + file) };
    });
    assert.deepEqual(reads, ['languages/index.json', 'languages/' + expected + '.json'], requested);
    assert.equal(t('lang_close', 'Close'), require('../languages/' + expected + '.json').lang_close);
  }
});

test('regional checkout keeps branch wording separate from shipped labels and other scripts', async () => {
  const { checkoutText } = await import('../frontend/modern/language.mjs');
  const data = { branch_id_set: 'one', username: 'fixture' };
  const local = { get: key => data[key] };
  const save = (locale, text, branchId = 'one') => {
    data['posnic.wording.v1:shop|one|fixture|' + locale] = JSON.stringify({
      locale, schemaVersion: 1, branchId, values: { lang_close: text }
    });
  };
  const request = async file => ({ ok: true, json: async () => file === 'languages/index.json'
    ? config.LANGUAGES : require('../' + file) });
  save('zh-CN', 'Different script');
  save('zh-TW', 'Branch label');
  let t = await checkoutText('zh-Hant-HK', local, 'shop', request);
  assert.equal(t('lang_close', 'Close'), 'Branch label');
  assert.equal(t.dictionary.lang_close, require('../languages/zh-TW.json').lang_close);
  save('zh-Hant-HK', 'Exact label');
  t = await checkoutText('zh-Hant-HK', local, 'shop', request);
  assert.equal(t('lang_close', 'Close'), 'Exact label');
  save('zh-Hant-HK', 'Wrong branch', 'two');
  save('zh-TW', 'Also wrong', 'two');
  t = await checkoutText('zh-Hant-HK', local, 'shop', request);
  assert.equal(t('lang_close', 'Close'), t.dictionary.lang_close);
  const missing = await checkoutText('zh-HK', local, 'shop', async () => ({
    ok: true, json: async () => [{ code: 'zh-CN' }]
  }));
  assert.equal(missing('lang_close', 'Close'), 'Close');
});

test('every shipped checkout language can explain an interrupted cash collection', async () => {
  const { checkoutText } = await import('../frontend/modern/language.mjs');
  const source = fs.readFileSync(path.join(root, 'frontend/modern/balance.mjs'), 'utf8');
  const keys = new Set(source.match(/lang_[a-z0-9_]+/g));
  assert.ok(keys.has('lang_modern_balance_unknown') && keys.has('lang_modern_check_payment'));
  for (const { code } of config.LANGUAGES) {
    if (code === 'en') continue;
    const pack = require('../languages/' + code + '.json');
    const translate = await checkoutText(code, new Map(), 'local', async file => ({
      ok: true,
      json: async () => file === 'languages/index.json' ? config.LANGUAGES : require('../' + file)
    }));
    for (const key of keys) {
      assert.ok(pack[key]?.trim(), code + ' missing ' + key);
      assert.equal(translate(key, 'fallback'), pack[key], code + ' lookup ' + key);
    }
  }
});
