// Offer the existing shift only after a definite refusal. Resuming never
// submits a sale, changes the opening float or retries a payment.
export function registerRecovery(root,{on,resumeRegister,registerName,signal}){
    if(!resumeRegister)return ()=>false;
    const panel=document.createElement('dialog');
    panel.id='resume-register';
    panel.setAttribute('aria-labelledby','shift-title');
    panel.setAttribute('aria-describedby','shift-effect');
    panel.innerHTML=`
        <h2 id="shift-title" dir="auto">Resume this shift here?</h2>
        <p><bdi></bdi></p>
        <p id="shift-effect" dir="auto">This till will take over the shift. Stop using the other device first. Opening cash stays the same. No payment will be taken.</p>
        <p role="alert" dir="auto"></p>
        <footer><button type="button" autofocus>Back</button>
        <button type="button" class="primary">Resume here</button></footer>`;
    panel.querySelector('bdi').textContent=registerName;
    root.append(panel);
    const [back,move]=panel.querySelectorAll('button');
    const error=panel.querySelector('[role=alert]');
    let done;
    on(panel,'cancel',event=>{if(move.disabled)event.preventDefault();});
    on(panel,'close',()=>{done=undefined;});
    on(back,'click',()=>panel.close());
    on(move,'click',async()=>{
        if(!done || move.disabled)return;
        move.disabled=back.disabled=true;
        error.textContent='';
        try{
            await resumeRegister();
            if(signal.aborted)return;
            const finish=done;
            panel.close();
            finish();
        }catch(cause){
            error.textContent=cause.message || 'Check the shift before continuing.';
        }finally{
            move.disabled=back.disabled=false;
            if(panel.open)back.focus();
        }
    });
    return (cause,notice,finish)=>{
        if(cause.uncertain || cause.response?.data?.code!=='register_unavailable')return false;
        const button=document.createElement('button');
        button.type='button';
        button.textContent='Resume shift';
        button.setAttribute('aria-haspopup','dialog');
        button.onclick=()=>{
            if(panel.open)return;
            done=finish;
            error.textContent='';
            panel.showModal();
            back.focus();
        };
        notice.replaceChildren('Register changed. Check any cash already received. ',button);
        return true;
    };
}
