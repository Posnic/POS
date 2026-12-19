// Approval is specific to one priced cart. Keep credentials out of sale drafts.
export function mountApproval(root, on, authorize) {
    const dialog = document.createElement('dialog');
    dialog.id = 'discount-approval';
    dialog.setAttribute('aria-labelledby','approval-title');
    dialog.innerHTML = `
        <form autocomplete="off">
          <h2 id="approval-title">Approve order discount</h2>
          <p></p>
          <label>Approval method<select>
            <option value="pin">Manager PIN</option>
            <option value="card">Manager card</option>
          </select></label>
          <label><span>Enter PIN</span>
            <input type="password" autocomplete="off" required autofocus inputmode="numeric">
          </label>
          <div role="alert"></div>
          <footer><button type="button" id="cancel-approval">Cancel</button>
          <button class="primary" type="submit">Approve</button></footer>
        </form>`;
    root.append(dialog);
    const get = selector => dialog.querySelector(selector);
    const entry = get('input'), method = get('select'), error = get('[role=alert]');
    const submit = get('[type=submit]');
    let accept;
    function reset() {
        entry.value = error.textContent = '';
        entry.disabled = method.disabled = submit.disabled = false;
        entry.inputMode = method.value === 'pin' ? 'numeric' : 'text';
        get('span').textContent = method.value === 'pin' ? 'Enter PIN' : 'Swipe manager card';
    }
    function cancel() {
        accept = undefined;
        reset();
        dialog.close();
    }
    on(get('#cancel-approval'),'click',cancel);
    on(dialog,'cancel',cancel);
    on(method,'change',()=>{ reset(); entry.focus(); });
    on(get('form'),'submit',async event=>{
        event.preventDefault();
        if (!accept || submit.disabled) return;
        const current = accept;
        entry.disabled = method.disabled = submit.disabled = true;
        error.textContent = 'Checking approval…';
        try {
            const response = authorize(method.value,entry.value.trim());
            entry.value = '';
            const token = await response;
            if (accept !== current) return;
            cancel();
            current(token);
        } catch (failure) {
            if (accept !== current) return;
            reset();
            const messages = {
                403:'Approval declined. Check the manager and try again.',
                429:'Too many requests. Wait before trying again.'
            };
            error.textContent = messages[failure.status] ||
                'Could not confirm approval. Check the connection and try again.';
            entry.focus();
        }
    });
    return (summary, approved)=>{
        method.value = 'pin';
        reset();
        get('p').textContent = summary;
        accept = approved;
        dialog.showModal();
    };
}
