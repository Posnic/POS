/* Review uncertain submissions using the original payload and request ID. */
(function () {
    'use strict';
    var busy = new Set(), dialog, renderedOrders, fromTill = false;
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
    function entries() { return PosnicPro.sales.submissionJournal().pending(true); }
    function active(entry) { return !entry.hidden; }
    function signature(saved) {
        return JSON.stringify(saved.map(function(entry){return [identity(entry), !!entry.hidden];}));
    }
    function identity(entry) { return entry.owner + ':' + entry.id; }
    function current(entry) {
        return entries().some(function (saved) { return !saved.hidden && saved.id === entry.id && saved.owner === entry.owner && saved.operation === entry.operation; });
    }
    function refresh() {
        var button = document.getElementById('desktop-pending-orders');
        if (!button) return;
        try {
            var saved = entries(), count = saved.filter(active).length;
            button.hidden = !saved.length;
            button.textContent = t('lang_pending_submissions', 'Pending submissions') + ' (' + count + ')';
            if (!count && saved.length) button.textContent += ' · ' + t('lang_hidden','Hidden') + ' (' + saved.length + ')';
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
                        var completed=false;
                        try {
                            if (response.type !== 'success') throw new Error(response.message || t('lang_submission_save_failed','Could not save the order.'));
                            PosnicPro.sales.submissionJournal().confirm(entry, response);
                            if (entry.payload.quick_sale) PosnicPro.sales.quickSale.receipt(response.data, entry.payload);
                            // Retry may be the first request to reach checkout. Only the
                            // fresh paid-sale marker can authorize an automatic command.
                            if (!holding && response.data.drawerSale &&
                                String(entry.payload.sale_process || 'Add').toLowerCase() === 'add' &&
                                entry.payload.register_id === PosnicPro.sales.saleRegisterId()) {
                                PosnicPro.sales.openPaidDrawer(response.data);
                            }
                            completed=fromTill && dialog.open && entries().length===0;
                            if (!completed) PosnicPro.alert('success', response.message || t('lang_submission_saved','Order saved'));
                        } catch (error) { PosnicPro.alert('error', error.message); }
                        finally {
                            busy.delete(key);
                            if (completed) showConfirmation(holding,response.data,entry);
                            else render();
                            refresh();
                        }
                    }, function (xhr) {
                        var rejection;
                        try {
                            var response = xhr && xhr.responseJSON;
                            if (!response && xhr && xhr.responseText) response = JSON.parse(xhr.responseText);
                            if (PosnicPro.sales.submissionJournal().reject(entry, response)) {
                                rejection = response.message;
                                if (!PosnicPro.sales._orderRequestId || PosnicPro.sales._orderRequestId === entry.id)
                                    PosnicPro.sales.resetOrderRequest();
                            }
                        } catch (error) { PosnicPro.alert('error', error.message); }
                        busy.delete(key); render(rejection); refresh();
                        if (rejection && dialog && dialog.open) focusTitle();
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
    // Older requests have no currency snapshot. Never guess from the current branch.
    function hasCurrency(money) {
        return money && Number.isInteger(money.digits) && money.digits>=0 && money.digits<=6 &&
            typeof money.currency==='string' && /^[A-Z]{3}$/.test(money.currency);
    }
    function amount(entry, locale, value) {
        var raw=String(value), money=entry.money;
        if (!hasCurrency(money) || !/^-?\d+(\.\d+)?$/.test(raw)) return raw;
        var fraction=raw.split('.')[1] || '';
        if (/[1-9]/.test(fraction.slice(money.digits)) || raw.replace(/[-.]/g,'').length>15) {
            return money.currency+' '+raw;
        }
        return new Intl.NumberFormat(locale,{style:'currency',currency:money.currency,
            minimumFractionDigits:money.digits,maximumFractionDigits:money.digits}).format(Number(raw));
    }
    // Describe the original request only. A split tender can include a tip,
    // so merchandise total is never the basis for cash change.
    function paymentSummary(entry, locale) {
        var bill=entry.payload, money=entry.money, payments=bill.multi_payment;
        if (!money || !Number.isInteger(money.digits) || money.digits<0 || money.digits>6 ||
            typeof money.currency!=='string' || !/^[A-Z]{3}$/.test(money.currency) ||
            entry.operation==='hold' || bill.table_number || bill.sale_method==='Table-Order' ||
            (bill.sale_process || 'Add')!=='Add' ||
            [bill.wallet_check,bill.unpaid,bill.partial_check].some(function(flag){return String(flag)==='true';}) ||
            !payments || typeof payments!=='object' || Array.isArray(payments)) return;
        var methods=Object.keys(payments);
        // Only the counter's manual methods. Never infer a missing amount,
        // print arbitrary keys or silently show part of an unknown split.
        var labels=new Map([['Cash',['lang_cash','Cash']],['Card',['lang_card','Card']],
            ['Upi',['lang_upi','UPI']],['UPI',['lang_upi','UPI']]]);
        if (!methods.length || (methods.includes('Upi') && methods.includes('UPI'))) return;
        var factor=Math.pow(10,money.digits);
        function minor(value) {
            if (typeof value!=='number' || !Number.isFinite(value) || value<=0) return;
            var units=Math.round(value*factor);
            if (Number.isSafeInteger(units) && units<1e15 && units/factor===value) return units;
        }
        if (methods.some(function(method){return !labels.has(method) || !minor(payments[method]);})) return;
        var received=minor(bill.cash_received), cash=minor(payments.Cash);
        if (bill.cash_received!=null && (!received || !cash || received<cash)) return;
        var allocation=methods.length>1 || !cash;
        if (!allocation && !received) return;
        var row=node('div');
        row.className='recovery-cash';
        row.style.cssText='display:grid;gap:4px;margin-block:0 12px;font-variant-numeric:tabular-nums';
        function group() {
            var line=node('div');
            line.style.cssText='display:flex;flex-wrap:wrap;gap:4px 16px;min-width:0';
            row.appendChild(line);
            return function(key,label,value) {
                var pair=node('span');
                pair.append(text(key,label,'span'),': ',node('bdi',amount(entry,locale,value)));
                line.appendChild(pair);
            };
        }
        if (allocation) {
            var methodAmount=group();
            methods.forEach(function(method){
                var label=labels.get(method);
                methodAmount(label[0],label[1],payments[method]);
            });
        }
        if (received) {
            var field=group();
            field('lang_cash_received','Cash received',bill.cash_received);
            field('lang_captain_change_to_return','Change to return',(received-cash)/factor);
        }
        return row;
    }
    function focusTitle() {
        var heading=dialog.querySelector('#desktop-recovery-title');
        heading.tabIndex=-1;
        heading.focus();
    }
    function visibilityButton(entry) {
        var button = entry.hidden ? text('lang_restore_title','Restore','button','btn btn-outline-secondary')
            : text('lang_hide','Hide','button','btn btn-outline-secondary');
        button.type = 'button';
        button.style.color = 'inherit';
        button.style.background = 'transparent';
        button.disabled = busy.has(identity(entry)) || !!PosnicPro.sales.submissionInProgress;
        button.addEventListener('click', function() {
            if (busy.has(identity(entry)) || PosnicPro.sales.submissionInProgress) return;
            try {
                PosnicPro.sales.submissionJournal().setHidden(entry, !entry.hidden);
                refresh();
                render();
                focusTitle();
            } catch (error) { PosnicPro.alert('error', error.message); }
        });
        return button;
    }
    function closeButton() {
        var close=text('lang_close','Close','button','btn btn-outline-secondary');
        close.type='button';
        close.style.cssText='min-height:44px;color:inherit;background:transparent;border-color:currentColor;';
        close.addEventListener('click',function(){dialog.close();});
        return close;
    }
    // Keep the receipt number visible until a deliberate return to the till.
    // A hidden request, rejection or cross-tab change is never a confirmation.
    function showConfirmation(holding,data,entry) {
        var number=data.sale_number, duplicate=data.duplicate===true;
        renderedOrders=signature([]);
        var heading=holding ? text('lang_hold_saved','Sale held','h4')
            : text('lang_submission_saved','Order saved','h4');
        heading.id='desktop-recovery-title';
        heading.setAttribute('role','status');
        var result=node('div');
        result.style.cssText='display:flex;align-items:baseline;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-block-end:16px';
        result.appendChild(heading);
        if (!holding && (typeof number==='string' || typeof number==='number') && number!=='') {
            var receipt=node('bdi',String(number));
            receipt.id='recovered-sale-number';
            receipt.style.fontWeight='600';
            result.appendChild(receipt);
        }
        var actions=node('div');
        actions.style.cssText='display:flex;align-items:center;gap:12px;flex-wrap:wrap';
        var next=node('a',undefined,'btn btn-primary');
        next.href='keyboard-sale.html';
        next.id='recovery-new-sale';
        next.addEventListener('click',function(event){
            if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
            try { PosnicPro.sales.submissionJournal().rememberReceipt(window.sessionStorage,entry,data); }
            catch (error) { /* Storage denial must not block the next sale. */ }
        });
        next.setAttribute('aria-describedby',heading.id+(receipt?' '+receipt.id:''));
        next.style.cssText='display:inline-flex;align-items:center;justify-content:center;gap:4px 12px;min-height:44px;flex:4 1 14rem;flex-wrap:wrap';
        var hint=node('kbd','Enter');
        hint.setAttribute('aria-hidden','true');
        hint.style.cssText='background:transparent;color:inherit;border:1px solid currentColor';
        next.append(text('lang_new_sale','New sale','span'),hint);
        next.addEventListener('keydown',function(event){
            if (event.key==='Enter' && event.repeat) event.preventDefault();
        });
        // Give translated labels the full row when both actions cannot fit.
        var close=closeButton();
        close.style.flex='1 0 auto';
        actions.append(next,close);
        // Only a confirmed replay can establish that the original sale was saved.
        if (duplicate && !holding) {
            var found=text('lang_original_sale_found','The original sale was found. Do not take payment again.','p');
            found.id='recovered-original-sale';
            found.style.cssText='flex-basis:100%;margin:0;overflow-wrap:anywhere';
            result.appendChild(found);
            next.setAttribute('aria-describedby',next.getAttribute('aria-describedby')+' '+found.id);
        }
        dialog.replaceChildren(result,actions);
        if(PosnicPro.i18n && PosnicPro.i18n.apply)PosnicPro.i18n.apply(dialog);
        next.focus();
    }
    function render(rejection) {
        if (!dialog) return;
        renderedOrders=undefined;
        dialog.replaceChildren();
        var singleActions;
        var heading=text('lang_pending_submissions','Pending submissions','h4');
        heading.id='desktop-recovery-title';dialog.appendChild(heading);
        dialog.dir=document.documentElement.dir || 'ltr';
        if (rejection) {
            var notice = node('p',undefined,'border rounded p-3');
            notice.style.borderInlineStart = '4px solid #c57900';
            notice.append(text('lang_not_saved','Not saved','strong'),' · ',rejection);
            notice.setAttribute('role','alert');
            dialog.appendChild(notice);
        }
        dialog.appendChild(text('lang_review_pending_submissions','These orders may already be saved. Retry checks the original request without creating another order.','p'));
        try {
            var saved=entries(), locale=reviewLocale();
            renderedOrders=signature(saved);
            var hidden = saved.filter(function(entry){return entry.hidden;});
            var archive = node('details',undefined,'mb-3');
            var summary = node('summary',undefined,'py-2');
            summary.append(text('lang_hidden','Hidden','span'), ' (' + hidden.length + ')');
            archive.appendChild(summary);
            if (!saved.some(active)) dialog.appendChild(text('lang_no_pending_submissions','No pending submissions.','p'));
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
                });
                if (list.childElementCount > 6) {
                    var lines=node('details',undefined,'mb-2');
                    var label=node('summary',undefined,'py-2');
                    label.append(text('lang_items','Items','span'),' (' + list.childElementCount + ')');
                    lines.append(label,list);
                    section.appendChild(lines);
                } else section.appendChild(list);
                var total=node('p');
                total.append(text('lang_total','Total','span'),': ');
                total.appendChild(node('bdi',amount(entry,locale,entry.payload.sales_total)));
                if (!hasCurrency(entry.money)) {
                    total.append(' · ',text('lang_currency','Currency','span'),': ',
                        text('lang_about_unavailable','Unavailable','span'));
                }
                section.appendChild(total);
                if (entry.hidden) {
                    section.appendChild(visibilityButton(entry));
                    archive.appendChild(section);
                    return;
                }
                var tender=paymentSummary(entry,locale);
                if (tender) {
                    total.style.marginBottom='4px';
                    section.appendChild(tender);
                }
                var actions=node('div');
                actions.style.cssText='display:flex;flex-wrap:wrap;gap:8px;';
                var send=text('lang_retry','Retry','button','btn btn-primary');send.type='button';send.disabled=busy.has(identity(entry));
                send.addEventListener('click',function(){retry(entry);});actions.append(send,visibilityButton(entry));
                section.appendChild(actions);dialog.appendChild(section);
                if (saved.length === 1) {
                    section.classList.remove('mb-3');
                    singleActions = actions;
                }
            });
            if (hidden.length) dialog.appendChild(archive);
        } catch(error) { dialog.appendChild(node('p',error.message,'text-danger')); }
        var close=closeButton();
        // One visible request needs only one action row. Keep Close outside
        // the list for multiple or hidden requests and preserve tab order.
        if (singleActions) close.style.marginInlineStart = 'auto';
        (singleActions || dialog).appendChild(close);
        if(PosnicPro.i18n && PosnicPro.i18n.apply)PosnicPro.i18n.apply(dialog);
    }
    function show() {
        if(!dialog){
            dialog=node('dialog');dialog.id='desktop-order-recovery';dialog.setAttribute('aria-labelledby','desktop-recovery-title');
            dialog.style.cssText='width: min(600px, calc(100% - 32px));max-height:calc(100% - 24px);overflow:auto;overflow-wrap:anywhere;border:1px solid var(--theme-border-color,#adb5bd);color:var(--theme-text-primary,#222);background:var(--theme-card-bg,#fff);border-radius:12px;padding:clamp(12px,3vh,24px);';
            dialog.addEventListener('close',function(){fromTill=false;});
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
                fromTill=true;
                show();
                focusTitle();
            }
        }
    });
    window.addEventListener('storage',function(){
        var saved=refresh();
        // Keep the focused control intact unless the scoped pending requests changed.
        if(!dialog || !dialog.open || (saved && renderedOrders===signature(saved)))return;
        render();
        focusTitle();
    });
    window.addEventListener('hashchange',function(){if(dialog && dialog.open)dialog.close();refresh();});
})();
