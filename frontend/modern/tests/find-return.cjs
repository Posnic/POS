const assert=require('node:assert/strict');
module.exports=async function findReturn(page,{db}){
    assert.ok(['localhost','127.0.0.1'].includes(new URL(page.url()).hostname));
    const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:9000});
    const press=key=>page.keyboard.press(key);
    const shot=name=>process.env.BOARD && page.screenshot({path:process.env.BOARD+'/'+name+'.png'});
    const stock=async()=>Object.fromEntries((await db.collection('items').find({track_inventory:true}).toArray())
        .map(item=>[item.item_name,item.available_quantity]));
    const original=await stock();
    const requests=[];
    page.on('request',r=>{if(new URL(r.url()).searchParams.get('kind')==='basket-details')requests.push(r.method());});
    await wait('#product-query:focus');
    const codes=['Cro','Cin','Sou','Dan','Esp','Tea','Lat','Man','Lem','App','Gua','Ora'];
    for(const [i,code] of codes.entries()){
        await page.focus('#product-query');
        await page.keyboard.type(code,{delay:25});
        await press('Enter');
        await page.waitForFunction(n=>document.querySelectorAll('.lines > div').length===n &&
            document.querySelector('#kb-save:enabled'),{timeout:8000},i+1);
    }
    const jump=async()=>{
        await page.keyboard.down('Alt');await press('j');await page.keyboard.up('Alt');
        await wait('#basket-finder input:focus');
    };
    const basketBefore=await page.$eval('.lines',el=>el.innerText);
    await jump();
    assert.equal((await page.$$('#basket-matches [role=option]')).length,12);
    assert.equal(await page.$('#basket-finder .basket-details'),null);
    assert.deepEqual(requests,[]);
    await page.keyboard.type('jUiCe');
    await press('ArrowDown');
    await shot('find-juice');
    await press('Enter');
    await wait('.lines [data-current] [role=spinbutton]:focus');
    assert.ok(await page.$eval('.lines [data-current]',el=>el.textContent.includes('Guava juice')));
    await jump();
    await page.keyboard.type('missing');
    await press('Enter');
    assert.ok(await page.$('#basket-finder[open]'));
    await press('Escape');
    await page.waitForSelector('#basket-finder',{hidden:true,timeout:3000});
    assert.ok(await page.$eval('.lines [data-current]',el=>el.textContent.includes('Guava juice')));
    await page.click('#find-basket-line');
    await wait('#basket-finder input:focus');
    await page.keyboard.type('rOi');
    await page.click('#basket-matches strong');
    await wait('.lines > div:first-child [role=spinbutton]:focus');
    assert.equal(await page.$eval('.lines',el=>el.innerText),basketBefore);
    await press('Escape');
    // Inspect a long basket before paying. Page movement is by visible rows,
    // and must not change the order or edit the wrong quantity.
    const selected=()=>page.$eval('.lines',list=>{
        const row=list.querySelector('[data-current]');
        const rect=row.getBoundingClientRect(),box=list.getBoundingClientRect();
        return {
            index:[...list.children].indexOf(row),
            focused:row.contains(document.activeElement),
            visible:rect.top>=box.top-1 && rect.bottom<=box.bottom+1
        };
    });
    for(const layout of ['modern','keyboard']){
        await page.select('.layout-choice',layout);
        await press('F2');await wait('#product-query:focus');
        await press('Home');
        assert.deepEqual(await selected(),{index:0,visible:true,focused:true});
        await press('PageDown');
        const middle=await selected();
        assert.ok(middle.index>1 && middle.index<codes.length-1 && middle.visible && middle.focused);
        await shot('basket-'+layout);
        await press('PageUp');
        assert.deepEqual(await selected(),{index:0,visible:true,focused:true});
        await press('End');
        assert.deepEqual(await selected(),{index:codes.length-1,visible:true,focused:true});
        await press('Escape');await wait('#product-query:focus');
        await page.keyboard.type('juice');
        await press('Home');
        assert.equal(await page.$eval('#product-query:focus',el=>el.selectionStart),0);
        assert.equal((await selected()).index,codes.length-1);
        await press('Escape');
    }
    if(process.argv.includes('--long-cash')){
        const size=page.viewport();
        const failures=[];
        const inspect=async stage=>{
            await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
            const missing=await page.$eval('#cash',el=>{
                const lookup=['#cash-title','dl dt:last-of-type','dl dd:last-of-type','#cash-given','#change-result','#confirm'];
                if(el.querySelector('#cash-count[open]'))lookup.push('#cash-count input:focus');
                if(innerWidth===320 && el.querySelector('#cash-count[open]')){
                    const panel=el.querySelector('fieldset').getBoundingClientRect();
                    const top=el.querySelector('summary').getBoundingClientRect().bottom;
                    const bottom=el.querySelector('footer').getBoundingClientRect().top;
                    if(panel.top<top-1 || panel.bottom>bottom+1)return ['count labels clipped'];
                }
                return lookup.filter(selector=>{
                    const node=el.querySelector(selector),box=node.getBoundingClientRect();
                    return !node.contains(document.elementFromPoint(box.left+box.width/2,box.top+box.height/2));
                });
            });
            console.log('STATE',stage,'hidden',JSON.stringify(missing));
            if(missing.length)failures.push({stage,missing});
            await shot(stage);
        };
        await press('F9');
        await wait('#cash-given:focus');
        for(const [width,height] of [[1366,768],[1024,768],[800,480],[320,568]]){
            await page.setViewport({width,height});
            await inspect('cash-'+width);
            assert.match(await page.$eval('#cash p',el=>el.textContent),/Lines · 12/);
            const amount=await page.$eval('#cash-given',el=>el.value);
            const position=()=>page.$eval('#cash dl',el=>el.scrollTop);
            assert.equal(await position(),0);
            for(let i=0;i<24;i++){
                const before=await position();
                await press('PageDown');
                if(await position()===before)break;
            }
            assert.ok(await position()>0);
            assert.ok(await page.$eval('#cash dl',el=>{
                const item=[...el.querySelectorAll('dt')].find(term=>term.textContent.includes('Orange juice'));
                const rect=item.getBoundingClientRect();
                return item.contains(document.elementFromPoint(rect.left+10,rect.top+rect.height/2));
            }));
            await inspect('cash-last-'+width);
            for(let i=0;i<24 && await position()>0;i++)await press('PageUp');
            assert.equal(await position(),0);
            assert.equal(await page.$eval('#cash-given:focus',el=>el.value),amount);
        }
        await page.setViewport({width:1024,height:768});
        await require('./denominations.cjs').checkEmpty(page,'#cash-given','#cash-count','#confirm');
        assert.equal(await db.collection('sales').countDocuments(),0);
        await press('ArrowDown');
        await wait('#cash-count input:focus');
        await press('4');
        for(const [width,height] of [[1024,768],[800,480],[375,667],[320,568]]){
            await page.setViewport({width,height});
            await inspect('cash-counted-'+width);
            const fields=await page.$$('#cash-count input');
            for(let i=1;i<fields.length;i++)await press('Tab');
            await inspect('cash-coins-'+width);
            await page.keyboard.down('Shift');
            for(let i=1;i<fields.length;i++)await press('Tab');
            await page.keyboard.up('Shift');
        }
        assert.equal(await page.$eval('#cash-given',el=>el.value),'2000.00');
        await press('Enter');
        await wait('#confirm:focus');
        assert.equal(await db.collection('sales').countDocuments(),0);
        await page.setViewport(size);
        assert.deepEqual(failures,[]);
        await press('Enter');
    }else{
        await page.keyboard.down('Shift');await press('F9');await page.keyboard.up('Shift');
    }
    await wait('#sale-cart .receipt-number');
    const saved=await db.collection('sales').findOne();
    if(process.argv.includes('--long-cash')){
        assert.equal(await db.collection('sales').countDocuments(),1);
        assert.deepEqual([saved.items.length,saved.sales_total,saved.multi_payment.Cash,saved.cash_received,saved.change_due],
            [12,780,780,2000,1220]);
        console.log('STATE one sale, 12 items, INR 780 cash due, 2000 received, 1220 returned');
    }
    const orange=saved.items.find(line=>line.item_name==='Orange juice');
    console.log('STATE saved primary and alternate codes',orange.barcode_id,orange.barcode_aliases);
    await db.collection('items').updateOne({name:'Orange juice'},{$set:{
        barcode_id:'NEW-09511',barcodes:['NEW-09511'],itemid:'NEW-ORA'
    }});
    await page.click('.kb-extra summary');await page.click('#browse-receipts');
    await wait('#receipt-picker li > button');
    await page.click('#receipt-picker summary');
    await page.type('#receipt-picker input[name=product]','JuIcE');
    await press('Enter');
    await wait('#receipt-picker li > button:focus');
    await press('Enter');
    await wait('#receipt-picker .return-items');await press('Tab');await press('Enter');
    await wait('#refund .refund-line input');
    await shot('choose');
    const search='#refund-find',qty='#refund .refund-line input:focus';
    await wait(search+':focus');
    assert.equal(await page.$eval(search,el=>el.value),'JuIcE');
    assert.ok(await page.$$eval('#refund .refund-line input',els=>els.every(e=>!Number(e.value))));
    await wait('#refund [data-match]');
    const replace=async term=>{
        await page.keyboard.down('Control');await press('a');await page.keyboard.up('Control');
        await page.keyboard.sendCharacter(term);
    };
    await replace('001258');
    await shot('exact-scan');
    assert.match(await page.$eval('#refund [data-match]',el=>el.innerText),/Orange juice/);
    await press('ArrowDown');
    assert.match(await page.$eval('#refund [data-match]',el=>el.innerText),/Apple juice/);
    await replace('NEW-09511');
    assert.equal(await page.$('#refund [data-match]'),null);
    await replace('JuIcE');
    assert.ok(await page.$$eval('#refund .refund-line input',els=>els.every(e=>e.value==='0')));
    await press('ArrowDown');
    await page.click('#refund-next');
    const viewport=page.viewport();
    await page.setViewport({width:320,height:568});
    await page.waitForFunction(()=>document.querySelector('#refund').clientWidth<=320);
    await shot('compact-match');
    assert.ok(await page.$eval('#refund',d=>d.scrollWidth<=d.clientWidth &&
        ['#refund-find','#refund-next','.refund-line[data-match] input'].every(selector=>{
            const el=d.querySelector(selector),r=el.getBoundingClientRect();
            return el===document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
        })));
    await page.setViewport(viewport);
    await page.focus(search);
    await press('Enter');
    await wait(qty);
    assert.match(await page.$eval(qty,e=>e.getAttribute('aria-label')),/Orange juice/);
    await press('+');
    assert.equal(await page.$eval(qty,e=>e.value),'1');
    await page.keyboard.down('Control');await press('f');await page.keyboard.up('Control');
    await wait(search+':focus');
    await page.keyboard.type('missing');
    await press('Enter');
    assert.equal(await page.$('#refund [data-match]'),null);
    assert.ok(await page.$(search+':focus'));
    await press('Escape');
    await page.keyboard.type('roiss');
    await press('Enter');await wait(qty);
    await press('ArrowUp');
    assert.equal(await page.$$eval('#refund .refund-line input',xs=>xs.filter(e=>e.value==='1').length),2);
    await shot('chosen');
    await press('Enter');
    await wait('#refund footer button:first-child:focus');
    const summary=()=>page.$eval('#refund section',el=>el.innerText);
    assert.match(await summary(),/Croissant/);
    assert.match(await summary(),/Orange juice/);
    assert.doesNotMatch(await summary(),/Guava/);
    await shot('review');
    await press('Enter');await wait(qty);
    assert.match(await page.$eval(qty,e=>e.getAttribute('aria-label')),/Croissant/);
    await press('-');
    await press('Enter');await wait('#refund footer button:first-child:focus');
    assert.doesNotMatch(await summary(),/Croissant/);
    assert.match(await summary(),/Orange juice/);
    await page.click('#refund .primary');
    await page.waitForFunction(()=>document.querySelector('#refund .primary').hidden &&
        document.querySelector('#refund').getAttribute('aria-busy')==='false',{timeout:9000});
    const after=await stock();
    assert.equal(after['Orange juice'],original['Orange juice']);
    assert.equal(after.Croissant,original.Croissant-1);
    const sales=await db.collection('sales').find({}).toArray();
    assert.equal(sales.length,1);assert.equal(sales[0].sale_process,'PartialReturn');
    assert.equal(Number(sales[0].items_return_total),65);
    await press('Escape');await wait('#receipt-picker li > button:focus .return-state');
    console.log('STATE twelve items, one partial refund, stock and receipt focus verified');
    const product='#receipt-picker input[name=product]';
    await press('ArrowUp');await wait(product+':focus');
    await page.keyboard.down('Control');await press('a');await page.keyboard.up('Control');
    const returned=sales[0].items_return[0].returnArray.returnValue[0];
    assert.equal(returned.barcode_id,'009511');
    assert.equal(returned.item_sku,'Ora');
    assert.deepEqual(returned.barcode_aliases,['001258','0012390814259']);
    await page.keyboard.sendCharacter('001258');await press('Enter');
    await page.waitForFunction(()=>!document.querySelector('#receipt-picker ol').hasAttribute('aria-busy'));
    await shot('returned-search');
    assert.ok(await page.$('#receipt-picker li:only-child > button:focus .return-state'),'returned product still finds its receipt');
    await press('Enter');
    await wait('#receipt-picker .receipt-returned [data-match]');
    assert.match(await page.$eval('#receipt-picker .receipt-returned',el=>el.innerText),/1 Pc × Orange juice/);
    assert.equal(await page.$('#receipt-picker .receipt-lines > [data-match]'),null);
    assert.equal(await page.$('#receipt-picker .receipt-returned .receipt-line-amount'),null);
    assert.equal((await page.$$('#receipt-picker .receipt-line-amount')).length,11);
    await shot('returned-detail');
    await wait('#receipt-picker .return-items');
    await page.focus('#receipt-picker .return-items');
    await press('Enter');
    await wait('#refund .refund-line input');
    assert.equal(await page.$eval('#refund-find',el=>el.value),'');
    assert.equal(await page.$('#refund [data-match]'),null);
    assert.ok(await page.$$eval('#refund .refund-line input',els=>els.every(e=>e.value==='0')));
    await press('Escape');
    console.log('STATE returned exact code never directs refund to a partial match');
    assert.deepEqual(await stock(),after);
};
