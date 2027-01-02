// Only the four footer groups move. The API supplies the same order used
// by the saved quotation and returns no customer or bank values here.
export function quoteLayout({form,node,t,original,invalidate,locale}){
    const labels={
        payment:t('lang_payment_details_2','Payment details'),
        terms:t('lang_terms','Terms'),
        custom:t('lang_quote_sections','Custom sections'),
        notes:t('lang_notes_title','Notes')
    };
    const numbers=new Intl.NumberFormat(locale);
    function fraction(value,limit){
        const pair=node('bdi','');
        pair.dir='ltr';
        pair.append(node('bdi',numbers.format(value)),' / ',node('bdi',numbers.format(limit)));
        return pair;
    }
    const hint=node('p',t('lang_quote_layout_hint','Arrange the sections below the total. Empty sections are skipped. Payment and bank details stay together.'));
    hint.className='quote-field-hint';
    const groups=node('ol','');
    groups.className='quote-order';
    const live=node('small','');
    live.setAttribute('role','status');
    const removed=[];
    const blocks=node('div','');
    blocks.className='quote-blocks';
    const action=(text,run)=>{
        const button=node('button',text);
        button.type='button';
        button.onclick=run;
        return button;
    };
    const position=(list,item)=>Array.from(list.children).indexOf(item);
    function moveButtons(list,item,name){
        const tools=node('div','');
        tools.className='quote-move';
        for(const [delta,icon,verb] of [[-1,'↑',t('lang_rd_move_up','Move up')],[1,'↓',t('lang_rd_move_down','Move down')]]){
            const button=action(icon,()=>{
                const other=list.children[position(list,item)+delta];
                if(!other)return;
                if(delta<0)other.before(item);
                else other.after(item);
                refresh();
                button.focus();
                live.replaceChildren(name()+' · ',fraction(position(list,item)+1,list.children.length));
            });
            button.dataset.step=String(delta);
            button.title=verb;
            tools.append(button);
        }
        return tools;
    }
    const title=t('lang_quote_section_title','Section heading');
    const blank=t('lang_quote_section_empty','Enter a heading or text, or remove this section.');
    const blockLabel=t('lang_quote_section','Custom section');
    const blockName=item=>blockLabel+' '+numbers.format(position(blocks,item)+1);
    function redraw(){
        for(const list of [groups,blocks]){
            for(const item of list.children){
                const name=list===groups?labels[item.dataset.key]:blockName(item);
                if(list===blocks){
                    item.querySelector('legend').textContent=name;
                    item.querySelector('[data-remove]').setAttribute('aria-label',t('lang_remove','Remove')+' · '+name);
                }
                for(const button of item.querySelectorAll('[data-step]')){
                    const available=!!list.children[position(list,item)+Number(button.dataset.step)];
                    button.setAttribute('aria-disabled',String(!available));
                    button.setAttribute('aria-label',button.title+' · '+name);
                }
            }
        }
        add.hidden=blocks.children.length>=10;
        undo.hidden=add.hidden || !removed.length;
        count.replaceChildren(fraction(blocks.children.length,10));
        live.textContent='';
    }
    function refresh(){
        redraw();
        invalidate();
    }
    const rows=new Map();
    for(const key of original.order){
        const item=node('li','');
        item.dataset.key=key;
        item.append(node('span',labels[key]),moveButtons(groups,item,()=>labels[key]));
        groups.append(item);
        rows.set(key,item);
    }
    const reset=action(t('lang_quote_reset_order','Reset section order'),()=>{
        for(const key of original.defaults)groups.append(rows.get(key));
        refresh();
        live.textContent=reset.textContent;
    });
    function create(block){
        const item=node('fieldset','');
        item.append(node('legend',''));
        for(const [key,tag,label,max] of [['title','input',title,80],['text','textarea',t('lang_rd_text','Text'),2000]]){
            const wrap=node('label',label);
            const input=node(tag,'');
            input.dir='auto';
            input.value=block[key];
            input.maxLength=max;
            input.dataset.part=key;
            input.oninput=()=>item.querySelector('input').setCustomValidity('');
            wrap.append(input);
            item.append(wrap);
        }
        const tools=moveButtons(blocks,item,()=>blockName(item));
        const remove=action(t('lang_remove','Remove'),()=>{
            const index=position(blocks,item);
            const name=blockName(item);
            removed.push({item,index});
            item.remove();
            refresh();
            live.textContent=name+' · '+t('lang_removed','removed');
            (undo.hidden?add:undo).focus();
        });
        remove.dataset.remove='';
        tools.append(remove);
        item.append(tools);
        blocks.append(item);
        return item;
    }
    const add=action(t('lang_quote_add_section','Add section'),()=>{
        if(blocks.children.length>=10)return;
        const item=create({title:'',text:''});
        refresh();
        item.querySelector('input').focus();
    });
    add.id='quote-add-section';
    const undo=action(t('lang_rd_undo','Undo'),()=>{
        if(!removed.length || blocks.children.length>=10)return;
        const {item,index}=removed.pop();
        blocks.insertBefore(item,blocks.children[index]||null);
        refresh();
        item.querySelector('input').focus();
    });
    undo.id='quote-undo-section';
    const count=node('small','');
    const header=node('div','');
    header.className='quote-move';
    header.append(node('strong',labels.custom),count);
    const commands=node('div','');
    commands.className='quote-move';
    commands.append(add,undo);
    form.append(hint,groups,reset,live,header,blocks,commands);
    original.blocks.forEach(create);
    redraw();
    function changes(){
        const order=Array.from(groups.children,item=>item.dataset.key);
        const contents=Array.from(blocks.children,item=>({
            title:item.querySelector('input').value,text:item.querySelector('textarea').value
        }));
        const result={};
        if(order.some((key,i)=>key!==original.order[i]))result.order=order;
        if(contents.length!==original.blocks.length || contents.some((block,i)=>
            block.title!==original.blocks[i].title || block.text!==original.blocks[i].text))result.blocks=contents;
        return result;
    }
    return {
        first:groups.querySelector('[data-step="1"]'),
        changed:()=>Object.keys(changes()).length>0,
        read(target){
            const values=changes();
            const empty=values.blocks?.findIndex(block=>!block.title.trim() && !block.text.trim());
            if(empty>=0){
                const input=blocks.children[empty].querySelector('input');
                input.setCustomValidity(blank);
                input.reportValidity();
                return false;
            }
            Object.assign(target,values);
            return true;
        }
    };
}
