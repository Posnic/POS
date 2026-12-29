import { customerLabels } from './layout.labels.mjs';

const nameKey = row => String(row.name || '').trim().replace(/\s+/gu, ' ').normalize().toLowerCase();
const digits = row => Array.from(String(row.phone || '').replace(/[^\p{Decimal_Number}]/gu, ''));

// The optional flag accounts for the previous and next page without
// sending their customer data. Older servers still work within a page.
export function customerMatch(person, matches = []) {
    const name = nameKey(person);
    const peers = matches.filter(row => row.id !== person.id && nameKey(row) === name);
    if (!peers.length && !person.nameMatch) return '';
    const tail = row => digits(row).slice(-4).map(c => phoneNumerals.get(c) ?? c).join('');
    const phone = digits(person);
    if (person.nameMatch === 'check' || phone.length <= 4 ||
        peers.some(row => tail(row) === tail(person))) return 'check';
    return 'phone';
}

export function customerPhoneCue(person, matches = []) {
    const phone = digits(person);
    if (phone.length <= 4 || (nameKey(person) && customerMatch(person, matches) !== 'phone')) return '';
    return '\u2066•••• ' + phone.slice(-4).join('') + '\u2069';
}

// Keep the operator's formatting while editing. Only the submitted phone
// uses the customer API's ASCII digit format. Never add a country prefix.
const phoneNumerals=new Map();
for(const row of ['٠١٢٣٤٥٦٧٨٩','۰۱۲۳۴۵۶۷۸۹','０１２３４５６７８９','०१२३४५६७८९','০১২৩৪৫৬৭৮৯','௦௧௨௩௪௫௬௭௮௯']){
    Array.from(row).forEach((digit,i)=>phoneNumerals.set(digit,String(i)));
}
function phoneForCheckout(value){
    return Array.from(value,c=>phoneNumerals.get(c)??c).join('')
        .replace(/[\s().\u2010\u2011-]/gu,'').replace(/^＋/u,'+');
}

const optionalFields = ['phone','email','date_of_birth','address','city'];

// Keep the historical name when present. A link with no name is still
// distinct from a walk-in. No live customer lookup is needed here.
export function historyCustomer(record,t) {
    const name=String(record.customer_name || '').trim();
    if (name && name!=='Walk-In-Customer') return name;
    return record.customer_linked===true ? t('lang_customer','Customer') : t('lang_walk_in_customer','Walk-in');
}

export function fieldsForCheckout(fields) {
    const result = [{key:'name',required:true}];
    for (const key of optionalFields) {
        const required = fields.includes(key+':required');
        if (required || fields.includes(key)) result.push({key,required});
    }
    return result;
}

export function mountCustomer(root,{fields,allowDeferred=true,create,on,picker,select,search,edit,current,issue,t}) {
    const add=document.createElement('button');
    add.id='new-customer';
    add.type='button';
    add.textContent=t('lang_new_customer','Add customer');
    add.setAttribute('aria-haspopup','dialog');
    picker.querySelector('#cancel-find').before(add);
    const dialog=document.createElement('dialog');
    dialog.id='customer-entry';
    dialog.setAttribute('aria-labelledby','new-person');
    dialog.innerHTML=`<form novalidate autocomplete="off">
        <h2 id="new-person">Add customer</h2>
        <div class="customer-fields"></div>
        <label class="customer-option" hidden><input type="checkbox" id="shared-phone"></label>
        <label class="customer-option" hidden><input type="checkbox" id="defer-customer">Save with this sale</label>
        <p id="customer-effect"></p>
        <p role="alert" id="customer-error"></p>
        <footer><button id="cancel-customer" type="button">Cancel</button>
            <button id="save-customer" class="primary"></button></footer>
    </form>`;
    root.append(dialog);
    const get=selector=>dialog.querySelector(selector);
    const form=get('form'),save=get('#save-customer'),cancel=get('#cancel-customer');
    const shared=get('#shared-phone'),defer=get('#defer-customer'),effect=get('#customer-effect'),error=get('#customer-error');
    const labels=customerLabels(t);
    shared.after(document.createTextNode(labels.shared));
    const names={
        name:t('lang_name_title','Name'),phone:t('lang_phone_title','Phone'),email:t('lang_email_title','Email'),
        date_of_birth:t('lang_date_of_birth','Date of birth'),address:t('lang_address_title','Address'),city:t('lang_city_title','City')
    };
    const inputs=new Map();
    let canDefer;
    function configure(choices) {
        const config=fieldsForCheckout(choices);
        const next=new Map();
        get('.customer-fields').replaceChildren();
        canDefer=allowDeferred && !config.some(({key,required})=>required && ['city','date_of_birth'].includes(key));
        for (const {key,required} of config) {
            const label=document.createElement('label'),input=document.createElement('input');
            label.textContent=names[key]+(required?' ('+t('lang_rd_required','Required')+')':'');
            input.id='new-'+key;
            input.name=key;
            input.type=({phone:'tel',email:'email',date_of_birth:'date'})[key] || 'text';
            input.required=required;
            input.maxLength=({name:100,phone:40,email:250,address:500})[key] || 100;
            label.append(input);
            if(inputs.has(key))input.value=inputs.get(key).value;
            next.set(key,input);
            get('.customer-fields').append(label);
        }
        inputs.clear();
        for(const [key,input] of next)inputs.set(key,input);
        fields=choices;
    }
    configure(fields);
    let pending=false,uncertain=false,fromPicker=false;
    const value=key=>inputs.get(key)?.value.trim() || '';
    function refresh() {
        shared.parentElement.hidden=!value('phone');
        if (!value('phone')) shared.checked=false;
        const full=!!(value('city') || value('date_of_birth') || shared.checked);
        defer.parentElement.hidden=!canDefer;
        defer.disabled=full && !defer.checked;
        if (full && defer.checked) {
            effect.textContent='These details need a saved customer. Clear “Save with this sale” to save now.';
            save.disabled=true;
            return;
        }
        save.disabled=false;
        effect.textContent=defer.checked ? 'This customer will be created when the sale is recorded.' :
            labels.now;
        save.textContent=defer.checked?'Use for this sale':labels.save;
    }
    function clearIssue() {
        error.textContent='';
        for(const input of inputs.values()){
            input.removeAttribute('aria-invalid');
            input.removeAttribute('aria-describedby');
        }
    }
    function invalid(input,message) {
        clearIssue();
        input.setAttribute('aria-describedby','customer-error');
        input.closest('label').after(error);
        error.textContent=message;
        input.setAttribute('aria-invalid','true');
        input.focus();
        if (error.getBoundingClientRect().bottom > get('footer').getBoundingClientRect().top ||
            input.getBoundingClientRect().top < dialog.getBoundingClientRect().top)
            input.scrollIntoView({block:'center'});
    }
    function lock(state) {
        for (const control of form.elements) control.disabled=state;
        form.setAttribute('aria-busy',String(state));
        if (!state) refresh();
    }
    function leave() {
        if (pending) return;
        dialog.close();
        // Native dialog close restores the control that opened it, including
        // the scanner for F3. Fall back only if the control disappeared.
        if (!root.contains(document.activeElement)) {
            (picker.open ? search : root.querySelector('#choose-customer')).focus();
        }
    }
    function open(draft) {
        if (dialog.open || pending) return;
        fromPicker=picker.open;
        form.reset();
        uncertain=false;
        form.removeAttribute('data-uncertain');
        save.hidden=false;
        effect.hidden=false;
        cancel.removeAttribute('aria-describedby');
        clearIssue();
        cancel.textContent=t('lang_cancel','Cancel');
        get('#new-person').textContent=draft ? edit.textContent : add.textContent;
        const query=fromPicker ? search.value.trim() : '';
        if(draft){
            for(const [key,control] of inputs)control.value=draft[key] || '';
            defer.checked=true;
        }else if(query){
            // Infer only the destination, never permission to store a contact.
            // Keep the original lookup intact behind this form on cancellation.
            const key=/^[^@\s]+@[^@\s]+$/u.test(query)?'email':
                /^\+?[0-9]{6,}$/.test(phoneForCheckout(query))?'phone':'name';
            const target=inputs.get(key);
            if(target)target.value=query;
        }
        lock(false);
        dialog.showModal();
        // Match the native calendar indicator to the actual painted custom theme.
        const date=inputs.get('date_of_birth');
        if (date) {
            const rgb=getComputedStyle(date).backgroundColor.match(/^rgb\((\d+), (\d+), (\d+)\)$/);
            if (rgb) date.style.colorScheme=rgb[1]*.2126+rgb[2]*.7152+rgb[3]*.0722<128?'dark':'light';
        }
        const problem=draft && issue();
        const control=problem && inputs.get(problem.field);
        if (control) {
            invalid(control,problem.message);
            control.select();
        } else {
            if (problem) error.textContent=problem.message;
            inputs.get('name').focus();
            inputs.get('name').select();
        }
    }
    on(add,'click',()=>open());
    on(edit,'click',()=>open(current()));
    on(cancel,'click',()=>{
        if (!uncertain) return leave();
        const query=value('name');
        dialog.close();
        if (!picker.open) picker.showModal();
        search.value=query;
        search.dispatchEvent(new Event('input',{bubbles:true}));
        search.focus();
    });
    on(dialog,'cancel',event=>{event.preventDefault();cancel.click();});
    on(form,'input',event=>{
        const invalidInput=get('input[aria-invalid=true]');
        if(!invalidInput || event.target===invalidInput)clearIssue();
        refresh();
    });
    on(form,'keydown',event=>{
        // A held key must not confirm a changed form or dismiss recovery.
        if(event.key==='Enter' && event.repeat)event.preventDefault();
    });
    on(form,'submit',async event=>{
        event.preventDefault();
        if (pending || uncertain || !dialog.open || save.disabled) return;
        const data={};
        for (const [key,input] of inputs) {
            let text=value(key);
            if (input.required && !text) return invalid(input,key==='name'
                ? t('lang_enter_a_customer_name','Enter a customer name.')
                : names[key]+' · '+t('lang_rd_required','Required'));
            if (!input.validity.valid) return invalid(input,input.validationMessage);
            if (!text) continue;
            if (key==='phone') {
                text=phoneForCheckout(text);
                if (!/^\+?[0-9]{10,15}$/.test(text))
                    return invalid(input,'Enter 10 to 15 digits, including the country code if needed.');
            }
            data[key]=text;
        }
        if (shared.checked && data.phone) data.allow_shared_phone=true;
        get('footer').before(error);
        const deferred=defer.checked;
        pending=true;
        clearIssue();
        lock(true);
        save.textContent=deferred?'Adding…':labels.saving;
        try {
            const person=deferred ? {id:'',name:data.name,draft:data} : await create(data,fields);
            dialog.close();
            select(person);
            root.querySelector('#product-query').focus();
        } catch (e) {
            uncertain=!!e.uncertain;
            if (uncertain) {
                // The server may have committed. Offer lookup as the only next step.
                form.setAttribute('data-uncertain','');
                get('#new-person').textContent=t('lang_customer','Customer');
                effect.hidden=true;
                save.hidden=true;
                error.textContent=labels.uncertain;
                cancel.disabled=false;
                cancel.textContent=labels.find;
                cancel.setAttribute('aria-describedby','customer-error');
                cancel.focus();
                error.scrollIntoView({block:'center'});
            } else if(e.response?.code==='CHECKOUT_FIELDS_CHANGED' && Array.isArray(e.response.fields)){
                const changes=[];
                const next=e.response.fields;
                for(const key of optionalFields){
                    const prev=fields.find(item=>item.split(':')[0]===key);
                    const choice=next.find(item=>item.split(':')[0]===key);
                    if(choice===prev)continue;
                    const status=!choice ? t('lang_hidden','Hidden') :
                        choice.endsWith(':required') ? t('lang_rd_required','Required') :
                        prev ? t('lang_optional','(optional)') : t('lang_added','Added');
                    changes.push(names[key]+' · '+status);
                }
                configure(next);
                lock(false);
                const missing=[...inputs.values()].find(input=>input.required && !input.value.trim());
                const review=[t('lang_review_the_changes_before_confirming','Review the changes before confirming.'),
                    ...changes].join('\n');
                if(missing) invalid(missing,review);
                else {
                    error.textContent=review;
                    save.focus();
                }
            } else {
                lock(false);
                if(e.response?.code==='CHECKOUT_FIELDS_UNAVAILABLE'){
                    error.textContent=t('lang_could_not_load_try_again','Could not load - try again.');
                    cancel.focus();
                    return;
                }
                const key=/phone/i.test(e.message)?'phone':/email/i.test(e.message)?'email':'name';
                invalid(inputs.get(key) || inputs.get('name'),e.message);
            }
        } finally {
            pending=false;
            form.setAttribute('aria-busy','false');
        }
    });
    on(dialog,'close',()=>{if (!dialog.open) form.reset();});
    return dialog;
}
