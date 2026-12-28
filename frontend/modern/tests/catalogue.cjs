const assert=require('node:assert/strict');

exports.seed=async (db,length=1200)=>{
    const {_id,...sample}=await db.collection('items').findOne({name:'Croissant'});
    await db.collection('items').insertMany(Array.from({length},(_,i)=>{
        const sku='SKU'+String(i).padStart(4,'0');
        const name=i===1199?'Zürich 茶 [特]':'Tea '+sku;
        return {...sample,name,item_name:name,itemid:sku,barcode_id:String(8123000000000+i),
            barcodes:i>=1198?['9000000000001']:[]};
    }));
};

exports.exercise=async(page,db,session)=>{
    const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:8000});
    const press=key=>page.keyboard.press(key);
    const scan=async value=>{
        await press('F2');
        await page.keyboard.sendCharacter(value);
        await press('Enter');
    };
    assert.equal(session.catalog.length,24);
    assert.equal(session.next,24);
    const request=data=>page.evaluate(data=>new Promise(resolve=>window.PosnicPro.get({
        url:'sales/keyboard-preview',data,quietStatuses:[409,422]
    },resolve,xhr=>resolve(xhr.status))),data);
    // Legacy clients must never silently see only the first page.
    assert.equal(await request({}),409);
    assert.equal(await request({paged:'true',offset:-1}),422);
    const last=await request({paged:'true',offset:1200});
    assert.equal(last.next,null);
    assert.equal(last.catalog.length,4);
    assert.equal(last.catalog.at(-1).sku,'SKU1199');
    const exact=await request({paged:'true',kind:'barcode',query:'8123000001199'});
    assert.deepEqual(exact.catalog.map(p=>p.sku),['SKU1199']);
    assert.equal(exact.firstPricing,undefined);
    const firstUnit=query=>request({paged:'true',kind:'barcode',query,firstUnit:'true'});
    const unique=await firstUnit('8123000001199');
    assert.equal(unique.firstPricing.header.salesTotalForDoc,40);
    for(const code of ['9000000000001','8123000099999']){
        const unresolved=await firstUnit(code);
        assert.equal(unresolved.firstPricing,undefined);
    }
    assert.equal(await db.collection('sales').countDocuments(),0);
    assert.equal(await db.collection('stocklogs').countDocuments(),0);
    assert.equal(await page.$('.shelf button'),null,'no initial hidden page');
    await page.select('.layout-choice','grid');
    const oldFirst=await page.$('.shelf button');
    await wait('#next-products');
    await page.click('#next-products');
    await page.waitForFunction(()=>document.querySelector('#pages span').textContent==='25–48');
    assert.equal(await page.$$('.shelf button').then(rows=>rows.length),24);
    assert.equal(await oldFirst.evaluate(el=>el.isConnected),false);
    await db.collection('items').updateOne({name:'Croissant'},{$set:{selling_price:47,price:47}});
    await page.select('.layout-choice','modern');
    await wait('#next-products');
    await page.$eval('.shelf',el=>{el.scrollLeft=el.scrollWidth;});
    await page.waitForFunction(()=>document.querySelector('.shelf').scrollLeft>100);
    await page.click('#next-products');
    await exports.checkRange(page,'49–72',true);
    await page.click('#previous-products');
    await page.waitForFunction(()=>document.querySelector('#pages span').textContent==='25–48');
    await page.click('#previous-products');
    await exports.checkRange(page,'1–24',true);
    assert.match(await page.$eval('.shelf',el=>el.textContent),/Croissant.*47[.]00/);
    await page.select('.layout-choice','keyboard');
    const first=await page.$('.shelf button');
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.ok(await page.evaluate(()=>document.activeElement!==document.body),'layout must retain keyboard focus');
    await press('F2');
    assert.equal(await page.evaluate(()=>document.activeElement.id),'product-query');
    // A 180 ms gap used to issue a partial query. Keep numeric typing
    // discoverable when the operator really pauses, without adding a line.
    const queries=[];
    const track=request=>{
        const url=new URL(request.url());
        if(url.pathname==='/sales/keyboard-preview' && url.searchParams.get('kind')==='search')
            queries.push(url.searchParams.get('query'));
    };
    page.on('request',track);
    try{
        await page.$eval('#product-query',async input=>{
            const type=value=>{
                input.value=value;
                input.dispatchEvent(new Event('input',{bubbles:true}));
            };
            type('812300');
            await new Promise(resolve=>setTimeout(resolve,180));
            type('8123000001199');
        });
        await page.waitForFunction(()=>document.querySelector('.shelf').innerText.includes('Zürich'));
        assert.deepEqual(queries,['8123000001199']);
        assert.equal(await page.$('.lines > div'),null);
    }finally{
        page.off('request',track);
    }
    await page.keyboard.down('Control');await press('a');await page.keyboard.up('Control');
    await page.keyboard.sendCharacter('Tea');
    await page.waitForFunction(()=>document.querySelector('#product-feedback p').textContent.includes('48+'));
    await press('Enter');
    assert.equal((await page.$$('.lines > div')).length,0);
    await page.keyboard.down('Control');await press('a');await page.keyboard.up('Control');
    await page.keyboard.sendCharacter('Unavailable');
    await wait('#product-feedback[data-state="empty"] p');
    await page.keyboard.down('Control');await press('a');await page.keyboard.up('Control');
    await page.keyboard.sendCharacter('[特]');
    await wait('.shelf button');
    assert.match(await page.$eval('.shelf',e=>e.innerText),/Zürich/);
    await press('ArrowDown');await press('Enter');
    await wait('#kb-save:enabled');
    assert.equal(await page.$('.shelf button'),null,'no hidden page after adding a search match');
    await page.select('.layout-choice','modern');
    assert.equal(await first.evaluate(el=>el===document.querySelector('.shelf button')),true);
    assert.equal(await page.$eval('#product-feedback',el=>el.dataset.state),'idle');
    await page.select('.layout-choice','keyboard');
    await press('F2');
    const total=async expected=>{
        await wait('#sale-cart .total output');
        assert.equal(await page.$eval('#sale-cart .total output',el=>el.innerText.trim()),expected);
    };
    await total('₹40.00');
    await scan('9000000000001');
    await wait('#barcode-picker[open]');
    assert.equal((await page.$$('#barcode-options button')).length,2);
    assert.ok(await page.$('#cancel-scan:focus'));
    await total('₹40.00');
    assert.equal(await page.$eval('#barcode-code output',el=>el.hidden),true);
    for(const [key,n] of [['ArrowUp',2],['Home',1],['ArrowDown',2],['ArrowUp',1],['End',2]]){
        await press(key);
        assert.ok(await page.$('#barcode-options button:nth-child('+n+'):focus'));
    }
    if(process.env.BOARD)await page.screenshot({path:require('node:path').join(process.env.BOARD,'shared.png')});
    await press('Escape');
    await page.waitForFunction(()=>document.activeElement.id==='product-query');
    await total('₹40.00');
    // Optional local regression on the disposable shop. Only observe item reads
    // for the exact scan and checkout, never the earlier free-text searches.
    const trace=process.argv.includes('--scan-plan');
    const ns='new_sale_review.items';
    if(trace){
        assert.equal(db.databaseName,'new_sale_review');
        await db.command({profile:2,filter:{ns,op:{$in:['query','command']}}});
    }
    try{
        await scan('8123000001199');
        await page.waitForFunction(()=>document.querySelector('.lines').innerText.includes('80.00'),{timeout:8000});
        await total('₹80.00');
        if(process.env.BOARD)await page.screenshot({path:require('node:path').join(process.env.BOARD,'large.png')});
        await page.keyboard.down('Shift');await press('F9');await page.keyboard.up('Shift');
        await page.waitForFunction(()=>!document.querySelector('.lines').childElementCount&&document.activeElement.id==='product-query');
    }finally{
        if(trace)await db.command({profile:0,filter:'unset'});
    }
    await total('₹0.00');
    if(trace){
        const plans=await db.collection('system.profile').find({ns},{
            projection:{_id:0,op:1,docsExamined:1,keysExamined:1,millis:1,planSummary:1}
        }).toArray();
        console.log('Scan plan',JSON.stringify(plans));
        assert.ok(plans.some(row=>row.planSummary?.includes('barcode_id')),'missing exact barcode lookup');
        for(const row of plans){
            assert.doesNotMatch(row.planSummary||'',/COLLSCAN/);
            assert.ok(row.docsExamined<=4 && row.keysExamined<=16,'single-match scan read too much of the fixture');
        }
    }
    assert.equal(await db.collection('sales').countDocuments(),1);
    assert.equal(Number((await db.collection('sales').findOne()).sales_total),80);
    assert.equal(await db.collection('stocklogs').countDocuments(),1);
    assert.equal((await db.collection('items').findOne({itemid:'SKU1199'})).available_quantity,198);
    console.log('1204 products, paging, literal search, shared barcode, exact scan and sale passed');
};

// Exercise actual glyph positions. Logical textContent is identical when
// an RTL paragraph visually reverses the ends of an unisolated range.
exports.checkRange=async(page,expected,focused=false)=>{
    await page.waitForFunction(text=>document.querySelector('#pages span').textContent===text,{},expected);
    const state=await page.evaluate(()=>{
        const pages=document.querySelector('#pages'), label=pages.querySelector('span');
        const grid=document.querySelector('.shelf'),first=grid.querySelector('button');
        const bounds=grid.getBoundingClientRect(),item=first.getBoundingClientRect();
        const walker=document.createTreeWalker(label,NodeFilter.SHOW_TEXT);
        const glyphs=[];
        for(let node=walker.nextNode();node;node=walker.nextNode()){
            for(let i=0;i<node.length;i++){
                const range=document.createRange();
                range.setStart(node,i);range.setEnd(node,i+1);
                glyphs.push(range.getBoundingClientRect().left);
            }
        }
        return {
            rtl:getComputedStyle(pages).direction==='rtl',
            mirrored:pages.firstElementChild.getBoundingClientRect().left>pages.lastElementChild.getBoundingClientRect().left,
            ascending:glyphs[0]<glyphs.at(-1),
            fits:item.left>=bounds.left-1 && item.right<=bounds.right+1 && item.top>=bounds.top-1 && item.bottom<=bounds.bottom+1,
            focused:first===document.activeElement,
            width:label.clientWidth,overflow:document.documentElement.scrollWidth-innerWidth
        };
    });
    console.log('STATE catalogue',expected,JSON.stringify(state));
    assert.equal(state.rtl,state.mirrored);
    assert.ok(state.width>0 && state.overflow<=1);
    if(expected.includes('–'))assert.ok(state.ascending,'range endpoints must progress left to right');
    if(focused)assert.ok(state.fits && state.focused,'first product must be visible and focused after paging');
};
exports.rtl=async(page,db)=>{
    const press=k=>page.keyboard.press(k);
    const photo=async name=>{
        if(process.env.BOARD)await page.screenshot({path:require('node:path').join(process.env.BOARD,name+'.png')});
    };
    const turn=async(direction,text)=>{
        const button='#'+direction+'-products';
        await page.focus(button);
        await press('Enter');
        await exports.checkRange(page,text,true);
    };
    await page.waitForSelector('.keyboard-sale');
    await page.select('.layout-choice','grid');
    await page.setViewport({width:800,height:480});
    await page.waitForSelector('#pages:not([hidden])');
    assert.equal(await page.evaluate(()=>document.documentElement.dir),'rtl');
    await photo('touch');
    await exports.checkRange(page,'1–24');
    await turn('next','25–48');
    await turn('next','49');
    assert.ok(await page.$('#next-products:disabled'));
    await photo('last');
    await turn('previous','25–48');
    await page.setViewport({width:1366,height:768});
    await page.select('.layout-choice','modern');
    await page.waitForSelector('[data-view=modern]');
    await page.$eval('.shelf',el=>{el.scrollLeft=-el.scrollWidth;});
    await page.waitForFunction(()=>document.querySelector('.shelf').scrollLeft < -100);
    await turn('previous','1–24');
    await photo('modern');
    await press('F2');
    await page.keyboard.type('SKU0020');
    await page.waitForSelector('#pages[hidden]');
    await page.waitForFunction(()=>document.querySelector('.shelf').innerText.includes('SKU0020'));
    await press('Escape');
    await exports.checkRange(page,'1–24');
    await press('F2');
    await page.keyboard.type('8123000000020');
    await press('Enter');
    await page.waitForFunction(()=>document.activeElement.id==='product-query' &&
        document.querySelector('.lines').innerText.includes('SKU0020'));
    await exports.checkRange(page,'1–24');
    await photo('scanned');
    assert.equal(await db.collection('sales').countDocuments(),0);
    assert.equal(await db.collection('stocklogs').countDocuments(),0);
    console.log('RTL touch and modern paging, search dismissal, exact scan and focus passed');
};
