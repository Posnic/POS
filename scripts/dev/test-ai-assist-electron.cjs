'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs/promises');
const os = require('node:os');

async function openTestTill() {
  const {app,BrowserWindow} = require('electron');
  app.setPath('userData',process.env.ASSIST_TEST_PROFILE);
  app.on('browser-window-created',(_event,win)=>win.setOpacity(0));
  await app.whenReady();
  const appRoot = process.env.ASSIST_TEST_APP_ASAR || path.resolve(__dirname, '../..');
  const parent = new BrowserWindow({show:false,webPreferences:{preload:path.join(appRoot,'src/preload.js')}});
  const ipc=require(path.join(appRoot,'src/ipc-guard')).guard(require('electron').ipcMain);
  require(path.join(appRoot,'src/assist-dictation-ipc')).registerAssistDictation(ipc,()=>parent);
  const server=require('node:http').createServer((_req,res)=>res.end('<title>Test till</title>'));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  app.once('will-quit',()=>server.close());
  await parent.loadURL('http://127.0.0.1:'+server.address().port);
}

// A short tone followed by silence exercises the same endpoint detection as speech.
function syntheticAudio() {
  const rate=48000, frames=rate*3;
  const wave=Buffer.alloc(44+frames*2);
  wave.write('RIFF');wave.writeUInt32LE(wave.length-8,4);wave.write('WAVEfmt ',8);
  wave.writeUInt32LE(16,16);wave.writeUInt16LE(1,20);wave.writeUInt16LE(1,22);
  wave.writeUInt32LE(rate,24);wave.writeUInt32LE(rate*2,28);wave.writeUInt16LE(2,32);
  wave.writeUInt16LE(16,34);wave.write('data',36);wave.writeUInt32LE(frames*2,40);
  for(let i=0;i<rate;i++)wave.writeInt16LE(Math.round(12000*Math.sin(2*Math.PI*440*i/rate)),44+i*2);
  return wave;
}

async function test() {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'posnic-test-dictation-'));
  const file=path.join(root,'mic.wav');
  let app;
  try{
    await fs.writeFile(file,syntheticAudio());
    const env={...process.env,ASSIST_TEST_PROFILE:root};
    delete env.ELECTRON_RUN_AS_NODE;
    app=await require('playwright')._electron.launch({executablePath:require('electron'),env,args:[
      '--use-fake-device-for-media-stream','--use-file-for-fake-audio-capture='+file,
      __filename
    ]});
    const till=await app.firstWindow();
    await till.evaluate(()=>{
      window.clips=[];window.sent=[];
      window.PosnicPro={local:{get:()=>null},request(options,success){
        if(options.url.endsWith('/access'))success({type:'success',data:{cloud:true,voice:true,mode:'ask'}});
        if(options.url.endsWith('/dictate')){
          window.clips.push(JSON.parse(options.data).pcm);
          success({type:'success',data:{text:'two Coke 300 ml for cash'}});
        }
        if(options.url.endsWith('/ask')){
          window.sent.push(JSON.parse(options.data).question);
          success({type:'success',data:{answer:'Fixture checkout review'}});
        }
      }};
    });
    const resources = process.env.ASSIST_TEST_APP_ASAR && path.dirname(process.env.ASSIST_TEST_APP_ASAR);
    const scripts = path.join(resources || path.resolve(__dirname, '../..'), 'frontend/static/script/js');
    for(const name of ['jquery.min.js','core/ai-assist-widget.js'])await till.addScriptTag({path:path.join(scripts,name)});
    await till.getByRole('button',{name:'Open AI Assist'}).click();
    const draft=till.getByRole('textbox',{name:'Message AI Assist'});
    await draft.fill('Sell');
    const open=async()=>{
      const [capture]=await Promise.all([app.waitForEvent('window'),till.getByRole('button',{name:'Dictate',exact:true}).click()]);
      return capture;
    };
    const capture=await open();
    await capture.getByRole('status').filter({hasText:'Listening'}).waitFor();
    await till.waitForFunction(()=>document.querySelector('#ai-assist-chat textarea').value==='Sell two Coke 300 ml for cash');
    const pcm=Buffer.from(await till.evaluate(()=>window.clips[0]),'base64');
    assert.ok(pcm.length>=3200 && pcm.length<16000*2*3 && pcm.length%2===0,'Expected a trimmed 16 kHz PCM clip');
    assert.ok(pcm.some(byte=>byte!==0));
    await app.context().addInitScript(() => {
      if (location.protocol !== 'file:' || !location.pathname.endsWith('/ai-assist-dictation.html')) return;
      const devices = navigator.mediaDevices;
      const getUserMedia = devices.getUserMedia.bind(devices);
      devices.getUserMedia = (...args) => {
        devices.getUserMedia = getUserMedia;
        return Promise.reject(new DOMException('Microphone permission denied', 'NotAllowedError'));
      };
    });
    const cancelled=await open();
    await cancelled.getByRole('status').filter({hasText:'Microphone unavailable'}).waitFor();
    await cancelled.getByRole('button',{name:'Try again'}).click();
    await cancelled.getByRole('status').filter({hasText:'Listening'}).waitFor();
    await cancelled.getByRole('button',{name:'Cancel'}).click();
    await till.getByText('No speech captured.',{exact:true}).waitFor();
    assert.equal(await draft.inputValue(),'Sell two Coke 300 ml for cash');
    assert.deepEqual(await till.evaluate(()=>[window.clips.length,window.sent.length]),[1,0]);
    await draft.fill('Sell one Coke 300 ml for cash');
    await till.getByRole('button',{name:'Send message'}).click();
    assert.deepEqual(await till.evaluate(()=>window.sent),['Sell one Coke 300 ml for cash']);
    console.log('Electron dictation captured audio after a pause, recovered from denied permission, preserved an editable draft and discarded a cancelled clip.');
  }finally{
    try{if(app)await app.close();}finally{await fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:150});}
  }
}
(process.versions.electron?openTestTill:test)().catch(error=>{console.error(error);process.exitCode=1;});
