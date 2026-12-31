'use strict';
const assert = require('node:assert/strict');
const { ObjectId } = require('mongodb');

// Run only in the disposable local shop. Exercise the existing popup explicitly:
// ordinary dashboard startup need not interrupt the operator with a dialog.
module.exports = async function outstandingCustomers(page, db) {
  assert.ok(['localhost','127.0.0.1'].includes(new URL(page.url()).hostname));
  const branch=await db.collection('branches').findOne({branch_name:'Test Bakery'});
  assert.ok(branch?.license);
  const ledger=db.collection('transaction');
  assert.equal(await ledger.countDocuments(),0);
  const rows=Array.from({length:8},(_,index)=>({
   customer_id:new ObjectId(),customer_name:'Counter '+index,
   branch_id:branch._id,license:branch.license,type:'in',amount:10,pending:1+index,
   created_date:new Date(Date.now()-(9-index)*1000)
 }));
 rows[6].branch_id=new ObjectId();
 rows[7].license=new ObjectId();
 rows.push({...rows[5],customer_id:new ObjectId(),customer_name:"Paid",pending:0});
 rows.push({...rows[0],type:'out',pending:0,amount:2,updated_date:new Date()});
 const west=await db.collection('branches').findOne({branch_name:'West Market'});
 if(west)rows.push({...rows[0],branch_id:west._id,customer_id:new ObjectId(),customer_name:'West buyer',pending:9});
 if(process.argv.includes('--outstanding-scale')){
   const north=await db.collection('branches').findOne({branch_name:'North Arcade 10'});
   rows.push({...rows[0],branch_id:north._id,customer_id:new ObjectId(),customer_name:'North buyer',pending:11});
 }
 if(process.argv.includes('--customer-direct')){
   await db.collection('customers').insertOne({_id:rows[1].customer_id,license:branch.license,branch_id:branch._id,
     name:'Counter 1',partial_balance:true,balance:10,created_date:new Date()});
 }
 const detail=process.argv.includes('--invoice-detail');
 const mixed=process.argv.includes('--mixed-wallet');
 let delayedDebt;
 const stamp={currencyCode:'INR',currencyDigits:2,wallet_unit_v1:true};
 if(detail){
   const customer_id=rows[0].customer_id;
   const buyer={customer_id,customer_name:'River Café',branch_id:branch._id,license:branch.license,created_date:new Date()};
   await db.collection('customers').insertOne({_id:customer_id,license:branch.license,branch_id:branch._id,name:buyer.customer_name,
     partial_balance:true,balance:0,created_date:new Date()});
   const sale={...buyer,_id:new ObjectId(),sales_id:'INV-073',sale_process:'Add',payment_status:'Partialy Paid',payment_pending:9,
     sales_total:25,currencyCode:'INR',currencyDigits:2,date:new Date()};
   await db.collection('sales').insertOne(sale);
   delayedDebt={...buyer,sale_id:sale._id,type:'out',pending:9,sale_total:25,amount:0};
   rows.splice(0,rows.length);
 }else if(mixed){
   const sale=new ObjectId();
   const buyer={customer_name:'Review buyer',customer_id:rows[0].customer_id,license:branch.license,branch_id:branch._id,created_date:new Date()};
   await db.collection('sales').insertOne({...buyer,_id:sale,sale_process:'Add',payment_status:'Partial',payment_pending:9,currencyCode:'INR',currencyDigits:2});
   rows.splice(0,rows.length,
     {...buyer,type:'in',amount:5,pending:0},
     {...buyer,...stamp,type:'in',amount:3,pending:0,currencyCode:'USD'},
     {...buyer,...stamp,type:'in',amount:1,pending:0},
     {...buyer,type:'out',sale_id:sale,amount:0,pending:9},
     {...buyer,...stamp,customer_id:new ObjectId(),customer_name:'Verified buyer',type:'in',amount:1,pending:4,created_date:new Date(Date.now()-4000)});
   if(process.argv.includes('--receipt-first'))delayedDebt=rows.splice(3,1)[0];
 }else rows.forEach(row=>Object.assign(row,stamp));
 const precision=process.argv.includes('--customer-precision');
 if(precision){
   const unit={currencyCode:'KWD',currencyDigits:3,currencySymbol:'KWD'};
   await db.collection('branches').updateOne({_id:branch._id},{$set:unit});
   rows.splice(5);
   rows.forEach((row,i)=>Object.assign(row,unit,{wallet_unit_v1:true,amount:0,pending:[0.250,0.015,0.006,0.004,0.001][i]}));
 }
 if(rows.length)await ledger.insertMany(rows);
 const snapshot=()=>ledger.find().sort({_id:1}).toArray();
 const before=await snapshot();
 const wait=s=>page.waitForSelector(s,{visible:true,timeout:9500});

  const trigger='#outstandingCustomersModal .modal-footer button';
  const tab='#customer-outstanding-tab-line';
  const requests=[];
  const record=req=>{
    const route=new URL(req.url()).pathname;
    if(route.endsWith('ReportTable')) requests.push(route);
  };
  const open=async(reopen=false)=>{
    await page.evaluate(()=>{
      window.reportShown=false;
      window.jQuery('#outstandingCustomersModal').one('shown.bs.modal',()=>{window.reportShown=true;});
    });
    if(reopen)await page.evaluate(()=>window.jQuery('#outstandingCustomersModal').modal('show'));
    else await page.evaluate(()=>{
      PosnicPro.local.remove('outstandingModalShown');
      PosnicPro.dashboard.getDashboardPendingActivities('today');
    });
    await wait(trigger);
    await page.waitForFunction(()=>window.reportShown,{timeout:5000});
    await page.focus(trigger);
    await page.keyboard.press('Enter');
  };
  const read=()=>page.evaluate(()=>({
    due:$('.customer_outstanding_overalldue').first().text(),
    pending:$('.customer_outstanding_salepending').first().text(),
    rows:Array.from(document.querySelectorAll('#view_customeroutstandingreport tbody tr'),tr=>
      Array.from(tr.cells,cell=>cell.textContent.trim()))
  }));
  page.on('request',record);
  try {
    await page.waitForFunction(()=>window.PosnicPro?.dashboard?.outstandingCustomerViewAllClick && location.hash==='#/dashboard');
    const restricted=process.argv.includes('--restricted');
    if(restricted || process.argv.includes('--summary-only')){
      const reply=page.waitForResponse(r=>new URL(r.url()).pathname==='/dashboard/getPendingActivities');
      await page.evaluate(()=>{
        PosnicPro.local.remove('outstandingModalShown');
        document.querySelector('#OutstandingCustomersView').textContent='Previous result';
        PosnicPro.dashboard.getDashboardPendingActivities('today');
      });
      const result=await (await reply).json();
      assert.equal(result.canViewReport,false);
      await page.waitForFunction(()=>!document.querySelector('#OutstandingCustomersView').textContent.includes('Previous result'),{timeout:5000});
      if(restricted){
        assert.equal(result.financials,false);
        assert.deepEqual(result.data,[]);
        assert.equal(await page.$('#outstandingCustomersModal.show'),null);
        assert.equal(await page.$eval('#OutstandingCustomersView',el=>el.textContent),'');
      }else{
        assert.equal(result.data.length,4);
        await wait('#outstandingCustomersModal.show .customer-card');
        assert.equal(await page.$eval(trigger,el=>el.getClientRects().length),0);
        assert.equal(await page.$eval('#OutstandingCustomersView',el=>el.children.length),4);
        if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/summary.png'});
      }
      assert.deepEqual(requests,[]);
      assert.deepEqual(await snapshot(),before);
      console.log('PASS outstanding visibility',restricted?'restricted cashier':'summary only');
      return;
    }
    if(detail && process.argv.includes('--layout-balance')){
      process.env.DEMO_MODE='true';
      const credit=!process.argv.includes('--credit-off');
      const enabled=credit && !process.argv.includes('--no-reprint');
      await db.collection('branches').updateOne({_id:branch._id},{$set:{module_credit_enable:credit}});
      const reads=[];
      page.on('request',r=>{
        const url=new URL(r.url());
        if(url.pathname==='/customers/transactionDetails')reads.push(url.searchParams.get('history'));
      });
      if(process.argv.includes('--account-recovery')){
        await page.setViewport({width:1024,height:768});
        const start=page.url();
        const press=key=>page.keyboard.press(key);
        const focus=()=>page.evaluate(()=>document.activeElement.id);
        const shot=name=>page.screenshot({path:process.env.BOARD+'/'+name+'.png'});
        const pick=async()=>{
          await page.keyboard.down('Alt');await press('c');await page.keyboard.up('Alt');
          await wait('#customer-picker input');
          await page.keyboard.type('River',{delay:25});
          await wait('#customer-picker div button');
          await press('Enter');
          await page.waitForFunction(()=>document.querySelector('#choose-customer').textContent.includes('River'));
          await wait('#kb-save:enabled');
        };
        const branchEvent=other=>page.evaluate(other=>{
          const key='branch_id_set';
          if(other)window.testOriginalOutlet=localStorage.getItem(key);
          localStorage.setItem(key,other?'different-test-outlet':window.testOriginalOutlet);
          window.dispatchEvent(new StorageEvent('storage',{key}));
        },other);
        for(const locale of [process.argv.includes('--arabic-balance')?'ar':'de']){
          const pack=require('../../../languages/'+locale+'.json');
          await page.evaluate(code=>localStorage.setItem('language_code',code),locale);
          await page.goto(new URL('/public/keyboard-sale.html',start).href);
          await wait('#product-query');
          assert.equal(await page.evaluate(()=>document.documentElement.dir),locale==='ar'?'rtl':'ltr');
          await press('F2');await page.keyboard.type('Cinnamon',{delay:20});await press('Enter');
          await wait('#kb-save:enabled');
          const money=amount=>new Intl.NumberFormat(locale,{style:'currency',currency:'INR',minimumFractionDigits:2,maximumFractionDigits:2}).format(amount);
          const due=()=>page.$eval('.total output',el=>el.textContent);
          assert.equal(await due(),money(60));
          await pick();
          await wait('#previous-account bdi');
          const account=()=>page.$eval('#previous-account',el=>el.textContent);
          assert.ok((await account()).includes(pack.lang_previous_account_balance));
          assert.ok((await account()).includes(money(9)));
          assert.equal(await focus(),'product-query');
          for(const view of ['keyboard','grid','modern']){
            await page.select('.layout-choice',view);
            await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
            await shot(locale+'-'+view);
            assert.equal(await due(),money(60));
            const fits=await page.evaluate(()=>['#previous-account','#choose-customer','.total output'].every(sel=>{
              const el=document.querySelector(sel),rect=el.getBoundingClientRect();
              return rect.width>0 && rect.left>=0 && rect.right<=innerWidth && rect.top>=0 && rect.bottom<=innerHeight;
            }));
            assert.equal(fits,true);
          }
          console.log('STATE translated balance',locale,await account(),await due());
          await page.select('.layout-choice','keyboard');
          await branchEvent(true);
          assert.equal(await account(),'');
          await branchEvent(false);
          await wait('#previous-account bdi');
          assert.ok((await account()).includes(money(9)));
          // Return one synthetic response through the actual AJAX error path.
          const failNext=async status=>{
            const client=await page.createCDPSession();
            await client.send('Fetch.enable',{patterns:[{urlPattern:'*/customers/transactionDetails*',requestStage:'Response'}]});
            const sent=new Promise((resolve,reject)=>client.once('Fetch.requestPaused',event=>{
              client.send('Fetch.fulfillRequest',{requestId:event.requestId,responseCode:status,
                responseHeaders:[{name:'Content-Type',value:'application/json'}],
                body:Buffer.from(JSON.stringify({type:'error',message:'Synthetic failure'})).toString('base64')}).then(resolve,reject);
            }));
            try{
              await pick();
              let timer;
              try {
                await Promise.race([sent,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('No account response')),7500);})]);
              }finally{clearTimeout(timer);}
              await wait('#previous-account');
            }finally{
              await client.send('Fetch.disable');
              await client.detach();
            }
          };
          await failNext(503);
          await wait('#previous-account');
          const retry='#retry-account';
          await wait(retry);
          for(const layout of ['grid','modern','keyboard']){
            await page.select('.layout-choice',layout);
            await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
            await shot(locale+'-failure-'+layout);
            const fits=await page.$eval(retry,button=>{
              const rect=button.getBoundingClientRect();
              return rect.width<innerWidth/2 && rect.width>=44 && rect.height>=44 &&
                rect.left>=0 && rect.right<=innerWidth && rect.top>=0 && rect.bottom<=innerHeight &&
                button.contains(document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2));
            });
            console.log('STATE retry target',layout,fits);
            assert.equal(fits,true);
          }
          assert.equal(await page.$eval(retry,el=>el.textContent),pack.lang_retry);
          await page.focus('#choose-customer');
          for(let i=0;i<16 && await focus()!=='retry-account';i++)await press('Tab');
          assert.equal(await focus(),'retry-account');
          const count=reads.length;
          await press('Enter');await wait('#previous-account bdi');
          assert.equal(await focus(),'product-query');
          assert.equal(reads.length,count+1);
          assert.ok((await account()).includes(money(9)));
          assert.equal(await due(),money(60));
          console.log('PASS retry',locale);
          for(const status of [403,409]){
            await failNext(status);
            assert.equal(await page.$eval('#retry-account',el=>el.hidden),true);
            assert.ok((await account()).includes(status===409?pack.lang_needs_review:pack.lang_about_unavailable));
            assert.equal(await due(),money(60));
            console.log('PASS no retry',status,locale);
          }
          await failNext(503);
          await wait(retry);
          await page.select('.layout-choice','grid');
          await page.focus('#choose-customer');
          await page.setViewport({width:360,height:740});
          await wait(retry);
          await shot(locale+'-small-error');
          const inView=()=>page.evaluate(()=>['#previous-account','#choose-customer','.total output'].every(sel=>{
            const el=document.querySelector(sel),rect=el.getBoundingClientRect();
            return rect.width>0 && rect.left>=0 && rect.right<=innerWidth && rect.top>=0 && rect.bottom<=innerHeight &&
              el.scrollWidth<=el.clientWidth+1;
          }));
          assert.ok(await inView());
          const smallCount=reads.length;
          await page.click(retry);
          await wait('#previous-account bdi');
          await shot(locale+'-small-recovered');
          assert.equal(await focus(),'choose-customer');
          assert.ok(await inView());
          assert.equal(reads.length,smallCount+1);
          assert.ok((await account()).includes(money(9)));
          assert.equal(await due(),money(60));
          console.log('PASS narrow recovery',locale);
        }
        assert.deepEqual(await snapshot(),before);
        return;
      }
      const preview=page.waitForResponse(r=>new URL(r.url()).pathname==='/sales/keyboard-preview');
      await page.goto(new URL('/public/keyboard-sale.html',page.url()).href);
      const response=await preview;
      console.log('STATE preview',response.status());
      assert.equal(response.status(),200);
      const session=await response.json();
      console.log('STATE opening',response.status(),session.canFind,session.canReadAccount);
      assert.equal(session.canReadAccount===true,enabled);
      await wait('#product-query');
      const press=key=>page.keyboard.press(key);
      await press('F2');
      await page.keyboard.type('Cinnamon',{delay:20});
      await press('Enter');
      await wait('#kb-save:enabled');
      assert.deepEqual(reads,[]);
      const due=()=>page.$eval('.total output',node=>node.textContent);
      const initial=await due();
      console.log('STATE sale',initial);
      await page.keyboard.down('Alt');await press('c');await page.keyboard.up('Alt');
      await wait('#customer-picker input');
      await page.keyboard.type('River',{delay:25});
      await wait('#customer-picker div button');
      await press('Enter');
      await page.waitForFunction(()=>document.querySelector('#choose-customer').textContent.includes('River'),{timeout:6500});
      await wait('#kb-save:enabled');
      if(enabled)await page.waitForFunction(()=>document.querySelector('#previous-account')?.textContent.includes('9.00'),{timeout:6500});
      const focus=await page.evaluate(()=>document.activeElement.id);
      console.log('STATE focus',focus);
      for(const view of ['keyboard','grid','modern']){
        await page.select('.layout-choice',view);
        await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
        await page.screenshot({path:process.env.BOARD+'/'+view+'.png'});
        console.log('STATE layout',view,await page.evaluate(()=>document.querySelector('#previous-account')?.textContent),await due());
        assert.equal(await due(),initial);
        if(view==='grid'){
          const fit=await page.$$eval('#product-results > button',buttons=>({
            rows:new Set(buttons.map(button=>button.offsetTop)).size,
            split:buttons.some(button=>{
              const walker=document.createTreeWalker(button,NodeFilter.SHOW_TEXT);
              for(let node;node=walker.nextNode();){
                for(const match of node.data.matchAll(/[a-z]+/gi)){
                  const range=document.createRange();
                  range.setStart(node,match.index); range.setEnd(node,match.index+match[0].length);
                  if(range.getClientRects().length>1)return true;
                }
              }
              return false;
            })
          }));
          console.log('STATE touch tiles',fit);
          assert.deepEqual(fit,{rows:1,split:false});
        }
        if(enabled) {
          await wait('#previous-account');
          assert.match(await page.$eval('#previous-account',el=>el.textContent),/9\.00/);
        }
      }
      assert.equal(focus,'product-query');
      assert.deepEqual(reads,enabled?['checkout']:[]);
      assert.match(initial,/60\.00/);
      if(enabled){
        await page.setViewport({width:1024,height:768});
        for(const view of ['modern','grid','keyboard']){
          await page.select('.layout-choice',view);
          await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
          await page.screenshot({path:process.env.BOARD+'/small-'+view+'.png'});
          assert.equal(await page.evaluate(()=>['#previous-account','.total output','#choose-customer'].every(sel=>{
            const el=document.querySelector(sel),rect=el.getBoundingClientRect();
            return rect.width>0 && rect.left>=0 && rect.right<=innerWidth && rect.top>=0 && rect.bottom<=innerHeight;
          })),true);
        }
        const pick=async name=>{
          await page.keyboard.down('Alt');await press('c');await page.keyboard.up('Alt');
          await wait('#customer-picker input');
          if(name)await page.keyboard.type(name,{delay:20});
          await wait('#customer-picker div button');
          if(!name)await press('ArrowDown');
          await press('Enter');
          await page.waitForFunction(()=>!document.querySelector('#customer-picker').open,{timeout:5000});
        };
        await pick('');
        const cleared=async()=>assert.equal(await page.$eval('#previous-account',node=>node.hidden && !node.textContent),true);
        await cleared();
        // Delay only delivery to the UI, keeping the real API and scope checks.
        await page.evaluate(()=>{
          const get=PosnicPro.get;
          PosnicPro.get=function(options,success,...args){
            if(options?.url!=='customers/transactionDetails')return get.call(this,options,success,...args);
            PosnicPro.get=get;
            return get.call(this,options,result=>{window.releaseAccount=()=>success(result);},...args);
          };
        });
        await pick('River');
        await page.waitForFunction(()=>typeof window.releaseAccount==='function',{timeout:6000});
        await pick('');
        await page.evaluate(()=>window.releaseAccount());
        await cleared();
        assert.deepEqual(reads,['checkout','checkout']);
        console.log('PASS walk-in ignored late account response');
      }else{
        assert.equal(await page.$('#previous-account'),null);
        console.log('PASS no account request',credit?'restricted cashier':'credit disabled');
      }
      assert.deepEqual(await snapshot(),before);
      return;
    }
    if(detail){
      await open();
      const link='#view_customeroutstandingreport tbody a';
      await wait(link);
      assert.equal((await read()).pending,'-9.00');
      const history=page.waitForResponse(r=>new URL(r.url()).pathname==='/customers/transactionDetails' && new URL(r.url()).searchParams.get('history')==='view',{timeout:9000});
      await page.focus(link);
      await page.keyboard.press('Enter');
      const info=await (await history).json();
      console.log('STATE detail',info.type,info.data?.pending,info.data?.table?.data?.total);
      const panel='#customer_transaction';
      await wait(panel+'.active');
      await page.waitForFunction(()=>!document.querySelector('#customer_transaction .loadingSpinner') && document.querySelector('#customer_transaction .transaction_details_pending')?.textContent!=='—',{timeout:5000});
      await page.evaluate(()=>Promise.all(document.querySelector('#customer_transaction').getAnimations().map(a=>a.finished)));
      await page.screenshot({path:process.env.BOARD+'/history.png'});
      const text=await page.$eval(panel,e=>e.innerText);
      console.log('STATE summary',text.replace(/\s+/g,' ').slice(0,135));
      assert.match(text,/INV-073/);
      assert.match(text,/9\.00/);
      const download=async stage=>{
        const fs=require('node:fs'),path=require('node:path');
        const target=path.resolve(process.env.BOARD,stage);
        fs.mkdirSync(target);
        const client=await page.createCDPSession();
        await client.send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:target});
        await page.click('#customer_transaction [data-id="transactionreportexport"]');
        const out=path.join(target,'transaction-customer-reports.csv');
        for(let i=0;i<100&&!fs.existsSync(out);i++)await new Promise(resolve=>setTimeout(resolve,100));
        const csv=fs.readFileSync(out,'utf8').trim().split(/\r?\n/);
        await client.detach();
        return csv;
      };
      const check=async stage=>{
        await page.waitForFunction(()=>document.querySelector('#view_transactiondetails .entry-note')?.textContent==='INV-073',{timeout:4500});
        const result=await page.evaluate(()=>{
          const cells=Array.from(document.querySelectorAll('#view_transactiondetails tbody tr td'),td=>td.textContent.trim());
          return {cells,remove:$('#view_transactiondetails .wallet-remove').length,due:$('#customer_transaction .transaction_details_due').text()};
        });
        assert.equal(result.cells.length,10);
        assert.equal(result.remove,0);
        assert.equal(result.due,'₹ 9.00');
        assert.deepEqual(result.cells.slice(4,8),['—','₹ 16.00','₹ 9.00','₹ 25.00']);
        const csv=await download(stage);
        assert.equal(csv.length,2);
        assert.match(csv[1],/,"INV-073","[^"]+",,16,9,25$/);
        console.log('STATE invoice history and downloaded CSV',stage,result.due);
      };
      const account=async()=>{
        const read=page.waitForResponse(r=>new URL(r.url()).pathname==='/customers/transactionDetails' && new URL(r.url()).searchParams.get('history')==='checkout',{timeout:6500});
        await page.evaluate((customer_id,branch)=>{
          PosnicPro.get({url:'customers/transactionDetails',data:{history:'checkout',customer_id,branch:[branch]}},()=>{},()=>{});
        },String(delayedDebt.customer_id),String(branch._id));
        const res=await read;
        const result=await res.json();
        console.log('STATE checkout read',res.status(),result.data?.wallet,result.data?.pending);
        assert.equal(res.status(),200);
        assert.equal(result.data.wallet,0);
        assert.equal(result.data.pending,9);
        assert.equal(result.data.table,undefined);
      };
      await check('before');
      await account();
      assert.deepEqual(await snapshot(),before);
      await ledger.insertOne(delayedDebt);
      const after=await snapshot();
      await page.evaluate(()=>PosnicPro.transactiondetails.transactiondetailsTable());
      await check('after');
      await account();
      assert.deepEqual(await snapshot(),after);
      if(process.argv.includes('--history-growth')){
        // The cashier still sees one entry when other receipts arrive.
        const bill=await db.collection('sales').findOne({_id:delayedDebt.sale_id});
        const added=Array.from({length:1000},(_,i)=>({...bill,_id:new ObjectId(),sales_id:'NEW-'+i}));
        await db.collection('sales').insertMany(added);
        const csv=await download('growth');
        console.log('STATE fresh CSV data rows',csv.length-1);
        assert.equal(csv.length,1002);
        const ids=new Set(csv.slice(1).map(line=>line.split(',')[1]));
        assert.equal(ids.size,1001);
        assert.ok(ids.has('"INV-073"'));
        for(const entry of added)assert.ok(ids.has('"'+entry.sales_id+'"'));
        assert.deepEqual(await snapshot(),after);
      }
      return;
    }
    if(mixed){
      const fs=require('node:fs'),path=require('node:path');
      const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/dashboard/getPendingActivities');
      await page.evaluate(()=>{
        PosnicPro.local.remove('outstandingModalShown');
        PosnicPro.dashboard.getDashboardPendingActivities('today');
      });
      const summary=(await (await response).json()).data;
      console.log('STATE wallet',JSON.stringify(summary[0]));
      assert.deepEqual(summary.map(r=>[r.wallet,r.pending,r.due]),[[null,9,null],[1,4,4]]);
      await wait('#outstandingCustomersModal.show .customer-card');
      await page.waitForFunction(()=>!document.querySelector('#outstandingCustomersModal').getAnimations({subtree:true}).length,{timeout:3000});
      const popup=await page.$eval('#OutstandingCustomersView',e=>e.innerText);
      assert.match(popup,/Check currency/);
      await page.screenshot({path:process.env.BOARD+'/wallet.png'});
      const reply=page.waitForResponse(r=>new URL(r.url()).pathname==='/customers/customerOutstandingReportTable');
      await page.focus(trigger);
      await page.keyboard.press('Enter');
      const report=(await (await reply).json()).data;
      console.log('STATE totals',JSON.stringify(report.totals));
      assert.deepEqual(report.totals,{pending:13,due:null});
      assert.deepEqual(report.list.map(r=>[r.credit,r.debit,r.wallet,r.pending,r.due]),[[null,null,null,9,null],[1,0,1,4,4]]);
      await page.waitForFunction(()=>!document.querySelector('.modal-backdrop') && document.querySelectorAll('#view_customeroutstandingreport tbody tr').length===2);
      const shown=await read();
      assert.equal(shown.pending,'-13.00');
      assert.equal(shown.due,'Check currency');
      assert.equal(shown.rows[0][4],'—');
      assert.match(shown.rows[0][1],/Check currency/);
      assert.equal(await page.evaluate(()=>{
        const table=document.querySelector('#view_customeroutstandingreport');
        return table.querySelector('tr:last-child td:last-child').getBoundingClientRect().right <= table.parentElement.getBoundingClientRect().right+1 &&
          table.querySelector('tbody td:nth-child(5)').getAttribute('aria-label')==='Check currency';
      }),true);
      await page.screenshot({path:process.env.BOARD+'/report.png'});
      const client=await page.createCDPSession();
      await client.send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:path.resolve(process.env.BOARD)});
      for(const [kind,n] of [['csv',2],['xls',3],['pdf',1]]){
        const out=path.join(process.env.BOARD,'customer-report.'+kind);
        assert.ok(!fs.existsSync(out));
        await page.click('#customerreport_new .report-export-options button:nth-child('+n+')');
        for(let i=0;i<140&&!fs.existsSync(out);i++)await new Promise(resolve=>setTimeout(resolve,100));
        const data=fs.readFileSync(out,'utf8');
        if(kind==='pdf'){
          assert.ok(data.startsWith('%PDF'));
          // Preserve the actual downloaded bytes independently of Chrome profile cleanup.
          fs.copyFileSync(out,path.join(process.env.BOARD,'verified-report.pdf'),fs.constants.COPYFILE_EXCL);
        }else{
          assert.match(data,/Check currency/);
          assert.doesNotMatch(data,/INR 9.00/);
          assert.match(data,/INR -9.00/);
          assert.match(data,/INR -13.00/);
        }
      }
      assert.deepEqual(await snapshot(),before);
      if(delayedDebt){
        const priorSales=await db.collection('sales').find().sort({_id:1}).toArray();
        assert.equal(await ledger.countDocuments({sale_id:delayedDebt.sale_id}),0);
        await ledger.insertOne(delayedDebt);
        const caughtUp=await snapshot();
        for(let attempt=0;attempt<2;attempt++){
          const refresh=page.waitForResponse(r=>new URL(r.url()).pathname==='/customers/customerOutstandingReportTable');
          await page.evaluate(()=>PosnicPro.customeroutstandingreport.customeroutstandingreportTable());
          const result=(await (await refresh).json()).data;
          assert.deepEqual(result,report);
          await page.waitForFunction(()=>document.querySelectorAll('#view_customeroutstandingreport tbody tr').length===2);
          assert.deepEqual(await read(),shown);
        }
        assert.deepEqual(await snapshot(),caughtUp);
        assert.deepEqual(await db.collection('sales').find().sort({_id:1}).toArray(),priorSales);
        console.log('PASS receipt first, late ledger and two report reads retained 9 exactly once and total 13');
      }else console.log('PASS mixed wallet, invoice debt, totals, CSV, XLS and PDF downloaded, unchanged ledger');
      return;
    }
    if(precision){
      await page.evaluate(()=>{
        PosnicPro.local.remove('outstandingModalShown');
        PosnicPro.dashboard.getDashboardPendingActivities('today');
      });
      await wait('#outstandingCustomersModal.show .customer-card');
      const popup=await page.$$eval('#outstandingCustomersModal .customer-card',cards=>cards.map(c=>c.innerText.replace(/\s+/g,' ')));
      console.log('STATE KWD',popup[0]);
      await page.screenshot({path:process.env.BOARD+'/kwd-popup.png'});
      assert.equal(popup.length,4);
      for(const [i,value] of ['0.001','0.004','0.006','0.015'].entries())assert.ok(popup[i].includes('KWD -'+value));
      await page.focus(trigger);
      await page.keyboard.press('Enter');
      await page.waitForFunction(()=>document.querySelectorAll('#view_customeroutstandingreport tbody tr').length===5,{timeout:10000});
      await page.waitForFunction(()=>!document.querySelector('.modal-backdrop') && !document.body.classList.contains('modal-open'));
      const report=await read();
      await page.screenshot({path:process.env.BOARD+'/kwd-report.png'});
      assert.equal(report.due,'-0.276');
      assert.equal(report.pending,'-0.276');
      assert.deepEqual(report.rows.map(row=>row.at(-1).split(/\s+/).at(-1)),['-0.001','-0.004','-0.006','-0.015','-0.250']);
      assert.deepEqual(await snapshot(),before);
      console.log('PASS KWD dashboard and report five records, 0.276, ledger unchanged');
      return;
    }
    // Keep the first open unresolved until after the cashier dismisses the dialog.
    await page.evaluate(()=>{
      const lazy=PosnicPro.lazy, original=lazy.load;
      lazy.load=function(name){
        if(name!=='reports')return original.call(this,name);
        lazy.load=original;
        return new Promise(resolve=>{ window.releaseReport=resolve; });
      };
    });
    await open();
    await page.waitForFunction(()=>!!window.releaseReport);
    await page.evaluate(()=>window.jQuery('#outstandingCustomersModal').one('hidden.bs.modal',()=>{window.closedReport=true;}));
    await page.keyboard.press('Escape');
    await page.waitForFunction(()=>window.closedReport===true,{timeout:4000});
    await page.waitForSelector('#outstandingCustomersModal',{hidden:true,timeout:4000});
    await page.evaluate(()=>{window.releaseReport();delete window.releaseReport;});
    await page.waitForFunction(()=>!document.querySelector('#outstandingCustomersModal .modal-footer button').hasAttribute('aria-busy'));
    assert.equal(new URL(page.url()).hash,'#/dashboard');
    assert.deepEqual(requests,[]);
    console.log('STATE closing the pending popup cancelled navigation');
    await open(true);
    await wait(tab+'.active:focus');
    await page.waitForFunction(()=>document.querySelectorAll('#view_customeroutstandingreport tbody tr').length===5,{timeout:9000});
    const first=await read();
    assert.deepEqual(requests,['/customers/customerOutstandingReportTable']);
    assert.equal(first.due,'-21.00');
    assert.equal(first.pending,'-21.00');
    assert.deepEqual(first.rows.map(row=>row[1]),['Counter 0','Counter 5','Counter 4','Counter 3','Counter 2']);
    assert.match(first.rows[0][4],/8\.00$/);
    assert.doesNotMatch(first.rows[1][3],/-0\.00/);
    if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/first.png'});
    await page.focus('button.next[data-id="customeroutstandingreport"]');
    await page.keyboard.press('Enter');
    await page.waitForFunction(()=>document.querySelectorAll('#view_customeroutstandingreport tbody tr').length===1,{timeout:7000});
    const second=await read();
    assert.deepEqual(second.rows.map(row=>row[1]),['Counter 1']);
    assert.equal(second.due,first.due);
    assert.equal(second.pending,first.pending);
    if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/second.png'});
    if(process.argv.includes('--customer-direct')){
      const link='#view_customeroutstandingreport tbody a';
      console.log('STATE link',await page.evaluate(s=>document.querySelector(s)?.getAttribute('href'),link));
      await page.focus(link);
      await page.keyboard.press('Enter');
      await wait('#infobar-settings-sidebar-customer-details.sidebarview #history-customer-name');
      assert.equal(await page.$eval('#history-customer-name',e=>e.textContent.trim()),'Counter 1');
      await page.screenshot({path:process.env.BOARD+'/buyer.png'});
      await page.goBack();
      await page.waitForFunction(sel=>location.hash==='#/customerreport' && document.querySelector(sel)===document.activeElement,{timeout:6000},link);
      console.log('STATE back',await page.evaluate(()=>JSON.stringify([location.hash,document.activeElement.tagName,document.querySelector('#customer-outstanding-tab-line')?.className,document.querySelector('#view_customeroutstandingreport tbody')?.innerText.slice(0,45)])));
      await page.screenshot({path:process.env.BOARD+'/back.png'});
      assert.deepEqual(await read(),second);
      assert.deepEqual(await page.evaluate(()=>$('.customer_branch_value').val()),[String(branch._id)]);
      await page.keyboard.press('Enter');
      await wait('#infobar-settings-sidebar-customer-details.sidebarview #history-customer-name');
      await page.evaluate(()=>{
        const get=PosnicPro.get;
        PosnicPro.get=function(params,ok,fail){
          if(params.url!=='customers/customerOutstandingReportTable')return get.apply(this,arguments);
          PosnicPro.get=get;
          return get.call(this,params,result=>{window.releaseBuyer=()=>ok(result);},fail);
        };
      });
      await page.goBack();
      await page.waitForFunction(()=>!!window.releaseBuyer,{timeout:6000});
      await page.focus('.customer-report-toggle');
      await page.evaluate(()=>window.releaseBuyer());
      await wait(link);
      assert.equal(await page.evaluate(()=>document.activeElement.matches('.customer-report-toggle')),true);
      assert.deepEqual(await read(),second);
      console.log('PASS customer report return to page two, focused buyer and no focus theft on delayed reply');
      assert.deepEqual(await snapshot(),before);
      return;
    }
    if(west){
      const pick=async name=>{
        if(!await page.$('#customer-report-filters[open]'))await page.click('.customer-report-toggle');
        await wait('#customer-report-filters[open] .select2-selection');
        if(!await page.$('#customer-report-filters .select2-results__option'))await page.click('#customer-report-filters .select2-selection');
        await wait('#customer-report-filters .select2-results__option');
        const input='#customer-report-filters .select2-search__field';
        const visible=await page.evaluate(()=>{
          const panel=document.querySelector('#customer-report-filters').getBoundingClientRect();
          const list=document.querySelector('#customer-report-filters .select2-results').getBoundingClientRect();
          return list.bottom<=panel.bottom+1;
        });
        assert.ok(visible,'Branch menu fits inside the dialog');
        await page.focus(input);
        await page.keyboard.type(name);
        await page.waitForFunction(label=>document.querySelector('#customer-report-filters .select2-results__option--highlighted')?.textContent.trim()===label,{timeout:4000},name);
        await page.keyboard.press('Enter');
      };
      if(process.argv.includes('--customer-details')){
        const sales=db.collection('sales');
        const base={license:branch.license,branch_id:branch._id,sale_process:'Add',payment_status:'Paid',
          date:new Date(),createdAt:new Date(),customer_name:'Bakery buyer',customer_id:new ObjectId(),
          sales_total:80,items_return_total:0,currencyCode:'INR',currencyDigits:2};
        const market={...base,branch_id:west._id,customer_id:new ObjectId(),customer_name:'West buyer'};
        const sample=[base,{...market,sale_process:'PartialReturn',sales_total:100,items_return_total:20},
          {...market,sales_total:40},{...market,payment_status:'Cancelled',sales_total:600},
          {...market,training:true,sales_total:700},{...market,deleted:true,sales_total:800},
          {...market,license:new ObjectId(),sales_total:900},
          {...market,branch_id:new ObjectId(),branch:west._id,sales_total:500}];
        const exportDetails=process.argv.includes('--details-export');
        const scripts=process.argv.includes('--report-scripts');
        const visitors=scripts?['Visitor 1','ليلى حسن','மீனா குமார்','陳小明','متجر AB-005']:['Visitor 1','Visitor 2','Visitor 3','Visitor 4','Visitor 5'];
        if(exportDetails){
          for(let n=1;n<=5;n++)sample.push({...base,customer_id:new ObjectId(),customer_name:visitors[n-1],sales_total:n});
        }
        await sales.insertMany(sample.map((sale,i)=>({...sale,bill_no:'DETAIL-'+i,sales_id:new ObjectId()})));
        const saved=()=>sales.find().sort({_id:1}).toArray();
        const original=await saved();
        const readDetails=async action=>{
          const [reply]=await Promise.all([
            page.waitForResponse(r=>new URL(r.url()).pathname==='/sales/customerSalesReportTable',{timeout:9000}),
            action()
          ]);
          const result=await reply.json();
          console.log('STATE details',reply.status(),JSON.stringify(result.data?.list?.map(row=>[row.customer_name,row.sales_payment,row.refund_payment,row.sales_count])));
          assert.equal(reply.status(),200);
          return result.data.list;
        };
        const local=await readDetails(()=>page.click('#customer-tab-line'));
        if(exportDetails){
          assert.equal(local.length,5);
          const fs=require('node:fs'),path=require('node:path');
          const client=await page.createCDPSession();
          const target=process.env.BOARD;
          assert.ok(target);
          const downloads=[];
          client.on('Browser.downloadWillBegin',e=>downloads.push(e.suggestedFilename));
          await client.send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:path.resolve(target),eventsEnabled:true});
          const click=kind=>page.click('#customerreport_new .report-export-options button:nth-child('+({pdf:1,csv:2,xls:3,email:4}[kind])+')');
          await wait('#view_customerreport tbody tr');
          if(scripts){
            const names=await page.evaluate(()=>Array.from(document.querySelectorAll('#view_customerreport tbody tr'),row=>row.cells[1].textContent.trim()));
            assert.deepEqual(names,['Bakery buyer',...visitors.slice(1).reverse()]);
            await page.screenshot({path:path.join(target,'names.png')});
          }
          await readDetails(()=>page.click('button.next[data-id="customerreport"]'));
          const atSecond=()=>page.waitForFunction(()=>$('#view_customerreport').data('current_page')===2 &&
            $('#view_customerreport tbody tr').length===1 && $('#view_customerreport tbody').text().includes('Visitor 1'),{timeout:7000});
          await atSecond();
          await page.evaluate(()=>{
            const get=PosnicPro.get;
            PosnicPro.get=function(params,ok,fail){
              if(params.url!=='sales/customerSalesReportTable')return get.apply(this,arguments);
              PosnicPro.get=get;
              return get.call(this,params,result=>{window.releaseDetails=()=>ok(result);},fail);
            };
          });
          await click('csv');
          await page.waitForFunction(()=>!!window.releaseDetails,{timeout:8000});
          await readDetails(()=>pick('West Market'));
          await page.waitForFunction(()=>$('#view_customerreport tbody').text().includes('West buyer'),{timeout:6000});
          await page.evaluate(()=>window.releaseDetails());
          await new Promise(done=>setTimeout(done,1200));
          const current=await page.evaluate(()=>[$('#view_customerreport').data('current_page'),$('#view_customerreport tbody tr').length]);
          console.log('STATE stale export',downloads.length,current);
          assert.equal(downloads.length,0);
          assert.deepEqual(current,[1,5]);
          await page.click('#customer-report-filters footer button.btn-primary');
          await readDetails(()=>page.click('button.next[data-id="customerreport"]'));
          await page.waitForFunction(()=>$('#view_customerreport tbody tr').length===2);
          // Keep the server count intact but interrupt the last row on its way to
          // the exporter. An incomplete result must never be presented as complete.
          await page.evaluate(()=>{
            const get=PosnicPro.get,alert=PosnicPro.alert;
            PosnicPro.get=function(params,ok,fail){
              if(params.url!=='sales/customerSalesReportTable')return get.apply(this,arguments);
              PosnicPro.get=get;
              return get.call(this,params,result=>{
                result.data.list.pop();
                PosnicPro.alert=(level,message)=>{
                  PosnicPro.alert=alert;
                  window.exportError={level,message};
                };
                ok(result);
              },fail);
            };
          });
          await click('csv');
          await page.waitForFunction(()=>!!window.exportError,{timeout:6000});
          assert.equal(await page.evaluate(()=>window.exportError.level),'error');
          assert.equal(await page.evaluate(()=>$('#customerreport_new .report-export-options button:enabled').length),4);
          assert.equal(downloads.length,0);
          console.log('PASS incomplete result refused and retry available');
          for(const kind of ['csv','xls','pdf']){
            const file=path.join(target,'customer-report.'+kind);
            assert.ok(!fs.existsSync(file));
            await click(kind);
            for(let n=0;n<150&&!fs.existsSync(file);n++)await new Promise(done=>setTimeout(done,100));
            const data=fs.readFileSync(file,'utf8');
            if(kind==='pdf'){
              assert.ok(data.startsWith('%PDF'));
              if(scripts){
                for(const name of visitors.slice(1)){
                  const hex=Buffer.from(name,'utf16le').swap16().toString('hex');
                  assert.ok(data.includes('/ActualText <FEFF'+hex+'>'),name);
                }
                assert.ok(data.includes('/Subtype /Image'));
              }
            }
            else{
              for(const name of ['West buyer','Bakery buyer',...visitors]){
                assert.equal(data.split(name).length,2);
              }
              for(const label of ['Test Bakery','West Market','INR 140.00','INR 60.00','INR -20.00'])assert.ok(data.includes(label),label);
            }
            assert.deepEqual(await page.evaluate(()=>[$('#view_customerreport').data('current_page'),$('#view_customerreport tbody tr').length]),[2,2]);
            console.log('STATE details file',kind,fs.statSync(file).size);
          }
          await page.evaluate(()=>{ $(document).one('shown.bs.modal','#report_email_modal',()=>{window.detailsEmailOpened=true;}); });
          await click('email');
          await page.waitForFunction(()=>window.detailsEmailOpened,{timeout:10000});
          const attachment=await page.evaluate(()=>new Promise(resolve=>{
            PosnicPro.reportExport._emailJob.builder(doc=>resolve(doc.output('arraybuffer').byteLength));
          }));
          if(scripts){
            const stress=await page.evaluate(names=>{
              const meta=PosnicPro.reportExport._emailJob.meta;
              const source=meta.customerSections[0];
              const rows=[source.rows[0]];
              for(let n=1;n<=120;n++){
                rows.push({head:false,cells:[String(n),names[n%names.length]+' ID'+String(n).padStart(3,'0'),
                  '', '1','INR 0.00','INR 12.50','INR 12.50']});
              }
              return new Promise(resolve=>PosnicPro.reportExport._withPdf('#customerreport_new',{
                ...meta,shop:'فرع المدينة · 台北',title:'வாடிக்கையாளர் விவரங்கள்',
                customerSections:[{...source,rows}]
              },doc=>resolve({pages:doc.internal.getNumberOfPages(),bytes:doc.output('datauristring').split(',')[1]})));
            },visitors.slice(1));
            assert.ok(stress.pages>=3);
            const buffer=Buffer.from(stress.bytes,'base64');
            fs.writeFileSync(path.join(target,'long-report.pdf'),buffer,{flag:'wx'});
            console.log('STATE multilingual renderer stress',stress.pages,buffer.length);
          }
          assert.ok(attachment>1000);
          await page.keyboard.press('Escape');
          await page.waitForFunction(()=>!document.querySelector('.modal-backdrop,#report_email_modal.show'),{timeout:7000});
          console.log('STATE details attachment built without sending',attachment);
          assert.deepEqual(await saved(),original);
          assert.deepEqual(await snapshot(),before);
          console.log('PASS Details exports, unchanged pagination, stale download cancelled and no ledger writes');
          return;
        }
        assert.deepEqual(local.map(row=>row.customer_name),['Bakery buyer']);
        await wait('#view_customerreport tbody tr');
        const both=await readDetails(()=>pick('West Market'));
        const westOnly=await readDetails(()=>page.click('#customer-report-filters .select2-selection__choice[title="Test Bakery"] .select2-selection__choice__remove'));
        assert.deepEqual(both.map(row=>row.customer_name),['West buyer','Bakery buyer']);
        assert.deepEqual(westOnly.map(row=>[row.customer_name,row.sales_payment,row.refund_payment,row.sales_count]),[['West buyer',140,20,2]]);
        await page.click('#customer-report-filters footer button.btn-primary');
        await page.waitForFunction(()=>$('#view_customerreport tbody tr').length===1 && $('#view_customerreport tbody').text().includes('West buyer'));
        const values=await page.evaluate(()=>Array.from(document.querySelector('#view_customerreport tbody tr').cells,c=>c.textContent.trim()));
        assert.match(values[5],/60\.00$/);
        assert.match(values[6],/140\.00$/);
        if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/details.png'});
        assert.deepEqual(await saved(),original);
        assert.deepEqual(await snapshot(),before);
        const conflict={...market,sales_id:new ObjectId(),bill_no:'DETAIL-OTHER-UNIT',currencyCode:'USD',sales_total:5};
        await sales.insertOne(conflict);
        const [mismatch]=await Promise.all([
          page.waitForResponse(r=>new URL(r.url()).pathname==='/sales/customerSalesReportTable',{timeout:8000}),
          page.evaluate(()=>PosnicPro.customerreport.customerreportTable())
        ]);
        assert.equal(mismatch.status(),409);
        await page.waitForFunction(()=>!document.querySelector('.details-spinner'),{timeout:6000});
        assert.equal(await page.evaluate(()=>$('#view_customerreport tbody tr').length),0);
        assert.equal(await page.evaluate(()=>$('#customerreport_new .report-export-options button:disabled').length),4);
        console.log('PASS mismatched historical sale currency refused without stale rows or exports');
        console.log('PASS Customer Details outlet selection, posted sales, partial returns, averages and unchanged records');
        return;
      }
      if(process.argv.includes('--outstanding-scale')){
        const panel='#customer-report-filters';
        const input=panel+' .select2-search__field';
        const list=panel+' .select2-results__option';
        const options=()=>page.evaluate(selector=>Array.from(document.querySelectorAll(selector),el=>el.textContent.trim()),list);
        const capture=async name=>{if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/'+name+'.png'});};
        await page.click('.customer-report-toggle');
        await wait(panel+'[open] .select2-selection');
        await page.click(panel+' .select2-selection');
        await wait(list);
        const choices=await options();
        console.log('STATE branches',choices.length,choices.slice(0,3));
        await capture('browse');
        await page.focus(input);
        await page.keyboard.type('aRCaDe 1');
        await page.waitForFunction(s=>document.querySelectorAll(s).length===1,{timeout:4500},list);
        assert.deepEqual(await options(),['North Arcade 10']);
        await page.keyboard.press('Escape');
        assert.deepEqual(await read(),second);
        assert.equal(requests.length,2);
        assert.equal(choices.length,12);
        const others=()=>page.evaluate(()=>Array.from(document.querySelectorAll('select.load-branch'),el=>$(el).val()));
        const beforeOthers=await others();
        const openMenu=async()=>{
          if(!await page.$(panel+'[open]'))await page.click('.customer-report-toggle');
          if(!await page.$(list))await page.click(panel+' .select2-selection');
          await wait(list);
          await page.focus(input);
        };
        await openMenu();
        await page.keyboard.type('aRcAdE');
        await page.waitForFunction(s=>document.querySelectorAll(s).length===10,{timeout:5000},list);
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('ArrowUp');
        await page.keyboard.type(' 1');
        await page.waitForFunction(s=>document.querySelectorAll(s).length===1,{timeout:5000},list);
        await page.keyboard.press('Enter');
        const due=amount=>page.waitForFunction(a=>$('.customer_outstanding_overalldue').first().text()===a,{timeout:7500},amount);
        await due('-32.00');
        await page.click(panel+' [data-outlets="all"]');
        await due('-41.00');
        await capture('all');
        assert.equal(await page.$eval('#customer_branch_value',el=>el.selectedOptions.length),12);
        assert.match(await page.$eval(panel+' .customer-outlet-count',el=>el.textContent),/12 \/ 12$/);
        await page.setViewport({width:1024,height:768});
        await page.waitForFunction(()=>innerWidth===1024);
        await page.click(panel+' footer button.btn-primary');
        await page.waitForSelector(panel,{hidden:true,timeout:5000});
        await capture('small');
        const bounds=await page.evaluate(()=>{
          const el=document.querySelector('#view_customeroutstandingreport').parentElement;
          return [el.clientWidth,el.scrollWidth,$('#customerreport_daterange:visible').length,$('#customerreport_new .lf-applied').text().trim()];
        });
        console.log('STATE bounds',bounds);
        assert.equal(bounds[0],bounds[1]);
        assert.equal(bounds[2],0);
        assert.match(bounds[3],/12/);
        assert.doesNotMatch(bounds[3],/Today/);
        await page.click('.customer-report-toggle');
        await wait(panel+'[open] .select2-selection');
        assert.ok(await page.$eval(panel,el=>el.scrollWidth<=el.clientWidth+1));
        await page.click(panel+' [data-outlets="clear"]');
        await due('—');
        assert.deepEqual((await read()).rows,[]);
        await openMenu();
        const items=await page.$$(list);
        await items[(await options()).indexOf('West Market')].click();
        await due('-9.00');
        assert.deepEqual((await read()).rows.map(row=>row[1]),['West buyer']);
        assert.deepEqual(await others(),beforeOthers);
        assert.equal(await page.evaluate(()=>PosnicPro.local.get('branch_id_set')),String(branch._id));
        assert.deepEqual(await snapshot(),before);
        assert.equal(requests.length,5);
        console.log('PASS 12 outlets, browse, partial search, Escape, arrows, Enter, all, clear, mouse, other reports unchanged');
        return;
      }
      if(process.argv.includes('--outstanding-export')){
        const fs=require('node:fs'),path=require('node:path');
        const target=process.env.BOARD;
        assert.ok(target);
        const client=await page.createCDPSession();
        const downloads=[];
        client.on('Browser.downloadWillBegin',e=>downloads.push(e.suggestedFilename));
        await client.send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:path.resolve(target),eventsEnabled:true});
        const clickExport=kind=>page.click('#customerreport_new .report-export-options button:nth-child('+({pdf:1,csv:2,xls:3,email:4}[kind])+')');
        for(const kind of ['csv','xls','pdf']){
          const file=path.join(target,'customer-report.'+kind);
          assert.ok(!fs.existsSync(file));
          await clickExport(kind);
          for(let i=0;i<100&&!fs.existsSync(file);i++)await new Promise(resolve=>setTimeout(resolve,100));
          const data=fs.readFileSync(file,'utf8');
          if(kind==='pdf')assert.ok(data.startsWith('%PDF'));
          else {
            for(let i=0;i<6;i++)assert.equal(data.split('Counter '+i).length,2);
            assert.doesNotMatch(data,/West buyer|Paid|Counter [67]|12:00 AM/);
            assert.match(data,/Outstanding Customers/);
            assert.match(data,/Test Bakery/);
            assert.equal(data.split('INR -21.00').length,3);
          }
          console.log('STATE downloaded',kind,fs.statSync(file).size);
          await page.waitForFunction(()=>$('#view_customeroutstandingreport').data('current_page')===2 &&
            $('#view_customeroutstandingreport tbody tr').length===1 && !$('.outstanding-spinner').length,{timeout:6000});
          assert.deepEqual(await read(),second);
        }
        await page.evaluate(()=>{ $(document).one('shown.bs.modal','#report_email_modal',()=>{window.emailOpened=true;}); });
        await clickExport('email');
        await page.waitForFunction(()=>window.emailOpened,{timeout:10000});
        const preview=await page.evaluate(()=>new Promise(resolve=>{
          PosnicPro.reportExport._emailJob.builder(doc=>resolve(doc.output('arraybuffer').byteLength));
        }));
        assert.ok(preview>1000);
        await page.keyboard.press('Escape');
        await page.waitForFunction(()=>!document.querySelector('.modal-backdrop,#report_email_modal.show') && !document.body.classList.contains('modal-open'),{timeout:7000});
        console.log('STATE email attachment built without sending',preview);
        await page.evaluate(()=>{
          const get=PosnicPro.get;
          PosnicPro.get=function(params,ok,fail){
            if(params.url!=='customers/customerOutstandingReportTable')return get.apply(this,arguments);
            PosnicPro.get=get;
            return get.call(this,params,result=>{window.releaseExport=()=>ok(result);},fail);
          };
        });
        await clickExport('csv');
        await page.waitForFunction(()=>!!window.releaseExport,{timeout:5000});
        await pick('West Market');
        await page.waitForFunction(()=>$('.customer_outstanding_overalldue').first().text()==='-30.00',{timeout:6000});
        await page.evaluate(()=>window.releaseExport());
        await new Promise(resolve=>setTimeout(resolve,1200));
        const files=downloads.filter(name=>name.endsWith('.csv'));
        const state=await page.evaluate(()=>[$('#view_customeroutstandingreport').data('current_page'),$('#view_customeroutstandingreport tbody tr').length]);
        console.log('STATE interrupted',files.length,state);
        assert.equal(files.length,1);
        assert.deepEqual(state,[1,5]);
        assert.deepEqual(await snapshot(),before);
        console.log('PASS interrupted export and original page restoration');
        return;
      }
      await page.evaluate(()=>{
        const get=PosnicPro.get;
        PosnicPro.get=function(params,ok,fail){
          if(params.url!=='customers/customerOutstandingReportTable')return get.apply(this,arguments);
          PosnicPro.get=get;
          return get.call(this,params,result=>{window.bothDue=result.data.totals.due; window.releaseBoth=()=>ok(result);},fail);
        };
      });
      await pick('West Market');
      await page.waitForFunction(()=>!!window.releaseBoth,{timeout:9000});
      console.log('STATE first',await page.evaluate(()=>[$('#customer_branch_value').val().length,window.bothDue]));
      assert.equal(await page.evaluate(()=>window.bothDue),30);
      await page.click('#customer-report-filters .select2-selection__choice[title="Test Bakery"] .select2-selection__choice__remove');
      await page.waitForFunction(()=>$('.customer_outstanding_overalldue').first().text()==='-9.00',{timeout:9000});
      const latest=await read();
      assert.deepEqual(latest.rows.map(row=>row[1]),['West buyer']);
      await page.evaluate(()=>window.releaseBoth());
      console.log('STATE latest and after late reply',latest.due,(await read()).due);
      assert.deepEqual(await read(),latest);
      assert.equal(await page.evaluate(()=>PosnicPro.local.get('branch_id_set')),String(branch._id));
      assert.equal(await page.evaluate(()=>$('#customerreport_new .report-export-options button:enabled').length),4);
      if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/west.png'});

      // A subsequent outlet configuration change must never combine EUR with INR.
      await db.collection('branches').updateOne({_id:west._id},{$set:{currency:'€',currency_code:'EUR'}});
      const [rejected]=await Promise.all([
        page.waitForResponse(r=>new URL(r.url()).pathname==='/customers/customerOutstandingReportTable',{timeout:16000}),
        pick('Test Bakery')
      ]);
      assert.equal(rejected.status(),409);
      assert.equal((await rejected.json()).code,'outlet_currency');
      await page.waitForFunction(()=>!document.querySelector('.outstanding-spinner'),{timeout:5000});
      assert.deepEqual(await read(),{due:'—',pending:'—',rows:[]});
      assert.equal(await page.evaluate(()=>$('#customerreport_new .report-export-options button:disabled').length),4);
      console.log('PASS mixed currency refused, no stale rows, balance or export');
    }
    assert.deepEqual(await snapshot(),before);
    console.log('PASS outstanding tab focus, one read, six customers, both totals 21 on both pages, unchanged ledger');
  } finally {
    page.off('request',record);
  }
};
