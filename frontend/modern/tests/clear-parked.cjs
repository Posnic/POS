const assert=require('node:assert/strict');
const {ObjectId}=require('../../../api/node_modules/mongodb');

exports.exercise=async ({page,db,holdCase,classicScan:classic,mobileScan:touch,capture,key,errors})=>{
    const {license,_id:branch_id}=await db.collection('branches').findOne({});
    const make=(n,overrides={})=>({
        _id:new ObjectId(),branch_id,license,sale_process:'Hold',sales_id:'TEST-'+n,
        customer_name:'Counter '+n,number_of_items:1,sales_total:40,payment_pending:40,
        payment_status:'Unpaid',items:[{item_name:'Croissant',item_quantity:1}],date:new Date(),...overrides
    });
    const interrupted=process.env.POSNIC_TEST_CLEAR_BATCH==='interrupt';
    const holds=Array.from({length:interrupted?505:25},(_,i)=>make(i+1));
    // A legacy hold belongs here. A stale alias on another branch does not.
    holds[1].branch=holds[1].branch_id;
    delete holds[1].branch_id;
    const excluded=[make(526,{license:new ObjectId()}),make(527,{branch_id:new ObjectId(),branch:branch_id}),
        make(528,{sale_process:'Add',payment_status:'Paid',payment_pending:0}),make(529,{sale_process:'KOT'})];
    const sales=db.collection('sales');
    await sales.insertMany([...holds,...excluded]);
    const snapshot=async()=>Promise.all(['sales','items','stocklogs','transaction'].map(name=>
        db.collection(name).find().sort({_id:1}).toArray()));
    const markers=()=>db.collection('settings').find({kind:'parked_sale_clearance'}).toArray();
    const before=await snapshot();
    const writes=[];
    const path='/sales/parked/clear';
    page.on('request',r=>{
        if(new URL(r.url()).pathname===path)writes.push(JSON.parse(r.postData()));
    });
    const response=()=>page.waitForResponse(r=>new URL(r.url()).pathname===path);
    if(classic){
        await page.click('#parked-tab-justified');
        await page.waitForFunction(()=>document.querySelectorAll('#parked_sales_table a').length===20);
        assert.doesNotMatch(await page.$eval('#parked_sales_table',el=>el.textContent),/Counter 527/);
        await capture('list');
        const click=async (accept,interrupt=false)=>{
            const shown=new Promise(resolve=>page.once('dialog',async dialog=>{
                const text=dialog.message();
                if(interrupt)await sales.insertOne(make(530));
                if(accept)await dialog.accept();else await dialog.dismiss();
                resolve(text);
            }));
            await page.click('#clear_all_parked_sales');
            return shown;
        };
        await click(false);
        assert.equal(writes.length,0);
        const changed=response();
        const prompt=await click(true,true);
        const rejected=await changed;
        console.log('Classic after new hold',rejected.status(),'markers',(await markers()).length,'confirmation',prompt);
        assert.equal(rejected.status(),409);
        assert.deepEqual(await markers(),[]);
        assert.ok(prompt.includes(String(holds.length)));
        await sales.deleteOne({sales_id:'TEST-530',branch_id,license});
        await page.waitForFunction(()=>!document.querySelector('#clear_all_parked_sales').disabled && !window.jQuery.active);
        await capture('changed');
        if(interrupted){
            const partial=response();
            await click(true);
            assert.equal((await partial).status(),500);
            await page.waitForFunction(()=>document.querySelectorAll('#parked_sales_table a').length===5 &&
                !document.querySelector('#clear_all_parked_sales').disabled && !window.jQuery.active);
            assert.equal((await markers()).length,500);
            await capture('remaining');
            assert.match(await click(false),/Parked sales · 5\n/);
            assert.equal(writes.length,2);
        }
        const done=response();
        await click(true);
        const result=await done;
        assert.equal((await result.json()).data.cleared,interrupted?5:25);
        await page.waitForFunction(()=>document.querySelector('#clear_all_parked_sales').disabled &&
            document.querySelectorAll('#parked_sales_table a').length===0 && !window.jQuery.active);
        assert.equal(writes.length,interrupted?3:2);
        for(const data of writes){
            assert.equal(data.confirmed,true);
            assert.match(data.revision,/^[a-f0-9]{64}$/);
        }
    }else{
        await modern({page,holdCase,touch,capture,key,writes,response,markers,sales,interrupted});
    }
    const stored=await markers();
    assert.equal(stored.length,holds.length);
    assert.deepEqual(stored.map(row=>String(row.parked_sale_id)).sort(),holds.map(row=>String(row._id)).sort());
    assert.ok(stored.every(row=>row.license.equals(license)&&row.branch_id.equals(branch_id)&&row.cleared_by));
    assert.deepEqual(await snapshot(),before);
    await capture('empty');
    assert.deepEqual(errors,[]);
    console.log('PASS',holdCase,'20 displayed,',holds.length,'hidden, four excluded, sales, items, logs and ledger unchanged');
};

async function modern({page,holdCase,touch,capture,key,writes,response,markers,sales,interrupted}){
    const locale=process.env.POSNIC_TEST_HOLD_LANG||'_english';
    const labels=require('../../../languages/'+locale+'.json');
    const format=n=>page.evaluate(v=>new Intl.NumberFormat(document.documentElement.lang).format(v),n);
    let count=await format(interrupted?505:25);
    const lost=holdCase==='--hold-clear-lost';
    if(touch){
        await page.setViewport({width:390,height:768,hasTouch:true});
        await page.tap('#open-cart');
    }
    const press=async selector=>{
        if(touch)return page.tap(selector);
        for(let i=0;i<32;i++){
            if(await page.evaluate(s=>document.activeElement.matches(s),selector))return key('Enter');
            await key('Tab');
        }
        assert.fail('Unreachable '+selector);
    };
    await page.focus('#parked');
    await press('#parked');
    const full=()=>page.waitForFunction(()=>document.querySelectorAll('#parked-list div button').length===20);
    await full();
    assert.doesNotMatch(await page.$eval('#parked-list',el=>el.textContent),/Counter 527/);
    await capture('list');
    async function review(){
        await press('#clear-parked');
        await page.waitForSelector('#hide-parked:enabled',{visible:true});
        assert.equal(await page.$eval('#clear-scope',el=>el.textContent),'Test Bakery · '+labels.lang_hold_clear_count+' · '+count);
        assert.equal(await page.evaluate(()=>document.activeElement.id),'keep-parked');
        assert.equal(await page.$eval('#clear-effect',el=>el.textContent),labels.lang_hold_clear_effect);
        assert.equal(await page.$eval('#hide-parked',el=>el.textContent),labels.lang_hold_clear_action);
        assert.equal(await page.$eval('#keep-parked',el=>el.textContent),labels.lang_hold_clear_keep);
    }
    await review();
    await capture('review');
    const viewport=page.viewport();
    try{
        await page.setViewport({...viewport,width:320,height:640});
        await capture('clear-320');
        assert.ok(await page.$eval('#clear-parked-confirm',el=>el.scrollWidth<=el.clientWidth+1 &&
            [...el.querySelectorAll('button')].every(b=>b.scrollWidth<=b.clientWidth+1 && b.offsetHeight>=44)));
    }finally{await page.setViewport(viewport);}
    if(touch)await page.tap('#keep-parked');else await key('Escape');
    await page.waitForFunction(()=>document.activeElement.id==='clear-parked');
    assert.equal(writes.length,0);
    await review();
    if(!lost&&!touch){
        // Retain the count but change one of the original holds before confirming.
        await sales.updateOne({sales_id:'TEST-1'},{$set:{updated_date:new Date()}});
        const changed=response();
        await press('#hide-parked');
        assert.equal((await changed).status(),409);
        await page.waitForFunction(text=>document.querySelector('#parked-list [aria-live]').textContent.includes(text),{},labels.lang_hold_clear_changed);
        assert.deepEqual(await markers(),[]);
        await capture('changed');
        await sales.updateOne({sales_id:'TEST-1'},{$unset:{updated_date:''}});
        await full();
        await review();
    }
    if(interrupted){
        const partial=response();
        const attempts=writes.length;
        await press('#hide-parked');
        assert.equal((await partial).status(),500);
        await page.waitForFunction(text=>document.querySelectorAll('#parked-list div button').length===5 &&
            document.querySelector('#parked-list [aria-live]').textContent.includes(text),{},labels.lang_hold_clear_unknown);
        assert.equal((await markers()).length,500);
        assert.equal(await page.evaluate(()=>document.activeElement.id),'close-parked');
        await capture('remaining');
        count=await format(5);
        await review();
        await capture('remaining-review');
        await press('#keep-parked');
        assert.equal(writes.length,attempts+1);
        await review();
    }
    const done=response();
    const prior=writes.length;
    await press('#hide-parked');
    const reply=await done;
    assert.equal(reply.status(),lost?503:200);
    assert.equal(writes.length,prior+1);
    assert.equal(writes.at(-1).confirmed,true);
    assert.match(writes.at(-1).revision,/^[0-9a-f]{64}$/);
    await page.waitForFunction(text=>document.querySelector('#parked-list [aria-live]').textContent.includes(text),{},labels.lang_hold_empty);
    assert.equal(await page.$eval('#clear-parked',el=>el.hidden),true);
    assert.equal(await page.$eval('#parked-list [aria-live]',el=>el.textContent),(lost?labels.lang_hold_clear_unknown:labels.lang_hold_clear_hidden+' · '+count)+' '+labels.lang_hold_empty);
    await capture('result');
    await press('#reload-parked');
    await page.waitForFunction(text=>document.querySelector('#parked-list [aria-live]').textContent===text,{},labels.lang_hold_empty);
    assert.equal(writes.length,prior+1);
}
