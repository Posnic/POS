'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');

test('receipt suggestions wait for composition, drop superseded reads and never act on a closed picker', async t => {
    const {mountReceiptPicker} = await import('../frontend/modern/receipt-picker.mjs');
    const {window} = new JSDOM('<main></main>');
    const {document} = window;
    const originals = new Map();
    for (const [key,value] of Object.entries({document,window,Option:window.Option})) {
        originals.set(key,Object.getOwnPropertyDescriptor(globalThis,key));
        Object.defineProperty(globalThis,key,{configurable:true,value});
    }
    t.after(()=>{
        window.close();
        for(const [key,desc] of originals){
            if(desc)Object.defineProperty(globalThis,key,desc);
            else delete globalThis[key];
        }
    });
    t.mock.timers.enable({apis:['setTimeout']});
    const calls=[];
    const {trigger,dialog}=mountReceiptPicker(document.querySelector('main'),null,{
        t:(_,fallback)=>fallback,locale:'en',digits:2,
        on:(el,type,fn)=>el.addEventListener(type,fn),
        browseReceipts:params=>new Promise((resolve,reject)=>calls.push({params,resolve,reject})),
    });
    dialog.showModal=()=>{dialog.open=true;};
    const number=dialog.querySelector('[name=number]');
    const form=number.form;
    const send=(name,value)=>{
        number.value=value;
        number.dispatchEvent(new window.Event(name,{bubbles:true,cancelable:true}));
    };
    const settle=()=>new Promise(resolve=>setImmediate(resolve));
    const result={total:0,list:[],total_pages:1,receiptZone:'UTC'};
    trigger.click();
    calls[0].resolve(result);
    await settle();
    send('compositionstart','');
    send('input','ka');
    t.mock.timers.tick(600);
    assert.equal(calls.length,1);
    send('compositionend','茶');
    send('input','茶');
    t.mock.timers.tick(299);
    assert.equal(calls.length,1);
    t.mock.timers.tick(1);
    assert.equal(calls[1].params.number,'茶');
    send('input','0012');
    send('input','00123');
    form.dispatchEvent(new window.Event('submit',{cancelable:true}));
    t.mock.timers.tick(600);
    assert.equal(calls.length,3);
    assert.equal(calls[2].params.number,'00123');
    calls[1].resolve(result);
    await settle();
    assert.equal(dialog.querySelector('ol').getAttribute('aria-busy'),'true');
    calls[2].resolve(result);
    await settle();
    assert.equal(dialog.querySelector('ol').hasAttribute('aria-busy'),false);
    assert.equal(document.activeElement,number);
    const key=(key,options={})=>document.activeElement.dispatchEvent(
        new window.KeyboardEvent('keydown',{bubbles:true,cancelable:true,key,...options}));
    const page={...result,total:12,total_pages:2,list:[1,2].map(n=>({
        _id:String(n),sales_id:String(n),sale_process:'Add',sales_total:12,currencyCode:'USD'
    }))};
    assert.equal(key('End'),true);
    key('ArrowDown');
    calls[3].resolve(page);
    await settle();
    const selected=()=>dialog.querySelector('ol > li > button:focus');
    assert.equal(selected(),dialog.querySelector('ol button'));
    assert.equal(key('End',{ctrlKey:true}),true);
    key('End');
    assert.equal(selected(),dialog.querySelector('ol li:last-child > button'));
    key('ArrowDown',{repeat:true});
    assert.equal(calls.length,4);
    key('ArrowDown');
    assert.equal(document.activeElement,number);
    key('ArrowDown',{repeat:true});
    assert.equal(calls.length,5);
    calls[4].resolve(page);
    await settle();
    assert.equal(selected(),dialog.querySelector('ol button'));
    key('End');
    key('ArrowDown');
    assert.equal(calls.length,5);
    key('Home');
    key('ArrowUp');
    assert.equal(document.activeElement,number);
    send('input','closed');
    dialog.open=false;
    dialog.dispatchEvent(new window.Event('close'));
    t.mock.timers.tick(900);
    assert.equal(calls.length,5);
});
