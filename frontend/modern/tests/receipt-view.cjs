'use strict';
const assert=require('node:assert/strict');

module.exports=async function exercise({page,press,capture,key,themes,desktop}){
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
    async function pick(type,shot){
        // Target the actual sandboxed document, independently of the
        // measurement tree used by the app.
        const receipt=await frame();
        const point=await receipt.$eval('.rd-block-'+type,el=>{
            const r=el.getBoundingClientRect();
            return {id:el.dataset.blockId,x:r.left+r.width/2,y:r.top+r.height/2,width:innerWidth};
        });
        const {x,y}=await page.$eval(stage,(el,point)=>{
            el.scrollIntoView({block:'center',behavior:'instant'});
            const frame=el.querySelector('iframe'),scale=frame.getBoundingClientRect().width/point.width;
            el.scrollTop=point.y*scale-el.clientHeight/2;
            el.scrollLeft=point.x*scale-el.clientWidth/2;
            const r=frame.getBoundingClientRect();
            return {x:r.left+point.x*scale,y:r.top+point.y*scale};
        },point);
        if(desktop)await page.touchscreen.tap(x,y);
        else {
            await page.mouse.move(x,y);
            if(shot){
                await page.waitForSelector('.re-region',{visible:true,timeout:2000});
                await capture('pick-hover');
            }
            await page.mouse.click(x,y);
        }
        const result=await page.$eval('#rb-list',el=>({selected:el.value,focus:el===document.activeElement}));
        assert.deepEqual(result,{selected:point.id,focus:true},JSON.stringify({type,x,y,point,result}));
        if(shot){
            await capture('pick-controls');
            const group='#rb-itemLayout';
            const current=()=>page.$eval(group+' :checked',el=>el.value);
            assert.equal(await current(),'columns');
            await page.$eval(group,el=>el.scrollIntoView({block:'center'}));
            assert.ok(await page.$$eval(group+' label',labels=>labels.length===3 && labels.every(el=>
                el.clientWidth>=44 && el.clientHeight>=44 && el.scrollWidth<=el.clientWidth+1)));
            await capture('pick-layout');
            if(desktop)await press(group+' label:has([value=compact])');
            else {
                await page.focus(group+' :checked');
                await key('ArrowDown');
            }
            assert.equal(await current(),'compact');
            assert.ok(await page.$eval(group+' :checked',el=>document.activeElement===el));
            await press('#re-undo');
            assert.equal(await current(),'columns');
            const checked=()=>page.$eval('#rb-showRowNumbers',el=>el.checked);
            const before=await checked();
            await press('#rb-showRowNumbers');
            assert.equal(await checked(),!before);
            await press('#re-undo');
            assert.equal(await checked(),before);
            assert.ok(await page.$eval('#re-save',el=>el.disabled));
        }
        await press('#re-blocks summary');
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
        await pick(paper==='80'?'items':'totals',paper==='80');
    }
    assert.ok(await page.$eval('#re-save',el=>el.disabled));
    await page.focus('#re-pick');
    await key('Enter');
    assert.ok(await page.$eval('#rb-list',el=>document.activeElement===el && el.selectedOptions[0].text.includes('Totals')));
    await press('#re-blocks summary');
    await page.select('#re-zoom','fit');
    await pick('items');
    await page.select('#re-zoom','page');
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
    await themes('whole',['#re-zoom','#re-expand','#re-pick']);
    for(const factor of ['1','1.25','1.5','2']){
        await page.select('#re-zoom',factor);
        assert.equal(await page.$eval(stage+' iframe',el=>Number(el.style.zoom)),Number(factor));
    }
    await capture('magnified');
    await page.focus(stage);
    await key('End');
    await page.waitForFunction(s=>{
        const el=document.querySelector(s);
        return el.scrollTop>0 && el.scrollTop+el.clientHeight>=el.scrollHeight-1;
    },{timeout:2500},stage);
    await pick('totals');
    console.log('PASS block selection on six papers, fit width, magnified scroll, keyboard focus and unchanged layout');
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
        await pick('image');
        await pick('qr');
        await page.select('#re-zoom','fit');
        console.log('PASS six whole formats, payment row, 100–200%, long footer, full-screen Escape and undo, opaque sandbox, whole receipt with QR and images');
    };
};
