// Local synthetic sale and a genuine second browsing context in the same profile.
const assert=require('node:assert/strict');

module.exports=async(page,{db})=>{
    const origin=new URL(page.url()).origin;
    assert.match(origin,/^http:\/\/(localhost|127\.0\.0\.1):\d+$/);
    assert.equal(await db.collection('branches').countDocuments({branch_name:'Test Bakery'}),1);
    const first='8123000001199',second='8123000001205';
    for(const [name,code] of [['Croissant',first],[/^Danish pastry$/i,second]]){
        const result=await db.collection('items').updateOne({name},{$set:{barcodes:[code]}});
        assert.equal(result.matchedCount,1);
    }
    const template=await db.collection('items').findOne({name:'Croissant'});
    delete template._id;
    const extras=Array.from({length:8},(_,i)=>({
        ...template,name:'Roll '+i,item_name:'Roll '+i,itemid:'ROLL-'+i,short_code:'ROLL-'+i,
        selling_price:10,barcodes:['812300000121'+i]
    }));
    await db.collection('items').insertMany(extras);
    await page.setViewport({width:1366,height:768});
    await page.goto(origin+'/public/keyboard-sale.html#customer-display',{waitUntil:'domcontentloaded'});
    const button='#open-customer-display';
    await page.waitForSelector(button,{visible:true});
    assert.equal(await page.evaluate(()=>document.activeElement.id),button.slice(1));
    const target=page.browser().waitForTarget(candidate=>
        candidate.url().startsWith(origin+'/public/customer-display.html#'),{timeout:15000});
    await page.keyboard.press('Enter');
    const screen=await (await target).page();
    const waitFor=(fn,arg)=>screen.waitForFunction(fn,{polling:100,timeout:15000},arg);
    const waitTotal=text=>waitFor(v=>document.querySelector('footer').innerText.includes(v),text);
    const scan=async value=>{
        await page.focus('#product-query');
        await page.keyboard.type(value);
        await page.keyboard.press('Enter');
    };
    try{
        await screen.setViewport({width:1024,height:768});
        await screen.waitForSelector('.notice',{timeout:15000});
        for(const layout of ['keyboard','modern','grid']){
            await page.select('.layout-choice',layout);
            assert.equal(await page.$eval('.layout-choice',el=>el.value),layout);
            await scan(first);
            await waitTotal('40.00');
            await scan(second);
            await waitTotal('110.00');
            assert.match(await screen.$eval('.recent',e=>e.innerText),/Danish/i);
            assert.equal(await screen.$$eval('.row:not(.labels)',els=>els.length),2);
            if(layout==='grid')break;
            for(const left of [1,0]){
                await page.focus('.lines > div > button[aria-label^="Decrease "]');
                await page.keyboard.press('Enter');
                if(left)await waitTotal('70.00');
                else await waitFor(()=>document.querySelector('.notice')&&!document.querySelector('footer').innerText);
            }
        }
        await page.select('.layout-choice','keyboard');
        await scan('PNSELL1-00000000-0000-4000-8000-000000000154');
        await page.waitForSelector('.seller-trigger.assigned');
        await page.focus('.discount input');
        await page.keyboard.type('10%');
        await waitTotal('99.00');
        assert.match(await screen.title(),/Test Bakery/);
        const shown=await screen.evaluate(()=>document.body.innerText);
        assert.match(shown,/11\.00/);
        assert.doesNotMatch(shown,/Meena|PNSELL|S014/i);
        assert.equal(await db.collection('sales').countDocuments(),0);
        await page.keyboard.press('F2');
        await page.keyboard.down('Shift');
        await page.keyboard.press('F9');
        await page.keyboard.up('Shift');
        await waitFor(()=>document.querySelector('.notice')&&document.querySelector('footer').innerText.includes('99.00'));
        await waitFor(()=>!document.querySelector('footer').innerText);
        assert.equal(await db.collection('sales').countDocuments(),1);
        await scan(first);
        await waitTotal('40.00');
        // The customer needs to see an earlier line change even when the basket is long.
        await screen.setViewport({width:480,height:360});
        for(const [i,item] of extras.entries()){
            await scan(item.barcodes[0]);
            await waitTotal((50+10*i)+'.00');
        }
        await scan(first);
        await waitTotal('160.00');
        const bounds=await screen.evaluate(()=>{
            const main=document.querySelector('main');
            const view=main.getBoundingClientRect();
            const recent=main.querySelector('.recent');
            const row=recent.getBoundingClientRect();
            return {top:row.top-view.top,bottom:view.bottom-row.bottom,
                text:recent.innerText,overflow:main.scrollHeight-main.clientHeight};
        });
        console.log('Earlier line',JSON.stringify(bounds));
        if(process.env.BOARD)await screen.screenshot({path:process.env.BOARD+'/earlier.png'});
        assert.match(bounds.text,/Croissant/);
        assert.ok(bounds.overflow>0 && bounds.top>=-1 && bounds.bottom>=-1);
        assert.equal(await db.collection('sales').countDocuments(),1);
        await page.evaluate(()=>localStorage.setItem('branch_id_set','synthetic-closed'));
        await waitFor(()=>document.body.innerText.includes('disconnected'));
        assert.equal(await screen.title(),'Posnic');
        assert.doesNotMatch(await screen.evaluate(()=>document.body.innerText),/Croissant|40\.00/i);
        console.log('Display totals, discount, reset, one sale and branch disconnect passed');
    }finally{await screen.close();}
};
