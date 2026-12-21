// Share the till's credential, branch, device and CSRF handling.
export function checkout(client, session) {
    const branch = String(session.branch);
    const user = String(session.user);
    const register=session.register?.id;
    const attachShift=data=>register ? {...data,register_id:register} : data;
    function verifyScope() {
        if(register && client.local.get('cash_register_id')!==register)
            throw Error('Register changed. Resume your original shift before continuing.');
        if (client.local.get('branch_id_set') !== branch || client.local.get('userid') !== user) {
            throw Error('The cashier or branch changed. Reopen the sale.');
        }
    }
    function request(method, url, data, key) {
        verifyScope();
        return new Promise((resolve, reject) => {
            const quietStatuses=[400, 402, 403, 404, 409, 422, 424, 428, 500];
            // Preview failures have inline retry feedback, cleared on success.
            if (url===session.previewRoute && (data?.coupon_code || data?.charges?.length)) quietStatuses.push(503);
            client[method]({
                url, data: method === 'post' ? JSON.stringify(data) : data,
                idempotencyKey: key, timeout: 20000, quietStatuses
            }, response => {
                if (response?.type === 'error' || response?.status === false)
                    reject(Error(response.message || 'Unable to complete the request.'));
                else resolve(response);
            }, xhr => {
                const error = Error(xhr.responseJSON?.message || 'Unable to reach the shop.');
                error.status = xhr.status;
                error.response = xhr.responseJSON;
                error.uncertain = !xhr.status || xhr.status >= 500 || xhr.status === 408;
                reject(error);
            });
        });
    }
    // Snapshot only the selected number. The sale service checks it against
    // the current customer and branch again before preparing a document.
    function buyer(id,name,phone) {
        return session.automaticReceipt===true && typeof phone==='string' && phone.trim()
            ? {id,name,receiptPhone:phone.trim()} : {id,name};
    }
    function delivery(kind,canEmail){
        return {
            async createLink(id,paperRevision,pdf_base64){
                const result=await request('post','sales/modern/'+kind+'-link',
                    attachShift({id,paperRevision,pdf_base64}));
                verifyScope();
                if(result?.type!=='success' || !result.data?.url || new URL(result.data.url).protocol!=='https:')throw Error();
                return result.data;
            },
            ...(canEmail ? {
                async email(id,paperRevision,to,pdf_base64){
                    const result=await request('post','sales/modern/'+kind+'-email',
                        attachShift({id,paperRevision,to,pdf_base64}));
                    verifyScope();
                    if(result?.type!=='success' || result.data?.to!==to)throw Error();
                    return result.data;
                }
            } : {})
        };
    }
    function cartDocument(invoice){
        return {
            storageKey: (invoice?'posnic.invoice.':'posnic.quotation.')+JSON.stringify([branch,user,register || '']),
            async submit(identity,draft) {
                const response=await request('post',invoice?'sales/modern/invoice-draft':'sales/modern/quotation',
                    attachShift({...draft,key:identity.key,revision:identity.revision,checkOnly:!draft}));
                verifyScope();
                if(typeof response?.number!=='string'||!response.number)
                    throw Object.assign(Error('Missing document number.'),{uncertain:true});
                if(invoice){
                    if(!/^[0-9a-f]{24}$/.test(response.id))throw Object.assign(Error(),{uncertain:true});
                    return {number:response.number,id:response.id};
                }
                return response.number;
            }
        };
    }
    const balances = new Map();
    let generation = 0;
    async function customerMatches(query){
        const response=await request('get','customers/getCustomersAjaxList',{query,limit:12});
        verifyScope();
        return response.suggestions.map(({id,name,phone})=>({id,name,phone}));
    }
    async function items(query, type, offset) {
        const version = ++generation;
        const page = type === 'tiles';
        const response = page ? await request('get','items/onlineSalesItemsAjaxLists',
            {paginate:'true',tile_page:'true',limit:48,offset}) :
            await request('get', 'items/getOnlineItemsAjaxList',
            type === 'barcode' ? {query,type} : {query,type,limit:24});
        verifyScope();
        const rows = page ? response.data?.items : response.suggestions;
        if (!Array.isArray(rows)) throw Error('Unable to load products.');
        const products = rows.map(item => {
            const id = item.item_id;
            const count = Number(item.available_quantity);
            // A slow suggestion must not undo a newer barcode or sale balance.
            if (!balances.has(id) || balances.get(id).version < version) {
                const available = item.track_inventory && !item.negative_stock ?
                    (Number.isFinite(count) ? count : 0) : Infinity;
                balances.set(id,{version,available});
            }
            return {
                id, name:item.item_name, price:Number(item.selling_price), image:session.image(item.image),
                family:item.variant_group_id, parent:item.variant_parent_name,
                variant:item.variant_value, axis:item.variant_axis,
                weighed:item.item_weight_machine_based === true, baseUnit:item.unit || 'qty', units:item.selling_units || [],
                sku:String(item.itemid || item.item_code || ''), barcode:item.barcode_id,
                supplier:item.supplier_name, category:item.category_name, locations:item.stock_locations,
                fields:item.sales_search_display_fields,
                get available() { return balances.get(id).available; }
            };
        });
        if (!page) return products;
        const next = response.data.next_offset;
        return {products,offset,next:Number.isInteger(next) && next>offset ? next : null};
    }
    async function commit(payload,pricedLines,approval) {
        verifyScope();
        if(payload.exchangeReturn!==undefined || payload.exchangeReview!==undefined)
            throw Error('An exchange review cannot be submitted as a sale.');
        const entry=session.journal.save(attachShift(payload));
        if (entry.state !== 'pending') throw Error('Check the previous sale in Classic.');
        try {
            // Keep manager authorization in memory, outside the persistent journal.
            const body = approval ? {...entry.payload, approval_token:approval} : entry.payload;
            const route=body.settle_balance?'sales/modern/balance-settle':body.settle_hold?'sales/modern/hold-settle':body.hold_request===true?'sales/hold':'sales';
            const result = await request('post', route, body, body.idempotencyKey);
            session.journal.confirm(entry, result);
            // Held quantities were reserved when the cart was parked.
            if(body.settle_hold || body.settle_balance)return result.data;
            for (const [index,line] of entry.payload.items.entries()) {
                const stock = balances.get(line.item_id);
                if (stock) {
                    stock.version = ++generation;
                    const sold = pricedLines[index]?.baseQuantity ?? line.item_quantity;
                    stock.available = Math.round((stock.available - sold) * 1e9) / 1e9;
                }
            }
            return result.data;
        } catch (error) {
            // A transport failure must leave the same ID pending. Release the
            // controls only after the journal has persisted a matching refusal.
            let refused = false;
            const result=error.response?.data;
            const stock=result?.code==='stock_shortage';
            // A refusal on retry cannot rule out an earlier, still-running attempt.
            const shortage=stock && payload.modern_stock_review && error.status===400 &&
                result.request_id===entry.id && result.submission_outcome==='attempt_refused' &&
                Array.isArray(result.shortages) && result.shortages.length &&
                result.shortages.every(row=>row && Number.isFinite(row.available) && row.available>=0 &&
                    entry.payload.items.some(line=>line.item_id===row.item_id) && balances.has(row.item_id));
            if (!error.uncertain && (!stock || shortage)) {
                try { refused = session.journal.reject(entry, error.response); }
                catch { /* Storage or scope changed. Keep the original attempt locked. */ }
            }
            if (refused && shortage) {
                error.stockRefused=true;
                for (const {item_id,available} of result.shortages)
                    balances.set(item_id,{version:++generation,available});
            }
            error.uncertain = !refused;
            throw error;
        }
    }
    return {
        ...(register ? {
            async resumeRegister(){
                const response=await request('post','sales/modern/register-resume',attachShift({}));
                verifyScope();
                if(String(response?.data)!==register)throw Error('Check the original shift in Cash Register.');
            }
        } : {}),
        ...(session.canOpenDrawer ? {
            async authorizeDrawer(){
                const scope=await request('get','sales/modern/context',attachShift({}));
                verifyScope();
                return scope.canOpenDrawer===true && scope.user===user && scope.branch===branch &&
                    (scope.register?.id || '')===(register || '');
            }
        } : {}),
        ...(session.canDesignReceipt ? {
            async previewReceiptQr(text){
                const result=await request('post','setting/receiptDesignQr',{text,contentLength:text.length});
                verifyScope();
                return result.data.src;
            },
            async receiptDesign(changes){
                const result=await request(changes?'post':'get','sales/modern/receipt-design',attachShift(changes||{}));
                verifyScope();
                return result;
            }
        } : {}),
        ...(session.canPreviewReceipt ? {
            receiptShare:{
                async templates() {
                    const result=await request('get','whatsapp/getTemplates',{});
                    verifyScope();
                    return result.data.filter(item=>item.is_active!==false);
                },
                async render(id,template) {
                    const result=await request('post','whatsapp/getSalesReceiptTemplate',{sale_id:id,template_id:template});
                    verifyScope();
                    return result.data.message;
                },
                async send(id,review) {
                    const result=await request('post','sales/modern/share/'+encodeURIComponent(id),attachShift(review));
                    verifyScope();
                    if(result.type!=='success')throw Error('Unconfirmed');
                    return result.data.queued;
                }
            },
            ...(session.canCheckDrawer && register ? {
                async lockedReceipt(){
                    const result=await request('get','sales/modern/locked-receipt',attachShift({}));
                    verifyScope();
                    return result;
                }
            } : {}),
            async correctPayment(id,input){
                const result=await request('post','sales/modern/payment-correction/'+encodeURIComponent(id),attachShift(input));
                verifyScope();
                return result;
            },
            async correctBill(save,input){
                const result=await request('post','sales/modern/retail-'+(save?'confirm':'review'),attachShift(input));
                verifyScope();
                return result;
            },
            async browseReceipts({number,customer,day,sort,page}) {
                const result=await request('get','sales',{branch,receipt_picker:'true',include_summary:'true',
                    page,limit:10,sort,sales_id:number,customer_name:customer,business_day:day});
                verifyScope();
                const data=result?.data;
                if(!data?.receiptZone || !Array.isArray(data.list) || data.current_page!==page ||
                    !Number.isInteger(data.total) || !Number.isInteger(data.total_pages))throw Error();
                return data;
            },
            async findReceipt(number) {
                const result=await request('post','sales/modern/receipt-lookup',attachShift({number}));
                verifyScope();
                return result;
            },
            async readReceipt(id) {
                const result=await request('get','sales/modern/receipt/'+encodeURIComponent(id),attachShift({}));
                verifyScope();
                return result;
            }
        } : {}),
        ...(session.canReviewReturn ? {
            refundClient: {
                ...(session.canExchange && register ? {
                    pendingExchange:session.pendingExchange,
                    replacements: query => items(query,'normal'),
                    async approveDiscount(method,value){
                        const card=method==='card';
                        const reply=await request('post',card?'authorizations/verify-card':'authorizations/verify-pin',{
                            action:'discount_apply',sale_id:null,[card?'card_uid':'pin']:value
                        });
                        verifyScope();
                        if(!reply.data?.approval_token)throw Error('Approval unavailable.');
                        return reply.data.approval_token;
                    },
                    async exchange(payload,credentials,checkOnly=false){
                        verifyScope();
                        const entry=session.journal.save(attachShift(payload));
                        if(entry.state!=='pending')throw Error('Check the previous exchange.');
                        try{
                            const route=checkOnly==='return-only'?'sales/modern/exchange-return-only':
                                checkOnly==='points'?'sales/modern/exchange-points':
                                checkOnly==='links'?'sales/modern/exchange-links':
                                checkOnly?'sales/modern/exchange-status':'sales/modern/exchange-confirm';
                            const result=await request('post',route,{...entry.payload,...credentials},entry.id);
                            verifyScope();
                            const data=result?.data;
                            if(!data?.sale_number||!session.journal.matchesExchange(payload,data))
                                throw Error('Check the exchange receipts.');
                            session.journal.confirm(entry,result);
                            return data;
                        }catch(error){
                            const refused=error.response?.data?.submission_outcome==='not_saved';
                            let released=false;
                            if(refused){
                                try{released=session.journal.reject(entry,error.response);}catch{}
                            }
                            error.uncertain=!released;
                            throw error;
                        }
                    }
                } : {}),
                async previewExchange({id,revision,lines,method,cash,replacementCash,useWallet},draft){
                    const response=await request('post',session.previewRoute,
                        attachShift({...draft,exchangeReturn:{id,revision,lines,method,cash,replacementCash,useWallet}}));
                    verifyScope();
                    const result=response?.exchangeReview;
                    const allocating=method==='Cash, Card' && replacementCash===undefined && result?.needsPayment===true;
                    if((!allocating&&!result?.revision) || result.id!==id || result.price!==response.header?.salesTotalForDoc)
                        throw Error('Check the original receipt and replacement.');
                    return response;
                },
                async review(input) {
                    const response=await request('post','sales/modern/return-review',attachShift(input));
                    verifyScope();
                    return response;
                },
                async finishPoints(input) {
                    const response=await request('post','sales/modern/return-points',attachShift(input));
                    verifyScope();
                    if(response?.completed!==true)throw Error('Unconfirmed');
                },
                async record(input) {
                    const response=await request('post','sales/modern/return-record',attachShift(input));
                    verifyScope();
                    if (response.type!=='success' || !response.data?.return_id) throw Error('Unconfirmed');
                    return response.data;
                },
                async authorize(id,method,value) {
                    const card=method==='card';
                    const result=await request('post',card?'authorizations/verify-card':'authorizations/verify-pin',{
                        action:'refund',sale_id:id,[card?'card_uid':'pin']:value
                    });
                    verifyScope();
                    if(!result.data?.approval_token)throw Error('Approval unavailable.');
                    return result.data.approval_token;
                }
            }
        } : {}),
        ...(session.canCollect ? {
            async reviewBalance(number){
                const review=await request('post','sales/modern/balance-review',attachShift({sale_number:number}));
                verifyScope();
                return review;
            },
            settleBalance(review,key,allocation,amount=review.due){
                const revision=amount!==review.due ? review.partialRevision :
                    allocation ? review.manualRevision : review.revision;
                if(!revision)throw Error('Review this receipt again before collecting.');
                return commit({settle_balance:review.id,sale_number:review.number,
                    revision,
                    ...(allocation ? {multi_payment:allocation} : {}),
                    sales_total:amount,idempotencyKey:key},[]);
            }
        } : {}),
        ...(session.canResume ? {
            async reviewHold(id,revision,quantities){
                const value=await request('post','sales/modern/hold-review',attachShift({settle_hold:id,revision,quantities}));
                verifyScope();
                return value;
            },
            async cancelHold(review){
                const reply=await request('post','sales/modern/hold-cancel',attachShift({
                    id:review.id,revision:review.revision,confirmed:true
                }));
                verifyScope();
                if(reply?.id!==review.id || reply.cancelled!==true)throw Error('Check Parked.');
            },
            settleHold(review,key){
                return commit({settle_hold:review.id,revision:review.revision,items:review.items,
                    ...(review.pricing?{pricing:review.pricing,quantities:review.quantities}:{}),
                    sales_total:review.total,idempotencyKey:key},[]);
            }
        } : {}),
        ...(session.canInvoice ? {
            invoiceClient: {
                ...(session.canDraftInvoice ? cartDocument(true) : {}),
                buyers:session.invoiceBuyers === true,
                async refreshSale(id){
                    const result=await request('post','sales/modern/invoice-refresh',attachShift({id}));
                    verifyScope();
                    if(result?.refreshed!==true)throw Error();
                },
                ...delivery('invoice',session.canEmailInvoice===true && session.invoiceBuyers===true),
                currency:session.currency, shop:session.shop,
                ...(session.invoiceBuyers===true?{customerMatches}:{}),
                products:query=>items(query,'normal'),
                async edit(id,reviewedAt,fields) {
                    const result=await request('post','sales/modern/invoice-edit',attachShift({...fields,id,reviewedAt}));
                    verifyScope();
                    if(fields.confirm===null && result?.preview?.revision)return result.preview;
                    if(result?.saved!==true)throw Error();
                },
                async deleteDraft(id,reviewedAt) {
                    const result=await request('post','sales/modern/invoice-delete',attachShift({id,reviewedAt}));
                    verifyScope();
                    if(result?.deleted!==true)throw Error();
                },
                async cancelDraft(id,reviewedAt,reason) {
                    const result=await request('post','sales/modern/invoice-cancel',attachShift({id,reviewedAt,reason}));
                    verifyScope();
                    if(result?.cancelled!==true)throw Error();
                },
                async issue(id,review) {
                    const result=await request('post','sales/modern/invoice-issue',attachShift({id,...review}));
                    verifyScope();
                    if(result?.issued!==true)throw Error();
                    return result;
                },
                async record(id,payment) {
                    const result=await request('post','sales/modern/invoice-payment',attachShift({id,...payment}));
                    verifyScope();
                    if(!Number.isFinite(result?.received) || !Number.isFinite(result.remaining))throw Error();
                    return result;
                },
                async read(query) {
                    const response=await request('post','sales/modern/invoices',attachShift(query));
                    verifyScope();
                    return response;
                },
            },
        } : {}),
        ...(session.canQuote ? {
            quotationClient: {
                ...delivery('quotation',session.quoteBuyers===true),
                buyers:session.quoteBuyers === true, currency:session.currency, shop:session.shop,
                products:query=>items(query,'normal'),
                async edit(id,reviewedAt,details,section) {
                    const result=await request('post','sales/modern/quotation-edit',attachShift({id,reviewedAt,details,section}));
                    verifyScope();
                    if((section==='lines' || section==='pricing') && details.confirm===null && result?.preview?.revision)return result.preview;
                    if(result?.saved!==true)throw Error();
                },
                async deleteQuote(id,revision) {
                    const result=await request('post','sales/modern/quotation-delete',attachShift({id,revision}));
                    verifyScope();
                    if(result?.deleted!==true)throw Error();
                },
                async decide(id,revision,decision) {
                    const result=await request('post','sales/modern/quotation-decision',attachShift({id,revision,decision}));
                    verifyScope();
                    if(result?.saved!==true)throw Error();
                },
                async convert(id,revision) {
                    const response=await request('post','sales/modern/quotation-invoice',attachShift({id,revision}));
                    verifyScope();
                    if(!response?.data?.invoice_id)throw Object.assign(Error(),{uncertain:true});
                    return response.data.invoice_id;
                },
                async read(query) {
                    const response=await request('post','sales/modern/quotations',attachShift(query));
                    verifyScope();
                    return response;
                },
                ...cartDocument(false)
            }
        } : {}),
        ...(session.canHold ? {
            async reviewClear(){
                const result=await request('get','sales/modern/parked-review',attachShift({}));
                verifyScope();
                if(result?.branch!==branch || !Number.isSafeInteger(result.count) || result.count<0 ||
                    !/^[a-f0-9]{64}$/.test(result.revision))throw Error('Review unavailable. Refresh the list.');
                return result;
            },
            async clearParked(revision){
                if(!/^[a-f0-9]{64}$/.test(revision))throw Error('Review the parked list again.');
                const result=await request('post','sales/parked/clear',{confirmed:true,revision});
                verifyScope();
                const count=result?.data?.cleared;
                if(!Number.isSafeInteger(count)||count<0)throw Error('Check the parked list again.');
                return count;
            },
            async parked(){
                const reply=await request('get','sales/getLatestSales',{type:'hold'});
                verifyScope();
                if(reply.data===0) return [];
                const rows=JSON.parse(reply.data);
                if(!Array.isArray(rows)) throw Error('Unable to read parked sales.');
                return rows.filter(row=>row.sale_process==='Hold' && /^[a-f0-9]{24}$/i.test(row.sales_document_id));
            },
            hold(draft,total,key,pricedLines){
                return commit({...draft,items:draft.items.map(line=>({...line,item_status:'Hold'})),
                    sales_total:total,payment_mode:'',hold_request:true,idempotencyKey:key},pricedLines);
            }
        } : {}),
        loadTiles:offset=>items('', 'tiles', offset),
        products: query => items(query, 'normal'),
        lookup: code => items(code, 'barcode'),
        ...(Array.isArray(session.customerFields) ? {
            customerFields:session.customerFields,
            async createCustomer(data) {
                const result = await request('post','sales/modern/customer',attachShift(data));
                verifyScope();
                const saved = result.data;
                const id = saved?.customer_id || saved?.id || saved?._id;
                if (typeof id !== 'string' || !id || !saved.name)
                    throw Object.assign(Error('Customer confirmation unavailable.'),{uncertain:true});
                return buyer(id,saved.name,data.allow_shared_phone ? undefined : data.phone);
            }
        } : {}),
        async findCustomers(query) {
            return (await customerMatches(query)).map(({id,name,phone}) => buyer(id,name,phone));
        },
        async preview(draft) {
            return request('post', session.previewRoute, attachShift(draft));
        },
        async authorizeDiscount(method, value) {
            const card = method === 'card';
            const result = await request('post',card ? 'authorizations/verify-card' : 'authorizations/verify-pin',{
                action:'discount_apply', [card ? 'card_uid' : 'pin']:value, sale_id:null
            });
            verifyScope();
            if (!result.data?.approval_token) throw Error('Approval unavailable.');
            return result.data.approval_token;
        },
        async pay(draft, total, key, pricedLines = [], approval, merchandiseTotal = total, wallet, credit, allocation) {
            return commit({
                ...draft, ...(!draft.source_quote_id ? {modern_stock_review:true} : {}),
                sales_total: merchandiseTotal, payment_mode: 'Cash', multi_payment: { Cash: total },
                ...(wallet ? {
                    wallet_check:true, partial_check:true, partial_balance:total,
                    customer_current_balance:wallet.available, wallet_amount:wallet.amount,
                    payment_mode:wallet.remaining?'Cash':'Wallet',
                    multi_payment:wallet.remaining ? {Cash:wallet.remaining} : {}
                } : {}),
                ...(credit ? {
                    credit_due:credit.due, partial_check:true, partial_balance:credit.paid,
                    unpaid:credit.paid===0, payment_mode:credit.cash?'Cash':wallet?'Wallet':'',
                    multi_payment:credit.cash ? {Cash:credit.cash} : {}
                } : {}),
                ...(allocation ? {
                    modern_split:true, payment_mode:Object.keys(allocation).join(', '), multi_payment:allocation
                } : {}),
                idempotencyKey: key
            },pricedLines,approval);
        }
    };
}
