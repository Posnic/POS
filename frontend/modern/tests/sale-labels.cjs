const assert=require('node:assert/strict');
const path=require('node:path');

module.exports=async function saleLabels(page){
    const issues=[];
    for(const locale of ['ar','de','ta']){
        const labels=require('../../../languages/'+locale+'.json');
        await page.setViewport({width:1024,height:768});
        await page.evaluate(code=>localStorage.setItem('language_code',code),locale);
        await page.reload();
        await page.waitForSelector('.keyboard-sale');
        assert.deepEqual(await page.$eval('.layout-choice',el=>[el.getAttribute('aria-label'),...Array.from(el.options,o=>o.text)]),
            [labels.lang_sale_layout,labels.lang_touch_layout,labels.lang_keyboard_sales,labels.lang_modern_layout]);
        assert.equal(await page.$eval('.kb-last small',el=>el.textContent),labels.lang_last_change);
        await page.keyboard.press('F2');
        await page.keyboard.sendCharacter('Croissant');
        await page.keyboard.press('Enter');
        await page.waitForSelector('#kb-save:enabled',{timeout:10000});
        assert.ok((await page.$eval('#kb-discount',el=>el.textContent)).startsWith(labels.lang_discount_title));
        assert.equal(await page.$eval('.kb-line-discount',el=>el.firstChild.textContent),labels.lang_line_discount);
        assert.equal(await page.$eval('#new-customer',el=>el.textContent),labels.lang_new_customer);
        await page.keyboard.press('ArrowUp');
        assert.ok((await page.$eval('.kb-line-help',el=>el.textContent)).includes(labels.lang_scan_next));
        await page.keyboard.press('Escape');
        assert.equal(await page.evaluate(()=>document.activeElement.id),'product-query');
        assert.ok(!(await page.$eval('.kb-line-help',el=>el.textContent)).includes('Esc'));
        if(process.env.BOARD)await page.screenshot({path:path.join(process.env.BOARD,locale+'.png')});
        assert.equal(await page.evaluate(()=>document.documentElement.dir),locale==='ar'?'rtl':'ltr');
        for(const id of ['#kb-save','#kb-print']){
            const result=await page.$eval(id,el=>{
                const r=el.getBoundingClientRect();
                return {label:el.innerText,visible:r.left>=0&&r.right<=innerWidth&&r.bottom<=innerHeight&&r.width>0,
                    clipped:el.scrollWidth>el.clientWidth+1};
            });
            console.log(locale,id,result);
            assert.ok(result.label.startsWith(labels.lang_save_title));
            assert.ok(!result.label.includes(labels.lang_save));
            assert.ok(result.visible&&!result.clipped);
        }
        await page.setViewport({width:1024,height:600});
        await page.select('.layout-choice','modern');
        await page.keyboard.press('F2');
        await page.keyboard.press('ArrowUp');
        await page.waitForSelector('.lines > div:focus-within');
        assert.ok(await page.$eval('#hold-sale',(el,label)=>el.title===label &&
            el.textContent.includes(label) && el.getBoundingClientRect().height>=44,labels.lang_hold_sale));
        assert.ok(await page.$eval('.lines',el=>el.clientHeight>=180));
        if(process.env.BOARD)await page.screenshot({path:path.join(process.env.BOARD,locale+'-short.png')});
        await page.keyboard.press('Escape');
        await page.select('.layout-choice','grid');
        await page.setViewport({width:320,height:568});
        await page.keyboard.down('Alt');await page.keyboard.press('j');await page.keyboard.up('Alt');
        await page.waitForSelector('#basket-finder input:focus',{timeout:5000});
        await page.keyboard.type('rois');
        await page.waitForSelector('#basket-matches [aria-selected=true]',{timeout:4000});
        if(process.env.BOARD)await page.screenshot({path:path.join(process.env.BOARD,locale+'-finder.png')});
        assert.ok(await page.$eval('#basket-finder',dialog=>{
            const text=document.createRange();
            text.selectNodeContents(dialog.querySelector('button'));
            return dialog.scrollWidth<=dialog.clientWidth && text.getClientRects().length===1;
        }));
        await page.click('#basket-matches strong');
        await page.waitForSelector('.lines > div:focus-within',{visible:true,timeout:4000});
        assert.ok(await page.$eval('.lines > div:focus-within',row=>{
            const rect=row.getBoundingClientRect();
            return rect.bottom>0 && rect.top<innerHeight && rect.right<=innerWidth+1 && rect.left>=-1;
        }));
        await page.setViewport({width:1024,height:768});
        await page.select('.layout-choice','keyboard');
        const remap=async reset=>{
            await page.click('#open-guide');
            await page.click('#edit-keys');
            await page.click('#key-action');
            const search='.sale-choice input';
            await page.type(search,'no-match-9987');
            assert.equal(await page.$eval('.sale-choice [role=status]',e=>e.textContent),labels.lang_no_matches_found);
            await page.keyboard.press('Escape');
            await page.click('#key-action');
            await page.click('#key-action-options [role=option]:first-child');
            assert.equal(await page.$eval('#key-message bdi',e=>e.textContent),reset?'Ctrl+Shift+F8':'F2');
            if(reset)await page.click('#key-reset');
            else{
                await page.focus('#key-choice');
                await customKey();
                await page.click('#key-save');
            }
            await page.click('#close-guide');
            assert.equal(await page.$eval('.kb-scan-key',e=>e.textContent),reset?'F2':'Ctrl+Shift+F8');
        };
        const customKey=async()=>{
            await page.keyboard.down('Control');
            await page.keyboard.down('Shift');
            await page.keyboard.press('F8');
            await page.keyboard.up('Shift');
            await page.keyboard.up('Control');
        };
        await remap(false);
        await customKey();
        assert.equal(await page.evaluate(()=>document.activeElement.id),'product-query');
        await page.setViewport({width:683,height:384});
        await page.waitForSelector('#open-cart',{visible:true,timeout:5000});
        assert.ok(await page.evaluate(async()=>{
            await document.fonts.ready;
            await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
            const field=document.querySelector('#product-query').getBoundingClientRect();
            const last=document.querySelector('.kb-last small').getBoundingClientRect();
            return !last.height || last.top-field.bottom>=7;
        }));
        assert.equal(await page.$eval('#sale-cart',el=>el.getAttribute('aria-label')),labels.lang_modern_cart);
        assert.equal(await page.$eval('#open-cart span',el=>el.textContent),labels.lang_modern_view_cart+' (1)');
        assert.equal(await page.$eval('#product-query',el=>el.placeholder),labels.lang_search_or_scan_barcode);
        await page.setViewport({width:1024,height:768});
        for(const layout of ['keyboard','modern']){
            await page.select('.layout-choice',layout);
            for(const width of [960,1024,1366]){
                await page.setViewport({width,height:768});
                const info=await page.evaluate(async()=>{
                    await document.fonts.ready;
                    await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
                    const get=s=>document.querySelector(s);
                    const search=get('#product-query'),style=getComputedStyle(search);
                    const sample=document.createElement('span');
                    sample.textContent=search.placeholder;
                    Object.assign(sample.style,{position:'fixed',visibility:'hidden',whiteSpace:'pre',
                        fontFamily:style.fontFamily,fontSize:style.fontSize,fontWeight:style.fontWeight,
                        fontStyle:style.fontStyle,letterSpacing:style.letterSpacing});
                    document.body.append(sample);
                    const textWidth=sample.getBoundingClientRect().width;
                    sample.remove();
                    const badge=get('.kb-scan-key').getBoundingClientRect();
                    const field=search.getBoundingClientRect();
                    const inset=style.direction==='rtl'?field.right-badge.left:badge.right-field.left;
                    const available=search.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight);
                    const leading=selector=>{
                        const range=document.createRange();
                        range.selectNodeContents(get(selector));
                        return range.getBoundingClientRect()[document.dir==='rtl'?'right':'left'];
                    };
                    const center=id=>{const r=get(id).getBoundingClientRect();return r.top+r.height/2;};
                    return {
                        overflow:Math.round(textWidth-available),
                        keyGap:Math.round(parseFloat(style.paddingInlineStart)-inset),
                        offset:Math.round(Math.abs(center('#choose-customer')-center('#new-customer'))),
                        page:document.documentElement.scrollWidth-innerWidth,
                        noteFits:get('#sale-note').scrollWidth<=get('#sale-note').clientWidth+1 &&
                            get('#sale-note kbd').getBoundingClientRect().width>1,
                        codeOffset:Math.abs(leading('.kb-code')-leading('.kb-cols>:nth-child(3)')),
                        rowHeight:get('.lines>div').offsetHeight,
                        quantity:get('.lines [role=spinbutton]').ariaValueNow,
                        height:get('.cart-heading').offsetHeight
                    };
                });
                console.log(locale,layout,width,JSON.stringify(info));
                if(info.codeOffset>2||!info.noteFits||info.rowHeight>52||info.overflow>0||info.keyGap<5||info.offset>2||info.page>1||info.quantity!=='1')issues.push({locale,layout,width,...info});
            }
        }
        await page.select('.layout-choice','keyboard');
        await remap(true);
        // Barcode-only must survive moving to Touch and back with a populated cart.
        await page.click('.kb-extra summary');
        await page.click('#barcode-mode');
        const barcodeHint=await page.$eval('#product-query',el=>el.placeholder);
        assert.equal(barcodeHint,labels.lang_modern_scan||labels.lang_barcode_title);
        for(const layout of ['grid','modern','keyboard']){
            await page.select('.layout-choice',layout);
            assert.equal(await page.$eval('.unit-each',el=>el.getBoundingClientRect().width>1),layout==='grid');
            assert.equal(await page.$eval('#barcode-mode',el=>el.getAttribute('aria-pressed')),'true');
            assert.equal(await page.$eval('#product-query',el=>el.placeholder),barcodeHint);
            assert.equal((await page.$$('.lines > div')).length,1);
        }
        await page.click('.kb-extra summary');
        await page.click('#barcode-mode');
        assert.notEqual(await page.$eval('#product-query',el=>el.placeholder),barcodeHint);
        // Leave no unsaved lines before reloading the next language.
        await page.click('.lines > div > button:first-of-type');
        await page.waitForFunction(()=>!document.querySelector('.lines').childElementCount,{timeout:3000});
    }
    assert.deepEqual(issues,[]);
};
