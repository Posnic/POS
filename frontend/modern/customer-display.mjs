// Display-only window. The till owns every amount and every change of state.
const main=document.querySelector('main'),foot=document.querySelector('footer');
const key=location.hash.slice(1);
const brand=document.title;
let labels=[],timer,expiry,channel,seen=Date.now(),online=false;
function element(tag,text,cls){
    const el=document.createElement(tag);
    if(text!=null)el.textContent=text;
    if(cls)el.className=cls;
    return el;
}
function notice(text,detail){
    const box=element('div',null,'notice');
    box.append(element('h1',text));
    if(detail)box.append(element('p',detail));
    main.replaceChildren(box);
    foot.replaceChildren();
}
function disconnected(){
    clearInterval(timer);
    clearTimeout(expiry);
    channel?.close();
    online=false;
    document.title=brand;
    document.querySelector('header strong').textContent=brand;
    document.querySelector('header span').textContent='';
    notice(labels[9]||'Display disconnected',labels[10]||'Please check the total with your cashier.');
}
function row(values,cls){
    const el=element('div',null,'row '+cls);
    for(const value of values)el.append(element('bdi',value));
    main.append(el);
    return el;
}
function render(data){
    if(data.kind==='stop')return disconnected();
    if(data.kind==='theme'){
        for(const [name,value] of Object.entries(data.theme)){
            if(value)document.documentElement.style.setProperty('--theme-'+name,value);
        }
        return;
    }
    if(data.kind==='hello'){
        labels=data.labels;
        document.documentElement.lang=data.locale;
        document.documentElement.dir=data.dir;
        document.title=data.shop||brand;
        document.querySelector('header strong').textContent=data.shop||brand;
        document.querySelector('header span').textContent=data.registerName||'';
        online=true;
        return;
    }
    if(!online||data.kind==='alive')return;
    clearTimeout(expiry);
    if(data.kind==='saved'){
        const wait=data.until-Date.now();
        if(wait<=0)return notice(labels[6]);
        notice(labels[8]);
        expiry=setTimeout(()=>notice(labels[6]),wait);
    }else if(data.kind==='basket'){
        const header=element('div',null,'counts');
        header.append(element('h1',labels[0]),element('span',labels[11]+' · '+
            new Intl.NumberFormat(document.documentElement.lang).format(data.lines.length)));
        main.replaceChildren(header);
        row(labels.slice(1,5),'labels');
        for(const [i,line] of data.lines.entries()){
            const recent=i===data.latest;
            const el=row([line.name,line.qty,line.each,line.amount],recent?'recent':'');
            if(line.each)el.children[2].prepend(element('small',labels[3]+' '));
            const detail=[line.details,recent?labels[12]:''].filter(Boolean).join(' · ');
            if(detail)el.firstChild.append(element('small',detail));
        }
        for(const [label,value] of data.facts){
            const fact=element('div',label,'sub');
            fact.append(element('bdi',value));
            main.append(fact);
        }
    }else return notice(data.kind==='empty'?labels[6]:labels[7]);
    foot.replaceChildren(element('span',labels[data.kind==='saved'?13:5]),element('b',data.total));
    // Measure after the total has taken its space. A repeated scan can update
    // an earlier row without moving it to the end of the customer's basket.
    if(data.kind==='basket'){
        const recent=main.querySelector('.recent');
        const end=main.scrollHeight-main.clientHeight;
        let target=end;
        if(recent && end>0){
            const row=recent.getBoundingClientRect();
            const top=main.scrollTop+row.top-main.getBoundingClientRect().top;
            if(top<end)target=Math.max(0,top-Math.max(0,(main.clientHeight-row.height)/2));
        }
        main.scrollTop=target;
    }
}
if(/^[0-9a-f-]{36}$/.test(key)&&window.BroadcastChannel){
    channel=new BroadcastChannel('posnic-display-v1-'+key);
    channel.onmessage=({data})=>{
        seen=Date.now();
        try{render(data);}catch{disconnected();}
    };
    channel.postMessage('ready');
    function tick(){
        if(Date.now()-seen>6500)return disconnected();
        if(online)channel.postMessage('present');
    }
    timer=setInterval(tick,1500);
    document.addEventListener('visibilitychange',tick);
    window.addEventListener('pagehide',()=>{
        if(online)channel.postMessage('close');
        disconnected();
    },{once:true});
}else disconnected();
