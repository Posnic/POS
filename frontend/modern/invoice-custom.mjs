import { tenderAmounts } from './tender.mjs';

// Tax choices are branch snapshots. Only the API can accept a selection.
export function customLine({line,i,fields,q,node,t,locale}){
    const amounts=tenderAmounts(locale,2);
    const percent=new Intl.NumberFormat(locale,{style:'percent',maximumFractionDigits:4});
    function control(key,title,tag='input'){
        const label=node('label',title);
        const input=node(tag,'');
        input.name=key+i;
        label.append(input);
        fields.append(label);
        return input;
    }
    const name=control('customName',t('lang_custom_line_name','Custom line name'));
    name.maxLength=200;
    name.dir='auto';
    name.value=line.name;
    const price=control('customPrice',q.markups?t('lang_quote_base_unit_price','Base unit price'):t('lang_unit_price','Unit price'));
    price.inputMode='decimal';
    price.value=line.price?amounts.format(line.price):'';
    const tax=control('customTax',t('lang_tax_name','Tax Name'),'select');
    const mode=control('customMode',t('lang_tax_type','Tax Type'),'select');
    function option(input,key,label){
        const item=node('option',label);
        item.value=key;
        input.append(item);
    }
    option(tax,'',t('lang_no_tax','No tax'));
    const original=line.custom;
    const selected=q.customTaxes.find(row=>row.rate===original.rate && row.name===original.name);
    for(const row of q.customTaxes)option(tax,row.id,row.name+' · '+percent.format(row.rate/100));
    let unavailable;
    if(original.rate && !selected){
        option(tax,'unavailable',(original.name||t('lang_tax_name','Tax Name'))+' · '+percent.format(original.rate/100));
        tax.lastElementChild.disabled=true;
        unavailable=node('small',t('lang_invoice_tax_unavailable','Saved tax unavailable. Choose a current rate.'));
        unavailable.id='saved-tax-warning-'+i;
        tax.parentElement.after(unavailable);
    }
    tax.value=selected?.id||(original.rate?'unavailable':'');
    option(mode,'exclusive',t('lang_invoice_tax_added','Tax added'));
    option(mode,'inclusive',t('lang_invoice_tax_included','Tax included'));
    // Quotes include tax by default. A saved line keeps its agreed mode.
    mode.value=original.mode||(q.quoteDetails?'inclusive':'exclusive');
    tax.oninput=()=>{
        mode.parentElement.hidden=!tax.value;
        if(unavailable){
            unavailable.hidden=tax.value!=='unavailable';
            if(unavailable.hidden)tax.removeAttribute('aria-describedby');
            else tax.setAttribute('aria-describedby',unavailable.id);
        }
        if(!tax.value && q.quoteDetails)mode.value='inclusive';
    };
    tax.oninput();
    tax.parentElement.hidden=!q.customTaxes.length && !original.rate;
    const initial=[name,price,tax,mode].map(el=>el.value);
    const changed=()=>[name,price,tax,mode].some((el,index)=>el.value!==initial[index]);
    function reject(input,message){
        input.setCustomValidity(message);
        input.reportValidity();
        return false;
    }
    return {name,changed,read(entry){
        if(!changed() && !line.fresh)return true;
        const cents=amounts.parse(price.value);
        if(!name.value.trim())return reject(name,t('lang_invoice_custom_name','Enter a name for the custom line.'));
        if(!cents || cents>100000000)return reject(price,t('lang_invoice_custom_price','Enter a positive unit price up to 1,000,000 with at most two decimal places.'));
        const rate=q.customTaxes.find(row=>row.id===tax.value);
        if(tax.value && !rate)return reject(tax,t('lang_invoice_tax_unavailable','Saved tax unavailable. Choose a current rate.'));
        entry.custom={name:name.value.trim(),price:cents/100,tax:tax.value,rate:rate?.rate,
            taxName:rate?.name,mode:mode.value};
        return true;
    }};
}
