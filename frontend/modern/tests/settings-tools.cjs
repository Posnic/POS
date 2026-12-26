'use strict';
const assert=require('node:assert/strict');
module.exports=async function settingsTools(page){
 const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:60000});
 const snap=async name=>{if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/'+name+'.png'})};
 const settle=()=>page.evaluate(async()=>{await document.fonts.ready;await new Promise(r=>setTimeout(r,400))});
 assert.ok(['localhost','127.0.0.1'].includes(new URL(page.url()).hostname));
 await page.waitForFunction(()=>location.hash==='#/dashboard');
 await page.evaluate(()=>{location.hash='#/settings/general'});
 await wait('a[href="#core-tab-payments"]');await settle();
 await page.click('a[href="#core-tab-payments"]');await wait('a[href="#pay-sub-modes"]');
 await page.click('a[href="#pay-sub-modes"]');await wait('#view_payment tbody tr');await settle();
 const reset='#settings_edit_reset';
 const check=async selector=>{
    await page.$eval(selector,b=>b.scrollIntoView({block:'end'}));await settle();
    return page.$eval(selector,b=>{
        const rect=b.getBoundingClientRect();
        const x=rect.x+rect.width/2,y=rect.y+rect.height/2;
        return {hit:b.contains(document.elementFromPoint(x,y)),x:Math.round(x),bottom:Math.round(rect.bottom),
            free:Math.round((document.querySelector('#posnic_demo_bar')?.getBoundingClientRect().top??innerHeight)-rect.bottom)};
    });
 };
 const desktop=await page.evaluate(()=>!!window.electronAPI);
 for(const width of desktop?[1366]:[1366,1024,390,320,768,1366]){
    if(!desktop)await page.setViewport({width,height:768});
    await settle();
    await page.$eval('.settings-page-heading',el=>el.scrollIntoView({block:'center'}));await settle();
    const header=await page.evaluate(()=>[...document.querySelectorAll('.settings-heading-tools :is(#ai-assist-launch,.fab-btn)')].filter(b=>b.offsetWidth).map(b=>{
        const r=b.getBoundingClientRect();return [b.id||'desktop',r.width,r.height, b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))];
    }));
    assert.deepEqual(header.map(([id])=>id),desktop?['ai-assist-launch','desktop']:['ai-assist-launch']);
    assert.ok(header.every(([,w,h,hit])=>w>=44&&h>=44&&hit),'Tool blocked at '+width);
    if(desktop){
        await page.click('.settings-heading-tools .fab-btn');
        await wait('.settings-heading-tools .open .fab-menu');
        const menu=await page.$eval('.settings-heading-tools .fab-menu',el=>{
            const r=el.getBoundingClientRect();
            return r.left>=0&&r.right<=innerWidth&&r.bottom<=innerHeight&&el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
        });
        await snap('tools-menu');assert.ok(menu,'Desktop menu is covered');
        await page.keyboard.press('Escape');
        await page.waitForSelector('.settings-heading-tools .open .fab-menu',{hidden:true});
    }
    const payment=await check('#view_payment tr:last-child td:last-child a[id^=setting_payment_edit_]');
    const remove=await check('#view_payment tr:last-child td:last-child a[id^=setting_payment_delete_]');
    const state=await page.evaluate(()=>[document.querySelector('#settings_edit_reset').offsetWidth,document.querySelector('#view_payment').closest('.table-responsive').scrollWidth-document.querySelector('#view_payment').closest('.table-responsive').clientWidth,document.documentElement.scrollWidth-innerWidth]);
    console.log('STATE list',width,JSON.stringify({header,payment,remove,state}));await snap('list-'+width);
    assert.deepEqual(state,[0,0,0]);
    for(const action of [payment,remove])assert.ok(action.hit&&action.free>=0,'Payment action covered at '+width);
    await page.click('a[href="#pay-sub-denom"]');await wait('#pay-sub-denom.active');await settle();
    assert.equal(await page.$eval(reset,b=>b.offsetWidth),0);
    await page.click('a[href="#pay-sub-general"]');await wait(reset);await settle();
    const save=await check('#settings_edit_reset + button'),cancel=await check(reset);
    console.log('STATE footer',width,JSON.stringify({save,cancel}));await snap('split-'+width);
    for(const action of [save,cancel])assert.ok(action.hit&&action.free>=0,'Footer covered at '+width);
    await page.click('a[href="#pay-sub-modes"]');await wait('#view_payment tbody tr');await settle();
 }
 await page.evaluate(()=>{location.hash='#/dashboard'});
 await wait('body > #ai-assist-launch');
 assert.equal(await page.$$eval('#ai-assist-launch',nodes=>nodes.length),1);
 console.log('STATE launcher restored');
};
