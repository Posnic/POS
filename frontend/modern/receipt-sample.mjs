import { destinations } from './receipt-output.mjs';

// A test uses one copy of the draft. Keep the same route eligibility and
// printer checks as saved receipts, without a sale identifier or journal entry.
export function mountSample(parent,{on,t,receiptDesign}){
    const dialog=document.createElement('dialog');
    dialog.id='receipt-sample';
    dialog.setAttribute('aria-labelledby','rs-title');
    dialog.innerHTML='<h2 id="rs-title"></h2><p></p><strong></strong>'+
        '<label><span></span><select id="rs-route"></select></label><div role="status"></div>'+
        '<footer><button autofocus id="rs-close"></button><button id="rs-send" class="primary"></button></footer>';
    parent.append(dialog);
    const get=s=>dialog.querySelector(s);
    const route=get('select'),status=get('[role=status]'),close=get('#rs-close'),send=get('#rs-send');
    const print=t('lang_rd_print_sample','Print sample'),file=t('lang_print_route_pdf_file','PDF · save to file');
    get('h2').textContent=print;
    get('span').textContent=t('lang_printer','Printer');
    get('p').textContent=t('lang_rd_print_sample_hint','Print this format with sample data and your unsaved changes.');
    close.textContent=t('lang_close','Close');
    const printer=window.electronAPI?.printer;
    let current,choices=[],version=0,busy=false;
    const read=()=>destinations(current.paper,printer,window.electronAPI?.kot,window.PosnicPro.printSettings);
    const selected=()=>choices[route.selectedIndex];
    function label(){
        send.textContent=!selected()?t('lang_print_refresh_printers','Refresh printers'):selected().file?file:print;
    }
    async function offer(changed=false){
        const request=++version;
        choices=[];
        route.replaceChildren();
        send.disabled=route.disabled=true;
        status.textContent=t('lang_loading_3','Loading…');
        try{
            const options=await read();
            if(request!==version)return;
            choices=options;
            for(const choice of options)route.add(new Option(choice.file?file:choice.browser?
                t('lang_choose_in_browser_print_dialogue','Choose in browser print dialogue'):choice.target.name));
            status.textContent=changed?t('lang_check_before_printing','Check before printing'):'';
        }catch{
            if(request!==version)return;
            status.textContent=t('lang_print_load_failed','Could not read printers. Refresh to try again.');
        }
        route.disabled=!choices.length;
        send.disabled=false;
        label();
    }
    on(route,'change',()=>{status.textContent='';label();});
    on(close,'click',()=>{if(!busy)dialog.close();});
    on(dialog,'cancel',event=>{if(busy)event.preventDefault();});
    on(dialog,'close',()=>{
        if(dialog.open)return;
        version++;
        current=null;
        choices=[];
        route.replaceChildren();
    });
    on(send,'click',async()=>{
        if(busy || !current)return;
        const choice=selected();
        if(!choice)return offer();
        busy=send.disabled=close.disabled=route.disabled=true;
        status.textContent=t('lang_rd_preparing_sample','Preparing sample…');
        let submitted=false;
        try{
            const snapshot=await receiptDesign();
            if(snapshot.revision!==current.revision){
                current=null;
                status.textContent=t('lang_invoice_edit_conflict','This draft changed. Copy any edits you need, then discard changes to reload.');
                return;
            }
            if(!(await read()).some(item=>JSON.stringify(item)===JSON.stringify(choice))){
                await offer(true);
                return;
            }
            submitted=true;
            const result=await current.engine.print(current.html,current.paper,{
                target:{...choice.target,copies:1},sample:true,inlineProgress:true
            });
            status.textContent=result?.cancelled?t('lang_cancelled','Cancelled'):
                result?.dialog?t('lang_rd_print_dialog_closed','Print dialog closed'):
                result?.saved?t('lang_pdf_saved','PDF saved.'):t('lang_rd_sample_sent','Sample sent to printer');
        }catch(error){
            if(!submitted && [401,403].includes(error.status)){
                current=null;
                status.textContent=t('lang_you_do_not_have_permission_for_that','You do not have permission for that.');
            }else status.textContent=submitted?t('lang_print_failed','Print failed')+' · '+
                t('lang_modern_check_printer','Check the printer before retrying.'):
                t('lang_document_prepare_failed','Could not prepare the document. Check print settings and try again.');
        }finally{
            busy=close.disabled=false;
            route.disabled=!current || !choices.length;
            send.disabled=!current;
            close.focus();
        }
    });
    return {get pending(){return busy;},open(job){
        current=job;
        get('strong').textContent=job.engine.label(job.engine.contract.formats[job.paper].name)+' · '+t('lang_print_copies','Copies')+' 1';
        dialog.showModal();
        offer();
    }};
}
