// Signed text only. The host renders the dialog and owns all input and focus.
export function saleGuideAction(root,{loadSaleGuides,t,signal}){
    const label=t('lang_help','Help')+' · '+t('lang_extensions','Extensions');
    let visible;
    function node(tag,text){
        const element=document.createElement(tag);
        element.textContent=text;
        return element;
    }
    return {
        target:'sale.actions.v1',id:'sale-guides',label,
        watch(update){
            visible=update;
            // Discover in the background. Never wait for optional guides on a scan.
            Promise.resolve().then(()=>loadSaleGuides(true)).then(update).catch(()=>{});
        },
        async invoke(){
            if(signal.aborted || root.querySelector('dialog[open]'))return;
            const dialog=document.createElement('dialog');
            dialog.id='sale-extension-guides';
            const title=node('h2',label);
            title.id='sale-extension-guides-title';
            dialog.setAttribute('aria-labelledby',title.id);
            const close=node('button',t('lang_close','Close'));
            close.type='button';
            close.autofocus=true;
            const heading=document.createElement('div');
            heading.append(title,close);
            const status=node('p',t('lang_loading_2','Loading...'));
            status.setAttribute('role','status');
            const content=document.createElement('section');
            dialog.append(heading,status,content);
            root.append(dialog);
            close.addEventListener('click',()=>dialog.close());
            dialog.addEventListener('close',()=>dialog.remove(),{once:true});
            dialog.showModal();
            try{
                const rows=await loadSaleGuides();
                if(signal.aborted || !dialog.open)return;
                if(!rows.length){
                    status.textContent=t('lang_unavailable','Unavailable');
                    visible(false);
                    return;
                }
                for(const {id,displayName,title,steps,language} of rows){
                    const article=document.createElement('article');
                    article.lang=language;
                    const source=node('bdi',displayName || id);
                    source.title=id;
                    source.dir='auto';
                    const name=node('h3',title);
                    name.dir='auto';
                    const list=document.createElement('ol');
                    for(const step of steps){
                        // Keep list markers aligned even when a step starts with a SKU.
                        const line=document.createElement('li');
                        line.append(node('bdi',step));
                        list.append(line);
                    }
                    article.append(source,name,list);
                    content.append(article);
                }
                status.hidden=true;
            }catch{
                if(!signal.aborted && dialog.open)status.textContent=t('lang_action_failed','Action unavailable. Try again.');
            }
        }
    };
}
