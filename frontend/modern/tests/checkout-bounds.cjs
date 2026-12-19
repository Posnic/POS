// Geometry of the live Classic till, including nested scroll containers.
module.exports = function checkoutBounds(tender = false) {
    const selectors = tender ? [
        '#Partial_amount','#payment_id .btn-payment-mode','#render_amount [id^="denom-btn-"]','#save_btn',
        '#tendered_amount','#infobar-settings-sidebar-tender-details .card-header'
    ] : [
        '#items_view_hide','#instance-view','.sales-search-toolbar','#sales_new_item_name',
        '.sales-customer-entry','#sales_new_customer_name','#sales_new_customer_name + button',
        '#sales_table','#sales_table .table-responsive','#sales_table table','#sales_table th',
        '#sales_new_items_tbody tr[id^=touch_row_] td','#paymentdisplay','#paymentdisplay td',
        '#sales_new .change-pay-text','#pay_total_hide','#sales_coupon_row','#sale-header-actions',
        '#items_view_hide .nav-link','#items_view_hide .sale-tile-grid','#items_view_hide .wsk-cp',
        '#sales_new_items_table .sale-line-act','#sales_new_items_table .cart-qty'
    ];
    const result = [];
    const ctx=document.createElement('canvas').getContext('2d');
    for (const selector of selectors) {
        for (const el of document.querySelectorAll(selector)) {
            if (!el.offsetWidth) continue;
            const box=el.getBoundingClientRect();
            const style=getComputedStyle(el);
            let left=0, right=innerWidth;
            for (let parent=el.parentElement;parent;parent=parent.parentElement) {
                if (getComputedStyle(parent).overflowX==='visible') continue;
                const bounds=parent.getBoundingClientRect();
                left=Math.max(left,bounds.left);
                right=Math.min(right,bounds.left+parent.clientWidth);
            }
            ctx.font=[style.fontWeight,style.fontSize,style.fontFamily].join(' ');
            const inputText=el.value || el.placeholder;
            const needed=el.tagName==='INPUT' && inputText ? Math.ceil(ctx.measureText(inputText).width +
                parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)) : 0;
            result.push({selector,id:el.id,cls:el.className,text:el.innerText?.trim().slice(0,35),
                x:Math.round(box.left),top:Math.round(box.top),width:Math.round(box.width),
                height:Math.round(box.height),bottom:Math.round(box.bottom),
                overflow:Math.max(needed,el.scrollWidth)-el.clientWidth,
                verticalOverflow:el.scrollHeight-el.clientHeight,
                clipped:Math.ceil(Math.max(0,left-box.left,box.right-right)),
                padding:style.paddingInline,minimum:style.minWidth,whiteSpace:style.whiteSpace});
        }
    }
    return result;
};
