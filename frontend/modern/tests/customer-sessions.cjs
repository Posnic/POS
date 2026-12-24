// Run only with the isolated Test Bakery fixture and two independent logins.
const assert=require('node:assert/strict');
const puppeteer=require('../../../api/node_modules/puppeteer');

module.exports=async function customerSessions(manager,{db,origin,password},owner){
    assert.match(origin,/^http:\/\/(127\.0\.0\.1|localhost):\d+$/);
    const branches=db.collection('branches'),users=db.collection('users');
    const bakery=await branches.findOne({branch_name:'Test Bakery'});
    const account=await users.findOne({username:'bakery'});
    assert.equal(String(account._id),owner.user);
    assert.equal(String(bakery._id),owner.branch);
    const {license,_id:branch_id,branch_name}=bakery;
    const browser=await puppeteer.launch({headless:true});
    let other,cashier;
    const previous=process.env.DEMO_MODE;
    try{
        other=(await branches.insertOne({license,branch_name:'Restricted outlet',
            sales_customer_fields:['email:required']})).insertedId;
        const username='clerk'+other;
        cashier=(await users.insertOne({license,branch_id,username,activate:true,
            usertype:'cashier',password:account.password,authVersion:1,
            branch_access:[{branch_id,branch_name}],
            access:{...(process.argv.includes('--legacy-access')?{}:{setting:{read:false,write:false}}),sales:{read:true,write:true},customer:{read:true,write:true}}})).insertedId;
        const page=await browser.newPage();
        await page.setViewport({width:1366,height:768});
        process.env.DEMO_MODE='false';
        await page.goto(origin+'/public/login.html');
        await page.waitForSelector('#username',{visible:true});
        await page.evaluate(()=>{for(const id of ['username','password'])document.getElementById(id).value='';});
        await page.type('#username',username);
        await page.type('#password',password);
        await page.click('#login_button');
        await page.waitForFunction(()=>location.pathname.endsWith('dashboard.html')&&localStorage.getItem('branch_id_set'));
        process.env.DEMO_MODE=previous;
        const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/sales/keyboard-preview');
        await page.goto(origin+'/public/keyboard-sale.html');
        const session=await (await response).json();
        assert.equal(session.user,String(cashier));
        assert.equal(session.branch,owner.branch);
        assert.equal(session.canCreate,true);
        await page.waitForSelector('.layout-choice');
        await page.select('.layout-choice','keyboard');
        await page.waitForSelector('.keyboard-sale');
        const result=page.waitForResponse(r=>new URL(r.url()).pathname==='/settings/group/preferences' && r.request().method()==='PUT');
        await page.evaluate(()=>new Promise(resolve=>window.PosnicPro.put({
            url:'settings/group/preferences',data:JSON.stringify({sales_customer_fields:['address']}),
            quietStatuses:[403]
        },()=>resolve(200),xhr=>resolve(xhr.status))));
        const status=(await result).status();
        const stored=(await branches.findOne({_id:branch_id})).sales_customer_fields;
        console.log('Settings response',status,'changed',JSON.stringify(stored)!==JSON.stringify(bakery.sales_customer_fields));
        assert.equal(status,403);
        assert.deepEqual((await branches.findOne({_id:branch_id})).sales_customer_fields,bakery.sales_customer_fields);
        console.log('Separate cashier login confirmed, settings write denied');
        await require('./customer-changes.cjs')(page,db,session,manager,String(other));
        assert.deepEqual((await branches.findOne({_id:other})).sales_customer_fields,['email:required']);
    }finally{
        if(previous===undefined)delete process.env.DEMO_MODE;
        else process.env.DEMO_MODE=previous;
        await browser.close();
        if(cashier)await users.deleteOne({_id:cashier,license});
        if(other)await branches.deleteOne({_id:other,license});
    }
};
