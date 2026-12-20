// Use the same branch wall time for the native editor on every till.
// Only confirmation sends an override. "Now" leaves the server clock alone.
export function shopMinute(zone, date = new Date()) {
    const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: zone, calendar:'gregory', numberingSystem:'latn', hourCycle:'h23',
        year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit'
    }).formatToParts(date);
    const p = Object.fromEntries(parts.map(({type,value}) => [type,value]));
    return p.year+'-'+p.month+'-'+p.day+'T'+p.hour+':'+p.minute;
}

export function mountSaleTime(root, {zone, locale, on, t, onCorrected}) {
    if (!zone) return;
    try { shopMinute(zone); } catch { return; }
    const trigger = root.querySelector('#sale-time');
    const panel = document.createElement('dialog');
    panel.id = 'sale-time-editor';
    panel.setAttribute('aria-labelledby','sale-time-title');
    panel.innerHTML = `<form>
      <h2 id="sale-time-title"></h2><bdi dir="ltr"></bdi>
      <input type="datetime-local" required aria-labelledby="sale-time-title" step="60">
      <button type="button" id="sale-time-now"></button>
      <footer><button type="button"></button><button class="primary" type="submit"></button></footer>
    </form>`;
    root.append(panel);
    const label = t('lang_sale_date_time','Sale date and time');
    const now = t('lang_now','Now');
    const input = panel.querySelector('input');
    const reset = panel.querySelector('#sale-time-now');
    panel.querySelector('h2').textContent = label;
    panel.querySelector('bdi').textContent = zone;
    panel.querySelector('footer button').textContent = t('lang_cancel_title','Cancel');
    panel.querySelector('.primary').textContent = t('lang_apply','Apply');
    reset.textContent = now;
    let selection, rejected = false, unavailable = false;
    function correct(value) {
        selection = value;
        render();
        if (!rejected) return;
        rejected = false;
        onCorrected();
    }
    function render() {
        const value = selection ? new Intl.DateTimeFormat(locale, {
            dateStyle:'medium',timeStyle:'short',timeZone:'UTC'
        }).format(new Date(selection.minute+':00Z')) : now;
        trigger.textContent = label+' · ';
        const detail = document.createElement('bdi');
        detail.textContent = selection ? value+' · '+zone : value;
        trigger.append(detail);
        trigger.toggleAttribute('data-chosen',!!selection);
    }
    on(trigger,'click',()=>{
        input.max = shopMinute(zone);
        input.value = selection?.minute || input.max;
        panel.showModal();
        input.focus();
    });
    on(panel.querySelector('footer button'),'click',()=>panel.close());
    on(reset,'click',()=>{
        correct(undefined);
        panel.close();
    });
    on(panel.querySelector('form'),'submit',event=>{
        event.preventDefault();
        correct({zone,minute:input.value});
        panel.close();
    });
    return {
        open(enabled) {
            selection = undefined;
            rejected = false;
            trigger.hidden = !enabled || unavailable;
            trigger.disabled = unavailable;
            render();
        },
        get rejected() { return rejected; },
        reject(code, alert) {
            rejected = true;
            if (code !== 'sale_time_policy') return;
            // A stale editor must not offer another override for this session.
            unavailable = true;
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = now;
            button.onclick = () => {
                trigger.hidden = true;
                correct(undefined);
            };
            alert.append(' ',button);
        },
        lock(value) { trigger.disabled = value || unavailable; },
        apply(draft) { return selection ? {...draft,modern_sale_time:selection} : draft; }
    };
}
