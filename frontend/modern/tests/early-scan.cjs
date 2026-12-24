const assert=require('node:assert/strict');

module.exports=async function earlyScan(page,db){
    const key=k=>page.keyboard.press(k);
    const scan=async code=>{await page.keyboard.type(code);await key('Enter');};
    const suffix='8123000001123';
    const updated=await db.collection('items').updateOne({name:'Danish Pastry'},{$set:{barcodes:[suffix]}});
    assert.equal(updated.matchedCount,1);
    const count=name=>db.collection(name).countDocuments();
    const sales=await count('sales'), logs=await count('stocklogs');
    await key('F2');
    await scan('Cro');
    await page.waitForSelector('#kb-save:enabled');
    let started,hold,sends=0;
    await page.setRequestInterception(true);
    page.on('request',async request=>{
        if(new URL(request.url()).pathname==='/sales' && request.method()==='POST'){
            sends++;
            started();
            await hold;
        }
        await request.continue();
    });
    for(const scenario of ['crossing','complete','unfinished']){
        let release;
        const start=new Promise(resolve=>{started=resolve;});
        hold=new Promise(resolve=>{release=resolve;});
        const expected=sends+1;
        await page.keyboard.down('Shift');
        await key('F9');
        await page.keyboard.up('Shift');
        let timer;
        try{
            await Promise.race([start,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('missing sale')),8000);})]);
            await page.keyboard.type('99');
            if(scenario==='complete')await key('Tab');
        }finally{clearTimeout(timer);release();}
        await page.waitForFunction(()=>document.activeElement.id==='product-query'&&!document.querySelector('.lines').childElementCount);
        if(scenario==='crossing')await scan(suffix);
        await page.waitForFunction(()=>document.querySelector('.lines').childElementCount||document.querySelector('.missed-scans:not([hidden])'),{timeout:7000});
        console.log('Early scan rows',await page.$$eval('.lines > div',rows=>rows.length),'sends',sends);
        assert.equal(await page.$('.lines > div'),null);
        await page.waitForSelector('.missed-scans',{visible:true});
        assert.equal(await page.$eval('#product-query',el=>el.value),'');
        if(process.env.BOARD && scenario==='crossing')await page.screenshot({path:process.env.BOARD+'/interrupted.png'});
        await key('Escape');
        await page.waitForSelector('.missed-scans',{hidden:true});
        await scan(suffix);
        await page.waitForSelector('#kb-save:enabled');
        assert.equal(await page.$$eval('.lines > div',rows=>rows.length),1);
        assert.match(await page.$eval('.lines',el=>el.textContent),/Danish Pastry/);
        assert.equal(sends,expected);
        assert.equal(await count('sales'),sales+expected);
        assert.equal(await count('stocklogs'),logs+expected);
        console.log('Early scan refused and rescan passed',scenario);
    }
};
