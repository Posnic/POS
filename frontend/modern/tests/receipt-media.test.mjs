import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {mountMedia} from '../receipt-media.mjs';

test('late QR previews cannot replace newer content or reopen a cancelled draft',async context=>{
    const dom=new JSDOM('<main></main>');
    const previous=globalThis.document;
    globalThis.document=dom.window.document;
    context.after(()=>{
        dom.window.close();
        if(previous===undefined)delete globalThis.document;
        else globalThis.document=previous;
    });
    const requests=[],applied=[];
    const on=(el,event,fn)=>el.addEventListener(event,fn);
    const editor=mountMedia(document.querySelector('main'),{
        t:(_,fallback)=>fallback,on,apply:block=>applied.push(block),
        previewReceiptQr:text=>new Promise(resolve=>requests.push({text,resolve}))
    });
    const dialog=document.querySelector('dialog'),text=dialog.querySelector('textarea');
    const image=dialog.querySelector('img'),accept=dialog.querySelector('#rm-apply');
    dialog.showModal=()=>{dialog.open=true;};
    dialog.close=()=>{dialog.open=false;dialog.dispatchEvent(new dom.window.Event('close'));};
    image.decode=async()=>{};
    const open=id=>editor.open({contract:{image:src=>!!src}},{type:'qr',id});
    const preview=value=>{
        text.value=value;
        text.dispatchEvent(new dom.window.Event('input'));
        dialog.querySelector('#rm-preview').click();
    };
    const respond=async index=>{
        requests[index].resolve('data:image/png;base64,'+requests[index].text);
        await new Promise(resolve=>setImmediate(resolve));
    };
    open('first');
    preview('old');
    preview('new');
    await respond(1);
    await respond(0);
    assert.ok(image.src.endsWith(',new'));
    assert.equal(accept.disabled,false);
    preview('cancelled');
    dialog.querySelector('#rm-cancel').click();
    open('next');
    await respond(2);
    assert.equal(accept.disabled,true);
    assert.equal(image.hidden,true);
    assert.equal(editor.pending,false);
    preview('fresh');
    await respond(3);
    accept.click();
    assert.deepEqual(applied,[{id:'next',type:'qr',text:'fresh',src:'data:image/png;base64,fresh'}]);
});
