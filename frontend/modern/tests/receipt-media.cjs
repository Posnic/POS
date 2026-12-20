'use strict';

const assert=require('node:assert/strict');

module.exports=async function exercise({page,press,capture,key,desktop}){
    const panel='#receipt-media';
    const {themes,visible}=require('./document-browser.cjs')({page,key,capture,touch:desktop,panel});
    const value='https://example.invalid/menu?table=7&language=தமிழ்';
    const calls=[];
    const observe=request=>{
        if(request.url().startsWith('https://example.invalid/'))calls.push(request.url());
    };
    page.on('request',observe);
    const insert=async type=>{
        await page.select('#rb-insert',type);
        await press('#rb-add');
        await visible(panel+'[open]');
    };
    const ready=async()=>{
        await visible('#rm-apply:enabled');
        return page.$eval('#receipt-media img',el=>el.src);
    };
    const wait=msg=>page.waitForFunction(msg=>document.querySelector('#receipt-media [role=status]').textContent.includes(msg),
        {timeout:6000},msg);
    const upload=mode=>page.$eval('#rm-file',async(el,mode)=>{
        const canvas=document.createElement('canvas');
        canvas.width=1536;
        canvas.height=384;
        const ctx=canvas.getContext('2d');
        ctx.fillStyle='#1b493e';
        ctx.fillRect(0,0,1536,384);
        ctx.fillStyle='white';
        ctx.font='bold 150px sans-serif';
        ctx.fillText('BAKERY',420,244);
        const bytes=mode==='large'?new Uint8Array(5*1024*1024+1):mode==='broken'?'unreadable':
            await new Promise(resolve=>canvas.toBlob(resolve,'image/'+mode));
        const dt=new DataTransfer();
        dt.items.add(new File([bytes],'sample.'+mode,{type:bytes.type||'image/png'}));
        el.files=dt.files;
        el.dispatchEvent(new Event('change',{bubbles:true}));
    },mode);
    await press('#re-blocks summary');
    const count=()=>page.$eval('#rb-list',el=>el.options.length);
    const before=await count();
    await insert('qr');
    assert.ok(await page.$eval('#rm-preview',el=>el.disabled));
    await page.focus('#rm-text');
    await page.keyboard.sendCharacter('a'.repeat(1001));
    assert.equal(await page.$eval('#rm-text',el=>el.value.length),1001);
    assert.ok(await page.$eval('#rm-preview',el=>el.disabled));
    await capture('qr-limit');
    await page.$eval('#rm-text',el=>el.select());
    await page.keyboard.sendCharacter(value);
    await press('#rm-preview');
    await wait('Could not generate');
    assert.ok(await page.$eval('#rm-apply',el=>el.disabled));
    await capture('qr-failure');
    await press('#rm-preview');
    const src=await ready();
    assert.ok(await page.$eval('#receipt-media img',el=>el.clientHeight>=180));
    await themes('qr',['h2','#rm-text','#rm-apply','[role=status]']);
    await page.focus('#rm-text');
    await page.keyboard.sendCharacter('!');
    assert.ok(await page.$eval('#rm-apply',el=>el.disabled));
    assert.ok(await page.$eval(panel+' img',el=>el.hidden));
    await key('Escape');
    assert.equal(await count(),before);
    await insert('qr');
    await page.focus('#rm-text');
    await page.keyboard.sendCharacter(value);
    await press('#rm-preview');
    assert.equal(await ready(),src);
    await press('#rm-apply');
    await page.select('#rb-width','35');
    await insert('image');
    await upload('large');
    await wait('5 MB');
    await capture('image-large');
    await upload('broken');
    await wait('Could not read');
    assert.ok(await page.$eval('#rm-apply',el=>el.disabled));
    await capture('image-error');
    await page.setOfflineMode(true);
    await upload('webp');
    const logo=await ready();
    await page.setOfflineMode(false);
    assert.deepEqual(await page.$eval(panel+' img',el=>[el.naturalWidth,el.naturalHeight]),[768,192]);
    await themes('image',['h2','label[for=rm-file]','#rm-apply','[role=status]']);
    await press('#rm-apply');
    await press('#rb-media');
    await upload('jpeg');
    await ready();
    await press('#rm-cancel');
    assert.equal(await count(),before+2);
    const sample=await (await page.$('#receipt-editor iframe')).contentFrame();
    async function verify(frame){
        const sources=await frame.evaluate(async()=>{
            await Promise.all([...document.images].map(el=>el.decode()));
            return [...document.images].map(el=>el.src);
        });
        assert.ok(sources.includes(src) && sources.includes(logo));
    }
    await verify(sample);
    await sample.evaluate(()=>window.scrollTo(0,document.body.scrollHeight));
    await capture('media-sample');
    await press('#re-blocks summary');
    return async(blocks,frame)=>{
        const qr=blocks.find(b=>b.type==='qr');
        assert.equal(qr.text,value);
        assert.equal(qr.width,35);
        assert.ok(qr.src===src && blocks.find(b=>b.type==='image').src===logo);
        await verify(frame);
        await frame.evaluate(()=>window.scrollTo(0,document.body.scrollHeight));
        await capture('media-sale');
        await frame.evaluate(()=>window.scrollTo(0,0));
        assert.deepEqual(calls,[]);
        page.off('request',observe);
        console.log('PASS QR retry, invalidated preview, Unicode, large and corrupt image rejection, WebP resizing, cancelled JPEG replacement, identical preview, saved and receipt pixels, no request to payload address');
    };
};
