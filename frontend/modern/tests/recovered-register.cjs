'use strict';
const assert = require('node:assert/strict');

// Disposable signed-in app only. Exercise the real journal, dialog and Retry button.
// Simulate the pending reply and drawer boundary. No posted payment or device access.
module.exports = async function recoveredRegister(page, {origin, db}) {
    assert.ok(['localhost','127.0.0.1'].includes(new URL(origin).hostname));
    assert.equal(new URL(page.url()).origin, origin);
    const sales = db.collection('sales');
    const before = await sales.find({}).sort({_id:1}).toArray();
    await page.waitForFunction(()=>location.hash==='#/dashboard' && window.PosnicPro?.orderRecovery && PosnicPro.local.get('userid') &&
        PosnicPro.local.get('branch_id_set') && document.readyState==='complete' &&
        document.querySelector('#setup_checklist_cards a')?.offsetWidth,{timeout:60000});
    const retry = '#desktop-order-recovery[open] button[data-t="lang_retry"]';
    await page.evaluate(()=>{
        const app=PosnicPro, journal=app.sales.submissionJournal();
        if(journal.pending(true).length) throw Error('Test needs an empty submission journal');
        const original={post:app.post, drawer:app.sales.openPaidDrawer, alert:app.alert, register:app.sales.saleRegisterId};
        const test=window.registerFixture={original, requests:[], commands:[], journal};
        app.sales.saleRegisterId=()=> 'fixture-shift';
        app.sales.openPaidDrawer=data=>test.commands.push(data.drawerSale);
        app.alert=()=>{};
        app.post=(params,done)=>{
            if(params.url!=='sales' || test.reply) throw Error('Unexpected retry');
            test.requests.push(params.data);
            test.reply=done;
        };
        test.prepare=key=>{
            journal.save({idempotencyKey:key,register_id:'fixture-shift',sale_process:'Add',
                sales_total:12,items:[{item_name:'Coffee',item_quantity:1,item_price:12}]},{currency:'USD',digits:2});
            app.orderRecovery.show();
        };
        test.prepare('qa-recovery-late');
    });
    try {
        for(const mode of ['otherBranch','duplicate','fresh']){
            await page.waitForFunction(selector=>{
                const button=document.querySelector(selector);
                return button?.offsetWidth && !button.disabled;
            },{timeout:15000},retry);
            await page.focus(retry);
            await page.keyboard.press('Enter');
            await page.waitForFunction(()=>!!window.registerFixture.reply,{timeout:5000});
            const state=await page.evaluate(mode=>{
                const test=window.registerFixture;
                const done=test.reply;
                test.reply=null;
                const id=(mode==='fresh'?'b':'a').repeat(24);
                const get=PosnicPro.local.get;
                try {
                    // Change only the synchronous branch lookup for the reply.
                    if(mode==='otherBranch') PosnicPro.local.get=function(key){
                        return key==='branch_id_set'?'fixture-other':get.apply(this,arguments);
                    };
                    done({type:'success',data:{sales_id:id,...(mode==='duplicate'?{duplicate:true}:{drawerSale:id})}});
                } finally { PosnicPro.local.get=get; }
                const pending=test.journal.pending().length;
                if(mode==='otherBranch') PosnicPro.orderRecovery.show();
                if(mode==='duplicate') test.prepare('qa-recovery-fresh');
                return {pending,commands:test.commands,retries:test.requests.length,
                    same:test.requests[0]===test.requests[1]};
            },mode);
            assert.equal(state.pending,mode==='otherBranch'?1:0);
            assert.deepEqual(state.commands,mode==='fresh'?['b'.repeat(24)]:[]);
            assert.equal(state.retries,['otherBranch','duplicate','fresh'].indexOf(mode)+1);
            if(mode!=='otherBranch') assert.ok(state.same);
            console.log('STATE recovered register',mode,state.pending,state.commands.length);
        }
        assert.deepEqual(await sales.find({}).sort({_id:1}).toArray(),before);
    } finally {
        await page.evaluate(()=>{
            const app=PosnicPro,{original}=window.registerFixture;
            app.post=original.post;
            app.alert=original.alert;
            app.sales.saleRegisterId=original.register;
            app.sales.openPaidDrawer=original.drawer;
            document.getElementById('desktop-order-recovery')?.close();
            delete window.registerFixture;
        });
    }
};
