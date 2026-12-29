'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {JSDOM}=require('jsdom');

test('More skips disabled or hidden actions and leaves custom keys and composition alone',async t=>{
    const {navigateMore}=await import('../frontend/modern/bill-actions.mjs');
    const dom=new JSDOM('<details><summary>More</summary><div><button disabled>Disabled</button><button>Coupon</button><button hidden>Hidden</button><button>Tip</button></div></details>');
    t.after(()=>dom.window.close());
    const more=dom.window.document.querySelector('details');
    const menu=more.querySelector('div');
    const buttons=[...menu.children];
    for(const [i,button] of buttons.entries()){
        button.getClientRects=()=>button.hidden?[]:[{}];
        button.getBoundingClientRect=()=>({top:48*i,left:0});
    }
    const keys=new Map([['custom','ArrowUp']]);
    const claimsKey=e=>[...keys.values()].includes(e.key);
    more.addEventListener('keydown',e=>navigateMore(e,more,menu,claimsKey));
    const doc=dom.window.document;
    const send=(key,options={})=>doc.activeElement.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key,bubbles:true,cancelable:true,...options}));
    more.querySelector('summary').focus();
    assert.ok(send('ArrowUp'));
    assert.ok(send('ArrowDown',{isComposing:true}));
    assert.ok(send('ArrowDown',{ctrlKey:true}));
    assert.ok(send('Home'));
    assert.equal(more.open,false);
    assert.equal(send('ArrowDown'),false);
    assert.equal(doc.activeElement,buttons[1]);
    send('ArrowDown');
    assert.equal(doc.activeElement,buttons[3]);
    assert.ok(send('ArrowUp'));
    assert.equal(doc.activeElement,buttons[3]);
    keys.clear();
    send('ArrowUp');
    assert.equal(doc.activeElement,buttons[1]);

    // Same controls after a resize. A disabled neighbour must be skipped.
    buttons[1].getBoundingClientRect=()=>({top:0,left:0});
    buttons[0].getBoundingClientRect=()=>({top:0,left:60});
    buttons[3].getBoundingClientRect=()=>({top:0,left:120});
    keys.set('custom','ArrowRight');
    assert.ok(send('ArrowRight'));
    assert.equal(doc.activeElement,buttons[1]);
    keys.clear();
    assert.ok(send('ArrowRight',{isComposing:true}));
    assert.ok(send('ArrowRight',{altKey:true}));
    assert.equal(doc.activeElement,buttons[1]);
    send('ArrowRight');
    assert.equal(doc.activeElement,buttons[3]);
    send('ArrowLeft');
    assert.equal(doc.activeElement,buttons[1]);
});

test('a custom charge uses More until applied and follows the basket across layouts',async t=>{
    const {mountBillActions}=await import('../frontend/modern/bill-actions.mjs');
    const {mountCharges}=await import('../frontend/modern/charges.mjs');
    const dom=new JSDOM('<main><button id="open-customer-display"></button><button id="sale-note"></button><div class="total"></div><div class="tools"><details><summary>More</summary><div class="menu"></div></details></div></main>');
    const previous=global.document;
    global.document=dom.window.document;
    const life=new dom.window.AbortController();
    t.after(()=>{
        life.abort();
        dom.window.close();
        if(previous===undefined)delete global.document;
        else global.document=previous;
    });
    const root=document.querySelector('main');
    const get=s=>root.querySelector(s);
    const events={signal:life.signal,on:(node,event,callback)=>node.addEventListener(event,callback,{signal:life.signal})};
    const actions=mountBillActions(root,{...events,t:(_,label)=>label});
    const workspace={more:get('.tools details'),tools:get('.tools'),menu:get('.menu')};
    let finishQuote;
    const price=()=>new Promise(resolve=>{finishQuote=resolve;});
    const render=mountCharges(root,{...events,actions,locale:'en',currency:'USD',digits:2,money:String,price});
    const launch=get('#charges');
    const dialog=get('#sale-charges');
    dialog.close=()=>dialog.removeAttribute('open');
    // A held key can cross the async boundary from a price check to Apply.
    const send=(node,options={})=>node.dispatchEvent(new dom.window.KeyboardEvent('keydown',{
        bubbles:true,cancelable:true,key:'Enter',repeat:true,...options
    }));
    for(const field of [get('#charge-name'),dialog.querySelector('button')]){
        assert.equal(send(field),false);
        assert.equal(send(field,{code:'NumpadEnter'}),false);
        assert.ok(send(field,{repeat:false}));
        assert.ok(send(field,{isComposing:true}));
        assert.ok(send(field,{key:'ArrowDown'}));
    }
    const notes=document.createElement('textarea');
    dialog.append(notes);
    assert.ok(send(notes));
    notes.remove();
    assert.ok(send(launch));
    const fee=[{name:'Delivery',amount:5}];
    render([],true);
    assert.ok(launch.hidden);
    render([],false);
    assert.equal(get('.coupon-more #charges'),launch);
    assert.ok(get('.bill-actions').hidden);
    actions.place(workspace);
    assert.equal(get('.menu #charges'),launch);
    render(fee,false);
    assert.equal(get('.tools > #charges'),launch);
    actions.place(null);
    assert.equal(get('.bill-actions #charges'),launch);
    assert.equal(get('.bill-actions').hidden,false);
    dialog.showModal=()=>dialog.setAttribute('open','');
    launch.click();
    const remove=get('#sale-charges li button:last-child');
    remove.focus();
    finishQuote({charges:[{...fee[0],taxed:true,tax_amount:0.25,tax_name:'Service'}],header:{salesTotalForDoc:45.25}});
    await Promise.resolve();
    assert.equal(document.activeElement,remove);
    assert.match(get('#sale-charges li').textContent,/Service.*0[.]25/);
    remove.click();
    assert.equal(get('#sale-charges li'),null);
    finishQuote({charges:[],header:{salesTotalForDoc:40}});
    await Promise.resolve();
    dialog.close();
    render([],false);
    assert.ok(get('.bill-actions').hidden);
    assert.equal(get('.coupon-more #charges'),launch);
    assert.equal(root.querySelectorAll('#charges').length,1);
});
