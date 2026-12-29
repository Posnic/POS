const assert=require('node:assert/strict');
const path=require('node:path');

// Lose the connection before submission or after the server saves. A new page
// must offer the existing journal entry, never an empty editable basket.
module.exports=async function reopen(page,db,open){
    const press=k=>page.keyboard.press(k);
    const shot=async name=>{
        if(process.env.BOARD)await page.screenshot({path:path.join(process.env.BOARD,name+'.png')});
    };
    const counts=()=>Promise.all(['sales','stocklogs'].map(name=>db.collection(name).countDocuments()));
    const pending=()=>page.evaluate(()=>Object.keys(localStorage)
        .filter(k=>k.startsWith('posnic.order-journal.v1:'))
        .map(k=>JSON.parse(localStorage.getItem(k))).filter(x=>x.state==='pending'));
    const layout=process.argv.includes('--modern')?'modern':process.argv.includes('--touch')?'grid':'keyboard';
    await page.select('.layout-choice',layout);
    await press('F2');await page.keyboard.type('Cro');await press('Enter');
    await page.waitForSelector('#kb-save:enabled');
    await press('F9');await page.waitForSelector('#cash-given',{visible:true});
    const split=process.argv.includes('--checkout') && process.argv.includes('--upi');
    if(split){
        await page.click('#split-toggle');
        await page.waitForSelector('#split-panel input:focus');
        await page.keyboard.type('15');await press('Tab');await page.keyboard.type('10');await press('Enter');
        await page.waitForSelector('#cash-given:focus');
    }
    await page.keyboard.down('Control');await press('a');await page.keyboard.up('Control');
    await page.keyboard.type('100');
    await press('Enter');
    assert.equal(await page.evaluate(()=>document.activeElement.id),'confirm');
    // A split first rechecks prices. Interrupt only the following submission.
    const saved=process.argv.includes('--reopen-saved');
    const beforeRetry=saved?[1,1]:[0,0];
    const connection=split || saved?await page.createCDPSession():null;
    if(connection){
        await connection.send('Fetch.enable',{patterns:[{urlPattern:'*/sales',requestStage:saved?'Response':'Request'}]});
        connection.on('Fetch.requestPaused',({requestId,request})=>request.method==='POST'
            ? connection.send('Fetch.failRequest',{requestId,errorReason:'InternetDisconnected'})
            : connection.send('Fetch.continueRequest',{requestId}));
    }else await page.setOfflineMode(true);
    try{
        await press('Enter');
        await page.waitForSelector('#cash[data-retrying]',{timeout:24000});
        await shot('pending-offline');
    }catch(error){
        await shot('pending-failure');
        throw error;
    }finally{
        if(connection)await connection.detach();
        else await page.setOfflineMode(false);
    }
    const stored=await pending();
    assert.equal(stored.length,1);
    assert.deepEqual(stored[0].money,{currency:'INR',digits:2});
    assert.ok(!Object.hasOwn(stored[0].payload,'money'));
    assert.deepEqual(await counts(),beforeRetry);
    const original=saved?await db.collection('sales').findOne():null;
    for(const [lang,width,height] of [['ar',390,844],['en',1366,768],['ta',1024,768]]){
        await page.setViewport({width,height});
        await page.evaluate(l=>localStorage.setItem('language_code',l),lang);
        await open();
        await page.waitForSelector('.sale-recovery');
        const dict=require('../../../languages/'+(lang==='en'?'_english':lang)+'.json');
        const view=await page.evaluate(()=>({
            dir:document.dir,focus:document.activeElement.matches('[data-sale-entry]'),
            name:document.activeElement.textContent,overflow:document.documentElement.scrollWidth-innerWidth
        }));
        assert.equal(view.dir,lang==='ar'?'rtl':'ltr');
        assert.ok(view.focus && view.name.includes(dict.lang_view) && view.name.includes(dict.lang_pending_submissions) && view.overflow<=1,JSON.stringify(view));
        assert.equal(await page.$('#product-query'),null);
        assert.equal(await page.$eval('#notice',el=>el.textContent),dict.lang_business_status_unconfirmed);
        const hint='.pending-review [data-sale-entry] kbd';
        await page.waitForSelector(hint,{visible:true,timeout:3000});
        await press('Tab');
        await page.waitForSelector(hint,{hidden:true,timeout:3000});
        await page.keyboard.down('Shift');await press('Tab');await page.keyboard.up('Shift');
        assert.ok(await page.evaluate(()=>document.activeElement.matches('[data-sale-entry]')));
        await shot('pending-'+lang);
    }
    const denied=[];
    function checkProvider(res){
        if(new URL(res.url()).pathname.endsWith('/messaging/email') && res.status()===403)denied.push(res.status());
    }
    page.on('response',checkProvider);
    await press('Enter');
    await page.waitForSelector('#desktop-pending-orders',{visible:true,timeout:60000});
    assert.deepEqual(await counts(),beforeRetry);
    const retry='#desktop-order-recovery[open] section button';
    await page.waitForSelector(retry,{visible:true,timeout:10000});
    assert.equal(await page.evaluate(()=>document.activeElement.id),'desktop-recovery-title');
    assert.ok(!new URL(page.url()).searchParams.has('reviewPending'));
    await press('Enter');
    assert.deepEqual(await counts(),beforeRetry);
    await press('Tab');
    assert.ok(await page.evaluate(s=>document.activeElement.matches(s),retry));
    const summary=await page.evaluate(()=>{
        const section=document.querySelector('#desktop-order-recovery section');
        return {total:section.querySelector('bdi').textContent,when:section.querySelector('time').dateTime,visible:section.querySelector('time').textContent};
    });
    assert.equal(summary.when,new Date(stored[0].createdAt).toISOString());
    assert.ok(summary.visible && summary.visible!==summary.when);
    assert.equal(summary.total,new Intl.NumberFormat('ta',{style:'currency',currency:'INR'}).format(40));
    const tamil=require('../../../languages/ta.json');
    await page.waitForFunction((title,button)=>document.querySelector('#desktop-recovery-title').textContent===title &&
        document.activeElement.textContent===button,{timeout:10000},tamil.lang_pending_submissions,tamil.lang_retry);
    const cash=await page.$$eval('#desktop-order-recovery .recovery-cash bdi',els=>els.map(el=>el.textContent));
    assert.deepEqual(cash,(split?[15,15,10,100,85]:[100,60]).map(n=>new Intl.NumberFormat('ta',{style:'currency',currency:'INR'}).format(n)));
    assert.ok((await page.$eval('.recovery-cash',el=>el.textContent)).includes(tamil.lang_captain_change_to_return));
    if(split){
        const names=await page.$$eval('.recovery-cash > div:first-child [data-t]',els=>els.map(el=>el.textContent));
        assert.deepEqual(names,[tamil.lang_cash,tamil.lang_card,tamil.lang_upi]);
    }
    await shot('pending-review');
    const request=page.waitForRequest(r=>new URL(r.url()).pathname==='/sales' && r.method()==='POST',{timeout:10000});
    await press('Enter');
    assert.deepEqual(JSON.parse((await request).postData()),stored[0].payload);
    await page.waitForFunction(()=>document.querySelector('#desktop-pending-orders').hidden,{timeout:12000});
    assert.equal((await pending()).length,0);
    assert.deepEqual(await counts(),[1,1]);
    const sale=await db.collection('sales').findOne({});
    if(saved)assert.equal(String(sale._id),String(original._id));
    assert.deepEqual([sale.cash_received,sale.change_due],[100,split?85:60]);
    await page.waitForSelector('#recovery-new-sale:focus',{visible:true,timeout:10000});
    assert.equal(await page.$eval('#desktop-recovery-title',el=>el.textContent),tamil.lang_submission_saved);
    assert.equal(await page.$eval('#recovered-sale-number',el=>el.textContent),String(sale.sales_id));
    await shot('pending-confirmed');
    if(saved){
        assert.equal(await page.$eval('#recovered-original-sale',el=>el.innerText),tamil.lang_original_sale_found);
        assert.ok(await page.$('#recovery-new-sale[aria-describedby~="recovered-original-sale"]'));
        assert.deepEqual(sale,original);
    }else assert.equal(await page.$('#recovered-original-sale'),null);
    page.off('response',checkProvider);
    assert.deepEqual(denied,[],'Unrelated provider permission error during checkout recovery');
    const viewport=page.viewport();
    await page.setViewport({...viewport,width:320,height:568});
    await shot('pending-confirmed-320');
    const bounds=await page.evaluate(()=>{
        const dialog=document.querySelector('#desktop-order-recovery');
        const fits=el=>{
            const b=el.getBoundingClientRect();
            return b.left>=0 && b.right<=innerWidth+1 && b.top>=0 && b.bottom<=innerHeight+1;
        };
        const [next,close]=[...dialog.querySelectorAll('a,button')].map(el=>{
            const box=el.getBoundingClientRect();
            assertTarget(el,box);
            return box;
        });
        function assertTarget(el,box){
            if(box.height<44 || !el.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2)))
                throw Error('Confirmation action is obstructed or too small');
        }
        return {
            stacked:next.bottom<close.top && Math.abs(next.width-close.width)<1,
            overflow:dialog.scrollWidth-dialog.clientWidth,
            visible:[...dialog.querySelectorAll('h4,bdi,p,a,button')].every(fits),
            focus:document.activeElement.id
        };
    });
    assert.ok(bounds.visible && bounds.stacked && bounds.overflow<=1 && bounds.focus==='recovery-new-sale',JSON.stringify(bounds));
    await page.setViewport(viewport);
    console.log('STATE replay of existing sale',saved,'record counts',await counts());
    await Promise.all([page.waitForNavigation({waitUntil:'domcontentloaded'}),press('Enter')]);
    await page.waitForSelector('#product-query:focus',{visible:true,timeout:15000});
    assert.equal(await page.$eval('.layout-choice',el=>el.value),layout);
    if(process.argv.includes('--recovered-preview')){
        const action='#recovered-receipt';
        const calls=[];
        const watch=req=>{
            const url=new URL(req.url());
            if(url.pathname.endsWith('/sales/keyboard-receipt'))calls.push(JSON.parse(req.postData()));
        };
        page.on('request',watch);
        assert.equal(await page.$eval(action+' bdi',el=>el.textContent),'#'+sale.sales_id);
        assert.equal(await page.evaluate(()=>sessionStorage.getItem('posnic.recovered-receipt.v1')),null);
        if(layout==='grid')await page.click('.coupon-more summary');
        else {await page.keyboard.down('Alt');await press('a');await page.keyboard.up('Alt');}
        for(let i=0;i<30 && !(await page.$(action+':focus'));i++)await press('Tab');
        await page.waitForSelector(action+':focus',{timeout:3000});
        await shot('receipt-shortcut');
        assert.ok(await page.$eval(action,el=>{
            const r=el.getBoundingClientRect(),number=el.querySelector('bdi');
            return el.scrollWidth<=el.clientWidth+1 && r.height>=44 &&
                number.getBoundingClientRect().height<32 && el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
        }));
        assert.equal(calls.length,0);
        await press('Enter');
        await page.waitForSelector('#saved-receipt[open] iframe',{timeout:15000,visible:true});
        await shot('receipt-open');
        assert.equal(calls.length,1);
        assert.equal(calls[0].saleId,String(sale._id));
        assert.equal(calls[0].receiptCopy,true);
        if(process.argv.includes('--recovered-papers') && process.env.BOARD)await recoveredPapers(page,sale);
        if(process.argv.includes('--print-recovered')){
            assert.equal(new URL(page.url()).hostname,'127.0.0.1');
            await page.evaluate(()=>{
                window.copyCalls=[];
                window.PosnicPro.receiptDesigner.print=async (html,format,options)=>{
                    window.copyCalls.push({id:options.receiptLog.saleId,format,contains:html.includes(options.receiptLog.saleId)});
                    return {saved:true};
                };
            });
            await page.waitForSelector('#saved-receipt .receipt-output button:enabled',{visible:true});
            await page.keyboard.down('Control');await press('p');await page.keyboard.up('Control');
            await page.waitForFunction(()=>window.copyCalls.length,{timeout:10000});
            const printed=await page.evaluate(()=>window.copyCalls);
            assert.equal(printed.length,1);
            assert.equal(printed[0].id,sale.sales_id);
            assert.equal(printed[0].contains,true);
            assert.equal(calls.length,2);
            console.log('STATE simulated authorized reprint',printed.length,printed[0].format);
            await shot('receipt-simulated');
        }
        if(process.argv.includes('--revoke-copy')){
            assert.equal(new URL(page.url()).hostname,'127.0.0.1');
            const users=db.collection('users');
            const owner=await users.findOne({username:'bakery'},{projection:{usertype:1,access:1}});
            const restricted={usertype:'cashier','access.pos.reprint_receipt':false};
            await page.evaluate(()=>{
                window.copyCalls=0;
                window.PosnicPro.receiptDesigner.print=()=>{window.copyCalls++;throw Error('unexpected print');};
            });
            assert.equal((await users.updateOne({_id:owner._id},{$set:restricted})).modifiedCount,1);
            try{
                await page.click('#saved-receipt .receipt-output button');
                await page.waitForSelector(action+'[hidden]',{timeout:10000});
                assert.equal(await page.evaluate(()=>window.copyCalls),0);
                await shot('receipt-revoked');
            }finally{
                const restore={};
                for(const key of ['usertype','access']){
                    if(Object.hasOwn(owner,key))(restore.$set??={})[key]=owner[key];
                    else (restore.$unset??={})[key]='';
                }
                assert.equal((await users.updateOne({_id:owner._id,...restricted},restore)).matchedCount,1);
            }
        }else await press('Escape');
        await page.waitForSelector('#saved-receipt[open]',{hidden:true,timeout:4000});
        await press('F2');
        page.off('request',watch);
    }
    await page.keyboard.type('Cro');await press('Enter');
    await page.waitForSelector('#kb-save:enabled',{timeout:12000});
    assert.deepEqual(await counts(),[1,1]);
    await shot('pending-next');
    if(layout==='grid'){
        for(const width of [960,1024,1366]){
            await page.setViewport({width,height:768});
            const header=await page.evaluate(()=>{
                const top=document.querySelector('.layout-choice').closest('header');
                const controls=[...top.querySelectorAll('button,select')].filter(el=>el.offsetWidth>0);
                const centers=controls.map(el=>{
                    const box=el.getBoundingClientRect();
                    return box.top+box.height/2;
                });
                return {height:top.offsetHeight,spread:Math.max(...centers)-Math.min(...centers),
                    overflow:top.scrollWidth-top.clientWidth,classic:controls.some(el=>el.id==='classic')};
            });
            console.log('Touch header',width,header);
            await shot('touch-header-'+width);
            assert.ok(header.classic && header.spread<=2 && header.overflow<=1,JSON.stringify(header));
        }
    }
    console.log('Next item accepted after recovery in',layout);
    console.log('Offline reopen, localized handoff, one intentional retry and one sale and stock entry passed');
};

async function recoveredPapers(page,sale){
    const {fitDocument}=require('../../../src/receipt-page-layout.js');
    await page.evaluate(()=>{
        window.proofCopies=[];
        window.PosnicPro.receiptDesigner.print=async (html,format,options)=>{
            window.proofCopies.push({html,format,id:options.receiptLog.saleId});
            return {saved:true};
        };
    });
    const selector='#saved-receipt label select';
    const copies=[];
    for(const format of ['58','80','112']){
        await page.select(selector,format);
        console.log('STATE selected paper',format);
        await page.waitForSelector('#saved-receipt .receipt-output button:enabled',{visible:true,timeout:8000});
        await page.click('#saved-receipt .receipt-output button');
        await page.waitForFunction(f=>window.proofCopies.at(-1)?.format===f,{timeout:10000},format);
        const {html,id}=await page.evaluate(()=>window.proofCopies.at(-1));
        assert.equal(id,sale.sales_id);
        assert.ok(html.includes(id));
        copies.push({html,format});
    }
    assert.equal(await page.evaluate(()=>window.proofCopies.length),copies.length);
    const proof=await page.browser().newPage();
    try{
        await proof.setRequestInterception(true);
        proof.on('request',req=>/^(data:|blob:|about:)/.test(req.url())?req.continue():req.abort());
        for(const {html,format} of copies){
            await proof.setViewport({width:Math.ceil(+format*96/25.4),height:640});
            await proof.setContent(html);
            await proof.evaluate(async()=>{await document.fonts.ready;});
            const paper=await proof.evaluate('('+fitDocument.toString()+')(document,{savePdf:true,roll:"'+format+'"})');
            console.log('STATE paper',format,paper);
            await proof.pdf({path:path.join(process.env.BOARD,'recovered-'+format+'.pdf'),width:paper.width/25400+'in',
                height:paper.height/25400+'in',preferCSSPageSize:false,printBackground:true});
            assert.equal(paper.width,({'58':58000,'80':72000,'112':112000})[format]);
        }
    }finally{await proof.close();}
}
