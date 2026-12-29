const assert=require('node:assert/strict');

module.exports=async function productNavigation(page){
    const requests=[];
    const track=request=>{
        const url=new URL(request.url());
        if(url.pathname==='/sales/keyboard-preview'){
            const kind=url.searchParams.get('kind');
            if(kind==='search'||kind==='barcode')requests.push(kind);
        }
    };
    page.on('request',track);
    try{
        await page.focus('#product-query');
        for(const [term,key] of [['81230000011','ArrowDown'],['BAKE42','ArrowUp']]){
            requests.length=0;
            const start=performance.now();
            // Keep both keys in one turn so even a fast local API must reply later.
            await page.$eval('#product-query',(input,term,key)=>{
                input.value=term;
                input.dispatchEvent(new Event('input',{bubbles:true}));
                for(const value of [key,'Enter']){
                    input.dispatchEvent(new KeyboardEvent('keydown',{
                        key:value,bubbles:true,cancelable:true
                    }));
                }
            },term,key);
            await page.waitForFunction(()=>document.querySelector('.shelf button:focus') ||
                document.querySelector('#product-query').value==='',{timeout:5000});
            console.log('elapsed product navigation ms',Math.round(performance.now()-start),requests);
            assert.deepEqual(requests,['search'],'browsing a prefix must not run an exact scan');
            assert.match(await page.$eval('.shelf button:focus',b=>b.innerText),/Croissant/);
            assert.equal(await page.$('.lines>div'),null);
            if(process.env.BOARD && key==='ArrowDown')await page.screenshot({path:process.env.BOARD+'/prefix.png'});
            await page.keyboard.press('Escape');
            await page.waitForSelector('#product-query:focus',{timeout:5000});
            await page.keyboard.press('Escape');
            assert.equal(await page.$eval('#product-query',el=>el.value),'');
        }
    }finally{
        page.off('request',track);
    }
};
