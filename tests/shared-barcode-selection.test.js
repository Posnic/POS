const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {JSDOM}=require('jsdom');
const source=fs.readFileSync('frontend/static/script/js/modules/js/sales.js','utf8');
const code=source.slice(source.indexOf('PosnicPro.sales.addScannedItem ='),source.indexOf("$('#sales_new_item_name').scannerDetection"));
function setup(rows){
 const dom=new JSDOM('<input id="sales_new_item_name">'); const $=require('jquery')(dom.window);
 $.fn.modal=function(action){if(action==='hide')this.trigger('hidden.bs.modal');return this;};
 const added=[],errors=[]; let request;
 const pos={sales:{itemsMenu:{addToLineItemsList:id=>added.push(id)}},local:{get:()=> '£'},i18n:{t:(k,f)=>f},alert:(t,m)=>errors.push(m),get:(p,cb)=>{request=p;cb({suggestions:rows});}};
 pos.resolveTile=()=>({});
 vm.runInNewContext(source.slice(source.indexOf('PosnicPro.sugRow ='),source.indexOf('PosnicPro.sugActionRow =')),{PosnicPro:pos,$});
 vm.runInNewContext(code,{PosnicPro:pos,$,document:dom.window.document,swal:()=>{}});
 return {pos,$,added,errors,get request(){return request}};
}
const item=(id,extra={})=>({item_id:id,item_name:'Same product',itemid:id,available_quantity:4,track_inventory:true,selling_price:1,...extra});

test('chooser distinguishes barcode from SKU and displays VAT-inclusive prices',()=>{const t=setup([item('A',{barcode_id:'7622202828270',selling_price:1.75,tax:20,tax_type:'inclusive'}),item('B',{barcode_id:'7622202828270',selling_price:1.2,tax:20,tax_type:'exclusive'})]);t.pos.sales.addByBarcode('7622202828270');const buttons=t.$('#sharedBarcodePicker .list-group button');assert.match(buttons.eq(0).text(),/Barcode: 7622202828270 \| SKU: A/);assert.match(buttons.eq(0).text(),/£1\.75/);assert.match(buttons.eq(1).text(),/£1\.44/);});
test('shared scan waits for explicit choice and adds only selected immutable ID',()=>{const t=setup([item('A'),item('B')]);t.pos.sales.addByBarcode('123');assert.deepEqual(t.added,[]);const buttons=t.$('#sharedBarcodePicker .list-group button');assert.equal(buttons.length,2);buttons.eq(1).trigger('click');assert.deepEqual(t.added,['B']);assert.equal(t.$('#sharedBarcodePicker').length,0);});
test('unique barcode uses normal add path and encodes scanner text',()=>{const t=setup([item('A')]);t.pos.sales.addByBarcode('A&B+1');assert.deepEqual(t.added,['A']);assert.equal(t.request.data,'query=A%26B%2B1&type=barcode');});
test('out-of-stock selection cannot silently switch to a different duplicate',()=>{const t=setup([item('A',{available_quantity:0}),item('B')]);t.pos.sales.addByBarcode('123');t.$('#sharedBarcodePicker .list-group button').eq(0).trigger('click');assert.deepEqual(t.added,[]);assert.equal(t.errors.length,1);});
test('product names render as text and cancellation does not add a product',()=>{const t=setup([item('A',{item_name:'<img src=x onerror=alert(1)>'}),item('B')]);t.pos.sales.addByBarcode('123');assert.equal(t.$('#sharedBarcodePicker img').length,0);t.$('#sharedBarcodePicker').modal('hide');assert.deepEqual(t.added,[]);});
test('Enter on a typed barcode opens choices without autocomplete selecting the first item',()=>{const t=setup([item('A'),item('B')]);const input=t.$('#sales_new_item_name')[0];input.value='5011397027414';input.dispatchEvent(new input.ownerDocument.defaultView.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));assert.deepEqual(t.added,[]);assert.equal(t.$('#sharedBarcodePicker .list-group button').length,2);assert.equal(input.value,'');});

test('custom chooser display retains choice by ID while hiding deselected metadata',()=>{const t=setup([item('A',{barcode_id:'123',sales_search_display_fields:['barcode']}),item('B',{barcode_id:'123',sales_search_display_fields:['barcode']})]);t.pos.sales.addByBarcode('123');const buttons=t.$('#sharedBarcodePicker .list-group button');assert.match(buttons.eq(0).text(),/Barcode: 123/);assert.ok(!buttons.eq(0).text().includes('SKU:'));buttons.eq(1).trigger('click');assert.deepEqual(t.added,['B']);});

test('fresh barcode choice cannot reuse a stale cached price for the same ID',()=>{
 const rows=[item('A',{selling_price:1.2}),item('B',{selling_price:15})];
 const t=setup(rows), added=[], fetched=[];
 vm.runInNewContext(source.slice(source.indexOf('PosnicPro.sales.itemCache ='),source.indexOf('PosnicPro.sales.itemCache =')+source.slice(source.indexOf('PosnicPro.sales.itemCache =')).indexOf('\n};')+3),{PosnicPro:t.pos,$:t.$});
 t.pos.sales.itemCache._map.B={at:Date.now(),json:JSON.stringify(item('B',{selling_price:1.2}))};
 t.pos.sales.addSalesLineItems=row=>added.push(row);
 t.pos.sales.itemsMenu.clickEffect=()=>{};
 const start=source.indexOf('    addToLineItemsList: function (item_id,');
 const end=source.indexOf('    clickEffect:',start);
 t.pos.sales.itemsMenu.addToLineItemsList=vm.runInNewContext('({'+source.slice(start,end)+'}).addToLineItemsList',{PosnicPro:t.pos,$:t.$,window:{location:{hash:''}}});
 t.pos.get=(p,cb)=>{if(typeof p==='string'){fetched.push(p);cb({type:'success',data:rows[1]});}else cb({suggestions:rows});};
 t.pos.sales.addByBarcode('123');
 t.$('#sharedBarcodePicker .list-group button').eq(1).trigger('click');
 assert.equal(added[0].selling_price,15);
 assert.equal(added[0].item_id,'B');
 assert.deepEqual(fetched,['items/B']);
});

test('slow barcode input needs explicit Enter and resolves once even across a pause', () => {
 const dom = new JSDOM('<input id="sales_new_item_name">');
 const $ = require('jquery')(dom.window);
 const found = [];
 let now = 1000;
 const context = {jQuery:$, $, Date:{now:()=>now}, setTimeout, clearTimeout, PosnicPro:{sales:{addByBarcode:value=>found.push(value)}}};
 vm.runInNewContext(fs.readFileSync('frontend/static/script/js/jquery.scannerdetection.js','utf8'),context);
 const start = source.indexOf("$('#sales_new_item_name').scannerDetection");
 vm.runInNewContext(source.slice(start, source.indexOf('\n});',start)+4), context);
 const input = $('input');
 for (const digit of '82821123') {
   input.trigger($.Event('keypress',{which:digit.charCodeAt(0)}));
   now += 75;
 }
 assert.deepEqual(found,[]);
 input.trigger($.Event('keydown',{which:13}));
 assert.deepEqual(found,['82821123']);
 assert.equal(input.val(),'');
 dom.window.close();
});
test('tender Enter checks only candidate dialogs and never bypasses a modal or a pending payment', () => {
  const { $, pos } = setup([]);
  $('body').append('<div id="infobar-settings-sidebar-tender-details" class="sidebarview"><input id="tendered_amount"><button id="save_btn"></button></div><div class="modal show"></div><div class="swal2-modal" hidden></div>');
  const tender = $('#tendered_amount')[0];
  const win = tender.ownerDocument.defaultView;
  let saves = 0;
  const inspected = [];
  $.expr.pseudos.visible = el => { inspected.push(el); return !el.hidden; };
  $('#save_btn').on('click', () => saves++);
  const enter = (repeat = false) => tender.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, repeat }));
  enter();
  $('.modal').prop('hidden', true);
  $('.swal2-modal').prop('hidden', false);
  enter();
  $('.swal2-modal').prop('hidden', true);
  enter(true);
  pos.sales.submissionInProgress = true;
  enter();
  assert.equal(saves, 0);
  pos.sales.submissionInProgress = false;
  enter();
  assert.equal(saves, 1);
  assert.ok(inspected.every(el => el.matches('#tendered_amount,#save_btn,.modal.show,.swal2-modal')));
  win.close();
});

test('a pause inside a seller badge never submits a fragment as a product or starts payment', () => {
 const dom = new JSDOM('<input id="sales_new_item_name">');
 const $ = require('jquery')(dom.window);
 const badge = 'PNSELL1-00000000-0000-4000-8000-000000000154';
 const found = [];
 let expire, now = 1000;
 const context = {jQuery:$, $, Date:{now:()=>now}, setTimeout:fn=>(expire=fn), clearTimeout:()=>{},
   PosnicPro:{sales:{seller:{},addByBarcode:value=>found.push(value)}}};
 vm.runInNewContext(fs.readFileSync('frontend/static/script/js/jquery.scannerdetection.js','utf8'),context);
 const start = source.indexOf("$('#sales_new_item_name').scannerDetection");
 vm.runInNewContext(source.slice(start,source.indexOf('\n});',start)+4),context);
 const input = $('input');
 const type = text => {for (const c of text) {
   input.trigger($.Event('keypress',{which:c.charCodeAt(0)}));
   now += 10;
 }};
 for (const gap of [3,6,8,15,34,43]) {
   type(badge.slice(0,gap));
   now += 250;
   expire();
   assert.deepEqual(found,[],String(gap));
   type(badge.slice(gap));
   input.trigger($.Event('keydown',{which:13}));
   assert.deepEqual(found.splice(0),[badge]);
   assert.equal(input.val(),'');
 }
 type('9781234567890');
 expire();
 assert.deepEqual(found,['9781234567890']);
 dom.window.close();
});

test('scanner ignores pending switches and old replies even after a return to the original branch', () => {
    const {pos, added, errors} = setup([]);
    const replies = [];
    pos.get = (_, done) => replies.push(done);
    pos.sales.addByBarcode('123');
    pos.branchSwitchPending = true;
    pos.sales.addByBarcode('456');
    assert.equal(replies.length, 1);
    assert.equal(errors.length, 1);
    pos.branchSwitchPending = false;
    pos.saleBranchRevision = 2;
    replies.shift()({suggestions: [item('old')]});
    assert.deepEqual(added, []);
    pos.sales.addByBarcode('789');
    replies.shift()({suggestions: [item('new')]});
    assert.deepEqual(added, ['new']);
});

test('switch invalidates outstanding item detail and shared barcode selection', () => {
    const {pos, $, added} = setup([item('A'), item('B')]);
    pos.sales.addByBarcode('123');
    const start = source.indexOf('PosnicPro.sales.itemCache = {');
    const end = source.indexOf('// Fetch only the requested shelf', start);
    vm.runInNewContext(source.slice(start, end), {PosnicPro: pos});
    let reply;
    pos.get = (_, done) => { reply = done; };
    pos.sales.itemCache.get('A', row => added.push(row.item_id));
    pos.saleBranchRevision = 1;
    pos.sales.itemCache.clear();
    reply({type: 'success', data: item('A')});
    $('#sharedBarcodePicker .list-group button').eq(1).trigger('click');
    assert.deepEqual(added, []);
    assert.equal(pos.sales.itemCache._map.A, undefined);
});

test('barcode retry alerts belong to the branch that started the lookup', () => {
    const {pos, added, errors} = setup([]);
    const failures = [];
    pos.get = (_, done, fail) => failures.push(fail);
    pos.saleBranchRevision = 1;
    pos.sales.addByBarcode('123');
    pos.sales.addByBarcode('456');
    pos.branchSwitchPending = true;
    failures.shift()();
    assert.deepEqual(errors, []);

    pos.branchSwitchPending = false;
    pos.saleBranchRevision = 3;
    failures.shift()();
    assert.deepEqual(errors, []);

    pos.sales.addByBarcode('789');
    failures.shift()();
    assert.deepEqual(errors, ['Could not look up the barcode. Please try again.']);
    assert.deepEqual(added, []);
});
