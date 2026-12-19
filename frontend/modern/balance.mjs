import { splitEditor } from './tender.mjs';

// A receipt lookup never submits money. Only an explicit confirmation settles the bill.
export function mountBalance(root,{on,reviewBalance,settleBalance,money,locale,amounts,scale,t,busy,saved}) {
    const button=document.createElement('button');
    button.id='take-payment';
    button.textContent='Take payment';
    button.setAttribute('aria-haspopup','dialog');
    root.querySelector('.cart-heading').append(button);
    const dialog=document.createElement('dialog');
    dialog.id='balance';
    dialog.setAttribute('aria-labelledby','balance-title');
    dialog.innerHTML=`
        <h2 id="balance-title">Take payment</h2>
        <form>
            <label for="bill-number">Receipt number</label>
            <input dir="ltr" id="bill-number" maxlength="128" required autocomplete="off" spellcheck="false">
            <small>Enter the full number printed on the receipt.</small>
        </form>
        <div hidden>
            <h3 tabindex="-1"></h3>
            <ul aria-label="Items"></ul>
            <dl><dt>Bill total</dt><dd></dd><dt>Already paid</dt><dd></dd><dt>Cash due</dt><dd></dd></dl>
            <button id="balance-split-toggle" hidden aria-expanded="false" aria-controls="balance-split-panel"></button>
            <div id="balance-split-panel" hidden>
                <div></div>
                <small id="balance-split-note" role="status" dir="auto"></small>
                <strong hidden></strong>
            </div>
        </div>
        <p role="alert"></p>
        <footer><button id="cancel-balance">Cancel</button><button class="primary" id="balance-action">Find receipt</button></footer>`;
    root.append(dialog);
    const get=s=>dialog.querySelector(s);
    const form=get('form'),input=get('input'),summary=get('div'),title=get('h3');
    const back=get('footer button'),action=get('.primary'),error=get('[role=alert]');
    let recent='',attempt,loading=false,unknown=false;
    const split=splitEditor(dialog,{on,amounts,scale,money,prefix:'balance-split',refresh});
    const remainder=get('#balance-split-panel strong');
    const cancel=t('lang_cancel','Cancel');
    const cashDue=t('lang_modern_cash_due','Cash due');
    get('label[for="bill-number"]').textContent=t('lang_rd_receipt_number','Receipt number');
    get('ul').setAttribute('aria-label',t('lang_items','Items'));
    get('dl dt:nth-child(3)').textContent=t('lang_already_paid','Already paid');
    function refresh() {
        if(!attempt || unknown)return;
        const {info}=attempt;
        const manual=split.review(info.due,false);
        attempt.allocation=manual?.allocation;
        get('dl dt:last-of-type').textContent=manual ? t('lang_balance_due_2','Balance due') : cashDue;
        remainder.hidden=!manual?.allocation;
        remainder.textContent=manual?.allocation ? cashDue+' · '+money(manual.cash) : '';
        action.disabled=loading || !!(manual && !manual.allocation);
        action.textContent=(manual ? 'Confirm payments' : t('lang_modern_confirm_cash','Confirm cash'))+' '+money(info.due);
    }
    function lookup() {
        attempt=null;
        summary.hidden=true;
        form.hidden=false;
        back.textContent=cancel;
        action.textContent='Find receipt';
        input.select();
        input.focus();
    }
    on(button,'click',()=>{
        error.textContent='';
        input.value=recent;
        dialog.showModal();
        lookup();
    });
    on(dialog,'cancel',event=>{if(loading || unknown)event.preventDefault();});
    on(back,'click',()=>{
        error.textContent='';
        if(attempt)lookup();
        else dialog.close();
    });
    function review(info) {
        const isolate=(value,dir='auto')=>{
            const part=document.createElement('bdi');
            part.dir=dir;
            part.textContent=value;
            return part;
        };
        title.replaceChildren(isolate('#'+info.number,'ltr'),' · ',isolate(info.customer));
        get('ul').replaceChildren(...info.items.map(item=>{
            const row=document.createElement('li');
            const quantity=isolate(Number(item.quantity).toLocaleString(locale),'ltr');
            if(item.unit)quantity.append(' ',isolate(item.unit));
            row.append(quantity,' × ',isolate(item.name));
            return row;
        }));
        const amounts=[info.total,info.paid,info.due];
        dialog.querySelectorAll('dd').forEach((cell,i)=>{cell.textContent=money(amounts[i]);});
        attempt={info,key:crypto.randomUUID()};
        form.hidden=true;
        summary.hidden=false;
        back.textContent=t('lang_back_title','Back');
        split.reset(info.manualRevision ? info.manualMethods : []);
        refresh();
        title.focus();
    }
    async function submit() {
        if(loading || action.disabled || (!attempt && !form.reportValidity()))return;
        split.lock(true);
        loading=true;
        busy(true,unknown);
        back.disabled=action.disabled=input.disabled=true;
        error.textContent='';
        try {
            if(!attempt) {
                review(await reviewBalance(input.value.trim().replace(/^#/,'').trim()));
                return;
            }
            const {info,key,allocation}=attempt;
            const result=await settleBalance(info,key,allocation);
            recent='';
            unknown=false;
            dialog.close();
            const breakdown=Object.entries(allocation || {Cash:info.due})
                .map(([method,amount])=>'\u2068'+method+'\u2069 '+money(amount)).join(' · ');
            saved('Balance paid · \u2066#'+info.number+'\u2069 · '+breakdown+
                (result.collection_review_required?' · Check the ledger and register. Do not collect again.':''));
        } catch(err) {
            // A failed read can always be repeated or cancelled. No payment was sent.
            unknown=!!attempt && (!!err.uncertain || (unknown && err.response?.data?.submission_outcome!=='not_saved'));
            if(unknown) {
                error.textContent='Payment status unknown. Do not collect again. Check this payment or reload for recovery.';
                action.textContent='Check same payment';
            } else {
                error.textContent=err.message;
                lookup();
            }
        } finally {
            loading=false;
            busy(false,unknown);
            split.lock(unknown);
            back.disabled=unknown;
            input.disabled=action.disabled=false;
            if(dialog.open && !attempt)input.focus();
            if(unknown)action.focus();
        }
    }
    on(form,'submit',event=>{event.preventDefault();if(!attempt)submit();});
    on(action,'click',submit);
    return {button,dialog,remember(number){recent=number;}};
}
