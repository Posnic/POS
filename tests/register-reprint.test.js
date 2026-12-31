'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const fs = require('node:fs');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, '..', 'frontend', file),'utf8');

function fixture(t) {
  const dom = new JSDOM('<span class="currentUser">Operator</span>' + read('modals/registers.html'), {runScripts:'outside-only'});
  t.after(() => dom.window.close());
  const w = dom.window;
  w.eval(read('static/script/js/jquery.min.js'));
  const $ = w.jQuery, requests = [], alerts = [], prints = [];
  const state = new Map([['branch_id_set','shop'],['cash_register_id','live']]);
  w.PosnicPro = {
    record_id:'closed', local:{get:k=>state.get(k)},
    get:(params, ok, fail)=>requests.push({params, ok, fail}),
    alert:(...args)=>alerts.push(args), i18n:{t:(_,s)=>s},
    appendReportTableBody(){}, paging(){}, registers:{}
  };
  const source=read('static/script/js/modules/js/registers.js');
  w.eval('PosnicPro.registers = {'+source.slice(source.indexOf('    printRegisterscreen: function'),source.indexOf('    registerInOutSubmit: function'))+'};');
  const report=read('static/script/js/modules/js/report_registers.js');
  w.eval(report.slice(0,report.indexOf('PosnicPro.registerproductreport =')));
  const printFrame = w.PosnicPro.registers.printSummaryFrame;
  w.PosnicPro.registers.printSummaryFrame = html=>prints.push($('<div>').html(html));
  const view=()=>w.PosnicPro.registerreport.showModuleDetails(w.PosnicPro.record_id);
  const button=$('#register_summary_print');
  const data={_id:'closed',register_status:'Closed',branch_name:'Old outlet',current_user:'Original cashier',
    register_closed_by:'Manager',opening_float:100,closing_reason:'Recount <checked>',payment_note:'Shift A',
    reconciliation:{digits:2,cashIn:5,cashOut:12,received:82,refunds:7,net:75,total:75,transactions:3,
      rows:[{method:'cash',expected:138,counted:136.5,difference:-1.5},{method:'card',expected:30,counted:null,difference:null}]}};
  const details=(status='Closed')=>({type:'success',data:{details:{register_status:status},list:[],total:0,reconciliation:data.reconciliation}});
  return {printFrame,view,button,requests,data,details,prints,alerts,state,w,$};
}

test('history and reprint use the currency saved at close after an outlet change', t => {
  const {view,button,requests,data,details,prints,state,$}=fixture(t);
  state.set('currencySign','JPY');
  data.currencyCode = 'KWD';
  data.reconciliation.digits = 3;
  data.reconciliation.rows[0].expected = 140.125;
  data.reconciliation.rows[0].counted = 138.625;
  const response = details();
  response.data.details.currencyCode = 'KWD';
  view();
  requests.shift().ok(response);
  assert.match($('#view_payment_tally_tbody').text(), /KWD 140\.125KWD 138\.625KWD -1\.500/);
  button.trigger('click');
  requests.shift().ok({type:'success',data});
  assert.equal(prints[0].find('.print_register_currency').text(), 'KWD');
  assert.equal(prints[0].find('#payment_types_print_tbody td').eq(1).text(), '140.125');
});

test('closed register history prints a verified snapshot without affecting the active cashier or till',t=>{
  const {view,button,requests,data,details,prints,state,$}=fixture(t);
  view();
  assert.equal(button.prop('hidden'),true);
  requests.shift().ok(details());
  assert.equal(button.prop('hidden'),false);
  button.trigger('click').trigger('click');
  assert.equal(requests.length,1);
  const request=requests.shift();
  assert.equal(request.params.url,'registers/getCashRegister');
  assert.equal(request.params.data.id,'closed');
  request.ok({type:'success',data});
  assert.equal(prints.length,1);
  const sheet=prints[0];
  assert.equal(sheet.find('.print_store_name').text(),'Old outlet');
  assert.equal(sheet.find('.currentUser').text(),'Original cashier');
  assert.equal(sheet.find('.print_register_reason').text(),'Recount <checked>');
  assert.equal(sheet.find('.print_register_session').text(),'closed');
  assert.deepEqual(Array.from(sheet.find('#payment_types_print_tbody td'),x=>x.textContent),['cash','138.00','136.50','-1.50','card','30.00','—','—']);
  assert.equal($('.currentUser').first().text(),'Operator');
  assert.equal(state.get('cash_register_id'),'live');
  assert.equal(button.prop('disabled'),false);
});

test('late responses, open sessions, outlet switches and mismatched snapshots never print',t=>{
  const {view,button,requests,data,details,prints,alerts,state,w}=fixture(t);
  view();const first=requests.shift();
  w.PosnicPro.record_id='another';view();requests.shift().ok(details('Opened'));first.ok(details());
  assert.equal(button.prop('hidden'),true);
  w.PosnicPro.record_id='closed';view();requests.shift().ok(details());
  for(const change of [{_id:'other'},{register_status:'Opened'},{reconciliation:null}]){
    button.trigger('click');requests.shift().ok({type:'success',data:{...data,...change}});
    assert.equal(button.prop('disabled'),false);
  }
  assert.equal(alerts.length,3);
  button.trigger('click');requests.shift().fail({status:503});
  assert.equal(button.prop('disabled'),false);
  button.trigger('click');state.set('branch_id_set','other');requests.shift().ok({type:'success',data});
  assert.equal(prints.length,0);
});

test('a print failure allows a new read and closing the sidebar cancels pending printing',t=>{
  const {view,button,requests,data,details,alerts,w,$}=fixture(t);
  view();requests.shift().ok(details());
  let calls=0;
  w.PosnicPro.registers.printSummaryFrame=()=>{calls++;throw Error('offline')};
  button.trigger('click');requests.shift().ok({type:'success',data});
  assert.equal(button.prop('disabled'),false);
  assert.equal(alerts.length,1);
  button.trigger('click');
  $('#infobar-settings-sidebar-register-details').removeClass('sidebarview');
  requests.shift().ok({type:'success',data});
  assert.equal(calls,1);
});

test('a browser print frame preserves RTL, sends one print and cleans up on completion or failure',t=>{
  const {printFrame,w,$}=fixture(t);
  w.document.documentElement.dir='rtl';
  let calls=0;
  const original=$.fn.appendTo;
  $.fn.appendTo=function(target){
    const result=original.call(this,target);
    if(result.is('iframe'))result[0].contentWindow.print=function(){
      calls++;
      assert.equal(this.document.documentElement.dir,'rtl');
      assert.equal(this.document.body.textContent,'QA');
      if(calls===2)throw Error('offline');
      this.onafterprint();
    };
    return result;
  };
  printFrame('QA');
  assert.equal($('iframe').length,0);
  assert.throws(()=>printFrame('QA'),/offline/);
  assert.equal($('iframe').length,0);
  assert.equal(calls,2);
});

test('empty shift has a zero range and a later sales history page keeps its row offset',t=>{
  const {view,requests,details,$}=fixture(t);
  const show=(page,total,count)=>{
    view();
    const result=details();
    Object.assign(result.data,{current_page:page,per_page:5,total,total_pages:Math.ceil(total/5),
      list:Array.from({length:count},()=>({sale_id:'QA',date:'Today',register_paymentmode:'cash',register_return_total:0,register_amount:42}))});
    requests.shift().ok(result);
    return ['page_total','page_perpage_total','total'].map(key=>$('#view_registerdetails_'+key).text());
  };
  assert.deepEqual(show(1,0,0),['0','0','0']);
  assert.deepEqual(show(2,7,2),['6','7','7']);
  assert.ok($('#view_payment_tally_tbody').closest('.table-responsive').length);
});

function historyList(t) {
  const env=fixture(t), {$,w}=env;
  $('body').append(read('modules/registerReport.html'));
  $('#register_report_value').append('<option value="a" data-register-id="a">A</option><option value="b" data-register-id="b">B</option>').val('a');
  $.fn.select2=function(){return [{element:this[0].selectedOptions[0]}]};
  $('.view_register_report_daterange').val('today-today');
  w.PosnicPro.convertDate=x=>x;
  const load=()=>w.PosnicPro.registerreport.registerreportTable();
  const page=name=>({type:'success',data:{total:1,current_page:1,total_pages:1,per_page:5,data:[],list:[{id:name,register_name:name,tenders:[]}]}});
  return {...env,load,page};
}

test('history clears stale rows and retries the selected till after a non-JSON failure',t=>{
  const {load,requests,$,page}=historyList(t);
  load();requests.shift().ok(page('first'));
  assert.equal($('#view_registerreport tbody a').text(),'first');
  $('#register_report_value').val('b');load();
  requests.shift().fail({responseText:'offline'});
  assert.equal($('#view_registerreport tbody a').length,0);
  assert.equal($('#registerreport_new .loadingSpinner').length,0);
  const retry=$('#registerreport_new [role=alert] button');
  assert.equal(retry.text(),'Retry');
  retry.trigger('click').trigger('click');
  assert.equal(requests.length,1);
  assert.equal(requests[0].params.data.register,'b');
  requests.shift().ok(page('second'));
  assert.equal($('#view_registerreport tbody a').text(),'second');
  assert.equal($('#registerreport_new [role=alert]').length,0);
});

test('late history reads never replace the current register or cross branches',t=>{
  const {load,requests,$,page,state}=historyList(t);
  load();const first=requests.shift();
  $('#register_report_value').val('b');load();requests.shift().ok(page('second'));
  first.ok(page('first'));
  assert.equal($('#view_registerreport tbody a').text(),'second');
  load();state.set('branch_id_set','elsewhere');requests.shift().ok(page('wrong branch'));
  assert.equal($('#view_registerreport tbody a').length,0);
  load();requests.shift().ok({type:'success',data:{total:0,list:[],data:[],current_page:1,per_page:5,total_pages:0}});
  assert.equal($('#view_registerreport_page_total').text(),'0');
});

test('history detail failure hides the previous tally until the current shift is reloaded',t=>{
  const {view,button,requests,details,w,$}=fixture(t);
  view();const previous=details();previous.data.details.register_name='First till';requests.shift().ok(previous);
  const pane=$('#infobar-settings-sidebar-register-details');
  assert.ok(pane.find('#view_payment_tally_tbody tr').length);
  assert.equal(pane.find('.register_view_name').text(),'First till');
  w.PosnicPro.record_id='next';view();
  assert.equal(pane.find('.register_view_name').text(),'');
  assert.equal(pane.find('.slider-modal-body').prop('hidden'),true);
  requests.shift().fail({responseText:'connection lost'});
  assert.equal(button.prop('hidden'),true);
  pane.find('[role=alert] button').trigger('click');
  assert.equal(requests[0].params.data.id,'next');
  requests.shift().ok(details('Opened'));
  assert.equal(pane.find('.slider-modal-body').prop('hidden'),false);
  assert.equal(pane.find('[role=alert]').length,0);
  assert.equal(button.prop('hidden'),true);
});

test('register export stops when another till replaces the full-page request',t=>{
  const {load,requests,$,page,w}=historyList(t);
  const core=read('static/script/js/core/PosnicPro.js');
  const method=core.slice(core.indexOf('    _fullExportRun: function'),core.indexOf('    pageExport: function'));
  w.eval('Object.assign(PosnicPro,{'+method+'});');
  let tick,downloads=0;
  w.setInterval=fn=>{tick=fn;return 1;};
  const cfg={root:'#registerreport_new',full:[{table:'#view_registerreport',per:'#view_registerreport_per_page',load:'registerreport.registerreportTable'}]};
  const download=()=>w.PosnicPro._fullExportRun(cfg,done=>{downloads++;done();},()=>downloads++);
  load();
  const first=page('A');first.data.total=2;
  requests.shift().ok(first);
  download();
  const original=requests.shift();
  $('#register_report_value').val('b');load();
  const next=page('B');next.data.total=2;next.data.list.push({id:'B2',register_name:'B2'});
  requests.shift().ok(next);original.ok(first);
  tick();
  assert.equal(downloads,0);
  assert.equal($('#view_registerreport_per_page').val(),'5');
  if(requests.length)requests.shift().ok(next);
  download();assert.equal(downloads,1);
  load();requests.shift().fail({});download();
  assert.equal(downloads,1);
});

test('range CSV preserves a signed cash shortage independently of card receipts', t => {
  const {w,$,requests}=fixture(t);
  $('body').append(read('modules/registerReport.html'));
  $('#register_report_value').html('<option value="a" data-register-id="till" selected>Till</option>').val('a');
  $('.view_register_report_daterange').val('2026/03/08 12:00 AM - 2026/03/08 11:59 PM');
  $.fn.select2 = function() { return [{element:this.find('option')[0]}]; };
  $.fn.number = function() { return this; };
  const source=read('static/script/js/modules/js/report_registers.js');
  w.eval(source.slice(source.indexOf('PosnicPro.registerproductreport ='),source.indexOf('PosnicPro.registerroot =')));
  let row;
  w.PosnicPro.JSONToCSVConvertor = rows => {row=rows[0];};
  function report(counted, difference) {
    w.PosnicPro.registerproductreport.registerproductreportTable('CSV');
    const call=requests.at(-1);
    assert.equal(call.params.data.register,'till');
    call.ok({type:'success',data:{
      common_details:{opening_float:100,expected_cash:138,counted_amount:counted,difference,digits:2,transactions:3,refunds:7},
      cash_details:[{cashin_amount:5,cashout_amount:12}],
      sale_details:[{payment_mode:'Cash',sale_total:45},{payment_mode:'CreditCard',sale_total:30}],
    }});
  }
  report(136.50,-1.50);
  assert.deepEqual([row.expectedAmount,row.actualAmount,row.difference,row.card,row.cash,row.paymentReceived,row.netSale],
    [138,136.50,-1.50,30,45,82,75]);
  report(null,null);
  assert.deepEqual([row.actualAmount,row.difference],['','']);
  const core=read('static/script/js/core/PosnicPro.js');
  const converter=core.slice(core.indexOf('    JSONToCSVConvertor: function'),core.indexOf('    /*Import files*/',core.indexOf('    JSONToCSVConvertor: function')));
  w.eval('Object.assign(PosnicPro,{'+converter+'});');
  let download;
  w.HTMLAnchorElement.prototype.click=function(){download=decodeURIComponent(this.getAttribute('href'));};
  for (const [currencyCode,digits,scale] of [['JPY',0,1],['GBP',2,100],['KWD',3,1000]]) {
    w.PosnicPro.registerproductreport.registerproductreportTable('CSV');
    requests.at(-1).ok({type:'success',data:{
      common_details:{currencyCode,digits,opening_float:0,transactions:3,refunds:1/scale,collections:2/scale},
      cash_details:[{cashin_amount:0,cashout_amount:0}],
      sale_details:[{payment_mode:'Cash',sale_total:10/scale},{payment_mode:'CreditCard',sale_total:20/scale},
        {payment_mode:'Pending',sale_total:5/scale}],
    }});
    const [header,values]=download.slice('data:text/csv;charset=utf-8,'.length).split('\r\n');
    const cell=name=>values.split(',')[header.split(',').indexOf(name)];
    assert.deepEqual(['currency','totalSale','paymentReceived','netSale'].map(cell),
      [JSON.stringify(currencyCode),String(33/scale),String(31/scale),String(30/scale)]);
  }
});

test('register downloads preserve quoted names and amounts after a hash', t => {
  const {w}=fixture(t);
  const core=read('static/script/js/core/PosnicPro.js');
  const start=core.indexOf('    JSONToCSVConvertor: function');
  w.eval('Object.assign(PosnicPro,{'+core.slice(start,core.indexOf('    /*Import files*/',start))+'});');
  let saved;
  w.HTMLAnchorElement.prototype.click=function(){
    const url=new URL(this.href);
    assert.equal(url.hash,'');
    saved=decodeURIComponent(url.pathname.slice(url.pathname.indexOf(',')+1));
  };
  for(const title of ['register-reports','CSV']){
    saved=null;
    w.PosnicPro.JSONToCSVConvertor([
      {name:'Counter #2, "East"',difference:-1.5},
      {name:'North #3',difference:0}
    ],title,true);
    assert.equal(saved,'name,difference\r\n"Counter #2, ""East""",-1.5\r\n"North #3",0');
  }
});

test('the visible history row and its export agree on all four reconciliation amounts',t=>{
  const {w,load,requests,$,page}=historyList(t);
  const core=read('static/script/js/core/PosnicPro.js');
  const header=core.slice(core.indexOf('    appendReportTableBody: function'),core.indexOf('    appendViewDataTableBody: function'));
  w.PosnicPro.appendReportTableBody=w.eval('({' + header + '}).appendReportTableBody');
  const data=page('Synthetic');
  Object.assign(data.data.list[0],{currencyCode:'USD',digits:2,opening_float:100,register_amount:138,
    counted_cash:136.5,difference:-1.5,tenders:[{method:'card',expected:30}]});
  load();
  requests.shift().ok(data);
  const cells=Array.from($('#view_registerreport tbody tr td'),el=>el.textContent);
  const headings=Array.from($('#view_registerreport thead th'),el=>el.textContent.trim());
  assert.equal(headings.length,cells.length);
  assert.deepEqual(headings.slice(-4),['Register amount','Counted','Difference','Card']);
  assert.deepEqual(cells.slice(-4),['USD 138.00','USD 136.50','USD -1.50','USD 30.00']);
  let csv;
  w.PosnicPro.JSONToCSVConvertor=rows=>{csv=rows[0];};
  w.PosnicPro.convertDate=value=>value;
  w.PosnicPro.registerreport.registerreportTable('registerreportexport');
  requests.shift().ok(data);
  assert.deepEqual([csv.RegisterAmount,csv.CountedCash,csv.CashDifference,csv.Card],[138,136.50,-1.50,30]);
});
