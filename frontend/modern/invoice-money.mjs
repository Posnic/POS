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
    function invalid(section,input,message){
        section.closest('details').open=true;
        input.setCustomValidity(message||t('lang_invoice_money_invalid','Check the price or discount. Use up to two decimal places and percentages from 0 to 100.'));
        input.reportValidity();
        return false;
    }
    function discount(section,key,label,initial,charge=false){
        const wrap=node('div','');
        wrap.className='invoice-discount';
        const amount=field(wrap,key,label,initial?.value);
        const type=node('select','');
        type.name=key+'Type';
        type.setAttribute('aria-label',charge?t('lang_invoice_charge_type','Charge type'):
            q.quoteDetails?label+' · '+t('lang_discount_title','Discount'):label+' · '+t('lang_invoice_discount_type','Invoice discount type'));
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
            if(!charge && !changed())return true;
            const value=amount.input.value.trim()?numbers.parse(amount.input.value):0;
            if(charge && (!value || (type.value==='percent' && value>10000)))
                return invalid(section,amount.input,t('lang_invoice_fee_invalid','Enter a positive amount or a percentage up to 100.'));
            if(value===null || (type.value==='percent' && value>10000))return invalid(section,amount.input);
            target[name]=value?{type:type.value,value:value/100}:null;
            return true;
        }};
    }
    function line(parent,i,product){
        const priced=q.editPrices && product.id;
        const markup=q.markups && q.editPrices;
        if(!priced && !q.editDiscounts && !markup)return;
        const section=group(parent,markup?t('lang_markup','Markup'):priced && q.editDiscounts?t('lang_invoice_pricing','Price and discount'):
            priced?t('lang_unit_price','Unit price'):t('lang_line_discount','Line discount'));
        const price=priced && field(section,'price'+i,markup?t('lang_quote_base_unit_price','Base unit price'):
            t('lang_unit_price','Unit price'),q.markups?.[i]?.base??product.price);
        if(markup && !priced && !product.custom){
            section.append(node('small',t('lang_quote_base_unit_price','Base unit price')+' '+
                numbers.format(q.markups[i]?.base??product.price)));
        }
        const increase=markup && field(section,'markup'+i,t('lang_item_markup','Item markup (%)'),q.markups[i]?.percent??0);
        const reduction=q.editDiscounts && discount(section,'discount'+i,t('lang_line_discount','Line discount'),q.lineDiscounts?.[i]);
        return {
            changed:()=>Boolean((increase && increase.changed()) || (price && price.changed()) || (reduction && reduction.changed())),
            read(target){
                if(increase && increase.changed()){
                    const value=numbers.parse(increase.input.value);
                    if(value===null || value>10000000)return invalid(section,increase.input,
                        t('lang_enter_a_non_negative_base_price_and_an_ite','Enter a non-negative base price and an item markup from 0 to 100000%.'));
                    target.markup=value/100;
                }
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
        const title=q.quoteDetails?t('lang_quote_discount','Quote discount'):t('lang_invoice_discount','Invoice discount');
        return discount(group(parent,title),'invoiceDiscount',title,q.invoiceDiscount);
    }
    function adjustments(parent,invalidate){
        if(!Array.isArray(q.adjustments) || (!q.editDiscounts && q.adjustments.some(c=>c.sign<0)))return;
        const section=group(parent,t('lang_invoice_fees','Charges and deductions'));
        section.id='invoice-adjustments';
        section.append(node('small',t('lang_invoice_fee_basis','Percentages use the total after discounts, before fees and deductions.')));
        const entries=[];
        const add=node('button',t('lang_add_charge','Add charge'));
        add.type='button';
        add.id='invoice-add-charge';
        const limit=node('small',t('lang_invoice_fee_limit','Up to 20 charges and deductions.'));
        section.append(limit,add);
        function update(){
            limit.hidden=entries.filter(row=>!row.removed).length<20;
            add.hidden=!limit.hidden;
        }
        function append(original){
            const index=entries.length;
            const group=node('fieldset','');
            const inputs=node('div','');
            const nameLabel=node('label',t('lang_charge_name','Charge name'));
            const name=node('input','');
            name.name='chargeName'+index;
            name.dir='auto';
            name.maxLength=60;
            name.value=original?.name||'';
            nameLabel.append(name);
            const direction=node('select','');
            direction.name='chargeSign'+index;
            direction.setAttribute('aria-label',t('lang_invoice_fee_effect','Add or deduct'));
            for(const [sign,text] of [[1,t('lang_charge_fee','Fee')],[-1,t('lang_invoice_deduction','Deduction')]]){
                if(sign===-1 && !q.editDiscounts)continue;
                const option=node('option',text);
                option.value=String(sign);
                direction.append(option);
            }
            direction.value=String(original?.sign||1);
            inputs.append(nameLabel,direction);
            const value=discount(inputs,'chargeValue'+index,t('lang_charge_amount','Charge amount'),original,true);
            const toggle=node('button',t('lang_remove_charge','Remove charge'));
            toggle.type='button';
            toggle.id='invoice-remove-charge-'+index;
            const entry={removed:false,changed:()=>entry.removed?!!original:!original ||
                original.name!==name.value || original.sign!==Number(direction.value) || value.changed(),
            read(target){
                if(!name.value.trim())return invalid(section,name,t('lang_invoice_fee_name','Enter a name for this charge or deduction.'));
                const record={};
                if(!value.read(record,'amount'))return false;
                target.push({name:name.value.trim(),sign:Number(direction.value),...record.amount});
                return true;
            }};
            entries.push(entry);
            toggle.onclick=()=>{
                if(entry.removed && add.hidden){limit.focus();return;}
                entry.removed=!entry.removed;
                if(entry.removed)inputs.remove();
                else group.insertBefore(inputs,toggle);
                toggle.textContent=entry.removed?t('lang_invoice_restore_fee','Restore charge')+' · '+name.value:
                    t('lang_remove_charge','Remove charge');
                update();
                invalidate();
            };
            group.append(inputs,toggle);
            section.insertBefore(group,limit);
            update();
            return name;
        }
        limit.tabIndex=-1;
        for(const charge of q.adjustments)append(charge);
        update();
        add.onclick=()=>{append().focus();invalidate();};
        const changed=()=>entries.some(row=>row.changed());
        return {changed,read(target){
            if(!changed())return true;
            target.adjustments=[];
            return entries.every(row=>row.removed || row.read(target.adjustments));
        }};
    }
    return {line,header,adjustments};
}
