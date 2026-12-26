'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {JSDOM}=require('jsdom');

for(const kind of ['quotation','invoice'])test(kind+' review leaves checkout intact until a confirmed save',async t=>{
    const {mountBillActions}=await import('../frontend/modern/bill-actions.mjs');
    const {mountQuotation}=await import('../frontend/modern/quotation.mjs');
    const dom=new JSDOM('<main><button id="open-customer-display"></button><button id="sale-note"></button><div class="total"></div><button id="review"></button></main>',{url:'https://fixture.invalid'});
    const w=dom.window;
    for(const key of ['document','sessionStorage']){
        const prior=Object.getOwnPropertyDescriptor(global,key);
        Object.defineProperty(global,key,{configurable:true,value:w[key]});
        t.after(()=>{if(prior)Object.defineProperty(global,key,prior);else delete global[key];});
    }
    t.after(()=>w.close());
    const root=document.querySelector('main');
    const on=(el,event,fn)=>el.addEventListener(event,fn);
    const common={on,t:(_,fallback)=>fallback,signal:new w.AbortController().signal};
    const actions=mountBillActions(root,common);
    let current={draft:{},total:25,pricing:{items:[{quantity:1,name:'Tea',total:25}],header:{},[kind]:{revision:'r1',total:25}}};
    const writes=[],views=[];
    let saved=0,resolve;
    const client={storageKey:'test.'+kind,submit(identity,draft){
        writes.push({identity,draft});
        return new Promise(done=>{resolve=done;});
    }};
    const update=mountQuotation(root,{...common,actions,client,invoice:kind==='invoice',current:()=>current,
        money:String,locale:'en',customerLabel:()=>'Walk-in',ready(){},view:id=>views.push(id),saved(){saved++;}});
    const panel=root.querySelector('dialog');
    panel.showModal=()=>panel.setAttribute('open','');
    panel.close=value=>{panel.returnValue=value||'';panel.removeAttribute('open');panel.dispatchEvent(new w.Event('close'));};
    const button=root.querySelector('.coupon-more #save-'+kind);
    const cancel=panel.querySelector('footer button');
    const confirm=panel.querySelector('.primary');
    assert.ok(button.disabled);
    update(false);
    button.click();
    assert.equal(document.activeElement,cancel);
    assert.match(panel.querySelector('dl').textContent,/Tea.*Walk-in/);
    cancel.click();
    assert.equal(writes.length,0);
    assert.equal(saved,0);
    assert.equal(sessionStorage.getItem(client.storageKey),null);

    button.click();
    current={...current};
    confirm.click();
    assert.equal(writes.length,0);
    assert.equal(sessionStorage.getItem(client.storageKey),null);
    assert.ok(panel.querySelector('[role=alert]').textContent);
    cancel.click();

    button.click();
    confirm.click();
    confirm.click();
    assert.equal(writes.length,1);
    assert.equal(saved,0);
    assert.deepEqual(JSON.parse(sessionStorage.getItem(client.storageKey)),writes[0].identity);
    assert.equal(writes[0].draft,current.draft);
    resolve(kind==='invoice'?{id:'id',number:'I-001'}:'Q-001');
    await new Promise(done=>setImmediate(done));
    assert.equal(saved,1);
    assert.equal(sessionStorage.getItem(client.storageKey),null);
    const show=panel.querySelector('#view-cart-'+kind);
    assert.equal(document.activeElement,cancel);
    assert.equal(show.hidden,kind==='quotation'); // Legacy client returned a display number only.
    assert.deepEqual(views,[]);
    if(kind==='quotation'){
        cancel.click();
        button.click();
        assert.ok(show.hidden);
        confirm.click();
        resolve({id:'exact-reference',number:'Q-002'});
        await new Promise(done=>setImmediate(done));
        assert.equal(show.hidden,false);
    }
    const submissions=writes.length;
    show.click();
    assert.deepEqual(views,[kind==='quotation'?'exact-reference':'id']);
    assert.equal(writes.length,submissions);
    button.click();
    assert.ok(show.hidden);
    cancel.click();
    assert.equal(views.length,1);
});
