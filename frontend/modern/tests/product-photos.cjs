const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const folder=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'product-photos-'));
process.env.POSNIC_UPLOADS_DIR=folder;
const requests=[];
const files=[];
exports.seed=async db=>{
    const store=require('../../../api/src/utils/image-store');
    assert.equal(store.UPLOAD_DIR,folder);
    const bytes=await require('node:module').createRequire(require.resolve('../../../api/package.json'))('sharp')(
        path.resolve(__dirname,'../../static/images/demo/bakery-croissant.webp')
    ).resize(96,96).png().toBuffer();
    const key=store.keyFor({tenantId:null,kind:'items',buffer:bytes,mimeType:'image/png'});
    await store.saveLocal(key,bytes);
    files.push(store.localPathFor(key));
    const corrupt=path.join(folder,'broken.png');
    fs.writeFileSync(corrupt,'bad png');
    files.push(corrupt);
    for(const [name,image] of [
        ['Croissant',key],['Cinnamon Roll','http://localhost:5000/uploads/broken.png'],
        ['Danish Pastry','https://example.invalid/unrelated.jpg'],['Sourdough',key.replace('local/', '1234567890abcdef12345678/')]
    ])await db.collection('items').updateOne({name},{$set:{image}});
};
exports.track=page=>page.on('request',req=>{
    const url=new URL(req.url());
    if(url.pathname.startsWith('/uploads/') || url.hostname==='example.invalid')requests.push(url.pathname);
});
exports.exercise=async(page,db)=>{
    const press=k=>page.keyboard.press(k);
    const layout=view=>page.select('.layout-choice',view);
    const capture=async name=>{
        if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/'+name+'.png'});
    };
    await page.setViewport({width:1024,height:768});
    await page.setCacheEnabled(false);
    requests.length=0;
    await page.focus('#product-query');
    await page.keyboard.sendCharacter('Croissant');
    await page.waitForSelector('.shelf button',{visible:true,timeout:4500});
    assert.equal(await page.$('.shelf img[src]'),null);
    await layout('grid');
    await page.waitForFunction(()=>document.querySelector('.shelf img')?.naturalWidth===96,{timeout:4500});
    assert.equal(requests.length,1);
    await page.click('#shelf-photos');
    await page.focus('#product-query');
    await page.keyboard.down('Control');
    await press('a');
    await page.keyboard.up('Control');
    await press('Backspace');
    await page.waitForFunction(()=>document.querySelectorAll('.shelf button').length===4);
    assert.equal(await page.$('.shelf img[src]'),null);
    await page.click('#shelf-photos');
    await page.waitForFunction(()=>document.querySelectorAll('.shelf img').length===1 &&
        document.querySelector('.shelf img').naturalWidth===96,{timeout:4500});
    assert.ok(requests.includes('/uploads/broken.png'));
    assert.ok(!requests.includes('/unrelated.jpg'));
    await capture('photos');
    await db.collection('items').updateOne({name:'Danish Pastry'},{$set:{image:'/static/images/demo/bakery-danish-pastry.webp'}});
    await page.focus('#product-query');
    await page.keyboard.sendCharacter('Danish');
    await page.waitForFunction(()=>document.querySelector('.shelf img[src$="bakery-danish-pastry.webp"]')?.naturalWidth>0,{timeout:4500});
    await capture('bundled');
    await page.focus('#product-query');
    await page.keyboard.down('Control');
    await press('a');
    await page.keyboard.up('Control');
    await press('Backspace');
    await page.waitForFunction(()=>document.querySelectorAll('.shelf button').length===4);
    assert.ok(requests.every(url=>url.startsWith('/uploads/local/items/') || url==='/uploads/broken.png'));
    const heights=await page.$$eval('.shelf button',buttons=>buttons.map(b=>b.getBoundingClientRect().height));
    console.log('STATE product tile heights',heights);
    assert.ok(Math.max(...heights)<=100);
    assert.equal(await page.$eval('.shelf img',i=>i.offsetWidth),64);
    const bad=await page.$$('.shelf button');
    assert.match(await bad[0].evaluate(b=>b.innerText),/Cinnamon Roll/);
    await bad[0].click();
    await page.waitForSelector('.lines>div',{timeout:4500});
    assert.match(await page.$eval('.lines',e=>e.textContent),/Cinnamon Roll/);
    await db.collection('branches').updateOne({branch_name:'Test Bakery'},{$set:{sales_search_display_fields:['price']}});
    await page.focus('#product-query');
    await page.keyboard.sendCharacter('Croissant');
    await page.waitForFunction(()=>document.querySelectorAll('.shelf button').length===1);
    assert.equal(await page.$('.shelf img'),null);
    assert.equal(await db.collection('sales').countDocuments(),0);
    console.log('STATE product photos, bad bytes, layout transition and search settings passed');
};
exports.cleanup=()=>{
    for(const file of files)fs.unlinkSync(file);
    for(const file of files){
        for(let dir=path.dirname(file);dir!==folder && dir.startsWith(folder+path.sep);dir=path.dirname(dir))
            fs.rmdirSync(dir);
    }
    fs.rmdirSync(folder);
};
