// A candidate is isolated from the document until the operator chooses Apply.
export function mountMedia(parent,{on,t,previewReceiptQr,apply}){
    const dialog=document.createElement('dialog');
    dialog.id='receipt-media';
    dialog.setAttribute('aria-labelledby','rm-title');
    dialog.innerHTML=`
        <h2 id="rm-title"></h2>
        <div class="rm-code">
            <label><span></span><textarea id="rm-text" rows="3" dir="auto" aria-describedby="rm-count"
                autocomplete="off" spellcheck="false"></textarea></label>
            <small id="rm-count" dir="ltr"></small>
            <button id="rm-preview"></button>
        </div>
        <div class="rm-file">
            <label for="rm-file"></label>
            <input id="rm-file" type="file" accept="image/png,image/jpeg,image/webp" aria-describedby="rm-help">
            <small id="rm-help"></small>
        </div>
        <div role="status" aria-live="polite"></div>
        <img hidden>
        <footer><button id="rm-cancel"></button><button id="rm-apply" class="primary"></button></footer>`;
    parent.append(dialog);
    const get=selector=>dialog.querySelector(selector);
    const text=get('textarea'),file=get('input'),status=get('[role=status]'),image=get('img');
    const preview=get('#rm-preview'),accept=get('#rm-apply');
    get('span').textContent=t('lang_rd_qr_content','QR content');
    get('.rm-file label').textContent=t('lang_rd_upload_image','Upload image');
    get('#rm-help').textContent=t('lang_rd_png_jpeg_or_webp_up_to_5_mb_','PNG, JPEG or WebP. Up to 5 MB.');
    get('#rm-cancel').textContent=t('lang_cancel','Cancel');
    accept.textContent=t('lang_apply','Apply');
    const previewLabel=t('lang_preview','Preview');
    let engine,original,candidate,generation=0;
    function invalidate(){
        generation++;
        candidate=null;
        image.removeAttribute('src');
        image.hidden=true;
        accept.disabled=true;
        const length=text.value.length;
        get('#rm-count').textContent=length+' / 1000';
        text.setAttribute('aria-invalid',String(length>1000));
        preview.disabled=!text.value.trim() || length>1000;
        preview.textContent=previewLabel;
        status.textContent=length>1000?t('lang_rd_could_not_generate_qr_code_','Could not generate QR code.')+' '+length+' / 1000':'';
    }
    function current(job){
        return dialog.open && job===generation;
    }
    async function prepare(){
        const qr=original.type==='qr',value=text.value,upload=file.files[0];
        invalidate();
        if(qr?preview.disabled:!upload)return;
        const job=generation;
        preview.disabled=true;
        status.textContent=qr?t('lang_rd_generating_qr_code_','Generating QR code…'):t('lang_loading_3','Loading…');
        try{
            const src=qr?await previewReceiptQr(value):await engine.prepareImage(upload);
            if(!current(job))return;
            if(!engine.contract.image(src))throw Error();
            image.src=src;
            await image.decode();
            if(!current(job))return;
            image.hidden=false;
            candidate={...original,src,...(qr?{text:value}:{})};
            accept.disabled=false;
            status.textContent=qr?t('lang_rd_qr_code_ready','QR code ready'):t('lang_rd_uploaded_image','Uploaded image');
        }catch(error){
            if(!current(job))return;
            if(qr){
                preview.textContent=t('lang_retry','Retry');
                preview.disabled=false;
                status.textContent=error.status===400?t('lang_rd_could_not_generate_qr_code_','Could not generate QR code.'):
                    t('lang_rd_qr_retry','Could not generate QR code. Check your connection and try again.');
            }else{
                file.value='';
                status.textContent=engine.label(error.message||'Could not read this image.');
            }
        }
    }
    on(text,'input',invalidate);
    on(preview,'click',prepare);
    on(file,'change',prepare);
    on(get('#rm-cancel'),'click',()=>dialog.close());
    on(accept,'click',()=>{
        if(!candidate || !dialog.open)return;
        const block=candidate;
        dialog.close();
        apply(block);
    });
    on(dialog,'close',()=>{
        if(dialog.open)return;
        invalidate();
        engine=original=null;
        file.value=text.value='';
    });
    return {
        get pending(){return dialog.open && !!(candidate || file.files.length || text.value!==(original.text||''));},
        open(renderer,block){
            engine=renderer;
            original=block;
            const qr=block.type==='qr';
            get('h2').textContent=image.alt=qr?t('lang_rd_qr_code','QR code'):t('lang_image','Image');
            dialog.classList.toggle('rm-qr',qr);
            get('.rm-file').hidden=qr;
            get('.rm-code').hidden=!qr;
            file.value='';
            text.value=qr?block.text||'':'';
            invalidate();
            if(engine.contract.image(block.src)){
                image.src=block.src;
                image.hidden=false;
            }
            dialog.showModal();
            (qr?text:file).focus();
        }
    };
}
