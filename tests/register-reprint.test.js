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
