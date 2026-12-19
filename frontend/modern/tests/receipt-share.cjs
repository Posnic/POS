const assert=require('node:assert/strict');
const api=require('node:module').createRequire(require.resolve('../../../api/package.json'));

exports.install=async(db,mode)=>{
    const Messaging=api('./src/services/messaging.service');
    const sent=[];
    // Never allow publication, including the simulated transport-change case.
    api('./src/utils/s3').s3Config=()=>({});
    let changed=false;
    Messaging.prototype.getSettings=async()=>({whatsapp_enabled:true,whatsapp_transport:changed?'connector':'inprocess'});
    Messaging.prototype.sendWhatsapp=async(branch,phone,message,delivery)=>{
        sent.push({branch,phone,message,delivery});
        if(mode==='lost') throw Error('Synthetic sender interruption');
        return {ok:true,queued:mode==='queued'};
    };
    const branch=await db.collection('branches').findOne({});
    await db.collection('branches').updateOne({_id:branch._id},{$set:{
        whatsapp_receipt:mode!=='off',module_messaging_enable:true
    }});
    if(mode!=='restricted')await db.collection('users').updateOne({username:'bakery'},{$set:{
        'access.messaging.send_whatsapp':true,'access.messaging.read':true
    }});
    if(mode==='restricted')await db.collection('users').updateOne({username:'bakery'},{$set:{
        usertype:'cashier','access.pos.reprint_receipt':true,'access.messaging.send_whatsapp':false
    }});
    const sample=await db.collection('whatsapptemplates').insertOne({
        license:branch.license,branch_id:branch._id,branch_name:branch.branch_name,
        name:'Sale summary',message:'Thank you {customer_name} · {sale_id} · {total_amount}',template_type:'sales_receipt',is_active:true
    });
    return async({page,capture,recorded})=>{
        const root='#receipt-message ',send=root+'button.primary',number=root+'[type=tel]',text=root+'textarea';
        if(['off','restricted'].includes(mode)){
            assert.ok(await page.$eval('#share-receipt',el=>el.hidden));
            const status=await page.evaluate(id=>new Promise(resolve=>PosnicPro.post({
                url:'sales/modern/share/'+id,data:'{}',quietStatuses:[403]
            },()=>resolve(200),xhr=>resolve(xhr.status))),String(recorded._id));
            assert.equal(status,403);
            assert.equal(sent.length,0);
            console.log('PASS manual receipt unavailable and refused',mode);
            return;
        }
        await page.waitForSelector('#share-receipt',{visible:true,timeout:5000});
        await page.click('#share-receipt');
        await page.waitForSelector(root+'select option[value="'+sample.insertedId+'"]',{timeout:5000});
        assert.ok(await page.$eval(root+'.verify-phone',el=>!el.getClientRects().length));
        await page.type(number,'123');
        await page.click(send);
        assert.ok(await page.$eval(number,el=>el===document.activeElement));
        await capture('share-invalid');
        await page.$eval(number,el=>el.value='');
        await page.type(number,'+44 7700 900123');
        await page.select(root+'select',String(sample.insertedId));
        await page.waitForFunction(s=>document.querySelector(s).value.includes('72.00'),{timeout:5000},text);
        const original=await page.$eval(text,el=>el.value);
        assert.ok(original.includes(recorded.sales_id)&&original.includes('Test customer'),original);
        await page.focus(text);
        await page.keyboard.press('End');
        await page.keyboard.type('!');
        await page.click(send);
        assert.equal(await page.$eval(send,b=>b.disabled),true);
        assert.equal(sent.length,0);
        await capture('share-review');
        if(mode==='changed')changed=true;
        await page.click(root+'[type=checkbox]');
        await page.$eval(send,b=>{b.click();b.click();});
        await page.waitForSelector(send,{hidden:true,timeout:8000});
        assert.ok(await page.$eval(root+'.verify-phone',el=>!el.getClientRects().length));
        const status=await page.$eval(root+'[role=status]',el=>el.innerText);
        if(mode==='changed'){
            assert.match(status,/unavailable/i);
            assert.equal(sent.length,0);
            await capture('share-changed');
            await page.click(root+'footer button');
            console.log('PASS changed sender refused before dispatch');
            return;
        }
        assert.match(status,mode==='lost'?/unconfirmed/i:mode==='queued'?/waiting/i:/accepted/i);
        assert.equal(sent.length,1);
        assert.equal(sent[0].message,original+'!');
        assert.equal(sent[0].phone,'447700900123');
        assert.equal(sent[0].delivery.document.url,null);
        assert.equal(sent[0].delivery.document.buffer.subarray(0,5).toString(),'%PDF-');
        assert.ok(await page.$eval('#receipt-message',el=>el.scrollWidth<=el.clientWidth+1));
        await capture('share-result');
        await page.click(root+'footer button');
        await page.waitForFunction(()=>document.activeElement.id==='share-receipt');
        console.log('PASS manual receipt',mode,'one local PDF with edited preview and focus restored');
    };
};
