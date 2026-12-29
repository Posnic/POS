const assert=require('node:assert/strict');

// Signed-in isolated fixture only. Never post a payment or change a real hold.
module.exports=async(page,{db})=>{
    const origin=new URL(page.url()).origin;
    assert.match(origin,/^http:\/\/(localhost|127\.0\.0\.1):\d+$/);
    const branch=await db.collection('branches').findOne({branch_name:'Test Bakery'});
    assert.ok(branch);
    await db.collection('branches').updateOne({_id:branch._id},{$set:{time_zone:'Pacific/Kiritimati'}});
    await page.emulateTimezone('America/Los_Angeles');
    const sales=db.collection('sales');
    assert.equal(await sales.countDocuments(),0);
    const id=()=>new branch._id.constructor();
    const items=[];
    for(const [name,qty] of [['Croissant',2],[/^Danish pastry$/i,1]]){
        const item=await db.collection('items').findOne({name});
        assert.ok(item);
        const price=Number(item.selling_price);
        items.push({item_id:item._id,item_name:item.name,item_quantity:qty,item_price:price,
            sale_inline_item_price:price,barcode_id:item.itemid,item_status:'regular',item_unit:'Pc',
            item_available_quantity:200,track_inventory:true,category_id:item.category_id,category_name:'Food',
            tax:0,tax_type:'exclusive',item_discount:0,item_discount_percentage:0,company_price_total:0,
            total_amount:price*qty});
    }
    const total=items.reduce((sum,item)=>sum+item.total_amount,0);
    const sample={branch_id:branch._id,license:branch.license,sale_process:'Hold',currencyCode:'INR',currencyDigits:2,
        customer_name:'Lea + Co.',sales_id:'H-9012',items,sales_total:total,items_total:total,number_of_items:2,payment_status:"Unpaid",sales_description:"Collect at counter",date:new Date(),updated_date:new Date(),created_date:new Date()};
    const chosen=id(),cleared=id(),other=id(),completed=id();
    const longItems=Array.from({length:24},(_,i)=>({...items[0],item_name:'抹茶 · قهوة · கோப்பை · '+i}));
    await sales.insertMany([
        {...sample,customer_name:'Without note',sales_id:'NO-23',sales_description:'  '},
        {...sample,_id:chosen,updated_date:new Date('2026-01-01T17:45:00Z'),payment_description:'Private reference'},
        {...sample,_id:cleared},
        {...sample,_id:other,branch_id:id()},
        {...sample,license:id()},
        {...sample,_id:completed,sale_process:'Add'},
        {...sample,sales_description:'<em>المساء</em> · 夕方 · மாலை '.repeat(16),customer_name:'Long basket',sales_id:'L-601',items:longItems,number_of_items:24,sales_total:24*items[0].total_amount},
        ...Array.from({length:24},(_,i)=>({...sample,customer_name:'Guest '+i,sales_id:'T-'+i,
            ...([3,23].includes(i)?{currencyCode:'KWD',currencyDigits:3,sales_total:total+.005,
                items:items.map((line,index)=>index?line:{...line,total_amount:line.total_amount+.005})}:{}),
            ...(i===21?{currencyCode:'JPY',currencyDigits:null}:{}),
            ...(i===20?{currencyCode:null,currencyDigits:null}:{}),
            ...([4,22].includes(i)?{items:[],number_of_items:0,sales_total:0,items_total:0}:{})})),
        ...(process.argv.includes('--parked-layout')?[{...sample,
            customer_name:'مخبز الورد · Café Morgenstern · 東京店',sales_id:'HK-2048',sales_total:1234567.89}]:[])
    ]);
    await db.collection('settings').insertOne({_id:'parked-clear:'+cleared,kind:'parked_sale_clearance',license:branch.license});
    const collection=db.collection('items');
    const template=await collection.findOne({_id:items[0].item_id});
    delete template._id;
    await collection.insertMany([{item_status:'inactive'},{item_status:'draft'},{item_status:'deleted'},
        {is_active:false},{is_deleted:true}].map((override,i)=>({...template,...override,
        name:'Unavailable-'+i,item_name:'Unavailable-'+i,itemid:'BLOCK-'+i,barcodes:['BLOCK-'+i]})));
    const stock=async()=>collection.find({},{projection:{available_quantity:1,quantity:1}}).sort({_id:1}).toArray();
    const stockBefore=await stock();
    const before=await sales.find().sort({_id:1}).toArray();
    await page.setViewport({width:1366,height:768});
    await page.goto(origin+'/public/keyboard-sale.html',{waitUntil:'domcontentloaded'});
    await page.waitForSelector('#parked',{visible:true});
    const row='#parked-list .parked-entry > button:first-child', box='#parked-list input';
    const waitCount=n=>page.waitForFunction((sel,count)=>document.querySelectorAll(sel).length===count,{timeout:12000},row,n);
    const press=key=>page.keyboard.press(key);
    const snap=name=>process.env.BOARD&&page.screenshot({path:process.env.BOARD+'/'+name+'.png'});
    try{
        const chord=async key=>{
            await page.keyboard.down('Alt');
            await press(key);
            await page.keyboard.up('Alt');
        };
        if(process.argv.includes('--parked-layout')){
            const previous=await page.evaluate(()=>localStorage.getItem('language_code'));
            try{
                for(const [code,width,height,layout] of [['ta',1366,768,'keyboard'],['ar',1024,768,'grid'],
                    ['ta',390,700,'modern'],['ta',320,600,'keyboard'],['de',683,384,'keyboard']]){
                    await page.setViewport({width,height});
                    await page.evaluate(lang=>localStorage.setItem('language_code',lang),code);
                    await page.reload({waitUntil:'domcontentloaded'});
                    await page.waitForSelector('#product-query');
                    await page.select('.layout-choice',layout);
                    await page.focus('#product-query');
                    await chord('p');
                    await waitCount(20);
                    await page.evaluate(()=>document.fonts.ready);
                    const metrics=await page.evaluate(()=>{
                        const dialog=document.querySelector('#parked-list'), scroller=dialog.querySelector('div');
                        const hint=dialog.querySelector('.parked-search-hint'),input=dialog.querySelector('input');
                        const boundsHint=hint.getBoundingClientRect(),field=input.getBoundingClientRect();
                        if(!hint.innerText.includes('SKU') || hint.scrollWidth>hint.clientWidth+1 ||
                            boundsHint.top<field.top-1 || boundsHint.bottom>field.bottom+1 ||
                            document.elementFromPoint(field.x+22,field.y+18)!==input)throw Error('parked search hint');
                        const rows=[...scroller.children], first=rows[0], action=first.lastElementChild;
                        const range=document.createRange();
                        range.selectNodeContents(action.querySelector('.parked-amount'));
                        const view=scroller.getBoundingClientRect();
                        const bounds=rows.map(el=>el.getBoundingClientRect());
                        const amounts=rows.map(el=>el.querySelector('.parked-amount').getBoundingClientRect());
                        const rtl=getComputedStyle(first).direction==='rtl';
                        const start=getComputedStyle(first.querySelector('.parked-amount')).justifySelf==='start';
                        const edge=start!==rtl?'left':'right';
                        return {rtl,edge,label:action.getAttribute('aria-haspopup'),lines:new Set([...range.getClientRects()].map(rect=>Math.round(rect.top))).size,
                            visible:bounds.filter(rect=>rect.top>=view.top && rect.bottom<=view.bottom).length,
                            overflow:Math.max(...[dialog,scroller,...dialog.querySelectorAll('button')].map(el=>el.scrollWidth-el.clientWidth)),
                            aligned:amounts.every(rect=>Math.abs(rect[edge]-amounts[0][edge])<1),
                            isolated:first.querySelectorAll('bdi').length,
                            target:Math.min(action.offsetWidth,action.offsetHeight)};
                    });
                    console.log('STATE parked geometry',code,width,JSON.stringify(metrics));
                    await snap('parked-'+code+'-'+width);
                    assert.equal(metrics.rtl,code==='ar');
                    assert.equal(metrics.overflow,0);
                    assert.equal(metrics.lines,1);
                    assert.ok(metrics.isolated>=4 && metrics.target>=44);
                    assert.ok(metrics.visible>=(width>=960?5:2));
                    const pack=require('../../../languages/'+code+'.json');
                    assert.ok(await page.$eval('#parked-list [aria-live]',el=>el.innerText.includes('*')));
                    assert.ok(await page.$eval('#parked-list [aria-live]',(el,phrase)=>el.innerText.includes(phrase),pack.lang_receipt_unspecified_currency));
                    assert.equal(await page.$eval('#reload-parked',el=>el.getAttribute('aria-label')),pack.lang_refresh);
                    if(width<=420)assert.ok(await page.$eval('#reload-parked',el=>{
                        const r=el.getBoundingClientRect();
                        return r.height>=44 && r.width>=44 && el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
                    }));
                    assert.ok(metrics.aligned);
                    if(width<=420){
                        assert.ok(await page.$eval('#parked-list footer',el=>{
                            const controls=[...el.querySelectorAll('button:not([hidden])')];
                            return el.scrollWidth<=el.clientWidth+1 && controls.every(b=>b.offsetTop===controls[0].offsetTop);
                        }));
                        await page.click('#reload-parked');
                        await page.waitForSelector('#reload-parked:enabled',{timeout:10000});
                        await waitCount(20);
                        assert.ok(await page.$(box+':focus'));
                    }
                    if(code==='ar')assert.equal(await page.$eval(box,el=>getComputedStyle(el).direction),'rtl');
                    assert.equal(metrics.label,'dialog');
                    await press('ArrowDown');
                    await press(metrics.rtl?'ArrowLeft':'ArrowRight');
                    assert.equal(await page.evaluate(()=>document.activeElement.getAttribute('aria-haspopup')),'dialog');
                    await press('Enter');
                    await page.waitForSelector('#leave-hold:focus');
                    await press('Escape');
                    await page.waitForSelector('.parked-entry button[aria-haspopup]:focus');
                    await press('Escape');
                }
                assert.deepEqual(await sales.find().sort({_id:1}).toArray(),before);
                assert.deepEqual(await stock(),stockBefore);
                console.log('STATE multilingual list passed');
                return;
            }finally{
                await page.evaluate(lang=>lang?localStorage.setItem('language_code',lang):localStorage.removeItem('language_code'),previous);
            }
        }
        await press('F2');
        await page.keyboard.sendCharacter('Croissant');
        await press('Enter');
        await page.waitForSelector('#kb-save:enabled');
        const basket=()=>page.$eval('.lines',el=>el.innerText);
        const draft=await basket();
        await page.click('.kb-extra summary');
        await page.waitForSelector('.kb-menu #parked:enabled',{visible:true,timeout:5000});
        await snap('parked-in-more');
        await page.click('.kb-menu #parked');
        await waitCount(20);
        assert.match(await page.$eval('#parked-list p',el=>el.textContent),/read only/i);
        await page.keyboard.sendCharacter('கோப்பை · 23');
        await press('Enter');
        await page.waitForSelector(row+':focus',{timeout:6000});
        assert.equal(await page.$eval(row+':focus .parked-match',el=>el.textContent),longItems[23].item_name);
        assert.ok(await page.$eval(row+':focus',el=>el.innerText.includes('L-601')));
        await press('Enter');
        await page.waitForSelector('#resume-hold[open] #held-find',{visible:true,timeout:6000});
        assert.equal(await page.$eval('#held-find',el=>el.value),'கோப்பை · 23');
        assert.ok(await page.$eval('#resume-hold li[data-match]',el=>el.innerText.includes('· 23')));
        await snap('parked-hit');
        await page.keyboard.down('Control');await press('f');await page.keyboard.up('Control');
        await page.keyboard.sendCharacter('抹茶');
        await page.keyboard.down('Shift');await press('Enter');await page.keyboard.up('Shift');
        assert.ok(await page.$eval('#resume-hold li[data-match]',el=>el.innerText.includes('· 23')));
        assert.ok(await page.$eval('#resume-hold',el=>['edit-held','collect-held','adjust-held'].every(id=>el.querySelector('#'+id).hidden)));
        await snap('held-with-cart');
        await press('Escape');await press('Escape');
        await page.waitForSelector(row+':focus',{timeout:6000});
        assert.equal(await basket(),draft);
        await press('ArrowUp');
        await page.keyboard.down('Control');await press('a');await page.keyboard.up('Control');
        await page.keyboard.sendCharacter('H-9012');
        await press('ArrowDown');
        await page.waitForSelector(row+':focus',{timeout:6000});
        await waitCount(1);
        assert.equal(await page.$('#resume-hold[open]'),null);
        await press('Enter');
        await page.waitForSelector('#resume-hold[open]',{visible:true});
        assert.ok(await page.$eval('#resume-hold',el=>['edit-held','collect-held','adjust-held'].every(id=>el.querySelector('#'+id).hidden)));
        assert.equal(await page.$$eval('#resume-hold li',lines=>lines.length),2);
        const stamp=await page.$eval('#held-time',el=>el.innerText);
        assert.match(stamp,/Jan 2, 2026/);
        assert.match(stamp,/7:45/);
        assert.match(stamp,/GMT\+14/);
        assert.equal(await page.$eval('#held-note bdi',el=>el.innerText),'Collect at counter');
        assert.ok(await page.$eval('#resume-hold',el=>!el.innerText.includes('Private reference')));
        console.log('STATE outlet time',stamp);
        await snap('inspect-with-basket');
        await press('Escape');
        await page.waitForSelector('#resume-hold[open]',{hidden:true});
        assert.equal(await page.$eval(box,el=>el.value),'H-9012');
        await press('Escape');
        await page.waitForSelector('#parked-list[open]',{hidden:true});
        assert.equal(await basket(),draft);
        await page.waitForSelector('#product-query:focus',{timeout:5000});
        await chord('p');
        await waitCount(20);
        await press('Escape');
        await page.waitForSelector('#parked-list[open]',{hidden:true});
        assert.ok(await page.$('#kb-save:enabled'));
        assert.deepEqual(await sales.find().sort({_id:1}).toArray(),before);
        assert.deepEqual(await stock(),stockBefore);
        console.log('STATE active basket and parked sale preserved');
        assert.equal(await page.$$eval('.lines>div',lines=>lines.length),1);
        await page.click('.lines>div>button:first-of-type');
        await page.waitForSelector('#parked:enabled');
        await chord('p');
        await waitCount(20);
        const read=holdId=>page.evaluate((id,branchId)=>new Promise(resolve=>PosnicPro.get({
            url:'sales/getLatestSales',data:{type:'hold',holdId:id,expectedBranch:branchId}
        },r=>resolve(r.data),()=>resolve('error'))),String(holdId),String(branch._id));
        for(const blocked of [cleared,other,completed])assert.equal(await read(blocked),0);
        await page.setViewport({width:960,height:600});
        await page.keyboard.type('Long basket');
        await waitCount(1);
        await page.click('#parked-list .parked-entry button[aria-haspopup]');
        await page.waitForSelector('#resume-hold[open]',{visible:true});
        assert.equal(await page.$$eval('#resume-hold ul li',els=>els.length),24);
        assert.ok(await page.$eval('#leave-hold',el=>{
            const r=el.getBoundingClientRect();
            return r.bottom<=innerHeight && document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===el;
        }));
        await page.keyboard.down('Shift');
        await press('Tab');
        await page.keyboard.up('Shift');
        await press('End');
        await page.waitForFunction(()=>{
            const list=document.querySelector('#resume-hold ul');
            return list.scrollTop>0 && list.scrollTop+list.clientHeight>=list.scrollHeight-1;
        });
        assert.equal(await page.$('#held-note em'),null);
        assert.ok(await page.$eval('#held-note',el=>el.innerText.includes('<em>') && el.scrollHeight>el.clientHeight));
        await snap('long-items');
        const totalBefore=await page.$eval('#resume-hold dd',e=>e.innerText);
        await page.keyboard.down('Control');await press('f');await page.keyboard.up('Control');
        assert.ok(await page.$('#held-find:focus'));
        await page.keyboard.sendCharacter('கோப்பை · 2');
        const match=()=>page.$eval('#resume-hold li[data-match]',e=>e.innerText);
        assert.match(await match(),/· 2\s/);
        await press('Enter');
        assert.match(await match(),/· 20/);
        await press('ArrowUp');
        await press('ArrowUp');
        assert.match(await match(),/· 23/);
        await snap('held-match');
        await page.click('#held-next');
        assert.match(await match(),/· 2\s/);
        await page.focus('#held-find');
        await page.keyboard.type('missing');
        assert.equal(await page.$('#resume-hold li[data-match]'),null);
        assert.equal(await page.$$eval('#resume-hold li',els=>els.length),24);
        assert.equal(await page.$eval('#resume-hold dd',e=>e.innerText),totalBefore);
        await press('Escape');
        assert.ok(await page.$('#resume-hold[open] #held-find:focus'));
        assert.equal(await page.$eval('#held-find',e=>e.value),'');
        await page.keyboard.down('Shift');
        await press('Tab');
        await page.keyboard.up('Shift');
        assert.ok(await page.$('#held-note:focus'));
        await press('End');
        await page.waitForFunction(()=>document.querySelector('#held-note').scrollTop>0);
        await press('Escape');
        await page.focus(box);
        await page.keyboard.down('Control');
        await press('a');
        await page.keyboard.up('Control');
        await page.keyboard.type('NO-23');
        await page.waitForFunction(()=>document.querySelector('.parked-entry')?.innerText.includes('NO-23'));
        await page.click('#parked-list .parked-entry button[aria-haspopup]');
        await page.waitForSelector('#resume-hold[open]',{visible:true});
        assert.ok(await page.$eval('#held-note',el=>el.hidden && !el.querySelector('bdi').textContent));
        assert.equal(await page.$('#held-find'),null);
        await snap('without-note');
        await press('Escape');
        await page.click('#close-parked');
        await page.setViewport({width:1366,height:768});
        await page.click('#open-guide');
        await page.click('#edit-keys');
        await page.click('#key-action');
        const options='#key-action-options [role=option]';
        assert.ok(await page.$$eval(options,items=>items.length)>10);
        await snap('actions');
        await press('ArrowDown');
        await press('Escape');
        assert.equal(await page.$eval('#key-action',el=>el.textContent),'Search products');
        await page.click('#key-action');
        await page.keyboard.type('ARke');
        assert.equal(await page.$$eval(options,items=>items.length),1);
        await press('ArrowDown');
        await press('Enter');
        assert.equal(await page.$eval('#key-action',el=>el.textContent),'Parked');
        await page.focus('#key-choice');
        await chord('j');
        assert.ok(await page.$('#key-save:disabled'),'the basket finder already owns Alt+J');
        await chord('u');
        assert.ok(await page.$('#key-save:enabled'));
        await page.click('#key-save');
        await press('Escape');
        await chord('u');
        await waitCount(20);
        await press('Escape');
        console.log('STATE custom shortcut passed');
        for(const layout of ['keyboard','grid','modern']){
            await page.setViewport(layout==='grid'?{width:1024,height:768}:{width:1366,height:768});
            await page.select('.layout-choice',layout);
            await page.click('#parked');
            await waitCount(20);
            assert.ok(await page.$eval(box,e=>e===document.activeElement));
            await press('ArrowDown');
            await press('ArrowDown');
            assert.ok(await page.$eval(row,e=>e.parentElement.nextElementSibling.firstElementChild===document.activeElement));
            await press('ArrowUp');
            await press('ArrowUp');
            assert.ok(await page.$eval(box,e=>e===document.activeElement));
            await snap('first-'+layout);
            const amounts=await page.$$eval('#parked-list .parked-amount',els=>els.slice(0,4).map(el=>el.textContent));
            console.log('STATE parked currencies',amounts);
            assert.match(amounts[0],/KWD\s*150\.005/);
            assert.match(amounts[2],/JPY\s*150$/);
            assert.equal(amounts[3],'150*');
            assert.ok(await page.$eval('#parked-list [aria-live]',el=>el.textContent.includes('*')));
            await page.keyboard.sendCharacter('Gue');
            await press('ArrowDown');
            await page.keyboard.sendCharacter('st');
            await waitCount(20);
            assert.ok(await page.$(box+':focus'));
            await press('Home');await press('End');
            assert.equal(await page.$eval(box,e=>e.selectionStart),5);
            await page.keyboard.press('Backspace');
            await press('Enter');
            await page.waitForSelector(row+':focus',{timeout:6000});
            assert.equal(await page.$('#resume-hold[open]'),null);
            const rowIndex=()=>page.$$eval('#parked-list .parked-entry',entries=>entries.findIndex(e=>e.contains(document.activeElement)));
            assert.equal(await rowIndex(),0);
            await press('ArrowRight');
            const inspecting=()=>page.evaluate(()=>document.activeElement.matches('.parked-entry button:only-child[aria-haspopup="dialog"]'));
            assert.ok(await inspecting());
            await press('ArrowDown');
            assert.equal(await rowIndex(),1);
            await press('Enter');
            await page.waitForSelector('#leave-hold:focus');
            assert.equal(await page.$eval('#resume-title',el=>el.textContent),'No items');
            assert.equal(await page.$('#collect-held:not([hidden])'),null);
            await press('Escape');
            await page.waitForSelector(row+':focus');
            assert.equal(await rowIndex(),1);
            assert.ok(await inspecting());
            await press('ArrowUp');assert.equal(await rowIndex(),0);
            await press('PageDown');
            assert.ok(await rowIndex()>1 && await rowIndex()<19);
            assert.ok(await inspecting());
            await snap('page-'+layout);
            await press('End');assert.equal(await rowIndex(),19);
            assert.ok(await inspecting(),'navigation must not change Items to Resume');
            await press('PageUp');assert.ok(await rowIndex()<18);
            await press('Home');assert.equal(await rowIndex(),0);
            await press('PageUp');assert.ok(await page.$(box+':focus'));
            await page.keyboard.type('t');
            await waitCount(20);
            await page.waitForSelector('#more-parked:enabled',{visible:true});
            await page.waitForFunction(sel=>[...document.querySelectorAll(sel)].every(el=>el.innerText.includes('Guest')),{},row);
            await page.evaluate(sel=>document.querySelectorAll(sel)[19].focus(),row);
            await press('ArrowDown');
            assert.equal(await page.evaluate(()=>document.activeElement.id),'more-parked');
            if(layout==='keyboard'){
                await page.setOfflineMode(true);
                try{
                    await press('Enter');
                    await page.waitForSelector('#more-parked:not([aria-disabled])',{visible:true});
                    assert.equal(await page.evaluate(()=>document.activeElement.id),'more-parked');
                    await waitCount(20);
                }finally{await page.setOfflineMode(false);}
            }
            if(layout==='grid')await page.click('#more-parked');
            else await press('Enter');
            await waitCount(24);
            assert.ok(await page.$$eval(row,els=>els[20]===document.activeElement && new Set(els.map(el=>el.innerText)).size===24));
            assert.ok(await page.$eval('#more-parked',el=>el.hidden));
            await snap('older-'+layout);
            const position=await page.$eval('#parked-list > div',el=>el.scrollTop);
            await press('ArrowRight');
            assert.equal(await page.evaluate(()=>document.activeElement.getAttribute('aria-haspopup')),'dialog');
            if(layout==='grid')await page.evaluate(()=>document.activeElement.click());
            else await press('Enter');
            await page.waitForSelector('#resume-hold[open]',{visible:true,timeout:10000});
            assert.equal(await page.evaluate(()=>document.activeElement.id),'leave-hold');
            assert.match(await page.$eval('#held-customer',el=>el.textContent),/Guest 3$/);
            assert.match(await page.$eval('#resume-hold dd',el=>el.textContent),/KWD\s*150\.005/);
            assert.match(await page.$eval('#resume-hold li',el=>el.innerText),/KWD\s*80\.005/);
            assert.match(await page.$eval('#resume-hold ul',el=>el.innerText),/2 Pc × Croissant/);
            assert.equal(await page.$eval('#collect-held',el=>el.hidden),true);
            assert.equal(await page.$eval('#edit-held',el=>el.hidden),true);
            assert.match(await page.$eval('#resume-help',el=>el.innerText),/KWD ≠ INR/);
            await snap('items-'+layout);
            if(layout==='keyboard')await press('Escape');
            else await page.click('#leave-hold');
            await page.waitForSelector('#resume-hold[open]',{hidden:true});
            assert.equal(await page.$eval(box,el=>el.value),'Guest');
            assert.equal(await page.$eval('#parked-list > div',el=>el.scrollTop),position);
            await press('ArrowLeft');
            assert.ok(await page.$$eval(row,els=>els[20]===document.activeElement && els.length===24));
            await page.focus(box);
            await page.keyboard.down('Control');
            await press('a');
            await page.keyboard.up('Control');
            await page.keyboard.type('EA + c');
            await waitCount(1);
            assert.match(await page.$eval(row,e=>e.innerText),/H-9012/);
            await snap('parked-'+layout);
            await press('Escape');
            if(await page.$('#parked-list[open]'))await press('Escape');
            await page.waitForSelector('#parked-list[open]',{hidden:true});
            console.log('STATE branch matches',layout);
        }
        await page.click('#parked');
        await waitCount(20);
        await page.keyboard.type('9012');
        await waitCount(1);
        await press('Enter');
        assert.ok(await page.$eval(row,e=>e===document.activeElement));
        await press('Enter');
        await page.waitForSelector('#leave-hold:focus');
        const revised=process.argv.includes('--parked-revised');
        if(revised){
            const line={...items[0],item_quantity:3,total_amount:items[0].item_price*3};
            const update={items:[line,items[1]],sales_total:total+line.item_price,items_total:total+line.item_price,
                updated_date:new Date(),sales_description:'Revised at counter'};
            const result=await sales.updateOne({_id:chosen,sale_process:'Hold'},{$set:update});
            assert.equal(result.modifiedCount,1);
            Object.assign(before.find(sale=>sale._id.equals(chosen)),update);
        }
        const completedElsewhere=process.argv.includes('--parked-completed');
        const retryResume=process.argv.includes('--parked-retry');
        let reads=0;
        const interrupt=async req=>{
            if(req.method()==='GET' && new URL(req.url()).pathname==='/sales/'+chosen && ++reads===1){
                if(retryResume)return req.respond({status:503,contentType:'application/json',body:'{}'});
                // Simulate another till finishing after the last preview
                // check, before the Classic editor reads the same order.
                await sales.updateOne({_id:chosen,sale_process:'Hold'},
                    {$set:{sale_process:'Add',payment_status:'Paid',updated_date:new Date()}});
            }
            return req.continue();
        };
        if(retryResume || completedElsewhere){
            await page.setRequestInterception(true);
            page.on('request',interrupt);
        }
        if(revised){
            await page.focus('#edit-held');
            await press('Enter');
            await page.waitForSelector('#leave-hold:focus',{visible:true,timeout:6000});
            await snap('revised');
            await page.click('#compare-held');await page.waitForSelector('#held-comparison[open]');
            const amounts=await page.$$eval('#held-comparison section',nodes=>nodes.map(node=>node.innerText));
            assert.match(amounts[0],/150/);
            assert.match(amounts[1],/190/);
            assert.match(amounts[1],/Revised at counter/);
            await snap('revised-details');
            await press('Escape');await page.waitForSelector('#compare-held:focus');
            assert.match(await page.$eval('#resume-title',el=>el.textContent),/sale has changed/i);
            assert.match(await page.$eval('#resume-hold dt',el=>el.textContent),/150/);
            assert.match(await page.$eval('#resume-hold dd',el=>el.textContent),/190/);
            assert.match(await page.$eval('#held-note',el=>el.textContent),/Revised at counter/);
            const failPreview=req=>{
                const url=new URL(req.url());
                if(url.pathname==='/sales/getLatestSales' && url.searchParams.get('holdId')===String(chosen))
                    return req.respond({status:503,contentType:'application/json',body:'{}'});
                return req.continue();
            };
            await page.setRequestInterception(true);
            page.on('request',failPreview);
            try{
                await page.focus('#edit-held');
                await press('Enter');
                await page.waitForSelector('#held-alert:not(:empty)',{visible:true,timeout:8000});
                assert.equal(await page.$eval('#leave-hold:focus',el=>el.textContent),'Refresh');
                for(const selector of ['#edit-held','#collect-held','#held-tender'])
                    assert.ok(await page.$eval(selector,el=>el.hidden));
                await snap('preview-unavailable');
            }finally{
                page.off('request',failPreview);
                await page.setRequestInterception(false);
            }
            await press('Enter');
            await page.waitForSelector(box+':focus',{timeout:6000});
            await waitCount(1);
            assert.equal(await page.$eval(box,el=>el.value),'9012');
            await press('Enter');
            await page.waitForSelector(row+':focus');
            await press('Enter');
            await page.waitForSelector('#leave-hold:focus');
            console.log('STATE revised preview and failed edit recovered with filter and focus');
        }
        await page.focus('#edit-held');
        await Promise.all([page.waitForNavigation({waitUntil:'domcontentloaded',timeout:60000}),press('Enter')]);
        assert.equal(new URL(page.url()).hash,'#/sales/'+chosen+'/hold');
        if(retryResume){
            await page.waitForFunction(()=>document.querySelector('#changed-hold[open] button:focus') ||
                document.querySelector('[id^=touchsale_item_qty]'),{timeout:18000});
            await snap('resume-failed');
            assert.equal(reads,1);
            assert.equal(await page.$('[id^=touchsale_item_qty]'),null);
            assert.equal(await page.$eval('#changed-hold button:focus',el=>el.textContent),'Retry');
            await press('Enter');
            await page.waitForFunction(()=>document.querySelectorAll('[id^=touchsale_item_qty]').length===2,{timeout:20000});
            assert.equal(reads,2);
            assert.equal(await page.$('#changed-hold[open]'),null);
            page.off('request',interrupt);
            await page.setRequestInterception(false);
            console.log('STATE one failed GET, one manual retry, original hold restored');
        }
        if(completedElsewhere){
            await page.waitForSelector('#changed-hold[open], [id^=touchsale_item_qty]',{timeout:60000});
            await snap('completed-elsewhere');
            assert.equal(await page.$$eval('[id^=touchsale_item_qty]',els=>els.length),0,
                'A stale parked link must not start editing a completed sale');
            await page.waitForSelector('#changed-hold[open] button:focus',{visible:true,timeout:5000});
            assert.match(await page.$eval('#changed-hold',el=>el.innerText),/Check payment status/i);
            await press('Enter');
            await page.waitForFunction(()=>location.hash==='#/sales',{timeout:6000});
            assert.equal((await sales.findOne({_id:chosen})).payment_status,'Paid');
            assert.deepEqual(await stock(),stockBefore);
            console.log('STATE completed hold blocked before edit and redirected to sales history');
            return;
        }
        await page.waitForFunction(()=>document.querySelectorAll('[id^=touchsale_item_qty]').length===2,{timeout:60000});
        await page.waitForFunction(()=>document.querySelector('.sale-tile-grid')?.innerText.includes('Croissant'),{timeout:45000});
        const restored=await page.evaluate(async()=>{
            const value=selector=>document.querySelector(selector)?.value;
            const suggestion=await new Promise((resolve,reject)=>PosnicPro.get({
                url:'items/getOnlineItemsAjaxList',data:{query:'',type:'normal'},timeout:15000
            },resolve,()=>reject(Error('Suggestion lookup failed'))));
            return {
                customer:value('#sales_new_customer_name'),note:value('#sales_description'),total:Number(value('#grand_total')),
                quantities:Object.fromEntries(Array.from(document.querySelectorAll('[id^=touchsale_item_qty]'),
                    el=>[el.id.slice('touchsale_item_qty'.length),Number(el.value)])),
                tiles:document.querySelector('.sale-tile-grid').innerText,
                suggestions:JSON.stringify(suggestion.suggestions)
            };
        });
        assert.equal(restored.customer,sample.customer_name);
        const expected=before.find(sale=>sale._id.equals(chosen));
        assert.equal(restored.note,expected.sales_description);
        assert.equal(restored.total,expected.sales_total);
        assert.deepEqual(restored.quantities,Object.fromEntries(expected.items.map(item=>[String(item.item_id),item.item_quantity])));
        for(const source of [restored.tiles,restored.suggestions]){
            assert.match(source,/Croissant/i);
            assert.doesNotMatch(source,/Unavailable/);
        }
        console.log('STATE hydrated',restored.total,restored.quantities);
        assert.deepEqual(await stock(),stockBefore);
        await snap('reopened');
        assert.deepEqual(await sales.find().sort({_id:1}).toArray(),before);
        if(retryResume){
            const missing=id();
            await page.goto(origin+'/public/keyboard-sale.html',{waitUntil:'domcontentloaded'});
            await page.waitForSelector('#parked',{visible:true});
            const unavailable=page.waitForResponse(res=>new URL(res.url()).pathname==='/sales/'+missing);
            await page.goto(origin+'/public/dashboard.html#/sales/'+missing+'/hold',{waitUntil:'domcontentloaded'});
            assert.equal((await unavailable).status(),404);
            await page.waitForSelector('#changed-hold[open] button:focus',{visible:true,timeout:10000});
            assert.equal(await page.$eval('#changed-hold button:focus',el=>el.textContent),'Sales history');
            assert.doesNotMatch(await page.$eval('#changed-hold',el=>el.innerText),/Retry|payment status/i);
            await snap('missing-hold');
            await press('Escape');
            await page.waitForFunction(()=>location.hash==='#/sales',{timeout:6000});
            assert.deepEqual(await sales.find().sort({_id:1}).toArray(),before);
            console.log('STATE missing hold returned 404 and Escape restored history');
        }
        console.log('Parked search passed');
    }catch(error){
        console.log('STATE issue',await page.evaluate(()=>[location.hash,document.activeElement.id,document.body.innerText.slice(-280)]));
        await snap('parked-issue');
        throw error;
    }
};
