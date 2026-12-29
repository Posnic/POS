const assert = require('node:assert/strict');

module.exports = async function diningEntry(page,{db,origin,preparePage}) {
    assert.ok(['127.0.0.1','localhost'].includes(new URL(origin).hostname));
    assert.equal(new URL(page.url()).origin,origin);
    const branch = {branch_name:'Test Bakery'};
    const branches = db.collection('branches');
    const sale = origin+'/public/keyboard-sale.html';
    const writeOnly = process.argv.includes('--write-only');
    const restricted = process.argv.includes('--restricted');
    const desktop = await page.evaluate(()=>!!window.electronAPI);
    const snap = async name=>{
        if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/'+name+'.png'});
    };
    async function visit(flag,status){
        const result = await branches.updateOne(branch,{$set:{table_options:flag}});
        assert.equal(result.matchedCount,1);
        const res = page.waitForResponse(r=>r.request().method()==='GET' &&
            new URL(r.url()).pathname==='/sales/keyboard-preview' &&
            new URL(r.url()).searchParams.get('kind')!=='table-orders');
        await page.goto(sale,{waitUntil:'domcontentloaded'});
        const response=await res;
        assert.equal(response.status(),status);
        if(status!==200)await page.waitForSelector('.sale-recovery a:focus');
        return response;
    }
    if(restricted || writeOnly){
        await visit(true,restricted?403:409);
        const code=await page.evaluate(()=>new Promise(resolve=>{
            const client=window.PosnicPro;
            client.get({url:'sales/keyboard-preview',data:{kind:'table-orders',
                expectedUser:client.local.get('userid'),expectedBranch:client.local.get('branch_id_set')},
                quietStatuses:[403]},()=>resolve(200),xhr=>resolve(xhr.status));
        }));
        assert.equal(code,403);
        assert.equal(await page.$('.choose-seat'),null);
        const available=await page.evaluate(()=>new Promise(resolve=>{
            const client=window.PosnicPro;
            client.get({url:'sales/keyboard-preview',data:{kind:'available-tables',
                expectedUser:client.local.get('userid'),expectedBranch:client.local.get('branch_id_set')},
                quietStatuses:[403]},()=>resolve(200),xhr=>resolve(xhr.status));
        }));
        assert.equal(available,403);
    }
    if(restricted){
        await visit(true,403);
        assert.equal(await page.$('.restaurant-entry,#kb-save,a[href*="sales/new"],a[href*="kothistory"]'),null);
        console.log('STATE restricted role has no restaurant entry');
        return;
    }
    const first=await visit(true,409);
    const reason=await first.json();
    assert.equal(reason.code,'RESTAURANT_WORKSPACE');
    assert.equal(reason.canReadOrders,!writeOnly);
    if(writeOnly){
        assert.equal(await page.$('.restaurant-entry,#kb-save,a[href*="kot"],a[href*="sales/new"]'),null);
        assert.equal(await page.$eval('a:focus',a=>new URL(a.href).pathname),'/public/dashboard.html');
        console.log('STATE write-only role has no read links');
        return;
    }
    assert.equal(await page.$eval('a:focus',a=>a.getAttribute('href')),'dashboard.html#/kot_v2');
    assert.equal(await page.$('#kb-save,#find-return,a[href*="sales/new"]'),null);
    if(process.argv.includes('--share-review') || process.argv.includes('--guests-review') || process.argv.includes('--handover-review') || process.argv.includes('--merge-review') || process.argv.includes('--move-review') || process.argv.includes('--charge-review') || process.argv.includes('--note-review')){
        await reviewCharges(page,{db,origin,snap,preparePage,outlet:await branches.findOne(branch)});
        return;
    }
    if(process.argv.includes('--ticket-review')){
        await reviewLongTicket(page,{db,origin,snap,outlet:await branches.findOne(branch)});
        return;
    }
    const customerReview=process.argv.includes('--round-customer');
    if(customerReview || process.argv.includes('--round-language')){
        const saved=await page.evaluate(()=>{
            const key=['posnic.kot-v2.draft',location.origin,localStorage.getItem('branch_id_set'),localStorage.getItem('username')].join(':');
            if(localStorage.getItem(key))throw Error('Fresh fixture required');
            const draft={key:crypto.randomUUID(),saleId:null,table:'شرفة A-14',guests:3,dineType:'Dine-in',items:[
                {line_id:crypto.randomUUID(),product_id:'a'.repeat(24),name:'قهوة عربية · SKU-27',quantity:2,price:30}
            ]};
            localStorage.setItem('language_code','ar');
            localStorage.setItem(key,JSON.stringify(draft));
            return {key,draft};
        });
        await Promise.all([page.waitForNavigation({waitUntil:'domcontentloaded',timeout:90000}),page.keyboard.press('Enter')]);
        await page.waitForSelector('.kv2-draft-line',{visible:true,timeout:90000});
        await page.waitForFunction(()=>!window.PosnicPro.kot_v2.state.busy && window.PosnicPro.i18n.code()==='ar');
        if(customerReview){
            const outlet=await branches.findOne(branch);
            const customers=db.collection('customers');
            const scope={branch_id:outlet._id,license:outlet.license};
            const records=Array.from({length:16},(_,i)=>({...scope,status:'active',name:'Guest '+String(i).padStart(2,'0')+' ريم',phone:'555010'+String(i).padStart(2,'0')}));
            const inserted=await customers.insertMany(records);
            const count=await customers.countDocuments(scope);
            const button='#kot_v2 [data-action=customer]',picker='dialog.kv2-customer-dialog[open]';
            const find='#kv2-customer-search',result=picker+' .autocomplete-suggestion';
            const key=k=>page.keyboard.press(k);
            const open=async()=>{
                await page.focus(button);
                await key('Enter');
                await page.waitForSelector(find+':focus');
                await page.waitForFunction(sel=>document.querySelectorAll(sel).length===12,{},result);
            };
            await open();
            const first=await page.$$eval(result,rows=>rows.map(r=>r.textContent).join(' '));
            const index=records.findIndex(c=>!first.includes(c.phone));
            assert.ok(index>=0);
            await snap('customer-browse');
            await page.setViewport({width:390,height:844});
            await key('PageDown');
            await page.waitForFunction((sel,phone)=>Array.from(document.querySelectorAll(sel)).some(el=>el.textContent.includes(phone)),{},result,records[index].phone);
            assert.ok(await page.$(find+':focus'));
            await snap('customer-next');
            await page.click(picker+' [data-page="-1"]');
            await page.waitForFunction(sel=>document.querySelectorAll(sel).length===12,{},result);
            assert.ok(await page.$(find+':focus'));
            await page.keyboard.type(records[index].name.slice(2,8));
            await page.waitForFunction((sel,phone)=>document.querySelectorAll(sel).length===1 && document.querySelector(sel).textContent.includes(phone),{},result,records[index].phone);
            await key('ArrowDown');
            const contrast=await page.$eval(result+'.autocomplete-selected',row=>{
                const style=getComputedStyle(row);
                const luminance=color=>color.match(/[0-9]+/g).slice(0,3).map(n=>n/255)
                    .map(n=>n<=0.04045?n/12.92:((n+0.055)/1.055)**2.4)
                    .reduce((sum,n,i)=>sum+n*[0.2126,0.7152,0.0722][i],0);
                const a=luminance(style.color),b=luminance(style.backgroundColor);
                return (Math.max(a,b)+0.05)/(Math.min(a,b)+0.05);
            });
            await snap('customer-match');
            console.log('STATE shift selected customer contrast',contrast);
            assert.ok(contrast>=4.5);
            await key('Enter');
            await page.waitForSelector(picker+' [type=submit]:focus');
            assert.equal(await page.$eval(picker+' [data-selected-customer] bdi[dir=ltr]',el=>el.textContent),records[index].phone);
            await snap('customer-confirm');
            await key('Enter');
            await page.waitForSelector(button+':focus');
            const read=()=>page.evaluate(key=>JSON.parse(localStorage.getItem(key)),saved.key);
            assert.equal((await read()).customer.id,String(inserted.insertedIds[index]));
            await open();
            const choose=async mode=>{
                await page.focus(picker+' [data-customer-mode='+mode+']');
                await key('Enter');
            };
            await choose('new');
            await page.waitForSelector(picker+' [name=name]:focus');
            assert.deepEqual(await page.$$eval(picker+' [name]',nodes=>nodes.map(el=>el.value)),['','']);
            await page.keyboard.type('Sam');
            await choose('find');
            await page.waitForSelector(result,{visible:true});
            await choose('new');
            assert.equal(await page.$eval(picker+' [name=name]',el=>el.value),'Sam');
            await snap('customer-new');
            await key('Escape');
            await page.waitForSelector(picker,{hidden:true});
            assert.equal((await read()).customer.id,String(inserted.insertedIds[index]));
            await open();
            await choose('walkin');
            const walkinSubmit=picker+' [type=submit]';
            assert.equal(await page.$eval(walkinSubmit,el=>el.textContent),'متابعة كعميل عابر');
            await snap('customer-walkin');
            // Stress the same real dialog with translated button pairs.
            // Keep the Arabic session and its draft intact.
            const languages=require('../../../tests/tools/i18n-coverage').languages();
            const pairs=languages.map(code=>{
                const pack=require('../../../languages/'+code+'.json');
                return [code,pack.lang_use_walk_in_customer,pack.lang_cancel];
            });
            await page.setViewport({width:320,height:640});
            assert.ok(await page.$eval(picker,modal=>[...modal.querySelectorAll('[data-customer-mode]')].every(b=>
                b.scrollWidth<=b.clientWidth+1 && b.scrollHeight<=b.clientHeight+1 && b.getBoundingClientRect().height>=44
            )));
            const overflow=await page.$eval(picker,(modal,rows)=>{
                const footer=modal.querySelector('footer'),save=footer.querySelector('[type=submit]');
                const cancel=footer.querySelector('button:not([type=submit])');
                const original=[save.innerHTML,cancel.innerHTML],bad=[];
                try{
                    for(const [code,label,back] of rows){
                        save.textContent=label;
                        cancel.textContent=back||original[1];
                        const frame=modal.getBoundingClientRect();
                        if([save,cancel].some(b=>{
                            const box=b.getBoundingClientRect();
                            return box.left<frame.left || box.right>frame.right || b.scrollWidth>b.clientWidth+1 ||
                                box.height<24 || box.bottom>innerHeight;
                        }))bad.push(code);
                    }
                }finally{save.innerHTML=original[0];cancel.innerHTML=original[1];}
                return bad;
            },pairs);
            console.log('STATE shift walk-in action overflow',pairs.length,overflow.join(','));
            assert.deepEqual(overflow,[]);
            for(const locale of ['de','ta']){
                const [,label,back]=pairs.find(row=>row[0]===locale);
                const original=await page.$eval(picker,(modal,words)=>{
                    const btns=[modal.querySelector('footer [type=submit]'),modal.querySelector('footer button:not([type=submit])')];
                    const html=btns.map(b=>b.innerHTML);
                    btns.forEach((b,i)=>{b.textContent=words[i];b.style.fontSize='200%';});
                    return html;
                },[label,back]);
                await snap('customer-walkin-buttons-'+locale);
                const fits=await page.$eval(picker,(modal,html)=>{
                    const btns=[modal.querySelector('footer [type=submit]'),modal.querySelector('footer button:not([type=submit])')];
                    const frame=modal.getBoundingClientRect();
                    const visible=btns.every(b=>{
                        const box=b.getBoundingClientRect();
                        return box.left>=frame.left && box.right<=frame.right && box.bottom<=frame.bottom &&
                            box.top>=frame.top && b.scrollWidth<=b.clientWidth+1 && b.scrollHeight<=b.clientHeight+1;
                    });
                    btns.forEach((b,i)=>{b.innerHTML=html[i];b.style.removeProperty('font-size');});
                    return visible;
                },original);
                assert.ok(fits,locale+' enlarged action buttons');
            }
            await page.setViewport({width:390,height:844});
            await key('Enter');
            await page.waitForSelector(picker,{hidden:true});
            const final=await read();
            assert.deepEqual(final.items,saved.draft.items);
            assert.deepEqual(final.customer,{name:'',phone:''});
            assert.equal(await customers.countDocuments(scope),count);
            console.log('STATE shift Arabic customer browse, partial search, selection, draft, cancel and walk-in verified');
            // Move from our disposable draft to an existing, unpaid table ticket.
            await page.evaluate(key=>localStorage.removeItem(key),saved.key);
            await page.goto('about:blank');
            const sales=db.collection('sales'),now=new Date();
            const bill={...scope,sale_process:'KOT',payment_status:'Unpaid',dine_type:'Dine-in',
                table_number:'Patio 14',sales_id:'K-214',person_count:3,date:now,created_date:now,
                updated_date:now,sales_total:60,items:[{item_name:'Tea',item_quantity:2,item_price:30,line_id:'first'}]};
            const ticket=await sales.insertOne(bill);
            await page.setViewport({width:1366,height:768});
            await page.goto(origin+'/public/dashboard.html#/kot_v2/'+ticket.insertedId,{waitUntil:'domcontentloaded'});
            await page.waitForSelector(button,{visible:true,timeout:90000});
            await open();
            await key('PageDown');
            await page.waitForFunction((sel,phone)=>document.querySelector(sel)?.textContent.includes(phone),{},result,records[index].phone);
            await key('ArrowDown');
            await key('Enter');
            await page.waitForSelector(picker+' [type=submit]:focus');
            const posted=page.waitForResponse(res=>res.request().method()==='POST' && new URL(res.url()).pathname==='/sales/orderCustomer');
            await key('Enter');
            assert.equal((await posted).status(),200);
            await page.waitForSelector(picker,{hidden:true});
            const updated=await sales.findOne({...scope,_id:ticket.insertedId});
            assert.equal(String(updated.customer_id),String(inserted.insertedIds[index]));
            assert.equal(updated.customer_name,records[index].name);
            assert.deepEqual(updated.items,bill.items);
            assert.equal(updated.sales_total,bill.sales_total);
            assert.equal(updated.payment_status,'Unpaid');
            assert.equal(await customers.countDocuments(scope),count);
            await snap('customer-saved');
            await checkArabicTicket(page,snap);
            console.log('STATE shift second-page customer saved on unpaid ticket with amounts and items intact');
            return;
        }
        await page.focus('#kv2-search');
        await page.keyboard.type('co');
        await page.evaluate(({key,draft})=>{
            const newValue=JSON.stringify({...draft,guests:4});
            localStorage.setItem(key,newValue);
            window.dispatchEvent(new StorageEvent('storage',{key,newValue}));
        },saved);
        await page.waitForSelector('.kv2-round-conflict button',{visible:true});
        assert.ok(await page.$('#kv2-search:focus'));
        assert.equal(await page.$eval('#kv2-search',input=>input.value),'co');
        let steps=0;
        await page.keyboard.down('Shift');
        try{
            while(steps<8 && !await page.$('.kv2-round-conflict button:focus')){
                await page.keyboard.press('Tab');
                steps++;
            }
        }finally{await page.keyboard.up('Shift');}
        console.log('STATE shift reload steps',steps);
        assert.ok(steps>0 && steps<=3);
        assert.equal(await page.$eval('.kv2-editor>.kv2-customer strong',el=>el.textContent.trim()),'عميل عابر');
        assert.equal(await page.$eval('.kv2-editor>.kv2-customer button',el=>el.textContent.trim()),'اختر العميل');
        assert.match(await page.$eval('.kv2-heading small',el=>el.textContent),/آخر تحديث/);
        const views=[];
        for(const [width,height] of [[1366,768],[1024,768],[390,844],[320,568]]){
            await page.setViewport({width,height});
            await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
            await snap('arabic-'+width);
            const view=await page.evaluate(()=>{
                const notice=document.querySelector('.kv2-round-conflict');
                const reload=notice.querySelector('button');
                const box=reload.getBoundingClientRect();
                const footer=document.querySelector('.kv2-editor [data-action=send]').getBoundingClientRect();
                const clear=[...document.querySelectorAll('.kv2-editor>footer button')].every(button=>{
                    const b=button.getBoundingClientRect();
                    return [b.left+6,b.right-6].every(x=>button.contains(document.elementFromPoint(x,b.bottom-6)));
                });
                return {width:innerWidth,clear,dir:document.documentElement.dir,text:reload.textContent,focused:reload===document.activeElement,
                    fits:notice.scrollWidth<=notice.clientWidth+1 && box.left>=0 && box.right<=innerWidth && box.top>=0 && box.bottom<=innerHeight,
                    target:Math.round(box.height),sendBottom:Math.round(footer.bottom),height:innerHeight};
            });
            console.log('STATE shift Arabic',JSON.stringify(view));
            views.push(view);
        }
        assert.ok(views.every(v=>v.dir==='rtl' && v.text==='إعادة التحميل' && v.focused && v.fits && v.target>=44 && (v.width===320 || v.clear)));
        await page.evaluate(()=>document.querySelector('.kv2-editor>footer').scrollIntoView({block:'center'}));
        await snap('arabic-actions');
        const reachable=await page.evaluate(()=>{
            const footer=document.querySelector('.kv2-editor>footer');
            const editor=footer.closest('.kv2-editor');
            const buttons=[...footer.querySelectorAll('button')];
            const tile=editor.querySelector('.kv2-product');
            const menu=editor.querySelector('.kv2-menu');
            return buttons.length===2 && buttons[0].offsetTop===buttons[1].offsetTop &&
                menu.clientHeight>=tile.offsetHeight && buttons.every(button=>{
                const box=button.getBoundingClientRect();
                return box.height>=44 && box.left>=0 && box.right<=innerWidth &&
                    box.bottom<=innerHeight && box.bottom<=editor.getBoundingClientRect().bottom+1 &&
                    footer.contains(document.elementFromPoint(box.left+box.width/2,box.bottom-2));
            });
        });
        assert.ok(reachable,'Compact order actions must scroll clear of fixed overlays');
        await page.evaluate(()=>document.activeElement.scrollIntoView({block:'center'}));
        await Promise.all([page.waitForNavigation({waitUntil:'domcontentloaded',timeout:90000}),page.keyboard.press('Enter')]);
        await page.waitForFunction(()=>window.PosnicPro?.kot_v2?.state.draft?.guests===4,{timeout:90000});
        assert.equal(await db.collection('sales').countDocuments(),0);
        console.log('STATE shift Arabic reload restored guest count with zero sales');
        return;
    }
    const history='a[href="dashboard.html#/kothistory"]';
    assert.ok(await page.$(history));
    assert.ok(await page.evaluate(()=>{
        const [entry,history,home]=[...document.querySelectorAll('.restaurant-entry a')].map(a=>a.getBoundingClientRect());
        return Math.abs(history.width-home.width)<1 && Math.abs(history.top-home.top)<1 &&
            Math.abs(entry.top-home.top)<1 && entry.right<history.left && history.right<home.left;
    }));
    await page.waitForSelector('.table-orders [role=status]:not(:empty)');
    await page.waitForFunction(()=>document.querySelector('.table-orders [role=status]').textContent==='No active orders');
    await snap('dining');
    if(!desktop){
        await page.setViewport({width:320,height:568});
        await page.evaluate(()=>localStorage.setItem('language_code','ar'));
        await visit('true',409);
        assert.equal(await page.evaluate(()=>document.documentElement.dir),'rtl');
        assert.match(await page.$eval('.restaurant-entry',el=>el.textContent),/\p{Script=Arabic}/u);
        assert.ok(await page.evaluate(()=>document.body.scrollWidth<=innerWidth &&
            [...document.querySelectorAll('.restaurant-entry a')].every(a=>a.getBoundingClientRect().height>=44)));
        await snap('dining-narrow');
        await page.setViewport({width:1366,height:768});
        await page.evaluate(()=>localStorage.setItem('language_code','en'));
        await visit(1,409);
    }
    await visit(true,409);
    await Promise.all([page.waitForNavigation({waitUntil:'domcontentloaded'}),page.keyboard.press('Enter')]);
    try{
        await page.waitForSelector('#kot_v2 .kv2-floor-view',{visible:true,timeout:90000});
        await page.waitForFunction(()=>!window.PosnicPro.kot_v2.state.busy);
        assert.equal(await page.$('#kot_v2 .kv2-unavailable'),null);
        await page.keyboard.press('F2');
        await page.waitForSelector('dialog.kv2-seating-dialog[open]');
        await page.keyboard.press('Escape');
        await page.waitForSelector('dialog.kv2-seating-dialog',{hidden:true});
    }finally{
        console.log('STATE floor entry',JSON.stringify(await page.evaluate(()=>({
            ready:!!document.querySelector('.kv2-floor'),
            enabled:window.PosnicPro?.local.get('table_options')==='enable',
            panel:!!document.querySelector('#kot_v2'),
            route:location.hash==='#/kot_v2'
        }))));
        await snap('kitchen');
    }
    console.log('STATE kitchen workspace reached by keyboard');
    await visit(true,409);
    await page.keyboard.press('Tab');
    assert.ok(await page.$(history+':focus'));
    await Promise.all([page.waitForNavigation({waitUntil:'domcontentloaded'}),page.keyboard.press('Enter')]);
    await page.waitForSelector('#kothistory',{visible:true,timeout:90000});
    await snap('table-history');
    assert.equal(await db.collection('sales').countDocuments(),0);
    console.log('STATE kitchen history reached without posting');
    await visit('unknown',409);
    assert.equal(await page.$('.restaurant-entry,#kb-save'),null);
    for(const value of ['false','disable','0']){
        await visit(value,200);
        await page.waitForSelector('#product-query:focus');
        assert.equal(await page.$('.restaurant-entry'),null);
    }
    console.log('STATE legacy off flags open retail, unknown flag keeps safe fallback');

    const shop=await branches.findOne(branch);
    const tickets=db.collection('sales');
    const now=new Date();
    const base={license:shop.license,branch_id:shop._id,sale_process:'KOT',payment_status:'Unpaid',
        dine_type:'Dine-in',table_number:'Patio [12]',sales_id:'K-204',person_count:2,
        date:now,created_date:now,updated_date:now,sales_total:60,
        items:[{item_name:'Tea',item_quantity:2,item_price:30,line_id:'first'}]};
    const target=await tickets.insertOne(base);
    const { _id, ...template }=base;
    const dishes=i=>[
        {item_name:['Tea','Croissant','Espresso','Café latte','Orange juice','Toast',
            'Iced tea','Bread','قهوة عربية','பால்','抹茶','Cappuccino'][i],item_quantity:2,item_price:30},
        {item_name:'Removed',item_quantity:1,cancelled:true},
        ...(i===9?['Mint tea','Tomato soup','Salad','Toasted cheese sandwich','Rice bowl','Lemon tart',
            'Café latte','Orange juice','قهوة عربية','抹茶','பால்','Flat white','Sourdough','Sparkling water']
            .map((item_name,j)=>({item_name,item_quantity:j%3+1,item_price:25,item_note:'Private note'})):[]),
        ...(i===11?[{item_name:'Toast',item_quantity:1},{item_name:'Water',item_quantity:1}]:[])
    ];
    await tickets.insertMany([...Array.from({length:12},(_,i)=>({
        table_number:i===5 ? base.table_number : i+1,sales_id:'K-'+(205+i),items:dishes(i)
    })),
        {payment_status:'Paid'},{payment_status:'Cancelled'},{order_state:'rejected'},
        {floor_closed_at:now},{dine_type:'Take away'},{branch_id:new shop._id.constructor()},
        {license:new shop._id.constructor()}].map(row=>({...template,...row})));
    if(process.argv.includes('--transfer-focused')){
        await page.setViewport({width:360,height:720});
        await page.goto(origin+'/public/dashboard.html#/kot_v2/'+target.insertedId,{waitUntil:'domcontentloaded'});
        await page.waitForSelector('.kv2-order [data-action=pay]',{visible:true,timeout:90000});
        return checkDishTransfer(db.collection('tableorder'));
    }
    const count=await tickets.countDocuments();
    await visit(true,409);
    const releaseReview=process.argv.includes('--review-release');
    const serviceReview=releaseReview || process.argv.includes('--review-service');
    const floorReview=serviceReview || process.argv.includes('--review-floor-cancel');
    if(floorReview || process.argv.includes('--review-table-cancel')){
        // Only the loopback synthetic ticket created above can be cancelled.
        const filter={_id:target.insertedId,license:shop.license,branch_id:shop._id};
        const table=String(10000+parseInt(String(target.insertedId).slice(-5),16));
        const line={...base.items[0],item_id:new shop._id.constructor(),item_description:'No sugar'};
        const ticket=await tickets.findOne(filter);
        const initial=floorReview?{...line,item_quantity:3,total_amount:90,item_subtotal:90}:{...line};
        if(!floorReview)Object.assign(initial,{allergies:['milk'],allergy_note:'No nuts'});
        // A saved pricing snapshot allows increases without a live catalogue
        // record. Never send a pricing snapshot in the client update.
        if(process.argv.includes('--review-table-retry'))initial.pricing={
            version:1,item_id:String(line.item_id),selling_price:30,tax:0,tax_type:'exclusive',
            catalogue_price:30,modifier_delta:0,channel:'counter',source:'catalogue'
        };
        if(releaseReview)Object.assign(initial,{held:true,course:'Dessert',seat:2,allergies:['milk'],allergy_note:'No nuts'});
        await tickets.updateOne(filter,{$set:{table_number:table,items:[initial],sales_total:floorReview?90:60,
            ...((releaseReview || !floorReview)?{changes:[{timestamp:now,items:[{...initial,process:'add'}]}]}:{}),
            updated_date:new Date(Date.now()-5000)}});
        const trigger=floorReview?'.kv2-order [data-action=actions]':'[data-cancel-ticket-id="'+target.insertedId+'"]';
        const dialog='#kot-history-detail[open]';
        const confirm=dialog+' [data-confirm-cancel]';
        await page.goto(origin+'/public/dashboard.html#/'+(floorReview?'kot_v2/'+target.insertedId:'kot/'+table),{waitUntil:'domcontentloaded'});
        await page.waitForSelector(trigger,{visible:true,timeout:20000});
        if(!floorReview){
            const warning='.kot-workspace-line .kot-workspace-allergy';
            await page.waitForSelector(warning,{visible:true,timeout:8000});
            assert.deepEqual(await page.$$eval(warning+' bdi',nodes=>nodes.map(node=>node.textContent)),['milk','No nuts']);
            const summary='#kot_table_details td .kot-workspace-allergy';
            assert.deepEqual(await page.$$eval(summary+' bdi',nodes=>nodes.map(node=>node.textContent)),['milk','No nuts']);
            assert.ok(await page.$eval(summary,node=>{
                const r=node.getBoundingClientRect();
                return r.height>0 && r.top>=0 && r.bottom<=innerHeight &&
                    node.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
            }));
            await snap('kitchen-warning');
            if(process.argv.includes('--review-table-retry')){
                const modify='#kot_table_details .kot-modify-btn';
                const retry='#kot_table_details [data-retry-dish-details]';
                await page.evaluate(()=>{
                    const p=window.PosnicPro;
                    const ticketUrl='sales/'+document.querySelector('#kot_table_details .kot-modify-btn').dataset.saleId;
                    const probe=window.tableReadProbe={get:p.get,reads:0};
                    p.get=function(url,done,failed){
                        if((typeof url==='string'?url:url?.url)===ticketUrl && ++probe.reads===1)return failed();
                        return probe.get.apply(this,arguments);
                    };
                    p.kot.loadTableDetails(p.kot.currentTableNumber);
                });
                try{
                    await page.waitForSelector(retry,{visible:true,timeout:8000});
                    assert.ok(await page.$(modify+':disabled'));
                    assert.ok(await page.$('#kot_table_details .kot-serve-all:disabled'));
                    await page.focus(retry);
                    await snap('table-retry');
                    await page.keyboard.press('Enter');
                    await page.waitForSelector(modify+':focus',{timeout:8000});
                    assert.ok(await page.$(summary));
                    assert.equal(await page.evaluate(()=>window.tableReadProbe.reads),2,'initial ticket read and one retry');
                    await page.keyboard.press('Enter');
                    const qty='#kot_table_details .qty-input';
                    await page.waitForSelector(qty,{visible:true,timeout:5000});
                    await page.focus(qty);
                    await page.keyboard.press('End');
                    await page.keyboard.press('Backspace');
                    await page.keyboard.press('3');
                    assert.ok(await page.$eval('.kot-total-amount',el=>el.textContent.endsWith('90.00')));
                    assert.equal(await page.evaluate(()=>window.tableReadProbe.reads),2);
                    assert.equal((await tickets.findOne(filter)).sales_total,60);
                    await page.waitForSelector(trigger,{hidden:true,timeout:3000});
                    await page.waitForSelector('.kot-order-actions',{hidden:true,timeout:3000});
                    await snap('table-preview');
                    const minimum=await page.evaluate(()=>{
                        const light=css=>{
                            const [r,g,b]=css.match(/[0-9.]+/g).slice(0,3).map(n=>n/255)
                                .map(n=>n<=.04045?n/12.92:((n+.055)/1.055)**2.4);
                            return .2126*r+.7152*g+.0722*b;
                        };
                        const targets=['.kot-total-amount','.kot-item-price-display','.kot-update-btn','.kot-discard-btn'];
                        return Math.min(...targets.map(selector=>{
                            const el=document.querySelector('#kot_table_details '+selector);
                            let parent=el;
                            while(parent && getComputedStyle(parent).backgroundColor==='rgba(0, 0, 0, 0)')parent=parent.parentElement;
                            const fg=light(getComputedStyle(el).color);
                            const bg=parent?light(getComputedStyle(parent).backgroundColor):1;
                            return (Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05);
                        }));
                    });
                    console.log('STATE minimum table edit text contrast',minimum);
                    assert.ok(minimum>=4.5);
                    assert.ok(await page.$eval(qty,el=>el.getAttribute('aria-label')?.includes('Tea')));
                    const discard='.kot-discard-btn';
                    await page.focus(discard);
                    await page.keyboard.press('Enter');
                    await page.waitForSelector('.kot-discard-review [data-keep]:focus');
                    await page.keyboard.press('Enter');
                    assert.ok(await page.$(discard+':focus'));
                    assert.equal(await page.$eval(qty,el=>el.value),'3');
                    await page.keyboard.press('Enter');
                    await page.keyboard.press('Tab');
                    assert.ok(await page.$('.kot-discard-review [data-discard]:focus'));
                    await page.keyboard.press('Enter');
                    await page.waitForSelector(modify+':focus');
                    await page.waitForSelector(trigger,{visible:true,timeout:3000});
                    assert.ok(await page.$eval('.kot-total-amount',el=>el.textContent.endsWith('60.00')));
                    assert.equal(await page.$eval(qty,el=>el.value),'2');
                    assert.ok(await page.$(summary));
                    assert.equal((await tickets.findOne(filter)).sale_process,'KOT');
                    assert.equal(await page.evaluate(()=>window.tableReadProbe.reads),2);
                    console.log('STATE Back retained draft, discard restored two portions and order actions without cancelling');
                    console.log('STATE failed detail read, keyboard retry restored warning, draft 90 persisted 60, no quantity reads');
                    await page.evaluate(()=>{
                        const p=window.PosnicPro,probe=window.tableReadProbe;
                        probe.afterSave=p.kotPrint.afterSave;
                        probe.prints=[];
                        p.kotPrint.afterSave=id=>probe.prints.push(id);
                    });
                    await page.keyboard.press('Enter');
                    await page.waitForSelector(qty,{visible:true,timeout:5000});
                    await page.focus(qty);
                    await page.keyboard.press('End');
                    await page.keyboard.press('Backspace');
                    await page.keyboard.press('3');
                    await page.evaluate(()=>{
                        window.tableReadProbe.lang=document.documentElement.lang;
                        document.documentElement.lang='de-DE';
                    });
                    await page.keyboard.press(',');
                    await page.keyboard.press('5');
                    await page.keyboard.press('ArrowDown');
                    assert.equal(await page.$eval(qty,el=>el.value),'2,5');
                    assert.ok(await page.$eval('.kot-total-amount',el=>el.textContent.includes('75,00')));
                    assert.equal(await page.evaluate(()=>window.tableReadProbe.reads),2);
                    assert.ok(await page.$eval('.kot-item-price-display',el=>el.textContent.includes('30,00')));
                    await snap('table-regional');
                    const reviewedAt=(await tickets.findOne(filter)).updated_date.toISOString();
                    const update='.kot-update-btn';
                    await page.focus(update);
                    const response=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/sales/updateOrder') &&
                        r.request().method()==='PUT',{timeout:10000});
                    await page.keyboard.press('Enter');
                    const saved=await response;
                    const payload=JSON.parse(saved.request().postData());
                    assert.equal(payload.seen_at,reviewedAt);
                    assert.ok(!payload.items[0].pricing);
                    const result=await saved.json();
                    assert.equal(result.type,'success',result.message);
                    await page.waitForSelector(summary,{visible:true,timeout:10000});
                    await page.waitForSelector(qty,{hidden:true,timeout:5000});
                    const record=await tickets.findOne(filter);
                    assert.equal(payload.items[0].quantity,2.5);
                    assert.equal(record.items[0].item_quantity,2.5);
                    assert.equal(record.sales_total,75);
                    assert.deepEqual(record.items[0].allergies,['milk']);
                    assert.equal(record.items[0].allergy_note,'No nuts');
                    assert.deepEqual(await page.evaluate(()=>window.tableReadProbe.prints),[String(target.insertedId)]);
                    console.log('STATE saved 2.5 portions from decimal comma, one handoff, allergy preserved, total 75');
                }finally{
                    await page.evaluate(()=>{
                        window.PosnicPro.get=window.tableReadProbe.get;
                        if(window.tableReadProbe.lang!==undefined)document.documentElement.lang=window.tableReadProbe.lang;
                        if(window.tableReadProbe.afterSave)window.PosnicPro.kotPrint.afterSave=window.tableReadProbe.afterSave;
                        delete window.tableReadProbe;
                    });
                }
                await page.goto(origin+'/public/dashboard.html#/kot_v2/'+target.insertedId,{waitUntil:'domcontentloaded'});
                const newest='.kv2-lines .kv2-line:last-child [data-action=editLine]';
                await page.waitForSelector(newest,{visible:true,timeout:18000});
                const reviewed=await tickets.findOne(filter);
                await page.evaluate(()=>{
                    const p=window.PosnicPro;
                    const probe=window.fractionProbe={lang:document.documentElement.lang,save:p.kotPrint.afterSave,prints:[],events:[],notices:[]};
                    if(window.electronAPI?.orderAlert){
                        probe.alert=event=>probe.events.push(event.detail?.kitchenChange);
                        window.addEventListener('posnic:orders-changed',probe.alert);
                        probe.toast=window.$.toast;
                        window.$.toast=function(options){
                            probe.notices.push([options.heading,options.text]);
                            return probe.toast.apply(this,arguments);
                        };
                    }
                    document.documentElement.lang='de-DE';
                    p.kotPrint.afterSave=id=>window.fractionProbe.prints.push(id);
                });
                try{
                    await page.focus(newest);
                    await page.keyboard.press('Enter');
                    const modal='.kv2-dialog[open]';
                    const qty=modal+' [name=qty]';
                    await page.waitForSelector(qty+':focus',{timeout:5000});
                    assert.equal(await page.$eval(qty,el=>el.value),'0,5');
                    await page.keyboard.press('0');
                    await page.keyboard.press(',');
                    await page.keyboard.press('2');
                    await page.keyboard.press('5');
                    assert.equal(await page.$eval(modal+' [data-quantity-change]',el=>el.textContent),'0,5 → 0,25');
                    const reason=modal+' [name=reason]';
                    assert.ok(await page.$eval(reason,el=>el.required));
                    await page.type(reason,'Quarter portion requested');
                    await snap('floor-fraction');
                    const changed=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/sales/updateOrder') &&
                        r.request().method()==='POST',{timeout:10000});
                    await page.focus(modal+' [type=submit]');
                    await page.keyboard.press('Enter');
                    const response=await changed;
                    const result=await response.json();
                    assert.equal(result.type,'success',result.message);
                    await page.waitForFunction(()=>window.PosnicPro.kot_v2.state.sale?.sales_total===67.5,{timeout:9000});
                    const record=await tickets.findOne(filter);
                    assert.equal(record.items[0].item_quantity,2.25);
                    assert.equal(record.sales_total,67.5);
                    assert.equal(record.captain_audit.length,reviewed.captain_audit.length+1);
                    assert.equal(record.captain_audit.at(-1).reason,'Quarter portion requested');
                    assert.equal(record.changes.at(-1).items[0].item_quantity,0.25);
                    assert.deepEqual(record.items[0].allergies,['milk']);
                    assert.deepEqual(await page.evaluate(()=>window.fractionProbe.prints),[String(target.insertedId)]);
                    assert.ok(await page.$eval('.kv2-order footer strong',el=>el.textContent.includes('67,50')));
                    if(desktop){
                        await page.waitForFunction(()=>window.fractionProbe.events.includes(true),{timeout:5000});
                        assert.ok(await page.evaluate(()=>{
                            const p=window.PosnicPro,probe=window.fractionProbe;
                            const updated=p.i18n.t('lang_orders_updated','Orders updated');
                            const online=p.i18n.t('lang_new_online_order','New online order');
                            return probe.notices.some(([header,text])=>!header && text===updated) &&
                                !probe.notices.some(([header,text])=>header===online || text===online);
                        }));
                        console.log('STATE existing kitchen order change delivered an update notice without an arrival or print claim');
                    }
                    await snap('floor-saved');
                    await page.focus('.kv2-line [data-action=again]');
                    await page.keyboard.press('Enter');
                    await page.waitForSelector(qty+':focus',{timeout:5000});
                    await page.keyboard.type('1,2,3');
                    await page.keyboard.press('Enter');
                    await page.waitForSelector(modal+' [role=alert]:not(:empty)',{timeout:4000});
                    assert.ok(await page.evaluate(()=>!window.PosnicPro.kot_v2.state.draft));
                    await page.focus(qty);
                    await page.keyboard.down('Control');
                    await page.keyboard.press('a');
                    await page.keyboard.up('Control');
                    await page.keyboard.type('0,25');
                    await page.keyboard.press('Enter');
                    const amountKey='.kv2-stepper [data-action=draftQuantity]';
                    await page.waitForSelector(amountKey,{visible:true,timeout:5000});
                    assert.equal(await page.$eval(amountKey,el=>el.textContent),'0,25');
                    await page.focus(amountKey);
                    await page.keyboard.press('Enter');
                    await page.waitForSelector(qty+':focus',{timeout:5000});
                    assert.equal(await page.$eval(qty,el=>el.value),'0,25');
                    await page.keyboard.type('0,5');
                    await page.focus(modal+' [type=submit]');
                    await page.keyboard.press('Enter');
                    await page.waitForSelector(amountKey+':focus',{timeout:5000});
                    assert.equal(await page.$eval(amountKey,el=>el.textContent),'0,5');
                    await page.focus('.kv2-editor footer [data-action=discard]');
                    await page.keyboard.press('Enter');
                    await page.waitForSelector(modal+' [type=submit]:focus',{timeout:5000});
                    assert.ok(await page.$eval(modal+' li',el=>el.textContent.startsWith('0,5 ×')));
                    await page.focus(modal+' footer [type=button]:first-child');
                    await page.keyboard.press('Enter');
                    await page.waitForFunction(()=>!window.PosnicPro.kot_v2.state.draft,{timeout:4000});
                    assert.deepEqual(await tickets.findOne(filter),record);
                    assert.deepEqual(await page.evaluate(()=>window.fractionProbe.prints),[String(target.insertedId)]);
                    console.log('STATE repeated quarter portion, edited half and discarded, bill and print count unchanged');
                    const shopKey={_id:shop._id,license:shop.license};
                    assert.equal(shop.branch_name,'Test Bakery');
                    const savedTax=Object.hasOwn(shop,'default_tax')?{default_tax:shop.default_tax}:{default_tax:{$exists:false}};
                    const taxId=(await db.collection('grouptax').insertOne({
                        branch_id:shop._id,license:shop.license,name:'QA service tax',rate:5
                    })).insertedId;
                    assert.equal((await branches.updateOne({...shopKey,...savedTax},{$set:{default_tax:taxId}})).matchedCount,1);
                    const methods=db.collection('payment_method');
                    const scope={branch_id:shop._id,license:shop.license};
                    const fixtureIds=[];
                    try{
                        if(desktop && process.argv.includes('--review-table-mixed')){
                            const existing=await methods.find(scope).toArray();
                            for(const name of ['Cash','Card']){
                                const row=existing.find(m=>(m.payment_field||m.payment_value)===name);
                                if(row && row.enabled!==false)continue;
                                if(row){
                                    assert.equal(row.enabled,false);
                                    assert.equal((await methods.updateOne({...scope,_id:row._id,enabled:false},{$set:{enabled:true}})).matchedCount,1);
                                    fixtureIds.push({id:row._id,restore:true});
                                }else{
                                    const result=await methods.insertOne({...scope,payment_field:name,payment_value:name,enabled:true});
                                    fixtureIds.push({id:result.insertedId});
                                }
                            }
                        }
                        await page.focus('.kv2-order [data-action=add][aria-keyshortcuts=F2]');
                        await page.keyboard.press('Enter');
                        const create='.kv2-search-row [data-action=offmenu]';
                        await page.waitForSelector(create,{visible:true,timeout:5000});
                        await page.focus(create);
                        await page.keyboard.press('Enter');
                        await page.waitForSelector(modal+' [name=name]:focus',{timeout:5000});
                        const special='QA soup '+String(target.insertedId).slice(-10);
                        const createdItem={name:special,license:shop.license};
                        await page.keyboard.type(special);
                        await page.keyboard.press('Tab');
                        await page.keyboard.type('25,50');
                        await page.keyboard.press('Tab');
                        await page.keyboard.down('Control');
                        await page.keyboard.press('a');
                        await page.keyboard.up('Control');
                        await page.keyboard.type('0');
                        await page.keyboard.press('Enter');
                        await page.waitForSelector(modal+' [role=alert]:not(:empty)',{timeout:4000});
                        assert.ok(await page.$(qty+':focus'));
                        assert.equal(await db.collection('items').countDocuments(createdItem),0);
                        await page.keyboard.type('0,5');
                        assert.ok(await page.$eval(modal,el=>{
                            const price=el.querySelector('[name=price]').getBoundingClientRect();
                            const qty=el.querySelector('[name=qty]').getBoundingClientRect();
                            return !el.querySelector('[role=alert]').textContent && !el.querySelector('[aria-invalid=true]') &&
                                el.scrollWidth<=el.clientWidth+1 && (el.clientWidth<620 || Math.abs(price.top-qty.top)<1);
                        }));
                        await snap('custom-dish');
                        if(!desktop){
                            const viewport=page.viewport();
                            try{
                                await page.setViewport({width:390,height:844});
                                assert.ok(await page.$eval(modal,el=>{
                                    const price=el.querySelector('[name=price]').getBoundingClientRect();
                                    const qty=el.querySelector('[name=qty]').getBoundingClientRect();
                                    return price.bottom<=qty.top && qty.right<=innerWidth &&
                                        el.scrollWidth<=el.clientWidth+1 && el.querySelector('section').scrollWidth<=el.clientWidth+1;
                                }));
                                await snap('custom-dish-narrow');
                            }finally{await page.setViewport(viewport);}
                        }
                        await page.keyboard.press('Enter');
                        await page.waitForSelector(amountKey,{visible:true,timeout:6500});
                        assert.equal(await page.$eval(amountKey,el=>el.textContent),'0,5');
                        assert.ok(await page.$('#kv2-search:focus'));
                        const rows=await db.collection('items').find(createdItem).toArray();
                        assert.equal(rows.length,1);
                        assert.equal(rows[0].selling_price,25.5);
                        assert.equal(rows[0].track_inventory,false);
                        assert.equal(rows[0].tax,5);
                        assert.equal(String(rows[0].tax_id),String(taxId));
                        assert.equal(await page.evaluate(()=>window.PosnicPro.kot_v2.state.draft.items[0].quantity),0.5);
                        if(process.argv.includes('--review-table-send')){
                            assert.equal(await page.$eval('.kv2-draft-count',el=>el.textContent),'0,5');
                            await snap('custom-draft');
                            const sent=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/sales/updateOrder') &&
                                r.request().method()==='POST',{timeout:12000});
                            await page.keyboard.down('Control');
                            try{await page.keyboard.press('Enter');}finally{await page.keyboard.up('Control');}
                            const reply=await (await sent).json();
                            assert.equal(reply.type,'success',reply.message);
                            await page.waitForFunction(()=>!window.PosnicPro.kot_v2.state.draft &&
                                !window.PosnicPro.kot_v2.state.busy,{timeout:10000});
                            const bill=await tickets.findOne(filter);
                            const line=bill.items.at(-1);
                            console.log('STATE saved dish',JSON.stringify([bill.sales_total,bill.tax,bill.sales_sub_total,
                                line.item_quantity,line.item_price,line.tax_amount,line.total_amount,bill.items.length]));
                            await snap('custom-saved');
                            assert.equal(bill.items.length,record.items.length+1);
                            assert.equal(line.item_quantity,0.5);
                            assert.equal(line.item_price,25.5);
                            assert.equal(bill.sales_total,80.89);
                            assert.equal(bill.sales_sub_total,80.25);
                            assert.equal(bill.tax,0.64);
                            assert.equal(line.tax_amount,0.64);
                            assert.equal(line.total_amount,13.39);
                            assert.ok(await page.$eval('.kv2-order footer strong',el=>el.textContent.includes('80,89')));
                            assert.ok(await page.evaluate(name=>{
                                const pane=document.querySelector('.kv2-lines');
                                const row=[...pane.querySelectorAll('.kv2-line')].find(el=>el.textContent.includes(name));
                                const visible=pane.getBoundingClientRect(),dish=row.getBoundingClientRect();
                                const slot=pane.querySelector('.kv2-round-feedback');
                                const effect=document.querySelector('.captain-kitchen');
                                return slot && (!effect || slot.contains(effect)) && dish.top>=visible.top-1 &&
                                    dish.bottom<=visible.bottom+1 && slot.closest('.kv2-round')===row.previousElementSibling;
                            },special));
                            await page.focus('.kv2-breakdown summary');
                            await page.keyboard.press('Enter');
                            await page.waitForSelector('.kv2-breakdown[open] .kv2-bill-summary',{visible:true,timeout:4500});
                            const breakdown=await page.$eval('.kv2-bill-summary',el=>el.innerText);
                            assert.ok(breakdown.includes('80,25') && breakdown.includes('0,64') &&
                                breakdown.includes('QA service tax') && !breakdown.includes('Discount'));
                            assert.equal(breakdown.split('0,64').length,2);
                            assert.ok(await page.$eval('.kv2-lines',el=>innerHeight>850 || el.clientHeight===0));
                            await snap('custom-bill');
                            await page.keyboard.press('Enter');
                            await page.waitForSelector('.kv2-breakdown:not([open]) summary:focus',{timeout:4000});
                            assert.ok(await page.$eval('.kv2-lines',pane=>{
                                const row=pane.querySelector('.kv2-round-feedback').closest('.kv2-round').nextElementSibling;
                                const bounds=pane.getBoundingClientRect(),dish=row.getBoundingClientRect();
                                return pane.clientHeight>0 && dish.top>=bounds.top-1 && dish.bottom<=bounds.bottom+1;
                            }));
                            console.log('STATE one tax amount, keyboard breakdown closed on same sent round');
                            const pay='.kv2-order [data-action=pay]';
                            await page.focus(pay);
                            await page.keyboard.press('Enter');
                            await page.waitForSelector('#cp-received:focus',{timeout:10000});
                            assert.deepEqual(await page.$eval('#cp-received',el=>[el.value,el.selectionStart,el.selectionEnd]),['80,89',0,5]);
                            assert.ok(await page.$eval('.cp-balance strong',el=>el.textContent.includes('80,89')));
                            await page.keyboard.type('100,00');
                            assert.ok(await page.$eval('#cp-cash-summary strong',el=>el.textContent.includes('19,11')));
                            assert.ok(await page.$eval('#cp-received',el=>{
                                const rect=el.getBoundingClientRect(),dialog=el.closest('dialog');
                                const exact=dialog.querySelector('[data-action=exact-cash]').getBoundingClientRect();
                                return getComputedStyle(el).outlineStyle!=='none' && Math.abs(rect.bottom-exact.bottom)<2 &&
                                    dialog.scrollWidth<=dialog.clientWidth+1;
                            }));
                            await snap('bill-entry');
                            if(!desktop){
                                const viewport=page.viewport();
                                try{
                                    await page.setViewport({width:390,height:844});
                                    assert.ok(await page.$eval('#captain-payments',el=>
                                        el.scrollWidth<=el.clientWidth+1 && el.querySelector('.cp-body').scrollWidth<=el.clientWidth+1 &&
                                        el.querySelector('footer').getBoundingClientRect().bottom<=innerHeight+1));
                                    await snap('bill-entry-narrow');
                                }finally{await page.setViewport(viewport);}
                            }
                            await page.keyboard.press('Enter');
                            await page.waitForSelector('#captain-payments .cp-review h3:focus',{timeout:4000});
                            await page.keyboard.press('Enter');
                            assert.ok(await page.$eval('.cp-review',el=>el.textContent.includes('19,11')));
                            await snap('bill-review');
                            await page.keyboard.press('Escape');
                            await page.waitForSelector('#cp-received:focus',{timeout:4000});
                            assert.equal(await page.$eval('#cp-received',el=>el.value),'100,00');
                            const released=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/tablePayments/release') &&
                                r.request().method()==='POST',{timeout:10000});
                            await page.keyboard.press('Escape');
                            assert.equal((await (await released).json()).released,true);
                            await page.waitForSelector(pay+':focus',{timeout:4000});
                            const unpaid=await tickets.findOne(filter);
                            assert.equal(unpaid.captain_payment_plan,undefined);
                            assert.equal(unpaid.payment_status,'Unpaid');
                            assert.equal(unpaid.sales_total,80.89);
                            assert.equal(unpaid.tax,0.64);
                            assert.deepEqual(await page.evaluate(()=>window.fractionProbe.prints),Array(2).fill(String(target.insertedId)));
                            console.log('STATE keyboard cash 100,00 review 19,11 repeated Enter safe, Escape restored input and released unchanged 80,89 bill');
                            if(process.argv.includes('--review-table-split')){
                                assert.notEqual(shop.printall,true);
                                await page.focus('.kv2-order [data-action=split]');
                                await page.keyboard.press('Enter');
                                const guests='.kot-workspace-dialog [name=guests]';
                                await page.waitForSelector(guests+':focus',{timeout:8000});
                                await page.keyboard.type('2');
                                await snap('bill-shares');
                                const byDish=process.argv.includes('--review-table-items');
                                if(byDish){
                                    await page.keyboard.press('Tab');
                                    await page.keyboard.press('ArrowDown');
                                    const row='.kot-workspace-dialog [data-dish]';
                                    await page.waitForSelector(row,{timeout:4000});
                                    const lines=await page.$$eval(row,buttons=>buttons.length);
                                    assert.ok(lines>=2);
                                    for(let i=0;i<lines;i++){
                                        await page.keyboard.press('Tab');
                                        await page.waitForSelector(row+'[data-dish="'+i+'"]:focus',{timeout:3000});
                                        await page.keyboard.press('Enter');
                                        await page.waitForSelector('.kot-share-picker input:focus',{timeout:3000});
                                        if(!i)await snap('dish-picker');
                                        await page.keyboard.type(i===lines-1?'2':'1');
                                        await page.keyboard.press('Enter');
                                    }
                                    const amounts=await page.$$eval('.kot-share-row strong',els=>els.map(el=>el.textContent));
                                    assert.ok(amounts[0].includes('67,50') && amounts[1].includes('13,39'));
                                    await snap('dish-review');
                                    if(!desktop){
                                        const size=page.viewport();
                                        try{
                                            await page.setViewport({width:390,height:844});
                                            assert.ok(await page.$eval('.kot-share-dialog',el=>el.scrollWidth<=el.clientWidth+1 &&
                                                el.querySelector('section').scrollWidth<=el.querySelector('section').clientWidth+1));
                                            await snap('dish-narrow');
                                        }finally{await page.setViewport(size);}
                                    }
                                    await page.focus('.kot-workspace-dialog [type=submit]');
                                }
                                await page.keyboard.press('Enter');
                                await page.waitForSelector('[data-guest=""]:focus',{timeout:9000});
                                await snap('bill-guests');
                                await page.keyboard.press('ArrowDown');
                                await page.waitForSelector('[data-guest="0"]:focus',{timeout:3000});
                                await page.keyboard.press('Enter');
                                const ids=[];
                                for(let i=0;i<2;i++){
                                    await page.waitForSelector('#cp-received:focus',{timeout:5000});
                                    let tab;
                                    const mixed=i===1 && byDish && process.argv.includes('--review-table-mixed');
                                    if(mixed){
                                        const amount='[data-tender=Cash][data-field=amount]';
                                        const card='[data-tender=Card][data-field=amount]';
                                        const verify='[data-tender=Card][data-field=verified]';
                                        tab=async(count)=>{
                                            if(count<0)await page.keyboard.down('Shift');
                                            try{for(let j=0;j<Math.abs(count);j++)await page.keyboard.press('Tab');}
                                            finally{if(count<0)await page.keyboard.up('Shift');}
                                        };
                                        await tab(-1);
                                        await page.waitForSelector('[data-method=Mixed]:focus',{timeout:3000});
                                        await page.keyboard.press('Enter');
                                        await snap('mixed-entry');
                                        await page.waitForSelector(amount+':focus',{timeout:3000});
                                        await page.keyboard.type('5');
                                        await page.keyboard.press('Tab');
                                        await page.keyboard.type('10');
                                        await page.keyboard.press('Tab');
                                        await page.keyboard.press('Tab');
                                        await page.waitForSelector(card+':focus',{timeout:3500});
                                        assert.equal(await page.$eval(card,el=>el.value),'8,39');
                                        await page.keyboard.type('8,30');
                                        await tab(3);
                                        await page.waitForSelector(verify+':focus',{timeout:3000});
                                        await page.keyboard.press('Space');
                                        await tab(-3);
                                        await page.waitForSelector(card+':focus',{timeout:3000});
                                        await page.keyboard.press('End');
                                        await page.keyboard.press('Backspace');
                                        await page.keyboard.type('9');
                                        assert.equal(await page.$eval(verify,el=>el.checked),false);
                                        await page.keyboard.press('Enter');
                                        await page.waitForSelector(verify+':focus',{timeout:3000});
                                        assert.equal(await page.$('.cp-review'),null);
                                        await page.keyboard.press('Space');
                                        await snap('mixed-corrected');
                                        assert.ok(await page.$eval('#captain-payments .cp-body',body=>{
                                            const frame=body.getBoundingClientRect();
                                            return ['.cp-balance','[data-field=verified]','.cp-cash-summary'].every(selector=>{
                                                const box=body.querySelector(selector).getBoundingClientRect();
                                                return box.top>=frame.top && box.bottom<=frame.bottom;
                                            });
                                        }),'balance, change and terminal verification visible together');
                                        if(!desktop){
                                            const size=page.viewport();
                                            try{
                                                await page.setViewport({width:390,height:844});
                                                await tab(-3);
                                                await tab(3);
                                                await snap('mixed-narrow');
                                                assert.ok(await page.$eval('#captain-payments',el=>{
                                                    const body=el.querySelector('.cp-body');
                                                    return body.scrollWidth<=body.clientWidth+1 && el.scrollWidth<=el.clientWidth+1;
                                                }));
                                            }finally{await page.setViewport(size);}
                                        }
                                        await page.waitForSelector(verify+':focus',{timeout:3000});
                                    }
                                    await page.keyboard.press('Enter');
                                    await page.waitForSelector('.cp-review h3:focus',{timeout:4000});
                                    if(mixed){
                                        await snap('mixed-review');
                                        const review=await page.$eval('.cp-review',el=>el.textContent);
                                        for(const value of ['Guest 2','13,39','5,00','10,00','8,39'])assert.ok(review.includes(value),value);
                                    }
                                    await page.keyboard.press('Tab');
                                    await page.keyboard.press('Tab');
                                    await page.waitForSelector('#captain-payments [data-action=record]:focus',{timeout:3000});
                                    const nextRecord=()=>page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/tablePayments/record') &&
                                        r.request().method()==='POST',{timeout:12000});
                                    // Let the real server commit, then drop only the first success callback.
                                    if(mixed)await page.evaluate(()=>{
                                        const api=window.PosnicPro,post=api.post;
                                        api.post=function(options,success,failure,...rest){
                                            if(!options.url?.endsWith('/tablePayments/record'))
                                                return post.call(this,options,success,failure,...rest);
                                            api.post=post;
                                            return post.call(this,options,()=>failure({status:0}),failure,...rest);
                                        };
                                    });
                                    const recorded=nextRecord();
                                    await page.keyboard.press('Enter');
                                    const result=await (await recorded).json();
                                    assert.ok(result.confirmed);
                                    if(mixed){
                                        await page.waitForSelector('.cp-pending h3:focus',{timeout:5000});
                                        const warning=await page.$eval('.cp-pending',el=>el.textContent);
                                        for(const text of ['do not collect','Guest 2','13,39','5,00','10,00','8,39'])
                                            assert.ok(warning.includes(text),text);
                                        assert.equal(await page.$('#captain-payments .cp-balance'),null);
                                        await snap('mixed-pending');
                                        const resume='#kot_v2 [data-action=resumePayment]';
                                        const request=(await recorded).request().postData();
                                        await page.keyboard.press('Escape');
                                        await page.waitForSelector(resume,{visible:true,timeout:3000});
                                        const priorPrints=await page.evaluate(()=>{
                                            history.replaceState(null,'','#/kot_v2');
                                            return window.fractionProbe.prints;
                                        });
                                        await page.reload({waitUntil:'domcontentloaded'});
                                        await page.waitForSelector(resume,{visible:true,timeout:20000});
                                        await page.evaluate(prints=>{
                                            if(window.fractionProbe)throw new Error('old document survived');
                                            const p=window.PosnicPro;
                                            window.fractionProbe={lang:document.documentElement.lang,save:p.kotPrint.afterSave,prints};
                                            document.documentElement.lang='de-DE';
                                            p.kotPrint.afterSave=id=>window.fractionProbe.prints.push(id);
                                        },priorPrints);
                                        await page.waitForFunction(()=>window.PosnicPro.kot_v2.state.refreshed,{timeout:15000});
                                        assert.equal(await page.evaluate(id=>window.PosnicPro.kot_v2.state.sales.some(s=>s._id===id),
                                            String(target.insertedId)),false);
                                        await page.focus('#kot_v2 [data-action=refresh]');
                                        await tab(-1);
                                        await page.waitForSelector(resume+':focus',{timeout:3000});
                                        await snap('resume-payment');
                                        await page.keyboard.press('Enter');
                                        await page.waitForSelector('.cp-pending h3:focus',{timeout:4000});
                                        await page.keyboard.press('Escape');
                                        // Only the original attempt may be sent. The list fixtures live in this test origin.
                                        const original=JSON.parse(request).request_id;
                                        const extras=await page.evaluate(id=>{
                                            const keys=Object.keys(localStorage).filter(k=>k.startsWith('posnic.payment:'));
                                            const key=keys.find(k=>JSON.parse(localStorage.getItem(k))?.pending?.body?.request_id===id);
                                            const saved=JSON.parse(localStorage.getItem(key));
                                            const names=[];
                                            for(let n=1;n<=11;n++){
                                                const copy=key+'-qa-'+crypto.randomUUID();
                                                saved.plan.table='Terrace '+n;
                                                saved.pending.body.amountMinor=3250+n*129;
                                                saved.pending.body.request_id=crypto.randomUUID();
                                                localStorage.setItem(copy,JSON.stringify(saved));
                                                names.push(copy);
                                            }
                                            window.dispatchEvent(new Event('captain:payment-unconfirmed'));
                                            return names;
                                        },original);
                                        const viewport=desktop?null:page.viewport();
                                        try{
                                            const many=resume+'[data-count="12"]';
                                            await page.waitForSelector(many,{visible:true,timeout:3000});
                                            if(viewport)await page.setViewport({width:1024,height:768});
                                            await page.click(many);
                                            await page.waitForSelector('#cp-filter:focus',{timeout:3000});
                                            const options='.cp-recoveries button:not([hidden])';
                                            assert.equal((await page.$$(options)).length,12);
                                            await snap('recoveries');
                                            if(viewport){
                                                await page.setViewport({width:390,height:740});
                                                await snap('recoveries-small');
                                                assert.ok(await page.$eval('.cp-recoveries',el=>{
                                                    const box=el.getBoundingClientRect();
                                                    return el.scrollWidth<=el.clientWidth+1 && box.left>=0 &&
                                                        box.right<=innerWidth && box.bottom<=innerHeight;
                                                }));
                                                await page.setViewport({width:1024,height:768});
                                            }
                                            await page.keyboard.type('RACE 11');
                                            assert.equal((await page.$$(options)).length,1);
                                            await page.keyboard.press('ArrowDown');
                                            assert.equal(await page.$eval(options+':focus',el=>el.firstElementChild.textContent),'Terrace 11');
                                            await page.keyboard.press('Escape');
                                            assert.equal((await page.$$(options)).length,12);
                                            assert.equal(await page.$eval('#cp-filter:focus',el=>el.value),'');
                                            await page.keyboard.press('Escape');
                                            await page.waitForSelector(many+':focus',{timeout:3000});
                                            await page.keyboard.press('Enter');
                                            await page.waitForSelector('#cp-filter:focus',{timeout:3000});
                                            const name=await page.$$eval(options,(rows,id)=>rows.find(row=>row.dataset.recover===id).firstElementChild.textContent,original);
                                            await page.keyboard.type(name);
                                            assert.equal((await page.$$(options)).length,1);
                                            await page.keyboard.press('Enter');
                                            await page.waitForSelector('.cp-pending h3:focus',{timeout:4000});
                                            console.log('STATE 12 attempts, mixed case, arrows, Escape twice and keyboard recovery');
                                        }finally{
                                            await page.evaluate(names=>{
                                                for(const key of names)localStorage.removeItem(key);
                                                window.dispatchEvent(new Event('captain:payment-unconfirmed'));
                                            },extras);
                                            if(viewport)await page.setViewport(viewport);
                                        }
                                        assert.equal(await page.$eval('.cp-pending',el=>el.textContent),warning);
                                        console.log('STATE new dashboard document found the missing paid table through its saved request');
                                        await page.keyboard.press('Tab');
                                        await page.keyboard.press('Tab');
                                        await page.waitForSelector('#captain-payments [data-action=record]:focus',{timeout:3000});
                                        const retry=nextRecord();
                                        await page.keyboard.press('Enter');
                                        const repeated=await retry;
                                        assert.equal(repeated.request().postData(),request);
                                        const confirmed=await repeated.json();
                                        assert.equal(confirmed.confirmed,result.confirmed);
                                        assert.deepEqual(confirmed.payments,result.payments);
                                        await page.waitForSelector(resume,{hidden:true,timeout:5000});
                                        console.log('STATE lost payment response recovered with identical request and ledger');
                                        const last=result.payments.at(-1);
                                        assert.deepEqual([last.method,last.amountMinor,last.receivedMinor,last.changeMinor],['Mixed',1339,1839,500]);
                                        assert.deepEqual(last.tenders.map(t=>[t.method,t.amountMinor]),[['Cash',500],['Card',839]]);
                                    }
                                    ids.push(result.confirmed);
                                    assert.deepEqual(result.payments.map(p=>p.id),ids);
                                    assert.equal(result.guests.length,2);
                                    if(byDish)assert.deepEqual(result.guests.map(g=>g.totalMinor),[6750,1339]);
                                    assert.equal(result.guests[0].paid,true);
                                    assert.equal(result.guests[1].paid,i===1);
                                    assert.equal(result.dueMinor,i===0?result.guests[1].totalMinor:0);
                                    assert.equal(result.paidMinor+result.dueMinor,8089);
                                    const saved=await tickets.findOne(filter);
                                    assert.equal(saved.payment_status,i===0?'Unpaid':'Paid');
                                    assert.equal(saved.sales_total,80.89);
                                    assert.equal(saved.tax,0.64);
                                    assert.deepEqual(saved.captain_payments.map(p=>p.id),ids);
                                    if(mixed){
                                        assert.deepEqual(saved.captain_payments.at(-1).tenders.map(t=>[t.method,t.amount]),[['Cash',5],['Card',8.39]]);
                                        console.log('STATE mixed cash 5 from 10, card 8.39, verified again after correction, change 5');
                                    }
                                    console.log('STATE split',i,result.paidMinor,result.dueMinor,saved.payment_status);
                                    if(i===0){
                                        await page.waitForSelector('.cp-receipt h3:focus',{timeout:5000});
                                        assert.equal(await page.$eval('.cp-receipt h3 bdi',el=>el.textContent),result.guests[0].name);
                                        assert.equal(await page.$eval('#captain-payments footer [data-action=close]',el=>el.textContent),'Close');
                                        await snap('bill-partial');
                                        assert.equal(await page.$('.kv2-paid'),null);
                                        await page.keyboard.press('Tab');
                                        await page.keyboard.press('Tab');
                                        await page.waitForSelector('#captain-payments [data-action=continue]:focus',{timeout:3000});
                                        await page.keyboard.press('Enter');
                                        await page.waitForSelector('#cp-received:focus',{timeout:4000});
                                        const expected=await page.$eval('#cp-received',el=>el.value);
                                        assert.equal(Number(expected.replace(',','.')),result.dueMinor/100);
                                        await page.keyboard.press('Escape');
                                        await page.waitForSelector(pay+':focus',{timeout:8000});
                                        assert.ok(await page.$eval('.kv2-order footer',(el,amount)=>el.textContent.includes(amount),expected));
                                        await snap('bill-paused');
                                        assert.deepEqual(await page.$eval('.kv2-order',el=>{
                                            const has=name=>!!el.querySelector('[data-action="'+name+'"]');
                                            return ['split','again','editLine','add','cancelLine','move','merge','customer','discount',
                                                'charges','notes'].filter(has).concat(
                                                ['pay','actions','serve'].filter(name=>!has(name)));
                                        }),[]);
                                        await page.keyboard.press('F2');
                                        await page.waitForSelector(pay+':focus',{timeout:3000});
                                        const more='.kv2-order [data-action=actions]';
                                        await page.focus(more);
                                        await page.keyboard.press('Enter');
                                        await page.waitForSelector('#kv2-actions-menu [data-action=printBill]:focus',{timeout:3000});
                                        assert.deepEqual(await page.$$eval('#kv2-actions-menu button',els=>els.map(el=>el.dataset.action)),
                                            ['printBill','printKOT','handover']);
                                        await snap('paused-actions');
                                        await page.keyboard.press('Escape');
                                        await page.waitForSelector(more+':focus',{timeout:3000});
                                        await page.focus(pay);
                                        if(!desktop){
                                            const size=page.viewport();
                                            try{
                                                await page.setViewport({width:390,height:844});
                                                await page.waitForFunction(()=>document.querySelector('.kv2-workspace')?.firstElementChild?.matches('.kv2-order'),{timeout:4000});
                                                await snap('paused-narrow');
                                                assert.ok(await page.$eval(pay,el=>{
                                                    const r=el.getBoundingClientRect();
                                                    return r.top>=0 && r.bottom<=innerHeight && el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
                                                }));
                                                assert.ok(await page.$eval('.kv2-service-line',el=>{
                                                    const button=el.querySelector('[data-action=serve]');
                                                    return el.closest('.kv2-lines').clientHeight>=100 &&
                                                        el.scrollWidth<=el.clientWidth+1 && button &&
                                                        button.getBoundingClientRect().bottom<=el.getBoundingClientRect().bottom+1;
                                                }));
                                            }finally{await page.setViewport(size);}
                                        }
                                        await page.keyboard.press('Enter');
                                        await page.waitForSelector('#cp-received:focus',{timeout:7000});
                                        assert.equal(await page.$eval('#cp-received',el=>el.value),expected);
                                        assert.equal(await page.$('[data-guest="0"]'),null);
                                        assert.deepEqual((await tickets.findOne(filter)).captain_payments.map(p=>p.id),ids);
                                        await snap('bill-reopened');
                                    }
                                }
                                assert.notEqual(ids[0],ids[1]);
                                await page.waitForSelector('.kv2-paid h2:focus',{timeout:7000});
                                await snap('bill-settled');
                            }else if(process.argv.includes('--review-table-confirm')){
                                assert.notEqual(shop.printall,true);
                                await page.keyboard.press('Enter');
                                await page.waitForSelector('#cp-received:focus',{timeout:8000});
                                await page.keyboard.type('100,00');
                                await page.keyboard.press('Enter');
                                await page.waitForSelector('.cp-review h3:focus',{timeout:4000});
                                await page.keyboard.press('Tab');
                                await page.keyboard.press('Tab');
                                await page.waitForSelector('#captain-payments [data-action=record]:focus',{timeout:3000});
                                const reviewedChange=await page.$$eval('.cp-review strong',nodes=>
                                    nodes.map(el=>el.textContent).find(text=>text.includes('19,11') && text.includes('₹')));
                                assert.ok(reviewedChange);
                                const recorded=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/tablePayments/record') &&
                                    r.request().method()==='POST',{timeout:12000});
                                await page.keyboard.press('Enter');
                                const result=await (await recorded).json();
                                assert.equal(result.dueMinor,0);
                                assert.equal(result.payments.length,1);
                                const [payment]=result.payments;
                                assert.ok(result.confirmed);
                                assert.equal(payment.id,result.confirmed);
                                assert.deepEqual([payment.amountMinor,payment.receivedMinor,payment.changeMinor],[8089,10000,1911]);
                                await page.waitForFunction(()=>!window.PosnicPro.kot_v2.state.busy &&
                                    window.PosnicPro.kot_v2.state.paymentMessage && !document.querySelector('#captain-payments[open]'),{timeout:12000});
                                const paid=await tickets.findOne(filter);
                                assert.equal(paid.payment_status,'Paid');
                                assert.equal(paid.sales_total,80.89);
                                assert.equal(paid.tax,0.64);
                                assert.deepEqual(paid.captain_payments.map(p=>p.id),[result.confirmed]);
                                await page.waitForSelector('.kv2-paid h2:focus',{timeout:4000});
                                assert.equal(await page.$eval('.kv2-change strong',el=>el.textContent),reviewedChange);
                                await snap('bill-paid');
                                await page.keyboard.press('Tab');
                                await page.waitForSelector('.kv2-paid [data-action=new]:focus',{timeout:3000});
                                console.log('STATE paid once 80,89 tax 0,64 tender 100,00 change 19,11 then Tab to New order');
                            }
                            assert.deepEqual(await page.evaluate(()=>window.fractionProbe.prints),Array(2).fill(String(target.insertedId)));
                        }else{
                            await page.focus('.kv2-editor footer [data-action=discard]');
                            await page.keyboard.press('Enter');
                            await page.waitForSelector(modal+' [type=submit]:focus',{timeout:5000});
                            await page.focus(modal+' footer [type=button]:first-child');
                            await page.keyboard.press('Enter');
                            await page.waitForFunction(()=>!window.PosnicPro.kot_v2.state.draft,{timeout:4000});
                            assert.deepEqual(await tickets.findOne(filter),record);
                            assert.deepEqual(await page.evaluate(()=>window.fractionProbe.prints),[String(target.insertedId)]);
                            console.log('STATE off-menu rejected zero before insert, one 25.50 item, draft half, search focused and bill unchanged');
                        }
                        console.log('STATE table to floor reduced 0.5 to 0.25, saved 2.25 for 67.50 with one reason and handoff');
                    }finally{
                        const restore=Object.hasOwn(shop,'default_tax')?{$set:savedTax}:{$unset:{default_tax:1}};
                        assert.equal((await branches.updateOne({...shopKey,default_tax:taxId},restore)).matchedCount,1);
                        assert.ok(await branches.findOne({...shopKey,...savedTax}));
                        console.log('STATE synthetic default tax restored');
                        for(const {id,restore} of fixtureIds){
                            const key={...scope,_id:id,enabled:true};
                            if(restore)assert.equal((await methods.updateOne(key,{$set:{enabled:false}})).matchedCount,1);
                            else assert.equal((await methods.deleteOne(key)).deletedCount,1);
                        }
                        if(fixtureIds.length)console.log('STATE synthetic payment methods restored',fixtureIds.length);
                    }
                }finally{
                    await page.evaluate(()=>{
                        if(!window.fractionProbe)return;
                        if(window.fractionProbe.alert){
                            window.removeEventListener('posnic:orders-changed',window.fractionProbe.alert);
                            window.$.toast=window.fractionProbe.toast;
                        }
                        document.documentElement.lang=window.fractionProbe.lang;
                        window.PosnicPro.kotPrint.afterSave=window.fractionProbe.save;
                        delete window.fractionProbe;
                    });
                }
                return;
            }
            const details='.kot-workspace-actions button:first-child';
            await page.focus(details);
            await page.keyboard.press('Enter');
            const editor='dialog[open] fieldset';
            await page.waitForSelector(editor+' .kot-workspace-allergy',{visible:true,timeout:8000});
            assert.deepEqual(await page.$$eval(editor+' .kot-workspace-allergy bdi',nodes=>nodes.map(node=>node.textContent)),['milk']);
            assert.equal(await page.$eval(editor+' [name=allergy0]',field=>field.value),'No nuts');
            await snap('kitchen-note');
            await page.keyboard.press('Escape');
            await page.waitForSelector(editor,{hidden:true,timeout:5000});
            console.log('STATE summary, kitchen progress and note editor include tag and note');
        }
        if(serviceReview){
            const service='.kv2-order [data-action=serve]';
            const pending='.kv2-order [data-action=pending]';
            const all='.kv2-order [data-action=serveAll]';
            const id=await page.$eval(service,el=>el.dataset.line);
            if(releaseReview){
                assert.ok(await page.$(service+'[data-held]'));
                assert.ok(await page.$(all+'[hidden]'));
                await page.evaluate(()=>{
                    const p=window.PosnicPro;
                    const probe=window.fireProbe={post:p.post,get:p.get,calls:0,failRead:false};
                    p.post=function(options,done,fail){
                        if(options.url!=='sales/fireKitchenItems')return probe.post.apply(this,arguments);
                        probe.calls++;
                        return probe.post.call(this,options,result=>{
                            if(result.type!=='success')return done(result);
                            probe.failRead=true;
                            fail({status:0});
                        },fail);
                    };
                    p.get=function(options,done,fail){
                        if(probe.failRead&&options.url==='captain/v1/tables'){
                            probe.failRead=false;
                            return fail({status:0});
                        }
                        return probe.get.apply(this,arguments);
                    };
                });
                try{
                    await page.focus(service);
                    await page.keyboard.press('Enter');
                    await page.waitForFunction(selector=>document.querySelector(selector)?.textContent.includes('Refresh orders'),
                        {timeout:9000},service);
                    const accepted=await tickets.findOne(filter);
                    assert.equal(accepted.changes.filter(change=>change.action==='fire').length,1);
                    assert.equal(accepted.items[0].held,false);
                    assert.equal(accepted.changes.at(-1).items[0].source_round_line,id);
                    assert.equal(accepted.changes.at(-1).items[0].allergy_note,'No nuts');
                    assert.ok(await page.$(service+':focus'));
                    const warning='.kv2-order .kv2-allergy';
                    assert.match(await page.$eval(warning,el=>el.innerText),/Allergy note.*milk.*No nuts/s);
                    assert.deepEqual(accepted.changes.at(-1).items[0].allergies,['milk']);
                    await snap('release-check');
                    await page.keyboard.press('Enter');
                    await page.waitForSelector(pending+':focus',{timeout:9000});
                    assert.equal(await page.evaluate(()=>window.fireProbe.calls),1);
                    assert.ok(await page.$(service+':not([data-held])'));
                    assert.equal(await page.$eval(service,el=>el.dataset.line),id);
                    const recovered=await tickets.findOne(filter);
                    assert.equal(recovered.changes.length,2);
                    assert.equal(recovered.kitchen_service?.[id]?.quantity||0,0);
                    assert.equal(recovered.sales_total,90);
                    assert.match(await page.$eval(warning,el=>el.innerText),/Allergy note.*milk.*No nuts/s);
                    await snap('release-sent');
                    console.log('STATE held release recovered after lost reply and read, one fire, no serving, allergy preserved');
                }finally{
                    await page.evaluate(()=>{
                        const p=window.PosnicPro;
                        p.post=window.fireProbe.post;p.get=window.fireProbe.get;delete window.fireProbe;
                    });
                }
            }
            const presses=[];
            const observe=request=>{
                if(new URL(request.url()).pathname.endsWith('/sales/serveKitchenItems') && request.method()==='POST')
                    presses.push(JSON.parse(request.postData()).items);
            };
            page.on('request',observe);
            try{
                assert.match(await page.$eval(pending,el=>el.textContent),/3/);
                await page.focus(pending);
                await page.keyboard.press('Enter');
                assert.ok(await page.$(pending+'[aria-pressed=true]:focus'));
                for(const n of [1,2]){
                    if(n===1)await page.focus(service);
                    await page.keyboard.press('Enter');
                    await page.waitForFunction((selector,n)=>document.querySelector(selector+':focus')?.textContent.includes(n+'/3'),
                        {timeout:9000},service,n);
                    assert.equal((await tickets.findOne(filter)).kitchen_service[id].quantity,n);
                    assert.equal(presses.length,n);
                    assert.deepEqual(presses.at(-1),[{id,quantity:n}]);
                    if(n===1){
                        const ratio=await page.evaluate(selectors=>Math.min(...selectors.map(selector=>{
                            const button=document.querySelector(selector);
                            const canvas=document.createElement('canvas');
                            canvas.width=canvas.height=1;
                            const ctx=canvas.getContext('2d',{willReadFrequently:true});
                            const channel=text=>{
                                ctx.clearRect(0,0,1,1);
                                ctx.fillStyle=text;
                                ctx.fillRect(0,0,1,1);
                                return Array.from(ctx.getImageData(0,0,1,1).data);
                            };
                            const luminance=rgb=>{
                                const [r,g,b]=rgb.slice(0,3).map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
                                return .2126*r+.7152*g+.0722*b;
                            };
                            let parent=button,background;
                            while(parent){
                                background=channel(getComputedStyle(parent).backgroundColor);
                                if(background[3]===255)break;
                                if(background[3]!==0)throw Error('Translucent service surface');
                                parent=parent.parentElement;
                            }
                            const fg=luminance(channel(getComputedStyle(button).color)),bg=luminance(background);
                            return (Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05);
                        })),[service,all,pending]);
                        console.log('STATE minimum service text contrast',ratio);
                        assert.ok(ratio>=4.5);
                        await snap('service-partial');
                    }
                }
                await page.focus(all);
                await page.keyboard.press('Enter');
                await page.waitForSelector(pending+':focus',{timeout:9000});
                assert.ok(await page.$(all+':disabled'));
                assert.equal(await page.$eval(all,el=>el.getClientRects().length),0);
                assert.equal(await page.$(service),null);
                const done=await tickets.findOne(filter);
                assert.equal(done.kitchen_closed,true);
                assert.equal(done.kitchen_service[id].quantity,3);
                assert.equal(done.sales_total,90);
                assert.equal(done.sale_process,'KOT');
                assert.equal(presses.length,3);
                assert.deepEqual(presses.at(-1),[{id,quantity:3}]);
                await snap('service-complete');
                await page.keyboard.press('Enter');
                assert.ok(await page.$(service+':disabled'));
                assert.equal(presses.length,3);
                console.log('STATE portions 1, 2 and 3 saved once each, keyboard focus returned, kitchen closed, open bill 90');
            }finally{page.off('request',observe);}
            return;
        }
        await page.evaluate(()=>{
            const p=window.PosnicPro;
            window.tablePrintProbe={saved:p.kotPrint.afterSave,orders:[]};
            p.kotPrint.afterSave=id=>window.tablePrintProbe.orders.push(id);
        });
        const open=async()=>{
            await page.focus(trigger);
            await page.keyboard.press('Enter');
            if(floorReview){
                await page.waitForSelector('#kv2-actions-menu [data-action=details]:focus');
                await page.keyboard.press('ArrowUp');
                assert.ok(await page.$('#kv2-actions-menu [data-action=cancel]:focus'));
                await page.keyboard.press('Enter');
            }
            await page.waitForSelector(confirm,{visible:true,timeout:7000});
            assert.equal(await page.$eval(dialog+' h2',el=>el.textContent),ticket.sales_id);
            assert.ok(await page.$(dialog+' header button:focus'));
        };
        const cancel=async()=>{
            const reply=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/sales/updateOrder') &&
                r.request().method()==='PUT',{timeout:12000});
            await page.type(dialog+' textarea','Duplicate');
            await page.focus(confirm);
            await page.keyboard.press('Enter');
            return (await reply).json();
        };
        const reviewLast=async action=>{
            const control='.kv2-order [data-action='+action+']';
            await page.focus(control);
            await page.keyboard.press('Enter');
            const editor='.kv2-dialog[open]';
            const qty=editor+' [name=qty]';
            await page.waitForSelector(qty+':focus',{timeout:5000});
            assert.equal(await page.$eval(qty,el=>el.value),action==='editLine'?'2':'0');
            assert.equal(await page.$eval(editor+' [data-reason-panel]',el=>el.open),action==='cancelLine');
            assert.equal(await page.$eval(editor+' footer [data-close]',el=>el.textContent),'Back');
            await page.keyboard.press('1');
            assert.ok(await page.$(editor+' [data-last-dish][hidden]'));
            await page.keyboard.press('Backspace');
            await page.keyboard.press('0');
            assert.ok(await page.$(editor+' [data-last-dish]:not([hidden])'));
            assert.equal(await page.$eval(editor+' [data-quantity-change]',el=>el.textContent),'2 → 0');
            assert.ok(await page.$(editor+' [data-reason-panel][open] textarea:required'));
            assert.equal(await page.$eval(editor+' [type=submit]',el=>el.textContent),'Review change');
            await page.type(editor+' [name=reason]','Wrong table');
            if(action==='cancelLine')await snap('line-edit');
            await page.focus(editor+' [type=submit]');
            await page.keyboard.press('Enter');
            await page.waitForSelector(dialog+' header button:focus',{timeout:5000});
            assert.equal(await page.$eval(dialog+' textarea',el=>el.value),'Wrong table');
            assert.equal((await tickets.findOne(filter)).sale_process,'KOT');
            assert.deepEqual(await page.evaluate(()=>window.tablePrintProbe.orders),[]);
        };
        try{
            if(floorReview){
                const reduce='.kv2-order [data-action=cancelLine]';
                await page.focus(reduce);
                await page.keyboard.press('Enter');
                const form='.kv2-dialog[open]';
                await page.waitForSelector(form+' [name=qty]:focus',{timeout:5000});
                await page.keyboard.press('2');
                assert.equal(await page.$eval(form+' [data-quantity-change]',el=>el.textContent),'3 → 2');
                assert.ok(await page.$(form+' [data-last-dish][hidden]'));
                await page.type(form+' [name=reason]','One fewer');
                // Narrow only the local UI capability for one denial. Never supply
                // credentials, grant access, or change server permissions.
                await page.evaluate(()=>{
                    const p=window.PosnicPro;
                    window.tablePrintProbe.can=p.posCan;
                    window.tablePrintProbe.route=location.hash;
                    window.$('#manager_pin_modal').one('shown.bs.modal.testReduction',()=>window.tablePrintProbe.shown=true);
                    const editor=document.querySelector('.kv2-dialog[open]');
                    const events=window.tablePrintProbe.events=[];
                    for(const type of ['cancel','close','focusin'])editor.addEventListener(type,()=>events.push(type));
                    window.tablePrintProbe.origin=document.querySelector('.kv2-order [data-action=cancelLine]');
                    window.tablePrintProbe.current=p.kot_v2.state.sale;
                    p.posCan=action=>action==='void_sale'?false:window.tablePrintProbe.can.call(p,action);
                });
                try{
                    await page.focus(form+' [type=submit]');
                    await page.keyboard.press('Enter');
                    const trace=async stage=>console.log('STATE approval',stage,await page.evaluate(()=>JSON.stringify({
                        open:document.getElementById('manager_pin_modal')?.classList.contains('show'),
                        focused:document.activeElement?.id || document.activeElement?.name || document.activeElement?.tagName,
                        pending:!!window.PosnicPro._pendingApproval,
                        denial:String(window.PosnicPro.requireManagerApproval).includes('onDenied'),
                        form:!!document.querySelector('dialog.kv2-dialog[open]'),
                        paused:!!document.querySelector('[data-awaiting-manager]'),
                        mounted:window.tablePrintProbe.origin.isConnected,
                        same:window.tablePrintProbe.current===window.PosnicPro.kot_v2.state.sale,
                        events:window.tablePrintProbe.events
                    })));
                    await page.waitForFunction(()=>window.tablePrintProbe.shown,{timeout:6000});
                    await page.waitForSelector('#manager_pin_input:focus',{timeout:6000}).catch(async error=>{
                        await trace('opening');throw error;
                    });
                    const prompt=await page.$eval('#manager_pin_prompt',el=>el.textContent);
                    assert.ok(prompt.includes(ticket.sales_id)&&prompt.includes('3 → 2'));
                    assert.equal(await page.$(form),null);
                    await page.keyboard.press('Escape');
                    await page.waitForSelector(form+' [name=reason]:focus',{timeout:6000}).catch(async error=>{
                        await trace('closing');throw error;
                    });
                    assert.ok(await page.evaluate(()=>location.hash===window.tablePrintProbe.route));
                    assert.equal(await page.$eval(form+' [name=reason]',el=>el.value),'One fewer');
                    assert.equal(await page.$eval(form+' [name=qty]',el=>el.value),'2');
                    assert.equal((await tickets.findOne(filter)).items[0].item_quantity,3);
                    assert.deepEqual(await page.evaluate(()=>window.tablePrintProbe.orders),[]);
                    console.log('STATE manager prompt dismissed, original count and reason restored, no write or handoff');
                }finally{
                    await page.evaluate(()=>{window.PosnicPro.posCan=window.tablePrintProbe.can;});
                }
                const reduction=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/sales/updateOrder') &&
                    r.request().method()==='POST',{timeout:12000});
                await page.focus(form+' [type=submit]');
                await page.keyboard.press('Enter');
                const reply=await (await reduction).json();
                assert.equal(reply.type,'success',reply.message);
                await page.waitForSelector('.kv2-order [data-action=editLine]:focus',{timeout:8000});
                const reduced=await tickets.findOne(filter);
                assert.equal(reduced.sale_process,'KOT');
                assert.equal(reduced.items[0].item_quantity,2);
                assert.equal(reduced.sales_total,60);
                assert.equal(reduced.captain_audit.length,1);
                assert.equal(reduced.captain_audit[0].reason,'One fewer');
                const delta=reduced.changes.at(-1).items;
                assert.equal(delta.length,1);
                assert.equal(delta[0].process,'cancel');
                assert.equal(delta[0].item_quantity,1);
                assert.deepEqual(await page.evaluate(()=>window.tablePrintProbe.orders.splice(0)),[String(ticket._id)]);
                console.log('STATE reduction 3 to 2 saved 60, one cancelled portion, one handoff, edit focused');
                await reviewLast('editLine');
                await page.keyboard.press('Enter');
                await page.waitForSelector('.kv2-order [data-action=editLine]:focus',{timeout:5000});
                console.log('STATE last dish edit reviewed and kept with focus restored');
            }
            await open();
            if(!floorReview){
                const values=await page.$$eval(dialog+' .kot-history-allergy bdi',nodes=>nodes.map(node=>node.textContent));
                assert.deepEqual(values,['milk','No nuts']);
                console.log('STATE ticket review includes allergy tag and note');
            }
            await snap('table-review');
            if(floorReview){
                await page.type(dialog+' textarea','  ');
                await page.click(confirm);
                assert.ok(await page.$(dialog+' textarea:invalid'));
                await page.click(dialog+' summary');
                await page.focus(dialog+' details button');
                await page.keyboard.press('Enter');
                const reason=dialog+' textarea';
                assert.equal(await page.$eval(reason+':focus',el=>el.value),'Customer requested');
                await page.type(reason,'\nTable 6');
                await page.click(dialog+' summary');
                await page.click(dialog+' details button');
                assert.equal(await page.$eval(reason,el=>el.value),'Customer requested\nTable 6');
                await page.click(dialog+' summary');
                await page.click(dialog+' details button:nth-of-type(3)');
                assert.equal(await page.$eval(reason,el=>el.value),'Customer requested\nTable 6\nDuplicate order');
                await page.type(reason,'x'.repeat(200));
                const full=await page.$eval(reason,el=>el.value);
                assert.equal(full.length,200);
                await page.click(dialog+' summary');
                await page.click(dialog+' details button:nth-of-type(4)');
                assert.equal(await page.$eval(reason+':focus',el=>el.value),full);
                assert.match(await page.$eval(dialog+' [role=alert]',el=>el.textContent),/\/200/);
                console.log('STATE quick reasons retained typed text, skipped duplicates and refused overflow');
            }
            await page.keyboard.press('Escape');
            await page.waitForSelector(trigger+':focus');
            await open();
            await page.keyboard.press('Enter');
            await page.waitForSelector(trigger+':focus');
            assert.equal((await tickets.findOne(filter)).sale_process,'KOT');
            if(floorReview)await reviewLast('cancelLine');
            else await open();
            await tickets.updateOne(filter,{$set:{updated_date:new Date(),sales_total:90},
                $push:{items:{...line,line_id:'second',item_name:'Late addition',item_quantity:1}}});
            assert.equal((await cancel()).message,'order_changed');
            assert.equal((await tickets.findOne(filter)).sale_process,'KOT');
            assert.deepEqual(await page.evaluate(()=>window.tablePrintProbe.orders),[]);
            await page.waitForFunction(selector=>document.querySelector(selector)?.textContent.includes('Late addition'),
                {},floorReview?'.kv2-order':'#kot_table_details');
            assert.ok(await page.$(trigger+':focus'));
            await open();
            assert.ok(await page.$eval(dialog,el=>el.textContent.includes('Late addition')));
            if(!floorReview){
                assert.deepEqual(await page.$$eval(dialog+' li',rows=>rows.map(row=>row.querySelectorAll('.kot-history-allergy').length)),[1,0]);
            }
            await snap('table-changed');
            assert.equal((await cancel()).type,'success');
            await page.waitForSelector(trigger,{hidden:true,timeout:8000});
            if(floorReview)await page.waitForFunction(()=>window.PosnicPro.kot_v2.state.sale===null);
            else await page.waitForFunction(()=>window.PosnicPro.kot.currentTableNumber===null);
            const saved=await tickets.findOne(filter);
            assert.equal(saved.sale_process,'cancelled');
            assert.equal(saved.captain_audit.length,floorReview?2:1);
            assert.equal(saved.captain_audit.at(-1).reason,'Duplicate');
            assert.deepEqual(await page.evaluate(()=>window.tablePrintProbe.orders),[String(ticket._id)]);
            assert.ok(await page.$(floorReview?'#kot_v2 [data-action=refresh]:focus':'#kot_table_details:focus'));
            await snap('table-cleared');
            console.log('STATE table link kept order on Escape and Enter, rejected stale cancellation, one audit, one handoff, details cleared');
        }finally{
            await page.evaluate(()=>{window.PosnicPro.kotPrint.afterSave=window.tablePrintProbe.saved;delete window.tablePrintProbe;});
        }
        return;
    }
    // A second till claims the selected table before guests are confirmed.
    const tables=db.collection('tableorder');
    const seats=['Patio 14','Garden 2','Terrace 3'].map(tableorder_value=>({
        _id:new shop._id.constructor(),license:shop.license,branch_id:shop._id,tableorder_value
    }));
    const seatScope={license:shop.license,branch_id:shop._id,_id:{$in:seats.map(row=>row._id)}};
    const claimedTicket={...base,_id:new shop._id.constructor(),table_number:seats[0].tableorder_value,
        sales_id:'QA-seat-'+String(seats[0]._id).slice(-6)};
    try{
        const extras=Array.from({length:10},(_,i)=>({
            _id:new shop._id.constructor(),license:shop.license,branch_id:shop._id,
            tableorder_value:'Terrace '+(i+4),capacity:i+2,area:'Courtyard'
        }));
        extras.push({...extras[0],_id:new shop._id.constructor(),tableorder_value:base.table_number});
        seatScope._id.$in.push(...extras.map(row=>row._id));
        seats[0].capacity=4;
        seats[0].max_capacity=6;
        seats[0].area='Veranda';
        if(process.argv.includes('--capacity-recovery')){
            for(const table of seats.slice(0,2))Object.assign(table,{capacity:10,max_capacity:10});
        }
        await tables.insertMany([...seats,...extras]);
        const response=page.waitForResponse(r=>new URL(r.url()).searchParams.get('kind')==='available-tables');
        await page.keyboard.press('F2');
        const result=await response;
        assert.equal(result.status(),200);
        const choices=(await result.json()).tables;
        assert.ok(choices.length>10);
        assert.ok(choices.every(row=>row.label!==base.table_number &&
            Object.keys(row).sort().join(',')==='area,capacity,id,label,maximum'));
        const picker='.available-floor[open]';
        await page.waitForSelector(picker+' input:focus');
        await page.waitForFunction(()=>document.querySelectorAll('#seat-list button').length>10);
        if(process.argv.includes('--capacity-recovery')){
            const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:8000});
            const click=async selector=>{await wait(selector);await page.click(selector);};
            const key=k=>page.keyboard.press(k);
            const scope={license:shop.license,branch_id:shop._id};
            const count=await tickets.countDocuments(scope);
            const writes=[];
            page.on('request',request=>{
                if(request.method()==='POST' && new URL(request.url()).pathname.endsWith('/sales/qrOrder'))
                    writes.push(JSON.parse(request.postData()));
            });
            try{
                await page.keyboard.type('Patio 14');
                await page.waitForFunction(()=>document.querySelectorAll('#seat-list button').length===1);
                await key('Enter');
                await wait(picker+' [name=guests]:focus');
                await page.keyboard.type('10');
                await Promise.all([page.waitForNavigation({waitUntil:'domcontentloaded'}),key('Enter')]);
                await page.waitForSelector('#kv2-search:focus',{timeout:30000});
                await click('.kv2-product');
                const product='.kv2-product-dialog[open] ';
                await wait(product+'[name=qty]:focus');
                await page.keyboard.type('2');
                await page.type(product+'[name=note]','No onion');
                await page.focus(product+'[name=qty]');
                await key('Enter');
                await wait('.kv2-draft-line');
                await click('.kv2-editor [data-action=customer]');
                const customer='dialog.kv2-customer-dialog[open] ';
                await click(customer+'[data-customer-mode=new]');
                await page.type(customer+'[name=name]','Test Guest');
                await key('Enter');
                await page.waitForFunction(()=>document.querySelector('.kv2-editor .kv2-customer strong')?.textContent.includes('Test Guest'));
                const draft=()=>page.evaluate(()=>window.PosnicPro.kot_v2.state.draft);
                const prior=await draft();
                assert.equal(prior.guests,10);
                assert.equal(prior.items[0].item_description,'No onion');
                assert.equal(prior.items[0].quantity,2);
                // The table shrinks while the operator is adding dishes.
                await tables.updateOne({_id:seats[0]._id},{$set:{capacity:5,max_capacity:5}});
                const send='.kv2-editor [data-action=send]';
                const submit=async()=>{
                    const response=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/sales/qrOrder'),{timeout:10000});
                    await click(send);
                    const r=await response,body=await r.json();
                    console.log('STATE kitchen submit',r.status(),body.data?.state,body.data?.capacity);
                    return r.status();
                };
                assert.equal(await submit(),422);
                await wait('[data-action=changeDraftTable]');
                assert.equal(await tickets.countDocuments(scope),count);
                await snap('capacity-refusal');
                assert.ok(await page.$('[data-action=changeDraftTable]:focus'));
                await key('Enter');
                const dialog='.kv2-seating-dialog[open] ';
                await wait(dialog+'[name=guests]');
                assert.equal(await page.$eval(dialog+'[name=guests]',el=>el.value),'10');
                await page.waitForFunction(()=>document.querySelector('.kv2-seat:focus-within'));
                assert.ok(await page.$eval('.kv2-seat:focus-within',el=>{
                    const style=getComputedStyle(el);
                    return style.outlineStyle==='solid' && parseFloat(style.outlineWidth)>=2;
                }));
                assert.ok(await page.$eval(dialog+'h4',el=>
                    el.getBoundingClientRect().top>=el.closest('section').getBoundingClientRect().top));
                await snap('capacity-picker');
                assert.ok(await page.$(dialog+'[value="'+seats[1]._id+'"]:focus'));
                assert.equal(await page.$(dialog+'[name=table]:checked'),null);
                await key('Space');
                await key('Enter');
                await page.waitForFunction(()=>window.PosnicPro.kot_v2.state.draft?.table==='Garden 2',{timeout:6000});
                const moved=await draft();
                assert.deepEqual(moved.items,prior.items);
                assert.deepEqual(moved.customer,prior.customer);
                assert.equal(moved.guests,10);
                assert.equal(writes.length,1);
                await snap('capacity-recovered');
                assert.equal(await submit(),200);
                await page.waitForFunction(()=>!window.PosnicPro.kot_v2.state.draft,{timeout:8000});
                assert.equal(writes.length,2);
                assert.deepEqual(writes[1].items,writes[0].items);
                assert.notEqual(writes[1].idempotencyKey,writes[0].idempotencyKey);
                assert.equal(await tickets.countDocuments(scope),count+1);
                const saved=await tickets.findOne({...scope,table_number:'Garden 2'});
                assert.equal(saved.customer_name,'Test Guest');
                assert.equal(Number(saved.person_count),10);
                assert.equal(saved.items[0].item_description,'No onion');
                assert.equal(saved.items[0].item_quantity,2);
                console.log('STATE capacity recovered 10/5, two portions, note and guest persisted, one ticket');
            }catch(error){
                await snap('capacity-problem');
                throw error;
            }
            return;
        }
        await snap('available-tables');
        assert.ok(await page.$eval('#seat-list',list=>list.scrollHeight<=list.clientHeight+1));
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('ArrowRight');
        await page.keyboard.press('ArrowDown');
        assert.ok(await page.$eval('#seat-list',list=>list.children[5]===document.activeElement));
        await page.keyboard.press('ArrowUp');
        await page.keyboard.press('ArrowUp');
        assert.ok(await page.$(picker+' input:focus'));
        if(!desktop){
            await page.setViewport({width:390,height:844});
            await snap('available-narrow');
            assert.ok(await page.$eval(picker,dialog=>dialog.scrollWidth<=dialog.clientWidth &&
                dialog.querySelector('footer').getBoundingClientRect().bottom<=innerHeight));
            await page.setViewport({width:1366,height:768});
        }
        const partySize=picker+' .seat-filters input[type=number]';
        await page.keyboard.press('Tab');
        await page.waitForSelector(partySize+':focus',{timeout:5000});
        await page.keyboard.type('6');
        const labels=()=>page.$$eval('#seat-list button',buttons=>buttons.map(b=>b.firstElementChild.textContent));
        const fits=choices.filter(row=>row.maximum>=6);
        const unknown=choices.filter(row=>!row.maximum);
        const available=await labels();
        assert.deepEqual(available.slice(0,fits.length).sort(),fits.map(row=>row.label).sort());
        assert.ok(available.includes('Patio 14'));
        assert.deepEqual(available.slice(fits.length).sort(),unknown.map(row=>row.label).sort());
        assert.match(await page.$eval(picker+' [role=status]',node=>node.textContent),/Available · 7.*Not configured .2./);
        await snap('party-six');
        await page.keyboard.press('Enter');
        assert.ok(await page.$('#seat-list button:focus'));
        await page.keyboard.press('Enter');
        const guestInput=picker+' [name=guests]';
        assert.equal(await page.$eval(guestInput,input=>input.value),'6');
        await page.keyboard.press('Escape');
        await page.waitForSelector(picker+' input[type=search]:focus');
        await page.keyboard.type('UrTy');
        assert.equal((await labels()).length,6);
        await page.focus(partySize);
        await page.keyboard.press('Backspace');
        await page.keyboard.type('0');
        assert.equal((await labels()).length,0);
        assert.ok(await page.$(partySize+'[aria-invalid=true]'));
        await page.keyboard.press('Backspace');
        await page.keyboard.type('12');
        assert.equal((await labels()).length,0);
        await page.keyboard.press('Backspace');
        await page.keyboard.press('Backspace');
        assert.equal((await labels()).length,10);
        assert.equal(await page.evaluate(()=>sessionStorage.getItem('posnic.seat-choice.v1')),null);
        assert.equal(await tickets.countDocuments(),count);
        if(!desktop){
            await page.setViewport({width:320,height:568});
            await page.evaluate(()=>document.documentElement.dir='rtl');
            await page.keyboard.type('6');
            await snap('party-rtl');
            assert.ok(await page.$eval(picker,dialog=>dialog.scrollWidth<=dialog.clientWidth &&
                dialog.querySelector('#seat-list').clientHeight>=44 &&
                dialog.querySelector('footer').getBoundingClientRect().bottom<=innerHeight));
            await page.keyboard.press('Backspace');
            await page.evaluate(()=>document.documentElement.dir='ltr');
            await page.setViewport({width:1366,height:768});
        }
        await page.focus(picker+' input[type=search]');
        console.log('STATE shift guest filter checked',fits.length,unknown.length);
        assert.equal(await page.$$eval('#seat-list button',els=>els.length),10);
        await page.keyboard.press('ArrowDown');
        assert.ok(await page.$('#seat-list button:focus'));
        await page.keyboard.press('Escape');
        await page.waitForSelector('.restaurant-entry a:focus');
        assert.equal(await page.evaluate(()=>sessionStorage.getItem('posnic.seat-choice.v1')),null);
        await page.click('.choose-seat');
        await page.waitForSelector(picker+' input:focus');
        await page.keyboard.type('tIo 14');
        await page.waitForFunction(()=>document.querySelectorAll('#seat-list button').length===1);
        await page.keyboard.press('Enter');
        const covers=picker+' [name=guests]';
        await page.waitForSelector(covers+':focus');
        await page.keyboard.type('7');
        assert.ok(await page.$eval(covers,input=>input.validity.rangeOverflow));
        await page.click(picker+' .party-sizes [value="3"]');
        assert.ok(await page.$eval('#seat-list',list=>!list.getClientRects().length));
        assert.ok(await page.$eval('.confirm-seat form',form=>form.textContent.includes('4–6')));
        await snap('guest-entry');
        if(!desktop){
            await page.setViewport({width:390,height:844});
            await snap('guest-narrow');
            assert.ok(await page.$eval(picker,d=>d.scrollWidth<=d.clientWidth && d.scrollHeight<=d.clientHeight));
            await page.setViewport({width:1366,height:768});
        }
        await page.keyboard.press('Escape');
        await page.waitForSelector(picker+' input[type=search]:focus');
        assert.equal(await page.evaluate(()=>sessionStorage.getItem('posnic.seat-choice.v1')),null);
        await page.keyboard.press('Enter');
        assert.equal(await page.$eval(covers+':focus',input=>input.value),'3');
        await Promise.all([page.waitForNavigation({waitUntil:'domcontentloaded'}),page.keyboard.press('Enter')]);
        await page.waitForSelector('#kot_v2 .kv2-editor',{visible:true,timeout:90000});
        assert.equal(await page.evaluate(()=>sessionStorage.getItem('posnic.seat-choice.v1')),null);
        await page.waitForSelector('#kv2-search:focus',{timeout:8000});
        await page.waitForSelector('.kv2-product',{timeout:18000});
        await page.keyboard.press('ArrowDown');
        assert.ok(await page.$('.kv2-product:first-child:focus'));
        await page.keyboard.press('ArrowRight');
        assert.ok(await page.$('.kv2-product:nth-child(2):focus'));
        await page.keyboard.press('ArrowDown');
        assert.ok(await page.$eval('.kv2-product:focus',tile=>Number(tile.dataset.index)>1));
        await page.keyboard.press('ArrowUp');
        assert.ok(await page.$('.kv2-product:nth-child(2):focus'));
        await page.keyboard.press('Escape');
        assert.ok(await page.$('#kv2-search:focus'));
        assert.ok(await page.evaluate(id=>{
            const draft=window.PosnicPro.kot_v2.state.draft;
            return draft.tableId===id && draft.guests===3 && !draft.items.length && !draft.intent;
        },String(seats[0]._id)));
        if(process.argv.includes('--round-tabs')){
            const add=async tab=>{
                await tab.bringToFront();
                await tab.waitForSelector('.kv2-product',{visible:true,timeout:60000});
                await tab.click('.kv2-product');
                await tab.waitForSelector('.kv2-product-dialog[open] [name=qty]:focus');
                await tab.keyboard.press('Enter');
            };
            const posts=[];
            const watch=req=>{if(req.method()==='POST' && /\/sales\/(qrOrder|updateOrder)$/.test(new URL(req.url()).pathname))posts.push(req.method());};
            page.on('request',watch);
            await add(page);
            await page.waitForSelector('.kv2-draft-line');
            const other=await page.browserContext().newPage();
            try{
                const read=tab=>tab.evaluate(()=>{
                    const p=window.PosnicPro;
                    return localStorage.getItem(['posnic.kot-v2.draft',location.origin,p.local.get('branch_id_set'),p.local.get('username')].join(':'));
                });
                const original=JSON.parse(await read(page));
                assert.equal(original.items.length,1);
                await preparePage?.(other);
                other.on('request',watch);
                await other.setViewport({width:1366,height:768});
                await other.goto(origin+'/public/dashboard.html#/kot_v2',{waitUntil:'domcontentloaded',timeout:90000});
                await other.waitForSelector('.kv2-draft-line',{visible:true,timeout:90000});
                await other.waitForFunction(()=>!window.PosnicPro.kot_v2.state.busy);
                await add(other);
                await other.waitForFunction(()=>window.PosnicPro.kot_v2.state.draft.items.length===2);
                const updated=await read(other);
                assert.equal(JSON.parse(updated).items.length,2);
                await page.bringToFront();
                assert.equal(await read(page),updated);
                await page.waitForSelector('.kv2-round-conflict button',{visible:true,timeout:8000});
                assert.ok(await page.$('.kv2-editor [data-action=send]:disabled'));
                await snap('round-changed');
                await add(page);
                await page.waitForFunction(()=>document.querySelector('.kv2-product-dialog [role=alert]')?.textContent.includes('Reload'),{timeout:5000});
                await snap('stale-add');
                await page.keyboard.press('Escape');
                await page.focus('#kv2-search');
                await page.keyboard.press('ArrowUp');
                await page.waitForSelector('.kv2-stepper [data-action=draftQuantity]:focus');
                await page.keyboard.press('ArrowRight');
                assert.equal(await page.$eval('.kv2-draft-count',el=>el.textContent),'1');
                await page.keyboard.down('Control');
                try{await page.keyboard.press('Enter');}finally{await page.keyboard.up('Control');}
                await page.waitForFunction(()=>!window.PosnicPro.kot_v2.state.busy && document.querySelector('.kv2-editor [data-action=send]:disabled'));
                await snap('stale-send');
                assert.equal(await read(page),updated);
                assert.deepEqual(posts,[]);
                assert.equal(await tickets.countDocuments(),count);
                await page.focus('.kv2-round-conflict button');
                await Promise.all([page.waitForNavigation({waitUntil:'domcontentloaded',timeout:90000}),page.keyboard.press('Enter')]);
                await page.waitForFunction(()=>window.PosnicPro?.kot_v2?.state.draft?.items.length===2,{timeout:90000});
                await page.waitForSelector('.kv2-draft-line',{visible:true});
                await snap('reloaded-round');
                assert.equal(await read(page),updated);
                assert.deepEqual(posts,[]);
                console.log('STATE shift two-tab stale add, quantity and send blocked, reload recovered both dishes');
                return;
            }finally{
                page.off('request',watch);
                await other.close();
            }
        }
        // Simulate another tab saving a newer round just before empty-draft discard.
        const snapshot=await page.evaluate(()=>{
            const client=window.PosnicPro;
            const key=['posnic.kot-v2.draft',location.origin,client.local.get('branch_id_set'),client.local.get('username')].join(':');
            const previous=localStorage.getItem(key);
            const updated=JSON.stringify({...JSON.parse(previous),guests:5});
            localStorage.setItem(key,updated);
            return {key,previous,updated};
        });
        assert.ok(snapshot.previous);
        await page.click('#kot_v2 [data-action=discard]');
        await page.waitForFunction(()=>document.body.innerText.includes('This sale has changed'),{timeout:5000});
        await snap('stale-discard');
        assert.ok(await page.evaluate(({key,previous,updated})=>{
            if(localStorage.getItem(key)!==updated || window.PosnicPro.kot_v2.state.draft?.guests!==3)return false;
            localStorage.setItem(key,previous);
            return true;
        },snapshot));
        console.log('STATE shift stale discard refused and saved guest change preserved');
        await page.click('#kot_v2 [data-action=discard]');
        await page.waitForFunction(()=>!window.PosnicPro.kot_v2.state.draft);
        console.log('STATE Modern available table, area, cancel, partial name and one-time guest confirmation');
        const floor='#kot_v2 .kv2-floor-view';
        const seat=floor+' [data-table="'+seats[0]._id+'"]';
        await page.waitForSelector(seat,{visible:true,timeout:90000});
        await page.waitForFunction(()=>!window.PosnicPro.kot_v2.state.busy);
        assert.equal(await page.$('#kot_v2 .kv2-unavailable,#kot_v2 .kv2-order'),null);
        await snap('floor-start');
        await page.click(floor+' [data-value=available]');
        await page.waitForSelector(floor+' [data-value=available]:focus');
        await page.click(seat);
        const modal='dialog.kv2-seating-dialog[open]';
        await page.waitForSelector(modal+' [name=guests]:focus');
        await page.keyboard.type('3');
        assert.equal(await page.$eval(modal+' .kv2-over-capacity small',node=>node.textContent),'Maximum seats · 2');
        // Hold only the response to the real floor read. A guest edit must not
        // silently submit the earlier count or start a draft in the background.
        await page.evaluate(()=>{
            const client=window.PosnicPro, get=client.get;
            client.get=function(options,done,fail){
                if(options.url!=='captain/v1/tables')return get.call(this,options,done,fail);
                client.get=get;
                return get.call(this,options,result=>{ window.finishSeatRead=()=>done(result); },fail);
            };
        });
        await page.keyboard.press('Enter');
        await page.waitForFunction(()=>typeof window.finishSeatRead==='function');
        await page.click(modal+' [data-guests="4"]');
        await page.evaluate(()=>{ window.finishSeatRead();delete window.finishSeatRead; });
        await page.waitForFunction(()=>document.querySelector('.kv2-seating-dialog [role=alert]')?.textContent.includes('Review changes'));
        assert.equal(await page.$eval(modal+' [name=guests]',el=>el.value),'4');
        assert.equal(await page.evaluate(()=>window.PosnicPro.kot_v2.state.draft),null);
        assert.equal(await tickets.countDocuments(),count);
        await snap('guest-recheck');
        await page.click(modal+' [data-guests="3"]');
        await page.focus(modal+' [name=guests]');
        console.log('STATE shift delayed table response kept edited guests without a draft');
        await tickets.insertOne(claimedTicket);
        await page.keyboard.press('Enter');
        await page.waitForFunction(()=>document.querySelector('.kv2-seating-dialog [role=alert]')?.textContent.includes('Patio 14'));
        assert.ok(await page.$(modal+' [name=custom]:focus'));
        assert.equal(await page.$eval(modal+' [name=guests]',el=>el.value),'3');
        assert.equal(await page.$(modal+' [name=table]:checked'),null);
        assert.ok(await page.$(modal+' [name=table][value="'+seats[0]._id+'"]:disabled'));
        assert.equal(await page.evaluate(()=>window.PosnicPro.kot_v2.state.draft),null);
        await snap('floor-conflict');
        await page.keyboard.down('Shift');
        try { await page.keyboard.press('Tab'); } finally { await page.keyboard.up('Shift'); }
        await page.waitForSelector(modal+' [name=table]:focus');
        await page.keyboard.press('Space');
        const replacement=await page.$eval(modal+' [name=table]:checked',field=>field.value);
        assert.notEqual(replacement,String(seats[0]._id));
        assert.equal(await page.$eval(modal+' [role=alert]',node=>node.textContent),'');
        await page.keyboard.press('Enter');
        await page.waitForSelector('#kot_v2 .kv2-editor',{visible:true});
        assert.ok(await page.evaluate(id=>{
            const draft=window.PosnicPro.kot_v2.state.draft;
            return draft.tableId===id && draft.guests===3 && !draft.items.length && !draft.intent;
        },replacement));
        await page.click('#kot_v2 [data-action=discard]');
        await page.waitForFunction(()=>!window.PosnicPro.kot_v2.state.draft);
        console.log('STATE keyboard replacement table kept three guests, empty test draft discarded');
        assert.equal(await tickets.countDocuments(),count+1);
        console.log('STATE floor route, available filter focus, occupied table refused, guests retained and no draft');
    }finally{
        await tickets.deleteOne({_id:claimedTicket._id,license:shop.license,branch_id:shop._id});
        await tables.deleteMany(seatScope);
    }
    await visit(true,409);
    // Only the isolated local dining fixture reaches this point. Insert a
    // known oldest order that a first-page-only history cannot discover.
    const ids=Array.from({length:1001},()=>new shop._id.constructor());
    const oldest='Patio '+String(ids[0]).slice(-8);
    const fixtureRows=ids.map((_id,i)=>({...base,_id,sales_id:'QA-'+String(ids[0]).slice(-8)+'-'+i,
        table_number:i===1000?oldest:String(50+i%16),
        date:new Date(now.getTime()-(i+1)*1000),created_date:new Date(now.getTime()-(i+1)*1000)}));
    fixtureRows[1000].sales_total=90;
    fixtureRows[1000].items=[
 {item_name:'Tea · தேநீர்',item_quantity:2,item_price:30,line_id:'first',item_description:'No sugar',allergy_note:'No milk'},
 {item_name:'Café latte',item_quantity:1,item_price:50,line_id:'second',cancelled:true},
 {item_name:'خبز · B-204',item_quantity:1,item_price:30,item_note:'Warm separately'},
 {item_name:'Mint tea',item_quantity:1,item_price:30,status:'cancelled'}
];
    try{
        await tickets.insertMany(fixtureRows);
        const loaded=page.waitForResponse(r=>new URL(r.url()).searchParams.get('kot_tables')==='true');
        await page.goto(origin+'/public/dashboard.html#/kothistory',{waitUntil:'domcontentloaded'});
        const response=await loaded;
        assert.equal(response.status(),200);
        const history=(await response.json()).data;
        assert.ok(history.total>1000);
        assert.equal(history.list.length,50);
        assert.ok(history.kitchenTables.includes(oldest));
        assert.equal(history.list.some(row=>row.table_number===oldest),false);
        const bar='#kothistory_table_filter_buttons';
        const first='#view_kothistory tbody tr';
        await page.waitForSelector(first,{visible:true});
        await page.waitForFunction(selector=>{
            const button=document.querySelector(selector);
            if(!button || button.disabled)return false;
            const rect=button.getBoundingClientRect();
            return button.contains(document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2));
        },{},bar+' [data-page=next]');
        await page.click(bar+' [data-page=next]');
        await page.waitForFunction(()=>document.querySelector('#view_kothistory tbody td')?.textContent==='51');
        await page.click(bar+' .select2-selection');
        const input='.select2-container--open .select2-search__field';
        await page.waitForSelector(input+':focus');
        await page.keyboard.type(oldest.slice(2).toUpperCase());
        await page.evaluate(()=>window.PosnicPro.kothistory.refreshVisible());
        assert.ok(await page.$(input+':focus'));
        const refreshed=page.waitForResponse(r=>{
            const query=new URL(r.url()).searchParams;
            return query.get('kot_tables')==='true' && query.get('page')==='2';
        });
        await page.keyboard.press('Escape');
        await refreshed;
        await page.waitForFunction(()=>document.querySelector('#view_kothistory tbody td')?.textContent==='51');
        assert.equal(await page.$eval('#kot-history-table',f=>f.value),'');
        await page.click(bar+' .select2-selection');
        await page.waitForSelector(input+':focus');
        await page.keyboard.type(oldest.slice(2).toUpperCase());
        const highlight=await page.evaluate(value=>{
            const active=document.querySelector('.select2-results__option--highlighted');
            return {expected:active?.textContent.includes(value)===true,
                focused:document.activeElement.classList.contains('select2-search__field')};
        },oldest);
        assert.deepEqual(highlight,{expected:true,focused:true});
        const filtered=page.waitForResponse(r=>{
            const query=new URL(r.url()).searchParams;
            return query.get('kot_tables')==='true' && query.get('table_number')===oldest;
        });
        await page.keyboard.press('Enter');
        const match=await filtered;
        assert.equal(match.status(),200);
        assert.equal((await match.json()).data.total,1);
        console.log('STATE highlighted table submitted by Enter, exactly one history result');
        const found=()=>page.waitForFunction(value=>{
            const rows=document.querySelectorAll('#view_kothistory tbody tr');
            return rows.length===1 && rows[0].dataset.tableNumber===value;
        },{},oldest);
        await found();
        await page.reload({waitUntil:'domcontentloaded'});
        await found();
        await page.waitForSelector('.loader-table-kothistory .loadingSpinner',{hidden:true});
        await page.waitForFunction(()=>document.querySelector('#kot-history-table')?.value && !document.querySelector('#kot-history-table').disabled);
        assert.equal(await page.$eval(bar,node=>node.querySelectorAll('button[data-page]:not([hidden])').length),0);
        const clearTable=bar+' [data-clear-table]';
        await page.waitForSelector(clearTable,{visible:true});
        const checkTableName=()=>page.$eval(bar,node=>{
            const name=node.querySelector('.select2-selection__rendered');
            const field=node.querySelector('.select2-selection');
            return name.textContent===node.querySelector('select').value &&
                name.scrollWidth<=name.clientWidth+1 && name.scrollHeight<=name.clientHeight+1 &&
                name.getBoundingClientRect().bottom<=field.getBoundingClientRect().bottom+1;
        });
        assert.ok(await checkTableName());
        await snap('history-filter');
        const tools='#view_kothistory [data-ticket-tools] button';
        const sheet='#kot-ticket-actions[open]';
        assert.ok(await page.evaluate(selector=>{
            const button=document.querySelector(selector);
            window.PosnicPro.kothistory.refreshVisible();
            if (!button?.isConnected) return false;
            button.focus();
            return document.activeElement===button;
        },tools));
        await page.keyboard.press('Enter');
        await page.waitForSelector(sheet+' [data-ticket-action=lang_view]:focus',{timeout:8000});
        assert.ok(await page.$eval(sheet,(node,number)=>node.textContent.includes(number) &&
            ['lang_view','lang_edit_kot','lang_add_item','lang_add_discount','lang_settlement',
                'lang_print_bill','lang_kot_print_button','lang_cancel_order'].every(key=>
                    node.querySelector('[data-ticket-action='+key+']')),oldest));
        const contrast=await page.$eval(sheet,node=>{
            function luminance(rgb){
                const [r,g,b]=rgb.match(/[0-9.]+/g).slice(0,3).map(v=>Number(v)/255)
                    .map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
                return .2126*r+.7152*g+.0722*b;
            }
            return Math.min(...[...node.querySelectorAll('button')].map(button=>{
                const style=getComputedStyle(button);
                const a=luminance(style.color),b=luminance(style.backgroundColor);
                return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);
            }));
        });
        console.log('STATE history action minimum contrast',contrast);
        assert.ok(contrast>=4.5);
        await snap('ticket-actions');
        await page.keyboard.press('Tab');
        const nextAction=await page.$eval(sheet,dialog=>{
            const focused=dialog.querySelector('button:focus');
            const style=getComputedStyle(focused);
            return [focused.dataset.ticketAction,style.outlineStyle,parseFloat(style.outlineWidth)];
        });
        assert.deepEqual(nextAction,['lang_edit_kot','solid',2]);
        console.log('STATE ticket actions Tab focus visible',nextAction);
        await page.keyboard.press('Escape');
        await page.waitForSelector(tools+':focus',{timeout:8000});
        await page.focus('#view_kothistory [data-ticket-view]');
        await page.keyboard.press('Enter');
        const detail='#kot-history-detail[open]';
        await page.waitForSelector(detail+' header button:focus',{timeout:12000});
        assert.equal(await page.$eval(detail+' h2',el=>el.textContent),fixtureRows[1000].sales_id);
        const verifyTicket=()=>page.$eval(detail,node=>{
            const rows=[...node.querySelectorAll('li')];
            return rows.length===4 && rows[0].textContent.includes('No sugar') &&
                rows[0].querySelector('.kot-history-allergy bdi')?.textContent==='No milk' &&
                rows[0].querySelector(':scope > bdi').textContent==='× 2' &&
                rows[2].textContent.includes('Warm separately') &&
                rows.filter(row=>row.dataset.inactive).map(row=>row.querySelector('strong').textContent).join('|')==='Café latte|Mint tea' &&
                node.scrollWidth<=node.clientWidth+1 && node.querySelector('section').scrollWidth<=node.querySelector('section').clientWidth+1 &&
                [...node.querySelectorAll('button')].every(b=>{
                    const r=b.getBoundingClientRect();
                    return r.height>=44 && b.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
                });
        });
        assert.ok(await verifyTicket());
        await snap('ticket-detail');
        if(!desktop){
            await page.setViewport({width:390,height:844});
            assert.ok(await verifyTicket());
            await snap('ticket-detail-narrow');
            await page.setViewport({width:320,height:480});
            assert.ok(await verifyTicket());
            await page.keyboard.press('Tab');
            await page.keyboard.press('End');
            await page.waitForFunction(()=>document.querySelector('#kot-history-detail section:focus')?.scrollTop>0,{timeout:5000});
            assert.ok(await verifyTicket());
            await page.setViewport({width:1366,height:768});
        }
        console.log('STATE history active, cancelled, kitchen and allergy notes verified');
        await page.keyboard.press('Escape');
        await page.waitForSelector(detail,{hidden:true,timeout:8000});
        await page.waitForSelector('#view_kothistory [data-ticket-view]:focus',{timeout:8000});
        console.log('STATE history actions dismissed, exact ticket inspected and focus returned');
        if(!desktop){
            await page.setViewport({width:390,height:844});
            assert.ok(await checkTableName());
            await snap('history-narrow');
            await page.click(tools);
            await page.waitForSelector(sheet,{visible:true,timeout:8000});
            assert.ok(await page.$eval(sheet,node=>node.scrollWidth<=node.clientWidth+1 &&
                [...node.querySelectorAll('button')].every(button=>button.getBoundingClientRect().height>=44)));
            await snap('ticket-actions-narrow');
            await page.click(sheet+' [data-ticket-action=lang_view]');
            await page.waitForSelector(detail,{visible:true});
            await page.click(detail+' footer button');
            await page.waitForSelector(sheet,{visible:true});
            await page.click(sheet+' button');
            await page.waitForSelector(tools+':focus',{timeout:8000});
            assert.ok(await page.$eval(bar,node=>[...node.children].every(el=>el.getBoundingClientRect().right<=innerWidth+1)));
            await page.setViewport({width:1366,height:768});
        }
        // Isolated local sale only. Exercise the authoritative write, but
        // observe the print handoff without ever contacting a printer.
        const cancelTarget={_id:ids[1000],license:shop.license,branch_id:shop._id};
        const initial=fixtureRows[1000];
        const cancelLines=initial.items.map((line,i)=>({...line,item_id:ids[i],line_id:'sample-'+i}));
        await tickets.updateOne(cancelTarget,{$set:{items:cancelLines,updated_date:new Date(Date.now()-5000)}});
        await page.evaluate(()=>{
            const p=window.PosnicPro;
            const probe=window.cancelProbe={prints:[],afterSave:p.kotPrint.afterSave};
            p.kotPrint.afterSave=id=>probe.prints.push(id);
        });
        const cancelButton=detail+' [data-confirm-cancel]';
        const reviewCancellation=async()=>{
            await page.waitForSelector(tools,{visible:true});
            await page.click(tools);
            await page.waitForSelector(sheet,{visible:true});
            await page.click(sheet+' [data-ticket-action=lang_cancel_order]');
            await page.waitForSelector(cancelButton,{visible:true,timeout:12000});
            assert.ok(await page.$eval(detail,(node,number)=>node.querySelector('h2').textContent===number &&
                node.querySelector('header button')===document.activeElement,initial.sales_id));
        };
        const confirmCancellation=async()=>{
            const reply=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/sales/updateOrder') &&
                r.request().method()==='PUT',{timeout:18000});
            await page.type(detail+' textarea','Duplicate');
            await page.focus(cancelButton);
            await page.keyboard.press('Enter');
            const response=await reply;
            await page.waitForFunction(()=>!window.PosnicPro.kothistory.viewLoading &&
                !!document.querySelector('#view_kothistory [data-ticket-tools] button, .kothistory_norecord:not([style*="display: none"])'));
            return response.json();
        };
        try {
            await reviewCancellation();
            await snap('cancel-review');
            await page.keyboard.press('Enter');
            await page.waitForSelector(detail,{hidden:true});
            assert.equal((await tickets.findOne(cancelTarget)).sale_process,'KOT');
            await reviewCancellation();
            await tickets.updateOne(cancelTarget,{$set:{updated_date:new Date(),sales_total:120},
                $push:{items:{item_id:ids[4],line_id:'sample-4',item_name:'Late addition',item_quantity:1,item_price:30}}});
            const stale=await confirmCancellation();
            console.log('STATE cancel stale reply',stale.type,stale.message);
            assert.equal(stale.message,'order_changed');
            assert.equal((await tickets.findOne(cancelTarget)).sale_process,'KOT');
            assert.equal(await page.evaluate(()=>window.cancelProbe.prints.length),0);
            await reviewCancellation();
            assert.ok(await page.$eval(detail,node=>node.textContent.includes('Late addition')));
            const confirmed=await confirmCancellation();
            console.log('STATE cancel reviewed reply',confirmed.type,confirmed.message);
            assert.equal(confirmed.type,'success');
            const cancelled=await tickets.findOne(cancelTarget);
            assert.equal(cancelled.sale_process,'cancelled');
            assert.equal(cancelled.captain_audit.length,1);
            assert.equal(cancelled.captain_audit[0].reason,'Duplicate');
            assert.deepEqual(await page.evaluate(()=>window.cancelProbe.prints),[String(ids[1000])]);
            const lines=cancelled.changes.at(-1).items;
            assert.deepEqual(lines.map(line=>line.item_name),['Tea · தேநீர்','خبز · B-204','Late addition']);
            assert.equal(lines[0].item_description,'No sugar');
            console.log('STATE reviewed cancellation saved one audit, three active lines and one print handoff');
        }finally{
            await page.evaluate(()=>{window.PosnicPro.kotPrint.afterSave=window.cancelProbe.afterSave;delete window.cancelProbe;});
        }
        // The saved table no longer has any matching rows. Clear it without
        // reopening the picker or disturbing the other filters.
        const moved=await tickets.updateOne({_id:ids[1000],license:shop.license,branch_id:shop._id},
            {$set:{table_number:'50'}});
        assert.equal(moved.modifiedCount,1);
        await page.reload({waitUntil:'domcontentloaded'});
        await page.waitForFunction(value=>document.querySelector('#kot-history-table')?.value===value &&
            !document.querySelector('#kot-history-table').disabled &&
            window.jQuery('#view_kothistory').data('total')===0,{},oldest);
        assert.ok(await page.$eval(clearTable,b=>{
            const r=b.getBoundingClientRect();
            return r.height>=44 && b.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
        }));
        await page.focus(clearTable);
        await page.keyboard.press('Enter');
        await page.waitForFunction(()=>document.querySelectorAll('#view_kothistory tbody tr').length===50,{timeout:60000});
        assert.ok(await page.$eval(bar,node=>node.querySelector('[data-clear-table]').hidden &&
            node.querySelector('select').value==='' && node.querySelector('.select2-selection')===document.activeElement));
        console.log('STATE empty history filter cleared by Enter, picker focus restored');
        console.log('STATE paged history beyond 1000, keyboard search, cancel, select, reload and clear');
    }finally{
        await tickets.deleteMany({license:shop.license,branch_id:shop._id,_id:{$in:ids}});
    }
    assert.equal(await tickets.countDocuments(),count);
    await visit(true,409);
    const rows='.table-orders nav a';
    await page.waitForSelector(rows);
    assert.equal(await page.$$eval(rows,els=>els.length),6);
    assert.equal(await page.$eval(rows+' small',el=>el.innerText),'2 × Cappuccino · 1 × Toast …');
    assert.equal(await page.$$eval(rows,els=>els.some(el=>el.textContent.includes('Removed'))),false);
    console.log('STATE visible dishes excluded cancellations and marked extra lines');
    const aligned=await page.$$eval(rows+' small',els=>new Set(els.map(el=>el.getBoundingClientRect().left)).size);
    assert.equal(aligned,1);
    await snap('occupied');
    const sheet='.table-dishes[open]';
    const reviews='.table-orders nav > button';
    const allItems=reviews+'[aria-label$="K-214"]';
    assert.equal((await page.$$(reviews)).length,1);
    const startUrl=page.url();
    assert.ok(await page.$eval(allItems,el=>{
        const r=el.getBoundingClientRect();
        return r.width>=44 && r.height>=44 && el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
    }));
    const pointerStart=Date.now();
    await page.click(allItems);
    await page.waitForSelector(sheet+' ol:focus');
    console.log('STATE direct long ticket review ms',Date.now()-pointerStart);
    assert.equal(await page.$$eval(sheet+' li',els=>els.length),15);
    assert.equal(page.url(),startUrl);
    await page.keyboard.press('Escape');
    await page.waitForSelector(allItems+':focus');
    const itemsToggle='.table-orders header button';
    await page.click(itemsToggle);
    assert.equal(await page.$eval(rows+' small',el=>el.innerText),'2 × Cappuccino · 1 × Toast · 1 × Water');
    assert.ok(await page.$eval(rows+' small',summary=>{
        const water=[...summary.querySelectorAll('bdi[dir=ltr]')].find(el=>el.textContent==='1 × Water');
        const quantity=document.createRange();
        quantity.selectNodeContents(water.firstChild);
        return Math.abs(quantity.getBoundingClientRect().top-water.querySelector('bdi').getBoundingClientRect().top)<2;
    }));
    await snap('dishes');
    assert.equal((await page.$$(reviews)).length,6);
    const shortReview=reviews+'[aria-label$="K-215"]';
    const shortStart=Date.now();
    await page.click(shortReview);
    await page.waitForSelector(sheet+' ol:focus');
    assert.equal(await page.$$eval(sheet+' li',els=>els.length),1);
    assert.ok(await page.$eval(sheet+' header',el=>el.textContent.includes('K-215')));
    assert.equal(page.url(),startUrl);
    console.log('STATE short ticket reviewed in place ms',Date.now()-shortStart);

    // Simulate a second till adding a round while this review is open.
    // Restore only this synthetic ticket and only if our fixture still matches.
    const shortId=await page.$eval(shortReview,b=>b.previousElementSibling.hash.split('/').at(-1));
    const scope={_id:new shop._id.constructor(shortId),license:shop.license,branch_id:shop._id};
    const original=await tickets.findOne(scope);
    assert.ok(original.sales_id.endsWith('K-215'));
    const extra=dishes(9);
    const grow=await tickets.updateOne({...scope,items:original.items},{$set:{items:extra}});
    assert.equal(grow.modifiedCount,1);
    try{
        await page.keyboard.press('Enter');
        await page.waitForFunction(()=>document.querySelectorAll('.table-dishes[open] li').length===15);
        assert.equal(page.url(),startUrl);
        await page.keyboard.press('Escape');
        await page.waitForSelector(shortReview+':focus');
        assert.equal(await page.$eval(shortReview,b=>b.textContent),'All items');
        await page.keyboard.press('Escape');
        await page.waitForSelector(rows+':focus');
        assert.equal((await page.$$(reviews)).length,2);
        assert.equal(await page.$eval(shortReview,b=>b.previousElementSibling.querySelectorAll('small bdi[dir=ltr]').length),2);
    }finally{
        const restore=await tickets.updateOne({...scope,items:extra},{$set:{items:original.items}});
        assert.equal(restore.modifiedCount,1);
    }
    await page.click(shortReview);
    await page.waitForSelector(sheet+' ol:focus');
    assert.equal((await page.$$(sheet+' li')).length,1);
    await page.keyboard.press('Escape');
    await page.waitForSelector(rows+':focus');
    assert.equal(await page.$eval(rows+':focus',a=>a.hash.split('/').at(-1)),shortId);
    assert.equal(await page.$(shortReview),null);
    await page.keyboard.press('Space');
    assert.equal(await page.$eval(shortReview,b=>b.textContent),'View');
    assert.deepEqual(await tickets.findOne(scope),original);
    console.log('STATE short to long and back, same focused ticket and unchanged order');
    assert.equal(await page.$$eval(allItems,buttons=>buttons.length),1);
    const read=page.waitForResponse(r=>new URL(r.url()).searchParams.has('ticket') &&
        new URL(r.url()).pathname==='/sales/keyboard-preview');
    await page.click(allItems);
    const response=await read;
    assert.equal(response.status(),200);
    const details=await response.json();
    assert.deepEqual(Object.keys(details).sort(),['branch','dishes','order','table','ticket','user']);
    assert.ok(details.dishes.every(d=>Object.keys(d).sort().join(',')==='name,quantity'));
    assert.equal(details.dishes.length,15);
    assert.ok(details.order.endsWith('K-214'));
    await page.waitForSelector(sheet+' ol:focus');
    assert.equal(await page.$$eval(sheet+' li',els=>els.length),15);
    assert.equal(await page.$eval(sheet+' li:last-child bdi:last-child',el=>el.textContent),'Sparkling water');
    assert.match(await page.$eval(sheet+' footer span',el=>el.textContent),/15$/);
    await snap('all-dishes');
    await page.keyboard.press('End');
    await page.waitForFunction(()=>document.querySelector('.table-dishes ol').scrollTop>0);
    await page.keyboard.press('Escape');
    await page.waitForSelector(allItems+':focus');
    console.log('STATE all 15 active dishes, no private fields, keyboard scroll and return');
    await page.keyboard.press('Escape');
    assert.equal(await page.$eval(itemsToggle,el=>el.getAttribute('aria-expanded')),'false');
    console.log('STATE dishes expanded and collapsed without opening the order');
    const checkPage=async(first,last,label)=>{
        await page.waitForFunction((selector,from,to,range)=>{
            const entries=[...document.querySelectorAll(selector)];
            return entries[0]?.textContent.includes(from) && entries.at(-1)?.textContent.includes(to) &&
                document.querySelector('.table-orders footer bdi')?.textContent===range;
        },{},rows,first,last,label);
    };
    await checkPage('K-216','K-211','1–6');
    const fit=()=>page.evaluate(()=>{
        const bounds=sel=>document.querySelector(sel).getBoundingClientRect();
        const menu=bounds('.restaurant-entry'), search=bounds('#table-query');
        const bottom=bounds('.table-orders footer').bottom;
        const tickets=bounds('.table-orders nav');
        const action=document.querySelector('.table-orders nav > button');
        const gap=action.getBoundingClientRect().left-action.previousElementSibling.getBoundingClientRect().right;
        const columns=[...document.querySelectorAll('.table-orders nav a > span')].map(el=>el.getBoundingClientRect().right);
        return {bottom,width:tickets.width,gap,aligned:Math.max(...columns)-Math.min(...columns)<1,
            fullWidth:tickets.width>=innerWidth*.8 && search.top>=menu.bottom,
            fits:bottom<=innerHeight && document.body.scrollWidth<=innerWidth};
    });
    const layout=await fit();
    console.log('STATE restaurant entry',JSON.stringify(layout));
    assert.ok(layout.fullWidth && layout.aligned && layout.gap>=8 && layout.fits);
    if(!desktop){
        await page.setViewport({width:1024,height:600});
        const compact=await fit();
        console.log('STATE small till',JSON.stringify(compact));
        await snap('occupied-small');
        assert.ok(compact.fullWidth && compact.aligned && compact.gap>=8 && compact.fits);
        await page.setViewport({width:390,height:844});
        await snap('occupied-phone');
        await page.$eval('.table-orders nav > button',button=>button.previousElementSibling.focus());
        await page.waitForSelector(rows+':focus');
        const dir=await page.evaluate(()=>{
            const html=document.documentElement, previous=html.dir;
            html.dir='rtl';
            return previous;
        });
        await page.setViewport({width:320,height:800});
        assert.ok(await page.$eval('.table-orders nav > button',button=>{
            const link=button.previousElementSibling;
            return link.getBoundingClientRect().left-button.getBoundingClientRect().right>=8 &&
                link.getAttribute('aria-keyshortcuts')==='ArrowLeft' &&
                document.querySelector('.table-orders header kbd').textContent.endsWith('←');
        }));
        await snap('orders-rtl');
        await page.$eval('.table-orders nav > button',button=>button.previousElementSibling.focus());
        await page.keyboard.press('ArrowLeft');
        await page.waitForSelector(sheet+' ol:focus');
        assert.ok(await page.$eval(sheet,dialog=>{
            const button=dialog.querySelector('footer button').getBoundingClientRect();
            const label=dialog.querySelector('footer button bdi').getBoundingClientRect();
            const key=dialog.querySelector('footer kbd').getBoundingClientRect();
            const names=Array.from(dialog.querySelectorAll('li bdi:last-child'),el=>Math.round(el.getBoundingClientRect().right));
            return dialog.scrollWidth<=dialog.clientWidth && button.height>=44 && button.bottom<=innerHeight &&
                label.left-key.right>=6 && new Set(names).size===1;
        }));
        await snap('review-rtl');
        await page.keyboard.press('Escape');
        await page.waitForSelector(rows+':focus');
        await page.click(itemsToggle);
        assert.ok(await page.$eval(rows,el=>el.innerText.includes('Water') && el.scrollWidth<=el.clientWidth));
        assert.ok(await page.$$eval(reviews,buttons=>buttons.length===6 && buttons.every(button=>{
            const rect=button.getBoundingClientRect();
            return rect.width>=44 && rect.height>=44 && rect.left>=0 && rect.right<=innerWidth;
        })));
        await snap('items-rtl');
        await page.click(allItems);
        await page.waitForSelector(sheet+' ol:focus');
        assert.ok(await page.$eval(sheet,el=>el.scrollWidth<=el.clientWidth &&
            el.querySelector('ol').scrollWidth<=el.querySelector('ol').clientWidth));
        assert.ok(await page.$eval(sheet+' header button',el=>getComputedStyle(el,'::after').content==='none'));
        await snap('all-dishes-rtl');
        await page.click(sheet+' button');
        await page.waitForSelector(allItems+':focus');
        await page.click(itemsToggle);
        assert.ok(await page.$$eval(rows,els=>els.every(el=>{
            const dish=el.querySelector('small'),number=el.querySelector(':scope > span');
            const group=dish.querySelector('bdi[dir=ltr]');
            return group.querySelector('bdi').getBoundingClientRect().left>group.getBoundingClientRect().left &&
                dish.getBoundingClientRect().top>=number.getBoundingClientRect().bottom &&
                el.getBoundingClientRect().height>=44 && el.scrollWidth<=el.clientWidth;
        })));
        await page.evaluate(previous=>{document.documentElement.dir=previous;},dir);
        await page.setViewport({width:390,height:844});
        assert.ok(await page.evaluate(()=>document.body.scrollWidth<=innerWidth));
        await page.setViewport({width:1366,height:768});
    }
    const focusOrder=async code=>page.waitForFunction(expected=>
        document.activeElement?.matches('.table-orders nav a') &&
        document.activeElement.textContent.includes(expected),{},code);
    await page.keyboard.press('/');
    await page.keyboard.press('ArrowDown');
    await focusOrder('K-216');
    await page.keyboard.press('Space');
    assert.equal(await page.$eval(itemsToggle,el=>el.getAttribute('aria-expanded')),'true');
    await focusOrder('K-216');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await focusOrder('K-214');
    await page.keyboard.press('Tab');
    await page.waitForSelector(allItems+':focus');
    await page.keyboard.press('Enter');
    await page.waitForSelector(sheet+' ol:focus');
    await page.keyboard.press('Escape');
    await page.waitForSelector(allItems+':focus');
    await page.keyboard.press('End');
    await focusOrder('K-211');
    await page.keyboard.press('ArrowDown');
    await focusOrder('K-210');
    await checkPage('K-210','K-205','7–12');
    await page.keyboard.press('ArrowUp');
    await focusOrder('K-211');
    await page.keyboard.press('PageDown');
    await focusOrder('K-210');
    await page.keyboard.press('PageDown');
    await focusOrder('K-204');
    await checkPage('K-204','K-204','13');
    await page.keyboard.press('PageUp');
    await focusOrder('K-210');
    await page.keyboard.press('PageUp');
    await focusOrder('K-216');
    console.log('STATE table arrows and page keys crossed 13 orders without opening a ticket');
    await page.keyboard.press('/');
    await page.waitForSelector('#table-query:focus');
    await page.keyboard.type('1');
    await checkPage('K-205','K-212','1–6');
    await snap('exact-table');
    await page.keyboard.press('Escape');
    await page.keyboard.type('K-21');
    await page.keyboard.press('Enter');
    await focusOrder('K-216');
    console.log('STATE exact Table 1 outranked 12 and ambiguous Enter focused without navigating');
    await page.keyboard.press('/');
    await page.keyboard.type('No such table');
    await page.waitForFunction(()=>document.querySelector('.table-orders [role=status]').textContent==='No matches.');
    await page.keyboard.press('Escape');
    await page.keyboard.type('tIo [');
    await page.waitForFunction(()=>document.querySelector('.table-orders nav a')?.textContent.includes('Patio'));
    assert.equal(await page.$$eval(rows,els=>els.length),2);
    await page.keyboard.press('ArrowDown');
    await focusOrder('K-210');
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.$eval(rows+':focus',el=>el.hash),'#/kot_v2/'+target.insertedId);
    await page.keyboard.press('Escape');
    await page.waitForSelector(rows);
    await page.click('.table-orders footer button:last-child');
    await page.waitForSelector(rows+':focus');
    await page.click('.table-orders footer button:last-child');
    await page.waitForSelector(rows+':focus');
    assert.equal(await page.$$eval(rows,els=>els.length),1);
    await page.keyboard.press('/');
    await page.keyboard.type('k-204');
    // Confirm before the debounced response reaches the input.
    await Promise.all([page.waitForNavigation({waitUntil:'domcontentloaded'}),page.keyboard.press('Enter')]);
    await page.waitForFunction(()=>document.querySelector('.kv2-order h2')?.textContent.includes('Patio [12]'));
    const ticketURL=page.url();
    const ticketTitle='.kv2-order header h2';
    assert.ok(await page.$eval(ticketTitle+' .kv2-reference bdi',el=>el.textContent.endsWith('K-204')));
    const references=await page.$$eval('.kv2-table .kv2-reference bdi',els=>els.map(el=>el.textContent.slice(-5)).sort());
    assert.deepEqual(references,['K-204','K-210']);
    console.log('STATE shared table distinguished two orders and the selected header matched K-204');
    await page.waitForSelector(ticketTitle+':focus',{timeout:8000});
    await page.keyboard.press('Enter');
    assert.ok(await page.$(ticketTitle+':focus'));
    assert.equal(await page.$('dialog[open]'),null);
    await page.keyboard.press('Tab');
    assert.ok(await page.$('.kv2-order header button:focus'));
    assert.equal(await page.$('.kv2-heading [aria-keyshortcuts="Escape"]'),null);
    await page.keyboard.down('Shift');
    try{await page.keyboard.press('Tab');}finally{await page.keyboard.up('Shift');}
    await page.waitForSelector(ticketTitle+':focus',{timeout:8000});
    assert.ok(await page.$eval(ticketTitle,heading=>{
        const hint=document.querySelector('[data-action="finderBack"] bdi');
        return parseFloat(getComputedStyle(heading).outlineWidth)>=2 &&
            hint?.textContent==='Esc' && parseFloat(getComputedStyle(hint).marginInlineStart)>=6;
    }));
    assert.ok(await page.$eval('.kv2-grid .kv2-table.selected',el=>{
        const rect=el.getBoundingClientRect(),area=el.parentElement.getBoundingClientRect();
        return el.querySelector('.kv2-reference bdi')?.textContent.endsWith('K-204') &&
            rect.top>=area.top-1 && rect.bottom<=area.bottom+1 &&
            [rect.top+6,rect.bottom-6].every(y=>el.contains(document.elementFromPoint(rect.left+rect.width/2,y)));
    }),'Selected bill should be visible in the floor grid');
    await snap('chosen');
    async function checkDishTransfer(tables){
    // Two open tickets share this table. Transferring dishes must never open
    // a whole-order cancellation or change either ticket on Escape.
    const actions='.kv2-order [data-action=actions]';
    const moveDialog='.kot-transfer-dialog[open]';
    const beforeTransfer=await tickets.findOne({_id:target.insertedId});
    const recoverTransfer=process.argv.includes('--transfer-recovery');
    let reservedTable;
    const available=Array.from({length:13},(_,index)=>({
        _id:new shop._id.constructor(),license:shop.license,branch_id:shop._id,
        tableorder_value:(recoverTransfer?'QA '+String(target.insertedId).slice(-6)+' ':'')+'Garden '+(index+1)
    }));
    try {
        await tables.insertMany(available);
        await page.focus(actions);
        await page.keyboard.press('Enter');
        await page.waitForSelector('#kv2-actions-menu button:focus',{timeout:5000});
        const steps=await page.$$eval('#kv2-actions-menu button',buttons=>
            buttons.findIndex(b=>b.dataset.action==='transfer'));
        assert.ok(steps>0);
        for(let step=0;step<steps;step++)await page.keyboard.press('ArrowDown');
        assert.ok(await page.$('#kv2-actions-menu [data-action=transfer]:focus'));
        await page.keyboard.press('Enter');
        await page.waitForSelector(moveDialog,{visible:true,timeout:10000});
        assert.ok(await page.$(moveDialog+' [data-transfer-row]'));
        assert.equal(await page.$eval(moveDialog+' .kot-action-context bdi',el=>el.textContent),beforeTransfer.sales_id);
        const picker=moveDialog+' .select2-selection';
        const search=moveDialog+' .select2-search__field';
        const options=moveDialog+' .select2-results__option[aria-selected]';
        await page.waitForSelector(picker+':focus',{timeout:5000});
        await page.keyboard.press('Enter');
        await page.waitForSelector(search+':focus',{timeout:5000});
        assert.ok((await page.$$(options)).length>=13);
        if(process.argv.includes('--transfer-focused')){
            await snap('transfer-browse');
            assert.ok(await page.$$eval(options,rows=>rows.filter(row=>{
                const r=row.getBoundingClientRect();
                return row.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
            }).length>=3));
        }
        await page.keyboard.type(recoverTransfer?available[11].tableorder_value.toLowerCase():'rDeN 12');
        await page.waitForFunction(selector=>document.querySelectorAll(selector).length===1,{},options);
        await snap('transfer-find');
        await page.keyboard.press('Escape');
        await page.waitForSelector(picker+':focus',{timeout:5000});
        const destination=()=>page.$eval(moveDialog+' select[name=table]',el=>el.value);
        assert.equal(await destination(),'');
        await page.click(picker);
        await page.waitForSelector(search+':focus',{timeout:5000});
        await page.keyboard.type(recoverTransfer?available[0].tableorder_value.toLowerCase():'rDeN 1');
        await page.keyboard.press('ArrowDown');
        const highlighted=await page.$eval(moveDialog+' .select2-results__option--highlighted',el=>el.textContent);
        await page.keyboard.press('Enter');
        const selected=await destination();
        const targetTable=available.find(t=>String(t._id)===selected);
        assert.ok(targetTable && highlighted.endsWith(targetTable.tableorder_value));
        assert.ok(await page.$(moveDialog+' [type=submit]:disabled'));
        await page.click(moveDialog+' [data-step="0:1"]');
        assert.ok(await page.$(moveDialog+' [type=submit]:enabled'));
        const minimum=await page.$eval(moveDialog+' [data-transferring]',row=>{
            function luminance(rgb){
                const [r,g,b]=rgb.match(/[0-9.]+/g).slice(0,3).map(v=>Number(v)/255)
                    .map(c=>c<=.04045?c/12.92:((c+.055)/1.055)**2.4);
                return .2126*r+.7152*g+.0722*b;
            }
            return Math.min(...Array.from(row.querySelectorAll('strong,button,input'),el=>{
                let background=el;
                while(getComputedStyle(background).backgroundColor==='rgba(0, 0, 0, 0)')background=background.parentElement;
                const a=luminance(getComputedStyle(el).color),b=luminance(getComputedStyle(background).backgroundColor);
                return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);
            }));
        });
        console.log('STATE selected dish and quantity minimum contrast',minimum);
        await snap('transfer-review');
        assert.ok(minimum>=4.5);
        const preview=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/tables/transfer/preview'));
        await page.click(moveDialog+' [type=submit]');
        const response=await preview;
        if(!response.ok())throw new Error('Transfer preview '+response.status()+' '+(await response.json()).message);
        await page.waitForSelector(moveDialog+' .kot-transfer-totals',{timeout:5000});
        assert.ok(await page.$eval(moveDialog+' .kot-transfer-direction',(node,name)=>
            node.textContent.includes(name),targetTable.tableorder_value));
        await snap('transfer-totals');
        if(process.argv.includes('--transfer-focused')){
            const review=await page.$eval(moveDialog,d=>({
                guest:d.querySelector('.kot-transfer-direction strong:last-child').textContent,
                fit:d.scrollWidth<=d.clientWidth && d.querySelector('section').scrollWidth<=d.querySelector('section').clientWidth,
                visible:d.querySelector('footer').getBoundingClientRect().bottom<=innerHeight
            }));
            assert.deepEqual(review,{guest:'1',fit:true,visible:true});
        }
        assert.ok(await page.$(moveDialog+' footer button:focus:not([type=submit]):not([data-close])'));
        await page.keyboard.press('Enter');
        await page.waitForSelector(picker+':focus',{timeout:5000});
        assert.equal(await destination(),selected);
        assert.equal(await page.$eval(moveDialog+' [name=qty0]',el=>el.value),'1');
        if(recoverTransfer){
            // Dedicated loopback run. Discard only the first successful reply,
            // after the real server has committed both sides of the transfer.
            reservedTable=targetTable;
            const submit=moveDialog+' [type=submit]';
            await page.click(submit);
            await page.waitForSelector(moveDialog+' .kot-transfer-totals');
            const order=String(target.insertedId);
            const key='posnic.kot.transfer:'+origin+':'+shop._id+':'+order;
            const scope={license:shop.license,branch_id:shop._id};
            const stock=db.collection('stocklogs');
            const initialStock=await stock.countDocuments(scope);
            await page.evaluate(()=>{
                const p=window.PosnicPro;
                const original=p.post;
                const probe=window.transferProbe={original,calls:[]};
                p.post=function(options,done,fail){
                    if(options.url!=='captain/v1/tables/transfer/complete')return original.apply(this,arguments);
                    probe.calls.push(options.data);
                    return original.call(this,options,result=>{
                        if(probe.calls.length===1 && result.state==='completed'){
                            probe.committed=result;
                            fail({status:0});
                        }else done(result);
                    },fail);
                };
            });
            try{
                const complete=()=>page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/tables/transfer/complete'));
                const first=complete();
                await page.click(submit);
                const reply=await first;
                if(!reply.ok())throw new Error('Transfer '+reply.status()+' '+(await reply.json()).error.message);
                await page.waitForSelector(submit+':enabled',{timeout:7000});
                const result=await page.evaluate(()=>window.transferProbe.committed);
                assert.equal(result.sourceId,order);
                assert.equal(result.sourceClosed,false);
                const saved=await page.evaluate(k=>localStorage.getItem(k),key);
                assert.equal(JSON.parse(saved).requestId,result.requestId);
                assert.equal(await page.$eval(submit+':focus',el=>el.textContent),'Retry');
                await snap('transfer-interrupted');
                const second=complete();
                const refreshed=page.waitForResponse(r=>new URL(r.url()).pathname==='/sales' &&
                    r.request().method()==='GET',{timeout:20000});
                await page.keyboard.press('Enter');
                const receipt=await second;
                assert.deepEqual(await receipt.json(),result);
                const after=await refreshed;
                assert.equal(after.status(),200);
                const orders=(await after.json()).data.list;
                for(const id of [result.sourceId,result.destinationId]){
                    const rows=orders.filter(row=>row._id===id);
                    assert.equal(rows.length,1);
                    assert.equal(Number(rows[0].sales_total),30);
                }
                await page.waitForSelector(moveDialog,{hidden:true,timeout:7000});
                await page.waitForFunction(name=>[...document.querySelectorAll('.kv2-table')].some(
                    el=>el.textContent.includes(name)),{timeout:12000},targetTable.tableorder_value);
                const counts=await page.$$eval('.kv2-table',(cards,name)=>
                    cards.find(card=>card.textContent.includes(name)).querySelector('small').textContent,
                    targetTable.tableorder_value);
                assert.equal(counts,'1 item · 1 guest');
                console.log('STATE transfer destination',counts);
                await snap('transfer-saved');
                assert.deepEqual(await page.evaluate(()=>window.transferProbe.calls),[saved,saved]);
                assert.equal(await page.evaluate(k=>localStorage.getItem(k),key),null);
                const source=await tickets.findOne({...scope,_id:target.insertedId});
                const targets=await tickets.find({...scope,table_number:targetTable.tableorder_value}).toArray();
                assert.equal(targets.length,1);
                const [dest]=targets;
                assert.equal(String(dest._id),result.destinationId);
                for(const doc of [source,dest]){
                    assert.equal(doc.captain_payment_plan,undefined);
                    assert.equal(doc.captain_transfer_operations.length,1);
                    assert.equal(doc.items.length,1);
                    assert.equal(doc.items[0].item_quantity,1);
                    assert.equal(doc.sales_total,30);
                }
                assert.equal(source.sales_total+dest.sales_total,beforeTransfer.sales_total);
                assert.equal(await stock.countDocuments(scope),initialStock);
                console.log('STATE lost transfer response recovered, same request twice, one destination, two unlocked orders of 30 each, stock unchanged');
                if(desktop)await tickets.updateOne({...scope,_id:dest._id},{$set:{floor_closed_at:new Date()}});
                return;
            }finally{
                await page.evaluate(()=>{window.PosnicPro.post=window.transferProbe.original;delete window.transferProbe;});
            }
        }
        await page.keyboard.press('Escape');
        await page.waitForSelector(actions+':focus',{timeout:5000});
        assert.deepEqual(await tickets.findOne({_id:target.insertedId}),beforeTransfer);
    } finally {
        await tables.deleteMany({license:shop.license,branch_id:shop._id,_id:{ $in:available.filter(row=>row!==reservedTable).map(row=>row._id) }});
    }
    }
    await checkDishTransfer(tables);
    if(process.argv.includes('--transfer-recovery'))return;
    await page.focus(ticketTitle);
    console.log('STATE Transfer items opened dish selection, Escape restored Actions and preserved the order');

    const geometry=await page.evaluate(()=>{
        const row=document.querySelector('.kv2-line');
        const pane=row.closest('.kv2-lines');
        const label=row.querySelector('[data-action=again] span');
        const original=label.textContent;
        const previous=pane.style.maxWidth;
        const check=()=>row.scrollWidth<=row.clientWidth+1 &&
            [...row.querySelectorAll('button')].every(b=>{
                const box=b.getBoundingClientRect();
                const span=b.querySelector('span');
                // Icon actions have a clipped label for assistive technology.
                const icon=b.matches('[data-action=editLine],[data-action=cancelLine]');
                const readable=icon ? !!(b.querySelector('svg') && b.getAttribute('aria-label')) :
                    span.scrollWidth<=span.clientWidth+1;
                return box.width>=44 && box.height>=44 && b.scrollWidth<=b.clientWidth+1 && readable;
            });
        try{
            const regular=check();
            label.textContent='Bestellmenge erhöhen';
            return [regular,...[560,390,300].map(width=>{
                pane.style.maxWidth=width+'px';
                return pane.clientWidth<=width && check();
            })];
        } finally {
            label.textContent=original;
            pane.style.maxWidth=previous;
        }
    });
    console.log('STATE ticket controls normal, 560, 390, 300',geometry);
    assert.ok(geometry.every(Boolean));
    assert.ok(await page.evaluate(()=>{
        const pay=document.querySelector('.kv2-order footer [data-action="pay"]');
        const rect=pay.getBoundingClientRect();
        return [rect.left+8,rect.left+rect.width/2,rect.right-8].every(x=>
            [rect.top+8,rect.top+rect.height/2,rect.bottom-8].every(y=>
                pay.contains(document.elementFromPoint(x,y))));
    }),'Take payment must be clear of fixed controls');
    assert.equal(await tickets.countDocuments(),count);
    assert.equal((await tickets.findOne({_id:target.insertedId})).payment_status,'Unpaid');
    console.log('STATE active table paging, literal search, exclusions and keyboard detail passed');
    const selectedOrder=await tickets.findOne({_id:target.insertedId});
    const addRound='.kv2-order [data-action="add"][aria-keyshortcuts="F2"]';
    assert.ok(await page.$(addRound));
    await page.keyboard.press('F2');
    await page.waitForSelector('#kv2-search:focus',{timeout:12000});
    await page.keyboard.press('Escape');
    await page.waitForSelector(ticketTitle+':focus',{timeout:8000});
    assert.ok(await page.$eval(ticketTitle+' .kv2-reference bdi',el=>el.textContent.endsWith('K-204')));
    await page.click(addRound);
    await page.waitForSelector('#kv2-search:focus');
    await page.waitForSelector('.kv2-product',{timeout:18000});
    await page.keyboard.press('ArrowDown');
    assert.ok(await page.$('.kv2-product:first-child:focus'));
    const visibleTiles=await page.$$eval('.kv2-product',tiles=>{
        const bounds=tiles[0].parentElement.getBoundingClientRect();
        return tiles.filter(t=>t.getBoundingClientRect().top>=bounds.top &&
            t.getBoundingClientRect().bottom<=bounds.bottom).length;
    });
    console.log('STATE visible menu dishes',visibleTiles);
    await snap('dish-menu');
    assert.ok(visibleTiles>=6);
    await page.keyboard.press('Enter');
    const qty='.kv2-product-dialog[open] [name=qty]';
    await page.waitForSelector(qty+':focus',{timeout:8000});
    await page.keyboard.type('2');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.kv2-draft-line',{timeout:8000});
    await page.waitForSelector('#kv2-search:focus');
    await page.keyboard.press('Escape');
    const draft=await page.evaluate(()=>{
        const d=window.PosnicPro.kot_v2.state.draft;
        return d && [String(d.saleId),d.items.length,d.items[0]?.quantity,!!d.intent];
    });
    assert.deepEqual(draft,[String(target.insertedId),1,2,false]);
    assert.ok(await page.$eval('.kv2-editor header .kv2-reference bdi',el=>el.textContent.endsWith('K-204')));
    assert.ok(await page.$eval('#kv2-search',el=>{
        const placeholder=getComputedStyle(el,'::placeholder');
        return el===document.activeElement && el.getAttribute('aria-label') &&
            parseFloat(getComputedStyle(el).outlineWidth)>=2 &&
            parseFloat(placeholder.opacity)>=.8 && placeholder.color===getComputedStyle(el).color;
    }));
    await snap('round');
    const amountKey='.kv2-stepper [data-action=draftQuantity]';
    const editQty='dialog.kv2-line-editor[open] [name=qty]';
    await page.keyboard.press('ArrowUp');
    await page.waitForSelector(amountKey+':focus',{timeout:5000});
    await page.keyboard.press('ArrowLeft');
    await page.waitForFunction(()=>document.activeElement.textContent==='1');
    await page.keyboard.press('-');
    assert.equal(await page.$eval(amountKey,el=>el.textContent),'1');
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(()=>document.activeElement.textContent==='2');
    await page.keyboard.press('7');
    await page.waitForSelector(editQty+':focus',{timeout:5000});
    assert.equal(await page.$eval(editQty,input=>input.value),'7');
    await page.keyboard.press('Tab');
    await page.waitForSelector('.kv2-line-editor [name=note]:focus',{timeout:5000});
    await page.keyboard.type('No sugar');
    assert.ok(await page.$eval('.kv2-line-editor details',el=>!el.open));
    await snap('line-edit');
    await page.keyboard.press('Tab');
    assert.ok(await page.$('.kv2-line-editor summary:focus'));
    await page.keyboard.press('Enter');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    const lineNote='.kv2-line-editor textarea:focus';
    await page.waitForSelector(lineNote,{timeout:5000});
    assert.equal(await page.$eval(lineNote,el=>el.value),'No sugar\nNo onion');
    await page.keyboard.down('Control');
    try{await page.keyboard.press('a');}finally{await page.keyboard.up('Control');}
    await page.keyboard.type('No sugar');
    console.log('STATE optional preset appended once and original note retained');
    await page.keyboard.down('Shift');
    try{await page.keyboard.press('Tab');}finally{await page.keyboard.up('Shift');}
    await page.waitForSelector(editQty+':focus',{timeout:5000});
    await page.keyboard.press('Enter');
    await page.waitForSelector(amountKey+':focus',{timeout:5000});
    assert.equal(await page.$eval(amountKey,el=>el.textContent),'7');
    assert.equal(await page.$eval('.kv2-draft-line small',el=>el.textContent),'No sugar');
    assert.equal(await page.$eval('.kv2-draft-count',el=>el.textContent),'7');
    await page.keyboard.press('2');
    await page.waitForSelector(editQty+':focus');
    await page.keyboard.press('Enter');
    await page.waitForSelector(amountKey+':focus');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#kv2-search:focus');
    assert.ok(await page.evaluate(()=>{
        const d=window.PosnicPro.kot_v2.state.draft;
        return d.items.length===1 && d.items[0].quantity===2 && d.items[0].item_description==='No sugar' && !d.intent;
    }));
    console.log('STATE draft note, minimum quantity, direct digits, totals and focus passed');
    assert.ok(await page.$eval('.kv2-draft-line small',el=>parseFloat(getComputedStyle(el).fontSize)>=14));
    await snap('noted-round');
    if(!desktop){
        await page.setViewport({width:390,height:844});
        const switcher='.kv2-pane-switch';
        const showMenu=switcher+' [aria-controls=kv2-catalogue]';
        const showRound=switcher+' [aria-controls=kv2-round]';
        await page.waitForSelector(showRound,{visible:true,timeout:5000});
        assert.ok(await page.$eval(showMenu,el=>el.getAttribute('aria-pressed')==='true'));
        await page.waitForFunction(()=>{
            const box=selector=>document.querySelector(selector).getBoundingClientRect();
            return box('.kv2-menu').height>=62 && box('.kv2-catalogue').bottom<=box('.kv2-round-total').top+1;
        },{timeout:5000});
        await snap('narrow-menu');
        await page.keyboard.press('ArrowUp');
        await page.waitForSelector(amountKey+':focus',{timeout:5000});
        const panel=await page.evaluate(()=>{
            const box=selector=>document.querySelector(selector).getBoundingClientRect();
            const basket=box('.kv2-basket'), amount=box('.kv2-round-total');
            if (basket.bottom>amount.top+1 || amount.bottom>box('.kv2-editor footer').top+1 ||
                box('.kv2-pane-switch').bottom>basket.top+1) throw Error('Draft panels overlap');
            return [basket.height,box('.kv2-catalogue').height,
                box('.kv2-round-total').bottom,box('.kv2-editor [data-action=send]').bottom,
                document.querySelector('.kv2-draft-line').scrollWidth-document.querySelector('.kv2-draft-line').clientWidth];
        });
        console.log('STATE narrow draft basket, menu, total bottom, send bottom, line overflow',panel);
        await snap('narrow-review');
        assert.ok(panel[0]>=160 && panel[1]===0 && panel[2]<=844 && panel[3]<=844 && !panel[4]);
        await page.keyboard.press('F2');
        await page.waitForSelector('#kv2-search:focus',{timeout:5000});
        await page.$eval('#kv2-search',el=>{el.value='Tea';});
        await page.click(showRound);
        assert.ok(await page.$eval(showRound,el=>el.getAttribute('aria-pressed')==='true'));
        await page.click(showMenu);
        assert.equal(await page.$eval('#kv2-search:focus',el=>el.value),'Tea');
        await page.$eval('#kv2-search',el=>{el.value='';});
        await page.setViewport({width:1366,height:768});
        await page.waitForSelector(switcher,{hidden:true,timeout:5000});
    }
    // Hold the kitchen write at the transport boundary. Never print from the fixture.
    await page.evaluate(()=>{
        const app=window.PosnicPro,post=app.post;
        window.roundProbe={requests:[],restore(){app.post=post;}};
        app.post=function(options,ok,fail){
            if(options.url!=='sales/updateOrder')return post.apply(this,arguments);
            window.roundProbe.requests.push(options.data);
            window.roundProbe.disconnect=()=>fail({responseJSON:{message:'Offline'}});
        };
    });
    const sendRound=async()=>{
        await page.keyboard.down('Control');
        try{await page.keyboard.press('Enter');}finally{await page.keyboard.up('Control');}
    };
    const idleRound=()=>page.waitForFunction(()=>!window.PosnicPro.kot_v2.state.busy,{timeout:8000});
    const submitRound='.kv2-editor [data-action="send"]';
    const discardRound='.kv2-editor [data-action="discard"]';
    assert.equal((await page.$$(discardRound)).length,1);
    await page.click(discardRound);
    await page.waitForSelector('dialog.kv2-dialog [type=submit]:focus',{timeout:5000});
    await page.keyboard.press('Enter');
    await idleRound();
    assert.equal(await page.evaluate(()=>window.PosnicPro.kot_v2.state.draft.items[0].quantity),2);
    await page.$eval('#kv2-search',el=>{el.value='Coffee';el.focus();});
    await sendRound();
    await idleRound();
    assert.deepEqual(await page.$eval('#kv2-search',el=>[el.value,el.selectionStart,el.selectionEnd]),['Coffee',0,6]);
    await page.$eval('#kv2-search',el=>{el.value='';});
    const moved=await tickets.updateOne({_id:target.insertedId},{$set:{table_number:'Temporary 27'}});
    assert.equal(moved.modifiedCount,1);
    try{
        await page.click(submitRound);
        await idleRound();
        assert.deepEqual(await page.evaluate(()=>[window.roundProbe.requests.length,
            !!window.PosnicPro.kot_v2.state.draft.intent]),[0,false]);
    }finally{
        await tickets.updateOne({_id:target.insertedId,table_number:'Temporary 27'},
            {$set:{table_number:selectedOrder.table_number}});
    }
    for(const count of [1,2]){
        await page.click(submitRound);
        await page.waitForFunction(n=>window.roundProbe.requests.length===n,{timeout:8000},count);
        assert.ok(await page.$(submitRound+'[disabled][aria-busy="true"]'));
        await sendRound();
        assert.equal(await page.evaluate(()=>window.roundProbe.requests.length),count);
        await page.evaluate(()=>window.roundProbe.disconnect());
        await idleRound();
        await page.waitForSelector('.kv2-editor [data-action="rebase"]',{timeout:8000});
        assert.ok(await page.$eval(submitRound,b=>!b.disabled && /Retry saved send/i.test(b.textContent)));
    }
    await snap('retry');
    if(!desktop) await page.setViewport({width:390,height:844});
    // ResizeObserver updates the editor height after wrapped banners settle.
    await page.waitForFunction(()=>{
        const view=document.querySelector('.kv2-pending-round');
        if(!view) return false;
        const list=view.querySelector('.kv2-saved-round');
        const heading=list.querySelector('h2').getBoundingClientRect();
        const status=list.querySelector('[role=status]').getBoundingClientRect();
        return Math.abs(heading.left-status.left)<1 && !view.querySelector('input, .kv2-menu, [data-action=qty]') &&
            list.textContent.includes('No sugar') && list.scrollWidth<=list.clientWidth+1 &&
            [...view.querySelectorAll('footer button')].every(b=>{
                const r=b.getBoundingClientRect();
                return r.left>=0 && r.right<=innerWidth && r.bottom<=innerHeight &&
                    b.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
            });
    },{timeout:8000});
    if(!desktop){
        await snap('retry-narrow');
        await page.setViewport({width:1366,height:768});
    }
    assert.ok(await page.evaluate(()=>{
        const probe=window.roundProbe;
        return probe.requests[0]===probe.requests[1] && probe.requests[0].includes('No sugar');
    }));
    // Simulate an accepted write becoming visible after both responses were lost.
    const savedLine=await page.evaluate(()=>window.PosnicPro.kot_v2.state.draft.items[0]);
    const recorded={item_id:savedLine.product_id,line_id:savedLine.line_id,item_quantity:2,
        item_price:savedLine.price,item_name:savedLine.name,item_description:savedLine.item_description};
    const changed=await tickets.updateOne({_id:target.insertedId},{$push:{items:recorded}});
    assert.equal(changed.modifiedCount,1);
    try{
        await page.click('.kv2-editor [data-action="rebase"]');
        await idleRound();
        await page.waitForSelector(ticketTitle+':focus',{timeout:8000});
        assert.deepEqual(await page.evaluate(()=>{
            const {sale,draft}=window.PosnicPro.kot_v2.state;
            return [sale._id,sale.items.at(-1).line_id,draft,window.roundProbe.requests.length];
        }),[String(target.insertedId),savedLine.line_id,null,2]);
    }finally{
        await page.evaluate(()=>window.roundProbe.restore());
        await tickets.updateOne({_id:target.insertedId},{$pull:{items:{line_id:savedLine.line_id}}});
    }
    console.log('STATE round confirmed on review, ticket focused without another send');
    await page.click(addRound);
    await page.waitForSelector('#kv2-search:focus');
    await page.click('.kv2-editor footer [data-action="discard"]');
    await page.waitForSelector(ticketTitle+':focus',{timeout:8000});
    assert.deepEqual(await tickets.findOne({_id:target.insertedId}),selectedOrder);
    console.log('STATE F2 and Add items focused search, keyboard quantity two, empty Escape and explicit discard restored K-204');
    const back='.kv2-heading [data-action="finderBack"]';
    await page.waitForSelector(back,{visible:true,timeout:10000});
    assert.ok(await page.$eval(back,b=>{
        const box=b.getBoundingClientRect();
        return box.height>=44 && box.width>=44 &&
            b.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2));
    }));
    assert.ok(await page.$(back+'[aria-keyshortcuts="Escape"]'));
    await Promise.all([page.waitForNavigation({waitUntil:'domcontentloaded'}),page.keyboard.press('Escape')]);
    await focusOrder('K-204');
    assert.equal(await page.$eval('#table-query',element=>element.value),'k-204');
    assert.equal(await page.$eval(rows+':focus',el=>el.hash),'#/kot_v2/'+target.insertedId);
    assert.equal(await page.evaluate(()=>window.history.state?.posnicTableReturn),undefined);
    assert.equal(await tickets.countDocuments(),count);
    assert.equal((await tickets.findOne({_id:target.insertedId})).payment_status,'Unpaid');
    await snap('resumed');
    console.log('STATE Back restored the same filtered order without a write');
    const reviewStart=Date.now();
    await page.keyboard.press('ArrowRight');
    await page.waitForSelector(sheet+' ol:focus');
    console.log('STATE keyboard ticket review ms',Date.now()-reviewStart);
    assert.ok(await page.$eval(sheet+' header strong',el=>el.textContent.includes('K-204')));
    assert.ok(await page.$eval(sheet+' footer button',b=>!b.disabled));
    const beforeReview=page.url();
    const initialQuantity=selectedOrder.items[0].item_quantity;
    const otherQuantity=Number(initialQuantity)+1;
    const quantityChange=await tickets.updateOne({_id:target.insertedId,'items.0.item_quantity':initialQuantity},
        {$set:{'items.0.item_quantity':otherQuantity}});
    assert.equal(quantityChange.modifiedCount,1);
    const waitForChanged=quantity=>page.waitForFunction(expected=>{
        const dialog=document.querySelector('.table-dishes[open]');
        return dialog?.querySelector('ol:focus li bdi')?.textContent===expected+' ×' &&
            dialog.querySelector('[role=status]').textContent && !dialog.querySelector('footer button').disabled;
    },{timeout:10000},quantity);
    try{
        await page.keyboard.press('Enter');
        await waitForChanged(otherQuantity);
        assert.equal(page.url(),beforeReview);
        assert.equal(await page.$eval(rows+' small bdi',el=>el.firstChild.textContent.trim()),otherQuantity+' ×');
        await snap('changed-dishes');
    }finally{
        const restoredQuantity=await tickets.updateOne({_id:target.insertedId,'items.0.item_quantity':otherQuantity},
            {$set:{'items.0.item_quantity':initialQuantity}});
        assert.equal(restoredQuantity.modifiedCount,1);
    }
    await page.click(sheet+' footer button');
    await waitForChanged(initialQuantity);
    assert.equal(page.url(),beforeReview);
    assert.deepEqual(await tickets.findOne({_id:target.insertedId}),selectedOrder);
    console.log('STATE changed quantity held review on keyboard and pointer, original bill restored');
    await Promise.all([page.waitForNavigation({waitUntil:'domcontentloaded'}),page.keyboard.press('Enter')]);
    const readyAt=Date.now();
    await page.waitForFunction(()=>document.querySelector('.kv2-order h2')?.textContent.includes('Patio [12]'),{timeout:90000});
    console.log('STATE second ticket ready after document load ms',Date.now()-readyAt);
    await page.waitForSelector(ticketTitle+':focus',{timeout:8000});
    console.log('STATE second ticket focus confirmed ms',Date.now()-readyAt);
    const reads=await page.evaluate(id=>{
        const resources=performance.getEntriesByType('resource');
        const matches=path=>resources.filter(entry=>new URL(entry.name).pathname.endsWith('/'+path));
        const list=matches('sales').find(entry=>new URL(entry.name).searchParams.get('limit')==='1000');
        const detail=matches('sales/'+id);
        return {list:!!list,details:detail.length,
            overlap:!!list && !!detail.length && detail[0].startTime<list.responseEnd};
    },String(target.insertedId));
    console.log('STATE ticket reads',JSON.stringify(reads));
    assert.ok(reads.overlap,'selected ticket read starts before the list finishes');
    // A direct ticket skips report work. Opening reports later must still
    // initialize the filters and restore the signed-in branch before use.
    const reports=await page.evaluate(async()=>{
        const selector='#sale_branch_value';
        const pending=document.querySelectorAll('template.pane-defer').length;
        const early=!!document.querySelector(selector);
        await PosnicPro.lazy.load('reports');
        const field=document.querySelector(selector);
        await PosnicPro.lazy.load('reports');
        return {pending,early,active:!!$(field).data('select2'),
            selected:$(field).val(),same:field===document.querySelector(selector),
            count:document.querySelectorAll(selector).length};
    });
    console.log('STATE deferred reports',reports.pending,reports.early,reports.active,reports.same,reports.count);
    assert.ok(reports.pending>0);
    assert.equal(reports.early,false);
    assert.equal(reports.active,true);
    assert.equal(reports.same,true);
    assert.equal(reports.count,1);
    assert.deepEqual(reports.selected,[String(shop._id)]);
    const setupRequests=()=>page.evaluate(()=>performance.getEntriesByType('resource')
        .map(entry=>new URL(entry.name).pathname)
        .filter(path=>/\/(captain\/v1\/table-settings|setting\/getTableOrderAll)$/.test(path)));
    assert.deepEqual(await setupRequests(),[],'ticket entry must not load the table editor');
    const edge=await page.$eval(back,b=>{
        const box=b.getBoundingClientRect();
        return {x:box.right-6,y:box.top+box.height/2,width:box.width};
    });
    await page.mouse.move(edge.x,edge.y);
    await page.mouse.down();
    const pressed=await page.$eval(back,b=>b.getBoundingClientRect().width);
    await Promise.all([page.waitForNavigation({waitUntil:'domcontentloaded'}),page.mouse.up()]);
    assert.equal(pressed,edge.width);
    await focusOrder('K-204');
    assert.equal(await tickets.countDocuments(),count);
    assert.equal((await tickets.findOne({_id:target.insertedId})).payment_status,'Unpaid');
    console.log('STATE Escape and Back edge click both returned to the same unpaid order');

    // Simulate a second till closing only our fixture after the finder has listed it.
    const other=await tickets.findOne({branch_id:shop._id,license:shop.license,
        table_number:base.table_number,sales_id:/K-210$/,floor_closed_at:{$exists:false}});
    assert.ok(other);
    const closedAt=new Date();
    const fixture={_id:target.insertedId,branch_id:shop._id,license:shop.license,payment_status:'Unpaid'};
    const closed=await tickets.updateOne({...fixture,floor_closed_at:{$exists:false}},{$set:{floor_closed_at:closedAt}});
    assert.equal(closed.modifiedCount,1);
    try{
        const status=await page.evaluate(ticket=>new Promise(resolve=>{
            const client=window.PosnicPro;
            client.get({url:'sales/keyboard-preview',data:{kind:'table-orders',ticket,
                expectedUser:client.local.get('userid'),expectedBranch:client.local.get('branch_id_set')},
                quietStatuses:[403,404,409]},()=>resolve(200),xhr=>resolve(xhr.status));
        }),String(target.insertedId));
        assert.equal(status,404);
        console.log('STATE settled ticket rejected from dish review');
        await Promise.all([page.waitForNavigation({waitUntil:'domcontentloaded'}),page.keyboard.press('Enter')]);
        const unavailable='.kv2-unavailable h2:focus';
        await page.waitForSelector(unavailable,{timeout:90000});
        assert.equal(await page.$('.kv2-order button'),null);
        await page.keyboard.press('F2');
        assert.ok(await page.$(unavailable));
        assert.equal(await page.$('#kv2-search'),null);
        await page.keyboard.press('Enter');
        assert.ok(await page.$(unavailable));
        const quantities=await page.$$eval('.kv2-table[data-sale] strong',labels=>labels.map(label=>[
            label.textContent.trim(),label.nextElementSibling.textContent
        ]));
        assert.match(quantities.find(([label])=>label==='12')?.[1] || '',/^4 items/);
        assert.match(quantities.find(([label])=>label==='11')?.[1] || '',/^2 items/);
        console.log('STATE floor excludes cancelled lines and includes dishes beyond the preview');
        await snap('closed-ticket');
        await Promise.all([page.waitForNavigation({waitUntil:'domcontentloaded'}),page.keyboard.press('Escape')]);
        await page.waitForSelector('.table-orders div button:focus');
        assert.equal(await page.$eval('#table-query',el=>el.value),'k-204');
        assert.equal(await page.$(rows),null);
        assert.equal(await tickets.countDocuments(),count);
        assert.deepEqual(await tickets.findOne({_id:other._id}),other);
        console.log('STATE closed ticket returned to the filtered finder and left the other bill unchanged');
    }finally{
        const restored=await tickets.updateOne({...fixture,floor_closed_at:closedAt},{$unset:{floor_closed_at:''}});
        assert.equal(restored.modifiedCount,1);
    }
    // Returning to Settings after a direct ticket must still fetch the active outlet.
    await page.goto(ticketURL,{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>document.querySelector('.kv2-order h2')?.textContent.includes('Patio [12]'),{timeout:90000});
    await page.evaluate(()=>{window.location.hash='#/settings/tableorder';});
    await page.waitForFunction(()=>document.querySelector('#v-pills-tableorder')?.classList.contains('active') &&
        document.querySelector('#save_restaurant_requirements')?.disabled===false &&
        performance.getEntriesByType('resource').some(entry=>new URL(entry.name).pathname.endsWith('/setting/getTableOrderAll')) &&
        Array.isArray(window.PosnicPro.tableOrders.allData),{timeout:45000});
    const requests=await setupRequests();
    assert.ok(requests.some(path=>path.endsWith('/setting/getTableOrderAll')));
    assert.ok(requests.some(path=>path.endsWith('/captain/v1/table-settings')));
    assert.equal(await page.evaluate(()=>window.PosnicPro.local.get('branch_id_set')),String(shop._id));
    assert.equal(await tickets.countDocuments(),count);
    console.log('STATE ticket skipped table editor, Settings restored requirements and table list for active branch');

    // These fields were sized offscreen on ticket entry. Exercise the same
    // customer drawer after changing routes, without saving a customer.
    await page.evaluate(()=>window.PosnicPro.customers.showAdd());
    const countryField='#customer_country';
    await page.waitForFunction(()=>document.querySelector('#customer_country')?.options.length>10,{timeout:15000});
    await page.waitForFunction(()=>document.querySelector('#customer_state')?.options.length>0,{timeout:15000});
    const stateValues=await page.$eval('#customer_state',field=>[
        field.value,field.nextElementSibling.querySelector('.select2-selection__rendered').textContent.trim()
    ]);
    for(const text of stateValues)assert.doesNotMatch(text,/^(null|undefined)$/i);
    console.log('STATE customer region has no missing-value placeholder');
    const previousCountry=await page.$eval(countryField,field=>{
        const panel=field.closest('[role=tabpanel]');
        if(panel?.hidden)document.getElementById(panel.getAttribute('aria-labelledby'))?.click();
        return field.value;
    });
    const picker='#customer_country + .select2-container .select2-selection';
    await page.waitForSelector(picker,{visible:true,timeout:8000});
    const box=await page.$eval(picker,el=>{
        el.scrollIntoView({block:'center'});
        const rect=el.getBoundingClientRect(), host=el.closest('.form-group').getBoundingClientRect();
        return [Math.round(rect.width),Math.round(host.width)];
    });
    console.log('STATE country picker width',...box);
    assert.ok(box[0]>70 && box[0]<=box[1]+1);
    await page.click(picker);
    const countryInput='.select2-container--open .select2-search__field';
    await page.waitForSelector(countryInput+':focus',{timeout:5000});
    await page.keyboard.type('ANAD');
    await page.waitForFunction(()=>document.querySelector('.select2-results__option--highlighted')?.textContent.includes('Canada'),{timeout:5000});
    await page.keyboard.press('Escape');
    assert.equal(await page.$eval(countryField,field=>field.value),previousCountry);
    assert.ok(await page.$('#infobar-settings-sidebar-customer.sidebarshow'),'Escape keeps customer form open');
    assert.equal(await page.$(countryInput),null);
    await page.click(picker);
    await page.waitForSelector(countryInput+':focus',{timeout:5000});
    await page.keyboard.type('anad');
    await page.keyboard.press('Enter');
    assert.equal(await page.$eval(countryField,field=>field.value),'Canada');
    assert.equal(await tickets.countDocuments(),count);
    console.log('STATE customer country partial match, Escape, reopen and keyboard selection passed');
};


async function checkArabicTicket(page,snap){
    const order='.kv2-order',menu='#kv2-actions-menu';
    for(const width of [1366,1024,768,390,320]){
        await page.evaluate(()=>window.scrollTo(0,0));
        await page.setViewport({width,height:width<=390?844:768});
        await page.evaluate(()=>window.scrollTo(0,0));
        await page.waitForFunction(()=>{
            const order=document.querySelector('.kv2-order');
            return order.getBoundingClientRect().width>=620 || order.classList.contains('kv2-compact-bill');
        });
        await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
        const layout=await page.evaluate(()=>{
            const el=sel=>document.querySelector(sel),box=sel=>el(sel).getBoundingClientRect();
            const ticket=box('.kv2-order'),footer=box('.kv2-order>footer'),lines=box('.kv2-lines');
            const rail=box('.leftbar'),pay=box('.kv2-order [data-action=pay]');
            const actions=[...document.querySelectorAll('.kv2-order>footer button,.kv2-order>nav button')].filter(b=>b.offsetWidth);
            return {width:innerWidth,overlap:rail.width?Math.max(box('.rightbar').right,box('.topbar').right)-rail.left:0,
                printed:!!box('.kv2-order [data-action=printBill]').width,
                compact:el('.kv2-order').classList.contains('kv2-compact-bill'),lines:lines.height,payBottom:pay.bottom,
                visible:el('.kv2-order [data-action=pay]').contains(document.elementFromPoint(pay.x+pay.width/2,pay.y+pay.height/2)),
                payment:el('.kv2-order [data-action=pay]').textContent,
                clipped:footer.bottom>ticket.bottom+1 || pay.bottom>footer.bottom || actions.some(b=>b.getBoundingClientRect().left<ticket.left ||
                    b.getBoundingClientRect().right>ticket.right || b.scrollWidth>b.clientWidth+1)};
        });
        console.log('STATE shift ticket',JSON.stringify(layout));
        await snap('ticket-'+width);
        assert.ok(layout.overlap<=1 && !layout.clipped && layout.lines>=100 && layout.lines<=500 && layout.visible);
        assert.equal(layout.payment.trim(),'تحصيل الدفع');
        assert.equal(layout.printed,!layout.compact);
        await page.focus(order+' [data-action=actions]');
        await page.keyboard.press('Enter');
        await page.waitForSelector(menu+' button:focus');
        assert.equal(await page.$$eval(menu+' [data-action=printKOT]',buttons=>buttons.length),Number(layout.compact));
        if(layout.compact){
            assert.ok(await page.$(menu+' [data-action=printBill]:focus'));
            await page.keyboard.press('ArrowDown');
            assert.ok(await page.$(menu+' [data-action=printKOT]:focus'));
            if(width===390)await snap('ticket-print');
        }
        await page.keyboard.press('Escape');
        await page.waitForSelector(order+' [data-action=actions]:focus');
        await page.focus(order+' [data-action=add]');
        await page.keyboard.press('Tab');
        await page.waitForSelector('.kv2-lines button:focus',{timeout:4000});
        const targetVisible=()=>page.evaluate(()=>{
            const button=document.activeElement,r=button.getBoundingClientRect();
            return button.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
        });
        assert.ok(await targetVisible(),'Focused dish control covered at '+width);
        await page.focus(order+' [data-action=pay]');
        assert.ok(await page.evaluate(()=>{
            const button=document.activeElement,r=button.getBoundingClientRect();
            return button.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
        }));
    }
}

async function checkCompactBill(page) {
    const bounds=await page.evaluate(()=>{
        const ticket=document.querySelector('.kv2-order');
        const rect=selector=>ticket.querySelector(selector).getBoundingClientRect();
        const header=rect(':scope > header'),customer=rect(':scope > .kv2-customer');
        const bar=document.querySelector('.topbar-mobile').getBoundingClientRect().bottom;
        const footer=rect(':scope > footer');
        const panel=rect(':scope > .kv2-breakdown');
        const buttons=Array.from(ticket.querySelectorAll('.kv2-bill-actions button,.kv2-customer button'),b=>{
            const r=b.getBoundingClientRect();
            return [r.top,r.bottom].every(y=>b.contains(document.elementFromPoint(r.x+r.width/2,y===r.top?y+2:y-2)));
        });
        return {width:innerWidth,bar,header:header.top,customer:customer.top,customerEnd:customer.bottom,
            action:rect('.kv2-bill-actions').bottom,bottom:panel.bottom,footer:footer.top,buttons};
    });
    console.log('STATE shift compact bill',JSON.stringify(bounds));
    assert.ok(bounds.bar>0 && bounds.buttons.length===3 && bounds.buttons.every(Boolean));
    assert.ok(bounds.customer>=bounds.bar || bounds.customerEnd<=bounds.bar);
    return bounds;
}

async function reviewLongTicket(page,{db,origin,snap,outlet}){
    const sales=db.collection('sales'),now=new Date();
    const bill={branch_id:outlet._id,license:outlet.license,sale_process:'KOT',payment_status:'Unpaid',
        dine_type:'Dine-in',table_number:'Patio 14',sales_id:'K-815',person_count:8,date:now,created_date:now,updated_date:now,
        sales_sub_total:720,discount:25,sales_total:725,charges:[{name:'خدمة التغليف · Packing',amount:30}],
        items:Array.from({length:24},(_,i)=>({item_name:['شاي بالنعناع','காபி','Café au lait','抹茶ラテ'][i%4]+' · SKU-'+(101+i),
            item_quantity:1,item_price:30,line_id:'line'+i}))};
    const ticket=await sales.insertOne(bill);
    await page.evaluate(()=>localStorage.setItem('language_code','ar'));
    await page.goto(origin+'/public/dashboard.html#/kot_v2/'+ticket.insertedId,{waitUntil:'domcontentloaded'});
    await page.waitForSelector('.kv2-order [data-action=pay]',{visible:true,timeout:90000});
    const frame=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    const status=()=>page.evaluate(()=>{
        const current=document.activeElement,rect=current.getBoundingClientRect(),list=document.querySelector('.kv2-lines'),
            bill=document.querySelector('.kv2-breakdown');
        return {action:current.dataset.action || current.tagName,visible:current.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2)),
            offset:list.scrollTop,over:bill.scrollWidth-bill.clientWidth,body:bill.clientHeight,scroll:bill.scrollTop};
    });
    assert.equal(await page.$$eval('.kv2-lines .kv2-line',lines=>lines.length),24);
    for(const width of [1366,1024,768,390,320]){
        await page.setViewport({width,height:width<400?844:768});
        await frame();
        await page.focus('.kv2-lines .kv2-line:last-child [data-action=editLine]');
        await page.keyboard.press('Tab');
        await frame();
        const last=await status();
        await page.keyboard.press('Tab');
        await frame();
        const start=await status();
        await page.keyboard.press('Enter');
        await frame();
        const opened=await status();
        assert.ok(await page.evaluate(()=>{
            const style=getComputedStyle(document.activeElement);
            return style.outlineStyle!=='none' && parseFloat(style.outlineWidth)>=2;
        }));
        await snap('breakdown-'+width);
        if(width<400)await checkCompactBill(page);
        const geometry=await page.evaluate(()=>{
            const bill=document.querySelector('.kv2-breakdown');
            const amounts=Array.from(bill.querySelectorAll('.kv2-bill-summary b'),el=>el.getBoundingClientRect().left);
            const total=document.querySelector('.kv2-order>footer>div').getBoundingClientRect();
            const pay=document.querySelector('.kv2-order>footer [data-action=pay]').getBoundingClientRect();
            return {spread:Math.max(...amounts)-Math.min(...amounts),rows:amounts.length,oneRow:pay.top<total.bottom,
                values:bill.querySelector('.kv2-bill-summary').innerText.replace(/\s/g,'')};
        });
        await page.keyboard.press('Tab');
        await frame();
        const action=await status();
        await page.keyboard.press('Escape');
        await frame();
        assert.ok(await page.$('.kv2-breakdown:not([open]) summary:focus'));
        await page.keyboard.press('Enter');
        await frame();
        assert.equal((await status()).scroll,0);
        await page.keyboard.press('Enter');
        await frame();
        const closed=await status();
        await page.keyboard.down('Shift');
        try{await page.keyboard.press('Tab');}finally{await page.keyboard.up('Shift');}
        await frame();
        const back=await status();
        console.log('STATE shift ledger',width,JSON.stringify({geometry,action,offsets:[last.offset,back.offset],
            focus:[last,start,opened,closed,back].map(x=>x.visible),overflow:opened.over}));
        await snap('last-'+width);
        assert.ok(geometry.spread<1 && geometry.rows>=4 && geometry.oneRow);
        for(const value of ['720.00','25.00','30.00'])assert.ok(geometry.values.includes(value));
        assert.equal(opened.over,0);
        assert.equal(action.action,'charges');
        assert.ok([last,start,opened,action,closed,back].every(x=>x.visible));
        assert.equal(start.action,'SUMMARY');
        assert.equal(closed.action,'SUMMARY');
        assert.equal(back.action,'cancelLine');
        assert.ok(last.offset>0 && Math.abs(back.offset-last.offset)<2);
    }
    assert.deepEqual(await sales.findOne({_id:ticket.insertedId}),bill);
}


async function dropNextPaymentReply(page){
    await page.evaluate(()=>{
        const api=window.PosnicPro,post=api.post;
        api.post=function(options,success,failure,...rest){
            if(!options.url?.endsWith('/tablePayments/record'))
                return post.call(this,options,success,failure,...rest);
            api.post=post;
            return post.call(this,options,()=>failure({status:0}),failure,...rest);
        };
    });
}

async function reviewTwoWindows(page,{preparePage,snap,origin,ticket,read,sales,scope,bill,outlet,db}){
    const original=await read();
    const other=await sales.insertOne({...bill,_id:new outlet._id.constructor(),sales_id:'K-832'});
    const branch={_id:outlet._id,license:outlet.license};
    await db.collection('branches').updateOne(branch,{$set:{printall:true}});
    let peer;
    const requests=[];
    const record='#captain-payments footer [data-action=record]';
    const enter=async(tab,selector)=>{
        await tab.waitForSelector(selector,{visible:true,timeout:20000});
        await tab.focus(selector);
        await tab.keyboard.press('Enter');
    };
    async function review(tab){
        tab.on('request',req=>{
            if(req.url().endsWith('/tablePayments/record'))requests.push('record');
            if(req.url().endsWith('/tablePayments/release'))requests.push('release');
        });
        await tab.waitForSelector('.kv2-order [data-action=pay]',{visible:true,timeout:90000});
        await tab.evaluate(()=>{
            window.receiptCount=0;
            window.PosnicPro.receiptDesigner={...window.PosnicPro.receiptDesigner,
                printSale:async()=>{window.receiptCount++;}};
        });
        await enter(tab,'#kot_v2 [data-action=ticketHistory]');
        await enter(tab,'#view_kothistory [data-ticket-tools] button[aria-label$="K-832"]');
        await enter(tab,'#kot-ticket-actions [data-ticket-action=lang_settlement]');
        await tab.waitForSelector('#cp-received:focus',{timeout:15000});
        await tab.keyboard.type('100');
        await tab.keyboard.press('Enter');
        await tab.waitForSelector('.cp-review h3:focus',{timeout:8000});
        assert.match(await tab.$eval('#captain-payments header',el=>el.innerText),/K-832/);
        assert.match(await tab.$eval('.cp-review',el=>el.innerText),/29[.,]00/);
        await tab.focus(record);
    }
    try{
        await review(page);
        peer=await page.browserContext().newPage();
        await preparePage?.(peer);
        await peer.setViewport({width:1024,height:768});
        await peer.goto(origin+'/public/dashboard.html#/kot_v2/'+ticket.insertedId,{waitUntil:'domcontentloaded'});
        await review(peer);
        const loaded=tab=>tab.evaluate(()=>[window.CaptainPayments.open,PosnicPro.kothistory.proceed,
            PosnicPro.kot_v2.openFromHistory].map(fn=>fn.toString()).join(''));
        assert.ok(await loaded(page)===await loaded(peer),'Both tabs must use the same payment and history modules');
        assert.equal(requests.length,0);
        await peer.keyboard.press('Enter');
        await peer.waitForSelector('.kv2-paid h2',{visible:true,timeout:15000});
        await peer.waitForFunction(()=>window.receiptCount===1,{timeout:5000});
        await page.bringToFront();
        await page.waitForFunction(()=>!document.querySelector('#captain-payments [data-action=record]'),{timeout:5000});
        await page.waitForSelector('#captain-payments .cp-pending h3:focus',{timeout:5000});
        assert.match(await page.$eval('#captain-payments header',el=>el.innerText),/K-832/);
        assert.equal(await page.$('#captain-payments input'),null);
        await snap('peer-protected');
        await page.keyboard.press('Enter');
        await page.keyboard.press('Escape');
        await page.waitForSelector('#captain-payments[open]',{hidden:true});
        await page.waitForFunction(()=>!PosnicPro.kot_v2.state.busy && !PosnicPro.kot_v2.state.sale &&
            !document.querySelector('.kv2-order [data-action=pay]'),{timeout:10000});
        await snap('peer-refreshed');
        assert.deepEqual(requests,['record']);
        assert.equal(await page.evaluate(()=>window.receiptCount),0);
        assert.equal(await peer.evaluate(()=>window.receiptCount),1);
        const paid=await sales.findOne({...scope,_id:other.insertedId});
        assert.equal(paid.payment_status,'Paid');
        assert.equal(paid.captain_payments.length,1);
        assert.deepEqual(await read(),original);
        console.log('STATE shift two reviews, one payment request, one browser receipt invocation, no release');
    }catch(error){
        if(peer && process.env.BOARD)await peer.screenshot({path:process.env.BOARD+'/peer-second.png'});
        await page.bringToFront();
        await snap('peer-failure');throw error;
    }
    finally{
        await peer?.close();
        await db.collection('branches').updateOne(branch,outlet.printall===undefined?{$unset:{printall:''}}:{$set:{printall:outlet.printall}});
    }
}

async function reviewCharges(page,{db,origin,snap,preparePage,outlet}){
    const scope={branch_id:outlet._id,license:outlet.license};
    const taxes=db.collection('grouptax'),sales=db.collection('sales');
    await taxes.insertMany(Array.from({length:52},(_,i)=>({...scope,name:'A fixture '+i,rate:2})));
    const tax=(await taxes.insertOne({...scope,name:'Z GST',rate:5})).insertedId;
    await db.collection('branches').updateOne({_id:outlet._id},{$set:{default_tax:tax}});
    const now=new Date(),item_id=new outlet._id.constructor();
    const line={item_id,item_name:'Tea',item_quantity:2,item_price:30,line_id:'first',item_subtotal:60,total_amount:60,
        pricing:{version:1,item_id:String(item_id),selling_price:30,tax:0,tax_type:'exclusive',
            catalogue_price:30,modifier_delta:0,channel:'counter',source:'catalogue'}};
    const saved={name:'Delivery',amount:10,taxed:true,tax_name:'Old VAT',tax_amount:1,source:'manual'};
    const bill={...scope,sale_process:'KOT',payment_status:'Unpaid',dine_type:'Dine-in',table_number:'815',
        sales_id:'K-831',person_count:2,date:now,created_date:now,updated_date:now,sales_sub_total:60,
        sales_total:71,tax:1,charges:[saved],items:[line]};
    if(process.argv.includes('--note-review')){
        bill.items=Array.from({length:12},(_,i)=>{
            const id=new outlet._id.constructor();
            return {...line,item_id:id,line_id:'dish-'+i,item_name:['قهوة','Café latte','தேநீர்','抹茶'][i%4]+' · SKU-'+(101+i),
                pricing:{...line.pricing,item_id:String(id)},...(i===11?{allergies:['milk'],seat:2}:{})};
        });
        Object.assign(bill,{sales_sub_total:720,extra_discount:10,extra_discount_type:'percent',sale_extra_discount:72,
            sales_total:659,discount_description:'loyalty'});
    }
    const merge=process.argv.includes('--merge-review');
    let destination;
    if(merge || process.argv.includes('--move-review')){
        const tables=Array.from({length:16},(_,i)=>({...scope,tableorder_value:i===0?'815':'Patio '+(100+i),
            capacity:4,max_capacity:4,area:'Terrace'}));
        await db.collection('tableorder').insertMany(tables);
        bill.table_id=String(tables[0]._id);
        if(merge){
            const orders=tables.slice(1).map((table,i)=>({...bill,table_id:String(table._id),
                table_number:table.tableorder_value,sales_id:'K-'+(901+i),person_count:1,
                sales_total:60,tax:0,charges:[]}));
            await sales.insertMany(orders);
            destination=async()=>sales.find({...scope,table_number:'Patio 113'}).toArray();
        }
    }
    if(process.argv.includes('--share-review')){
        const id=new outlet._id.constructor();
        bill.items.push({...line,item_id:id,item_name:'قهوة عربية · Coffee',line_id:'second',item_quantity:1,
            item_price:11.01,item_subtotal:11.01,total_amount:11.01,
            pricing:{...line.pricing,item_id:String(id),selling_price:11.01,catalogue_price:11.01}});
        Object.assign(bill,{sales_sub_total:71.01,sales_total:71.01,tax:0,charges:[]});
    }
    if(process.argv.includes('--guests-review')){
        const table=await db.collection('tableorder').insertOne({...scope,tableorder_value:'815',
            capacity:4,max_capacity:4,area:'Garden'});
        bill.table_id=String(table.insertedId);
        await sales.insertOne({...bill,sales_id:'K-832',person_count:1});
    }
    let team;
    if(process.argv.includes('--handover-review')){
        team=Array.from({length:16},(_,i)=>({...scope,_id:new outlet._id.constructor(),
            activate:true,name:i===13 || i===14?'نور أحمد':'Crew '+(i+1),
            username:'crew'+(i+1)+'@example.invalid',access:{sales:{write:true}}}));
        await db.collection('users').insertMany(team);
        bill.assigned_staff={id:String(team[0]._id),name:team[0].name,at:now};
        await sales.insertOne({...bill,sales_id:'K-832'});
    }
    const sharedRounds=process.argv.includes('--shared-round-review');
    const sharedSpice=process.argv.includes('--shared-spice');
    if(sharedSpice)Object.assign(line,{spice_level:2,allergies:['milk'],allergy_note:'No milk',seat:3,course:'Main'});
    if(sharedRounds)bill.changes=[-60000,0].map(offset=>({
        timestamp:new Date(now.getTime()+offset),
        items:[{...line,item_quantity:1,item_subtotal:30,total_amount:30,process:'add'}]
    }));
    const ticket=await sales.insertOne(bill);
    const read=()=>sales.findOne({...scope,_id:ticket.insertedId});
    await page.evaluate(()=>localStorage.setItem('language_code','ar'));
    await page.setViewport({width:1366,height:768});
    await page.goto(origin+'/public/dashboard.html#/kot_v2/'+ticket.insertedId,{waitUntil:'domcontentloaded'});
    await page.waitForSelector('.kv2-order [data-action=pay]',{visible:true,timeout:90000});
    if(sharedRounds){
        const before=await read();
        const key=k=>page.keyboard.press(k);
        const wait=s=>page.waitForSelector(s,{visible:true,timeout:5000});
        const editor='.kv2-dialog[open]';
        const qty=editor+' [name=qty]';
        const edit='.kv2-order [data-line=c0i0][data-action=editLine]';
        const cancel='.kv2-order [data-line=c1i0][data-action=cancelLine]';
        await wait(cancel);
        await snap('two-rounds');
        await page.focus(edit);
        await key('Enter');
        await wait(qty+':focus');
        await key('ArrowDown');
        await snap('earlier-round');
        console.log('STATE shift earlier',JSON.stringify(await page.$eval(editor,d=>({
            valid:d.querySelector('[name=qty]').validity.valid,reason:d.querySelector('[name=reason]').required,
            cancel:document.querySelectorAll('.kv2-order [data-action=cancelLine]').length
        }))));
        assert.ok(await page.$eval(qty,q=>!q.validity.valid));
        assert.ok(await page.$(editor+' [name=reason]:not(:required)'));
        assert.match(await page.$eval(editor+' [data-dish-error]',el=>el.textContent),/KOT 2/);
        assert.equal(await page.$eval(editor+' .kv2-action-context bdi',el=>el.textContent),'KOT 1');
        assert.match(await page.$eval(editor+' [name=note]',el=>el.parentElement.textContent),/KOT 1 . KOT 2/);
        await key('Escape');
        await wait(edit+':focus');
        assert.equal((await page.$$('.kv2-order [data-action=cancelLine]')).length,1);
        for(const width of [1366,320,390]){
            await page.setViewport({width,height:768});
            await page.focus(edit);
            await key('Tab');
            await wait('.kv2-order [data-action=reviewRound]:focus');
            await key('Enter');
            const target='.kv2-order [data-line=c1i0][data-action=editLine]';
            await wait(target+':focus');
            await snap('review-round-'+width);
            assert.ok(!await page.$(editor));
            assert.ok(await page.$eval(target,el=>{
                const r=el.getBoundingClientRect();
                return [r.top+2,r.bottom-2].every(y=>el.contains(document.elementFromPoint(r.left+r.width/2,y)));
            }));
            await key('Tab');
            await wait(cancel+':focus');
            await key('Enter');
            await wait(qty+':focus');
            assert.ok(await page.$eval(qty,q=>q.validity.valid));
            assert.equal(await page.$eval(editor+' .kv2-action-context bdi',el=>el.textContent),'KOT 2');
            if(width===320)await snap('latest-round-cancel');
            assert.ok(await page.$(editor+' [name=reason]:required'));
            assert.ok(await page.$(editor+' [data-last-dish][hidden]'));
            await key('Escape');
            await wait(cancel+':focus');
        }
        assert.deepEqual(await read(),before);
        const item=await db.collection('items').findOne({name:'Croissant'});
        assert.ok(item);
        await db.collection('items').insertOne({...item,...scope,_id:item_id,name:'Tea',selling_price:30,
            barcodes:[],barcode:'ROUND815',item_code:'ROUND815',spice_choice:sharedSpice});
        await page.evaluate(()=>{
            window.roundPrints=[];
            PosnicPro.kotPrint.afterSave=id=>window.roundPrints.push(String(id));
        });
        if(process.argv.includes('--shared-note')){
            const updates=[];
            const record=req=>{
                if(req.method()==='POST' && new URL(req.url()).pathname.endsWith('/sales/updateOrder'))
                    updates.push(req.method());
            };
            page.on('request',record);
            const note='بدون سكر · T-815';
            await page.focus(edit);
            await key('Enter');
            await wait(qty+':focus');
            await key('Tab');
            await wait(editor+' [name=note]:focus');
            await page.keyboard.sendCharacter(note);
            await snap('edit-shared-note');
            const updated=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/sales/updateOrder') &&
                r.request().method()==='POST',{timeout:12000});
            await page.focus(editor+' [type=submit]');
            await key('Enter');
            const result=await (await updated).json();
            assert.equal(result.type,'success',result.message);
            await wait(edit+':focus');
            await page.waitForFunction(value=>Array.from(document.querySelectorAll('.kv2-order .kv2-line small bdi'))
                .filter(el=>el.textContent===value).length===2,{timeout:8000},note);
            const saved=await read();
            assert.deepEqual(saved.captain_audit.map(entry=>entry.action),['modify']);
            console.log('STATE shift note',saved.sales_total,saved.items[0].item_quantity,
                saved.changes.length,saved.changes.at(-1).items.map(i=>i.process),saved.captain_audit?.length||0,
                await page.$$eval('.kv2-order .kv2-line small bdi',els=>els.map(el=>el.textContent)));
            assert.equal(saved.sales_total,before.sales_total);
            assert.equal(saved.items[0].item_quantity,2);
            assert.equal(saved.items[0].item_description,note);
            assert.equal(saved.changes.length,before.changes.length+1);
            assert.deepEqual(saved.changes.at(-1).items.map(i=>i.process),['amend']);
            assert.deepEqual(await page.evaluate(()=>window.roundPrints),[String(ticket.insertedId)]);
            await page.evaluate(()=>PosnicPro.kot_v2.refresh());
            await wait(edit);
            assert.deepEqual(await page.$$eval('.kv2-order .kv2-line small bdi:first-child',els=>els.map(el=>el.textContent)),[note,note]);
            await page.focus(edit);
            await key('Enter');
            await wait(qty+':focus');
            assert.equal(await page.$eval(editor+' [name=note]',el=>el.value),note);
            await snap('saved-shared-note');
            await key('Enter');
            await wait(edit+':focus');
            const unchanged=await read();
            console.log('STATE shift repeat',updates.length,await page.evaluate(()=>window.roundPrints.length),unchanged.changes.length);
            assert.equal(updates.length,1);
            assert.deepEqual(unchanged,saved);
            assert.deepEqual(await page.evaluate(()=>window.roundPrints),[String(ticket.insertedId)]);
            // Clear the instruction from the other round. Empty is a deliberate amendment.
            const second='.kv2-order [data-line=c1i0][data-action=editLine]';
            await page.focus(second);
            await key('Enter');
            await wait(qty+':focus');
            await key('Tab');
            await wait(editor+' [name=note]:focus');
            await page.keyboard.down('Control');
            try{await key('a');}finally{await page.keyboard.up('Control');}
            await key('Backspace');
            const clearing=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/sales/updateOrder') &&
                r.request().method()==='POST',{timeout:12000});
            await page.focus(editor+' [type=submit]');
            await key('Enter');
            const clearReply=await (await clearing).json();
            assert.equal(clearReply.type,'success',clearReply.message);
            await page.waitForFunction(()=>document.querySelectorAll('.kv2-order .kv2-line').length===2 &&
                !Array.from(document.querySelectorAll('.kv2-order .kv2-line small bdi')).some(el=>el.textContent.includes('T-815')),{timeout:8000});
            await wait(second+':focus');
            await snap('note-cleared');
            const cleared=await read();
            page.off('request',record);
            assert.equal(updates.length,2);
            assert.equal(cleared.items[0].item_description,'');
            assert.equal(cleared.items[0].item_quantity,2);
            assert.equal(cleared.sales_total,before.sales_total);
            assert.deepEqual(cleared.captain_audit.map(entry=>entry.action),['modify','modify']);
            assert.equal(cleared.changes.length,before.changes.length+2);
            assert.deepEqual(cleared.changes.at(-1).items.map(i=>[i.process,i.item_description]),[['amend','']]);
            assert.deepEqual(await page.evaluate(()=>window.roundPrints),Array(2).fill(String(ticket.insertedId)));
            console.log('STATE shift cleared',updates.length,cleared.sales_total,cleared.items[0].item_quantity);
            if(sharedSpice){
                await page.setViewport({width:1366,height:768});
                const levels=()=>page.$$eval('.kv2-order .kv2-line [data-spice]',els=>els.map(el=>el.textContent));
                assert.equal((await levels()).length,2);
                await page.focus('.kv2-order [data-line=c1i0][data-action=again]');
                await key('Enter');
                await wait(qty+':focus');
                assert.match(await page.$eval(editor+' [data-spice]',el=>el.textContent),/2\/3/);
                await snap('spice-repeat');
                await key('Enter');
                await wait('.kv2-draft-line [data-spice]');
                await page.focus('.kv2-draft-line [data-action=draftNote]');
                await key('Enter');
                await wait(editor+' [name=note]:focus');
                assert.equal(await page.$(editor+' [data-template="Less spicy"]'),null);
                await snap('spice-draft');
                await key('Escape');
                await wait('.kv2-draft-line [data-action=draftNote]:focus');
                const sent=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/sales/updateOrder') &&
                    r.request().method()==='POST',{timeout:12000});
                await page.keyboard.down('Control');
                try{await key('Enter');}finally{await page.keyboard.up('Control');}
                const response=await (await sent).json();
                assert.equal(response.type,'success',response.message);
                await page.waitForFunction(()=>!PosnicPro.kot_v2.state.draft && !PosnicPro.kot_v2.state.busy,{timeout:10000});
                const repeated=await read();
                console.log('STATE shift repeat stored',repeated.items.map(i=>[i.item_quantity,i.spice_level]),repeated.sales_total);
                assert.deepEqual(repeated.items.map(i=>[i.item_quantity,i.spice_level]),[[2,2],[1,2]]);
                assert.equal(repeated.sales_total,101);
                assert.equal(repeated.changes.at(-1).items[0].spice_level,2);
                await page.evaluate(()=>PosnicPro.kot_v2.refresh());
                assert.equal((await levels()).length,3);
                await snap('spice-saved');
                const result=await page.evaluate(async id=>{
                    const call=body=>new Promise((resolve,reject)=>PosnicPro.post({url:'sales/'+id+'/kotPrint',data:JSON.stringify(body)},
                        r=>r.type==='success'?resolve(r.data):reject(Error('Kitchen reservation failed')),()=>reject(Error('Print request failed'))));
                    const claim=await call({action:'prepare'});
                    if(claim.state!=='ready')throw Error('Expected a ready kitchen ticket');
                    try{
                        const html=PosnicPro.kotPrint.render(claim.sale,'58');
                        const doc=new DOMParser().parseFromString(html,'text/html');
                        return {updates:claim.sale.print_jobs.flatMap(job=>job.items).filter(i=>i.instruction_only).length,
                            warnings:doc.querySelectorAll('.warning').length,latest:doc.querySelector('section:last-child').textContent};
                    }finally{await call({action:'release',token:claim.token});}
                },String(ticket.insertedId));
                assert.equal(result.updates,2);
                assert.ok(result.warnings>=3);
                assert.match(result.latest,/No milk/);
                assert.match(result.latest,/2\/3/);
                assert.equal((await read()).kot_claimed_by,'');
                console.log('STATE shift kitchen amendments and repeat verified, reservation released');
            }
            return;
        }
        await key('Enter');
        await wait(qty+':focus');
        await page.type(editor+' [name=reason]','One fewer tea');
        const reduction=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/sales/updateOrder') &&
            r.request().method()==='POST',{timeout:12000});
        await page.focus(editor+' [type=submit]');
        await key('Enter');
        const reply=await (await reduction).json();
        assert.equal(reply.type,'success',reply.message);
        await page.waitForSelector(cancel,{hidden:true,timeout:8000});
        await wait(edit);
        await wait('.kv2-order .kv2-round:focus');
        assert.match(await page.$eval('.kv2-round:focus',el=>el.textContent),/KOT 1/);
        await snap('remaining-round');
        assert.ok(await page.$eval('.kv2-round:focus',el=>{
            const style=getComputedStyle(el),r=el.getBoundingClientRect();
            return style.outlineStyle==='solid' && parseFloat(style.outlineWidth)>=2 &&
                el.contains(document.elementFromPoint(r.left+r.width/2,r.top+2));
        }));
        const saved=await read();
        console.log('STATE shift reduced',saved.sales_total,saved.items[0].item_quantity,
            await page.evaluate(()=>document.activeElement.dataset.action));
        assert.equal(saved.sale_process,'KOT');
        assert.equal(saved.items[0].item_quantity,1);
        assert.equal(saved.sales_total,41);
        assert.equal(saved.captain_audit.length,1);
        assert.equal(saved.captain_audit[0].reason,'One fewer tea');
        assert.deepEqual(await page.evaluate(()=>window.roundPrints),[String(ticket.insertedId)]);
        await wait('.kv2-order [data-line=c0i0][data-action=cancelLine]');
        return;
    }
    if(process.argv.includes('--history-windows'))
        return reviewTwoWindows(page,{preparePage,snap,origin,ticket,read,sales,scope,bill,outlet,db});
    if(process.argv.includes('--history-collect')){
        const interrupt=process.argv.includes('--ticket-recovery');
        if(interrupt)await page.setViewport({width:390,height:768});
        await sales.updateOne({...scope,_id:ticket.insertedId},{$set:{
            'items.0.item_quantity':1,'items.0.item_subtotal':30,'items.0.total_amount':30,sales_sub_total:30,sales_total:41
        }});
        const before=await read();
        const other=await sales.insertOne({...bill,_id:new outlet._id.constructor(),sales_id:'K-832'});
        const key=k=>page.keyboard.press(k);
        const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:12000});
        const trigger=async selector=>{await wait(selector);await page.focus(selector);await key('Enter');};
        const record='#captain-payments footer [data-action=record]';
        let records=0;
        page.on('request',r=>{if(r.url().endsWith('/tablePayments/record'))records++;});
        await trigger('#kot_v2 [data-action=ticketHistory]');
        const tools='#view_kothistory [data-ticket-tools] button[aria-label$="K-832"]';
        await wait(tools);
        assert.equal(await page.$$eval('#view_kothistory thead [data-ticket-summary]',nodes=>nodes.length),1);
        const summaries=await page.$$eval('#view_kothistory tbody tr[data-table-number="815"]',rows=>rows.map(row=>{
            const summary=row.querySelector('[data-ticket-summary]');
            const box=summary.getBoundingClientRect();
            return [row.querySelector('[data-ticket-view]').textContent,
                ...Array.from(summary.querySelectorAll('bdi'),el=>el.textContent),
                box.width>0 && box.left>=0 && box.right<=innerWidth];
        }).sort());
        const amounts=await page.evaluate(()=>[41,71].map(v=>PosnicPro.kot.tableFormat().money(v)));
        assert.deepEqual(summaries,[['K-831','1',amounts[0],true],['K-832','2',amounts[1],true]]);
        await snap('ticket-list');
        assert.ok(await page.$eval('#view_kothistory tbody [data-ticket-summary] span',el=>{
            const r=el.getBoundingClientRect();
            return r.top>=0 && r.bottom<=innerHeight && el.scrollWidth<=el.clientWidth+1 &&
                el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
        }));
        await trigger(tools);
        await wait('#kot-ticket-actions[open] [data-ticket-action=lang_view]:focus');
        assert.ok(await page.$eval('#kot-ticket-title',(el,amount)=>el.textContent.includes(amount),amounts[1]));
        await snap('ticket-choices');
        if(process.argv.includes('--history-kitchen')){
            const target={...scope,_id:other.insertedId};
            await sales.updateOne(target,{$set:{changes:[{timestamp:now,items:[{...line,process:'add'}]}],
                last_printed_change_index:-1,kitchen_printed:false}});
            const dialog='#kot-print-confirm[open]';
            const resume='#kot-history-print-feedback button.btn-outline-primary';
            const operations=[];
            page.on('request',r=>{
                if(r.url().endsWith('/kotPrint'))operations.push(JSON.parse(r.postData()).action);
            });
            await page.evaluate(()=>{
                if(window.electronAPI)throw Error('Web fixture required');
                window.probeJobs=[];
                window.electronAPI={kot:{printTicket:async ticket=>{
                    window.probeJobs.push({id:ticket.sales_id,table:ticket.table_number,
                        hasPrice:ticket.sales_total!==undefined || ticket.items.some(line=>line.item_price!==undefined)});
                    return {available:true,pending:true};
                }}};
            });
            try {
                await trigger('#kot-ticket-actions [data-ticket-action=lang_kot_print_button]');
                await wait(resume);
                assert.ok(await page.$eval('#kot-history-print-feedback',el=>{
                    const text=el.querySelector('span').getBoundingClientRect();
                    const ticket=el.querySelector('bdi').getBoundingClientRect();
                    return !el.textContent.includes('Queued') && el.textContent.includes('K-832') &&
                        (text.right<ticket.left || ticket.right<text.left || text.bottom<ticket.top || ticket.bottom<text.top);
                }));
                await snap('kitchen-pending');
                await trigger(resume);
                await wait(dialog+' h3:focus');
                assert.match(await page.$eval(dialog+' h3',el=>el.textContent),/K-832/);
                await key('Enter');
                await wait(dialog+' h3:focus');
                await snap('kitchen-check');
                await key('Escape');
                await wait(resume+':focus');
                assert.ok(!(await sales.findOne(target)).kitchen_printed);
                await snap('kitchen-resume');
                if(process.argv.includes('--kitchen-floor')){
                    await trigger('#kothistory [data-return-order]');
                    const floor='#kot_v2 #kot-floor-print-feedback';
                    const refresh='#kot_v2 [data-action=refresh]';
                    await wait(floor+' button');
                    await page.waitForFunction(()=>!PosnicPro.kot_v2.state.busy,{timeout:10000});
                    await trigger(refresh);
                    await page.waitForFunction(()=>!PosnicPro.kot_v2.state.busy,{timeout:10000});
                    await wait(floor+' button');
                    assert.equal(await page.$$eval(floor+' button',els=>els.length),1);
                    assert.match(await page.$eval(floor,el=>el.textContent),/K-832/);
                    assert.deepEqual(operations.filter(a=>a!=='renew'),['prepare']);
                    await page.focus(floor+' button');
                    assert.ok(await page.$eval(floor+' button',el=>{
                        const r=el.getBoundingClientRect();
                        return r.top>=0 && r.left>=0 && r.right<=innerWidth && r.bottom<=innerHeight &&
                            el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
                    }));
                    await snap('kitchen-floor');
                    const pay='#kot_v2 .kv2-order [data-action=pay]';
                    assert.ok(await page.$eval(pay,el=>{
                        const r=el.getBoundingClientRect();
                        return r.top>=0 && r.bottom<=innerHeight && [r.top+2,r.bottom-2].every(y=>
                            el.contains(document.elementFromPoint(r.left+r.width/2,y)));
                    }));
                    await page.evaluate(()=>PosnicPro.kot_v2.refresh());
                    await wait(floor+' button:focus');
                    const visibility=[];
                    for(const width of [1024,320,360,390,1366]){
                        await page.setViewport({width,height:768});
                        await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))));
                        const metrics=await page.evaluate((floor,pay)=>{
                            const hit=selector=>{
                                const el=document.querySelector(selector);
                                const r=el.getBoundingClientRect();
                                const visible=r.width>0 && r.height>0 && r.left>=0 && r.right<=innerWidth &&
                                    r.top>=0 && r.bottom<=innerHeight && [r.top+2,r.bottom-2].every(y=>
                                        el.contains(document.elementFromPoint(r.left+r.width/2,y)));
                                return [visible,Math.round(r.top),Math.round(r.bottom)];
                            };
                            return {width:innerWidth,overflow:document.documentElement.scrollWidth-innerWidth,
                                focus:document.activeElement.matches(floor+' button'),print:hit(floor+' button'),pay:hit(pay),add:hit('#kot_v2 .kv2-order [data-action=add]')};
                        },floor,pay);
                        visibility.push(metrics);
                        if(width!==1366)await snap('kitchen-floor-'+width);
                        if(width<=390){
                            const times=await page.$$eval('#kot_v2 .kv2-heading small bdi, #kot_v2 .kv2-order > header small, #kot_v2 .kv2-round small',
                                els=>els.map(el=>el.textContent));
                            console.log('STATE floor clocks',JSON.stringify(times));
                            assert.ok(times.length>=3 && times.every(value=>/[0-9٠-٩]+:[0-9٠-٩]+/.test(value)));
                            assert.doesNotMatch(times.join(' '),/\b(?:am|pm)\b/i);
                            await page.focus('#kot_v2 .kv2-order [data-action=add]');
                            await key('Tab');
                            await snap('kitchen-dish-focus-'+width);
                            const round=await page.$eval('#kot_v2 .kv2-round',el=>{
                                const r=el.getBoundingClientRect();
                                return el.contains(document.elementFromPoint(r.left+r.width/2,r.top+2));
                            });
                            console.log('STATE shift round',width,round);
                            metrics.round=round;
                            const dish='#kot_v2 .kv2-line';
                            const actions=await page.$eval(dish,row=>Array.from(row.querySelectorAll('button'))
                                .filter(el=>!el.disabled && el.getClientRects().length).map(el=>el.dataset.action));
                            assert.equal(actions[0],'again');
                            assert.ok(actions.includes('editLine') && actions.includes('cancelLine'));
                            for(const [index,action] of actions.entries()){
                                if(index)await key('Tab');
                                assert.ok(await page.$eval(dish,(row,action)=>{
                                    const el=document.activeElement;
                                    const r=el.getBoundingClientRect();
                                    return row.contains(el) && el.dataset.action===action &&
                                        [r.top+2,r.bottom-2].every(y=>el.contains(document.elementFromPoint(r.left+r.width/2,y)));
                                },action),width+' '+action);
                                if(!['editLine','cancelLine'].includes(action))continue;
                                const source=await page.evaluateHandle(()=>document.activeElement);
                                const editor='.kv2-dialog[open]';
                                const qty=editor+' [name=qty]';
                                await key('Enter');
                                await wait(qty+':focus');
                                if(action==='editLine')await key('ArrowDown');
                                await wait(editor+' [data-last-dish]:not([hidden])');
                                await snap('dish-'+action+'-'+width);
                                const preview=await page.$eval(editor,d=>{
                                    const q=d.querySelector('[name=qty]');
                                    const before=q.value;
                                    const reason=d.querySelector('[name=reason]');
                                    const visible=el=>{
                                        const r=el.getBoundingClientRect();
                                        return r.width>0 && r.left>=0 && r.right<=innerWidth &&
                                            [r.top+2,r.bottom-2].every(y=>el.contains(document.elementFromPoint(r.left+r.width/2,y)));
                                    };
                                    return {before,reason:reason.required && visible(reason),save:visible(d.querySelector('[type=submit]')),
                                        overflow:d.scrollWidth-d.clientWidth,title:document.getElementById(d.getAttribute('aria-labelledby'))===d.querySelector('h3')};
                                });
                                await key('ArrowUp');
                                preview.valid=await page.$eval(qty,q=>q.validity.valid);
                                console.log('STATE dish preview',width,action,JSON.stringify(preview));
                                assert.ok(preview.title && preview.save && preview.reason && !preview.overflow);
                                assert.equal(preview.valid,action==='editLine');
                                if(action==='cancelLine'){
                                    await snap('dish-correction-'+width);
                                    assert.ok(await page.$eval(editor+' [data-dish-error] > bdi',range=>{
                                        const boxes=Array.from(range.children,el=>el.getBoundingClientRect());
                                        return boxes.length===3 && boxes[0].right<boxes[1].left &&
                                            boxes[1].right<boxes[2].left && boxes[2].right<=innerWidth;
                                    }));
                                    await key('Enter');
                                    await wait(qty+':focus');
                                    await wait(editor+' [data-dish-error]:not([hidden])');
                                    await key('ArrowDown');
                                    assert.ok(await page.$eval(qty,q=>q.validity.valid && q.getAttribute('aria-invalid')==='false'));
                                }
                                await key('Escape');
                                await page.waitForSelector(editor,{hidden:true,timeout:4000});
                                assert.ok(await page.evaluate(el=>el===document.activeElement,source));
                                await source.dispose();
                            }
                            await page.focus(floor+' button');
                            await page.evaluate(()=>window.scrollTo({top:0,behavior:'instant'}));
                        }
                    }
                    console.log('STATE shift toolbar visibility',JSON.stringify(visibility));
                    assert.ok(visibility.every(v=>v.focus && v.print[0] && v.overflow<=1));
                    assert.ok(visibility.every(v=>v.pay[0] && v.add[0] && v.round!==false));
                }
                await key('Enter');
                await wait(dialog+' h3:focus');
                await key('Tab');
                await wait(dialog+' button:first-of-type:focus');
                const reply=page.waitForResponse(r=>r.url().endsWith('/kotPrint'),{timeout:12000});
                await key('Enter');
                assert.equal((await (await reply).json()).data.state,'printed');
                await page.waitForSelector(dialog,{hidden:true,timeout:5000});
                assert.equal((await sales.findOne(target)).kitchen_printed,true);
                assert.deepEqual(await read(),before);
                assert.deepEqual(operations.filter(a=>a!=='renew'),['prepare','confirm']);
                assert.equal(operations[1],'renew');
                if(!process.argv.includes('--kitchen-floor')) assert.deepEqual(operations,['prepare','renew','confirm']);
                assert.equal(await page.$('#kot-floor-print-feedback button'),null);
                assert.deepEqual(await page.evaluate(()=>window.probeJobs),[{id:'K-832',table:'815',hasPrice:false}]);
                await snap('kitchen-confirmed');
                console.log('STATE shift kitchen pending, Enter and Escape safe, single explicit confirmation');
            } catch(error) {
                await snap('kitchen-failure');
                throw error;
            } finally {await page.evaluate(()=>{delete window.electronAPI;});}
            return;
        }
        if(process.argv.includes('--history-bill')){
            const original=await sales.findOne({...scope,_id:other.insertedId});
            await page.evaluate(()=>{
                const p=PosnicPro;
                const proof=window.billProof={ready:p.waitForPrintAssets,after:p.afterPrint,calls:[],clears:0};
                p.afterPrint=()=>proof.clears++;
                p.waitForPrintAssets=async function(doc){
                    doc.defaultView.print=()=>{
                        proof.calls.push(doc.body.innerText);
                        doc.defaultView.onafterprint();
                    };
                    await proof.ready.call(p,doc);
                    await new Promise(resolve=>proof.release=resolve);
                };
            });
            try {
                await trigger('#kot-ticket-actions [data-ticket-action=lang_print_bill]');
                await wait(tools+'[aria-busy=true]:focus');
                await key('Enter');
                assert.equal(await page.$('#kot-ticket-actions[open]'),null);
                await page.waitForFunction(()=>!!window.billProof.release,{timeout:12000});
                await page.evaluate(()=>window.billProof.release());
                await page.waitForFunction(()=>!PosnicPro.kothistory.viewLoading,{timeout:12000});
                await wait(tools+':focus');
                const proof=await page.evaluate(()=>({calls:billProof.calls,clears:billProof.clears}));
                assert.equal(proof.calls.length,1);
                assert.equal(proof.clears,0);
                assert.match(proof.calls[0],/71[.,]00/);
                assert.doesNotMatch(proof.calls[0],/K-831|41[.,]00/);
                assert.deepEqual(await sales.findOne({...scope,_id:other.insertedId}),original);
                assert.deepEqual(await read(),before);
                await snap('ticket-bill-return');
                console.log('STATE shift bill sent once, no workspace reset, both tickets intact');
            } catch(error) {
                await snap('ticket-print-error');
                throw error;
            } finally {
                await page.evaluate(()=>{
                    PosnicPro.waitForPrintAssets=window.billProof.ready;
                    PosnicPro.afterPrint=window.billProof.after;
                    window.billProof.release?.();
                });
            }
            return;
        }
        await trigger('#kot-ticket-actions [data-ticket-action=lang_settlement]');
        try{
            await wait('#cp-received:focus');
            assert.match(await page.$eval('#captain-payments header',el=>el.innerText),/K-832/);
            assert.equal(Number(await page.$eval('#cp-received',el=>el.value)),71);
            assert.deepEqual(await read(),before);
            await snap('ticket-cash');
            await page.keyboard.type('100');
            await key('Enter');
            await wait('.cp-review h3:focus');
            assert.match(await page.$eval('.cp-review',el=>el.innerText),/29[.,]00/);
            await snap('ticket-confirm');
            assert.equal(records,0);
            if(interrupt)await dropNextPaymentReply(page);
            const confirmation=page.waitForResponse(r=>r.url().endsWith('/tablePayments/record'),{timeout:12000});
            await trigger(record);
            const result=await confirmation;
            assert.equal(result.status(),200);
            const response=await result.json();
            assert.equal(response.payments.length,1);
            assert.equal(response.payments[0].changeMinor,2900);
            assert.equal(response.dueMinor,0);
            if(interrupt){
                await wait('.cp-pending h3:focus');
                await snap('ticket-pending');
                await page.reload({waitUntil:'domcontentloaded'});
                const resume='#kot_v2 [data-action=resumePayment]';
                await page.waitForSelector(resume,{visible:true,timeout:70000});
                assert.match(await page.$eval(resume,b=>b.innerText),/K-832/);
                await page.waitForFunction(selector=>{
                    const button=document.querySelector(selector);
                    if(!button || document.getElementById('posnic_boot_help'))return false;
                    const r=button.getBoundingClientRect();
                    return r.right<=innerWidth+1 && r.left>=-1 &&
                        button.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
                },{timeout:10000},resume);
                await snap('ticket-reopen');
                await trigger(resume);
                await wait('.cp-pending h3:focus');
                assert.equal(records,1);
                assert.equal(await page.$eval('#captain-payments',d=>d.getAttribute('aria-label')),'تفاصيل الدفع');
                assert.equal(await page.$('#captain-payments input'),null);
                await snap('ticket-retry');
                const resend=page.waitForResponse(r=>r.url().endsWith('/tablePayments/record'),{timeout:12000});
                await trigger(record);
                const retried=await resend;
                assert.ok(retried.request().postData()===result.request().postData());
                const replay=await retried.json();
                assert.equal(replay.confirmed,response.confirmed);
                assert.deepEqual(replay.payments,response.payments);
                console.log('STATE shift single bill confirmed after reload with identical request');
            }
            await wait('.kv2-paid h2:focus');
            assert.equal(await page.$('[data-action=resumePayment]'),null);
            assert.match(await page.$eval('.kv2-paid',el=>el.innerText),/K-832/);
            await page.waitForFunction(()=>!document.querySelector('#captain-payments[open]'),{timeout:10000});
            const paid=await sales.findOne({...scope,_id:other.insertedId});
            assert.equal(paid.payment_status,'Paid');
            assert.equal(paid.captain_payments.length,1);
            assert.equal(Number(paid.sales_total),71);
            assert.equal(records,interrupt?2:1);
            assert.deepEqual(await read(),before);
            assert.equal(await page.$('#posnic_boot_help'),null);
            await snap('ticket-collected');
        }catch(error){await snap('ticket-failure');throw error;}
        return;
    }
    if(process.argv.includes('--history-edit')){
        const before=await read();
        const product=await db.collection('items').findOne({name:'Croissant'});
        assert.ok(product);
        await db.collection('items').insertOne({...product,...scope,_id:item_id,name:'Tea',selling_price:30,
            barcodes:[],barcode:'TICKET816',item_code:'TICKET816'});
        const other=await sales.insertOne({...bill,_id:new outlet._id.constructor(),table_number:'816',sales_id:'K-832'});
        const key=k=>page.keyboard.press(k);
        const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:10000});
        await page.focus('#kot_v2 [data-action=ticketHistory]');
        await key('Enter');
        const tools='#view_kothistory tr[data-table-number="816"] [data-ticket-tools] button';
        await wait(tools);
        await page.focus(tools);
        await key('Enter');
        await wait('#kot-ticket-actions[open] [data-ticket-action=lang_view]:focus');
        await key('Tab');
        await wait('#kot-ticket-actions[open] [data-ticket-action=lang_edit_kot]:focus');
        await key('Enter');
        await wait('.kv2-order [data-action=editLine]:focus');
        assert.equal(await page.evaluate(()=>String(PosnicPro.kot_v2.state.sale._id)),String(other.insertedId));
        await key('Enter');
        const qty='dialog[open] [name=qty]';
        await wait(qty+':focus');
        await snap('activity-edit');
        await page.keyboard.down('Control');await key('a');await page.keyboard.up('Control');
        await key('3');
        assert.equal(await page.$eval('dialog[open] [type=submit]',button=>button.textContent),'قم بالمراجعة قبل الإرسال');
        await snap('activity-increase');
        await key('Enter');
        await wait('.kv2-editor [data-action=send]');
        const delta=await page.evaluate(()=>PosnicPro.kot_v2.state.draft.items.map(item=>item.quantity));
        assert.deepEqual(delta.map(Number),[1]);
        const total=order=>order.items.reduce((sum,item)=>sum+Number(item.item_quantity),0);
        assert.equal(total(await sales.findOne({...scope,_id:other.insertedId})),2);
        await snap('activity-round');
        const round=()=>page.evaluate(()=>JSON.stringify(PosnicPro.kot_v2.state.draft));
        const originalRound=await round();
        const activate=async selector=>{await wait(selector);await page.focus(selector);await key('Enter');};
        await activate('.kv2-heading [data-action=expand]');
        await activate('#kot_v2 [data-action=ticketHistory]');
        await activate('#view_kothistory tr[data-table-number="815"] [data-ticket-tools] button');
        await wait('#kot-ticket-actions[open] [data-ticket-action=lang_view]:focus');
        await key('Tab');await key('Enter');
        await wait('#kothistory [data-round-review]');
        await wait('#kothistory [data-return-order]:focus');
        assert.equal(await round(),originalRound);
        await snap('activity-protected');
        for (const action of ['lang_add_item','lang_add_discount','lang_cancel_order']) {
            await activate('#view_kothistory tr[data-table-number="815"] [data-ticket-tools] button');
            await activate('#kot-ticket-actions[open] [data-ticket-action='+action+']');
            await wait('#kothistory [data-return-order]:focus');
            assert.equal(await round(),originalRound);
            assert.deepEqual(await read(),before);
        }
        await key('Enter');
        await wait('.kv2-editor [data-action=send]');
        await page.waitForFunction(()=>!PosnicPro.kot_v2.state.busy,{timeout:10000});
        assert.equal(await round(),originalRound);
        await page.keyboard.down('Control');await key('Enter');await page.keyboard.up('Control');
        await page.waitForFunction(()=>!PosnicPro.kot_v2.state.busy,{timeout:12000});
        await snap('activity-after-send');
        await page.waitForFunction(()=>!PosnicPro.kot_v2.state.draft &&
            PosnicPro.kot_v2.state.sale?.items.reduce((sum,line)=>sum+Number(line.item_quantity),0)===3,{timeout:10000});
        const changed=await sales.findOne({...scope,_id:other.insertedId});
        assert.equal(total(changed),3);
        assert.equal(Number(changed.sales_total),101);
        assert.equal(Number(changed.tax),1);
        assert.deepEqual(await read(),before);
        await snap('activity-amended');
        for (const action of ['lang_add_discount','lang_add_item']) {
            await activate('#kot_v2 [data-action=ticketHistory]');
            await activate(tools);
            await activate('#kot-ticket-actions[open] [data-ticket-action='+action+']');
            const adding=action==='lang_add_item';
            await wait(adding?'#kv2-search:focus':'.kv2-discount-dialog[open] [name=amount]:focus');
            assert.equal(await page.evaluate(()=>String(PosnicPro.kot_v2.state.sale._id)),String(other.insertedId));
            await snap('activity-'+action);
            await key('Escape');
            await wait('.kv2-order [data-action=editLine]');
            assert.deepEqual(await sales.findOne({...scope,_id:other.insertedId}),changed);
            assert.deepEqual(await read(),before);
        }
        const dialog='#kot-history-detail[open]',confirm=dialog+' [data-confirm-cancel]';
        const review=async()=>{
            await activate('#kot_v2 [data-action=ticketHistory]');
            await activate(tools);
            await activate('#kot-ticket-actions[open] [data-ticket-action=lang_cancel_order]');
            await wait(dialog+' header button:focus');
            assert.equal(await page.$eval(dialog+' h2',el=>el.textContent),'K-832');
            const date=await page.$eval(dialog+' dl div:last-child dd',el=>el.textContent);
            assert.doesNotMatch(date,/[A-Za-z]/);
            assert.match(date,/[\u0600-\u06ff0-9]/);
            assert.equal(await page.$eval(dialog+' [data-ticket-total] bdi',el=>el.textContent),
                await page.evaluate(()=>PosnicPro.kot.tableFormat(PosnicPro.kot_v2.state.sale).money(101)));
        };
        await review();
        await key('Escape');
        await wait('.kv2-order [data-action=actions]:focus');
        assert.deepEqual(await sales.findOne({...scope,_id:other.insertedId}),changed);
        await review();
        await activate(confirm);
        await wait(dialog+' textarea:required:focus[aria-invalid=true]');
        await wait('#kot-cancel-feedback');
        await page.keyboard.press('Space');
        assert.ok(await page.$eval('#kot-cancel-feedback',el=>el.textContent.trim()));
        await snap('activity-cancel-required');
        await page.keyboard.type('Duplicate');
        assert.equal(await page.$eval('#kot-cancel-feedback',el=>el.textContent),'');
        assert.equal(await page.$(dialog+' [aria-invalid=true]'),null);
        await snap('activity-cancel-review');
        await page.evaluate(()=>{
            const print=PosnicPro.kotPrint;
            window.activityPrint={saved:print.afterSave,ids:[]};
            print.afterSave=id=>window.activityPrint.ids.push(id);
        });
        try {
            const response=page.waitForResponse(r=>r.url().endsWith('/sales/updateOrder'),{timeout:12000});
            await activate(confirm);
            assert.equal((await (await response).json()).type,'success');
            await wait('#kot_v2 [data-action=refresh]:focus');
            const cancelled=await sales.findOne({...scope,_id:other.insertedId});
            assert.equal(cancelled.sale_process,'cancelled');
            assert.equal(cancelled.captain_audit.length,(changed.captain_audit?.length||0)+1);
            assert.equal(cancelled.captain_audit.at(-1).reason,'Duplicate');
            assert.deepEqual(await page.evaluate(()=>window.activityPrint.ids),[String(other.insertedId)]);
            assert.deepEqual(await read(),before);
            await snap('activity-cancelled');
        } finally {
            await page.evaluate(()=>{PosnicPro.kotPrint.afterSave=window.activityPrint.saved;delete window.activityPrint;});
        }
        return;
    }
    if(process.argv.includes('--history-return')){
        const before=await read();
        const action='#kot_v2 [data-action=ticketHistory]';
        for(const width of [1366,390]){
            await page.setViewport({width,height:768});
            await page.waitForSelector(action,{visible:true,timeout:6000});
            await page.focus(action);
            await snap('activity-'+width);
            assert.ok(await page.$eval(action,b=>b.scrollWidth<=b.clientWidth+1 && b.getBoundingClientRect().right<=innerWidth+1));
            await page.keyboard.press('Enter');
            await page.waitForSelector('#kothistory',{visible:true,timeout:10000});
            assert.equal(new URL(page.url()).hash,'#/kothistory');
            const back='#kothistory [data-return-order]';
            await page.waitForSelector('#kothistory [data-ticket-view]',{visible:true,timeout:10000});
            assert.ok(await page.$eval(back,b=>b===document.activeElement && b.offsetHeight>=44));
            await page.keyboard.press('Tab');
            assert.ok(await page.evaluate(()=>document.activeElement.matches('#kothistory .select2-selection')));
            await page.keyboard.press('Enter');
            await page.waitForSelector('.select2-container--open .select2-search__field',{visible:true,timeout:4000});
            await page.keyboard.type('815');
            await page.keyboard.press('Enter');
            await page.waitForFunction(()=>document.querySelector('#kot-history-table')?.value==='815' &&
                !!document.querySelector('#kothistory [data-ticket-view]'),{timeout:8000});
            assert.equal(await page.$eval('#view_kothistory tbody .table-number-hide',td=>td.dataset.label),'الطاولة');
            await page.keyboard.down('Shift');
            await page.keyboard.press('Tab');
            await page.keyboard.up('Shift');
            assert.ok(await page.$eval(back,b=>b===document.activeElement));
            assert.ok(await page.evaluate(()=>{
                const filter=document.querySelector('#kothistory .tb_widget button').getBoundingClientRect();
                const input=document.querySelector('#view_kothistory_input').getBoundingClientRect();
                return filter.right<=innerWidth+1 && filter.left>=-1 && (filter.bottom<=input.top ||
                    filter.top>=input.bottom || filter.right<=input.left || filter.left>=input.right);
            }));
            await snap('history-'+width);
            await page.keyboard.press('Enter');
            await page.waitForSelector('.kv2-order [data-action=pay]',{visible:true,timeout:10000});
            assert.equal(await page.evaluate(()=>String(PosnicPro.kot_v2.state.sale._id)),String(ticket.insertedId));
        }
        assert.deepEqual(await read(),before);
        return;
    }
    if(process.argv.includes('--share-review'))return reviewShares(page,{snap,read});
    if(process.argv.includes('--guests-review'))return reviewGuests(page,{snap,read,sales,scope});
    if(team)return reviewHandover(page,{snap,read,team,sales,scope});
    if(merge || process.argv.includes('--move-review'))return reviewTableMove(page,{snap,read,destination});
    if(process.argv.includes('--note-review'))return reviewKitchenNotes(page,{snap,read});
    await page.evaluate(()=>{
        const local=window.PosnicPro.local;
        local.set('general_settings',JSON.stringify({...JSON.parse(local.get('general_settings')||'{}'),custom_charges_enable:true}));
    });
    const key=k=>page.keyboard.press(k),dialog='.kv2-charge-dialog[open]',last=dialog+' .kv2-charge-row:last-child';
    const enter=async selector=>{await page.focus(selector);await key('Enter');};
    await enter('.kv2-breakdown summary');
    await enter('.kv2-breakdown [data-action=charges]');
    await page.waitForSelector(dialog+' [name=charge-name]:focus',{timeout:6000});
    assert.equal(await page.$eval(dialog+' select option:checked',e=>e.textContent),'Old VAT');
    await enter(dialog+' [data-add-charge]');
    await page.waitForSelector(last+' [name=charge-name]:focus');
    await page.keyboard.type('Packing');
    await key('Tab');
    await page.keyboard.type('١٢٫٣٤٥');
    await key('Enter');
    await page.waitForSelector(last+' [aria-invalid=true]:focus',{timeout:4000});
    assert.deepEqual(await read(),bill);
    await snap('charges-invalid');
    await page.keyboard.type('١٢٫٤٠');
    await key('Tab');
    await key('ArrowDown');
    await key('Tab');
    assert.equal(await page.$eval(last+' select option:checked',e=>e.textContent.includes('Z GST')),true);
    assert.ok(await page.$eval(last+' output',e=>e.textContent.includes('0.62')));
    await snap('charges-desktop');
    await page.setViewport({width:360,height:720});
    await page.focus(last+' [name=charge-amount]');
    await snap('charges-narrow');
    assert.ok(await page.$eval(dialog+' section',e=>e.scrollWidth<=e.clientWidth+1));
    const response=page.waitForResponse(r=>r.request().method()==='POST' && new URL(r.url()).pathname==='/sales/updateOrder',{timeout:7000});
    await enter(dialog+' [type=submit]');
    const res=await response;
    console.log('STATE shift charges save',res.status(),(await res.json()).message);
    await page.waitForSelector(dialog,{hidden:true,timeout:6000});
    const changed=await read();
    console.log('STATE shift charges after',JSON.stringify([changed.sales_total,changed.tax,changed.charges]));
    assert.equal(changed.sales_total,84.02);
    assert.equal(changed.tax,1.62);
    assert.deepEqual(changed.charges[0],saved);
    assert.deepEqual(changed.charges[1],{name:'Packing',amount:12.4,taxed:true,tax_name:'Z GST',tax_amount:0.62,source:'manual'});
    assert.equal(changed.items.length,1);
    assert.equal(changed.items[0].item_quantity,2);
    assert.equal(changed.payment_status,'Unpaid');
    await page.waitForSelector('.kv2-breakdown[open] summary:focus',{timeout:5000});
    assert.ok(await page.$eval('.kv2-bill-summary',el=>el.textContent.includes('Packing') && el.textContent.includes('1.62')));
    await snap('charges-saved');
    assert.ok(await page.$eval('.kv2-bill-summary p:first-child',el=>
        el.getBoundingClientRect().top>=document.querySelector('.kv2-breakdown summary').getBoundingClientRect().bottom));
    assert.ok(await page.$eval('.kv2-bill-summary [data-bill-charge]:last-of-type',el=>{
        const rect=el.getBoundingClientRect();
        return el.textContent.includes('Packing') && el.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2));
    }));
    await key('Tab');
    assert.ok(await page.$('[data-action=charges]:focus'));
    await key('Enter');
    await page.waitForSelector(dialog+' [name=charge-name]:focus',{timeout:6000});
    await enter(last+' [data-remove-charge]');
    assert.equal(await page.$eval(dialog+' input:focus',el=>el.value),'Delivery');
    await key('Escape');
    await page.waitForSelector(dialog,{hidden:true});
    assert.deepEqual(await read(),changed);
    await enter('.kv2-breakdown [data-action=charges]');
    await page.waitForSelector(dialog+' [name=charge-name]:focus',{timeout:6000});
    await enter(last+' [data-remove-charge]');
    await enter(dialog+' [type=submit]');
    await page.waitForSelector('.kv2-breakdown[open] summary:focus',{timeout:7000});
    const restored=await read();
    assert.deepEqual(restored.charges,[saved]);
    assert.equal(restored.sales_total,71);
    assert.equal(restored.tax,1);
    assert.equal(restored.payment_status,'Unpaid');
    assert.equal(restored.items[0].item_quantity,2);
    console.log('STATE shift charge removal cancelled, then saved, total and tax restored');
    const action='.kv2-order [data-action=discount]',editor='.kv2-discount-dialog[open]';
    const amount=editor+' [name=amount]',reason=editor+' [name=reason]';
    const open=async()=>{await enter(action);await page.waitForSelector(amount+':focus',{timeout:5000});};
    const printBill=process.argv.includes('--discount-print');
    if(printBill){
        assert.equal(await page.evaluate(()=>!!window.electronAPI),false);
        await page.evaluate(()=>{
            const p=window.PosnicPro,ready=p.waitForPrintAssets;
            if(!p.receiptDesigner?.printSale || !ready)throw Error('Receipt renderer unavailable');
            window.discountProof=[];
            p.waitForPrintAssets=async function(doc){
                doc.defaultView.print=()=>{
                    window.discountProof.push(doc.body.innerText);
                    doc.defaultView.onafterprint();
                };
                return ready.call(this,doc);
            };
        });
    }
    const save=async(withPrint=false,implicit=false)=>{
        const response=page.waitForResponse(r=>r.request().method()==='POST' && new URL(r.url()).pathname==='/sales/updateOrder',{timeout:7000});
        if(implicit){
            assert.ok(await page.$(amount+':focus'));
            await key('Enter');
        }else await enter(editor+(withPrint?' [data-save-print]':' [type=submit]'));
        assert.equal((await response).status(),200);
        await page.waitForSelector(action+':focus',{timeout:6000});
        return read();
    };
    await open();
    await page.keyboard.type('١٠١');
    await key('Tab');
    await page.keyboard.type('   ');
    await enter(editor+' [type=submit]');
    await page.waitForSelector(amount+'[aria-invalid=true]:focus',{timeout:4000});
    await snap('discount-invalid');
    await page.keyboard.type('١٢٫٥');
    await enter(editor+' [type=submit]');
    await page.waitForSelector(reason+'[aria-invalid=true]:focus',{timeout:4000});
    assert.deepEqual(await read(),restored);
    await enter(editor+' summary');
    await key('Tab');
    await key('Enter');
    await snap('discount-entry');
    if(printBill){
        const originalViewport=page.viewport();
        await page.setViewport({width:1366,height:768});
        await page.focus(editor+' [data-save-print]');
        await snap('discount-print-desktop');
        await page.setViewport({width:360,height:720});
        await snap('discount-print-narrow');
        assert.ok(await page.$eval(editor,d=>[...d.querySelectorAll('footer button')].every(b=>{
            const box=b.getBoundingClientRect();
            return b.scrollWidth<=b.clientWidth+1 && box.left>=0 && box.right<=innerWidth && box.bottom<=innerHeight;
        })));
        await page.setViewport(originalViewport);
    }
    const discounted=await save(printBill);
    if(printBill){
        const proof=await page.evaluate(()=>window.discountProof);
        console.log('STATE shift rendered discount bills',proof.length,proof[0]?.includes('63.50'));
        assert.equal(proof.length,1);
        assert.match(proof[0],/63[.,]50/);
    }
    console.log('STATE shift discount saved',discounted.extra_discount,discounted.sale_extra_discount,discounted.sales_total,discounted.discount_description);
    assert.equal(discounted.extra_discount,12.5);
    assert.equal(discounted.sale_extra_discount,7.5);
    assert.equal(discounted.sales_total,63.5);
    assert.ok(discounted.discount_description.trim());
    assert.deepEqual(discounted.charges,[saved]);
    await open();
    await page.select(editor+' [name=type]','amount');
    await page.focus(amount);
    await key('Home');await page.keyboard.down('Shift');await key('End');await page.keyboard.up('Shift');
    await page.keyboard.type('٤٫٢٥');
    const fixed=await save(false,printBill);
    if(printBill)assert.equal(await page.evaluate(()=>window.discountProof.length),1);
    console.log('STATE shift fixed saved',fixed.sales_total,fixed.extra_discount_type,fixed.extra_discount,
        await page.evaluate(()=>{
            const p=window.PosnicPro, s=p.kot_v2.state.sale;
            return [s.extra_discount,s.extra_discount_type,p.kotWorkspace.editPayload(s,[]).extra_discount];
        }));
    assert.equal(fixed.sales_total,66.75);
    await enter('.kv2-breakdown summary');
    await enter('.kv2-breakdown [data-action=charges]');
    await page.waitForSelector(dialog+' [name=charge-name]:focus',{timeout:6000});
    await enter(dialog+' [type=submit]');
    await page.waitForSelector('.kv2-breakdown[open] summary:focus',{timeout:7000});
    const afterCharge=await read();
    console.log('STATE shift after charge edit',afterCharge.sales_total,afterCharge.extra_discount_type,afterCharge.extra_discount);
    assert.equal(afterCharge.sales_total,66.75);
    assert.equal(afterCharge.extra_discount,4.25);
    assert.equal(afterCharge.discount_description,fixed.discount_description);
    await open();
    assert.equal(await page.$eval(editor+' [name=type]',el=>el.value),'amount');
    await snap('discount-fixed');
    await enter(editor+' [data-clear-discount]');
    assert.ok(await page.$(amount+':focus'));
    assert.deepEqual(await read(),afterCharge);
    const cleared=await save();
    assert.equal(cleared.sales_total,71);
    assert.equal(cleared.sale_extra_discount,0);
    assert.deepEqual(cleared.charges,[saved]);
    console.log('STATE shift fixed discount preserved after charge edit and removed',cleared.sales_total);

    // An older handset sends the edited lines and revision without the bill discount.
    await open();
    await page.keyboard.type('١٠');
    await save();
    await page.evaluate(async()=>{
        const p=window.PosnicPro,s=p.kot_v2.state.sale;
        const data={order_id:s._id,seen_at:s.order_revision || s.updated_date,
            items:s.items.map(l=>({...p.kot.editLine(l),quantity:3}))};
        await new Promise((resolve,reject)=>p.post({
            url:'sales/updateOrder',data:JSON.stringify(data),processData:false,timeout:7000,
        },r=>r?.type==='error'||r?.status===false ? reject(Error('Legacy edit rejected')) : resolve(),
        ()=>reject(Error('Legacy edit failed'))));
        await p.kot_v2.refresh();
    });
    const partial=await read();
    assert.equal(partial.items[0].item_quantity,3);
    assert.equal(partial.extra_discount_type,'percent');
    assert.equal(partial.extra_discount,10);
    assert.equal(partial.sale_extra_discount,9);
    assert.equal(partial.discount_description,fixed.discount_description);
    assert.equal(partial.sales_total,92);
    assert.deepEqual(partial.charges,[saved]);
    await enter('.kv2-breakdown summary');
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    await snap('discount-partial');
    await checkCompactBill(page);
    console.log('STATE shift partial item edit',partial.sales_total,partial.sale_extra_discount,partial.extra_discount_type);


}

async function reviewKitchenNotes(page,{snap,read}){
    const key=k=>page.keyboard.press(k), d='dialog.kot-notes-dialog[open]', note=d+' [name=note]';
    const enter=async selector=>{await page.focus(selector);await key('Enter');};
    const trigger='.kv2-breakdown [data-action=notes]';
    const open=async()=>{await enter(trigger);await page.waitForSelector(note+':focus',{timeout:6000});};
    const before=await read();
    let writes=0;
    page.on('request',req=>{if(new URL(req.url()).pathname==='/sales/updateOrder')writes++;});
    await enter('.kv2-breakdown summary');
    await open();
    await page.keyboard.type('بدون سكر');
    const colors=await page.$eval(d+' input[type=search]',input=>{
        const placeholder=getComputedStyle(input,'::placeholder');
        return [placeholder.color,placeholder.opacity,getComputedStyle(input).backgroundColor];
    });
    console.log('STATE shift search colors',colors);
    await snap('notes-desktop');
    await key('Tab');
    await page.waitForSelector(d+' [type=search]:focus');
    const search=d+' [type=search]',activeRow=d+' .kot-note-list button[aria-pressed=true]';
    await key('ArrowDown');await key('End');
    assert.equal(await page.$eval(activeRow,el=>el.getAttribute('aria-controls')),'kot-note-line-11');
    await key('ArrowUp');
    await key('Enter');
    await page.waitForSelector(d+' [name=note10]:focus',{timeout:4000});
    await key('Tab');
    await page.waitForSelector(d+' [name=seat10]:focus',{timeout:4000});
    await key('Home');await key('Delete');await page.keyboard.type('101');
    await page.focus(search);
    await page.keyboard.type('sku-112');
    assert.equal(await page.$$eval(d+' .kot-note-list button:not([hidden])',els=>els.length),1);
    assert.match(await page.$eval(d+' .kot-note-list button:not([hidden])',el=>el.textContent),/milk/);
    await key('Enter');
    await page.waitForSelector(d+' [name=note11]:focus',{timeout:5000});
    await page.keyboard.type('Extra hot');
    await page.setViewport({width:360,height:720});
    await snap('notes-compact');
    assert.equal(writes,0);
    await page.keyboard.down('Control');
    try{await key('Enter');}finally{await page.keyboard.up('Control');}
    await page.waitForSelector(d+' [name=seat10]:invalid:focus',{timeout:4000});
    assert.equal(await page.$eval(search,el=>el.value),'');
    assert.equal(writes,0);
    assert.match(await page.$eval(d+' [role=alert]',el=>el.innerText),/0–99/);
    await snap('notes-invalid');
    await key('Home');await page.keyboard.down('Shift');await key('End');await page.keyboard.up('Shift');
    await page.keyboard.type('0');
    assert.equal(await page.$eval(d+' [role=alert]',el=>el.innerText),'');
    await page.focus(search);
    await page.keyboard.type('sku-112');
    await key('Enter');
    assert.equal(await page.$eval(d+' [name=note11]',el=>el.value),'Extra hot');
    await page.setViewport({width:320,height:640});
    await key('Tab');await key('Tab');await key('Tab');await key('Tab');
    await page.waitForSelector(d+' [name=held11]:focus',{timeout:4000});
    const access=await page.$eval(d,el=>{
        const r=document.activeElement.getBoundingClientRect();
        return {over:el.scrollWidth-el.clientWidth,check:r.bottom<=el.querySelector('footer').getBoundingClientRect().top,
            save:el.querySelector('[type=submit]').getBoundingClientRect().bottom<=innerHeight};
    });
    console.log('STATE shift narrow notes',JSON.stringify(access));
    await snap('notes-hold');
    assert.deepEqual(access,{over:0,check:true,save:true});
    await page.setViewport({width:360,height:720});
    await page.keyboard.down('Control');
    try{await key('Enter');}finally{await page.keyboard.up('Control');}
    await page.waitForSelector(trigger+':focus',{timeout:8000});
    const saved=await read();
    console.log('STATE shift saved note',writes,saved.sales_total,saved.preparation_note,saved.items[11].item_description,
        saved.changes?.at(-1)?.items?.length);
    assert.equal(writes,1);
    assert.equal(saved.sales_total,before.sales_total);
    assert.deepEqual(saved.charges,before.charges);
    assert.equal(saved.sale_extra_discount,72);
    assert.equal(saved.preparation_note,'بدون سكر');
    assert.equal(saved.items[11].item_description,'Extra hot');
    assert.equal(saved.items[11].seat,2);
    assert.deepEqual(saved.items[11].allergies,['milk']);
    assert.equal(saved.changes.at(-1).items.length,1);
    assert.equal(saved.changes.at(-1).items[0].instruction_only,true);
    assert.equal(saved.changes.at(-1).items[0].process,'amend');
    await page.waitForFunction(expected=>document.querySelector('.kv2-bill-notes p bdi')?.innerText===expected,{timeout:5000},saved.preparation_note);
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    await snap('notes-saved');
    const layout=await page.$eval('.kv2-breakdown',panel=>{
        const edge=selector=>panel.querySelector(selector).getBoundingClientRect();
        return [edge('summary').bottom,edge('.kv2-bill-summary b').top,
            edge('.kv2-bill-actions').bottom,panel.getBoundingClientRect().bottom];
    });
    console.log('STATE shift note layout',layout);
    assert.ok(layout[1]>=layout[0] && layout[2]<=layout[3]);
    const review=await page.$eval('.kv2-bill-notes p bdi',el=>{
        const r=el.getBoundingClientRect();
        return {text:el.innerText,visible:el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))};
    });
    console.log('STATE shift visible kitchen note',JSON.stringify(review));
    assert.deepEqual(review,{text:saved.preparation_note,visible:true});
    await open();
    assert.equal(await page.$eval(note,el=>el.value),saved.preparation_note);
    await page.keyboard.type('x');
    await key('Escape');
    await page.waitForSelector(d,{hidden:true});
    assert.equal(writes,1);
    assert.deepEqual(await read(),saved);
    console.log('STATE shift notes cancel did not write');
    const activity='.kv2-tab[data-value=activity]',history='.kv2-lines[data-activity]';
    await enter(activity);
    await page.waitForSelector(activity+'[aria-pressed=true]:focus',{timeout:5000});
    await page.focus(history);
    await snap('activity-narrow');
    const view=await page.$eval(history,el=>({text:el.innerText,overflow:el.scrollWidth-el.clientWidth,
        count:el.querySelectorAll('article').length}));
    console.log('STATE shift amendment',JSON.stringify(view));
    assert.equal(view.overflow,0);
    assert.equal(view.count,1);
    assert.ok(view.text.includes('Extra hot') && view.text.includes('بدون سكر') && view.text.includes('SKU-112'));
    assert.ok(!view.text.includes('×'));
    assert.equal(saved.discount_description,'loyalty');
    assert.equal(saved.changes.at(-1).reason,'');
    assert.ok(!view.text.includes('loyalty'));
    await page.setViewport({width:1366,height:768});
    await snap('activity-desktop');
    await enter('.kv2-tab[data-value=order]');
    await page.waitForSelector('.kv2-tab[data-value=order][aria-pressed=true]:focus',{timeout:5000});
    assert.equal(writes,1);
    assert.deepEqual(await read(),saved);
}

async function reviewTableMove(page,{snap,read,destination}){
    const merge=!!destination;
    const original=merge?(await destination())[0]:null;
    const dialog='dialog.kot-move-dialog[open]',open=dialog+' .select2-selection',search=dialog+' .select2-search__field';
    const key=k=>page.keyboard.press(k);
    const before=await read(),writes=[];
    page.on('request',req=>{
        const url=new URL(req.url()).pathname;
        if(url.includes('/tables/') && req.method()==='POST')writes.push(url);
    });
    await page.focus('.kv2-order [data-action='+(merge?'merge':'move')+']');
    await key('Enter');
    await page.waitForSelector(dialog,{timeout:6000});
    await snap('move-start');
    console.log('STATE shift move choices',await page.$$eval(dialog+' option',nodes=>nodes.length));
    await page.waitForSelector(open+':focus',{timeout:4000});
    await key('Enter');
    await page.waitForSelector(search+':focus',{timeout:4000});
    const visibleChoices = () => page.$$eval('dialog.kot-move-dialog .select2-results__option', rows =>
        rows.filter(row => {
            const r = row.getBoundingClientRect();
            return row.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
        }).length);
    await snap('move-list');
    assert.ok(await visibleChoices() >= 3, 'Browse must expose several clickable destinations');
    assert.ok(await page.$$eval(dialog+' .select2-results__option',els=>els.length)>10);
    await key('ArrowDown');await key('Escape');
    assert.equal(await page.$eval(dialog+' select',el=>el.value),'');
    if(!merge)await page.setViewport({width:360,height:720});
    await page.click(open);
    await page.waitForSelector(search+':focus',{timeout:4000});
    await page.keyboard.type('Tio 113');
    await page.waitForFunction(sel=>document.querySelectorAll(sel).length===1,{timeout:4000},dialog+' .select2-results__option');
    await snap('move-match');
    assert.equal(await visibleChoices(),1);
    await key('Enter');
    const submit=dialog+' [type=submit]';
    await page.waitForFunction(sel=>document.querySelector(sel)?.textContent.includes('Patio 113'),{timeout:4000},submit);
    assert.deepEqual(writes,[]);
    assert.deepEqual(await read(),before);
    if(merge){
        assert.deepEqual(await destination(),[original]);
        assert.match(await page.$eval(dialog+' .kot-merge-preview',e=>e.innerText),/Patio 113/);
        await snap('merge-desktop');
        await page.setViewport({width:360,height:720});
    }
    await snap('move-confirm');
    if(merge){
        const summary=await page.$eval(dialog,d=>{
            const help=d.querySelector('.kot-merge-help').getBoundingClientRect();
            const footer=d.querySelector('footer').getBoundingClientRect();
            return {source:d.querySelector('.kot-merge-source').textContent,
                target:d.querySelector('.kot-merge-preview').textContent,
                clear:help.bottom<=footer.top && footer.bottom<=innerHeight && d.scrollWidth<=d.clientWidth};
        });
        console.log('STATE shift merge review',summary);
        assert.ok(summary.clear);
        assert.ok(summary.source.includes(before.sales_id) && summary.target.includes(original.sales_id));
    }
    await page.focus(submit);
    await key('Enter');
    await page.waitForSelector(dialog,{hidden:true,timeout:9000});
    const moved=await read();
    console.log('STATE shift table move',moved.table_number,moved.sales_total,writes);
    assert.equal(moved.table_number,'Patio 113');
    assert.equal(moved.sales_total,before.sales_total);
    assert.deepEqual(moved.items,before.items);
    assert.deepEqual(moved.charges,before.charges);
    assert.deepEqual(writes.map(path=>path.split('/').pop()),['prepare','complete']);
    await page.waitForFunction(()=>document.querySelector('.kv2-order h2')?.innerText.includes('Patio 113'),{timeout:7000});
    if(merge){
        assert.ok(writes[0].endsWith('/merge/prepare'));
        const pair=await destination();
        assert.equal(pair.length,2);
        const other=pair.find(o=>String(o._id)===String(original._id));
        for(const field of ['sales_id','items','charges','sales_total','payment_status','person_count']){
            assert.deepEqual(other[field],original[field]);
            assert.deepEqual(moved[field],before[field]);
        }
        console.log('STATE shift separate checks',pair.map(o=>o.sales_total));
        const bill=await page.evaluate(()=>new Promise((resolve,reject)=>{
            PosnicPro.get({url:'captain/v1/bill',data:{branchId:PosnicPro.local.get('branch_id_set'),table:'Patio 113'},
                processData:true},result=>{
                const {orderIds,totalMinor,dueMinor,guests}=result.data||result;
                resolve({orderIds,totalMinor,dueMinor,guests});
            },()=>reject(new Error('Table bill unavailable')));
        }));
        console.log('STATE shift combined bill',bill.totalMinor,bill.dueMinor,bill.guests);
        assert.equal(bill.totalMinor,13100);
        assert.equal(bill.dueMinor,13100);
        assert.equal(bill.guests,3);
        assert.deepEqual(bill.orderIds.sort(),pair.map(o=>String(o._id)).sort());
    }
    await snap('move-saved');
}


async function reviewHandover(page,{snap,read,team,sales,scope}){
    const dialog='.kot-handover-dialog[open]',search=dialog+' [data-staff-search]',submit=dialog+' [type=submit]';
    const before=await read(),other=await sales.findOne({...scope,sales_id:'K-832'});
    const key=k=>page.keyboard.press(k),writes=[];
    page.on('request',r=>{if(r.url().endsWith('/sales/handoverOrder'))writes.push(JSON.parse(r.postData()));});
    await page.focus('.kv2-order [data-action=actions]');
    await key('Enter');
    await page.waitForSelector('#kv2-actions-menu button:focus',{timeout:5000});
    const steps=await page.$$eval('#kv2-actions-menu button',bs=>bs.findIndex(b=>b.dataset.action==='handover'));
    assert.ok(steps>=0);
    for(let i=0;i<steps;i++)await key('ArrowDown');
    await key('Enter');
    await page.waitForSelector(search+':focus',{timeout:7000});
    assert.ok(await page.$$eval(dialog+' .kot-staff-choice',rs=>rs.length>=16));
    await snap('handover-list');
    await page.setViewport({width:360,height:720});
    await page.keyboard.type('نور');
    await snap('handover-pair');
    await key('Enter');
    assert.ok(await page.$(submit+':disabled'));
    await page.focus(search);
    await page.keyboard.down('Control');
    try{await key('a');}finally{await page.keyboard.up('Control');}
    await page.keyboard.type('EW15@');
    await key('Enter');
    await snap('handover-confirm');
    assert.equal(await page.$eval(dialog+' .kot-handover-summary span:first-child bdi',e=>e.textContent),team[0].name);
    assert.equal(await page.$eval(dialog+' .kot-handover-summary span:last-child bdi',e=>e.textContent),team[14].username);
    assert.ok(await page.$eval(dialog,d=>d.scrollWidth<=d.clientWidth && d.querySelector('footer').getBoundingClientRect().bottom<=innerHeight));
    assert.ok(await page.$(submit+':enabled'));
    assert.equal(writes.length,0);
    assert.deepEqual(await read(),before);
    assert.match(await page.$eval(dialog+' h3',e=>e.innerText),/K-831/);
    const sent=page.waitForResponse(r=>r.url().endsWith('/sales/handoverOrder'),{timeout:8000});
    await page.focus(submit);
    await key('Enter');
    const response=await sent;
    assert.equal(writes[0].reviewed.revision,before.updated_date.getTime());
    assert.equal(response.status(),200);
    await page.waitForSelector(dialog,{hidden:true,timeout:8000});
    const after=await read();
    assert.equal(writes.length,1);
    assert.equal(after.assigned_staff.id,String(team[14]._id));
    assert.equal(after.captain_audit.length,1);
    assert.equal(after.captain_audit[0].from,before.assigned_staff.id);
    assert.equal(after.sales_total,before.sales_total);
    assert.deepEqual(after.items,before.items);
    assert.deepEqual(await sales.findOne({_id:other._id}),other);
    console.log('STATE shift handover one ticket, one assignment, other unchanged');
}


async function reviewGuests(page,{snap,read,sales,scope}){
    const dialog='.kot-guests-dialog[open]',input=dialog+' [name=guests]',submit=dialog+' [type=submit]';
    const before=await read(),other=await sales.findOne({...scope,sales_id:'K-832'});
    const key=k=>page.keyboard.press(k),writes=[];
    page.on('request',r=>{if(r.url().endsWith('/tables/guests'))writes.push(JSON.parse(r.postData()));});
    await page.focus('.kv2-order [data-action=actions]');
    await key('Enter');
    await page.waitForSelector('#kv2-actions-menu button:focus',{timeout:5000});
    const steps=await page.$$eval('#kv2-actions-menu button',buttons=>buttons.findIndex(b=>b.dataset.action==='guests'));
    assert.ok(steps>0);
    for(let i=0;i<steps;i++)await key('ArrowDown');
    await key('Enter');
    await page.waitForSelector(input,{visible:true,timeout:8000});
    assert.ok(await page.$(input+':focus'));
    assert.match(await page.$eval(dialog+' h3',e=>e.innerText),/K-831/);
    await snap('guests-open');
    await page.setViewport({width:360,height:720});
    const save=async()=>{
        const sent=page.waitForResponse(r=>r.url().endsWith('/tables/guests'),{timeout:8000});
        await page.click(submit);
        const result=await sent;
        console.log('STATE shift guests response',result.status());
        return result.status();
    };
    await page.click(dialog+' [data-guests="5"]');
    assert.equal(writes.length,0);
    assert.equal(await save(),409);
    await page.waitForSelector(dialog+' [role=alert]:not(:empty)',{timeout:6000});
    assert.equal(await page.$eval(dialog+' .kot-guest-summary bdi',e=>e.textContent),'5 + 1 = 6 / 4');
    await snap('guests-limit');
    assert.equal((await read()).person_count,2);
    await page.click(dialog+' [data-guests="3"]');
    assert.equal(await page.$eval(dialog+' [role=alert]',e=>e.textContent),'');
    assert.equal(await page.$eval(dialog+' .kot-guest-summary bdi',e=>e.textContent),'3 + 1 = 4 / 4');
    await snap('guests-correction');
    assert.equal(await save(),200);
    await page.waitForSelector(dialog,{hidden:true,timeout:6000});
    assert.equal(writes.length,2);
    assert.notEqual(writes[0].request_id,writes[1].request_id);
    const after=await read();
    assert.equal(after.person_count,3);
    assert.equal(after.captain_audit.filter(row=>row.action==='guests').length,1);
    assert.equal(after.sales_total,before.sales_total);
    assert.deepEqual(after.items,before.items);
    assert.deepEqual(await sales.findOne({_id:other._id}),{...other,seating_capacity_revision:writes[1].request_id});
    console.log('STATE shift guests 3 plus 1, only seating revision advanced on second bill');
}


async function reviewShares(page,{snap,read}){
    const before=await read(),key=k=>page.keyboard.press(k);
    const dialog='.kot-share-dialog[open]',input=dialog+' [name=guests]',submit=dialog+' [type=submit]';
    const payments=[];
    page.on('request',req=>{
        const path=new URL(req.url()).pathname;
        if(req.method()==='POST' && /\/(?:payments|tablePayments)\//.test(path))payments.push(path.split('/').pop());
    });
    await page.focus('.kv2-order [data-action=split]');
    await key('Enter');
    await page.waitForSelector(input+':focus',{timeout:8000});
    await snap('shares-equal');
    const amounts=()=>page.$$eval(dialog+' [data-share-minor]',els=>els.map(e=>Number(e.dataset.shareMinor)));
    assert.deepEqual(await amounts(),[3551,3550]);
    await page.keyboard.type('3');
    assert.deepEqual(await amounts(),[2367,2367,2367]);
    await page.setViewport({width:360,height:720});
    await key('Tab');
    await key('ArrowDown');
    const dish=i=>dialog+' [data-dish="'+i+'"]';
    await page.waitForSelector(dish(0),{timeout:5000});
    const assign=async(i,n)=>{
        await page.focus(dish(i));await key('Enter');
        await page.waitForSelector(dialog+' .kot-share-picker input:focus',{timeout:3000});
        await page.keyboard.type(String(n));await key('Enter');
    };
    await assign(0,1);
    await assign(1,2);
    await snap('shares-missing');
    assert.equal((await amounts()).length,0);
    await page.click(submit);
    assert.deepEqual(payments,[]);
    assert.ok(await page.$(dialog+' [role=alert]:not(:empty)'));
    await page.focus(input);
    await page.keyboard.down('Control');
    try{await key('a');}finally{await page.keyboard.up('Control');}
    await page.keyboard.type('2');
    await key('Tab');
    await snap('shares-items');
    assert.deepEqual(await amounts(),[6000,1101]);
    assert.ok(await page.$eval(dialog,d=>d.scrollWidth<=d.clientWidth &&
        d.querySelector('section').scrollWidth<=d.querySelector('section').clientWidth));
    assert.deepEqual(await read(),before);
    assert.deepEqual(payments,[]);
    await page.setViewport({width:1366,height:768});
    await page.focus(submit);await key('Enter');
    try{
        await page.waitForSelector('.cp-guests [data-guest="1"]',{timeout:10000});
    }catch(error){
        await snap('shares-error');
        console.log('STATE shift payment requests',payments);
        throw error;
    }
    await snap('shares-payment');
    const values=await page.$$eval('.cp-guests [data-guest] bdi:last-child',els=>els.map(el=>el.innerText));
    console.log('STATE shift split review',values,payments);
    assert.deepEqual(payments,['table']);
    assert.deepEqual(values.map(v=>v.replace(/[^0-9.]/g,'')),['71.01','60.00','11.01']);
    if(process.argv.includes('--share-interrupt')){
        await page.focus('.cp-guests [data-guest="0"]');
        await key('Enter');
        await page.waitForSelector('#cp-received:focus',{timeout:5000});
        await key('Enter');
        await page.waitForSelector('.cp-review h3:focus',{timeout:5000});
        const record='#captain-payments footer [data-action=record]';
        const next=()=>page.waitForResponse(r=>r.url().endsWith('/tablePayments/record'),{timeout:12000});
        await dropNextPaymentReply(page);
        const first=next();
        await page.focus(record);await key('Enter');
        const posted=await first;
        const payment=await posted.json();
        assert.equal(payment.paidMinor,6000);
        assert.equal(payment.dueMinor,1101);
        await page.waitForSelector('.cp-pending h3:focus',{timeout:5000});
        await snap('shares-pending');
        const retry=next();
        await page.focus(record);await key('Enter');
        const reply=await retry;
        assert.equal(reply.request().postData(),posted.request().postData());
        const saved=await reply.json();
        assert.equal(saved.confirmed,payment.confirmed);
        assert.equal(saved.payments.length,1);
        assert.equal(saved.dueMinor,1101);
        await page.waitForSelector('.cp-receipt h3:focus',{timeout:5000});
        await snap('shares-recovered');
        const order=await read();
        assert.equal(order.captain_payments.length,1);
        assert.equal(order.payment_status,'Unpaid');
        assert.equal(order.sales_total,before.sales_total);
        console.log('STATE shift interrupted share recovered once with 1101 due');
        if(!process.argv.includes('--share-settle'))return;
        await key('Escape');
        const locked='.kv2-order.kv2-collecting',pay=locked+' [data-action=pay]';
        await page.waitForSelector(pay,{visible:true,timeout:9000});
        await page.reload({waitUntil:'domcontentloaded'});
        await page.waitForSelector(pay,{visible:true,timeout:60000});
        await snap('shares-reopened');
        assert.equal(await page.$(locked+' [data-action=split]'),null);
        assert.equal(await page.$(locked+' [data-action=add]'),null);
        assert.match(await page.$eval(locked+' footer',el=>el.textContent),/11[.,]01/);
        await page.focus(pay);await key('Enter');
        await page.waitForSelector('#cp-received:focus',{timeout:7000});
        assert.equal(await page.$eval('#cp-received',e=>e.value),'11.01');
        assert.equal(await page.$('.cp-guests [data-guest="0"]'),null);
        await snap('shares-balance');
        await page.keyboard.type('20');
        await key('Enter');
        await page.waitForSelector('.cp-review h3:focus',{timeout:5000});
        await snap('shares-final-review');
        const recoverFinal=process.argv.includes('--share-restart');
        if(recoverFinal)await dropNextPaymentReply(page);
        const settle=next();
        await page.focus(record);await key('Enter');
        const committed=await settle;
        const final=await committed.json();
        if(recoverFinal){
            await page.waitForSelector('.cp-pending h3:focus',{timeout:5000});
            await snap('shares-last-pending');
            await page.reload({waitUntil:'domcontentloaded'});
            const resume='[data-action=resumePayment]';
            await page.waitForSelector(resume,{visible:true,timeout:60000});
            await snap('shares-last-resume');
            // Simulate a cashier handover in the frontend only. Do not alter
            // the authenticated session or issue any payment request.
            if(process.argv.includes('--share-handover')){
                const attempts=[];
                const watch=req=>{if(req.url().endsWith('/tablePayments/record'))attempts.push(req.method());};
                page.on('request',watch);
                await page.evaluate(async()=>{
                    const local=window.PosnicPro.local, get=local.get;
                    const saved=window.CaptainPayments.recovery();
                    local.get=function(k,...args){return k==='username'?'alternate-test-operator':get.call(this,k,...args);};
                    try{
                        if(window.CaptainPayments.recovery())throw Error('Foreign recovery entry');
                        await window.CaptainPayments.open(saved.table);
                    }finally{local.get=get;}
                });
                await page.waitForSelector('.cp-pending h3:focus',{timeout:5000});
                assert.equal(await page.$(record),null);
                assert.doesNotMatch(await page.$eval('#captain-payments',e=>e.innerText),/815|11[.,]01|20[.,]00/);
                await snap('shares-handover');
                await page.setViewport({width:320,height:640});
                await snap('shares-handover-narrow');
                assert.ok(await page.$eval('#captain-payments',el=>{
                    const close=el.querySelector('footer button').getBoundingClientRect();
                    const text=el.querySelector('.cp-pending h3');
                    return el.scrollWidth<=el.clientWidth && text.scrollWidth<=text.clientWidth &&
                        close.top>=0 && close.bottom<=innerHeight && close.height>=24 && close.width>=24;
                }),'Handover instructions and Close must fit on a small till');
                await page.setViewport({width:1366,height:768});
                await key('Escape');
                await page.waitForSelector(resume,{visible:true,timeout:5000});
                page.off('request',watch);
                assert.deepEqual(attempts,[]);
                console.log('STATE shift simulated handover blocked without sending a payment');
            }
            await page.focus(resume);await key('Enter');
            await page.waitForSelector('.cp-pending h3:focus',{timeout:7000});
            const resend=next();
            await page.focus(record);await key('Enter');
            const recovered=await resend;
            assert.equal(recovered.request().postData(),committed.request().postData());
            const replay=await recovered.json();
            assert.equal(replay.confirmed,final.confirmed);
            assert.deepEqual(replay.payments,final.payments);
            console.log('STATE shift final acknowledgement recovered after reload');
        }
        assert.equal(final.paidMinor,7101);
        assert.equal(final.dueMinor,0);
        assert.deepEqual(final.payments.map(p=>p.amountMinor),[6000,1101]);
        assert.equal(final.payments[1].changeMinor,899);
        assert.equal(new Set(final.payments.map(p=>p.id)).size,2);
        const paid=await read();
        assert.equal(paid.payment_status,'Paid');
        assert.equal(paid.sales_total,71.01);
        assert.deepEqual(paid.captain_payments.map(p=>p.id),final.payments.map(p=>p.id));
        await page.waitForSelector('.kv2-paid h2:focus',{timeout:10000});
        await snap('shares-final');
        await page.setViewport({width:360,height:720});
        await snap('shares-final-narrow');
        assert.match(await page.$eval('.kv2-paid h2',el=>el.innerText),/815/);
        assert.equal(await page.$('[data-action=resumePayment]'),null);
        const receipt=await page.$eval('#kv2-receipt',el=>el.innerText);
        assert.equal(receipt.split('8.99').length,2);
        assert.equal(receipt.split('11.01').length,2);
        assert.ok(await page.$eval('.kv2-paid',panel=>{
            const bounds=panel.getBoundingClientRect();
            const controls=panel.querySelectorAll('h2,#kv2-receipt,.kv2-welcome-actions button');
            return controls.length===4 && [...controls].every(el=>{
                const box=el.getBoundingClientRect();
                return box.height>0 && box.top>=bounds.top && box.bottom<=Math.min(bounds.bottom,innerHeight)
                    && box.left>=bounds.left && box.right<=bounds.right;
            });
        }),'Keep the entire receipt and both next actions visible');
        console.log('STATE shift paid summary',JSON.stringify(receipt));
        for(const amount of ['71.01','60.00','11.01','8.99'])assert.ok(receipt.includes(amount),amount);

        return;
    }
    const release=page.waitForResponse(r=>r.url().endsWith('/tablePayments/release'),{timeout:7000});
    await key('Escape');
    assert.equal((await release).status(),200);
    await page.waitForFunction(()=>!document.querySelector('.cp-guests')?.offsetParent,{timeout:8000});
    const after=await read();
    assert.equal(after.payment_status,'Unpaid');
    assert.equal(after.sales_total,before.sales_total);
    assert.deepEqual(after.items,before.items);
    assert.equal(after.captain_payments,undefined);
    assert.equal(after.captain_payment_plan,undefined);
}
