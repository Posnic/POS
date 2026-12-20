'use strict';
const assert=require('node:assert/strict');

module.exports=async function exercise({page,press,capture,key,themes}){
    const frame=async()=> (await page.waitForSelector('#receipt-editor .re-page:not([aria-busy]) iframe',{timeout:5000})).contentFrame();
    const stage='#receipt-editor .re-page';
    async function whole(paper){
        const view=await frame();
        await view.waitForSelector('[data-receipt-design="'+paper+'"]',{timeout:5000});
        await view.evaluate(async()=>{
            await document.fonts.ready;
            await Promise.all([...document.images].map(el=>el.decode().catch(()=>{})));
        });
        await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
        const geometry=await page.$eval(stage,el=>{
            const iframe=el.querySelector('iframe'),r=iframe.getBoundingClientRect(),p=el.getBoundingClientRect();
            return {width:r.width,height:r.height,available:p.height,sandbox:iframe.getAttribute('sandbox'),
                inside:r.left>=p.left-1 && r.right<=p.right+1 && r.top>=p.top-1 && r.bottom<=p.bottom+1};
        });
        assert.equal(geometry.sandbox,'');
        assert.ok(geometry.inside && geometry.width>0 && geometry.height>0,JSON.stringify(geometry));
        const content=await view.evaluate(()=>({height:document.documentElement.scrollHeight,viewport:innerHeight,
            width:document.documentElement.scrollWidth,available:innerWidth,text:document.body.innerText}));
        assert.ok(content.height<=content.viewport+1 && content.width<=content.available+1,
            JSON.stringify({paper,geometry,...content,text:undefined}));
        assert.match(content.text,/Card/);
        return content;
    }
    async function desktopActions(){
        if(await page.evaluate(()=>innerWidth>=721 && innerHeight>=620)){
            assert.ok(await page.evaluate(()=>['#re-save','#re-close','#re-expand'].every(id=>{
                const r=document.querySelector(id).getBoundingClientRect();
                return r.top>=0 && r.bottom<=innerHeight && r.width>0;
            })),'Editor actions must remain visible while inspecting a paper');
        }
    }
    await desktopActions();
    await page.select('#re-zoom','page');
    for(const paper of ['58','80','112','a4','a5','letter']){
        await page.select('#re-paper',paper);
        await whole(paper);
    }
    assert.ok(await page.$eval('#re-save',el=>el.disabled));
    await press('#re-expand');
    assert.ok(await page.$eval('#receipt-editor',el=>el.clientWidth>=innerWidth-22 && el.clientHeight>=innerHeight-4));
    await page.$eval('#re-zoom',el=>el.scrollIntoView({block:'start'}));
    await whole('letter');
    await capture('whole-sheet');
    await page.select('#re-paper','58');
    await press('#re-brand summary');
    await page.focus('#re-brand-text');
    await page.evaluate(()=>document.execCommand('insertText',false,'Long receipt\n'.repeat(14)+'End marker'));
    assert.match((await whole('58')).text,/End marker/);
    await page.$eval('#re-zoom',el=>el.scrollIntoView({block:'start'}));
    await themes('whole',['#re-zoom','#re-expand']);
    for(const factor of ['1','1.25','1.5','2']){
        await page.select('#re-zoom',factor);
        assert.equal(await page.$eval(stage+' iframe',el=>Number(el.style.zoom)),Number(factor));
    }
    await capture('magnified');
    await page.select('#re-paper','a4');
    assert.ok(await page.$eval(stage,el=>el.scrollWidth>el.clientWidth));
    await page.$eval(stage,el=>{el.scrollLeft=600;});
    await page.select('#re-zoom','fit');
    assert.ok(await page.$eval(stage,el=>el.scrollWidth<=el.clientWidth+1 && el.scrollLeft===0));
    await key('Escape');
    assert.ok(await page.$eval('#re-expand',el=>el.getAttribute('aria-expanded')==='false' && document.activeElement===el));
    assert.ok((await page.$eval('#re-brand-text',el=>el.value)).endsWith('End marker'));
    await press('#re-undo');
    assert.equal(await page.$eval('#re-brand-text',el=>el.value),'');
    assert.ok(await page.$eval('#re-save',el=>el.disabled));
    await press('#re-brand summary');
    await page.select('#re-paper','letter');
    return async()=>{
        await page.select('#re-zoom','page');
        const receipt=await whole('112');
        assert.match(receipt.text,/Bakery & Cafe/);
        await page.$eval('#re-zoom',el=>el.scrollIntoView({block:'start'}));
        await desktopActions();
        await capture('whole-media');
        await page.select('#re-zoom','fit');
        console.log('PASS six whole formats, payment row, 100–200%, long footer, full-screen Escape and undo, opaque sandbox, whole receipt with QR and images');
    };
};
