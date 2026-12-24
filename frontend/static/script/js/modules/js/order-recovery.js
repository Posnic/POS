/* Review uncertain submissions using the original payload and request ID. */
(function () {
    'use strict';
    var busy = new Set(), dialog, renderedOrders;
    function t(key, fallback) { return String(PosnicPro.i18n ? PosnicPro.i18n.t(key, fallback) : fallback).replace(/&nbsp;/g, ' '); }
    function node(tag, text, className) {
        var el = document.createElement(tag);
        if (text !== undefined) el.textContent = text;
        if (className) el.className = className;
        if (/^h[1-6]$/.test(tag)) el.style.color = 'inherit';
        if (tag === 'button') el.style.minHeight = '44px';
        if (tag === 'li') el.dir = 'auto';
        return el;
    }
    // The recovery link can open before the language pack finishes loading.
    // Let the existing translator update only text, without replacing focused controls.
    // Keep the key and English fallback first for the translation catalog.
    function text(key, fallback, tag, className) {
        var el=node(tag, PosnicPro.i18n && PosnicPro.i18n.apply ? fallback : t(key,fallback), className);
        el.setAttribute('data-t',key);
        return el;
    }
    function entries() { return PosnicPro.sales.submissionJournal().pending(); }
    function identity(entry) { return entry.owner + ':' + entry.id; }
    function current(entry) {
        return entries().some(function (saved) { return saved.id === entry.id && saved.owner === entry.owner && saved.operation === entry.operation; });
    }
    function refresh() {
        var button = document.getElementById('desktop-pending-orders');
        if (!button) return;
        try {
            var saved = entries(), count = saved.length;
            button.hidden = !count;
            button.textContent = t('lang_pending_submissions', 'Pending submissions') + ' (' + count + ')';
            return saved;
        } catch (error) {
            button.hidden = false;
            button.textContent = t('lang_pending_submissions', 'Pending submissions');
        }
    }
    function retry(entry) {
        var key = identity(entry);
        if (busy.has(key) || PosnicPro.sales.submissionInProgress) return;
        try {
            if (!current(entry)) throw new Error(t('lang_submission_original_account','Sign in to the original account and branch to retry this order.'));
            var holding = entry.operation === 'hold';
            var params = {url:holding ? 'sales/hold' : 'sales', data:JSON.stringify(entry.payload)};
            PosnicPro.sales.guardDiscountApproval(params, function () {
                try {
                    // The account may have changed while approval was open.
                    if (!current(entry) || busy.has(key)) return;
                    var journal = PosnicPro.sales.submissionJournal();
                    var saved = holding ? journal.saveHold(JSON.parse(params.data)) : journal.save(JSON.parse(params.data));
                    if (saved.state !== 'pending') return;
                    busy.add(key); render();
                    PosnicPro.post(params, function (response) {
                        try {
                            if (response.type !== 'success') throw new Error(response.message || t('lang_submission_save_failed','Could not save the order.'));
                            PosnicPro.sales.submissionJournal().confirm(entry, response);
                            PosnicPro.alert('success', response.message || t('lang_submission_saved','Order saved'));
                        } catch (error) { PosnicPro.alert('error', error.message); }
                        finally { busy.delete(key); render(); refresh(); }
                    }, function (xhr) {
                        try {
                            var response = xhr && xhr.responseJSON;
                            if (!response && xhr && xhr.responseText) response = JSON.parse(xhr.responseText);
                            if (PosnicPro.sales.submissionJournal().reject(entry, response)) PosnicPro.sales.resetOrderRequest();
                        } catch (error) { PosnicPro.alert('error', error.message); }
                        busy.delete(key); render(); refresh();
                    });
                } catch (error) { busy.delete(key); render(); PosnicPro.alert('error', error.message); }
            });
        } catch (error) { PosnicPro.alert('error', error.message); }
    }
    function setting(name) {
        try { return PosnicPro.local && PosnicPro.local.get(name) || undefined; }
        catch (error) { return undefined; }
    }
    function reviewLocale() {
        var language=setting('language_code') || document.documentElement.lang;
        try { return language ? Intl.getCanonicalLocales(language.replace(/_/g,'-'))[0] : undefined; }
        catch (error) { return undefined; }
    }
    function timestamp(createdAt, locale) {
        var date=new Date(createdAt);
        if (!Number.isFinite(date.getTime())) return node('span','');
        var time=node('time');
        time.dateTime=date.toISOString();
        var zone=setting('timezone');
        var options={dateStyle:'medium',timeStyle:'long'};
        if (zone && zone!=='null' && zone!=='undefined') options.timeZone=zone;
        try { time.textContent=new Intl.DateTimeFormat(locale,options).format(date); }
        catch (error) {
            // A malformed branch setting must not block review or silently imply branch time.
            options.timeZone='UTC';
            time.textContent=new Intl.DateTimeFormat(locale,options).format(date);
        }
        return time;
    }
    function amount(entry, locale) {
        var raw=String(entry.payload.sales_total), money=entry.money;
        // Older requests have no currency snapshot. Never guess from the current branch.
        if (!money || !Number.isInteger(money.digits) || money.digits<0 || money.digits>6 ||
            typeof money.currency!=='string' || !/^[A-Z]{3}$/.test(money.currency) || !/^-?\d+(\.\d+)?$/.test(raw)) return raw;
        var fraction=raw.split('.')[1] || '';
        if (/[1-9]/.test(fraction.slice(money.digits)) || raw.replace(/[-.]/g,'').length>15) {
            return money.currency+' '+raw;
        }
        return new Intl.NumberFormat(locale,{style:'currency',currency:money.currency,
            minimumFractionDigits:money.digits,maximumFractionDigits:money.digits}).format(Number(raw));
    }
    function focusTitle() {
        var heading=dialog.querySelector('#desktop-recovery-title');
        heading.tabIndex=-1;
        heading.focus();
    }
    function render() {
        if (!dialog) return;
        renderedOrders=undefined;
        dialog.replaceChildren();
        var heading=text('lang_pending_submissions','Pending submissions','h4');
        heading.id='desktop-recovery-title';dialog.appendChild(heading);
        dialog.dir=document.documentElement.dir || 'ltr';
        dialog.appendChild(text('lang_review_pending_submissions','These orders may already be saved. Retry checks the original request without creating another order.','p','text-muted'));
        try {
            var saved=entries(), locale=reviewLocale();
            renderedOrders=JSON.stringify(saved.map(identity));
            if (!saved.length) dialog.appendChild(text('lang_no_pending_submissions','No pending submissions.','p'));
            saved.forEach(function(entry){
                var section=node('section',undefined,'border rounded p-3 mb-3');
                if (entry.operation === 'hold') {
                    section.appendChild(text('lang_hold_sale','Hold Sale','h5'));
                } else if (entry.payload.table_number) {
                    var table=node('h5');
                    table.append(text('lang_table','Table','span'),' ',node('bdi',entry.payload.table_number));
                    section.appendChild(table);
                } else section.appendChild(text('lang_printsale','Sale','h5'));
                var when=node('p');
                when.appendChild(timestamp(entry.createdAt,locale));
                section.appendChild(when);
                var list=node('ul');
                (entry.payload.items||[]).forEach(function(item){
                    list.appendChild(node('li',String(item.item_quantity||item.quantity||1)+' × '+String(item.item_name||item.name||item.item_id||'')+(item.item_description||item.item_note ? ' · '+String(item.item_description||item.item_note) : '')));
                });section.appendChild(list);
                var total=node('p');
                total.append(text('lang_total','Total','span'),': ');
                total.appendChild(node('bdi',amount(entry,locale)));
                section.appendChild(total);
                var send=text('lang_retry','Retry','button','btn btn-primary');send.type='button';send.disabled=busy.has(identity(entry));
                send.addEventListener('click',function(){retry(entry);});section.appendChild(send);dialog.appendChild(section);
            });
        } catch(error) { dialog.appendChild(node('p',error.message,'text-danger')); }
        var close=text('lang_close','Close','button','btn btn-secondary');close.type='button';close.addEventListener('click',function(){dialog.close();});dialog.appendChild(close);
        if(PosnicPro.i18n && PosnicPro.i18n.apply)PosnicPro.i18n.apply(dialog);
    }
    function show() {
        if(!dialog){
            dialog=node('dialog');dialog.id='desktop-order-recovery';dialog.setAttribute('aria-labelledby','desktop-recovery-title');
            dialog.style.cssText='width: min(600px, calc(100% - 32px));max-height:85vh;overflow:auto;border:1px solid var(--theme-border-color,#adb5bd);color:var(--theme-text-primary,#222);background:var(--theme-card-bg,#fff);border-radius:12px;padding:24px;';
            document.body.appendChild(dialog);
        }
        render();if(!dialog.open)dialog.showModal();
    }
    PosnicPro.orderRecovery={refresh:refresh,show:show,retry:retry};
    $(function(){
        var title=document.querySelector('#sales_new .page-title');
        if(!title)return;
        var button=node('button','','btn btn-outline-secondary btn-sm');button.type='button';button.id='desktop-pending-orders';button.hidden=true;
        button.addEventListener('click',show);
        var actions=document.getElementById('sale-header-actions');
        if(actions)actions.insertBefore(button,actions.firstChild);else title.appendChild(button);
        refresh();
        // The keyboard till links here only for an interrupted checkout.
        // Consume the review request once. Never retry on navigation.
        var url=new URL(window.location.href);
        if(url.hash==='#/sales/new' && url.searchParams.get('reviewPending')==='1'){
            url.searchParams.delete('reviewPending');
            window.history.replaceState(window.history.state,'',url.href);
            if(!button.hidden && !document.querySelector('dialog[open]')){
                show();
                focusTitle();
            }
        }
    });
    window.addEventListener('storage',function(){
        var saved=refresh();
        // Keep the focused control intact unless the scoped pending requests changed.
        if(!dialog || !dialog.open || (saved && renderedOrders===JSON.stringify(saved.map(identity))))return;
        render();
        focusTitle();
    });
    window.addEventListener('hashchange',function(){if(dialog && dialog.open)dialog.close();refresh();});
})();
