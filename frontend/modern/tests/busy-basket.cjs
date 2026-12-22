const assert=require('node:assert/strict');
const names=['Butter croissant','Dinkelvollkornbrötchen · 500 g','Cinnamon roll','Café latte',
    '抹茶あんぱん','பால் ரொட்டி','خبز القمح · BK-017','Rye loaf','Apple pie','Lemon tart',
    'Banana bread','Almond biscuit'];
const code=i=>String(5011397027400+i);
exports.seed=async db=>{
    const {_id,...source}=await db.collection('items').findOne({name:'Croissant'});
    await db.collection('items').insertMany(names.map((name,i)=>({...source,
        name,item_name:name,barcode_id:code(i),itemid:'BAKE-'+i,price:40+i,selling_price:40+i})));
};
exports.exercise=async({page,db,capture,key,errors,desktop,practice})=>{
    const workspace=process.env.CHECK_BASKET.startsWith('workspace');
    const classic=workspace || process.env.CHECK_BASKET==='classic';
    const baseline=!['workspace','modern'].includes(process.env.CHECK_BASKET);
    if(workspace)await page.waitForSelector('body.ws-till');
    if(!classic) await page.click('#modern-checkout');
    const query=classic?'#sales_new_item_name':'#product-query';
    const rows=classic?'#sales_new_items_table tr:has(.cart-qty)':'.lines > div';
    await page.waitForSelector(query,{visible:true});
    await page.focus(query);
    async function scan(i,count){
        if(classic && !workspace && !await page.evaluate(q=>document.activeElement.matches(q),query)){
            console.log('Manual refocus before scan',i);
            await page.focus(query);
        }
        assert.equal(await page.evaluate(q=>document.activeElement.matches(q),query),true);
        await page.keyboard.type(code(i),{delay:practice?0:65});
        await key('Enter');
        await page.waitForFunction((q,r,n)=>(q==='#sales_new_item_name' || document.activeElement.matches(q)) &&
            document.querySelectorAll(r).length===n && !document.querySelector('[data-scanning]'),
            {timeout:6000},query,rows,count).catch(async err=>{
            console.log('Scan stopped',i,await page.evaluate(r=>[document.activeElement.id,document.querySelectorAll(r).length],rows));
            await capture('stopped');
            throw err;
        });
    }
    const start=Date.now();
    for(let i=0;i<names.length;i++) await scan(i,i+1);
    console.log('Twelve scans ms',Date.now()-start);
    async function measure(label,index){
        if(workspace)await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
        const state=await page.evaluate((r,classic,index)=>{
            const box=node=>node.getBoundingClientRect();
            const group=document.querySelector(classic?'#sales_table .table-responsive':'.lines');
            const area=box(group);
            const nodes=Array.from(document.querySelectorAll(r));
            const rects=nodes.map(box);
            // Classic prepends products, Modern preserves scan order.
            const latest=nodes.findIndex(node=>node.textContent.includes(index===11?'Almond biscuit':'Butter croissant'));
            const start=group.querySelector('thead')?.getBoundingClientRect().bottom ?? area.top;
            const shown=row=>row.top>=Math.max(0,start)-1 && row.bottom<=Math.min(innerHeight,area.bottom)+1;
            const pay=box(document.querySelector(classic?'#paymentdisplay a.change-pay-text':'#review'));
            return {width:innerWidth,height:innerHeight,visible:rects.filter(shown).length,
                selected:latest>=0 && shown(rects[latest]),pay:pay.bottom<=innerHeight && pay.top>=0,
                overflow:group.scrollWidth-group.clientWidth,scroll:Math.round(group.scrollTop)};
        },rows,classic,index);
        console.log(label,JSON.stringify(state));
        await capture(label);
        if(!baseline){
            assert.equal(state.selected,true,label+' latest item');
            assert.ok(state.pay && state.overflow<=1,label+' payment and width');
            assert.ok(state.visible>=(state.width>=1300?5:4),label+' complete lines');
        }
    }
    if(!classic) await page.waitForSelector('#review:enabled',{visible:true});
    if(practice){
        await capture('practice');
        if(workspace) await checkCaptions(page,capture);
        assert.equal(await db.collection('sales').countDocuments(),0);
        assert.equal(await page.$$eval(rows,items=>items.length),12);
        console.log('PASS practice loaded twelve lines without submitting a sale');
        return;
    }
    if(workspace)console.log('Geometry',JSON.stringify(await page.evaluate(()=>[
        '#instance-view','#viewtest','#sales_table','#sales_table>.table-responsive','#sales_new_items_table',
        '#sales_new_items_tbody','#sales_coupon_row','#paymentdisplay','#paymentdisplay a.change-pay-text',
        '#sales_new_items_tbody tr:first-child','#sales_new_items_tbody .cart-qty'
    ].map(q=>{
        const el=document.querySelector(q), b=el.getBoundingClientRect();
        return [q,...[b.x,b.y,b.width,b.height].map(Math.round),el.scrollWidth,getComputedStyle(el).overflow];
    }))));
    await measure('till',11);
    if(!desktop){
        await page.setViewport({...page.viewport(),width:1366,height:768});
        await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
        await measure('laptop',11);
    }
    if(baseline)return;
    if(workspace){
        await scan(0,12);
        await page.waitForFunction(r=>[...document.querySelectorAll(r)].some(el=>
            el.textContent.includes('Butter croissant') && Number(el.querySelector('.cart-qty').value)===2),{},rows);
        await measure('rescan',0);
        await page.waitForFunction(()=>document.activeElement.id==='sales_new_item_name');
        await checkCaptions(page,capture);
        await checkWorkspace(page,capture,rows);
        await page.focus(query);
        const tender=async()=>{
            await key('F9');
            await page.waitForFunction(()=>{
                const save=document.querySelector('#save_btn:enabled');
                if(!save)return false;
                const b=save.getBoundingClientRect();
                return save.contains(document.elementFromPoint(b.left+b.width/2,b.top+b.height/2));
            });
        };
        await tender();
        await capture('payment');
        await page.click('.cancel-save-hide-show .infobar-tender-close');
        await page.waitForFunction(()=>!document.querySelector('#infobar-settings-sidebar-tender-details.sidebarview'));
        assert.equal(await db.collection('sales').countDocuments(),0);
        await page.focus(query);
        await tender();
        await page.click('#save_btn');
        await page.waitForSelector('.sale-done-primary',{visible:true});
        await capture('saved');
        return verifySale(db,errors);
    }
    await scan(0,12);
    await page.waitForFunction(()=>document.querySelector('.lines [role=spinbutton]').textContent==='2');
    await page.waitForSelector('#review:enabled',{visible:true});
    await measure('rescan',0);
    const snapshot=()=>page.evaluate(()=>({
        lines:document.querySelector('.lines').textContent,
        total:document.querySelector('.total output').textContent,
        items:Array.from(document.querySelectorAll('.shelf button'),el=>el.getAttribute('aria-label'))
    }));
    const originalBasket=await snapshot();
    assert.ok(originalBasket.items.length>0);
    await page.focus('#shelf-photos');
    await page.keyboard.press('Space');
    await page.waitForSelector('.price-list img',{hidden:true});
    assert.equal(await page.$eval('#shelf-photos',el=>el.getAttribute('aria-pressed')),'false');
    assert.deepEqual(await snapshot(),originalBasket);
    await capture('prices');
    await page.click('#shelf-photos');
    await page.waitForSelector('.shelf img',{visible:true});
    assert.deepEqual(await snapshot(),originalBasket);
    assert.ok(await page.$('header .sale-documents #find-receipt'));
    await page.focus(query);
    const themes=await page.evaluate(()=>({names:Object.keys(PosnicPro.themeManager.presets),
        original:PosnicPro.themeManager.getFromLocal()||{preset:document.documentElement.dataset.theme}}));
    const apply=async settings=>page.evaluate(async value=>{
        PosnicPro.themeManager.applyTheme(value);
        await document.fonts.ready;
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    },settings);
    const contrast=require('./contrast.cjs');
    try{
        for(const preset of [...themes.names,'custom']){
            await apply({preset,overrides:preset==='custom'?{primaryColor:'#006455',bodyBg:'#edf5f1',fontSize:17}:{}});
            const state=await page.evaluate(()=>{
                const lines=document.querySelector('.lines');
                const pay=document.querySelector('#review').getBoundingClientRect();
                const button=lines.querySelector('[data-recent] > button').getBoundingClientRect();
                return {fits:lines.scrollWidth<=lines.clientWidth+1 && pay.bottom<=innerHeight &&
                    button.width>=44 && button.height>=44, total:document.querySelector('output').textContent};
            });
            const ratio=await contrast(page,'.lines > div:nth-child(2) b');
            console.log('Busy theme',preset,ratio,state);
            if(['dark','custom'].includes(preset))await capture('theme-'+preset);
            assert.ok(state.fits && ratio>=4.5 && state.total.includes('586'),preset);
        }
    }finally{await apply(themes.original);}
    if(!desktop){
        const viewport=page.viewport();
        const original=await page.evaluate(()=>document.documentElement.dir);
        await page.evaluate(()=>{document.documentElement.dir='rtl';});
        await measure('rtl',0);
        const aligned=await page.$$eval('.lines > div',items=>items.every(item=>{
            const bounds=Array.from(item.querySelectorAll('b bdi, span:not([role]) bdi'),
                node=>node.getBoundingClientRect());
            return bounds.length===2 && Math.abs(bounds[0].right-bounds[1].right)<=1;
        }));
        assert.ok(aligned,'RTL product and unit price share their inline start');
        await page.evaluate(dir=>{document.documentElement.dir=dir;},original);
        await page.setViewport({...viewport,width:390,height:844});
        await page.waitForSelector('#open-cart',{visible:true});
        await page.click('#open-cart');
        await page.waitForSelector('.lines',{visible:true});
        await capture('phone');
        assert.ok(await page.$('.cart-heading #find-receipt'));
        assert.ok(await page.$eval('.lines',el=>el.scrollWidth<=el.clientWidth+1));
        await page.click('#back-products');
        await page.setViewport(viewport);
        await page.waitForSelector('#review',{visible:true});
    }
    await key('F9');
    await page.waitForSelector('#confirm:enabled',{visible:true});
    await key('Escape');
    assert.equal(await db.collection('sales').countDocuments(),0);
    await key('F9');
    await page.waitForSelector('#confirm:enabled',{visible:true});
    await page.click('#confirm');
    await page.waitForFunction(()=>!document.querySelector('.lines > div') && !document.querySelector('#cash[open]'));
    return verifySale(db,errors);
};

async function checkCaptions(page,capture){
    await page.waitForFunction(name=>Array.from(document.querySelectorAll('#items_view_hide .description-prod p'))
        .some(node=>node.textContent.trim()===name),{timeout:5000},names[1]);
    await page.evaluate(()=>document.fonts.ready);
    const tiles=await page.$$eval('#items_view_hide .wsk-cp-product',cards=>cards.filter(card=>card.offsetWidth)
        .map(card=>{
            const text=card.querySelector('.description-prod p');
            if(!text)return null;
            const range=document.createRange();
            range.selectNodeContents(text);
            const label=text.getBoundingClientRect(),tile=card.getBoundingClientRect();
            const clipped=[...range.getClientRects()].some(rect=>rect.left<Math.max(label.left,tile.left)-1 ||
                rect.right>Math.min(label.right,tile.right)+1 || rect.bottom>Math.min(label.bottom,tile.bottom)+1);
            return {name:text.textContent.trim(),clipped};
        }).filter(Boolean));
    const clipped=tiles.filter(t=>t.clipped);
    console.log('Product captions',tiles.length,'clipped',clipped.length);
    if(clipped.length)await capture('clipped');
    assert.ok(tiles.some(tile=>tile.name===names[1]));
    assert.deepEqual(clipped,[]);
}

async function checkWorkspace(page,capture,rows){
    const selector='#sales_table > .table-responsive';
    const state=()=>page.evaluate(r=>({
        quantities:Array.from(document.querySelectorAll(r),node=>node.querySelector('.cart-qty').value),
        total:document.querySelector('#sales_new_grand_total').textContent
    }),rows);
    const initial=await state();
    for(const choice of ['classic','modern']){
        await page.click('#themelink');
        await page.locator('#workspace-layout [value='+choice+']').setTimeout(6000).click();
        await page.waitForSelector('#dropdown-theme .dropdown-menu.show',{hidden:true});
        await page.waitForFunction((selector,modern)=>document.body.classList.contains('posnic-workspace')===modern &&
            Boolean(document.querySelector(selector).style.getPropertyValue('--ws-list-limit'))===modern,
            {timeout:6000},selector,choice==='modern');
        assert.deepEqual(await state(),initial);
        await capture('after-'+choice);
    }
    const {original,presets,dir}=await page.evaluate(()=>({
        original:PosnicPro.themeManager.getFromLocal()||{preset:document.documentElement.dataset.theme},
        presets:Object.keys(PosnicPro.themeManager.presets),dir:document.documentElement.dir
    }));
    async function apply(value,dir){
        await page.evaluate(async(value,dir)=>{
            document.documentElement.dir=dir;
            PosnicPro.themeManager.applyTheme(value);
            await document.fonts.ready;
            const animations=document.getAnimations().filter(a=>a.playState==='running' &&
                a.effect?.getComputedTiming().endTime<=1000);
            await Promise.all(animations.map(a=>a.finished.catch(()=>{})));
            for(let i=0;i<4;i++)await new Promise(resolve=>requestAnimationFrame(resolve));
        },value,dir);
    }
    try{
        for(const preset of [...presets,'custom']){
            await apply({preset,overrides:preset==='custom'?{primaryColor:'#006455',fontSize:17}:{}},
                preset==='custom'?'rtl':dir);
            await checkCaptions(page,capture);
            const result=await page.evaluate(selector=>{
                const viewport=document.querySelector(selector);
                const pay=document.querySelector('#paymentdisplay a.change-pay-text').getBoundingClientRect();
                const qty=viewport.querySelector('.cart-qty').getBoundingClientRect();
                return {overflow:viewport.scrollWidth-viewport.clientWidth,bottom:pay.bottom,
                    width:viewport.clientWidth,grid:viewport.querySelector('table').offsetWidth,
                    ok:pay.bottom<=innerHeight && pay.top>=0 && qty.width>=44 && qty.height>=44};
            },selector);
            const ratio=await require('./contrast.cjs')(page,selector+' .cart-qty');
            console.log('Basket theme',preset,ratio,result);
            if(!result.ok || result.overflow>1 || ratio<4.5 || ['dark','custom'].includes(preset))
                await capture('basket-'+preset);
            assert.ok(result.ok && ratio>=4.5 && result.overflow<=1,preset);
        }
    }finally{await apply(original,dir);}
    assert.deepEqual(await state(),initial);
    console.log('PASS rollback and themes preserve basket');
}

async function verifySale(db,errors){
    const sales=await db.collection('sales').find().toArray();
    assert.equal(sales.length,1);
    assert.equal(Number(sales[0].sales_total),586);
    assert.equal(sales[0].payment_status,'Paid');
    if(Object.keys(sales[0].multi_payment||{}).length)assert.deepEqual(sales[0].multi_payment,{Cash:586});
    else assert.equal(sales[0].payment_mode,'Cash');
    const logs=await db.collection('stocklogs').find().toArray();
    assert.equal(logs.length,12);
    for(const [i,name] of names.entries())assert.equal(Number(logs.find(l=>l.item_name===name)?.closing_balance),i?99:98);
    assert.deepEqual(errors,[]);
    console.log('PASS 13 scans, 12 lines, one 586 sale, 12 stock movements');
};