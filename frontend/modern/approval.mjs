// Approval is specific to one priced cart. Keep credentials out of sale drafts.
export function mountApproval(root, on, authorize, purpose = 'discount', title = 'Approve discount', t = (_, value)=>value) {
    const dialog = document.createElement('dialog');
    dialog.id = purpose+'-approval';
    dialog.setAttribute('aria-labelledby',purpose+'-approval-title');
    dialog.innerHTML = `
        <form autocomplete="off">
          <h2 id="${purpose}-approval-title"></h2>
          <p dir="auto"></p>
          <label>Approval method<select>
            <option value="pin">Manager PIN</option>
            <option value="card">Manager card</option>
          </select></label>
          <label><span>Enter PIN</span>
            <input type="password" autocomplete="off" required autofocus inputmode="numeric">
          </label>
          <div role="alert"></div>
          <footer><button type="button" id="cancel-${purpose === 'discount' ? '' : purpose+'-'}approval">Cancel</button>
          <button class="primary" type="submit">Approve</button></footer>
        </form>`;
    root.append(dialog);
    const get = selector => dialog.querySelector(selector);
    const entry = get('input'), method = get('select'), error = get('[role=alert]');
    const submit = get('[type=submit]');
    get('label').firstChild.textContent=t('lang_modern_approval_method','Approval method');
    method.options[0].textContent=t('lang_manager_pin','Manager PIN');
    method.options[1].textContent=t('lang_modern_manager_card','Manager card');
    get('[type=button]').textContent=t('lang_cancel','Cancel');
    submit.textContent=t('lang_approve','Approve');
    let accept;
    function reset() {
        entry.value = error.textContent = '';
        entry.disabled = method.disabled = submit.disabled = false;
        entry.inputMode = method.value === 'pin' ? 'numeric' : 'text';
        get('span').textContent = method.value === 'pin' ? t('lang_modern_enter_pin','Enter PIN') : t('lang_modern_swipe_card','Swipe manager card');
    }
    function cancel() {
        accept = undefined;
        reset();
        dialog.close();
    }
    get('h2').textContent=title;
    on(get('[type=button]'),'click',cancel);
    on(dialog,'cancel',cancel);
    on(method,'change',()=>{ reset(); entry.focus(); });
    on(get('form'),'submit',async event=>{
        event.preventDefault();
        if (!accept || submit.disabled) return;
        const current = accept;
        entry.disabled = method.disabled = submit.disabled = true;
        error.textContent = t('lang_modern_check_approval','Checking approval…');
        try {
            const response = authorize(method.value,entry.value.trim());
            entry.value = '';
            const token = await response;
            if (accept !== current || !dialog.isConnected) return;
            cancel();
            current(token);
        } catch (failure) {
            if (accept !== current) return;
            reset();
            const messages = {
                403:t('lang_modern_approval_declined','Approval declined. Check the manager and try again.'),
                429:t('lang_modern_approval_wait','Too many requests. Wait before trying again.')
            };
            error.textContent = messages[failure.status] ||
                t('lang_modern_approval_connection','Could not confirm approval. Check the connection and try again.');
            entry.focus();
        }
    });
    return (summary, approved, heading=title)=>{
        get('h2').textContent=heading;
        method.value = 'pin';
        reset();
        get('p').textContent = summary;
        accept = approved;
        dialog.showModal();
    };
}
