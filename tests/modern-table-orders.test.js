'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {JSDOM}=require('jsdom');

async function setup(ctx){
    const {tableOrders}=await import('../frontend/modern/table-orders.mjs');
    const dom=new JSDOM('<main><header><a href="/">Floor</a></header></main>',{url:'https://till.invalid/'});
    const doc=dom.window.document;
    const original={document:global.document,window:global.window};
    global.document=doc;
    global.window=dom.window;
    ctx.after(()=>{
        for(const [key,value] of Object.entries(original)){
            if(value===undefined)delete global[key];
            else global[key]=value;
        }
        dom.window.close();
    });
    let branch='a';
    const query=selector=>doc.querySelector(selector);
    const primary=query('a');
    const key=key=>doc.activeElement.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
    const pending=[];
    const client={get(options,done,fail){
        pending.push({offset:options.data.start,term:options.data.term,fail,done,ticket:options.data.ticket,
            send(rows,more=false,exact=[],preview){done({branch:'a',user:'u',more,
                rows:rows.map(id=>({id,table:id,order:'S-'+id,exact:exact.includes(id),preview}))});}});
    }};
    tableOrders(query('main'),primary,client,()=>({branch,user:'u'}),(_,label)=>label);
    const next=async()=>{
        for(let i=0;i<100 && !pending.length;i++)await new Promise(resolve=>setTimeout(resolve,5));
        assert.ok(pending.length,'lookup expected');
        return pending.shift();
    };
    return {doc,primary,key,query,next,change(){branch='b';dom.window.dispatchEvent(new dom.window.Event('storage'));}};
}

test('a settled final page returns to active tables and late lookups respect focus',async ctx=>{
    const {next,query,doc,key,primary}=await setup(ctx);
    (await next()).send(['1','2','3','4','5','6'],true);
    query('input').focus();
    key('PageDown');
    const second=await next();
    assert.equal(second.offset,6);
    second.send([]);
    const first=await next();
    assert.equal(first.offset,0);
    primary.focus();
    first.send(['1']);
    assert.equal(doc.activeElement,primary);
    assert.equal(query('nav a').textContent,'Table 1Order S-1');
    assert.equal(query('footer').hidden,true);
});

test('composition clears stale links and old replies cannot refill another branch',async ctx=>{
    const {next,query,doc,change}=await setup(ctx);
    const stale=await next();
    const input=query('input');
    input.value='庭';
    input.dispatchEvent(new doc.defaultView.InputEvent('input',{isComposing:true}));
    stale.send(['stale']);
    assert.equal(query('nav a'),null);
    input.dispatchEvent(new doc.defaultView.Event('compositionend'));
    const current=await next();
    assert.equal(current.term,'庭');
    change();
    current.send(['private']);
    await new Promise(resolve=>setTimeout(resolve,10));
    assert.equal(query('nav a'),null);
    assert.equal(query('[role=status]').textContent,'Unavailable');
});

test('Back rechecks the saved page, restores by ticket ID and consumes only its own history key',async ctx=>{
    const {doc,next,query,key}=await setup(ctx);
    const win=doc.defaultView;
    win.history.replaceState({other:'preserve'},'');
    (await next()).send(['1','2','3','4','5','6'],true);
    query('input').focus();
    key('PageDown');
    (await next()).send(['7','8']);
    const selected=query('nav a:last-child');
    selected.addEventListener('click',e=>e.preventDefault(),{once:true});
    selected.click();
    assert.equal(win.history.state.posnicTableReturn.ticket,'8');
    win.dispatchEvent(new win.PageTransitionEvent('pageshow',{persisted:true}));
    assert.equal(query('nav a'),null);
    const fresh=await next();
    assert.equal(fresh.offset,6);
    fresh.send(['8','7']);
    assert.equal(doc.activeElement.hash,'#/kot_v2/8');
    assert.deepEqual(win.history.state,{other:'preserve'});
});

test('a closed table never transfers selection to its replacement or another branch',async ctx=>{
    const {doc,next,query}=await setup(ctx);
    const win=doc.defaultView;
    (await next()).send(['old']);
    const restore=async branch=>{
        win.history.replaceState({posnicTableReturn:{user:'u',branch,term:'patio',start:6,ticket:'old'}},'');
        win.dispatchEvent(new win.PageTransitionEvent('pageshow',{persisted:true}));
        return next();
    };
    (await restore('a')).send([]);
    const first=await next();
    assert.equal(first.offset,0);
    first.send(['replacement']);
    assert.equal(doc.activeElement,query('.table-orders div button'));
    const changed=await restore('elsewhere');
    assert.equal(changed.term,'');
    assert.equal(changed.offset,0);
    changed.send(['different']);
    assert.equal(query('nav a:focus'),null);
});

test('fast Enter waits for this search and never opens an ambiguous table',async ctx=>{
    const {doc,next,query,key,primary}=await setup(ctx);
    const input=query('input');
    const opened=[];
    query('nav').addEventListener('click',e=>{e.preventDefault();opened.push(e.target.hash);});
    (await next()).send(['12','1']);
    input.focus();
    key('Enter');
    assert.equal(doc.activeElement,query('nav a'));
    const type=value=>{
        input.focus();
        input.value=value;
        input.dispatchEvent(new doc.defaultView.Event('input'));
    };
    type('1');
    key('Enter');
    (await next()).send(['1','12'],true,['1']);
    assert.deepEqual(opened,['#/kot_v2/1']);
    type('Patio');
    key('Enter');
    (await next()).send(['a','b'],false,['a','b']);
    assert.equal(doc.activeElement,query('nav a'));
    type('3');
    key('Enter');
    const stale=await next();
    type('34');
    stale.send(['3']);
    (await next()).send(['34']);
    type('5');
    key('Enter');
    primary.focus();
    input.focus();
    (await next()).send(['5']);
    assert.deepEqual(opened,['#/kot_v2/1']);
    key('Enter');
    assert.deepEqual(opened,['#/kot_v2/1','#/kot_v2/5']);
});

test('pages with dishes offer expansion, Space keeps the ticket and Escape keeps the filter',async ctx=>{
    const {doc,next,key,query}=await setup(ctx);
    const toggle=query('header button');
    (await next()).send(['A'],false,[],{dishes:[{name:'Tea',quantity:1}]});
    assert.equal(toggle.hidden,false);
    assert.equal(query('nav button'),null);
    const input=query('input');
    input.value='Patio';
    input.oninput({});
    (await next()).send(['Patio'],false,[],{dishes:['Tea','Bread','<i>Toast</i>'].map(name=>({name,quantity:1})),more:true});
    assert.equal(toggle.hidden,false);
    const link=query('nav a');
    link.focus();
    assert.equal(key(' '),false);
    assert.equal(toggle.getAttribute('aria-expanded'),'true');
    assert.equal(doc.activeElement,link);
    assert.equal(link.querySelector('i'),null);
    assert.ok(link.textContent.includes('Bread …'));
    assert.equal(query('nav button').textContent,'All items');
    key('Escape');
    assert.equal(toggle.getAttribute('aria-expanded'),'false');
    assert.equal(input.value,'Patio');
    toggle.click();
    query('.table-orders div button').click();
    assert.equal(toggle.hidden,true);
    assert.equal(toggle.getAttribute('aria-expanded'),'false');
    assert.equal(query('nav a'),null);
});

test('directional review reads only the chosen bill and allows opening it after confirmation',async ctx=>{
    const {doc,next,query,key}=await setup(ctx);
    const proto=doc.defaultView.HTMLDialogElement.prototype;
    proto.showModal=function(){this.open=true;this.querySelector('button').focus();};
    proto.close=function(){this.open=false;this.dispatchEvent(new doc.defaultView.Event('close'));};
    (await next()).send(['A','B'],false,[],{dishes:[{name:'Tea',quantity:1}]});
    const link=query('nav a:last-child');
    const opened=[];
    link.addEventListener('click',event=>{event.preventDefault();opened.push(link.hash);});
    for (const rtl of [false,true]){
        doc.documentElement.dir=rtl?'rtl':'ltr';
        link.focus();
        const arrow=rtl?'ArrowLeft':'ArrowRight';
        key(rtl?'ArrowRight':'ArrowLeft');
        assert.equal(query('dialog'),null);
        assert.equal(key(arrow),false);
        const request=await next();
        assert.equal(request.ticket,'B');
        assert.ok(query('dialog footer button').disabled);
        request.done({branch:'a',user:'u',ticket:'B',table:'B',order:'S-B',dishes:[{name:'Tea',quantity:1}]});
        assert.equal(doc.activeElement,query('dialog ol'));
        assert.equal(query('dialog footer button').disabled,false);
        if(!rtl){
            query('dialog header button').click();
            assert.equal(doc.activeElement,link);
            assert.deepEqual(opened,[]);
        } else {
            key('Enter');
            key('Enter');
            assert.deepEqual(opened,[]);
            assert.equal(query('dialog footer button').disabled,true);
            const check=await next();
            assert.equal(check.ticket,'B');
            check.done({branch:'a',user:'u',ticket:'B',table:'B',order:'S-B',dishes:[{name:'Tea',quantity:1}]});
            assert.deepEqual(opened,['#/kot_v2/B']);
        }
    }
});

test('review checks changed quantities, a moved table, and dismissal during verification',async ctx=>{
    const {doc,next,query,key}=await setup(ctx);
    const proto=doc.defaultView.HTMLDialogElement.prototype;
    proto.showModal=function(){this.open=true;this.querySelector('button').focus();};
    proto.close=function(){this.open=false;this.dispatchEvent(new doc.defaultView.Event('close'));};
    const reply={branch:'a',user:'u',ticket:'A',table:'A',order:'S-A',dishes:[{name:'Tea',quantity:1}]};
    (await next()).send(['A'],false,[],{dishes:reply.dishes});
    let opened=0;
    const link=query('nav a');
    link.addEventListener('click',event=>{
        if(!event.defaultPrevented)opened++;
        event.preventDefault();
    });
    link.focus();
    key('ArrowRight');
    (await next()).done(reply);
    key('Enter');
    assert.equal(opened,0);
    (await next()).fail({status:503});
    assert.equal(query('dialog li'),null);
    assert.ok(query('dialog footer button').disabled);
    query('dialog > button').click();
    (await next()).done(reply);
    assert.equal(opened,0,'retry only restores review, never an earlier request to open');
    key('Enter');
    const changed={...reply,dishes:[{name:'Tea',quantity:2}]};
    (await next()).done(changed);
    assert.equal(doc.activeElement,query('dialog ol'));
    assert.match(query('dialog li').textContent,/2 ×/);
    assert.match(query('nav a small').textContent,/2 × Tea/);
    assert.match(query('dialog [role=status]').textContent,/changed/);
    key('Enter');
    const late=await next();
    query('dialog header button').click();
    late.done(changed);
    assert.equal(doc.activeElement,link);
    assert.equal(opened,0);
    key('ArrowRight');
    (await next()).done(changed);
    query('dialog footer button').click();
    (await next()).done({...changed,table:'Z'});
    assert.equal(query('dialog li'),null);
    assert.ok(query('dialog footer button').disabled);
    assert.equal(query('dialog > button').hidden,true);
    query('dialog header button').click();
    assert.equal(opened,0);
    assert.equal(query('nav a'),null);
    assert.equal((await next()).offset,0);
    const stale=new doc.defaultView.MouseEvent('click',{bubbles:true,cancelable:true});
    link.dispatchEvent(stale);
    assert.equal(opened,0,'detached links no longer open the stale order');
});

test('long order retries keep the same ticket and ignore closed or cross-branch replies',async ctx=>{
    const {doc,next,query,change}=await setup(ctx);
    const proto=doc.defaultView.HTMLDialogElement.prototype;
    proto.showModal=function(){this.open=true;this.querySelector('button').focus();};
    proto.close=function(){this.open=false;this.dispatchEvent(new doc.defaultView.Event('close'));};
    (await next()).send(['A'],false,[],{dishes:[{name:'Tea',quantity:1}],more:true});
    query('header button').click();
    const all=query('nav button');
    all.click();
    const old=await next();
    assert.equal(old.ticket,'A');
    query('dialog button').click();
    assert.equal(doc.activeElement,all);
    all.click();
    const reply={branch:'a',user:'u',ticket:'A',table:'A',order:'S-A',dishes:[{name:'Tea',quantity:1}]};
    old.done(reply);
    assert.equal(query('dialog li'),null);
    (await next()).done({...reply,ticket:'other'});
    assert.equal(query('dialog li'),null);
    assert.equal(query('dialog [role=status]').textContent,'Unavailable');
    const retry=query('dialog > button');
    retry.click();
    (await next()).fail({status:503});
    assert.equal(retry.hidden,false);
    retry.click();
    const ok=await next();
    assert.equal(ok.ticket,'A');
    ok.done(reply);
    assert.equal(query('dialog li bdi:last-child').textContent,'Tea');
    query('dialog button').click();
    all.click();
    (await next()).fail({status:404});
    assert.equal(query('dialog > button').hidden,true);
    query('dialog button').click();
    assert.equal(query('nav a'),null);
    (await next()).send(['B'],false,[],{dishes:[{name:'Water',quantity:1}],more:true});
    query('header button').click();
    query('nav button').click();
    const late=await next();
    change();
    late.done({...reply,ticket:'B',table:'B',order:'S-B'});
    assert.equal(query('dialog'),null);
    assert.equal(query('nav a'),null);
});

test('a dish and quantity stay together in RTL and a stored name stays plain text',async ctx=>{
    const {doc,next,query}=await setup(ctx);
    doc.documentElement.dir='rtl';
    (await next()).send(['A'],false,[],{dishes:[
        {name:'قهوة',quantity:2},{name:'<b>Tea</b>',quantity:1.25}
    ],more:true});
    const summary=query('nav a small');
    assert.equal(summary.children.length,2);
    assert.equal(summary.firstElementChild.dir,'ltr');
    assert.equal(summary.firstElementChild.textContent,'2 × قهوة');
    assert.equal(summary.lastElementChild.textContent,'1.25 × <b>Tea</b>');
    assert.equal(summary.querySelector('b'),null);
    assert.ok(summary.textContent.endsWith(' …'));
    assert.equal(query('nav a').hash,'#/kot_v2/A');
});

test('Items exposes an on-demand review for short tickets without opening the floor',async ctx=>{
    const {doc,next,key,query}=await setup(ctx);
    const proto=doc.defaultView.HTMLDialogElement.prototype;
    proto.showModal=function(){this.open=true;this.querySelector('button').focus();};
    proto.close=function(){this.open=false;this.dispatchEvent(new doc.defaultView.Event('close'));};
    const dishes=[{name:'Tea',quantity:1}];
    (await next()).send(['A','B'],false,[],{dishes});
    assert.equal(query('nav button'),null);
    const link=query('nav a:last-child');
    let opened=0;
    link.onclick=e=>{e.preventDefault();opened++;};
    query('header button').click();
    const view=link.nextElementSibling;
    assert.equal(view.getAttribute('aria-haspopup'),'dialog');
    assert.match(view.getAttribute('aria-label'),/S-B/);
    view.focus();
    view.click();
    const req=await next();
    assert.equal(req.ticket,'B');
    req.done({branch:'a',user:'u',ticket:'B',table:'B',order:'S-B',dishes});
    assert.equal(query('dialog li').textContent,'1 ×Tea');
    query('dialog header button').click();
    assert.equal(doc.activeElement,view);
    key('Escape');
    assert.equal(doc.activeElement,link);
    assert.equal(query('nav button'),null);
    assert.equal(opened,0);
    query('header button').click();
    assert.equal(doc.querySelectorAll('nav button').length,2);
    query('.table-orders div button').click();
    (await next()).send(['C']);
    view.click();
    assert.equal(query('dialog'),null);
    assert.equal(query('header button').hidden,true);
});

test('a live bill growing past the inline limit or shrinking keeps the right action and focus',async ctx=>{
    const {doc,next,query,key}=await setup(ctx);
    const proto=doc.defaultView.HTMLDialogElement.prototype;
    proto.showModal=function(){this.open=true;this.querySelector('button').focus();};
    proto.close=function(){this.open=false;this.dispatchEvent(new doc.defaultView.Event('close'));};
    const dishes=Array.from({length:13},(_,i)=>({name:'Dish '+(i+1),quantity:1}));
    const snapshot=n=>({branch:'a',user:'u',ticket:'A',table:'A',order:'S-A',dishes:dishes.slice(0,n)});
    (await next()).send(['A'],false,[],{dishes:dishes.slice(0,1)});
    const link=query('nav a');
    link.focus();
    key('ArrowRight');
    (await next()).done(snapshot(12));
    assert.equal(query('nav button'),null);
    assert.equal(link.querySelectorAll('small > bdi,small span > bdi').length,12);
    key('Enter');
    (await next()).done(snapshot(13));
    assert.equal(doc.querySelectorAll('dialog li').length,13);
    assert.equal(link.querySelectorAll('small > bdi').length,2);
    assert.match(query('dialog [role=status]').textContent,/changed/);
    query('dialog header button').click();
    assert.equal(doc.activeElement,link);
    const all=query('nav button');
    assert.equal(all.textContent,'All items');
    all.click();
    (await next()).done(snapshot(1));
    query('dialog header button').click();
    assert.equal(query('nav button'),null);
    assert.equal(doc.activeElement,link);
    assert.equal(link.querySelector('small').textContent,'1 × Dish 1');
    key(' ');
    assert.equal(query('nav button'),all);
    assert.equal(all.textContent,'View');
    all.click();
    (await next()).done(snapshot(13));
    query('dialog header button').click();
    assert.equal(doc.activeElement,all);
    key('Escape');
    assert.equal(doc.querySelectorAll('nav button').length,1);
    assert.equal(query('nav button'),all);
});

test('the current review key follows direction changes without moving focus or fetching the ticket',async ctx=>{
    const {doc,next,query}=await setup(ctx);
    (await next()).send(['A'],false,[],{dishes:[{name:'Tea',quantity:1}]});
    const link=query('nav a');
    link.focus();
    for(const [dir,key,arrow] of [['rtl','ArrowLeft','←'],['ltr','ArrowRight','→']]){
        doc.documentElement.dir=dir;
        await Promise.resolve();
        assert.equal(doc.activeElement,link);
        assert.equal(link.getAttribute('aria-keyshortcuts'),key);
        assert.equal(link.title,'All items '+arrow);
        assert.equal(query('.table-orders header kbd').textContent,link.title);
        assert.equal(query('dialog'),null);
    }
});
