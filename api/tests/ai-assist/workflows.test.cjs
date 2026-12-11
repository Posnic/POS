'use strict';
const {test,before,after,beforeEach}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const express=require('express'),jwt=require('jsonwebtoken'),mongoose=require('mongoose');
const {MongoMemoryServer}=require('mongodb-memory-server');
const {ObjectId}=require('mongodb');
const license=new ObjectId(),branch=new ObjectId(),otherBranch=new ObjectId();
let owner,cashier;
const secret=crypto.randomBytes(32).toString('hex'),nativeFetch=global.fetch;
let mongo,server,db,url,cloud,token,staffToken,subscriptionState;
const scope={license,branch_id:branch};
const assistant='/api/ask-posnic/';

before(async()=>{
  const binary=path.resolve(__dirname,'../../../mongodb/bin/mongod.exe');
  mongo=await MongoMemoryServer.create(fs.existsSync(binary)?{binary:{systemBinary:binary}}:{});
  Object.assign(process.env,{NODE_ENV:'test',MONGODB_URI:mongo.getUri('assist_workflows'),JWT_SECRET:secret,SESSION_SECRET:secret,
    ASK_POSNIC_BILLING_TOKEN:'fixture',AI_ASSIST_WEBSITE_ORIGIN:'https://assist.invalid',POSNIC_MANAGED_AI_PROVIDER:'off',ASK_POSNIC_BILLING_URL:''});
  await mongoose.connect(process.env.MONGODB_URI);db=mongoose.connection.db;
  const Base=require('../../src/models/base.model');Base.mongoClient=mongoose.connection.getClient();Base.database=db;
  await db.collection('branches').insertOne({_id:branch,license,branch_name:'Test outlet',currency:'INR'});
  global.fetch=async (target,options)=>{
    const u=new URL(target);
    assert.equal(u.origin,'https://assist.invalid');
    if(u.pathname.endsWith('/knowledge') && JSON.parse(options.body).question==='What is a winter catalogue?')
      return Response.json({faq:{title:'What is a winter catalogue?',answer:'A winter catalogue contains the seasonal items for the outlet.',revision:3}});
    if(u.pathname.endsWith('/access'))return Response.json({cloud,voice:false,state:subscriptionState});
    if(u.pathname.endsWith('/archive')||u.pathname.endsWith('/archive/rating'))return new Response(null,{status:204});
    throw Error('Unexpected outbound request: '+u.pathname);
  };
  const app=express();app.use(express.json({limit:'2mb'}));app.use(require('../../src/db/request-db').attachDb);
  app.use(assistant,require('../../src/routes/ask-posnic.routes'));
  app.use('/api/sales',require('../../src/routes/sales.routes'));
  app.use('/api/items',require('../../src/routes/items.routes'));
  app.use('/api/quotes',require('../../src/routes/quotes.routes'));
  server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  url='http://127.0.0.1:'+server.address().port;
});
after(async()=>{
  if(server){server.closeAllConnections();await new Promise(r=>server.close(r));}
  global.fetch=nativeFetch;await mongoose.disconnect();await mongo?.stop();
});
beforeEach(async()=>{
  cloud=true;subscriptionState='community';
  owner=new ObjectId();cashier=new ObjectId();
  await db.collection('users').insertMany([[owner,'admin',true],[cashier,'cashier',false]].map(([id,role,write])=>({
    _id:id,license,role,usertype:role,username:role,isActive:true,status:'active',branch_access:[{branch_id:branch}],
    access:{item:{read:true,write},setting:{read:true,write},sales:{read:true,write}}
  })));
  token=jwt.sign({id:String(owner)},secret,{expiresIn:'1h'});
  staffToken=jwt.sign({id:String(cashier)},secret,{expiresIn:'1h'});
  for(const name of ['items','assist_access','sales','assist_file_reviews'])await db.collection(name).deleteMany({});
});
async function call(route,{method='GET',body,bearer=token,status=200}={}){
  const endpoint=new URL(route,url);
  assert.equal(endpoint.origin,url,'Test requests must stay on the isolated loopback server');
  const response=await nativeFetch(endpoint,{method,redirect:'error',headers:{authorization:'Bearer '+bearer,'x-branch-id':String(branch),'content-type':'application/json'},body:body&&JSON.stringify(body)});
  const json=await response.json();assert.equal(response.status,status,JSON.stringify(json));return json.data;
}
const post=(route,body={},opts={})=>call(assistant+route,{method:'POST',body,...opts});
const ask=question=>post('ask',{question});
test('feature setup follows the previous topic and checks current outlet settings',async()=>{
  const first=await ask('Is Mobile POS enabled?');
  assert.equal(first.mode,'feature_guide');
  const reply=await post('ask',{question:'How do I enable it?',conversation_id:first.conversation_id});
  assert.equal(reply.feature,'mobile');
  assert.match(reply.answer,/Settings → Mobile POS/);
  assert.equal((await ask('How do I enable it?')).feature,undefined);
});
test('turning off AI Assist blocks the outlet including legacy switch values',async t=>{
  const features=db.collection('branch_features');
  const {insertedId}=await features.insertOne({...scope,module_ai_assist_enable:false});
  t.after(()=>features.deleteOne({_id:insertedId}));
  for(const value of [false,'false',0,'0']){
    await features.updateOne({_id:insertedId},{$set:{module_ai_assist_enable:value}});
    await call(assistant+'access',{status:403});
    await post('ask',{question:'Add Diet Coke Rs70'},{status:403});
  }
  await features.updateOne({_id:insertedId},{$set:{module_ai_assist_enable:true}});
  assert.equal((await call(assistant+'access')).cloud,true);
});
test('reopen a Community chat with its instructions and current permissions',async()=>{
  cloud=false;
  const reply=await ask('How do I import items?');
  const path=assistant+'history/'+reply.conversation_id;
  const saved=await call(path);
  assert.equal(saved._id,reply.conversation_id);
  assert.equal(saved.messages.at(-1).payload.answer,reply.answer);
  await call(path,{bearer:staffToken,status:404});
  await call(assistant+'history/invalid',{status:400});
  await db.collection('ask_posnic_conversations').updateOne({_id:new ObjectId(reply.conversation_id)},
    {$push:{messages:{at:new Date(),role:'assistant',payload:{intent:'guided_help',refresh:true,page:'onlineorders',answer:'Private order total'}}}});
  assert.equal((await call(path)).messages.at(-1).payload.intent,'restricted');
  const continued=await post('ask',{question:'How do I make a sale?',conversation_id:reply.conversation_id});
  assert.equal(continued.conversation_id,reply.conversation_id);
  assert.equal((await call(path)).messages.at(-1).payload.answer,continued.answer);
});
test('past question search uses literal text, pagination and the current operator and outlet',async()=>{
  const local={license:String(license),branch_id:String(branch),user_id:String(owner)};
  const messages=[{at:new Date(),role:'user',payload:{question:'Inventory review'}},{at:new Date(),role:'user',payload:{question:'Import A+B [CSV]?'}}];
  const chats=db.collection('ask_posnic_conversations');
  await chats.insertMany([...Array.from({length:23},()=>({...local,messages})),
    {...local,user_id:String(cashier),messages},{...local,branch_id:String(otherBranch),messages},
    {...local,messages:[{role:'assistant',payload:{answer:'A+B [CSV]?'}}]}]);
  const url=assistant+'history/manage?q='+encodeURIComponent('a+b [csv]?');
  const first=await call(url),second=await call(url+'&before='+first.next);
  assert.equal(first.chats.length,20);assert.equal(second.chats.length,3);assert.equal(second.next,null);
  assert.equal(new Set(first.chats.concat(second.chats).map(c=>c.id)).size,23);
  assert.equal((await call(url,{bearer:staffToken})).chats.length,1);
  await call(assistant+'history/manage?q='+'x'.repeat(121),{status:400});
});
test('reopened Cloud offers follow the current subscription and preserve the original answer',async()=>{
  cloud=false;
  const reply=await ask('Add Diet Coke Rs70');
  const path=assistant+'history/'+reply.conversation_id;
  assert.equal((await call(path)).messages.at(-1).payload.cloud_offer,'signup');
  subscriptionState='expired';
  const expired=(await call(path)).messages.at(-1).payload;
  assert.equal(expired.cloud_offer,'renew');
  assert.equal(expired.answer,reply.answer);
  cloud=true;
  assert.equal((await call(path)).messages.at(-1).payload.cloud_offer,undefined);
});
test('removing a local chat only affects that operator and leaves feedback evidence intact',async()=>{
  cloud=false;
  const reply=await ask('How do I make a sale?');
  await post('exchanges/'+reply.exchange_id+'/rating',{rating:'helpful'});
  const route=assistant+'history/'+reply.conversation_id;
  await call(route,{method:'DELETE',bearer:staffToken});
  assert.equal((await call(route))._id,reply.conversation_id);
  const retained=await ask('How do I import items?');
  await call(route,{method:'DELETE'});
  await call(route,{method:'DELETE'});
  await call(route,{status:404});
  assert.equal((await call(assistant+'history/'+retained.conversation_id))._id,retained.conversation_id);
  const feedback=await db.collection('ai_assist_feedback_receipts').findOne({_id:reply.exchange_id});
  assert.equal(feedback.vote.rating,'helpful');
});
test('Community receives the published FAQ answer inside chat', async()=>{
  cloud=false;
  const response=await ask('What is a winter catalogue?');
  assert.equal(response.answer,'A winter catalogue contains the seasonal items for the outlet.');
  assert.equal(response.mode,'exact_faq');
  assert.equal(response.citations[0].revision,3);
});
test('Community feedback belongs to the operator and preserves the original vote on retry',async()=>{
  cloud=false;
  const reply=await ask('How do I import items?');
  assert.ok(reply.exchange_id);
  const route='exchanges/'+reply.exchange_id+'/rating';
  const vote={rating:'not_helpful',reason:'incomplete',note:'Missing a step'};
  await post(route,vote,{bearer:staffToken,status:404});
  await post(route,{rating:'invalid'},{status:400});
  assert.equal((await post(route,vote)).rating,'not_helpful');
  const receipts=db.collection('ai_assist_feedback_receipts');
  const initial=await receipts.findOne({_id:reply.exchange_id});
  assert.ok(initial.votedAt instanceof Date);
  assert.equal((await post(route,{rating:'helpful'})).rating,'not_helpful');
  const receipt=await receipts.findOne({_id:reply.exchange_id});
  assert.deepEqual(receipt.vote,vote);
  assert.equal(+receipt.votedAt,+initial.votedAt);
});
test('reviewed response cases match their expected workflow and answer',async t=>{
  const cases=[{prompt:'Help me update bulk prices',intent:'guided_help',expected:'itemid and selling_price'},
    {prompt:'Add Diet Coke Rs70',intent:'catalog_review',expected:'Diet Coke',edition:'Cloud',expectedOffer:'none'},
    ...[['Community','signup'],['Expired','renew']].map(([edition,expectedOffer])=>({
      prompt:'Print receipt BETA-1042',intent:'receipt_help',expected:'active Posnic Cloud',edition,expectedOffer
    })),
    {prompt:'How do I make a sale?',intent:'help',expected:'KOT',shopMode:'Restaurant',edition:'Community',expectedOffer:'none'}];
  if(process.env.ASSIST_EVAL_CASES){
    const reviewed=JSON.parse(fs.readFileSync(process.env.ASSIST_EVAL_CASES,'utf8'));
    assert.ok(Array.isArray(reviewed)&&reviewed.length,'Export must contain reviewed cases');
    for(const row of reviewed)cases.push(row);
  }
  const fixture=await db.collection('users').findOne({_id:owner});
  let bearer;
  for(const [index,row] of cases.entries()){
    if(index%25===0){
      const actor=new ObjectId();
      await db.collection('users').insertOne({...fixture,_id:actor,username:'evaluation-'+index});
      bearer=jwt.sign({id:String(actor)},secret,{expiresIn:'1h'});
    }
    await t.test('Case '+(index+1)+' · '+String(row?.prompt||'Missing question').slice(0,100),async()=>{
      for(const field of ['intent','expected','prompt'])assert.ok(typeof row?.[field]==='string'&&row[field].trim(),'Invalid '+field);
      assert.ok(row.edition===undefined||['Cloud','Community','Expired'].includes(row.edition),'Invalid replay edition');
      assert.ok(row.shopMode===undefined||['Retail','Restaurant'].includes(row.shopMode),'Invalid shop mode');
      cloud=(row.edition||'Cloud')==='Cloud';
      subscriptionState=row.edition==='Expired'?'expired':'community';
      let feature;
      if(row.shopMode==='Restaurant')feature=await db.collection('branch_features').insertOne({...scope,table_options:true});
      let answer;
      try{answer=await post('ask',{question:row.prompt},{bearer});}
      finally{if(feature)await db.collection('branch_features').deleteOne({_id:feature.insertedId});}
      assert.equal(answer.intent,row.intent,'Unexpected intent');
      if(row.expectedCheckout!==undefined){
        assert.ok(['cash','kitchen','none'].includes(row.expectedCheckout),'Invalid checkout expectation');
        const checkout=[answer.cash_review&&'cash',answer.kitchen_review&&'kitchen'].filter(Boolean).join('+')||'none';
        assert.equal(checkout,row.expectedCheckout,'Unexpected checkout review');
      }
      if(row.expectedOffer!==undefined)assert.equal(answer.cloud_offer||'none',row.expectedOffer,'Unexpected Cloud offer');
      assert.ok(answer.answer.toLowerCase().includes(row.expected.toLowerCase()),'Expected phrase: '+row.expected+'\nReceived: '+answer.answer);
    });
  }
});
test('sales instructions explain checkout directly in both editions without preparing a transaction',async()=>{
  for(const edition of [false,true]){
    cloud=edition;
    for(const prompt of ['how to add sales', 'How do I record a cash sale?', 'How can I sell Coke 300 ml for cash?', 'How should we ring up two teas?']){
      const reply=await ask(prompt);
      assert.match(reply.answer,/scan the barcode/i);
      assert.match(reply.answer,/amount received/i);
      assert.match(reply.answer,/print the receipt/i);
      assert.equal(reply.answer.includes('Mobile POS'),!edition);
      if(!edition)assert.match(reply.answer,/Sell 2 x Tea.*voice enabled.*order PDF.*quotation for checkout\.$/);
      assert.deepEqual(reply.guides,[]);
      assert.equal(reply.sale_review,undefined);
    }
  }
  assert.equal(await db.collection('sales').countDocuments(scope),0);
});
const setMode=mode=>call(assistant+'access',{method:'PUT',body:{mode}});
const upload=(csv,opts={})=>post('files/preview',{extension:'csv',data:Buffer.from(csv).toString('base64')},opts);
const confirm=(id,opts={})=>post('files/'+id+'/confirm',{},opts);
async function item(sku,extra={}){
  const result=await db.collection('items').insertOne({...scope,name:'Drink '+sku,itemid:sku,selling_price:50,
    mrp_price:100,company_price:25,available_quantity:10,track_inventory:true,tax:0,...extra});
  return result.insertedId;
}
test('photo review checks the current outlet, permissions and item before appending once',async t=>{
  const {PNG}=require('pngjs');
  const data=PNG.sync.write(new PNG({width:2,height:2})).toString('base64');
  const cover={name:'existing.png',cover:'yes'};
  const id=await item('COLA',{multi_image:[cover]});
  const other=await item('COLA',{branch_id:otherBranch});
  const preview=()=>post('files/preview',{extension:'png',data,target:'COLA'});
  const gallery=async id=>(await db.collection('items').findOne({_id:id})).multi_image;
  const previous=process.env.ASSIST_BETA_MEDIA_DIR;
  const directory=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'assist-gallery-'));
  process.env.ASSIST_BETA_MEDIA_DIR=directory;
  t.after(()=>{
    if(previous===undefined)delete process.env.ASSIST_BETA_MEDIA_DIR;
    else process.env.ASSIST_BETA_MEDIA_DIR=previous;
    fs.rmSync(directory,{recursive:true,force:true});
  });
  t.mock.method(require('../../src/services/item.service').prototype,'uploadFileToS3',async()=>null);
  const stale=await preview();
  await db.collection('items').updateOne({_id:id},{$set:{name:'Renamed cola'}});
  await confirm(stale.review,{status:400});
  const fresh=await preview();
  assert.match(fresh.answer,/Renamed cola/);
  await setMode('read');await confirm(fresh.review,{status:403});await setMode('ask');
  cloud=false;await confirm(fresh.review,{status:403});cloud=true;
  assert.deepEqual(await gallery(id),[cover]);
  await confirm(fresh.review);
  await confirm(fresh.review);
  const images=await gallery(id);
  assert.equal(images.length,2);
  assert.deepEqual(images[0],cover);
  assert.equal(images[1].cover,'no');
  assert.equal(PNG.sync.read(fs.readFileSync(path.join(directory,images[1].name))).width,2);
  assert.equal(await gallery(other),undefined);
});
test('customer commands review the name and phone and save once through customer service',async()=>{
  const review=await ask('add customer 2025550146 Maya Rao');
  assert.match(review.answer,/Maya Rao with phone 2025550146/);
  const customers=db.collection('customers');
  assert.equal(await customers.countDocuments({license,phone:'2025550146'}),0);
  const saved=await post('reviews/'+review.proposal+'/confirm');
  assert.equal((await post('reviews/'+review.proposal+'/confirm')).customerId,saved.customerId);
  const row=await customers.findOne({_id:new ObjectId(saved.customerId),license,branch_id:branch});
  assert.equal(row.name,'Maya Rao');assert.equal(row.phone,'2025550146');
  const duplicate=await ask('Please create a new customer named Maya Rao with phone 2025550146');
  await post('reviews/'+duplicate.proposal+'/confirm',{},{status:400});
  assert.equal(await customers.countDocuments({license,phone:'2025550146'}),1);
  const missing=await ask('add customer Maya');
  assert.equal(missing.proposal,undefined);assert.match(missing.answer,/phone number.*Maya/);
  const resumed=await post('ask',{question:'2025550109',conversation_id:missing.conversation_id});
  assert.match(resumed.answer,/Maya with phone 2025550109/);assert.ok(resumed.proposal);
  cloud=false;
  assert.equal((await ask('add customer Maya 2025550146')).cloud_offer,'signup');
});
test('discount command asks for scope and carries its percentage into the selected workflow',async()=>{
  for(const [choice,page] of [['This sale only','sales/new'],['Reusable coupon','settings/marketingmodule']]){
    const review=await ask('apply 10% discount to all');
    assert.equal(review.discount_choices,true);assert.equal(review.discount_rate,10);assert.equal(review.page,undefined);
    const next=await post('ask',{question:choice,conversation_id:review.conversation_id});
    assert.match(next.answer,/10/);assert.equal(next.page,page);
  }
  const included=await item('discount-normal'),changed=await item('discount-changed');
  const fixed=await item('discount-fixed',{discount_amount:8}),other=await item('discount-other',{branch_id:otherBranch});
  const review=await ask('add 10% discount to all items');
  assert.equal(review.page,'items');assert.ok(review.proposal);
  assert.match(review.answer,/10% default discount on 2 active items/);
  const records=db.collection('items');
  assert.equal((await records.findOne({_id:included})).discount_percentage,undefined);
  await records.updateOne({_id:changed},{$set:{discount_amount:3}});
  const route='reviews/'+review.proposal+'/confirm';
  const saved=await post(route);assert.match(saved.answer,/Applied 10% to 1 items.*Skipped 1/);
  assert.equal((await post(route)).answer,saved.answer);
  assert.equal((await records.findOne({_id:included})).discount_percentage,10);
  assert.equal((await records.findOne({_id:fixed})).discount_amount,8);
  assert.equal((await records.findOne({_id:other})).discount_percentage,undefined);
  assert.match((await ask('apply 101% discount to all items')).answer,/at most 100/);
  cloud=false;assert.equal((await ask('add 10% discount to all items')).cloud_offer,'signup');
});
test('an unfamiliar question runs the model-selected read tool against the real outlet dataset',async(t)=>{
  const ai=require('../../src/services/ai.service');
  t.mock.method(ai,'ask',async()=>({status:true,data:{text:JSON.stringify({report:'average',period:'this week'})}}));
  await db.collection('sales').insertOne({...scope,sale_process:'Add',date:new Date(Date.now()-1000),items_total:82});
  const result=await ask('Which figure represents a typical checkout this week?');
  assert.equal(result.interpreted_by,'model');assert.equal(result.intent,'sales_averages');
  assert.match(result.answer,/82.00/);
});
test('customer revenue resolves a name, aggregates scoped receipts, and keeps the customer on period follow-up',async()=>{
  const id=new ObjectId(),sale={...scope,sale_process:'Add',date:new Date(Date.now()-2000)};
  await db.collection('customers').insertOne({...scope,_id:id,name:'Maya'});
  await db.collection('sales').insertMany([{...sale,customer_id:id,items_total:20},{...sale,customer_id:String(id),items_total:30},{...sale,customer_id:new ObjectId(),items_total:800},{...sale,customer_id:id,branch_id:otherBranch,items_total:999}]);
  const report=await ask('How much revenue did Maya bring in this week?');
  assert.equal(report.intent,'customer_revenue');assert.match(report.answer,/Maya.*50.00 across 2 bills/);
  const prior=await post('ask',{question:'What about yesterday?',conversation_id:report.conversation_id});
  assert.match(prior.answer,/Maya.*0.00 across 0 bills/);
});
test('unmatched operational questions do not become a shop total or a manual excerpt',async()=>{
  for(const question of ['Which sales include a red gift card and a refunded item?', 'remove 15 percent from the supplier balance']){
    const reply=await ask(question);assert.equal(reply.intent,'clarification');
    assert.doesNotMatch(reply.answer,/Sales for today|Relevant passages/);
  }
  const summary=await ask('Show total sales today');assert.equal(summary.intent,'sales');
});
test('inclusive item creation keeps the final price and waits for an outlet tax',async()=>{
  await db.collection('grouptax').insertOne({...scope,name:'Pilot GST',rate:5});
  const start=await ask('add new item coke 45rs including tax');
  assert.equal(start.proposal,undefined);assert.match(start.answer,/coke at INR 45 including tax.*Which configured tax/i);
  const next=await post('ask',{question:'5%',conversation_id:start.conversation_id});
  assert.match(next.answer,/including Pilot GST/);assert.ok(next.proposal);
  const saved=await post('reviews/'+next.proposal+'/confirm');
  const row=await db.collection('items').findOne({_id:new ObjectId(saved.itemId),...scope});
  assert.equal(row.selling_price,45);assert.equal(row.tax,5);assert.equal(row.tax_type,'inclusive');
});
test('create item and confirm twice, then read the saved SKU and price',async()=>{
  const review=await ask('Add Diet Coke Rs70');
  const saved=await post('reviews/'+review.proposal+'/confirm');
  const repeat=await post('reviews/'+review.proposal+'/confirm');
  assert.equal(repeat.itemId,saved.itemId);
  const record=await call(assistant+'catalog/'+saved.itemId);
  assert.equal(record.name,'Diet Coke');assert.equal(record.selling_price,70);
  const reviews=db.collection('assist_proposals');
  const priorReviews=await reviews.countDocuments();
  const existing=await ask('Add diet coke Rs70');
  assert.equal(existing.intent,'catalog_existing');
  assert.equal(existing.itemId,saved.itemId);
  assert.match(existing.answer,/Diet Coke already exists.*INR 70/);
  assert.equal(existing.proposal,undefined);
  const changed=await ask('Add Diet Coke Rs75');
  assert.equal(changed.itemId,saved.itemId);
  assert.match(changed.answer,/Edit Diet Coke to INR 75/);
  assert.equal((await call(assistant+'catalog/'+saved.itemId)).selling_price,70);
  assert.equal(await reviews.countDocuments(),priorReviews);
  assert.equal(await db.collection('items').countDocuments(scope),1);
  const path=assistant+'catalog/'+saved.itemId;
  await db.collection('users').updateOne({_id:cashier},{$set:{'access.item.read':false}});
  await call(path,{bearer:staffToken,status:403});
  cloud=false;await call(path,{status:403});cloud=true;
  await db.collection('items').updateOne({_id:new ObjectId(saved.itemId)},{$set:{branch_id:otherBranch}});
  await call(path,{status:400});
  await db.collection('items').updateOne({_id:new ObjectId(saved.itemId)},{$set:{branch_id:branch,is_deleted:true}});
  await call(path,{status:400});
  await post('ask',{question:'Edit Diet Coke to Rs75'},{status:400});
});
test('adding a name already in the inactive catalog explains its status',async()=>{
  const id=await item('ARCHIVED-COLA',{name:'Diet Coke',selling_price:65,item_status:'inactive'});
  const result=await ask('Add Diet Coke Rs70');
  assert.equal(result.itemId,String(id));
  assert.match(result.answer,/outside the active catalog/);
  assert.doesNotMatch(result.answer,/To change it/);
  assert.equal(result.proposal,undefined);
  assert.equal(await db.collection('items').countDocuments(scope),1);
});
test('a spoken cart instruction never creates a catalogue entry in automatic mode',async()=>{
  await setMode('auto');
  for(const question of ['Could you add Diet Coke to my cart for 70 rupees?',
    'Please add a sale for Diet Coke at Rs70']){
    const result=await ask(question);
    assert.notEqual(result.intent,'catalog_created');
    assert.notEqual(result.intent,'catalog_review');
  }
  assert.equal(await db.collection('items').countDocuments(scope),0);
});
test('a reviewed item created by another cashier opens the existing item at its actual price',async()=>{
  const review=await ask('Could you please add an item called Diet Coke for 75 rupees?');
  assert.match(review.answer,/Create Diet Coke at INR 75 /);
  const created=await item('DC-1',{name:'Diet Coke',selling_price:70});
  const route='reviews/'+review.proposal+'/confirm';
  const result=await post(route);
  assert.equal(result.intent,'catalog_existing');
  assert.equal(result.itemId,String(created));
  assert.match(result.answer,/INR 70.*Edit Diet Coke to INR 75/);
  assert.deepEqual(await post(route),result);
  assert.equal((await call(assistant+'catalog/'+result.itemId)).selling_price,70);
  assert.equal(await db.collection('items').countDocuments(scope),1);
  const chat=await call(assistant+'history/'+review.conversation_id);
  assert.equal(chat.messages.filter(message=>message.payload?.intent==='catalog_existing').length,1);
  await db.collection('users').updateOne({_id:owner},{$set:{'access.item.read':false}});
  await post(route,{},{status:403});
});
test('simultaneous catalog approvals for the same outlet and name create one item',async()=>{
  const first=await ask('Add Diet Coke Rs70');
  const second=await ask('Add diet coke Rs75');
  const results=await Promise.all([first,second].map(({proposal})=>nativeFetch(url+assistant+'reviews/'+proposal+'/confirm',{
    method:'POST',headers:{authorization:'Bearer '+token,'x-branch-id':String(branch),'content-type':'application/json'},body:'{}'
  })));
  const successful=await Promise.all(results.filter(r=>r.ok).map(r=>r.json()));
  assert.equal(successful.filter(r=>r.data.intent==='catalog_saved').length,1);
  assert.ok(results.every(response=>[200,409].includes(response.status)));
  assert.equal(await db.collection('items').countDocuments(scope),1);
  const existing=await ask('Add DIET COKE Rs70');
  assert.equal(existing.intent,'catalog_existing');
  assert.ok(existing.itemId);
});
test('single-item price edits use the exact active SKU and check price limits again at confirmation',async()=>{
  const id=await item('0007',{name:'Diet Coke'});
  const other=await item('7',{name:'Diet Coke'});
  await item('0007',{name:'Diet Coke',branch_id:otherBranch});
  await item('0007',{name:'Retired Coke',del_status:'1'});
  await post('ask',{question:'Edit Diet Coke to Rs75'},{status:400});
  const review=await ask('Edit SKU 0007 to Rs75');
  assert.match(review.answer,/Diet Coke \(SKU 0007\) from INR 50 to INR 75/);
  assert.equal((await post('reviews/'+review.proposal+'/confirm')).itemId,String(id));
  await post('reviews/'+review.proposal+'/confirm');
  const history=()=>call('/api/items/priceHistory/'+id);
  const [change]=await history();
  assert.deepEqual([change.item_id,change.branch_id,change.changed_by_id,change.changed_by,change.field,change.old_value,change.new_value],
    [String(id),String(branch),String(owner),'admin','selling_price',50,75]);
  assert.equal((await history()).length,1);
  const conversation=()=>call(assistant+'history/'+review.conversation_id);
  assert.equal((await conversation()).messages.at(-1).payload.itemId,String(id));
  await db.collection('users').updateOne({_id:owner},{$set:{'access.item.read':false}});
  const restricted=(await conversation()).messages.filter(row=>row.role==='assistant');
  assert.ok(restricted.length>=2);
  assert.ok(restricted.every(row=>row.payload.intent==='restricted' && !row.payload.itemId));
  await db.collection('users').updateOne({_id:owner},{$set:{'access.item.read':true}});
  const items=db.collection('items');
  assert.equal((await items.findOne({_id:other})).selling_price,50);
  assert.equal((await items.findOne({_id:id})).selling_price,75);
  await post('ask',{question:'Edit SKU 0007 to Rs101'},{status:400});
  await post('ask',{question:'Edit SKU 0007 to Rs24'},{status:400});
  const pending=await ask('Edit SKU 0007 to Rs90');
  await items.updateOne({_id:id},{$set:{mrp_price:85}});
  await post('reviews/'+pending.proposal+'/confirm',{},{status:400});
  const renamed=await ask('Change SKU 0007 price to Rs80');
  await items.updateOne({_id:id},{$set:{name:'Replacement bottle'}});
  await post('reviews/'+renamed.proposal+'/confirm',{},{status:400});
  assert.equal((await items.findOne({_id:id})).selling_price,75);
  assert.equal((await history()).length,1);
});
test('a saved price remains confirmed when item history storage fails',async t=>{
  const id=await item('HIST');
  const review=await ask('Edit SKU HIST to Rs75');
  const repo=require('../../src/repositories/item.repository');
  const log=t.mock.method(repo.prototype,'logItemChanges',async()=>{throw Error('fixture history failure');});
  const saved=await post('reviews/'+review.proposal+'/confirm');
  assert.match(saved.answer,/price was saved.*history entry could not be recorded/);
  assert.equal((await post('reviews/'+review.proposal+'/confirm')).answer,saved.answer);
  assert.equal(log.mock.callCount(),1);
  assert.equal((await db.collection('items').findOne({_id:id})).selling_price,75);
  const audit=await db.collection('ask_posnic_audit').findOne({event:'assist_action_completed','detail.proposal':review.proposal});
  assert.equal(audit.user_id,String(owner));
  assert.deepEqual([audit.detail.previous_price,audit.detail.selling_price,audit.detail.history_missing],[50,75,true]);
});
test('catalog prices follow outlet currency from chat through confirmation',async t=>{
  const changeCurrency=currency=>db.collection('branches').updateOne({_id:branch},{$set:{currency}});
  t.after(()=>changeCurrency('INR'));
  await changeCurrency('US Dollar / USD or $');
  const review=await ask('Please add Diet Coke for $1.50');
  assert.match(review.answer,/Diet Coke at USD 1.5/);
  await changeCurrency('CAD');
  await post('reviews/'+review.proposal+'/confirm',{},{status:400});
  assert.equal(await db.collection('items').countDocuments(scope),0);
  await post('ask',{question:'Add Diet Coke for USD 1.50'},{status:400});
  const fresh=await ask('Add Diet Coke for 1.50 CAD');
  const saved=await post('reviews/'+fresh.proposal+'/confirm');
  assert.equal((await call(assistant+'catalog/'+saved.itemId)).selling_price,1.5);
  const update=await ask('Change Diet Coke price to $2.25');
  assert.match(update.answer,/from CAD 1.5 to CAD 2.25/);
  await post('reviews/'+update.proposal+'/confirm');
  assert.equal((await call(assistant+'catalog/'+saved.itemId)).selling_price,2.25);
});
test('sales chat creates a quotation; native checkout records a cash payment, stock movement and idempotent retry',async()=>{
  const id=await item('COLA');
  const proposal=await ask('Create sale for 2 x Drink COLA');
  assert.ok(proposal.sale_review);
  const draft=await post('actions/confirm',{token:proposal.sale_review});
  const quoteId=draft.output.quotation.id;
  const quote=await call('/api/quotes/'+quoteId);
  assert.equal(await db.collection('sales').countDocuments(scope),0);
  const payload={billing_transaction_id:crypto.randomUUID(),source_quote_id:quoteId,payment_mode:'Cash',sales_total:quote.total,
    customer_id:String(new ObjectId()),customer_name:'Walk-In-Customer',items:quote.items.map(line=>({
      item_id:String(line.item_id),item_name:line.item_name,item_quantity:line.qty,item_price_total:line.unit_price
    }))};
  for(let i=0;i<2;i++){
    const resp=await nativeFetch(url+'/api/sales',{method:'POST',headers:{authorization:'Bearer '+token,'x-branch-id':String(branch),'content-type':'application/json'},body:JSON.stringify(payload)});
    const json=await resp.json();assert.ok(resp.ok,JSON.stringify(json));
  }
  const sales=await db.collection('sales').find(scope).toArray();assert.equal(sales.length,1);
  assert.equal(sales[0].payment_mode,'Cash');assert.equal(sales[0].payment_status,'Paid');
  assert.equal(sales[0].sales_total,100);assert.equal(sales[0].payment_pending,0);
  assert.equal((await db.collection('items').findOne({_id:id})).available_quantity,8);
  await call('/api/quotes/'+quoteId+'/transition',{method:'POST',body:{action:'convert',sale_id:String(sales[0]._id)}});
  assert.equal((await call('/api/quotes/'+quoteId)).status,'converted');
});
test('settings review checks access at execution and saves the reply language',async()=>{
  await post('ask',{question:'Change response language to Tamil'},{bearer:staffToken,status:403});
  const proposal=await ask('Change response language to Tamil');assert.equal(proposal.setting_review.route,'response-language');
  const patch=opts=>call(assistant+proposal.setting_review.route,{method:'PATCH',body:proposal.setting_review.payload,...opts});
  await setMode('read');await patch({status:403});await setMode('ask');await patch({bearer:staffToken,status:403});await patch({});
  assert.equal((await db.collection('ask_posnic_preferences').findOne({license:String(license)})).response_language,'ta');
});
test('receipt footer reviews preserve literal wording and check the outlet permission again on save',async()=>{
  const footer='Ask about bulk prices and CSV imports';
  const question='Set the receipt footer to '+footer;
  const route=assistant+'receipt-footer';
  const clarify=await ask('Please update our receipt footer');
  assert.match(clarify.answer,/What should appear/);
  assert.equal(clarify.setting_review,undefined);
  const followup=await post('ask',{question:'“'+footer+'”',conversation_id:clarify.conversation_id});
  assert.deepEqual(followup.setting_review,{route:'receipt-footer',payload:{footer}});
  assert.equal((await ask('“'+footer+'”')).setting_review,undefined);
  assert.deepEqual((await ask('Footer: '+footer)).setting_review,followup.setting_review);
  await post('ask',{question},{bearer:staffToken,status:403});
  await post('ask',{question:'Set receipt footer to <b>invalid</b>'},{status:400});
  const review=await ask(question);
  assert.deepEqual(review.setting_review,{route:'receipt-footer',payload:{footer}});
  assert.notEqual((await db.collection('branches').findOne({_id:branch})).footer_print,footer);
  await setMode('read');
  await post('ask',{question:'Change receipt footer'},{status:403});
  await call(route,{method:'PATCH',body:{footer},status:403});
  await setMode('ask');
  await call(route,{method:'PATCH',body:{footer},bearer:staffToken,status:403});
  await call(route,{method:'PATCH',body:{footer}});
  assert.equal((await db.collection('branches').findOne({_id:branch})).footer_print,footer);
  const prefs=db.collection('ask_posnic_preferences');
  await prefs.updateOne({license:String(license)},{$set:{store_conversations:false}},{upsert:true});
  try{
    assert.doesNotMatch((await ask('Change receipt footer')).answer,/double quotes/);
    assert.deepEqual((await ask('Footer: Come again!')).setting_review.payload,{footer:'Come again!'});
  }finally{await prefs.updateOne({license:String(license)},{$set:{store_conversations:true}});}
  cloud=false;const offer=await ask(question);assert.equal(offer.cloud_offer,'signup');assert.equal(offer.setting_review,undefined);
  await call(route,{method:'PATCH',body:{footer:'Changed'},status:403});
  assert.equal((await db.collection('branches').findOne({_id:branch})).footer_print,footer);
});
test('Community gets import instructions and guide links, and cannot upload files',async()=>{
  cloud=false;const reply=await ask('How do I import items?');
  assert.match(reply.answer,/Items/);assert.ok(reply.guides.some(g=>g.url.includes('/items/import-export/')));
  assert.equal(reply.tool,undefined);await upload('itemid,selling_price\nA,20',{status:403});
});
test('scanned order questions explain document review and preserve edition limits',async()=>{
  const question='How do I turn a scanned order into a sale or purchase?';
  const salesBefore=await db.collection('sales').countDocuments(scope);
  const reply=await ask(question);
  assert.match(reply.answer,/Cash sale.*Purchase order.*Scan locally.*unit cost.*Use text without AI/s);
  cloud=false;
  const manual=await ask(question);
  assert.equal(manual.cloud_offer,'signup');
  assert.equal(manual.tool,undefined);
  assert.match(manual.answer,/New Sale.*Purchase Orders.*Cloud/s);
  assert.equal(await db.collection('sales').countDocuments(scope),salesBefore);
});
test('mobile guidance matches CSV review controls, support and edition offers',async()=>{
  const mobile=question=>post('ask',{question,client:{surface:'mobile'}});
  assert.match((await mobile('How do I import items from Excel?')).answer,/UTF-8 CSV.*Review item import/);
  const workbook=question=>post('ask',{question,client:{surface:'mobile',local_xlsx:true}});
  assert.match((await workbook('How do I import items from Excel?')).answer,/CSV or XLSX.*Review item import.*one worksheet/);
  assert.match((await workbook('Help me update bulk prices from Excel')).answer,/CSV or XLSX.*Review SKU and selling price.*Save/);
  assert.match((await mobile('Help me update bulk prices')).answer,/Review SKU and selling price/);
  assert.match((await mobile('Upload a file')).answer,/Attach file.*Choose a photo/);
  const pdf=await mobile('Create a purchase order from a PDF');
  assert.match(pdf.answer,/web or desktop.*Purchase order/);assert.equal(pdf.tool,undefined);
  const installed=question=>post('ask',{question,client:{surface:'mobile',local_pdf:true}});
  assert.match((await installed('Read a PDF')).answer,/Attach file.*12 pages.*Review cash sale/);
  assert.match((await mobile('Contact support')).answer,/Open AI Assist settings, choose Contact support/);
  cloud=false;const help=await mobile('How do I import items?');
  assert.match(help.answer,/Download CSV Sample/);assert.equal(help.tool,undefined);assert.equal(help.cloud_offer,'signup');
  const locked=await mobile('Create a purchase order from a PDF');
  assert.equal(locked.tool,undefined);assert.equal(locked.cloud_offer,'signup');
  assert.equal((await installed('Read a PDF')).cloud_offer,'signup');
  subscriptionState='expired';assert.equal((await mobile('How do I import items?')).cloud_offer,'renew');
});
test('catalog CSV import validates then creates and re-imports an existing item',async()=>{
  const file=fs.readFileSync(path.resolve(__dirname,'../../../frontend/static/Import_sample_files/items.csv'),'utf8');
  const review=await upload(file);assert.equal(review.kind,'import');assert.equal(await db.collection('items').countDocuments(scope),0);
  await confirm(review.review);const count=await db.collection('items').countDocuments(scope);assert.ok(count>=1);
  const repeat=await upload(file);assert.match(repeat.answer,new RegExp('update '+count+' existing'));
  await confirm(repeat.review);assert.equal(await db.collection('items').countDocuments(scope),count);
  const stale=await upload(file);
  const changed=await db.collection('items').findOne(scope);
  await db.collection('items').updateOne({_id:changed._id},{$set:{available_quantity:Number(changed.available_quantity)+1}});
  await confirm(stale.review,{status:400});
  assert.equal((await db.collection('items').findOne({_id:changed._id})).available_quantity,Number(changed.available_quantity)+1);

});
test('price CSV preserves SKU leading zeros, stock, cost, identifiers and outlet isolation',async()=>{
  const first=await item('001'),second=await item('002'),other=await item('001',{branch_id:otherBranch});
  const how=await ask('Help me update bulk prices');assert.equal(how.priceTemplate,true);
  const r=await upload('\uFEFFitemid,selling_price\r\n"001",65.50\r\n002,75\r\n');assert.equal(r.kind,'prices');
  await setMode('read');await confirm(r.review,{status:403});await setMode('auto');
  await confirm(r.review,{bearer:staffToken,status:403});cloud=false;await confirm(r.review,{status:403});cloud=true;
  assert.match((await confirm(r.review)).answer,/updated: 2/);await confirm(r.review);
  const find=_id=>db.collection('items').findOne({_id});
  assert.equal((await find(first)).selling_price,65.5);assert.equal((await find(second)).selling_price,75);assert.equal((await find(other)).selling_price,50);
  assert.equal((await find(first)).available_quantity,10);assert.equal((await find(first)).company_price,25);
  assert.equal(await db.collection('price_history').countDocuments({item_id:{$in:[first,second]},process:'Bulk'}),2);
});
test('invalid prices, duplicate SKUs, unknown items and stale reviews produce no bulk writes',async()=>{
  const id=await item('A');await item('B');
  const invalid=await nativeFetch(url+assistant+'files/preview',{method:'POST',headers:{authorization:'Bearer '+token,'x-branch-id':String(branch),'content-type':'application/json'},
    body:JSON.stringify({extension:'csv',data:Buffer.from('itemid,selling_price\nA,70\nB,-5\nA,80').toString('base64')})});
  assert.equal(invalid.status,400);
  const {message}=await invalid.json();
  assert.match(message,/Rows 2 and 4 repeat SKU A/);
  assert.match(message,/Row 3 needs a non-negative price/);
  assert.equal(await db.collection('assist_file_reviews').countDocuments({}),0);
  for(const rows of ['A,abc','A,-1','A,12.345','A,0','A,101','A,70\nA,80','A,70\nmissing,75']){
    await upload('itemid,selling_price\n'+rows,{status:400});
  }
  const r=await upload('itemid,selling_price\nA,70\nB,80');
  await db.collection('items').updateOne({...scope,itemid:'B'},{$set:{selling_price:79}});
  const tryStale=async()=>{
    const response=await nativeFetch(url+assistant+'files/'+r.review+'/confirm',{method:'POST',
      headers:{authorization:'Bearer '+token,'x-branch-id':String(branch)}});
    assert.equal(response.status,400);
    return (await response.json()).message;
  };
  const stale=await tryStale();
  assert.match(stale,/Row 3 · SKU B selling price changed from 50 to 79/);
  assert.match(stale,/No prices were updated/);
  await db.collection('items').updateOne({...scope,itemid:'B'},{$set:{selling_price:50}});
  assert.equal(await tryStale(),stale);
  assert.equal((await db.collection('items').findOne({_id:id})).selling_price,50);
  const fresh=await upload('itemid,selling_price\nA,70\nB,80');
  assert.match((await confirm(fresh.review)).answer,/updated: 2/);
});

test('one price preview identifies catalog conflicts by original worksheet row',async()=>{
  await item('HIGH');await item('LOW');await item('DUP');await item('DUP');await item('OK');
  const csv='itemid,selling_price\nHIGH,105\nUNKNOWN,50\nLOW,20\nDUP,75\nOK,60';
  const res=await nativeFetch(url+assistant+'files/preview',{method:'POST',
    headers:{authorization:'Bearer '+token,'x-branch-id':String(branch),'content-type':'application/json'},
    body:JSON.stringify({extension:'csv',data:Buffer.from(csv).toString('base64'),rowNumbers:[4,8,15,16,23]})});
  assert.equal(res.status,400);
  const {message}=await res.json();
  assert.match(message,/Row 4 · SKU HIGH selling price exceeds MRP \(100\)/);
  assert.match(message,/Row 8 · SKU UNKNOWN was not found at this outlet/);
  assert.match(message,/Row 15 · SKU LOW selling price is below cost \(25\)/);
  assert.match(message,/Row 16 · SKU DUP matches multiple active items/);
  assert.equal(await db.collection('assist_file_reviews').countDocuments({}),0);
  assert.equal(await db.collection('items').countDocuments({...scope,selling_price:50}),5);
});

test('malformed catalog files report row errors before any product is created',async()=>{
  const template=fs.readFileSync(path.resolve(__dirname,'../../../frontend/static/Import_sample_files/items.csv'),'utf8');
  await upload(template.replace(/"exclusive"/,'"unknown"'),{status:400});
  await upload('name,unexpected\nTea,70',{status:400});
  await upload('itemid,selling_price\n'+Array.from({length:501},(_,i)=>i+',50').join('\n'),{status:400});
  assert.equal(await db.collection('items').countDocuments(scope),0);
});

test('Excel price sheets reject formulas and accept explicit text SKUs',async()=>{
  await item('003');
  const book=new (require('exceljs').Workbook)(), sheet=book.addWorksheet('Prices');
  sheet.addRow(['itemid','selling_price']);sheet.addRow(['003',{formula:'30+30',result:60}]);
  const excel=async opts=>post('files/preview',{extension:'xlsx',data:Buffer.from(await book.xlsx.writeBuffer()).toString('base64')},opts);
  await excel({status:400});sheet.getCell('B2').value=60;
  const review=await excel({});assert.equal(review.kind,'prices');await confirm(review.review);
  assert.equal((await db.collection('items').findOne({...scope,itemid:'003'})).selling_price,60);
});

test('an expired or different operator review cannot be applied',async()=>{
  await item('A');const review=await upload('itemid,selling_price\nA,77');
  const id=new ObjectId(review.review);
  await db.collection('assist_file_reviews').updateOne({_id:id},{$set:{session:'another-session'}});
  await confirm(review.review,{status:400});
  const fresh=await upload('itemid,selling_price\nA,88');
  await db.collection('assist_file_reviews').updateOne({_id:new ObjectId(fresh.review)},{$set:{expires:new Date(0)}});
  await confirm(fresh.review,{status:400});
  assert.equal((await db.collection('items').findOne({...scope,itemid:'A'})).selling_price,50);
});

test('Community sale requests offer signup, expired shops get renewal, unverified shops get neither',async()=>{
  cloud=false;
  for(const [state,offer] of [['community','signup'],['expired','renew'],['unknown',undefined]]){
    subscriptionState=state;
    const reply=await ask('Can you do one sale for Coke 300 ml?');
    assert.equal(reply.cloud_offer,offer);assert.equal(reply.sale_review,undefined);
    const itemReply=await ask('Add Diet Coke Rs70');
    assert.equal(itemReply.cloud_offer,offer);assert.equal(itemReply.proposal,undefined);
    const report=await ask('What was the highest sale today?');
    assert.equal(report.cloud_offer,offer);
    assert.match(report.answer,/Sales History.*Filter/);
    assert.equal(report.receipt_context,undefined);
    const orders=await ask('Check pending orders');
    assert.equal(orders.cloud_offer,offer);
    assert.match(orders.answer,/Open Online orders/);
    assert.equal(orders.refresh,undefined);
    for (const question of ['What was my profit today?', 'Prepare a stock count']) {
      const gated=await ask(question);
      assert.equal(gated.intent,'help');
      assert.equal(gated.cloud_offer,offer);
      assert.equal(gated.action,undefined);
      assert.equal(gated.metrics,undefined);
      assert.match(gated.answer,state==='unknown'?/connection/i:state==='expired'?/renew/i:/try Cloud/i);
    }
    assert.equal(await db.collection('items').countDocuments(scope),0);
    assert.equal((await ask('How do I make a sale?')).cloud_offer,undefined);
  }
  assert.equal(await db.collection('sales').countDocuments(scope),0);
});

test('approval modes gate writes and only auto-create an authorized single item',async()=>{
  const actor=new ObjectId();
  await db.collection('users').insertOne({...await db.collection('users').findOne({_id:owner}),_id:actor,username:'approval-test'});
  const bearer=jwt.sign({id:String(actor)},secret,{expiresIn:'1h'});
  const mode=value=>call(assistant+'access',{method:'PUT',body:{mode:value},bearer});
  const prompt=question=>post('ask',{question},{bearer});
  assert.equal((await call(assistant+'access',{bearer})).mode,'ask');
  await mode('read');
  await post('ask',{question:'Add Diet Coke Rs70'},{status:403,bearer});
  await mode('auto');
  const saved=await prompt('Add Diet Coke Rs70');assert.ok(saved.itemId);assert.equal(saved.proposal,undefined);
  const record=await call(assistant+'catalog/'+saved.itemId,{bearer});assert.equal(record.selling_price,70);
  assert.ok((await prompt('Edit Diet Coke to Rs75')).proposal);
  assert.equal((await call(assistant+'catalog/'+saved.itemId,{bearer})).selling_price,70);
  assert.ok((await prompt('Add tax GST at 5%')).proposal);
  await call(assistant+'access',{method:'PUT',body:{mode:'auto'},bearer:staffToken});
  await post('ask',{question:'Add Orange Coke Rs70'},{bearer:staffToken,status:403});
});

test('concurrent tax reviews with different casing save one rate at the selected outlet',async()=>{
  const a=await ask('Add tax Counter GST at 5%');
  const b=await ask('Add tax Counter Gst at 8%');
  const replies=await Promise.all([a,b].map(({proposal})=>nativeFetch(url+assistant+'reviews/'+proposal+'/confirm',{
    method:'POST',headers:{authorization:'Bearer '+token,'x-branch-id':String(branch),'content-type':'application/json'},body:'{}'
  })));
  assert.equal(replies.filter(response=>response.ok).length,1);
  assert.ok(replies.every(response=>[200,400,409].includes(response.status)));
  const rates=await db.collection('grouptax').find({...scope,name:/^counter gst$/i}).toArray();
  assert.equal(rates.length,1);
  assert.ok([5,8].includes(rates[0].rate));
  await post('ask',{question:'Add tax COUNTER GST at 9%'},{status:400});
});
test('tax review records one complete rate at the selected outlet and checks permission at confirmation',async()=>{
  const taxes=db.collection('grouptax');
  await db.collection('users').updateOne({_id:owner},{$set:{branch_access:[{branch_id:otherBranch},{branch_id:branch}]}});
  const proposal=await ask('Add tax Local GST at 7.5%');
  assert.match(proposal.answer,/Local GST tax at 7.5% in Test outlet/);
  const filter={license,name:'Local GST'};
  assert.equal(await taxes.countDocuments(filter),0);
  const confirmTax=()=>post('reviews/'+proposal.proposal+'/confirm',{});
  await db.collection('users').updateOne({_id:owner},{$set:{'access.setting.write':false}});
  await post('reviews/'+proposal.proposal+'/confirm',{},{status:403});
  assert.equal(await taxes.countDocuments(filter),0);
  await db.collection('users').updateOne({_id:owner},{$set:{'access.setting.write':true}});
  const saved=await confirmTax();assert.match(saved.answer,/Local GST tax created at 7.5% in Test outlet/);
  assert.deepEqual(await confirmTax(),saved);
  await post('ask',{question:'Please create a Local GST tax rate at 7.5 percent'},{status:400});
  assert.equal(await taxes.countDocuments(filter),1);
  const result=await taxes.findOne(filter);
  assert.equal(String(result.branch_id),String(branch));
  assert.equal(String(result.created_by_id),String(owner));
  assert.equal(saved.taxId,String(result._id));
  const path=assistant+'tax-rates/'+saved.taxId;
  assert.equal((await call(path)).rate,7.5);
  await db.collection('users').updateOne({_id:owner},{$set:{'access.setting.read':false}});
  await call(path,{status:403});
  await db.collection('users').updateOne({_id:owner},{$set:{'access.setting.read':true}});
  cloud=false;
  await call(path,{status:403});
  cloud=true;
  await taxes.updateOne(filter,{$set:{branch_id:otherBranch}});
  await call(path,{status:404});
  assert.equal(result.rate,7.5);
  assert.deepEqual(result.tax_fields,[{tax_id:result._id,tax_name:'Local GST',tax_value:7.5}]);
});

test('Community operators can follow the English tax setup guide',async()=>{
  await db.collection('ask_posnic_preferences').updateOne({license:String(license)},{$set:{response_language:'en'}},{upsert:true});
  cloud=false;
  const help=await ask('How do I add a tax rate?');
  assert.match(help.answer,/Tax Rates.*New.*Value.*Save/s);
  assert.equal(help.proposal,undefined);
});

test('checkout help follows a saved language and recognizes Tamil in automatic mode',async()=>{
  const preferences=db.collection('ask_posnic_preferences');
  await preferences.updateOne({license:String(license)},{$set:{response_language:'auto'}},{upsert:true});
  assert.match((await ask('விற்பனை செய்வது எப்படி?')).answer,/பார்கோடு|பார்கோடை/);
  await preferences.updateOne({license:String(license)},{$set:{response_language:'es'}});
  assert.match((await ask('How do I make a sale?')).answer,/Escanee el código/);
});
test('mixed-language mobile checkout questions use outlet-specific instructions without writing a bill',async t=>{
  const preferences=db.collection('ask_posnic_preferences');
  const previous=await preferences.findOne({license:String(license)});
  await preferences.updateOne({license:String(license)},{$set:{response_language:'auto'}},{upsert:true});
  t.after(()=>preferences.updateOne({license:String(license)},previous?.response_language?
    {$set:{response_language:previous.response_language}}:{$unset:{response_language:''}}));
  const prompts=[
    ['sale எப்படி செய்வது?','பார்கோடை','மேசை'],
    ['sale कैसे बनाएं?','बारकोड','टेबल'],
    ['bill ఎలా చేయాలి?','బార్‌కోడ్','టేబుల్'],
    ['sale എങ്ങനെ ചെയ്യാം?','ബാർകോഡ്','മേശ'],
    ['bill ಹೇಗೆ ಮಾಡಬೇಕು?','ಬಾರ್‌ಕೋಡ್','ಟೇಬಲ್'],
  ];
  cloud=false;
  const mobile=question=>post('ask',{question,client:{surface:'mobile'}});
  for(const [question,retail] of prompts){
    const reply=await mobile(question);
    assert.ok(reply.answer.includes(retail),question);
    assert.match(reply.answer,/Cloud/);
    assert.equal(reply.cash_review,undefined);
  }
  const handset=(locale,question='How do I make a sale?')=>post('ask',{question,client:{surface:'mobile',locale}});
  assert.match((await handset('ta-IN')).answer,/பார்கோடை.*பணம் பெறு.*முடிந்தது · பெற்ற பணம்/s);
  assert.match((await handset('ja-JP')).answer,/On Sell.*tap Charge.*Exact amount.*Done · Cash received/s);
  assert.match((await handset('ta','sale कैसे बनाएं?')).answer,/बारकोड.*பணம் பெறு.*முடிந்தது · பெற்ற பணம்/s);
  const feature=await db.collection('branch_features').insertOne({...scope,table_options:'enable'});
  t.after(()=>db.collection('branch_features').deleteOne({_id:feature.insertedId}));
  assert.match((await handset('ta-IN')).answer,/மேசை/);
  await preferences.updateOne({license:String(license)},{$set:{response_language:'en'}});
  assert.match((await handset('ta-IN')).answer,/table/i);
  await preferences.updateOne({license:String(license)},{$set:{response_language:'auto'}});
  for(const [question,,restaurant] of prompts){
    const reply=await mobile(question);
    assert.ok(reply.answer.includes(restaurant),question);
    assert.match(reply.answer,/KOT.*Take Payment/);
    assert.match(reply.answer,/Send 2 Cola to table B3/);
    assert.equal(reply.cash_review,undefined);
  }
  const {salesLanguage}=require('../../src/services/ai-assist-languages');
  assert.equal(salesLanguage('sales report எப்படி உருவாக்குவது?'),undefined);
  assert.equal(salesLanguage('sale return कैसे करें?'),undefined);
  assert.equal(salesLanguage('sale बनाओ'),undefined);
  for(const question of ['बिक्री रद्द कैसे करें?', 'बिक्री की रिपोर्ट कैसे बनाएं?', 'விற்பனை அறிக்கையை எப்படி உருவாக்குவது?', 'பில்லை எப்படி ரத்து செய்வது?']){
    assert.equal(salesLanguage(question),undefined,question);
    const response=await mobile(question);
    assert.match(response.answer,/Sales History/);
    assert.match(response.answer,/रिपोर्ट|அறிக்கை/.test(question)?/Reports → Sales → Day-End/:/Sales Delete/);
    assert.doesNotMatch(response.answer,/பார்கோடை|बारकोड/);
    assert.equal(response.cash_review,undefined);
  }
  assert.equal(await db.collection('sales').countDocuments(scope),0);
});
test('saved receipt reprint questions give steps for the current device',async()=>{
  cloud=false;
  const question='How do I reprint the receipt for a sale from yesterday?';
  const desktop=await ask(question);
  assert.match(desktop.answer,/Sales History.*Share/);
  assert.equal(desktop.receipt_print,undefined);
  const mobile=await post('ask',{question,client:{surface:'mobile'}});
  assert.match(mobile.answer,/Receipts.*Allow another copy.*Print/);
  assert.equal(mobile.receipt_print,undefined);
});
test('local sell and add sale commands prepare priced quotations with inference off',async()=>{
  await item('LIME',{name:'Lime Soda'});
  const operator=new ObjectId();
  await db.collection('users').insertOne({...await db.collection('users').findOne({_id:owner}),_id:operator,username:'local-sale-test'});
  const bearer=jwt.sign({id:String(operator)},secret,{expiresIn:'1h'});
  for(const question of ['Sell 2 x LIME','Add a sale for 2 x Lime Soda']){
    const result=await post('ask',{question},{bearer});
    assert.ok(result.sale_review);assert.match(result.answer,/Total 100/);
  }
  assert.equal(await db.collection('sales').countDocuments(scope),0);
});

test('PDF purchase orders use reviewed cost, reject stale suppliers, enforce edition and preserve stock',async()=>{
  const id=await item('LIME',{supplier_name:'Local Drinks',supplier_id:new ObjectId()});
  const actor=new ObjectId();await db.collection('users').insertOne({...await db.collection('users').findOne({_id:owner}),_id:actor,username:'pdf-owner'});
  const bearer=jwt.sign({id:String(actor)},secret,{expiresIn:'1h'});
  const payload={type:'purchase_order',payload:{source:'pdf',lines_text:'2 x LIME @ 7.50'}};
  cloud=false;await post('actions/draft',payload,{bearer,status:403});cloud=true;
  await post('actions/draft',payload,{bearer:staffToken,status:403});
  await post('actions/draft',{...payload,payload:{source:'pdf',lines_text:'2 x LIME'}},{bearer,status:400});
  const stale=await post('actions/draft',payload,{bearer,status:201});
  const mobile={...payload,payload:{...payload.payload,source:'document'}};
  const mobileStale=await post('actions/draft',mobile,{bearer,status:201});
  await db.collection('items').updateOne({_id:id},{$set:{supplier_name:'Updated Drinks'}});
  await post('actions/confirm',{token:stale.token},{bearer,status:400});
  await post('actions/confirm',{token:mobileStale.token},{bearer,status:400});
  const draft=await post('actions/draft',mobile,{bearer,status:201});
  assert.equal(draft.payload.source,'document');
  const saved=await post('actions/confirm',{token:draft.token},{bearer});
  assert.equal(saved.output.purchase_orders.length,1);
  assert.equal(draft.payload.orders[0].items[0].unit_cost,7.5);
  assert.equal((await db.collection('items').findOne({_id:id})).available_quantity,10);
});
test('restaurant outlet sends sales help and orders to KOT and settles the existing ticket',async()=>{
  const feature=await db.collection('branch_features').insertOne({...scope,table_options:'enable'});
  const actor=new ObjectId();
  await db.collection('users').insertOne({...await db.collection('users').findOne({_id:owner}),_id:actor,username:'restaurant-test'});
  const bearer=jwt.sign({id:String(actor)},secret,{expiresIn:'1h'});
  try{
    for(const edition of [false,true]){
      cloud=edition;
      for(const question of ['How to add sales','How can I sell Coke 300 ml for cash?','How do I create an order?','Sell 2 x Cola','Open new sale','Turn PDF into sale']){
        const result=await post('ask',{question},{bearer});
        assert.match(result.answer,/KOT/);assert.match(result.answer,/Take Payment/);
        assert.equal(result.page,edition?'kot':undefined);assert.equal(result.sale_review,undefined);
      }
    }
    await post('actions/draft',{type:'sale_draft',payload:{lines_text:'2 x Cola'}},{bearer,status:400});
    assert.equal(await db.collection('sales').countDocuments(scope),0);
  }finally{await db.collection('branch_features').deleteOne({_id:feature.insertedId});}
});
test('French and Spanish Community checkout help follows the outlet workflow',async(t)=>{
  cloud=false;
  const preferences=db.collection('ask_posnic_preferences'),key={license:String(license)};
  const previous=await preferences.findOneAndUpdate(key,{$set:{response_language:'auto'}},{upsert:true});
  t.after(()=>preferences.updateOne(key,previous?.response_language?
    {$set:{response_language:previous.response_language}}:{$unset:{response_language:''}}));
  for(const [question,step,tip] of [
    ['Comment est-ce que je crée une vente en espèces ?',/Ouvrez Sales/,/Cloud AI Assist/],
    ['¿Cómo registro una venta en efectivo?',/Abra Sales/,/Cloud AI Assist/],
  ]){
    const result=await ask(question);
    assert.match(result.answer,step);assert.match(result.answer,tip);assert.equal(result.cash_review,undefined);
  }
  const feature=await db.collection('branch_features').insertOne({...scope,table_options:'enable'});
  t.after(()=>db.collection('branch_features').deleteOne({_id:feature.insertedId}));
  for(const [question,step] of [
    ['Comment envoyer une commande en cuisine ?',/Ouvrez KOT/],
    ['Comment encaisser une table ?',/Ouvrez KOT/],
    ['¿Cómo envío una comanda a cocina?',/Abra KOT/],
    ['¿Cómo cobro una mesa?',/Abra KOT/],
  ]){
    const result=await ask(question);
    assert.match(result.answer,step);assert.match(result.answer,/Take Payment/);
    assert.match(result.answer,/Cloud/);assert.equal(result.kitchen_review,undefined);
  }
  assert.equal(await db.collection('sales').countDocuments(scope),0);
});
test('restaurant floor and settlement handoff only expose authorized unpaid KOTs',async()=>{
  const feature=await db.collection('branch_features').insertOne({...scope,table_options:'enable'});
  try{
    const sales=db.collection('sales');
    const row={...scope,sale_process:'KOT',payment_status:'Unpaid',table_number:'5',dine_type:'Dine-in'};
    await sales.insertMany([{...row},{...row,table_number:5},{...row,dine_type:'Takeaway',table_number:''},
      {...row,payment_status:'Paid',table_number:'6'},{...row,branch_id:otherBranch,table_number:'7'},
      {...row,license:new ObjectId(),table_number:'8'}]);
    const status=await ask('Which tables have open KOTs?');
    assert.match(status.answer,/3 open kitchen tickets/);
    assert.match(status.answer,/Table 5 · 2/);
    assert.match(status.answer,/Takeaway · 1/);
    const waiting='Which table has waited longest?';
    assert.match((await ask(waiting)).answer,/no recorded start time/);
    const earliest=new Date(Date.now()-35*60000);
    await sales.updateMany({...scope,payment_status:'Unpaid',table_number:{$in:['5',5]}},{$set:{created_date:earliest}});
    await sales.insertMany([{...row,table_number:'1',created_date:new Date()},{...row,table_number:'2',created_date:earliest},
      {...row,table_number:'3'}, {...row,table_number:'4',payment_status:'Paid',created_date:new Date(0)}]);
    const oldest=await ask(waiting);
    assert.deepEqual(oldest.kot_lookup,{kind:'oldest'});
    assert.match(oldest.answer,/Table 2, Table 5 have the oldest recorded open kitchen ticket \(35 min\)/);
    assert.match(oldest.answer,/Some tables have no recorded start time/);
    assert.equal((await call(assistant+'history/'+oldest.conversation_id)).messages.at(-1).payload.kot_lookup.kind,'oldest');
    const table=await ask('Settle table 5');
    assert.equal(table.kot_table,'5');assert.match(table.answer,/Take Payment/);
    const spoken=await ask('Collect cash payment for table five');
    assert.equal(spoken.kot_table,'5');assert.deepEqual(spoken.kot_lookup,{kind:'table',table:'5'});
    assert.match(spoken.answer,/2 open KOTs for table 5.*Take Payment/);
    const configured=await db.collection('tableorder').insertOne({...scope,tableorder_value:'Five'});
    try{
      const empty=await ask('Settle table five');
      assert.match(empty.answer,/no open KOT for table Five/);
      assert.equal(empty.kot_table,undefined);
    }finally{await db.collection('tableorder').deleteOne({_id:configured.insertedId});}
    await sales.insertOne({...row,table_number:'B3'});
    assert.equal((await ask('Bill table b3')).kot_table,'B3');
    await sales.insertOne({...row,table_number:'Garden Orders'});
    assert.equal((await ask('Show table Garden Orders')).kot_table,'Garden Orders');
    assert.equal((await ask('Show table Garden Orders tickets')).kot_table,'Garden Orders');
    assert.equal((await ask('Receive payment for takeaway')).kot_table,'TA');
    assert.equal((await ask('Open takeaway')).kot_table,'TA');
    const missing=await ask('Settle table 6');assert.match(missing.answer,/no open KOT/);assert.equal(missing.kot_table,undefined);
    await db.collection('users').updateOne({_id:owner},{$set:{'access.sales.read':false}});
    await post('ask',{question:'Which tables have open KOTs?'},{status:403});
    assert.equal((await call(assistant+'history/'+status.conversation_id)).messages.at(-1).payload.intent,'restricted');
    cloud=false;const community=await ask('Settle table 5');
    assert.equal(community.cloud_offer,'signup');assert.equal(community.kot_table,undefined);
    assert.equal(await sales.countDocuments({payment_status:'Paid'}),2);
  }finally{await db.collection('branch_features').deleteOne({_id:feature.insertedId});}
});
test('feature guides read outlet switches, prerequisites and staff permissions without changing settings',async()=>{
  const actor=new ObjectId();
  await db.collection('users').insertOne({...await db.collection('users').findOne({_id:cashier}),_id:actor,username:'feature-test'});
  const bearer=jwt.sign({id:String(actor)},secret,{expiresIn:'1h'});
  const settings=db.collection('branch_features');
  const row=await settings.insertOne({...scope,table_options:false,module_captain_enable:false,module_mobile_pos_enable:true});
  try{
    cloud=false;
    const guide=question=>post('ask',{question},{bearer});
    for(const prompt of ['whare the features enabled for this shop?', 'Which switches are currently on?', 'List active modules here']){
      const result=await guide(prompt);
      assert.equal(result.mode,'feature_guide');assert.match(result.answer,/Mobile POS/);assert.match(result.answer,/Quick Sale/);
      assert.doesNotMatch(result.answer,/Captain App|Restaurant,|Weighing Scale/);
    }
    const first=await guide('Can my waiters take orders at the table on a phone?');
    assert.match(first.answer,/Captain App is off/);assert.match(first.answer,/Ask a settings administrator/);
    assert.match(first.answer,/turn on Restaurant and Captain App/);assert.match(first.answer,/send the KOT/);
    assert.equal((await settings.findOne({_id:row.insertedId})).module_captain_enable,false);
    await settings.updateOne({_id:row.insertedId},{$set:{table_options:true,module_captain_enable:true}});
    const again=await guide('How do we set up Captain App?');
    assert.match(again.answer,/Captain App is on/);assert.doesNotMatch(again.answer,/turn on/);
    assert.match((await guide('What features do we have?')).answer,/Mobile POS — on/);
    await settings.updateOne({_id:row.insertedId},{$unset:{module_mobile_pos_enable:1}});
    await db.collection('branches').updateOne({_id:branch},{$set:{'mobile_pos.enabled':true}});
    assert.match((await guide('How do we set up Mobile POS?')).answer,/Mobile POS is on/);
    assert.match((await guide('Is Mobile POS enabled at this outlet?')).answer,/Mobile POS is on/);
    assert.match((await guide('Is the Restaurant module currently on here?')).answer,/Restaurant is on/);
    await db.collection('branches').updateOne({_id:branch},{$set:{module_mobile_pos_enable:false}});
    assert.match((await guide('How do we set up Mobile POS?')).answer,/Mobile POS is off/);
    assert.match((await guide('Is Mobile POS enabled at this outlet?')).answer,/Mobile POS is off/);
  }finally{await settings.deleteOne({_id:row.insertedId});}
});
test('model feature matching accepts only known guides and never sends secret lookups',async()=>{
  const guides=require('../../src/services/ai-assist-feature-guides');
  const proposal=id=>async()=>({status:true,data:{text:JSON.stringify({id})}});
  assert.equal(await guides.identify('A waiter needs to send food orders from a phone',{},proposal('captain')),'captain');
  assert.equal(await guides.identify('Something unrelated',{},proposal('invented')),null);
  assert.equal(await guides.identify('Show my current password',{},()=>assert.fail()),null);
});
test('OCR sends only selected text to the model and honors action permissions',async t=>{
  const actor=new ObjectId();
  await db.collection('users').insertOne({...await db.collection('users').findOne({_id:owner}),_id:actor,username:'ocr-test'});
  const bearer=jwt.sign({id:String(actor)},secret,{expiresIn:'1h'});
  const ai=require('../../src/services/ai.service');
  const ask=t.mock.method(ai,'ask',async request=>{
    assert.equal(request.images,undefined);assert.equal(request.feature,'assist_ocr_text');
    assert.deepEqual(JSON.parse(request.prompt),{document_text:'2 LIME-300 45'});
    return {status:true,data:{text:JSON.stringify({rows:[{item:'LIME-300',qty:2,unit_cost:45}]})}};
  });
  const payload={type:'purchase_order',text:'2 LIME-300 45'};
  const submit=(body,status=200)=>post('actions/format-document-text',body,{bearer,status});
  cloud=false;await submit(payload,403);cloud=true;
  await submit({...payload,image:'/9j/2Q=='},400);
  await submit({...payload,text:'x'.repeat(6001)},400);
  assert.equal((await submit(payload)).lines,'2 x LIME-300 @ 45');
  assert.equal(ask.mock.callCount(),1);
});
test('largest bill uses the outlet clock, authorized outlet and numeric totals; ties require a receipt choice',async t=>{
  const {dateRange}=require('../../src/services/ask-posnic.service');
  const timezone='America/New_York';
  const branches=db.collection('branches');
  await branches.updateOne({_id:branch},{$set:{time_zone:timezone}});
  t.after(()=>branches.updateOne({_id:branch},{$unset:{time_zone:''}}));
  await db.collection('users').updateOne({_id:owner},{$set:{'settings.time_zone':'Asia/Kolkata'}});
  const {start_date,end_date}=dateRange('yesterday',timezone);
  const row={...scope,sale_process:'Add',date:start_date,items_total:'99.90'};
  const sales=db.collection('sales');
  const id=new ObjectId();
  await sales.insertMany([
    {...row,_id:id,sales_id:'MAX-001'}, {...row,sales_id:'SMALL',items_total:'9.99'},
    {...row,items_total:1100,branch_id:otherBranch}, {...row,items_total:1200,license:new ObjectId()},
    {...row,items_total:1300,sale_process:'KOT'}, {...row,items_total:1400,sale_process:'FullReturn'},
    {...row,items_total:1500,date:new Date(+start_date-1)}, {...row,items_total:1600,date:new Date(+end_date+1)},
    {...row,items_total:'unavailable'}, {...row,items_total:new Date()}, {...row,items_total:Infinity},
  ]);
  const question='Yesterday what was the maximum amount of sales?';
  const report=await ask(question);
  assert.equal(report.receipt_context,String(id));
  assert.match(report.answer,/INR 99\.90.*MAX-001/);
  assert.ok(report.answer.includes('Recorded at '+require('moment-timezone')(start_date).tz(timezone).format('YYYY-MM-DD HH:mm:ss Z')));
  assert.equal(report.scope.from,start_date.toISOString());
  assert.equal(report.scope.to,end_date.toISOString());
  assert.equal(report.scope.timezone,timezone);
  await sales.insertOne({...row,sales_id:'MAX-002',date:end_date,items_total:99.9});
  const tied=await ask(question);
  assert.match(tied.answer,/Two receipts.*MAX-002 and MAX-001/);
  assert.equal(tied.receipt_context,undefined);
  const chosen=await post('ask',{question:'Print the second one',conversation_id:tied.conversation_id});
  assert.equal(chosen.receipt_print?.id,String(id));
  assert.equal(chosen.receipt_print?.auto,false);
  await sales.insertMany([3,4].map(n=>({...row,sales_id:'MAX-00'+n,date:new Date(+start_date+n)})));
  const crowded=await ask(question);
  assert.match(crowded.answer,/At least three receipts.*MAX-002, MAX-004, MAX-003/);
  const third=await post('ask',{question:'Print the third one',conversation_id:crowded.conversation_id});
  assert.equal(third.receipt_print?.number,'MAX-003');
  await post('ask',{question},{bearer:staffToken,status:403});
  await db.collection('users').updateOne({_id:cashier},{$set:{'access.dashboard.financials':true,'access.sales.session_filter':true}});
  await post('ask',{question},{bearer:staffToken,status:403});
  await db.collection('user_sessions').insertOne({...scope,user_id:cashier,login_time:end_date,is_active:true,logout_time:null});
  const restricted=await post('ask',{question},{bearer:staffToken});
  assert.match(restricted.answer,/Receipt MAX-002/);assert.equal(restricted.scope.from,end_date.toISOString());
  const localStart=require('moment-timezone')(end_date).tz(timezone).format('YYYY-MM-DD HH:mm:ss Z');
  assert.ok(restricted.answer.includes('from your session start at '+localStart));
  assert.doesNotMatch(report.answer,/session start/);
  await sales.deleteMany(scope);
  assert.match((await ask(question)).answer,/No recorded bills/);
  const today=await sales.insertOne({...row,date:new Date(),items_total:null,total:28,sales_id:'TODAY'});
  await sales.insertOne({...row,date:new Date(Date.now()+60000),items_total:5000,sales_id:'FUTURE'});
  const todayReport=await ask('Today what is maximum amount sales?');
  assert.equal(todayReport.receipt_context,String(today.insertedId));
  assert.ok(Date.parse(todayReport.scope.to)<=Date.now());
  await branches.updateOne({_id:branch},{$set:{time_zone:'invalid'}});
  await post('ask',{question},{status:400});
});
test('the highest sales hour ranks amounts within an individual local hour, including the repeated DST hour',async t=>{
  const branches=db.collection('branches');
  await branches.updateOne({_id:branch},{$set:{time_zone:'America/New_York'}});
  t.after(()=>branches.updateOne({_id:branch},{$unset:{time_zone:''}}));
  const sales=db.collection('sales');
  const record=(at,value)=>({...scope,date:new Date(at),sales_total:value,sale_process:'Add'});
  await sales.insertMany([
    record('2026-11-01T05:10:00Z',10),record('2026-11-01T05:30:00Z',15),
    record('2026-11-01T06:10:00Z','40.50'),record('2026-11-02T06:00:00Z',25)
  ]);
  const question='Which hour had the highest sales from 2026-11-01 to 2026-11-02?';
  const report=await ask(question);
  assert.equal(report.intent,'peak_sales_hour');
  assert.match(report.answer,/2026-11-01 01:00 -0500.*1 bill.*40\.50/);
  assert.equal(report.receipt_context,undefined);
  await post('ask',{question},{bearer:staffToken,status:403});
  cloud=false;
  assert.equal((await ask(question)).cloud_offer,'signup');
});
test('weekly averages use sale and calendar-day denominators and retain the metric on follow-up',async()=>{
  const sale={...scope,date:new Date(Date.now()-2000),sale_process:'Add',payment_status:'Paid'};
  await db.collection('sales').insertMany([{...sale,items_total:100},{...sale,items_total:300},{...sale,branch_id:otherBranch,items_total:800}]);
  const weekly=await ask('average sales for this week');
  assert.equal(weekly.intent,'sales_averages');assert.equal(weekly.period,'week');
  assert.match(weekly.metrics[0].value,/200\.00$/);assert.equal(weekly.metrics[1].label,'Average per day');
  assert.match(weekly.answer,/2 sales and \d+ calendar day/);
  const lifetime=await post('ask',{question:'what about all time?',conversation_id:weekly.conversation_id});
  assert.equal(lifetime.metrics.length,2);assert.match(lifetime.answer,/since the first recorded sale/);
  const daily=await ask('average daily sales from 2020-01-01 to 2020-01-07');
  assert.equal(daily.intent,'daily_sales_average');assert.match(daily.answer,/0 sales and 7 calendar days/);
  const prior=await post('ask',{question:'what about last month?',conversation_id:weekly.conversation_id});
  assert.equal(prior.intent,'sales_averages');assert.match(prior.answer,/No sales were recorded/);
});
test('all-time sales include older receipts and keep outlet and session boundaries',async()=>{
  const sale={...scope,sale_process:'Add',payment_mode:'Cash',payment_status:'Paid'};
  await db.collection('sales').insertMany([
    {...sale,date:new Date('2018-04-01'),items_total:150},
    {...sale,date:new Date(),sales_total:'27.50'},
    {...sale,date:new Date('2019-04-01'),branch_id:otherBranch,total:999},
    {...sale,date:new Date('2090-04-01'),total:999},
  ]);
  const previous=await ask('All time total sales');
  for(const question of ['not today. all time sales total','what about all time?']){
    const reply=await post('ask',{question,conversation_id:previous.conversation_id});
    assert.equal(reply.period,'all_time');assert.equal(reply.scope.from,null);
    assert.match(reply.answer,/all time were .*177.50 across 2 bills/);
  }
  assert.equal(previous.period,'all_time');assert.match(previous.answer,/177.50 across 2 bills/);
  assert.equal(previous.sales_summary.bills,2);assert.equal(previous.sales_summary.outlet,'Test outlet');
  const today=await ask('i want today sales report');
  assert.ok(today.sales_summary,JSON.stringify(today));assert.equal(today.sales_summary.bills,1);assert.match(today.sales_summary.average,/27\.50$/);assert.equal(today.sales_summary.highest,today.sales_summary.amount);
  assert.match(today.sales_summary.day,/^\d{4}-\d{2}-\d{2}$/);assert.ok(today.sales_export);
  const corrected=await post('ask',{question:'not today, all time',conversation_id:today.conversation_id});
  assert.equal(corrected.period,'all_time');assert.equal(corrected.sales_summary.amount,previous.sales_summary.amount);
  await db.collection('users').updateOne({_id:owner},{$set:{'access.sales.session_filter':true}});
  await db.collection('user_sessions').insertOne({...scope,user_id:owner,is_active:true,logout_time:null,login_time:new Date('2025-01-01')});
  assert.match((await ask('all time sales total')).answer,/session start.*27.50 across 1 bill/);
});
test('cash receipt rankings exclude mixed tenders, unpaid orders and other outlets',async()=>{
  const sale={...scope,sale_process:'Add',date:new Date(),payment_mode:'Cash',payment_status:'Paid'};
  await db.collection('sales').insertMany([
    {...sale,sales_id:'CASH-80',items_total:80,multi_payment:[]},
    {...sale,sales_id:'CASH-90',items_total:90,multi_payment:{CASH:'90',Card:0}},
    {...sale,sales_id:'SPLIT',items_total:180,multi_payment:{Cash:90,Card:90}},
    {...sale,sales_id:'CARD',items_total:200,payment_mode:'Card'},
    {...sale,sales_id:'DUE',items_total:300,payment_status:'Unpaid'},
    {...sale,sales_id:'OTHER',items_total:400,branch_id:otherBranch},
  ]);
  const largest=await ask('What was the biggest cash sale today?');
  assert.match(largest.answer,/cash-only receipts.*90\.00.*CASH-90/);
  const ranked=await ask('Show my top 2 cash receipts today');
  assert.deepEqual(ranked.metrics.map(entry=>entry.label),['CASH-90','CASH-80']);
  const totalQuestion='What were total cash sales today?';
  const standalone=await ask(totalQuestion);
  assert.equal(standalone.intent,'recorded_total');
  assert.equal(standalone.period,'today');
  assert.match(standalone.answer,/cash-only receipts.*170\.00 across 2 bills/);
  const collected=await ask('How much cash did we collect today, including split payments?');
  assert.equal(collected.intent,'tender_collections');
  assert.match(collected.answer,/Gross cash payments.*260\.00 across 3 bills.*before refunds/);
  assert.match((await ask('How much card was received today?')).answer,/290\.00 across 2 bills/);
  await post('ask',{question:'How much cash did we collect today?'},{bearer:staffToken,status:403});
  assert.match((await ask('What were total UPI sales today?')).answer,/UPI-only receipts.*0\.00 across 0 bills/);
  await post('ask',{question:totalQuestion},{bearer:staffToken,status:403});
  const card=await ask('Which was the biggest card sale today?');
  assert.match(card.answer,/card-only receipts.*200\.00.*CARD/);
  assert.match((await ask('What was the biggest UPI sale today?')).answer,/No recorded bills.*UPI-only receipts/);
  const combined=await ask('What were total card sales and the biggest cash bill today?');
  assert.deepEqual(combined.metrics.map(metric=>metric.value),['INR 200.00','INR 90.00']);
  assert.match(combined.answer,/card-only receipts.*200\.00.*cash-only receipts.*CASH-90/);
  assert.equal(combined.receipt_context,largest.receipt_context);
  await db.collection('sales').insertOne({...sale,date:new Date('2026-03-15T12:00:00Z'),sales_id:'MARCH-CARD',items_total:42,payment_mode:'Card'});
  const differentDates=await ask('What were total sales on 2026-03-15 and the biggest cash bill today?');
  assert.deepEqual(differentDates.metrics.map(metric=>metric.value),['INR 42.00','INR 90.00']);
  assert.notEqual(differentDates.total_scope.from,differentDates.scope.from);
  const ranged=await ask('Total card sales between 2026-03-10 and 2026-03-16 and largest cash bill today?');
  assert.deepEqual(ranged.metrics.map(metric=>metric.value),['INR 42.00','INR 90.00']);
  assert.match(ranged.answer,/2026-03-10 to 2026-03-16/);
  await post('ask',{question:'Biggest cash or card sale today?'},{status:400});
  cloud=false;
  const community=await ask(totalQuestion);
  assert.equal(community.cloud_offer,'signup');
  assert.match(community.answer,/Open Payment Report/);
  assert.equal(community.metrics,undefined);
});
test('one report distinguishes the largest transaction from total recorded sales',async()=>{
  const date=new Date('2026-03-15T12:00:00Z');
  const sale={...scope,sale_process:'Add',date};
  await db.collection('sales').insertMany([
    {...sale,sales_id:'MAX-A',items_total:'25.50'}, {...sale,sales_id:'MAX-B',items_total:10},
    {...sale,sales_id:'KITCHEN',items_total:100,sale_process:'KOT'},
    {...sale,sales_id:'OTHER',items_total:200,branch_id:otherBranch}
  ]);
  const question='What were total sales and the max transaction on 2026-03-15?';
  const result=await ask(question);
  assert.equal(result.intent,'largest_bill');
  assert.match(result.answer,/25\.50.*MAX-A.*35\.50 across 2 bills/s);
  assert.equal(result.metrics.length,2);
  assert.ok(result.receipt_context);
  await db.collection('sales').insertOne({...sale,date:new Date('2026-03-16T12:00:00Z'),sales_id:'NEXT-DAY',items_total:80});
  const split=await ask('Total sales on 2026-03-15 and max bill on 2026-03-16?');
  assert.match(split.answer,/2026-03-15.*35\.50 across 2 bills.*2026-03-16.*80\.00.*NEXT-DAY/);
  const repeated=await ask('Largest sale on 2026-03-15 and total sales on 2026-03-15?');
  assert.match(repeated.answer,/MAX-A.*35\.50 across 2 bills/);
  const empty=await ask('What were total sales and the max transaction on 2026-03-17?');
  assert.match(empty.answer,/No recorded bills.*0\.00 across 0 bills/);
  assert.deepEqual(empty.metrics,[{label:'Total recorded sales',value:'INR 0.00'}]);
  assert.equal(empty.receipt_context,undefined);
  const monthly=await ask('Total sales in March 2026 and largest bill in April 2026?');
  assert.match(monthly.answer,/March 2026.*115\.50 across 3 bills.*No recorded bills.*April 2026/);
  assert.notEqual(split.scope.from,split.total_scope.from);
  assert.ok(split.receipt_context);
  await post('ask',{question},{bearer:staffToken,status:403});
  cloud=false;
  const help=await ask(question);
  assert.equal(help.cloud_offer,'signup');
  assert.doesNotMatch(help.answer,/MAX-A|35\.50/);
  assert.equal(help.metrics,undefined);
});
test('ranked bills use retained partial-return amounts, scope the outlet and disclose cutoff ties',async()=>{
  const row={...scope,sale_process:'Add',date:new Date('2026-03-15T12:00:00Z')};
  await db.collection('sales').insertMany([
    {...row,sales_id:'RANK-A',items_total:'89.95',sale_process:'PartialReturn',items_return_total:130},
    {...row,sales_id:'RANK-B',items_total:42,date:new Date(+row.date+1000)},
    {...row,sales_id:'RANK-C',items_total:42},
    {...row,sales_id:'REFUNDED',sale_process:'FullReturn',items_total:900},
    {...row,sales_id:'KITCHEN',sale_process:'KOT',items_total:950},
    {...row,branch_id:otherBranch,sales_id:'OTHER',items_total:999},
  ]);
  const question='Show my two highest bills on 2026-03-15';
  const result=await ask(question);
  assert.equal(result.intent,'top_bills');
  assert.deepEqual(result.metrics,[{label:'RANK-A',value:'INR 89.95'},{label:'RANK-B',value:'INR 42.00'}]);
  assert.match(result.answer,/More receipts share the last amount/);
  assert.equal(result.receipt_context,undefined);
  // Reordering the live sales cannot change a position in the displayed report.
  const listed=await db.collection('sales').findOne({...scope,sales_id:'RANK-B'});
  await db.collection('sales').insertOne({...row,sales_id:'RANK-D',items_total:120});
  const selection=await post('ask',{question:'Print the second one',conversation_id:result.conversation_id});
  assert.equal(selection.receipt_print?.id,String(listed._id));
  assert.equal(selection.receipt_print?.auto,false);
  const stale=await post('ask',{question:'Print the second one',conversation_id:result.conversation_id,receipt_context:String(listed._id)});
  assert.equal(stale.receipt_print,undefined);
  const legacy=await db.collection('sales').insertOne({...row,items_total:4});
  const legacyResult=await ask('Print receipt '+legacy.insertedId);
  assert.equal(legacyResult.receipt_print?.number,String(legacy.insertedId));
  await db.collection('sales').insertOne({...row,sales_id:72,items_total:3});
  assert.equal((await ask('Print receipt 72')).receipt_print?.number,'72');
  assert.equal((await ask('Print receipt 072')).receipt_print,undefined);
  await db.collection('sales').insertOne({...row,sales_id:'72',items_total:2});
  assert.match((await ask('Print receipt 72')).answer,/More than one bill/);
  await post('ask',{question},{bearer:staffToken,status:403});
  await post('ask',{question:'Show my top 25 receipts today'},{status:400});
  cloud=false;
  const offer=await ask(question);
  assert.equal(offer.cloud_offer,'signup');assert.match(offer.answer,/Sales History/);assert.doesNotMatch(offer.answer,/RANK-|89\.95/);
});
test('past seven days includes the first local midnight and excludes earlier and future receipts',async()=>{
  const moment=require('moment-timezone');
  const timezone=(await ask('What was my biggest sale today?')).scope.timezone;
  const start=moment.tz(timezone).startOf('day').subtract(6,'days').toDate();
  const sale={...scope,sale_process:'Add'};
  await db.collection('sales').insertMany([
    {...sale,sales_id:'OUTSIDE',date:new Date(+start-1),items_total:1000},
    {...sale,sales_id:'BOUNDARY',date:start,items_total:200},
    {...sale,sales_id:'RECENT',date:new Date(),items_total:30},
    {...sale,sales_id:'FUTURE',date:new Date(Date.now()+86400000),items_total:500},
  ]);
  const report=await ask('What was my biggest sale in the last 7 days?');
  assert.match(report.answer,/past 7 calendar days including today.*INR 200\.00.*BOUNDARY/);
  assert.equal(report.scope.from,start.toISOString());
  assert.equal(report.period,'custom');
  const localStart=moment.tz(start,timezone).format('YYYY-MM-DD');
  const spokenStart=moment.tz(start,timezone).locale('en').format('MMMM Do, YYYY');
  const startLocal=moment.tz(start,timezone).locale('en');
  const dayFirst=startLocal.format(startLocal.year()===moment.tz(timezone).year()?'Do MMMM':'Do MMMM YYYY');
  for(const phrase of ['since '+localStart,'from '+localStart+' through today','since '+spokenStart,'since '+dayFirst]){
    const since=await ask('What was my highest sale '+phrase+'?');
    assert.equal(since.scope.from,start.toISOString());
    assert.ok(Date.parse(since.scope.to)<=Date.now());
    assert.match(since.answer,/through now.*200\.00.*BOUNDARY/);
  }
  const tomorrow=moment.tz(timezone).add(1,'day').format('YYYY-MM-DD');
  await post('ask',{question:'What was my highest sale since '+tomorrow+'?'},{status:400});
  await post('ask',{question:'What was my highest sale since the festival?'},{status:400});
  const peak=await ask('Which day had the highest sales in the past 7 days?');
  assert.match(peak.answer,/INR 200\.00/);
  const fortnight=moment.tz(timezone).startOf('day').subtract(13,'days').toDate();
  const older=await db.collection('sales').insertOne({...sale,date:fortnight,sales_id:'ARCHIVED',sales_total:'2500.25',total:12});
  await db.collection('sales').insertOne({...sale,date:new Date(+fortnight-1),items_total:9000});
  const twoWeeks=await ask('What was the largest bill in the last 2 weeks?');
  assert.equal(twoWeeks.scope.from,fortnight.toISOString());
  assert.equal(twoWeeks.receipt_context,String(older.insertedId));
  assert.match(twoWeeks.answer,/INR 2500\.25.*ARCHIVED/);
  assert.match((await ask('Which day had the highest sales in the past 2 weeks?')).answer,/INR 2500\.25/);
  const spoken=await ask('Which day had the highest sales in the past two weeks?');
  assert.equal(spoken.scope.from,fortnight.toISOString());
  assert.match(spoken.answer,/INR 2500\.25/);
  for (const [words,days] of [['twenty-one days',21],['one hundred and five days',105],['a week',7],['week',7]]) {
    const report=await ask('Largest receipt in the past '+words+'?');
    assert.equal(report.scope.from,moment.tz(timezone).startOf('day').subtract(days-1,'days').toISOString());
  }
  for(const period of ['last 0 days','past 367 days','last 7 days through 2026-11-01','last 0.5 weeks','past 53 weeks','past several days','last fifty-three weeks','past two weeks or past five days']){
    await post('ask',{question:'Biggest sale in the '+period+'?'},{status:400});
  }
});
test('dated largest bill includes the full DST day and uses the configured date order',async t=>{
  const branches=db.collection('branches');
  await branches.updateOne({_id:branch},{$set:{time_zone:'America/New_York',client_dateformat:'mm/dd/yyyy'}});
  t.after(()=>branches.updateOne({_id:branch},{$unset:{time_zone:'',client_dateformat:''}}));
  const rows=[
    ['PREVIOUS','2026-11-01T03:59:59.999Z',180],
    ['LAST-MINUTE','2026-11-02T04:59:59.999Z',100],
    ['NEXT-DAY','2026-11-02T05:00:00.000Z',190],
  ];
  await db.collection('sales').insertMany(rows.map(([sales_id,date,total])=>({...scope,sales_id,date:new Date(date),total,sale_process:'Add'})));
  const single=await ask('What was the biggest sale on 11/01/2026?');
  const spoken=await ask('What was the biggest sale on November first, 2026?');
  assert.deepEqual(spoken.scope,single.scope);
  assert.equal(spoken.receipt_context,single.receipt_context);
  const namedRange=await ask('Which receipt was the largest between the thirty-first of October 2026 and November second, 2026?');
  assert.match(namedRange.answer,/2026-10-31 to 2026-11-02.*NEXT-DAY/);
  await post('ask',{question:'Highest sale since February thirtieth, 2026?'},{status:400});
  assert.match(single.answer,/2026-11-01.*100\.00.*LAST-MINUTE/);
  assert.equal(single.period,'custom');
  assert.equal(single.scope.from,'2026-11-01T04:00:00.000Z');
  assert.equal(single.scope.to,'2026-11-02T04:59:59.999Z');
  const range=await ask('Which receipt was the largest between 2026-11-01 and 2026-11-02?');
  assert.match(range.answer,/2026-11-01 to 2026-11-02.*190\.00.*NEXT-DAY/);
  const peakQuestion='Which day had the highest sales between 2026-11-01 and 2026-11-02?';
  const extra={...scope,date:new Date('2026-11-01T23:00:00Z'),sale_process:'Add'};
  await db.collection('sales').insertMany([{...extra,total:'150'}, {...extra,branch_id:otherBranch,total:500}]);
  const peak=await ask(peakQuestion);
  assert.equal(peak.intent,'peak_sales_day');
  assert.match(peak.answer,/2026-11-01 \(2 bills\).*INR 250\.00/);
  assert.equal(peak.receipt_context,undefined);
  await db.collection('sales').insertOne({...extra,date:new Date('2026-11-02T05:00:00Z'),total:60});
  assert.match((await ask(peakQuestion)).answer,/Two days tied.*INR 250\.00 each/);
  await post('ask',{question:peakQuestion},{status:403,bearer:staffToken});
  for(const dates of ['2026-02-30','2026-11-04 to 2026-11-01','before 2026-11-01','2026-11-01 or 2026-11-05']){
    await post('ask',{question:'Largest sale '+dates+'?'},{status:400});
  }
  cloud=false;
  const manual=await ask(peakQuestion);
  assert.equal(manual.cloud_offer,'signup');assert.equal(manual.metrics,undefined);
});
test('receipt printing scopes exact receipts, rechecks permissions and never creates a sale',async()=>{
  const actor=new ObjectId(),bearer=jwt.sign({id:String(actor)},secret,{expiresIn:'1h'});
  await db.collection('users').insertOne({...await db.collection('users').findOne({_id:owner}),_id:actor});
  const post=(route,body={},opts={})=>call(assistant+route,{method:'POST',body,bearer,...opts});
  const ask=question=>post('ask',{question});
  const setMode=mode=>call(assistant+'access',{method:'PUT',body:{mode},bearer});
  const id=new ObjectId(),number='TILL-014';
  await db.collection('sales').insertMany([
    {...scope,_id:id,sales_id:number,sale_process:'Add'},
    {...scope,branch_id:otherBranch,sales_id:'OTHER',sale_process:'Add'},
    {...scope,sales_id:'UNSETTLED',sale_process:'KOT'}
  ]);
  const proposal=await ask('Print receipt '+number);
  assert.deepEqual(proposal.receipt_print,{id:String(id),number,auto:false});
  const dispatch='receipts/'+id+'/print';
  assert.equal((await post(dispatch)).confirmationRequired,true);
  assert.equal((await post(dispatch,{confirmed:true})).confirmationRequired,false);
  assert.equal((await post('ask',{question:'print that',receipt_context:String(id)})).receipt_print.id,String(id));
  assert.match((await ask('Print that')).answer,/Which receipt/);
  for(const missing of ['OTHER','UNSETTLED'])assert.match((await ask('Print receipt '+missing)).answer,/find that recorded receipt/);
  await setMode('auto');
  assert.equal((await ask('Reprint receipt '+number)).receipt_print.auto,true);
  assert.equal((await post(dispatch)).confirmationRequired,false);
  await db.collection('users').updateOne({_id:actor},{$set:{'access.sales.session_filter':true}});
  await post(dispatch,{confirmed:true},{status:403});
  const start=new Date(Date.now()-60000);
  await db.collection('user_sessions').insertOne({...scope,user_id:actor,is_active:true,logout_time:null,login_time:start});
  await db.collection('sales').updateOne({_id:id},{$set:{date:new Date(+start-1)}});
  assert.equal((await ask('Print receipt '+number)).receipt_print,undefined);
  await post(dispatch,{confirmed:true},{status:404});
  await db.collection('sales').updateOne({_id:id},{$set:{date:start}});
  assert.equal((await ask('Print receipt '+number)).receipt_print.id,String(id));
  assert.equal((await post(dispatch)).confirmationRequired,false);
  await setMode('read');await post(dispatch,{confirmed:true},{status:403});
  cloud=false;subscriptionState='expired';
  assert.equal((await ask('Print receipt '+number)).cloud_offer,'renew');
  await post(dispatch,{confirmed:true},{status:403});
  assert.equal(await db.collection('sales').countDocuments({}),3);
});
test('paired mobile print confirmation queues one receipt at the configured till on concurrent retries',async t=>{
  const sale=new ObjectId();
  await db.collection('sales').insertOne({...scope,_id:sale,sales_id:'M-201',sale_process:'Add',sales_total:70,payment_status:'Paid',payment_mode:'Cash'});
  const shops=db.collection('branches');
  await shops.updateOne({_id:branch},{$set:{module_mobile_pos_enable:true,'mobile_pos.tillId':'counter'}});
  t.after(()=>shops.updateOne({_id:branch},{$unset:{module_mobile_pos_enable:'','mobile_pos.tillId':''}}));
  const bearer=jwt.sign({id:String(owner),device_id:'assist-mobile-test',branch_id:String(branch)},secret,{expiresIn:'1h'});
  const receipt=(await post('ask',{question:'print receipt M-201',client:{surface:'mobile'}},{bearer})).receipt_print;
  const path='receipts/'+sale+'/print',body={destination:'till',requestId:receipt.requestId};
  assert.equal((await post(path,body,{bearer})).confirmationRequired,true);
  assert.equal(await db.collection('printjobs').countDocuments({branch_id:branch}),0);
  await post(path,{...body,confirmed:true},{status:403});
  const [a,b]=await Promise.all([1,2].map(()=>post(path,{...body,confirmed:true},{bearer})));
  assert.equal(a.jobId,b.jobId);
  const jobs=await db.collection('printjobs').find({branch_id:branch}).toArray();
  assert.equal(jobs.length,1);assert.equal(jobs[0].till_id,'counter');
  assert.equal(jobs[0].payload.billNo,'M-201');assert.equal(jobs[0].payload.total,70);
  assert.deepEqual(jobs[0].payload.payments,[{label:'Cash',amount:70}]);
  assert.equal(jobs[0].status,'queued');
  const status=assistant+path+'/'+receipt.requestId;
  await call(status,{status:403});
  assert.equal((await call(status,{bearer})).status,'queued');
  await call(assistant+path+'/'+new ObjectId(),{bearer,status:404});
  await call(assistant+'access',{method:'PUT',body:{mode:'read'},bearer});
  await db.collection('printjobs').updateOne({_id:jobs[0]._id},{$set:{status:'done'}});
  assert.equal((await call(status,{bearer})).status,'done');
  assert.equal(await db.collection('printjobs').countDocuments({branch_id:branch}),1);
});
test('retail cash receipt is paid once and a cash review cannot override the account, item price or outlet',async()=>{
  const actor=new ObjectId(),bearer=jwt.sign({id:String(actor)},secret,{expiresIn:'1h'}),customer=new ObjectId();
  await db.collection('users').insertOne({...await db.collection('users').findOne({_id:owner}),_id:actor});
  await db.collection('customers').insertOne({...scope,_id:customer,name:'Walk-in'});
  await db.collection('branches').updateOne({_id:branch},{$set:{default_customer:customer}});
  const id=await item('COKE',{name:'Coke 300 ml',tax:10,tax_type:'exclusive'});
  const submit=(route,body={},opts={})=>post(route,body,{bearer,...opts});
  const askCash=()=>submit('ask',{question:'Sell 2 x Coke 300 ml for cash'});
  const first=await askCash();
  assert.match(first.answer,/110.00 including tax 10.00/);
  const confirm=review=>submit('cash-sales/'+review+'/confirm',{sales_total:1,customer_id:String(otherBranch)});
  await post('cash-sales/'+first.cash_review+'/confirm',{},{bearer:staffToken,status:403});
  await db.collection('items').updateOne({_id:id},{$set:{selling_price:60}});
  await submit('cash-sales/'+first.cash_review+'/confirm',{},{status:400});
  const second=await askCash();assert.match(second.answer,/132.00/);
  const savedAnswer=async()=>(await call(assistant+'history/'+second.conversation_id,{bearer})).messages.at(-1).payload;
  assert.equal((await savedAnswer()).answer,second.answer);
  await confirm(second.cash_review);await confirm(second.cash_review);
  const sales=await db.collection('sales').find(scope).toArray();assert.equal(sales.length,1);
  assert.equal((await savedAnswer()).answer,second.answer+'\nSale recorded · '+sales[0].sales_id);
  assert.equal((await savedAnswer()).receipt_context,String(sales[0]._id));
  assert.equal((await savedAnswer()).checkoutKey,undefined);
  await db.collection('users').updateOne({_id:actor},{$set:{'access.sales.session_filter':true}});
  const sessions=db.collection('user_sessions'),session={...scope,user_id:actor,is_active:true,logout_time:null};
  await sessions.deleteMany(session);
  assert.equal((await savedAnswer()).receipt_context,undefined);
  const opened=await sessions.insertOne({...session,login_time:new Date(+sales[0].date-1000)});
  const restored=await savedAnswer();
  assert.equal(restored.receipt_context,String(sales[0]._id));
  await submit('ask',{question:'How do I import items?',conversation_id:second.conversation_id});
  const otherReceipt=await db.collection('sales').insertOne({...sales[0],_id:new ObjectId(),sales_id:'OTHER-TILL',billing_transaction_id:'other-sale'});
  const print=await submit('ask',{question:'Print',conversation_id:second.conversation_id});
  assert.equal(print.receipt_print.id,String(sales[0]._id));
  assert.equal((await submit('ask',{question:'Print my last sale',conversation_id:second.conversation_id})).receipt_print.id,String(sales[0]._id));
  assert.equal((await submit('ask',{question:'Print my last sale'})).receipt_print,undefined);
  for(const question of ["last sale's tax ?",'What was the tax on the last sale?']){
    const tax=await submit('ask',{question,conversation_id:second.conversation_id});
    assert.equal(tax.intent,'receipt_tax');assert.equal(tax.receipt_context,String(sales[0]._id));
    assert.match(tax.answer,/12\.00/);assert.ok(tax.answer.includes(sales[0].sales_id));
  }
  await db.collection('sales').updateOne({_id:otherReceipt.insertedId},{$set:{tax:0}});
  const zero=await submit('ask',{question:'tax on receipt OTHER-TILL'});
  assert.equal(zero.intent,'receipt_tax');assert.match(zero.answer,/0\.00/);
  assert.match((await submit('ask',{question:"last sale’s tax?"})).answer,/Which receipt/);
  await db.collection('sales').deleteOne({_id:otherReceipt.insertedId});
  assert.equal((await savedAnswer()).receipt_context,String(sales[0]._id));
  await sessions.updateOne({_id:opened.insertedId},{$set:{login_time:new Date(+sales[0].date+1)}});
  const history=await call(assistant+'history/'+second.conversation_id,{bearer});
  assert.equal(history.messages.find(m=>m.payload.intent==='cash_sale_action').payload.receipt_context,undefined);
  assert.equal(history.messages.at(-1).payload.intent,'restricted');
  await submit('receipts/'+sales[0]._id+'/print',{confirmed:true},{status:404});
  assert.equal(sales[0].sales_total,132);assert.equal(sales[0].payment_status,'Paid');assert.equal(sales[0].payment_mode,'Cash');
  assert.equal(String(sales[0].customer_id),String(customer));
  assert.equal((await db.collection('items').findOne({_id:id})).available_quantity,8);
  await db.collection('branches').updateOne({_id:branch},{$set:{register:[{register_id:new ObjectId()}],cash_register_enable:true}});
  await submit('ask',{question:'Sell 2 x Coke 300 ml for cash'},{status:400});
  assert.equal(await db.collection('sales').countDocuments(scope),1);
  await db.collection('branch_features').updateOne({license,branch_id:branch},{$set:{table_options:true}},{upsert:true});
  try{const response=await askCash();assert.equal(response.page,'kot');assert.equal(response.cash_review,undefined);
      await submit('cash-sales/'+second.cash_review+'/confirm',{},{status:403});}
  finally{await db.collection('branch_features').updateOne({license,branch_id:branch},{$set:{table_options:false}})}
});
test('cash sale chat recognizes spoken quantities and preserves exact numbered item names',async()=>{
  const customer=new ObjectId();
  await db.collection('customers').insertOne({...scope,_id:customer,name:'Walk-in'});
  await db.collection('branches').updateOne({_id:branch},{$set:{default_customer:customer,cash_register_enable:false}});
  await item('COKE',{name:'Coke 300 ml',selling_price:70});
  await item('SEVEN',{name:'7 Up',selling_price:35});
  await item('UP',{name:'Up',selling_price:10});
  await item('FLOUR',{name:'Flour (fine) 1.5 kg',selling_price:99});
  await item('GUM',{name:'25 g Gum',selling_price:12});
  await item('WATER',{name:'Water',selling_price:15});
  await item('SANDWICH',{name:'Ham and Cheese',selling_price:60});
  let firstReview;
  for(const [question,expected] of [
    ['create sales Coke 300 ml and cash payment over','1 × Coke 300 ml @ 70.00'],
    ['Sell Coke 300ml for cash','1 × Coke 300 ml @ 70.00'],
    ['make sales Coke 300 ml two for cash','2 × Coke 300 ml @ 70.00'],
    ['Sell two Coke 300 ml, ₹70 each, cash.','2 × Coke 300 ml @ 70.00'],
    ['Ring up two Coke 300ml for cash','2 × Coke 300 ml @ 70.00'],
    ['Can you do one sale for Coke 300ml, paid in cash?','1 × Coke 300 ml @ 70.00'],
    ['Sell two Coke 300 millilitres for cash','2 × Coke 300 ml @ 70.00'],
    ['Could you sell two Coke 300 ml, paid in cash?','2 × Coke 300 ml @ 70.00'],
    ['Sell 7 Up for cash','1 × 7 Up @ 35.00'],
    ['Sell 7 x Up for cash','7 × Up @ 10.00'],
    ['Sell 3 Coke 300 ml for cash','3 × Coke 300 ml @ 70.00'],
    ['Sell Flour (fine) 1.5 kilograms for cash','1 × Flour (fine) 1.5 kg @ 99.00'],
    ['Sell 25 grams Gum for cash','1 × 25 g Gum @ 12.00'],
    ['Sell a Coke 300ml and Water for cash','1 × Coke 300 ml @ 70.00\n1 × Water @ 15.00'],
    ['Sell two Ham and Cheese, Water for cash','2 × Ham and Cheese @ 60.00\n1 × Water @ 15.00'],
    ['Sell Ham and Cheese and Water for cash','1 × Ham and Cheese @ 60.00\n1 × Water @ 15.00'],
    ['Sell Coke 300ml, Water, and 7 Up for cash','1 × Coke 300 ml @ 70.00\n1 × Water @ 15.00\n1 × 7 Up @ 35.00'],
    ['Sell Coke 300-ml,Water and Ham and Cheese for cash','1 × Coke 300 ml @ 70.00\n1 × Water @ 15.00\n1 × Ham and Cheese @ 60.00'],
    ['Sell Water,Coke 300 ml for cash','1 × Water @ 15.00\n1 × Coke 300 ml @ 70.00'],
  ]){
    const review=await ask(question);
    assert.ok(review.cash_review,question);
    firstReview??=review.cash_review;
    assert.ok(review.answer.includes(expected),review.answer);
  }
  assert.equal(await db.collection('sales').countDocuments(scope),0);
  const beforeQuoteMismatch=await db.collection('assist_cash_reviews').countDocuments();
  await item('DISCOUNT',{name:'Discount Tea',selling_price:20,discount_percentage:10});
  for(const [question,expected] of [
    ['Sell two Coke 300 ml at INR 17 each for cash','You quoted ₹17.00 each for Coke 300 ml. The outlet price is ₹70.00 each.'],
    ['Sell Discount Tea at INR 20 each for cash','A discount of 10% applies. Review the discounted price in New Sale.'],
  ]){
    const response=await nativeFetch(url+assistant+'ask',{method:'POST',
      headers:{authorization:'Bearer '+token,'x-branch-id':String(branch),'content-type':'application/json'},
      body:JSON.stringify({question})});
    assert.equal(response.status,400);
    assert.ok((await response.json()).message.includes(expected));
  }
  await post('ask',{question:'Sell Water and Coke 300 ml at INR 70 each for cash'},{status:400});
  assert.equal(await db.collection('assist_cash_reviews').countDocuments(),beforeQuoteMismatch);
  await item('HAM',{name:'Ham',selling_price:20});
  await item('CHEESE',{name:'Cheese',selling_price:30});
  await post('ask',{question:'Sell Ham and Cheese and Water for cash'},{status:400});
  const checkout=await post('cash-sales/'+firstReview+'/confirm');
  const receipt=await db.collection('sales').findOne({...scope,_id:new ObjectId(checkout.sales_id)});
  assert.equal(receipt.sales_total,70);
  assert.equal(receipt.payment_status,'Paid');
  await item('COKE-500',{name:'Coke 500 ml',selling_price:100});
  await item('FOREIGN',{name:'Coke 2 l',branch_id:otherBranch});
  const ambiguous=await nativeFetch(url+assistant+'ask',{method:'POST',
    headers:{authorization:'Bearer '+token,'x-branch-id':String(branch),'content-type':'application/json'},
    body:JSON.stringify({question:'Sell two Coke for cash'})});
  assert.equal(ambiguous.status,400);
  const ambiguousReply=await ambiguous.json(),choice=ambiguousReply.message;
  const response=await nativeFetch(url+assistant+'ask',{method:'POST',headers:{authorization:'Bearer '+token,'x-branch-id':String(branch),'content-type':'application/json'},body:JSON.stringify({question:'make sales coke one for cash'})});
  const picker=(await response.json()).item_picker;
  assert.equal(picker.quantity,1);assert.equal(picker.query,'coke');
  const selected=picker.choices.find(i=>i.code==='COKE-500');assert.ok(selected);
  assert.match((await ask('Sell 1 x '+selected.id+' for cash')).answer,/1 × Coke 500 ml/);
  const found=await post('cash-sales/search',{query:'oke'});assert.ok(found.choices.some(i=>i.id===selected.id));assert.ok(!found.choices.some(i=>i.code==='FOREIGN'));
  assert.match(choice,/Coke 300 ml \(code COKE\)/);
  assert.match(choice,/Coke 500 ml \(code COKE-500\)/);
  assert.doesNotMatch(choice,/FOREIGN/);
  assert.match((await ask('Sell two COKE-500 for cash')).answer,/2 × Coke 500 ml @ 100.00/);
  await item('OTHER-COKE',{name:'Coke 300ml',selling_price:60});
  assert.match((await ask('Sell Coke 300ml for cash')).answer,/1 × Coke 300ml @ 60.00/);
  await post('ask',{question:'Sell Coke 300 milliliters for cash'},{status:400});
  await post('ask',{question:'Sell Coke 330ml for cash'},{status:400});
  assert.equal(await db.collection('sales').countDocuments(scope),1);
  cloud=false;
  assert.equal((await ask('Ring up Coke 300ml for cash')).cloud_offer,'signup');
  assert.equal((await ask('Could you sell two Coke 300 ml, paid in cash?')).cloud_offer,'signup');
});
test('mixed-tax basket merges repeated SKUs, uses outlet rounding and rejects stale second lines',async()=>{
  const actor=new ObjectId(),bearer=jwt.sign({id:String(actor)},secret,{expiresIn:'1h'}),customer=new ObjectId();
  await db.collection('users').insertOne({...await db.collection('users').findOne({_id:owner}),_id:actor});
  await db.collection('customers').insertOne({...scope,_id:customer,name:'Basket walk-in'});
  await db.collection('branches').updateOne({_id:branch},{$set:{default_customer:customer,register:[],roundOff:true}});
  const snack=await item('CRISPS',{name:'Salt and Vinegar',selling_price:19.95,tax:10,tax_type:'exclusive'});
  const water=await item('WATER',{selling_price:5.25,tax:5,tax_type:'inclusive'});
  const submit=(route,body={},opts={})=>post(route,body,{bearer,...opts});
  const prompt='Sell 2 x Salt and Vinegar, 1 x WATER and 1 x CRISPS for cash';
  const askBasket=()=>submit('ask',{question:prompt});
  const review=await askBasket();
  const spoken=await submit('ask',{question:'Sell two Salt and Vinegar, one WATER and one CRISPS for cash'});
  assert.equal(spoken.answer,review.answer);
  assert.match(review.answer,/3 × Salt and Vinegar @ 19.95/);
  assert.match(review.answer,/1 × Drink WATER @ 5.25/);
  assert.match(review.answer,/Total INR 71.00/);
  await db.collection('items').updateOne({_id:water},{$set:{selling_price:6.30}});
  await submit('cash-sales/'+review.cash_review+'/confirm',{},{status:400});
  assert.equal(await db.collection('sales').countDocuments(scope),0);
  const current=await askBasket();assert.match(current.answer,/Total INR 72.00/);
  const route='cash-sales/'+current.cash_review+'/confirm';
  await submit(route);await submit(route);
  const sales=await db.collection('sales').find(scope).toArray();assert.equal(sales.length,1);
  assert.equal(sales[0].sales_total,72);assert.equal(sales[0].payment_status,'Paid');
  for(const [id,left] of [[snack,7],[water,9]])assert.equal((await db.collection('items').findOne({_id:id})).available_quantity,left);
});
test('cash checkout carries catalog discounts through confirmation and rechecks stock and market prices',async()=>{
  const customer=new ObjectId();
  await db.collection('customers').insertOne({...scope,_id:customer,name:'Walk-in'});
  await db.collection('branches').updateOne({_id:branch},{$set:{default_customer:customer,register:[],roundOff:false}});
  const soda=await item('DISCOUNT',{selling_price:100,tax:10,tax_type:'exclusive',discount_percentage:'10',track_inventory:true,negative_stock:false});
  const snack=await item('SNACK',{selling_price:50,discount_amount:5,discount_percentage:25,tax:0});
  const preview=()=>post('cash-sales/preview',{lines_text:'2 x DISCOUNT\n1 x SNACK'});
  const first=await preview();
  assert.match(first.answer,/10% off/);assert.match(first.answer,/discount 5.00 each/);
  assert.match(first.answer,/Total INR 243.00/);
  const confirm=review=>'cash-sales/'+review.cash_review+'/confirm';
  const items=db.collection('items');
  await items.updateOne({_id:soda},{$set:{available_quantity:1}});
  await post(confirm(first),{},{status:400});
  await items.updateOne({_id:soda},{$set:{available_quantity:10,open_price:true}});
  await post(confirm(first),{},{status:400});
  await items.updateOne({_id:soda},{$set:{open_price:false,discount_percentage:20}});
  await post(confirm(first),{},{status:400});
  assert.equal(await db.collection('sales').countDocuments(scope),0);
  const current=await preview();
  assert.match(current.answer,/Total INR 221.00/);
  await post(confirm(current),{});
  assert.equal((await db.collection('sales').findOne(scope)).sales_total,221);
  await items.updateOne({_id:snack},{$set:{selling_price:0}});
  await post('cash-sales/preview',{lines_text:'1 x SNACK'},{status:400});
});
test('staff handset sends one unpaid KOT to the reviewed outlet table',async t=>{
  await db.collection('branch_features').updateOne(scope,{$set:{table_options:true}},{upsert:true});
  t.after(()=>db.collection('branch_features').updateOne(scope,{$set:{table_options:false}}));
  await db.collection('branches').updateOne({_id:branch},{$set:{online_ordering:{store_id:'TEST',mode:'order'}}});
  const table=new ObjectId(),foreign=new ObjectId();
  await db.collection('tableorder').insertMany([{...scope,_id:table,tableorder_value:'B3'},{...scope,branch_id:otherBranch,_id:foreign,tableorder_value:'X'}]);
  const dish=await item('TEA',{selling_price:25});
  const list=await call(assistant+'restaurant/tables');
  assert.ok(list.tables.some(t=>t.id===String(table)));assert.ok(!list.tables.some(t=>t.id===String(foreign)));
  const preview='restaurant/tickets/preview',payload={destination:String(table),lines_text:'2 x TEA'};
  await db.collection('branches').updateOne({_id:branch},{$set:{'online_ordering.mode':'menu'}});
  await post(preview,payload,{status:400});
  await db.collection('branches').updateOne({_id:branch},{$set:{'online_ordering.mode':'order'}});
  await post(preview,{...payload,destination:String(foreign)},{status:400});
  const review=await post(preview,payload);
  const save='restaurant/tickets/'+review.review+'/confirm';
  await post(save,{},{bearer:staffToken,status:403});
  await db.collection('tableorder').updateOne({_id:table},{$set:{tableorder_value:'B4'}});
  await post(save,{},{status:400});
  await db.collection('tableorder').updateOne({_id:table},{$set:{tableorder_value:'B3'}});
  await setMode('read');await post(save,{},{status:403});await setMode('ask');
  await db.collection('items').updateOne({_id:dish},{$set:{modifier_group_ids:[new ObjectId()]}});
  await post(save,{},{status:400});
  await db.collection('items').updateOne({_id:dish},{$unset:{modifier_group_ids:1}});
  const sent=await post(save,{payment_status:'paid',kiosk_table_no:'X'});
  assert.ok(sent.sale_id);
  const again=await post(save,{});assert.equal(again.sale_id,sent.sale_id);
  const tickets=await db.collection('sales').find(scope).toArray();assert.equal(tickets.length,1);
  assert.equal(tickets[0].sale_process,'KOT');assert.equal(tickets[0].payment_status,'Unpaid');
  assert.equal(tickets[0].table_number,'B3');assert.equal(tickets[0].items[0].item_quantity,2);
  const takeaway=await post(preview,{...payload,destination:'takeaway'});
  const sendTakeaway=()=>post('restaurant/tickets/'+takeaway.review+'/confirm',{});
  const copies=await Promise.all([sendTakeaway(),sendTakeaway()]);
  assert.equal(copies[0].sale_id,copies[1].sale_id);
  const packed=await db.collection('sales').findOne({_id:new ObjectId(copies[0].sale_id)});
  assert.equal(packed.table_number,'TA');assert.equal(packed.payment_status,'Unpaid');
  await item('SNACK',{name:'Salt and Vinegar',selling_price:18});
  const prompt='Send 2 Salt and Vinegar and 1 x TEA to table b3';
  const spoken='Could you send two Salt and Vinegar and one TEA to table B3?';
  await setMode('read');
  const pendingReviews=await db.collection('assist_kitchen_reviews').countDocuments();
  const previewOnly=await ask(spoken);
  assert.match(previewOnly.answer,/preview for table B3\n2 × Salt and Vinegar\n1 × Drink TEA/);
  assert.match(previewOnly.answer,/Read only is on/);
  const singleEach=await ask('Send a Salt and Vinegar and TEA to table B3');
  assert.match(singleEach.answer,/preview for table B3\n1 × Salt and Vinegar\n1 × Drink TEA/);
  assert.equal(singleEach.kitchen_review,undefined);
  assert.equal(previewOnly.kitchen_review,undefined);
  assert.equal(await db.collection('assist_kitchen_reviews').countDocuments(),pendingReviews);
  assert.equal(await db.collection('sales').countDocuments(scope),2);
  await setMode('ask');
  await item('DOSA',{name:'Masala Dosas',selling_price:50});
  await db.collection('tableorder').insertOne({...scope,tableorder_value:4});
  const heard='Send 2 masala dosas to the kitchen for table 4.';
  const reviewed=await ask(heard);
  assert.match(reviewed.answer,/table 4\?\n2 × Masala Dosas/);
  assert.ok(reviewed.kitchen_review);
  await db.collection('tableorder').insertOne({...scope,tableorder_value:21});
  for(const table of ['twenty one','twenty-one']){
    const larger=await ask('Send twelve masala dosas and twenty-two TEA to table '+table);
    assert.match(larger.answer,/table 21\?\n12 × Masala Dosas\n22 × Drink TEA/);
    assert.ok(larger.kitchen_review);
  }
  const beforeMisheard=await db.collection('assist_kitchen_reviews').countDocuments();
  await post('ask',{question:heard.replace('masala dosas','missalidoses')},{status:400});
  assert.equal(await db.collection('assist_kitchen_reviews').countDocuments(),beforeMisheard);
  assert.equal(await db.collection('sales').countDocuments(scope),2);
  const proposed=await ask(spoken);
  assert.match(proposed.answer,/table B3\?\n2 × Salt and Vinegar\n1 × Drink TEA/);
  assert.equal((await ask(prompt)).answer,proposed.answer);
  assert.match((await ask('Send a Salt and Vinegar,TEA to table B3')).answer,/table B3\?\n1 × Salt and Vinegar\n1 × Drink TEA/);
  await db.collection('tableorder').insertOne({...scope,tableorder_value:5});
  assert.match((await ask('Send one TEA to table five')).answer,/table 5\?/);
  await db.collection('tableorder').insertOne({...scope,tableorder_value:'Five'});
  assert.match((await ask('Send one TEA to table five')).answer,/table Five\?/);
  await item('MEAL',{name:'Meal and Two Sides',selling_price:60});
  const named=await ask('Send three Meal and Two Sides for takeaway');
  assert.match(named.answer,/3 × Meal and Two Sides/);
  assert.equal(await db.collection('sales').countDocuments(scope),2);
  const typed=await post('restaurant/tickets/'+proposed.kitchen_review+'/confirm',{});
  assert.equal((await db.collection('sales').findOne({_id:new ObjectId(typed.sale_id)})).payment_status,'Unpaid');
  const savedChat=await call(assistant+'history/'+proposed.conversation_id);
  assert.equal(savedChat.messages.at(-1).payload.answer,proposed.answer+'\nKitchen ticket sent · '+typed.sales_id);
  assert.equal(savedChat.messages.at(-1).payload.kitchen_review,undefined);
  await post('ask',{question:'Send 1 x TEA to table X'},{status:400});
  cloud=false;
  const restrictedPreview=await call(assistant+'history/'+previewOnly.conversation_id);
  assert.equal(restrictedPreview.messages.at(-1).payload.intent,'restricted');
  assert.equal((await ask(prompt)).cloud_offer,'signup');
  assert.equal((await ask(spoken)).cloud_offer,'signup');
  subscriptionState='expired';
  assert.equal((await ask('Send 2 x TEA for takeaway')).cloud_offer,'renew');
  await call(assistant+'restaurant/tables',{status:403});
  await post(save,{},{status:403});
});

test('full sales CSV source pages every matching receipt and follows report period changes', async()=>{
  const sale={...scope,date:new Date(Date.now()-1000),sale_process:'Add',items_total:10,items:[{item_name:'Tea',item_quantity:2,item_price:5,total_amount:10}]};
  await db.collection('sales').insertMany([...Array.from({length:103},(_,i)=>({...sale,sales_id:'R'+i})),{...sale,branch_id:otherBranch},{...sale,sale_process:'Draft'}]);
  const report=await ask('give today sales report');
  assert.equal(report.intent,'recent_sales');assert.equal(report.recent_sales.entries.length,50);assert.match(report.recent_sales.heading,/latest 50/);
  const repeat=await post('ask',{question:'download the full report',conversation_id:report.conversation_id});
  assert.deepEqual(repeat.scope,report.scope);
  const input={report_branch:report.scope.branch_id,...report.scope,...report.sales_export};
  const first=await post('reports/sales',input);
  assert.equal(first.rows.length,100);assert.equal(first.rows[0].items[0].qty,2);
  const second=await post('reports/sales',{...input,after:first.after});
  assert.equal(second.rows.length,3);assert.equal(second.after,null);
  assert.equal(new Set([...first.rows,...second.rows].map(r=>r._id)).size,103);
  const week=await post('ask',{question:'last week',conversation_id:report.conversation_id});
  assert.equal(report.sales_export.empty,false);
  assert.equal(week.sales_export.empty,true);
  const empty=await ask('What were total cash sales last week?');
  assert.equal(empty.sales_export.empty,true);
  const download=await post('ask',{question:'download the full report',conversation_id:empty.conversation_id});
  assert.match(download.answer,/no sales to download/i);
  assert.equal(week.period,'last_week');assert.equal(week.intent,'recent_sales');
  assert.equal((await post('reports/sales',{report_branch:week.scope.branch_id,...week.scope,...week.sales_export})).rows.length,0);
  await post('reports/sales',{...input,report_branch:String(otherBranch)},{status:400});
  await post('reports/sales',input,{bearer:staffToken,status:403});
  cloud=false;await post('reports/sales',input,{status:403});
});

test('give last 4 sales follows yesterday and orders receipts by time instead of value',async()=>{
  const yesterday=require('moment-timezone').tz('Asia/Kolkata').subtract(1,'day').hour(12).toDate();
  const sale={...scope,sale_process:'Add'};
  await db.collection('sales').insertMany([...Array.from({length:6},(_,i)=>({...sale,date:new Date(+yesterday+i*60000),sales_id:'Y'+i,items_total:100-i})),
    {...sale,date:new Date(Date.now()-1000),sales_id:'TODAY',items_total:4},
    {...sale,date:new Date(+yesterday+999999),sales_id:'WRONG',branch_id:otherBranch,items_total:5}]);
  for(const question of ['last sale','show me the most recent receipt','latest bill','latest sale details','last receipt breakdown']){
    const latest=await ask(question);
    assert.equal(latest.intent,'recent_sales');assert.equal(latest.recent_sales.entries.length,1);
    assert.equal(latest.recent_sales.entries[0].receipt,'TODAY');
    assert.equal(latest.receipt_context,latest.recent_sales.entries[0].id);
    const print=await post('ask',{question:'print it',conversation_id:latest.conversation_id,receipt_context:latest.receipt_context});
    assert.equal(print.receipt_print.id,latest.receipt_context);
  }
  assert.equal((await ask('last sale yesterday')).recent_sales.entries[0].receipt,'Y5');
  const first=await ask('Show sales yesterday');
  assert.equal(first.recent_sales.periodList,true);
  assert.deepEqual(first.recent_sales.entries.map(row=>row.receipt),['Y5','Y4','Y3','Y2','Y1','Y0']);
  assert.ok(first.sales_export);
  const list=await post('ask',{question:'give last 4 sales',conversation_id:first.conversation_id});
  assert.equal(list.period,'yesterday');
  assert.deepEqual(list.recent_sales.entries.map(row=>row.receipt),['Y5','Y4','Y3','Y2']);
  assert.equal((await ask('show the latest two receipts')).recent_sales.entries[0].receipt,'TODAY');
  assert.equal((await post('ask',{question:'last four sales today',conversation_id:first.conversation_id})).recent_sales.entries.length,1);
});

test('free-form requests use the model receipt tool and real item details',async t=>{
  const ai=require('../../src/services/ai.service');
  t.mock.method(ai,'ask',async()=>({status:true,data:{text:JSON.stringify({toolUse:{name:'report',input:{report:'latest'}}})}}));
  await db.collection('sales').insertOne({...scope,sale_process:'Add',date:new Date(Date.now()-86400000),sales_id:'LAST',items_total:14,items:[{item_name:'Tea',item_quantity:2,item_price:7}]});
  for(const text of ['Pull up whatever we just rang through','What went into our newest transaction?']){
    const report=await ask(text);
    assert.equal(report.interpreted_by,'model');assert.equal(report.recent_sales.single,true);
    assert.deepEqual(report.recent_sales.entries[0].lines,[{name:'Tea',qty:2,price:7}]);
    assert.equal(report.recent_sales.entries[0].receipt,'LAST');
  }
});

test('paid model selection is licensed per Cloud shop and enforced on each request',async t=>{
  const ai=require('../../src/services/ai.service'),routing=require('../../src/services/ask-posnic-routing');
  const seen=[];
  const original=routing.clarify;
  t.mock.method(routing,'clarify',async(q,kind,context)=>{
    seen.push((await ai.settingsFor(context)).model);
    return original(q,kind,context,async()=>({status:false}));
  });
  const names=['POSNIC_MANAGED_AI_PROVIDER','POSNIC_AI_ASSIST_INCLUDED_BEDROCK','POSNIC_ASSIST_PREMIUM_LICENSES','POSNIC_ASSIST_PREMIUM_MODEL','POSNIC_MANAGED_AI_MODEL'];
  const old=names.map(k=>process.env[k]);
  t.after(()=>names.forEach((k,i)=>{if(old[i]===undefined)delete process.env[k];else process.env[k]=old[i];}));
  Object.assign(process.env,{POSNIC_MANAGED_AI_PROVIDER:'bedrock',POSNIC_AI_ASSIST_INCLUDED_BEDROCK:'1',POSNIC_ASSIST_PREMIUM_MODEL:'example-paid',POSNIC_MANAGED_AI_MODEL:'example-included',POSNIC_ASSIST_PREMIUM_LICENSES:'{}'});
  const body={question:'Which figure represents a typical checkout this week?',assist_model:'premium'};
  assert.equal((await call(assistant+'access')).models.premium,false);
  await post('ask',body,{status:403});
  await post('ask',{...body,assist_model:'arbitrary-model'},{status:400});
  process.env.POSNIC_ASSIST_PREMIUM_LICENSES=JSON.stringify({[license]:new Date(Date.now()+60000).toISOString()});
  assert.equal((await call(assistant+'access')).models.premium,true);
  await Promise.all([post('ask',body),post('ask',{...body,assist_model:'standard'})]);
  assert.deepEqual(seen.sort(),['example-included','example-paid']);
  cloud=false;await post('ask',body,{status:403});
  cloud=true;process.env.POSNIC_ASSIST_PREMIUM_LICENSES=JSON.stringify({[license]:'2020-01-01T00:00:00Z'});await post('ask',body,{status:403});
});

test('revise an unpaid cash cart with item IDs and reject confirmation of an earlier total',async()=>{
  const customer=new ObjectId();
  await db.collection('customers').insertOne({...scope,_id:customer,name:'Walk-in'});
  await db.collection('branches').updateOne({_id:branch},{$set:{default_customer:customer,register:[],roundOff:false}});
  const coke=await item('EDIT-COKE',{selling_price:70,tax:0}),tea=await item('EDIT-TEA',{selling_price:10,tax:0});
  const first=await ask('Sell 1 x EDIT-COKE for cash');
  const confirm='cash-sales/'+first.cash_review+'/confirm';
  assert.equal(first.receipt_summary.lines[0].item_id,String(coke));
  const changed=await post('cash-sales/preview',{review_id:first.cash_review,revision:0,lines_text:'2 x '+coke+'\n1 x '+tea});
  assert.equal(changed.receipt_summary.total,150);assert.equal(changed.revision,1);
  const history=await call(assistant+'history/'+first.conversation_id);
  assert.equal(history.messages.find(m=>m.payload.receipt_summary).payload.receipt_summary.total,150);
  await post(confirm,{},{status:403});
  await post('cash-sales/preview',{review_id:first.cash_review,revision:0,lines_text:'1 x '+tea},{status:409});
  assert.equal(await db.collection('sales').countDocuments(scope),0);
  await post(confirm,{revision:1});await post(confirm,{revision:1});
  assert.equal(await db.collection('sales').countDocuments(scope),1);
  assert.equal((await db.collection('sales').findOne(scope)).sales_total,150);
});

test('standalone general questions get the POS boundary in Cloud and Community',async()=>{
  for(const enabled of [true,false]){
    cloud=enabled;
    const reply=await ask('who is the president of USA ?');
    assert.equal(reply.mode,'scope_boundary');
    assert.equal(reply.intent,'help');
    assert.ok(!reply.cloud_offer && !reply.sources?.length);
  }
  const {outsideScope}=require('../../src/services/ask-posnic-conversation');
  assert.equal(outsideScope('Who is the president of our supplier?'),false);
  assert.equal(outsideScope('Sell one Weather Forecast for cash'),false);
});

test('auto print for sales reviews the branch preference and enforces permissions when applying it',async()=>{
  const route=assistant+'receipt-auto-print', branches=db.collection('branches');
  const apply=(body,opts={})=>call(route,{method:'PATCH',body,...opts});
  const q='add auto print for sales';
  const before=await branches.findOne({_id:branch});
  const review=await ask(q);
  assert.deepEqual(review.setting_review,{route:'receipt-auto-print',payload:{enabled:true}});
  assert.equal((await branches.findOne({_id:branch})).printall,before.printall);
  await setMode('read');await apply({enabled:true},{status:403});await setMode('ask');
  await apply({enabled:true},{bearer:staffToken,status:403});await apply({enabled:'true'},{status:400});
  await apply(review.setting_review.payload);assert.equal((await branches.findOne({_id:branch})).printall,true);
  await apply((await ask('turn off automatic receipt printing')).setting_review.payload);
  assert.equal((await branches.findOne({_id:branch})).printall,false);
  cloud=false;assert.equal((await ask(q)).cloud_offer,'signup');await apply({enabled:true},{status:403});
});

test('the operator mode follows the same JWT between bearer and cookie transports', async () => {
  const access=require('../../src/services/ai-assist-access');
  const req={headers:{},cookies:{jwt:token},user:{_id:owner},tenantContext:{licenseId:license,branchId:branch},assistAccess:{cloud:true}};
  await setMode('read');
  assert.equal(await access.get(req),'read');
  req.headers.authorization='unused';
  assert.equal(await access.get(req),'read');
  await setMode('auto');
  assert.equal(await access.get(req),'auto');
});

test('model-directed customer review rechecks the current operator at confirmation', async t => {
  const routing=require('../../src/services/ask-posnic-routing');
  const original=routing.clarify;
  const question='Please add Rowan with phone 2025550123 to our shop contacts';
  t.mock.method(routing,'clarify',(q,kind,context)=>original(q,kind,context,async()=>({
    status:true,data:{text:JSON.stringify({toolUse:{name:'add_customer',input:{name:'Rowan',phone:'2025550123'}}})}
  })));
  await setMode('ask');
  const review=await ask(question);
  assert.ok(review.proposal);
  await db.collection('users').updateOne({_id:owner},{$set:{'access.customer.write':false}});
  await post('reviews/'+review.proposal+'/confirm',{},{status:403});
  assert.equal(await db.collection('customers').countDocuments({phone:'2025550123'}),0);
  await db.collection('users').updateOne({_id:owner},{$set:{'access.customer.write':true}});
  const saved=await post('reviews/'+review.proposal+'/confirm',{});
  assert.equal(saved.catalog_kind,'customer');
  assert.equal(await db.collection('customers').countDocuments({phone:'2025550123'}),1);
});

test('show all sales drills into the weekly total and exports the same outlet and period',async()=>{
  const now=new Date();
  const sample={...scope,sale_process:'Add',items_total:70};
  await db.collection('sales').insertMany([
    {...sample,date:now,sales_id:'WEEK-LIST'},
    {...sample,date:new Date(+now-21*86400000),sales_id:'OLDER-LIST'},
    {...sample,branch_id:otherBranch,date:now,sales_id:'OTHER-LIST'}
  ]);
  const summary=await ask('this week total sales');
  const list=await post('ask',{question:'show all sales',conversation_id:summary.conversation_id});
  assert.equal(list.intent,'recent_sales');
  assert.equal(list.period,summary.period);
  assert.equal(list.scope.from,summary.scope.from);
  assert.equal(list.scope.to,summary.scope.to);
  assert.deepEqual(list.recent_sales.entries.map(row=>row.receipt),['WEEK-LIST']);
  assert.ok(list.sales_export);
  assert.equal((await ask('show all sales')).period,'all_time');
});
test('Community can discover form details and support through the normal chat endpoint',async()=>{
  cloud=false;
  const fields=await ask('Which fields are in the customer form?');
  assert.equal(fields.mode,'directory');
  assert.match(fields.answer,/Name \(text, required/);
  assert.ok(fields.conversation_id);
  const support=await ask('How do I report an issue?');
  assert.match(support.answer,/info@posnic\.com/);
  assert.equal(support.action,undefined);
});
test('printer troubleshooting preempts record editing and respects edition on sample authorization',async()=>{
  const result=await ask('print not working. what to do');
  assert.equal(result.tool,'diagnose_printer');
  assert.equal(result.printer_kind,'receipt');
  assert.match(result.answer,/Printer Settings/);
  cloud=false;
  assert.equal((await ask('printer offline')).inspect_device,false);
  await post('printer/sample',{}, {status:403});
});
test('edit last sales opens the most recent recorded bill in the current outlet without writing',async()=>{
  const sales=db.collection('sales'), at=new Date();
  const row={...scope,date:at,sale_process:'Add',sales_id:'EDIT-42'};
  const {insertedId}=await sales.insertOne({...row});
  await sales.insertMany([
    {...row,date:new Date(+at-1000),sales_id:'OLDER'},
    {...row,date:new Date(+at+1000),branch_id:otherBranch,sales_id:'OTHER-OUTLET'},
    {...row,date:new Date(+at+1000),sale_process:'Hold',sales_id:'HELD'}
  ]);
  for(const q of ['edit last sales.','Can you edit the latest sale?']){
    const result=await ask(q);
    assert.equal(result.intent,'sale_editor');assert.equal(result.receipt_context,String(insertedId));assert.match(result.answer,/EDIT-42/);
  }
  for(const question of ['i want full return last sales','refund the latest receipt in full','return all items from the previous bill']){
    const result=await ask(question);
    assert.equal(result.intent,'sale_return');
    assert.equal(result.receipt_context,String(insertedId));
  }
  assert.deepEqual(await sales.findOne({_id:insertedId}),{_id:insertedId,...row});
  await post('ask',{question:'edit last sales'},{bearer:staffToken,status:403});
  await post('ask',{question:'refund the latest receipt'},{bearer:staffToken,status:403});
  cloud=false;const communityReturn=await ask('i want full return last sales');
  assert.equal(communityReturn.receipt_context,undefined);assert.match(communityReturn.answer,/Return Sale/);
  const guide=await ask('edit last sales');
  assert.equal(guide.receipt_context,undefined);assert.match(guide.answer,/Sales History/);
});
test('receipt follow-ups keep the displayed bill even after another checkout',async()=>{
  const sales=db.collection('sales'),at=new Date();
  const first=await sales.insertOne({...scope,date:at,sale_process:'Add',sales_id:'FIRST'});
  const result=await ask('edit last sale');
  await sales.insertOne({...scope,date:new Date(+at+1000),sale_process:'Add',sales_id:'SECOND'});
  const follow=await post('ask',{question:'refund that one',conversation_id:result.conversation_id});
  assert.equal(follow.intent,'sale_return');assert.equal(follow.receipt_context,String(first.insertedId));
  const missing=await ask('refund it');assert.equal(missing.receipt_context,undefined);assert.match(missing.answer,/Which bill/);
});
test('monthly tax payable after sales uses the Tax Payable report with eligible purchase credit',async()=>{
  await db.collection('users').updateOne({_id:owner},{$set:{'access.report.read':true}});
  const date=new Date(),record={...scope,date,items:[{igst_tax:80}],sale_process:'Add',items_total:1080};
  await db.collection('sales').insertOne(record);
  await db.collection('receivings').insertMany([{...scope,date,items:[{igst_tax:30}]},{...scope,date,itc_eligible:false,items:[{igst_tax:400}]}]);
  const previous=await ask('total sales this month');
  const reply=await post('ask',{question:'this month tax need to pay ?',conversation_id:previous.conversation_id});
  assert.equal(reply.intent,'tax_payable');assert.match(reply.answer,/50\.00/);
  assert.equal(reply.period,'month');assert.equal(reply.link,'#/taxpayable');assert.equal(reply.sales_export,undefined);
  await post('ask',{question:'this month tax payable'},{bearer:staffToken,status:403});
});
test('Restaurant activation reviews one outlet, checks access again and enables the real feature',async()=>{
  const features=db.collection('branch_features');
  await features.updateOne(scope,{$set:{table_options:false,module_kiosk_enable:false}},{upsert:true});
  try {
    const question='can you enable restaurant features now?';
    const review=await ask(question);
    assert.equal(review.restaurant_enable,String(branch));
    assert.equal((await features.findOne(scope)).table_options,false);
    const confirmation={review_outlet:String(branch),conversation_id:review.conversation_id};
    await post('restaurant/enable',{...confirmation,review_outlet:String(otherBranch)},{status:400});
    await post('restaurant/enable',confirmation,{bearer:staffToken,status:403});
    cloud=false;
    await post('restaurant/enable',confirmation,{status:403});
    cloud=true;
    const result=await post('restaurant/enable',confirmation);
    assert.equal(result.page,'settings/tableorder');
    const updated=await features.findOne(scope);
    assert.equal(updated.table_options,true);
    assert.equal(updated.module_kiosk_enable,false);
    const next=await ask(question);
    assert.match(next.answer,/already on/);assert.equal(next.restaurant_enable,undefined);
  }finally{await features.deleteOne(scope);await db.collection('branches').updateOne({_id:branch},{$unset:{table_options:1}});}
});
test('branch count uses current outlet assignments and excludes inactive and foreign shops',async()=>{
  const visible=new ObjectId(),inactive=new ObjectId(),foreign=new ObjectId(),hidden=new ObjectId();
  await db.collection('branches').insertMany([
    {_id:visible,license,branch_name:'North'},
    {_id:inactive,license,branch_name:'Closed',isActive:false},
    {_id:foreign,license:new ObjectId(),branch_name:'Foreign'},
    {_id:hidden,license,branch_name:'Unassigned'}
  ]);
  await db.collection('users').updateOne({_id:owner},{$set:{branch_access:[branch,visible,visible,inactive,foreign].map(branch_id=>({branch_id}))}});
  const prompt='how many branches how this shop ?';
  const reply=await ask(prompt);
  assert.equal(reply.intent,'branch_count');assert.match(reply.answer,/2 active branches/);assert.match(reply.answer,/Test outlet \(current\)/);
  assert.match(reply.answer,/North/);assert.doesNotMatch(reply.answer,/Foreign|Closed|Unassigned/);
  assert.match((await ask('How many outlets do we have?')).answer,/2 active branches/);
  cloud=false;assert.equal((await ask(prompt)).cloud_offer,'signup');
});
test('list employees reads the outlet directory, hides private fields and checks role and edition',async()=>{
  const staff=db.collection('users');
  await staff.insertMany([
    {license,branch_access:[{branch_id:branch}],username:'AAA sample operator',email:'private@example.invalid'},
    {license,branch_access:[{branch_id:otherBranch}],username:'AAA elsewhere'},
    {license:new ObjectId(),branch_access:[{branch_id:branch}],username:'AAA other shop'}
  ]);
  const reply=await ask('list employees');
  assert.equal(reply.intent,'employee_list');assert.equal(reply.link,'#/users');
  assert.match(reply.answer,/AAA sample operator/);assert.doesNotMatch(JSON.stringify(reply),/AAA elsewhere|AAA other shop|private@example/);
  for(const question of ['list employee','Please show me the employee in this shop?', 'list  team member']){
    const alias=await ask(question);assert.equal(alias.intent,reply.intent);assert.equal(alias.answer,reply.answer);
  }
  await post('ask',{question:'list employee'},{bearer:staffToken,status:403});
  cloud=false;assert.equal((await ask('list employee')).cloud_offer,'signup');
});
test('employee sales and date follow-ups keep cashier identity separate from outlet totals',async()=>{
  const users=db.collection('users');
  await users.updateMany({license,username:'admin',_id:{$ne:owner}},{$set:{username:'previous test operator'}});
  await users.updateOne({_id:owner},{$set:{'access.report.read':true,username:'admin@sample.invalid'}});
  const sale={...scope,date:new Date(Date.now()-1000),sale_process:'Add',payment_status:'Paid'};
  await db.collection('sales').insertMany([
    {...sale,user_id:owner,items_total:70},
    {...sale,user_id:String(owner),items_total:20},
    {...sale,user_id:cashier,items_total:888},
    {...sale,branch_id:otherBranch,user_id:owner,items_total:999}
  ]);
  const reply=await ask('admin mades sales today how much ?');
  assert.equal(reply.intent,'employee_sales');assert.match(reply.answer,/by admin.*90\.00 across 2 bills/);assert.equal(reply.sales_export,undefined);
  const earlier=await post('ask',{question:'what about yesterday?',conversation_id:reply.conversation_id});
  assert.equal(earlier.employee_name,'admin@sample.invalid');assert.match(earlier.answer,/0\.00 across 0 bills/);
  assert.match((await ask('sales by cashier Missing today')).answer,/No employee/);
  await users.updateOne({_id:cashier},{$set:{username:'admin@second.invalid'}});
  assert.match((await ask('sales by admin today')).answer,/More than one employee/);
  assert.match((await ask('sales by admin@sample.invalid today')).answer,/90\.00 across 2 bills/);
  await post('ask',{question:'how much did admin sell today?'},{bearer:staffToken,status:403});
});

test('incoming stock is reported from dated purchase movements, with outlet and receiving access',async()=>{
  await db.collection('users').updateOne({_id:owner},{$set:{'access.receiving.read':true}});
  const movement={...scope,date:new Date(Date.now()-1000),action:'Add',item_name:'Tea',view_item_id:new ObjectId(),item_quantity:3,process:'Receive Purchase'};
  await db.collection('stocklogs').insertMany([
    movement,{...movement,item_quantity:2,process:'Add Receiving'},
    {...movement,process:'Sale',item_name:'Sold only',item_quantity:100},
    {...movement,branch_id:otherBranch,item_quantity:500},
  ]);
  const result=await ask('today received any items ?');
  assert.equal(result.intent,'stock_received');assert.match(result.answer,/Tea .* 5\b/);
  assert.doesNotMatch(result.answer,/Sold only|best-selling/i);assert.equal(result.link,'#/receivings');
  const yesterday=await post('ask',{question:'what about yesterday?',conversation_id:result.conversation_id});
  assert.equal(yesterday.intent,'stock_received');assert.match(yesterday.answer,/No incoming items.*yesterday/);
  await post('ask',{question:'did any stock arrive today?'},{bearer:staffToken,status:403});
  cloud=false;assert.equal((await ask('what items were received today?')).cloud_offer,'signup');
});

test('backup help uses the available desktop backup settings or hosted support',async()=>{
  const question='can you backup all data ?';
  const local={surface:'desktop',local_backup:true};
  const hosted=await post('ask',{question,client:{surface:'web'}});
  assert.equal(hosted.backup_action,'support');assert.match(hosted.answer,/request a database backup/);
  cloud=false;
  const desktop=await post('ask',{question,client:local});
  assert.equal(desktop.backup_action,'local');assert.match(desktop.answer,/Back up now/);
  const limited=await post('ask',{question,client:local},{bearer:staffToken});
  assert.equal(limited.backup_action,undefined);assert.match(limited.answer,/branch administrator/);
  const mobile=await post('ask',{question,client:{surface:'mobile'}});
  assert.equal(mobile.backup_action,undefined);assert.match(mobile.answer,/computer that stores your shop database/);
});

test('shop models connect manually or through PKCE, enforce shop access and disconnect',async()=>{
  const provider=require('../../src/services/ai.service');
  const beforeFetch=global.fetch, prior=provider.PROVIDERS.openrouter;
  let tested=0;
  provider.PROVIDERS.openrouter=async({key,model})=>{
    assert.equal(key,'fixture-key');assert.equal(model,'company/model');tested++;return {text:'READY'};
  };
  global.fetch=async(target,opts)=>{
    if(String(target)==='https://openrouter.ai/api/v1/auth/keys'){
      assert.equal(JSON.parse(opts.body).code_verifier,'a'.repeat(43));
      return Response.json({key:'fixture-key'});
    }
    return beforeFetch(target,opts);
  };
  const body={provider:'openrouter',model:'company/model',key:'fixture-key'};
  try{
    await post('shop-models',body,{bearer:staffToken,status:403});
    await post('shop-models',body);
    const access=await call(assistant+'access'),profile=access.models.shop.find(m=>m.label===body.model);
    assert.ok(profile);assert.doesNotMatch(JSON.stringify(access),/fixture-key/);
    const collection=db.collection('assist_shop_models'),record=await collection.findOne({_id:profile.id.slice(5)});
    assert.ok(record.secret);assert.doesNotMatch(JSON.stringify(record),/fixture-key/);
    const req={assistAccess:{cloud:true},tenantContext:{licenseId:license,branchId:branch},user:{_id:owner}};
    const store=require('../../src/services/ai-assist-shop-models');
    assert.equal((await store.selected(req,record._id)).key,'fixture-key');
    await assert.rejects(store.selected({...req,tenantContext:{...req.tenantContext,licenseId:new ObjectId()}},record._id));
    await post('shop-models',{...body,key:undefined,code:'fixture-code',verifier:'a'.repeat(43)});
    assert.equal(tested,2);
    const path=assistant+'shop-models/'+record._id;
    const preference=action=>call(path,{method:'PATCH',body:{action}});
    await preference('default');assert.equal((await call(assistant+'access')).models.defaultModel,profile.id);
    await preference('hide');const hidden=(await call(assistant+'access')).models;
    assert.equal(hidden.defaultModel,'standard');assert.equal(hidden.shop.length,0);
    assert.equal(hidden.configured[0].visible,false);await assert.rejects(store.selected(req,record._id));
    await preference('show');assert.equal((await call(assistant+'access')).models.shop.length,1);

    await call(assistant+'shop-models/'+record._id,{method:'DELETE'});
    assert.equal((await collection.countDocuments({_id:record._id})),0);
    cloud=false;await post('shop-models',body,{status:403});
  }finally{global.fetch=beforeFetch;provider.PROVIDERS.openrouter=prior;}
});
test('operator purchase, expiry and GST prompts use the matching shop workflows',async()=>{
  const orderCount=await db.collection('purchase_orders').countDocuments(scope);
  const expires=new Date(Date.now()+86400000).toISOString().slice(0,10);
  await item('COKE',{name:'Coke',supplier_name:'Drinks Supplier',supplier_id:new ObjectId(),items_expiry_date:expires});
  const first=await ask('make purchase one coke');
  assert.equal(first.pending_purchase.qty,1);
  const next=await post('ask',{question:'45 each',conversation_id:first.conversation_id});
  assert.match(next.answer,/Drinks Supplier/);
  assert.ok(next.purchase_review);
  assert.equal(await db.collection('purchase_orders').countDocuments(scope),orderCount);
  const expiry=await ask('any expiring products available ?');
  assert.match(expiry.answer,/Coke/);
  assert.equal(expiry.link,'#/expiryreport');
  await post('ask',{question:'how much GST needs to pay this month ?'},{status:403});
  await db.collection('users').updateOne({_id:owner},{$set:{'access.report.read':true}});
  assert.equal((await ask('how much GST needs to pay this month ?')).intent,'tax_payable');
  cloud=false;
  assert.equal((await ask('any expiring products available ?')).cloud_offer,'signup');
});
