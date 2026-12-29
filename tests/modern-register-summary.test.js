'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {JSDOM}=require('jsdom');

test('Register summary reads on demand, discards late replies and clears figures on retry',async ctx=>{
    const {shiftSummary}=await import('../frontend/modern/register.mjs');
    const dom=new JSDOM('<main><header><strong>Counter</strong></header></main>');
    const doc=dom.window.document;
    const original=global.document;
    global.document=doc;
    ctx.after(()=>{
        if(original===undefined)delete global.document;
        else global.document=original;
        dom.window.close();
    });
    const life=new dom.window.AbortController();
    const pending=[];
    let vacant=true,visits=0;
    const next=()=>new Promise(resolve=>setImmediate(resolve));
    const trigger=shiftSummary(doc.querySelector('main'),{
        on:(node,event,fn)=>node.addEventListener(event,fn,{signal:life.signal}),
        readShift:()=>new Promise((resolve,reject)=>pending.push({resolve,reject})),
        canLeave:()=>vacant,openRegister:()=>{visits++;},
        signal:life.signal,shop:'Shop',registerName:'طاولة <QA>',money:String,t:(_,label)=>label
    });
    assert.equal(trigger.textContent,'طاولة <QA>');
    assert.equal(trigger.querySelector('qa'),null);
    const panel=doc.querySelector('dialog');
    panel.showModal=()=>{panel.open=true;};
    panel.close=()=>{
        panel.open=false;
        panel.dispatchEvent(new dom.window.Event('close'));
    };
    const refresh=panel.querySelector('footer button:first-child');
    assert.notEqual(refresh,panel.querySelector('#shift-wallet-return'));
    const details=panel.querySelector('#shift-details');
    const figures=()=>[...panel.querySelectorAll('dd')].map(e=>e.textContent);
    const data={expected:12,opening:10,cashNet:2,received:2,total:2};
    assert.equal(pending.length,0);
    trigger.click();
    refresh.click();
    assert.equal(pending.length,1);
    panel.close();
    trigger.click();
    pending[1].resolve(data);
    await next();
    pending[0].resolve({...data,expected:999});
    await next();
    assert.deepEqual(figures(),['12','10','2','2','2']);
    assert.equal(details.hidden,false);
    vacant=false;
    details.click();
    assert.equal(visits,0);
    refresh.click();
    assert.equal(details.hidden,true);
    assert.deepEqual(figures(),[]);
    pending[2].reject(Error('Unavailable'));
    await next();
    assert.equal(refresh.textContent,'Retry');
    assert.deepEqual(figures(),[]);
    refresh.click();
    pending[3].resolve({...data,total:NaN});
    await next();
    assert.deepEqual(figures(),[]);
    refresh.click();
    const invoice={...data,total:0,collections:2,invoiceOnly:true,cashOnly:true};
    pending[4].resolve(invoice);
    await next();
    assert.deepEqual(figures(),['12','10','2','0']);
    assert.match(panel.textContent,/Invoices · Cash received/);
    assert.equal(details.hidden,true);
    vacant=true;
    refresh.click();
    pending[5].resolve({...invoice,invoiceOnly:false,cashOnly:false});
    await next();
    assert.deepEqual(figures(),['12','10','2','2','2','0']);
    assert.equal(details.hidden,false);
    details.click();
    assert.equal(visits,1);
    refresh.click();
    pending[6].resolve({...data,cashOnly:true});
    await next();
    assert.deepEqual(figures(),['12','10','2']);
    assert.match(panel.textContent,/Cash sales/);
    refresh.click();
    pending[7].resolve({...invoice,invoiceOnly:false,total:4,received:6,cashNet:6,expected:16});
    await next();
    assert.deepEqual(figures(),['16','10','6','2','4']);
    refresh.click();
    life.abort();
    pending[8].resolve(data);
    await next();
    assert.deepEqual(figures(),[]);
});
