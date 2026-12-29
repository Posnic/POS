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

test('Register summary warns before leaving a shift with an unchecked local payment',async ctx=>{
    const {shiftSummary}=await import('../frontend/modern/register.mjs');
    const dom=new JSDOM('<main><header><strong>Counter</strong></header></main>');
    const doc=dom.window.document,original=global.document;
    global.document=doc;
    ctx.after(()=>{global.document=original;dom.window.close();});
    const life=new dom.window.AbortController();
    const next=()=>new Promise(resolve=>setImmediate(resolve));
    let unresolved=false,reads=0,visits=0,checks=0,finish;
    const trigger=shiftSummary(doc.querySelector('main'),{
        on:(node,event,fn)=>node.addEventListener(event,fn,{signal:life.signal}),
        readShift:async()=>{reads++;return {expected:90,opening:50,cashNet:40,received:40,total:40};},
        pendingCash:()=>{
            if(unresolved===null)throw Error('Storage denied');
            return unresolved?[{id:unresolved}]:[];
        },
        reviewCash:done=>{checks++;finish=done;},
        canLeave:()=>true,openRegister:()=>{visits++;},
        signal:life.signal,shop:'Shop',registerName:'Till',money:String,t:(_,label)=>label
    });
    const panel=doc.querySelector('dialog');
    panel.showModal=()=>{panel.open=true;};
    const details=doc.querySelector('#shift-details');
    trigger.click();
    await next();
    assert.equal(checks,0);
    unresolved='first';
    details.click();
    await next();
    assert.equal(visits,0,'a new payment needs a fresh review before navigation');
    const check=doc.querySelector('#shift-check-cash');
    assert.ok(check && !check.hidden);
    assert.equal(checks,0);
    assert.equal(reads,2);
    unresolved='replacement';
    details.click();
    await next();
    assert.equal(visits,0,'replacing a pending receipt also invalidates the snapshot');
    assert.equal(reads,3);
    check.click();
    assert.equal(checks,1);
    finish();
    await next();
    assert.equal(check.hidden,false,'no proof yet');
    check.click();
    unresolved=false;
    finish();
    await next();
    assert.equal(check.hidden,true);
    assert.equal(reads,5);
    assert.equal(details.hidden,false);
    details.click();
    assert.equal(visits,1);
    unresolved=null;
    details.click();
    await next();
    assert.equal(visits,1);
    assert.equal(check.hidden,true);
    const warning=doc.querySelector('#shift-cash-warning');
    assert.equal(warning.hidden,false);
    assert.match(warning.textContent,/Unavailable/);
    assert.equal(details.getAttribute('aria-describedby'),warning.id);
    assert.equal(doc.querySelector('[data-shift=expected]').textContent,'90');
    details.click();
    assert.equal(visits,2);
    life.abort();
});

test('Register handoff ignores figures overtaken by a payment during the read and limits retries',async ctx=>{
    const {shiftSummary}=await import('../frontend/modern/register.mjs');
    const dom=new JSDOM('<main><header><strong>Counter</strong></header></main>');
    const doc=dom.window.document,original=global.document;
    global.document=doc;
    ctx.after(()=>{
        if(original===undefined)delete global.document;
        else global.document=original;
        dom.window.close();
    });
    const life=new dom.window.AbortController();
    const pending=[];
    let entries=[],visits=0;
    const next=()=>new Promise(resolve=>setImmediate(resolve));
    const trigger=shiftSummary(doc.querySelector('main'),{
        on:(node,event,fn)=>node.addEventListener(event,fn,{signal:life.signal}),
        readShift:()=>new Promise(resolve=>pending.push(resolve)),
        pendingCash:()=>entries,reviewCash:()=>assert.fail('no implicit payment check'),
        canLeave:()=>true,openRegister:()=>{visits++;},
        signal:life.signal,shop:'Shop',registerName:'Till',money:String,t:(_,label)=>label
    });
    const panel=doc.querySelector('dialog');
    panel.showModal=()=>{panel.open=true;};
    const details=panel.querySelector('#shift-details');
    const refresh=panel.querySelector('footer button:first-child');
    const data={expected:90,opening:50,cashNet:40,received:40,total:40};
    trigger.click();
    entries=[{id:'a'}];
    pending[0]({...data,expected:50});
    await next();
    assert.equal(panel.querySelector('dd'),null,'never display the stale snapshot');
    assert.equal(details.hidden,true);
    assert.equal(pending.length,2);
    pending[1](data);
    await next();
    assert.equal(panel.querySelector('dd').textContent,'90');
    assert.equal(panel.querySelector('#shift-check-cash').hidden,false);
    details.focus();
    entries=[];
    details.click();
    entries=[{id:'b'}];
    pending[2](data);
    await next();
    entries=[{id:'c'}];
    pending[3](data);
    await next();
    assert.equal(pending.length,4,'a busy second tab cannot loop requests');
    assert.equal(panel.querySelector('dd'),null);
    assert.equal(details.hidden,true);
    assert.equal(refresh.textContent,'Retry');
    assert.equal(doc.activeElement,refresh);
    refresh.click();
    entries=[];
    pending[4](data);
    await next();
    pending[5]({walletReturn:{sale_number:'7'}});
    await next();
    assert.match(panel.querySelector('#shift-status').textContent,/wallet/);
    assert.equal(details.hidden,true);
    assert.equal(visits,0);
    life.abort();
});
