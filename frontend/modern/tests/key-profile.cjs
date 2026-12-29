// Signed-in disposable shop. No mouse or synthetic DOM key dispatch.
const assert=require('node:assert/strict');
module.exports=async(page,db,session)=>{
    const press=key=>page.keyboard.press(key);
    const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:4500});
    const alt=async key=>{
        await page.keyboard.down('Alt');
        try{ await press(key); }finally{ await page.keyboard.up('Alt'); }
    };
    const scope='posnic.keys.v1.'+JSON.stringify([session.user,session.branch]);
    const saved={'Alt+W':'F10', 'Alt+7':'F11','page:items':'ArrowUp',
        'page:keyboard-sale.ext-absent':'ArrowRight','page:keyboard-sale.more':'ArrowDown','focus:items:name':'Home'};
    const read=()=>page.evaluate(key=>JSON.parse(localStorage.getItem(key)),scope);
    await wait('#product-query:focus');
    await page.evaluate((key,data)=>localStorage.setItem(key,JSON.stringify(data)),scope,saved);
    await page.reload();
    await wait('#product-query:focus');
    const edit=async()=>{
        await alt('/');
        await wait('#close-guide:focus');
        await press('Tab');
        await press('Tab');
        await wait('#edit-keys:focus');
        await press('Enter');
        await wait('#key-action:focus');
        await press('Enter');
        await page.keyboard.type('line dis');
        await press('Enter');
        assert.equal(await page.$eval('#key-action',el=>el.textContent),'Line discount');
        await press('Tab');
        await wait('#key-choice:focus');
    };
    await edit();
    await press('F10');
    assert.ok(await page.$('#key-save:disabled'));
    await page.keyboard.down('Control');
    try{ await press('F8'); }finally{ await page.keyboard.up('Control'); }
    await press('Tab');
    await wait('#key-save:focus');
    await press('Enter');
    await wait('#key-choice:focus');
    if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/saved.png'});
    await press('Escape');
    const id='page:keyboard-sale.line-discount';
    assert.deepEqual(await read(),{...saved,[id]:'Ctrl+F8'});
    await page.reload();
    await wait('#product-query:focus');
    for(const [index,name] of ['Croissant','Cinnamon Roll'].entries()){
        await page.keyboard.type(name);
        await press('Enter');
        await page.waitForFunction(n=>document.querySelectorAll('.lines>div').length===n &&
            document.querySelector('#kb-save:enabled'),{timeout:6000},index+1);
    }
    await press('ArrowUp');
    await wait('.lines>div:first-child[data-current]:focus-within');
    await press('ArrowRight');
    await page.waitForFunction(()=>document.querySelector('.lines>div:first-child [role=spinbutton]').textContent==='2',{timeout:3000});
    await press('ArrowDown');
    await wait('.kb-extra[open] button:focus');
    await press('ArrowUp');
    assert.equal(await page.$eval('.kb-extra[open]',el=>[...el.querySelectorAll('button:enabled')]
        .filter(button=>button.getClientRects().length).at(-1)===document.activeElement),true);
    await press('Escape');
    assert.equal(await page.$eval('.lines>div:first-child [role=spinbutton]',el=>el.textContent),'2');
    await page.keyboard.down('Control');
    try{await press('F8');}finally{await page.keyboard.up('Control');}
    await wait('#line-discount[open] input:focus');
    await press('Escape');
    await edit();
    await press('Tab');
    await wait('#key-reset:focus');
    await press('Enter');
    await press('Escape');
    assert.deepEqual(await read(),saved);
    assert.equal(await page.$eval('.kb-line-discount kbd',el=>el.textContent),'Alt+9');
    await alt('9');
    await wait('#line-discount[open] input:focus');
    await press('Escape');
    assert.equal(await db.collection('sales').countDocuments(),0);
    console.log('Keyboard-only override, inactive keys, basket navigation and reset passed');
};
