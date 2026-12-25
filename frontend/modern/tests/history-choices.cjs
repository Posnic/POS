'use strict';
const assert = require('node:assert/strict');
// Only the table and period lists are simulated. Use the signed-in sandbox for sales requests.
module.exports = async function historyChoices(page,{origin}) {
 assert.equal(new URL(page.url()).origin,origin);
 assert.ok(['127.0.0.1','localhost'].includes(new URL(origin).hostname));
 await page.waitForSelector('#view_sales_page');
 await page.setRequestInterception(true);
 page.on('request',r=>{
 const url=new URL(r.url());
 const list=Array.from({length:18},(_,i)=>String(i+1).padStart(2,'0'));
 const data=url.pathname.endsWith('/getTableOrderAll')?list.map(n=>({tableorder_value:'Patio '+n})):url.pathname.endsWith('/servingPeriods')?{serving_periods:list.map(n=>({id:'shift'+n,name:'Lunch '+n}))}:null;
 if(url.origin===origin&&data)return r.respond({status:200,contentType:'application/json',body:JSON.stringify({type:'success',data})});
 return r.continue();
 });
 await page.evaluate(()=>{localStorage.setItem('table_options','enable');location.hash='#/sales';});
 await page.waitForSelector('#sales_filter_btn',{visible:true,timeout:15000});
 await page.evaluate(()=>{if(PosnicPro.local.get('table_options')!=='enable'){PosnicPro.local.set('table_options','enable');PosnicPro.sales.mountRestaurantHistory();}});
 await page.click('#sales_filter_btn');
 await page.waitForSelector('#sales_filter_dialog[open]',{timeout:5000});
 await page.waitForFunction(()=>document.querySelector('#sales_history_table').options.length>=20,{timeout:8000});
 const dialog = '#sales_filter_dialog';
 const search = '.history-restaurant-results .select2-search__field';
 const choices = '.history-restaurant-results .select2-results__option[aria-selected]';
 const capture = async name => {
    if(process.env.BOARD) await page.screenshot({path:process.env.BOARD+'/'+name+'.png'});
 };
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
        await capture('browse-'+field+'-'+width);
        await page.keyboard.type(query);
        await page.waitForFunction(s=>document.querySelectorAll(s).length===1,{timeout:4000},choices);
        await page.keyboard.press('Enter');
        assert.equal(await page.$eval(id,e=>e.value),value);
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
    await page.click('#sales_provenance_reset');
    await page.waitForFunction(()=>!PosnicPro.sales._lastHistoryQuery.table_number &&
        !PosnicPro.sales._lastHistoryQuery.serving_period,{timeout:4000});
    assert.deepEqual(await page.$$eval('#sales_restaurant_filters .select2-selection__rendered',els=>els.map(e=>e.textContent)),['All sales','All day']);
    console.log('STATE history choices',width);
 }
};
