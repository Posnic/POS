import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { destinations,mountOutput } from '../receipt-output.mjs';

const roll={name:'Counter',pageSize:'80mm',copies:2,printMode:'fast',receiptOutput:{scale:90}};
const sheet={name:'Office',pageSize:'a4',copies:1,printMode:'driver'};
const pdf={file:true,target:{name:'',pageSize:'80mm',copies:1,printMode:'save-pdf'}};
const source=(sales,queue)=>({getDocumentSettings:async()=>({sales}),getDefault:async()=>queue});

test('a reprint is one matching sales route or a single PDF, never a printer fan-out',async()=>{
    const saved=structuredClone([sheet,roll,pdf.target]);
    assert.deepEqual(await destinations('80',source(saved)),[{target:roll},pdf]);
    assert.deepEqual(saved,[sheet,roll,pdf.target]);
    const a4=await destinations('a4',source(saved));
    assert.deepEqual(a4.map(c=>c.target.name),['Office','']);
    assert.equal(a4[1].target.pageSize,'a4');
});

test('pin the current default and never route an implicit copy to the kitchen',async()=>{
    const prefs=[{...roll,name:'default'}];
    const kitchen={getConfig:async()=>({printers:[{name:' hot kitchen '}],printerNames:['Bar']})};
    for(const queue of ['HOT KITCHEN',{name:'bar'},null])
        assert.deepEqual(await destinations('80',source(prefs,queue),kitchen),[pdf]);
    assert.deepEqual(await destinations('80',source(prefs,{name:'Counter'}),kitchen),[{target:roll},pdf]);
    await assert.rejects(destinations('80',source(prefs,'Counter'),{getConfig:async()=>{throw Error('unavailable');}}));
});

test('web dialog retains matching media, never applies a roll layout to A4',async()=>{
    const settings={get:()=>[roll]};
    assert.deepEqual(await destinations('80',null,null,settings),[{browser:true,target:roll}]);
    assert.deepEqual(await destinations('a4',null,null,settings),[{browser:true,target:{pageSize:'a4'}}]);
});

test('changed sale or changed destination requires a new review, never an automatic submit',async t=>{
    const dom=new JSDOM('<dialog><button autofocus></button><label><select><option>80</option></select></label><div role="alert"></div></dialog>');
    const dialog=dom.window.document.querySelector('dialog');
    const original={window:globalThis.window,document:globalThis.document,Option:globalThis.Option};
    t.after(()=>{Object.assign(globalThis,original);dom.window.close();});
    Object.assign(globalThis,{window:dom.window,document:dom.window.document,Option:dom.window.Option});
    let route=roll,unchanged=false,reviews=0,sent=0;
    dom.window.PosnicPro={printSettings:{get:()=>[route]},receiptDesigner:{print(){sent++;}}};
    const output=mountOutput(dialog,{on:(el,event,fn)=>el.addEventListener(event,fn),t:(_,text)=>text,
        readReceipt:async()=>({}),refresh:()=>{reviews++;},documentFor:()=>unchanged});
    await output.offer({id:'A'});
    const button=dialog.querySelector('.receipt-output button');
    button.click();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(reviews,1);
    assert.equal(sent,0);
    unchanged=true;
    route={...roll,copies:4};
    button.click();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(sent,0);
    assert.match(dialog.querySelector('[role=alert]').textContent,/Check before printing/);
    assert.equal(button.disabled,false);
});
