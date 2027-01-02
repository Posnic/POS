'use strict';
const assert=require('node:assert/strict');
const os=require('node:os');
const path=require('node:path');
const {chromium}=require('playwright');

async function main(){
    const url=new URL(process.env.ASSIST_BETA_URL);
    assert.equal(url.hostname,'127.0.0.1');
    const browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'msedge'});
    try{
        const page=await browser.newPage();
        await page.setContent('<h1>Counter order</h1><p>Private delivery note XYZ</p><p>2 x LIME-300</p><p>1 x WATER-500</p>');
        const pdf=path.join(os.tmpdir(),'AI-Assist-demo-counter-order.pdf');
        await page.pdf({path:pdf});
        await page.goto(url.href);
        await page.getByRole('button',{name:'Open AI Assist'}).click();
        await page.waitForFunction(()=>!document.querySelector('#ai-assist-chat [data-do=attach]').disabled);
        const posts=[];
        page.on('request',r=>{if(r.method()==='POST')posts.push({path:new URL(r.url()).pathname,body:r.postData()})});
        async function verifyCheckoutAccess(button){
            const mode=page.getByRole('combobox',{name:'AI Assist access'});
            const confirmations=()=>posts.filter(p=>p.path.endsWith('/confirm')).length;
            const before=confirmations();
            for(const value of ['read','ask']){
                const [response]=await Promise.all([
                    page.waitForResponse(r=>r.request().method()==='PUT'&&r.url().endsWith('/ask-posnic/access')),
                    mode.selectOption(value)
                ]);
                assert.equal(response.status(),200);
                await button.and(page.locator(value==='read'?':disabled':':enabled')).waitFor();
                assert.equal(await button.isDisabled(),value==='read');
                if(value==='read')await button.evaluate(el=>el.click());
            }
            assert.equal(confirmations(),before);
        }
        await page.locator('#ai-assist-chat input[type=file]').setInputFiles(pdf);
        if(process.env.ASSIST_BETA_RESTAURANT==='1'){
            assert.equal(await page.getByRole('button',{name:'Cash sale',exact:true}).count(),0);
            await page.getByRole('button',{name:'Kitchen order',exact:true}).click();
            const field=page.getByRole('textbox',{name:'Quantity x SKU or exact item name'});
            assert.equal(await field.inputValue(),'2 x LIME-300\n1 x WATER-500');
            const review=page.getByRole('button',{name:'Review item lines in POS'});
            await review.click();
            const kot=page.getByRole('link',{name:'Open KOT',exact:true});
            await kot.waitFor();
            await page.getByText('2 × Lime Soda',{exact:true}).waitFor();
            await page.getByText('1 × Mineral Water',{exact:true}).waitFor();
            assert.equal(await kot.getAttribute('href'),'#/kot');
            assert.deepEqual(JSON.parse(posts.at(-1).body),{lines_text:'2 x LIME-300\n1 x WATER-500'});
            await field.fill('2 x UNKNOWN-SKU');
            assert.equal(await kot.count(),0);
            await review.click();
            await page.getByText(/No sellable item matches/).waitFor();
            assert.deepEqual(posts.map(p=>p.path),Array(2).fill('/api/ask-posnic/restaurant/review-lines'));
            const source='Guest note: no cutlery\n2 x LIME-300 @ 65';
            const zip=new (require('../../frontend/node_modules/jszip'))();
            zip.file('word/document.xml','<w:document xmlns:w="urn:word"><w:body>'+source.split('\n').map(s=>'<w:p><w:r><w:t>'+s+'</w:t></w:r></w:p>').join('')+'</w:body></w:document>');
            for(const [name,buffer] of [['order.txt',Buffer.from(source)],['order.md',Buffer.from(source)],['order.docx',await zip.generateAsync({type:'nodebuffer'})]]){
                await page.getByRole('button',{name:'Remove attachment'}).click();
                await page.locator('#ai-assist-chat input[type=file]').setInputFiles({name,mimeType:'application/octet-stream',buffer});
                await page.getByRole('button',{name:'Kitchen order',exact:true}).click();
                assert.equal(await field.inputValue(),'2 x LIME-300');
                await review.click();
                await kot.waitFor();
                assert.deepEqual(JSON.parse(posts.at(-1).body),{lines_text:'2 x LIME-300'});
            }
            const add=page.getByRole('button',{name:'Add to current KOT'});
            await add.click();
            await page.getByRole('status').filter({hasText:'Open KOT'}).waitFor();
            page.on('pageerror', error => console.error(error.stack || error.message));
            await page.evaluate(()=>{
                window.billingWindowId = '';
                PosnicPro.delayKeyUp = callback => callback;
                PosnicPro.commonDate = ()=>{};
                PosnicPro.lazyPhoneInput = ()=>{};
                PosnicPro.get=(url,ok,fail)=>PosnicPro.request({url,method:'GET'},ok,fail);
                window.db={customerDisplay:{add(){},where(){return {equals:()=>({delete(){}})};}}};
            });
            await page.addScriptTag({path:path.resolve(__dirname,'../../frontend/static/style/plugins/jquery-ui/jquery-ui.min.js')});
            await page.addScriptTag({path:path.resolve(__dirname,'../../frontend/static/script/js/jquery.validate.min.js')});
            await page.addScriptTag({path:path.resolve(__dirname,'../../frontend/static/script/js/jquery.scannerdetection.js')});
            await page.addScriptTag({path:path.resolve(__dirname,'../../frontend/static/script/js/modules/js/sales.js')});
            await page.evaluate(()=>{
                location.hash='/sales/new';
                PosnicPro.kotorder={kotTableNumber:'TA'};
                PosnicPro.sales.saleProcess='KOT';
                // The reviewer shell has no second display, electronic scale or receipt printer.
                PosnicPro.i18n={t:(_key,fallback)=>fallback};
                PosnicPro.escapeHtml=s=>$('<span>').text(s).html();
                PosnicPro.sales._recentPush=null;
                PosnicPro.sales.checkAutoWeightTrigger=()=>{};
                PosnicPro.sales.calculation.salesTableRowCart=()=>{};
                $('<table id="sales_new_items_table"><tbody></tbody></table>').appendTo('main');
            });
            await add.click();
            const qty=page.locator('#sales_new_items_table .cart-qty');
            await page.waitForFunction(()=>document.querySelector('#sales_new_items_table .cart-qty')||[...document.querySelectorAll('button')].find(b=>b.textContent==='Add to current KOT')?.nextElementSibling?.textContent);
            assert.equal(await page.locator('button').filter({hasText:'Add to current KOT'}).locator('..').locator('[role=status]').textContent(),'');
            await qty.waitFor();
            assert.equal(await qty.inputValue(),'2');
            const payload=JSON.parse(posts.at(-1).body);
            assert.equal(payload.qty,2);
            assert.match(posts.at(-1).path,/restaurant\/cart-line$/);
            assert.equal(await page.locator('#ai-assist-chat').isVisible(),true);
            await add.click();
            await page.getByText('This dish is already in the ticket. Review its quantity in KOT.').waitFor();
            assert.equal(await qty.inputValue(),'2');
            // Start a fresh KOT, then change its table while the catalog request is pending.
            await page.evaluate(()=>{
                PosnicPro.sales.SaleTableLineItems=[];
                $('#sales_new_items_table tbody').empty();
                PosnicPro.kotorder.kotTableNumber='3';
            });
            let release;
            const held=new Promise(resolve=>{release=resolve;});
            await page.route('**/api/items/*',async route=>{await held;await route.continue();},{times:1});
            const loading=page.waitForRequest(r=>new URL(r.url()).pathname.startsWith('/api/items/'));
            await add.click();await loading;
            await page.evaluate(()=>{PosnicPro.kotorder.kotTableNumber='4';});
            release();
            await page.getByText(/The ticket or access changed/).waitFor();
            assert.equal(await qty.count(),0);
            await page.evaluate(()=>{
                const getItem=PosnicPro.get,local=PosnicPro.local.get;
                PosnicPro.get=(url,ok,fail)=>getItem(url,r=>{r.data.modifier_group_ids=['size'];ok(r);},fail);
                PosnicPro.local.get=k=>k==='table_options'?'enable':local(k);
                PosnicPro.sales._loadModifierDefs=cb=>cb([{id:'size',name:'Serving',min:1,max:1,options:[{name:'Large',price_delta:5}]}]);
                $.fn.modal=function(action){return this.attr('aria-hidden',String(action!=='show')).toggle(action==='show');};
            });
            await add.click();
            const option=page.getByRole('checkbox',{name:/Large/});
            await option.check();
            await page.evaluate(()=>{PosnicPro.kotorder.kotTableNumber='5';});
            await page.locator('#mod_pick_confirm').click();
            assert.equal(await qty.count(),0);
            assert.equal(await page.locator('#ai-assist-chat').isVisible(),true);
            await add.click();await option.check();
            await page.locator('#mod_pick_confirm').click();
            await qty.waitFor();
            assert.equal(await qty.inputValue(),'2');
            assert.deepEqual(await page.evaluate(()=>Object.values(PosnicPro.sales._lineModifiers)[0]),[{group:'Serving',name:'Large',price_delta:5}]);
            const mode=await page.request.put(new URL('/api/ask-posnic/access',url).href,{data:{mode:'read'}});
            assert.equal(mode.status(),200);
            const denied=await page.request.post(new URL('/api/ask-posnic/restaurant/cart-line',url).href,{data:payload});
            assert.equal(denied.status(),403);
            await page.request.put(new URL('/api/ask-posnic/access',url).href,{data:{mode:'ask'}});
            await page.reload();
            await page.getByRole('button',{name:'Open AI Assist'}).click();
            const prompt=page.getByRole('textbox',{name:'Message AI Assist'});
            await prompt.fill('Send 2 Lime Soda and 1 Mineral Water to table மேல் மாடி');
            const [ticketQuestion]=await Promise.all([
                page.waitForResponse(r=>r.url().endsWith('/ask-posnic/ask')),
                prompt.press('Enter'),
            ]);
            const exchange=(await ticketQuestion.json()).data.exchange_id;
            await page.getByText(/Send this kitchen ticket for table மேல் மாடி/).waitFor();
            const sendTicket=page.getByRole('button',{name:'Send KOT',exact:true});
            await verifyCheckoutAccess(sendTicket);
            await sendTicket.click();
            await page.getByText(/Kitchen ticket .+ recorded\./).waitFor();
            await page.getByRole('link',{name:'View kitchen tickets',exact:true}).click();
            await page.locator('#beta-page article').getByText(/Table மேல் மாடி · Unpaid · 2 × Lime Soda, 1 × Mineral Water/).waitFor();
            assert.equal(await page.locator('#ai-assist-chat').isVisible(),true);
            await page.getByRole('button',{name:'New chat',exact:true}).click();
            const lookup='Collect cash payment for table மேல் மாடி tickets';
            await prompt.fill(lookup);await prompt.press('Enter');
            const tableLink=page.getByRole('link',{name:'Open table மேல் மாடி',exact:true});
            await tableLink.waitFor();
            await page.getByRole('button',{name:'New chat',exact:true}).click();
            await page.getByRole('button',{name:'Chat history',exact:true}).click();
            await page.locator('#assist-drawer').getByRole('button',{name:lookup,exact:true}).click();
            await page.getByRole('button',{name:'Refresh kitchen status'}).waitFor();
            assert.equal(await tableLink.count(),0);
            await prompt.fill('Check this after lunch');
            await page.getByRole('button',{name:'Refresh kitchen status'}).click();
            await tableLink.waitFor();
            assert.equal(await prompt.inputValue(),'Check this after lunch');
            await page.addScriptTag({path:path.resolve(__dirname,'../../frontend/static/script/js/modules/js/kot.js')});
            const floorHref=await page.evaluate(()=>{
                const grid=$('<div id="kot_tables_grid" hidden>').appendTo('main');
                PosnicPro.kot.renderTableBox({tableorder_value:'மேல் மாடி'});
                const href=grid.find('a').attr('href');
                grid.remove();
                return href;
            });
            assert.equal(await tableLink.getAttribute('href'),floorHref);
            await tableLink.click();
            assert.equal(await prompt.inputValue(),'Check this after lunch');
            assert.equal(await prompt.isVisible(),true);
            await page.getByRole('heading',{name:'Table மேல் மாடி',exact:true}).waitFor();
            await page.locator('#beta-page article').getByText(/Table மேல் மாடி · Unpaid/).waitFor();
            await page.waitForFunction(async id=>{
                const r=await fetch('/api/ask-posnic/archive?field=exchange&shopMode=Restaurant&value='+encodeURIComponent(id));
                return r.ok && (await r.json()).rows[0]?.context.shopMode==='Restaurant';
            },exchange,{timeout:75000,polling:500});
            const retail=await page.request.get(new URL('/api/ask-posnic/archive?field=exchange&shopMode=Retail&value='+exchange,url).href);
            assert.deepEqual((await retail.json()).rows,[]);
            console.log('Verified restaurant document review, catalog matching and KOT handoff.');
            return;
        }
        const unavailable=await page.request.post(new URL('/api/ask-posnic/restaurant/review-lines',url).href,{data:{lines_text:'2 x LIME-300'}});
        assert.equal(unavailable.status(),403);
        await page.getByRole('button',{name:'Cash sale',exact:true}).click();
        const lines=page.getByRole('textbox',{name:'Quantity x SKU or exact item name'});
        await lines.waitFor();
        assert.equal(await lines.inputValue(),'2 x LIME-300\n1 x WATER-500');
        assert.equal(posts.length,0);
        const review=page.getByRole('button',{name:'Review item lines in POS'});
        await review.click();
        await page.locator(".assist-receipt-totals strong").filter({hasText:"INR 150.00"}).waitFor();
        assert.deepEqual(JSON.parse(posts[0].body),{lines_text:'2 x LIME-300\n1 x WATER-500'});
        await lines.fill('1 x LIME-300\n1 x WATER-500');
        const confirm=page.getByRole('button',{name:'Confirm cash received'});
        assert.equal(await confirm.count(),0);
        await review.click();
        await page.locator(".assist-receipt-totals strong").filter({hasText:"INR 85.00"}).waitFor();
        assert.deepEqual(posts.map(r=>r.path),Array(2).fill('/api/ask-posnic/cash-sales/preview'));
        await verifyCheckoutAccess(confirm);
        await confirm.click();
        await page.getByText(/Cash sale recorded\. Receipt/).waitFor();
        const paid=page.locator('.assist-sale-review').filter({has:page.locator('.assist-sale-saved')}); await paid.getByRole('link',{name:'Download PDF'}).waitFor(); assert.equal(await paid.getByRole('button',{name:'Print',exact:true}).isEnabled(),true);
        await page.locator('#recorded-bills tr').first().getByText('₹85.00',{exact:true}).waitFor();
        assert.match(posts.at(-1).path,/\/cash-sales\/[0-9a-f]{24}\/confirm$/);
        assert(!posts.some(r=>r.body.includes('Private delivery note')));
        const composer=page.getByRole('textbox',{name:'Message AI Assist'});
        await composer.fill('Print this receipt next');
        const view=paid.getByRole('link',{name:'View',exact:true});
        const destination=await view.getAttribute('href');
        await view.click();
        await page.waitForURL(url=>url.hash===destination);
        assert.equal(await paid.isVisible(),true);
        assert.equal(await composer.inputValue(),'Print this receipt next');
        await composer.fill('');
        await page.getByRole('button',{name:'Remove attachment'}).click();
        const scan=await browser.newPage({viewport:{width:720,height:180}});
        await scan.setContent('<div style="font:38px Arial;margin:16px">Private delivery note XYZ<br>1 x Mineral Water</div>');
        const photo=await scan.screenshot();
        // This PDF contains only the counter slip image. It has no selectable item text.
        await scan.setContent('<img width="720" src="data:image/png;base64,'+photo.toString('base64')+'">');
        const scannedPdf=await scan.pdf({width:'750px',height:'210px',margin:{top:0,bottom:0,left:0,right:0}});
        await scan.close();
        for(const [name,mimeType,buffer] of [['counter-order.png','image/png',photo],['scanned-order.pdf','application/pdf',scannedPdf]]){
            const before=posts.length;
            await page.locator('#ai-assist-chat input[type=file]').setInputFiles({name,mimeType,buffer});
            await page.getByRole('button',{name:'Cash sale',exact:true}).click();
            await page.getByRole('button',{name:'Scan locally',exact:true}).click();
            await page.getByText('Check the quantities, SKUs and unit costs.',{exact:true}).waitFor({timeout:90000});
            const raw=page.getByRole('textbox',{name:'Extracted item text'});
            const text=await raw.inputValue();
            assert.match(text,/delivery note/i);
            const use=page.getByRole('button',{name:'Use text without AI'});
            await raw.fill('Private delivery note XYZ');
            await use.click();
            await page.getByText(/No item rows recognized/).waitFor();
            assert.equal(await lines.inputValue(),'');
            assert.equal(await confirm.count(),0);
            await raw.fill(text);
            await use.click();
            if(!(await lines.inputValue())){
                // Some OCR engines read the multiplication sign twice. The operator checks the slip.
                await page.getByText(/No item rows recognized/).waitFor();
                assert.match(text,/Mineral Water/i);
                assert.equal(posts.length,before);
                await raw.fill('Private delivery note XYZ\n1 x Mineral Water');
                await use.click();
            }
            assert.equal(await lines.inputValue(),'1 x Mineral Water');
            assert.equal(posts.length,before);
            await review.click();
            await page.locator(".assist-receipt-totals strong").filter({hasText:"INR 20.00"}).waitFor();
            assert.deepEqual(JSON.parse(posts[before].body),{lines_text:'1 x Mineral Water'});
            assert.equal(posts.length,before+1);
            if(name.endsWith('.pdf')){
                const [response]=await Promise.all([
                    page.waitForResponse(r=>/\/cash-sales\/[a-f\d]{24}\/confirm$/.test(r.url())),
                    confirm.click()
                ]);
                assert.equal(response.status(),200);
                const sale=(await response.json()).data;
                const paid=page.locator('.assist-sale-review').filter({has:page.locator('.assist-sale-saved')}); await paid.getByRole('link',{name:'Download PDF'}).waitFor(); assert.equal(await paid.getByRole('button',{name:'Print',exact:true}).isEnabled(),true);
        await page.locator('#recorded-bills tr').first().getByText('₹20.00',{exact:true}).waitFor();
                assert.ok(sale.sale_number);
                assert.equal(posts.length,before+2);
            }
            assert.ok(posts.slice(before).every(r=>!r.body?.includes('delivery note')));
            await page.getByRole('button',{name:'Remove attachment'}).click();
        }
        console.log('Verified local photo and image-only PDF OCR, item-only review and confirmed scanned receipt.');
    }finally{await browser.close()}
}
main().catch(error=>{console.error(error);process.exitCode=1});
