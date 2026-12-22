'use strict';
const assert=require('node:assert/strict');

module.exports=async({page,db,recorded,capture,compact,fixture,key,mode,press,restart})=>{
    const kind=process.env.POSNIC_TEST_EXCHANGE_SETTLE;
    const lost=!!process.env.POSNIC_TEST_EXCHANGE_LOST;
    const reload=!!process.env.POSNIC_TEST_EXCHANGE_RELOAD;
    const mixed=!!process.env.POSNIC_TEST_EXCHANGE_UNITS;
    if(mixed)await db.collection('items').updateOne({name:'Cinnamon Roll'},{$set:{
        available_quantity:7,quantity:7,selling_units:[{unit:'Box',factor:6,price:300,whole_units:true}]
    }});
    if(mixed)await db.collection('items').updateOne({name:'Sourdough'},{$set:{
        unit:'kg',item_weight_machine_based:true,quantity:100,available_quantity:100
    }});
    const [discount,difference,price,label]=mixed?['',366.5,402.5,'Collect cash']:{
        refund:['25.01',1.01,34.99,'Give cash back'],even:['24',0,36,'Even exchange'],collect:['',24,60,'Collect cash']
    }[kind];
    const swap='#start-exchange',search='#exchange input[type=search]',match='#exchange .matches button';
    const action='#exchange .primary',back='#exchange footer button:first-child';
    const requests=[];
    const track=r=>{
        const path=new URL(r.url()).pathname;
        if(path.includes('/modern/exchange-'))requests.push([path,JSON.parse(r.postData()).idempotencyKey]);
    };
    page.on('request',track);
    const catalog=await db.collection('items').findOne({name:'Cinnamon Roll'});
    const snapshot=()=>Promise.all(['sales','items','cashregister','stocklogs'].map(name=>
        db.collection(name).find({}).sort({_id:1}).toArray()));
    const initial=await snapshot();
    await capture('exchange-entry');
    await press(swap);
    await page.waitForSelector(search,{visible:true,timeout:7000});
    await key('Escape');
    await page.waitForSelector('#exchange:not([open])');
    assert.deepEqual(await snapshot(),initial);
    await press(swap);
    await page.waitForSelector(search,{visible:true,timeout:7000});
    await page.type(search,'Cinna');
    await page.waitForSelector(match,{visible:true,timeout:7000});
    await capture('exchange-match');
    await press(match);
    if(mixed){
        const box='#unit-options button:nth-child(2)';
        await page.waitForSelector(box,{visible:true});
        await capture('exchange-box');
        await press(box);
        await page.waitForSelector('#exchange .replacements>div',{visible:true});
        await page.type(search,'Cinna');
        await page.waitForSelector(match,{visible:true});
        await press(match);
        await page.waitForSelector(box,{visible:true});
        assert.equal(await page.$eval(box,b=>b.disabled),true);
        await press('#unit-options button:first-child');
        await page.waitForSelector('#exchange .replacements>div:nth-child(2)',{visible:true,timeout:4000});
        assert.deepEqual(await page.$$eval('#exchange .replacements button:last-child',buttons=>buttons.map(b=>b.disabled)),[true,true]);
        await page.type(search,'Sourdough');
        await page.waitForSelector(match,{visible:true});
        await capture('exchange-found');
        await press(match);
        await capture('exchange-open');
        await page.waitForSelector('#measured',{visible:true,timeout:4000});
        if(process.env.POSNIC_TEST_EXCHANGE_SCALE){
            assert.ok(await page.$eval('#measured',e=>e.readOnly));
            await page.waitForFunction(()=>document.querySelector('#measured').value==='0.305');
            await page.waitForSelector('#set-weight:enabled');
            await capture('exchange-stable');
            await page.waitForFunction(()=>!document.querySelector('#measured').value);
            assert.ok(await page.$eval('#set-weight',e=>e.disabled));
            await capture('exchange-stale');
            await press('#manual');
            await press('#scale');
            await page.waitForFunction(()=>document.querySelector('#measured').value==='0.305');
        }else await page.type('#measured','0.25');
        await page.waitForSelector('#set-weight:enabled',{timeout:5000});
        await press('#set-weight');
        await page.waitForSelector('#exchange .measured button',{visible:true});
        await press('#exchange .measured button');
        await page.waitForSelector('#measured',{visible:true});
        await page.$eval('#measured',el=>el.select());
        await page.type('#measured','0.5');
        await page.waitForSelector('#set-weight:enabled',{timeout:5000});
        await capture('exchange-weigh');
        await press('#set-weight');
        await page.waitForFunction(()=>document.querySelector('#exchange .measured button').innerText.includes('0.5'));
    }
    await page.waitForSelector('#exchange .replacements button');
    if(discount)await page.type('#exchange .reduction input',discount);
    await capture('exchange-basket');
    await press(action);
    const ready=()=>page.waitForSelector('#exchange .difference',{visible:true,timeout:7000});
    await ready();
    assert.ok((await page.$eval('#exchange .difference',el=>el.innerText)).includes(label));
    await press(back);
    assert.equal(await page.$eval('#exchange .reduction input',el=>el.value),discount);
    await press(action);
    await ready();
    if(compact){
        const contrast=require('./contrast.cjs');
        const names=await page.evaluate(()=>Object.keys(PosnicPro.themeManager.presets));
        for(const preset of [...names,'custom']){
            await page.evaluate(async name=>{
                document.documentElement.dir=name==='custom'?'rtl':'ltr';
                PosnicPro.themeManager.applyTheme({preset:name,overrides:name==='custom'?
                    {primaryColor:'#006455',bodyBg:'#edf5f1',fontSize:17}:{}});
                await document.fonts.ready;
            },preset);
            assert.ok(await contrast(page,action)>=4.5,preset);
            assert.ok(await page.$eval('#exchange',el=>el.scrollWidth<=el.clientWidth+1 &&
                [...el.querySelectorAll('footer button')].every(b=>b.offsetHeight>=44 && b.scrollWidth<=b.clientWidth+1)),preset);
            if(['dark','custom'].includes(preset))await capture('exchange-'+preset);
        }
        console.log('PASS exchange controls',names.length,'themes plus custom RTL');
        await page.evaluate(()=>{
            document.documentElement.dir='ltr';
            PosnicPro.themeManager.applyTheme({preset:'default'});
        });
    }
    await capture('exchange-review');
    assert.deepEqual(await snapshot(),initial);
    const interruption=process.env.POSNIC_TEST_EXCHANGE_STOP;
    if(interruption)await db.command({collMod:'sales',validator:interruption==='insert'?
        {exchange_origin:{$exists:false}}:{'exchange_origin.completed':{$ne:true}}});
    await press(action);
    if(['manager','card'].includes(mode)){
        const pin='#refund-approval input';
        await page.waitForSelector(pin,{visible:true,timeout:5000});
        await capture('exchange-manager');
        await page.type(pin,fixture.managerPin);
        await key('Enter');
        await page.waitForFunction(()=>document.querySelector('#refund-approval [role=alert]').innerText.includes('declined'));
        assert.equal(requests.length,0);
        if(mode==='card')await page.select('#refund-approval select','card');
        await page.type(pin,mode==='card'?fixture.managerCard:fixture.managerPin);
        await key('Enter');
    }
    if(interruption){
        await page.waitForFunction(()=>document.querySelector('#exchange-heading').innerText==='Exchange needs review',{timeout:12000});
        await db.command({collMod:'sales',validator:{}});
        await capture('interrupted');
        const frozen=await snapshot();
        const original=frozen[0].find(b=>b.items_return?.length);
        const returned=original.items_return[0].returnArray;
        const journal=await db.collection('sale_exchange_commands').findOne({});
        assert.ok((await page.$eval('#exchange',d=>d.innerText)).includes(returned.returnId));
        console.log('Interrupted',interruption,journal.state,'bills',frozen[0].length,'return',returned.returnId,
            'replacement stock',frozen[1].find(i=>i.name==='Cinnamon Roll').available_quantity,
            'logs',frozen[3].length-initial[3].length,'drawer rows',frozen[2].map(r=>r.register_sales?.length));
        assert.equal(frozen[0].length,interruption==='insert'?1:2);
        await page.reload();
        await page.waitForFunction(()=>document.querySelector('#exchange[open] .primary')?.innerText==='Check exchange',{timeout:15000});
        await press(action);
        await page.waitForFunction(()=>document.querySelector('#exchange').getAttribute('aria-busy')==='false'&&
            document.querySelector('#exchange [role=alert]').textContent.length>0,{timeout:7000});
        const summary=await page.$eval('#exchange .summary',el=>el.innerText);
        assert.ok(summary.includes('36.00'),summary);
        assert.equal(summary.includes('Proposed amounts only'),false);
        if(interruption==='insert')assert.ok(!summary.includes('1.01')&&!summary.includes('34.99'));
        await capture('checked');
        assert.deepEqual(await snapshot(),frozen);
        assert.deepEqual(requests.map(r=>r[0]),['/sales/modern/exchange-confirm','/sales/modern/exchange-status']);
        assert.equal(requests[0][1],requests[1][1]);
        assert.ok((await page.$eval('#exchange',d=>d.innerText)).includes(returned.returnId));
        assert.equal(await page.$eval('#exchange .difference bdi',el=>el.innerText),interruption==='insert'?'Cash refund recorded':'Net cash out');
        if(interruption==='insert'){
            assert.equal(frozen[1].find(i=>i.name===catalog.name).available_quantity,catalog.available_quantity);
            assert.equal(frozen[3].length,initial[3].length+1);
            assert.equal(journal.state,'cash_review');
            assert.equal(await page.$eval(action,b=>b.innerText),'Keep return only');
            assert.equal(await page.$eval(back,b=>b.disabled),true);
            await key('Escape');
            assert.ok(await page.$eval('#exchange',d=>d.open));
            const pin='#refund-approval input';
            await press(action);
            await page.waitForSelector(pin,{visible:true,timeout:5000});
            assert.match(await page.$eval('#refund-approval p',p=>p.innerText),/36[.]00/);
            await capture('manager');
            await key('Escape');
            assert.deepEqual(await snapshot(),frozen);
            await press(action);
            await page.waitForSelector(pin,{visible:true});
            if(compact)await page.select('#refund-approval select','card');
            await page.type(pin,compact?fixture.managerCard:fixture.managerPin);
            await key('Enter');
            if(process.env.POSNIC_TEST_KEEP_LOST){
                await page.waitForFunction(()=>document.querySelector('#exchange .primary').innerText==='Check exchange',{timeout:8500});
                const paid=await snapshot();
                await capture('lost-return');
                await page.reload();
                await page.waitForSelector('#exchange[open] .primary',{visible:true,timeout:10000});
                await press(action);
                await page.waitForSelector('#exchange .primary[hidden]',{timeout:7000});
                assert.deepEqual(requests[3],['/sales/modern/exchange-status',requests[0][1]]);
                assert.deepEqual(await snapshot(),paid);
            }
            await page.waitForFunction(()=>document.querySelector('#exchange-heading').innerText==='Return kept. No replacement sale.',{timeout:8500});
            await capture('kept');
            assert.deepEqual(requests[2],['/sales/modern/exchange-return-only',requests[0][1]]);
            assert.equal(requests.length,process.env.POSNIC_TEST_KEEP_LOST?4:3);
            const kept=await snapshot();
            assert.deepEqual(kept.slice(1),frozen.slice(1));
            assert.equal(kept[0].length,1);
            const receipt=kept[0][0];
            const record=receipt.items_return[0].returnArray;
            assert.equal(record.exchange_resolution.outcome,'return_only');
            assert.ok(record.exchange_resolution.approved_by);
            assert.equal(record.exchange_resolution.replacement_id,String(journal.replacement));
            assert.equal(record.exchange,undefined);
            assert.equal(receipt.items_return_total,36);
            assert.equal((await db.collection('sale_exchange_commands').findOne({})).state,'returned');
            await press(back);
            await page.waitForSelector('#exchange:not([open])');
            await page.reload();
            await page.waitForSelector('#sale-cart',{timeout:10000});
            assert.equal(await page.$('#exchange[open]'),null);
            assert.deepEqual(await snapshot(),kept);
            console.log('PASS manager kept one refund 36, restored stock, no cash, stock or sale replay on reload');
            return;
        }
        assert.equal(journal.state,'linking');
        assert.equal(frozen[1].find(i=>i.name===catalog.name).available_quantity,catalog.available_quantity-1);
        assert.equal(frozen[3].length,initial[3].length+2);
        assert.ok(await page.$eval('#exchange',el=>el.scrollWidth<=el.clientWidth+1&&
            el.querySelector('footer').getBoundingClientRect().bottom<=innerHeight));
        assert.equal(await page.$eval(action,b=>b.innerText),'Finish linking receipts');
        await press(action);
        await page.waitForFunction(()=>document.querySelector('#exchange-heading').innerText==='Exchange recorded',{timeout:8000});
        await capture('linked');
        assert.deepEqual(requests[2],['/sales/modern/exchange-links',requests[0][1]]);
        assert.equal(requests.length,3);
        const complete=await snapshot();
        assert.deepEqual(complete.slice(1),frozen.slice(1));
        const bill=complete[0].find(b=>b.exchange_origin);
        assert.ok(require('../../../api/src/services/exchange-receipts').verified(complete[0].find(b=>!b.exchange_origin),bill));
        assert.equal((await db.collection('sale_exchange_commands').findOne({})).state,'done');
        console.log('PASS both links repaired, no payment or stock replay');
        return;
    }
    if(lost){
        await page.waitForFunction(()=>document.querySelector('#exchange .primary').innerText==='Check exchange',{timeout:10000});
        await key('Escape');
        assert.ok(await page.$eval('#exchange',d=>d.open));
        await capture('exchange-unknown');
        const paid=await snapshot();
        if(reload){
            assert.equal(await page.evaluate(()=>window.dispatchEvent(new Event('beforeunload',{cancelable:true}))),true);
            if(process.env.POSNIC_TEST_EXCHANGE_RESTART)page=await restart(track);
            else await page.reload();
            await page.waitForFunction(()=>document.querySelector('#exchange[open] .primary')?.innerText==='Check exchange',{timeout:15000});
            await capture('exchange-recovered');
            assert.equal(requests.length,1);
        }
        if(process.env.POSNIC_TEST_EXCHANGE_RESTART)await page.click(action);
        else await press(action);
        await page.waitForSelector('#exchange .primary[hidden]',{timeout:8000});
        assert.deepEqual(await snapshot(),paid);
    }
    await page.waitForFunction(()=>document.querySelector('#exchange-heading').innerText==='Exchange recorded',{timeout:10000});
    if(lost){
        assert.ok((await page.$eval('#exchange [role=alert]',el=>el.innerText)).includes('Already recorded'));
        assert.equal(await page.$eval('#exchange .difference bdi',el=>el.textContent),
            {collect:'Net cash in',refund:'Net cash out',even:'Even exchange'}[kind]);
    }
    await capture('exchange-saved');
    assert.equal(requests.length,lost?2:1);
    if(lost){
        assert.equal(requests[1][0],'/sales/modern/exchange-status');
        assert.equal(requests[0][1],requests[1][1]);
    }
    const [sales,items,registers,logs]=await snapshot();
    const original=sales.find(r=>String(r._id)===String(recorded._id));
    const replacement=sales.find(r=>r.exchange_origin);
    assert.equal(sales.length,2);
    assert.equal(original.items_return.length,1);
    assert.equal(original.items_return[0].returnArray.exchange.replacement_id,String(replacement._id));
    assert.equal(replacement.exchange_origin.sale_id,String(original._id));
    assert.equal(replacement.exchange_origin.difference,difference);
    assert.equal(replacement.sales_total,price);
    if(mixed){
        assert.equal(replacement.items.length,3);
        assert.equal(new Set(replacement.items.map(line=>line.line_id)).size,3);
        for(const [unit,quantity,rate,factor] of [['Box',1,300,6],['Pc',1,60,1],['kg',0.5,85,1]]){
            const line=replacement.items.find(row=>row.item_unit===unit);
            assert.deepEqual([line.item_quantity,line.item_price,line.unit_conversion.factor],[quantity,rate,factor]);
        }
        assert.equal(items.find(row=>row.name==='Sourdough').available_quantity,99.5);
    }
    assert.equal(items.find(row=>row.name==='Cinnamon Roll').available_quantity,catalog.available_quantity-(mixed?7:1));
    assert.equal(items.find(row=>row.name==='Croissant').available_quantity,99);
    assert.equal(logs.length,initial[3].length+(mixed?4:2));
    assert.deepEqual(registers[0].register_sales.map(row=>row.register_amount),[36,price]);
    if(process.env.POSNIC_TEST_EXCHANGE_RESTART)await page.click(back);
    else await press(back);
    if(reload){
        await page.waitForSelector('#exchange:not([open])');
        await page.waitForFunction(number=>document.querySelector('#sale-cart .receipt-number')?.textContent.includes(number),
            {timeout:6000},replacement.sales_id);
        await page.reload();
        await page.waitForSelector('#find-return');
        assert.equal(await page.$('#exchange[open]'),null);
        console.log('PASS reload recovery, one exchange confirmation, read-only status and cleared local journal');
        return;
    }
    await page.waitForFunction(()=>document.activeElement.matches('#saved-receipt > button:first-of-type') &&
        !!document.querySelector('#saved-receipt iframe'),{timeout:7000});
    const link=kind=>'#saved-receipt .receipt-exchanges button[data-kind="'+kind+'"]';
    const checkPair=async(kind,from,to)=>{
        await page.waitForSelector(link(kind),{visible:true,timeout:6000});
        const [heading,button,title]=await page.evaluate(selector=>[
            document.querySelector('#receipt-heading').innerText,document.querySelector(selector).innerText,
            document.querySelector('#saved-receipt iframe').title],link(kind));
        assert.ok(heading.includes(from.sales_id)&&title.includes(from.sales_id)&&button.includes(to.sales_id));
        const frame=await (await page.$('#saved-receipt iframe')).contentFrame();
        await frame.waitForSelector('.rd-totals',{timeout:6000});
        assert.ok(await frame.evaluate(number=>document.body.innerText.includes(number),from.sales_id));
        await frame.evaluate(()=>document.fonts.ready.then(()=>true));
        assert.ok(await page.$eval('#saved-receipt',d=>d.scrollWidth<=d.clientWidth+1));
    };
    const beforeLinks=await snapshot();
    await checkPair('replacement',original,replacement);
    await capture('exchange-linked');
    if(!compact){
        // The outgoing preview still holds a link when the peer is superseded.
        const sales=db.collection('sales');
        const filter={_id:replacement._id};
        await sales.updateOne(filter,{$set:{'exchange_origin.completed':false}});
        try{
            await press(link('replacement'));
            await page.waitForSelector('#saved-receipt .retry',{visible:true,timeout:5000});
            assert.equal(await page.$('#saved-receipt iframe'),null);
            assert.equal(await page.$(link('original')),null);
            await capture('exchange-incomplete');
        }finally{
            await sales.updateOne(filter,{$set:{'exchange_origin.completed':true}});
        }
        await press('#saved-receipt .retry');
        await checkPair('original',replacement,original);
        await press(link('original'));
        await checkPair('replacement',original,replacement);
    }
    await press(link('replacement'));
    await checkPair('original',replacement,original);
    await capture('exchange-counterpart');
    if(mixed)for(const size of ['58','80','112','a4']){
        await page.select('#saved-receipt label select',size);
        const frame=await (await page.$('#saved-receipt iframe')).contentFrame();
        await frame.waitForSelector('[data-receipt-design="'+size+'"]',{timeout:5000});
        await frame.evaluate(()=>document.fonts.ready.then(()=>true));
        await capture('exchange-paper-'+size);
        const result=await frame.evaluate(()=>{
            const table=document.querySelector('.rd-block-items table');
            const rows=[...table.querySelectorAll('tbody tr:not(.rd-total-quantity)')];
            return {lines:rows.map(row=>row.innerText),groups:[...table.querySelectorAll('.rd-unit-sums bdi')].map(n=>n.textContent),
                clipped:[...table.querySelectorAll('.rd-item-unit,.rd-unit-sums bdi')].some(el=>el.scrollWidth>el.clientWidth+1),
                total:document.querySelector('.rd-grand-total').innerText};
        });
        assert.equal(result.lines.length,3);
        for(const [i,unit] of ['Box','Pc','kg'].entries())assert.ok(result.lines[i].includes(unit),JSON.stringify(result));
        if(size==='58'||size==='80'||result.groups.length)assert.deepEqual(result.groups,['1 Box','1 Pc','0.5 kg']);
        assert.equal(result.clipped,false);
        assert.match(result.total,/402[.]50/);
        console.log('PASS mixed receipt',size,result.groups);
    }
    await press(link('original'));
    await checkPair('replacement',original,replacement);
    assert.deepEqual(await snapshot(),beforeLinks);
    console.log('PASS reciprocal receipt links, no changes to sale, stock or drawer');
    await key('Escape');
    await page.waitForFunction(()=>document.activeElement.matches('#receipt-picker li button'),{timeout:7000});
    await capture('exchange-receipts');
    if(mixed&&!compact){
        await key('Escape');
        await page.waitForSelector('#receipt-picker:not([open])');
        if(await page.$('#receipt-lookup[open]'))await key('Escape');
        await page.waitForSelector('#classic:enabled');
        await page.click('#classic');
        await page.waitForSelector('#sales_new_item_name',{visible:true});
        await page.waitForFunction(()=>!window.jQuery.active);
        const jobs=await page.evaluate(async id=>{
            const app=window.PosnicPro,jobs=[];
            const sale=await new Promise((resolve,reject)=>app.get('sales/'+id,response=>
                response.type==='success'?resolve(response.data):reject(Error('Receipt unavailable')),reject));
            const oldHost=window.electronAPI,oldSettings=app.printSettings;
            try{
                window.electronAPI={printer:{print:async (doc,opts)=>{
                    const body=new DOMParser().parseFromString(doc,'text/html').body;
                    jobs.push({size:opts.pageSize,total:opts.receiptLog.total,
                        lines:[...body.querySelectorAll('tbody tr:not(.rd-total-quantity)')].map(row=>row.textContent),
                        groups:[...body.querySelectorAll('.rd-unit-sums bdi')].map(n=>n.textContent)});
                    return {success:true};
                }}};
                app.printSettings={ready:async()=>{},get:()=>['58','80','a4'].map(pageSize=>({name:'Fixture',pageSize,copies:1}))};
                await app.receiptDesigner.printSale(sale,'standard',false,{preserveWorkspace:true});
            }finally{
                app.printSettings=oldSettings;
                if(oldHost)window.electronAPI=oldHost;
                else delete window.electronAPI;
            }
            return jobs;
        },String(replacement._id));
        assert.deepEqual(jobs.map(job=>job.size),['58mm','80mm','a4']);
        for(const job of jobs){
            assert.equal(Number(job.total),402.5);
            for(const [i,unit] of ['Box','Pc','kg'].entries())assert.ok(job.lines[i].includes(unit));
            if(job.size!=='a4')assert.deepEqual(job.groups,['1 Box','1 Pc','0.5 kg']);
        }
        assert.deepEqual(await snapshot(),beforeLinks);
        console.log('PASS Classic saved sale reprint to simulated printers on 58mm, 80mm and A4');
    }
    console.log('PASS UI exchange',kind,label,difference,mixed?'stock +1/-7/-0.5, register':'stock +1/-1, register',36,price,'one command, focus returned');
};
