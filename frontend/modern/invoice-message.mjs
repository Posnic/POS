// Explicit local copy only. Never create a link or contact a delivery service.
export function previewMessage({q,client,panel,message,t,node,signal}){
    const dialog=node('dialog','');
    dialog.id='invoice-message';
    dialog.setAttribute('aria-labelledby','invoice-message-title');
    const title=node('h2',message.textContent);
    title.id='invoice-message-title';
    const close=node('button',t('lang_close','Close'));
    close.autofocus=true;
    const header=node('header','');
    header.append(title,close);
    const status=node('p','');
    status.setAttribute('role','status');
    const text=node('textarea','');
    text.readOnly=true;
    text.dir='auto';
    text.setAttribute('aria-labelledby',title.id);
    const copy=node('button',t('lang_copy_message','Copy message'));
    const retry=node('button',t('lang_retry','Retry'));
    dialog.append(header,status,text,retry,copy);
    panel.append(dialog);
    const active=()=>dialog.open && panel.open && message.isConnected && !signal.aborted;
    function dispose(){
        dialog.remove();
        signal.removeEventListener('abort',dispose);
        panel.removeEventListener('close',dispose);
        if(panel.open && message.isConnected)message.focus();
    }
    signal.addEventListener('abort',dispose,{once:true});
    panel.addEventListener('close',dispose,{once:true});
    dialog.onclose=dispose;
    close.onclick=()=>dialog.close();
    dialog.onkeydown=e=>{
        if(e.key==='Escape'){
            e.preventDefault();
            e.stopPropagation();
            dialog.close();
        }
    };
    async function review(write){
        status.textContent=t('lang_loading_3','Loading…');
        retry.hidden=true;
        copy.disabled=true;
        if(!write)text.hidden=copy.hidden=true;
        try{
            const [{paper}]=await Promise.all([client.read({id:q.id,paperRevision:q.paperRevision}),
                import('../static/script/js/core/document-pdf.js')]);
            if(!active())return;
            const body=window.PosnicPro.documentPdf.invoiceMessage(paper,client.shop,client.currency).replace(/\r\n?/g,'\n');
            if(!body || (write && body!==text.value))throw Object.assign(Error(),{status:409});
            text.value=body;
            text.hidden=copy.hidden=false;
            status.textContent='';
            if(write){
                try{
                    await navigator.clipboard.writeText(body);
                    if(!active())return;
                    status.textContent=t('lang_message_copied','Message copied.');
                }catch{
                    if(!active())return;
                    text.focus();
                    text.select();
                    status.textContent=t('lang_invoice_message_manual','Copy unavailable. Select the message and copy it manually.');
                    return;
                }
            }
            copy.disabled=false;
            copy.focus();
        }catch(error){
            if(!active())return;
            text.value='';
            text.hidden=copy.hidden=true;
            const expired=[403,404,409].includes(error.status);
            retry.hidden=expired;
            status.textContent=expired?t('lang_invoice_message_changed','Invoice changed. Reopen it to review the latest details.'):
                t('lang_could_not_load_invoices_try_again','Could not load invoices - try again.');
            (expired?close:retry).focus();
        }finally{copy.disabled=false;}
    }
    copy.onclick=()=>review(true);
    retry.onclick=()=>review(false);
    dialog.showModal();
    review(false);
}
