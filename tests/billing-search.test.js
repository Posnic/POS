const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const engine = require('../api/src/helpers/billing-search');
const source = fs.readFileSync(require.resolve('../frontend/static/script/js/modules/js/sales.js'), 'utf8');
function section(start,end) { const a=source.indexOf(start), b=source.indexOf(end,a); assert.ok(a>=0&&b>a); return source.slice(a,b); }
test('exact Tea beats variants, codes and initials work across a full catalogue', () => {
 const items=Array.from({length:371},(_,i)=>({name:'Item '+i,item_id:String(i)}));
 items[221]={name:'Tea',item_id:'tea',plu_code:'15',itemid:'SKU-T',barcode_id:'890001'};
 items[0]={name:'Ice Tea'}; items[1]={name:'Chicken Biryani',short_code:'CB'};
 for(const q of ['Tea','15','SKU-T','890001']) assert.equal(engine.search(q,items)[0].item_id,'tea');
 assert.equal(engine.search('CB',items)[0].name,'Chicken Biryani');
 assert.equal(engine.search('biry chi',items)[0].name,'Chicken Biryani');
 assert.equal(engine.search('chickn',items)[0].name,'Chicken Biryani');
 assert.equal(engine.search('briyani',items)[0].name,'Chicken Biryani');
 assert.equal(engine.search('zzzzzz',items).length,0);
 assert.equal(engine.search('[',items).length,0);
});
test('translated names, accents and explicit short codes remain searchable',()=> {
 const item={name:'Coffee',translations:[{name:'காபி'}],short_code:'CFE'};
 assert.equal(engine.search('காபி',[item])[0],item);
 assert.equal(engine.search('cafe',[{name:'Café'}]).length,1);
 assert.equal(engine.search('cfe',[item])[0],item);
});
test('tax is not displayed as a discount',()=> {
 assert.deepEqual(engine.price({selling_price:50,tax:5,tax_type:'exclusive'}),{price:52.5,was:null,tax:5});
 assert.equal(engine.price({selling_price:52.5,tax:5,tax_type:'inclusive'}).price,52.5);
 assert.equal(engine.price({selling_price:50,tax:5,tax_type:'exclusive'},false).price,50);
 assert.deepEqual(engine.price({selling_price:50,tax:5,tax_type:'exclusive',discount_percentage:10}),{price:47.25,was:52.5,tax:5});
});
test('missing expiry and future ISO dates stay visible',()=> {
 const now=Date.UTC(2026,0,1);
 for(const v of [undefined,null,'','2027-01-01',String(now+10000)]) assert.equal(engine.expired(v,now),false);
 assert.equal(engine.expired('2025-01-01',now),true);
});
test('first shelf page completes after one request without downloading later pages',()=> {
 const calls=[];const context={PosnicPro:{sales:{},get(params,done){calls.push(params);done({type:'success',data:{items:[{name:'First'}],next_offset:48}});}}};
 vm.runInNewContext(section('PosnicPro.sales.loadSalesTilePage =','PosnicPro.sales.renderTilePages ='),context);
 let result;context.PosnicPro.sales.loadSalesTilePage(0,'',r=>result=r);
 assert.equal(calls.length,1);assert.equal(calls[0].data.limit,48);assert.equal(result.nextOffset,48);assert.equal(result.data[0].name,'First');
});
test('a late shelf page cannot overwrite a newer request or branch',()=>{
 const callbacks=[];const context={PosnicPro:{sales:{},get(p,done){callbacks.push(done);}}};
 vm.runInNewContext(section('PosnicPro.sales.loadSalesTilePage =','PosnicPro.sales.renderTilePages ='),context);
 context.PosnicPro.sales.loadSalesTilePage(0,'',()=>assert.fail('stale callback'));
 let result;context.PosnicPro.sales.loadSalesTilePage(0,'new-category',r=>result=r);
 callbacks[1]({type:'success',data:{items:[{name:'New shop'}],next_offset:null}});callbacks[0]({type:'success',data:{items:[{name:'Old shop'}],next_offset:null}});
 assert.equal(result.data[0].name,'New shop');
});
test('quantity confirmation validates stock and adds full item details; cancel adds nothing',async()=>{
 let options,resolve;const added=[],alerts=[];let focused=false;
 const item={item_id:'tea',name:'Tea',selling_price:50,track_inventory:true,negative_stock:false,available_quantity:5};
 const context={Number,Object,swal(o){options=o;return new Promise(r=>resolve=r);},$:selector=>({length:0,filter(s){assert.equal(s,':visible');return this;},val:()=>1,focus(){focused=true;}}),PosnicPro:{i18n:{t:(k,f)=>f},alert:(...args)=>alerts.push(args),sales:{itemCache:{get:(id,cb)=>cb(item)},addSalesLineItems:row=>added.push(row)}}};
 vm.runInNewContext(section('PosnicPro.sales.askSearchQuantity =','/* Owner: typing here'),context);
 const ask=()=>context.PosnicPro.sales.askSearchQuantity({name:'Tea'},'tea');
 ask();assert.equal(options,undefined);assert.equal(added.pop().item_quantity,1);
 item.available_quantity=1;ask();assert.equal(added.length,0);assert.equal(alerts.length,1);
 item.available_quantity=5;alerts.length=0;
 context.PosnicPro.local={get:()=>JSON.stringify({sales_ask_quantity:true})};
 ask();assert.equal(options.input,'text');await assert.rejects(options.inputValidator('0'));await options.inputValidator('2');
 resolve('2');await new Promise(setImmediate);assert.equal(added[0].item_quantity,2);assert.equal(added[0].selling_price,50);assert.ok(focused);
 ask();resolve({value:'5'});await new Promise(setImmediate);assert.equal(added.length,1);assert.equal(alerts.length,1);
 ask();resolve({dismiss:'cancel'});await new Promise(setImmediate);assert.equal(added.length,1);
});

test('a parked-sale shortage refreshes only the active product page without losing category or scroll', () => {
 const requests=[];
 let visible=true, cleared=0;
 const shelf={
  find(selector) {
   assert.equal(selector,'#item-lists');
   return {data:key=>key==='tilePage'?{categoryId:'bread',offset:96}:null};
  },
  is:selector=>selector===':visible' && visible,
  scrollTop:()=>210
 };
 const sales={itemCache:{clear(){cleared++;}}};
 const context={PosnicPro:{sales},$:selector=>{assert.equal(selector,'#sales_new_productList');return shelf;}};
 vm.runInNewContext(section('PosnicPro.sales.itemsMenu = {','    onlineProductList: function')+'};',context);
 sales.itemsMenu.onlineProductList=(...args)=>requests.push(args);
 sales.itemsMenu.refreshStock();
 assert.deepEqual(requests,[['bread',96,210]]);
 visible=false;
 sales.itemsMenu.refreshStock();
 assert.equal(requests.length,1);
 assert.equal(cleared,2);
});
