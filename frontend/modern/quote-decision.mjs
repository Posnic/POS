// Deletion is a separate permission and command. Never infer success
// from a lost reply or repeat a command when reopening the quotation.
export function offerDecision({detail,q,node,t,buyer,amount,state,validity,signal,submit}){
    const choices=[
        ['accept',t('lang_quote_accept','Mark accepted'),
            t('lang_quote_accept_effect','This locks the prices and stops further edits. You can still convert this quote.')],
        ['decline',t('lang_quote_decline','Mark declined'),
            t('lang_quote_decline_effect','Record that the customer declined. This closes the quote and prevents conversion.')],
        ['cancel',t('lang_quote_cancel','Cancel quote'),
            t('lang_quote_cancel_effect','Withdraw this quote. It can no longer be accepted or converted.')]
    ];
    if(q.canDelete)choices.push(['delete',t('lang_quote_delete','Delete quote'),
        t('lang_quote_delete_effect','This permanently deletes the quote. Shared copies remain. To keep a record, cancel the quote instead.')]);
    const actions=node('div','');
    actions.className='quote-edit-actions';
    for(const [decision,label,effect] of choices){
        const trigger=node('button',label);
        trigger.id='quote-'+decision;
        trigger.setAttribute('aria-haspopup','dialog');
        actions.append(trigger);
        trigger.onclick=()=>{
            if(detail.querySelector('#quote-decision'))return;
            const dialog=node('dialog','');
            dialog.id='quote-decision';
            const title=node('h2',label);
            title.id='quote-decision-title';
            const info=node('p','');
            info.id='quote-decision-info';
            const name=node('bdi',buyer);
            const code=node('bdi',q.number);
            code.dir='ltr';
            const reference=node('span','');
            reference.append(code,node('bdi',amount));
            info.append(reference,name,'\n',state);
            if(validity)info.append(' · ',validity);
            const consequence=node('p',effect);
            consequence.id='quote-decision-effect';
            consequence.dir='auto';
            dialog.setAttribute('aria-labelledby',title.id);
            dialog.setAttribute('aria-describedby',info.id+' '+consequence.id);
            const buttons=node('div','');
            buttons.className='quote-edit-actions';
            const keep=node('button',t('lang_go_back','Go back'));
            keep.id='quote-keep';
            keep.autofocus=true;
            const confirm=node('button',label);
            confirm.id='quote-confirm';
            if(decision==='delete'){
                confirm.textContent=t('lang_quote_delete_confirm','Delete permanently');
                keep.textContent=t('lang_quote_keep','Keep quote');
            }else confirm.className='primary';
            buttons.append(keep,confirm);
            dialog.append(title,info,consequence,buttons);
            detail.append(dialog);
            function dismiss(){
                dialog.close();
                dialog.remove();
                signal.removeEventListener('abort',dismiss);
            }
            signal.addEventListener('abort',dismiss,{once:true});
            keep.onclick=()=>{
                dismiss();
                trigger.focus();
            };
            dialog.oncancel=e=>{e.preventDefault();keep.click();};
            dialog.onkeydown=e=>{
                if(e.key==='Escape'){
                    e.preventDefault();
                    e.stopPropagation();
                    if(!e.repeat)keep.click();
                }
            };
            confirm.onclick=()=>{
                if(!dialog.open)return;
                dismiss();
                submit(decision);
            };
            dialog.showModal();
            keep.focus();
        };
    }
    detail.append(actions);
}
