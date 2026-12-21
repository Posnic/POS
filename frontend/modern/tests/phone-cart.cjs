'use strict';

const assert = require('node:assert/strict');

// Exercise the real page across phone breakpoints, including an already
// populated cart. The physical table header remains for screen readers.
async function cart(page, shot, filled) {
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
