const assert=require('node:assert/strict');

// Scoped, synthetic records only. Read the two lists and open the hold for inspection.
module.exports=async(page,db,snap,desktop=false,routeHistory,searchOnly=false)=>{
    assert.ok(['localhost','127.0.0.1'].includes(new URL(page.url()).hostname));
    const branch=await db.collection('branches').findOne({branch_name:'Test Bakery'});
    assert.ok(branch?.license);
    const scope={branch_id:branch._id,license:branch.license};
    const id=()=>new branch._id.constructor();
    const customer=id(),sales=db.collection('sales'),date=new Date();
    const prefix='QA3874-';
    const cashier=await db.collection('users').findOne({username:'bakery',license:scope.license},{projection:{_id:1}});
    assert.ok(cashier);
    const records=[];
    for(const process of ['Add','Hold']){
        for(const [suffix,name,linked] of [['A','',true],['B','',false],['C','Willow',true]]){
            const count=suffix==='C'?10:1;
            records.push({...scope,branch:branch._id,_id:id(),sales_id:prefix+process+suffix,
                customer_id:linked?customer:null,customer_name:name,customer_phone:linked?'2025550189':'',
                date,created_date:date,updated_date:date,currencyCode:'INR',currencyDigits:2,
                sale_process:process,payment_status:process==='Hold'?'Unpaid':'Paid',
                ...(suffix!=='A' && process==='Add'?{
                    created_by_id:cashier._id,paid_amount:40,cash_received:100,change_due:60,
                    user_id:cashier._id,customer_id:null,customer_phone:'',payment_mode:'Cash',multi_payment:{Cash:40}
                }:{}),
                items:Array.from({length:count},(_,i)=>({
                    item_id:id(),
                    ...(process==='Hold' && suffix==='C' && (i===1 || i===7)?{
                        item_sku:i===1?'TEA+07.1':'TEA+07.2',barcode_id:i===1?'0001250':'000125'
                    }:{}),
                    ...(i===8?{sale_inline_discount_value:1.25}:i===9?{sale_inline_discount_pervalue:20,item_sku:'FIG+A.92',barcode_id:'0012390814259'}:{}),
                    item_name:process==='Hold' && suffix==='C' && (i===1 || i===7)?'Tea':i===9?'Plum + Fig · 焼菓子':suffix==='B'?'Pear tart':'Croissant '+(i+1),item_quantity:1,item_unit:'Pc',total_amount:40/count
                })),
                number_of_items:count,sales_total:40,items_total:40});
        }
    }
    assert.equal(await sales.countDocuments({...scope,sales_id:/^QA3874-/}),0);
    for(let i=0;i<11;i++){
        records.push({...records[1],items:records[0].items,_id:id(),sales_id:'QA3966-'+i,date:new Date(date.getTime()+i+1),
            ...(i===3?{payment_mode:'Split',multi_payment:{Cash:15,Card:15,Upi:10},change_due:85,
                items:[{...records[0].items[0],item_price:40}]}:{}),
            ...(i===2?{created_by_id:id()}:{}),
        });
    }
    records.push({...records[1],_id:id(),sales_id:'QA3989-Full',sale_process:'FullReturn',
        date:new Date('2026-12-19T20:30:00Z'),created_date:new Date('2026-12-19T20:30:00Z'),
        items:[],number_of_items:0,sales_total:0,items_total:0,items_return_total:40,
        items_return:[
            {returnArray:{returnValue:[{item_name:'Separate product',item_quantity:1}]}},
            {returnArray:{returnDate:new Date('2026-12-20T21:45:06Z'),returnValue:[
                {item_name:'Lime + Mint · نعناع',item_quantity:1.5,item_sku:'LIME-087'},
                {item_name:'Separate product',item_quantity:1}
            ]}}
        ]});
    const shortHold=records.find(r=>r.sales_id===prefix+'HoldB');
    shortHold.items[0].item_sku='P-097';
    for(let i=0;i<21;i++){
        records.push({...shortHold,_id:id(),sales_id:'QA4113-'+i,
            items:[{...shortHold.items[0],item_sku:'P-105'}]});
    }
    const counter={...shortHold,_id:id(),sales_id:'QA-CASH-CHANGE',channel:'pos',sale_method:'Live-Order',
        customer_name:'Walk-In-Customer',payment_pending:40,user_id:cashier._id,created_by_id:cashier._id,
        idempotency_key:String(id()),items:[{...shortHold.items[0],item_name:'Toast',item_sku:'TOAST-040',item_price:40,unit_price:40,
            sale_inline_item_price:40,pricing:{source:'catalogue'},unit_conversion:{factor:1,base_unit:'Pc'}}]};
    records.push(counter);
    const initial=await page.$eval('.layout-choice',el=>el.value);
    const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:15000});
    const press=key=>page.keyboard.press(key);
    const read=async(selector,kind,field)=>{
        await page.waitForFunction((q,prefix)=>{const rows=[...document.querySelectorAll(q)];
            return rows.length===3 && rows.every(el=>el.textContent.includes(prefix));},
            {timeout:15000},selector,prefix+kind);
        const labels=await page.$$eval(selector,(rows,part)=>Object.fromEntries(rows.map(el=>[
            el.innerText.match(/QA3874-(?:Add|Hold)([ABC])/)[1],el.querySelector(part).textContent
        ])),field);
        console.log('History labels',kind,JSON.stringify(labels));
        return labels;
    };
    const checked=new Set(),responses=[];
    const inspect=response=>{
        const url=new URL(response.url());
        const receipt=url.pathname==='/sales' && url.searchParams.get('receipt_picker')==='true';
        const held=url.pathname==='/sales/getLatestSales' && url.searchParams.get('type')==='hold';
        if(!receipt && !held)return;
        responses.push(response.json().then(result=>{
            const rows=receipt?result.data.list:result.data?JSON.parse(result.data):[];
            if(receipt && !url.searchParams.has('receipt_id') && ['uM + f','0012390814259','g+a.9','lime-087'].includes(url.searchParams.get('receipt_item'))){
                if(result.data.total!==1 || result.data.summary?.count!==1 || result.data.receiptItemFiltered!==true ||
                    rows.some(row=>'items' in row || 'lines' in row))return false;
                if(url.searchParams.get('receipt_item')==='uM + f')checked.add('item');
            }
            for(const row of rows.filter(r=>r.sales_id?.startsWith(prefix))){
                const linked=row.sales_id.endsWith('A');
                if(!receipt && !url.searchParams.has('holdId') && ('items' in row || 'sale_note' in row))return false;
                const fields=['customer_id','customer_phone','customer_email','customer_address'];
                if(fields.some(key=>Object.hasOwn(row,key)) || JSON.stringify(row).includes(String(customer)) ||
                    JSON.stringify(row).includes('2025550189') || row.customer_linked!==(linked?true:undefined))
                    return false;
                if(linked)checked.add(receipt?'receipt':url.searchParams.has('holdId')?'preview':'parked');
            }
            return true;
        }).catch(()=>false));
    };
    page.on('response',inspect);
    try{
        await sales.insertMany(records);
        await page.setViewport({width:1366,height:768});
        await page.select('.layout-choice','keyboard');
        if(searchOnly)return await require('./receipt-search.cjs')(page,snap);
        await press('F2');await wait('#product-query:focus');
        await page.keyboard.type('8123000002124');
        assert.ok(await page.$('.kb-searching #kb-save:disabled'));
        await press('Escape');
        await page.waitForFunction(()=>!document.querySelector('.kb-searching') &&
            document.activeElement.id==='product-query' && !document.activeElement.value);
        assert.equal(await page.$('.lines > div'),null);
        const expected=await page.$eval('.customer-label',el=>el.textContent.trim());
        const guest=await page.$eval('#choose-customer',el=>el.textContent.trim());
        await page.click('.kb-extra summary');
        await wait('#browse-receipts');
        await page.click('#browse-receipts');
        const receipt='#receipt-picker input[name=number]';
        await wait(receipt);
        await wait('#receipt-picker li:nth-child(10)');
        assert.ok(!(await page.$eval('#receipt-picker ol',el=>el.innerText.includes('QA3874-AddC'))));
        const product='#receipt-picker input[name=product]';
        await press('Tab');await press('Tab');await press('Enter');await press('Tab');
        await wait(product+':focus');
        for(const [query,code] of [['lime-087','LIME-087'],['g+a.9','FIG+A.92'],['0012390814259','0012390814259']]){
            await page.keyboard.type(query);
            await press('Enter');
            const result='#receipt-picker li:only-child > button:focus';
            await wait(result);
            await press('Enter');
            const matched='#receipt-picker .receipt-lines [data-match]';
            await wait(matched);
            assert.ok(await page.$eval(matched,(el,value)=>el.textContent.includes(value),code));
            if(query==='0012390814259'){
                assert.ok(await page.$eval(result,el=>{
                    const rect=el.getBoundingClientRect();
                    return el.contains(document.elementFromPoint(rect.left+24,rect.top+20));
                }),'receipt remains identifiable alongside the scanned line');
                await snap('code-match');
                await wait('#receipt-picker .return-items');
                await press('Tab');await wait('#receipt-picker .return-items:focus');await press('Enter');
                await wait('#refund-find:focus');
                await wait('#refund .refund-line[data-match] .refund-codes');
                assert.equal(await page.$eval('#refund-find',el=>el.value),query);
                await page.setViewport({width:360,height:640});
                await press('Enter');
                await wait('#refund .refund-line[data-match] input:focus');
                assert.ok(await page.$eval('#refund input:focus',el=>el.getAttribute('aria-label').includes('FIG+A.92')));
                assert.ok(await page.$eval('#refund',el=>el.scrollWidth<=el.clientWidth+1));
                assert.equal(await page.$$eval('#refund .refund-line input',els=>els.filter(el=>!/^([0٠])$/.test(el.value)).length),0);
                const boxes=await page.$$eval('#refund [data-match] .refund-codes bdi',nodes=>nodes.map(node=>{
                    const {left,right,top,bottom}=node.getBoundingClientRect();
                    return {left,right,top,bottom};
                }));
                assert.equal(boxes.length,2);
                const [a,b]=boxes;
                assert.ok(a.bottom<=b.top || b.bottom<=a.top || a.right+6<=b.left || b.right+6<=a.left,
                    'SKU and barcode stay visually separated in both reading directions');
                await snap('code-return');
                await press('Escape');await wait('#receipt-picker .return-items:focus');
                await page.setViewport({width:1366,height:768});
            }
            await page.focus(product);
            await page.keyboard.down('Control');await press('a');await page.keyboard.up('Control');
        }
        console.log('Matched returned SKU, partial literal SKU and leading-zero barcode. Return focused without selection.');
        await page.keyboard.sendCharacter('uM + f');
        await press('Enter');
        const hit='#receipt-picker li:only-child > button:focus';
        await wait(hit);
        assert.match(await page.$eval(hit,el=>el.innerText),/QA3874-AddC/);
        await snap('confirm-up');
        await page.setViewport({width:360,height:640});
        await press('Enter');
        const line='#receipt-picker .receipt-lines [data-match]';
        await wait(line);
        assert.match(await page.$eval(line,el=>el.innerText),/Plum \+ Fig/);
        assert.ok(await page.$eval(line,el=>{
            const r=el.getBoundingClientRect();
            return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
        }),'matched receipt item is in view');
        const discounts=await page.$$eval('#receipt-picker .receipt-line-discount bdi',els=>
            els.map(el=>el.textContent.replace(/[٠-٩]/g,x=>x.charCodeAt(0)-1632)));
        assert.equal(discounts.length,2);
        assert.match(discounts[0],/1[.٫]25/);
        assert.match(discounts[0],/INR/);
        // Arabic number formatting can insert direction marks beside the percent sign.
        assert.match(discounts[1].replace(/[\u061c\u200e\u200f]/g,''),/^20\s*[%٪]$/);
        await snap('partial');
        const amounts=await page.$$eval('#receipt-picker .receipt-line-amount',nodes=>nodes.map(el=>el.textContent));
        assert.equal(amounts.length,10);
        assert.ok(amounts.every(value=>value.includes('INR') && /4[.٫]00|٤٫٠٠/.test(value)));
        assert.ok(await page.$eval('#receipt-picker',el=>el.scrollWidth<=el.clientWidth+1));
        const alignment=await page.$$eval('#receipt-picker .receipt-line-amount',els=>els.map(el=>{
            const text=el.previousElementSibling.getBoundingClientRect(),price=el.getBoundingClientRect();
            const rtl=getComputedStyle(el.parentElement).direction==='rtl';
            return {gap:rtl?text.left-price.right:price.left-text.right,edge:rtl?price.left:price.right};
        }));
        assert.ok(alignment.every(({gap,edge})=>gap>=10 && Math.abs(edge-alignment[0].edge)<=1));
        console.log('Ten recorded receipt amounts',amounts[0]);
        const action='#receipt-picker .return-items';
        await wait(action);
        await press('Tab');await wait(action+':focus');
        const panel='#receipt-picker .receipt-payment',copy='#receipt-picker .preview-copy';
        const previous=async()=>{await page.keyboard.down('Shift');await press('Tab');await page.keyboard.up('Shift');};
        await press('Tab');await wait(copy+':focus');
        await press('Tab');await wait(panel+' summary:focus');await press('Enter');
        await wait(panel+' bdi');
        const tender=await page.$$eval(panel+' bdi',els=>els.map(el=>el.textContent.replace(/[٠-٩]/g,x=>x.charCodeAt(0)-1632)));
        assert.deepEqual(tender.map(text=>text.match(/[0-9]+/)[0]),['40','100','60']);
        await snap('payment-up');
        // Totals alone cannot supply an original unit rate for a historical copy.
        await previous();await wait(copy+':focus');
        const incomplete=page.waitForResponse(res=>new URL(res.url()).pathname==='/sales/keyboard-receipt',
            {timeout:15000});
        await press('Enter');
        assert.equal((await incomplete).status(),409);
        await wait('#saved-receipt [role=alert]:not(:empty)');
        assert.equal(await page.$('#saved-receipt iframe,#saved-receipt .receipt-output:not([hidden])'),null);
        await press('Escape');await wait(copy+':focus');
        await press('Tab');await wait(panel+' summary:focus');await press('Enter');
        await previous();await wait(copy+':focus');await previous();
        await wait(action+':focus');await press('Enter');
        await wait('#refund-find:focus');
        assert.equal(await page.$eval('#refund-find',el=>el.value),'uM + f');
        await wait('#refund .refund-line[data-match]');
        await snap('confirm-down');
        await press('Enter');
        await wait('#refund .refund-line[data-match] input:focus');
        assert.match(await page.$eval('#refund input:focus',el=>el.getAttribute('aria-label')),/Plum/);
        assert.equal(await page.$$eval('#refund .refund-line input',els=>els.filter(el=>!/^([0٠])$/.test(el.value)).length),0);
        await press('Escape');
        await wait(action+':focus');
        await page.keyboard.down('Shift');await press('Tab');await page.keyboard.up('Shift');
        await wait(hit);
        await press('ArrowUp');
        await wait(product+':focus');
        await page.keyboard.down('Control');await press('a');await page.keyboard.up('Control');
        await page.keyboard.sendCharacter('Pear');
        await press('Enter');await wait(hit);
        await press('Enter');await wait(action);
        await press('Tab');await wait(action+':focus');await press('Enter');
        await wait('#refund .refund-line input:focus');
        assert.equal(await page.$('#refund-find'),null);
        assert.match(await page.$eval('#refund input:focus',el=>el.getAttribute('aria-label')),/Pear tart/);
        await snap('quote-up');
        await press('Escape');await wait(action+':focus');
        await page.focus(product);
        await page.keyboard.down('Control');await press('a');await page.keyboard.up('Control');
        await page.keyboard.sendCharacter('e + min');
        await press('Enter');await wait(hit);
        await press('Enter');
        await wait('#receipt-picker .receipt-returned [data-match]');
        assert.equal(await page.$('#receipt-picker li > button[aria-keyshortcuts]'),null);
        await page.focus('#receipt-picker li > button');
        await page.keyboard.down('Control');await press('p');await page.keyboard.up('Control');
        assert.equal(await page.$('#saved-receipt[open]'),null);
        assert.equal(await page.$(action),null);
        const historical=await page.$eval('#receipt-picker .receipt-lines',el=>el.innerText);
        assert.match(historical,/Lime [+] Mint/);
        assert.doesNotMatch(historical,/Separate product/);
        assert.equal(await page.$$eval('#receipt-picker .receipt-event',els=>els.length),1);
        const zone=await page.$eval('#receipt-picker [role=status] bdi:last-child',el=>el.textContent);
        const stamp=await page.$eval('#receipt-picker .receipt-event time',el=>[el.dateTime,el.textContent]);
        assert.equal(stamp[0],'2026-12-20T21:45:06.000Z');
        console.log('Receipt event zone',zone,stamp[1]);
        assert.match(stamp[1],zone==='UTC'?/9:45:06|21:45:06/:/3:15:06|03:15:06|٣:١٥:٠٦/);
        await snap('slip-up');
        assert.equal(await page.$(panel),null);
        for(const index of [3,2]){
            await page.click('#receipt-picker form button[type=button]');
            await page.type(receipt,'QA3966-'+index);
            await press('Enter');await wait(hit);
            assert.ok(await page.$eval(hit,(el,i)=>el.firstElementChild.textContent.endsWith('QA3966-'+i),index));
            if(index===3){
                assert.match(await page.$eval(hit,el=>el.getAttribute('aria-keyshortcuts')),/Control\+p/);
                await page.keyboard.down('Control');await press('p');await page.keyboard.up('Control');
                await wait('#saved-receipt iframe');
                await wait('#saved-receipt .receipt-output .primary');
                assert.match(await page.$eval('#saved-receipt iframe',el=>el.srcdoc),/QA3966-3/);
                await press('Escape');await wait(hit);
                assert.equal(await page.$eval(hit,el=>el.getAttribute('aria-expanded')),'false');
                console.log('Direct preview restored filtered row, returned receipt shortcut excluded');
            }
            await press('Enter');await wait(panel+' summary');
            if(index===2){
                assert.equal(await page.$(copy),null,'Another cashier cannot offer a copy');
                assert.equal(await page.$('#receipt-picker li > button[aria-keyshortcuts]'),null);
            }
            await page.focus(panel+' summary');
            const response=page.waitForResponse(res=>new URL(res.url()).pathname==='/sales/keyboard-receipt',
                {timeout:15000});
            await press('Enter');
            assert.equal((await response).status(),index===3?200:409);
            if(index===3){
                await wait(panel+' bdi');
                const values=await page.$$eval(panel+' bdi',els=>els.map(el=>el.textContent.replace(/[٠-٩]/g,x=>x.charCodeAt(0)-1632)));
                assert.deepEqual(values.map(text=>text.match(/[0-9]+/)[0]),['15','15','10','100','85']);
                await snap('payment-down');
                if(!desktop || routeHistory){
                    // A paid bill remains readable while just its tender lookup is interrupted.
                    await press('Enter');
                    await page.waitForFunction(sel=>!document.querySelector(sel+' bdi'),{},panel);
                    let reads=0;
                    const failRead=req=>{
                        if(new URL(req.url()).pathname==='/sales/keyboard-receipt'){
                            reads++;
                            if(reads===1)return req.respond({status:503,contentType:'application/json',body:'{}'});
                            if(reads===2)return req.abort('failed');
                        }
                        return req.continue();
                    };
                    if(routeHistory)routeHistory(failRead);
                    else{
                        await page.setRequestInterception(true);
                        page.on('request',failRead);
                    }
                    try{
                        await press('Enter');
                        for(const n of [1,2]){
                            await wait(panel+' button');
                            assert.equal(reads,n);
                            assert.ok(await page.$(panel+' summary:focus'));
                            assert.equal(await page.$(panel+' bdi'),null);
                            assert.ok(await page.$('#receipt-picker .receipt-line-amount'));
                            await press('Tab');await wait(panel+' button:focus');
                            if(n===1)await snap('payment-retry');
                            await press('Enter');
                        }
                        await wait(panel+' bdi');
                        assert.equal(reads,3);
                        assert.ok(await page.$(panel+' summary:focus'));
                        assert.equal(await page.$(panel+' button:not(.preview-copy)'),null);
                        assert.deepEqual(await page.$$eval(panel+' bdi',els=>els.map(el=>
                            el.textContent.replace(/[٠-٩]/g,x=>x.charCodeAt(0)-1632))),values);
                        await snap('payment-recovered');
                        await previous();await wait(copy+':focus');await press('Enter');
                        await wait('#saved-receipt iframe');
                        await wait('#saved-receipt .receipt-output button');
                        const rendered=await page.$eval('#saved-receipt iframe',el=>el.srcdoc);
                        assert.match(rendered,/QA3966-3/);
                        assert.match(rendered,/40[.]00/);
                        assert.ok((rendered.match(/40[.]00/g)||[]).length>=4,'Rate, amount, subtotal and total match');
                        assert.ok(await page.$eval('#saved-receipt',dialog=>dialog.scrollWidth<=dialog.clientWidth+1));
                        await snap('receipt-copy');
                        await press('Escape');
                        await wait(copy+':focus');
                        console.log('Two interrupted tender reads recovered with keyboard, no automatic requests');
                    }finally{
                        if(routeHistory)routeHistory(null);
                        else{
                            page.off('request',failRead);
                            await page.setRequestInterception(false);
                        }
                    }
                }
            }else{
                await wait(panel+' > div:not([aria-busy]):not(:empty)');
                assert.equal(await page.$(panel+' bdi'),null);
                assert.equal(await page.$(panel+' button'),null);
                assert.ok(await page.$('#receipt-picker .receipt-line-amount'));
                await snap('payment-unavailable');
            }
        }
        await page.click('#receipt-picker form button[type=button]');
        await page.type(receipt,'QA3989-Full');
        await press('Enter');await wait(hit);await press('Enter');
        const history='#receipt-picker .receipt-history';
        await wait(history+' summary');
        assert.equal(await page.$(history+'[open]'),null);
        await press('Tab');await wait(history+' summary:focus');
        await press('Enter');await wait(history+' .receipt-event');
        assert.deepEqual(await page.$$eval(history+' .receipt-event',els=>els.map(el=>[
            el.querySelectorAll('time').length,el.children.length-1
        ])),[[0,1],[1,2]]);
        assert.equal(await page.$(action),null);
        assert.match(await page.$eval(history+' summary',el=>el.textContent),/[2٢]$/);
        assert.ok(await page.$$eval(history+' .receipt-event',els=>els.every(el=>{
            const r=el.getBoundingClientRect();
            return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
        })),'both refunds are visible after opening the history');
        await snap('quote-down');
        await press('Enter');
        assert.equal(await page.$(history+'[open]'),null);
        await page.click('#receipt-picker form button[type=button]');
        assert.equal(await page.$eval(product,el=>el.value),'');
        await page.click('#receipt-picker summary');
        await page.setViewport({width:1366,height:768});
        await page.type(receipt,prefix);
        await press('Enter');
        const receiptLabels=await read('#receipt-picker li > button','Add','bdi:nth-child(3)');
        await snap('keyboard-list');
        for(const width of [360,320]){
            await page.setViewport({width,height:640});
            await page.focus(receipt);
            await page.evaluate(()=>document.fonts.ready.then(()=>true));
            const fit=await page.$eval('#receipt-picker',dialog=>({
                width:innerWidth,
                overflow:dialog.scrollWidth-dialog.clientWidth,
                rows:[...dialog.querySelectorAll('li > button')].map(row=>row.offsetHeight)
            }));
            console.log('Narrow history',JSON.stringify(fit));
            await snap(width===360?'keyboard-review':'grid-review');
            assert.equal(fit.width,width);
            assert.ok(fit.overflow<=1 && fit.rows.every(height=>height>=44));
        }
        const person='#receipt-picker input[name=customer]';
        await press('Tab');
        await wait(person+':focus');
        await page.type(person,'Willow');
        await press('Enter');
        await wait('#receipt-picker li:only-child > button:focus');
        assert.match(await page.$eval('#receipt-picker li',el=>el.textContent),/Willow/);
        await press('ArrowUp');
        await wait(person+':focus');
        await page.setViewport({width:1366,height:768});
        await press('Escape');
        await page.waitForSelector('#receipt-picker',{hidden:true,timeout:5000});
        await page.click('#parked');
        await wait('#parked-list input');
        await wait('#more-parked:not([hidden])');
        assert.equal(await page.$$eval('#parked-list .parked-entry',rows=>rows.length),20);
        assert.ok(!await page.$eval('#parked-list',el=>el.innerText.includes('QA3874-HoldC')));
        await page.type('#parked-list input',prefix);
        const row='#parked-list .parked-entry > button:first-child';
        const heldLabels=await read(row,'Hold','bdi');
        await snap('grid-list');
        const field='#parked-list input';
        const ready='#reload-parked:enabled';
        await page.setViewport({width:360,height:640});
        const replaceSearch=async value=>{
            await page.focus(field);
            await page.keyboard.down('Control');
            await press('a');
            await page.keyboard.up('Control');
            await page.keyboard.sendCharacter(value);
            await wait(ready);
        };
        const match='#resume-hold li[data-match]';
        // Deliberately change only this synthetic order before submission.
        // A refused request must never be replayed while inspecting the change.
        await replaceSearch(counter.sales_id);
        assert.equal((await page.$$(row)).length,1);
        await page.click(row);
        await wait('#held-given');
        assert.match(await page.$eval('#held-given',el=>el.value),/^(40[.٫]00|٤٠[.٫]٠٠)$/);
        await page.focus('#held-given');
        await page.keyboard.type('100');
        const revised=new Date(+date+1000);
        const changedOrder={updated_date:revised,payment_pending:80,sales_total:80,items_total:80,
            items:[{...counter.items[0],item_quantity:2,total_amount:80}]};
        assert.equal((await sales.updateOne({_id:counter._id,updated_date:date},{$set:changedOrder})).modifiedCount,1);
        let submissions=0;
        const path='/sales/keyboard-held-cash/'+counter._id;
        const countCash=r=>{if(new URL(r.url()).pathname===path)submissions++;};
        page.on('request',countCash);
        try{
            const refused=page.waitForResponse(r=>new URL(r.url()).pathname===path,{timeout:12000});
            await press('Enter');await wait('#collect-held:focus');await press('Enter');
            assert.equal((await refused).status(),409);
            await wait('#leave-hold:focus');await press('Enter');
            await wait(field+':focus');await wait(ready);
            assert.equal(await page.$eval(field,el=>el.value),counter.sales_id);
            await page.click(row);
            await wait('#compare-held:focus');
            assert.equal(await page.$eval('#held-given',el=>el.value),'');
            assert.ok(await page.$('#collect-held:disabled'));
            await snap('cash-reopen');
            await press('Enter');await wait('#held-comparison[open] button:focus');
            const totals=await page.$$eval('#held-comparison h3 bdi',els=>els.map(el=>el.textContent));
            assert.match(totals[0],/40|٤٠/);assert.match(totals[1],/80|٨٠/);
            await snap('cash-diff');
            await press('Escape');await wait('#held-given:focus');
            await press('Enter');assert.ok(await page.$('#held-given:focus'));
            await page.keyboard.type('100');
            assert.match(await page.$eval('#held-change',el=>el.textContent),/20|٢٠/);
            await press('Escape');await wait(field+':focus');await wait(ready);
            assert.equal(submissions,1);
            assert.deepEqual(await sales.findOne({_id:counter._id}),{...counter,...changedOrder});
            console.log('Refused 40 to 80 cash comparison, blank entry, 20 change, one request and unpaid');
            // Simulate a rejected seller on a stale revision. If interception
            // fails the real endpoint must still refuse the changed order.
            if(routeHistory){
                await page.click(row);
                await wait('#held-given');
                assert.equal((await sales.updateOne({_id:counter._id,updated_date:revised},
                    {$set:{updated_date:date}})).modifiedCount,1);
                let replies=0;
                try{
                    routeHistory(req=>{
                        if(new URL(req.url()).pathname!==path)return req.continue();
                        replies++;
                        return req.respond({status:409,contentType:'application/json',body:JSON.stringify({
                            type:'error',status:false,data:{code:'hold_changed',issue:'seller',stillParked:true,submission_outcome:'not_saved'}
                        })});
                    });
                    await page.focus('#held-given');
                    await page.keyboard.type('100');
                    await press('Enter');await wait('#collect-held:focus');await press('Enter');
                    await wait('#leave-hold:focus');
                    assert.equal(replies,1);
                    assert.ok(await page.$('#edit-held:not([hidden])'));
                    assert.ok(await page.$('#collect-held[hidden]'));
                    await snap('seller-refusal');
                    await press('Escape');await wait(field+':focus');await wait(ready);
                    console.log('Simulated seller refusal with Edit and no second tender');
                }finally{
                    routeHistory(null);
                    assert.equal((await sales.updateOne({_id:counter._id,updated_date:date,payment_status:'Unpaid'},
                        {$set:{updated_date:revised}})).modifiedCount,1);
                }
            }
        }finally{
            page.off('request',countCash);
            const restore=Object.fromEntries(Object.keys(changedOrder).map(key=>[key,counter[key]]));
            assert.equal((await sales.updateOne({_id:counter._id,updated_date:revised,payment_status:'Unpaid'},{$set:restore})).modifiedCount,1);
        }
        await replaceSearch('p-097');
        assert.equal((await page.$$(row)).length,1);
        await page.click(row);
        await wait('#resume-hold[open] #leave-hold:focus');
        assert.ok(await page.$eval(match,el=>el.innerText.includes('P-097')));
        await press('Escape');await wait(row+':focus');
        await replaceSearch('a+07.2');
        assert.equal(await page.$eval(row+' .parked-match',el=>el.textContent),'Tea · TEA+07.2');
        await press('Enter');await wait(row+':focus');await press('Enter');
        await wait('#resume-hold[open] #leave-hold:focus');
        assert.equal(await page.$eval('#held-find',el=>el.value),'a+07.2');
        assert.ok(await page.$eval(match,el=>el.innerText.includes('TEA+07.2')));
        await press('Escape');await wait(row+':focus');
        // Scanner Enter while a search is pending must focus, never open, the result.
        await page.focus(field);
        await page.keyboard.down('Control');await press('a');await page.keyboard.up('Control');
        await page.keyboard.type('000125');
        await press('Enter');await wait(row+':focus');
        assert.equal(await page.$('#resume-hold[open]'),null);
        assert.equal(await page.$eval(row+' .parked-match',el=>el.textContent),'Tea · 000125');
        assert.equal(await page.$eval('.parked-search-hint',el=>getComputedStyle(el).visibility),'hidden');
        await snap('park-code');
        await press('Enter');await wait('#resume-hold[open] #leave-hold:focus');
        const verifyLine=async(index,code)=>{
            assert.ok(await page.$eval(match,(line,index,code)=>{
                const r=line.getBoundingClientRect(),box=line.parentNode.getBoundingClientRect();
                return line.parentNode.children[index]===line && line.innerText.includes(code) &&
                    r.top>=box.top-1 && r.bottom<=box.bottom+1 && line.scrollWidth<=line.clientWidth+1;
            },index,code),'highlight the right saved product and show its code');
        };
        await verifyLine(7,'TEA+07.2');
        assert.ok(await page.$eval('.held-find output bdi',el=>{
            const x=i=>{
                const range=document.createRange();
                range.setStart(el.firstChild,i);range.setEnd(el.firstChild,i+1);
                return range.getBoundingClientRect().left;
            };
            return x(0)<x(el.textContent.length-1);
        }),'current position precedes match count in RTL too');
        assert.ok(await page.$eval(match,li=>{
            const range=document.createRange();
            range.selectNodeContents(li.querySelector('span > bdi'));
            const edge=getComputedStyle(li).direction==='rtl'?'right':'left';
            return Math.abs(li.firstElementChild.getBoundingClientRect()[edge]-range.getBoundingClientRect()[edge])<2;
        }),'align the product to the reading edge independently of its language');
        await snap('park-preview');
        await page.keyboard.down('Control');await press('f');await page.keyboard.up('Control');
        await wait('#held-find:focus');
        await press('ArrowDown');await verifyLine(1,'TEA+07.1');
        await press('ArrowUp');await verifyLine(7,'TEA+07.2');
        await press('Escape');assert.equal(await page.$(match),null);
        await press('Escape');await wait(row+':focus');
        const held=records.find(r=>r.sales_id===prefix+'HoldC');
        const original={_id:held._id,'items.7.barcode_id':'000125'};
        const changed={_id:held._id,'items.7.barcode_id':'000126'};
        assert.equal((await sales.updateOne(original,{$set:{'items.7.barcode_id':'000126'}})).modifiedCount,1);
        try{
            await press('Enter');await wait(ready+':focus');
            assert.equal(await page.$('#resume-hold[open]'),null);
            await snap('park-changed');
        }finally{
            assert.equal((await sales.updateOne(changed,{$set:{'items.7.barcode_id':'000125'}})).modifiedCount,1);
        }
        console.log('Parked exact code outranked prefix, navigation preserved order and changed code stopped preview');
        await replaceSearch('000125');
        await press('Enter');await wait(row+':focus');await press('Enter');
        await wait('#resume-hold[open] #leave-hold:focus');
        assert.equal(await page.$('#compare-held:not([hidden])'),null);
        const revision={'items.7.item_sku':'TEA+08.1','items.7.barcode_id':'000126',sales_description:'No sugar'};
        assert.equal((await sales.updateOne(original,{$set:revision})).modifiedCount,1);
        try{
            await page.focus('#edit-held');await press('Enter');
            await wait('#compare-held:not([hidden])');
            await wait('#leave-hold:focus');
            await page.focus('#compare-held');await press('Enter');
            await wait('#held-comparison[open] button:focus');
            const columns=await page.$$eval('#held-comparison section',nodes=>nodes.map(n=>({
                lines:n.querySelectorAll('li').length,total:n.querySelector('h3 bdi').textContent,text:n.innerText
            })));
            assert.deepEqual(columns.map(c=>c.lines),[1,1]);
            assert.equal(columns[0].total,columns[1].total);
            assert.match(columns[0].text,/TEA\+07\.2/);
            assert.match(columns[1].text,/TEA\+08\.1/);
            assert.match(columns[1].text,/No sugar/);
            assert.ok(columns.every(c=>!c.text.includes('TEA+07.1')));
            for(const width of [360,1366]){
                await page.setViewport({width,height:width===360?640:768});
                assert.ok(await page.$eval('#held-comparison',el=>el.scrollWidth<=el.clientWidth+1 &&
                    el.lastElementChild.scrollWidth<=el.lastElementChild.clientWidth+1 &&
                    [...el.querySelectorAll('section')].every(section=>section.scrollHeight<=section.clientHeight+1) &&
                    [...el.querySelectorAll('.held-codes')].every(code=>{
                        const r=code.getBoundingClientRect();
                        return code.contains(document.elementFromPoint(r.left+4,r.top+r.height/2));
                    })),'both revised codes fit without an inner column scroll');
                assert.ok(await page.$eval('#held-compare-title bdi',el=>{
                    const range=document.createRange();
                    range.selectNodeContents(el);
                    return el.textContent==='QA3874-HoldC' && getComputedStyle(el).direction==='ltr' &&
                        new Set([...range.getClientRects()].map(rect=>Math.round(rect.top))).size===1;
                }),'complete order number stays together');
                await snap('compare-'+width);
            }
            await press('Escape');await wait('#compare-held:focus');
            assert.equal(await page.$('#held-comparison[open]'),null);
            await press('Escape');await wait(field+':focus');await wait(ready);
            assert.equal(await page.$eval(field,el=>el.value),'000125');
            assert.equal(await page.$eval(row+' .parked-match',el=>el.textContent),'Tea · 0001250');
            await page.setViewport({width:360,height:640});
        }finally{
            assert.equal((await sales.updateOne(changed,{$set:{'items.7':held.items[7]},$unset:{sales_description:1}})).modifiedCount,1);
        }
        console.log('Same-total revision isolated the changed Tea and note, restored focus and refreshed the filtered list');
        await replaceSearch('uM + f');
        await snap('collect');
        assert.deepEqual(await page.$$eval(row,buttons=>buttons.map(b=>[
            b.innerText.includes('QA3874-HoldC'),b.querySelector('.parked-match')?.textContent
        ])),[[true,'Plum + Fig · 焼菓子']]);
        const offset=await page.$eval(row,button=>{
            const label=button.querySelector('bdi').getBoundingClientRect();
            const range=document.createRange();
            range.selectNodeContents(button.querySelector('.parked-match'));
            const edge=getComputedStyle(button).direction==='rtl'?'right':'left';
            return Math.abs(range.getBoundingClientRect()[edge]-label[edge]);
        });
        console.log('Parked item alignment',offset);
        assert.ok(offset<2);
        await press('Enter');
        await wait(row+':focus');
        await press('Enter');
        await wait('#resume-hold[open] #leave-hold:focus');
        const reductions=await page.$$eval('#resume-hold .held-discount bdi',els=>
            els.map(el=>el.textContent.replace(/[٠-٩]/g,x=>x.charCodeAt(0)-1632)));
        assert.equal(reductions.length,2);
        assert.match(reductions[0],/1[.٫]25/);
        assert.match(reductions[1].replace(/[\u061c\u200e\u200f]/g,''),/^20\s*[%٪]$/);
        await snap('paid');
        assert.ok(await page.$eval('#resume-hold ul',ul=>{
            const line=ul.querySelector('li[data-match]');
            if(!line || !line.textContent.includes('Plum + Fig'))return false;
            const r=line.getBoundingClientRect(),box=ul.getBoundingClientRect();
            return r.top>=box.top-1 && r.bottom<=box.bottom+1 && r.bottom<=innerHeight;
        }),'item hit is visible on opening the order');
        await press('Escape');
        await wait(row+':focus');
        await replaceSearch(prefix);
        await read(row,'Hold','bdi');
        await page.focus(ready);
        await press('Enter');
        await read(row,'Hold','bdi');
        console.log('Refresh search focus',await page.$eval(field,el=>el===document.activeElement));
        assert.ok(await page.$(field+':focus'),'Refresh returns to parked search');
        if(!desktop || routeHistory){
            const match=url=>url.pathname==='/sales/getLatestSales' &&
                url.searchParams.get('type')==='hold' && url.searchParams.get('search')===prefix+'Hold';
            let attempts=0,release;
            const delayed=new Promise(resolve=>{release=resolve;});
            const pending=[];
            let delayEdit=false;
            const interrupt=async req=>{
                const url=new URL(req.url());
                if(delayEdit && url.pathname==='/sales/getLatestSales' && url.searchParams.has('holdId')){
                    delayEdit=false;
                    await new Promise(done=>pending.push({id:url.searchParams.get('holdId'),done}));
                }
                if(match(url)){
                    if(++attempts===1)return req.abort('failed');
                    await delayed;
                }
                return req.continue();
            };
            if(routeHistory)routeHistory(interrupt);
            else{
                await page.setRequestInterception(true);
                page.on('request',interrupt);
            }
            try{
                await page.keyboard.sendCharacter('Hold');
                await wait(ready);
                assert.equal(attempts,1);
                assert.equal(await page.$(row),null);
                await snap('problem');
                await press('Enter');
                await wait('#reload-parked:disabled');
                await press('Enter');
                release();
                await page.waitForSelector(row+':focus',{timeout:4000});
                assert.equal(attempts,2);
                assert.equal(await page.$('#resume-hold[open]'),null);
                await press('ArrowUp');
                await wait(field+':focus');
                await snap('recovery');

                // Hold both Edit reads in flight and release the older one first.
                // A previous dialog must never block or unlock the next order.
                const edit='#edit-held';
                const openNext=async()=>{
                    await press('ArrowDown');
                    await wait(row+':focus');
                    await press('Enter');
                    await wait('#leave-hold:focus');
                    const label=await page.$eval('#held-customer',el=>el.textContent);
                    await press('Tab');
                    await wait(edit+':focus');
                    return label;
                };
                const startRead=async()=>{
                    delayEdit=true;
                    await press('Enter');
                    await wait(edit+'[aria-busy=true]');
                };
                const finishRead=async index=>{
                    const {id,done}=pending[index];
                    const reply=page.waitForResponse(r=>new URL(r.url()).searchParams.get('holdId')===id,{timeout:6000});
                    done();
                    await (await reply).json();
                    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true)))));
                };
                const first=await openNext();
                await startRead();
                await press('Escape');
                await wait(row+':focus');
                const second=await openNext();
                assert.notEqual(first,second);
                await snap('modern-list');
                assert.equal(await page.$eval(edit,el=>el.hasAttribute('aria-busy')),false,'Previous edit still blocks next hold');
                await startRead();
                await finishRead(0);
                assert.equal(pending.length,2);
                assert.notEqual(pending[0].id,pending[1].id);
                assert.ok(await page.$(edit+'[aria-busy=true]:focus'));
                assert.equal(await page.$eval('#held-customer',el=>el.textContent),second);
                await snap('modern-review');
                await press('Escape');
                await wait(row+':focus');
                await finishRead(1);
                assert.ok(await page.$('#parked-list[open]'));
                assert.equal(await page.$('#resume-hold[open]'),null);
                console.log('STATE delayed Edit isolated across two orders, Escape cancelled both');

                // Now finish in reverse order while a fresh preview of the
                // first record is open. IDs alone cannot identify this view.
                await press('Home');
                await press('ArrowUp');
                await wait(field+':focus');
                for(const label of [first,second]){
                    assert.equal(await openNext(),label);
                    await startRead();
                    await press('Escape');
                    await wait(row+':focus');
                }
                await press('Home');
                await press('ArrowUp');
                await wait(field+':focus');
                assert.equal(await openNext(),first);
                assert.equal(pending.length,4);
                await finishRead(3);
                await finishRead(2);
                assert.ok(await page.$(edit+':focus:not([aria-busy])'));
                assert.equal(await page.$eval('#held-customer',el=>el.textContent),first);
                await press('Escape');
                await wait(row+':focus');
                console.log('STATE reverse completion preserved reopened preview and focus');
            }finally{
                for(const request of pending)request.done();
                release();
                if(routeHistory)routeHistory(null);
                else{
                    page.off('request',interrupt);
                    await page.setRequestInterception(false);
                }
            }
        }
        await page.setViewport({width:1366,height:768});
        const linked=await page.evaluateHandle(sel=>[...document.querySelectorAll(sel)]
            .find(el=>el.innerText.includes('QA3874-HoldA')),row);
        assert.equal(await linked.asElement().evaluate(el=>el.getAttribute('aria-haspopup')),'dialog');
        await linked.asElement().click();
        await wait('#resume-hold[open] #held-customer');
        const buyer=await page.$eval('#held-customer',el=>el.textContent);
        console.log('Hold preview label',buyer);
        await snap('review');
        for(const labels of [receiptLabels,heldLabels])assert.deepEqual(labels,{A:expected,B:guest,C:'Willow'});
        assert.ok(buyer.includes(expected)&&!buyer.includes(guest));
        for(const value of [JSON.stringify(receiptLabels),JSON.stringify(heldLabels),buyer]){
            assert.ok(!value.includes('0189')&&!value.includes(String(customer)));
        }
        assert.ok((await Promise.all(responses)).every(Boolean));
        assert.deepEqual([...checked].sort(),['item','parked','preview','receipt']);
        console.log('Receipt and hold customer classification and minimized responses passed');
    }finally{
        page.off('response',inspect);
        if(desktop){
            await page.evaluate(()=>document.querySelectorAll('dialog[open]').forEach(el=>el.close()));
            await page.select('.layout-choice',initial);
            for(const row of records){
                assert.deepEqual(await sales.findOne({_id:row._id}),row);
                assert.equal((await sales.deleteOne(row)).deletedCount,1);
            }
            assert.equal(await sales.countDocuments({...scope,sales_id:/^QA3874-/}),0);
            console.log('Only unchanged synthetic history fixtures removed');
        }
    }
};
