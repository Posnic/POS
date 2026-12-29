import { rowTarget } from './row-navigation.mjs';
import { navigateMore } from './bill-actions.mjs';
import { badgeLabels } from './seller.labels.mjs';
import { layoutLabels, cashLabels } from './layout.labels.mjs';

export function receiptAction(t,previewOnly){
    const save=t('lang_save_title','Save');
    return previewOnly ? save+' & '+t('lang_preview','Preview')
        : t('lang_save_print',save+' & '+t('lang_print_title','Print'));
}

// The layout owns presentation only. Keep the live cart, service and payment dialog.
export function mountKeyboard(root,{on,wide,bindings,claimsKey,t,search,customer,money,locale,registerName,billActions,
    status,review,editCount,lineDiscount,showProducts,browsePending,revealSearch,missedScan,finish,canPrint,previewOnly,contributions=[],signal}) {
    const get = selector=>root.querySelector(selector);
    const make = (tag,cls,label='')=>{
        const node=document.createElement(tag);
        node.className=cls;
        node.textContent=label;
        return node;
    };
    const header=get('header'), cart=get('#sale-cart'), lines=get('.lines');
    const toggle=make('select','layout-choice');
    const labels=layoutLabels(t);
    toggle.setAttribute('aria-label',labels.name);
    for(const [value,label] of labels.choices)toggle.add(new Option(label,value));
    header.prepend(toggle);
    const scope=bindings.profile();
    const storage=scope && 'posnic.sale.layout.v1.'+scope;
    // Display the default without writing a choice on the user's behalf.
    toggle.value='keyboard';
    try {
        const saved=storage && localStorage.getItem(storage);
        if(labels.choices.some(([value])=>value===saved))toggle.value=saved;
    } catch {}
    // An explicit launch is local to this tab. A normal launch still restores the
    // operator's choice, and changing the selector supersedes the launch link.
    const launch=labels.choices.find(([value])=>location.hash==='#layout='+value);
    if(launch)toggle.value=launch[0];
    const active=()=>toggle.value!=='grid' && wide.matches;
    const english=/^en(?:-|$)/i.test(locale||'en');
    // Key sequences keep their physical order in a right-to-left sentence.
    const keys=value=>'\u2066'+value+'\u2069';
    const digits=keys('0–9'),adjust=keys('+ − / ← →');
    const compactHelp=keys('↑ ↓')+' '+t('lang_select','Select')+' · '+digits+' '+t('lang_qty','Qty')+' · '+adjust;
    const help=make('span','kb-line-help',t('lang_keyboard_line_help',
        english?'↑ ↓ Select line, then type quantity · + − or ← → Adjust':compactHelp));
    const instructions=help.textContent;
    const editing=english?'0–9 Type quantity · + − or ← → Adjust · Esc Scan next':
        digits+' '+t('lang_qty','Qty')+' · '+adjust+' · Esc '+t('lang_scan_next','Scan next');
    help.setAttribute('aria-live','polite');
    const shortHelp=make('span','kb-short-help','');
    shortHelp.setAttribute('aria-hidden','true');
    get('.line-count').after(help,shortHelp);
    const last=make('div','kb-last');
    last.setAttribute('aria-live','polite');
    const changedName=make('bdi','','—'), counts=make('bdi','kb-counts');
    counts.dir='ltr';
    last.setAttribute('aria-atomic','true');
    last.append(make('small','',labels.lastChange),changedName,counts);
    get('.search').append(last);
    const columns=make('div','kb-cols');
    for (const [id,label] of [['line','Line'],['product','Product'],['code','Code'],['unit_price','Unit price'],['qty','Qty'],['amount','Amount']])
        columns.append(make('span','',t('lang_'+id,id==='line'&&!english?'#':label)));
    columns.firstChild.title=t('lang_lines','Lines');
    lines.before(columns);
    const tools=make('div','kb-tools'), foot=make('div','kb-foot');
    const info=make('div','kb-info');
    const more=make('details','kb-extra');
    more.append(make('summary','',t('lang_more_actions',t('lang_tab_more','More actions'))));
    const menu=make('div','kb-menu');
    more.append(menu);
    const notice=make('span','');
    notice.setAttribute('role','status');
    menu.append(notice);
    const hints=new Map(), actions=[];
    const scanHint=make('kbd','kb-scan-key');
    scanHint.dir='ltr';
    scanHint.setAttribute('aria-hidden','true');
    search.before(scanHint);
    hints.set('F2',scanHint);
    function action(parent,id,label,chord,handler){
        const button=make('button','kb-action',label);
        button.id='kb-'+id;
        const hint=make('kbd','');
        hint.dir='ltr';
        button.append(hint);
        hints.set(chord,hint);
        parent.append(button);
        on(button,'click',handler);
        if(chord.startsWith('page:'))actions.push([chord,label,'#'+button.id]);
        return button;
    }
    const qty=()=>get('.lines [data-current] :is([role=spinbutton],.edit-weight,.edit-quantity)');
    function quantity(){
        const target=qty();
        if(target)editCount(target.closest('.lines>div'));
    }
    action(tools,'qty',t('lang_quantity','Quantity'),'Alt+Y',quantity);
    const discount=get('.discount input');
    action(tools,'discount',lineDiscount?t('lang_modern_order_discount',t('lang_discount_title','Order discount')):t('lang_discount_title','Discount'),'Alt+5',()=>{
        discount.focus();
        if(discount.getAttribute('aria-invalid')==='true')discount.select();
    });
    const payment=action(tools,'review',t('lang_payment_2','Payment'),'F9',()=>review.click());
    const noteHint=make('kbd','');
    noteHint.dir='ltr';
    noteHint.setAttribute('aria-hidden','true');
    get('#sale-note').append(noteHint);
    hints.set('Alt+8',noteHint);
    const moreHint=make('kbd','');
    moreHint.dir='ltr';
    moreHint.setAttribute('aria-hidden','true');
    more.firstElementChild.append(moreHint);
    hints.set('page:keyboard-sale.more',moreHint);
    tools.append(more);
    const facts=make('div','kb-facts');
    foot.append(facts);
    const save=action(foot,'save',t('lang_save_title','Save')+' · '+t('lang_cash','Cash'),'page:keyboard-sale.save',()=>finish(false));
    const print=canPrint && action(foot,'print',receiptAction(t,previewOnly),'page:keyboard-sale.print',()=>finish(true));
    // Retain the existing button and its remappable key hint across repricing.
    const cashCaption=save.firstChild.nodeValue, paymentCaption=payment.firstChild.nodeValue;
    let reviewingZero=false, approving=false;
    function zeroActions(zero, approval=false){
        if(zero===reviewingZero && approving===approval)return;
        reviewingZero=zero;
        approving=approval;
        save.firstChild.nodeValue=approval?t('lang_manager_approval','Manager approval'):zero?t('lang_save_title','Save'):cashCaption;
        if(print)print.hidden=approval;
        payment.firstChild.nodeValue=zero?t('lang_ask_review_sale','Review sale'):paymentCaption;
    }
    const defaults=new Map([[actions[0][0],'Shift+F9']]);
    if(print)defaults.set(actions[1][0],'F7');
    const acceptsBadge=!!get('#seller-selection .seller-trigger');
    const sellerText=acceptsBadge && badgeLabels(t);
    if(acceptsBadge){
        actions.push(['page:keyboard-sale.seller',t('lang_salesperson','Salesperson'),'#seller-selection .seller-trigger']);
        defaults.set('page:keyboard-sale.seller','Alt+T');
    }
    if(lineDiscount){
        const id='page:keyboard-sale.line-discount';
        actions.push([id,t('lang_line_discount','Line discount'),'.lines [data-current] .edit-discount']);
        defaults.set(id,'Alt+9');
        const label=make('span','kb-line-discount',t('lang_line_discount','Discount'));
        const key=make('kbd','');
        key.dir='ltr';
        label.append(key);
        columns.children[1].append(label);
        hints.set(id,key);
    }
    // Only host-resolved, authorized actions. Never interpret manifest code.
    const sharedActions=new Map();
    // Keep optional failures separate from payment and stock notices. On a
    // compact till only one pane is visible. Never reopen More over a sale.
    let failure,feedback;
    function reportFailure(id,message){
        if(!message && failure!==id)return;
        if(!feedback){
            feedback=[status,get('#scan-notice')].map(anchor=>{
                const el=make('p','sale-action-error');
                el.setAttribute('aria-live','polite');
                anchor.after(el);
                return el;
            });
        }
        failure=message?id:null;
        for(const el of feedback)el.textContent=message;
    }
    for(const item of Array.isArray(contributions)?contributions:[]){
        if(item?.target!=='sale.actions.v1' || typeof item.id!=='string' || !/^[a-z][a-z0-9-]{0,48}$/.test(item.id) ||
            typeof item.label!=='string' || !item.label.trim() || typeof item.invoke!=='function')continue;
        const id='page:keyboard-sale.ext-'+item.id;
        if(sharedActions.has(id))continue;
        const label=item.label.trim();
        const button=action(menu,'ext-'+item.id,label,id,async()=>{
            if(signal.aborted || button.disabled)return;
            const owner=button.closest('details');
            if(owner?.open){
                if(owner.contains(document.activeElement))owner.querySelector('summary').focus({preventScroll:true});
                owner.open=false;
            }
            button.disabled=true;
            button.setAttribute('aria-busy','true');
            reportFailure(id,'');
            try { await item.invoke({signal}); }
            catch {
                if(!signal.aborted)reportFailure(id,label+' · '+t('lang_action_failed','Action unavailable. Try again.'));
            } finally {
                if(!signal.aborted){
                    button.disabled=false;
                    button.removeAttribute('aria-busy');
                }
            }
        });
        button.type='button';
        sharedActions.set(id,button);
        if(typeof item.watch==='function'){
            button.hidden=true;
            const update=visible=>{
                if(signal.aborted || button.hidden===!visible)return;
                button.hidden=!visible;
                root.dispatchEvent(new Event('sale-actions-changed'));
            };
            Promise.resolve().then(()=>item.watch(update)).catch(()=>update(false));
        }
        billActions?.register(button);
        defaults.set(id,null);
    }
    cart.append(tools,foot);
    const original=new Map();
    const placeholder=search.placeholder;
    const customerGroup=make('div','kb-customer');
    const barcodeMode=get('#barcode-mode');
    const context=document.createElement('canvas').getContext('2d');
    // Measure only on size, font or mode changes, never on each scan.
    function fitSearch(){
        if(signal.aborted)return;
        const exact=barcodeMode?.getAttribute('aria-pressed')==='true';
        const badgeHint=acceptsBadge && active() && (exact
            ? sellerText.scan_badge_barcode
            : sellerText.scan_badge_item);
        if(badgeHint)search.setAttribute('aria-description',badgeHint);
        else search.removeAttribute('aria-description');
        const full=exact ? t('lang_modern_scan',t('lang_barcode_title','Scan or type a barcode'))
            : active() ? t('lang_scan_search',t('lang_search_or_scan_barcode','Scan or type an item name')) : placeholder;
        if(!active()){
            search.style.removeProperty('--scan-inset');
            search.placeholder=full;
            return;
        }
        const inset=scanHint.offsetWidth ? scanHint.offsetWidth+32 : 20;
        search.style.setProperty('--scan-inset',inset+'px');
        const style=getComputedStyle(search);
        const available=search.clientWidth-inset-parseFloat(style.paddingInlineEnd)-20;
        context.font=[style.fontStyle,style.fontWeight,style.fontSize,style.fontFamily].join(' ');
        const short=exact?t('lang_barcode_title','Barcode'):t('lang_search_products','Search products');
        const compact=exact?short:t('lang_search','Search');
        search.placeholder=[badgeHint,full,short].find(text=>text && context.measureText(text).width<=available)||compact;
    }
    const sizing=new ResizeObserver(fitSearch);
    sizing.observe(search,{box:'border-box'});
    sizing.observe(scanHint);
    const modeObserver=new MutationObserver(fitSearch);
    if(barcodeMode)modeObserver.observe(barcodeMode,{attributes:true,attributeFilter:['aria-pressed']});
    on(document.fonts,'loadingdone',fitSearch);
    on(signal,'abort',()=>{sizing.disconnect();modeObserver.disconnect();});
    function move(node,parent,before=null){
        if(!node)return;
        const anchor=document.createComment('product layout');
        node.before(anchor);
        original.set(node,anchor);
        parent.insertBefore(node,before);
    }
    function layout(){
        const focused=document.activeElement;
        const hadFocus=root.contains(focused);
        toggle.hidden=!wide.matches;
        billActions?.place(active()?{menu,tools,more}:null);
        root.dataset.view=active()?toggle.value:'touch';
        root.classList.toggle('keyboard-sale',active());
        if(root.dataset.view!=='keyboard')showProducts?.();
        if(active() && !original.size){
            const heading=get('.cart-heading');
            heading.append(customerGroup);
            move(customer.parentElement,customerGroup);
            for(const id of ['new-customer','edit-sale-customer'])move(get('#'+id),customerGroup);
            move(get('#seller-selection'),heading);
            move(get('#sale-note'),tools,more);
            move(get('#hold-sale'),heading,get('.line-count'));
            move(get('#parked'),menu);
            move(get('.total'),foot,save);
            move(get('#open-customer-display'),menu);
            move(get('#scan-camera'),menu);
            move(get('#shelf-photos'),menu);
            move(get('#barcode-mode'),menu);
            move(get('#about-design'),menu);
            move(get('#classic'),menu);
            if(registerName)info.textContent=get('header span').textContent;
            header.querySelector('strong').after(info);
        }else if(!active()){
            for(const [node,anchor] of original)anchor.replaceWith(node);
            original.clear();
            customerGroup.remove();
            info.remove();
            more.open=false;
        }
        fitSearch();
        sync();
        // Reparenting a focused control can leave focus on the document,
        // outside the till's scoped shortcuts. Preserve the operator's place.
        if(hadFocus && !get('dialog[open]')){
            // A newly hidden tile may keep focus until the next paint. Move
            // immediately so the next scan or shortcut still reaches the till.
            if(document.activeElement===document.body && focused.isConnected)
                focused.focus({preventScroll:true});
            const current=document.activeElement;
            if(current===document.body || (root.contains(current) && !current.getClientRects().length)){
                // Compact mode may keep the cart open and hide the scanner.
                // Transfer menu focus to the visible layout before falling back.
                const menuFocus=focused.closest('.kb-extra,.coupon-more');
                const summary=active()?more.firstElementChild:get('.coupon-more > summary');
                const target=menuFocus && summary?.getClientRects().length ? summary :
                    search.getClientRects().length ? search : get('#back-products');
                target?.focus({preventScroll:true});
            }
        }
    }
    on(toggle,'change',()=>{
        try { if(storage)localStorage.setItem(storage,toggle.value); } catch {}
        if(launch && location.hash==='#layout='+launch[0]){
            try { history.replaceState(history.state,'',location.pathname+location.search); } catch {}
        }
        layout();
    });
    on(wide,'change',layout);
    // More can wrap to either edge with long labels or a custom font.
    function fitMenu(){
        if(!more.open || !active())return;
        const rect=more.getBoundingClientRect();
        const width=menu.offsetWidth;
        const anchor=more.matches(':dir(rtl)')?rect.left:rect.right-width;
        const left=Math.max(8,Math.min(anchor,document.documentElement.clientWidth-width-8));
        menu.style.left=left+'px';
        menu.style.bottom=(window.innerHeight-rect.top)+'px';
        // Allow the last action to fit on smaller tills. Only scroll once
        // the menu reaches the top edge, including at increased text sizes.
        menu.style.maxHeight=Math.max(0,Math.floor(rect.top)-8)+'px';
    }
    on(more,'toggle',fitMenu);
    on(window,'resize',fitMenu);
    on(get('#sale-cart'),'scroll',fitMenu);
    const menuSizing=new ResizeObserver(fitMenu);
    for(const node of [more,tools,foot])menuSizing.observe(node);
    on(signal,'abort',()=>menuSizing.disconnect());
    on(document.fonts,'loadingdone',fitMenu);
    function dismissOutside(event){
        if(more.open && !more.contains(event.target))more.open=false;
    }
    on(root,'focusin',dismissOutside);
    on(root,'pointerdown',dismissOutside);
    on(more,'keydown',event=>{
        if(active())navigateMore(event,more,menu,claimsKey,fitMenu);
    });
    let pendingResult=0;
    on(search,'input',()=>{pendingResult=0;});
    on(search,'blur',()=>{pendingResult=0;});
    on(window,'blur',()=>{pendingResult=0;});
    on(root,'keydown',e=>{
        // Scanner digits belong to the search input. A digit on a basket
        // line still starts quantity editing.
        if(e.target===search && /^[0-9]$/.test(e.key))return;
        if(!active() || e.isComposing || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || get('dialog[open]'))return;
        if(e.key==='Escape' && more.open){ more.open=false; more.firstChild.focus(); return; }
        const key=e.key;
        const results=get('.shelf');
        const inResults=results.contains(e.target);
        const vertical=key==='ArrowUp' || key==='ArrowDown';
        const horizontal=key==='ArrowLeft' || key==='ArrowRight';
        if(root.hasAttribute('data-scanning') || (e.shiftKey && key!=='+'))return;
        if((vertical || horizontal || key==='+' || key==='-') &&
            claimsKey(e))return;
        if(e.target===search && key==='Escape' && search.value){
            e.preventDefault();
            search.value='';
            search.dispatchEvent(new Event('input',{bubbles:true}));
            return;
        }
        if(inResults || (e.target===search && search.value)){
            if(inResults && key==='Escape'){
                e.preventDefault();
                search.focus();
                search.select();
                return;
            }
            if(!vertical && !(inResults && horizontal))return;
            const choices=[...results.querySelectorAll('button:enabled')].filter(el=>el.getClientRects().length);
            if(!choices.length){
                if(vertical && e.target===search){
                    e.preventDefault();
                    if(browsePending())pendingResult+=key==='ArrowUp'?-1:1;
                }
                return;
            }
            e.preventDefault();
            const index=choices.indexOf(e.target);
            const back=vertical ? key==='ArrowUp' : (key==='ArrowLeft')!==results.matches(':dir(rtl)');
            if(index<0)choices[back?choices.length-1:0].focus();
            else if(index===0 && back)search.focus();
            else choices[index+(back?-1:1)]?.focus();
            return;
        }
        const focused=e.target.closest('.lines > div');
        if(!focused && e.target!==search)return;
        if(focused && search.value)return;
        const current=focused || get('.lines [data-current]');
        if(!current)return;
        if(focused && key==='Escape'){
            e.preventDefault();
            search.focus();
            return;
        }
        const jump=['Home','End','PageUp','PageDown'].includes(key);
        if(vertical || jump){
            if(jump && claimsKey(e))return;
            e.preventDefault();
            selectRow(rowTarget(current,key));
            qty()?.focus({preventScroll:true});
            return;
        }
        if((focused && /^\p{Nd}$/u.test(key)) ||
            (key==='Enter' && (e.target===search || e.target.matches('[role=spinbutton]')))){
            e.preventDefault();
            if(!e.repeat)editCount(current,key==='Enter'?undefined:key);
            return;
        }
        if(!horizontal && key!=='+' && key!=='-')return;
        if(!focused && get('#barcode-mode')?.getAttribute('aria-pressed')==='true' && !horizontal)return;
        e.preventDefault();
        if(e.repeat)return;
        if(current.querySelector('.edit-weight')){
            editCount(current);
            return;
        }
        const add=key==='+' || key==='ArrowRight';
        const control=current.querySelector(add?':scope > button:last-child':':scope > button:first-of-type');
        control?.click();
        // A stock refusal can move focus to the next line's correction.
        // Preserve its announcement and Enter action across the basket rebuild.
        if(lines.contains(document.activeElement) &&
            document.activeElement.getAttribute('aria-describedby')==='stock-notice')return;
        if(focused && lines.childElementCount)qty()?.focus({preventScroll:true});
        else if(!focused)search.focus();
    });
    function selectRow(row){
        const old=get('.lines [data-current]');
        if(old!==row){
            if(old)delete old.dataset.current;
            row.dataset.current='';
        }
        row.scrollIntoView({block:'nearest'});
    }
    on(lines,'focusin',event=>{
        const row=event.target.closest('.lines>div');
        if(active() && row)selectRow(row);
    });
    on(lines,'click',event=>{
        if(!active() || event.target.closest('button,input,select,a,textarea,label'))return;
        const row=event.target.closest('.lines>div');
        if(!row || !lines.contains(row))return;
        selectRow(row);
        if(event.target.matches('[role=spinbutton]'))editCount(row);
        else qty()?.focus({preventScroll:true});
    });
    const printId='page:keyboard-sale.print';
    const printHint=hints.get(printId);
    const receiptStatus=previewOnly && print && status;
    function previewTarget(id){
        if(id!==printId || !receiptStatus || !active() || lines.childElementCount ||
            search.value.trim() || missedScan?.())return null;
        return receiptStatus.querySelector('.sandbox-preview');
    }
    function syncPreview(){
        if(!receiptStatus)return;
        // After the first digit the shortcut already belongs to checkout.
        // Keep scanner bursts out of the receipt DOM until the query clears.
        if(printHint.parentNode===print && (search.value.trim() || lines.childElementCount))return;
        const preview=receiptStatus.querySelector('.sandbox-preview');
        if(!preview && printHint.parentNode===print)return;
        const target=previewTarget(printId) || print;
        if(printHint.parentNode!==target)target.append(printHint);
        const key=printHint.textContent;
        for(const button of [preview,print]){
            if(!button)continue;
            const chord=button===target && key ? key.replace('Ctrl+','Control+') : null;
            if(button.getAttribute('aria-keyshortcuts')===chord)continue;
            if(chord)button.setAttribute('aria-keyshortcuts',chord);
            else button.removeAttribute('aria-keyshortcuts');
        }
    }
    function sync(){
        syncPreview();
        // Reuse the same action and shortcut. During a sale Parked is a
        // lookup, so keep Hold at the counter and put the lookup in More.
        const parked=get('#parked');
        if(parked && original.has(parked)){
            const anchor=original.get(parked);
            if(lines.childElementCount && parked.parentElement!==menu)menu.insertBefore(parked,notice.nextSibling);
            else if(!lines.childElementCount && parked.parentElement===menu)anchor.after(parked);
        }
        const searching=!!search.value.trim();
        const disabled=review.disabled || searching;
        if(payment.disabled!==disabled)payment.disabled=disabled;
        if(save.disabled!==disabled)save.disabled=disabled;
        if(print && print.disabled!==disabled)print.disabled=disabled;
        root.classList.toggle('kb-searching',searching);
    }
    // A premature shortcut gives feedback only. Never queue a payment.
    let pricing=false;
    function resetHelp(){
        const target=document.activeElement;
        const onLine=lines.contains(target) && target.matches('[role=spinbutton],.edit-quantity,.edit-weight');
        const paging=onLine && lines.scrollHeight>lines.clientHeight;
        const text=onLine ? (paging?keys('PgUp PgDn')+' · ':'')+editing : instructions;
        if(help.textContent!==text)help.textContent=text;
        const brief=onLine?keys('0–9 · + − · Esc'):keys('↑ ↓ · 0–9 · + −');
        if(shortHelp.textContent!==brief)shortHelp.textContent=brief;
        if(shortHelp.title!==text)shortHelp.title=text;
        if(!help.classList.contains('kb-guidance'))help.classList.add('kb-guidance');
    }
    const clearQuery=make('button','clear-query',t('lang_assist_clear_search','Clear search'));
    clearQuery.type='button';
    on(clearQuery,'click',()=>{
        search.value='';
        search.focus();
        search.dispatchEvent(new Event('input',{bubbles:true}));
    });
    function unfinishedSearch(){
        if(!search.value.trim() && !missedScan?.())return false;
        revealSearch();
        search.focus();
        search.select();
        if(!search.value.trim())return true;
        if(active()){
            help.classList.remove('kb-guidance');
            help.textContent=clearQuery.textContent+' · Esc';
        }
        else get('#scan-notice').replaceChildren(clearQuery,' · Esc');
        return true;
    }
    function paymentKey(id,key){
        if(!['F9','page:keyboard-sale.save','page:keyboard-sale.print'].includes(id))return false;
        if(!active() && id!=='F9')return false;
        if(unfinishedSearch())return true;
        if(!active())return false;
        if(pricing && review.disabled){
            help.classList.remove('kb-guidance');
            help.textContent=t('lang_loading_2','Loading...')+' · '+t('lang_desktop_retry','Try again')+' '+key;
            return true;
        }
        resetHelp();
        return false;
    }
    on(lines,'focusin',resetHelp);
    on(search,'focus',resetHelp);
    on(search,'input',()=>{
        // Only the first digit changes toolbar ownership. The catalogue still
        // receives every digit and review/receipt changes have their own observer.
        if(search.value.trim() && root.classList.contains('kb-searching') &&
            help.classList.contains('kb-guidance'))return;
        resetHelp();
        sync();
    });
    const observer=new MutationObserver(sync);
    observer.observe(review,{attributes:true,attributeFilter:['disabled']});
    // Keep Parked in the right menu when the basket changes while pricing
    // is pending and Review remains disabled.
    observer.observe(lines,{childList:true});
    if(receiptStatus)observer.observe(receiptStatus,{childList:true});
    on(signal,'abort',()=>{
        observer.disconnect();
        delete root.dataset.view;
        root.classList.remove('keyboard-sale','kb-searching');
    });
    layout();
    return {
        active,actions,defaults,sharedActions,quantity,sync,syncPreview,previewTarget,paymentKey,unfinishedSearch,
        markChangedLine(row){
            if(active())selectRow(row);
            for(const amount of lines.querySelectorAll('.kb-amount'))amount.textContent='—';
        },
        lockLayout(value){toggle.disabled=value;},
        openMore(summary){
            const panel=summary.parentElement;
            panel.open=true;
            if(panel===more)fitMenu();
            const first=[...panel.querySelectorAll('button:enabled')].find(button=>button.getClientRects().length);
            (first || summary).focus();
        },
        resultsReady(){
            const step=pendingResult;
            pendingResult=0;
            if(!step || !active() || document.activeElement!==search || !search.value)return;
            const choices=[...root.querySelectorAll('.shelf button:enabled')].filter(el=>el.getClientRects().length);
            choices[step>0?Math.min(step,choices.length)-1:Math.max(0,choices.length+step)]?.focus();
        },
        hints(map){ for(const [id,el] of hints)el.textContent=map.get(id)||''; },
        resetChange(){
            changedName.textContent='—';
            counts.textContent='';
        },
        render(cart,key,previous,number){
            let i=0;
            for(const {row,item} of cart.values()){
                row.prepend(make('bdi','kb-line',String(++i).padStart(2,'0')),make('bdi','kb-code',item.sku||'—'),make('bdi','kb-amount','…'));
            }
            const current=cart.get(key)?.row || lines.lastElementChild;
            if(current)current.dataset.current='';
            // Selection moves after removal. Report the removed line, not its neighbour.
            const changed=cart.get(key);
            changedName.textContent=(changed || previous)?.row.querySelector('b')?.textContent || '—';
            counts.textContent=number(previous?.count ?? 0)+' → '+number(changed?.count ?? 0);
        },
        approval(required){ zeroActions(reviewingZero,required); },
        pricing(){ pricing=true; },
        clear(){
            zeroActions(false);
            pricing=false;
            resetHelp();
            facts.replaceChildren();
            for(const el of lines.querySelectorAll('.kb-amount'))el.textContent='…';
            sync();
        },
        price(cart,{items,header,tax,subtotal},total){
            zeroActions(total===0);
            pricing=false;
            resetHelp();
            let i=0;
            for(const {row} of cart.values())row.querySelector('.kb-amount').textContent=money(items[i++].total);
            facts.replaceChildren();
            // The basket heading already shows the line count.
            const showSubtotal=Number.isFinite(subtotal) && subtotal!==total;
            for(const [label,value] of [[t('lang_sub_total','Subtotal'),showSubtotal ? money(subtotal) : null],
                [t('lang_tax','Tax'),money(tax ?? items.reduce((sum,item)=>sum+(item.taxAmount||0),0))],
                [t('lang_modern_order_discount',t('lang_discount_title','Order discount')),header.salesExtraDiscount ? money(header.salesExtraDiscount) : null]]){
                if(value===null)continue;
                const part=make('div','');
                part.append(make('small','',label),make('bdi','',value));
                facts.append(part);
            }
        }
    };
}

export function cashCount({given,on,amounts,scaleMoney,money,load,t,dialog,
    host=given.closest('#change-panel'),id='cash-count',confirm='#confirm',feedback='change-result'}){
    const details=document.createElement('details');
    details.id=id;
    const summary=document.createElement('summary');
    summary.textContent=cashLabels(t).denominations;
    const fields=document.createElement('fieldset');
    details.append(summary,fields);
    host.append(details);
    // Keep the next Tab inside the count while the branch values are in flight.
    const status=document.createElement('div');
    status.setAttribute('role','status');
    const loading=t('lang_loading_2','Loading...');
    status.tabIndex=0;
    status.textContent=loading;
    fields.before(status);
    fields.setAttribute('aria-label',summary.textContent);
    given.setAttribute('aria-keyshortcuts','ArrowDown');
    let updating=false, generation=0;
    function reset(){
        generation++;
        fields.replaceChildren();
        status.hidden=false;
        status.textContent=loading;
        status.tabIndex=0;
        details.open=false;
    }
    on(given,'input',()=>{ if(!updating)reset(); });
    on(dialog,'close',reset);
    async function populate(){
        const current=++generation;
        status.hidden=false;
        status.tabIndex=0;
        status.textContent=loading;
        let list;
        try { list=await load(); } catch { list=null; }
        if(current!==generation || !dialog.open || !details.open || !dialog.isConnected)return;
        const waiting=document.activeElement===status;
        if(!Array.isArray(list)){
            status.textContent=t('lang_could_not_load_try_again','Could not load - try again.');
            const retry=document.createElement('button');
            retry.type='button';
            retry.textContent=t('lang_desktop_retry','Try again');
            status.append(' ',retry);
            status.tabIndex=-1;
            retry.onclick=()=>{ status.focus(); void populate(); };
            if(waiting)retry.focus();
            return;
        }
        const values=[...new Set(list.map(value=>amounts.parse(String(value))).filter(n=>n>0))].sort((a,b)=>b-a);
        if(!values.length){
            status.textContent=t('lang_no_denominations','No denominations available. Enter cash received above.');
            if(waiting)given.focus();
            return;
        }
        status.hidden=true;
        for(const minor of values){
            const label=document.createElement('label');
            label.textContent=money(minor/scaleMoney);
            const input=document.createElement('input');
            input.inputMode='numeric';
            // Only the digits run left to right. The grid follows the locale.
            input.dir='ltr';
            input.placeholder='0';
            input.dataset.minor=minor;
            input.setAttribute('aria-keyshortcuts','Control+ArrowUp');
            label.append(input);
            fields.append(label);
        }
        if(waiting && !given.disabled)fields.querySelector('input').focus();
    }
    on(given,'keydown',event=>{
        if(event.defaultPrevented || event.key!=='ArrowDown' || event.isComposing || event.altKey ||
            event.ctrlKey || event.metaKey || event.shiftKey || given.disabled)return;
        event.preventDefault();
        if(event.repeat)return;
        details.open=true;
        const target=firstInvalid() || fields.querySelector('input') || status.querySelector('button') || status;
        target.focus();
        if(target.tagName==='INPUT')target.select();
    });
    on(details,'toggle',()=>{
        if(!details.open){ generation++; return; }
        if(!fields.childElementCount)void populate();
    });
    // The displayed exact amount is only a suggestion while an empty count is open.
    const awaitingCount=()=>details.open && !Array.from(fields.elements).some(input=>input.value.trim()!=='');
    const firstInvalid=()=>fields.querySelector('input[aria-invalid=true]');
    on(fields,'keydown',event=>{
        const input=event.target;
        if(event.defaultPrevented || event.isComposing || event.altKey || event.metaKey ||
            (event.shiftKey && event.key!=='+') || given.disabled || input.tagName!=='INPUT')return;
        const key=event.key;
        // Jump back to cash without tabbing through every remaining note.
        if(event.ctrlKey){
            if(key==='ArrowUp'){
                event.preventDefault();
                if(!event.repeat)given.focus();
            }
            return;
        }
        if(key==='+' || key==='-' || key==='−'){
            event.preventDefault();
            if(event.repeat)return;
            const current=amounts.parse(input.value.trim() || '0');
            if(current===null || current%scaleMoney || current<0 || current/scaleMoney>99999){
                input.select();
                return;
            }
            const next=current/scaleMoney+(key==='+'?1:-1);
            if(next<0 || next>99999)return;
            input.value=String(next);
            input.dispatchEvent(new Event('input',{bubbles:true}));
            input.select();
            return;
        }
        if(['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(key)){
            const vertical=key==='ArrowUp' || key==='ArrowDown';
            // Keep normal text editing until the caret reaches the edge.
            if(!vertical && input.value && (input.selectionStart!==0 || input.selectionEnd!==input.value.length)){
                const edge=key==='ArrowRight'?input.value.length:0;
                if(input.selectionStart!==edge || input.selectionEnd!==edge)return;
            }
            event.preventDefault();
            const rect=input.getBoundingClientRect();
            const sign=key==='ArrowUp' || key==='ArrowLeft'?-1:1;
            let closest, distance=Infinity;
            for(const other of fields.elements){
                const box=other.getBoundingClientRect();
                const dx=box.left-rect.left, dy=box.top-rect.top;
                if(vertical?Math.abs(dx)>1:Math.abs(dy)>1)continue;
                const delta=sign*(vertical?dy:dx);
                if(delta>1 && delta<distance){closest=other;distance=delta;}
            }
            if(closest){closest.focus();closest.select();}
            else if(key==='ArrowUp')given.focus();
            return;
        }
        if(key!=='Enter')return;
        event.preventDefault();
        if(event.repeat || given.disabled)return;
        const invalid=firstInvalid();
        if(invalid){
            invalid.focus();
            invalid.select();
            return;
        }
        if(!awaitingCount())dialog.querySelector(confirm+':enabled')?.focus();
    });
    on(fields,'input',()=>{
        if(given.disabled)return;
        let sum=0;
        let firstError=true;
        for(const input of fields.elements){
            const count=amounts.parse(input.value.trim() || '0');
            const valid=count!==null && count%scaleMoney===0 && count/scaleMoney<=99999;
            input.setAttribute('aria-invalid',String(!valid));
            // Only the first error is named in the shared live region.
            if(!valid && firstError){
                input.setAttribute('aria-describedby',feedback);
                firstError=false;
            }else input.removeAttribute('aria-describedby');
            sum+=valid?count/scaleMoney*Number(input.dataset.minor):NaN;
        }
        updating=true;
        given.value=Number.isSafeInteger(sum)?amounts.format(sum/scaleMoney):'';
        given.dispatchEvent(new Event('input',{bubbles:true}));
        updating=false;
    });
    const lock=new MutationObserver(()=>{ fields.disabled=given.disabled; });
    lock.observe(given,{attributes:true,attributeFilter:['disabled']});
    return {
        reset,
        awaitingCount,
        error(){
            const invalid=firstInvalid();
            if(!invalid)return '';
            const value=money(Number(invalid.dataset.minor)/scaleMoney);
            // Keep the numeric limits in ascending order on one line in RTL too.
            const range='\u20660–\u206099999\u2069';
            return value+' · '+t('lang_enter_a_valid_quantity','Enter a valid quantity.')+' ('+range+')';
        },
        dispose:()=>lock.disconnect()
    };
}
