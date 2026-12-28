// Only offer the till's configured sales routes for this paper. A reprint
// never changes preferences, runs after-sale actions or opens the drawer.
export async function destinations(format,printer,kot,settings) {
    const pageSize=/^[0-9]+$/.test(format)?format+'mm':format;
    const matches=target=>target?.pageSize===pageSize ||
        (format==='112' && /^(100(mm)?|4inch)$/i.test(target?.pageSize));
    if (!printer) {
        const target=settings.get('sales')[0];
        return [{browser:true,target:matches(target)?target:{pageSize}}];
    }
    const profile=await printer.getDocumentSettings();
    const choices=[];
    for(const target of profile.sales) {
        if(!matches(target) || target.printMode==='save-pdf')continue;
        let name=target.name;
        if(!name || name==='default'){
            // Never guess a kitchen queue. Explicitly saved sales targets remain available.
            const kitchen=await Promise.resolve().then(()=>kot?.getConfig()).catch(()=>null);
            if(!kitchen)continue;
            const queue=await printer.getDefault();
            name=typeof queue==='string'?queue:queue?.name;
            const names=[...(kitchen.printerNames || []),...(kitchen.printers || [])];
            if(!name || names.some(item=>String(item?.name || item).trim().toLowerCase()===name.trim().toLowerCase()))continue;
        }
        choices.push({target:{...target,name}});
    }
    choices.push({file:true,target:{name:'',printMode:'save-pdf',pageSize,copies:1}});
    return choices;
}

export function receiptPrintKey(event){
    return !event.defaultPrevented && !event.isComposing && !event.altKey && !event.shiftKey &&
        (event.ctrlKey || event.metaKey) && event.key.toLowerCase()==='p';
}

export function mountOutput(dialog,{on,t,readReceipt,documentFor,refresh,revoked}) {
    const controls=document.createElement('div');
    controls.className='receipt-output';
    controls.innerHTML='<select></select><button class="primary"></button>';
    dialog.append(controls);
    const route=controls.querySelector('select'),send=controls.querySelector('button');
    const paper=dialog.querySelector('label select'),close=dialog.querySelector('[autofocus]');
    const status=dialog.querySelector('[role=alert]');
    const printer=window.electronAPI?.printer;
    const read=()=>destinations(paper.value,printer,window.electronAPI?.kot,window.PosnicPro.printSettings);
    const file=t('lang_print_route_pdf_file','PDF · save to file');
    const save=document.createElement('button');
    save.type='button';
    save.textContent=file;
    controls.append(save);
    const loadError=t('lang_print_load_failed','Could not read printers. Refresh to try again.');
    let version=0,busy=false,choices=[],current;
    send.setAttribute('aria-keyshortcuts','Control+p Meta+p');
    route.setAttribute('aria-label',t('lang_printer','Printer'));
    function label(){
        const choice=choices[route.selectedIndex];
        send.textContent=!choice?t('lang_print_refresh_printers','Refresh printers'):
            choice.file?file:t('lang_print_receipt','Print receipt');
        status.textContent='';
    }
    function clear(){
        version++;
        current=null;
        controls.hidden=true;
        save.hidden=true;
        route.replaceChildren();
        choices=[];
    }
    async function offer(receipt,changed=false){
        clear();
        const request=version;
        current=receipt;
        status.textContent='';
        try {
            const options=await read();
            if(request!==version)return;
            choices=options;
            // The till supports ten sales queues. Keep the extra PDF action
            // outside the bounded picker when all ten are configured.
            save.hidden=options.length<=10;
            for(const choice of options){
                if(!save.hidden && choice.file)continue;
                const name=choice.file?file:choice.browser?t('lang_choose_in_browser_print_dialogue','Choose in browser print dialogue'):
                    choice.target.name+' · '+t('lang_print_copies','Copies')+' '+choice.target.copies;
                route.add(new Option(name));
            }
            route.hidden=!printer;
            label();
            if(changed)status.textContent=t('lang_check_before_printing','Check before printing');
        } catch {
            if(request!==version)return;
            route.hidden=true;
            label();
            status.textContent=loadError;
        }
        controls.hidden=false;
    }
    on(route,'change',label);
    on(dialog,'cancel',event=>{if(busy)event.preventDefault();});
    on(dialog,'keydown',event=>{
        if(receiptPrintKey(event)){
            event.preventDefault();
            if(!event.repeat && !controls.hidden && !busy && !send.disabled)send.click();
        }else if((event.target===send || event.target===save) && event.repeat && event.key==='Enter')event.preventDefault();
    });
    on(send,'click',()=>submit(send,choices[route.selectedIndex]));
    on(save,'click',()=>submit(save,choices.find(item=>item.file)));
    async function submit(trigger,choice){
        if(busy || !current || trigger.hidden)return;
        if(!choice)return offer(current);
        busy=true;
        save.disabled=send.disabled=paper.disabled=route.disabled=close.disabled=true;
        status.textContent=t('lang_printing','Printing');
        let submitted=false;
        try {
            const fresh=await readReceipt(current.id);
            if(!documentFor(fresh,current)){
                refresh();
                return;
            }
            const active=await read();
            if(!active.some(item=>JSON.stringify(item)===JSON.stringify(choice))){
                await offer(current);
                status.textContent=t('lang_check_before_printing','Check before printing');
                return;
            }
            submitted=true;
            const result=await window.PosnicPro.receiptDesigner.print(current.html,paper.value,{
                target:choice.target,inlineProgress:true,sample:true,batch:true,
                receiptLog:{saleId:current.number,total:current.total,title:t('lang_receipt_print','Receipt print'),source:'Till'}
            });
            status.textContent=result?.cancelled?t('lang_cancelled','Cancelled'):
                result?.dialog?t('lang_rd_print_dialog_closed','Print dialog closed'):
                result?.saved?t('lang_pdf_saved','PDF saved.'):t('lang_sent_to_printer','Sent to printer');
        } catch(error) {
            if(!submitted && [401,403,404,409].includes(error.status)){
                revoked(error);
                return;
            }
            status.textContent=submitted && !choice.file?t('lang_print_failed','Print failed')+' · '+t('lang_modern_check_printer','Check the printer before retrying.'):
                t('lang_document_prepare_failed','Could not prepare the document. Check print settings and try again.');
        } finally {
            busy=false;
            save.disabled=send.disabled=route.disabled=close.disabled=false;
            if(current)paper.disabled=false;
            if(!controls.hidden)(trigger.hidden?send:trigger).focus();
        }
    }
    clear();
    return {offer,clear};
}
