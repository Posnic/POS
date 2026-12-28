import { mountPaymentCorrection } from './payment-correction.mjs';
import { mountReceiptAudit } from './receipt-audit.mjs';
import { mountCorrection } from './retail-correction.mjs';
import { mountReceiptPicker } from './receipt-picker.mjs';
import { zoomOptions } from './receipt-view.mjs';
import { mountEditor } from './receipt-editor.mjs';
import { mountShare } from './receipt-share.mjs';
import { mountOutput } from './receipt-output.mjs';

// Load the existing saved-sale renderer only when a cashier asks for a receipt.
async function renderer() {
    await Promise.all([
        import('./receipt-page-layout.js'),
        import('../static/script/js/core/print-settings.js'),
        import('./receipt-design.js'),import('./sale-payment-summary.js'),
        import('../static/script/js/jquery-barcode.min.js'),
        import('../static/script/js/core/receipt-design-labels.js')
    ]);
    await import('../static/script/js/core/receipt-designer.js');
    const client=window.PosnicPro;
    client.waitForPrintAssets??=async doc=>{
        let timer;
        try{
            const images=Array.from(doc.images).filter(image=>image.getAttribute('src')).map(image=>{
                image.loading='eager';
                return image.decode();
            });
            await Promise.race([
                Promise.all([doc.fonts.ready,...images]),
                new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Print assets timed out')),15000);})
            ]);
        }finally{clearTimeout(timer);}
    };
    client.escapeHtml=value=>{
        const span=document.createElement('span');
        span.textContent=value;
        return span.innerHTML.replaceAll('"','&quot;').replaceAll("'",'&#39;');
    };
    return client.receiptDesigner;
}

function receiptFrame(html,format,title){
    const frame=document.createElement('iframe');
    frame.title=title;
    frame.setAttribute('sandbox','');
    // The saved receipt language can differ from the current cashier's UI.
    const documentHtml=`<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; base-uri 'none'"><body dir="auto">`+html;
    // Match the file preview to the balanced PDF insets. Print heads need
    // their own edge allowance, so leave the original print HTML untouched.
    frame.srcdoc=documentHtml+'<style>body{box-sizing:border-box;max-width:100%;width:'+format.width+'mm;'+
        (format.height?'padding:12mm!important;':'')+'}'+
        '.rd-document[data-receipt-design="80"][data-roll-insets]{padding-inline:2mm!important;}</style>';
    return frame;
}

export function mountReceipt(root,{on,t,locale,currency,digits,lockedReceipt,correctPayment,correctBill,requestApproval,corrected,money,browseReceipts,readReceipt,denied,findReceipt,receiptShare,receiptDesign,previewReceiptQr,onBusy}) {
    const dialog=document.createElement('dialog');
    dialog.id='saved-receipt';
    dialog.setAttribute('aria-labelledby','receipt-heading');
    dialog.innerHTML='<h2 id="receipt-heading"></h2><button autofocus></button><label><span></span><select></select></label>'+
        '<select id="receipt-zoom"></select><div role="alert"></div><button class="retry" hidden></button><section></section>';
    root.append(dialog);
    const get=selector=>dialog.querySelector(selector);
    const paper=get('select'),message=get('[role=alert]'),retry=get('.retry'),preview=get('section');
    const title=t('lang_receipt_preview','Receipt preview');
    const links=document.createElement('div');
    links.className='receipt-exchanges';
    preview.before(links);
    function receiptLabel(element,label,value){
        element.textContent=label+' ';
        const number=document.createElement('bdi');
        number.dir='ltr';
        number.textContent='#'+value;
        element.append(number);
    }
    const unavailable=t('lang_receipt_exchange_missing','Linked receipt unavailable. Check again after sync.');
    let first,source;
    function openRelated(sale,from){
        if(get('button').disabled || !dialog.open)return;
        first??=selected;
        selected=sale;
        source=from;
        dialog.scrollTop=0;
        get('button').focus();
        load();
    }
    function related(exchanges){
        for(const item of exchanges?.links||[]){
            const button=document.createElement('button');
            button.type='button';
            button.dataset.kind=item.kind;
            const label=item.kind==='original'?t('lang_receipt_original','Original receipt'):
                t('lang_receipt_replacement','Replacement receipt');
            receiptLabel(button,label,item.number);
            button.onclick=()=>openRelated({_id:item.id,sale_number:item.number},selected);
            links.append(button);
        }
        if(exchanges?.incomplete){
            const notice=document.createElement('span');
            notice.textContent=unavailable;
            links.append(notice);
        }
    }
    get('h2').textContent=title;
    get('button').textContent=t('lang_close','Close');
    get('span').textContent=t('lang_print_paper_size','Paper size');
    retry.textContent=t('lang_retry','Retry');
    const zoom=get('#receipt-zoom');
    zoomOptions(zoom,t);
    function sizePage() {
        const frame=preview.firstElementChild;
        if (!frame || !preview.clientWidth)return;
        const width=Math.ceil(designer.contract.formats[paper.value].width*96/25.4);
        const scale=zoom.value==='fit'?Math.min(1,(preview.clientWidth-2)/width):Number(zoom.value);
        frame.style.width=width+'px';
        frame.style.height=Math.floor((preview.clientHeight-2)/scale)+'px';
        frame.style.zoom=String(scale);
    }
    const observer=new ResizeObserver(sizePage);
    on(zoom,'change',sizePage);
    let generation=0,selected,designer,data,presentation,designed;
    const read=id=>readReceipt(selected?.record || id);
    const output=mountOutput(dialog,{on,t,readReceipt:read,revoked:failed,refresh:()=>load(true),documentFor(result,current){
        if(result.pending || String(result.data.sales_id)!==String(current.number) ||
            !!result.data.receipt_designs!==designed || JSON.stringify(result.presentation)!==presentation)return false;
        const updated={...result.presentation,...result.data};
        if(!updated.receipt_designs)updated.receipt_designs=data.receipt_designs;
        if(!updated.currency_type)updated.currency_type=currency;
        return designer.render(updated,paper.value,false)===current.html;
    }});
    const share=receiptShare && mountShare(dialog,{on,t,client:receiptShare});
    const correction=correctBill && mountCorrection(root,dialog,{on,t,locale,money,correctBill,requestApproval,onBusy,
        async changed(sale,result){
            corrected(sale,result);
            refreshId=(first||sale)._id;
            await load();
            if(!dialog.open || !data)return;
            message.textContent=result.registerReview?t('lang_retail_drawer','Bill updated. Check the drawer entry before handling more cash.'):
                result.saved?t('lang_retail_updated','Bill updated'):t('lang_retail_check','Check this bill');
            get('button').focus();
        }});
    const paymentCorrection=correctPayment && mountPaymentCorrection(root,dialog,{on,t,locale,onBusy,save:correctPayment,
        async changed(sale,result){
            corrected(sale,result);
            refreshId=(first||sale)._id;
            if(result.saved && result.print)offerReceipt({...sale,print:true,duplicate:result.duplicate});
            await load();
            if(!dialog.open||!data)return;
            message.textContent=result.saved?t('lang_pc_payment_correction_saved_','Payment correction saved.'):
                t('lang_retail_check','Check this bill');
            get('button').focus();
        }});
    const audit=mountReceiptAudit(preview,{locale,t});
    let returnButton,returns,paymentButton,balance;
    function connectActions(refund,collection){
        returns=refund;
        balance=collection;
        const actions=document.createElement('div');
        actions.className='receipt-actions';
        preview.before(actions);
        if(paymentCorrection)actions.append(paymentCorrection.trigger);
        if(correction)actions.append(get('#correct-bill'));
        function add(id,label,workflow,trigger){
            const button=document.createElement('button');
            button.type='button';
            button.hidden=true;
            button.textContent=label;
            button.setAttribute('aria-haspopup','dialog');
            button.id=id;
            actions.append(button);
            on(button,'click',()=>{
                if(!data || !selected || button.hidden || trigger.disabled || workflow.dialog.open)return;
                const sale=selected;
                workflow.open(sale,async notice=>{
                    if(!dialog.open || selected!==sale)return;
                    refreshId=(first||sale)._id;
                    await load();
                    if(!dialog.open || selected!==sale)return;
                    if(notice)message.textContent=notice+(data?'':' · '+message.textContent);
                    if(data)get('button').focus();
                });
            });
            return button;
        }
        if(balance)paymentButton=add('pay-from-receipt',t('lang_settlement','Take payment'),balance,balance.button);
        if(returns)returnButton=add('return-from-receipt',t('lang_modern_return_items','Return items'),returns,returns.find);
    }
    function clear() {
        if(returnButton)returnButton.hidden=true;
        if(paymentButton)paymentButton.hidden=true;
        links.replaceChildren();
        get('h2').textContent=title;
        if(first && first._id!==selected?._id && selected){
            const back=document.createElement('button');
            back.type='button';
            receiptLabel(back,t('lang_receipt_back','Back to receipt'),first.sale_number);
            back.onclick=()=>openRelated(first,null);
            links.append(back);
        }
        audit();
        paymentCorrection?.offer(null,null);
        correction?.offer(null,null);
        share?.clear();
        output.clear();
        observer.disconnect();
        preview.replaceChildren();
        zoom.hidden=true;
        zoom.value='fit';
        paper.parentElement.hidden=true;
        paper.disabled=true;
        paper.replaceChildren();
        data=null;
        retry.hidden=true;
        message.textContent='';
    }
    function failed(error) {
        clear();
        if(selected?.record && [401,403].includes(error?.status)){
            dialog.close();
            denied?.(error);
            return;
        }
        if(selected?.record && [404,409].includes(error?.status)){
            message.textContent=t('lang_print_unavailable','Print unavailable');
            get('button').focus();
            return;
        }
        message.textContent=t('lang_could_not_load_this_sale_to_print_check_th','Could not load this sale to print. Check that you are still signed in, then try again.');
        retry.hidden=false;
        retry.focus();
    }
    function show(changed=false) {
        try {
            const html=designer.render(data,paper.value,false);
            const frame=receiptFrame(html,designer.contract.formats[paper.value],title+' #'+selected.sale_number);
            zoom.hidden=false;
            preview.replaceChildren(frame);
            output.offer({id:selected._id,number:selected.sale_number,html,total:data.items_total},changed===true);
            observer.observe(preview);
            sizePage();
        } catch { failed(); }
    }
    async function load(changed=false,found) {
        const version=++generation;
        clear();
        message.textContent=t('lang_loading_3','Loading…');
        try {
            const [engine,result]=await Promise.all([renderer(),found||read(selected._id)]);
            if(version!==generation || !dialog.open)return;
            if(String(result.data.sales_id)!==String(selected.sale_number))return failed();
            if(source && !result.exchanges?.links.some(link=>link.id===source._id && link.number===source.sale_number)){
                failed();
                message.textContent=unavailable;
                return;
            }
            if(result.pending){
                receiptLabel(get('h2'),t('lang_payment_details_2','Payment details'),selected.sale_number);
                message.textContent=result.pending.blocked?t('lang_credit_check_original_till','Check on the original till'):
                    result.pending.processing?t('lang_retry','Retry')+' · '+
                    new Date(Date.now()+result.pending.processing).toLocaleTimeString(locale):
                    t('lang_hold_register_check','Check the register entry.');
                if(result.pending.resume && paymentCorrection){
                    paymentCorrection.offer(selected,result.pending);
                    paymentCorrection.trigger.focus();
                }else{
                    retry.hidden=false;
                    retry.focus();
                }
                return;
            }
            // Sync can replace the sale while the picker remains open. Refresh
            // the whole filtered page and its paid summary after preview.
            if(listedRevision && (source || result.data.order_revision!==listedRevision))refreshId=(first||selected)._id;
            designer=engine;
            designed=!!result.data.receipt_designs;
            presentation=JSON.stringify(result.presentation);
            data={...result.presentation,...result.data};
            if(!data.receipt_designs)data.receipt_designs=designer.defaults(result.presentation,result.data.wording_snapshot);
            if(!data.currency_type)data.currency_type=currency;
            for(const [value,format] of Object.entries(designer.contract.formats)){
                // Keep the width with its unit when the label language differs
                // from the cashier's UI direction.
                paper.add(new Option('\u2068'+designer.label(format.name)+'\u2069',value));
            }
            paper.value=data.receipt_designs.defaultFormat;
            paper.parentElement.hidden=false;
            paper.disabled=false;
            message.textContent='';
            if(result.exchanges || first || selected.record)receiptLabel(get('h2'),title,selected.sale_number);
            if(first && result.exchanges?.links.some(link=>link.id===first._id))links.replaceChildren();
            related(result.exchanges);
            show(changed===true);
            if(data)audit(result.audit);
            if(data)paymentCorrection?.offer({_id:selected._id,sale_number:selected.sale_number},result.paymentReview);
            if(data)correction?.offer({_id:selected._id,sale_number:selected.sale_number},result.correction);
            if(data && paymentButton)paymentButton.hidden=!result.canReviewBalance || balance.button.disabled ||
                balance.dialog.open || !!returns?.dialog.open;
            if(data && returnButton)returnButton.hidden=returns.dialog.open || returns.find.disabled;
            if(data && result.share)share?.offer(selected,result.share);
        } catch(error) {
            if(version===generation && dialog.open)failed(error);
        }
    }
    on(paper,'change',show);
    let find,lookup,editor,picker,refreshId,listedRevision;
    if(findReceipt){
        find=document.createElement('button');
        find.id='find-receipt';
        find.type='button';
        find.textContent=t('lang_modern_receipts','Receipts');
        find.setAttribute('aria-haspopup','dialog');
        root.querySelector('.cart-heading').append(find);
        lookup=document.createElement('dialog');
        lookup.id='receipt-lookup';
        lookup.setAttribute('aria-labelledby','receipt-search-title');
        lookup.innerHTML='<form><h2 id="receipt-search-title"></h2><label for="receipt-query"></label>'+
            '<input id="receipt-query" aria-describedby="receipt-query-hint" dir="ltr" required maxlength="129" autocomplete="off" spellcheck="false">'+
            '<small id="receipt-query-hint"></small><div role="alert"></div>'+
            '<footer><button type="button"></button><button class="primary"></button></footer></form>';
        root.append(lookup);
        if(receiptDesign)editor=mountEditor(root,lookup,{renderer,receiptFrame,receiptDesign,previewReceiptQr,on,t,currency});
        const field=lookup.querySelector('input'),action=lookup.querySelector('.primary');
        picker=browseReceipts && mountReceiptPicker(root,lookup,{on,t,locale,digits,browseReceipts,
            open:(sale,revision)=>{selected=sale;listedRevision=revision;dialog.showModal();load();}});
        const browse=picker?.trigger;
        const error=lookup.querySelector('[role=alert]');
        const search=t('lang_modern_find_receipt','Find receipt');
        lookup.querySelector('h2').textContent=search;
        lookup.querySelector('label').textContent=t('lang_rd_receipt_number','Receipt number');
        lookup.querySelector('small').textContent=t('lang_modern_receipt_hint','Enter the full number printed on the receipt.');
        lookup.querySelector('button').textContent=t('lang_cancel','Cancel');
        let request=0;
        // Check only when Receipts opens. A lookup must not take ownership
        // of a register or trigger the Classic correction recovery read.
        const check=lockedReceipt && document.createElement('div');
        let refreshDrawer;
        if(check){
            check.id='receipt-drawer-check';
            check.hidden=true;
            check.innerHTML='<div role="status"></div><button type="button"></button>';
            lookup.append(check);
            const text=check.firstElementChild,button=check.lastElementChild;
            text.dir='auto';
            const instruction=t('lang_pc_drawer_review','Review the payment correction before closing the register.');
            const label=t('lang_cash_register','Cash Register');
            let current,version=0;
            refreshDrawer=async()=>{
                const token=++version;
                const restore=document.activeElement===button;
                current=null;
                check.setAttribute('aria-busy','true');
                button.disabled=true;
                try{
                    const result=await lockedReceipt();
                    if(!lookup.open||token!==version)return;
                    current=result.receipt;
                    if(!current&&!result.blocked){
                        if(restore&&document.activeElement===document.body)field.focus();
                        check.hidden=true;
                        return;
                    }
                    text.textContent=current?instruction:instruction+' '+t('lang_credit_check_original_till','Check on the original till');
                    if(current){
                        receiptLabel(button,t('lang_pc_review_correction','Review correction'),current.sale_number);
                        button.setAttribute('aria-haspopup','dialog');
                    }else button.textContent=t('lang_reload','Reload');
                }catch(err){
                    if(!lookup.open||token!==version)return;
                    if(err.status===403||err.status===404){
                        check.hidden=true;
                        return;
                    }
                    text.textContent=label+' · '+t('lang_about_unavailable','Unavailable');
                    button.textContent=t('lang_retry','Retry');
                }finally{
                    if(token===version)check.removeAttribute('aria-busy');
                }
                if(!current)button.removeAttribute('aria-haspopup');
                button.disabled=action.disabled;
                check.hidden=false;
                if(restore&&document.activeElement===document.body)button.focus();
            };
            on(button,'click',()=>{
                if(action.disabled||dialog.open)return;
                if(!current)return refreshDrawer();
                selected=current;
                dialog.showModal();
                load();
            });
            on(lookup,'close',()=>{
                ++version;
                current=null;
                check.hidden=true;
                text.textContent=button.textContent='';
            });
            on(dialog,'close',()=>{
                if(lookup.open&&check.isConnected)refreshDrawer();
            });
        }
        on(find,'click',()=>{
            ++request;
            if(browse)browse.disabled=false;
            field.disabled=action.disabled=false;
            if(editor)editor.button.disabled=false;
            field.value=error.textContent='';
            action.textContent=search;
            lookup.showModal();
            field.focus();
            refreshDrawer?.();
        });
        on(lookup.querySelector('button'),'click',()=>lookup.close());
        on(lookup.querySelector('form'),'submit',async event=>{
            event.preventDefault();
            if(action.disabled)return;
            const number=field.value.trim().replace(/^#/,'').trim();
            const missing=t('lang_receipt_lookup_missing','Check the receipt number and branch. No unique receipt was found.');
            if(!number||number.length>128){
                error.textContent=missing;
                field.select();
                return;
            }
            const id=++request;
            if(browse)browse.disabled=true;
            if(check)check.lastElementChild.disabled=true;
            field.disabled=action.disabled=true;
            if(editor)editor.button.disabled=true;
            error.textContent='';
            action.textContent=t('lang_loading_3','Loading…');
            try{
                const result=await findReceipt(number);
                if(!lookup.open||id!==request)return;
                if(!result?.receiptId||result.data?.sales_id!==number)throw Error();
                lookup.close();
                selected={_id:result.receiptId,sale_number:number};
                dialog.showModal();
                load(false,result);
            }catch(err){
                if(!lookup.open||id!==request)return;
                error.textContent=err.status===404?missing:
                    t('lang_could_not_load_this_sale_to_print_check_th','Could not load this sale to print. Check that you are still signed in, then try again.');
                if(browse)browse.disabled=false;
                if(check&&!check.hasAttribute('aria-busy'))check.lastElementChild.disabled=false;
                field.disabled=action.disabled=false;
                if(editor)editor.button.disabled=false;
                action.textContent=search;
                field.focus();
                field.select();
            }
        });
    }
    on(retry,'click',()=>load());
    on(get('button'),'click',()=>dialog.close());
    on(dialog,'close',()=>{
        generation++;
        first=source=null;
        delete dialog.dataset.copy;
        clear();
        selected=null;
        listedRevision=null;
        if(refreshId)picker?.refresh(refreshId);
        refreshId=null;
    });
    // Serialize the configured copies. The shared designer rejects concurrent
    // batches, and a later checkout may finish while an earlier job is pending.
    let queue=Promise.resolve(),pending=0;
    const notice=document.createElement('div');
    notice.className='receipt-warning';
    notice.setAttribute('role','alert');
    notice.hidden=true;
    root.querySelector('header').append(notice);
    function warn(number){
        const row=document.createElement('div');
        const close=document.createElement('button');
        close.textContent=t('lang_setup_dismiss','Dismiss');
        close.onclick=()=>{row.remove();notice.hidden=!notice.childElementCount;};
        row.append(t('lang_modern_check_printer','Check the printer before retrying.')+' · #'+number,close);
        notice.append(row);
        notice.hidden=false;
    }
    async function automatic(id,number){
        const [engine,result]=await Promise.all([renderer(),readReceipt(id)]);
        if(result.pending || String(result.data.sales_id)!==String(number))throw Error();
        const payload={...result.presentation,...result.data};
        if(!payload.currency_type)payload.currency_type=currency;
        const api=window.electronAPI;
        let salesTargets;
        if(api?.printer){
            const profile=await api.printer.getDocumentSettings();
            salesTargets=profile.sales;
            if(!salesTargets?.length)throw Error();
            if(salesTargets.some(item=>item.name==='default' && item.printMode!=='save-pdf')){
                const config=await api.kot.getConfig();
                window.PosnicPro._kitchenPrinters=[...(config?.printerNames || []),...(config?.printers || [])]
                    .map(item=>String(item?.name || item).trim().toLowerCase());
            }
        }
        const outcome=await engine.printSale(payload,null,false,{
            salesTargets,inlineProgress:true,preserveWorkspace:true,propagateFailure:true
        });
        if(!outcome?.success)throw Error();
    }
    return {dialog,find,connectActions,get searching(){return !!lookup?.open;},
        openCopy(record){
            if(dialog.open)return;
            dialog.dataset.copy='';
            selected={_id:record._id,sale_number:record.sales_id,record};
            dialog.showModal();
            load();
        },
        get pending(){return pending>0 || !!editor?.pending || !!correction?.pending || !!paymentCorrection?.pending;},
        offer:offerReceipt};
    function offerReceipt({_id,sale_number,print,duplicate},...targets){
        const auto=print===true || print==='true';
        let job;
        if(auto && duplicate)warn(sale_number);
        if(auto && !duplicate){
            pending++;
            onBusy();
            job=queue=queue.then(()=>automatic(_id,sale_number)).catch(()=>warn(sale_number)).finally(()=>{pending--;onBusy();});
        }
        for(const target of targets) {
            const button=document.createElement('button');
            button.type='button';
            button.textContent=title;
            if(job){
                button.disabled=true;
                job.then(()=>{button.disabled=false;});
            }
            button.setAttribute('aria-haspopup','dialog');
            button.onclick=()=>{
                selected={_id,sale_number};
                dialog.showModal();
                load();
            };
            target.append(button);
        }
    }
}
