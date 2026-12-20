import { tenderAmounts } from './tender.mjs';

// Keep untouched amounts out of the request. A catalogue refresh must not
// turn a previously displayed suggestion into an operator price override.
export function invoiceMoney({q,node,t,locale}){
    const numbers=tenderAmounts(locale,2);
    function group(parent,title){
        const section=node('details','');
        section.className='invoice-money';
        section.append(node('summary',title));
        parent.append(section);
        return section;
    }
    function field(section,key,label,value){
        const wrap=node('label',label);
        const input=node('input','');
        input.name=key;
        input.inputMode='decimal';
        input.maxLength=16;
        input.value=value===undefined?'':numbers.format(value);
        let original=input.value;
        wrap.append(input);
        section.append(wrap);
        return {input,changed:()=>original!==input.value,sync:next=>{original=input.value=numbers.format(next);}};
    }
    function invalid(section,input){
        section.open=true;
        input.setCustomValidity(t('lang_invoice_money_invalid','Check the price or discount. Use up to two decimal places and percentages from 0 to 100.'));
        input.reportValidity();
        return false;
    }
    function discount(section,key,label,initial){
        const wrap=node('div','');
        wrap.className='invoice-discount';
        const amount=field(wrap,key,label,initial?.value);
        const type=node('select','');
        type.name=key+'Type';
        type.setAttribute('aria-label',label+' · '+t('lang_invoice_discount_type','Invoice discount type'));
        for(const [value,text] of [['amount',t('lang_amount_title','Amount')],['percent',t('lang_percent','Percent')]]){
            const option=node('option',text);
            option.value=value;
            type.append(option);
        }
        type.oninput=()=>amount.input.setCustomValidity('');
        const start=initial?.type||'amount';
        type.value=start;
        wrap.append(type);
        section.append(wrap);
        const changed=()=>amount.changed()||type.value!==start;
        return {changed,read(target,name){
            if(!changed())return true;
            const value=amount.input.value.trim()?numbers.parse(amount.input.value):0;
            if(value===null || (type.value==='percent' && value>10000))return invalid(section,amount.input);
            target[name]=value?{type:type.value,value:value/100}:null;
            return true;
        }};
    }
    function line(parent,i,product){
        const priced=q.editPrices && product.id;
        if(!priced && !q.editDiscounts)return;
        const section=group(parent,t('lang_invoice_pricing','Price and discount'));
        const price=priced && field(section,'price'+i,t('lang_unit_price','Unit price'),product.price);
        const reduction=q.editDiscounts && discount(section,'discount'+i,t('lang_line_discount','Line discount'),q.lineDiscounts?.[i]);
        return {
            changed:()=>Boolean((price && price.changed()) || (reduction && reduction.changed())),
            read(target){
                if(price && price.changed()){
                    const value=numbers.parse(price.input.value);
                    if(!value || value>100000000)return invalid(section,price.input);
                    target.price=value/100;
                }
                return !reduction || reduction.read(target,'lineDiscount');
            },
            sync(current){
                if(price && !price.changed())price.sync(current);
            },
        };
    }
    function header(parent){
        if(!q.editDiscounts)return;
        const title=t('lang_invoice_discount','Invoice discount');
        return discount(group(parent,title),'invoiceDiscount',title,q.invoiceDiscount);
    }
    return {line,header};
}
