'use strict';
const assert = require('node:assert/strict');
// Disposable sandbox only. Exercise real branch settings, lists and history queries.
module.exports = async function historyChoices(page,{origin,db}) {
 assert.equal(new URL(page.url()).origin,origin);
 assert.ok(['127.0.0.1','localhost'].includes(new URL(origin).hostname));
 await page.waitForFunction(()=>location.hash==='#/dashboard' && window.PosnicPro?.sales && document.readyState!=='loading',{timeout:65000});
 const branch=await db.collection('branches').findOne({branch_name:'Test Bakery'});
 const user=await db.collection('users').findOne({username:'bakery'});
 assert.ok(branch && user);
 const scope={license:branch.license,branch_id:branch._id};
 const sales=db.collection('sales');
 assert.equal(await sales.countDocuments(),0);
 // Seed before login so the client and restaurant query see the same branch.
 assert.equal(branch.time_zone,'Pacific/Kiritimati');
 const branchDay=new Date(Date.now()+14*3600000).toISOString().slice(0,10);
 const list=Array.from({length:18},(_,i)=>String(i+1).padStart(2,'0'));
 const hours=Object.fromEntries(['sun','mon','tue','wed','thu','fri','sat'].map(day=>[day,[{open:'11:00',close:'14:00'}]]));
 await db.collection('tableorder').insertMany(list.map(n=>({...scope,tableorder_value:'Patio '+n})));
 await db.collection('settings').insertOne({...scope,menu_dayparts:list.map(n=>({id:'shift'+n,name:'Lunch '+n,hours}))});
 const amounts = [['KWD',3,2.125],['JPY',0,500],['EUR',2,21]];
 await sales.insertMany([['17',12],['17',17],['16',12]].map(([n,h],i)=>{
    const [currencyCode,currencyDigits,total] = amounts[i];
    const date=new Date(branchDay+'T'+h+':00:00+14:00');
    return {...scope,user_id:user._id,user_name:'Till',date,updated_date:date,created_date:date,
        sale_process:'Add',payment_status:'Paid',payment_mode:'Cash',table_number:'Patio '+n,
        sales_id:'QA-'+n+'-'+h,customer_name:'Walk-in',currencyCode,currencyDigits,sales_total:total,items_total:total,items_subtotal:total,
        number_of_items:1,items:[{item_name:'Tea',item_status:'instant',item_quantity:1,item_price:total,total_amount:total}]};
 }));
 const checkRows=async (request,count)=>{
    const response=await request;
    assert.ok([200,304].includes(response.status()),'Sales request failed '+response.status());
    const ids=['QA-17-12','QA-17-17','QA-16-12'].slice(0,count).sort();
    if(response.status()===200){
        const {data}=await response.json();
        assert.equal(data.total,count);
        assert.deepEqual(data.list.map(row=>row.sales_id).sort(),ids);
    }
    await page.waitForFunction(expected=>{
        const shown=[...document.querySelectorAll('#sales_list_rows tbody tr td:first-child')].map(el=>el.textContent).sort();
        return shown.join('|')===expected.join('|');
    },{timeout:10000},ids);
 };
 const nextList=()=>page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/sales')&&r.request().method()==='GET',{timeout:60000});
 assert.equal(branch.table_options,true);
 await page.waitForFunction(()=>PosnicPro.local.get('table_options')==='enable',{timeout:60000});
 assert.equal(await page.evaluate(()=>PosnicPro.timeZone()),branch.time_zone);
 await page.evaluate(()=>document.querySelector('#view_sales_page').click());
 await page.waitForSelector('#sales_filter_btn',{visible:true,timeout:60000});

 await page.waitForFunction(()=>document.querySelector('#sales_history_period').options.length>=19,{timeout:10000});
 await page.click('#sales_filter_btn');
 await page.waitForSelector('#sales_filter_dialog[open]',{timeout:5000});
 await page.waitForFunction(()=>document.querySelector('#sales_history_table').options.length>=20,{timeout:8000});
 const dialog = '#sales_filter_dialog';
 const search = '.history-restaurant-results .select2-search__field';
 const choices = '.history-restaurant-results .select2-results__option[aria-selected]';
 const capture = async name => {
    if(process.env.BOARD) await page.screenshot({path:process.env.BOARD+'/'+name+'.png'});
 };
 const cleared=nextList();
 await page.click('#sales_provenance_reset');
 await checkRows(cleared,3);
 const before=await sales.find({}).sort({_id:1}).toArray();
 const inspectExport=async name=>{
    await page.click('[data-close-sales-filter]');
    await page.waitForSelector('#sales_filter_dialog[open]',{hidden:true});
    await capture('export-'+name);
    const shown=await page.$$eval('#sales_list_rows tbody tr',rows=>rows.map(row=>[
        row.cells[0].textContent,row.cells[row.cells.length-2].textContent.trim().replace(/\s+/g,' ')
    ]).sort());
    // Read the actual generated CSV Blob without saving into a user's Downloads folder.
    await page.evaluate(()=>{
        const original=HTMLAnchorElement.prototype.click;
        const create=URL.createObjectURL;
        const blobs=new Map();
        URL.createObjectURL=function(blob){
            const url=create.call(URL,blob);
            blobs.set(url,blob);
            return url;
        };
        window.historyCsv=null;
        HTMLAnchorElement.prototype.click=function(){
            if(this.download!=='sales-history.csv') return original.call(this);
            HTMLAnchorElement.prototype.click=original;
            URL.createObjectURL=create; window.historyCsv=blobs.get(this.href).text();
        };
    });
    await page.click('#sales_export_filtered');
    await page.waitForFunction(()=>Boolean(window.historyCsv),{timeout:15000});
    const csv=await page.evaluate(()=>window.historyCsv);
    const expected=[['QA-17-12','KWD 2.125'],['QA-17-17','JPY 500'],['QA-16-12','EUR 21.00']]
        .slice(0,name==='all'?3:1).sort();
    assert.deepEqual(shown,expected);
    // These synthetic fields have neither embedded quotes nor newlines.
    const [header,...lines]=csv.split('\n').map(line=>line.slice(1,-1).split('","'));
    assert.deepEqual(header,['Sale ID','Customer','Sold by','Sale date','Items','Total','Payment status','Currency']);
    assert.deepEqual(lines.map(row=>[row[0],row[7]+' '+row[5]]).sort(),expected);
    console.log('STATE receipt amounts matched CSV',name,expected.length);
    await page.click('#sales_filter_btn');
    await page.waitForSelector('#sales_filter_dialog[open]');
 };
 await inspectExport('all');
 for(const width of [1366,390,320]){
    await page.setViewport({width,height:768});
    await page.$eval('#sales_restaurant_filters',el=>el.scrollIntoView({block:'center'}));
    await capture('filters-'+width);
    for(const [field,query,value] of [['table','TIO 17','Patio 17'],['period','nCh 14','shift14']]){
        const id = '#sales_history_'+field;
        const button = id+' + .select2 .select2-selection';
        await page.waitForSelector(button,{visible:true,timeout:4000});
        await page.focus(button);
        await page.keyboard.press('Enter');
        await page.waitForSelector(search,{visible:true,timeout:4000});
        assert.ok(await page.$$eval(choices,els=>els.length>10));
        await page.waitForFunction(s=>document.activeElement.matches(s),{timeout:3000},search);
        await page.waitForFunction(()=>document.querySelector('.history-restaurant-results').getBoundingClientRect().height>100);
        await capture('browse-'+field+'-'+width);
        const visible = await page.evaluate(() => {
            const menu=document.querySelector('.history-restaurant-results').getBoundingClientRect();
            const dialog=document.querySelector('#sales_filter_dialog').getBoundingClientRect();
            return [Math.round(menu.top-dialog.top), Math.round(dialog.bottom-menu.bottom)];
        });
        assert.ok(visible.every(distance=>distance>=-1),'Clipped results '+width+' '+visible);
        await page.keyboard.type(query);
        await page.waitForFunction(s=>document.querySelectorAll(s).length===1,{timeout:4000},choices);
        const response=nextList();
        if(width===390) await page.click(choices);
        else if(width===320) await page.tap(choices);
        else {
            await page.keyboard.press('ArrowDown');
            await page.keyboard.press('Enter');
        }
        await checkRows(response,field==='table'?2:1);
        assert.equal(await page.$eval(id,e=>e.value),value);
        assert.ok(await page.$eval(button,el=>{
            const label=el.querySelector('.select2-selection__rendered');
            return label.scrollWidth<=label.clientWidth+1 && label.scrollHeight<=label.clientHeight+1 &&
                el.getBoundingClientRect().height>=44;
        }),'Selected filter must show the whole label');
        await page.click(button);
        await page.waitForSelector(search,{visible:true,timeout:4000});
        await page.keyboard.type('03');
        await page.keyboard.press('Escape');
        assert.ok(await page.$eval(dialog,el=>el.open));
        assert.equal(await page.$eval(id,e=>e.value),value);
        assert.ok(await page.$eval(button,e=>e===document.activeElement));
    }
    await page.waitForFunction(()=>PosnicPro.sales._lastHistoryQuery?.table_number==='Patio 17' &&
        PosnicPro.sales._lastHistoryQuery?.serving_period==='shift14',{timeout:4000});
    if(width===1366) await inspectExport('filtered');
    const reset=nextList();
    await page.click('#sales_provenance_reset');
    await checkRows(reset,3);
    await page.waitForFunction(()=>!PosnicPro.sales._lastHistoryQuery.table_number &&
        !PosnicPro.sales._lastHistoryQuery.serving_period,{timeout:4000});
    assert.deepEqual(await page.$$eval('#sales_restaurant_filters .select2-selection__rendered',els=>els.map(e=>e.textContent)),['All sales','All day']);
    console.log('STATE history choices',width);
 }
 await page.click('[data-close-sales-filter]');
 await page.setViewport({width:1366,height:768});
 await page.waitForSelector('#sales_list_rows tr.sales-row',{visible:true});
 await page.evaluate(()=>[...document.querySelectorAll('#sales_list_rows .sl-bill button')]
    .find(button=>button.textContent==='QA-17-12').focus());
 await page.keyboard.press('Enter');
 await page.waitForSelector('#sales_doc .q-grand th:last-child',{visible:true,timeout:30000});
 const grand=await page.$eval('#sales_doc .q-grand th:last-child',el=>el.textContent.replace(/\s+/g,' ').trim());
 assert.equal(grand,'KWD 2.125');
 const subtotal=await page.$eval('#sales_doc .lang_subtotal',el=>el.closest('tr').lastElementChild.textContent.replace(/\s+/g,' ').trim());
 assert.equal(subtotal,grand);
 const clock=await page.evaluate(()=>({
    list:document.querySelector('#sales_list_rows tr.is-active .sl-col-date').textContent.trim(),
    sheet:document.querySelector('#sales_doc .q-title-block .q-muted').textContent.trim()
 }));
 console.log('STATE branch noon',branchDay,clock);
 assert.equal(clock.sheet,'Date: '+clock.list);
 assert.match(clock.list,/12:00\s*PM/i);
 const layout=await page.evaluate(()=>{
    const rail=document.querySelector('#sales_list_rows').getBoundingClientRect();
    const amounts=[...document.querySelectorAll('#sales_list_rows .sl-amount bdi')];
    const current=document.querySelector('#sales_list_rows tr.sales-row.is-active');
    if(!current || parseFloat(getComputedStyle(current).borderInlineStartWidth)<3 ||
        [...current.cells].some(cell=>parseFloat(getComputedStyle(cell).borderBottomWidth)>0)) return false;
    return amounts.length===3 && amounts.every(el=>{
        const box=el.getBoundingClientRect();
        return box.width>0 && box.left>=rail.left-1 && box.right<=rail.right+1;
    });
 });
 assert.ok(layout,'History totals must fit beside the receipt');
 const tools = await page.evaluate(()=>{
    const ids=['ai-assist-launch'];
    if(window.electronAPI) ids.push('posnic-desktop-fab');
    return ids.map(id=>{
        const el=document.getElementById(id);
        const box=el?.getBoundingClientRect();
        return !!el?.closest('#sales .sales-history-tools') && box.width>0 && box.right<=innerWidth &&
            box.bottom<=document.querySelector('#sales_doc').getBoundingClientRect().top;
    });
 });
 assert.ok(tools.every(Boolean),'Tools must clear the receipt');
 await capture('history-receipt');
 if(tools.length===2){
    await page.click('#posnic-desktop-fab .fab-btn');
    await page.waitForSelector('#posnic-desktop-fab.open .fab-menu',{visible:true,timeout:3000});
    await page.keyboard.press('Escape');
    await page.waitForSelector('#posnic-desktop-fab.open',{hidden:true,timeout:3000});
 }
 const close='#sales_doc [data-t-title="lang_close_and_show_the_full_list"]';
 const focusVisible=async()=>assert.ok(await page.evaluate(()=>{
    const button=document.activeElement;
    const style=getComputedStyle(button);
    const rect=button.getBoundingClientRect();
    return style.outlineStyle==='solid' && parseFloat(style.outlineWidth)>=2 &&
        rect.left>=4 && rect.right<=innerWidth-4 && rect.top>=4 && rect.bottom<=innerHeight-4;
 }), 'Returned bill needs a visible focus ring');
 const backAtBill=async action=>{
    await page.waitForFunction(()=>location.hash==='#/sales' &&
        !document.querySelector('#sales_detail_card').getClientRects().length &&
        document.activeElement.matches('#sales_list_rows .sl-bill button') &&
        document.activeElement.textContent==='QA-17-12' && PosnicPro.sales._lastHistoryQuery,
        {timeout:8000});
    await focusVisible();
    console.log('STATE history focus returned',action);
 };
 await page.click(close);
 await backAtBill('close');
 await page.keyboard.press('Enter');
 await page.waitForSelector(close,{visible:true,timeout:12000});
 await page.waitForFunction(()=>document.activeElement.matches('#sales_doc [data-t-title="lang_show_or_hide_the_list"]'),{timeout:4000});
 await page.keyboard.press('Escape');
 await backAtBill('Escape');
 // Exercise the real pager with a small page size and the same three receipts.
 await page.evaluate(()=>{PosnicPro.sales.HIST_PAGE_SIZE=2; PosnicPro.sales.loadHistory(1);});
 const secondPage='#sales_list_paging .q-pg-num:nth-of-type(2) button';
 await page.waitForSelector(secondPage,{visible:true,timeout:10000});
 await page.click(secondPage);
 await page.waitForFunction(()=>PosnicPro.sales._lastHistoryQuery?.page===2 &&
    document.querySelectorAll('#sales_list_rows .sl-bill button').length===1,{timeout:10000});
 const secondBill=await page.$eval('#sales_list_rows .sl-bill button',button=>{
    button.focus(); return button.textContent;
 });
 await page.keyboard.press('Enter');
 await page.waitForSelector(close,{visible:true,timeout:12000});
 await page.keyboard.press('Escape');
 await page.waitForFunction(bill=>location.hash==='#/sales' &&
    PosnicPro.sales._lastHistoryQuery?.page===2 && document.activeElement.textContent===bill &&
    document.activeElement.matches('#sales_list_rows .sl-bill button'),{timeout:10000},secondBill);
 await focusVisible();
 console.log('STATE page two focus',secondBill);
 await capture('history-return');
 // Simulate one failed detail read. Retry must go to the real isolated API.
 const failNext=mode=>page.evaluate(mode=>{
    const original=PosnicPro.get;
    const id=document.activeElement.closest('tr').dataset.id;
    PosnicPro.get=function(path,done,fail){
        if(path!=='sales/'+id) return original.apply(this,arguments);
        PosnicPro.get=original;
        if(mode==='late') window.pendingHistoryAnswer=()=>fail({status:503});
        else if(mode==='wrong') done({type:'success',data:{_id:id,branch_id:'another-branch',sales_id:'Wrong outlet'}});
        else fail({status:mode});
    };
 },mode);
 const returned=()=>page.waitForFunction(bill=>location.hash==='#/sales' &&
    PosnicPro.sales._lastHistoryQuery?.page===2 &&
    document.activeElement.matches('#sales_list_rows .sl-bill button') &&
    document.activeElement.textContent===bill,{timeout:10000},secondBill);
 await failNext(503);
 await page.keyboard.press('Enter');
 await page.waitForFunction(()=>document.activeElement.matches('[data-receipt-retry]'),{timeout:5000});
 const contrast=await page.$eval('#sales_doc .sale-read-state',state=>{
    const luminance=color=>color.match(/[0-9.]+/g).slice(0,3).reduce((sum,value,i)=>{
        const x=Number(value)/255;
        return sum+[0.2126,0.7152,0.0722][i]*(x<=0.04045?x/12.92:((x+0.055)/1.055)**2.4);
    },0);
    return [...state.querySelectorAll('p,button')].map(node=>{
        const css=getComputedStyle(node);
        const fg=luminance(css.color);
        const bg=luminance(node.tagName==='P'?getComputedStyle(state).backgroundColor:css.backgroundColor);
        return (Math.max(fg,bg)+0.05)/(Math.min(fg,bg)+0.05);
    });
 });
 console.log('STATE receipt recovery contrast',contrast.map(n=>n.toFixed(2)));
 assert.ok(contrast.length===3 && contrast.every(n=>n>=4.5));
 await capture('history-recovery');
 const retryRead=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/sales/'+before.find(b=>b.sales_id===secondBill)._id) &&
    r.request().method()==='GET',{timeout:15000});
 await page.keyboard.press('Enter');
 assert.ok([200,304].includes((await retryRead).status()));
 await page.waitForSelector(close,{visible:true,timeout:12000});
 assert.equal(await page.$eval('#sales_doc .p-doc-title',e=>e.textContent),secondBill);
 await page.keyboard.press('Escape');
 await returned();
 for(const mode of [403,'wrong','late']){
    await failNext(mode);
    await page.keyboard.press('Enter');
    await page.waitForFunction(()=>document.activeElement.matches('[data-receipt-close]'),{timeout:5000});
    assert.ok(await page.$eval('#sales_doc',el=>!el.querySelector('[data-receipt-retry],.q-grand') && !el.textContent.includes('Wrong outlet')));
    await page.keyboard.press('Enter');
    await returned();
 }
 await page.keyboard.press('Enter');
 await page.waitForSelector(close,{visible:true,timeout:12000});
 await page.evaluate(()=>{window.pendingHistoryAnswer();delete window.pendingHistoryAnswer;});
 assert.equal(await page.$eval('#sales_doc .p-doc-title',e=>e.textContent),secondBill);
 console.log('STATE history recovery retry, denied, outlet mismatch, late response',secondBill);
 await page.evaluate(()=>{location.hash='#/dashboard';});
 await page.waitForSelector('body > #ai-assist-launch',{visible:true,timeout:10000});
 console.log('STATE history receipt',grand);
 assert.deepEqual(await sales.find({}).sort({_id:1}).toArray(),before);
};
