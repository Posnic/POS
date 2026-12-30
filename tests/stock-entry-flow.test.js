const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const source = fs.readFileSync('frontend/static/script/js/modules/js/receiving_add.js', 'utf8');
function setup() {
 const dom = new JSDOM(fs.readFileSync('frontend/modules/receivings_write.html', 'utf8'), { runScripts:'outside-only' });
 const w=dom.window, $=require('jquery')(w); w.$=$;
 const posts=[];
 w.PosnicPro={i18n:{t:(_k,v)=>v},local:{get:()=>''},alert(){},post:(p,ok,fail)=>posts.push({p,ok,fail}),commonDate(){},stocklogs:{viewLowStockDashboard(){}}};
 w.eval(source.slice(0, source.indexOf('\n};')+4));
 const app=w.PosnicPro.receivings;
 app.collectCharges=()=>[];
 app.clearReceivingForm=()=>$('#receiving_print tbody').empty();
 $('#receiving_add_supplier_name').val('Fictional supplier');
 $('#receiving_add_supplier_id').val('012345678901234567890123');
 $('#receiving_print tbody').html('<tr id="line"><td id="addReceivingLineItemId_x">012345678901234567890124</td><td id="addReceivingLineItemName_x">Sample item</td><td><input id="addReceivingLineItemQty_x" value="3"></td><td id="addReceivingLineItemUnit_x">qty</td><td id="addReceivingLineItemTotal_x">30</td><td id="addReceivingGstTax_x"></td><td id="addReceivingLineItemTax_x">0</td><td>x</td></tr>');
 return {dom,w,$,app,posts};
}
test('receive stock explicitly sends Received and locks repeated clicks',()=>{
 const {dom,$,app,posts}=setup();try {
 app.configureEntry('receive');
 assert.equal($('#receiving_entry_title').text(),'Receive stock');
 assert.equal($('#receiving_status_select').val(),'Received');
 $('.receving-return-hide').show(); // line insertion restores the non-return controls
 assert.equal($('#receiving_status_wrap').css('display'),'none');
 $('#receiving_status_select').val('Open'); // old hidden state cannot change the intended action
 app.addReceivings(); app.addReceivings();
 assert.equal(posts.length,1);assert.equal(JSON.parse(posts[0].p.data).status,'Received');
 assert.equal($('#receiving_submit').prop('disabled'),true);
 posts[0].ok({type:'success',data:{receiving_id:'saved',receiving_status:'Received'}});
 assert.equal($('#receiving_saved_message').text(),'Stock receipt saved.');
 assert.equal($('#receiving_submit').prop('disabled'),false);
 assert.equal($('#receiving_print tbody tr').length,1);
 } finally {dom.window.close();}
});
test('restock orders remain Open and never claim stock changed',()=>{
 const {dom,$,app,posts}=setup();try {
 app.configureEntry('order');app.addReceivings();
 assert.equal(JSON.parse(posts[0].p.data).status,'Open');
 posts[0].ok({type:'success',data:{receiving_id:'ordered',receiving_status:'Open'}});
 assert.match($('#receiving_saved_message').text(),/Stock has not changed/);
 app.configureEntry('edit');assert.notEqual($('#receiving_status_wrap').css('display'),'none');
 app.configureEntry('return');assert.equal($('#receiving_entry_title').text(),'Return purchase');
 } finally {dom.window.close();}
});
test('validation and network errors preserve entered rows and unlock the form',()=>{
 const {dom,$,app,posts}=setup();try {
 app.configureEntry('receive');app.addReceivings();
 posts[0].ok({type:'error',message:'Supplier invalid'});
 assert.equal($('#receiving_print tbody tr').length,1);assert.equal($('#line').length,1);
 assert.equal($('#receiving_submit').prop('disabled'),false);
 app.addReceivings();posts[1].fail({responseText:'not JSON'});
 assert.equal($('#line').length,1);assert.equal($('#addReceivingLineItemQty_x').val(),'3');
 assert.equal($('#receiving_submit').prop('disabled'),false);
 } finally {dom.window.close();}
});
test('a separately counted receipt keeps the invoice without promising more stock',()=>{
 const {dom,$,app,posts}=setup();try {
 app.configureEntry('receive');
 $('#receiving_add_stock').prop('checked',false).trigger('change');
 assert.equal($('#receiving_entry_hint').text(),'Stock recorded separately');
 app.addReceivings();
 const data=JSON.parse(posts[0].p.data);
 assert.equal(data.status,'Received');
 assert.equal(data.add_to_stock,false);
 posts[0].ok({type:'success',data:{receiving_id:'saved',receiving_status:'Received'}});
 assert.equal($('#receiving_saved_message').text(),'Stock recorded separately');
 app.setStockChoice();
 assert.equal($('#receiving_add_stock').prop('checked'),true);
 assert.match($('#receiving_entry_hint').text(),/Saving adds/);
 } finally {dom.window.close();}
});

test('pasting a quantity recalculates a receipt without a key release',()=>{
 const {dom,w,$,app}=setup();try {
 const line=source.split('\n').find(line=>line.includes('id="addReceivingLineItemQty_'));
 const handler=line.match(/oninput="([^"]+)"/)[1];
 assert.match(handler,/minmax.*addLineReceivingChangeQty/);
 w.PosnicPro.receiving_lineitems={x:{item_quantity:3}};
 $('#line').append('<td id="addpurchasePrice_x">2.00</td><td id="addReceivingLineItemPrice_x">2.00</td>');
 app.addReceivingTableRowCalc=()=>{};
 app.addLineReceivingChangeQty('x');
 assert.equal($('#addReceivingLineItemTotal_x').text(),'6.00');
 } finally {dom.window.close();}
});
