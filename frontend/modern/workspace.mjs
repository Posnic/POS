import {mountBasket} from './design/basket.mjs';
import {mountRail} from './design/rail.mjs';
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
    const groups=[];
    const rail=host.querySelector('.leftbar .vertical-menu-icon');
    const tabs=rail?.querySelector('[role=tablist]');
    const desktop=matchMedia('(min-width:768px)');
    const wide=matchMedia('(min-width:960px)');
    let modules, detachBasket;
    function syncBasket(till){
        if(!till){
            detachBasket?.();
            detachBasket=undefined;
            return;
        }
        if(detachBasket)return;
        const sale=document.querySelector('#sales_new');
        const viewport=sale?.querySelector('#sales_table > .table-responsive');
        const header=viewport?.querySelector('thead');
        const rows=viewport?.querySelector('tbody');
        const summary=sale?.querySelector('#paymentdisplay');
        if(!header || !rows || !summary)return;
        detachBasket=mountBasket({viewport,header,rows,summary,
            changes:sale.querySelectorAll('.sale-header,#sales_coupon_row,#instance-view'),
            highlighted:row=>row.classList.contains('table-highlight-row')});
    }
    function syncRailLayout(){
        const till=!!modules && /^#\/sales\/new(?:$|\?)/.test(location.hash) &&
            desktop.matches && document.body.classList.contains('toggle-menu');
        tabs.classList.toggle('ws-rail-till',till);
        document.body.classList.toggle('ws-till',till);
        syncBasket(till && wide.matches);
    }
    const watch=new MutationObserver(syncRailLayout);
    function updateRail(enabled){
        if(!tabs) return;
        if(enabled && !modules){
            const entries=[];
            for(const control of tabs.querySelectorAll('a[role=tab]')){
                const image=control.querySelector('img[data-t-title]');
                if(!image || !control.id) continue;
                entries.push({control,icon:image.src,key:image.dataset.tTitle,
                    label:()=>t(image.dataset.tTitle,image.alt)});
            }
            modules=mountRail(tabs,entries);
            watch.observe(document.body,{attributes:true,attributeFilter:['class']});
        } else if(enabled) modules.refresh();
        else {
            watch.disconnect();
            modules?.dispose();
            modules=undefined;
        }
        syncRailLayout();
    }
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
    const invite=document.createElement('div');
    invite.id='workspace-invitation';
    invite.hidden=true;
    for(const [value,key,label] of [['modern','lang_try_new_layout','Try the new look'],
        ['later','lang_layout_later','Maybe later']]){
        const action=document.createElement('button');
        action.type='button';
        action.value=value;
        action.dataset.t=key;
        action.textContent=t(key,label);
        on(action,'click',()=>{
            if(!allowed() || invite.hidden) return;
            // A preference may have changed in another window since the invitation appeared.
            try {
                if(!choice().read().offer) return update();
            } catch { return; }
            if(!select(value)) return;
            const scan=document.getElementById('sales_new_item_name');
            const next=scan?.offsetWidth ? scan : theme;
            next?.focus({preventScroll:true});
        });
        invite.append(action);
    }
    function update(){
        if(brand) brand.dataset.workspaceBrand=host.querySelector('.vertical-menu-detail .logobar h1')?.textContent.trim()||'';
        let enabled=false;
        let offer=false;
        try {
            if(allowed()) ({modern:enabled,offer}=choice().read());
        } catch { /* unavailable storage */ }
        const destination=/^#\/sales\/new(?:$|\?)/.test(location.hash)
            ? document.getElementById('sale-header-actions')
            : document.querySelector('#dashboard .breadcrumbbar');
        invite.hidden=!offer || !destination;
        if(!invite.hidden && invite.parentElement!==destination) destination.prepend(invite);
        document.body.classList.toggle('posnic-workspace',enabled);
        for(const group of groups){
            group.hidden=!allowed();
            for(const button of group.querySelectorAll('button')){
                button.setAttribute('aria-pressed',String((button.value==='modern')===enabled));
            }
        }
        updateRail(enabled);
    }
    function select(value){
        const canChange=value==='later' ? allowed : safe;
        if(!canChange()){
            client.alert('warning',t('lang_layout_busy','Finish or clear this sale before switching layouts.'));
            return false;
        }
        let saved=false;
        try { saved=choice().choose(value,canChange); } catch { /* private browsing */ }
        if(!saved){
            client.alert('warning',t('lang_layout_storage','Unable to save the layout on this device.'));
            return false;
        }
        update();
        // Never re-enter the route, restart checkout or submit the current form.
        if(value!=='later') window.dispatchEvent(new Event('resize'));
        return true;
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
                if(select(button.value) && parent===menu) theme.focus({preventScroll:true});
            });
            group.append(button);
        }
        groups.push(group);
        parent.insertBefore(group,before);
    }
    mountPicker(menu,menu.firstChild,'workspace-layout');
    const settings=host.querySelector('#v-pills-theme .loader-view-theme');
    if(settings) mountPicker(settings,settings.firstChild,'settings-workspace-layout');
    on(desktop,'change',update);
    if(tabs)on(wide,'change',syncRailLayout);
    if(rail) on(rail,'click',event=>{
        if(document.body.classList.contains('posnic-workspace') &&
            matchMedia('(min-width:768px)').matches && event.target.closest('a[role=tab]'))
            document.body.classList.remove('toggle-menu');
    });
    function dispose(){
        life.abort();
        invite.remove();
        groups.forEach(group=>group.remove());
        if(brand) delete brand.dataset.workspaceBrand;
        updateRail(false);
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
    window.dispatchEvent(new Event('posnic-workspace-ready'));
}
