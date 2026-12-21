'use strict';
const assert=require('node:assert/strict');

module.exports=async({page,db,sale,activate,capture,touch,key,pack,errors})=>{
    const trigger=(touch?'#receipt-status':'#sale-cart > [role=status]')+' .return-items';
    const item=db.collection('items');
    const bill=()=>db.collection('sales').findOne({_id:sale._id});
    const balance=async()=> (await item.findOne({name:'Croissant'})).available_quantity;
    const returns=()=>db.collection('stocklogs').find({process:'Return Sale'}).toArray();
    const close='#refund footer button:first-child';
    const submit='#refund .primary';
    // Units were renamed and repriced after the purchase. Only the original
    // receipt can say which package this customer bought.
    await item.updateOne({name:'Croissant'},{$set:{selling_units:[{unit:'Bag',factor:1,price:60}]}});
    const labels=[];
    const reviews=[];
    const balances=[];
    for(const [index,unit] of ['100 g','200 g'].entries()){
        await page.waitForSelector(trigger,{visible:true,timeout:6000});
        await activate(trigger);
        await page.waitForSelector('#refund .refund-line input',{visible:true,timeout:6000});
        const rows=await page.$$('#refund .refund-line');
        assert.equal(rows.length,2-index);
        if(!index){
            labels.push(...await page.$$eval('#refund .refund-line input',els=>els.map(e=>e.getAttribute('aria-label'))));
            console.log('Return quantity labels',labels);
        }
        const row=rows[0];
        assert.ok(await row.evaluate((r,u)=>r.innerText.includes(u),unit));
        assert.ok(await row.evaluate((r,u)=>[...r.querySelectorAll('button,input')].every(
            el=>el.getAttribute('aria-label').includes(u)),unit));
        await capture('select-'+index);
        const field=await row.$('input');
        if(!index){
            await field.focus();
            await page.keyboard.press('Home');
            await page.keyboard.down('Shift');
            await key('End');
            await page.keyboard.up('Shift');
            await page.keyboard.type('0.5');
            await activate(submit);
            await page.waitForFunction(()=>document.querySelector('#refund [role=alert]').textContent.length>0,{timeout:3000});
            assert.equal((await returns()).length,0);
            await capture('invalid');
            await key('ArrowDown');
        }
        if(touch)await (await row.$('button:last-child')).tap();
        else {await field.focus();await key('ArrowUp');}
        const selected=await field.evaluate(el=>el.value);
        await activate(submit);
        await page.waitForFunction(label=>document.querySelector('#refund .primary').textContent===label,{timeout:6000},
            pack.lang_modern_record_return||'Record refund');
        const text=await page.$eval('#refund section',e=>e.innerText);
        reviews.push(text);
        console.log('Review',text);
        await capture('review-'+index);
        if(!index){
            await activate(close);
            assert.equal(await page.$eval('#refund .refund-line input',e=>e.value),selected);
            assert.equal((await returns()).length,0);
            await activate(submit);
            await page.waitForFunction(label=>document.querySelector('#refund .primary').textContent===label,{timeout:6000},
                pack.lang_modern_record_return||'Record refund');
        }
        const recorded=page.waitForResponse(r=>new URL(r.url()).pathname==='/sales/modern/return-record',{timeout:6500});
        await activate(submit);
        const response=await recorded;
        assert.equal(response.status(),200);
        await page.waitForFunction(label=>document.querySelector('#refund p').textContent===label,{timeout:5000},
            pack.lang_modern_refund_recorded||'Refund recorded.');
        assert.equal(await page.$eval('#refund [role=alert]',e=>e.innerText),'');
        await capture('done-'+index);
        balances.push(await balance());
        console.log('Refund', (await bill()).items_return_total, 'balance',balances.at(-1));
        assert.equal((await bill()).items_return_total,index?12:4);
        assert.equal((await returns()).length,index+1);
        await activate(close);
        await page.waitForSelector('#refund:not([open])');
    }
    const logs=await returns();
    const saved=await bill();
    console.log('Restock history',logs.map(l=>[l.opening_balance,l.closing_balance]));
    assert.equal(saved.return_refund_transactions.length,2);
    assert.equal(saved.sale_process,'FullReturn');
    assert.deepEqual(balances,[.1,.3]);
    assert.deepEqual(logs.map(l=>[l.opening_balance,l.closing_balance]),[[0,.1],[.1,.3]]);
    for(const [i,unit] of ['100 g','200 g'].entries()){
        assert.ok(labels[i].includes(unit),labels[i]);
        assert.ok(reviews[i].includes(unit),reviews[i]);
    }
    const receipt=require('../../../api/src/services/return-receipt').project(saved).receipt_returns;
    assert.equal(receipt.net,0);
    assert.equal(receipt.refunded,12);
    assert.deepEqual(receipt.refunds.map(r=>[r.amount,r.lines[0].quantity,r.lines[0].unit]),[[4,1,'100 g'],[8,1,'200 g']]);
    await activate(trigger);
    await page.waitForSelector('#refund .return-reprint button',{visible:true,timeout:5000});
    await activate('#refund .return-reprint button');
    await page.waitForSelector('#saved-receipt iframe',{timeout:5000});
    for(const size of ['58','80','a4']){
        await page.select('#saved-receipt label select',size);
        const frame=await (await page.$('#saved-receipt iframe')).contentFrame();
        await frame.waitForSelector('[data-receipt-design="'+size+'"] .rd-returns',{timeout:4000});
        const summary=await frame.$eval('.rd-returns',el=>{
            el.scrollIntoView({block:'end'});
            return {text:el.innerText,total:el.querySelector('.rd-grand-total').innerText,
                fits:el.scrollWidth<=el.clientWidth+1&&document.documentElement.scrollWidth<=document.documentElement.clientWidth+1};
        });
        console.log(size,summary);
        assert.ok(summary.fits&&summary.total.includes('0.00'));
        for(const unit of ['100 g','200 g'])assert.ok(summary.text.includes(unit));
        for(const key of ['lang_cash','lang_refund','lang_modern_total_refunded','lang_after_returns']){
            const label=saved.wording_snapshot?.locales?.[process.env.POSNIC_TEST_UNIT_LANG]?.values?.[key]||pack[key];
            if(label)assert.ok(summary.text.replace(/\s+/gu,' ').includes(label),key);
        }
        await capture('paper-'+size);
    }
    assert.equal(await balance(),.3);
    assert.equal((await returns()).length,2);
    assert.deepEqual(errors,[]);
};
