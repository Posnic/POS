const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

test('Sales and Instant reports preserve each paid currency and precision on screen and in CSV', () => {
  const w = new JSDOM(`
    <input class="sale_branch_value" value="branch">
    <input class="view_sale_report_daterange" value="2026/10/17 - 2026/10/17">
    <table id="view_salereport"><tbody></tbody></table>
    <table id="view_instantreport"><tbody></tbody></table>
    <table id="view_instantdetails"><tbody></tbody></table>
    <span class="instantcurrency_symbol"></span><span class="instant_details_totalsale"></span>
    <span class="instant_details_noofsale"></span>
    <span class="number" id="other">3.4567</span>`, {runScripts:'outside-only'}).window;
  try {
    const $ = require('jquery')(w);
    w.$ = w.jQuery = $;
    const read = file => fs.readFileSync(path.join(__dirname, '../frontend/static/script/js', file), 'utf8');
    w.eval(read('jquery.number.min.js'));
    w.moment = require('../frontend/static/script/js/moment.js');
    const requests = [], exported = [];
    w.PosnicPro = {
      appendReportTableBody: () => {}, get: (_, cb) => requests.push(cb), paging: () => {}, convertDate: v => v,
      local: {get: key => key === 'timeformat' ? 'enable' : '$'},
      JSONToCSVConvertor: rows => exported.push(rows)
    };
    const src = read('modules/js/report_sales.js');
    w.eval(src.slice(0, src.indexOf('$(document).ready')));
    const list = [
      {currencyCode:'EUR',currencyDigits:2,total_amount:21},
      {currency_code:'JPY',currency_digits:0,total_amount:500},
      {currencyCode:'KWD',currencyDigits:3,currency_digits:2,total_amount:2.125},
      {total_amount:45}
    ].map((r,i) => ({
      ...r, _id:'sale'+i, sales_id:'S'+i, string_date:'25/12/2026 06:37',
      date:'25/12/2026', customer_name:'Walk-in', customer_phone:'', user_name:'Till',
      items_total:r.total_amount, number_of_items:1, total_qty:1,
      items:[{item_name:'Tea', item_price:r.total_amount+1, item_quantity:1, item_discount:1, total_amount:r.total_amount}]
    }));
    const response = {type:'success',data:{total:list.length,total_pages:1,current_page:1,per_page:5,list}};
    const {salereport,instantreport} = w.PosnicPro;
    salereport.salereportTable();
    requests.shift()(response);
    instantreport.instantreportTable();
    requests.shift()(response);
    const amounts = selector => $(selector).toArray().map(el => $(el).text().replace(/\s+/g,' ').trim());
    const expected = ['EUR 21.00','JPY 500','KWD 2.125','45.00'];
    assert.deepEqual(amounts('.export-item-total'),expected);
    assert.deepEqual(amounts('#view_instantreport tbody tr td:last-child'),expected);
    assert.deepEqual(amounts('.export-price').filter((_,i)=>i%2),expected);
    w.PosnicPro.instantdetails.instantdetailsTable();
    requests.shift()({type:'success',data:{
      total:2,current_page:2,per_page:1,total_pages:2,currencyCode:'KWD',currencyDigits:3,
      totalAmount:5.23,totalQuantity:3,list:[{sales_id:'S2',name:'Tea',item_quantity:1,total_amount:2.125}]
    }});
    assert.deepEqual(amounts('#view_instantdetails td:last-child'),['KWD 2.125']);
    assert.equal($('.instantcurrency_symbol').text(),'KWD');
    assert.equal($('.instant_details_totalsale').text(),'5.230');
    assert.equal($('.instant_details_noofsale').text(),'3');
    assert.equal($('#other').text(),'3.4567');
    assert.match($('.export-item-discount-amount').eq(2).text(),/KWD.*1\.000/);
    salereport.salereportTable('salereportexport');
    instantreport.instantreportTable('instantreportexport');
    salereport.salereportTable = instantreport.instantreportTable = () => {};
    requests.shift()(response);
    requests.shift()(response);
    for(const rows of exported) assert.deepEqual(Array.from(rows,r=>r.Currency),['EUR','JPY','KWD','']);
    assert.deepEqual(Array.from(exported[0],r=>r.Total),['21.00','500','2.125','45.00']);
    assert.deepEqual(Array.from(exported[1],r=>r.TotalAmount),['21.00','500','2.125','45.00']);
  } finally { w.close(); }
});
