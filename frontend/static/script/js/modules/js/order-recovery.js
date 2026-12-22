/* Review uncertain submissions using the original payload and request ID. */
(function () {
    'use strict';
    var busy = new Set(), dialog, notices = [];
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
    function entries() { return PosnicPro.sales.submissionJournal().pending(); }
    function identity(entry) { return entry.owner + ':' + entry.id; }
    function current(entry) {
        return entries().some(function (saved) { return saved.id === entry.id && saved.owner === entry.owner; });
    }
    function refresh() {
        var button = document.getElementById('desktop-pending-orders');
        if (!button) return;
        try {
            var count = entries().length;
            button.hidden = !count;
            button.textContent = t('lang_pending_submissions', 'Pending submissions') + ' (' + count + ')';
        } catch (error) {
            button.hidden = false;
            button.textContent = t('lang_pending_submissions', 'Pending submissions');
        }
        var register = document.getElementById('register-pending-orders');
        if (register) {
            register.hidden = button.hidden;
            register.textContent = button.textContent;
        }
    }
    // Keep confirmed results in the open dialog only. Neither a drawer
    // warning nor a balance warning is a reason to submit the sale again.
    function confirmed(entry, response) {
        var data = response.data || {}, messages = [];
        if (data.register_review_required === true)
            messages.push(t('lang_register_sale_review','Sale saved. Check the Cash Register entry. Do not charge again.'));
        if (data.collection_review_required === true)
            messages.push(t('lang_collection_review','Payment saved. Check the customer balance. Do not collect again.'));
        var number = data.sale_number || entry.payload.sale_number || '';
        if (!messages.length) {
            PosnicPro.alert('success', response.message || t('lang_submission_saved','Order saved'));
            return;
        }
        if (!dialog || !dialog.open) {
            PosnicPro.alert('warning', messages.join(' '));
            return;
        }
        notices.unshift({id:identity(entry), owner:entry.owner, number:number, messages:messages});
    }
    function retry(entry) {
        var key = identity(entry);
        if (busy.has(key) || PosnicPro.sales.submissionInProgress) return;
        try {
            if (!current(entry)) throw new Error(t('lang_submission_original_account','Sign in to the original account and branch to retry this order.'));
            var params = {url:entry.payload.exchangeReturn ? 'sales/modern/exchange-status' : entry.payload.settle_balance ? 'sales/modern/balance-settle' : entry.payload.settle_hold ? 'sales/modern/hold-settle' : entry.payload.hold_request === true ? 'sales/hold' : 'sales', data:JSON.stringify(entry.payload)};
            var review = entry.payload.exchangeReturn ? function (_, check) { check(); } : PosnicPro.sales.guardDiscountApproval.bind(PosnicPro.sales);
            review(params, function () {
                try {
                    // The account may have changed while approval was open.
                    if (!current(entry) || busy.has(key)) return;
                    PosnicPro.sales.submissionJournal().save(JSON.parse(params.data));
                    busy.add(key); render();
                    PosnicPro.post(params, function (response) {
                        try {
                            if (response.type !== 'success') throw new Error(response.message || t('lang_submission_save_failed','Could not save the order.'));
                            if (entry.payload.exchangeReturn && !PosnicPro.sales.submissionJournal().matchesExchange(entry.payload, response.data))
                                throw new Error(t('lang_exchange_check','Check exchange'));
                            PosnicPro.sales.submissionJournal().confirm(entry, response);
                            confirmed(entry, response);
                        } catch (error) { PosnicPro.alert('error', error.message); }
                        finally {
                            busy.delete(key); render(); refresh();
                            if (dialog && dialog.open && notices.length && notices[0].id===key)
                                dialog.querySelector('[role=alert]')?.focus();
                        }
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
    function render() {
        if (!dialog) return;
        if (!dialog.open) notices=[];
        dialog.replaceChildren();
        var heading=node('h4',t('lang_pending_submissions','Pending submissions'));
        heading.id='desktop-recovery-title';dialog.appendChild(heading);
        dialog.dir=document.documentElement.dir || 'ltr';
        try {
            var saved=entries();
            notices=notices.filter(function (notice) { return PosnicPro.sales.submissionJournal().owns(notice); });
            if (notices.length && !saved.length) heading.textContent=t('lang_submission_saved','Order saved');
            notices.forEach(function (notice) {
                var result=node('div',undefined,'border rounded p-3 mb-3');
                result.setAttribute('role','alert');
                result.tabIndex=-1;
                result.style.cssText='overflow-wrap:anywhere;border-inline-start:4px solid var(--theme-primary-color,#506fe4)!important;outline-offset:2px';
                if (notice.number) {
                    var reference=node('strong');
                    reference.appendChild(node('bdi','#'+notice.number));
                    result.appendChild(reference);
                }
                notice.messages.forEach(function (text) { result.appendChild(node('p',text)); });
                dialog.appendChild(result);
            });
            if (saved.some(function(entry){return !entry.payload.settle_hold;})) dialog.appendChild(node('p',t('lang_review_pending_submissions','These orders may already be saved. Retry checks the original request without creating another order.'),'text-muted'));
            else if (!saved.length && !notices.length) dialog.appendChild(node('p',t('lang_no_pending_submissions','No pending submissions.')));
            saved.forEach(function(entry){
                var section=node('section',undefined,'border rounded p-3 mb-3');
                var title=node('h5',entry.payload.exchangeReturn ? t('lang_exchange_items','Exchange items')+' #'+entry.payload.originalNumber : entry.payload.settle_balance ? t('lang_payment','Payment')+' #'+entry.payload.sale_number : entry.payload.settle_hold ? t('lang_payment','Payment') : entry.payload.hold_request === true ? t('lang_hold_sale','Hold sale') : entry.payload.table_number ? t('lang_table','Table')+' '+entry.payload.table_number : t('lang_printsale','Sale'));
                if (entry.payload.settle_hold && entry.payload.sale_number) {
                    title.appendChild(document.createTextNode(' '));
                    title.appendChild(node('bdi','#'+entry.payload.sale_number));
                }
                section.appendChild(title);
                var attempted=entry.payload.settle_hold && entry.payload.attemptedAt;
                var date=new Date(attempted || entry.createdAt);
                var stamp=node('p');
                try { stamp.textContent=date.toLocaleString(document.documentElement.lang || undefined); }
                catch (invalidLocale) { stamp.textContent=date.toLocaleString(); }
                stamp.dir='auto';
                section.appendChild(stamp);
                if (entry.payload.settle_hold)
                    section.appendChild(node('p',t('lang_modern_sale_unknown','Sale status unknown. Do not collect payment again. Retry the same sale.')));
                if (entry.payload.exchangeSplit && entry.payload.exchangeSplit.wallet) {
                    section.appendChild(node('p',t('lang_exchange_wallet_check','Check cash and the original wallet. Do not repeat the exchange.')));
                } else if (entry.payload.exchangeSplit) {
                    section.appendChild(node('p',t('lang_exchange_split_check','Check cash and terminal records. Do not repeat any payment or refund.')));
                } else if (entry.payload.exchangeReturn && entry.payload.exchangeReturn.method === 'Card') {
                    section.appendChild(node('p',t('lang_exchange_terminal_check','Check both terminal records. Do not repeat the refund or payment.')));
                    section.appendChild(node('p',t('lang_exchange_credit','Return credit')+': '+String(entry.payload.exchangeCredit)));
                }
                var list=node('ul');
                (entry.payload.items||[]).forEach(function(item){
                    list.appendChild(node('li',String(item.item_quantity||item.quantity||1)+' × '+String(item.item_name||item.name||item.item_id||'')+(item.item_description||item.item_note ? ' · '+String(item.item_description||item.item_note) : '')));
                });section.appendChild(list);
                section.appendChild(node('p',t('lang_total','Total')+': '+String(entry.payload.sales_total)));
                var send=node('button',entry.payload.exchangeReturn ? t('lang_exchange_check','Check exchange') : t('lang_retry','Retry'),'btn btn-primary');send.type='button';send.disabled=busy.has(identity(entry));
                send.addEventListener('click',function(){retry(entry);});section.appendChild(send);dialog.appendChild(section);
            });
        } catch(error) { dialog.appendChild(node('p',error.message,'text-danger')); }
        var close=node('button',t('lang_close','Close'),'btn btn-secondary');close.type='button';close.addEventListener('click',function(){dialog.close();});dialog.appendChild(close);
    }
    function show(event) {
        if(!dialog){
            dialog=node('dialog');dialog.id='desktop-order-recovery';dialog.setAttribute('aria-labelledby','desktop-recovery-title');
            dialog.style.cssText='width: min(600px, calc(100% - 32px));max-height:85vh;overflow:auto;border:1px solid var(--theme-border-color,#adb5bd);color:var(--theme-text-primary,#222);background:var(--theme-card-bg,#fff);border-radius:12px;padding:clamp(12px,4vw,24px);overflow-wrap:anywhere;';
            dialog.addEventListener('close',function(){
                if (dialog.open) return;
                notices=[];
                dialog.replaceChildren();
                // Once confirmed, the triggering button can disappear.
                var picker=dialog.closest('#salesRegisterModal.show');
                if (picker && picker.querySelector('#register-pending-orders').hidden)
                    picker.querySelector('#sales_choose_register_model').focus();
            });
        }
        // Keep the native dialog inside the active Bootstrap focus trap.
        var parent=event && event.currentTarget && event.currentTarget.closest('#salesRegisterModal .modal-content');
        if (!dialog.open) (parent || document.body).appendChild(dialog);
        render();if(!dialog.open)dialog.showModal();
    }
    PosnicPro.orderRecovery={refresh:refresh,show:show,retry:retry};
    $(function(){
        var title=document.querySelector('#sales_new .page-title');
        if(!title)return;
        var button=node('button','','btn btn-outline-secondary btn-sm');button.type='button';button.id='desktop-pending-orders';button.hidden=true;
        button.addEventListener('click',show);
        var register=document.getElementById('register-pending-orders');
        if (register) register.addEventListener('click',show);
        var actions=document.getElementById('sale-header-actions');
        if(actions)actions.insertBefore(button,actions.firstChild);else title.appendChild(button);
        refresh();
        // The branch language may finish loading after the first row count.
        if (PosnicPro.i18n && PosnicPro.i18n.ready) PosnicPro.i18n.ready.then(refresh);
    });
    window.addEventListener('storage',function(){refresh();if(dialog && dialog.open)render();});
    window.addEventListener('hashchange',function(){if(dialog && dialog.open)dialog.close();refresh();});
})();
