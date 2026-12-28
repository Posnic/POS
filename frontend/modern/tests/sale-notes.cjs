const assert=require('node:assert/strict');
module.exports=async function exercise(page,db){
    const press=key=>page.keyboard.press(key);
    const chord=async(modifier,key)=>{
        await page.keyboard.down(modifier);
        await press(key);
        await page.keyboard.up(modifier);
    };
    const openNote=async()=>{
        await chord('Alt','8');
        await page.waitForSelector('#note-editor[open]',{timeout:4000});
        assert.ok(await page.evaluate(()=>document.activeElement.matches('#note-editor textarea')));
    };
    const text='Pack separately\nبدون سكر';
    await press('F2');
    await page.keyboard.type('Cro');
    await press('Enter');
    await page.waitForSelector('#kb-save:enabled');
    assert.equal(await page.$eval('#sale-note kbd',el=>el.textContent),'Alt+8');
    await openNote();
    await page.keyboard.type('Pack separately');
    await press('Enter');
    await page.keyboard.sendCharacter('بدون سكر');
    assert.equal(await page.$eval('#note-editor textarea',el=>el.value),text);
    if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/editor.png'});
    await chord('Control','Enter');
    console.log('After Ctrl Enter',await page.evaluate(()=>[document.querySelector('#note-editor').open,document.activeElement.id]));
    assert.equal(await page.$eval('#note-editor',el=>el.open),false);
    assert.equal(await page.evaluate(()=>document.activeElement.id),'product-query');
    await openNote();
    assert.equal(await page.$eval('#note-editor textarea',el=>el.value),text);
    await page.keyboard.type(' canceled');
    await press('Escape');
    await page.waitForSelector('#note-editor:not([open])');
    await press('F9');
    await page.waitForSelector('#cash[open]');
    assert.equal(await page.$eval('#cash-notes div',el=>el.textContent),text);
    const original=page.viewport();
    await page.setViewport({width:320,height:568});
    await page.waitForSelector('#cash-given:focus',{timeout:4000});
    for(let i=0;i<30 && !(await page.evaluate(()=>document.activeElement.id==='payment-note'));i++)await press('Tab');
    assert.equal(await page.evaluate(()=>document.activeElement.id),'payment-note');
    await press('Enter');
    await page.waitForSelector('#note-editor[open]',{timeout:3000});
    await page.keyboard.type('Exact cash');
    await chord('Control','Enter');
    assert.equal(await page.evaluate(()=>document.activeElement.id),'payment-note');
    assert.deepEqual(await page.$$eval('#cash-notes div',els=>els.map(e=>e.textContent)),[text,'Exact cash']);
    assert.ok(await page.$eval('#payment-note',el=>{
        const box=el.getBoundingClientRect();
        const dialog=el.closest('dialog');
        return el.contains(document.elementFromPoint(box.left+box.width/2,box.top+box.height/2)) &&
            el.classList.contains('has-note') && dialog.scrollWidth<=dialog.clientWidth+1;
    }));
    assert.ok(await page.$eval('#confirm',el=>{
        const box=el.getBoundingClientRect();
        return box.bottom<=el.closest('dialog').getBoundingClientRect().bottom &&
            el.contains(document.elementFromPoint(box.left+box.width/2,box.top+box.height/2));
    }));
    if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/payment-note.png'});
    await page.setViewport(original);
    await press('Escape');
    assert.equal(await db.collection('sales').countDocuments(),0);
    await chord('Shift','F9');
    await page.waitForFunction(()=>!document.querySelector('.lines').childElementCount && document.activeElement.id==='product-query');
    const saved=await db.collection('sales').find().toArray();
    assert.equal(saved.length,1);
    assert.equal(saved[0].sales_description,text);
    assert.equal(saved[0].payment_description,'Exact cash');
    assert.equal(Number(saved[0].sales_total),40);
    assert.ok(await page.$eval('#sale-note',el=>el.hidden));
    console.log('Multiline note, cancel, review and single saved receipt passed');
};
