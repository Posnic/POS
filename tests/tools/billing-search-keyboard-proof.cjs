const fs=require('node:fs');const path=require('node:path');const assert=require('node:assert/strict');
const ROOT=path.resolve(__dirname,'../..');const puppeteer=require(path.join(ROOT,'api/node_modules/puppeteer'));
(async()=>{
const browser=await puppeteer.launch({headless:true});
try {
 const page=await browser.newPage();const errors=[];page.on('pageerror',e=>{errors.push(e.message);console.error(e.stack);});
 await page.setContent('<input id="sales_new_item_name"><style>.autocomplete-suggestions{background:white;border:1px solid #ddd}.autocomplete-selected{background:#ddd}</style>');
 for(const file of ['frontend/static/script/js/jquery.min.js','frontend/static/script/js/jquery.scannerdetection.js','frontend/static/script/js/jQuery-Autocomplete.min.js','frontend/static/style/plugins/sweet-alert2/sweetalert2.min.js','api/src/helpers/billing-search.js']) await page.addScriptTag({path:path.join(ROOT,file)});
 await page.addStyleTag({path:path.join(ROOT,'frontend/static/style/plugins/sweet-alert2/sweetalert2.min.css')});
 await page.evaluate(()=>{
  window.added=[];window.PosnicPro={i18n:{t:(k,f)=>f},local:{get:()=>JSON.stringify({sales_ask_quantity:true})},alert:()=>{},sales:{_catalogueAt:Date.now(),_billingCatalogue:[{name:'Tea',item_name:'Tea',item_id:'tea',selling_price:50,tax:5,tax_type:'exclusive'},{name:'Chicken Biryani',item_name:'Chicken Biryani',item_id:'cb',selling_price:200}],itemCache:{get:(id,cb)=>cb({item_id:id,item_name:id,track_inventory:false,selling_price:50})},addSalesLineItems:item=>window.added.push(item)},sugActionRow:(i,c,t)=>t,sugRow:(item,html)=>html};
  window.PosnicPro.get=(params,done)=>{const query=params.data.query;done({suggestions:query==='Tea'?[{item_id:'tea',item_name:'Tea'}]:query==='CB'?[{item_id:'cb',item_name:'Chicken Biryani'}]:query==='21'?[{item_id:'beans',item_name:'Beans',itemid:'21'}]:query==='22'?[{item_id:'a',item_name:'First duplicate',itemid:'22'},{item_id:'b',item_name:'Second duplicate',itemid:'22'}]:[]});};
 });
 const raw=fs.readFileSync(path.join(ROOT,'frontend/static/script/js/modules/js/sales.js'),'utf8').replace(/\r\n/g,'\n');const start=raw.indexOf('PosnicPro.sales.askSearchQuantity =');const end=raw.indexOf('$(document).ready',start);
 await page.addScriptTag({content:raw.slice(start,end)});
 await page.waitForFunction(()=>!!$('#sales_new_item_name').data('autocomplete'));
 // Hold callbacks in the real widget so a delayed match cannot steal
 // focus or become an unintended selection after cancellation.
 await page.evaluate(()=>{
  window.originalLookup=PosnicPro.get;
  PosnicPro.get=(params,done,fail)=>{ window.pendingLookup={done,fail}; };
 });
 for(const action of ['Escape','Backspace','blur','replace','reset']){
  await page.focus('#sales_new_item_name');
  await page.keyboard.type('T');
  await page.waitForFunction(()=>!!window.pendingLookup);
  await page.evaluate(()=>{window.firstLookup=window.pendingLookup;delete window.pendingLookup;});
  if(action==='blur') await page.evaluate(()=>document.activeElement.blur());
  else if(action==='reset') await page.evaluate(()=>$('#sales_new_item_name').val(''));
  else if(action==='replace') await page.keyboard.type('e');
  else await page.keyboard.press(action);
  const state=await page.evaluate(()=>{
   window.firstLookup.done({suggestions:[{item_id:'tea',item_name:'Tea'}]});
   const field=$('#sales_new_item_name'),widget=field.data('autocomplete');
   const result={visible:!!widget.visible || $(widget.suggestionsContainer).is(':visible'),added:window.added.length};
   field.val('').trigger('input');
   delete window.firstLookup;
   delete window.pendingLookup;
   return result;
  });
  assert.deepEqual(state,{visible:false,added:0},action);
 }
 await page.evaluate(()=>{PosnicPro.get=window.originalLookup;delete window.originalLookup;});
 console.log('PASS delayed lookup ignored after Escape, clearing, blur, replacement or reset');
 await page.type('#sales_new_item_name','Tea');await page.waitForSelector('.autocomplete-suggestion',{visible:true});
 await page.keyboard.press('ArrowDown');await page.keyboard.press('ArrowUp');await page.keyboard.press('ArrowDown');await page.keyboard.press('Enter');
 await page.waitForSelector('.swal2-input',{visible:true});await page.waitForFunction(()=>document.activeElement.classList.contains('swal2-input'));await page.keyboard.type('3');await page.keyboard.press('Enter');
 await page.waitForFunction(()=>window.added.length===1);
 assert.equal(await page.evaluate(()=>window.added[0].item_quantity),3);
 await page.waitForFunction(()=>document.activeElement.id==='sales_new_item_name');
 await page.keyboard.type('CB');await page.waitForSelector('.autocomplete-suggestion',{visible:true});await page.keyboard.press('Enter');await page.waitForSelector('.swal2-input',{visible:true});await page.keyboard.press('Escape');
 await page.waitForFunction(()=>document.activeElement.id==='sales_new_item_name');assert.equal(await page.evaluate(()=>window.added.length),1);
 await page.keyboard.type('21');await page.waitForSelector('.autocomplete-suggestion',{visible:true});await page.keyboard.press('Tab');
 await page.waitForSelector('.swal2-input',{visible:true});await page.waitForFunction(()=>document.activeElement.classList.contains('swal2-input'));await page.keyboard.type('2');await page.keyboard.press('Enter');
 await page.waitForFunction(()=>window.added.length===2);assert.equal(await page.evaluate(()=>window.added[1].item_quantity),2);await page.waitForFunction(()=>document.activeElement.id==='sales_new_item_name');
 await page.waitForFunction(()=>!$('.swal2-input').is(':visible'));await page.keyboard.type('22');await page.waitForFunction(()=>$('.autocomplete-suggestion').length===2);
 assert.equal(await page.evaluate(()=>$('#sales_new_item_name').data('autocomplete').selectedIndex),-1);await page.keyboard.press('Enter');
 assert.equal(await page.evaluate(()=>$('.swal2-input').is(':visible')),false);assert.equal(await page.evaluate(()=>window.added.length),2);
 await page.keyboard.press('Escape');
 await page.evaluate(()=>{
  PosnicPro.local.get=()=>JSON.stringify({hardware_weight_machine_enable:true,sales_ask_quantity:true});
  // The generic quantity dialog handles weighed returns. New weighed sales
  // use the dedicated weighEntry dialog, exercised separately below.
  PosnicPro.sales.SaleAction='return';
  PosnicPro.sales.isWeighedItem=item=>item.item_weight_machine_based===true;
  PosnicPro.sales.itemCache.get=(id,cb)=>cb({item_id:id,item_name:'Weighed item',item_weight_machine_based:true,track_inventory:false});
  window.scaleReads=0;
  window.WeightBridge={isAvailable:()=>true,getCurrentWeight:options=>{
   if(!options.stableOnly) throw new Error('Automatic add requires stable readings');
   window.scaleReads++;return new Promise(resolve=>{window.resolveScale=resolve;});
  }};
  PosnicPro.sales.askSearchQuantity({},'weighed');
 });
 await page.waitForSelector('.swal2-input',{visible:true});
 await page.evaluate(()=>window.resolveScale(0.375));
 await page.waitForFunction(()=>window.added.length===3);
 assert.equal(await page.evaluate(()=>window.added[2].item_quantity),0.375);
 assert.equal(await page.evaluate(()=>window.added[2]._quantityConfirmed),true);
 assert.equal(await page.evaluate(()=>window.scaleReads),1);
 await page.waitForFunction(()=>document.activeElement.id==='sales_new_item_name');
 // A cashier's manual entry wins over a late scale response.
 await page.evaluate(()=>PosnicPro.sales.askSearchQuantity({},'weighed'));
 await page.waitForFunction(()=>document.activeElement.classList.contains('swal2-input'));
 await page.keyboard.type('0.5');await page.evaluate(()=>window.resolveScale(0.9));
 assert.equal(await page.$eval('.swal2-input',el=>el.value),'0.5');
 assert.equal(await page.evaluate(()=>window.added.length),3);
 await page.keyboard.press('Enter');await page.waitForFunction(()=>window.added.length===4);
 assert.equal(await page.evaluate(()=>window.added[3].item_quantity),0.5);
 // Cancellation discards a late reading, including when a new dialog exists.
 await page.evaluate(()=>PosnicPro.sales.askSearchQuantity({},'weighed'));
 await page.waitForSelector('.swal2-input',{visible:true});
 await page.evaluate(()=>{window.oldScale=window.resolveScale;});await page.keyboard.press('Escape');
 await page.waitForFunction(()=>!$('.swal2-input').is(':visible'));
 await page.evaluate(()=>PosnicPro.sales.askSearchQuantity({},'weighed'));
 await page.waitForSelector('.swal2-input',{visible:true});
 await page.evaluate(()=>window.oldScale(0.8));
 assert.equal(await page.$eval('.swal2-input',el=>el.value),'');
 assert.equal(await page.evaluate(()=>window.added.length),4);
 await page.evaluate(()=>window.resolveScale(null));await page.keyboard.press('Escape');
 // Tab from quantity is the same validated action as Add to sale.
 await page.waitForFunction(()=>!$('.swal2-input').is(':visible'));
 await page.evaluate(()=>{PosnicPro.local.get=()=>null;PosnicPro.sales.askSearchQuantity({},'weighed');});
 await page.waitForFunction(()=>document.activeElement.classList.contains('swal2-input'));
 assert.equal(await page.$eval('.swal2-input',el=>el.value),'1');
 await page.keyboard.press('Backspace');
 await page.keyboard.press('Tab');
 await page.waitForSelector('.swal2-validationerror',{visible:true});
 assert.equal(await page.evaluate(()=>window.added.length),4);
 await page.type('.swal2-input','0.625');await page.keyboard.press('Tab');
 await page.waitForFunction(()=>window.added.length===5);
 assert.equal(await page.evaluate(()=>window.added[4].item_quantity),0.625);
 await page.waitForFunction(()=>document.activeElement.id==='sales_new_item_name');
 await page.evaluate(()=>PosnicPro.sales.askSearchQuantity({},'weighed'));
 await page.waitForFunction(()=>document.activeElement.classList.contains('swal2-input'));
 await page.keyboard.type('1');await page.keyboard.down('Shift');await page.keyboard.press('Tab');await page.keyboard.up('Shift');
 assert.equal(await page.evaluate(()=>window.added.length),5);await page.keyboard.press('Escape');
 // Browser/manual mode retains the familiar code -> Tab -> Tab default of one,
 // even when this item is marked as weighed and the branch enables a scale.
 await page.waitForFunction(()=>!$('.swal2-input').is(':visible'));
 await page.evaluate(()=>{PosnicPro.local.get=()=>JSON.stringify({hardware_weight_machine_enable:true,sales_ask_quantity:true});WeightBridge.isAvailable=()=>false;});
 await page.focus('#sales_new_item_name');await page.$eval('#sales_new_item_name',el=>{el.value='';});
 await page.keyboard.type('21');await page.waitForSelector('.autocomplete-suggestion',{visible:true});await page.keyboard.press('Tab');
 await page.waitForFunction(()=>document.activeElement.classList.contains('swal2-input'));
 assert.equal(await page.$eval('.swal2-input',el=>el.value),'1');
 await page.keyboard.press('Tab');await page.waitForFunction(()=>window.added.length===6);
 assert.equal(await page.evaluate(()=>window.added[5].item_quantity),1);
 await page.waitForFunction(()=>document.activeElement.id==='sales_new_item_name');
 // Normal sales bypass the generic dialog unless the operator opted in.
 await page.evaluate(()=>{
   PosnicPro.sales.SaleAction='sale';
   PosnicPro.local.get=()=>null;
   PosnicPro.sales._applyPriceList=item=>item;
   PosnicPro.sales.weighEntry=async()=>0.75;
   PosnicPro.sales.askSearchQuantity({},'weighed');
 });
 await page.waitForFunction(()=>window.added.length===7);
 assert.equal(await page.evaluate(()=>window.added[6].item_quantity),0.75);
 await page.evaluate(()=>{PosnicPro.sales.itemCache.get=(id,cb)=>cb({item_id:id,item_name:'Beans',track_inventory:false});});
 await page.focus('#sales_new_item_name');await page.$eval('#sales_new_item_name',el=>{el.value='';});
 await page.keyboard.type('21');await page.waitForSelector('.autocomplete-suggestion',{visible:true});await page.keyboard.press('Tab');
 await page.waitForFunction(()=>window.added.length===8);
 assert.equal(await page.evaluate(()=>window.added[7].item_quantity),1);
 assert.equal(await page.evaluate(()=>$('.swal2-input').is(':visible')),false);
 // Continue the same two-Tab flow through payment and Save. Only persistence is stubbed.
 await page.evaluate(()=>{
  $('body').append('<span class="salesBalanceAmount"><a class="custom_balance">PAY</a></span><table><tbody id="sales_new_items_tbody"><tr id="touch_row_one"><td>Weighed item</td></tr></tbody></table><div id="infobar-settings-sidebar-tender-details" style="display:none"><input id="tendered_amount"><button id="save_btn">Save</button></div>');
  window.saved=0;PosnicPro.sales.saleProcess='Add';
  PosnicPro.sales.openTenderModel=()=>{$('#infobar-settings-sidebar-tender-details').show().addClass('sidebarview');$('#tendered_amount').focus();};
  $('#save_btn').on('click',()=>{window.saved++;PosnicPro.sales.submissionInProgress=true;$('#save_btn').prop('disabled',true);});
 });
 const enterStart=raw.indexOf('if (!PosnicPro.sales._sharedBarcodeEnterBound)');
 const enterEnd=raw.indexOf('/*\n * Camera scan',enterStart);
 await page.addScriptTag({content:raw.slice(enterStart,enterEnd)});
 assert.equal(await page.evaluate(()=>document.activeElement.id),'sales_new_item_name');
 await page.keyboard.press('Enter');await page.waitForFunction(()=>document.activeElement.id==='tendered_amount',{timeout:1500});
 assert.equal(await page.evaluate(()=>window.saved),0);
 await page.keyboard.press('Enter');assert.equal(await page.evaluate(()=>window.saved),1);
 await page.keyboard.press('Enter');assert.equal(await page.evaluate(()=>window.saved),1);
 assert.deepEqual(errors,[]);console.log('PASS: code/Tab/Enter/Enter adds default one, opens payment and saves once in browser fixture; manual validation, stable scale auto-add, cancellation and restored search focus');
}finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
