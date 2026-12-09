'use strict';

const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {createRequire} = require('node:module');
const path = require('node:path');
const test = require('node:test');
const intranet = createRequire(path.resolve(__dirname, '../../../Intranet/package.json'));
const website = createRequire(path.resolve(__dirname, '../../../web-api/package.json'));
const {MongoMemoryServer} = website('mongodb-memory-server');
const {MongoClient} = intranet('mongodb');
const express = intranet('express');

// Each case selects its own database on this disposable server.
let mongo, client;
test.before(async () => {
    mongo = await MongoMemoryServer.create({instance: {launchTimeout: 60000}});
    client = await MongoClient.connect(mongo.getUri());
});
test.after(async () => {
    try { await client?.close(); }
    finally { await mongo?.stop(); }
});

test('late answers and votes saved before a till restart reach the same archived exchange',async t=>{
    const till=client.db('till'),archive=client.db('archive');
    const app=express();app.use(express.json());
    website('./ai-assist-archive').mount(app,archive,(_req,_res,next)=>next());
    const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
    t.after(()=>new Promise(resolve=>server.close(resolve)));
    const realFetch=global.fetch;
    global.fetch=(url,options)=>realFetch('http://127.0.0.1:'+server.address().port+new URL(url).pathname,options);
    t.after(()=>{global.fetch=realFetch;});
    const Base=require('../../api/src/models/base.model');
    Base.database=till;Base.mongoClient=client;
    t.after(()=>{Base.database=null;Base.mongoClient=null;});
    const delivery=require('../../api/src/services/ai-assist-archive');
    const req={body:{question:'How do I import?'},assistArchiveDb:till,assistAccess:{cloud:false,state:'community'},
        user:{license:'shop',branch_id:'outlet',_id:'operator'}};
    const res={statusCode:200,json:payload=>payload};
    await delivery.capture(req,res,error=>{if(error)throw error;});
    const id=req.assistExchangeId,queue=till.collection('ai_assist_archive_outbox');
    const original=await queue.findOne({_id:id});
    // The first delivery completed before the original handler returned its answer.
    const interrupted=await global.fetch('https://example.invalid/api/ai-assist/archive',{
        method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(original.event)
    });
    assert.equal(interrupted.status,204);
    await queue.deleteOne({_id:id,version:0});
    await res.json({type:'success',data:{answer:'Open Inventory and choose Import.',intent:'help'}});
    const receipts=till.collection('ai_assist_feedback_receipts');
    const votedAt=new Date();
    await receipts.updateOne({_id:id},{$set:{pendingDelivery:true,votedAt,vote:{rating:'not_helpful',reason:'incomplete',note:'Which columns?'}}});
    // A new database handle starts a fresh worker, as on process startup.
    delivery.resumeDatabase(client.db('till'));
    const until=Date.now()+10000;
    let row;
    do{
        row=await archive.collection('exchanges').findOne({_id:id});
        if(row?.feedback && row.outcome==='answered' && !await queue.countDocuments({}))break;
        await new Promise(resolve=>setTimeout(resolve,30));
    }while(Date.now()<until);
    assert.equal(row.outcome,'answered');
    assert.equal(row.answer,'Open Inventory and choose Import.');
    assert.equal(row.feedback.note,'Which columns?');
    assert.equal(+row.feedback.at,+votedAt);
    assert.ok(row.feedback.receivedAt>=row.feedback.at);
    assert.equal(await archive.collection('exchanges').countDocuments({}),1);
    assert.equal(await queue.countDocuments({}),0);
    assert.equal((await receipts.findOne({_id:id})).pendingDelivery,undefined);
});

test('AI Assist payment reporting matches only scoped Cloud billing evidence', async t => {
    const paidTenants = intranet('./assist-paid-tenants');
    const db = client.db('conversion');
    const base = {amountMinor: 100, paidAt: new Date(), status: 'paid', planId: 'professional_monthly'};
    const cases = [{}, {tenantDb: 'partial', status: 'partially_refunded'}, {productType: 'managed_ai'},
        {status: 'pending'}, {amountMinor: 0}, {paidAt: null}, {status: 'refunded'},
        {planId: 'custom', productType: 'cloud'}, {tenantDb: 'unrelated'}];
    await db.collection('payment_transactions').insertMany(cases.map((fields, index) => ({
        ...base, tenantId: String(index), ...fields
    })));
    const tenants = ['0', 'partial', '2', '3', '4', '5', '6', '7', '8'];
    assert.deepEqual([...(await paidTenants(db, tenants))].sort(), ['0', '7', 'partial']);
    assert.equal((await paidTenants(db, [])).size, 0);
});

test('long support threads page by time and id while staff continue replying',async t=>{
    const db=client.db('support_pages'),app=express();
    const {insertedId}=await db.collection('contact_messages').insertOne({subject:'Website question',message:'Original enquiry'});
    const ticket='form/'+insertedId,at=new Date(),events=db.collection('support_desk_events');
    const rows=Array.from({length:57},()=>({_id:ticket+'/'+randomUUID(),ticket,at,kind:'note',text:'Fixture note'}));
    await events.insertMany(rows);
    const foreign=randomUUID();
    await events.insertOne({_id:'request/'+insertedId+'/'+foreign,ticket:'request/'+insertedId,at,kind:'reply'});
    const auth=(req,res,next)=>{req.session={user:{role:'support',email:'staff@example.invalid'}};next()};
    intranet('./support-desk').mount(app,{control:db,requireAuth:auth});
    const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
    t.after(()=>new Promise(r=>server.close(r)));
    const url='http://127.0.0.1:'+server.address().port+'/api/support-desk/'+ticket;
    const first=await (await fetch(url+'?thread=recent')).json();
    assert.equal(first.ticket.message,'Original enquiry');
    assert.equal(first.events.length,25);
    await events.insertOne({_id:ticket+'/'+randomUUID(),ticket,at:new Date(+at+1000),kind:'reply'});
    const more=async cursor=>(await fetch(url+'/messages?before='+cursor)).json();
    const second=await more(first.before),last=await more(second.before);
    assert.equal(second.events.length,25);
    assert.equal(second.ticket,undefined);
    assert.equal(last.events.length,7);
    assert.equal(last.before,null);
    assert.deepEqual([...last.events,...second.events,...first.events].map(e=>e._id),rows.map(e=>e._id).sort());
    assert.equal((await fetch(url+'/messages?before='+foreign)).status,400);
});

test('staff can reconcile an interrupted reply once, including a late provider response',async t=>{
    const db=client.db('support_interrupted'),app=express();app.use(express.json());
    const {insertedId}=await db.collection('support_requests').insertOne({email:'customer@example.invalid'});
    let sends=0,finish,started;
    const waiting=new Promise(resolve=>{started=resolve});
    const result=new Promise(resolve=>{finish=resolve});
    intranet('./support-desk').mount(app,{control:db,requireAuth:(req,res,next)=>{
        req.session={user:{email:'operator@example.invalid',role:'support'}};next();
    },send:async()=>{sends++;started();return result}});
    const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
    t.after(()=>new Promise(r=>server.close(r)));
    const ticket='request/'+insertedId,requestId=randomUUID(),eventId=ticket+'/'+requestId;
    const url='http://127.0.0.1:'+server.address().port+'/api/support-desk/'+ticket;
    const headers={'Content-Type':'application/json'};
    const reconcile=()=>fetch(url+'/messages/'+requestId+'/delivery',{method:'PATCH',headers,
        body:JSON.stringify({outcome:'accepted',reference:'Provider receipt 7391'})});
    const body=JSON.stringify({kind:'reply',requestId,text:'Your import is ready.'});
    const posting=fetch(url+'/messages',{method:'POST',headers,body});
    try{
        await Promise.race([waiting,posting.then(response=>{throw Error('Reply returned before submission: '+response.status)})]);
        assert.equal((await reconcile()).status,409);
        const detail=async suffix=>(await (await fetch(url+suffix)).json()).events[0];
        assert.equal((await detail('?thread=recent')).delivery,'sending');
        await db.collection('support_desk_events').updateOne({_id:eventId},{$set:{at:new Date(Date.now()-6*60000)}});
        for(const suffix of ['','?thread=recent','/messages'])assert.equal((await detail(suffix)).delivery,'unconfirmed');
        assert.equal((await reconcile()).status,200);
        assert.equal((await reconcile()).status,409);
    }finally{finish({messageId:'<late@example.invalid>'});await posting;}
    const stored=await db.collection('support_desk_events').findOne({_id:eventId});
    assert.equal(stored.delivery,'sent');
    assert.equal(stored.verification.reference,'Provider receipt 7391');
    assert.equal(stored.verification.by,'operator@example.invalid');
    assert.notEqual(stored.messageId,'<late@example.invalid>');
    assert.equal((await fetch(url+'/messages',{method:'POST',headers,body})).status,200);
    assert.equal(sends,1);
});

test('recording a customer email deduplicates across staff and tickets without sending mail',async t=>{
    const db=client.db('incoming'),app=express();app.use(express.json());
    const sender='customer@example.invalid';
    const tickets=await db.collection('support_requests').insertMany([{email:sender},{email:sender}]);
    const sentMail=[];
    intranet('./support-desk').mount(app,{control:db,requireAuth:(req,res,next)=>{
        req.session={user:{email:'staff@example.invalid',role:'support'}};next();
    },send:async mail=>{sentMail.push(mail)}});
    const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
    t.after(()=>new Promise(r=>server.close(r)));
    const post=(index,extra={})=>fetch('http://127.0.0.1:'+server.address().port+'/api/support-desk/request/'+tickets.insertedIds[index]+'/messages',{
        method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({kind:'incoming',text:'Received response',requestId:randomUUID(),originalId:'<one@example.invalid>',sender,...extra})
    });
    assert.equal((await post(0,{sender:'another@example.invalid'})).status,400);
    assert.equal((await post(0,{originalId:'bad'})).status,400);
    const pair=await Promise.all([post(0),post(0)]);
    assert.deepEqual(pair.map(r=>r.status),[200,200]);
    assert.equal((await post(1)).status,409);
    const records=await db.collection('support_desk_events').find().toArray();
    assert.equal(records.length,1);
    assert.equal(records[0].from,sender);
    assert.equal(records[0].author,'staff@example.invalid');
    const root='http://127.0.0.1:'+server.address().port+'/api/support-desk';
    const create=originalId=>fetch(root+'/email',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({originalId,sender,subject:'Import help',text:'Which columns are required?'})});
    assert.equal((await create('<one@example.invalid>')).status,409);
    const created=await Promise.all([create('<new@example.invalid>'),create('<new@example.invalid>')]);
    assert.deepEqual(created.map(r=>r.status).sort(),[200,201]);
    const [first,second]=await Promise.all(created.map(r=>r.json()));
    assert.equal(first.ticket,second.ticket);
    assert.equal((await post(1,{originalId:'<new@example.invalid>'})).status,409);
    const inbox=await (await fetch(root+'?source=email&reference='+first.ticket.slice(-6))).json();
    assert.deepEqual(inbox.rows.map(row=>row.subject),['Import help']);
    const detail=await (await fetch(root+'/'+first.ticket+'?thread=recent')).json();
    assert.equal(detail.ticket.recordedBy,'staff@example.invalid');
    assert.equal(detail.ticket.originalId,'<new@example.invalid>');
    assert.equal(detail.ticket.detail,'Which columns are required?');
    assert.deepEqual(detail.events,[]);
    assert.equal(sentMail.length,0);
    const host=process.env.SUPPORT_DESK_SMTP_HOST;
    process.env.SUPPORT_DESK_SMTP_HOST='fixture.example.invalid';
    t.after(()=>{if(host===undefined)delete process.env.SUPPORT_DESK_SMTP_HOST;else process.env.SUPPORT_DESK_SMTP_HOST=host;});
    const add=extra=>fetch(root+'/'+first.ticket+'/messages',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({requestId:randomUUID(),text:'Fixture response',...extra})});
    assert.equal((await add({kind:'reply'})).status,200);
    assert.equal(sentMail[0].subject,'Import help');
    assert.deepEqual(sentMail[0].references,['<new@example.invalid>']);
    assert.equal(sentMail[0].inReplyTo,'<new@example.invalid>');
    assert.equal((await add({kind:'incoming',sender,originalId:'<next@example.invalid>'})).status,200);
    assert.equal((await add({kind:'reply'})).status,200);
    assert.deepEqual(sentMail[1].references,['<new@example.invalid>','<next@example.invalid>']);
    assert.equal(sentMail[1].inReplyTo,'<next@example.invalid>');
    for(const [source,collection] of [['form','contact_messages'],['request','support_requests']]){
        const {insertedId}=await db.collection(collection).insertOne({email:sender,subject:'Sales help'});
        const record=extra=>fetch(root+'/'+source+'/'+insertedId+'/messages',{method:'POST',headers:{'Content-Type':'application/json'},
            body:JSON.stringify({requestId:randomUUID(),text:'Fixture response',...extra})});
        assert.equal((await record({kind:'reply'})).status,200);
        const subject=sentMail.at(-1).subject;
        assert.equal(sentMail.at(-1).inReplyTo,undefined);
        const firstMessageId=sentMail.at(-1).messageId;
        assert.ok(firstMessageId);
        assert.equal((await record({kind:'reply'})).status,200);
        assert.equal(sentMail.at(-1).subject,subject);
        assert.equal(sentMail.at(-1).inReplyTo,firstMessageId);
        assert.deepEqual(sentMail.at(-1).references,[firstMessageId]);
        const originalId='<'+source+'@example.invalid>';
        assert.equal((await record({kind:'incoming',sender:sender.toUpperCase(),originalId})).status,200);
        assert.equal((await record({kind:'reply'})).status,200);
        assert.equal(sentMail.at(-1).subject,subject);
        assert.equal(sentMail.at(-1).inReplyTo,originalId);
        assert.deepEqual(sentMail.at(-1).references,[originalId]);
        await db.collection(collection).updateOne({_id:insertedId},{$set:{email:'different@example.invalid'}});
        assert.equal((await record({kind:'reply'})).status,200);
        assert.equal(sentMail.at(-1).inReplyTo,undefined);
    }
});

test('customer history spans inboxes and paginates equal IDs without exposing unrelated records',async t=>{
    const db=client.db('customer_history'),app=express();app.use(express.json());
    intranet('./support-desk').mount(app,{control:db,requireAuth:(req,res,next)=>{
        req.session={user:{email:'staff@example.invalid',role:req.headers.role}};next();
    }});
    const email='alex+shop@example.invalid',record={email,detail:'private ticket body'};
    const {insertedId}=await db.collection('support_requests').insertOne(record);
    await db.collection('contact_messages').insertOne({...record,_id:insertedId,topic:'support'});
    await db.collection('support_desk_events').insertOne({...record,_id:insertedId,kind:'mail_ticket'});
    await db.collection('contact_messages').insertMany([{email,topic:'career'},{email,resumeFile:'private'},{email:'alexXshop@example.invalid'}]);
    await db.collection('support_desk_events').insertOne({email,kind:'note'});
    await db.collection('support_requests').insertMany(Array.from({length:24},()=>({email:email.toUpperCase()})));
    const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
    t.after(()=>new Promise(r=>server.close(r)));
    const search=(body,role='support')=>fetch('http://127.0.0.1:'+server.address().port+'/api/support-desk/customer-search',{
        method:'POST',headers:{'Content-Type':'application/json',role},body:JSON.stringify(body)
    });
    assert.equal((await search({email},'viewer')).status,403);
    assert.equal((await search({email:'alex'})).status,400);
    const first=await (await search({email})).json();
    assert.equal(first.rows.length,25);assert.deepEqual(first.before,{id:String(insertedId),source:'email'});
    const second=await (await search({email,before:first.before})).json();
    assert.deepEqual(second.rows.map(r=>r.source),['form','request']);assert.equal(second.before,null);
    assert.ok([...first.rows,...second.rows].every(r=>r.email.toLowerCase()===email && r.detail===undefined));
});

test('two staff retrying the same failed reply produce one new delivery attempt', async t => {
    const db=client.db('reply_retry'),app=express();app.use(express.json());
    const {insertedId}=await db.collection('support_requests').insertOne({email:'customer@example.invalid'});
    const sent=[];
    let delivery='failed';
    intranet('./support-desk').mount(app,{control:db,requireAuth:(req,res,next)=>{
        req.session={user:{email:req.headers.staff,role:'support'}};next();
    },send:async mail=>{
        sent.push(mail);
        if(delivery!=='sent')throw Object.assign(Error('fixture delivery'),{definitive:delivery==='failed'});
    }});
    const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
    t.after(()=>new Promise(r=>server.close(r)));
    const post=(requestId,retryOf,staff='one@example.invalid')=>fetch('http://127.0.0.1:'+server.address().port+'/api/support-desk/request/'+insertedId+'/messages',{
        method:'POST',headers:{'Content-Type':'application/json',staff},body:JSON.stringify({kind:'reply',text:'Fixture reply',requestId,retryOf})
    });
    const first=randomUUID(),a=randomUUID(),b=randomUUID();
    assert.equal((await post(first)).status,200);
    delivery='sent';
    const responses=await Promise.all([post(a,first),post(b,first,'two@example.invalid')]);
    assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);
    const winner=responses[0].ok?a:b;
    assert.equal((await post(winner,first)).status,200);
    assert.equal((await post(randomUUID(),winner)).status,409);
    assert.equal(sent.length,2);
    delivery='unconfirmed';
    const unknown=randomUUID();
    assert.equal((await post(unknown)).status,200);
    assert.equal((await post(randomUUID(),unknown)).status,409);
    assert.equal(sent.length,3);
});

test('staff exports and POS downloads share the customer publication contract', async t => {
    const db = client.db('knowledge_export');
    const published = { seriesId:'receipts', version:2, kind:'faq', title:'Print a receipt', content:'Choose Print.', status:'published', visibility:'customer' };
    await db.collection('ask_posnic_knowledge').insertMany([
        { ...published, createdBy:'staff@example.invalid', revisedFrom:'prior-revision', reviewNotes:'Internal review' },
        { ...published, status:'draft' }, { ...published, status:'retired' }, { ...published, visibility:'internal' }
    ]);
    const token = randomUUID();
    const previous = process.env.ASK_POSNIC_KNOWLEDGE_TOKEN;
    process.env.ASK_POSNIC_KNOWLEDGE_TOKEN = token;
    t.after(() => {
        if (previous === undefined) delete process.env.ASK_POSNIC_KNOWLEDGE_TOKEN;
        else process.env.ASK_POSNIC_KNOWLEDGE_TOKEN = previous;
    });
    const app = express();
    intranet('./ai-assist-routes').mount(app, { control:db, archive:db,
        requireAuth:(req,res,next) => req.headers['x-role'] ? next() : res.sendStatus(401),
        requireAdmin:(req,res,next) => req.headers['x-role']==='admin' ? next() : res.sendStatus(403) });
    const server = app.listen(0,'127.0.0.1');
    await new Promise(resolve => server.once('listening',resolve));
    t.after(() => new Promise(resolve => server.close(resolve)));
    const get = (path, headers = {}) => fetch('http://127.0.0.1:'+server.address().port+'/api/ask-posnic/'+path, {headers});
    assert.equal((await get('published-bundle')).status,401);
    assert.equal((await get('knowledge-export')).status,401);
    assert.equal((await get('knowledge-export',{'x-role':'staff'})).status,403);
    for (const response of [await get('published-bundle',{authorization:'Bearer '+token}),await get('knowledge-export',{'x-role':'admin'})]) {
        assert.equal(response.status,200);
        assert.equal(response.headers.get('cache-control'),'no-store');
        const bundle = await response.json();
        assert.equal(bundle.schema,'posnic.ask-knowledge.v1');
        assert.equal(bundle.snapshot,true);
        assert.deepEqual(bundle.documents,[published]);
    }
});

test('staff preview and website retrieval reach published guides beyond the first 500',async t=>{
    const db=client.db('knowledge_test'),docs=db.collection('ask_posnic_knowledge');
    const baseDoc={status:'published',visibility:'customer',kind:'markdown',version:1};
    await docs.insertMany(Array.from({length:505},(_,i)=>({...baseDoc,title:'Register guide '+i,content:'Open the register.'})));
    const title='How do I reopen a kitchen ticket?';
    const answer='Select the table and recall the kitchen ticket.';
    const {insertedId}=await docs.insertOne({...baseDoc,kind:'faq',seriesId:'kitchen',title,content:answer});
    await docs.insertOne({...baseDoc,title:'Counting saffron',content:'Weigh saffron in grams.'});
    await docs.insertOne({...baseDoc,title:'Private saffron',content:'saffron saffron',visibility:'internal'});
    const app=express();app.use(express.json());
    const pass=(_req,_res,next)=>next();
    intranet('./ai-assist-routes').mount(app,{control:db,archive:client.db('chat_test'),requireAuth:pass,requireAdmin:pass});
    website('./ai-assist-knowledge').mount(app,db,client.db('chat_test'));
    const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
    t.after(()=>new Promise(resolve=>server.close(resolve)));
    async function post(path,body){
        const r=await fetch('http://127.0.0.1:'+server.address().port+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
        assert.equal(r.status,200);return r.json();
    }
    const preview='/api/ask-posnic/preview',live='/api/ai-assist/knowledge';
    const library='http://127.0.0.1:'+server.address().port+'/api/ask-posnic/knowledge?';
    const last=await (await fetch(library+'page=21&status=published')).json();
    assert.equal(last.total,508);
    assert.equal(last.rows.length,8);
    assert.ok(last.rows.some(row=>row.title==='Register guide 0'));
    assert.ok(last.rows.every(row=>row.content===undefined));
    const filtered=await (await fetch(library+'page=2&q=Register%20guide%200')).json();
    assert.equal(filtered.page,1);
    assert.deepEqual(filtered.rows.map(row=>row.title),['Register guide 0']);
    assert.equal((await (await fetch(library+'page=1&q=.*')).json()).total,0);
    const questions=[title,'weigh saffron'];
    const {results}=await post(preview,{questions});
    assert.equal(results[0].answer,answer);assert.equal(results[0].mode,'exact_faq');
    assert.equal((await post(live,{question:title,exact:true})).faq.answer,answer);
    const equivalent='How can we reopen a kitchen ticket?';
    assert.equal((await post(live,{question:equivalent,exact:true})).faq.answer,answer);
    assert.equal((await post(preview,{questions:[equivalent]})).results[0].answer,answer);
    assert.equal((await post(live,{question:'How can we reopen a paid kitchen ticket?',exact:true})).faq,null);
    assert.equal((await post(live,{question:'How can we not reopen a kitchen ticket?',exact:true})).faq,null);
    assert.equal(results[1].citations[0].title,'Counting saffron');
    assert.deepEqual((await post(live,{question:questions[1]})).documents.map(row=>row.title),['Counting saffron']);
    const draft={kind:'faq',visibility:'customer',revisedFrom:String(insertedId),title,content:'Select Recall.'};
    const edited=await post(preview,{questions:[title],draft});
    assert.equal(edited.results[0].answer,draft.content);
    assert.equal((await post(live,{question:title,exact:true})).faq.answer,answer);
    await docs.insertOne({...baseDoc,kind:'faq',seriesId:'different',title:'How to reopen a kitchen ticket?',content:'Alternate answer.'});
    assert.equal((await post(live,{question:equivalent,exact:true})).faq,null);
    assert.equal((await post(live,{question:title,exact:true})).faq.answer,answer);
});

test('staff can page through matching chats and inspect the feedback on an individual reply', async t => {
    const archive = client.db('archive_test');
    const app = express();
    app.use((req,_res,next)=>{req.session={user:{email:'reviewer@example.invalid'}};next();});
    app.use(express.json());
    const pass = (_req, _res, next) => next();
    const audits=[];
    intranet('./ai-assist-chat-archive').mount(app, {archive, requireAuth:pass, requireAdmin:pass,
        audit:async(_req,event,details)=>audits.push({event,details})});
    website('./ai-assist-archive').mount(app, archive, pass);
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    t.after(() => new Promise(resolve => server.close(resolve)));
    const base = 'http://127.0.0.1:' + server.address().port;
    const first = randomUUID();
    const body = {id:first, at:new Date().toISOString(), question:'How do I import?', answer:'Open Imports.',
        outcome:'answered', shop:'shop-a', operator:'operator-a', outlet:'outlet-a', conversation:'chat-a',
        context:{operatorEmail:'operator@example.invalid',clientIp:'2001:db8::23',peerIp:'192.0.2.4'},citations:[{title:'Imports',revision:'2'},{title:'Imports',revision:'2'}]};
    assert.equal((await fetch(base+'/api/ai-assist/archive', {method:'POST',
        headers:{'content-type':'application/json'}, body:JSON.stringify(body)})).status, 204);
    const rows = archive.collection('exchanges');
    const seed = await rows.findOne({_id:first});
    const feedback = {rating:'not_helpful', reason:'incomplete', note:'Which columns?'};
    await rows.updateOne({_id:first}, {$set:{feedback}});
    await rows.insertMany([
        ...Array.from({length:50}, () => ({...seed, _id:randomUUID(), feedback})),
        {...seed, _id:randomUUID(), reportedShop:'another-shop', reportedEdition:'Cloud', feedback},
        {...seed, _id:randomUUID(), feedback:{rating:'helpful'}},
        {...seed, _id:randomUUID()}
    ]);
    const url = base+'/api/ask-posnic/archive';
    const get = async query => {
        const response = await fetch(url+'?'+new URLSearchParams(query));
        assert.equal(response.status,200);
        return response.json();
    };
    const textSearch={field:'text',value:'columns',rating:'not_helpful'};
    const matches=await get(textSearch);
    assert.equal(matches.rows.length,50);
    const tailMatch=matches.rows.at(-1);
    const remainingMatches=await get({...textSearch,before:tailMatch.createdAt,id:tailMatch._id});
    assert.equal(remainingMatches.rows.length,2);
    assert.equal(new Set([...matches.rows,...remainingMatches.rows].map(row=>row._id)).size,52);
    assert.equal((await get({...textSearch,rating:'helpful'})).rows.length,0);
    assert.equal((await get({field:'text',value:'"Open Imports"',rating:'unrated'})).rows.length,1);
    const filter = {field:'shop',value:'shop-a',rating:'not_helpful'};
    const page = await get(filter);
    assert.equal(page.rows.length,50);
    assert.equal(page.more,true);
    const last = page.rows.at(-1);
    const next = await get({...filter,before:last.createdAt,id:last._id});
    assert.equal(next.rows.length,1);
    assert.equal(next.more,false);
    assert.equal(new Set([...page.rows,...next.rows].map(row=>row._id)).size,51);
    for(const row of [...page.rows,...next.rows]){
        assert.equal(row.reportedShop,filter.value);
        assert.deepEqual(row.feedback,feedback);
    }
    for(const [field,value] of [['email',body.context.operatorEmail],['operator',body.operator],
        ['outlet',body.outlet],['conversation',body.conversation],['clientIp',body.context.clientIp],
        ['peerIp',body.context.peerIp],['relayIp',seed.relayIp]]){
        assert.equal((await get({field,value,rating:'helpful'})).rows.length,1);
        assert.equal((await get({field,value:'.*'})).rows.length,0);
    }
    assert.equal((await get({field:'relayIp',value:body.context.clientIp})).rows.length,0);
    assert.equal((await get({field:'clientIp',value:body.context.peerIp})).rows.length,0);
    assert.equal((await get({rating:'unrated'})).rows.length,1);
    for(const query of ['id=alone','field=operator','field=unknown&value=x','rating=unknown'])
        assert.equal((await fetch(url+'?'+query)).status,400);
    await rows.insertMany([
        {...seed,_id:randomUUID(),questionKey:'different question',outcome:'interrupted'},
        {...seed,_id:randomUUID(),topic:'Other',questionKey:'other topic',issueSignal:true},
        {...seed,_id:randomUUID(),createdAt:new Date(Date.now()-8*86400000),feedback},
    ]);
    const insight=await (await fetch(url+'/insights?days=7')).json();
    assert.deepEqual(insight.sources,[{_id:{title:'Imports',revision:'2'},count:52,shops:2}]);
    const sourceFilter={insight:'source',days:7,end:insight.through,title:'Imports',revision:'2'};
    const cited=await get(sourceFilter),tail=cited.rows.at(-1);
    assert.equal(cited.rows.length,50);
    assert.equal((await get({...sourceFilter,before:tail.createdAt,id:tail._id})).rows.length,2);
    assert.equal((await get({...sourceFilter,edition:'Cloud',reason:'incomplete'})).rows.length,1);
    assert.equal((await get({...sourceFilter,revision:'3'})).rows.length,0);
    assert.equal((await fetch(url+'?'+new URLSearchParams({...sourceFilter,rating:'helpful'}))).status,400);
    const issue=insight.issues.find(row=>row._id===seed.topic);
    assert.equal(issue.count,53);
    assert.equal(issue.shops,2);
    assert.equal(issue.negative,52);
    assert.equal(issue.unfinished,1);
    const faq=insight.questions.find(row=>row._id===seed.questionKey);
    assert.equal(faq.count,54);
    assert.equal(faq.helpful,1);
    assert.equal(faq.unfinished,0);
    const params={insight:'issue',days:'7',end:insight.through,sample:issue.sample};
    await rows.insertOne({...seed,_id:randomUUID(),createdAt:new Date(+new Date(insight.through)+1),feedback});
    const issues=await get(params),cursor=issues.rows.at(-1);
    const rest=await get({...params,before:cursor.createdAt,id:cursor._id});
    assert.equal(issues.rows.length,50);
    assert.equal(rest.rows.length,3);
    assert.equal(new Set([...issues.rows,...rest.rows].map(r=>r._id)).size,issue.count);
    assert.ok([...issues.rows,...rest.rows].every(r=>r.feedback?.rating==='not_helpful'||r.outcome==='interrupted'));
    assert.equal((await get({...params,rating:'unrated'})).rows.length,1);
    const cloud=await (await fetch(url+'/insights?days=7&edition=Cloud')).json();
    assert.equal(cloud.issues[0].count,1);
    assert.equal(cloud.issues[0].shops,1);
    assert.equal(cloud.ratings[0].count,1);
    const cloudIssues=await get({...params,edition:cloud.edition,sample:cloud.issues[0].sample,end:cloud.through});
    assert.deepEqual(cloudIssues.rows.map(r=>r.reportedShop),['another-shop']);
    assert.equal((await fetch(url+'/insights?edition=other')).status,400);
    assert.equal((await get({...params,insight:'question',sample:faq.sample,rating:'helpful'})).rows.length,1);
    assert.equal((await fetch(url+'?'+new URLSearchParams({...params,days:'999'}))).status,400);
    assert.equal((await fetch(url+'?'+new URLSearchParams({...params,sample:randomUUID()}))).status,404);
    const summary=await (await fetch(url+'/feedback-count')).json();
    assert.equal(summary.count,54);
    await rows.insertMany([
        {...seed,_id:randomUUID(),feedback:{rating:'not_helpful'}},
        {...seed,_id:randomUUID(),feedback:{rating:'not_helpful',reason:''}},
        {...seed,_id:randomUUID(),feedback:{rating:'not_helpful',reason:'unclear'}}
    ]);
    const missing=await (await fetch(url+'/insights?days=7&reason=unspecified')).json();
    const breakdown=await (await fetch(url+'/insights?days=7')).json();
    assert.deepEqual(breakdown.reasons,[{_id:'incomplete',count:53},{_id:'unspecified',count:2},{_id:'unclear',count:1}]);
    assert.deepEqual(missing.reasons,[{_id:'unspecified',count:2}]);
    assert.deepEqual(missing.ratings,[{_id:'not_helpful',count:2}]);
    assert.equal(missing.questions[0].count,2);
    const scoped=await get({insight:'question',sample:missing.questions[0].sample,days:'7',end:missing.through,reason:missing.reason});
    assert.equal(scoped.rows.length,2);
    assert.ok(scoped.rows.every(row=>!row.feedback.reason));
    assert.equal((await get({reason:'incomplete',edition:'Cloud'})).rows.length,1);
    for(const path of ['/insights?reason=bad','?reason=bad','?reason=incomplete&rating=helpful'])
        assert.equal((await fetch(url+path)).status,400);
    const post=(path,data)=>fetch(path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)});
    await rows.updateOne({_id:first},{$set:{evaluation:{prompt:'Import?',intent:'help',expected:'Items'}}});
    const exportsUrl=base+'/api/ask-posnic/evaluations?edition=';
    assert.equal((await (await fetch(exportsUrl+'Community')).json()).length,1);
    await rows.updateOne({_id:first},{$set:{'evaluationReview.edition':'Expired'}});
    assert.deepEqual(await (await fetch(exportsUrl+'Community')).json(),[]);
    assert.deepEqual(await (await fetch(exportsUrl+'Expired')).json(),[{prompt:'Import?',intent:'help',expected:'Items'}]);
    await rows.updateOne({_id:first},{$set:{'context.shopMode':'Restaurant'}});
    const restaurantExport=await fetch(exportsUrl+'Expired&shopMode=Restaurant');
    assert.match(restaurantExport.headers.get('content-disposition'),/assist-evaluations-expired-restaurant\.json/);
    assert.deepEqual(await restaurantExport.json(),[{prompt:'Import?',intent:'help',expected:'Items'}]);
    const replayCases=await (await fetch(base+'/api/ask-posnic/evaluations?format=replay')).json();
    assert.deepEqual(replayCases,[{prompt:'Import?',intent:'help',expected:'Items',edition:'Expired',shopMode:'Restaurant'}]);
    const evaluationUrl=url+'/'+first+'/evaluation';
    const edit={prompt:'Import?',intent:'help',expected:'Items'};
    const scopeExport=async()=>(await (await fetch(base+'/api/ask-posnic/evaluations?format=replay')).json())[0];
    assert.equal((await post(evaluationUrl,{...edit,expectedOffer:'renew'})).status,200);
    assert.equal((await post(evaluationUrl,edit)).status,200);
    assert.equal((await scopeExport()).expectedOffer,'renew');
    assert.equal((await post(evaluationUrl,{...edit,expectedOffer:''})).status,200);
    assert.equal((await scopeExport()).expectedOffer,undefined);
    assert.equal((await scopeExport()).edition,'Expired');
    assert.deepEqual(await (await fetch(exportsUrl+'Expired&shopMode=Retail')).json(),[]);
    assert.equal((await fetch(exportsUrl+'Expired&shopMode=other')).status,400);
    assert.equal((await fetch(exportsUrl+'invalid')).status,400);
    const preview=await (await post(url+'/clear-preview',{})).json();
    assert.equal(preview.count,await rows.countDocuments({}));
    assert.equal(preview.negative,await rows.countDocuments({'feedback.rating':'not_helpful'}));
    assert.equal(preview.helpful,1);
    assert.equal(preview.evaluations,1);
    assert.equal((await post(url+'/clear',{through:preview.through,confirmation:''})).status,400);
    assert.equal(await rows.countDocuments({}),preview.count);
    const survivor={...seed,_id:randomUUID(),occurredAt:new Date(Date.parse(preview.through)+1),feedback:{rating:'helpful'}};
    await rows.insertOne(survivor);
    const cleared=await (await post(url+'/clear',{through:preview.through,confirmation:'CLEAR ARCHIVE'})).json();
    assert.equal(cleared.deleted,preview.count);
    assert.deepEqual(audits.slice(-2).map(entry=>entry.event),['ai_assist_archive_clear_requested','ai_assist_archive_cleared']);
    assert.equal((await post(base+'/api/ai-assist/archive',body)).status,204);
    assert.equal((await post(base+'/api/ai-assist/archive/rating',{id:first,key:'a'.repeat(64),at:body.at,rating:'not_helpful'})).status,204);
    assert.equal(await rows.countDocuments({}),1);
    const remaining=await (await fetch(url+'/insights?days=7')).json();
    assert.deepEqual(remaining.ratings,[{_id:'helpful',count:1}]);
    assert.deepEqual(remaining.issues,[]);
    assert.equal(remaining.questions[0].sample,survivor._id);
    assert.deepEqual(await (await fetch(base+'/api/ask-posnic/evaluations')).json(),[]);
    assert.equal(seed.reportedEdition,'Community');
    const unknownId=randomUUID();
    assert.equal((await post(base+'/api/ai-assist/archive',{...body,id:unknownId,at:new Date(Date.parse(preview.through)+2).toISOString(),cloud:false,subscriptionState:'unknown'})).status,204);
    assert.deepEqual((await get({edition:'Unknown'})).rows.map(row=>row._id),[unknownId]);
    const unknownInsights=await (await fetch(url+'/insights?edition=Unknown')).json();
    assert.deepEqual(unknownInsights.outcomes,[{_id:'answered',count:1}]);
});
