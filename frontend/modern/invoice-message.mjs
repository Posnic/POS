// Previewing never creates a link or opens an external application.
export function previewMessage({q,client,panel,message,t,node,signal,link,quotation=false}){
    const dialog=node('dialog','');
    dialog.id='invoice-message';
    dialog.setAttribute('aria-labelledby','invoice-message-title');
    const title=node('h2',link?(quotation?t('lang_share','Share')+' · '+q.number:
        t('lang_invoice_link_ready','Invoice link ready')):message.textContent);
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
    const whatsapp=node('button',t('lang_invoice_open_whatsapp','Open WhatsApp'));
    whatsapp.id='invoice-whatsapp';
    const copyLink=node('button',t('lang_invoice_copy_link','Copy link'));
    copyLink.id='invoice-copy-link';
    dialog.append(header,status,text,whatsapp);
    if(link)dialog.append(copyLink);
    dialog.append(retry,copy);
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
        copy.disabled=copyLink.disabled=whatsapp.disabled=true;
        if(!write)text.hidden=copy.hidden=copyLink.hidden=whatsapp.hidden=true;
        try{
            // A failed first module fetch can persist across reconnect.
            // Leave rendering tools untouched until the shop answers.
            const {paper,canWhatsApp}=await client.read({id:q.id,paperRevision:q.paperRevision,...(quotation?{message:true}:{})});
            if(!active())return;
            await import('../static/script/js/core/document-pdf.js');
            if(!active())return;
            const tools=window.PosnicPro.documentPdf;
            const body=(quotation?tools.quotationMessage:tools.invoiceMessage)(paper,client.shop,client.currency,link).replace(/\r\n?/g,'\n');
            if(!body || (write && body!==text.value))throw Object.assign(Error(),{status:409});
            text.value=body;
            text.hidden=copy.hidden=copyLink.hidden=false;
            whatsapp.hidden=!canWhatsApp;
            status.textContent='';
            if(write==='whatsapp' && canWhatsApp){
                window.open('https://wa.me/?text='+encodeURIComponent(body),'_blank','noopener,noreferrer');
                status.textContent=t('lang_invoice_whatsapp_hint','Choose the recipient in WhatsApp. If it did not open, copy the message.');
            }else if(write && write!=='whatsapp'){
                try{
                    await navigator.clipboard.writeText(write==='link'?link:body);
                    if(!active())return;
                    status.textContent=write==='link'?t('lang_link_copied','Address copied'):t('lang_message_copied','Message copied.');
                }catch{
                    if(!active())return;
                    text.focus();
                    if(write==='link')text.setSelectionRange(body.lastIndexOf(link),body.length);
                    else text.select();
                    status.textContent=t('lang_invoice_message_manual','Copy unavailable. Select the message and copy it manually.');
                    return;
                }
            }
            copy.disabled=copyLink.disabled=whatsapp.disabled=false;
            (write==='link'?copyLink:write==='whatsapp' && canWhatsApp?whatsapp:copy).focus();
        }catch(error){
            if(!active())return;
            text.value='';
            text.hidden=copy.hidden=copyLink.hidden=whatsapp.hidden=true;
            const expired=[403,404,409].includes(error.status);
            retry.hidden=expired;
            status.textContent=quotation?(expired?t('lang_quote_decision_changed','This quote changed. Reload it before recording a decision.'):
                t('lang_could_not_load_quotes_try_again','Could not load quotes - try again.')):
                expired?t('lang_invoice_message_changed','Invoice changed. Reopen it to review the latest details.'):
                    t('lang_could_not_load_invoices_try_again','Could not load invoices - try again.');
            (expired?close:retry).focus();
        }finally{copy.disabled=copyLink.disabled=whatsapp.disabled=false;}
    }
    whatsapp.onclick=()=>review('whatsapp');
    copyLink.onclick=()=>review('link');
    copy.onclick=()=>review('copy');
    retry.onclick=()=>review(false);
    dialog.showModal();
    review(false);
}
