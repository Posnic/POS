// Isolated Test Bakery only. Exercise the real lookup and save endpoints.
const assert=require('node:assert/strict');
const badge='00000000-0000-4000-8000-000000000154';
exports.seed=async (db,expanded=false,mode='required')=>{
    const team=require('../../../api/src/services/sales-team');
    const branch=await db.collection('branches').findOne({branch_name:'Test Bakery'});
    const scope=team.scope(branch.license,branch._id);
    const settings=await team.read(db,scope);
    const person={id:'000000000000000000000154',code:'S014',name:'Meena',active:true,badge};
    const people=[person];
    if(expanded){
        const names=['Aarav Shah','Anika Nair','Daniel Thomas','Fatima Khan','Hana Chen','Kiran Das','Lakshmi Raman',
            'Maya Roy','Mohammed Ali','Nina Krishnan','Ravi Paul','Sofia Lee','Vikram Patel'];
        names.forEach((name,i)=>people.push({name,active:true,code:'S'+String(i+1).padStart(3,'0'),
            id:String(i+1).padStart(24,'0'),badge:'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0')}));
    }
    await db.collection('settings').insertOne({...settings,revision:1,mode,people});
    await db.collection('branches').updateOne({_id:branch._id},{$set:{sales_team_enable:true}});
};
exports.exercise=async(page,db,session)=>{
    assert.equal(session.salesTeamEnabled,true);
    const press=k=>page.keyboard.press(k);
    const scan=async code=>{
        await press('F2');
        await page.keyboard.type(code);
        await press('Enter');
    };
    const quick=async()=>{
        await page.keyboard.down('Shift');
        await press('F9');
        await page.keyboard.up('Shift');
    };
    let writes=0,queries=0;
    page.on('request',r=>{
        const url=new URL(r.url());
        if(r.method()==='POST' && url.pathname==='/sales')writes++;
        if(r.url().toUpperCase().includes('PNSELL1-'))queries++;
    });
    const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:8000});
    await wait('.seller-trigger');
    const field='.seller-picker input[role=combobox]';
    await page.waitForSelector(field+':not([readonly])',{timeout:15000});
    await page.click('.seller-trigger');
    await wait(field);
    const option='.seller-options [role=option]';
    const names=()=>page.$$eval(option,nodes=>nodes.map(el=>el.firstChild.textContent));
    assert.equal((await names()).length,14);
    await page.keyboard.type('AN');
    assert.equal((await names()).length,7);
    if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/filter.png'});
    await press('ArrowDown');
    await press('ArrowUp');
    await press('ArrowDown');
    const second=(await names())[1];
    await press('Enter');
    await wait('.seller-trigger.assigned');
    assert.ok((await page.$eval('.seller-trigger',el=>el.textContent)).includes(second));
    await page.click('.seller-trigger');
    await page.keyboard.type('nomatch');
    await press('Enter');
    assert.equal((await names()).length,0);
    await press('Escape');
    assert.ok((await page.$eval('.seller-trigger',el=>el.textContent)).includes(second));
    assert.equal(writes,0);
    // A fresh empty ticket must still require a valid badge or explicit selection.
    await page.reload({waitUntil:'domcontentloaded'});
    await wait('.seller-trigger');
    await page.waitForSelector(field+':not([readonly])',{timeout:15000});
    await scan('Cro');
    await wait('#kb-save:enabled');
    await quick();
    await wait('.seller-picker[open]');
    assert.equal(writes,0);
    await press('Escape');
    await scan('PNSELL1-00000000-0000-4000-8000-000000000999');
    await wait('.seller-picker[open]');
    assert.equal(writes,0);
    await press('Escape');
    await page.setRequestInterception(true);
    let pending;
    page.on('request',r=>{
        if(!pending && new URL(r.url()).pathname==='/sales-team/resolve'){pending=r;return;}
        return r.continue();
    });
    await scan('PNSELL1-'+badge);
    for(let i=0;!pending && i<200;i++)await new Promise(resolve=>setTimeout(resolve,10));
    assert.ok(pending);
    await quick();
    await wait('.seller-picker[open]');
    assert.equal(writes,0);
    await pending.continue();
    await wait('.seller-trigger.assigned');
    assert.equal(await page.evaluate(()=>document.activeElement.id),'product-query');
    assert.equal(await page.$$eval('.lines > div',els=>els.length),1);
    assert.equal(queries,0);
    await wait('#kb-save:enabled');
    assert.equal(await page.$('.kb-searching'),null);
    if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/seller.png'});
    for(const [width,layout] of [[1366,'keyboard'],[1024,'modern'],[390,'grid']]){
        await page.setViewport({width,height:768});
        if(width>=1024)await page.select('.layout-choice',layout);
        else {
            await page.waitForFunction(()=>!document.querySelector('.keyboard-sale'));
            if(!await page.$eval('.seller-trigger',el=>el.getClientRects().length))await page.click('#open-cart');
        }
        await wait('.seller-trigger.assigned');
        if(layout==='keyboard'){
            await page.keyboard.down('Alt');await press('t');await page.keyboard.up('Alt');
        }else await page.click('.seller-trigger');
        await wait('.seller-picker[open]');
        const bounds=await page.$eval('.seller-picker',el=>{
            const {left,right,top,bottom}=el.getBoundingClientRect();
            return [left,right,top,bottom,el.scrollWidth-el.clientWidth];
        });
        assert.ok(bounds[0]>=0 && bounds[1]<=width && bounds[2]>=0 && bounds[3]<=768 && bounds[4]<=1);
        assert.ok(bounds[3]-bounds[2]<560);
        console.log('Seller picker',width,bounds);
        if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/picker-'+width+'.png'});
        await page.keyboard.type('s014');
        assert.equal((await names()).length,1);
        if(layout==='keyboard')await press('Enter');
        else if(layout==='modern')await page.click(option);
        else await press('Escape');
        await page.waitForSelector('.seller-picker:not([open])');
        assert.match(await page.$eval('.seller-trigger',el=>el.textContent),/Meena/);
    }
    await page.setViewport({width:1366,height:768});
    await page.select('.layout-choice','keyboard');
    await wait('#kb-save:enabled');
    await press('F2');
    assert.equal(await page.evaluate(()=>document.activeElement.id),'product-query');
    await press('F9');
    await wait('#cash[open]');
    assert.match(await page.$eval('#cash',el=>el.innerText),/Meena/);
    await press('Escape');
    await page.waitForSelector('#cash:not([open])');
    await wait('#kb-save:enabled');
    await quick();
    await page.waitForFunction(()=>!document.querySelector('.lines > div'),{timeout:10000});
    assert.equal(writes,1);
    const sales=await db.collection('sales').find({}).toArray();
    assert.equal(sales.length,1);
    const cashier=await db.collection('users').findOne({username:'bakery'});
    assert.equal(String(sales[0].user_id),String(cashier._id));
    assert.equal(sales[0].salesperson_credit.code,'S014');
    assert.equal(sales[0].salesperson_credit.via,'badge');
    assert.equal(await db.collection('stocklogs').countDocuments(),1);
    assert.equal(await page.$('.seller-trigger.assigned'),null);
    console.log('Required seller, invalid badge, correct seller, one sale, one stock movement and reset passed.');
};
