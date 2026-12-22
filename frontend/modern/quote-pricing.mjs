// Pricing is a separate reviewed change. The editor never rebuilds an
// item list in the browser or guesses what a price change will cost.
export function quotePricing({form,node,t,original}){
    const label=node('label',t('lang_quotation_pricing','Quotation pricing'));
    const mode=node('select','');
    mode.name='pricingMode';
    for(const [value,text] of [['discount',t('lang_discount_title','Discount')],['markup',t('lang_markup','Markup')]]){
        const option=node('option',text);
        option.value=value;
        mode.append(option);
    }
    mode.value=original.mode;
    label.append(mode);
    const notice=node('p',t('lang_quote_change_pricing_confirm','Changing pricing mode clears the current discounts and markups. Base prices stay unchanged. Continue?'));
    notice.className='quote-field-hint';
    notice.id='quote-mode-notice';
    notice.setAttribute('role','status');
    const display=node('div','');
    const toggle=node('label','');
    toggle.className='quote-disclosure';
    const show=node('input','');
    show.type='checkbox';
    show.name='showMarkup';
    show.checked=original.show;
    const title=t('lang_show_markup_breakdown_on_the_quotation','Show markup breakdown on the quotation');
    toggle.append(show,node('span',title));
    const hint=node('p',t('lang_include_base_price_markup_percentage_and_i','Include base price, markup percentage and increase in the preview, PDF and print. Leave off to show only final prices.'));
    hint.className='quote-field-hint';
    hint.id='quote-display-hint';
    show.setAttribute('aria-describedby',hint.id);
    display.append(toggle,hint);
    form.append(label,notice,display);
    function update(){
        notice.hidden=mode.value===original.mode;
        if(notice.hidden)mode.removeAttribute('aria-describedby');
        else mode.setAttribute('aria-describedby',notice.id);
        display.hidden=mode.value!=='markup';
    }
    mode.oninput=update;
    update();
    return {
        first:mode,
        changed:()=>mode.value!==original.mode || (mode.value==='markup' && original.show!==show.checked),
        payload:confirm=>({mode:mode.value,show:mode.value==='markup' && show.checked,confirm}),
        summary(preview){
            preview.append(node('p',mode.selectedOptions[0].textContent));
            if(mode.value==='markup')preview.append(node('strong',show.checked?title:
                t('lang_off_customers_see_final_prices_only','Off: customers see final prices only.')));
        },
        breakdown(item,amount,format){
            return t('lang_quote_markup_breakdown','Base {base} + {percent}% markup (+{amount} on this line)')
                .replace('{base}',amount(item.base)).replace('{percent}',format(item.percent)).replace('{amount}',amount(item.increase));
        }
    };
}
