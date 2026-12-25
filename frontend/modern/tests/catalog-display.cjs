const assert=require('node:assert/strict');
module.exports=async function catalogDisplay(page,{db}){
    const origin=new URL(page.url()).origin;
    assert.match(origin,/^http:\/\/(localhost|127\.0\.0\.1):\d+$/);
    const restricted=process.argv.includes('--restricted');
    const items=db.collection('items');
    const pastry=await items.findOne({name:'Danish Pastry'});
    assert.ok(pastry);
    await page.goto(origin+'/public/customersearch.html',{waitUntil:'domcontentloaded'});
    const query='#catalog-query';
    const loaded=count=>page.waitForFunction(n=>document.querySelectorAll('#list-item button').length===n &&
        !document.querySelector('#list-item').hasAttribute('aria-busy'),{timeout:10000},count);
    const snap=async name=>{
        if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/'+name+'.png'});
    };
    if(restricted){
        await page.waitForFunction(()=>document.querySelector('#catalog-form')?.hidden,{timeout:8500});
        assert.equal(await page.$$eval('#list-item button',list=>list.length),0);
        assert.ok(await page.$eval('#catalog-status',el=>el.textContent.trim().length>0));
        console.log('STATE restricted user has no product rows and sees the access message');
        return;
    }
    await loaded(4);
    assert.doesNotMatch(await page.$eval('#list-item',el=>el.innerText),/Unavailable/);
    for(const width of [1366,390,320]){
        await page.setViewport({width,height:width===1366?768:844});
        await page.evaluate(()=>Promise.all([...document.images].filter(el=>el.offsetWidth).map(el=>el.decode().catch(()=>{}))));
        await snap('catalog-'+width);
        assert.equal(await page.evaluate(()=>document.body.scrollWidth<=innerWidth &&
            document.querySelector('#catalog-query').offsetWidth>=innerWidth*.5),true);
    }
    console.log('STATE product list four visible, widths passed');
    await page.focus(query);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await page.waitForFunction(()=>document.querySelector('#customer_item_name')?.innerText==='Danish Pastry',{timeout:6500});
    await new Promise(resolve=>setTimeout(resolve,400));
    await page.waitForFunction(()=>document.querySelector('#catalog-photo').naturalWidth>0,{timeout:6500});
    assert.ok(await page.$eval('#catalog-secondary',el=>el.hidden || el.querySelector('.show-branch-list button')!==null));
    await snap('detail');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#list-item button:focus',{timeout:6000});
    const {_id,...template}=pastry;
    await items.insertMany(Array.from({length:55},(_,i)=>({...template,name:'Packet '+i,itemid:'Pack'+i,selling_price:4.5+i})));
    await page.reload({waitUntil:'domcontentloaded'});
    await loaded(52);
    // The two prices cross after tax and discount. Filter and sort before paging.
    await items.updateOne({itemid:'Pack54'},{$set:{discount_percentage:50,selling_price:6}});
    await items.updateOne({itemid:'Pack53'},{$set:{tax_type:'exclusive',tax:10,selling_price:3}});
    await items.updateOne({itemid:'Pack52'},{$set:{tax_type:'inclusive',tax:10,selling_price:5.5,discount_amount:1}});
    const prices=page.waitForResponse(r=>r.url().includes('itemSearchTable') && new URL(r.url()).searchParams.get('filter')==='low',{timeout:10000});
    await page.select('#filter_customer_search','low');
    const sorted=(await (await prices).json()).data;
    assert.equal(sorted.total,59);
    assert.deepEqual(sorted.list.slice(0,3).map(x=>x.display_price),[3,3.3,4.4]);
    await page.waitForFunction(()=>document.querySelector('#list-item strong')?.innerText.startsWith('Packet'),{timeout:8000});
    const firstTwo=await page.$$eval('#list-item strong',els=>els.slice(0,2).map(el=>el.innerText));
    console.log('STATE two lowest displayed prices',firstTwo);
    await snap('price-order');
    assert.deepEqual(firstTwo,['Packet 54','Packet 53']);
    if(await page.$eval('#catalog-range',el=>el.hidden))await page.click('#price-toggle');
    await page.type('#catalog-low','3.00');
    await page.type('#catalog-high','3.00');
    await page.keyboard.press('Enter');
    await loaded(1);
    assert.equal(await page.$eval('#list-item strong',el=>el.innerText),'Packet 54');
    await items.updateOne({itemid:'Pack54'},{$set:{discount_percentage:0,selling_price:58.5}});
    await items.updateOne({itemid:'Pack53'},{$set:{tax:0,selling_price:57.5}});
    await items.updateOne({itemid:'Pack52'},{$set:{discount_amount:0,tax:0,tax_type:'exclusive',selling_price:56.5}});
    await page.click('#catalog-clear');
    await loaded(52);
    await page.click('.catalog-pager .next');
    await loaded(7);
    await page.type(query,'nIsH');
    await loaded(1);
    assert.match(await page.$eval('#list-item',el=>el.innerText),/Danish Pastry/);
    await page.click('#catalog-clear');
    await loaded(52);
    if(await page.$eval('#catalog-range',el=>el.hidden))await page.click('#price-toggle');
    await page.type('#catalog-low','4.40');
    await page.type('#catalog-high','4.60');
    await page.keyboard.press('Enter');
    await loaded(1);
    assert.match(await page.$eval('#list-item',el=>el.innerText),/Packet 0/);
    await page.click('#catalog-clear');
    await loaded(52);
    await page.select('#filter_customer_search','high');
    await page.waitForFunction(()=>document.querySelector('#list-item strong')?.innerText==='Sourdough',{timeout:5000});
    await page.type(query,'Unavailable');
    await loaded(0);
    await page.waitForFunction(()=>document.querySelector('#catalog-status').textContent.includes('No matches'),{timeout:5000});
    await page.click('#catalog-clear');
    await loaded(52);
    await page.type(query,'Pack54');
    await loaded(1);
    assert.match(await page.$eval('#list-item',el=>el.innerText),/Packet 54/);
    await page.click('#catalog-clear');
    await loaded(52);
    const duplicate='Sesame & Oat';
    await items.updateMany({itemid:{$in:['Pack0','Pack1']}},{$set:{name:duplicate}});
    await items.updateOne({itemid:'Pack2'},{$set:{name:'A+B & Tea'}});
    await items.updateOne({name:'Croissant'},{$set:{tax_type:'exclusive',tax:10,discount_percentage:10,barcodes:['8123000001199']}});
    async function search(text,count) {
        await page.focus(query);
        await page.keyboard.sendCharacter(text);
        await loaded(count);
        await page.waitForSelector('#catalog-options:not([hidden]) [role=option]',{visible:true,timeout:5000});
    }
    async function clear(){
        await page.click('#catalog-clear');
        await loaded(52);
        assert.equal(await page.evaluate(()=>document.activeElement.id),'catalog-query');
    }
    await search('A+B & Tea',1);
    assert.match(await page.$eval('#list-item',el=>el.innerText),/A\+B & Tea/);
    await clear();
    await search('Sesame',2);
    await page.keyboard.press('ArrowDown');
    const picked=await page.$eval('[role=option][aria-selected=true]',el=>el.querySelector('bdi').innerText);
    await page.keyboard.press('Enter');
    await loaded(1);
    assert.equal(await page.$eval(query,el=>el.value),duplicate);
    assert.equal(await page.$eval('#list-item bdi',el=>el.innerText.replace(/\s/g,'')),picked.replace(/\s/g,''));
    await page.select('#filter_customer_search','high');
    await loaded(1);
    assert.equal(await page.$eval('#list-item bdi',el=>el.innerText.replace(/\s/g,'')),picked.replace(/\s/g,''));
    await clear();
    await search('Sesame',2);
    const second = '#catalog-option-1';
    await page.hover(second);
    assert.ok(await page.$eval(second,el=>getComputedStyle(el.querySelector('span')).textDecorationLine.includes('underline')));
    assert.equal(await page.$eval(second,el=>el.getAttribute('aria-selected')),'true');
    await snap('duplicate-options');
    await page.click(second);
    await loaded(1);
    assert.equal(await page.$eval('#list-item bdi',el=>el.innerText.replace(/\s/g,'')),picked.replace(/\s/g,''));
    await clear();
    await search('8123000001199',1);
    await page.setViewport({width:360,height:720});
    const aligned=await page.evaluate(()=>{
        const a=document.querySelector('#catalogue-search').getBoundingClientRect();
        const b=document.querySelector('#catalog-options').getBoundingClientRect();
        return Math.abs(a.left-b.left)<2 && Math.abs(a.bottom-b.top)<2 && Math.abs(a.width-b.width)<2;
    });
    assert.ok(aligned);
    await snap('suggestions');
    assert.match(await page.$eval('#catalog-options',el=>el.innerText),/39\.60/);
    await page.keyboard.press('Enter');
    await loaded(1);
    assert.equal(await page.$eval(query,el=>el.value),'Croissant');
    assert.match(await page.$eval('#list-item',el=>el.innerText),/39\.60/);
    await clear();
    await search('Cro',1);
    await page.keyboard.press('Escape');
    assert.equal(await page.$eval('#catalog-options',el=>el.hidden),true);
    await clear();
    await page.setViewport({width:320,height:844});
    console.log('STATE duplicate identity, literal search, barcode and discounted price, resize and clear passed');
    const presets=await page.evaluate(()=>Object.keys(PosnicPro.themeManager.presets));
    for(const preset of [...presets,'custom']){
        const sample=await page.evaluate(name=>{
            const custom=name==='custom';
            PosnicPro.themeManager.applyTheme({preset:name,overrides:custom?{bodyBg:'#f9f0e5',cardBg:'#fffaf4',textPrimary:'#241709'}:{}});
            const card=getComputedStyle(document.querySelector('#list-item button'));
            const field=document.querySelector('#catalog-query');
            function luminance(rgb){
                const linear=rgb.match(/\d+/g).slice(0,3).map(channel=>Number(channel)/255)
                    .map(n=>n<=.04045?n/12.92:Math.pow((n+.055)/1.055,2.4));
                return linear[0]*.2126+linear[1]*.7152+linear[2]*.0722;
            }
            function ratio(fg,bg){
                const a=luminance(fg),b=luminance(bg);
                return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);
            }
            return {card:ratio(card.color,card.backgroundColor),
                hint:ratio(getComputedStyle(field,'::placeholder').color,getComputedStyle(field).backgroundColor),
                overflow:document.documentElement.scrollWidth-innerWidth};
        },preset);
        assert.ok(sample.card>=4.5 && sample.hint>=4.5 && sample.overflow<=0,preset+' '+JSON.stringify(sample));
        if(['dark','comfort','custom'].includes(preset))await snap('catalog-'+preset);
    }
    console.log('STATE theme samples',presets.length,'presets and custom passed');
    await page.evaluate(()=>{
        document.documentElement.dir='rtl';
        document.querySelector('#list-item strong').textContent='قهوة عربية · SKU 123';
    });
    await snap('catalog-rtl');
    const edges=await page.evaluate(()=>{
        const button=document.querySelector('#list-item button');
        return [button.getBoundingClientRect().right,button.querySelector('bdi').getBoundingClientRect().right];
    });
    assert.ok(Math.abs(edges[0]-edges[1])<=2);
    assert.equal(await db.collection('sales').countDocuments(),0);
    console.log('STATE focus returned, paging, mixed case, decimal range and price sort passed');
};
