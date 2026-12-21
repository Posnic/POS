import {workspacePreference} from './layout.mjs';

// This is the adapter for the signed-in route host. Keep one navigation
// tree, one mounted form and one set of router and permission handlers.
export async function installWorkspace(client) {
    const host=document.querySelector('#containerbar');
    const menu=host?.querySelector('#dropdown-theme .dropdown-menu');
    if (!menu || client.workspaceLayout || !client.local.get('userid')) return;
    const sheet=document.createElement('link');
    sheet.rel='stylesheet';
    sheet.href=new URL('workspace.css',import.meta.url).href;
    await new Promise((resolve,reject)=>{
        sheet.onload=resolve;
        sheet.onerror=()=>{sheet.remove();reject(Error('Layout styles unavailable'));};
        document.head.append(sheet);
    });
    if (!host.isConnected || client.workspaceLayout) { sheet.remove(); return; }
    const life=new AbortController();
    const on=(el,event,fn)=>el.addEventListener(event,fn,{signal:life.signal});
    const t=(id,fallback)=>client.i18n.t(id,fallback);
    const theme=document.getElementById('themelink');
    const groups=[],labels=[];
    const allowed=()=>client.themeManager?.moduleEnabled()===true &&
        !!client.local.get('userid') && !!client.local.get('branch_id_set');
    function choice(){
        return workspacePreference(localStorage,{user:client.local.get('userid'),
            shop:client.local.get('branch_id_set'),device:client.requestDeviceId()});
    }
    function safe(){
        const sale=client.sales;
        return allowed() && !sale?.submissionInProgress && !sale?._loadingPaymentMethods &&
            !sale?._searchScanPending && !document.querySelector('.modal.show,dialog[open],.swal2-show,'+
                '#posnic-lock.is-open,#infobar-settings-sidebar-tender-details.sidebarview');
    }
    const brand=host.querySelector('#v-pills-tab>.logobar');
    function update(){
        if(brand) brand.dataset.workspaceBrand=host.querySelector('.vertical-menu-detail .logobar h1')?.textContent.trim()||'';
        let enabled=false;
        try { enabled=allowed() && choice().read().modern; } catch { /* unavailable storage */ }
        document.body.classList.toggle('posnic-workspace',enabled);
        for(const group of groups){
            group.hidden=!allowed();
            for(const button of group.querySelectorAll('button')){
                button.setAttribute('aria-pressed',String((button.value==='modern')===enabled));
            }
        }
        for(const {text,img,symbol,item,title} of labels){
            if(enabled) item.title=t(img.dataset.tTitle,img.alt);
            else if(title===null) item.removeAttribute('title');
            else item.title=title;
            symbol.hidden=!enabled;
            text.hidden=!enabled;
            text.textContent=t(img.dataset.tTitle,img.alt);
        }
    }
    function mountPicker(parent,before,id){
        const group=document.createElement('section');
        group.className='workspace-picker';
        group.id=id;
        group.setAttribute('role','group');
        group.setAttribute('aria-labelledby',id+'-title');
        const heading=document.createElement('strong');
        heading.id=id+'-title';
        heading.dataset.t='lang_layout';
        heading.textContent=t('lang_layout','Layout');
        group.append(heading);
        for(const name of ['Classic','Modern']){
            const button=document.createElement('button');
            button.type='button';
            button.value=name.toLowerCase();
            const preview=document.createElement('span');
            preview.className='workspace-sample';
            preview.setAttribute('aria-hidden','true');
            button.append(preview,name);
            on(button,'click',()=>{
                let saved=false;
                if(!safe()){
                    client.alert('warning',t('lang_layout_busy','Finish or clear this sale before switching layouts.'));
                    return;
                }
                try { saved=choice().choose(button.value,safe); } catch { /* private browsing */ }
                if(!saved){
                    client.alert('warning',t('lang_layout_storage','Unable to save the layout on this device.'));
                    return;
                }
                update();
                // Resize only. Changing a layout never re-enters the route,
                // restarts checkout or submits the current form.
                window.dispatchEvent(new Event('resize'));
                if(parent===menu) theme.focus({preventScroll:true});
            });
            group.append(button);
        }
        groups.push(group);
        parent.insertBefore(group,before);
    }
    mountPicker(menu,menu.firstChild,'workspace-layout');
    const settings=host.querySelector('#v-pills-theme .loader-view-theme');
    if(settings) mountPicker(settings,settings.firstChild,'settings-workspace-layout');
    const rail=host.querySelector('.leftbar .vertical-menu-icon');
    for(const item of rail.querySelectorAll('a[role=tab]')){
        const img=item.querySelector('img[data-t-title]');
        if(!img) continue;
        const text=document.createElement('span');
        text.className='workspace-module';
        text.setAttribute('aria-hidden','true');
        text.dataset.t=img.dataset.tTitle;
        const symbol=document.createElement('span');
        symbol.className='workspace-symbol';
        symbol.setAttribute('aria-hidden','true');
        symbol.style.maskImage='url("'+img.src+'")';
        labels.push({text,img,symbol,item,title:item.getAttribute('title')});
        item.append(symbol,text);
    }
    on(rail,'click',event=>{
        if(document.body.classList.contains('posnic-workspace') &&
            matchMedia('(min-width:768px)').matches && event.target.closest('a[role=tab]'))
            document.body.classList.remove('toggle-menu');
    });
    function dispose(){
        life.abort();
        groups.forEach(group=>group.remove());
        if(brand) delete brand.dataset.workspaceBrand;
        labels.forEach(({text,symbol,item,title})=>{
            text.remove();
            symbol.remove();
            if(title===null) item.removeAttribute('title');
            else item.title=title;
        });
        sheet.remove();
        document.body.classList.remove('posnic-workspace');
        delete client.workspaceLayout;
    }
    client.workspaceLayout={
        available:allowed,
        focus(){
            if(!allowed()) return;
            if(theme.getAttribute('aria-expanded')!=='true') theme.click();
            groups[0].querySelector('[aria-pressed=true]').focus();
        },
        dispose
    };
    on(window,'hashchange',update);
    on(window,'storage',event=>{
        if(['userid','branch_id_set','general_settings',null].includes(event.key)) update();
    });
    on(window,'pagehide',event=>{if(!event.persisted)dispose();});
    on(window,'pageshow',update);
    update();
}
