const assert=require('node:assert/strict');

// Temporary synthetic roster, scoped to the isolated Test Bakery.
exports.expand=async db=>{
    const branch=await db.collection('branches').findOne({branch_name:'Test Bakery'});
    assert.ok(branch);
    const settings=db.collection('settings');
    const scope={license:branch.license,branch_id:branch._id,kind:'sales_team'};
    const doc=await settings.findOne(scope);
    assert.equal(doc.people.length,1);
    assert.equal(doc.people[0].code,'S014');
    const people=doc.people.concat(Array.from({length:1000},(_,i)=>{
        const serial=String(i).padStart(4,'0');
        return {name:'Staff '+serial,code:'QA'+serial,id:'3812'+serial.padStart(20,'0'),
            badge:'00003812-0000-4000-8000-'+serial.padStart(12,'0'),active:true};
    }));
    const filter={...scope,_id:doc._id,revision:doc.revision};
    assert.equal((await settings.updateOne({...filter,people:doc.people},{$set:{people}})).modifiedCount,1);
    return async()=>{
        assert.equal((await settings.updateOne({...filter,people},{$set:{people:doc.people}})).modifiedCount,1);
        assert.deepEqual(await settings.findOne(scope),doc);
        console.log('Original isolated roster restored');
    };
};

exports.exercise=async(page,snap)=>{
    const trigger='#classic-salesperson .seller-trigger';
    const field='#classic-salesperson dialog[open] input:focus';
    await page.waitForSelector('#classic-salesperson .seller-query input:not([readonly])',{timeout:15000});
    const value=()=>page.evaluate(()=>PosnicPro.sales.seller.value());
    const before=await value();
    await page.setViewport({width:1024,height:768});
    await page.evaluate(()=>PosnicPro.i18n.change('en'));
    await page.click(trigger);
    await page.waitForSelector(field,{timeout:5000});
    const timing=await page.$eval(field,input=>{
        const list=document.getElementById(input.getAttribute('aria-controls'));
        return ['sta','s','staff 0999','','staff'].map(query=>{
            const start=performance.now();
            input.value=query;
            input.dispatchEvent(new Event('input',{bubbles:true}));
            const handler=performance.now()-start;
            const height=list.scrollHeight;
            return {query,handlerMs:Math.round(handler*10)/10,ms:Math.round((performance.now()-start)*10)/10,rows:list.childElementCount,height};
        });
    });
    console.log('Roster timing',JSON.stringify(timing));
    assert.ok(timing.every(sample=>sample.rows<=32));
    await snap('grid-list');
    const press=key=>page.keyboard.press(key);
    const selected=()=>page.$eval(field,el=>{
        const row=document.getElementById(el.getAttribute('aria-activedescendant'));
        const bounds=row.parentElement.getBoundingClientRect(),box=row.getBoundingClientRect();
        return [Number(row.getAttribute('aria-posinset')),Number(row.getAttribute('aria-setsize')),
            box.top>=bounds.top-1 && box.bottom<=bounds.bottom+1];
    });
    const scroll=async down=>{
        await page.$eval(field,(el,down)=>{
            const list=document.getElementById(el.getAttribute('aria-controls'));
            list.scrollTop=down?list.scrollHeight:0;
        },down);
    };
    assert.deepEqual(await selected(),[1,1000,true]);
    await scroll(true);
    await page.waitForFunction(()=>document.querySelector('[aria-posinset="33"]'),{timeout:5000});
    for(let i=0;i<66;i++)await press('ArrowDown');
    assert.deepEqual(await selected(),[67,1000,true]);
    await page.keyboard.type(' 09');
    assert.deepEqual(await selected(),[1,100,true]);
    await press('Escape');
    assert.equal(await value(),before);
    await page.setViewport({width:390,height:620});
    await page.evaluate(()=>PosnicPro.i18n.change('ar'));
    await page.click(trigger);
    await page.waitForSelector(field,{timeout:5000});
    await page.keyboard.type('a099');
    await press('ArrowDown');
    await snap('keyboard-list');
    const code=await page.$eval(field,el=>document.getElementById(el.getAttribute('aria-activedescendant')).children[1].textContent);
    assert.equal(code,'QA0991');
    if(before)page.once('dialog',dialog=>dialog.accept());
    await press('Enter');
    await page.waitForSelector('#sales_new_item_name:focus',{timeout:5000});
    assert.equal(await value(),code);
    await page.click(trigger);
    await page.waitForSelector(field,{timeout:5000});
    await snap('modern-list');
    assert.deepEqual(await selected(),[993,1001,true]);
    await scroll(false);
    await page.waitForFunction(()=>document.querySelector('[aria-posinset="950"]'),{timeout:5000});
    for(let i=0;i<35;i++)await press('ArrowUp');
    assert.deepEqual(await selected(),[958,1001,true]);
    for(let i=0;i<35;i++)await press('ArrowDown');
    assert.equal(await page.$eval(field,el=>document.getElementById(el.getAttribute('aria-activedescendant')).children[1].textContent),code);
    await press('Escape');
    assert.equal(await value(),code);
    console.log('Large roster selection and dismissal passed');
};
