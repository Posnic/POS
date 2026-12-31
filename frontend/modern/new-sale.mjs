import { saleGuideAction } from './sale-guide.mjs';
import { mountBasketFinder } from './basket-finder.mjs';
import { sellerSearch } from './seller-search.mjs';
import { cartLabels, cashLabels } from './layout.labels.mjs';
import { mountStockEntry } from './stock-entry.mjs';
import { mountQuickSale } from './quick-sale.mjs';
import { mountKeyboard, cashCount, receiptAction } from './keyboard.mjs';
import { walletPayment, tenderAmounts, splitEditor, saleConfirmation, tenderLabel } from './tender.mjs';
import { mountRefund } from './refund.mjs';
import { mountBalance } from './balance.mjs';
import { mountDocumentBrowser, quotationReason } from './quote-browser.mjs';
import { mountQuotation } from './quotation.mjs';
import { mountHolds } from './holds.mjs';
import { mountSaleNotes } from './sale-notes.mjs';
import { mountTip, quotedDue, tipLabel } from './tips.mjs';
import { mountLoyalty, outcome, offerPointsRecovery, mountPendingPoints } from './loyalty.mjs';
import { mountBillActions } from './bill-actions.mjs';
import { mountCoupon } from './coupon.mjs';
import { mountCharges } from './charges.mjs';
import { discountGuidance, lineDiscountText, lineFields, mountLineDiscount, discountAmount, hasPercent, withoutPercent } from './line-discount.mjs';
import { mountApproval } from './approval.mjs';
import { customerMatch, customerPhoneCue, mountCustomer } from './customer.mjs';
import { mountQuantity } from './quantity.mjs';
import { families, mountVariants } from './variants.mjs';
import { mountWeight } from './weight.mjs';
import { fitsStock, lineKey, mountUnits, remainingBase, renderUnitPrice, showStock, stockAdjustment } from './units.mjs';
import { mountDrawer } from './drawer.mjs';
import { mountReceiptPicker } from './receipt-picker.mjs';
import { mountPaymentCorrection } from './payment-correction.mjs';
import { mountReceipt } from './receipt.mjs';
import { mountSaleTime } from './sale-time.mjs';
import { mountCamera } from './camera.mjs';
import { isSellerBadge, mountBarcode, productDetails } from './barcode.mjs';
import { registerRecovery, shiftSummary } from './register.mjs';
import { mountShortcuts } from './shortcuts.mjs';
// The host provides the authorized catalog page, checkout service and configured keys.
import {connectDisplay,customerBasket} from './display-host.mjs';

export function mountSale(root, { stockEntry, quickSale, loadSaleGuides, loadBasketFields, displayCheck, branchCountry, recoveredReceipt, readTender, readCopy, historyCorrection, savedPreview, recoverPoints, pendingPoints, pointsReview, allowDeferred, creditMinimum, keyboardActions, loadDenominations, saleTimeZone, invoiceClient, quotationClient, refundClient, authorizeDrawer, readReceipt, findReceipt, lockedReceipt, correctPayment, correctBill, browseReceipts, receiptShare, receiptDesign, previewReceiptQr, sellerClient, parkedZone, t = (_, english) => english, catalog, firstPage, loadTiles, products, lookup, lookupFirst, scale, askQuantity = false, quickEdit = false, tipsEnabled = false, chargesEnabled = false, couponsEnabled = false, customers, findCustomers, readPreviousDue, createCustomer, customerFields, locale, currency, digits, shop, registerName, checkoutMismatch, readShift, openRegister, resumeRegister, preview, pay, hold, parked, cashRecovery, previewHold, reviewCounts, resumeClassic, reviewClear, clearParked, reviewHold, cancelHold, settleHold, reviewBalance, settleBalance, canCollectCredit=true, authorizeDiscount, authorizeCheckoutDiscount, bindings, autoFocus = true, classic }) {
    const money = new Intl.NumberFormat(locale, { style: 'currency', currency,
        minimumFractionDigits: digits, maximumFractionDigits: digits }).format;
    const life = new AbortController();
    const on = (node, event, fn) => node.addEventListener(event, fn, { signal: life.signal });
    root.classList.add('modern-sale');
    root.innerHTML = `
      <header><strong></strong><span>New sale</span><button id="open-guide" aria-haspopup="dialog" aria-keyshortcuts="Alt+/">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><rect x="2" y="5" width="20" height="14" rx="3"/><path d="M5 9h2m2 0h2m2 0h2m2 0h2M5 12h2m2 0h2m2 0h2m2 0h2M8 15h8"/></svg><bdi></bdi>
      </button><button id="about-design" aria-haspopup="dialog">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v2m-2 2h2v6m-2 0h4"/></svg><bdi></bdi>
      </button><button id="classic">Classic</button></header>
      <dialog id="design-story" aria-labelledby="story-title">
        <form method="dialog">
          <h2 id="story-title">Posnic</h2>
          <h3>GPT 6.3 Astra</h3>
          <p>Our proposed design name for Posnic. Keep the next action easy to find and every amount easy to check, from the first sale of the day to the last.</p>
          <button>Close</button>
        </form>
      </dialog>
      <section id="products" aria-label="Products" tabindex="-1">
        <div id="receipt-status" aria-live="polite"></div>
        <div class="search">
          <div><label for="product-query">Search products</label>
            <button id="shelf-photos" type="button" aria-pressed="true" aria-controls="product-results">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
                <rect x="3" y="3" width="18" height="18" rx="4"/><circle cx="9" cy="9" r="2"/><path d="m4 18 6-5 3 2 4-5 4 5"/>
              </svg><bdi></bdi>
            </button>
            <button id="scan-camera" hidden aria-label="Scan with camera" title="Scan with camera" aria-haspopup="dialog">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
                <path d="M3 6h4l2-3h6l2 3h4a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1Z"/>
                <circle cx="12" cy="13" r="4"/>
              </svg>
            </button>
            <button id="barcode-mode" aria-pressed="false" title="Search only exact barcodes">Barcode</button>
          </div>
          <div><input id="product-query" type="search" autocomplete="off" placeholder="Name, SKU or barcode">
            <button id="lookup-code" hidden></button>
          </div>
          <div id="scan-notice" aria-live="polite"></div>
        </div>
        <dialog id="barcode-picker" aria-labelledby="barcode-title" aria-describedby="barcode-code">
          <h2 id="barcode-title"></h2>
          <p id="barcode-code"><span></span> · <bdi id="scanned-code" dir="ltr"></bdi> <output hidden></output></p>
          <div class="badge-error" role="alert"></div>
          <div id="barcode-options"></div>
          <button id="cancel-scan" autofocus>Cancel</button>
        </dialog>
        <div id="product-feedback">
          <p aria-live="polite" aria-atomic="true"></p>
          <button id="retry-products" hidden></button>
          <button id="reset-products" hidden></button>
        </div>
        <div class="shelf" id="product-results"></div>
        <nav id="pages" aria-label="Product pages" hidden>
          <button id="previous-products">Previous</button><span aria-live="polite" aria-atomic="true"></span><button id="next-products">Next</button>
        </nav>
      </section>
      <button id="open-cart" class="primary" aria-controls="sale-cart">
        <span>View cart</span><b></b>
      </button>
      <aside id="sale-cart" aria-label="Cart">
        <div class="cart-heading">
          <h1>Cart</h1><button type="button" class="line-count" id="find-basket-line" aria-haspopup="dialog" disabled></button>
          <button id="open-customer-display" type="button" hidden></button>
          <button id="sale-note" type="button" aria-haspopup="dialog" hidden></button>
          <button id="back-products" aria-controls="products">Back to products</button>
        </div>
        <div class="cart-people">
          <label><span class="customer-label">Customer</span><select><option value="">Walk-in</option></select></label>
          <button id="edit-sale-customer" hidden aria-haspopup="dialog"></button>
          <div id="seller-selection" hidden></div>
        </div>
        <div class="lines"></div>
        <div class="cart-guide">
          <div>
            <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M3 4h2l3 12h11l2-9H6M9 11h9M12 8v7m4-7v7"/>
              <circle cx="10" cy="20" r="1"/><circle cx="18" cy="20" r="1"/>
            </svg>
            <strong></strong><span></span>
          </div>
        </div>
        <div id="stock-notice" aria-live="polite"></div>
        <div role="status"></div>
        <div class="discount"><label>Order discount<input aria-describedby="discount-policy" inputmode="decimal" placeholder="0"></label>
          <button aria-label="Fixed discount" aria-pressed="true"></button>
          <button aria-label="Percentage discount" aria-pressed="false">%</button>
        </div>
        <div id="discount-policy" aria-live="polite"></div>
        <label id="discount-reason" hidden>Discount note (optional)<input id="discount-note" autocomplete="off"></label>
        <div class="total">Total <output></output></div>
        <button class="primary" id="review" disabled>Review cash payment</button>
      </aside>
      <dialog id="customer-picker" aria-labelledby="find-title">
        <h2 id="find-title"></h2>
        <label><span></span><input type="search" autocomplete="off" dir="auto"></label>
        <p id="customer-ambiguity" role="status" hidden></p>
        <div aria-live="polite"></div><button type="button" id="cancel-find">Cancel</button>
      </dialog>
      <dialog id="cash" aria-labelledby="cash-title">
        <span id="cash-progress" role="status" hidden></span><div class="cash-heading"><h2 id="cash-title">Cash payment</h2>
        <button type="button" id="payment-note" aria-haspopup="dialog"></button></div>
        <p></p><div class="tender-body"><div class="tender-methods"><button id="use-wallet" aria-pressed="false" hidden></button>
        <div id="wallet-hold" role="status" dir="auto" hidden></div>
        <button id="split-toggle" aria-expanded="false" aria-controls="split-panel" hidden>Other payment methods</button>
        <div id="split-panel" hidden><div></div><small role="status" dir="auto" id="split-note"></small></div>
        <button id="pay-later" aria-expanded="false" aria-controls="credit-review" hidden>Pay later</button>
        <div id="credit-review" hidden>
          <label>Cash received today<input id="credit-cash" inputmode="decimal" autocomplete="off" aria-describedby="credit-help"></label>
          <small id="credit-help" role="status" aria-atomic="true"></small>
        </div>
        </div><dl aria-live="polite"></dl></div>
        <div id="split-due" role="status" hidden><span>Cash due</span><bdi></bdi></div>
        <div id="excluded-cash" class="excluded-tender" role="status" aria-atomic="true" hidden></div>
        <div id="change-panel" hidden>
          <label>Cash received<input id="cash-given" inputmode="decimal" autocomplete="off" aria-describedby="change-result"></label>
          <div id="change-result" dir="auto" role="status" aria-atomic="true"></div>
        </div><p id="separate-tip" hidden></p><p id="cash-reason" hidden></p><div id="cash-notes" hidden></div><div id="cash-alert" role="alert"></div>
        <button type="button" id="sale-time" aria-haspopup="dialog" hidden></button>
        <div id="cash-register-warning" role="status" dir="auto" hidden></div>
        <footer><button id="cancel">Back</button><button class="primary" id="confirm">Confirm cash</button></footer>
      </dialog>`;
    const get = selector => root.querySelector(selector);
    const cashText=cashLabels(t);
    const search = get('.search input'), customer = get('select'), discount = get('.discount input');
    get('header span').textContent = t('lang_new_sale', 'New sale');
    function headerAction(id,label) {
        const control=get(id);
        control.title=label;
        control.setAttribute('aria-label',label);
        control.querySelector('bdi').textContent=label;
    }
    headerAction('#about-design',t('lang_about','About'));
    headerAction('#open-guide',t('lang_shortcut_title','Shortcuts'));
    get('#classic').textContent=t('lang_modern_keys_classic','Classic');
    get('#design-story button').textContent=t('lang_close','Close');
    get('#products').setAttribute('aria-label', t('lang_products', 'Products'));
    get('label[for="product-query"]').textContent = t('lang_search_products', 'Search products');
    get('#shelf-photos bdi').textContent=t('lang_item_photos_title','Photos');
    get('#barcode-mode').textContent = t('lang_barcode_title', 'Barcode');
    const findCode=get('#lookup-code');
    findCode.textContent=t('lang_search','Search');
    const submitHint=findCode.textContent+' · Enter ↵';
    get('#barcode-title').textContent = t('lang_choose_product_for_this_barcode', 'Choose a product for this barcode');
    get('#barcode-code span').textContent = t('lang_barcode_title', 'Barcode');
    get('#find-title').textContent = t('lang_search_customers', 'Search customers');
    get('#customer-picker label span').textContent = [t('lang_name_title', 'Name'), t('lang_phone_title', 'Phone'), t('lang_email_title', 'Email')].join(' · ');
    get('#cancel-scan').textContent = get('#cancel-find').textContent = t('lang_cancel', 'Cancel');
    get('#cancel').textContent = t('lang_back_title', 'Back');
    get('.customer-label').textContent = t('lang_customer', 'Customer');
    const totalCaption=get('.total').firstChild, totalTitle=t('lang_total_title','Total')+' ';
    totalCaption.nodeValue=totalTitle;
    get('#credit-review label').firstChild.nodeValue = t('lang_modern_cash_today', 'Cash received today');
    get('#change-panel label').firstChild.nodeValue = t('lang_cash_received', 'Cash received');
    get('#split-due span').textContent = cashText.due;
    const walkIn = t('lang_walk_in_customer', 'Walk-in');
    customer.options[0].textContent = walkIn;
    const {title:cartTitle,view:viewCart} = cartLabels(t);
    get('.cart-guide strong').textContent=t('lang_no_items','No items');
    get('.cart-guide span').textContent=t('lang_scan_barcode_or_search_products','Scan barcode or search products');
    get('#sale-cart').setAttribute('aria-label', cartTitle);
    get('.cart-heading h1').textContent = cartTitle;
    get('#back-products').textContent = t('lang_modern_back_products', t('lang_back_to_items', 'Back to products'));
    const discountCaption=t('lang_modern_order_discount',t('lang_discount_title','Order discount'));
    const cashReview=t('lang_modern_review_cash',t('lang_kot_workspace_review','Review cash payment'));
    const paymentReview=t('lang_modern_review_options',t('lang_kot_workspace_review','Review payment options'));
    get('.discount label').firstChild.nodeValue = discountCaption;
    search.placeholder = t('lang_modern_product_hint', t('lang_search_or_scan_barcode', 'Name, SKU or barcode'));
    const requestApproval = authorizeDiscount && mountApproval(root,on,authorizeDiscount,'discount',t('lang_modern_approve_discount','Approve discount'),t);
    const checkoutApproval=requestApproval || (authorizeCheckoutDiscount &&
        mountApproval(root,on,authorizeCheckoutDiscount,'discount',t('lang_manager_approval','Manager approval'),t));
    const editLine = quickEdit && mountLineDiscount(root,{on,t,money,currency,locale,digits,signal:life.signal});
    const notes=mountSaleNotes(root,{on,t});
    get('#discount-reason').firstChild.nodeValue=t('lang_discountnote_title','Discount note (optional)');
    const note = get('#discount-note'), policy = get('#discount-policy');
    const fixed = get('.discount button'), percent = get('.discount button:last-child');
    const saleTime = mountSaleTime(root,{zone:saleTimeZone,locale,on,t,onCorrected(){
        get('#cash [role=alert]').textContent='';
        showTender(!!quote.wallet);
        if (get('#sale-time').hidden) {
            const target = !changePanel.hidden ? given : !creditPanel.hidden ? received : get('#cancel');
            target.focus();
        }
    }});
    const review = get('#review'), dialog = get('#cash'), confirm = get('#confirm');
    const drawer=mountDrawer(root,{on,t,authorizeDrawer,bridge:window.electronAPI?.cashDrawer});
    const receipt=readReceipt && mountReceipt(root,{on,t,locale,currency,digits,readReceipt,findReceipt,browseReceipts,lockedReceipt,correctPayment,correctBill,requestApproval,money,
        corrected(sale,result){
            refreshPrices();
            if(cart.size)return;
            for(const target of [status,get('#receipt-status')]){
                if(target.querySelector('.receipt-number')?.textContent!=='#'+sale.sale_number)continue;
                target.textContent=result.saved?t('lang_retail_updated','Bill updated'):t('lang_retail_check','Check this bill');
                appendNumber(sale.sale_number,target);
                receipt.offer(sale,target);
            }
        },receiptShare,receiptDesign,previewReceiptQr,onBusy:controls});
    const refund=refundClient && mountRefund(root,{on,t,money,locale,digits,client:refundClient,receipt,
        pickUnit:(item,stock,countFor)=>chooseUnit(item,false,stock,countFor),
        measure:(item,before,options)=>weigh(item,before,options),refresh:refreshPrices,
        resumeScan(){if(!cart.size && !pending && !scanning)search.focus();},
        unconfirmed(sale,message){
            // A previous partial refund on this same bill is not confirmation of this one.
            if(cart.size || !refundClient.cashOnly)return;
            for(const target of [status,get('#receipt-status')]){
                if(target.querySelector('.receipt-number')?.textContent!=='#'+sale.sale_number)continue;
                target.textContent=message;
                appendNumber(sale.sale_number,target);
            }
        },
        recorded(sale,result){
            if(cart.size || !refundClient.cashOnly)return;
            for(const target of [status,get('#receipt-status')]){
                if(target.querySelector('.receipt-number')?.textContent!=='#'+sale.sale_number)continue;
                // The old preview is a snapshot of the original payment.
                target.textContent=t('lang_modern_refund_recorded','Refund recorded.')+' '+money(result.return_amount);
                appendNumber(sale.sale_number,target);
            }
        },
        pointsChanged(number){
            // A receipt's post-sale balance and change are stale after a return.
            for(const target of [status,get('#receipt-status')]){
                if(target.querySelector('.receipt-number')?.textContent==='#'+number &&
                    target.firstChild?.nodeType===3)
                    target.firstChild.nodeValue=t('lang_modern_refund_recorded','Refund recorded.')+' ';
            }
        },
        exchanged(result){
            for(const target of [status,get('#receipt-status')]){
                target.textContent=(result.return_only?t('lang_exchange_kept','Return kept. No replacement sale.'):t('lang_exchange_done','Exchange recorded'))+' · ';
                appendNumber(result.sale_number,target);
                receipt?.offer(result,target);
                refund.offer(result,target);
            }
        }
    });
    const status = get('[role=status]'), output = get('#sale-cart .total output'), lines = get('.lines');
    let openCustomerPicker, customerEntry, deferred, customerIssue, receiptPhone;
    const cart = new Map();
    const shortages=new Map();
    let charges=[];
    let couponCode='';
    const sellerMount=get('#seller-selection');
    const seller=sellerClient && window.salespersonPicker(sellerMount,sellerClient,null,()=>{
        if(!life.signal.aborted && !root.querySelector('dialog[open]'))search.focus();
    },t,options=>sellerSearch({...options,locale,reportBadgeError(text){
        if(life.signal.aborted)return true;
        const picker=get('#barcode-picker');
        picker.querySelector('.badge-error').textContent=picker.open?text:'';
        return picker.open;
    }}));
    const sellerLabel=name=>name && t('lang_salesperson','Salesperson')+' · '+'\u2068'+name+'\u2069';
    // Only the label is for the cashier. Option text remains the original
    // customer name for checkout, holds and printed documents.
    function customerOption(person, matches) {
        const option=new Option(person.name || '',person.id);
        if (person.id) {
            const cue=customerPhoneCue(person,matches);
            if (!option.text.trim()) {
                option.label=t('lang_customer','Customer');
                if (cue) option.dataset.shortLabel=cue;
            }
            if (cue) option.label+=' · '+cue;
        }
        return option;
    }
    const customerLabel=()=>customer.selectedOptions[0].label+(deferred?' · Save with sale':'');
    // Editors must show the same amount as payment, even when a service
    // returns a partial quote. Validate against the exact draft sent.
    async function priceAdjustment(draft) {
        const pricing=await preview(draft);
        const due=quotedDue(pricing,draft,t);
        if(!Number.isFinite(due) || due<0)throw Error(t('lang_enter_a_valid_amount','Enter a valid amount.'));
        return {...pricing,due};
    }
    let points, memberOffer;
    const claimsKey=event=>shortcuts.claimsKey(event);
    const billActions=mountBillActions(root,{on,signal:life.signal,t,claimsKey,
        groupDisplay:!!(couponsEnabled || tipsEnabled || chargesEnabled || browseReceipts || quotationClient || invoiceClient)});
    let correctingHistory=false,lastPayment;
    // History and collected bills use the same freshly authorized saved copy.
    let copies,copyDenied;
    function copyViewer(){
        return copies??=mountReceipt(root,{on,t,locale,currency,digits,readReceipt:async record=>{
                if(!record.recovered)return readCopy(record);
                const result=await browseReceipts({id:record._id});
                const sale=result.list[0];
                if(result.list.length!==1 || sale._id!==record._id || sale.sales_id!==record.sales_id ||
                    sale.counterCopy!==true || sale.currencyCode!==currency || sale.currencyDigits!==precision ||
                    !(sale.sales_total>0))throw Object.assign(Error(),{status:409});
                return readCopy(sale);
            },
            denied:error=>copyDenied?.(error)});
    }
    function previewCopy(record,denied){
        if(copies?.dialog.open)return;
        copyDenied=denied;
        copyViewer().openCopy(record);
    }
    let recoveredAction;
    if(browseReceipts && !readReceipt){
        const canStartReturn=()=>refund && !refund.find.disabled && !refund.pending &&
            !pending && !uncertain && !cart.size && !life.signal.aborted;
        const picker=mountReceiptPicker(root,null,{on,t,locale,digits,browseReceipts,
            previewCopy:readCopy && previewCopy,
            correctTender:historyCorrection && (async ({record,launcher,dialog,active,refresh})=>{
                const info=await historyCorrection.reviewCorrection(record._id,record.sales_id,record.sales_total);
                // A delayed review must not cover a different receipt or a
                // newly opened return, nor take focus from a different action.
                if(!active() || !dialog.open || root.querySelector('#payment-review') ||
                    root.querySelectorAll('dialog[open]').length!==1 ||
                    (document.activeElement!==launcher && document.activeElement!==dialog &&
                        document.activeElement!==document.body))return;
                const editor=mountPaymentCorrection(root,dialog,{
                    launcher,t,locale,save:historyCorrection.saveCorrection,
                    on:(el,event,handler)=>el.addEventListener(event,handler),
                    onBusy(){correctingHistory=editor.pending;},
                    changed:async (sale,result)=>{
                        if(!active())return;
                        const same=lastPayment?.id===sale._id;
                        if(same)lastPayment.update(t('lang_retail_check','Check this bill'));
                        const next=await refresh(result.saved);
                        if(same && next && lastPayment?.id===sale._id)lastPayment.refreshed(next);
                    }
                });
                editor.offer({_id:record._id,sale_number:record.sales_id},info);
                await editor.start();
            }),
            paymentFor:record=>readTender && record.currencyCode===currency && record.currencyDigits===digits &&
                record.sales_total>0 && (mode=>readTender(record._id,record.sales_id,record.sales_total,mode)),
            async returnAction(record,itemQuery){
                if(!canStartReturn() || !refundClient.cashOnly || record.currencyCode!==currency ||
                    record.currencyDigits!==digits)return;
                // Only an explicitly opened receipt gets a read-only eligibility check.
                // Opening the return dialog rechecks the live sale and pending requests.
                const review=await refundClient.review({id:record._id});
                if(review?.unavailable || !review?.lines?.length || review.id!==record._id ||
                    review.number!==record.sales_id || !canStartReturn())return;
                return ()=>{
                    if(canStartReturn())refund.open({_id:record._id,sale_number:record.sales_id},
                        ()=>picker.refresh(record._id),itemQuery);
                };
            }
        });
        billActions.register(picker.trigger,picker.dialog);
        if(recoveredReceipt && readCopy){
            const action=document.createElement('button');
            action.type='button';
            action.id='recovered-receipt';
            action.setAttribute('aria-haspopup','dialog');
            action.textContent=t('lang_receipt_preview','Receipt preview');
            appendNumber(recoveredReceipt.sales_id,action);
            recoveredAction=action;
            billActions.register(action,copyViewer().dialog);
            on(action,'click',()=>{
                if(action.hidden || pending || uncertain || get('dialog[open]'))return;
                previewCopy({...recoveredReceipt,recovered:true},()=>{
                    action.hidden=true;
                    status.textContent=get('#receipt-status').textContent=t('lang_you_do_not_have_permission_for_that','You do not have permission for that.');
                });
            });
        }
    }
    const renderPoints=mountLoyalty(root,{
        actions:billActions,t,
        on,signal:life.signal,money,locale,customerName:customerLabel,
        price:used=>priceAdjustment({...saleDraft(),redeem_points:used}),
        apply:offer=>{
            points=offer;
            if(!offer)memberOffer=undefined;
            update();
            // An empty redemption hides the trigger during repricing. Keep
            // the next shortcut on the till instead of losing focus to body.
            if(!offer)(compact.matches?get('#choose-customer'):search)?.focus();
        }
    });
    const coupon = couponsEnabled ? mountCoupon(root,{
        actions:billActions,
        t,on,signal:life.signal,money,
        customerName:customerLabel,
        chooseCustomer:findCustomers ? ()=>openCustomerPicker() : undefined,
        price:code=>priceAdjustment({...saleDraft(),coupon_code:code}),
        apply:code=>{couponCode=code;update();}
    }) : undefined;
    let tip;
    const renderTip = tipsEnabled ? mountTip(root, {
        actions:billActions,
        on, t, money, currency, digits, locale,
        apply(value) { tip=value; update(); }
    }) : undefined;
    const renderCharges = chargesEnabled ? mountCharges(root,{
        actions:billActions,t,on,signal:life.signal,money,locale,currency,digits,
        price:entries=>{
            const draft=saleDraft();
            if(!entries.length && charges.length)delete draft.charges;
            else draft.charges=entries;
            return priceAdjustment(draft);
        },
        apply:entries=>{charges=entries;update();}
    }) : undefined;
    const pendingReceipts=pendingPoints && recoverPoints && mountPendingPoints(root,{
        actions:billActions,t,on,signal:life.signal,pendingPoints,recoverPoints
    });
    const compact = window.matchMedia('(max-width: 760px)');
    const openCart = get('#open-cart');
    const backProducts = get('#back-products');
    function ready() {
        keyboard.sync();
        // Keep F2 available even when the cashier opts out of input focus.
        const target = autoFocus || search.value ? search : get('#products');
        target.focus({preventScroll:true});
        // Closing nested pickers can restore DOM focus without a text caret.
        if (target === search && !search.value) search.setSelectionRange(0,0);
    }
    // Reveal only inside the basket. Scanners must keep their caret and the
    // page must not scroll away from the payment controls.
    function revealLine(row) {
        if (!row || !lines.clientHeight) return;
        const viewport=lines.getBoundingClientRect(), box=row.getBoundingClientRect();
        if (box.top<viewport.top || box.height>viewport.height) lines.scrollTop+=box.top-viewport.top;
        else if (box.bottom>viewport.bottom) lines.scrollTop+=box.bottom-viewport.bottom;
    }
    function showCart(active) {
        root.classList.toggle('show-cart',active);
        if (active) revealLine(lines.querySelector('[data-recent]'));
    }
    on(openCart,'click',() => {
        showCart(true);
        backProducts.focus();
    });
    on(backProducts,'click',() => {
        showCart(false);
        search.focus();
    });
    on(compact,'change',() => {
        // These dialogs are mounted outside the cart. Keep their openers
        // visible so the browser can restore focus on dismissal.
        showCart(compact.matches && (get('aside').contains(document.activeElement) || !!get('#cash[open],#sale-coupon[open],#sale-tip[open],#sale-charges[open],#balance[open],#customer-picker[open],#customer-entry[open]')));
    });
    on(window,'beforeunload',event => {
        // An uncertain submission is already in the journal. Reload opens recovery.
        if (!uncertain && (correctingHistory || refund?.pending || receipt?.pending || deferred || customerEntry?.open || scanning || pending || cart.size || customer.value || discount.value)) {
            event.preventDefault();
            event.returnValue = true;
        }
    });
    function amountDue(text) {
        if(totalCaption.nodeValue!==totalTitle)totalCaption.nodeValue=totalTitle;
        output.textContent = text;
        openCart.querySelector('b').textContent = text;
    }
    let revision = 0, quote, scanning = false, cameraOpen = false, pending = false, uncertain = false, percentage = false;
    get('strong').textContent = get('strong').title = registerName || shop;
    get('strong').dir = 'auto';
    if (registerName) {
        const label=get('header span');
        label.textContent = shop;
        label.title = shop;
        label.dir = 'auto';
        label.classList.add('shift-shop');
    }
    const shiftButton=readShift && registerName ? shiftSummary(root,{
        on,readShift,t,money,shop,registerName,signal:life.signal,openRegister,
        reviewReturn:refund && (sale=>refund.open(sale)),
        pendingCash:cashRecovery && (()=>cashRecovery.pending()),
        reviewCash:cashRecovery && (hold || parked) && (done=>holdControls.reviewCash(done)),
        canLeave:()=>!get('#classic').disabled && !search.value && !seller?.value() &&
            !cart.size && !customer.value && !deferred && !discount.value && !notes.conflict() &&
            !scanning && !cameraOpen && !pending && !uncertain && !receipt?.pending && !quote
    }) : null;
    fixed.textContent = currency;
    // Keep previous debt beside the selected buyer, separate from this basket,
    // tender, customer display, receipt and stored draft.
    const account = document.createElement('span');
    account.id='previous-account';
    account.setAttribute('role','status');
    account.setAttribute('aria-atomic','true');
    account.hidden=true;
    let accountRequest;
    const accountLabel=t('lang_previous_account_balance','Previous account balance');
    const accountRetry=button(accountLabel+' · '+t('lang_retry','Retry'),t('lang_retry','Retry'),()=>{
        if(!accountRequest || checkoutMismatch?.())return;
        // Restore focus before the temporary action disappears. The result
        // must never move it again once the cashier resumes scanning.
        (compact.matches && root.classList.contains('show-cart') ? get('#choose-customer') : search).focus();
        showAccount();
    });
    accountRetry.id='retry-account';
    accountRetry.type='button';
    accountRetry.hidden=true;
    const accountFeedback=document.createElement('div');
    accountFeedback.id='account-feedback';
    accountFeedback.hidden=true;
    accountFeedback.append(accountRetry);
    if(readPreviousDue)get('.cart-people').after(accountFeedback);
    function clearAccount() {
        accountRequest=undefined;
        accountFeedback.hidden=true;
        accountRetry.hidden=true;
        if(account.parentElement===accountFeedback)get('#choose-customer').after(account);
        account.hidden=true;
        account.replaceChildren();
    }
    async function showAccount() {
        clearAccount();
        const id=customer.value;
        if(!readPreviousDue || !id || deferred || checkoutMismatch?.())return;
        const request=accountRequest={};
        const current=()=>request===accountRequest && !life.signal.aborted &&
            id===customer.value && !checkoutMismatch?.();
        try {
            const due=await readPreviousDue(id);
            if(!current() || due===0)return;
            const value=document.createElement('bdi');
            value.textContent=money(due);
            account.append(accountLabel+' ',value);
        } catch (error) {
            if(!current())return;
            account.textContent=accountLabel+' · '+(error.status===409
                ? t('lang_needs_review','Needs review') : t('lang_about_unavailable','Unavailable'));
            if(error.retryable){
                accountFeedback.prepend(account);
                accountFeedback.hidden=false;
                accountRetry.hidden=false;
            }
        }
        account.hidden=false;
    }
    for (const c of customers) customer.add(customerOption(c));
    const picker = get('#customer-picker');
    if (findCustomers) {
        let reviewCustomer=false;
        openCustomerPicker=()=>{
            reviewCustomer=false;
            input.value='';
            picker.showModal();
            lookup();
        };
        const trigger = button(t('lang_choose_customer_2', 'Choose customer'), walkIn, openCustomerPicker);
        trigger.id = 'choose-customer';
        customer.hidden = true;
        customer.after(trigger);
        if(readPreviousDue) trigger.after(account);
        const input = get('#customer-picker input'), results = get('#customer-picker div');
        const help=get('#customer-ambiguity');
        const hint=t('lang_customer_match_hint','Similar matches. Type an email address to narrow the list.');
        let timer, generation = 0, lookupNow, pendingCustomer, customerIntent;
        const edit=get('#edit-sale-customer');
        if (createCustomer && Array.isArray(customerFields)){
            edit.textContent=t('lang_action_edit','Edit')+' · '+t('lang_customer','Customer');
            customerEntry=mountCustomer(root,{fields:customerFields,allowDeferred,create:createCustomer,on,picker,select,search:input,
                recover(query){
                    // The write may never have reached the server. A single
                    // name match could be a different, existing customer.
                    reviewCustomer=true;
                    if(!picker.open)picker.showModal();
                    input.value=query;
                    input.focus();
                    lookup();
                },
                current:()=>deferred,issue:()=>customerIssue,edit,t});
        }
        function select(person, matches) {
            if (customer.value!==person.id) points=undefined;
            customerIssue=undefined;
            deferred=person.draft;
            receiptPhone=person.receiptPhone;
            edit.hidden=!deferred;
            const option=customerOption(person,matches);
            customer.replaceChildren(option);
            showAccount();
            trigger.textContent = option.dataset.shortLabel || customerLabel();
            trigger.setAttribute('aria-label', t('lang_choose_customer_2', 'Choose customer') + ', ' + trigger.textContent);
            picker.close();
            if(compact.matches && root.classList.contains('show-cart'))trigger.focus();
            else search.focus();
            update();
            coupon?.customerChanged();
        }
        function markCurrent(control,id) {
            if(customer.value!==String(id))return;
            control.setAttribute('aria-current','true');
            const tick=document.createElement('span');
            tick.setAttribute('aria-hidden','true');
            tick.textContent='✓ ';
            (control.querySelector('bdi') || control).prepend(tick);
        }
        function reset() {
            clearTimeout(timer);
            lookupNow=undefined;
            pendingCustomer=false;
            customerIntent=undefined;
            help.hidden=true;
            help.textContent='';
            input.removeAttribute('aria-describedby');
            generation++;
            results.replaceChildren();
        }
        reset();
        function cancelLookup() {
            picker.close();
            // A compact cart hides the scanner. Otherwise a pointer-opened
            // picker should leave the till ready for the next barcode.
            if (compact.matches && root.classList.contains('show-cart')) trigger.focus();
            else if (document.activeElement === trigger) search.focus();
        }
        on(get('#cancel-find'), 'click', cancelLookup);
        on(picker, 'cancel', event=>{ event.preventDefault(); cancelLookup(); });
        on(picker, 'close', () => { if(!picker.open){ input.value = ''; reset(); } });
        on(input,'blur',()=>{ customerIntent=undefined; });
        on(window,'blur',()=>{ customerIntent=undefined; });
        on(picker,'keydown',event=>{
            if(event.isComposing)return;
            if(event.repeat){
                if(event.key==='Enter')event.preventDefault();
                return;
            }
            // A filled search input otherwise consumes Escape to clear its text
            // and leaves the scanner trapped inside the customer picker.
            if(event.key==='Escape'){
                event.preventDefault();
                cancelLookup();
                return;
            }
            if(event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)return;
            if((event.key==='PageDown' || event.key==='PageUp') &&
                (event.target===input || results.contains(event.target))){
                const destination=results.querySelector('[aria-keyshortcuts="'+event.key+'"]');
                if(destination){
                    event.preventDefault();
                    input.focus();
                    lookup(Number(destination.dataset.customerPage),true);
                }
                return;
            }
            const options=[...results.querySelectorAll('button')];
            // Count deliberate moves while a typed lookup is in flight.
            // Zero means the operator moved back to search. Never turn a
            // queued arrow sequence into permission to select a customer.
            if(event.target===input && pendingCustomer &&
                (event.key==='ArrowDown' || event.key==='ArrowUp')){
                event.preventDefault();
                const position=typeof customerIntent==='number'?customerIntent:0;
                customerIntent=Math.max(0,position+(event.key==='ArrowDown'?1:-1));
                clearTimeout(timer);
                lookupNow?.();
            } else if(event.target===input && event.key==='Enter' && pendingCustomer){
                event.preventDefault();
                if(pendingCustomer==='typed' && typeof customerIntent!=='number')customerIntent=reviewCustomer?1:'select';
                clearTimeout(timer);
                lookupNow?.();
            } else if(event.target===input && event.key==='Enter' && options.length===1 && input.value.trim() && !options[0].dataset.customerPage){
                event.preventDefault();
                if(reviewCustomer)options[0].focus();
                else options[0].click();
            } else if(['ArrowDown','ArrowUp'].includes(event.key) && options.length){
                event.preventDefault();
                const index=options.indexOf(event.target);
                if(event.key==='ArrowUp' && index<=0)input.focus();
                else options[Math.min(options.length-1,index+(event.key==='ArrowDown'?1:-1))].focus();
            }
        });
        on(input, 'input', () => { reviewCustomer=false; lookup(); });
        function lookup(page=1,focusFirst=false) {
            reset();
            const token=generation, query=input.value.trim();
            const status=document.createElement('span');
            status.textContent=t('lang_searching','Searching…');
            if (!query) {
                const guest=button(walkIn,walkIn,()=>select({name:walkIn,id:''}));
                markCurrent(guest,'');
                results.append(guest);
            }
            results.append(status);
            results.scrollTop=0;
            // Enter can accept a unique typed match, never a browse or paging result.
            pendingCustomer=focusFirst?'page':query && page===1?'typed':false;
            if(focusFirst)customerIntent=1;
            lookupNow=async()=>{
                lookupNow=undefined;
                try {
                    const {matches,more}=await findCustomers(query,page);
                    if(token!==generation || life.signal.aborted || !picker.open)return;
                    // Reject an incomplete page before rendering any selectable
                    // rows. A missing identifier must never become a walk-in.
                    if(!Array.isArray(matches) || matches.some(person=>
                        typeof person?.id!=='string' || !person.id.trim() ||
                        !(String(person.name || '').trim() || String(person.phone || '').trim())
                    )) throw new Error('Invalid customer lookup response');
                    const rows=document.createDocumentFragment();
                    if(matches.some(person=>customerMatch(person,matches)==='check')){
                        help.hidden=false;
                        help.textContent=hint;
                        input.setAttribute('aria-describedby',help.id);
                    }
                    function pageButton(label,destination) {
                        const control=button(label,label,()=>{
                            input.focus();
                            lookup(destination);
                        });
                        control.dataset.customerPage=destination;
                        control.setAttribute('aria-keyshortcuts',destination>page?'PageDown':'PageUp');
                        return control;
                    }
                    if(page>1)rows.append(pageButton(t('lang_previous_page','Previous page'),page-1));
                    for(const c of matches){
                        const label=[c.name,c.phone].filter(Boolean).join(' · ');
                        const row=button(label,'',()=>select(c,matches));
                        row.className='customer-result';
                        const name=document.createElement('bdi');
                        name.textContent=c.name;
                        row.append(name);
                        if(c.phone){
                            const phone=document.createElement('bdi');
                            phone.dir='ltr';
                            phone.textContent=c.phone;
                            row.append(phone);
                        }
                        markCurrent(row,c.id);
                        rows.append(row);
                    }
                    if(more)rows.append(pageButton(t('lang_next_page','Next page'),page+1));
                    if(!matches.length && (query || page>1))rows.append(t('lang_no_matching_customers','No matching customers'));
                    status.replaceWith(rows);
                    if(typeof customerIntent==='number' && customerIntent>0 && document.activeElement===input){
                        const people=results.querySelectorAll('.customer-result');
                        if(people.length)people[Math.min(customerIntent,people.length)-1].focus();
                    } else if(customerIntent==='select' && matches.length===1 && !more && document.activeElement===input &&
                        input.value.trim()===query)select(matches[0]);
                } catch {
                    if(token===generation && !life.signal.aborted && picker.open){
                        const retry=t('lang_desktop_retry','Try again');
                        status.className='customer-search-error';
                        status.textContent=t('lang_search_failed',
                            t('lang_failed_to_load_details','Could not load customers.'));
                        results.append(button(retry,retry,()=>{input.focus();lookup(page);}));
                    }
                } finally {
                    if(token===generation){ pendingCustomer=false; customerIntent=undefined; }
                }
            };
            if(focusFirst)lookupNow();
            else timer=setTimeout(lookupNow,180);
        }
    } else picker.remove();

    function button(label, text, action) {
        const b = document.createElement('button');
        b.textContent = text;
        b.setAttribute('aria-label', label);
        b.onclick = action;
        return b;
    }
    let searchVersion = 0, searchTimer, runSearch, waiting = false, productIntent;
    const tileProducts=new WeakMap();
    let visibleCatalogue, pageTiles, catalogueDeferred=false;
    const number=new Intl.NumberFormat(locale,{maximumFractionDigits:9}).format;
    const countFor=(item,unit)=>cart.get(lineKey({id:item.id,selectedUnit:unit}))?.count??0;
    const variants=mountVariants(root,{askQuantity,countFor,t,number,money,remaining,on,signal:life.signal,choose:selectProduct});
    const pages=get('#pages'), previous=get('#previous-products'), next=get('#next-products');
    pages.setAttribute('aria-label',t('lang_product_pages','Product pages'));
    previous.textContent=t('lang_previous','Previous');
    next.textContent=t('lang_next','Next');
    let page=firstPage, paging=false, renderedPage, renderedBusy;
    function pager() {
        const hidden=!page || !!search.value.trim() || (!page.offset && page.next===null);
        if (pages.hidden!==hidden) pages.hidden=hidden;
        // Scanning hides the pager temporarily. Restore the same page without
        // rebuilding product families or announcing an unchanged range.
        if (pages.hidden || (renderedPage===page && renderedBusy===paging)) return;
        renderedPage=page;
        renderedBusy=paging;
        previous.disabled=paging || !page.offset;
        next.disabled=paging || page.next===null;
        const range=pages.querySelector('span');
        // Mirror the controls, but keep both numeric endpoints in reading
        // order. The loading message still follows the operator language.
        range.dir=paging?'auto':'ltr';
        if(paging){
            range.textContent=t('lang_loading_2','Loading...');
            return;
        }
        const length=families(page.products).length;
        range.textContent=length ? number(page.offset+1)+(length>1?'–'+number(page.offset+length):'') : '';
    }
    async function load(offset, refresh=false, touch=false) {
        if (paging || offset===null) return;
        variants.close();
        const token=++searchVersion;
        // Disabling a focused pager drops keyboard events on the document.
        // Keep the scanner ready, without summoning a touch keyboard.
        const anchor=refresh ? null : (autoFocus && !touch ? search : get('#products'));
        let ownsFocus=!!anchor;
        const release=()=>{ ownsFocus=false; };
        const interactions=['keydown','pointerdown','blur'];
        if(anchor){
            anchor.focus({preventScroll:true});
            for(const event of interactions)anchor.addEventListener(event,release,{signal:life.signal});
        }
        paging=true;
        pager();
        get('#scan-notice').textContent='';
        try {
            const result=await loadTiles(offset);
            if (token!==searchVersion || life.signal.aborted) return;
            page=result;
            pageTiles=undefined;
            if (refresh) {
                paging=false;
                pager();
                // A new search or scan takes priority over refreshing the shelf.
                // Restore the product by identity. A different item can now
                // occupy its position, so never move focus by index.
                const focused=tileProducts.get(document.activeElement);
                showCatalogue();
                if(focused!=null){
                    const replacement=Array.from(grid.children).find(tile=>tileProducts.get(tile)===focused);
                    (replacement || search).focus({preventScroll:true});
                }
                return;
            }
            shelf();
            // Touch pages scroll vertically, Modern pages horizontally.
            // Zero is the inline start in both LTR and RTL scroll containers.
            grid.scrollTo({left:0,top:0,behavior:'instant'});
            if(ownsFocus && document.activeElement===anchor)
                (grid.querySelector('button') || search).focus({preventScroll:true});
        } catch (error) {
            if (token===searchVersion && !life.signal.aborted) {
                get('#scan-notice').textContent=t('lang_could_not_load_try_again','Could not load - try again.');
                paging=false;
                pager();
                if (ownsFocus && document.activeElement===anchor) (offset>page.offset ? next : previous).focus();
            }
        } finally {
            if(anchor)for(const event of interactions)anchor.removeEventListener(event,release);
        }
    }
    function focusPayment() {
        keyboard.sync();
        (keyboard.active()?get('#kb-review'):review).focus();
    }
    function currencyReview(current){
        const label=t('lang_recheck_currency','Recheck currency');
        const retry=button(label,label,async()=>{
            if(pending || uncertain || life.signal.aborted || !retry.isConnected)return;
            const expected=revision+1;
            await update();
            if(life.signal.aborted || revision!==expected)return;
            if(quote)focusPayment();
            else status.querySelector('.currency-review')?.focus();
        });
        retry.type='button';
        retry.className='currency-review';
        const code=document.createElement('bdi');
        code.dir='ltr';
        const valid=/^[A-Z]{3}$/.test(current?.currency) && Number.isInteger(current.digits) &&
            current.digits>=0 && current.digits<=4;
        const unit=(code,places)=>code+(valid && current.currency===currency?
            ' #'+(places?'.'+'0'.repeat(places):''):'');
        code.textContent=unit(currency,precision)+(valid?' → '+unit(current.currency,current.digits):'');
        status.replaceChildren(code,' · ',t('lang_till_currency_review','Outlet currency changed. Payment paused.'),' ',retry);
    }
    function measurementReview(refusal,focus=false){
        const line=Array.from(cart.values()).find(entry=>entry.item.id===refusal.item_id &&
            (!refusal.line_id || entry.lineId===refusal.line_id));
        if(!line)return;
        const notice=get('#stock-notice');
        const group=document.createElement('div');
        group.className='measurement-review';
        group.tabIndex=-1;
        group.setAttribute('role','group');
        group.setAttribute('aria-labelledby','measurement-message');
        const name=document.createElement('bdi');
        name.textContent=line.item.name+(line.item.pickPack?' · '+line.item.selectedUnit:'');
        const message=t('lang_till_measurement_changed','Selling unit changed. Remove the item and scan it again.');
        const label=t('lang_remove','Remove');
        const remove=button(label+' · '+line.item.name,label,()=>{
            if(!group.isConnected || pending || uncertain || scanning ||
                cart.get(lineKey(line.item))!==line)return;
            if(change(line.item,-line.count)){
                if(compact.matches)showCart(false);
                ready();
            }
        });
        remove.className='remove-stale';
        remove.type='button';
        const summary=document.createElement('span');
        summary.id='measurement-message';
        summary.append(name,' · ',message);
        group.append(summary,remove);
        notice.replaceChildren(group);
        keyboard.markChangedLine(line.row);
        refreshPrices();
        if(focus){
            if(compact.matches)showCart(true);
            revealLine(line.row);
            // Focus the explanation first. Held Enter must not discard a line.
            group.focus();
        }
    }
    function stopChangedMeasurement(refusal){
        dialog.close();
        quote=null;
        keyboard.clear();
        display?.publish();
        controls();
        amountDue('—');
        measurementReview(refusal,true);
    }
    async function stopChangedCurrency(){
        dialog.close();
        const expected=revision+1;
        await update();
        if(life.signal.aborted || revision!==expected)return;
        if(quote)focusPayment();
        else status.querySelector('.currency-review')?.focus();
    }
    function showPriceChange(previous,current) {
        const amounts=document.createElement('bdi');
        amounts.dir='ltr';
        amounts.className='reviewed-price-change';
        // A currency formatter may add RTL marks inside each value.
        // Isolate them separately so the arrow always leads to the new total.
        const amount=value=>{
            const node=document.createElement('bdi');
            node.textContent=money(value);
            return node;
        };
        amounts.append(amount(previous),' → ',amount(current));
        status.replaceChildren(t('lang_hold_unpaid','No payment taken')+' · '+
            t('lang_total_title','Total')+' ',amounts,' · '+t('lang_ask_review_sale','Review sale'));
    }
    function refreshPrices() {
        if (page && loadTiles && !search.value.trim() && !paging) load(page.offset,true);
    }
    on(previous,'click',event=>load(page.previous ?? Math.max(0,page.offset-48),false,event.pointerType==='touch'));
    on(next,'click',event=>load(page.next,false,event.pointerType==='touch'));
    async function selectProduct(product) {
        if (!await addProduct(product,true)) return;
        search.value='';
        shelf();
        ready();
    }
    const photos=get('#shelf-photos');
    // Keep media off the scan path. A result may move between layouts
    // without being rebuilt, including a cached page restored after search.
    function showPhotos(){
        if(root.dataset.view!=='touch' || grid.classList.contains('price-list'))return;
        for(const image of grid.querySelectorAll('img[data-photo]')){
            image.src=image.dataset.photo;
            delete image.dataset.photo;
        }
    }
    on(photos,'click',()=>{
        const first=Array.from(grid.children).find(el=>el.offsetTop+el.offsetHeight>grid.scrollTop+grid.offsetTop);
        const list=grid.classList.toggle('price-list');
        photos.setAttribute('aria-pressed',String(!list));
        if(!list)showPhotos();
        if(first && grid.scrollHeight>grid.clientHeight)grid.scrollTop=first.offsetTop-grid.offsetTop;
    });
    const grid=get('.shelf'), productFeedback=get('#product-feedback'), message=productFeedback.querySelector('p');
    const retryProducts=get('#retry-products'), resetProducts=get('#reset-products');
    search.setAttribute('aria-controls',grid.id);
    retryProducts.textContent=t('lang_desktop_retry','Try again');
    resetProducts.textContent=t('lang_all_items','All items');
    on(retryProducts,'click',()=>{ search.focus(); shelf(); });
    on(resetProducts,'click',()=>{ search.value=''; search.focus(); search.dispatchEvent(new Event('input',{bubbles:true})); });
    function searchState(state, text='') {
        // Keep a live status stable while the scanner sends successive digits.
        if (productFeedback.dataset.state===state && message.textContent===text &&
            (state==='loading' || state==='idle')) return;
        productFeedback.dataset.state=state;
        message.textContent=text;
        grid.setAttribute('aria-busy',String(state==='loading'));
        retryProducts.hidden=state!=='error';
        resetProducts.hidden=!search.value.trim() || !['error','empty','suggested'].includes(state);
    }
    function shelf() {
        variants.close();
        paging=false;
        pager();
        clearTimeout(searchTimer);
        runSearch=undefined;
        const version = ++searchVersion;
        waiting = false;
        productIntent = undefined;
        const term = search.value.trim();
        if(term)visibleCatalogue=undefined;
        const hideLookup=!barcode?.exact();
        if (findCode.hidden!==hideLookup) findCode.hidden=hideLookup;
        if ((barcode?.exact() || isSellerBadge(term)) && term) {
            // Keep a single prompt throughout a scan. A seller badge can
            // arrive while the explicit barcode search button is hidden.
            const hint=hideLookup?'Enter ↵':submitHint;
            if(grid.childNodes.length===1 && grid.firstChild.nodeValue===hint)return;
            searchState('idle');
            grid.textContent=hint;
            return;
        }
        if (products && term) {
            waiting = true;
            if(grid.firstChild)grid.replaceChildren();
            // Most numeric scans finish before any search is sent. Keep the
            // basket still and announce loading only when a lookup starts.
            const numericScan = barcode && /^\d+$/.test(term);
            const loading=()=>searchState('loading',t('lang_loading','Loading…').replace(/&hellip;/g,'…'));
            if(!numericScan)loading();
            else if(productFeedback.dataset.state!=='idle')searchState('idle');
            runSearch = async () => {
                runSearch=undefined;
                if(numericScan)loading();
                try {
                    const result = await products(term);
                    if (life.signal.aborted || version !== searchVersion) return;
                    waiting = false;
                    const matches=Array.isArray(result)?result:result.items;
                    renderShelf(matches,result.truncated,result.suggested);
                    keyboard.resultsReady();
                    if (productIntent === 'select' && !result.suggested && !result.truncated && document.activeElement === search && matches.length === 1)
                        get('.shelf button').click();
                } catch {
                    if (version !== searchVersion || life.signal.aborted) return;
                    waiting = false;
                    searchState('error',t('lang_could_not_load_try_again','Could not load - try again.'));
                }
            };
            // A scanner can pause mid-code on a busy till. Allow another digit
            // before sending a partial numeric search. Enter still runs immediately.
            searchTimer = setTimeout(runSearch, numericScan ? 320 : 120);
            return;
        }
        if (!term) return showCatalogue();
        renderShelf(catalog.filter(p => [p.name, p.sku].some(s =>
            s.toLocaleLowerCase(locale).includes(term.toLocaleLowerCase(locale)))));
    }
    function showCatalogue() {
        // Keyboard hides the unfiltered page. Keep the latest data, but defer
        // attaching tiles and images until a layout actually displays them.
        catalogueDeferred=root.dataset.view==='keyboard';
        if(catalogueDeferred){
            if(grid.firstChild)grid.replaceChildren();
            visibleCatalogue=undefined;
            searchState('idle');
            return;
        }
        // A completed sale clears the query a second time. Keep the existing
        // tiles and their loaded images when the same page is still visible.
        const items=page ? page.products : catalog;
        if(visibleCatalogue===items && grid.childElementCount) return;
        // Restore only this register's current page after a search. Paging
        // and price refreshes invalidate it. Never cache search results.
        if(pageTiles && pageTiles.items===items){
            grid.replaceChildren(...pageTiles.buttons);
            showPhotos();
            visibleCatalogue=items;
            searchState('idle');
            return;
        }
        return renderShelf(items);
    }
    function renderShelf(matches,truncated=false,suggested=false) {
        visibleCatalogue=search.value.trim()?undefined:matches;
        const fragment=document.createDocumentFragment();
        const searching=!!search.value.trim();
        const duplicates=new Set(), names=new Set();
        const key=item=>item.name.trim().normalize().toLocaleLowerCase(locale);
        if(searching)for(const item of matches){
            const name=key(item);
            if(names.has(name))duplicates.add(name);
            names.add(name);
        }
        for (const group of searching ? matches.map(item=>[item]) : families(matches)) {
            const product=group[0];
            const family=group.length>1;
            const label=family ? product.parent || product.name.split(' / ')[0] : product.name;
            const prices=group.map(p=>p.price);
            const range=family && Math.min(...prices)!==Math.max(...prices);
            const unit=!family && product.pickPack && product.units?.length && product.baseUnit;
            const display=range ? money(Math.min(...prices))+' – '+money(Math.max(...prices)) :
                money(product.price)+(unit?' / '+unit:'');
            const count=family ? t('lang_options','Options')+' '+number(group.length) : '';
            const fields=searching && Array.isArray(product.fields)?product.fields:null;
            const details=searching?productDetails(product,t,number,duplicates.has(key(product))):[];
            const showPrice=!fields || fields.includes('price');
            const b=button([label,...details,showPrice && display,count].filter(Boolean).join(' '),label,()=>selectProduct(product));
            if(details.length){
                const copy=document.createElement('div'), name=document.createElement('bdi');
                name.textContent=label;
                copy.className='result-description';
                if(details.length===1)copy.classList.add('one-detail');
                copy.append(name);
                const meta=document.createElement('small');
                for(const part of details){
                    const value=document.createElement('bdi');
                    value.textContent=part;
                    meta.append(value);
                }
                copy.append(meta);
                b.replaceChildren(copy);
            }
            tileProducts.set(b,product.id);
            if (family) variants.bind(b,group,label);
            const price = document.createElement('b');
            if(unit)renderUnitPrice(price,money(product.price),unit);
            else price.textContent = display;
            if (product.image && (!fields || fields.includes('image'))) {
                const image=document.createElement('img');
                image.alt='';
                image.loading='lazy';
                image.decoding='async';
                image.dataset.photo=product.image;
                image.addEventListener('error',()=>image.remove(),{once:true});
                b.prepend(image);
            }
            if(showPrice)b.append(price);
            if (family) {
                const badge=document.createElement('span');
                badge.textContent=count;
                b.append(badge);
            }
            fragment.append(b);
        }
        if(page && visibleCatalogue===page.products && fragment.childElementCount){
            pageTiles={items:page.products,buttons:Array.from(fragment.children)};
        }
        grid.replaceChildren(fragment);
        showPhotos();
        if (!matches.length) searchState('empty',t('lang_sl_no_matches','No matching products.'));
        else if (suggested) searchState('suggested',t('lang_suggested','Suggested:')+(keyboard.active()?' ↓ Enter':''));
        else if (search.value.trim()) searchState('results',
            t('lang_products','Products')+' '+new Intl.NumberFormat(locale).format(matches.length)+(truncated?'+':''));
        else searchState('idle');
    }
    function remaining(product) {
        return remainingBase(product,cart);
    }
    const chooseUnit = mountUnits(root,{t,money,locale,remaining,on,signal:life.signal});
    const weigh = mountWeight(root,{
        on,signal:life.signal,scale,locale,digits,money,remaining,t,
        async price(item,quantity) {
            const quote = await preview({
                items:[{item_id:item.id,item_quantity:quantity,item_unit:item.selectedUnit,line_id:'weight_preview'}],
                customer_id:customer.value, extra_discount:0, extra_discount_type:'price'
            });
            return quote.items[0].total;
        }
    });
    const promptQuantity = askQuantity && mountQuantity(root,{t,on,signal:life.signal,locale,money,remaining});
    let keyboardPrompt=promptQuantity;
    async function editCount(row,initial){
        const line=[...cart.values()].find(entry=>entry.row===row);
        if(!line || pending || scanning || cameraOpen || get('dialog[open]'))return;
        if(line.item.weighed){
            row.querySelector('.edit-weight')?.click();
            return;
        }
        // Manual replacement uses the same unit and stock checks as Ask quantity.
        // Without that setting, the sale API accepts whole units only.
        if(!keyboardPrompt)keyboardPrompt=mountQuantity(root,{t,on,signal:life.signal,locale,money,remaining});
        const {item,count}=line;
        const value=await keyboardPrompt(askQuantity ? item : {...item,whole:true},count,true,initial);
        if(!value || !row.isConnected || cart.get(lineKey(item))!==line)return;
        if(value!==count && !change(item,value-count))return;
        // Keep the next stock correction reachable after typing a quantity.
        // Returning to the scanner here would detach focus from the warning.
        if(shortages.size && focusStockCorrection())return;
        search.focus();
        if(!search.value)search.setSelectionRange(0,0);
    }
    async function addProduct(product,manual=false) {
        let item=product;
        if (product.pickPack || product.units?.length) item=await chooseUnit(product,manual && askQuantity,remaining,countFor);
        if (!item) return false;
        if (!item.weighed) {
            if (!manual || !promptQuantity) return change(item,1);
            const value = await promptQuantity(item,cart.get(lineKey(item))?.count);
            return !!value && change(item,value);
        }
        if (!item.selectedUnit) item={...item,selectedUnit:item.baseUnit,get available(){return product.available;}};
        const quantity=await weigh(item);
        return !!quantity && change(item,quantity);
    }
    function change(product, delta) {
        get('#stock-notice').textContent = '';
        get('#scan-notice').textContent = '';
        const key = lineKey(product);
        const previous = cart.get(key);
        if (delta > 0 && !fitsStock(delta,product.factor??1,remaining(product),previous?.count)) {
            const message = [product.name,t('lang_stock','Stock'),t('lang_insufficient','Insufficient')].join(' · ');
            get(compact.matches && !root.classList.contains('show-cart') ? '#scan-notice' : '#stock-notice').textContent = message;
            return false;
        }
        const qty = Number(((previous?.count || 0) + delta).toFixed(3));
        if ((askQuantity || product.weighed) && qty > 100000) {
            get(compact.matches && !root.classList.contains('show-cart') ? '#scan-notice' : '#stock-notice').textContent =
                product.name + ' · The line limit is 100,000.';
            return false;
        }
        if (qty > 0) cart.set(key, {item:product, count:qty, adjustment:previous?.adjustment,
            lineId:previous?.lineId ?? (product.selectedUnit ? (product.pickPack ? 'pack_' : 'unit_') + crypto.randomUUID() : undefined)});
        else cart.delete(key);
        lines.replaceChildren();
        for (const line of cart.values()) {
            const {item,count}=line;
            const row = document.createElement('div');
            line.row=row;
            const name = document.createElement('b');
            const label = item.selectedUnit && (!item.weighed || item.selectedUnit !== item.baseUnit) ? item.name + ' · ' + item.selectedUnit : item.name;
            const description=document.createElement('bdi');
            description.textContent=label;
            name.append(description);
            if (line===cart.get(key)) row.dataset.recent='';
            const heading = document.createElement('div');
            heading.className = 'line-heading';
            heading.append(name);
            if (editLine) {
                const action = button(t('lang_line_discount','Line discount')+' · '+label,t('lang_discount_title','Discount'),()=>editLine({
                    summary:label+' · '+new Intl.NumberFormat(locale,{maximumFractionDigits:3}).format(count)+
                        ' × '+money(line.price??item.price)+(item.selectedUnit?' / '+item.selectedUnit:''),
                    value:line.adjustment,approvalAvailable:!!checkoutApproval,
                    price:value=>priceAdjustment(saleDraft(line,value)),
                    apply:value=>{
                        if (cart.get(lineKey(item))!==line) return;
                        line.adjustment=value;
                        describeDiscount(line);
                        update();
                    }
                }));
                action.className='edit-discount';
                action.setAttribute('aria-haspopup','dialog');
                heading.append(action);
                line.action=action;
                describeDiscount(line);
            }
            const amount = document.createElement('span');
            const unitPrice=document.createElement('bdi');
            amount.append(unitPrice);
            const unit = item.selectedUnit || item.baseUnit;
            const showUnit=item.weighed || (promptQuantity && unit);
            if(!showUnit){
                const each=document.createElement('span');
                each.className='unit-each';
                each.textContent=' '+t('lang_each','each');
                amount.append(each);
            }
            line.showPrice=price=>{
                line.price=price;
                unitPrice.textContent=line.unitLabel=money(price)+(showUnit?' / '+unit:'');
            };
            line.showPrice(item.price);
            if (item.weighed) {
                const countText = new Intl.NumberFormat(locale,{maximumFractionDigits:3}).format(count);
                const edit = button(t('lang_exchange_weight','Edit weight')+' · '+label, countText + ' ' + item.selectedUnit, async () => {
                    const value = await weigh(item,count);
                    if (value) change(item,value-count);
                });
                edit.className = 'edit-weight';
                edit.setAttribute('aria-haspopup','dialog');
                const remove=button(t('lang_remove','Remove')+' · '+label,'×',()=>change(item,-count));
                remove.title=t('lang_remove','Remove')+' · '+label;
                row.append(heading,amount,edit,remove);
                lines.append(row);
                if (!scanning && product === item) edit.focus();
                continue;
            }
            if (promptQuantity) {
                const text = new Intl.NumberFormat(locale,{maximumFractionDigits:3}).format(count);
                const edit = button(t('lang_quantity','Quantity')+' '+label+', '+text,text,()=>editCount(row));
                edit.className = 'edit-quantity';
                edit.setAttribute('aria-haspopup','dialog');
                row.append(heading,amount,button(t('lang_decrease','Decrease')+' '+label,'−',()=>change(item,-Math.min(1,count))),
                    edit,button(t('lang_increase','Increase')+' '+label,'+',()=>change(item,1)));
                lines.append(row);
                if (!scanning && product === item) edit.focus();
                continue;
            }
            const quantity = document.createElement('span');
            quantity.tabIndex = -1;
            quantity.setAttribute('role','spinbutton');
            quantity.setAttribute('aria-label', 'Quantity for ' + label);
            quantity.setAttribute('aria-valuenow', count);
            quantity.setAttribute('aria-valuemin', 0);
            quantity.textContent = count;
            row.append(heading, amount, button(t('lang_decrease','Decrease')+' ' + label, '−', () => change(item, -1)),
                quantity, button(t('lang_increase','Increase')+' ' + label, '+', () => change(item, 1)));
            lines.append(row);
            if (!scanning && product === item) row.querySelectorAll(':scope > button')[delta > 0 ? 1 : 0].focus();
        }
        keyboard.render(cart,key,previous,number);
        shortcuts.refreshQuantityKey();
        if (!qty && !compact.matches) ready();
        else if (!qty) backProducts.focus();
        // Start authoritative pricing before measuring the rebuilt basket.
        // The first line is already at the top. Avoid forcing layout on that scan.
        const firstPrice=firstPrices.get(product);
        firstPrices.delete(product);
        update(false,!previous && qty===1 && cart.size===1 ? firstPrice : undefined);
        if (scanning && qty && cart.size > 1) revealLine(cart.get(key)?.row);
        if (delta<0 && shortages.size) focusStockCorrection();
        return true;
    }
    function resetCart() {
        barcode?.reset();
        keyboard.resetChange();
        seller?.reset();
        cart.clear();
        shortages.clear();
        customerIssue=undefined;
        deferred=undefined;
        receiptPhone=undefined;
        get('#edit-sale-customer').hidden=true;
        get('#stock-notice').textContent = get('#scan-notice').textContent = '';
        lines.replaceChildren();
        clearAccount();
        customer.value = discount.value = search.value = '';
        if (findCustomers) {
            customer.replaceChildren(new Option(walkIn, ''));
            get('#choose-customer').textContent = walkIn;
            get('#choose-customer').setAttribute('aria-label', t('lang_choose_customer_2', 'Choose customer'));
        }
        mode(false);
    }
    const recoverShift=registerRecovery(root,{on,resumeRegister,registerName,signal:life.signal});
    const precision=digits ?? new Intl.NumberFormat(locale,{style:'currency',currency}).resolvedOptions().maximumFractionDigits;
    const scaleMoney=10**precision;
    const amounts=tenderAmounts(locale,precision);
    function appendNumber(value,...targets){
        for(const target of targets){
            const number=document.createElement('bdi');
            number.dir='ltr';
            number.className='receipt-number';
            number.textContent='#'+value;
            target.append(' ',number);
        }
    }
    function offerCollection(bill,total){
        const mobile=get('#receipt-status');
        if(receipt)return receipt.offer(bill,status,mobile);
        if(!readCopy)return;
        const record={_id:bill._id,sales_id:bill.sale_number,sales_total:total,
            currencyCode:currency,currencyDigits:precision};
        for(const target of [status,mobile]){
            const button=document.createElement('button');
            button.type='button';
            button.className='sandbox-preview';
            button.setAttribute('aria-haspopup','dialog');
            button.textContent=t('lang_receipt_preview','Receipt preview');
            button.onclick=()=>previewCopy(record,()=>{
                for(const area of [status,mobile]){
                    area.querySelector('.sandbox-preview')?.remove();
                    area.append(' · '+t('lang_print_unavailable','Print unavailable'));
                }
                search.focus();
            });
            target.append(button);
        }
    }
    const stockForm=stockEntry && mountStockEntry(root,{
        client:stockEntry,actions:billActions,on,t,amounts,currency,search,productFeedback,
        available:()=>cart.size<100 && !quote?.fromQuotation && !correctingHistory &&
            !scanning && !cameraOpen && !pending && !uncertain && !receipt?.pending,
        add(item,code){
            if(![...cart.values()].some(line=>line.item.id===item.id) && !change(item,1))return false;
            if(code)barcode?.resolvedProduct(code);
            search.value='';
            shelf();
            refreshPrices();
            ready();
            return true;
        }
    });
    const quick=quickSale && mountQuickSale(root,{
        client:quickSale,actions:billActions,on,t,amounts,scaleMoney,money,currency,seller,
        canAdd:()=>cart.size<100 && !quote?.fromQuotation && !correctingHistory && !search.value.trim() &&
            !scanning && !cameraOpen && !pending && !uncertain && !receipt?.pending,
        addLine(item){
            change(item,1);
            ready();
        },
        available:()=>!cart.size && !customer.value && !discount.value && !deferred && !quote &&
            !search.value.trim() && !couponCode && !charges.length && !notes.conflict() &&
            !scanning && !cameraOpen && !pending && !uncertain && !receipt?.pending,
        recorded(saved,total,method){
            resetCart();
            showPaymentStatus(saleConfirmation(t,money,{total,allocation:{[method]:total}}),saved);
            appendNumber(saved.sale_number,status,get('#receipt-status'));
            showCart(false);
            ready();
            drawer?.afterSale(saved);
            display?.saved(money(total));
            offerCollection(saved,total);
        }
    });
    const balance=reviewBalance && mountBalance(root,{
        on,reviewBalance,settleBalance,money,locale,amounts,scale:scaleMoney,t,
        cashCount,loadDenominations,signal:life.signal,
        hasDraft:()=>!!(cart.size || discount.value || customer.value || deferred),
        busy:(saving,unknown)=>{pending=saving;uncertain=unknown;},
        saved:(message,bill,total)=>{
            const mobileStatus=get('#receipt-status');
            status.textContent=mobileStatus.textContent=message;
            appendNumber(bill.sale_number,status,mobileStatus);
            offerCollection(bill,total);
            showCart(false);
            ready();
        }
    });
    if(receipt && (refund || balance))receipt.connectActions(refund,balance);
    function showPaymentStatus(summary,saved) {
        const mobileStatus=get('#receipt-status');
        const messages=[];
        for(const target of [status,mobileStatus]) {
            target.textContent=summary;
            messages.push(target.firstChild);
            if(saved?.register_review_required) {
                const warning=document.createElement('strong');
                warning.className='register-warning';
                warning.textContent=t('lang_register_sale_review','Sale saved. Check the Cash Register entry. Do not charge again.');
                target.prepend(warning);
            }
        }
        return text=>{for(const node of messages)if(node?.isConnected)node.textContent=text;};
    }
    function previewPaidHold(message,updateSummary,settled,held){
        if(!savedPreview)return;
        // Only the revision-checked plain cash path has a complete, untaxed basket.
        // A preview failure must never turn a recorded payment into a retry.
        try{
            const {items,total}=held;
            if(!items.every(item=>Number.isFinite(item.total_amount)) ||
                items.reduce((sum,item)=>sum+Math.round(item.total_amount*scaleMoney),0)!==
                    Math.round(total*scaleMoney))throw Error();
            const lines=items.map(item=>({name:item.item_name,amount:money(item.total_amount),
                qty:number(item.item_quantity)+(item.item_unit?' '+item.item_unit:'')}));
            savedPreview({saved:settled,basket:{lines,facts:[],total:money(total)},total,tax:0,
                shop,status,mobileStatus:get('#receipt-status'),customer:walkIn,root,search,t,money,
                refreshed({payments,change}){
                    const allocation=Object.fromEntries(payments.map(p=>[p.method,p.amount]));
                    updateSummary('#'+settled.sale_number+' · '+saleConfirmation(t,money,{total,allocation,change}));
                }
            });
        }catch{
            updateSummary(message+' · '+t('lang_print_unavailable','Print unavailable'));
        }
    }
    // Holding a sale or saving a document resets the same basket as payment.
    // Resolve partial input and missed scans before starting any of them.
    const unfinishedSearch=()=>keyboard.unfinishedSearch();
    const holdControls=(hold || parked) && mountHolds(root,{t,stopChangedMeasurement,notes,unfinishedSearch,showPaymentStatus,offerCollection,recoveredReceipt:previewPaidHold,cashRecovery,
        amounts,scaleMoney,cashCount,loadDenominations,signal:life.signal,previewHold,reviewCounts,resumeClassic,parkedZone,
        recoverShift,
        seller,sellerLabel,on,hold,parked,reviewClear,clearParked,reviewHold,cancelHold,settleHold,money,locale,currency,digits,customerLabel,refreshPrices,
        current:()=>quote,
        busy:(saving,unknown)=>{pending=saving;uncertain=unknown;},
        refresh:update,
        saved:(message,edited,settled,held)=>{
            if(settled)drawer?.afterSale(settled);
            resetCart();
            const updateSummary=showPaymentStatus(message,settled);
            if(settled?.sale_number && receipt)receipt.offer(settled,status,get('#receipt-status'));
            else if(held && settled?.sale_number && settled._id===held.id)
                previewPaidHold(message,updateSummary,settled,held);
            showCart(false);
            shelf();
            if(edited)refreshPrices();
            ready();
        }
    });
    if (holdControls) {
        get('#parked').textContent = t('lang_parked_title', 'Parked');
        if(hold){
            const park=get('#hold-sale');
            const label=document.createElement('span');
            label.textContent=park.title=t('lang_hold_sale','Hold');
            park.replaceChildren(label);
        }
    }
    if(balance){
        balance.button.hidden=!canCollectCredit;
        billActions.register(balance.button,balance.dialog);
    }
    const browseInvoices=invoiceClient && mountDocumentBrowser(root,{
        actions:billActions,invoices:true,branchCountry,client:invoiceClient,on,t,money,amounts,locale,signal:life.signal,receipt
    });
    const browseQuotes=quotationClient && mountDocumentBrowser(root,{
        actions:billActions,client:quotationClient,on,t,money,locale,signal:life.signal,startSale:reviewQuotation
    });
    const cartDocument=(client,invoice=false)=>mountQuotation(root,{
        actions:billActions,client,invoice,on,t,money,locale,notes,unfinishedSearch,current:()=>quote,customerLabel,ready,
        seller:invoice && client.localOnly ? seller : undefined,
        discountReason:client.localOnly?()=>get('#discount-reason').hidden?'':note.value.trim():undefined,
        view:id=>{
            if(invoice && !client.localOnly){
                showCart(true);
                browseInvoices.show(id);
            }else (invoice?browseInvoices:browseQuotes).show(id,ready);
        },
        refresh:update,
        saved:()=>{
            resetCart();
            showCart(false);
            shelf();
        }
    });
    const quotationControl=quotationClient?.submit && cartDocument(quotationClient);
    const invoiceControl=invoiceClient?.submit && cartDocument(invoiceClient,true);
    // Rewriting an unchanged disabled attribute still wakes toolbar observers.
    const classicButton=get('#classic'), countButton=get('#find-basket-line');
    function disable(button,value){
        if(button && button.disabled!==!!value)button.disabled=!!value;
    }
    function refreshShiftAvailability() {
        const locked=cameraOpen || scanning || pending || uncertain || receipt?.pending;
        disable(shiftButton,locked);
        stockForm?.sync();
        quick?.sync();
        balance?.sync();
        disable(balance?.button,locked || !!deferred || balance?.button.hidden);
    }
    function controls() {
        const browsingLocked=cameraOpen || scanning || receipt?.pending;
        const leaveLocked=!!(browsingLocked || deferred || cart.size || discount.value || customer.value);
        disable(review,cameraOpen || scanning || !quote);
        disable(countButton,!cart.size || cameraOpen || scanning || pending || uncertain);
        disable(classicButton,leaveLocked);
        refreshShiftAvailability();
        disable(receipt?.find,leaveLocked);
        disable(refund?.find,leaveLocked);
        disable(browseInvoices?.button,browsingLocked);
        disable(browseQuotes?.button,browsingLocked);
        // Approval is for this checkout only, never another document or hold.
        const restricted=review.disabled || !!quote?.pricing.discountPolicy?.needsApproval;
        quotationControl?.(restricted);
        invoiceControl?.(restricted);
        holdControls?.update(restricted,leaveLocked,
            !!(!restricted && cart.size && quote && !cameraOpen && !scanning && !pending && !uncertain && !deferred && !receipt?.pending));
    }
    const discountText=priced=>lineDiscountText(priced,money,t,locale);
    function describeDiscount(line,priced) {
        if (!line.action) return;
        const value=line.adjustment;
        const label=discountText(priced) || (value ? value.amount ?
            discountText(value.percent ? {discountPercent:value.amount} : {discountAmount:value.amount}) : t('lang_discount_title','Discount')+' '+money(0) : t('lang_discount_title', 'Discount'));
        line.action.textContent=label;
        line.action.toggleAttribute('data-applied',!!(priced ? priced.discountAmount || priced.discountPercent : value?.amount));
        line.action.setAttribute('aria-label',label+' · '+t('lang_edit_discount','Edit discount for')+' '+line.item.name+
            (line.item.selectedUnit?' · '+line.item.selectedUnit:''));
    }
    function orderDiscount() {
        if (!discount.value.trim()) return 0;
        return discountAmount(discount.value,locale,Math.min(precision,2),percentage);
    }
    function saleDraft(target,replacement) {
        const raw = orderDiscount();
        if (raw===null) throw Error(t('lang_invoice_money_invalid','Correct the order discount first.'));
        return {
            // This entry is retail-only. An omitted service type defaults
            // to Dine-in on the shared restaurant and retail endpoint.
            dine_type: '',
            ...(tip ? {tip_amount:tip.amount,tip_in_total:tip.collect} : {}),
            ...(charges.length ? {charges} : {}),
            ...(points ? {redeem_points:points.used} : {}),
            ...(couponCode ? {coupon_code:couponCode} : {}),
            items: Array.from(cart.values(), line => {
                const {item,count,lineId}=line;
                return {
                    ...lineFields(line===target ? replacement : line.adjustment),
                    ...(lineId ? {line_id:lineId,item_unit:item.selectedUnit} : {}),
                    ...(item.pickPack ? {counter_pack:{base:item.baseUnit,factor:item.factor}} : {}),
                    ...(item.counterQuick ? {counter_quick:item.counterQuick} : {}),
                    item_id: item.id, item_name: item.name, item_quantity: count
                };
            }),
            customer_id: customer.value,
            ...(customer.value && receiptPhone ? {customer_phone:receiptPhone} : {}),
            customer_name: deferred?.name ?? (customer.value ? customer.selectedOptions[0].text : 'Walk-In-Customer'),
            ...(deferred ? {
                create_customer_on_save:true,customer_new_only:true,
                ...Object.fromEntries(['phone','email','address'].filter(key=>deferred[key]).map(key=>['customer_'+key,deferred[key]]))
            } : {}),
            extra_discount: Number(raw),
            extra_discount_type: percentage ? 'percent' : 'price'
        };
    }
    let discountTimer, selectedPercent=false;
    function focusStockCorrection() {
        const action=stockCorrection();
        if(!action)return false;
        action.focus();
        // Focusing the minus button alone can leave the product name clipped.
        const row=action.closest('.lines > div');
        if(row && row.offsetHeight<=lines.clientHeight)revealLine(row);
        if(compact.matches && dock.hasAttribute('data-pinned')){
            const bottom=get('#stock-notice').getBoundingClientRect().bottom;
            const overlap=bottom-dock.getBoundingClientRect().top+6;
            if(overlap>0)basket.scrollTop+=Math.ceil(overlap);
        }
        return true;
    }
    function stockCorrection() {
        for(const [id,available] of shortages) {
            const correction=stockAdjustment(cart,id,available);
            if(!correction) {
                shortages.delete(id);
                continue;
            }
            const {line,required}=correction;
            const {item}=line;
            const quantity=value=>number(value)+(item.baseUnit?' '+item.baseUnit:'');
            const message=[item.name,t('lang_modern_cart','Cart')+' '+quantity(required)];
            if(showStock(item) && available===undefined)message.push(t('lang_available','Available')+' '+quantity(item.available));
            message.push(t('lang_retail_short','Not enough stock. Reduce the quantity and check any cash received.'));
            const notice=get('#stock-notice'),text=message.join(' · ');
            if(notice.textContent!==text)notice.textContent=text;
            const action=line.row.querySelector(':scope > button');
            action.setAttribute('aria-describedby','stock-notice');
            return action;
        }
    }
    let refreshBasketDetails, interruptedPrice;
    async function update(typing=false,firstPrice) {
        clearTimeout(discountTimer);
        const version = ++revision;
        interruptedPrice=undefined;
        get('#stock-notice .measurement-review')?.remove();
        keyboard.clear();
        quote = null;
        refreshBasketDetails?.();
        display?.publish();
        review.textContent = cashReview;
        controls();
        const count = Array.from(cart.values()).reduce((sum,line) => sum + line.count,0);
        countButton.textContent=cart.size ? t('lang_lines','Lines')+' · '+number(cart.size) : '';
        countButton.setAttribute('aria-label',countButton.textContent+' · '+countButton.title);
        openCart.querySelector('span').textContent = [...cart.values()].some(line=>line.item.weighed)
            ? viewCart : count ? viewCart + ' (' + count + ')' : viewCart;
        amountDue(cart.size ? '…' : money(0));
        get('#receipt-status').textContent = '';
        status.textContent = '';
        policy.textContent = '';
        discount.removeAttribute('aria-invalid');
        get('#discount-reason').hidden = true;
        if (!cart.size) {
            shortages.clear();
            charges=[];
            tip=undefined;
            couponCode='';
            points=undefined;
        }
        if(!cart.size || memberOffer?.id!==customer.value)memberOffer=undefined;
        renderPoints(points);
        coupon?.render(couponCode,!cart.size);
        renderCharges?.(charges,!cart.size);
        notes.cart(!cart.size);
        renderTip?.(tip,!cart.size);
        if (!cart.size) {
            note.value = '';
            return;
        }
        const raw = orderDiscount();
        if (raw===null) {
            amountDue('—');
            discount.setAttribute('aria-invalid','true');
            policy.textContent = t('lang_invoice_money_invalid','Check the price or discount. Use up to two decimal places and percentages from 0 to 100.');
            return;
        }
        const discounted = Number(raw)>0 || [...cart.values()].some(line=>line.adjustment?.amount>0);
        if (!discounted) note.value = '';
        get('#discount-reason').hidden = !discounted;
        // Invalidate the old quote immediately, but let a trailing percent
        // sign arrive before sending a fixed-amount preview for each digit.
        const draft = saleDraft();
        keyboard.pricing();
        if (typing===true) {
            discountTimer=setTimeout(()=>priceCart(version,draft,discounted),160);
            return;
        }
        return priceCart(version,draft,discounted,firstPrice);
    }
    async function priceCart(version,draft,discounted,firstPrice) {
        if (version!==revision || life.signal.aborted) return;
        try {
            const discover=pointsReview && draft.customer_id && !draft.redeem_points && !memberOffer;
            const pricing = firstPrice ?? await preview(discover?{...draft,discover_points:true}:draft);
            if (version !== revision || life.signal.aborted) return;
            if(balance && typeof pricing.canCollectCredit==='boolean' &&
                balance.button.hidden===pricing.canCollectCredit){
                balance.button.hidden=!pricing.canCollectCredit;
                if(!pricing.canCollectCredit)balance.remember('');
            }
            const total = quotedDue(pricing,draft,t);
            if (!Number.isFinite(total) || total < 0) throw Error('Check the amount due');
            if (pricing.header.salesTotalForDoc===0) {
                if (!pricing.zeroDueReview) throw Error('Reopen the register to check this zero total.');
                draft.zero_due_review=pricing.zeroDueReview;
                if (total===0) review.textContent=t('lang_ask_review_sale','Review sale');
            }
            if(discover && !firstPrice)memberOffer={id:draft.customer_id,offer:pricing.pointsOffer};
            if(points && pricing.loyalty)memberOffer={id:draft.customer_id,offer:{balance:pricing.loyalty.balance}};
            renderPoints(points,pricing.loyalty ?? memberOffer?.offer);
            if (points) {
                if (pricing.loyalty?.used!==points.used || pricing.loyalty.discount!==points.discount)
                    throw Error('Points changed. Check or remove the points.');
                draft.loyalty_expected_value=points.discount;
            }
            if (draft.coupon_code) {
                if (pricing.coupon?.code!==draft.coupon_code || !(pricing.coupon.discount>0))
                    throw Error(t('lang_coupon','Coupon')+' · '+t('lang_desktop_retry','Try again'));
                draft.coupon_expected_discount=pricing.coupon.discount;
                coupon.render(couponCode,false,pricing.coupon);
            }
            if (draft.charges) {
                if (pricing.charges?.length!==draft.charges.length) throw Error(t('lang_additional_charges','Additional charges')+' · '+t('lang_desktop_retry','Try again'));
                draft.charges=pricing.charges;
                charges=pricing.charges;
                renderCharges(charges,false);
            }
            keyboard.price(cart,pricing,total);
            amountDue(money(total));
            [...cart.values()].forEach((line,i)=>{
                const priced=pricing.items[i];
                if (Number.isFinite(priced?.unitPrice)) line.showPrice(priced.unitPrice);
                describeDiscount(line,priced);
            });
            if ((pricing.walletReview || pricing.customerCredit || pricing.manualMethods?.length) && total>0) review.textContent=paymentReview;
            const rule = pricing.discountPolicy;
            if (rule) policy.textContent=discountGuidance(rule,locale,t);
            if (rule?.needsApproval) {
                if (!checkoutApproval) {
                    // The price is only a preview while the discount is blocked.
                    totalCaption.nodeValue=t('lang_preview','Preview')+' ';
                    if(Number(draft.extra_discount)>0){
                        discount.setAttribute('aria-invalid','true');
                        policy.append(' · '+t('lang_edit_discount_value','Edit discount value'));
                    }
                    revealDiscount();
                    return;
                }
                review.textContent = t('lang_manager_approval','Manager approval');
                keyboard.approval(true);
            }
            if (discounted) revealDiscount();
            if (discounted && Number.isFinite(pricing.subtotal)) draft.sales_sub_total = pricing.subtotal;
            if (stockCorrection()) return;
            quote = { draft, pricing, total, key: crypto.randomUUID() };
            refreshBasketDetails?.();
            display?.publish();
            controls();
        } catch (error) {
            if (version === revision && !life.signal.aborted) {
                if (deferred && error.response?.data?.code==='customer_review')
                    customerIssue={field:error.response.data.customer_field,message:error.message};
                keyboard.clear();
                if(error.checkoutMismatch==='register'){
                    interruptedPrice=version;
                    amountDue('—');
                    showRegisterWarning(status,'register');
                    return;
                }
                if(error.response?.data?.code==='measurement_review'){
                    amountDue('—');
                    measurementReview(error.response.data);
                    return;
                }
                status.textContent = couponCode && error.response?.couponIssue==='expired'
                    ? coupon.markExpired() : error.message;
                if (points && error.response?.unavailableAdjustment==='points') {
                    const balance=error.response.pointsAvailable;
                    if(Number.isSafeInteger(balance) && balance>=0){
                        renderPoints(points,{balance});
                        if(points.used>balance){
                            const count=new Intl.NumberFormat(locale).format;
                            status.textContent=[t('lang_hold_unpaid','No payment taken'),
                                t('lang_points','Points')+' '+count(points.used),
                                t('lang_available','Available')+' '+count(balance)].join(' · ');
                        }
                    }
                }
                if(error.response?.data?.code==='currency_review')currencyReview(error.response.data.current);
                else recoverShift(error,status,update);
                amountDue('—');
            }
        }
    }
    // A short touch cart can grow below the fold as the note and policy
    // appear. Keep the amount in view without moving focus or the shop page.
    function revealDiscount(){
        if(root.dataset.view!=='touch' || document.activeElement!==discount)return;
        const panel=get('#sale-cart');
        if(panel.scrollHeight<=panel.clientHeight)return;
        const bounds=panel.getBoundingClientRect();
        const available=discount.getBoundingClientRect().top-bounds.top-8;
        const bottom=Math.min(innerHeight,bounds.bottom);
        const payment=review.getBoundingClientRect().bottom-bottom+4;
        const needed=payment>available ? output.getBoundingClientRect().bottom-bottom+8 : payment;
        if(needed>0 && available>0)panel.scrollTop+=Math.min(needed,available);
    }
    function scheduleDiscountView(){
        if(document.activeElement===discount)requestAnimationFrame(revealDiscount);
    }
    on(discount,'focus',scheduleDiscountView);
    on(window,'resize',scheduleDiscountView);
    function mode(value, typing=false) {
        selectedPercent=value;
        percentage = selectedPercent || hasPercent(discount.value);
        fixed.setAttribute('aria-pressed', !percentage);
        percent.setAttribute('aria-pressed', percentage);
        update(typing);
    }
    on(fixed, 'click', () => { discount.value = withoutPercent(discount.value); mode(false); });
    on(percent, 'click', () => mode(true));
    on(discount, 'input', () => {
        const text=discount.value.trim();
        mode(!!text && selectedPercent, !!text && !hasPercent(text));
    });
    on(customer, 'change', ()=>{points=undefined;update();});
    // Bind an optional first-unit price to the exact object returned by this
    // scan. Never reuse it for a rescan, picker choice or later quantity edit.
    const firstPrices = new WeakMap();
    const barcode = lookup && mountBarcode(root, {
        stockForm, number,
        // A scanner can straddle a responsive layout change and the next bill.
        // Protect the entire scan even when Touch is showing.
        saving:()=>pending && dialog.open,
        async lookup(code) {
            if (!lookupFirst || cart.size || customer.value || deferred || discount.value ||
                percentage || points || charges.length || tip || couponCode) return lookup(code);
            const version=revision;
            const {catalog,firstPricing}=await lookupFirst(code);
            if (firstPricing && version===revision && catalog.length===1) {
                const [item]=catalog;
                if (!item.weighed && !item.units?.length) firstPrices.set(item,firstPricing);
            }
            return catalog;
        },
        seller, t, search, shelf, ready, add:addProduct, remaining, countFor, money, on, signal:life.signal,
        busy(value) {
            scanning = value;
            root.toggleAttribute('data-scanning',value);
            for (const el of root.querySelectorAll('header,aside,.shelf,#product-feedback,#pages,#open-cart,#barcode-mode,#scan-camera')) el.inert = value;
            controls();
        }
    });
    get('#barcode-mode').hidden = !barcode;
    if (barcode) mountCamera(root, {
        on, signal:life.signal, submit:barcode.submit,
        setActive(value) { cameraOpen = value; controls(); }
    });
    const scanNotice=get('#scan-notice');
    on(search, 'input', () => {
        if (!scanning && scanNotice.firstChild) scanNotice.replaceChildren();
        shelf();
    });
    // Enter can queue a single match while the catalogue is loading.
    // Leaving the field or switching windows cancels that intent, even
    // when focus returns before the response. Keep the results browsable.
    const cancelPendingSelection = () => { productIntent = undefined; };
    function submitSearch(intent) {
        if (!waiting) return false;
        productIntent = intent;
        if (runSearch) {
            clearTimeout(searchTimer);
            void runSearch();
        }
        return true;
    }
    on(search, 'blur', cancelPendingSelection);
    on(window, 'blur', cancelPendingSelection);
    on(search, 'keydown', e => {
        if (e.key !== 'Enter' || e.repeat || e.isComposing || !search.value.trim()) return;
        e.preventDefault();
        // After arrow navigation, Enter belongs to a visible result. While
        // it is loading a numeric prefix must not become an exact scan.
        if (waiting && productIntent === 'browse') return;
        if (barcode?.enter() || scanning) return;
        if (!submitSearch('select') && productFeedback.dataset.state !== 'suggested' && grid.childElementCount === 1) get('.shelf button').click();
    });
    on(get('#classic'), 'click', classic);
    on(get('#about-design'), 'click', () => get('#design-story').showModal());
    const walletButton=get('#use-wallet');
    const later=get('#pay-later'), creditPanel=get('#credit-review'), received=get('#credit-cash');
    // A second tab can resume another register while this review is open.
    // Keep the quote and tender validation intact. Never retry on a storage event.
    const registerWarning=get('#cash-register-warning');
    let tenderDisabled=false;
    function disablePayment(value){
        tenderDisabled=!!value;
        confirm.disabled=tenderDisabled || !registerWarning.hidden;
    }
    function refreshPaymentContext(){
        const mismatch=dialog.open && !pending && !uncertain && checkoutMismatch?.();
        registerWarning.hidden=!mismatch;
        if(mismatch) showRegisterWarning(registerWarning,mismatch);
        disablePayment(tenderDisabled);
        return !mismatch;
    }
    function showRegisterWarning(target,mismatch){
        target.textContent=t('lang_register_open_unknown','Check the register status before trying again.');
        if(mismatch==='register' && registerName){
            const name=document.createElement('bdi');
            name.textContent=registerName;
            target.append(' ',t('lang_resume','Resume'),' ',name);
        }
    }
    function contextChanged(){
        if(readPreviousDue && customer.value){
            if(checkoutMismatch?.())clearAccount();
            else if(!accountRequest)showAccount();
        }
        if(dialog.open) refreshPaymentContext();
        // Only repeat a blocked price preview for the same, still-unpriced basket.
        // A later edit cancels this request. Never replay a Save or Print command.
        if(interruptedPrice===revision && !pending && !uncertain && !quote && !checkoutMismatch())
            update();
    }
    if(checkoutMismatch){
        on(window,'storage',event=>{
            if(event.key===null || ['cash_register_id','branch_id_set','userid'].includes(event.key))
                contextChanged();
        });
        on(window,'focus',contextChanged);
        on(dialog,'close',refreshPaymentContext);
    }
    const given=get('#cash-given'), changePanel=get('#change-panel'), feedback=get('#change-result');
    const split=splitEditor(root,{t,on,amounts,scale:scaleMoney,money,refresh:()=>{
        if(quote && !pending && !uncertain) showTender(!!quote.wallet);
    }});
    // A direct edit must discard the previous count before validating cash.
    const counter=loadDenominations ? cashCount({given,on,amounts,scaleMoney,money,load:loadDenominations,t,dialog}) : null;
    if(counter){
        on(life.signal,'abort',counter.dispose);
        on(get('#cash-count'),'toggle',()=>{
            if(dialog.open && quote && !pending && !uncertain && !changePanel.hidden)checkCash();
        });
    }
    let cashEdited=false;
    function checkCash() {
        const due=quote.cashDue;
        const change=amounts.change(given.value,due);
        const counting=counter?.awaitingCount();
        const invalid=change===null || change<0;
        given.setAttribute('aria-invalid',String(invalid && !counting));
        disablePayment(!!counting || invalid || !!saleTime?.rejected);
        feedback.textContent=counting?'':change===null
            ? counter?.error() || (precision?'Enter cash with up to '+precision+' decimal places.':'Enter cash in whole units.')
            : change<0 ? t('lang_balance_due_2','Balance due')+' · '+money(-change)
            : change>0 ? t('lang_captain_change_to_return','Change to return')+' · '+money(change) : t('lang_exact_amount','Exact amount');
        return !counting && !invalid;
    }
    // Tab moves between methods. Enter finishes the split entry, never the sale.
    on(get('#split-panel'),'keydown',event=>{
        if(event.key!=='Enter' || event.isComposing || event.altKey || event.ctrlKey ||
            event.metaKey || event.shiftKey || !event.target.matches('input'))return;
        event.preventDefault();
        if(event.repeat || pending || uncertain || !quote)return;
        const invalid=get('#split-panel input[aria-invalid=true]');
        if(invalid) {
            invalid.focus();
            invalid.select();
        } else if(quote.allocation) {
            if(!changePanel.hidden)given.focus();
            else if(!confirm.disabled)confirm.focus();
        }
    });
    on(given,'focus',()=>given.select());
    const cashKeys=given.getAttribute('aria-keyshortcuts') || '';
    given.setAttribute('aria-keyshortcuts',(cashKeys+' PageUp PageDown').trim());
    received.setAttribute('aria-keyshortcuts','PageUp PageDown');
    for(const input of [given,received])on(input,'keydown',event=>{
        if(event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey ||
            event.metaKey || event.shiftKey || !['PageUp','PageDown'].includes(event.key))return;
        const list=get('#cash dl');
        const total=list.lastElementChild;
        if(!total || list.scrollHeight<=list.clientHeight || (input===given && getComputedStyle(total).position!=='sticky'))return;
        // Keep one line of context and leave the amount and caret untouched.
        const step=Math.max(1,list.clientHeight-total.offsetHeight-parseFloat(getComputedStyle(list).fontSize)*1.5);
        event.preventDefault();
        list.scrollTop+=event.key==='PageDown'?step:-step;
    });
    for(const input of [given,received])on(input,'keydown',event=>{
        if(event.key!=='Enter' || event.isComposing || event.altKey || event.ctrlKey ||
            event.metaKey || event.shiftKey)return;
        event.preventDefault();
        // A scanner suffix or held key must never submit the payment.
        if(!event.repeat && !pending && !uncertain && !confirm.disabled)confirm.focus();
    });
    on(given,'input',()=>{
        if(!quote || pending || uncertain || changePanel.hidden) return;
        cashEdited=true;
        checkCash();
    });
    const walletHold=get('#wallet-hold');
    function walletWarning(reason) {
        if(reason==='currency') return t('lang_wallet_currency_hold','Wallet unavailable. Ask the owner to check the wallet currency.');
        if(reason==='history') return t('lang_wallet_mismatch','Wallet history differs between tills. Check the original till before trying again.');
        return '';
    }
    let walletRequest;
    function stopWalletCheck(){
        walletRequest=null;
        walletButton.removeAttribute('aria-busy');
        walletButton.removeAttribute('aria-disabled');
        walletButton.disabled=false;
    }
    async function checkWallet() {
        const current=quote;
        const request=walletRequest={};
        const active=()=>walletRequest===request && current===quote && dialog.open &&
            !pending && !uncertain && !life.signal.aborted;
        const retryFocused=document.activeElement===walletButton;
        walletButton.disabled=!retryFocused;
        walletButton.setAttribute('aria-busy','true');
        walletButton.setAttribute('aria-disabled','true');
        renderWallet(false);
        try {
            const fresh=await preview({...current.draft,review_wallet:true});
            if(!active())return;
            current.walletWarning=walletWarning(fresh.walletIssue);
            current.walletRetry=fresh.walletIssue==='history';
            if(!current.walletWarning && fresh.wallet && fresh.header.salesTotalForDoc===current.total &&
                walletPayment(current.draft,current.total,fresh.wallet,currency,precision)){
                current.pricing.wallet=fresh.wallet;
            }
        } catch { /* Cash remains available during an interrupted balance check. */ }
        if(!active())return;
        stopWalletCheck();
        renderWallet(false);
        if(retryFocused && walletButton.hidden && (document.activeElement===walletButton ||
            document.activeElement===document.body) && !changePanel.hidden) given.focus();
    }
    function renderWallet(selected) {
        const wallet=quote.pricing.wallet;
        const hidden=!creditPanel.hidden || !get('#split-panel').hidden;
        walletHold.hidden=hidden || !quote.walletWarning;
        walletHold.textContent=walletHold.hidden?'':quote.walletWarning;
        walletButton.hidden=hidden || (!!quote.walletWarning && !quote.walletRetry) || (!wallet && !quote.pricing.walletReview);
        walletButton.setAttribute('aria-pressed',String(selected));
        if(walletButton.hidden)return;
        if(walletButton.hasAttribute('aria-busy')){
            walletButton.textContent=t('lang_wallet_balance_2','Wallet Balance')+' …';
            return;
        }
        const label=tenderLabel(t,'Wallet');
        walletButton.textContent=wallet ? (selected?t('lang_remove','Remove')+' · '+label:label+' · '+money(wallet.available))
            : t('lang_wallet_check_again','Check wallet again');
    }
    const excludedCash=get('#excluded-cash');
    function describePayment(){
        const description=uncertain?'cash-alert':
            [split.description,excludedCash.hidden?'':excludedCash.id].filter(Boolean).join(' ');
        if(description)confirm.setAttribute('aria-describedby',description);
        else confirm.removeAttribute('aria-describedby');
    }
    function showTender(selected) {
        const wallet=quote.total>0 && quote.pricing.wallet;
        quote.wallet=selected ? wallet : undefined;
        for(const el of get('#cash dl').querySelectorAll('[data-tender]')) el.remove();
        function tender(label,value) {
            for(const [tag,text] of [['dt',label],['dd',money(value)]]) {
                const el=document.createElement(tag);
                el.dataset.tender='';
                el.textContent=text;
                get('#cash dl').append(el);
            }
        }
        let due=selected ? wallet.remaining : quote.total;
        later.hidden=selected || !!quote.creditBlocked || !quote.pricing.customerCredit || due<=0;
        if(later.hidden) creditPanel.hidden=true;
        const partial=!creditPanel.hidden;
        const manual=split.review(due,partial || selected);
        renderWallet(selected);
        quote.allocation=manual?.allocation;
        get('#split-due').hidden=!quote.allocation;
        get('#split-due bdi').textContent=quote.allocation?money(manual.cash):'';
        if(manual) later.hidden=true;
        if(manual) due=manual.cash ?? 0;
        quote.cashDue=due;
        changePanel.hidden=partial || due<=0;
        // A completed non-cash allocation can temporarily displace money already
        // entered. Keep the figure available for corrections, never post it.
        const excluded=cashEdited && due===0 && (manual?.allocation || selected)
            ? amounts.parse(given.value) : null;
        excludedCash.hidden=!(excluded>0);
        excludedCash.textContent=excludedCash.hidden?'':[
            t('lang_cash','Cash'),money(excluded/scaleMoney),t('lang_not_applied','Not applied')
        ].map(part=>'\u2068'+part+'\u2069').join(' · ');
        describePayment();
        later.setAttribute('aria-expanded',String(partial));
        later.textContent=partial?t('lang_modern_pay_full', 'Pay in full'):t('lang_modern_pay_later', 'Pay later');
        quote.credit=undefined;
        disablePayment(!!saleTime?.rejected);
        if (selected || partial || manual) tender(t('lang_total_title', 'Total'),quote.total);
        if (selected) tender(tenderLabel(t,'Wallet'),wallet.amount);
        if (partial) {
            const raw=received.value.trim();
            const minor=amounts.parse(raw);
            const cashDue=Math.round(due*scaleMoney);
            const minimum=Math.max(0,cashDue-(quote.creditCap ?? cashDue));
            const below=minor!==null && minor<minimum;
            const valid=minor!==null && !below && minor<cashDue;
            get('#cash-title').textContent=t('lang_module_credit', 'Customer credit');
            received.setAttribute('aria-invalid',String(!valid && raw.length>0));
            const hint=get('#credit-help');
            const amount=money(minimum/scaleMoney);
            hint.dir='auto';
            hint.textContent=minimum===cashDue
                ? t('lang_modern_no_credit', 'No credit available. Choose Pay in full for {amount}.').replace('{amount}',amount)
                : !valid && raw.length && !below
                    ? t('lang_modern_below', 'Enter an amount below {amount} with up to {digits} decimal places.').replace('{amount}',money(due)).replace('{digits}',precision)
                    : quote.creditCap===undefined && quote.creditHint
                        ? quote.creditHint
                    : minimum>0
                        ? (below?t('lang_modern_exceeded', 'Credit limit exceeded.')+' ':'')+t('lang_modern_minimum', 'Minimum cash today')+' · '+amount
                        : selected?t('lang_modern_zero_wallet', 'Enter 0 to use only the wallet.'):t('lang_modern_zero_cash', 'Enter 0 to leave the full amount unpaid.');
            if(minimum>0 && hint.textContent.includes(amount)){
                const [before,after]=hint.textContent.split(amount);
                const value=document.createElement('bdi');
                value.textContent=amount;
                const strong=document.createElement('strong');
                strong.append(value);
                hint.replaceChildren(before,strong,after);
            }
            disablePayment(!valid || !!saleTime?.rejected);
            confirm.textContent=t('lang_modern_record_due', 'Record balance due');
            if(valid){
                const paid=minor+(selected?Math.round(wallet.amount*scaleMoney):0);
                const credit=quote.credit={cash:minor/scaleMoney,paid:paid/scaleMoney,
                    due:(Math.round(due*scaleMoney)-minor)/scaleMoney};
                tender(t('lang_cash_received', 'Cash received'),credit.cash);
                tender(t('lang_balance_due_2', 'Balance due'),credit.due);
                confirm.textContent=paid?t('lang_modern_partial', 'Confirm partial payment'):t('lang_modern_record_unpaid', 'Record unpaid sale');
                revealCreditBalance();
            }
            return;
        }
        const zero=quote.total===0;
        get('#cash-title').textContent=zero?t('lang_modern_no_payment_due','No payment due'):selected?tenderLabel(t,'Wallet'):cashText.payment;
        confirm.textContent=zero
            ? (quote.printRequested?receiptAction(t,!!savedPreview):t('lang_finish','Complete sale'))
            : selected ? t('lang_modern_confirm_payments','Confirm payments') : cashText.confirm;
        if(manual){
            get('#cash-title').textContent=split.labels.title;
            confirm.textContent=split.labels.confirm;
            if(!manual.allocation){
                disablePayment(true);
                return;
            }
            for(const [method,value] of Object.entries(manual.allocation))
                if(method!=='Cash') tender(tenderLabel(t,method),value);
        }
        if(!manual) tender(zero?t('lang_balance_due_2','Total due'):cashText.due,due);
        if(!changePanel.hidden) {
            if(!cashEdited) given.value=amounts.format(due);
            checkCash();
        }
    }
    let creditLookup;
    async function suggestMinimum(current){
        const customer=current.draft.customer_id;
        if(!creditMinimum || !customer)return;
        const total=Math.round(current.total*scaleMoney);
        const lookup=creditLookup={};
        let minimum;
        try{
            minimum=await creditMinimum(customer,total);
        }catch{
            // A missing hint cannot authorize or post a sale. Saving still checks credit.
        }
        if(lookup!==creditLookup || quote!==current || !dialog.open || creditPanel.hidden ||
            life.signal.aborted || pending || uncertain || current.creditBlocked)return;
        if(Number.isSafeInteger(minimum) && minimum>=0 && minimum<=total){
            current.creditCap=total-minimum;
            current.creditHint='';
        }else{
            current.creditHint=t('lang_modern_minimum','Minimum cash today')+' · '+t('lang_unavailable','Unavailable');
        }
        const onConfirm=document.activeElement===confirm;
        showTender(false);
        if(onConfirm && confirm.disabled)received.focus();
    }
    on(later,'click',()=>{
        if(!quote || pending || uncertain) return;
        creditLookup=null;
        creditPanel.hidden=!creditPanel.hidden;
        received.value='';
        quote.creditCap=undefined;
        quote.creditHint=!creditPanel.hidden && creditMinimum && quote.draft.customer_id
            ? t('lang_loading_3','Loading…') : '';
        showTender(!!quote.wallet);
        if(!creditPanel.hidden){
            received.focus();
            suggestMinimum(quote);
        }
    });
    on(received,'input',()=>{ if(quote && !pending && !uncertain) showTender(!!quote.wallet); });
    // Rechecking a delayed ledger never authorizes a debit. Require a fresh
    // key press even when the same button now offers the verified balance.
    on(walletButton,'keydown',event=>{
        if(event.key==='Enter' && event.repeat)event.preventDefault();
    });
    on(walletButton,'click',event=>{
        if (!quote || pending || uncertain || !creditPanel.hidden || !get('#split-panel').hidden) return;
        if (walletButton.hasAttribute('aria-busy') || (quote.walletWarning && !quote.walletRetry)) return;
        if (!quote.pricing.wallet) return checkWallet();
        showTender(!quote.wallet);
        // Keyboard activation should lead to the next amount or confirmation.
        // Leave pointer users on the toggle without raising a touch keyboard.
        if(event.detail===0 && document.activeElement===walletButton){
            if(!changePanel.hidden) given.focus();
            else if(!confirm.disabled) confirm.focus();
        }
    });
    // A quotation opens the same tender review without populating or
    // overwriting the editable basket. Closing it drops this temporary draft.
    async function reviewQuotation(q,active,done) {
        const occupied=()=>cart.size || customer.value || discount.value || deferred || pending ||
            uncertain || scanning || cameraOpen || receipt?.pending || quote;
        if(occupied())throw Error(t('lang_ask_finish_cart','Finish or hold the current sale before starting this basket.'));
        if(seller && !seller.valid()){
            // The picker owns the prompt. Leave the document in view and
            // restore the action on selection or Escape without auto-paying.
            const picker=sellerMount.querySelector('dialog[open]');
            if(!picker)throw Error(t('lang_choose_a_valid_salesperson_before_payment','Choose a valid salesperson before payment.'));
            picker.addEventListener('close',()=>{if(active())get('#quote-to-sale')?.focus();},
                {once:true,signal:life.signal});
            return;
        }
        const fromQuotation={id:q.id,revision:q.saleRevision};
        const pricing=await preview({fromQuotation});
        if(!active() || occupied())return;
        const draft=pricing.saleDraft;
        const total=pricing.header?.salesTotalForDoc;
        if(draft?.source_quote_id!==q.id || draft.source_quote_revision!==q.saleRevision ||
            !Number.isFinite(total) || total<0 || (draft.quote_price_honoured && total!==q.total))
            throw Error(t('lang_modern_quote_mismatch','The quotation cannot match this cart. Your cart is unchanged.'));
        const label=[q.number,draft.quote_price_honoured?'':t('lang_expired','Expired')+' · '+money(q.total),
            draft.customer_id?draft.customer_name:walkIn].filter(Boolean).map(value=>'\u2068'+value+'\u2069').join(' · ');
        const tender=approval=>{
            if(!active() || occupied())return;
            quote={draft,pricing,total,key:crypto.randomUUID(),approval,fromQuotation,label,done};
            display?.publish();
            try{openReview();}
            finally{if(!dialog.open){quote=null;display?.publish();}}
        };
        if(pricing.discountPolicy?.needsApproval){
            if(!requestApproval)throw Error(t('lang_modern_approval_declined','Approval declined. Check the manager and try again.'));
            const summary=pricing.items.map(line=>line.name+' × '+line.quantity+
                (line.unit?' '+line.unit:'')+(discountText(line)?' · '+discountText(line):''));
            const discountLabel=discountCaption+' '+money(pricing.header.salesExtraDiscount);
            const totalLabel=t('lang_sale_total','Sale total')+' '+money(total);
            const approver=get('#discount-approval');
            approver.addEventListener('close',()=>{
                if(active() && !dialog.open)get('#quote-to-sale')?.focus();
            },{once:true,signal:life.signal});
            const reason=quotationReason(draft.discount_description);
            if(reason)summary.push(t('lang_discountnote_title','Discount note')+' · '+reason);
            requestApproval([label,sellerLabel(seller?.label()),...summary,discountLabel,totalLabel].filter(Boolean).join(' · '),tender);
        }else tender();
    }
    // Keyboard activation (including a remapped F9) has no pointer clicks.
    // Preserve direct cash entry when zoom switches to the compact layout.
    on(review, 'click', event=>{
        if(!unfinishedSearch())openReview(event.detail===0);
    });
    const saving=get('#cash-progress');
    saving.textContent=t('lang_wording_saving','Saving…');
    function restoreTender(){
        if(saving.hidden)return;
        saving.hidden=true;
        dialog.removeAttribute('data-direct');
        dialog.setAttribute('aria-labelledby','cash-title');
    }
    function openReview(byKey=false,print=false,directQuote) {
        if (!quote || pending || (keyboard.active() && search.value.trim())) return;
        if(seller && !seller.valid())return;
        // Capture the identity at review, including for a lost-reply retry.
        if(seller)quote.sellerCode=seller.value();
        // Keep each role with its name when the document and the till use different scripts.
        const identity=get('#cash p');
        identity.replaceChildren();
        const lines=quote.pricing.items.length;
        const count=lines>1 ? t('lang_lines','Lines')+' · '+number(lines) : '';
        for(const text of [quote.label || customerLabel(),sellerLabel(seller?.label()),registerName,count]){
            if(!text)continue;
            if(identity.childNodes.length)identity.append(' · ');
            const group=document.createElement('bdi');
            group.textContent=text;
            identity.append(group);
        }
        if (quote.pricing.discountPolicy?.needsApproval && !quote.approval) {
            const current = quote;
            const summary = quote.pricing.items.map(line=>
                [line.name+' × '+number(line.quantity),discountText(line)].filter(Boolean).join(' · '));
            if (quote.draft.extra_discount) summary.push(discountCaption+' · '+
                (percentage ? new Intl.NumberFormat(locale,{style:'percent',maximumFractionDigits:2}).format(quote.draft.extra_discount/100) + ' · ' : '')+money(quote.pricing.header.salesExtraDiscount));
            if (quote.pricing.tip) summary.push(tipLabel(t,quote.pricing.tip.collect)+' '+money(quote.pricing.tip.amount));
            summary.push(t('lang_sale_total','Sale total')+' '+money(quote.total));
            checkoutApproval([customerLabel(),...summary], token=>{
                if (!token || current !== quote || life.signal.aborted) return;
                quote.approval = token;
                keyboard.approval(false);
                policy.textContent = t('lang_business_approved_ready','Approved, ready to save');
                review.textContent = quote.total===0 ? t('lang_ask_review_sale','Review sale') : (quote.pricing.walletReview || quote.pricing.customerCredit || quote.pricing.manualMethods?.length) ? paymentReview : cashReview;
                focusPayment();
            },undefined,{draft:current.draft,key:current.key,total:current.pricing.header.salesTotalForDoc ?? current.total});
            return;
        }
        // F7 on a zero total must wait for explicit confirmation. A new
        // review replaces a cancelled choice. Retrying keeps the same intent.
        quote.printRequested=print && quote.total===0;
        notes.review(!!quote.fromQuotation);
        // The quotation carries a reviewed note independent of the editable cart.
        const reason = quote.fromQuotation ? quotationReason(quote.draft.discount_description)
            : get('#discount-reason').hidden ? '' : note.value.trim();
        if (!quote.fromQuotation) {
            if (reason) quote.draft.discount_description = reason;
            else delete quote.draft.discount_description;
        }
        const cashReason=get('#cash-reason');
        cashReason.replaceChildren();
        cashReason.hidden=!reason;
        if(reason){
            const text=document.createElement('bdi');
            text.textContent=reason;
            cashReason.append(t('lang_discountnote_title','Discount note')+' · ',text);
        }
        const details = get('#cash dl');
        details.replaceChildren();
        function row(label, value, code) {
            const term = document.createElement('dt');
            const amount = document.createElement('dd');
            term.textContent = label;
            if (code) {
                const identifier=document.createElement('bdi');
                identifier.textContent=code;
                term.append(' ',identifier);
            }
            amount.textContent = money(value);
            details.append(term, amount);
            return term;
        }
        const {items, header} = quote.pricing;
        const quantities=new Intl.NumberFormat(locale,{maximumFractionDigits:3});
        for (const line of items) {
            const term=row(quantities.format(line.quantity)+' × '+line.name+(line.unit?' · '+line.unit:''),line.total);
            const discount=discountText(line);
            const notes=[];
            if(discount)notes.push(t('lang_line_discount','Line discount')+' '+discount);
            if(line.taxAmount)notes.push((line.taxType==='exclusive'
                ? t('lang_invoice_tax_added','Tax added') : t('lang_invoice_tax_included','Tax included'))+' '+money(line.taxAmount));
            if(notes.length){
                const detail=document.createElement('small');
                detail.textContent=notes.join(' · ');
                term.append(document.createElement('br'),detail);
            }
        }
        if (header.salesExtraDiscount) row(discountCaption, -header.salesExtraDiscount);
        if (quote.draft.redeem_points) row(quote.draft.redeem_points+' points',-quote.draft.loyalty_expected_value);
        if (quote.pricing.coupon) row(t('lang_coupon','Coupon'),-quote.pricing.coupon.discount,quote.pricing.coupon.code);
        for (const charge of quote.draft.charges || []) {
            row(charge.name,charge.amount);
            if (charge.taxed) row(charge.name+' · '+charge.tax_name,charge.tax_amount);
        }
        if (header.roundOffForDoc) row(t('lang_rounding','Rounding'), header.roundOffForDoc);
        const staffTip=quote.pricing.tip;
        if (staffTip?.collect) row(t('lang_tip_title','Staff tip'),staffTip.amount);
        const separate=get('#separate-tip');
        separate.hidden=!staffTip || staffTip.collect;
        separate.textContent=separate.hidden?'':tipLabel(t,false)+' '+money(staffTip.amount);
        creditLookup=null;
        creditPanel.hidden=true;
        quote.creditCap=undefined;
        quote.creditBlocked=false;
        received.value='';
        split.reset(quote.pricing.manualMethods);
        split.lock(false);
        cashEdited=false;
        given.disabled=later.disabled=received.disabled=false;
        stopWalletCheck();
        quote.walletWarning='';
        quote.walletRetry=false;
        if(quote.pricing.walletReview) delete quote.pricing.wallet;
        saleTime?.open(!quote.fromQuotation);
        showTender(false);
        get('#cash [role=alert]').textContent = '';
        // Keep native modal input protection for one-key saves. While the
        // request is in flight show progress over the chosen action only.
        if(directQuote===quote && !confirm.disabled && !changePanel.hidden && quote.cashDue>0 &&
            amounts.change(given.value,quote.cashDue)===0){
            const action=get(print?'#kb-print':'#kb-save');
            const bounds=action?.getBoundingClientRect();
            if(bounds?.width && bounds.height){
                for(const name of ['left','top','width','height'])
                    dialog.style.setProperty('--action-'+name,bounds[name]+'px');
                dialog.setAttribute('data-direct',print?'print':'save');
                dialog.setAttribute('aria-labelledby',saving.id);
                saving.hidden=false;
            }
            dialog.showModal();
            refreshPaymentContext();
            // Opening a modal can synchronously move focus and reprice a
            // basket. Never confirm anything except the original quote.
            if(!dialog.open || quote!==directQuote || confirm.disabled || changePanel.hidden ||
                !quote.cashDue || amounts.change(given.value,quote.cashDue)!==0){
                restoreTender();
                if(dialog.open && quote!==directQuote)dialog.close();
                return;
            }
            quote.printRequested=print;
            confirm.click();
            return;
        }
        dialog.showModal();
        refreshPaymentContext();
        details.scrollTop=0;
        if(dialog.open && quote?.pricing.walletReview) checkWallet();
        if((byKey || keyboard.active()) && quote.total===0 && !confirm.disabled){
            confirm.focus();
        } else if((byKey || keyboard.active()) && !changePanel.hidden && !quote.fromQuotation){
            given.focus();
            revealCashActions();
        }
    }
    // Translated change amounts can wrap after typing. Avoid scrolling while
    // the cashier is inspecting the order or counting denominations.
    const paymentLines=get('#cash dl');
    function revealCreditBalance(){
        if(dialog.open && !creditPanel.hidden && quote?.credit && !uncertain)
            paymentLines.scrollTop=paymentLines.scrollHeight;
    }
    function revealCashActions(){
        if(!dialog.open || document.activeElement!==given)return;
        const bottom=confirm.getBoundingClientRect().bottom;
        if(bottom-changePanel.getBoundingClientRect().top+16 <= dialog.clientHeight){
            const overflow=bottom+8-dialog.getBoundingClientRect().bottom;
            if(overflow>0)dialog.scrollTop+=Math.ceil(overflow);
        }
    }
    const changeSize=new ResizeObserver(entries=>{
        for(const entry of entries){
            if(entry.target===paymentLines)revealCreditBalance();
            else revealCashActions();
        }
    });
    changeSize.observe(paymentLines);
    changeSize.observe(feedback);
    on(life.signal,'abort',()=>changeSize.disconnect());
    on(dialog,'close',()=>{
        // A refused payment can also be cancelled back to the basket.
        if(!pending && !dialog.open)barcode?.paymentSettled();
        if(!dialog.open && quote?.fromQuotation){
            quote=null;
            display?.publish();
            get('#quote-to-sale')?.focus();
        }
    });
    on(get('#cancel'), 'click', () => dialog.close());
    on(dialog, 'cancel', e => { if (pending || uncertain) e.preventDefault(); });
    // Enter can move focus from an amount to Confirm. A held key
    // must never count as a second, deliberate payment action.
    on(confirm, 'keydown', event => {
        if(event.key==='Enter' && event.repeat)event.preventDefault();
    });
    on(confirm, 'click', async () => {
        if(!refreshPaymentContext()){ restoreTender(); return; }
        if (!quote || pending || saleTime?.rejected || (!creditPanel.hidden && !quote.credit)) return;
        creditLookup=null;
        if(quote.creditHint)quote.creditHint=t('lang_modern_minimum','Minimum cash today')+' · '+t('lang_unavailable','Unavailable');
        if(!uncertain && !changePanel.hidden && !checkCash()) {
            given.focus();
            return;
        }
        const change=changePanel.hidden ? 0 : amounts.change(given.value,quote.cashDue);
        let correctCredit=false, declined=false, blockedCredit=false, reviewAgain=false;
        notes.lock(true);
        saleTime?.lock(true);
        pending = given.disabled = get('#cancel').disabled = true;
        disablePayment(true);
        keyboard.lockLayout(true);
        try {
            const {draft,total,key,wallet,credit,allocation} = quote;
            split.lock(true);
            later.disabled=received.disabled=true;
            if(walletRequest){
                stopWalletCheck();
                renderWallet(false);
            }
            walletButton.disabled=true;
            // Reconfirm the displayed rate before a new sale. A lost payment response
            // must always retry the original journal entry without repricing it.
            if ((quote.fromQuotation || allocation || credit || wallet || total===0 || draft.tip_amount || draft.charges || draft.redeem_points || draft.coupon_code) && !uncertain) {
                let fresh;
                try {
                    fresh=await preview(quote.fromQuotation?{fromQuotation:quote.fromQuotation}:wallet?{...draft,review_wallet:true}:draft);
                } catch (cause) {
                    if(!quote.fromQuotation && cause.response?.data?.code==='measurement_review'){
                        stopChangedMeasurement(cause.response.data);
                        return;
                    }
                    if(!quote.fromQuotation && cause.response?.data?.code==='currency_review'){
                        await stopChangedCurrency();
                        return;
                    }
                    if(quote.fromQuotation && cause.status===409){
                        reviewAgain=true;
                        throw Error(t('lang_no_payment_or_stock_change_catalog_changes','No payment or stock change. Catalog changes require another review.'));
                    }
                    if ((draft.redeem_points || draft.tip_amount || draft.coupon_code || draft.charges) && [403,422].includes(cause.status)) {
                        dialog.close();
                        await update();
                        if(cause.response?.couponIssue==='expired' && coupon?.recoverExpired(draft.coupon_code))return;
                        const kind=cause.response?.unavailableAdjustment;
                        const target=kind==='points' && draft.redeem_points?'#points':
                            kind==='charges' && draft.charges?'#charges':
                            kind==='coupon' && draft.coupon_code?'#coupon':
                            kind==='tip' && draft.tip_amount?'#staff-tip':null;
                        get(target || (draft.redeem_points?'#points':draft.tip_amount?'#staff-tip':draft.coupon_code?'#coupon':'#charges')).focus();
                        return;
                    }
                    throw Error((total===0?'Sale not submitted. ':'No payment submitted. ')+cause.message);
                }
                if(quote.fromQuotation && (JSON.stringify(fresh.saleDraft)!==JSON.stringify(draft) ||
                    JSON.stringify(fresh.items)!==JSON.stringify(quote.pricing.items) ||
                    JSON.stringify(fresh.discountPolicy)!==JSON.stringify(quote.pricing.discountPolicy) ||
                    fresh.header.salesTotalForDoc!==total)){
                    reviewAgain=true;
                    throw Error(t('lang_no_payment_or_stock_change_catalog_changes','No payment or stock change. Catalog changes require another review.'));
                }
                if(quote.fromQuotation && ((allocation && Object.keys(allocation).some(name=>name!=='Cash' && !fresh.manualMethods?.includes(name))) ||
                    (credit && !fresh.customerCredit) || (wallet && JSON.stringify(fresh.wallet)!==JSON.stringify(quote.pricing.wallet))))
                    throw Error(t('lang_modern_quote_changed','Check the cart and current prices before saving again.'));
                if(allocation && Object.keys(allocation).some(name=>name!=='Cash' && !fresh.manualMethods?.includes(name))){
                    dialog.close();
                    await update();
                    status.textContent='Payment methods changed. No sale submitted. Review the payment again.';
                    focusPayment();
                    return;
                }
                if(credit && !fresh.customerCredit){
                    dialog.close();
                    await update();
                    status.textContent=t('lang_modern_credit_changed','Customer credit changed. Review the payment again.');
                    focusPayment();
                    return;
                }
                if (wallet && (fresh.wallet?.available!==wallet.available || fresh.wallet.amount!==wallet.amount ||
                    fresh.wallet.remaining!==wallet.remaining || fresh.wallet.currency!==wallet.currency ||
                    fresh.wallet.digits!==wallet.digits)) {
                    dialog.close();
                    await update();
                    status.textContent=walletWarning(fresh.walletIssue) || t('lang_wallet_check_again','Check wallet again');
                    focusPayment();
                    return;
                }
                if (quotedDue(fresh,draft,t)!==total ||
                    fresh.header.salesTotalForDoc!==quote.pricing.header.salesTotalForDoc ||
                    fresh.zeroDueReview!==draft.zero_due_review ||
                    fresh.loyalty?.discount!==draft.loyalty_expected_value ||
                    fresh.loyalty?.used!==draft.redeem_points ||
                    fresh.coupon?.discount!==draft.coupon_expected_discount ||
                    fresh.coupon?.code!==draft.coupon_code ||
                    JSON.stringify(fresh.charges)!==JSON.stringify(draft.charges)) {
                    dialog.close();
                    await update();
                    refreshPrices();
                    if (draft.coupon_code && fresh.coupon?.discount!==draft.coupon_expected_discount) {
                        // Only describe the latest successfully priced basket. Keep any
                        // stock or eligibility error from update() if repricing failed.
                        if (quote && quote.draft.coupon_code===draft.coupon_code) {
                            showPriceChange(total,quote.total);
                        }
                        get('#coupon').focus({preventScroll:true});
                    } else if (draft.redeem_points && review.disabled) {
                        get('#points').focus();
                    } else {
                        status.textContent='Prices or discounts changed. Review the sale again.';
                        focusPayment();
                    }
                    return;
                }
            }
            const quoteCustomer=quote.pricing.loyalty;
            const attributed=seller ? {...draft,salesperson_code:quote.sellerCode} : draft;
            // Cash received is gross, even when only part of the bill is cash.
            // The allocation stays net. The service computes the change.
            const handedOver=cashEdited && !changePanel.hidden && (!allocation || allocation.Cash>0) && (!wallet || wallet.remaining>0) && !credit
                ? {cash_received:amounts.parse(given.value)/scaleMoney} : {};
            const documented={...attributed,...(quote.fromQuotation?{}:notes.fields()),...handedOver};
            const forcePrint=quote.printRequested;
            const recovering=uncertain;
            const priced=quote.pricing;
            // The earlier refusal says nothing about this new submission.
            if(status.querySelector('.reviewed-price-change'))status.replaceChildren();
            const saved=await pay(saleTime?.apply(documented) ?? documented,total,key,quote.pricing.items,quote.approval,quote.pricing.header.salesTotalForDoc,wallet,credit,allocation);
            if(recoveredAction)recoveredAction.hidden=true;
            quote.done?.();
            drawer?.afterSale(saved);
            uncertain = false;
            confirm.textContent = cashText.confirm;
            dialog.close();
            resetCart();
            display?.saved(money(total));
            balance?.remember(credit?.paid===0 ? saved?.sale_number || '' : '');
            const mobileStatus=get('#receipt-status');
            const retryPoints=saved?.loyalty_pending && saved._id && saved.sale_number && recoverPoints;
            const points=quoteCustomer && !retryPoints ? outcome(saved,locale) : '';
            const summary=saleConfirmation(t,money,{total,wallet,allocation,credit,change,points});
            const updateSummary=showPaymentStatus(summary,saved);
            if (saved?.sale_number) {
                appendNumber(saved.sale_number,status,mobileStatus);
                if(retryPoints){
                    pendingReceipts?.add(saved);
                    offerPointsRecovery([status,mobileStatus],{
                        saleId:saved._id,retry:()=>pendingReceipts ? pendingReceipts.retry(saved._id) : recoverPoints(saved._id),
                        search,t,signal:life.signal
                    });
                }
                if (receipt && saved._id) receipt.offer(forcePrint ? {...saved,print:true} : saved,status,mobileStatus);
                if (refund && saved._id && !credit && !(wallet && allocation) &&
                    (!refundClient.cashOnly || (!wallet && !allocation && !quoteCustomer)) &&
                    (!allocation || (allocation.Card > 0 && Object.keys(allocation).every(key=>['Cash','Card'].includes(key)))))
                    refund.offer(saved,status,mobileStatus);
            }
            showCart(false);
            shelf();
            search.focus();
            search.setSelectionRange(0,0);
            // The sale is confirmed. A preview failure must never retry payment.
            // A journal-confirmed retry can offer the original preview by hand.
            // Never open or print automatically on a replay.
            if(savedPreview && saved?.sale_number && (!saved.duplicate || recovering)){
                try {
                    const basket=customerBasket({pricing:priced,draft:documented,total},{
                        money,number,t,discountText:item=>{
                            const adjustment=discountText(item);
                            return adjustment?t('lang_discount_title','Discount')+' '+adjustment:'';
                        }
                    });
                    const chargeTax=(documented.charges||[]).reduce((sum,charge)=>sum+charge.tax_amount,0);
                    const refreshed=({payments,change})=>{
                        const allocation=Object.fromEntries(payments.map(p=>[p.method,p.amount]));
                        updateSummary(saleConfirmation(t,money,{total,allocation,change,points}));
                    };
                    lastPayment={id:saved._id,update:updateSummary,refreshed};
                    savedPreview({saved,basket,
                        credit:credit && {customer:documented.customer_id,paid:credit.paid,due:credit.due},
                        tax:priced.tax,chargeTax,shop,status,mobileStatus,total,
                        customer:documented.customer_id || documented.create_customer_on_save
                            ? documented.customer_name : walkIn,
                        open:forcePrint && !saved.duplicate,root,search,t,money,
                        refreshed
                    });
                } catch {
                    status.append(' · '+t('lang_sale_saved','Sale saved')+' · '+t('lang_print_unavailable','Print unavailable'));
                }
            }
        } catch (error) {
            // A rejected journal entry cannot be reused. Keep this cart and
            // total visible, with a new request only after a definite refusal.
            const refusal=error.response?.data;
            declined=!error.uncertain && (error.stockRefused || refusal?.submission_outcome==='not_saved') &&
                refusal.request_id===quote.key;
            if (declined) {
                uncertain=false;
                quote.key=crypto.randomUUID();
                confirm.textContent=cashText.confirm;
            }
            if(declined && refusal.code==='measurement_review' && !quote.fromQuotation){
                stopChangedMeasurement(refusal);
                return;
            }
            if(declined && refusal.code==='currency_review' && !quote.fromQuotation){
                await stopChangedCurrency();
                return;
            }
            if(declined && quote.approval && !quote.fromQuotation && refusal.code!=='amount_review' &&
                !error.stockRefused && refusal.code!=='customer_review'){
                // The proof was scoped to the retired request key.
                quote.approval=undefined;
                dialog.close();
                keyboard.approval(true);
                review.textContent=t('lang_manager_approval','Manager approval');
                policy.textContent=error.message+' · '+t('lang_needs_manager_approval','Needs manager approval');
                focusPayment();
                return;
            }
            if (declined && refusal.code==='amount_review' && !quote.fromQuotation) {
                const previous=quote.total;
                dialog.close();
                const expected=revision+1;
                await update();
                if(life.signal.aborted || revision!==expected)return;
                refreshPrices();
                // Preserve stock, permission and other failures from repricing.
                if(!quote)return;
                if(quote.total!==previous)showPriceChange(previous,quote.total);
                else status.textContent=error.message;
                focusPayment();
                return;
            }
            if (declined && error.stockRefused && !quote.fromQuotation) {
                dialog.close();
                for(const row of refusal.shortages) shortages.set(row.item_id,row.item_quantity);
                quote=null;
                display?.publish();
                controls();
                // A resize and the payment response can land in the same frame.
                // Reveal the rejected basket before moving focus into its rows.
                if(compact.matches && !root.classList.contains('show-cart'))showCart(true);
                if(!focusStockCorrection())await update();
                return;
            }
            if (declined && saleTime && ['sale_time_policy','sale_time_invalid'].includes(refusal.code)) {
                const alert=get('#cash [role=alert]');
                alert.textContent=error.message;
                saleTime.reject(refusal.code,alert);
                return;
            }
            if (declined && refusal.code==='customer_review' && deferred) {
                dialog.close();
                quote=null;
                display?.publish();
                controls();
                status.textContent=error.message;
                customerIssue={field:refusal.customer_field,message:error.message};
                get('#edit-sale-customer').focus();
                return;
            }
            if (declined && quote.credit && !quote.approval && (refusal.credit_currency_review || refusal.credit_policy_review || refusal.customer_limit_review)) {
                // Retain only what the cashier entered. Never prefill the missing
                // amount or resubmit credit after a definitive refusal.
                blockedCredit=refusal.customer_limit_review?'customer':refusal.credit_policy_review?'policy':'debt';
                quote.creditBlocked=true;
                cashEdited=true;
                given.value=amounts.format(quote.credit.cash);
                return;
            }
            if (declined && quote.credit && !quote.approval &&
                Number.isFinite(refusal.maximum_credit_due) && refusal.maximum_credit_due>=0 &&
                refusal.maximum_credit_due<quote.credit.due) {
                quote.creditCap=Math.round(refusal.maximum_credit_due*scaleMoney);
                get('#cash [role=alert]').textContent='';
                correctCredit=true;
                return;
            }
            if (declined && !quote.fromQuotation && (quote.allocation || quote.credit || quote.wallet || quote.draft.redeem_points || quote.draft.tip_amount || quote.draft.coupon_code || quote.total===0)) {
                dialog.close();
                await update();
                refreshPrices();
                status.textContent=error.message;
                (review.disabled ? get(points?'#points':tip?'#staff-tip':'#coupon') || discount : review).focus();
                return;
            }
            if (!quote.fromQuotation && !error.uncertain && error.status === 403 && quote.approval) {
                quote.approval = undefined;
                keyboard.approval(true);
                dialog.close();
                review.textContent = t('lang_manager_approval','Manager approval');
                policy.textContent = t('lang_needs_manager_approval','Needs manager approval');
                focusPayment();
                return;
            }
            uncertain ||= !!error.uncertain;
            if (uncertain) confirm.textContent = t('lang_modern_retry_sale', 'Retry same sale');
            get('#cash [role=alert]').textContent = uncertain
                ? quote.total===0 || quote.credit?.paid===0
                    ? t('lang_modern_no_collection', 'Sale status unknown. Do not collect any payment.')
                    : t('lang_modern_sale_unknown', 'Sale status unknown. Do not collect payment again. Retry the same sale.')
                : error.message;
            if(!uncertain)recoverShift(error,get('#cash [role=alert]'),()=>{
                get('#cash [role=alert]').textContent='Shift resumed. Check the cash received before confirming.';
                confirm.focus();
            });
        } finally {
            restoreTender();
            pending = false;
            keyboard.lockLayout(uncertain);
            // The basket resets while payment is still pending. Re-enable
            // the drawer even when no further scan or receipt event follows.
            refreshShiftAvailability();
            // A retry keeps the payment dialog open. Publishing a missed scan
            // behind it would let the successful retry clear the unseen alert.
            if(!dialog.open)barcode?.paymentSettled();
            disablePayment(!!saleTime?.rejected);
            refreshPaymentContext();
            notes.lock(uncertain);
            saleTime?.lock(uncertain);
            split.lock(uncertain);
            given.disabled=later.disabled=received.disabled=walletButton.disabled=uncertain;
            get('#cancel').disabled = uncertain;
            dialog.toggleAttribute('data-retrying',uncertain);
            if(uncertain){
                get('#cash-title').textContent=t('lang_payment_details_2','Payment details');
                // This is the submitted cash allocation, not a second request for payment.
                const cash=t('lang_cash','Cash');
                if(quote?.allocation)get('#split-due span').textContent=cash;
                else if(!changePanel.hidden){
                    const label=get('#cash dl dt[data-tender]:last-of-type');
                    if(label)label.textContent=cash;
                }
            }else{
                get('#split-due span').textContent=cashText.due;
            }
            describePayment();
            if (uncertain && dialog.open) {
                // Keep the original tender breakdown in view even for a long basket.
                const details=get('#cash dl'), body=get('#cash .tender-body');
                details.scrollTop=details.scrollHeight;
                body.scrollTop=body.scrollHeight;
            }
            if (blockedCredit) {
                showTender(false);
                const combined=blockedCredit==='debt' && quote.walletWarning===walletWarning('currency') && !walletHold.hidden;
                if (combined) {
                    quote.walletWarning=t('lang_wallet_credit_currency_hold',
                        'Wallet and credit paused. Ask the owner to check the currencies of the wallet and unpaid bills.');
                    walletHold.textContent=quote.walletWarning;
                }
                get('#cash [role=alert]').textContent=combined?'':blockedCredit==='customer'?
                    t('lang_customer_limit_review','Ask the owner to review the credit limit on the customer record.'):
                    blockedCredit==='policy'?
                    t('lang_credit_policy_review','Credit paused. Ask the owner to review the outlet currency in Credit rules.'):
                    t('lang_credit_currency_review',
                    'Credit paused. Ask the owner to check the currency of outstanding bills.');
                given.focus();
                given.select();
            } else if (correctCredit) {
                showTender(!!quote.wallet);
                received.focus();
                received.select();
            } else if (dialog.open) {
                const next=get('#cash [role=alert] button') || (saleTime?.rejected && get('#sale-time')) || (declined || reviewAgain ? get('#cancel') : confirm);
                next.focus();
            }
        }
    });
    // Leave the original controls with their events, permission gates and
    // shortcut targets intact. On tills, group other documents above the sale.
    // Keep the existing controls and keyboard layout's move/restore anchors.
    // Hold is optional, so the payment button can also stand alone.
    const dock=document.createElement('div');
    dock.className='checkout-dock';
    const basket=get('#sale-cart'), basketTotal=get('#sale-cart > .total');
    basketTotal.before(dock);
    dock.append(basketTotal,review.closest('.checkout-actions') || review);
    const fitDock=new ResizeObserver(()=>{
        const height=dock.offsetHeight;
        // Leave room for the active field at high zoom or with long translations.
        const pin=height>0 && height<=basket.clientHeight*.4;
        dock.toggleAttribute('data-pinned',pin);
        if(pin)basket.style.setProperty('--payment-space',height+'px');
        else basket.style.removeProperty('--payment-space');
    });
    fitDock.observe(dock);
    fitDock.observe(basket);
    on(life.signal,'abort',()=>fitDock.disconnect());
    const wide=window.matchMedia('(min-width:960px)');
    const documents=Array.from(root.querySelectorAll('.cart-heading > :is(#find-receipt,#find-return,#take-payment,[id^=saved-])'));
    const tools=document.createElement('div');
    tools.className='sale-documents';
    get('#open-guide').before(tools);
    function placeDocuments(){
        const active=document.activeElement;
        (wide.matches ? tools : get('.cart-heading')).append(...documents);
        if(documents.includes(active))active.focus({preventScroll:true});
    }
    on(wide,'change',placeDocuments);
    placeDocuments();
    if(loadSaleGuides){
        keyboardActions=[saleGuideAction(root,{loadSaleGuides,t,signal:life.signal}),
            ...(Array.isArray(keyboardActions)?keyboardActions:[])];
    }
    const keyboard=mountKeyboard(root,{on,wide,bindings,claimsKey,t,search,customer,money,locale,registerName,billActions,
        browsePending:()=>submitSearch('browse'),
        showProducts(){
            if(catalogueDeferred && !search.value.trim())showCatalogue();
            else showPhotos();
        },
        status,review,editCount,lineDiscount:!!editLine,canPrint:!!receipt||!!savedPreview,previewOnly:!!savedPreview,contributions:keyboardActions,signal:life.signal,
        missedScan:()=>barcode?.unresolved(),
        revealSearch(){
            cancelPendingSelection();
            if(compact.matches)showCart(false);
        },
        finish(print){
            if(!keyboard.active() || !quote || pending || scanning || cameraOpen || review.disabled ||
                get('dialog[open]') || quote.fromQuotation || unfinishedSearch())return;
            openReview(true,print,quote);
        }
    });
    const displayButton=get('#open-customer-display');
    const display=connectDisplay({button:displayButton,root,signal:life.signal,check:displayCheck,t,locale,shop,registerName,
        read(){
            if(quote){
                const basket=customerBasket(quote,{money,number,discountText,t});
                basket.latest=[...cart.values()].findIndex(line=>line.row?.hasAttribute('data-recent'));
                return basket;
            }
            return {kind:cart.size?'pending':'empty'};
        }
    });
    on(get('.layout-choice'),'change',scheduleDiscountView);
    refreshBasketDetails=mountBasketFinder(root,{on,t,locale,number,cart,showCart,compact,revealLine,loadBasketFields,
        signal:life.signal,lineTotal(i){
            const value=quote?.pricing.items[i]?.total;
            return Number.isFinite(value)?money(value):'';
        }});
    const shortcuts = mountShortcuts(root, bindings, on, showCart, compact, t,keyboard);
    // A page can finish loading just before the scanner sends its first
    // character. Let configured shortcuts run first and leave Space/Enter
    // on the tile for deliberate keyboard activation.
    on(root,'keydown',event=>{
        const target=event.target;
        if(target===search || event.defaultPrevented || event.isComposing || event.repeat ||
            event.ctrlKey || event.altKey || event.metaKey || event.key.length!==1 || event.key===' ' ||
            (!grid.contains(target) && !pages.contains(target) && target.id!=='products') ||
            search.disabled || search.readOnly || get('dialog[open]'))return;
        search.focus({preventScroll:true});
        if(document.activeElement!==search)return;
        event.preventDefault();
        search.value=event.key;
        search.dispatchEvent(new Event('input',{bubbles:true}));
    });
    shelf();
    update();
    ready();
    function focusDisplay(){
        if(displayButton.hidden || location.hash!=='#customer-display' || get('dialog[open]'))return;
        const menu=displayButton.closest('details');
        if(compact.matches)showCart(true);
        if(menu)menu.open=true;
        displayButton.focus();
    }
    on(window,'hashchange',focusDisplay);
    focusDisplay();
    return () => {
        if (stockForm?.dialog.open || quick?.dialog.open || quote?.fromQuotation || refund?.dialog.open || receipt?.pending || receipt?.dialog.open || receipt?.searching || balance?.dialog.open || deferred || customerEntry?.open || scanning || pending || picker.open || get('#unit-picker').open || get('#weigh').open || get('#ask-quantity')?.open || cart.size || customer.value || discount.value) return false;
        life.abort();
        clearTimeout(discountTimer);
        sellerMount.replaceChildren();
        clearTimeout(searchTimer);
        root.replaceChildren();
        root.classList.remove('modern-sale','show-cart');
        return true;
    };
}
