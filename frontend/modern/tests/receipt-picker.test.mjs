import {test} from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {mountReceiptPicker} from '../receipt-picker.mjs';

function mount(t){
    const dom=new JSDOM('<main><dialog id="lookup"><form><input></form></dialog></main>');
    const {window}=dom;
    const {document}=window;
    window.matchMedia=()=>({matches:true});
    window.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
    window.HTMLDialogElement.prototype.close=function(){
        this.open=false;
        this.dispatchEvent(new window.Event('close'));
    };
    for(const key of ['window','document','Option']){
        const before=Object.getOwnPropertyDescriptor(globalThis,key);
        globalThis[key]=window[key];
        t.after(()=>{if(before)Object.defineProperty(globalThis,key,before);else delete globalThis[key];});
    }
    t.after(()=>window.close());
    const queue=[];
    const picker=mountReceiptPicker(document.querySelector('main'),document.querySelector('#lookup'),{
        on:(el,event,fn)=>el.addEventListener(event,fn),t:(_,fallback)=>fallback,locale:'en',digits:2,
        browseReceipts:params=>new Promise((resolve,reject)=>queue.push({params,resolve,reject}))
    });
    const dialog=document.querySelector('#receipt-picker');
    const get=selector=>dialog.querySelector(selector);
    picker.trigger.click();
    const answer=async(id='A')=>{
        queue.shift().resolve({receiptZone:'UTC',total:11,total_pages:2,
            list:[{_id:id,sales_id:id,sales_total:40,currencyCode:'INR'}]});
        await Promise.resolve();
    };
    const change=()=>{
        const buyer=get('[name=customer]');
        buyer.focus();
        buyer.value='Nila';
        buyer.dispatchEvent(new window.Event('input',{bubbles:true}));
        return buyer;
    };
    return {picker,queue,answer,change,get,dialog};
}

test('editing filters cancels a page retry and never replays the old page',async t=>{
    const {get,queue,answer,change}=mount(t);
    await answer();
    get('footer button:last-child').click();
    assert.equal(queue[0].params.page,2);
    queue.shift().reject(new Error('disconnected'));
    await Promise.resolve();
    assert.equal(get('.primary').textContent,'Retry');
    change();
    assert.equal(get('.primary').textContent,'Search');
    get('.primary').click();
    assert.equal(queue[0].params.page,1);
    assert.equal(queue[0].params.customer,'Nila');
    await answer('B');
    assert.equal(get('li bdi').textContent,'#B');
});

test('stale refresh cannot scroll, focus or replace a newer result',async t=>{
    const {get,dialog,picker,queue,answer,change}=mount(t);
    await answer();
    dialog.scrollTop=130;
    get('li button').focus();
    const refresh=picker.refresh('A');
    const stale=queue.shift();
    const field=change();
    get('.primary').click();
    await answer('B');
    field.focus();
    dialog.scrollTop=12;
    stale.resolve({receiptZone:'UTC',total:0,list:[]});
    await refresh;
    assert.equal(document.activeElement,field);
    assert.equal(dialog.scrollTop,12);
    assert.equal(get('li bdi').textContent,'#B');
    assert.equal(get('[data-restore]'),null);
});

test('refresh respects moved focus even before typing and after close and reopen',async t=>{
    const {get,dialog,picker,answer}=mount(t);
    await answer();
    get('li button').focus();
    const refresh=picker.refresh('A');
    const field=get('[name=customer]');
    field.focus();
    await answer();
    await refresh;
    assert.equal(document.activeElement,field);
    const late=picker.refresh('A');
    dialog.close();
    picker.trigger.click();
    await answer();
    await late;
    assert.equal(document.activeElement,get('[name=number]'));
    await answer('B');
    assert.equal(get('li bdi').textContent,'#B');
});
