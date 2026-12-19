// A receipt lookup never submits money. Only the explicit cash action can settle a bill.
export function mountBalance(root,{on,reviewBalance,settleBalance,money,locale,busy,saved}) {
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
        </div>
        <p role="alert"></p>
        <footer><button>Cancel</button><button class="primary" id="balance-action">Find receipt</button></footer>`;
    root.append(dialog);
    const get=s=>dialog.querySelector(s);
    const form=get('form'),input=get('input'),summary=get('div'),title=get('h3');
    const back=get('footer button'),action=get('.primary'),error=get('[role=alert]');
    let recent='',attempt,loading=false,unknown=false;
    function lookup() {
        attempt=null;
        summary.hidden=true;
        form.hidden=false;
        back.textContent='Cancel';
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
        back.textContent='Back';
        action.textContent='Confirm cash '+money(info.due);
        title.focus();
    }
    async function submit() {
        if(loading || (!attempt && !form.reportValidity()))return;
        loading=true;
        busy(true,unknown);
        back.disabled=action.disabled=input.disabled=true;
        error.textContent='';
        try {
            if(!attempt) {
                review(await reviewBalance(input.value.trim().replace(/^#/,'').trim()));
                return;
            }
            const {info,key}=attempt;
            const result=await settleBalance(info,key);
            recent='';
            unknown=false;
            dialog.close();
            saved('Balance paid · \u2066#'+info.number+'\u2069 · Cash '+money(info.due)+
                (result.collection_review_required?' · Check the ledger and register. Do not collect again.':''));
        } catch(err) {
            unknown=!!err.uncertain || (unknown && err.response?.data?.submission_outcome!=='not_saved');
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
