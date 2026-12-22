import { language, direction, checkoutText } from './language.mjs';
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
    if(journal.pending().length)throw Error('Check the pending order in Classic before selling.');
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
                reject(error);
            });
        });
    }
    const session=await new Promise((resolve,reject)=>client.get({
        url:'sales/keyboard-preview',data:{register_id},quietStatuses:[403,404,409]
    },resolve,xhr=>reject(Error(xhr.responseJSON?.message||'Sign in with sandbox sales access.'))));
    function check(){
        if(owner().branch!==session.branch || owner().user!==session.user ||
            (session.registerId && local.get('cash_register_id')!==session.registerId))
            throw Error('Your session changed. Reopen the till.');
    }
    check();
    const shift=session.registerId?{register_id:session.registerId}:{};
    const root=document.querySelector('main');
    const bindings=window.createTillKeys(['F2','F3','F4','Alt+C','Alt+Y','Alt+5','Alt+8','F6','F9'],local);
    const preference='posnic.sale.layout.v1.'+bindings.profile();
    if(!local.get(preference))localStorage.setItem(preference,'keyboard');
    mountSale(root,{
        ...session,shop:session.shop+' · Sandbox · Walk-in cash',locale,t,
        loadDenominations:()=>new Promise((resolve,reject)=>client.get({url:'setting/getDenomAll'},
            response=>resolve((response.data||[]).map(row=>row.denom_value)),reject)),
        customers:[],bindings,classic:()=>location.assign('dashboard.html#/sales/new'),
        lookup:async code=>session.catalog.filter(item=>item.sku===code||item.barcodes.includes(code)),
        preview(draft){
            check();
            return post('sales/keyboard-preview',{...draft,...shift});
        },
        async pay(draft,total,key){
            check();
            const entry=journal.save({...draft,...shift,sales_total:total,payment_mode:'Cash',
                multi_payment:{Cash:total},idempotencyKey:key});
            if(entry.state!=='pending')throw Error('Review your previous sale in Classic.');
            try{
                const result=await post('sales',entry.payload,key);
                journal.confirm(entry,result);
                return result.data;
            }catch(error){
                error.uncertain=true;
                if(error.response && journal.reject(entry,error.response))error.uncertain=false;
                throw error;
            }
        }
    });
}
start(window.PosnicPro).catch(error=>{
    document.querySelector('#notice').textContent=error.message;
});
