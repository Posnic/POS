import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { mountSample } from '../receipt-sample.mjs';

test('sample submission checks the selected queue, branch revision and permission again',async context=>{
    const dom=new JSDOM('<main></main>');
    const original={window:globalThis.window,document:globalThis.document,Option:globalThis.Option};
    context.after(()=>{Object.assign(globalThis,original);dom.window.close();});
    Object.assign(globalThis,{window:dom.window,document:dom.window.document,Option:dom.window.Option});
    let name='Counter',revision='one',sent=0,denied=false;
    window.PosnicPro={printSettings:{}};
    window.electronAPI={printer:{getDocumentSettings:async()=>({sales:[{name,pageSize:'80mm',copies:2}]})}};
    const sample=mountSample(document.querySelector('main'),{
        t:(_,fallback)=>fallback,on:(el,event,fn)=>el.addEventListener(event,fn),
        receiptDesign:async()=>{
            if(denied)throw Object.assign(new Error(),{status:403});
            return {revision};
        }
    });
    const dialog=document.querySelector('dialog'),button=document.querySelector('#rs-send');
    dialog.showModal=()=>{dialog.open=true;};
    const pause=()=>new Promise(resolve=>setImmediate(resolve));
    const job={paper:'80',html:'sample',revision,engine:{contract:{formats:{80:{name:'80mm'}}},
        label:s=>s,print(){sent++;}}};
    sample.open(job);
    await pause();
    name='New queue';
    button.click();
    await pause();
    assert.equal(sent,0);
    assert.match(dialog.textContent,/Check before printing/);
    assert.equal(document.querySelector('#rs-route').selectedOptions[0].text,name);
    revision='two';
    button.click();
    await pause();
    assert.equal(sent,0);
    assert.match(dialog.textContent,/draft changed/);
    assert.ok(button.disabled);
    denied=true;
    sample.open(job);
    await pause();
    button.click();
    await pause();
    assert.equal(sent,0);
    assert.match(dialog.textContent,/permission/);
    assert.ok(button.disabled);
});
