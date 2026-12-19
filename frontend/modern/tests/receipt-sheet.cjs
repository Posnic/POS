'use strict';

const assert = require('node:assert/strict');

module.exports = async function reviewSheet({page,key,capture}) {
    const trigger='#tender_receipt_preview .tender-expand';
    const viewer='dialog.tender-sheet[open]';
    const ready=()=>page.waitForFunction(()=>{
        const frame=document.querySelector('dialog.tender-sheet[open] iframe');
        return frame?.contentDocument?.body?.innerText.includes('Croissant') && frame.offsetHeight>100;
    });
    const before=await page.$eval('#Partial_amount',el=>el.value);
    await page.focus(trigger);
    await key('Enter');
    await ready();
    await capture('sheet');
    assert.equal(await page.$eval(viewer+' iframe',frame=>frame.getAttribute('sandbox')),'allow-same-origin');
    assert.equal(await page.evaluate(()=>document.activeElement.dataset.sheet),'close');
    await key('F9');
    await key('Equal');
    await page.waitForFunction(()=>document.querySelector('.tender-sheet output')?.textContent==='125%');
    await capture('zoom');
    await page.focus('.sheet-viewport');
    await key('End');
    await page.waitForFunction(()=>document.querySelector('.sheet-viewport').scrollTop>0);
    await key('Minus');
    await page.waitForFunction(()=>document.querySelector('.tender-sheet output')?.textContent==='100%');
    await key('Escape');
    await page.waitForSelector('.tender-sheet',{hidden:true});
    assert.ok(await page.$eval(trigger,el=>el===document.activeElement));
    assert.equal(await page.$eval('#Partial_amount',el=>el.value),before);
    await page.click(trigger);
    await ready();
    const viewport=page.viewport();
    const cdp=await page.createCDPSession();
    await page.setViewport({...viewport,width:390,height:768});
    await cdp.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5});
    await page.tap('[data-sheet=fit]');
    await page.waitForFunction(()=>{
        const view=document.querySelector('.sheet-viewport');
        return view.scrollWidth<=view.clientWidth+1 && document.querySelector('[data-sheet=fit]').ariaPressed==='true';
    });
    await capture('fit');
    await page.tap('[data-sheet=in]');
    await page.waitForFunction(()=>{
        const view=document.querySelector('.sheet-viewport');
        return view.scrollWidth>view.clientWidth;
    });
    await page.setViewport({...viewport,width:320,height:700});
    const themes=await page.evaluate(()=>Object.keys(PosnicPro.themeManager.presets));
    for(const preset of [...themes,'custom']){
        await page.evaluate(async preset=>{
            document.documentElement.dir=preset==='custom'?'rtl':'ltr';
            PosnicPro.themeManager.applyTheme({preset,overrides:preset==='custom'
                ?{primaryColor:'#006455',bodyBg:'#edf5f1',fontSize:17}:{}});
            await document.fonts.ready;
            await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
            const header=document.querySelector('.tender-sheet header');
            if(header.scrollWidth>header.clientWidth+1 || header.scrollHeight>header.clientHeight+1)
                throw Error('Toolbar clipped '+preset);
            if(header.querySelector('[data-sheet=close]').getBoundingClientRect().top >=
                header.querySelector('.sheet-tools').getBoundingClientRect().top)
                throw Error('Close wrapped '+preset);
            for(const button of header.querySelectorAll('button')){
                const rect=button.getBoundingClientRect();
                if(rect.left<0 || rect.right>innerWidth || rect.width<44 || rect.height<44) throw Error('Small target '+preset);
            }
        },preset);
        if(['dark','custom'].includes(preset)) await capture('sheet-'+preset);
    }
    // Pan to the original total using a touch gesture on the scroll area.
    // A tap during inertial scrolling can stop the fling instead of
    // activating Close. Wait for the actual end of the gesture.
    await page.evaluate(()=>{
        const view=document.querySelector('.sheet-viewport');
        view.addEventListener('scrollend',()=>view.dataset.panned='true',{once:true});
    });
    const swipe=await page.touchscreen.touchStart(280,300);
    for(const x of [230,180,130,80,30]) await swipe.move(x,300);
    await swipe.end();
    await page.waitForFunction(()=>{
        const view=document.querySelector('.sheet-viewport');
        const paper=view.querySelector('iframe');
        const total=paper.contentDocument.querySelector('.print-total').getBoundingClientRect();
        const edge=paper.getBoundingClientRect();
        return view.dataset.panned==='true' && view.scrollLeft>120 &&
            edge.left+total.right*edge.width/paper.offsetWidth<=innerWidth;
    });
    await capture('sheet-total');
    await page.tap('[data-sheet=close]');
    await page.waitForSelector('.tender-sheet',{hidden:true});
    await cdp.send('Emulation.setTouchEmulationEnabled',{enabled:false});
    await cdp.detach();
    await page.setViewport(viewport);
    await page.evaluate(()=>{
        document.documentElement.dir='ltr';
        PosnicPro.themeManager.applyTheme({preset:'github',overrides:{}});
    });
    assert.equal(await page.$eval('#Partial_amount',el=>el.value),before);
    console.log('PASS sheet keyboard, touch, focus, amount, presets',themes.length,'plus custom RTL');
};
