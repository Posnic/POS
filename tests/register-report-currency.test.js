'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
function screen() {
  const dom = new JSDOM(read('frontend/modules/registerReport.html'), {runScripts:'outside-only'});
  const w = dom.window;
  w.eval(read('frontend/static/script/js/jquery.min.js'));
  const $ = w.jQuery, requests = [], storage = new Map();
  $.fn.number = function () { return this; };
  w.PosnicPro = { local: {get:key => storage.get(key)},
    get: (params, success, failure) => requests.push({params,success,failure}),
    i18n: {t: (key,fallback) => fallback} };
  return {dom,$,storage,requests};
}
function respond(s,data) { s.requests[0].success({type:'success', data}); }
test('visible report CSV and PDF include signed cash variance, distinct card and unknown counts', async () => {
  const s = screen();
  const { $, dom } = s;
  const w = dom.window;
  w.eval(read('frontend/static/script/js/jquery.number.min.js'));
  const app = w.PosnicPro;
  const core = read('frontend/static/script/js/core/PosnicPro.js');
  const report = read('frontend/static/script/js/modules/js/report_registers.js');
  $('body').html(read('frontend/modules/registerReport.html'));
  // jsdom has no viewport. Supply layout only for the active report table.
  Object.defineProperty($('#view_registerreport')[0], 'offsetWidth', { value: 800 });
  $('#register_report_value').html('<option data-register-id="till" value="till">Test</option>');
  $('.view_register_report_daterange').val('a-b');
  $.fn.select2 = () => [{ element: $('#register_report_value option')[0] }];
  w.eval('Object.assign(PosnicPro, {' +
    core.slice(core.indexOf('    appendReportTableBody: function'), core.indexOf('    appendViewDataTableBody: function')) +
    core.slice(core.indexOf('    reportExport: {'), core.indexOf('    reportPages: [')) + '});');
  w.eval(report.slice(0, report.indexOf('PosnicPro.registerproductreport = {')));
  app.paging = () => {};
  app.convertDate = () => 'Today';
  s.storage.set('currencySign', 'INR');
  w.Blob = Blob;
  let file;
  app.reportExport._download = blob => { file = blob; };
  app.registerreport.registerreportTable();
  const row = {id:'one', register_name:'Test', currencyCode:'INR', opening_float:100, register_amount:138,
    counted_cash:136.5, difference:-1.5, digits:2, tenders:[{method:'card',expected:30}]};
  respond(s, { list:[row, {...row, id:'two', counted_cash:null, difference:null, tenders:[]},
    {...row, id:'three', currencyCode:'KWD', digits:3, register_amount:140.125, counted_cash:138.625},
    {...row, id:'four', currencyCode:''}],
    total:4, total_pages:1, current_page:1, per_page:5, data:[] });
  app.reportExport.csv('#registerreport_new', {filename:'test'});
  const lines = (await file.text()).split(/\r?\n/).filter(line => line.includes(','));
  assert.match(lines[0], /Counted,Difference,Card/i);
  assert.equal((lines[4].match(/Currency not recorded/g) || []).length, 1);
  assert.match(lines[4], /100\.00,138\.00,136\.50,-1\.50,30\.00$/);
  assert.equal($('#view_registerreport tbody tr:last a').text(), 'Test');
  assert.equal($('#view_registerreport tbody tr:last td:nth-child(2)').text(), 'Test (Currency not recorded)');
  assert.doesNotMatch(lines[4], /INR/);
  assert.match(lines[1], /INR 138\.00,INR 136\.50,INR -1\.50,INR 30\.00$/);
  assert.match(lines[2], /INR 138\.00,—,—,—$/);
  assert.match(lines[3], /KWD 140\.125,KWD 138\.625,KWD -1\.500,KWD 30\.000$/);
  // Exercise the active toolbar renderer with the bundled library, not the legacy summary endpoint.
  w.HTMLCanvasElement.prototype.getContext = () => null;
  w.eval(read('frontend/static/script/js/jspdf.umd.min.js'));
  const doc = app.reportExport._buildDoc('#registerreport_new',
    { title: 'Register report', shop: 'Training', range: '30 Dec 2026' }, w.jspdf.jsPDF);
  const pdf = Buffer.from(doc.output('arraybuffer'));
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  if (process.env.REGISTER_PDF_EVIDENCE) {
    fs.writeFileSync(process.env.REGISTER_PDF_EVIDENCE, pdf, {flag:'wx'});
  }
  assert.equal(doc.getNumberOfPages(), 1);
  const output = pdf.toString('latin1');
  assert.equal((output.match(/Currency not recorded/g) || []).length, 1);
  assert.ok(output.includes('(138.00) Tj'));
  assert.ok(output.includes('(-1.50) Tj'));
  for (const cell of ['Name', 'INR -1.50', 'KWD 138.625', 'KWD -1.500', 'KWD 30.000']) {
    assert.ok(output.includes('(' + cell + ') Tj'), cell);
  }
  // The numeric value must survive a translated prefix longer than three lines.
  $('#view_registerreport tbody tr:last td:last').text(
    'The currency was not recorded when the drawer was closed 678.91');
  const longLabel = app.reportExport._buildDoc('#registerreport_new', {}, w.jspdf.jsPDF);
  assert.match(longLabel.output(), /678\.91\) Tj/);
  dom.window.close();
});

test('a late summary cannot export or render after a branch change, even for the same register id', () => {
  const { $, dom, requests, storage } = screen();
  const w = dom.window;
  const app = w.PosnicPro;
  $('body').html(read('frontend/modules/registerReport.html'));
  const source = read('frontend/static/script/js/modules/js/report_registers.js');
  w.eval(source.slice(0, source.indexOf('$(document).ready')));
  // Some layouts omit the optional summary tab.
  $('#registerreport_new').append('<div class="loader-table-register"></div>');
  $('#register_report_value').append(new w.Option('Till', 'till', true, true));
  $('#register_report_value option').attr('data-register-id', 'till');
  $('.view_register_report_daterange').val('a-b');
  $.fn.select2 = () => [{ element: $('#register_report_value option')[0] }];
  storage.set('branch_id_set', 'one');
  app.registerproductreport.registerReportCsv();
  storage.set('branch_id_set', 'two');
  requests[0].success({ type: 'success', get data() { throw Error('stale response consumed'); } });
  assert.equal($('.loader-table-register .loadingSpinner').length, 0);
  app.registerproductreport.registerproductreportTable();
  requests[1].failure({});
  $('.loader-table-register .register-report-error button').trigger('click');
  assert.equal(requests.length, 3);
  requests[2].failure({responseJSON:{data:{code:'REGISTER_CURRENCY_CONFLICT'}}});
  assert.match($('.loader-table-register [role=alert]').text(), /different or missing currency/);
  assert.equal($('.loader-table-register button').length, 0);
  app.registerproductreport.registerproductreportTable();
  storage.set('currencySign', 'INR');
  if (!$('#register_report_opening').length) $('.loader-table-register').append('<div id="register_report_opening"></div>');
  requests[3].success({type:'success',data:{
    common_details:{opening_float:35,currencyCode:'GBP',digits:2}, cash_details:[],sale_details:[]
  }});
  assert.match($('#register_report_opening').text(), /GBP\s+35/);
  assert.equal($('.loader-table-register .register-report-error,.loader-table-register .loadingSpinner').length, 0);
  dom.window.close();
});

// Exercise the injected toolbar action and keep the asynchronous loader pending
// while the cashier changes the report. No native file picker or email is used.
test('register PDF keeps the clicked selection through delayed library loading', async t => {
  const { dom, $, storage } = screen();
  t.after(() => dom.window.close());
  const w = dom.window, app = w.PosnicPro;
  const core = read('frontend/static/script/js/core/PosnicPro.js');
  w.eval('Object.assign(PosnicPro, {' +
    core.slice(core.indexOf('    reportExport: {'), core.indexOf('    realtime: {')) + '});');
  app.injectReportExportButtons();
  const button = $('#registerreport_new [data-t-title="lang_download_a4_pdf"]');
  assert.equal(button.length, 1);
  const saved = [], warnings = [];
  app.alert = kind => warnings.push(kind);
  w.jspdf = { jsPDF: function () {} };
  app.reportExport._buildDoc = () => ({ save: name => saved.push(name) });
  storage.set('branch_id_set','one');
  const current = () => storage.get('branch_id_set') === 'one';
  app.registerreport = { listReady: current };
  let resolve;
  app.lazy = { load: () => new Promise(done => { resolve = done; }) };
  const click = () => w.Function(button.attr('onclick')).call(button[0]);
  click();
  storage.set('branch_id_set','two');
  app.registerreport.listReady = () => true;
  resolve();
  await new Promise(done => setImmediate(done));
  assert.deepEqual(saved, []);
  assert.equal(warnings.length, 1);
  click();
  resolve();
  await new Promise(done => setImmediate(done));
  assert.deepEqual(saved, ['register-report.pdf']);

  // Opening the email form must not let a later selection supply the attachment.
  let build;
  app.reportExport.email = (_, meta, builder) => { build = builder; };
  w.Function($('#registerreport_new [data-t-title="lang_email_this_report"]').attr('onclick'))();
  $('body').append('<button id="report_email_send" disabled></button>');
  app.registerreport.listReady = () => true;
  build(() => assert.fail('stale attachment'));
  assert.equal($('#report_email_send').prop('disabled'), false);
  assert.equal(warnings.length, 2);

  // An expanded export must restore its normal limit, without forcing the old
  // page number onto a different selection that arrived while loading the PDF.
  const table = $('#view_registerreport').data('total', 6).data('current_page', 2);
  const per = $('#view_registerreport_per_page');
  let calls = 0;
  app.registerreport.registerreportTable = function () {
    calls++;
    this.listRequest = calls;
    this.listReady = () => true;
    table.find('tbody').html('<tr><td>Row</td></tr>'.repeat(6));
  };
  resolve = null;
  click();
  for (let i = 0; i < 30 && !resolve; i++) await new Promise(done => setTimeout(done, 30));
  assert.equal(typeof resolve, 'function');
  assert.equal(per.val(), '6');
  app.registerreport.listRequest++;
  app.registerreport.listReady = () => true;
  table.data('current_page', 1);
  resolve();
  await new Promise(done => setImmediate(done));
  assert.equal(per.val(), '5');
  assert.equal(table.data('current_page'), 1);
  assert.equal(calls, 1);
  assert.deepEqual(saved, ['register-report.pdf']);
  assert.equal(warnings.length, 3);
});
