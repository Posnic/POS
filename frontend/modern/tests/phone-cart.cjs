'use strict';

const assert = require('node:assert/strict');

async function search(page, shot) {
    await page.click('#posnic-mobile-search');
    await page.waitForSelector('#cmdk-overlay[open]');
    await page.evaluate(async()=> {
        await document.fonts.ready;
        await Promise.all(document.getElementById('cmdk-overlay').getAnimations().map(a=>a.finished));
    });
    await shot('search-320');
    const labels=await page.evaluate(()=>{
        const text=q=>document.querySelector(q)?.textContent.trim();
        const t=k=>PosnicPro.i18n.t(k,'');
        const issues=[];
        for(const [group,key] of [['All','lang_fg_all'],['Settings','lang_setting']]){
            if(!t(key)||text('#cmdk-tabs [data-group="'+group+'"]')!==t(key))issues.push(group);
        }
        for(const k of ['lang_select','lang_ai_howto_1','lang_close_title']){
            if(!t(k)||!text('.cmdk-keys').includes(t(k)))issues.push(k);
        }
        for(const el of document.querySelectorAll('#cmdk-group,#cmdk-clear,.cmdk-item,#cmdk-close')){
            const r=el.getBoundingClientRect();
            if(r.height<44||r.width<44||r.left<0||r.right>innerWidth||el.scrollWidth>el.clientWidth+1)
                issues.push([el.textContent,r.x,r.width,r.height]);
        }
        return {issues, sale:t('lang_addnewsale_title'),invoice:t('lang_new_invoice')};
    });
    assert.deepEqual(labels.issues,[]);
    const {presets,saved}=await page.evaluate(()=>({
        presets:Object.keys(PosnicPro.themeManager.presets),saved:PosnicPro.themeManager.getCurrentSettings()
    }));
    const contrast=require('./contrast.cjs');
    const issues=[];
    try {
        for(const preset of [...presets,'custom']){
            await page.evaluate(async name=>{
                PosnicPro.themeManager.applyTheme({preset:name,overrides:name==='custom'?
                    {primaryColor:'#006455',bodyBg:'#edf5f1',fontSize:17}:{}});
                await document.fonts.ready;
                await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done())));
            },preset);
            const ratios={};
            for(const selector of ['#cmdk-group','.cmdk-active span','.cmdk-keys','#cmdk-clear','#cmdk-input']){
                const ratio=await contrast(page,selector);
                ratios[selector]=ratio.toFixed(2);
                if(ratio<4.5)issues.push([preset,selector,ratio]);
            }
            console.log('Search contrast',preset,JSON.stringify(ratios));
            if(['dark','custom'].includes(preset))await shot('search-'+preset);
            if(!await page.$eval('#cmdk-overlay',d=>d.scrollWidth<=d.clientWidth+1&&
                [...d.querySelectorAll('button,select')].every(b=>!b.offsetHeight||b.offsetHeight>=44)))
                issues.push([preset,'layout']);
        }
    } finally {
        await page.evaluate(settings=>PosnicPro.themeManager.applyTheme(settings),saved);
    }
    assert.deepEqual(issues,[]);
    await page.focus('#cmdk-group');
    for(const [key,expected] of [['ArrowDown','Sales'],['ArrowDown','Inventory'],['ArrowUp','Sales']]){
        await page.keyboard.press(key);
        assert.equal(await page.$eval('#cmdk-group',el=>el===document.activeElement&&el.value),expected);
    }
    await page.setViewport({width:1024,height:768});
    assert.ok(await page.$eval('#cmdk-tabs [data-group="Sales"]',el=>el.getAttribute('aria-pressed')==='true'&&el.offsetHeight>=44));
    await shot('search-desktop');
    await page.click('#cmdk-tabs [data-group="All"]');
    await page.setViewport({width:320,height:640});
    assert.equal(await page.$eval('#cmdk-group',el=>el.value),'All');
    for(const label of [labels.sale,labels.invoice]){
        assert.ok(label);
        await page.click('#cmdk-input',{clickCount:3});
        await page.$eval('#cmdk-input',el=>el.select());
        await page.keyboard.sendCharacter(label);
        await page.waitForFunction(expected=>document.querySelector('#cmdk-option-0 span')?.textContent===expected,{timeout:4000},label);
        await shot(label===labels.sale?'search-sale':'search-invoice');
    }
    await page.keyboard.press('Escape');
    await page.waitForFunction(()=>!document.querySelector('#cmdk-overlay[open]'),{timeout:3000});
    assert.ok(await page.evaluate(()=>location.hash.endsWith('/sales/new')&&!document.querySelector('#sales_new_items_tbody tr[id^=touch_row_]')));
    console.log('PASS translated phone filters, hints, sale and invoice lookup without submission');
}

// Exercise both an empty and an already populated cart across phone breakpoints.
async function cart(page, shot, filled) {
    if(!filled)await search(page,shot);
    for (const width of [767, 390, 320]) {
        await page.setViewport({width,height:640});
        await page.evaluate(async () => {
            await document.fonts.ready;
            document.querySelector('#sales_table').scrollIntoView({block:'start'});
        });
        await shot((filled?'line-':'empty-')+width);
        const errors=await page.evaluate(full=>{
            const issues=[];
            const one=q=>document.querySelector(q);
            const table=one('#sales_new_items_table');
            const checks=['#sales_new_item_name','#sales_new_customer_name','#sales_customer_btn',
                '#sales_new .sale-phone-label','#sales_table','#sales_new_items_table',
                '#paymentdisplay','#paymentdisplay td','#pay_total_hide','#sales_new .change-pay-text'];
            if(full)checks.push('#sales_new_items_table td', '#sales_new_items_table .button_qty_check',
                '#sales_new_items_table .cart-qty','#sales_new_items_table .sale-line-act');
            else checks.push('#sales_new_items_table .table_cart_content','#sales_new_items_table img.sales-cart-image');
            for(const q of checks){
                const visible=[...document.querySelectorAll(q)].filter(el=>el.getClientRects().length);
                if(!visible.length)issues.push([q,'missing']);
                for(const el of visible){
                    const b=el.getBoundingClientRect();
                    if(b.x< -1 || b.right>innerWidth+1 || el.scrollWidth>el.clientWidth+1 || el.scrollHeight>el.clientHeight+1)
                        issues.push([el.id||q,'overflow',b.x,b.right,el.scrollWidth-el.clientWidth,el.scrollHeight-el.clientHeight]);
                    if(el.matches('button,.cart-qty,.sale-line-act,.change-pay-text') && (b.height<44||b.width<44))
                        issues.push([q,'small',b.width,b.height]);
                }
            }
            if(table.parentElement.scrollWidth>table.parentElement.clientWidth+1)issues.push(['table scroll']);
            if(full){
                const line=table.tBodies[0].querySelector('[id^=touch_row_]');
                if(line.querySelectorAll('.sale-line-act').length!==2)issues.push(['missing edit or delete']);
                for(let i=1;i<=6;i++){
                    const cell=line.cells[i];
                    if(!cell.dataset.cartLabel||cell.dataset.cartLabel!==table.tHead.rows[0].cells[i].textContent.trim()||
                        getComputedStyle(cell,'::before').content==='none')issues.push(['column label',i]);
                }
            }
            return issues;
        },filled);
        console.log('Classic phone',width,filled?'line':'empty',JSON.stringify(errors));
        assert.deepEqual(errors,[]);
    }
}

async function receipt(page) {
    await page.waitForFunction(()=>document.querySelector('#tender_receipt_preview iframe')?.getBoundingClientRect().height>20,{timeout:10000});
    const checks=await page.evaluate(()=>{
        const issues=[];
        const panel=document.querySelector('#infobar-settings-sidebar-tender-details');
        const close=panel.querySelector('.tender-close-button');
        const r=close.getBoundingClientRect();
        if(!close.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))||
            r.top<panel.getBoundingClientRect().top||r.width<44||r.height<44)
            issues.push(['close obstructed',r.x,r.y,r.width,r.height,panel.scrollTop,document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.className]);
        for(const q of ['#save_btn','#Partial_amount','#payment_status_label','#payment_id .btn-payment-mode']){
            const el=panel.querySelector(q);
            const b=el.getBoundingClientRect();
            if(b.left<0||b.right>innerWidth||el.scrollWidth>el.clientWidth+1||el.scrollHeight>el.clientHeight+1||
                (q!=='#payment_status_label'&&b.height<44))issues.push([q,b.x,b.width,b.height]);
        }
        if(panel.querySelector('#payment_status_label').textContent!==PosnicPro.i18n.t('lang_paid','Paid'))issues.push('payment label');
        return issues;
    });
    assert.deepEqual(checks,[]);
    const dimensions=await page.$eval('#tender_receipt_preview iframe',frame=>{
        const box=frame.parentElement.getBoundingClientRect(),paper=frame.getBoundingClientRect();
        return [paper.left-box.left,box.right-paper.right,paper.left,innerWidth-paper.right];
    });
    console.log('Receipt side clearances',dimensions);
    assert.ok(dimensions.every(value=>value>=-1));
}

module.exports={cart,receipt};
