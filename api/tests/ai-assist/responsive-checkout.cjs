/* global $, PosnicPro, axe, document, evidenceResult, innerWidth, location, requestAnimationFrame, window */
'use strict';
// ASSIST_TILL_DIR enables the isolated checkout matrix in workflows.test.cjs.
// Set ASSIST_BROWSER_BIN to use a locally installed Chromium-family browser.
const fs=require('node:fs'), path=require('node:path'), rawAssert=require('node:assert/strict');
const puppeteer=require('puppeteer');
const root=path.resolve(__dirname,'../../..');
const dir=process.env.ASSIST_TILL_DIR;
exports.sizes=["320-568-mini","375-667-mini","390-844-mini","414-896-mini","568-320-mini","844-390-mini","768-1024-mini","1024-768-mini","1280-720-mini","1440-900-mini","1920-1080-mini","320-568-full","568-320-full","768-1024-full","1440-900-full"];
async function openTill(page,target,viewport,options) {
    await page.setViewport({...viewport,deviceScaleFactor:1});
    await page.goto(new URL('/_till',target).href);
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    if(process.env.AXE_CORE_PATH)await page.addScriptTag({path:process.env.AXE_CORE_PATH});
    await page.addScriptTag({path:path.join(root,'frontend/static/script/js/jquery.min.js')});
    await page.addStyleTag({path:path.join(root,'frontend/static/style/css/modules/ask-posnic.css')});
    await page.evaluate(({options})=>{
      document.body.style.cssText='font:15px system-ui;background:#f5f7fa';
      window.API_URL='/api/';
      window.PosnicPro={i18n:{t:(key,english)=>english},local:{get:k=>k==='branch_id_set'?options.headers['x-branch-id']:null}};
      // The fixture uses a short-lived JWT on loopback in place of login.
      // Production ajax.js supplies the branch, device and binary handling.
      $.ajaxPrefilter((params,original,xhr)=>{
        const route=new URL(params.url,location.href);
        if(route.origin!==location.origin || !route.pathname.startsWith('/api/'))return;
        xhr.setRequestHeader('authorization',options.headers.authorization);
        if(route.pathname==='/api/ask-posnic/ask')xhr.done(json=>{window.evidenceResult={status:xhr.status,json};});
      });
      window.receiptRequests=[];
      PosnicPro.sales={view:{printSale:async(id,kind,kot,layout,settings)=>{
        window.receiptRequests.push({id,kind,preserve:settings.preserveWorkspace});
        return {success:true};
      }}};
    },{options});
    await page.addScriptTag({path:path.join(root,'frontend/static/script/js/core/ajax.js')});
    await page.addScriptTag({path:path.join(root,'frontend/static/script/js/core/ai-assist-printer.js')});
    await page.addScriptTag({path:path.join(root,'frontend/static/script/js/core/ai-assist-widget.js')});
    await page.waitForSelector('#ai-assist-launch',{visible:true});
    await page.click('#ai-assist-launch');
    await page.waitForSelector('textarea[aria-label="Message AI Assist"]',{visible:true});
    return errors;
}
exports.openTill=openTill;
exports.check=async function({url,token,branch,instruction,db,scope,device,nativeFetch,owner}) {
fs.mkdirSync(dir,{recursive:true});
const [width,height,mode]=device.split('-');
const viewport={width:+width,height:+height,isMobile:+width<1024,hasTouch:+width<=1024};

const file=stage=>path.join(dir,'Till-'+device+'-'+stage);
async function widget(browser,target,options,body,event) {
  const page=await browser.newPage();
  page.setDefaultTimeout(9000);
  try{
    const errors=await openTill(page,target,viewport,options);
    if(mode==='full')await page.click('[data-do=expand]');
    // Flex layout must leave a usable hit target for Send, even on a narrow till.
    const send=await page.$eval('#ai-assist-chat .assist-tools button[type=submit]',button=>{
      const {x,y,width,height}=button.getBoundingClientRect();
      const hit=document.elementFromPoint(x+width/2,y+height/2);
      return {width,height,visible:button.contains(hit)};
    });
    rawAssert.ok(send.width>=31 && send.height>=31 && send.visible,JSON.stringify({device,send}));
    await page.type('textarea[aria-label="Message AI Assist"]',body.question);
    await page.keyboard.press('Enter');
    await page.waitForFunction(()=>window.evidenceResult && !document.querySelector('#ai-assist-chat form[aria-busy=true]'),{timeout:9000});
    event.instruction=body.question; event.browser=await browser.version();
    event.response=await page.evaluate(()=>({status:evidenceResult.status,answer:evidenceResult.json.data.answer,action:evidenceResult.json.data.action?.type}));
    const panel=await page.$('#ai-assist-chat');
    if(!panel)throw Error('No panel to capture');
    await page.waitForFunction(()=>document.querySelector('#ai-assist-chat')?.innerText.includes('Open in New Sale'));
    event.basket = await panel.$$eval('.assist-sale-review tbody tr', rows=>rows.map(r=>Array.from(r.cells,c=>c.innerText)));
    rawAssert.deepEqual(event.basket,[['Pepsi\nUnit price 40','5','200.00'],['Chips\nUnit price 20','3','60.00']]);
    rawAssert.equal(await page.evaluate(()=>innerWidth),viewport.width);
    async function click(label) {
      await page.waitForFunction(label=>Array.from(document.querySelectorAll('#ai-assist-chat button')).some(b=>!b.disabled && b.textContent===label),{},label);
      const button=await page.evaluateHandle(label=>Array.from(document.querySelectorAll('#ai-assist-chat button')).find(b=>!b.disabled && b.textContent===label),label);
      if(label==='Review cash payment')await button.asElement().scrollIntoView();
      const bounds=await button.evaluate(b=>{
        const r=b.getBoundingClientRect();
        const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
        return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,clickable:b.contains(hit)};
      });
      rawAssert.ok(bounds.clickable && bounds.left>=0 && bounds.right<=viewport.width && bounds.top>=0 && bounds.bottom<=viewport.height,JSON.stringify({device,label,bounds}));
      (event.buttons ||= []).push({label,bounds});
      if(viewport.hasTouch) await button.asElement().tap(); else await button.asElement().click();
    }
    if(device==='1440-900-full'){
      await page.type('textarea[aria-label="Message AI Assist"]','add Lemonade @40 + tax');
      const pending=page.waitForResponse(r=>r.url().endsWith('/ask-posnic/ask'));
      await page.keyboard.press('Enter');
      const {data}=await (await pending).json();
      rawAssert.equal(data.intent,'receipt_help',data.answer);
      rawAssert.equal(data.checkout_draft_active,true);
      await page.waitForFunction(()=>!document.querySelector('#ai-assist-chat form[aria-busy=true]'));
      rawAssert.match(await panel.evaluate(el=>el.innerText),/Nothing was added.*bill/);
      rawAssert.equal(await db.collection('items').countDocuments({...scope,name:/lemonade/i}),0);
      await panel.screenshot({path:file('open-bill.png')});
    }
    await click('Review cash payment');
    await page.waitForSelector('.assist-cash-choices button[data-pending-change]');
    event.followup='Apply a 10% discount and complete the sale.';
    await page.type('textarea[aria-label="Message AI Assist"]',event.followup);
    await page.keyboard.press('Enter');
    await page.waitForFunction(()=>Array.from(document.querySelectorAll('.assist-sale-review')).some(c=>c.innerText.includes('234.00')));
    await page.waitForFunction(()=>!document.querySelector('#ai-assist-chat form[aria-busy=true]'));
    async function check(stage){
      await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r()))));
      const data=await page.evaluate(()=>{
        const panel=document.querySelector('#ai-assist-chat'),feed=panel.querySelector('.assist-feed');
        const group=panel.querySelector('.assist-cash-choices');
        const targets={total:panel.querySelector('.assist-taking-cash .assist-receipt-totals strong:last-child'),cash:panel.querySelector('.assist-cash-tender input'),action:group?.querySelector('[data-pending-change]'),output:panel.querySelector('.assist-cash-tender output')};
        const geometry={};
        for(const [key,node] of Object.entries(targets)){
          if(!node)continue;
          const {x,y,width,height}=node.getBoundingClientRect();
          geometry[key]={x,y,width,height,visible:node.contains(document.elementFromPoint(x+width/2,y+height/2)),inside:y>=feed.getBoundingClientRect().top && y+height<=feed.getBoundingClientRect().bottom && x>=0 && x+width<=innerWidth};
        }
        return {change:targets.output?.innerText,disabled:targets.action.disabled,panelOverflow:panel.scrollWidth-panel.clientWidth,feedOverflow:feed.scrollWidth-feed.clientWidth,feedHeight:feed.clientHeight,geometry};
      });
      if(process.env.AXE_CORE_PATH){
        data.audit=await page.evaluate(async()=>{
          const audit=await axe.run('#ai-assist-chat',{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa']}});
          return {version:axe.version,checks:audit.passes.length,violations:audit.violations.map(v=>[v.id,v.nodes.map(n=>n.target)])};
        });
        rawAssert.deepEqual(data.audit.violations,[]);
      }
      event[stage]=data;
      console.log(stage,JSON.stringify(data));
      await page.screenshot({path:file(stage+'.png')});
      rawAssert.equal(data.panelOverflow+data.feedOverflow,0);
      for(const name of ['total','cash','action',...(stage==='review'?[]:['output'])]){
        const g=data.geometry[name];
        rawAssert.ok(g.visible && g.inside,stage+': '+name+JSON.stringify(data));
      }
      rawAssert.equal(data.disabled,stage==='short');
      if(viewport.hasTouch)rawAssert.ok(data.geometry.action.height>=44 && data.geometry.cash.height>=44);
    }
    await check('review');
    const field='.assist-sale-review .assist-cash-tender input';
    await page.focus(field);await page.keyboard.type('10');
    await page.waitForFunction(()=>document.querySelector('.assist-cash-tender output')?.textContent.includes('224.00'));
    rawAssert.equal(await page.$eval('.assist-cash-choices [data-pending-change]',b=>b.disabled),true);
    await check('short');
    if(process.env.ASSIST_TILL_INTERRUPT==='1'){
      const message='textarea[aria-label="Message AI Assist"]';
      const ask=async q=>{
        await page.focus(message);
        await page.keyboard.sendCharacter(q);await page.keyboard.press('Enter');
        await page.waitForFunction(()=>!document.querySelector('#ai-assist-chat form[aria-busy=true]'));
      };
      const question='Show sales today';
      await page.type(message,question);
      const review=await page.$('.assist-taking-cash');
      const edit=await review.evaluateHandle(el=>Array.from(el.querySelectorAll('button')).find(b=>b.textContent==='Edit'));
      await edit.asElement().click();
      await page.waitForSelector('.assist-cart-editor input[type=number]',{visible:true});
      await page.keyboard.press('ArrowUp');
      const compact=await page.$eval(message,el=>!el.offsetHeight);
      if(compact)rawAssert.ok(await panel.evaluate(el=>el.clientHeight<=600));
      if(!compact){
        await page.focus(message);
        await page.keyboard.press('Enter');
        await page.waitForFunction(()=>document.querySelector('.assist-cart-unsent')?.innerText.includes('Your message has not been sent.'));
      }
      const preserved=await page.$eval(message,el=>el.value);
      rawAssert.equal(preserved,question);
      const edited=await page.$eval('.assist-cart-editor input[type=number]',el=>el.value);
      rawAssert.equal(edited,'6');
      await page.screenshot({path:file('editing.png')});
      const cancel=await review.evaluateHandle(el=>Array.from(el.querySelectorAll('.assist-cart-editor button')).find(b=>b.textContent==='Cancel'));
      await cancel.asElement().click();
      await page.focus(message);await page.keyboard.press('Enter');
      await page.waitForSelector('.assist-return-cart button',{visible:true});
      const report=await page.evaluate(()=>({query:window.evidenceResult.json.data.intent,answer:window.evidenceResult.json.data.answer,
        paused:document.querySelector('.assist-return-cart').innerText,actions:document.querySelector('.assist-cash-choices').offsetHeight}));
      rawAssert.equal(report.actions,0);
      rawAssert.match(report.paused,/234\.00/);
      rawAssert.match(report.answer,/sales/i);
      rawAssert.equal(report.query,'recent_sales');
      await ask('Yes');
      await page.waitForFunction(()=>document.querySelector('.assist-feed').innerText.includes('Go back to checkout'));
      const before=await db.collection('sales').countDocuments(scope);
      rawAssert.equal(before,0);
      await page.screenshot({path:file('interrupted.png')});
      await click('Back to checkout');
      await page.waitForSelector('.assist-cash-choices button',{visible:true});
      rawAssert.equal(await page.$('.assist-return-cart'),null);
      rawAssert.equal(await page.$eval(field,el=>el.value),'10');
      rawAssert.equal(await page.$eval('.assist-cash-choices [data-pending-change]',b=>b.disabled),true);
      await check('short');
      event.interruption={compact,preserved,edited,report,before};
    }
    event.beforeConfirmation={
      bills:await db.collection('sales').countDocuments(scope),
      stock:(await db.collection('items').find(scope).sort({itemid:1}).toArray()).map(i=>[i.itemid,i.available_quantity])
    };
    rawAssert.deepEqual(event.beforeConfirmation,{bills:0,stock:[['BULK',10],['C3',10],['P5',10]]});
    await page.keyboard.press('Backspace');await page.keyboard.press('Backspace');
    await page.type('.assist-sale-review .assist-cash-tender input','250');
    await page.waitForFunction(()=>document.querySelector('.assist-cash-tender output')?.textContent.includes('16.00'));
    await check('cash');
    await click('Confirm cash received');
    await page.waitForFunction(()=>document.querySelector('#ai-assist-chat')?.innerText.includes('Cash sale recorded.'));
    event.links=await page.$$eval('.assist-sale-saved + .assist-record-actions > *',links=>links.map(node=>{
      const r=node.getBoundingClientRect(),f=node.closest('.assist-feed').getBoundingClientRect();
      return {label:node.innerText.trim(),inside:r.top>=f.top && r.bottom<=f.bottom && node.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))};
    }));
    rawAssert.deepEqual(errors,[]);
    event.completedReceipt=await panel.evaluate(el=>el.innerText);
    await page.screenshot({path:path.join(dir,'Till-'+device+'-receipt.png')});
    rawAssert.ok(event.links.length>=3 && event.links.every(x=>x.inside),JSON.stringify(event.links));
    const saved=await db.collection('sales').findOne(scope);
    const saleId=String(saved._id);
    if(event.interruption){
      const proof=async()=>({
        sales:await db.collection('sales').find(scope,{projection:{sales_id:1,sales_total:1,billing_transaction_id:1,multi_payment:1,cash_received:1,change_due:1,payment_status:1,payment_pending:1}}).toArray(),
        logs:await db.collection('stocklogs').find({view_item_id:{$in:(await db.collection('items').find(scope).toArray()).map(i=>i._id)}},
          {projection:{view_item_id:1,opening_balance:1,closing_balance:1,count:1}}).sort({_id:1}).toArray(),
        stock:await db.collection('items').find(scope,{projection:{itemid:1,available_quantity:1}}).sort({itemid:1}).toArray(),
        audit:await db.collection('audit_log').find({entity_id:{$in:[saleId,saved.sales_id]}},{projection:{entity_id:1,amount:1,event:1,action:1,actor_user_id:1,details:1}}).sort({_id:1}).toArray()
      });
      const committed=await proof();
      rawAssert.equal(committed.audit.length,2);
      const discount=committed.audit.find(row=>row.event==='discount_applied');
      const checkout=committed.audit.find(row=>row.event==='assist_checkout');
      rawAssert.equal(discount.entity_id,saved.sales_id);
      rawAssert.equal(String(discount.actor_user_id),String(owner));
      rawAssert.deepEqual(discount.details,[{type:'extra_discount',old_value:0,new_value:10,discount_type:'percent'}]);
      rawAssert.deepEqual([checkout.entity_id,String(checkout.actor_user_id),checkout.amount],[saleId,String(owner),234]);
      rawAssert.equal(checkout.details.sale_number,saved.sales_id);
      rawAssert.equal(checkout.details.payment_mode,'Cash');
      rawAssert.equal('assist-cash-'+checkout.details.checkout_review_id,saved.billing_transaction_id);
      rawAssert.equal(committed.logs.length,2);
      rawAssert.equal(committed.sales[0].payment_pending,0);
      const review=saved.billing_transaction_id.replace(/^assist-cash-/,'');
      rawAssert.match(review,/^[0-9a-f]{24}$/);
      for(const [sku,qty] of [['P5',5],['C3',3]]){
        const item=committed.stock.find(row=>row.itemid===sku);
        const log=committed.logs.find(row=>String(row.view_item_id)===String(item._id));
        rawAssert.deepEqual([log.opening_balance,Number(log.count),log.closing_balance,item.available_quantity],
          [10,-qty,10-qty,10-qty]);
      }
      const retries=await Promise.all(['250','250.00','250.0'].map(async cash_received=>{
        const response=await nativeFetch(target+'/api/ask-posnic/cash-sales/'+review+'/confirm',{
          method:'POST',headers:options.headers,body:JSON.stringify({revision:1,cash_received})});
        const {data}=await response.json();
        rawAssert.equal(response.status,200);
        rawAssert.deepEqual([String(data.sales_id),data.duplicate,data.cash_received,data.change_due],[saleId,true,250,16]);
        return {status:response.status,saleId:String(data.sales_id),duplicate:data.duplicate,tender:data.cash_received,change:data.change_due};
      }));
      const replay=await proof();
      rawAssert.deepEqual(replay,committed);
      event.payment={committed,replay,receiptId:saleId,operator:String(owner),retry:retries[0],retries};
    }
    const actions='.assist-sale-saved + .assist-record-actions';
    const download=actions+' button:not(.assist-print-action)';
    const client=await page.createCDPSession();
    await client.send('Page.setDownloadBehavior',{behavior:'allow',downloadPath:path.resolve(dir)});
    await page.click(actions+' a');
    event.view=await page.evaluate(()=>location.hash);
    rawAssert.equal(event.view,'#/sales/'+saleId);
    const res=await nativeFetch(target+event.view.slice(1).replace('/sales/','/api/sales/'),{headers:options.headers});
    rawAssert.equal(res.status,200);
    const detail=await res.json();
    event.detail={status:res.status,number:detail.data.sales_id,total:detail.data.sales_total};
    rawAssert.equal(event.detail.number,saved.sales_id);
    await page.waitForSelector('#ai-assist-chat',{hidden:true});
    // The fixture dispatches the captured route to the native sales detail
    // methods without booting the rest of the POS shell or its menu ACL.
    const jsRoot=path.join(root,'frontend/static/script/js');
    const core=fs.readFileSync(path.join(jsRoot,'core/PosnicPro.js'),'utf8');
    const sales=fs.readFileSync(path.join(jsRoot,'modules/js/sales.js'),'utf8');
    const master=core.indexOf('PosnicPro.masterDetail = {');
    const start=sales.indexOf('    openDoc: function (id) {');
    const end=sales.indexOf('    searchItem: function (id)',start);
    rawAssert.ok(master>=0 && start>=0 && end>start);
    await page.addScriptTag({content:core.slice(master,core.indexOf('\n};',master)+3)+'\nObject.assign(PosnicPro.sales,{'+sales.slice(start,end)+'});'});
    await page.addScriptTag({path:path.join(jsRoot,'modules/js/restaurant-sale-details.js')});
    await page.addScriptTag({path:path.join(root,'api/src/helpers/sale-payment-summary.js')});
    const styles=[];
    const icons=fs.readFileSync(path.join(root,'frontend/static/style/icons/feather/css/feather.css'),'utf8');
    const font=fs.readFileSync(path.join(root,'frontend/static/fonts/feather.woff')).toString('base64');
    styles.push(await page.addStyleTag({content:'@font-face{font-family:feather;src:url(data:font/woff;base64,'+font+')}'+icons.slice(icons.indexOf('}')+1)}));
    for(const name of ['bootstrap.min','custom','modules/sales']){
      styles.push(await page.addStyleTag({path:path.join(root,'frontend/static/style/css',name+'.css')}));
    }
    await page.evaluate(()=>{
      document.body.insertAdjacentHTML('afterbegin','<div id="sales_split"><div id="sales_detail_card" class="card m-b-30 md-detail" style="display:none"><div id="sales_doc"></div></div></div>');
      const get=PosnicPro.local.get;
      PosnicPro.local.get=k=>({currencySign:'₹',branchname:'Test outlet',usertype:'admin'}[k]||get(k));
      // The test outlet admin is not the installation owner.
      PosnicPro.authority??={installationOwner:()=>false};
      PosnicPro.ACLForModule=()=>{};
      window.hasher={setHash:route=>location.hash='#/'+route};
      PosnicPro.sales.openDoc(location.hash.split('/')[2]);
    });
    await page.waitForSelector('#sales_doc .q-sheet',{visible:true}).catch(e=>{throw Error(errors.join(', ')||e.message)});
    event.clearance=await page.evaluate(async()=>{
      await document.fonts.ready;
      const area=document.querySelector('#sales_doc .doc-scroll');
      area.scrollTop=area.scrollHeight;
      window.scrollTo(0,document.documentElement.scrollHeight);
      const sheet=area.querySelector('.q-sheet').getBoundingClientRect();
      const launcher=document.querySelector('#ai-assist-launch').getBoundingClientRect();
      return {bottom:sheet.bottom,launcher:launcher.top,visible:sheet.bottom<=launcher.top || sheet.right<=launcher.left};
    });
    rawAssert.ok(event.clearance.visible,JSON.stringify(event.clearance));
    event.sheet=await page.$eval('#sales_doc',node=>node.innerText);
    await page.screenshot({path:file('history.png'),fullPage:true});
    for(const text of [saved.sales_id,'Pepsi','Chips','234.00'])rawAssert.ok(event.sheet.includes(text),event.sheet);
    event.races=await page.evaluate(id=>{
      const pending=[],get=PosnicPro.get,local=PosnicPro.local.get,doc=document.querySelector('#sales_doc');
      PosnicPro.get=(route,ok,fail)=>pending.push({ok,fail});
      const open=()=>PosnicPro.sales.openDoc(id);
      const reply={type:'success',data:{_id:id,sales_id:'Stale'}};
      open();open();open();
      const loading=doc.innerHTML;
      pending[0].ok(reply);
      const oldSuccess=doc.innerHTML===loading;
      pending[1].fail();
      const oldFailure=doc.innerHTML===loading;
      pending[2].ok({type:'success',data:{_id:'wrong'}});
      const wrongId=doc.innerText.includes('Could not open this sale');
      open();PosnicPro.local.get=k=>k==='branch_id_set'?'different':local(k);
      pending[3].ok(reply);
      const outlet=doc.innerHTML===loading;
      PosnicPro.local.get=local;
      open();PosnicPro.sales.closeDoc();pending[4].ok(reply);
      const closed=doc.innerHTML===loading;
      open();pending[5].ok({type:'success',data:{sales_id:'Missing ID'}});
      const missingId=doc.innerText.includes('Could not open this sale');
      open();pending[6].ok({type:'success',data:{_id:id,branch_id:'other-outlet'}});
      const wrongBranch=doc.innerText.includes('Could not open this sale');
      PosnicPro.sales.closeDoc();
      PosnicPro.get=get;
      document.querySelector('#sales_split').remove();
      return {oldSuccess,oldFailure,wrongId,outlet,closed,missingId,wrongBranch};
    },saleId);
    rawAssert.ok(Object.values(event.races).every(Boolean),JSON.stringify(event.races));
    for(const style of styles)await style.evaluate(node=>node.remove());
    await page.click('#ai-assist-launch');
    await page.waitForSelector('#ai-assist-chat',{visible:true});
    const filename='receipt-'+saved.sales_id+'.pdf';
    const source=path.join(dir,filename);
    rawAssert.ok(!fs.existsSync(source));
    // Restrict the signed-in operator after rendering the receipt. A stale
    // action must fail visibly and remain usable after access is restored.
    const users=db.collection('users');
    await users.updateOne({_id:owner},{$set:{'access.sales.session_filter':true}});
    try{
      const denied=page.waitForResponse(r=>r.url().includes('/api/sales/salesPdf?'));
      await page.click(download);
      event.denied=(await denied).status();
      rawAssert.equal(event.denied,403);
      await page.waitForFunction(()=>document.querySelector('.assist-download-status')?.textContent.includes('do not have access'));
      rawAssert.equal(fs.existsSync(source),false);
      rawAssert.equal(await page.$eval(download,b=>b.disabled),false);
      await page.screenshot({path:file('denied.png')});
    }finally{
      await users.updateOne({_id:owner},{$unset:{'access.sales.session_filter':''}});
    }
    await page.click(download);
    await page.waitForFunction(()=>document.querySelector('.assist-download-status')?.textContent.includes('started'));
    for(let retry=0;retry<200;retry++){
      if(fs.existsSync(source) && fs.readFileSync(source).subarray(-32).includes('%%EOF'))break;
      await new Promise(r=>setTimeout(r,50));
    }
    const bytes=fs.readFileSync(source);
    rawAssert.equal(bytes.subarray(0,5).toString(),'%PDF-');
    rawAssert.ok(bytes.subarray(-32).includes('%%EOF'));
    fs.copyFileSync(source,file('invoice.pdf'));
    event.pdf={bytes:bytes.length,filename,hash:require('node:crypto').createHash('sha256').update(bytes).digest('hex')};
    const print=actions+' .assist-print-action';
    await page.click(print);
    await page.waitForSelector('.assist-print-requested');
    event.printVisible=await page.$eval(print,node=>{
      const r=node.getBoundingClientRect(),f=node.closest('.assist-feed').getBoundingClientRect();
      return r.top>=f.top && r.bottom<=f.bottom;
    });
    rawAssert.equal(event.printVisible,true);
    event.requests=await page.evaluate(()=>window.receiptRequests);
    rawAssert.deepEqual(event.requests,[{id:saleId,kind:'sale',preserve:true}]);
    rawAssert.deepEqual(await db.collection('sales').findOne(scope),saved);
    rawAssert.deepEqual(errors,[]);
    await page.screenshot({path:file('actions.png')});

  }finally{await page.close();}
}


 const browser=await puppeteer.launch({headless:true,executablePath:process.env.ASSIST_BROWSER_BIN||undefined});
 try{
  const event={device,viewport};
  await widget(browser,url,{headers:{authorization:'Bearer '+token,'x-branch-id':String(branch),'content-type':'application/json'}},{question:instruction},event);
  const bills=await db.collection('sales').find(scope).toArray();
  rawAssert.equal(bills.length,1);
  const b=bills[0];
  event.receipt={id:b.sales_id,subtotal:b.sales_sub_total,discount:b.sale_extra_discount,total:b.sales_total,cash:b.cash_received,change:b.change_due,status:b.payment_status};
  rawAssert.deepEqual([b.sales_sub_total,b.sale_extra_discount,b.sales_total,b.cash_received,b.change_due,b.payment_status],[260,26,234,250,16,'Paid']);
  const stock=await db.collection('items').find(scope).sort({itemid:1}).toArray();
  event.stock=stock.map(i=>[i.itemid,i.available_quantity]);
  rawAssert.deepEqual(event.stock,[['BULK',10],['C3',7],['P5',5]]);
  fs.writeFileSync(path.join(dir,'Till-'+device+'-records.json'),JSON.stringify(event,null,2));
 }finally{await browser.close()}
};
