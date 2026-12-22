/* global Node, axe, document, innerWidth, location, window */
'use strict';
const fs = require('node:fs');
const assert = require('node:assert/strict');
module.exports = async function verifyRecheck({ db, scope, branchItems, green, branch, url, token, folder }) {
  fs.mkdirSync(folder, { recursive: true });
  const browser = await require('puppeteer').launch({
    headless: true,
    pipe: true,
    executablePath: process.env.ASSIST_BROWSER_BIN,
  });
  try {
    const shots = [];
    for (const [width, height] of [
      [320, 568],
      [390, 844],
      [768, 1024],
      [1440, 900],
    ]) {
      if (process.env.ASSIST_PAYMENT_WIDTH && width !== Number(process.env.ASSIST_PAYMENT_WIDTH)) continue;
      const page = await browser.newPage();
      page.setDefaultTimeout(12000);
      await branchItems.updateOne({ _id: green._id }, { $unset: { items_expiry_date: '' } });
      const errors = await require('./responsive-checkout.cjs').openTill(
        page,
        url,
        { width, height, isMobile: width < 1024, hasTouch: width < 1024 },
        {
          headers: {
            authorization: 'Bearer ' + token,
            'x-branch-id': String(branch),
            'content-type': 'application/json',
          },
        },
      );
      const results = [];
      page.on('response', (r) => {
        if (r.url().includes('/confirm')) results.push(r.status());
      });
      const send = async (q) => {
        await page.type('textarea[aria-label="Message AI Assist"]', q);
        await page.keyboard.press('Enter');
      };
      const capture = async (stage, want) => {
        await page.waitForFunction((w) => document.body.innerText.includes(w), {}, want);

        await new Promise((r) => setTimeout(r, 240));
        const data = await page.evaluate(async () => {
          const root = document.querySelector('#ai-assist-chat');
          const audit = await axe.run(root, {
            runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] },
          });
          return {
            receipts: [...root.querySelectorAll('.assist-sale-review .assist-sale-saved')].map(status=>{
              const receipt=status.closest('.assist-sale-review');
              const feed=status.closest('.assist-feed');
              const area=feed.getBoundingClientRect();
              const visible=node=>{
                const r=node.getBoundingClientRect();
                return r.width>0 && r.height>0 && r.top>=area.top-1 && r.bottom<=area.bottom+1 &&
                  r.left>=area.left-1 && r.right<=area.right+1;
              };
              const buttons=[...receipt.querySelectorAll('.assist-record-actions a,.assist-record-actions button')];
              return {
                latest:[...feed.querySelectorAll('.assist-user')].every(node=>!!(node.compareDocumentPosition(receipt)&Node.DOCUMENT_POSITION_FOLLOWING)),
                stale:!!receipt.querySelector('.assist-price-update'),
                focused:document.activeElement===status,
                visible:visible(status),
                controls:buttons.map(node=>({label:node.innerText,visible:visible(node),height:node.getBoundingClientRect().height}))
              };
            }),
            panelScroll: root.scrollTop,
            text: root.innerText,
            actions: [...root.querySelectorAll('.assist-cash-choices button')]
              .filter((b) => b.getClientRects().length)
              .map((b) => {
                const bounds = b.getBoundingClientRect();
                const region = b.closest('.assist-feed').getBoundingClientRect();
                return {
                  label: b.innerText,
                  visible: bounds.top >= region.top && bounds.bottom <= region.bottom,
                  focused: document.activeElement === b,
                  enabled: !b.disabled,
                };
              }),
            overflow: document.documentElement.scrollWidth - innerWidth,
            checks: audit.passes.length,
            violations: audit.violations.map((v) => [v.id, v.nodes.map((n) => n.target)]),
          };
        });
        if (['held', 'rejected', 'resumed'].includes(stage)) {
          assert.deepEqual(
            data.actions.map((a) => a.label),
            ['Recheck items', 'Cancel'],
          );
          assert.ok(data.actions.every((a) => a.enabled && a.visible));
          assert.equal(data.actions[0].focused, true);
        }
        data.saleCount = await db.collection('sales').countDocuments(scope);
        data.stock = (await branchItems.findOne({ _id: green._id })).available_quantity;
        const saved=['receipt','verification','offline','restored','archived'].includes(stage);
        assert.equal(data.saleCount, saved?1:0);
        assert.equal(Number(data.stock), saved?1.5:Number(green.available_quantity));
        await page.screenshot({ path: folder + '/PausedSale-' + width + '-' + stage + '.png' });
        shots.push({ width, height, stage, errors: [...errors], results: [...results], ...data });
      };
      if (process.env.ASSIST_RESERVATION_UI) {
        const repo = require('../../src/repositories/item.repository').prototype;
        const deduct = repo.deductStockIfAvailable;
        const lime = await branchItems.findOne({ ...scope, name: 'Lime Soda' });
        const mode = width === 320 || width === 768 ? 'exception' : 'depleted';
        await branchItems.updateOne({_id:lime._id},{$set:{available_quantity:3}});
        await send('Sell 1 Green Soda and 1 Lime Soda for cash');
        const payment = '.assist-cash-choices [data-pending-change]';
        await page.waitForSelector(payment, { visible: true });
        await capture('before', '102.00');
        let reserved, attempts=0, writes=0;
        const prototype=Object.getPrototypeOf(branchItems);
        const update=prototype.updateOne;
        const failure=mode==='exception'?'deduct':width===390?'before':'after';
        try {
          prototype.updateOne=async function(filter,change,...args){
            if(this.collectionName!=='items'||!green._id.equals(filter._id)||!change[0]?.$set?.stock_release_id)
              return update.call(this,filter,change,...args);
            attempts++;
            if(failure==='before'&&attempts===1)throw new Error('Interrupted before restoration');
            const result=await update.call(this,filter,change,...args);
            writes+=result.modifiedCount;
            if(failure==='after'&&attempts===1)throw new Error('Lost restoration acknowledgement');
            return result;
          };
          repo.deductStockIfAvailable=async function(id,qty){
            if(String(id)===String(lime._id)){
              reserved=(await branchItems.findOne({_id:green._id})).available_quantity;
              if(mode==='exception')throw new Error('Simulated reservation interruption');
              await branchItems.updateOne({_id:lime._id},{$set:{available_quantity:0}});
            }
            return deduct.call(this,id,qty);
          };
          await page.click(payment);
          await capture(mode,mode==='exception'?'Stock verification required':'Checkout paused');
        } finally {
          repo.deductStockIfAvailable=deduct;
          prototype.updateOne=update;
        }
        assert.equal(reserved,1.5);
        assert.equal(writes,1);
        assert.equal(attempts,failure==='before'?2:1);
        shots.at(-1).restoration={failure,attempts,writes};
        assert.deepEqual(results,[mode==='exception'?503:400]);
        assert.equal(await page.$$eval(payment,els=>els.some(el=>el.getClientRects().length)),false);
        const last=shots.at(-1);
        last.reserved=reserved;
        last.lime=(await branchItems.findOne({_id:lime._id})).available_quantity;
        assert.equal(last.lime,mode==='exception'?3:0);
        last.movements=await db.collection('stocklogs').countDocuments({view_item_id:{$in:[green._id,lime._id]}});
        assert.equal(last.movements,0);
        if(mode==='exception'){
          last.links=await page.$$eval('.assist-price-update a',els=>els.map(el=>el.hash));
          assert.deepEqual(last.links,['#/items','#/sales']);
        }else{
          assert.match(last.text,/Stock changed for Lime Soda/);
          await page.click('.assist-cash-choices [data-cancel-sale]');
          await capture('cancelled','Checkout cancelled');
        }
        await page.close();
        continue;
      }
      if (process.env.ASSIST_CART_CHOICE) {
        const lime = await branchItems.findOne({ ...scope, name: 'Lime Soda' });
        await send('Sell 1 Green Soda and 1 Lime Soda for cash');
        const payment = '.assist-cash-choices [data-pending-change]';
        await page.waitForSelector(payment, { visible: true });
        const cashField = '.assist-cash-tender input';
        const clearCash = async () => {
          await page.focus(cashField);
          await page.keyboard.down('Control');
          await page.keyboard.press('a');
          await page.keyboard.up('Control');
          await page.keyboard.press('Backspace');
        };
        const checkingTender = process.env.ASSIST_CASH_REVISION === '1';
        if (checkingTender) {
          await page.type(cashField,'120');
          if (width === 390) await clearCash();
        }
        await capture('original', '102.00');
        await send(process.env.ASSIST_COUNT_PHRASES ? 'Actually make it three instead' : 'add one more');
        const option = '.assist-quantity-choice button[data-line]';
        await page.waitForSelector(option, { visible: true });
        await capture('choose', 'Lime Soda');
        assert.equal(await page.$$eval(option, els => els.length), 2);
        if(process.env.ASSIST_COUNT_PHRASES)
          assert.deepEqual(await page.$$eval(option+' b',els=>els.map(el=>el.innerText)),['1 → 3','1 → 3']);
        assert.equal(await page.$eval(payment, el => el.getClientRects().length), 0);
        await page.click('.assist-quantity-choice [data-back]');
        await page.waitForSelector(payment, { visible: true });
        await capture('unchanged', '102.00');
        await send(process.env.ASSIST_COUNT_PHRASES ? 'One more please' : 'increase quantity by one');
        await page.waitForSelector(option, { visible: true });
        await page.keyboard.press('Tab');
        await page.keyboard.press('Enter');
        await page.waitForFunction(() => document.querySelector('.assist-draft-total')?.innerText.includes('154.00'));
        assert.deepEqual(await page.$$eval('.assist-cart-stepper input', els => els.map(el => el.value)), ['1','2']);
        await capture('draft', '154.00');
        await page.click('.assist-cart-editor .assist-record-actions button');
        await page.waitForSelector('.assist-cart-editor', { hidden: true });
        if (checkingTender) {
          assert.equal(await page.$eval(cashField, el => el.value), width === 390 ? '' : '120');
          assert.equal(await page.$eval(cashField, el => el.getAttribute('aria-invalid')), 'true');
          assert.equal(await page.$eval(payment, el => el.disabled), true);
          await page.$eval(payment, el => el.click());
          await page.focus(cashField);
          await capture('shortfall', width === 390 ? 'Enter the amount received' : '34.00');
          assert.deepEqual(results, []);
          if (width === 768) {
            await send('apply 25% discount');
            await capture('discount', 'Change due · INR 4.50');
            assert.equal(await page.$eval(cashField, el => el.value), '120');
            assert.equal(await page.$eval(payment, el => el.disabled), false);
            await send('apply 0% discount');
            await capture('undiscounted', 'Balance due · INR 34.00');
            assert.equal(await page.$eval(payment, el => el.disabled), true);
            assert.deepEqual(results, []);
          }
          await clearCash();
        }
        await capture('review', '154.00');
        assert.match(shots.at(-1).text, /Green Soda\s+1\s+INR 50\.00/);
        assert.match(shots.at(-1).text, /Lime Soda\s+2\s+INR 52\.00/);
        assert.match(shots.at(-1).text, /Total\s+INR 154\.00/);
        if (width === Number(process.env.ASSIST_PAYMENT_WIDTH || 1440)) {
          const proof = async () => ({
            sales: await db.collection('sales').find(scope, {projection:{sales_id:1,sales_total:1,cash_received:1,change_due:1,payment_status:1,multi_payment:1,'items.item_quantity':1,'items.item_price':1}}).toArray(),
            stock: await branchItems.find({_id:{$in:[green._id,lime._id]}},{projection:{name:1,available_quantity:1}}).sort({name:1}).toArray(),
            logs: await db.collection('stocklogs').find({view_item_id:{$in:[green._id,lime._id]}},{projection:{view_item_id:1,opening_balance:1,closing_balance:1,count:1}}).sort({_id:1}).toArray()
          });
          const before=await proof();
          assert.deepEqual(before.stock.map(i=>Number(i.available_quantity)),[2.5,3]);
          await page.type('.assist-cash-tender input','200');
          await page.waitForFunction(()=>document.querySelector('.assist-cash-tender output').innerText.includes('46.00'));
          await capture('payment','46.00');
          const proto=Object.getPrototypeOf(db.collection('sales')), insert=proto.insertOne;
          const deductionLoss=process.env.ASSIST_DEDUCTION_LOSS==='1';
          const deduct=proto.findOneAndUpdate;
          if(deductionLoss){
            const release=proto.updateOne;
            let releases=0;
            try{
              proto.insertOne=async function(doc,...args){
                if(this.collectionName==='sales') throw Object.assign(new Error('Rejected bill'),{name:'MongoServerError',code:121});
                return insert.call(this,doc,...args);
              };
              proto.updateOne=async function(filter,change,...args){
                const result=await release.call(this,filter,change,...args);
                if(this.collectionName==='items'&&change[0]?.$set?.stock_release_id&&++releases===1)
                  throw new Error('Lost release acknowledgement');
                return result;
              };
              await page.click(payment);
              await capture('refused','Review checkout');
            } finally {proto.insertOne=insert;proto.updateOne=release;}
            assert.equal(releases,2);
            // The first reservation converts legacy text quantities to numbers.
            const released=await proof();
            assert.equal(before.stock[0].available_quantity,'2.5');
            assert.deepEqual(released,{...before,stock:[{...before.stock[0],available_quantity:2.5},before.stock[1]]});
            shots.at(-1).rollback={before,released,releases};
            assert.deepEqual(results,[400]);
            await page.click('[data-recheck-items]');
            await page.waitForSelector(payment,{visible:true});
            await capture('review-again','154.00');
            assert.deepEqual(await proof(),released);
            const tender='.assist-cash-tender input';
            assert.equal(await page.$eval(tender,input=>input.value),'200');
            await page.waitForFunction(()=>document.querySelector('.assist-cash-tender output').innerText.includes('46.00'));
          }
          // Preserve the 12 s acceptance limit, but drain the write before
          // closing the browser and database so a slow sale can be inspected.
          const started=performance.now();
          const response=page.waitForResponse(r=>r.url().endsWith('/confirm') && r.request().method()==='POST',
            {timeout:60000}).then(result=>({result,elapsed:performance.now()-started}));
          let submitted,confirmationMs,lost=0;
          const outage=process.env.ASSIST_MOVEMENT_LOSS==='1';
          try {
            if(deductionLoss) proto.findOneAndUpdate=async function(filter,...args){
              const result=await deduct.call(this,filter,...args);
              if(this.collectionName==='items'&&String(filter._id)===String(green._id)){
                lost++;
                throw new Error('Lost deduction acknowledgement');
              }
              return result;
            };
            if(outage) proto.insertOne=async function(doc,...args){
              if(this.collectionName==='stocklogs' && String(doc.view_item_id)===String(green._id)){
                lost++;
                throw new Error('Movement unavailable');
              }
              return insert.call(this,doc,...args);
            };
            if(process.env.ASSIST_INSERT_LOSS==='1') proto.insertOne=async function(doc,...args){
              const result=await insert.call(this,doc,...args);
              if(this.collectionName==='sales' && doc.billing_transaction_id?.startsWith('assist-cash-')){
                lost++;
                throw new Error('Lost checkout acknowledgement');
              }
              return result;
            };
            await page.click(payment);
            ({result:submitted,elapsed:confirmationMs}=await response);
          } finally { proto.insertOne=insert;proto.findOneAndUpdate=deduct; }
          if(deductionLoss || process.env.ASSIST_INSERT_LOSS==='1') assert.equal(lost,1);
          assert.equal(submitted.status(),outage?503:200,(await submitted.json()).message);
          if (confirmationMs > 12000) {
            await submitted.buffer();
            const late=await proof();
            fs.writeFileSync(folder+'/LateConfirmation-'+width+'.json',
              JSON.stringify({confirmationMs,status:submitted.status(),before,late},null,2));
            assert.fail('Confirmation exceeded 12 seconds. See LateConfirmation-'+width+'.json for persisted records.');
          }
          if(!outage) await page.waitForSelector('.assist-sale-saved',{visible:true});
          const committed=await proof();
          assert.equal(committed.sales.length,1);
          const sale=committed.sales[0];
          assert.equal(sale.sales_total,50+2*52);
          assert.equal(sale.cash_received,200);
          assert.equal(sale.change_due,200-sale.sales_total);
          assert.deepEqual(committed.stock.map(i=>Number(i.available_quantity)),[1.5,1]);
          assert.equal(committed.logs.length,outage?1:2);
          if(outage) assert.equal(lost,2);
          for(const item of committed.stock){
            if(outage && String(item._id)===String(green._id)) continue;
            const movement=committed.logs.find(log=>String(log.view_item_id)===String(item._id));
            assert.equal(Number(movement.opening_balance),Number(before.stock.find(b=>b.name===item.name).available_quantity));
            assert.equal(Number(movement.closing_balance),Number(item.available_quantity));
          }
          const retry=await page.evaluate(async ({route,body,headers})=>{
            const r=await fetch(route,{method:'POST',body,headers});
            return {status:r.status,id:(await r.json()).data?.sales_id};
          },{route:submitted.url(),body:submitted.request().postData(),headers:{authorization:'Bearer '+token,'x-branch-id':String(branch),'content-type':'application/json'}});
          if(outage) assert.equal(retry.status,409);
          else assert.deepEqual(retry,{status:200,id:String(sale._id)});
          const replay=await proof();
          assert.deepEqual(replay,committed);
          if(outage){
            await capture('verification','Bill '+sale.sales_id+' was saved.');
            assert.match(shots.at(-1).text,/Do not take another payment/);
            assert.doesNotMatch(shots.at(-1).text,/Cash sale recorded|Confirm cash received/);
          } else await capture('receipt','Cash sale recorded.');
          shots.at(-1).proof={before,committed,retry,replay,confirmationMs};
          if(outage){
            const repairButton='[data-restore-stock-log]';
            try {
              proto.insertOne=async function(doc,...args){
                if(this.collectionName==='stocklogs') throw new Error('Movement still unavailable');
                return insert.call(this,doc,...args);
              };
              await page.click(repairButton);
              await capture('offline','Retry stock history');
              assert.deepEqual(await proof(),committed);
              assert.equal(await page.$eval(repairButton,b=>document.activeElement===b && !b.disabled),true);
            } finally {proto.insertOne=insert;}
            await page.click(repairButton);
            await capture('restored','Stock history restored for '+sale.sales_id);
            assert.match(shots.at(-1).text,/Payment unchanged/);
            const restored=await proof();
            assert.deepEqual(restored.sales,committed.sales);
            assert.deepEqual(restored.stock,committed.stock);
            assert.equal(restored.logs.length,2);
            const recovered=restored.logs.find(x=>String(x.view_item_id)===String(green._id));
            assert.deepEqual([recovered.opening_balance,recovered.closing_balance,Number(recovered.count)],[2.5,1.5,-1]);
            assert.equal(await page.$(repairButton),null);
            shots.at(-1).proof={restored};
          }
          if(process.env.ASSIST_RECEIPT_KEYS==='1'){
            const status='.assist-completed .assist-sale-saved';
            const report={tabOrder:[]};
            const tab=async text=>{
              await page.keyboard.press('Tab');
              const label=await page.evaluate(()=>document.activeElement.innerText);
              assert.equal(label,text);
              report.tabOrder.push(label);
            };
            await tab('View');
            await tab('Download PDF');
            const client=await page.createCDPSession();
            await client.send('Page.setDownloadBehavior',{behavior:'allow',downloadPath:require('path').resolve(folder)});
            const response=page.waitForResponse(r=>r.url().includes('/api/sales/salesPdf?'));
            await page.keyboard.press('Enter');
            const pdf=await response;
            report.pdfStatus=pdf.status();
            assert.equal(report.pdfStatus,200);
            assert.equal(new URL(pdf.url()).searchParams.get('id'),String(sale._id));
            await page.waitForFunction(()=>document.querySelector('.assist-download-status')?.innerText.includes('started'));
            const file=require('path').join(folder,'receipt-'+sale.sales_id+'.pdf');
            for(let attempt=0;attempt<100 && !fs.existsSync(file);attempt++)
              await new Promise(resolve=>setTimeout(resolve,50));
            const bytes=fs.readFileSync(file);
            assert.equal(bytes.subarray(0,5).toString(),'%PDF-');
            assert.ok(bytes.subarray(-32).includes('%%EOF'));
            report.pdfBytes=bytes.length;
            report.sha256=require('crypto').createHash('sha256').update(bytes).digest('hex');
            await page.focus(status);
            await tab('View');
            await tab('Download PDF');
            await tab('Print');
            await page.keyboard.press('Enter');
            await page.waitForSelector('.assist-print-requested');
            report.printRequests=await page.evaluate(()=>window.receiptRequests);
            assert.deepEqual(report.printRequests,[{id:String(sale._id),kind:'sale',preserve:true}]);
            await page.focus(status);
            await tab('View');
            await page.keyboard.press('Enter');
            await page.waitForFunction(id=>location.hash==='#/sales/'+id,{},String(sale._id));
            report.route=await page.evaluate(()=>location.hash);
            assert.deepEqual(await proof(),outage?shots.at(-1).proof.restored:committed);
            shots.at(-1).keyboard=report;
            if(process.env.ASSIST_RECEIPT_ARCHIVE==='1'){
              await page.click('#ai-assist-launch');
              await page.waitForSelector('#ai-assist-chat [data-do="search"]',{visible:true});
              await page.click('#ai-assist-chat [data-do="search"]');
              const row='.assist-history [data-chat][aria-current="true"]';
              await page.waitForSelector(row,{visible:true});
              await page.click(row);
              await page.waitForSelector('#assist-drawer',{hidden:true});
              await page.waitForSelector('.assist-sale-review .assist-sale-saved',{visible:true});
              await capture('archived',sale.sales_id);
              assert.equal(await page.$$eval('.assist-sale-review .assist-sale-saved',els=>els.length),1);
              assert.equal(await page.$('.assist-cash-choices [data-pending-change]'),null);
              assert.match(shots.at(-1).text,/INR 46\.00/);
              assert.deepEqual(await proof(),outage?shots.at(-2).proof.restored:committed);
            }
          }
        } else {
          await page.click('.assist-cash-choices [data-cancel-sale]');
          await capture('cancel', 'Checkout cancelled');
          assert.deepEqual(results, []);
          assert.equal((await branchItems.findOne({_id:lime._id})).available_quantity, lime.available_quantity);
        }
        await page.close();
        continue;
      }
      await send('Recommend alternatives for 1 Blue Soda');
      await capture('suggestions', 'Lime Soda');
      await send('Sell 1 Green Soda for cash');
      await page.waitForSelector('.assist-sale-review');
      const pay = await page.evaluateHandle(() =>
        [...document.querySelectorAll('button')].find((b) => b.textContent === 'Review cash payment'),
      );
      if (pay.asElement()) await pay.click();
      await page.waitForSelector('.assist-cash-choices [data-pending-change]', { visible: true });
      await capture('review', 'Have you received');
      await branchItems.updateOne(
        { _id: green._id },
        { $set: { items_expiry_date: new Date('2020-01-01T00:00:00Z') } },
      );
      await page.click('.assist-cash-choices [data-pending-change]');
      await capture('held', 'expiry date');
      assert.deepEqual(results, [400]);
      assert.equal(await db.collection('sales').countDocuments(scope), 0);
      assert.equal(
        (await branchItems.findOne({ _id: green._id })).available_quantity,
        green.available_quantity,
      );
      const check = '[data-recheck-items]';
      const confirm = '.assist-cash-choices [data-pending-change]';
      await page.waitForSelector(check, { visible: true });
      assert.equal(await page.evaluate((sel) => document.activeElement.matches(sel), check), true);
      assert.equal(
        await page.$$eval(confirm, (els) => els.some((e) => e.getClientRects().length > 0)),
        false,
      );
      await send('Recommend alternatives for 1 Blue Soda');
      await page.waitForSelector('.assist-return-cart button', { visible: true });
      await capture('interrupted', 'Berry Soda');
      await page.click('.assist-return-cart button');
      await page.waitForSelector(check, { visible: true });
      await capture('resumed', 'Checkout paused');
      assert.equal(await page.$('.assist-cash-tender input:enabled'), null);
      assert.equal(await page.evaluate(() => document.body.innerText.includes('Have you received the cash?')), false);
      async function recheck() {
        const res = page.waitForResponse(
          (r) => r.url().includes('/cash-sales/preview') && r.request().method() === 'POST',
        );
        await page.keyboard.press('Enter');
        return (await res).status();
      }
      assert.equal(await recheck(), 400);
      await page.waitForFunction(
        (s) => document.activeElement.matches(s) && !document.activeElement.disabled,
        {},
        check,
      );
      await capture('rejected', 'Checkout paused');
      await branchItems.updateOne({ _id: green._id }, { $unset: { items_expiry_date: '' } });
      assert.equal(await recheck(), 200);
      await capture('refreshed', 'Items rechecked');
      await page.waitForSelector(confirm, { visible: true });
      assert.deepEqual(results, [400]);
      assert.equal(await db.collection('sales').countDocuments(scope), 0);
      const instruction = ['add one more', 'make it two', 'increase Green Soda by 1', 'change the quantity to 2'][shots.filter(s => s.stage === 'quantity').length];
      await send(instruction);
      const quantity = '.assist-cart-stepper input';
      await page.waitForSelector(quantity, { visible: true });
      assert.equal(await page.$eval(quantity, input => input.value), '2');
      await page.waitForFunction(() => document.querySelector('.assist-draft-total')?.innerText.includes('100.00'));
      await capture('quantity', '100.00');
      await page.click('.assist-cart-editor .assist-record-actions button');
      await page.waitForSelector('.assist-cart-editor', { hidden: true });
      await capture('revised', '100.00');
      const revised = shots.at(-1);
      revised.instruction = instruction;
      assert.equal(revised.panelScroll, 0);
      assert.match(revised.text, /Green Soda\s+2\s+INR 50\.00/);
      assert.match(revised.text, /Total\s+INR 100\.00/);
      assert.deepEqual(results, [400]);
      await page.click('.assist-cash-choices [data-cancel-sale]');
      await capture('cancel', 'Checkout cancelled');
      assert.equal(await db.collection('sales').countDocuments(scope), 0);
      assert.equal(
        (await branchItems.findOne({ _id: green._id })).available_quantity,
        green.available_quantity,
      );
      await page.close();
    }
    if (process.env.ASSIST_PAYMENT_WIDTH) assert.ok(shots.some(x=>x.stage==='receipt'||x.stage==='verification'));
    fs.writeFileSync(folder + '/PausedSale-browser.json', JSON.stringify(shots, null, 2));
    for (const s of shots) {
      assert.deepEqual(s.errors, []);
      assert.deepEqual(s.violations, []);
      assert.equal(s.overflow, 0);
      if(['receipt','restored','archived'].includes(s.stage)){
        assert.equal(s.receipts.length,1);
        const receipt=s.receipts[0];
        assert.equal(receipt.latest,true,'Receipt should follow the final user instruction');
        assert.equal(receipt.stale,false,'Completed checkout must clear review prompts');
        if(s.stage!=='archived') assert.equal(receipt.focused,true,'Focus must move to the saved receipt');
        assert.equal(receipt.visible,true,'Saved receipt status must be visible');
        assert.deepEqual(receipt.controls.map(c=>c.label),['View','Download PDF','Print']);
        assert.ok(receipt.controls.every(c=>c.visible && c.height>=44),'All receipt actions must be visible and usable');
      }
    }
  } finally {
    await browser.close();
  }
};
