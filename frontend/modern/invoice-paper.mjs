import { previewMessage } from './invoice-message.mjs';

// Opening the preview is read-only. Email and publishing require separate
// explicit confirmation of the rendered document.
async function logo(){
    const src=window.PosnicPro.local.get('branchimage');
    if(!src || src==='store.png')return null;
    try{
        if(!/^data:image\/(png|jpeg|webp);base64,/i.test(src) && new URL(src,location.href).origin!==location.origin)return null;
        const image=new Image();
        image.src=src;
        await Promise.race([image.decode(),new Promise(resolve=>setTimeout(resolve,1500))]);
        if(!image.naturalWidth || !image.naturalHeight)return null;
        const canvas=document.createElement('canvas');
        const scale=Math.min(1,600/Math.max(image.naturalWidth,image.naturalHeight));
        canvas.width=Math.max(1,Math.round(image.naturalWidth*scale));
        canvas.height=Math.max(1,Math.round(image.naturalHeight*scale));
        canvas.getContext('2d').drawImage(image,0,0,canvas.width,canvas.height);
        return {data:canvas.toDataURL('image/png'),w:canvas.width,h:canvas.height};
    }catch{return null;}
}

function encodedPdf(bytes){
    let binary='';
    for(let i=0;i<bytes.length;i+=32768)binary+=String.fromCharCode(...bytes.subarray(i,i+32768));
    return btoa(binary);
}

export async function previewDocument({q,client,panel,paper,t,node,signal,amount,quotation=false,reload,caption,created,deadline}){
    const kind=quotation?'quotation':'invoice';
    const dialog=node('dialog','');
    dialog.id='invoice-paper';
    dialog.setAttribute('aria-labelledby','invoice-paper-title');
    const heading=node('h2',q.number);
    heading.id='invoice-paper-title';
    const close=node('button',t('lang_close','Close'));
    close.autofocus=true;
    const status=node('p',t('lang_loading_3','Loading…'));
    status.setAttribute('role','status');
    const header=node('header','');
    header.append(heading,close);
    dialog.append(header,status);
    panel.append(dialog);
    let url,loader,backToPaper,busy=false,refresh=false;
    const active=()=>dialog.open && panel.open && !signal.aborted;
    function dispose(){
        loader?.destroy();
        loader=null;
        if(url)URL.revokeObjectURL(url);
        url=null;
        dialog.remove();
        signal.removeEventListener('abort',dispose);
        panel.removeEventListener('close',dispose);
        if(paper.isConnected && panel.open){
            if(refresh)reload?.();
            else paper.focus();
        }
    }
    signal.addEventListener('abort',dispose,{once:true});
    panel.addEventListener('close',dispose,{once:true});
    close.onclick=()=>dialog.close();
    dialog.onclose=dispose;
    dialog.onkeydown=e=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();if(!busy && !e.repeat){if(backToPaper)backToPaper();else dialog.close();}}};
    dialog.oncancel=e=>{e.stopPropagation();if(busy)e.preventDefault();};
    dialog.showModal();
    const printer=window.electronAPI?.printer;
    const preview=!!q.previewRevision;
    const read=()=>client.read(preview?{id:q.id,previewRevision:q.previewRevision}:{id:q.id,paperRevision:q.paperRevision});
    try{
        const [result,brand,settings,pdfjs]=await Promise.all([read(),preview?null:logo(),printer?.getDocumentSettings?.(),
            import('../lazy/assist-pdf.mjs'),
            preview?import('../static/script/js/core/document-sheet.js'):import('../static/script/js/core/document-pdf.js'),
            preview?null:import('../static/script/js/core/print-settings.js'),import('../lazy/jspdf2.js')]);
        if(!active())return;
        const profile=settings?.[kind] || (preview?client.paperProfile(kind):window.PosnicPro.printSettings.get(kind)) || {};
        const sheet=['a4','a5','letter'].includes(profile.paperSize)?profile.paperSize:'a4';
        let doc,opts;
        if(preview){
            if(result.id!==q.id || result.previewRevision!==q.previewRevision)throw Object.assign(Error(),{status:409});
            const {counterSheet}=await import('./counter-sheet.mjs');
            if(!active())return;
            ({doc,opts}=counterSheet({result,client,t,quotation,sheet,caption,created,deadline}));
        }else{
            const tools=window.PosnicPro.documentPdf;
            opts=quotation?{title:t('lang_quotation','QUOTATION'),currency:client.currency,paperSize:sheet}:
                tools._pdfOpts(result.paper,client.currency,sheet);
            const seller=tools._seller();
            seller.name=client.shop || seller.name;
            doc=tools._buildPdf(window.jspdf.jsPDF,result.paper,seller,brand,opts);
        }
        const bytes=new Uint8Array(doc.output('arraybuffer'));
        url=URL.createObjectURL(new Blob([bytes],{type:'application/pdf'}));
        pdfjs.GlobalWorkerOptions.workerSrc=new URL('../lazy/assist-pdf-worker.mjs',import.meta.url).href;
        loader=pdfjs.getDocument({data:bytes.slice(),useSystemFonts:true,isEvalSupported:false});
        const pdf=await loader.promise;
        if(!active())return;
        const frame=node('section','');
        frame.tabIndex=0;
        frame.setAttribute('aria-label',paper.textContent);
        const pageImage=async(number,scale)=>{
            const page=await pdf.getPage(number);
            const viewport=page.getViewport({scale});
            const canvas=node('canvas','');
            canvas.width=Math.ceil(viewport.width);
            canvas.height=Math.ceil(viewport.height);
            await page.render({canvas,viewport}).promise;
            canvas.setAttribute('role','img');
            const accessible=doc.documentPageText?.[number-1]?.join(' ').replace('{tp}',String(pdf.numPages)) ||
                (await page.getTextContent()).items.map(item=>item.str).join(' ');
            canvas.setAttribute('aria-label',accessible.replace(/\s+/g,' ').trim());
            return canvas;
        };
        const zoom=node('select','');
        zoom.setAttribute('aria-label',t('lang_rd_preview_zoom','Preview zoom'));
        for(const level of [100,150,200,300]){
            const entry=node('option',level===100?t('lang_rd_fit_width','Fit width'):level+'%');
            entry.value=String(level);
            zoom.append(entry);
        }
        zoom.onchange=()=>frame.style.setProperty('--paper-scale',zoom.value+'%');
        const prev=node('button',t('lang_previous','Previous')),next=node('button',t('lang_next','Next'));
        const count=node('span','');
        count.setAttribute('role','status');
        let current=0;
        async function show(number){
            const trigger=document.activeElement;
            prev.disabled=next.disabled=true;
            try{
                const canvas=await pageImage(number,2);
                if(!active())return;
                frame.replaceChildren(canvas);
                frame.scrollTop=0;
                frame.scrollLeft=0;
                current=number;
                count.textContent=number+' / '+pdf.numPages;
            }finally{
                prev.disabled=current<=1;
                next.disabled=current>=pdf.numPages;
                if(active() && (trigger===prev || trigger===next)){
                    (trigger.disabled?frame:trigger).focus({preventScroll:true});
                }
            }
        }
        const failed=()=>{status.textContent=t('lang_document_prepare_failed','Could not prepare the document. Check print settings and try again.');};
        prev.onclick=()=>show(current-1).catch(failed);
        next.onclick=()=>show(current+1).catch(failed);
        await show(1);
        if(!active())return;
        const download=node('button',t('lang_download_pdf','Download PDF'));
        const print=node('button',t('lang_print','Print'));
        download.id='invoice-download';
        print.id='invoice-print';
        const footer=node('footer','');
        footer.append(download);
        if(!window.electronAPI || printer?.printPdf)footer.append(print);
        status.textContent=[opts.title,opts.stamp,sheet.toUpperCase(),printer && profile.printerName].filter(Boolean).join(' · ');
        const bar=node('div','');
        bar.className='paper-tools';
        bar.append(zoom,node('strong',Number.isFinite(q.balance)?
            t('lang_balance_due_2','Balance due')+' · '+amount(q.balance):
            t('lang_total_title','Total')+' · '+amount(q.total)));
        if(pdf.numPages>1){
            const nav=node('nav','');
            nav.append(prev,count,next);
            bar.append(nav);
        }
        if(preview){
            dialog.classList.add('counter-preview');
            header.insertBefore(status,close);
            dialog.append(bar,frame);
            return;
        }
        dialog.append(bar,frame,footer);
        const email=node('button',t('lang_invoice_email_pdf','Email PDF'));
        email.id='invoice-email';
        if(client.email && (!quotation || q.canEmail))footer.append(email);
        const link=node('button',t('lang_invoice_create_link','Create PDF link'));
        link.id='invoice-link';
        if(q.canLink)footer.append(link);
        let shared;
        function showLink(){
            previewMessage({q:quotation?{...q,paperRevision:shared.paperRevision}:q,
                client,panel:dialog,message:link,t,node,signal,link:shared.url,quotation});
        }
        link.onclick=async()=>{
            if(!active() || busy || backToPaper)return;
            if(shared)return showLink();
            const original=status.textContent;
            status.textContent=t('lang_invoice_link_warning','Anyone with the link can view this PDF, including buyer details. Later edits will not update the hosted copy.');
            const review=node('footer','');
            const cancel=node('button',t('lang_cancel','Cancel'));
            const publish=node('button',t('lang_invoice_create_link','Create PDF link'));
            publish.id='invoice-publish';
            review.append(publish,cancel);
            footer.hidden=true;
            dialog.append(review);
            cancel.focus();
            function restore(){
                review.remove();
                backToPaper=null;
                footer.hidden=false;
                status.textContent=original;
                link.focus();
            }
            backToPaper=cancel.onclick=restore;
            publish.onclick=async()=>{
                if(busy || !active())return;
                busy=publish.disabled=cancel.disabled=close.disabled=true;
                status.textContent=t('lang_loading_3','Loading…');
                refresh=quotation;
                try{
                    shared=await client.createLink(q.id,q.paperRevision,encodedPdf(bytes));
                    if(!active())return;
                    if(q.reviewedAt)q.reviewedAt=shared.updated_date;
                    if(quotation){
                        // The hosted copy is exactly the old preview. A status
                        // change needs a new PDF before other actions can run.
                        if(!shared.paperRevision)throw Error();
                        link.textContent=t('lang_share','Share')+' · '+t('lang_pdf','PDF');
                        email.hidden=print.hidden=download.hidden=true;
                    }else link.textContent=t('lang_invoice_link_ready','Invoice link ready');
                    restore();
                    showLink();
                }catch(error){
                    if(!active())return;
                    restore();
                    if([403,404,409].includes(error.status))expire();
                    else{
                        link.disabled=true;
                        status.textContent=t('lang_invoice_link_failed','Link unconfirmed. Check before trying again. You can still download the PDF.');
                        download.focus();
                    }
                }finally{busy=close.disabled=false;}
            };
        };
        function expire(){
            frame.remove();
            bar.remove();
            print.disabled=download.disabled=email.disabled=link.disabled=true;
            if(quotation)footer.hidden=true;
            status.textContent=quotation?t('lang_quote_decision_changed','This quote changed. Reload it before recording a decision.'):
                t('lang_invoice_message_changed','Invoice changed. Reopen it to review the latest details.');
            close.focus();
        }
        email.onclick=()=>{
            if(busy || backToPaper)return;
            const recipient=node('input','');
            recipient.id='invoice-recipient';
            recipient.type='email';
            recipient.dir='ltr';
            recipient.maxLength=254;
            recipient.autocomplete='off';
            recipient.required=true;
            recipient.value=result.paper.customer_email || '';
            const label=node('label',t('lang_recipient','Recipient'));
            label.htmlFor=recipient.id;
            const filename=q.number.replace(/[^a-z0-9_-]/gi,'').slice(0,60) || 'report';
            const summary=node('p',filename+'.pdf · '+amount(q.total));
            const review=node('button',t('lang_invoice_email_review','Review email'));
            const back=node('button',t('lang_back','Back'));
            const controls=node('footer','');
            controls.append(back,review);
            const fields=node('div','');
            fields.id='invoice-email-review';
            fields.append(summary,label,recipient,controls);
            bar.hidden=frame.hidden=footer.hidden=true;
            dialog.append(fields);
            const original=status.textContent;
            status.textContent=email.textContent;
            recipient.focus();
            function restore(){
                fields.remove();
                bar.hidden=frame.hidden=footer.hidden=false;
                backToPaper=null;
                status.textContent=original;
                email.focus();
            }
            backToPaper=back.onclick=restore;
            const address=node('p','');
            address.dir='ltr';
            const send=node('button',t('lang_send','Send'));
            send.id='invoice-send';
            review.onclick=()=>{
                const to=recipient.value.trim();
                if(!recipient.validity.valid || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(to)){
                    status.textContent=t('lang_enter_a_valid_email_address_2','Enter a valid email address');
                    recipient.setAttribute('aria-invalid','true');
                    recipient.focus();
                    return;
                }
                recipient.removeAttribute('aria-invalid');
                address.textContent=to;
                status.textContent=t('lang_invoice_email_confirm','Send this PDF to the address below?');
                fields.replaceChildren(summary,address,controls);
                // Put Back where Review was to avoid sending on double tap.
                controls.replaceChildren(send,back);
                back.focus();
                back.onclick=backToPaper=()=>{
                    if(busy)return;
                    controls.replaceChildren(back,review);
                    fields.replaceChildren(summary,label,recipient,controls);
                    status.textContent=email.textContent;
                    back.onclick=backToPaper=restore;
                    recipient.focus();
                };
            };
            send.onclick=async()=>{
                if(busy || !send.isConnected)return;
                const to=address.textContent;
                busy=close.disabled=back.disabled=true;
                send.disabled=true;
                status.textContent=t('lang_loading_3','Loading…');
                let stale=false;
                try{
                    const pdf=encodedPdf(bytes);
                    refresh=quotation;
                    const delivery=await client.email(q.id,q.paperRevision,to,pdf);
                    if(!active())return;
                    restore();
                    status.textContent=t('lang_invoice_email_accepted','Mail provider accepted the PDF for delivery.')+' '+to;
                    if(quotation){
                        print.hidden=download.hidden=link.hidden=true;
                        if(!delivery?.recorded)status.textContent+=' · '+t('lang_business_check_status','Check status');
                    }
                }catch(error){
                    if(!active())return;
                    restore();
                    stale=[403,404,409].includes(error.status);
                    if(stale)expire();
                    else if(error.response?.code==='email_unconfigured'){
                        status.textContent=t('lang_invoice_email_setup','Email is not configured. Download the PDF instead.');
                    }
                    else status.textContent=error.status===400 || error.status===413 ?
                        t('lang_invoice_email_invalid','Email not sent. Check the address and attachment size.') :
                        t('lang_invoice_email_unknown','Delivery unconfirmed. Check with the recipient before trying again.');
                }finally{
                    busy=close.disabled=false;
                    email.disabled=true;
                    email.hidden=true;
                    if(active())(stale || download.hidden?close:download).focus();
                }
            };
        };
        async function run(save){
            if(busy)return;
            busy=close.disabled=print.disabled=download.disabled=true;
            const wasDisabled=email.disabled;
            email.disabled=true;
            let expired=false;
            try{
                await read();
                if(!active())return;
                if(save){
                    const link=node('a','');
                    link.href=url;
                    link.download=q.number.replace(/[^a-z0-9_-]/gi,'_')+'.pdf';
                    link.click();
                }else if(printer){
                    // A queue can lose its reply after accepting a job.
                    // Leave retry to the operator after checking the printer.
                    let result;
                    try{result=await printer.printPdf(bytes,kind,sheet);}catch{result=null;}
                    if(!active())return;
                    if(result?.cancelled)status.textContent=t('lang_cancelled','Cancelled');
                    else if(!result?.success)status.textContent=t('lang_modern_check_printer','Check the printer before retrying.');
                    else status.textContent=result.saved?t('lang_invoice_saved_pdf','PDF saved'):
                        t('lang_invoice_sent_printer','Sent to printer. Check the printed copy.');
                }else{
                    // Print each page at its PDF dimensions in a separate
                    // same-origin document. Never include the active cart.
                    const host=node('iframe','');
                    host.title=print.textContent;
                    host.style.cssText='position:fixed;width:1px;height:1px;inset:0;opacity:0;pointer-events:none';
                    dialog.append(host);
                    try{
                        const target=host.contentDocument;
                        const style=target.createElement('style');
                        style.textContent='@page{size:'+sheet+';margin:0}body{margin:0}canvas{display:block;width:100%;break-after:page}canvas:last-child{break-after:auto}';
                        target.head.append(style);
                        for(let i=1;i<=pdf.numPages;i++)target.body.append(await pageImage(i,2));
                        if(active())host.contentWindow.print();
                    }finally{host.remove();}
                }
            }catch(e){
                expired=[403,404,409].includes(e.status);
                if(expired)expire();
                status.textContent=expired?(quotation?t('lang_quote_paper_changed','Quotation changed. Reopen it before printing.'):
                    t('lang_invoice_paper_changed','Invoice changed. Reopen it before printing.')):
                    t('lang_document_prepare_failed','Could not prepare the document. Check print settings and try again.');
            }finally{
                busy=close.disabled=false;
                print.disabled=download.disabled=expired;
                email.disabled=expired || wasDisabled;
                (expired?close:save?download:print).focus();
            }
        }
        print.onclick=()=>run(false);
        download.onclick=()=>run(true);
    }catch(e){
        if(!active())return;
        dialog.close();
        throw e;
    }
}
