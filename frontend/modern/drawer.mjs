// Hardware configuration and the durable per-sale claim belong to the host.
// A hardware failure must never make a recorded payment retryable.
export function mountDrawer(root,{on,t,authorizeDrawer,bridge}) {
    if(!bridge)return;
    const header=root.querySelector('header');
    const warning=document.createElement('div');
    warning.hidden=true;
    warning.className='drawer-warning';
    warning.setAttribute('role','alert');
    const message=document.createElement('bdi');
    const dismiss=document.createElement('button');
    dismiss.textContent=t('lang_setup_dismiss','Dismiss');
    warning.append(message,dismiss);
    header.append(warning);
    on(dismiss,'click',()=>{warning.hidden=true;root.querySelector('#product-query').focus();});
    function problem(number){
        if(!root.contains(warning))return;
        message.textContent=t('lang_check','Check')+' · '+t('lang_desktop_cash_drawer','Cash drawer')+
            (number?' · #'+number:'');
        warning.hidden=false;
    }
    if(authorizeDrawer && bridge.loadConfig && bridge.manual){
        const button=document.createElement('button');
        button.id='open-drawer';
        button.hidden=true;
        button.title=t('lang_open_cash_drawer','Open cash drawer');
        button.setAttribute('aria-label',button.title);
        button.innerHTML='<svg aria-hidden="true" viewBox="0 0 24 24" width="22" height="22" stroke="currentColor" stroke-width="1.8" fill="none" stroke-linejoin="round"><path d="M3 13l2-9h14l2 9v7H3zM3 13h18M9 8h6M10 16.5h4"/></svg>';
        header.insertBefore(button,header.querySelector('#open-guide'));
        let version=0,revoked=false;
        async function refresh(){
            const request=++version;
            try {
                const config=await bridge.loadConfig();
                if(request!==version)return;
                const target=config.method==='serial'?config.port:config.printerName;
                button.hidden=revoked || config.manualOpen===false || !String(target || '').trim();
            } catch { if(request===version)button.hidden=true; }
        }
        on(window,'focus',refresh);
        refresh();
        on(button,'click',async()=>{
            if(button.disabled || button.hidden)return;
            button.disabled=true;
            try {
                if(!await authorizeDrawer()){
                    revoked=button.hidden=true;
                    return problem();
                }
                if(!root.contains(button))return;
                const result=await bridge.manual();
                if(!result?.success || result.skipped)problem();
            } catch { problem(); }
            finally { button.disabled=false; }
        });
    }
    return {
        async afterSale(saved){
            if(!saved?._id || saved.duplicate || !bridge.afterSale ||
                saved.drawerSale!==String(saved._id))return;
            try {
                const result=await bridge.afterSale(String(saved._id));
                if(!result?.success)problem(saved.sale_number);
            } catch { problem(saved.sale_number); }
        }
    };
}
