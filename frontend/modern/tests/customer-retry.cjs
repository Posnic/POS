const assert=require('node:assert/strict');

// Limit controlled replies to the synthetic query. No customer is created.
const term='Willow QA';
exports.replies=()=>{
    let count=0;
    return request=>{
        const url=new URL(request.url());
        if(url.pathname!=='/customers/getCustomersAjaxList'||url.searchParams.get('query')!==term)return;
        const attempt=count++;
        const body=attempt%2===0
            ? (attempt===2?{suggestions:[null]}:attempt===4?{suggestions:[{name:term}]}:{suggestions:null})
            : {suggestions:[{name:term,id:'667788991122334455665501'}]};
        return request.respond({status:200,contentType:'application/json',body:JSON.stringify(body)});
    };
};

exports.exercise=async(page,snap,desktop=false)=>{
    if(!desktop){
        const respond=exports.replies();
        await page.setRequestInterception(true);
        page.on('request',request=>respond(request)||request.continue());
    }
    const bulgarian=!desktop && process.argv.includes('--customer-retry-bg');
    if(bulgarian){
        await page.evaluate(()=>localStorage.setItem('language_code','bg'));
        await page.reload();
        await page.waitForSelector('#choose-customer');
    }
    const initial=await page.$eval('.layout-choice',el=>el.value);
    const input='#customer-picker input',results='#customer-picker div';
    const press=key=>page.keyboard.press(key);
    const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:10000});
    const state=()=>page.evaluate(()=>[document.querySelector('#choose-customer').textContent,
        document.querySelector('.lines').textContent,document.querySelector('.total output').textContent]);
    let added=false;
    try{
        await page.setViewport({width:1366,height:768});
        await page.select('.layout-choice','grid');
        await wait('.shelf button');
        assert.equal(await page.$('.lines [role=spinbutton]'),null);
        const item=await page.evaluateHandle(()=>Array.from(document.querySelectorAll('.shelf button'))
            .find(el=>el.offsetWidth && el.textContent.includes('Croissant')));
        assert.ok(item.asElement());
        await item.asElement().click();
        await wait('.lines [role=spinbutton]');
        added=true;
        for(const [layout,width] of [['keyboard',1366],['grid',1024],['modern',390]]){
            await page.setViewport({width,height:width===390?620:768});
            await page.select('.layout-choice',layout);
            if(width===390)await page.click('#open-cart');
            await wait('#choose-customer');
            const original=await state();
            assert.match(original[1],/Croissant/);
            assert.equal(await page.$eval('.lines [role=spinbutton]',el=>el.getAttribute('aria-valuenow')),'1');
            await page.click('#choose-customer');
            await wait(input);
            await page.keyboard.sendCharacter(term);
            await press('Enter');
            await page.waitForFunction(selector=>!document.querySelector(selector+' span') ||
                document.querySelector(selector+' button'),{timeout:8000},results);
            const labels=await page.evaluate(()=>[
                document.documentElement.lang,document.querySelector('#find-title').textContent,
                document.querySelector('#customer-picker label').textContent.trim(),
                getComputedStyle(document.querySelector('#customer-picker input')).direction
            ]);
            console.log('Customer heading and field',JSON.stringify(labels));
            if(bulgarian)assert.equal(labels[0],'bg');
            if(labels[0]==='ar'||bulgarian){
                const pack=bulgarian?require('../../../languages/bg.json'):require('../../../languages/ar.json');
                assert.deepEqual(labels.slice(1),[pack.lang_search_customers,[pack.lang_name_title,pack.lang_phone_title,pack.lang_email_title].join(' · '),'ltr']);
                assert.equal(await page.$eval(results+' .customer-search-error',el=>el.textContent),
                    pack.lang_search_failed || pack.lang_failed_to_load_details);
            }else assert.deepEqual(labels.slice(1),['Search customers','Name · Phone · Email','ltr']);
            await snap(layout+'-review');
            console.log('Picker recovery',layout,await page.$eval(results,el=>el.innerText));
            assert.equal(await page.$$eval(results+' button',buttons=>buttons.length),1);
            assert.equal(await page.$eval(results+' .customer-search-error',el=>!!el.textContent.trim()),true);
            if(layout==='keyboard')await press('Enter');
            else await page.click(results+' button');
            await wait(results+' .customer-result');
            assert.equal(await page.$eval(input,el=>el.value),term);
            assert.equal(await page.$eval(results+' .customer-result',el=>el.innerText.trim()),term);
            assert.deepEqual(await state(),original);
            if(layout==='grid')await page.click('#cancel-find');
            else await press('Escape');
            await page.waitForSelector('#customer-picker',{hidden:true});
            assert.deepEqual(await state(),original);
            assert.equal(await page.evaluate(()=>document.activeElement.id),width===390?'choose-customer':'product-query');
        }
    }finally{
        await page.evaluate(()=>document.querySelector('#customer-picker[open]')?.close());
        await page.setViewport({width:1366,height:768});
        if(added){
            await page.select('.layout-choice','grid');
            await wait('.lines [role=spinbutton]');
            const minus=await page.evaluateHandle(()=>document.querySelector('.lines [role=spinbutton]').previousElementSibling);
            assert.equal(await minus.evaluate(el=>el.textContent),'−');
            await minus.asElement().click();
            await page.waitForSelector('.lines [role=spinbutton]',{hidden:true,timeout:5000});
        }
        await page.select('.layout-choice',initial);
        assert.equal(await page.$eval('.layout-choice',el=>el.value),initial);
    }
    console.log('Customer retry, unchanged sale and cancellation focus passed in all three layouts');
};
