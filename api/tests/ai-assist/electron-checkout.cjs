/* global document, location, window */
'use strict';
// Isolated desktop renderer. The hidden test window loads only the suite's
// loopback fixture and uses the same preload and widget as the desktop app.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const crypto=require('node:crypto');
const root=path.resolve(__dirname,'../../..');
if(process.versions.electron){
  const {app,BrowserWindow}=require('electron');
  const url=new URL(process.env.ASSIST_DESKTOP_TILL);
  assert.equal(url.origin,'http://127.0.0.1:'+url.port);
  assert.equal(url.pathname,'/_till');
  app.setPath('userData',process.env.ASSIST_TEST_PROFILE);
  app.whenReady().then(async()=>{
    const win=new BrowserWindow({show:false,width:1280,height:900,useContentSize:true,
      webPreferences:{offscreen:true,preload:path.join(root,'src/preload.js'),backgroundThrottling:false}});
    win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
    win.webContents.on('will-navigate',e=>e.preventDefault());
    if(process.env.ASSIST_TEST_CSV){
      // Keep the real disk operation and preload. Hold only the completion
      // notification so the renderer can be inspected without a timing race.
      const events=app.csvEvents=[];
      const mark=(phase,attempt)=>events.push({phase,attempt,at:Date.now()});
      if(process.env.ASSIST_HOLD_CSV==='1'){
        const send=win.webContents.send.bind(win.webContents);
        win.webContents.send=(channel,...args)=>{
          if(channel==='assist:csv-result' && args[1]==='completed' && !app.releaseCsv){
            mark('held',2);
            app.releaseCsv=()=>{
              mark('released',2);
              send(channel,...args);
            };
            return;
          }
          return send(channel,...args);
        };
      }
      let attempt=0;
      win.webContents.session.on('will-download',(_,item,sender)=>{
        assert.equal(sender,win.webContents);
        const number=++attempt;
        mark('started',number);
        item.once('done',(_,state)=>mark(state,number));
        require(path.join(root,'src/assist-download.js'))(item,sender);
        item.setSavePath(process.env.ASSIST_TEST_CSV);
        if(number===1)item.cancel();
      });
    }
    await win.loadURL(url.href);
  }).catch(()=>app.exit(1));
}else module.exports=async function({url,token,branch,snapshot,revoke,ranking}){
  const dir=path.join(process.env.ASSIST_DESKTOP_DIR,ranking?ranking.kind:revoke?'denied':'retry');
  await fs.mkdir(dir,{recursive:true});
  const profile=await fs.mkdtemp(path.join(os.tmpdir(),'posnic-assist-checkout-'));
  const env={ASSIST_TEST_PROFILE:profile,ASSIST_DESKTOP_TILL:url+'/_till'};
  for(const key of ['PATH','SystemRoot','TEMP','TMP','USERPROFILE','LOCALAPPDATA','APPDATA','COMSPEC'])
    if(process.env[key])env[key]=process.env[key];
  const hold=process.env.ASSIST_HOLD_CSV==='1';
  if(hold)env.ASSIST_HOLD_CSV='1';
  if(ranking)env.ASSIST_TEST_CSV=path.join(profile,"report.csv");
  let app;
  try{
    app=await require('playwright')._electron.launch({executablePath:require('electron'),args:[__filename],env,timeout:20000});
    const page=await app.firstWindow();
    page.setDefaultTimeout(10000);
    await page.waitForURL(url+'/_till');
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    const runtime=await app.evaluate(({BrowserWindow})=>{
      const win=BrowserWindow.getAllWindows()[0];
      return {electron:process.versions.electron,chromium:process.versions.chrome,platform:process.platform,
        arch:process.arch,isolated:win.webContents.getLastWebPreferences().contextIsolation};
    });
    const assets=['frontend/static/script/js/jquery.min.js','frontend/static/style/css/modules/ask-posnic.css','frontend/static/script/js/core/ai-assist-widget.js','src/preload.js','src/assist-download.js'];
    runtime.assets={};
    for(const name of assets)runtime.assets[name]=crypto.createHash('sha256').update(await fs.readFile(path.join(root,name))).digest('hex');
    assert.equal(runtime.isolated,true);
    await page.addScriptTag({path:path.join(root,assets[0])});
    await page.addStyleTag({path:path.join(root,assets[1])});
    await page.evaluate(({token,outlet,interrupt})=>{
      if(typeof window.electronAPI?.dictate!=='function')throw Error('Missing desktop preload');
      window.trace=[];
      let drop=true;
      window.PosnicPro={i18n:{t:(_,fallback)=>fallback},local:{get:k=>k==='branch_id_set'?outlet:null},
        request:async(o,ok,fail)=>{
          if(!['ask-posnic/access','ask-posnic/ask','ask-posnic/reports/product-ranking','ask-posnic/reports/stock-planning','ask-posnic/reports/stock-movements/verify'].includes(o.url)&&!/^ask-posnic\/cash-sales\/[a-f0-9]{24}\/confirm$/.test(o.url))return ok({type:'success',data:{}});
          if(drop&&o.url.endsWith('/confirm')){
            await new Promise(resolve=>{window.releaseConfirmation=resolve;});
          }
          if(interrupt&&drop&&o.url.endsWith('/confirm')){
            drop=false;
            window.trace.push({route:o.url,body:JSON.parse(o.data),status:null,interruptedBeforeSend:true});
            return fail({status:0});
          }
          const res=await fetch('/api/'+o.url,{method:o.method,body:o.data,headers:{authorization:'Bearer '+token,'x-branch-id':outlet,'content-type':'application/json'}});
          const json=await res.json();
          const lost=res.ok&&drop&&o.url.endsWith('/confirm');
          if(!o.url.endsWith('/access'))window.trace.push({route:o.url,body:JSON.parse(o.data),status:res.status,reply:json.data||{message:json.message},lost});
          if(lost){drop=false;return fail({status:0});}
          return res.ok?ok(json):fail({status:res.status,responseJSON:json});
        }};
    },{token,outlet:String(branch),interrupt:!!revoke});
    await page.addScriptTag({path:path.join(root,assets[2])});
    await page.locator('#ai-assist-launch').click();
    const panel=page.locator('#ai-assist-chat');
    const field=panel.locator('textarea').first();
    const say=async text=>{await field.fill(text);await field.press('Enter');};
    const shot=async stage=>{
      const rect=await panel.boundingBox();
      const png=await app.evaluate(async({BrowserWindow},rect)=>{
        const win=BrowserWindow.getAllWindows()[0];
        const frame=await win.webContents.capturePage(rect,{stayHidden:true});
        return frame.toPNG().toString('base64');
      },rect);
      assert.ok(png.length>2000);
      await fs.writeFile(path.join(dir,stage+'.png'),Buffer.from(png,'base64'));
    };
    const trace=()=>page.evaluate(()=>window.trace);
    if(ranking){
      const {question,verify,expected,change}=ranking;
      await say(question);
      const ledger=ranking.kind==='stockLedger';
      const planning=ranking.kind==='stockPlanning';
      const actions=panel.locator(planning?'.assist-stock-export':ledger?'.assist-record-actions':'.assist-ranking-download').filter({hasText:'Download full CSV'});
      const save=actions.getByRole('button',{name:'Download full CSV'});
      const status=actions.locator('[role=status]');
      const phases=[];
      const record=async (phase,clicked)=>{
        const result={phase,clicked,at:Date.now(),status:await status.innerText(),
          attempts:await app.evaluate(({app})=>app.csvEvents),
          requests:(await trace()).map(({status})=>status)};
        phases.push(result);
        await fs.writeFile(path.join(dir,'timing.json'),JSON.stringify(phases,null,2));
      };
      const check=async (phase,label)=>{
        const clicked=Date.now();
        await save.click();
        try{
          if(hold && phase==='saved'){
            const deadline=Date.now()+10000;
            while(!await app.evaluate(({app})=>!!app.releaseCsv)){
              assert.ok(Date.now()<deadline,'Electron did not complete the CSV on disk');
              await new Promise(resolve=>setTimeout(resolve,40));
            }
            await record('pending',clicked);
            await shot('pending');
            assert.equal(await status.innerText(),'CSV · Saving ...');
            assert.equal(await save.getAttribute('aria-disabled'),'true');
            assert.equal(await save.getAttribute('aria-busy'),'true');
            await save.evaluate(button=>button.click());
            assert.equal((await trace()).length,3);
            await app.evaluate(({app})=>app.releaseCsv());
          }
          await status.filter({hasText:label}).waitFor();
        }catch(error){
          await record(phase+'-unexpected',clicked);
          await shot(phase+'-unexpected');
          throw new Error('Expected '+label+' Saw '+await status.innerText(),{cause:error});
        }
        await record(phase,clicked);
        assert.equal(await status.innerText(),label);
        assert.equal(await status.getAttribute('data-error'),phase==='stale'?'true':null);
        await actions.scrollIntoViewIfNeeded();
        await shot(phase);
      };
      await save.waitFor();
      await shot('preview');
      await check('cancelled','CSV save cancelled.');
      await assert.rejects(fs.stat(env.ASSIST_TEST_CSV),{code:'ENOENT'});
      await check('saved','CSV saved.');
      const contents=await fs.readFile(env.ASSIST_TEST_CSV,'utf8');
      verify(contents);
      await fs.writeFile(path.join(dir,'verified.csv'),contents);
      await change();
      await check('stale',planning?'Stock planning changed. Run the report again before exporting.':
        ledger?'Stock movements changed. Run the report again.':'Product ranking changed. Run the report again.');
      assert.equal(await fs.readFile(env.ASSIST_TEST_CSV,'utf8'),contents);
      const requests=await trace();
      assert.deepEqual(requests.map(r=>r.status),[200,200,200,409]);
      assert.deepEqual(phases.at(-1).attempts.map(e=>e.phase),
        ['started','cancelled','started','completed',...(hold?['held','released']:[])]);
      assert.equal(await save.getAttribute('aria-disabled'),null);
      assert.equal(await save.getAttribute('aria-busy'),null);
      assert.equal(requests[0].body.client.surface,'desktop');
      assert.deepEqual(requests[2].reply.rows,expected);
      assert.deepEqual(errors,[]);
      await fs.writeFile(path.join(dir,'report.json'),JSON.stringify({runtime,question,requests},null,2));
      return;
    }
    const before=await snapshot();
    await say('Sell one OATS for cash');
    await panel.locator('.assist-cash-tender input').waitFor();
    await say('Could you add two Diet Coke to my cart for 70 rupees?');
    const pick=name=>panel.locator('.assist-item-options button').filter({hasText:name});
    await pick('Diet Coke Large').click();
    await panel.getByText(/The outlet price is/).waitFor();
    await pick('Diet Coke Small').waitFor();
    await shot('correction');
    assert.deepEqual(await snapshot(),before);
    await pick('Diet Coke Small').click();
    await panel.locator('.assist-cash-tender input').fill('250');
    await panel.getByText(/Change due.*30.00/).waitFor();
    await shot('review');
    const approval=panel.getByRole('button',{name:'Confirm cash received',exact:true});
    await approval.click();
    await page.waitForFunction(()=>typeof window.releaseConfirmation==='function');
    await say('Sell one OATS for cash');
    await panel.getByText(/Finishing this checkout/).waitFor();
    const pendingDraft=await field.inputValue();
    assert.equal(pendingDraft,'Sell one OATS for cash');
    assert.equal((await trace()).length,4);
    assert.deepEqual(await snapshot(),before);
    await shot('pending');
    await page.evaluate(()=>window.releaseConfirmation());
    const retry=panel.getByRole('button',{name:'Retry checkout',exact:true});
    await retry.waitFor();
    const committed=await snapshot();
    assert.equal(await panel.locator('.assist-sale-saved').count(),0);
    await shot('uncertain');
    const count=(await trace()).length;
    await say('Sell one OATS for cash');
    await page.waitForFunction(()=>!document.querySelector('#ai-assist-chat form').hasAttribute('aria-busy'));
    assert.equal(await field.inputValue(),'Sell one OATS for cash');
    await panel.getByText(/Your request has not been sent/).waitFor();
    const guard=await retry.evaluate(el=>{
      const b=el.getBoundingClientRect(),area=el.closest('.assist-feed').getBoundingClientRect();
      return {focused:document.activeElement===el,visible:b.top>=area.top&&b.bottom<=area.bottom,
        draft:document.querySelector('#ai-assist-chat textarea').value};
    });
    guard.pendingDraft=pendingDraft;
    assert.ok(guard.visible&&guard.focused,JSON.stringify(guard));
    await shot('guard');
    assert.equal((await trace()).length,count,'Another sale reached the API before the first was reconciled');
    assert.equal(await retry.isVisible(),true);
    if(revoke)await revoke();
    await retry.click();
    if(revoke){
      const history=panel.locator('a[href="#/sales"]');
      await history.waitFor();
      assert.equal(await panel.locator('.assist-sale-saved').count(),0);
      await panel.locator('[data-picker=access]').filter({hasText:/read only/i}).waitFor();
      await shot('denied');
      await history.click();
      await page.waitForURL(url+'/_till#/sales');
      await panel.waitFor({state:'hidden'});
      assert.deepEqual(errors,[]);
      return {runtime,guard,trace:await trace(),before,committed,after:await snapshot(),location:await page.evaluate(()=>location.hash)};
    }
    await panel.locator('.assist-sale-saved').waitFor();
    await shot('receipt');
    const after=await snapshot();
    assert.deepEqual(after,committed);
    assert.deepEqual(errors,[]);
    return {runtime,guard,trace:await trace(),before,committed,after,receipt:await panel.locator('.assist-sale-saved').innerText()};
  }finally{
    try{if(app)await app.close();}finally{await fs.rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:150});}
  }
};
