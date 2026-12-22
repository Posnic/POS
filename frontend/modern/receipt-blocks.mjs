import { mountMedia } from './receipt-media.mjs';

// Keep an ordered reference to each saved block. Send only controls that
// actually changed, never a second copy of images or generated QR content.
export function blockEdits(schema,design,changes,resets={},branch={}){
    const result={};
    for(const [paper,blocks] of Object.entries(changes)){
        const base=schema.layoutFor(design,paper).blocks;
        const previous=new Map(base.map(b=>[b.id,b]));
        result[paper]=blocks.map(block=>{
            const {id,type,field}=block;
            const edit={id,type,...(type==='field'?{field}:{})};
            let before=previous.get(id);
            if(resets[paper] && before && schema.required.includes(type)){
                edit.reset=true;
                before=schema.resetBlock(before,branch);
            }
            for(const key of schema.blockProperties(type)){
                if(block[key]!==before?.[key])edit[key]=block[key]??null;
            }
            if(type==='qr' && edit.text!==undefined){
                edit.qrContent=edit.text;
                edit.contentLength=edit.text.length;
                delete edit.text;
            }
            return edit;
        });
    }
    return result;
}

const names={store:'Store details',transaction:'Receipt details',items:'Items',totals:'Totals',
    logo:'Store logo',text:'Text',qr:'QR code',image:'Image',barcode:'Receipt barcode',
    divider:'Divider',signature:'Authorised signatory'};

export function mountBlocks(host,{on,t,previewReceiptQr,update}){
    host.innerHTML=`
        <summary></summary>
        <fieldset>
            <div class="rb-tools"><select id="rb-insert"></select><button id="rb-add"></button></div>
            <label><span></span><select id="rb-list"></select></label>
            <div class="rb-tools"><button id="rb-up"></button><button id="rb-down"></button></div>
            <button id="rb-media" aria-haspopup="dialog" hidden></button>
            <div class="rb-fields"></div>
            <button id="rb-remove"></button>
            <small aria-live="polite"></small>
        </fieldset>`;
    const get=s=>host.querySelector(s);
    const insert=get('#rb-insert'),add=get('#rb-add'),list=get('#rb-list'),fields=get('.rb-fields');
    const up=get('#rb-up'),down=get('#rb-down'),remove=get('#rb-remove'),hint=get('small');
    const title=t('lang_rd_your_layout','Your layout');
    const insertTitle=t('lang_rd_add_a_block','Add a block');
    insert.setAttribute('aria-label',insertTitle);
    add.textContent=t('lang_add_title','Add');
    list.previousElementSibling.textContent=title;
    up.textContent=t('lang_rd_move_up','Move up');
    down.textContent=t('lang_rd_move_down','Move down');
    remove.textContent=t('lang_rd_remove_block','Remove block');
    let engine,branch,paper,blocks,visible,selected;
    const editMedia=get('#rb-media');
    const media=mountMedia(host.closest('dialog'),{on,t,previewReceiptQr,apply(block){
        const found=blocks.some(b=>b.id===block.id);
        const next=found?blocks.map(b=>b.id===block.id?block:b):[...blocks,block];
        update(next,block.id);
        list.focus();
    }});
    const active=()=>blocks.find(b=>b.id===selected);
    const label=b=>engine.label(b.type==='field'?engine.contract.fields[b.field]:names[b.type]);
    function describe(b,index){
        const detail=b.type==='text' && engine.displayText(b.text).trim().replace(/\s+/g,' ').slice(0,42);
        return [index+1,label(b),detail].filter(Boolean).join(' · ');
    }
    function control(key,text,el){
        const wrapper=document.createElement('label');
        const caption=document.createElement('span');
        caption.textContent=text;
        el.dataset.property=key;
        el.id='rb-'+key;
        wrapper.append(caption,el);
        fields.append(wrapper);
    }
    function select(key,text,options,current){
        const el=document.createElement('select');
        for(const [value,name] of options)el.add(new Option(name,String(value)));
        if(![...el.options].some(o=>o.value===String(current)))el.add(new Option(String(current)));
        el.value=String(current);
        control(key,text,el);
    }
    function toggle(key,text,value){
        const el=document.createElement('input');
        el.type='checkbox';
        el.checked=value;
        control(key,text,el);
    }
    function editText(key,text,value,limit){
        const el=document.createElement(['text','addressText'].includes(key)?'textarea':'input');
        el.maxLength=limit;
        el.dir='auto';
        el.value=engine.displayText(value);
        control(key,text,el);
    }
    function canMove(offset){
        const b=active();
        const target=visible[visible.indexOf(b)+offset];
        return !!target && !((b.type==='items' && target.type==='totals') ||
            (b.type==='totals' && target.type==='items'));
    }
    function show(){
        const b=active();
        const schema=engine.contract;
        list.value=selected;
        up.disabled=!canMove(-1);
        down.disabled=!canMove(1);
        remove.disabled=schema.required.includes(b.type);
        hint.textContent=blocks.length>=40?t('lang_rd_each_design_can_contain_up_to_40_blocks_','Each design can contain up to 40 blocks.'):
            ['items','totals'].includes(b.type)?t('lang_rd_keep_totals_below_the_items_','Keep totals below the items.'):
            remove.disabled?t('lang_rd_required','Required'):'';
        fields.replaceChildren();
        editMedia.hidden=!['qr','image'].includes(b.type);
        editMedia.textContent=t('lang_action_edit','Edit')+' · '+label(b);
        if(b.type==='text')editText('text',t('lang_rd_text_to_print','Text to print'),b.text,1000);
        function help(text){
            const note=document.createElement('small');
            note.textContent=text;
            fields.append(note);
        }
        const fallback=t('lang_rd_use_default','Use default');
        if(b.type==='store'){
            help(t('lang_rd_store_override_help','Receipt only. Leave custom text blank to use branch details. Untick a line to hide it.'));
            for(const [key,title,limit] of [
                ['Name',t('lang_shop_name','Shop name'),200],
                ['Address',t('lang_address_title','Address'),1000],
                ['Phone',t('lang_phone_title','Phone'),100],
                ['Email',t('lang_email_title','Email'),200],
                ['Registration',schema.taxRegistrationLabel(branch),100]
            ]){
                const prop=key.toLowerCase()+'Text';
                toggle('show'+key,t('lang_show','Show')+' · '+title,b['show'+key]!==false);
                editText(prop,title,b[prop],limit);
            }
            if(schema.fieldAvailable('fssai',branch)){
                toggle('fssaiInHeader',t('lang_rd_fssai_header','Show FSSAI below GSTIN'),!!b.fssaiInHeader);
                editText('fssaiText',t('lang_fssai_number','FSSAI licence number'),b.fssaiText,100);
            }
        }
        if(b.type==='transaction'){
            if(!schema.formats[paper].height)toggle('showTitle',t('lang_rd_show_title','Show invoice / receipt title'),b.showTitle!==false);
            editText('labelText',t('lang_rd_left_label','Custom left label'),b.labelText,40);
            help(t('lang_rd_label_help','Custom text replaces the receipt title. Clear to use the default.'));
            select('dateFormat',t('lang_rd_date_format','Date format'),[
                ['auto',fallback],['dmy','DD/MM/YYYY'],['dmy-short','DD/MM/YY'],['mdy','MM/DD/YYYY'],['ymd','YYYY-MM-DD']
            ],b.dateFormat||'auto');
            select('timeFormat',t('lang_rd_time_format','Time format'),[
                ['auto',fallback],['12h','07:05 PM'],['24h','19:05'],['none',t('lang_none','None')]
            ],b.timeFormat||'auto');
        }
        if(b.type==='items'){
            if(schema.fieldAvailable('hsn',branch))toggle('hsn',t('lang_rd_show_hsn_sac_codes','Show HSN / SAC codes'),!!b.hsn);
            editText('rowNumberLabel',engine.label('Row number label'),b.rowNumberLabel??'S.No',12);
            editText('heading',t('lang_rd_item_column_heading','Item column heading'),b.heading,40);
            toggle('showRowNumbers',t('lang_rd_show_item_row_numbers','Show item row numbers'),!!b.showRowNumbers);
            toggle('showUnit',engine.label('Unit'),!!b.showUnit);
            if(!schema.formats[paper].height){
                const group=document.createElement('fieldset');
                group.id='rb-itemLayout';
                const legend=document.createElement('legend');
                legend.textContent=t('lang_rd_item_layout','Item layout');
                group.append(legend);
                for(const [value,text] of [
                    ['columns',t('lang_rd_fixed_columns','Fixed columns - item, rate, quantity, amount')],
                    ['compact',t('lang_rd_items_compact','Compact - item × quantity and amount')],
                    ['detailed',t('lang_rd_items_detailed','Detailed - quantity and unit price below')]
                ]){
                    const option=document.createElement('label'),input=document.createElement('input');
                    input.type='radio';
                    input.name='receipt-item-layout';
                    input.dataset.property='itemLayout';
                    input.value=value;
                    input.checked=value===(b.itemLayout||'detailed');
                    option.append(input,text);
                    group.append(option);
                }
                fields.append(group);
            }
        }
        if(b.type==='totals')select('taxDisplay',t('lang_tax_detail','Tax Details'),[
            ['breakdown',t('lang_tax_detail','Tax Details')],['total',t('lang_total_tax','Total Tax')],
            ['hidden',t('lang_hidden','Hidden')+' · '+t('lang_subtotal','Subtotal')+' + '+t('lang_tax','Tax')]
        ],b.taxDisplay||'breakdown');
        if(b.type==='totals')toggle('showPaymentMethod',t('lang_rd_show_payment_method','Show payment method'),b.showPaymentMethod!==false);
        if(b.type==='field')select('width',t('lang_rd_field_width','Field width'),[
            [100,t('lang_rd_full_width','Full width')],[50,t('lang_rd_half_width','Half width')]
        ],b.width??100);
        if(b.type==='divider' || (b.type==='items' && b.itemLayout==='columns' && !schema.formats[paper].height)){
            if(b.type==='items')select('nameMaxChars',t('lang_rd_max_name_chars','Maximum item name characters'),
                Array.from({length:73},(_,i)=>[i+8,i+8]),b.nameMaxChars??24);
            select('lineStyle',t('lang_rd_line_style','Line style'),[
                ['solid',t('lang_rd_solid','Solid')],['dashed',t('lang_rd_dashed','Dashed')],['dotted',t('lang_rd_dotted','Dotted')]
            ],b.lineStyle||(b.type==='divider'?'dashed':'dotted'));
        }
        if(b.type==='divider')select('thickness',t('lang_rd_line_thickness','Line thickness'),
            [1,2,3,4].map(n=>[n,n+' px']),b.thickness??1);
        if(['divider','image','qr','signature'].includes(b.type)){
            const widths=Array.from({length:86},(_,i)=>[i+15,(i+15)+'%']);
            select('width',t('lang_rd_width_of_printable_area_','Width (% of printable area)'),widths,
                b.width??(b.type==='divider'?100:b.type==='qr'?45:60));
        }
        if(schema.blockProperties(b.type).includes('align'))select('align',t('lang_rd_alignment','Alignment'),[
            ['left',t('lang_left','Left')],['center',t('lang_center','Center')],['right',t('lang_right','Right')]
        ],b.align||'left');
        if(schema.textTypes.includes(b.type)){
            const sizes=Array.from({length:25},(_,i)=>[i+8,(i+8)+' px']);
            select('fontSize',t('lang_rd_block_text_size','Block text size'),[
                ['',t('lang_rd_use_default','Use default')],...sizes
            ],b.fontSize??'');
            toggle('bold',t('lang_rd_bold_text','Bold text'),!!b.bold);
        }
    }
    function render(context){
        const changed=branch!==context.branch || paper!==context.paper;
        if(!changed && blocks===context.blocks && !context.restore)return;
        ({engine,branch,paper,blocks}=context);
        const schema=engine.contract;
        if(changed){
            insert.replaceChildren();
            for(const type of schema.insertable){
                if(type==='field')continue;
                insert.add(new Option(label({type}),type));
            }
            const group=document.createElement('optgroup');
            group.label=t('lang_rd_sale_fields','Sale fields');
            for(const [field,name] of Object.entries(schema.fields)){
                if(schema.fieldAvailable(field,branch))group.append(new Option(engine.label(name),'field:'+field));
            }
            insert.append(group);
        }
        visible=blocks.filter(b=>b.type!=='field'||schema.fieldAvailable(b.field,branch));
        const id=context.restore || (changed?null:selected);
        selected=visible.find(b=>b.id===id)?.id || visible[0].id;
        get('summary').textContent=title+' · '+visible.length;
        insert.disabled=add.disabled=blocks.length>=40;
        list.replaceChildren(...visible.map((b,i)=>new Option(describe(b,i),b.id)));
        show();
    }
    function move(by){
        if(!canMove(by))return;
        const b=active(),other=visible[visible.indexOf(b)+by];
        const next=blocks.map(item=>item===b?other:item===other?b:item);
        update(next,selected);
        const target=by<0?up:down;
        (target.disabled?list:target).focus();
        list.scrollIntoView({block:'nearest'});
        hint.textContent=list.selectedOptions[0].text;
    }
    on(host,'toggle',()=>{
        if(host.open)get('summary').scrollIntoView({block:'start'});
    });
    on(up,'click',()=>move(-1));
    on(down,'click',()=>move(1));
    on(list,'change',()=>{selected=list.value;show();});
    on(editMedia,'click',()=>media.open(engine,active()));
    on(add,'click',()=>{
        const [type,field]=insert.value.split(':');
        if(type==='qr'||type==='image'){
            media.open(engine,engine.block(type,{align:'center',width:engine.contract.formats[paper].height?25:60}));
            return;
        }
        const block=engine.block(type,field?{field}:type==='text'?{text:''}:{});
        update([...blocks,block],block.id);
        (get('#rb-text')||list).focus();
    });
    on(remove,'click',()=>{
        if(remove.disabled)return;
        const index=visible.indexOf(active());
        const neighbor=visible[index+1]||visible[index-1];
        update(blocks.filter(b=>b.id!==selected),neighbor.id);
        list.focus();
    });
    on(fields,'input',event=>{
        const el=event.target,key=el.dataset.property;
        if(!key)return;
        const value=el.type==='checkbox'?el.checked:['width','thickness','fontSize','nameMaxChars'].includes(key)?
            (el.value===''?null:Number(el.value)):el.value;
        const b={...active(),[key]:value};
        const next=blocks.map(item=>item.id===selected?b:item);
        // Keep the live input mounted through typing and IME composition.
        blocks=next;
        visible[list.selectedIndex]=b;
        if(key==='text')list.selectedOptions[0].text=describe(b,list.selectedIndex);
        update(next);
        if(key==='itemLayout'){show();get('#rb-itemLayout input:checked').focus();}
    });
    function focusBlock(id=selected){
        if(!visible?.some(b=>b.id===id) || get('fieldset').disabled)return;
        selected=id;
        host.open=true;
        show();
        list.focus({preventScroll:true});
        list.scrollIntoView({block:'center'});
    }
    return {render,select:focusBlock,get pending(){return media.pending;},get selected(){return selected;},lock(value){get('fieldset').disabled=value;},clear(){
        engine=branch=paper=blocks=visible=selected=null;
        host.open=false;
        fields.replaceChildren();
        list.replaceChildren();
        insert.replaceChildren();
    }};
}
