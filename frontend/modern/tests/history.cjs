const assert=require('node:assert/strict');

const open='.history-open-bill';
const pay='#sales_doc button[onclick*="showPayment"]';
async function settled(page){
    await page.waitForFunction(()=>!jQuery.active && !jQuery(':animated').length,{timeout:15000});
    await page.evaluate(async()=>{
        await document.fonts.ready;
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    });
    await page.waitForFunction(()=>!document.querySelector('#sales_split').getAnimations({subtree:true})
        .some(a=>a.playState==='running' && a.effect?.getTiming().iterations===1),{timeout:5000});
}

exports.review=async(page,capture,sale)=>{
    // Browser device emulation sessions used by earlier checkout tests can
    // detach at the host window width. Restore the declared viewport first.
    const viewport=page.viewport();
    if(viewport && (await page.evaluate(()=>innerWidth))!==viewport.width) await page.setViewport(viewport);
    await page.waitForSelector(open,{visible:true});
    await settled(page);
    const id=String(sale._id);
    const stats=await page.$$eval('#sales_history_summary .sales-history-stat',rows=>rows.map(el=>el.innerText));
    assert.match(stats[0],/Paid\s*0/);
    assert.match(await page.$eval('#sales_doc .history-balance bdi',el=>el.textContent),/28\.00$/);
    // Hold real read callbacks for the same bill, then deliver them after a later read.
    await page.evaluate(id=>{
        const original=PosnicPro.get;
        window.pendingReceipts=[];
        PosnicPro.get=function(path,ok,fail){
            if(path!=='sales/'+id) return original.apply(this,arguments);
            return original.call(this,path,data=>window.pendingReceipts.push({ok,fail,data}),fail);
        };
        try{
            for(let n=0;n<3;n++) PosnicPro.sales.openDoc(id);
        } finally {PosnicPro.get=original;}
    },id);
    await page.waitForFunction(()=>window.pendingReceipts.length===3);
    const safe=await page.evaluate(()=>{
        const pending=window.pendingReceipts;
        const doc=document.querySelector('#sales_doc');
        PosnicPro.sales.closeDoc();
        const before=doc.firstChild;
        pending[0].ok(pending[0].data);
        return doc.firstChild===before;
    });
    assert.ok(safe,'Closed receipt changed on late load');
    await page.waitForFunction(()=>location.hash==='#/sales');
    await settled(page);
    const bill=await page.$eval(open,el=>{
        const r=el.getBoundingClientRect();
        return {visible:el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)),width:innerWidth};
    });
    console.log('Bill target',JSON.stringify(bill));
    assert.ok(bill.visible);
    await page.focus(open);
    await page.keyboard.press('Enter');
    await page.waitForSelector(pay,{visible:true,timeout:12000});
    await settled(page);
    const state=await page.evaluate(selector=>{
        const button=document.querySelector(selector);
        const [,success,error]=window.pendingReceipts;
        success.ok(success.data);
        error.fail();
        delete window.pendingReceipts;
        const box=button.getBoundingClientRect();
        const list=document.querySelector('#sales_list_card').getBoundingClientRect();
        const detail=document.querySelector('#sales_detail_card').getBoundingClientRect();
        return {same:button===document.querySelector(selector),
            visible:button.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2)),
            sideBySide:list.right<=detail.left+1 || detail.right<=list.left+1,
            modern:document.body.classList.contains('posnic-workspace'),
            width:innerWidth,overflow:document.documentElement.scrollWidth-innerWidth};
    },pay);
    console.log('History review',JSON.stringify(state));
    if(viewport) assert.equal(state.width,viewport.width);
    assert.ok(state.same && state.visible && state.overflow<=1);
    assert.equal(state.modern,process.env.CHECK_WORKSPACE==='1');
    if(state.modern && state.width>=960) assert.ok(state.sideBySide);
    await capture('history-reviewed');
    if(viewport && process.env.HISTORY_PHONE==='1'){
        await page.setViewport({...viewport,width:390,height:844});
        await settled(page);
        await page.$eval(open,el=>el.scrollIntoView({block:'center'}));
        await settled(page);
        const item=await page.$eval(open,el=>{
            const r=el.getBoundingClientRect();
            const list=document.querySelector('#sales_list_rows');
            return {height:r.height,visible:el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)),
                overflow:list.scrollWidth-list.clientWidth};
        });
        console.log('Phone bill',JSON.stringify(item));
        await capture('phone-bill');
        assert.ok(item.visible && item.height<=54 && item.overflow<=1);
        await page.$eval(pay,el=>el.scrollIntoView({block:'center'}));
        await settled(page);
        const phone=await page.$eval(pay,el=>{
            const r=el.getBoundingClientRect();
            return {visible:el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)),
                overflow:document.documentElement.scrollWidth-innerWidth};
        });
        console.log('Phone history',JSON.stringify(phone));
        assert.ok(phone.visible && phone.overflow<=1);
        await capture('history-phone');
        await page.setViewport(viewport);
        await settled(page);
    }
    console.log('PASS bill Enter, paid-only summary, balance and late receipt callbacks');
};

exports.paid=async(page,capture,sale)=>{
    await settled(page);
    await page.evaluate(()=>{location.hash='#/sales';});
    await page.waitForSelector(open,{visible:true,timeout:12000});
    await settled(page);
    await page.focus(open);
    await page.keyboard.press('Enter');
    await page.waitForSelector('#sales_doc .rs-pill.paid',{visible:true,timeout:10000});
    await settled(page);
    assert.equal(await page.$eval('#sales_doc .p-doc-title',el=>el.textContent),sale.sales_id);
    assert.equal(await page.$(pay+',#sales_doc .history-balance'),null);
    const values=await page.$$eval('#sales_history_summary strong',nodes=>nodes.map(el=>el.textContent.trim()));
    console.log('Paid summary',JSON.stringify(values));
    assert.equal(values[0],'1');
    assert.match(values[1],/40\.00$/);
    await capture('history-paid');
};

// Only the callback is lost. The real collection endpoint and database
// complete normally so the receipt must show the authoritative result.
exports.interrupt=async(page,lost)=>{
    await page.evaluate(lost=>{
        const app=PosnicPro, request=app.request;
        window.collectionAttempts=0;
        app.request=function(params,done,fail){
            if(!params.url?.endsWith('/collect')) return request.apply(this,arguments);
            window.collectionAttempts++;
            if(window.collectionAttempts===1){
                app.sales.addSale.cartOrderSubmit();
                app.closeTender();
                window.keptCollection=app.sales.paymentOnlyMode && app.sales._collectionPending;
            }
            return request.call(this,params,lost?()=>fail({status:0,responseText:''}):done,fail);
        };
    },lost);
};

exports.recovery=async(page,capture,sale,lost)=>{
    const panel='#sales_collection_review';
    await page.waitForSelector(panel,{visible:true,timeout:9000});
    await settled(page);
    const info=await page.$eval(panel,el=>({
        focused:el===document.activeElement, text:el.textContent,
        route:location.hash, checkout:$('#sales_new').is(':visible'),
        pending:!!PosnicPro.sales._collectionPending, busy:PosnicPro.sales.submissionInProgress,
        mode:PosnicPro.sales.paymentOnlyMode, writes:window.collectionAttempts, guarded:window.keptCollection
    }));
    console.log('Recovery',JSON.stringify(info));
    await capture('recovery');
    assert.equal(info.route,'#/sales');
    assert.ok(info.focused && !info.busy && !info.checkout && !info.pending && !info.mode);
    assert.ok(info.text.includes(sale.sales_id));
    assert.match(info.text,lost?/Payment status unknown.*Do not collect again/i:/Not saved/i);
    assert.equal(info.writes,1);
    assert.equal(info.guarded,true);
    if(process.env.CHECK_RECOVERY_PHONE==='1'){
        const viewport=page.viewport();
        await page.setViewport({...viewport,width:390,height:844});
        await settled(page);
        await page.waitForFunction(()=>!document.querySelector('#sales').closest('.rightbar')
            ?.getAnimations().some(a=>a.playState==='running'),{timeout:5000});
        await page.$eval(panel,el=>el.scrollIntoView({block:'center'}));
        await settled(page);
        await capture('recovery-phone');
        assert.ok(await page.$eval(panel,el=>el.scrollWidth<=el.clientWidth+1 &&
            [...el.querySelectorAll('button')].every(button=>{
                const r=button.getBoundingClientRect();
                return r.height>=44 && r.left>=0 && r.right<=innerWidth &&
                    button.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
            })));
        await page.setViewport(viewport);
        await settled(page);
        await page.focus(panel);
    }
    await page.keyboard.press('Tab');
    assert.ok(await page.evaluate(()=>document.activeElement.matches('#sales_collection_review .btn-primary')));
    await page.keyboard.press('Enter');
    await page.waitForSelector('#sales_doc .p-doc-title',{visible:true});
    await settled(page);
    assert.equal(await page.$eval('#sales_doc .p-doc-title',el=>el.textContent),sale.sales_id);
    assert.equal(!!await page.$(pay),!lost);
    assert.equal(!!await page.$('#sales_doc .rs-pill.paid'),lost);
    assert.equal(await page.evaluate(()=>window.collectionAttempts),1);
    await capture('verified');
    if(lost){
        assert.equal(await page.$eval(panel+' strong',el=>el.textContent),'Balance paid');
        assert.equal(await page.$(panel+' .btn-primary'),null);
    }
    await page.locator(panel+' .btn-light').setTimeout(5000).click();
    assert.equal(await page.$(panel),null);
    assert.ok(await page.evaluate(()=>document.activeElement.matches('#sales .page-title')));
    console.log('PASS verified receipt and dismissed warning without replay');
};

// Seed only the disposable practice DB after verifying the real paid bill.
// Read-only list fixtures do not stand in for payments or stock movements.
exports.list=async(page,capture,db,sale)=>{
    const saved=await db.collection('sales').findOne({_id:sale._id});
    const {_id,billing_transaction_id,idempotency_key,...sample}=saved;
    const rows=Array.from({length:30},(_,index)=>({
        ...sample,sales_id:'TEA-'+String(index+1).padStart(6,'0'),
        customer_name:['Oak Street Café','Mira','Harbour Kitchen','Sunrise Market'][index%4],
        sold_by:'Counter 2'
    }));
    await db.collection('sales').insertMany([...rows,{...sample,branch_id:_id,sales_id:'OUTSIDE-90872'}]);
    const bills=()=>page.$$eval('#sales_list_rows .history-open-bill',els=>els.map(el=>el.textContent));
    const summary=()=>page.$$eval('#sales_history_summary strong',els=>els.map(el=>el.textContent.trim()));
    const width=page.viewport();
    const start=Date.now();
    await page.evaluate(()=>{location.hash='#/sales';});
    await page.waitForFunction(()=>document.querySelectorAll('#sales_list_rows .history-open-bill').length===25,
        {timeout:12000});
    await settled(page);
    const first=await bills();
    const totals=await summary();
    console.log('History page one',Date.now()-start,'ms',JSON.stringify(totals));
    assert.equal(totals[0],'31');
    assert.match(totals[1].replace(/,/g,''),/1240\.00$/);
    assert.ok(!first.includes('OUTSIDE-90872'));
    const layout=async name=>{
        await settled(page);
        await page.waitForFunction(()=>!document.querySelector('#sales').closest('.rightbar')
            ?.getAnimations().some(a=>a.playState==='running'),{timeout:5000});
        await page.evaluate(()=>window.scrollTo(0,0));
        await settled(page);
        const state=await page.evaluate(()=>{
            const row=document.querySelector('#sales_list_rows tbody tr');
            const frame=row.closest('.table-responsive');
            const fields=[...row.cells].map(c=>[c.dataset.historyLabel,c.innerText,c.offsetWidth]);
            return {width:innerWidth,layout:getComputedStyle(row).display,
                overflow:Math.max(document.documentElement.scrollWidth-innerWidth,frame.scrollWidth-frame.clientWidth),
                target:row.querySelector('button').offsetHeight,fields};
        });
        console.log('Sales list',name,JSON.stringify(state));
        await capture(name);
        assert.ok(state.fields.every(([label,value,size])=>label && value && size>0));
        assert.ok(state.target>=44 && state.overflow<=1);
        if(state.width<=480) assert.equal(state.layout,'grid');
    };
    await layout('list');
    if(width && process.env.CHECK_LIST_PHONE==='1'){
        for(const size of [1366,390,320]){
            await page.setViewport({...width,width:size,height:844});
            await layout('list-'+size);
        }
        const contrast=require('./contrast.cjs');
        const original=await page.evaluate(()=>({
            dir:document.documentElement.dir,
            settings:PosnicPro.themeManager.getFromLocal()||{preset:document.documentElement.dataset.theme}
        }));
        const presets=await page.evaluate(()=>Object.keys(PosnicPro.themeManager.presets));
        for(const preset of [...presets,'custom']){
            await page.evaluate(preset=>{
                const rtl=preset==='custom';
                document.documentElement.dir=rtl?'rtl':'ltr';
                PosnicPro.themeManager.applyTheme({preset,overrides:rtl?
                    {primaryColor:'#006455',bodyBg:'#edf5f1',fontSize:17}:{}});
            },preset);
            await settled(page);
            const ratios=[];
            for(const selector of ['.history-open-bill','td:nth-last-child(2)','.rs-pill']){
                ratios.push(await contrast(page,'#sales_list_rows tbody '+selector));
            }
            console.log('List contrast',preset,Math.min(...ratios));
            if(['dark','custom'].includes(preset)) await layout('list-'+preset);
            assert.ok(Math.min(...ratios)>=4.5,preset);
        }
        await page.evaluate(({dir,settings})=>{
            document.documentElement.dir=dir;
            PosnicPro.themeManager.applyTheme(settings);
        },original);
        await page.setViewport(width);
        await settled(page);
    }
    async function exportBills(){
        // Exercise the real per-filter endpoint and CSV formatter, intercept
        // only the local download so a test never writes to the user's files.
        await page.evaluate(()=>{
            const make=URL.createObjectURL, click=HTMLAnchorElement.prototype.click;
            const blobs=new Map();
            window.listCSV=null;
            URL.createObjectURL=function(blob){
                const href=make.call(this,blob);
                if(blob.type.startsWith('text/csv')) blobs.set(href,blob);
                return href;
            };
            HTMLAnchorElement.prototype.click=function(){
                if(this.download!=='sales-history.csv') return click.apply(this,arguments);
                URL.createObjectURL=make;
                HTMLAnchorElement.prototype.click=click;
                blobs.get(this.href).text().then(csv=>{window.listCSV=csv;});
            };
        });
        await page.locator('#sales_export_filtered').setTimeout(5000).click();
        await page.waitForFunction(()=>window.listCSV!==null,{timeout:10000});
        const csv=await page.evaluate(()=>window.listCSV.split('\n'));
        assert.ok(csv[0].includes('Sale ID'));
        assert.ok(!csv.some(line=>line.includes('OUTSIDE-90872')));
        return csv.slice(1);
    }
    const second='#sales_list_paging .q-pg-num button[onclick*="(2)"]';
    await page.locator(second).setTimeout(6000).click();
    await page.waitForFunction(()=>document.querySelectorAll('#sales_list_rows .history-open-bill').length===6);
    await settled(page);
    assert.deepEqual(await summary(),totals);
    const choice=(await bills()).find(id=>id.startsWith('TEA-'));
    assert.ok(choice && !first.includes(choice));
    const search='#sales_filter_query';
    await page.focus(search);
    const then=Date.now();
    await page.keyboard.type(choice);
    await page.waitForFunction(id=>{
        const buttons=document.querySelectorAll('#sales_list_rows .history-open-bill');
        return buttons.length===1 && buttons[0].textContent===id;
    },{timeout:10000},choice);
    await settled(page);
    const filtered=await summary();
    console.log('Bill beyond page one',choice,Date.now()-then,'ms',JSON.stringify(filtered));
    assert.equal(filtered[0],'1');
    assert.match(filtered[1],/40\.00$/);
    await capture('filtered');
    const one=await exportBills();
    assert.equal(one.length,1);
    assert.ok(one[0].includes(choice));
    await page.focus(search);
    await page.keyboard.down('Control');
    await page.keyboard.press('a');
    await page.keyboard.up('Control');
    await page.keyboard.press('Backspace');
    await page.waitForFunction(()=>document.querySelectorAll('#sales_list_rows .history-open-bill').length===25);
    await settled(page);
    assert.deepEqual(await summary(),totals);
    assert.deepEqual(await bills(),first);
    const all=await exportBills();
    assert.equal(all.length,31);
    assert.ok(all.some(line=>line.includes(choice)));
    console.log('PASS CSV scope, filtered bill and 31 visible sales');
    console.log('PASS history pagination, branch exclusion, exact bill and restored totals');
};
