// Load local paper tools only for an explicit preview. This module never
// starts a sale, records a payment, or contacts a customer.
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

export async function previewInvoice({q,client,panel,paper,t,node,signal,amount}){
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
    let url,loader,busy=false;
    const active=()=>dialog.open && panel.open && !signal.aborted;
    function dispose(){
        loader?.destroy();
        loader=null;
        if(url)URL.revokeObjectURL(url);
        url=null;
        dialog.remove();
        signal.removeEventListener('abort',dispose);
        panel.removeEventListener('close',dispose);
        if(paper.isConnected && panel.open)paper.focus();
    }
    signal.addEventListener('abort',dispose,{once:true});
    panel.addEventListener('close',dispose,{once:true});
    close.onclick=()=>dialog.close();
    dialog.onclose=dispose;
    dialog.onkeydown=e=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();if(!busy)dialog.close();}};
    dialog.oncancel=e=>{e.stopPropagation();if(busy)e.preventDefault();};
    dialog.showModal();
    const printer=window.electronAPI?.printer;
    const read=()=>client.read({id:q.id,paperRevision:q.paperRevision});
    try{
        const [result,brand,settings,pdfjs]=await Promise.all([read(),logo(),printer?.getDocumentSettings?.(),import('../lazy/pdf.min.mjs'),
            import('../static/script/js/core/document-pdf.js'),import('../static/script/js/core/print-settings.js'),
            import('../lazy/jspdf2.js')]);
        if(!active())return;
        const tools=window.PosnicPro.documentPdf;
        const profile=settings?.invoice || window.PosnicPro.printSettings.get('invoice');
        const sheet=profile.paperSize||'a4';
        const opts=tools._pdfOpts(result.paper,client.currency,sheet);
        const seller=tools._seller();
        seller.name=client.shop || seller.name;
        const doc=tools._buildPdf(window.jspdf.jsPDF,result.paper,seller,brand,opts);
        const bytes=new Uint8Array(doc.output('arraybuffer'));
        url=URL.createObjectURL(new Blob([bytes],{type:'application/pdf'}));
        pdfjs.GlobalWorkerOptions.workerSrc=new URL('../lazy/pdf.worker.min.mjs',import.meta.url).href;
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
            canvas.setAttribute('aria-label',doc.documentPageText[number-1].join(' ').replace('{tp}',String(pdf.numPages)));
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
        dialog.append(bar,frame,footer);
        async function run(save){
            if(busy)return;
            busy=close.disabled=print.disabled=download.disabled=true;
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
                    const result=await printer.printPdf(bytes,'invoice',sheet);
                    if(!active())return;
                    if(result?.cancelled)status.textContent=t('lang_cancelled','Cancelled');
                    else if(!result?.success)throw Error();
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
                if(expired){
                    frame.remove();
                    bar.remove();
                }
                status.textContent=expired?t('lang_invoice_paper_changed','Invoice changed. Reopen it before printing.'):
                    t('lang_document_prepare_failed','Could not prepare the document. Check print settings and try again.');
            }finally{
                busy=close.disabled=false;
                print.disabled=download.disabled=expired;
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
