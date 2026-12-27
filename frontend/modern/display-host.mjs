import {displayLabels} from './display.labels.mjs';
// A read-only, local projection of the till's accepted price quote.
// No customer details, seller credentials, command IDs or payment instruments.
export function customerBasket({pricing,draft,total},{money,number,discountText,t}){
    const lines=pricing.items.map(line=>({
        name:line.name,qty:number(line.quantity)+(line.unit?' '+line.unit:''),
        each:Number.isFinite(line.unitPrice)?money(line.unitPrice):'',
        amount:money(line.total),details:[discountText(line),line.taxAmount?
            t('lang_tax','Tax')+' '+money(line.taxAmount):''].filter(Boolean).join(' · ')
    }));
    const facts=[];
    const add=(label,value)=>{if(Number.isFinite(value)&&value)facts.push([label,money(value)]);};
    const header=pricing.header;
    add(t('lang_modern_order_discount',t('lang_discount_title','Order discount')),-header.salesExtraDiscount);
    add(t('lang_points','Points'),-draft.loyalty_expected_value);
    add(t('lang_coupon','Coupon'),-pricing.coupon?.discount);
    for(const charge of draft.charges||[]){
        add(charge.name,charge.amount);
        if(charge.taxed)add(charge.tax_name,charge.tax_amount);
    }
    add(t('lang_rounding','Rounding'),header.roundOffForDoc);
    if(pricing.tip?.collect)add(t('lang_tip_title','Staff tip'),pricing.tip.amount);
    // These lines already include their discounts and tax. The accounting
    // subtotal is before both and cannot be added to these adjustments.
    const itemTotal=header.beforeManualDiscountForDoc;
    if(facts.length&&Number.isFinite(itemTotal))facts.unshift([t('lang_sub_total','Subtotal'),money(itemTotal)]);
    return {kind:'basket',lines,facts,total:money(total)};
}

export function connectDisplay({button,root,signal,check,read,t,locale,shop,registerName}){
    const words=displayLabels(t);
    if(!check||!window.BroadcastChannel||!window.crypto?.randomUUID)return;
    const label=t('lang_customerview_title','Customer Display');
    button.textContent=label;
    button.hidden=false;
    let channel,timer,deadline,observer,connected=false,lastPaid;
    function syncTheme(){
        if(!connected)return;
        const style=getComputedStyle(root);
        const theme={
            'text-primary':style.color,'body-bg':style.backgroundColor,
            'font-family':style.fontFamily,'font-weight':style.fontWeight,
            'primary-color':style.getPropertyValue('--theme-primary-color').trim(),
            'border-color':style.getPropertyValue('--theme-border-color').trim()
        };
        channel.postMessage({kind:'theme',theme});
    }
    function stop(){
        clearTimeout(timer);
        observer?.disconnect();
        observer=null;
        lastPaid=null;
        connected=false;
        button.textContent=label;
        button.setAttribute('aria-pressed','false');
        const old=channel;
        channel=null;
        if(old){
            try{old.postMessage({kind:'stop'});}catch{}
            old.close();
        }
    }
    function publish(){
        if(!connected)return;
        try{
            check();
            const value=read();
            if(value.kind!=='empty')lastPaid=null;
            channel.postMessage(lastPaid&&lastPaid.until>Date.now()?lastPaid:value);
        }catch{stop();}
    }
    function valid(){
        try{check();return true;}catch{stop();return false;}
    }
    function start(){
        if(channel){stop();return;}
        if(!valid())return;
        try{
            const key=crypto.randomUUID();
            const port=new BroadcastChannel('posnic-display-v1-'+key);
            channel=port;
            button.setAttribute('aria-pressed','true');
            button.textContent=label+' · …';
            deadline=Date.now()+15000;
            function tick(){
                if(port!==channel||!valid())return;
                if(Date.now()>deadline){stop();return;}
                if(connected)port.postMessage({kind:'alive'});
                timer=setTimeout(tick,1500);
            }
            port.onmessage=({data})=>{
                if(channel!==port||!valid())return;
                if(data==='close'){stop();return;}
                if(data==='present'){deadline=Date.now()+10000;return;}
                if(data!=='ready')return;
                connected=true;
                deadline=Date.now()+10000;
                button.textContent=t('lang_stop','Stop')+' · '+label;
                syncTheme();
                observer?.disconnect();
                observer=new MutationObserver(syncTheme);
                observer.observe(document.documentElement,{attributes:true,attributeFilter:['style','data-theme']});
                port.postMessage({kind:'hello',shop,registerName,locale,dir:document.documentElement.dir,
                    labels:[words.display_basket,t('lang_item','Item'),t('lang_qty','Qty'),
                        t('lang_price_title','Price'),t('lang_amount','Amount'),words.display_due,
                        t('lang_sale_empty','Sale order empty'),t('lang_loading_3','Loading…'),
                        t('lang_submission_saved','Order saved'),words.display_offline,
                        words.display_wait,
                        t('lang_lines','Lines'),words.display_latest,t('lang_total','Total')]});
                publish();
            };
            tick();
            window.open('customer-display.html#'+key,'_blank','noopener,noreferrer');
        }catch{stop();}
    }
    button.addEventListener('click',start,{signal});
    window.addEventListener('pagehide',stop,{signal});
    window.addEventListener('storage',()=>{if(channel)valid();},{signal});
    signal.addEventListener('abort',stop,{once:true});
    return {
        publish,
        saved(total){
            if(!connected)return;
            lastPaid={kind:'saved',total,until:Date.now()+5000};
            publish();
        }
    };
}
