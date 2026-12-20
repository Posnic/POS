import { mountView } from './receipt-view.mjs';
import { mountSample } from './receipt-sample.mjs';
import { mountQuotes, quoteDraft, quotePolicy } from './receipt-quotes.mjs';
import { mountBlocks, blockEdits } from './receipt-blocks.mjs';

// Layout drafts stay in memory until an explicit save on the active branch.
export function mountEditor(root,lookup,{renderer,receiptFrame,receiptDesign,previewReceiptQr,on,t,currency}){
    const button=document.createElement('button');
    button.id='edit-receipts';
    button.type='button';
    button.textContent=t('lang_receipt_design','Receipt Design');
    button.setAttribute('aria-haspopup','dialog');
    lookup.append(button);
    const dialog=document.createElement('dialog');
    dialog.id='receipt-editor';
    dialog.setAttribute('aria-labelledby','re-title');
    dialog.innerHTML=`
        <div class="re-bar"><div><h2 id="re-title"></h2><strong dir="auto"></strong></div><div class="re-actions"><button id="re-expand" aria-controls="re-content" hidden></button><button id="re-close"></button></div></div>
        <div class="re-body" id="re-content" hidden>
            <div class="re-options">
                <label><span></span><select id="re-paper"></select></label>
                <div class="re-choice"><small></small><button id="re-default"></button></div>
                <label><span></span><select id="re-size"></select></label>
                <label><span></span><input id="re-heading" maxlength="60" dir="auto" autocomplete="off"></label>
                <div class="re-choice"><button id="re-print" aria-haspopup="dialog"></button><button id="re-reset" aria-haspopup="dialog"></button></div>
                <div id="re-behaviour" hidden>
                    <label><span></span><input type="checkbox" id="re-auto" aria-describedby="re-auto-help"></label>
                    <small id="re-auto-help"></small>
                </div>
                <div id="re-licence" hidden>
                    <label><span></span><input id="re-food" maxlength="20" autocomplete="off" inputmode="numeric" dir="ltr" aria-describedby="re-food-help"></label>
                    <small id="re-food-help"></small>
                </div>
                <details id="re-brand">
                    <summary></summary>
                    <label><span></span><input type="checkbox" id="re-brand-show"></label>
                    <label><span></span><textarea id="re-brand-text" dir="auto" maxlength="200"></textarea></label>
                </details>
                <details id="re-quotes"></details>
                <details id="re-blocks"></details>
            </div>
            <div class="re-preview"><div><div class="re-scale"><b></b><select id="re-zoom"></select></div><button id="re-pick" type="button" aria-controls="re-blocks"></button><small id="re-tax"></small>
                <label><span>IGST 5%</span><input type="checkbox" id="re-interstate"></label></div><div class="re-page"></div></div>
        </div>
        <div role="status" aria-live="polite"></div>
        <footer><button id="re-undo"></button><button id="re-refresh"></button><button id="re-save" class="primary"></button></footer>
        <dialog aria-labelledby="re-question"><h2 id="re-question"></h2><footer><button autofocus></button><button id="re-discard"></button></footer></dialog>
        <dialog id="re-remove-licence" aria-labelledby="re-remove-title" aria-describedby="re-remove-help">
            <h2 id="re-remove-title"></h2><p id="re-remove-help"></p>
            <footer><button autofocus id="re-cancel-remove"></button><button id="re-confirm-remove"></button></footer>
        </dialog>
        <dialog id="re-reset-confirm" aria-labelledby="re-reset-title">
            <h2 id="re-reset-title"></h2><p></p><footer><button autofocus id="re-keep"></button><button id="re-apply-reset"></button></footer>
        </dialog>`;
    root.append(dialog);
    const get=s=>dialog.querySelector(s);
    const paper=get('#re-paper'),size=get('#re-size'),heading=get('input'),primary=get('#re-default');
    const body=get('.re-body'),page=get('.re-page'),status=get(':scope > [role=status]'),confirmation=get('dialog');
    const close=get('#re-close'),undo=get('#re-undo'),reload=get('#re-refresh'),save=get('#re-save');
    get('h2').textContent=button.textContent;
    close.textContent=t('lang_close','Close');
    paper.previousElementSibling.textContent=t('lang_rd_edit_paper_format','Edit paper format');
    size.previousElementSibling.textContent=t('lang_rd_default_text_size','Default text size');
    heading.previousElementSibling.textContent=t('lang_document_title','Document title');
    const food=get('#re-food');
    food.previousElementSibling.textContent=t('lang_rd_branch_fssai','Branch FSSAI licence number');
    food.placeholder=t('lang_14_digits','14 digits');
    const removeLicence=get('#re-remove-licence');
    get('#re-remove-title').textContent=t('lang_rd_remove_licence','Remove the branch FSSAI number?');
    get('#re-remove-help').textContent=t('lang_rd_remove_help','This saves the draft and hides FSSAI on all retail receipts at this branch, including reprints. You cannot enter a new number here after removal.');
    get('#re-cancel-remove').textContent=t('lang_cancel','Cancel');
    get('#re-confirm-remove').textContent=t('lang_rd_remove_save','Remove and save');
    const invalidLicence=()=>draft.foodLicence!==original.foodLicence &&
        (draft.foodLicence.length>20 || /[<>\r\n]/.test(draft.foodLicence));
    const auto=get('#re-auto');
    auto.previousElementSibling.textContent=t('lang_autoprintaftersale_title','Auto Print');
    get('#re-auto-help').textContent=t('lang_rd_auto_print_branch','Print a receipt after each sale at this branch. Uses the default paper and each till’s printer settings.');
    const sample=t('lang_rd_sample_sale','Sample sale');
    get('b').textContent=sample;
    const brand=get('#re-brand-show'),footer=get('#re-brand-text'),interstate=get('#re-interstate');
    get('#re-brand summary').textContent=t('lang_branding','Branding')+' · '+t('lang_fg_all','All')+' · '+t('lang_print_paper_size','Paper size');
    brand.previousElementSibling.textContent=t('lang_show','Show');
    footer.previousElementSibling.textContent=t('lang_footer_content','Footer content');
    footer.placeholder='Made with Posnic · posnic.com';
    get('#re-tax').textContent=t('lang_rd_sample_tax_help','Example tax: 5%. Actual receipts use saved sale taxes.');
    undo.textContent=t('lang_rd_undo','Undo');
    reload.textContent=t('lang_reload','Reload');
    save.textContent=t('lang_rd_save_designs','Save designs');
    get('#re-question').textContent=t('lang_discard_unsaved_changes','Discard unsaved changes?');
    confirmation.querySelector('button').textContent=t('lang_cancel','Cancel');
    get('#re-discard').textContent=t('lang_discard','Discard');
    let engine,source,design,original,draft,history=[],saving=false,stale=false,version=0,afterDiscard;
    const failure=err=>[401,403].includes(err.status)
        ?t('lang_you_do_not_have_permission_for_that','You do not have permission for that.')
        :t('lang_refresh_failed_try_again','Refresh failed. Try again.');
    const print=get('#re-print'),reset=get('#re-reset'),confirmReset=get('#re-reset-confirm');
    const output=mountSample(dialog,{on,t,receiptDesign});
    let preview,previewTimer,editing;
    print.textContent=t('lang_rd_print_sample','Print sample');
    reset.textContent=get('#re-apply-reset').textContent=t('lang_rd_reset_template','Reset template');
    get('#re-keep').textContent=t('lang_cancel','Cancel');
    confirmReset.querySelector('p').textContent=t('lang_rd_reset_confirm','Reset this format to the standard template? Other formats and branch details are kept. Save designs to apply.');
    const quotes=mountQuotes(get('#re-quotes'),{on,t,update:quote=>change({quote})});
    const quoteChanged=()=>Object.keys(original.quote).some(key=>draft.quote[key]!==original.quote[key]);
    const blocks=mountBlocks(get('#re-blocks'),{on,t,previewReceiptQr,update(next,restore){
        const edits={...draft.blocks};
        const base=engine.contract.layoutFor(design,paper.value).blocks;
        const same=base.length===next.length && base.every((item,i)=>item.id===next[i].id &&
            engine.contract.blockProperties(item.type).every(key=>(item[key]??null)===(next[i][key]??null)));
        if(same)delete edits[paper.value];
        else edits[paper.value]=next;
        change({blocks:edits},restore);
    }});
    const dirty=()=>!!draft && (draft.autoPrint!==original.autoPrint || draft.foodLicence!==original.foodLicence || designChanged());
    const designChanged=()=>quoteChanged() || draft.showBranding!==original.showBranding || draft.brandingText!==original.brandingText || draft.paper!==original.paper || draft.heading!==original.heading ||
        Object.keys(draft.blocks).length>0 || Object.keys(draft.sizes).some(id=>draft.sizes[id]!==original.sizes[id]);
    const format=()=>engine.contract.formats[paper.value];
    const picker=get('#re-pick');
    picker.textContent=t('lang_rd_pick_block','Select a block');
    on(picker,'click',()=>blocks.select());
    const view=mountView(dialog,{on,t,receiptFrame,sample,select:blocks.select});
    function controls(){
        for(const field of [close,paper,size,heading,auto,food,brand,interstate])field.disabled=saving;
        picker.disabled=reset.disabled=saving;
        print.disabled=saving || stale || invalidLicence() || quotes.invalid || !preview;
        footer.disabled=saving || !draft.showBranding;
        blocks.lock(saving);
        quotes.lock(saving);
        primary.disabled=saving || draft.paper===paper.value;
        undo.disabled=saving || !history.length;
        save.disabled=saving || invalidLicence() || quotes.invalid || stale || !dirty() || !page.firstElementChild;
        reload.hidden=!stale;
        reload.disabled=saving;
    }
    function draw(restore,typing=false){
        const active=paper.value;
        const layout=engine.contract.layoutFor(design,active);
        const fontSize=draft.sizes[active];
        const current=draft.blocks[active]||layout.blocks;
        blocks.render({engine,branch:source.presentation,paper:active,blocks:current,restore});
        const layouts={...design.layouts,[active]:{...layout,fontSize,blocks:current}};
        const quoteFooter=quotePolicy(draft.quote);
        quotes.render(draft.quote,quoteFooter);
        const receipt={...design,layouts,quoteFooter,showBranding:draft.showBranding,brandingText:draft.brandingText,defaultFormat:draft.paper,customHeading:draft.heading.trim()};
        auto.checked=draft.autoPrint;
        if(food.value!==(draft.foodLicence??''))food.value=draft.foodLicence??'';
        if(draft.foodLicence!==undefined){
            food.setAttribute('aria-invalid',String(invalidLicence()));
            get('#re-food-help').textContent=invalidLicence()
                ? t('lang_rd_food_invalid','Use up to 20 characters without angle brackets.')
                : draft.foodLicence.trim()
                ? t('lang_rd_branch_fssai_help','Applies to all papers at this branch. A number entered in Store details takes priority on that paper.')
                : t('lang_rd_branch_fssai_remove','Saving an empty number removes the branch licence and hides FSSAI controls and receipt text for this retail branch.');
        }
        brand.checked=draft.showBranding;
        if(footer.value!==draft.brandingText)footer.value=draft.brandingText;
        if(heading.value!==draft.heading)heading.value=draft.heading;
        if(![...size.options].some(o=>Number(o.value)===fontSize))size.add(new Option(fontSize+' px',fontSize));
        size.value=String(fontSize);
        primary.textContent=draft.paper===active?t('lang_default','Default'):t('lang_rd_set_as_default','Set as default');
        get('small').textContent=t('lang_rd_default_receipt_format','Default receipt format')+' · '+engine.label(engine.contract.formats[draft.paper].name);
        if(!stale)status.textContent=dirty()?t('lang_rd_unsaved_changes','Unsaved changes'):t('lang_rd_editing_a_design_does_not_change_the_default_','Editing a design does not change the default.');
        const totals=current.find(b=>b.type==='totals');
        interstate.parentElement.hidden=get('#re-tax').hidden || !engine.sampleIndianGst(source.presentation) ||
            ['hidden','total'].includes(totals?.taxDisplay);
        const presentation=draft.foodLicence===undefined?source.presentation:
            {...source.presentation,branch_fssai_number:draft.foodLicence.trim()};
        preview={...engine.sampleReceipt(presentation,receipt,active,interstate.checked,source.sampleQuoteQr),currency_type:currency};
        // Keep the last preview while typing instead of navigating a sandboxed
        // frame per keystroke. Other actions use the latest draft immediately.
        clearTimeout(previewTimer);
        const paint=()=>{
            const html=engine.render(preview,active,false);
            const columns=!format().height && current.find(b=>b.type==='items' && b.itemLayout==='columns');
            view.show(html,format(),()=>engine.layoutCss(active,fontSize,columns));
            page.removeAttribute('aria-busy');
        };
        if(typing && page.firstElementChild){
            page.setAttribute('aria-busy','true');
            previewTimer=setTimeout(paint,120);
        }else paint();
        controls();
    }
    function start(result,selected){
        source=result;
        design=result.presentation.receipt_designs || engine.defaults(result.presentation);
        get('strong').textContent=result.presentation.branch_name;
        const sizes={};
        paper.replaceChildren();
        size.replaceChildren();
        for(let n=8;n<=18;n++)size.add(new Option(n+' px',n));
        for(const [id,item] of Object.entries(engine.contract.formats)){
            sizes[id]=Number(engine.contract.layoutFor(design,id).fontSize);
            paper.add(new Option(engine.label(item.name),id));
        }
        paper.value=selected || design.defaultFormat;
        get('#re-tax').hidden=!engine.sampleTaxEnabled(result.presentation);
        get('#re-behaviour').hidden=typeof result.autoPrint!=='boolean';
        const eligible=result.canEditFoodLicence===true && engine.contract.fieldAvailable('fssai',result.presentation);
        get('#re-licence').hidden=!eligible;
        draft=original={foodLicence:eligible?String(result.presentation.branch_fssai_number||''):undefined,autoPrint:result.autoPrint,resets:{},quote:quoteDraft(design.quoteFooter,engine.displayText),showBranding:design.showBranding!==false,brandingText:engine.displayText(design.brandingText),paper:design.defaultFormat,heading:engine.displayText(design.customHeading),sizes,blocks:{}};
        history=[];
        editing=null;
        stale=false;
        body.hidden=undo.hidden=save.hidden=false;
        draw();
        get('#re-expand').hidden=false;
    }
    function clear(){
        version++;
        clearTimeout(previewTimer);
        page.removeAttribute('aria-busy');
        view.clear();
        get('#re-expand').hidden=true;
        blocks.clear();
        quotes.clear();
        body.hidden=undo.hidden=save.hidden=reload.hidden=true;
        get('#re-brand').open=auto.checked=brand.checked=interstate.checked=false;
        get('#re-licence').hidden=true;
        food.value=footer.value=heading.value=get('strong').textContent='';
        source=design=draft=original=preview=null;
        history=[];
        editing=null;
    }
    async function load(){
        clear();
        const request=version;
        status.textContent=t('lang_loading_3','Loading…');
        try{
            const [loaded,result]=await Promise.all([renderer(),receiptDesign()]);
            if(request!==version || !dialog.open)return;
            engine=loaded;
            start(result);
            paper.focus();
        }catch(err){
            if(request!==version || !dialog.open)return;
            clear();
            status.textContent=failure(err);
            reload.hidden=false;
            reload.focus();
        }
    }
    function change(next,restore){
        if(saving)return;
        const field=!restore && dialog.querySelector('textarea:focus,input[type=text]:focus,input:not([type]):focus');
        // Browser paste and IME may emit several events for one edit. Keep
        // one undo point until focus leaves the field or another action runs.
        if(!field || editing!==field){
            history.push({active:paper.value,draft,selected:blocks.selected});
            if(history.length>80)history.shift();
        }
        editing=field;
        draft={...draft,...next};
        draw(restore,!!field);
    }
    function leave(action){
        if(saving)return;
        if(!dirty())return action();
        afterDiscard=action;
        confirmation.showModal();
    }
    on(button,'click',()=>{dialog.showModal();load();});
    on(dialog,'focusout',()=>{editing=null;});
    on(paper,'change',()=>{editing=null;draw();});
    on(size,'change',()=>change({sizes:{...draft.sizes,[paper.value]:Number(size.value)}}));
    on(print,'click',()=>{
        if(print.disabled)return;
        try{
            const active=paper.value;
            const checked=engine.contract.normalize(preview.receipt_designs).layouts[active];
            const receipt={...preview.receipt_designs,layouts:{...preview.receipt_designs.layouts,[active]:checked}};
            const html=engine.renderSample({...preview,receipt_designs:receipt},active);
            output.open({paper:active,revision:source.revision,engine,html});
        }catch{
            status.textContent=t('lang_document_prepare_failed','Could not prepare the document. Check print settings and try again.');
        }
    });
    on(reset,'click',()=>{
        get('#re-reset-title').textContent=reset.textContent+' · '+engine.label(format().name);
        confirmReset.showModal();
    });
    on(get('#re-keep'),'click',()=>confirmReset.close());
    on(get('#re-apply-reset'),'click',()=>{
        const active=paper.value;
        const layout=engine.resetLayout(active,engine.contract.layoutFor(design,active),source.presentation);
        confirmReset.close();
        change({resets:{...draft.resets,[active]:true},sizes:{...draft.sizes,[active]:layout.fontSize},
            blocks:{...draft.blocks,[active]:layout.blocks}},layout.blocks[0].id);
        reset.focus();
    });
    on(primary,'click',()=>change({paper:paper.value}));
    on(interstate,'change',()=>draw());
    on(food,'input',()=>change({foodLicence:food.value}));
    on(auto,'change',()=>change({autoPrint:auto.checked}));
    on(brand,'change',()=>change({showBranding:brand.checked}));
    on(footer,'input',()=>change({brandingText:footer.value}));
    on(heading,'input',()=>change({heading:heading.value}));
    on(undo,'click',()=>{
        editing=null;
        const previous=history.pop();
        draft=previous.draft;
        paper.value=previous.active;
        draw(previous.selected);
        if(undo.disabled)paper.focus();
    });
    on(save,'click',()=>{
        if(draft.foodLicence!==undefined && !draft.foodLicence.trim())removeLicence.showModal();
        else persist();
    });
    on(get('#re-cancel-remove'),'click',()=>removeLicence.close());
    on(get('#re-confirm-remove'),'click',()=>{
        removeLicence.close();
        persist();
    });
    async function persist(){
        if(saving || quotes.invalid || invalidLicence() || !dirty() || stale)return;
        saving=true;
        controls();
        status.textContent=t('lang_rd_saving_designs_','Saving designs…');
        try{
            const options={
                autoPrint:draft.autoPrint===original.autoPrint?undefined:draft.autoPrint,
                foodLicence:draft.foodLicence===original.foodLicence?undefined:draft.foodLicence
            };
            const result=await receiptDesign(!designChanged()
                ? {revision:source.revision,...(options.foodLicence===undefined?{autoPrintOnly:true}:{optionsOnly:true}),...options}
                : {...draft,...options,quote:undefined,resets:undefined,
                quoteFooter:quoteChanged()?quotePolicy(draft.quote):undefined,
                showBranding:draft.showBranding===original.showBranding?undefined:draft.showBranding,
                brandingText:draft.brandingText===original.brandingText?undefined:draft.brandingText,
                blocks:blockEdits(engine.contract,design,draft.blocks,draft.resets,source.presentation),revision:source.revision,
                ...(!source.presentation.receipt_designs?{initial:design}:{})});
            if(!dialog.open)return;
            start(result,paper.value);
            status.textContent=t('lang_rd_all_designs_saved','All designs saved');
        }catch(err){
            stale=err.status!==400;
            status.textContent=[401,403].includes(err.status)?failure(err):
                err.status===409?t('lang_invoice_edit_conflict','This draft changed. Copy any edits you need, then discard changes to reload.'):
                stale?t('lang_connection_interrupted_refresh_to_check_th','Connection interrupted. Refresh to check the operation before retrying.'):
                    t('lang_rd_could_not_save_designs_your_changes_are_still_here_','Could not save designs. Your changes are still here.');
        }finally{
            saving=false;
            controls();
            (stale?reload:paper).focus();
        }
    }
    on(reload,'click',()=>leave(load));
    on(close,'click',()=>leave(()=>dialog.close()));
    on(dialog,'cancel',event=>{
        if(event.target!==dialog)return;
        event.preventDefault();
        if(!view.exit())leave(()=>dialog.close());
    });
    on(confirmation.querySelector('button'),'click',()=>confirmation.close());
    on(get('#re-discard'),'click',()=>{confirmation.close();afterDiscard();});
    on(dialog,'close',()=>{if(!dialog.open)clear();});
    return {button,get pending(){return saving || dirty() || blocks.pending || output.pending;}};
}
