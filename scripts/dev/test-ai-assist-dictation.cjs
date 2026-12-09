'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const {chromium} = require('playwright');

async function main() {
  const browser = await chromium.launch({channel:process.env.BROWSER_CHANNEL || 'msedge'});
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    const origin='http://127.0.0.1:18361';
    await page.context().route(origin+'/**',route=>route.fulfill({contentType:'text/html',body:'<main></main>'}));
    await page.goto(origin);
    await page.evaluate(() => {
      window.fixture = {rate:48000,clips:[],asked:[],stops:0,voice:true};
      const f=window.fixture;
      Object.defineProperty(navigator,'mediaDevices',{value:{
        async getUserMedia(){return {getTracks:()=>[{stop(){f.stops++;}}]};}
      }});
      window.AudioContext = class {
        sampleRate = f.rate;
        resume(){return Promise.resolve();}
        close(){return Promise.resolve();}
        createMediaStreamSource(){return {connect(){},disconnect(){}};}
        createScriptProcessor(){return f.node={connect(){},disconnect(){}};}
      };
      window.PosnicPro={local:{get:key=>localStorage.getItem(key)},request(options,success){
        const answer=data=>success({type:'success',data});
        if(options.url.endsWith('/access'))answer({cloud:f.voice,voice:f.voice,mode:'ask'});
        if(options.url.endsWith('/dictate')){
          f.clips.push(atob(JSON.parse(options.data).pcm).length);
          f.complete=()=>answer({text:'ஒரு Diet Coke'});
          if(!f.defer)f.complete();
        }
        if(options.url.endsWith('/ask')){f.asked.push(JSON.parse(options.data).question);answer({answer:'Fixture response',cash_review:'fixture-sale'});}
      }};
      f.samples=(seconds,amplitude)=>{
        let left=Math.round(seconds*f.rate);
        while(left>0) {
          const n=Math.min(left,2048), block=new Float32Array(n).fill(amplitude);
          f.node.onaudioprocess({inputBuffer:{getChannelData:()=>block}});
          left-=n;
        }
      };
    });
    const scripts=path.resolve(__dirname,'../../frontend/static/script/js');
    for(const file of ['jquery.min.js','core/ai-assist-capture.js','core/ai-assist-widget.js'])
      await page.addScriptTag({path:path.join(scripts,file)});
    const click=name=>page.getByRole('button',{name,exact:true}).click();
    await click('Open AI Assist');
    const draft=page.getByRole('textbox',{name:'Message AI Assist'});
    await draft.fill('Sell');
    await click('Dictate');
    await page.getByText('Listening… Pause to finish or tap the microphone.',{exact:true}).waitFor();
    await page.evaluate(()=>{fixture.samples(3,0);fixture.samples(0.5,0.2);fixture.samples(1,0);});
    await page.waitForFunction(()=>document.querySelector('#ai-assist-chat textarea').value==='Sell ஒரு Diet Coke');
    let f=await page.evaluate(()=>({clips:fixture.clips,asked:fixture.asked,stops:fixture.stops}));
    assert.deepEqual(f,{clips:[28800],asked:[],stops:1}); // 0.2s + 0.5s + 0.2s at 16 kHz.
    await click('Send message');
    await page.getByText('Fixture response',{exact:true}).waitFor();
    assert.deepEqual(await page.evaluate(()=>fixture.asked),['Sell ஒரு Diet Coke']);
    await page.evaluate(()=>{fixture.rate=44100;fixture.defer=true;});
    await click('Dictate');
    await page.evaluate(()=>fixture.samples(0.4,0.3));
    await click('Finish dictation');
    await page.getByText('Transcribing…',{exact:true}).waitFor();
    await click('Close chat');
    await click('Open AI Assist');
    await page.evaluate(()=>fixture.complete());
    assert.equal(await draft.inputValue(),'');
    assert.deepEqual(await page.evaluate(()=>fixture.clips),[28800,12800]);
    await click('Dictate');
    await page.evaluate(()=>fixture.samples(20,0));
    await page.getByText('No speech captured.',{exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>fixture.clips.length),2);
    await page.evaluate(()=>{fixture.defer=false;});
    await click('Dictate');
    await page.evaluate(()=>fixture.samples(21,0.2));
    await page.waitForFunction(()=>fixture.clips.length===3);
    assert.equal(await page.evaluate(()=>fixture.clips[2]),640000);
    const prefix='x'.repeat(997);
    await draft.fill(prefix);
    await click('Dictate');
    await page.evaluate(()=>{fixture.samples(0.5,0.2);fixture.samples(1,0);});
    await page.waitForFunction(()=>document.querySelector('#ai-assist-chat textarea').value.endsWith('ஒரு Diet Coke'));
    assert.equal(await draft.inputValue(),prefix+' ஒரு Diet Coke');
    assert.equal(await page.getByRole('button',{name:'Send message'}).isDisabled(),true);
    await draft.press('Enter');
    assert.equal(await page.evaluate(()=>fixture.asked.length),1);
    await draft.fill('Review only');
    assert.equal(await page.getByRole('button',{name:'Send message'}).isEnabled(),true);
    const settings=await page.context().newPage();
    await settings.goto(origin);
    await click('Dictate');
    await page.getByText('Listening… Pause to finish or tap the microphone.',{exact:true}).waitFor();
    const before=await page.evaluate(()=>({stops:fixture.stops,clips:fixture.clips.length}));
    await page.getByRole('button',{name:'Confirm cash received'}).waitFor();
    await settings.evaluate(()=>localStorage.setItem('general_settings',JSON.stringify({module_ai_assist_enable:false})));
    await page.getByRole('button',{name:'Open AI Assist'}).waitFor({state:'hidden'});
    assert.deepEqual(await page.evaluate(()=>({stops:fixture.stops,clips:fixture.clips.length})),{stops:before.stops+1,clips:before.clips});
    await settings.evaluate(()=>localStorage.setItem('general_settings',JSON.stringify({module_ai_assist_enable:true})));
    await click('Open AI Assist');
    assert.equal(await draft.inputValue(),'');
    assert.equal(await page.getByText('Fixture response',{exact:true}).count(),0);
    assert.equal(await page.getByRole('button',{name:'Confirm cash received'}).count(),0);
    await draft.fill('First cashier only');
    await page.evaluate(()=>{fixture.defer=true;});
    await click('Dictate');
    await page.evaluate(()=>{fixture.samples(0.5,0.2);fixture.samples(1,0);});
    await page.getByText('Transcribing…',{exact:true}).waitFor();
    await page.evaluate(()=>document.dispatchEvent(new Event('posnic:till-locked')));
    await click('Open AI Assist');
    await page.evaluate(()=>fixture.complete());
    assert.equal(await draft.inputValue(),'');
    await draft.fill('Previous sign-in');
    await settings.evaluate(()=>localStorage.setItem('posnic_jwt_token','another-fixture-session'));
    await page.locator('#ai-assist-chat').waitFor({state:'hidden'});
    await settings.close();
    await page.evaluate(()=>{fixture.voice=false;});
    await click('Open AI Assist');
    await page.waitForFunction(()=>document.querySelector('#ai-assist-chat [data-do=mic]').disabled);
    console.log('Verified automatic end of speech, 44.1/48 kHz capture, bounded PCM, cancellation, editable transcript and Community gating.');
  } finally {await browser.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
