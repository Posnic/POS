const test=require('node:test');
const assert=require('node:assert/strict');
const {create,invoicePointer}=require('../frontend/static/script/js/modules/js/order-journal');
function setup(){
 const data=new Map();let scope={server:'https://shop/api',branch:'branch-1',user:'staff-1'};
 const storage={get length(){return data.size;},key:i=>[...data.keys()][i],getItem:k=>data.get(k)||null,setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)};
 return {storage,data,scope,open:()=>create(storage,()=>scope)};
}
const payload=()=>({idempotencyKey:'request-1',items:[{id:'dish',quantity:2,note:'no salt'}],sales_total:200});
test('reload recovers the exact order without approval credentials',()=>{
 const a=setup();a.open().save({...payload(),approval_token:'secret',approval_tokens:['secret2']});
 const [entry]=a.open().pending();assert.deepEqual(entry.payload,payload());assert.equal(entry.id,'request-1');
});
test('pending records are isolated by server, branch and staff',()=>{
 const a=setup();a.open().save(payload());
 for(const field of ['server','branch','user']){const old=a.scope[field];a.scope[field]='other';assert.deepEqual(a.open().pending(),[]);a.scope[field]=old;}
 assert.equal(a.open().pending().length,1);
});
test('same request can renew approval but cannot change items or amounts',()=>{
 const a=setup();const journal=a.open();journal.save(payload());
 assert.equal(journal.save({...payload(),approval_token:'renewed'}).id,'request-1');
 assert.throws(()=>journal.save({...payload(),sales_total:201}),/previous submission/);
 assert.throws(()=>journal.save({...payload(),items:[{id:'dish',quantity:3}]}),/previous submission/);
 assert.deepEqual(journal.pending()[0].payload,payload());
});
test('storage failure prevents journaling and does not invent success',()=>{
 const a=setup();a.storage.setItem=()=>{throw new Error('full');};
 assert.throws(()=>a.open().save(payload()),/full/);assert.equal(a.data.size,0);
});
test('only confirmed success clears the pending order',()=>{
 const a=setup();const journal=a.open();const entry=journal.save(payload());
 assert.throws(()=>journal.confirm(entry,{type:'error'}));assert.equal(journal.pending().length,1);
 journal.confirm(entry,{type:'success',data:{_id:'sale-1'}});assert.equal(journal.pending().length,0);
});

test('only an explicit matching no-write rejection releases an uncertain submission',()=>{
 const a=setup();const journal=a.open();const entry=journal.save(payload());
 for(const response of [undefined,{type:'error'},{type:'error',data:{submission_outcome:'not_saved',request_id:'other'}}]){
  assert.equal(journal.reject(entry,response),false);assert.equal(journal.pending().length,1);
 }
 assert.equal(journal.reject(entry,{type:'error',message:'Tender mismatch',data:{submission_outcome:'not_saved',request_id:entry.id}}),true);
 assert.equal(journal.pending().length,0);assert.equal(a.data.size,1);
 assert.equal(JSON.parse([...a.data.values()][0]).state,'rejected');
 journal.save({...payload(),idempotencyKey:'corrected-request',sales_total:201});
 assert.equal(journal.pending().length,1);
});

test('account switch cannot reject another user submission',()=>{
 const a=setup();const journal=a.open();const entry=journal.save(payload());a.scope.user='other';
 assert.throws(()=>journal.reject(entry,{type:'error',data:{submission_outcome:'not_saved',request_id:entry.id}}));
 a.scope.user='staff-1';assert.equal(journal.pending().length,1);
});
test('account switch cannot acknowledge another user order',()=>{
 const a=setup();const journal=a.open();const entry=journal.save(payload());a.scope.user='staff-2';
 assert.throws(()=>journal.confirm(entry,{type:'success',data:{_id:'sale-1'}}));
 a.scope.user='staff-1';assert.equal(journal.pending().length,1);
});
test('failed removal retains a confirmed marker rather than an unsent order',()=>{
 const a=setup();const journal=a.open();const entry=journal.save(payload());a.storage.removeItem=()=>{throw new Error('blocked');};
 journal.confirm(entry,{type:'success',data:{_id:'sale-1'}});assert.equal(a.data.size,1);assert.equal(journal.pending().length,0);
 assert.equal(journal.save(payload()).state,'confirmed');
});

test('desktop submission stores before posting and acknowledges only success',()=>{
 const fs=require('node:fs');const source=fs.readFileSync('frontend/static/script/js/modules/js/sales.js','utf8');
 const start=source.indexOf('            var savedSubmission;');
 const part=source.slice(start,source.indexOf("url: 'setting/salesSmsReceipt'",start));
 assert.ok(part.indexOf('submissionJournal().save(JSON.parse(params.data))') < part.indexOf('PosnicPro.post(params'));
 assert.ok(part.indexOf("if (response.type === 'success')") < part.indexOf('submissionJournal().confirm(savedSubmission, response)'));
 const map=JSON.parse(fs.readFileSync('frontend/pages_css_js_map.json','utf8'));
 assert.ok(JSON.stringify(map).includes('modules/js/order-journal.js'));
});

test('journal validation messages use the supplied translator',()=>{
 const a=setup();const journal=create(a.storage,()=>a.scope,(key)=>'translated:'+key);
 assert.throws(()=>journal.save({}),/translated:lang_submission_id_required/);
});

test('a recovered counter receipt is a one-use tab shortcut without payment or customer data',()=>{
 const a=setup(),tab=setup().storage,j=a.open();
 const entry=j.save({...payload(),register_id:'shift',counter_money:{currency:'INR',digits:2}});
 const data={_id:'1234567890abcdef12345678',sale_number:'T-10',customer:'Private',payments:[200]};
 j.confirm(entry,{type:'success',data});
 j.rememberReceipt(tab,entry,data);
 const stored=JSON.parse(tab.getItem(tab.key(0)));
 assert.deepEqual(Object.keys(stored).sort(),['at','id','number','owner','shift']);
 assert.equal(a.storage.length,0);
 assert.deepEqual(a.open().takeReceipt(tab,'shift'),{_id:data._id,sales_id:'T-10'});
 assert.equal(a.open().takeReceipt(tab,'shift'),undefined);
});
test('recovered receipt shortcuts expire and cannot cross server, branch, staff or register',()=>{
 for(const field of ['server','branch','user','shift','expired','future','id','number']){
  const a=setup(),tab=setup().storage,j=a.open();
  const entry=j.save({...payload(),register_id:'shift',counter_money:{currency:'INR',digits:2}});
  const data={_id:'1234567890abcdef12345678',sale_number:'T-10'};
  j.confirm(entry,{type:'success',data});
  j.rememberReceipt(tab,entry,data);
  const key=tab.key(0),raw=JSON.parse(tab.getItem(key));
  if(field in a.scope)a.scope[field]='other';
  if(field==='expired')raw.at-=61000;
  if(field==='future')raw.at+=60000;
  if(field==='id')raw.id='invalid';
  if(field==='number')raw.number='';
  tab.setItem(key,JSON.stringify(raw));
  assert.equal(j.takeReceipt(tab,field==='shift'?'other':'shift'),undefined,field);
  assert.equal(tab.length,0);
 }
});

test('unpaid, credit, table, zero and non-counter orders cannot replace a tab shortcut',()=>{
 for(const variant of [{hold:true},{counter_credit:true},{table_number:'T1'},{sales_total:0},{counter_money:null}]){
  const a=setup(),tab=setup().storage,j=a.open();
  const item={...payload(),counter_money:{currency:'INR',digits:2},...variant};
  const entry=variant.hold?j.saveHold(item):j.save(item);
  const data={_id:'1234567890abcdef12345678',sale_number:'T-10'};
  j.confirm(entry,{type:'success',data});
  tab.setItem('posnic.recovered-receipt.v1','old');
  j.rememberReceipt(tab,entry,data);
  assert.equal(tab.length,0);
 }
});


test('invoice status references work in both layouts without exposing or overwriting a pending tender',()=>{
 const {storage,data,open}=setup();
 const scope=JSON.stringify(['https://example.invalid/','b','u','invoice']);
 const first={key:'counter-12-13-14-15',session:'till',amount:75,reference:'not for disk'};
 const second={key:'bbab8919-032e-45da-bfd5-de6cc706a07c',session:'till'};
 const journal=invoicePointer(storage,scope);
 journal.save(first);
 assert.deepEqual(JSON.parse([...data.values()][0]),{request_id:first.key,register_id:'till'});
 assert.deepEqual(open().pending(),[]);
 assert.equal(invoicePointer(storage,scope+'-other').read(),null);
 assert.throws(()=>journal.save(second));
 assert.equal(journal.read().request_id,first.key);
 journal.clear(first);
 journal.save(second);
 journal.clear(first);
 journal.clear({...second,session:'unrelated'});
 assert.deepEqual(invoicePointer(storage,scope).read(),{request_id:second.key,register_id:'till'});
 journal.clear(second);
 assert.equal(data.size,0);
 for(const attempt of [{key:'',session:''},{key:'customer name',session:'1'},{key:first.key,session:42}]){
  assert.throws(()=>journal.save(attempt));
  assert.equal(data.size,0);
 }
});
