const assert=require('node:assert/strict');

// Exercise the loaded Classic register UI with a local currency fixture.
// Exit without saving counts or closing the drawer.
module.exports=async({page,capture,compact})=>{
    const pad='#register_render_amount';
    const half='[id="register-denom-btn-0.5"]';
    const controls='[id="register-controls-0.5"]';
    const inspect=()=>page.evaluate(()=>{
        const badge=document.getElementById('register-count-0.5');
        const controls=document.getElementById('register-controls-0.5');
        return [badge.innerText,!!badge.offsetHeight,!!controls.offsetHeight,document.getElementById('denomTotal').innerText];
    });
    await page.$eval(pad,el=>el.scrollIntoView({block:'center',behavior:'instant'}));
    await capture('pad-disabled');
    await page.evaluate(()=>{
        PosnicPro.sales.SaleDenomination=[0.5,1,10,20,50,100,200,500,1000000].map(amount=>({amount}));
        PosnicPro.registers.initRegisterDenominationButtons();
        PosnicPro.registers.checkDenominationAccess(1);
    });
    async function press(selector){
        if(compact)return page.tap(selector);
        await page.focus(selector);
        await page.keyboard.press('Space');
    }
    await press(half);
    await capture('pad-half');
    assert.deepEqual(await inspect(),['1',true,true,'0.50']);
    assert.match(await page.$eval(controls+' button:first-child',b=>b.getAttribute('aria-label')),/Decrease.*0[.]50/);
    await press(controls+' button:last-child');
    assert.deepEqual(await inspect(),['2',true,true,'1.00']);
    await press(controls+' button:first-child');
    await press(controls+' button:first-child');
    assert.deepEqual(await inspect(),['0',false,false,'0.00']);
    if(!compact)assert.equal(await page.evaluate(()=>document.activeElement.id),'register-denom-btn-0.5');
    await page.evaluate(()=>PosnicPro.registers.viewDenomination({remove_id:PosnicPro.record_id,0:[{cash:'0.50',value:'3',amount:'1.50'}]}));
    assert.deepEqual(await inspect(),['3',true,true,'1.50']);
    await page.$eval(pad,el=>el.scrollIntoView({block:'center',behavior:'instant'}));
    await capture('pad-restored');
    const issues=await page.$eval(pad,el=>Array.from(el.querySelectorAll('button')).filter(b=>{
        if(!b.offsetHeight)return false;
        const range=document.createRange();
        range.selectNodeContents(b);
        return b.offsetWidth<44||b.offsetHeight<44||b.scrollWidth>b.clientWidth||
            range.getClientRects().length!==1||b.getBoundingClientRect().right>innerWidth;
    }).map(b=>b.textContent));
    assert.deepEqual(issues,[]);
    await page.evaluate(()=>PosnicPro.registers.checkDenominationAccess(0));
    assert.equal(await page.$(pad+' button:enabled'),null);
    await page.evaluate(()=>PosnicPro.registers.viewDenomination([]));
    assert.deepEqual(await inspect(),['0',false,false,'0.00']);
    console.log('PASS single line, touch targets, fractional increment, decrement and restored count');
};
