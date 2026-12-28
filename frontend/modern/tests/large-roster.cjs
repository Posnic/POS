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
    const customer='#infobar-settings-sidebar-customer';
    const draft=customer+' #customer_name';
    const originalName=await page.$eval(draft,el=>el.value);
    await page.$eval(draft,el=>{el.value='Unsaved QA draft';});
    const closed='body > .infobar-settings-sidebar:not(.sidebarshow,.sidebarview)';
    const skipped=()=>page.$$eval(closed,panels=>panels.filter(el=>getComputedStyle(el).contentVisibility==='hidden').length);
    assert.equal(await skipped(),0);
    await page.click(trigger);
    await page.waitForSelector(field,{timeout:5000});
    assert.ok(await skipped()>=3);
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
    // Compare layout in the same session, with identical queries and roster.
    // Log samples without attaching a machine-dependent pass threshold.
    const comparison=await page.$eval(field,(input,closed)=>{
        const list=document.getElementById(input.getAttribute('aria-controls'));
        const overrides=document.createElement('style');
        overrides.textContent=closed+'{content-visibility:visible!important}';
        const samples=[];
        try{
            for(const skip of [false,true,true,false]){
                if(skip)overrides.remove();
                else document.head.append(overrides);
                void list.scrollHeight;
                const times=[];
                for(const query of ['s','st','sta','staf','staff']){
                    const start=performance.now();
                    input.value=query;
                    input.dispatchEvent(new Event('input',{bubbles:true}));
                    void list.scrollHeight;
                    times.push(Math.round((performance.now()-start)*10)/10);
                }
                samples.push({skip,times});
            }
        }finally{overrides.remove();}
        return samples;
    },closed);
    console.log('Closed drawer comparison',JSON.stringify(comparison));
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
    assert.equal(await skipped(),0);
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
    assert.equal(await skipped(),0);
    assert.equal(await page.$eval(draft,el=>el.value),'Unsaved QA draft');
    await page.$eval(draft,(el,text)=>{el.value=text;},originalName);
    await page.setViewport({width:1024,height:768});
    const saleName=await page.$eval('#sales_new_customer_name',el=>el.value);
    await page.evaluate(()=>PosnicPro.customers.triggerModules());
    await page.waitForSelector(customer+'.sidebarshow #customer_name',{visible:true,timeout:6000});
    await page.waitForFunction(sel=>{
        const el=document.querySelector(sel),r=el.getBoundingClientRect();
        return r.width>80 && el===document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
    },{timeout:5000},draft);
    const expectedName=saleName==='Walk-In-Customer'?'':saleName;
    assert.equal(await page.$eval(draft,el=>el.value),expectedName);
    await page.click(draft);
    await page.$eval(draft,el=>el.select());
    await page.keyboard.type('QA');
    assert.equal(await page.$eval(draft,el=>el.value),'QA');
    await snap('review');
    await page.click(customer+' .infobar-settings-close');
    await page.waitForSelector(customer+'.sidebarshow',{hidden:true,timeout:5000});
    assert.equal(await value(),code);
    assert.equal(await page.$eval('#sales_new_customer_name',el=>el.value),saleName);
    // Check the opposite case on this same runtime without submitting or
    // changing the persisted bill. The test records both have no linked ID.
    assert.equal(await page.$eval('#sales_new_customer_id',el=>el.value),'');
    const other=saleName==='Walk-In-Customer'?'QA Name':'Walk-In-Customer';
    await page.$eval('#sales_new_customer_name',(el,name)=>{el.value=name;},other);
    try{
        await page.evaluate(()=>PosnicPro.customers.triggerModules());
        await page.waitForSelector(customer+'.sidebarshow #customer_name',{visible:true,timeout:6000});
        assert.equal(await page.$eval(draft,el=>el.value),other==='Walk-In-Customer'?'':other);
        await page.evaluate(()=>PosnicPro.HideSideBarModal());
    }finally{
        await page.$eval('#sales_new_customer_name',(el,name)=>{el.value=name;},saleName);
    }
    console.log('Large roster selection, draft retention and customer panel reopening passed');
};
