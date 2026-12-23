import { language, direction, checkoutText } from './language.mjs';
import { savedPreview } from './sandbox-receipt.mjs';
import { mountSale } from './new-sale.mjs';

async function start(client) {
    const local=client.local;
    const locale=language(local,navigator.language);
    document.documentElement.lang=locale;
    document.documentElement.dir=direction(locale);
    const t=await checkoutText(locale,local,location.origin+'/');
    for(const label of document.querySelectorAll('lang,[data-t]')){
        label.textContent=t(label.dataset.t||label.className,label.textContent);
    }
    const owner=()=>({server:location.origin+'/',branch:local.get('branch_id_set'),user:local.get('userid')});
    const journal=window.PosnicOrderJournal.create(localStorage,owner);
    if(!owner().user || !owner().branch)throw Error('Sign in to the sandbox first.');
    if(new URLSearchParams(location.search).get('settings')==='denominations'){
        const root=document.querySelector('main');
        document.title=t('lang_settings','Settings');
        try{
            const {mountDenominations}=await import('./denominations.mjs');
            return await mountDenominations(root,{client,t,locale,owner});
        }catch(error){
            // The shared client reports HTTP failures as XMLHttpRequest objects.
            // Keep the denied page generic and never retry a write after a timeout.
            const denied=error?.status===403;
            const message=document.createElement('p');
            message.setAttribute('role','alert');
            message.textContent=denied?t('lang_you_do_not_have_permission_for_that','You do not have permission for that.'):
                t('lang_could_not_load_try_again','Could not load - try again.');
            const back=document.createElement('a');
            back.href='dashboard.html#/dashboard';
            back.textContent=t('lang_open_dashboard','Open dashboard');
            root.replaceChildren(message,back);
            root.classList.add('settings-recovery');
            if(denied)back.focus();
            else{
                const retry=document.createElement('button');
                retry.type='button';
                retry.textContent=t('lang_desktop_retry','Try again');
                retry.onclick=()=>location.reload();
                message.after(retry);
                retry.focus();
            }
            return;
        }
    }
    const pending=journal.pending();
    if(pending.length){
        // Keep the original request in the shared journal. The existing review
        // in Classic handles reauthorization and retry, never this link.
        const main=document.querySelector('main');
        const notice=main.querySelector('#notice');
        const review=main.querySelector('[data-sale-entry],a[href="dashboard.html#/sales/new"]');
        review.setAttribute('data-sale-entry','');
        const target=new URL(review.href);
        target.searchParams.set('reviewPending','1');
        review.href=target.href;
        main.replaceChildren(notice,review,main.querySelector('a[href="login.html"]'));
        main.classList.add('sale-recovery');
        const title=document.createElement('h1');
        const label=t('lang_pending_submissions','Pending submissions');
        title.textContent=label+' ('+new Intl.NumberFormat(locale).format(pending.length)+')';
        notice.before(title);
        notice.textContent=t('lang_review_pending_submissions','These orders may already be saved. Retry checks the original request without creating another order.');
        review.textContent=t('lang_view','View')+' · '+label;
        review.setAttribute('aria-describedby',notice.id);
        review.focus();
        return;
    }
    // Startup blocks on any pending order. A retry cannot prove that an
    // earlier attempt with a lost response failed to save.
    let pendingKey;
    const register_id=local.get('cash_register_id') || '';
    function post(url,data,key){
        return new Promise((resolve,reject)=>{
            client.post({url,data:JSON.stringify(data),idempotencyKey:key,timeout:20000,
                quietStatuses:[400,403,404,409,422,500]},result=>{
                if(result?.type==='error'||result?.status===false)reject(Error(result.message));
                else resolve(result);
            },xhr=>{
                const error=Error(xhr.responseJSON?.message||'Check your connection and sandbox access.');
                error.response=xhr.responseJSON;
                if(xhr.status===400)error.refusedAttempt=xhr.getResponseHeader?.('X-Posnic-Stock-Rejected');
                error.uncertain=!xhr.status || xhr.status===408 || xhr.status>=500;
                reject(error);
            });
        });
    }
    const catalogue=data=>new Promise((resolve,reject)=>client.get({
        url:'sales/keyboard-preview',data:{register_id,paged:'true',...data},timeout:15000,quietStatuses:[403,404,409]
    },resolve,xhr=>reject(Error(xhr.responseJSON?.message||'Sign in with sandbox sales access.'))));
    const session=await catalogue({});
    async function fetchPage(data){
        check();
        const result=await catalogue(data);
        check();
        if(result.branch!==session.branch || result.user!==session.user ||
            result.registerId!==session.registerId || result.currency!==session.currency ||
            result.digits!==session.digits || !Array.isArray(result.catalog))
            throw Error('Your session changed. Reopen the till.');
        return result;
    }
    function check(){
        if(owner().branch!==session.branch || owner().user!==session.user ||
            (session.registerId && local.get('cash_register_id')!==session.registerId))
            throw Error('Your session changed. Reopen the till.');
    }
    check();
    // Keep the Classic picker and its roster requests off tills without Sales Team.
    // A required seller must never be silently skipped if an asset is missing.
    let sellerClient=null;
    if(session.salesTeamEnabled===true){
        try {
            await import('../static/script/js/modules/js/salesperson.js');
            if(typeof window.salespersonPicker!=='function')throw Error();
        } catch {
            throw Error(t('lang_salesperson','Salesperson')+' · '+t('lang_could_not_load_try_again','Could not load - try again.'));
        }
        check();
        sellerClient=client;
    }
    const shift=session.registerId?{register_id:session.registerId}:{};
    const root=document.querySelector('main');
    const bindings=window.createTillKeys(['F2','F3','F4','Alt+C','Alt+Y','Alt+5','Alt+8','F6','F9'],local);
    const preference='posnic.sale.layout.v1.'+bindings.profile();
    if(!local.get(preference))localStorage.setItem(preference,'keyboard');
    mountSale(root,{
        ...session,sellerClient,branchCountry:local.get('country_setting'),shop:/\bsandbox\b/i.test(session.shop)?session.shop:session.shop+' · Sandbox',locale,t,
        savedPreview:session.canPreview?savedPreview:undefined,
        allowDeferred:false,
        ...(session.canFind?{
            async findCustomers(query){
                check();
                const response=await new Promise((resolve,reject)=>client.get({
                    url:'customers/getCustomersAjaxList',data:{query,limit:12},timeout:15000
                },resolve,()=>reject(Error(t('lang_desktop_retry','Try again')))));
                check();
                return response.suggestions.map(({id,name,phone})=>({id,name,phone}));
            }
        }:{}),
        ...(session.canCreate?{
            customerFields:session.customerFields ?? ['phone','email','address'],
            async createCustomer(data,fields){
                check();
                const result=await post('customers',{...data,checkout_form:{branch:session.branch,fields}});
                const id=result?.data?._id || result?.data?.id;
                if(!id || !result.data?.name || owner().branch!==session.branch || owner().user!==session.user)
                    throw Object.assign(Error('Check the customer list before trying again.'),{uncertain:true});
                return {id,name:result.data.name};
            }
        }:{}),
        async loadDenominations(){
            check();
            const result=await new Promise((resolve,reject)=>client.get({
                url:'setting/getDenomAll',timeout:10000
            },resolve,reject));
            check();
            if(!Array.isArray(result.data))throw Error('Missing denomination list');
            return result.data.length ? result.data.map(row=>row.denom_value)
                : client.currencyDenominations(session.currencySymbol);
        },
        customers:[],bindings,classic:()=>location.assign('dashboard.html#/sales/new'),
        // Search fields and exact numeric matching apply even when every tile fits.
        async products(query){
            const result=await fetchPage({kind:'search',query});
            return {items:result.catalog,truncated:result.truncated};
        },
        ...(session.next!=null ? {
            firstPage:{products:session.catalog,offset:0,next:session.next},
            async loadTiles(offset){
                const page=await fetchPage({offset});
                return {products:page.catalog,offset:page.offset,previous:page.previous,next:page.next};
            },
        } : {}),
        // A label can be reassigned or shared after this till opens.
        lookup:async query=>(await fetchPage({kind:'barcode',query})).catalog,
        preview(draft){
            check();
            return post('sales/keyboard-preview',{...draft,...shift});
        },
        async pay(draft,total,key,lines,approval,merchandise,wallet,credit,allocation){
            check();
            if(wallet || credit || approval)throw Error('Use Classic for this payment.');
            const payments=allocation || {Cash:total};
            const entry=journal.save({...draft,...shift,sales_total:total,payment_mode:Object.keys(payments).join(', '),
                multi_payment:payments,idempotencyKey:key}, {currency:session.currency,digits:session.digits});
            if(entry.state!=='pending')throw Error('Review your previous sale in Classic.');
            const firstAttempt=pendingKey===undefined;
            pendingKey=key;
            try{
                const result=await post('sales',entry.payload,key);
                journal.confirm(entry,result);
                pendingKey=undefined;
                return result.data;
            }catch(error){
                error.uncertain=true;
                const rows=error.response?.data;
                if(firstAttempt && key && error.refusedAttempt===key && error.response?.type==='error' &&
                    Array.isArray(rows) && rows.length && rows.every(row=>typeof row?.item_id==='string' &&
                        Number.isFinite(row.item_quantity) && draft.items.some(item=>item.item_id===row.item_id))){
                    error.response={...error.response,data:{submission_outcome:'not_saved',request_id:key,shortages:rows}};
                    error.stockRefused=true;
                }
                if(error.response && journal.reject(entry,error.response)){
                    error.uncertain=false;
                    pendingKey=undefined;
                }
                throw error;
            }
        }
    });
}
start(window.PosnicPro).catch(error=>{
    document.querySelector('#notice').textContent=error.message;
});
